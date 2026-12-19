// TES-556: restricted documents, the service. The rows (migration 080) are read through the admin store's read cache
// (both tables are tracked: a change by any process drops it), and turned into the one read rule the content views ask
// (ContentViews.sharing, src/content/views.ts): which documents of a dataset a caller may not read (`hidden`), and the
// caller's level on one document (`levelOn`). The model and its rules are in ./model.ts. TES-852: a list's general access
// ('none' restricted, 'view' or 'comment' locked) decides what everyone who is not on it may do; a locked document is
// read by everyone as if it had no list and changed only by its people with edit or full (and project admins).
import type { App } from '../server/context.ts'
import type { Ctx, SharingRule } from '../content/types.ts'
import type { Dataset } from '../store/types.ts'
import type { Doc } from '../query/index.ts'
import type { Access } from '../auth/permissions.ts'
import { can, personOf } from '../auth/permissions.ts'
import { privacyOf, isPrivateDoc } from '../content/visibility.ts'
import { isTemplate } from '../content/templates.ts'
import { isNoteType } from '../notes/model.ts'
import { ASSET_TYPES } from '../schema/builtins.ts'
import { documentRef } from '../activity/content.ts'
import { docName } from '../activity/actions.ts'
import { nowIso } from '../lib/ids.ts'
import { isAccessLevel, ACCESS_LEVELS } from './model.ts'
import { stmt, tx as runTx } from '../store/sqlite/db.ts'
import { mentionable } from '../content/people.ts'
import type { SchemaIndex } from '../schema/builtins.ts'
import { isTreeDef } from '../tree/expand.ts'
import { baseOf } from '../lib/names.ts'
import { SepareError, badRequest, documentNotFound, forbidden } from '../lib/errors.ts'
import { restrictedIn, listWalker, listsOf, listsKey, levelIn, levelOfAll, citedSources, atLeast, hidesReads, isLock, isGeneralAccess, SCHEDULER_AUTHOR, type AccessLevel, type AccessList, type DatasetAccess, type GeneralAccess } from './model.ts'
import { ENTRY_TYPE } from '../knowledge/model.ts' // TES-850: entries hold the lists of the restricted sources they cite
import { parentOf } from '../taxonomy/hierarchy.ts'
import type { Principal } from '../auth/permissions.ts'

interface Row { doc_id: string; general_access: GeneralAccess; user_id: string | null; level: AccessLevel | null }
interface Loaded { sig: string; rows: [string, GeneralAccess, [string, AccessLevel][]][] }

/** May the access itself read and manage every restricted document (project admins, the server's own work)? */
const seesAllSelf = (a: Access): boolean => can(a, 'admin') || (a.principal.kind === 'anonymous' && a.author === SCHEDULER_AUTHOR)

/**
 * May the caller read and manage every restricted document (project admins, the server's own work)? TES-852: the
 * scheduler too: a schedule is checked against the person who made it when it runs (SharingService.assertScheduled).
 * TES-850: and every principal of its sharing cap (an agent run never sees more than its starter).
 */
export const seesAllRestricted = (a: Access): boolean => seesAllSelf(a) && (a.sharingCap ?? []).every((c) => c.admin)

/**
 * TES-850: the principals a caller's level is the lowest of: itself, and its sharing cap. Also the cap an access puts
 * on work it starts (an agent run: `{ ...agentAccess, sharingCap: sharingCapOf(starter) }`).
 */
export const sharingCapOf = (a: Access): { admin: boolean; person: string | null }[] => [{ admin: seesAllSelf(a), person: personOf(a) }, ...(a.sharingCap ?? [])]

/** TES-852: the API's name of a general access ('restricted' for 'none'). */
export type GeneralAccessName = 'restricted' | 'view' | 'comment'
const nameOf = (g: GeneralAccess): GeneralAccessName => (g === 'none' ? 'restricted' : g)

/** TES-850: one dataset's lists as a snapshot holds them (people with their email, so another server finds them). */
export interface SnapshotAccessList { id: string; general: GeneralAccessName; people: { user: string; email: string | null; level: AccessLevel }[]; /** held along a page tree, not a list of its own */ inherited?: true }

export class SharingService {
  app: App
  /** Rows as maps, by the signature of what was loaded (the read cache hands out frozen arrays). */
  #maps = new Map<string, DatasetAccess>()
  /** TES-850: a short stamp per loaded set of rows (the cache keys compare stamps, not the rows' JSON). */
  #stamps = new WeakMap<Loaded, number>()
  #stampSeq = 0
  /** Own and inherited lists of a dataset (stored rows, page trees, the Trash), by dataset id, for one content generation and one signature. */
  #own = new Map<string, { key: string; map: Map<string, AccessList[]> }>()
  /** With the lists knowledge entries derive from their sources (TES-850), by dataset id; and the hidden sets per principal. */
  #restricted = new Map<string, { key: string; map: Map<string, AccessList[]>; hidden: Map<string, ReadonlySet<string>> }>()
  /** TES-850: the derived list of each source list, so one source gives every entry the same list object. */
  #derivedLists = new WeakMap<AccessList, AccessList>()

  constructor(app: App) { this.app = app }

  #loaded(dsId: string): Loaded { return this.app.admin.cache.get(`sharing:${dsId}`, () => this.#load(dsId)) }
  #stamp(dsId: string): number {
    const l = this.#loaded(dsId)
    let n = this.#stamps.get(l)
    if (n === undefined) this.#stamps.set(l, (n = ++this.#stampSeq))
    return n
  }

  /** The rows of a dataset (restricted base id → people), through the read cache. */
  rows(ds: Pick<Dataset, 'id'>): DatasetAccess {
    const loaded = this.#loaded(ds.id)
    const stamp = this.#stamp(ds.id)
    let m = this.#maps.get(`${ds.id}|${stamp}`)
    if (!m) {
      m = new Map(loaded.rows.map(([id, general, people]) => [id, { id, general, people: new Map(people) }]))
      if (this.#maps.size > 256) this.#maps.clear()
      this.#maps.set(`${ds.id}|${stamp}`, m)
    }
    return m
  }

  #load(dsId: string): Loaded {
    const rows = stmt(this.app.admin.db, `SELECT r.doc_id AS doc_id, r.general_access AS general_access, a.user_id AS user_id, a.level AS level FROM restricted_documents r
      LEFT JOIN document_access a ON a.dataset_id = r.dataset_id AND a.doc_id = r.doc_id WHERE r.dataset_id = ? ORDER BY r.doc_id, a.user_id`).all(dsId) as unknown as Row[]
    const by = new Map<string, [string, GeneralAccess, [string, AccessLevel][]]>()
    for (const r of rows) {
      let l = by.get(r.doc_id)
      if (!l) by.set(r.doc_id, (l = [r.doc_id, isGeneralAccess(r.general_access) ? r.general_access : 'none', []]))
      if (r.user_id && r.level) l[2].push([r.user_id, r.level])
    }
    const out = [...by.values()]
    return { sig: JSON.stringify(out), rows: out }
  }

  /** Does the project have any restricted or locked document (any dataset)? The fast path of every reader: usually false. */
  any(projectId: string): boolean {
    return this.app.admin.cache.get(`sharing:any:${projectId}`, () => !!stmt(this.app.admin.db, 'SELECT 1 AS x FROM restricted_documents WHERE project_id = ? LIMIT 1').get(projectId))
  }

  /**
   * The own and inherited lists of a dataset's documents: stored rows, what pages inherit down page trees, and the
   * Trash (deleted documents stay restricted: their own list, and for a deleted page of a tree type what its last
   * versions inherit along their parents in today's tree). Cached per content generation, rows and schema.
   */
  #ownLists(ds: Dataset): Map<string, AccessList[]> {
    const rows = this.rows(ds)
    if (!rows.size) return EMPTY
    const schema = this.app.schemas.get(ds.projectId)
    const key = `${this.app.store.generation(ds)}|${this.#stamp(ds.id)}|${schema.version}`
    const hit = this.#own.get(ds.id)
    if (hit && hit.key === key) return hit.map
    const inherits = (t: string) => isTreeDef(schema.get(t))
    const raw = this.app.store.load(ds)
    const map = restrictedIn(raw.values(), rows, inherits)
    for (const [id, l] of rows) if (!map.has(id)) map.set(id, [l])
    // TES-850: the Trash rows of tree types in one query (one per row made the Trash and every reader slow).
    const treeTypes = [...schema.documentTypes().filter((t) => isTreeDef(t)).map((t) => t.name), ...(isTreeDef(schema.get(ENTRY_TYPE)) ? [ENTRY_TYPE] : [])]
    let walk: ((d: Doc) => AccessList | null) | undefined
    for (const row of this.app.store.trashOfTypes(ds, treeTypes)) {
      const id = row.id
      if (map.has(id) || raw.has(id) || raw.has(`drafts.${id}`) || !inherits(row.type)) continue
      walk ??= listWalker((x) => raw.get(x), rows)
      const lists = [...new Set([row.published, row.draft].map((d) => (d ? walk!(d) : null)).filter((x): x is AccessList => !!x))]
      if (lists.length) map.set(id, lists)
    }
    this.#own.set(ds.id, { key, map })
    return map
  }

  /**
   * TES-850: do knowledge entries of this dataset derive lists from their sources? Only with the entry type in the
   * schema (the knowledge module on) and something restricted in the project. The key covers every dataset a source
   * may be in (their contents and rows).
   */
  #derivedKey(ds: Dataset): string | null {
    if (!this.any(ds.projectId) || !this.app.schemas.get(ds.projectId).get(ENTRY_TYPE)) return null
    return this.app.admin.datasets(ds.projectId).map((d) => `${d.id}:${this.app.store.generation(d)}:${this.#stamp(d.id)}`).join(',')
  }

  /**
   * TES-850: the lists a knowledge entry (one version) holds because of its sources: for each cited source (citations
   * and builtFrom) that is restricted, a list with the source's people. Who may not read a source does not read an
   * entry written from it. A locked source is read by everyone, so it gives nothing. Each of the source's people gets
   * edit on the entry (their role decides the rest); only project admins change who may open it.
   */
  #derivedOf(ds: Dataset, doc: Doc | undefined | null): AccessList[] {
    if (!doc || doc._type !== ENTRY_TYPE) return []
    const out: AccessList[] = []
    for (const src of citedSources(doc, ds.name)) {
      const sds = src.dataset === ds.name ? ds : this.app.admin.dataset(ds.projectId, src.dataset)
      if (!sds) continue
      for (const l of this.#ownLists(sds).get(src.id) ?? []) {
        if (l.general !== 'none' || l.derived) continue
        let d = this.#derivedLists.get(l)
        if (!d) {
          d = { id: l.id, general: 'none', people: new Map([...l.people.keys()].map((u) => [u, 'edit' as AccessLevel])), derived: sds.name }
          this.#derivedLists.set(l, d)
        }
        if (!out.includes(d)) out.push(d)
      }
    }
    return out
  }

  /** The restricted documents of a dataset with the lists each is held to (own, inherited, derived), cached per generation. */
  restricted(ds: Dataset): Map<string, AccessList[]> {
    const own = this.#ownLists(ds)
    const derived = this.#derivedKey(ds)
    const schema = this.app.schemas.get(ds.projectId)
    const key = `${this.app.store.generation(ds)}|${this.#stamp(ds.id)}|${schema.version}|${derived ?? ''}`
    const hit = this.#restricted.get(ds.id)
    if (hit && hit.key === key) return hit.map
    let map = own
    if (derived !== null) {
      const entries: Doc[] = [...this.app.content.view(ds, 'raw').byType(ENTRY_TYPE)]
      const raw = this.app.store.load(ds)
      for (const row of this.app.store.trashOfTypes(ds, [ENTRY_TYPE])) if (!raw.has(row.id) && !raw.has(`drafts.${row.id}`)) entries.push(...[row.published, row.draft].filter((d): d is Doc => !!d))
      for (const e of entries) {
        const lists = this.#derivedOf(ds, e)
        if (!lists.length) continue
        if (map === own) map = new Map(own)
        const id = baseOf(e._id)
        const have = map.get(id) ?? []
        const next = [...have, ...lists.filter((l) => !have.includes(l))]
        if (next.length !== have.length) map.set(id, next)
      }
    }
    if (!map.size) map = EMPTY
    this.#restricted.set(ds.id, { key, map, hidden: new Map() })
    return map
  }

  /** The lists a document is held to: its base id's (every stored version), and for a version that is not stored (a
   *  revision, a release version, a Trash item) also what it inherits along its own parents in today's tree, and what
   *  a knowledge entry derives from the sources that version cites (TES-850). */
  listsOf(ds: Dataset, doc: Doc): AccessList[] {
    const map = this.restricted(ds)
    if (!map.size) return []
    const base = baseOf(doc._id)
    const live = map.get(base) ?? []
    const raw = this.app.store.load(ds)
    if (raw.get(doc._id) === doc) return live
    let out = live
    const rows = this.rows(ds)
    if (rows.size && isTreeDef(this.app.schemas.get(ds.projectId).get(doc._type))) {
      const l = listWalker((id) => raw.get(id), rows)(doc)
      if (l && !out.includes(l)) out = [...out, l]
    }
    for (const l of this.#derivedOf(ds, doc)) if (!out.includes(l)) out = [...out, l]
    return out
  }

  /** The caller's level on a document: 'full' for admins and documents that are not restricted, null for no access. */
  levelOn(ctx: Pick<Ctx, 'access' | 'ds'>, doc: Doc): AccessLevel | null {
    if (seesAllRestricted(ctx.access)) return 'full'
    return levelOfAll(this.listsOf(ctx.ds, doc), sharingCapOf(ctx.access))
  }

  /** The base ids of a dataset the caller may not read (empty for admins and datasets without restrictions). */
  hidden(ctx: Pick<Ctx, 'access' | 'ds' | 'project'>): ReadonlySet<string> {
    if (seesAllRestricted(ctx.access) || !this.any(ctx.project.id)) return NONE
    const map = this.restricted(ctx.ds)
    if (!map.size) return NONE
    const principals = sharingCapOf(ctx.access).filter((p) => !p.admin)
    const entry = this.#restricted.get(ctx.ds.id)!
    const k = principals.map((p) => p.person ?? '').join('|')
    let out = entry.hidden.get(k)
    if (!out) {
      const s = new Set<string>()
      for (const [id, lists] of map) if (levelOfAll(lists, principals) === null) s.add(id)
      if (entry.hidden.size > 512) entry.hidden.clear()
      entry.hidden.set(k, (out = s))
    }
    return out
  }

  /**
   * TES-850: does this document hide reads from people who are not on its list (restricted, its own list or one it
   * inherits or derives)? A template saved from it would carry its content to everyone who creates documents.
   */
  hidesReads(ds: Dataset, doc: Doc): boolean { return hidesReads(this.listsOf(ds, doc)) }

  /** SharingRule.copy: inside the write's transaction (no transaction of its own). */
  copy(ctx: Pick<Ctx, 'access' | 'ds' | 'project'>, copies: { to: string; from: Doc; doc?: Doc }[]): void {
    const db = this.app.admin.db
    const now = new Date().toISOString()
    const by = personOf(ctx.access) ?? ctx.access.author ?? 'system'
    const made = new Map(copies.map((c) => [c.to, c.from]))
    // Who reads a source reads its copy, each at their level on the source (the lowest across its lists).
    const peopleOf = (from: Doc) => {
      const lists = this.listsOf(ctx.ds, from).filter((l) => l.general === 'none' && !l.derived)
      const people = new Map<string, AccessLevel>()
      for (const l of lists) for (const u of l.people.keys()) { const lv = levelIn(lists, u); if (lv) people.set(u, lv) }
      return lists.length ? people : null
    }
    const sig = (m: Map<string, AccessLevel> | null) => (m ? JSON.stringify([...m].sort((a, b) => (a[0] < b[0] ? -1 : 1))) : '')
    for (const { to, from, doc } of copies) {
      // TES-852: a copy keeps a restriction (it must never be read by more people than its source), not a lock: a copy
      // of a locked page is a new document its maker edits. TES-850: nor a derived list (a copied entry derives its own).
      const people = peopleOf(from)
      if (!people) continue
      // TES-850: a page copied with the page above it (a tree copied as a whole: pages from a template, a template with
      // its pages) inherits from that copy when it would get the same people, as its source did from the page above it,
      // instead of a list of its own. A page with a stricter list of its own keeps it.
      const up = doc ? parentOf(doc) : null
      const upFrom = up && up !== to ? made.get(up) : undefined
      if (upFrom && sig(peopleOf(upFrom)) === sig(people)) continue
      stmt(db, 'INSERT INTO restricted_documents (project_id, dataset_id, doc_id, restricted_by, created_at) VALUES (?,?,?,?,?) ON CONFLICT (dataset_id, doc_id) DO NOTHING').run(ctx.project.id, ctx.ds.id, to, by, now)
      for (const [u, lv] of people) {
        stmt(db, 'INSERT INTO document_access (project_id, dataset_id, doc_id, user_id, level, added_by, created_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT (dataset_id, doc_id, user_id) DO NOTHING').run(ctx.project.id, ctx.ds.id, to, u, lv, by, now)
      }
    }
  }

  /** The write pipeline's check (SharingRule.checkWrite, src/content/types.ts). */
  checkWrite(ctx: Ctx, ids: Iterable<string>, before: (id: string) => Doc | undefined, after: (id: string) => Doc | undefined, isPrivate: (d: Doc) => boolean): void {
    const rows = this.rows(ctx.ds)
    const derives = this.#derivedKey(ctx.ds) !== null
    if (!rows.size && !derives) return
    const schema = this.app.schemas.get(ctx.project.id)
    const inherits = (t: string) => isTreeDef(schema.get(t))
    const admin = seesAllRestricted(ctx.access)
    const principals = sharingCapOf(ctx.access)
    const walkAfter = listWalker(after, rows)
    const derivedOf = (get: (id: string) => Doc | undefined, base: string) => (derives ? [...new Set([...this.#derivedOf(ctx.ds, get(base)), ...this.#derivedOf(ctx.ds, get(`drafts.${base}`))])] : [])
    const bases = new Set<string>()
    for (const id of ids) {
      bases.add(baseOf(id))
      // A restricted version stays private, whoever writes it: its own list, the one it inherits along its own tree, or
      // (TES-850) one a knowledge entry derives from a restricted source it cites.
      const d = after(id)
      if (d && !isPrivate(d) && ((rows.get(baseOf(id)) ?? (inherits(d._type) ? walkAfter(d) : null))?.general === 'none' || this.#derivedOf(ctx.ds, d).length)) throw restrictedPublic(baseOf(id))
    }
    if (admin) return
    for (const base of bases) {
      const was = [...listsOf(base, before, rows, inherits), ...derivedOf(before, base)]
      const now = [...listsOf(base, after, rows, inherits), ...derivedOf(after, base)]
      const gone = !after(base) && !after(`drafts.${base}`)
      if (was.length) {
        const level = levelOfAll(was, principals)
        if (!level) throw documentNotFound(base)
        if (!atLeast(level, 'edit')) throw isLock(was) ? documentLocked(base, level, was) : viewOnly(base, level)
        if (!gone && listsKey(was) !== listsKey(now) && level !== 'full') throw sharingForbidden(base, 'This write would change who may read or change it (a move out of its restricted or locked section, or a page below it made public)')
      }
      // TES-850: an entry may cite only restricted sources its writer reads (it would hide the entry from them).
      for (const l of now) if (l.derived && !was.includes(l) && levelOfAll([l], principals) === null) throw documentNotFound(l.id)
      const inside = levelOfAll(now, principals)
      if (now.length && !atLeast(inside, 'edit')) {
        if (inside && isLock(now)) throw documentLocked(base, inside, now, true)
        throw new SepareError(403, 'restricted_section', `${base} would be inside a restricted section you cannot edit`, { details: { id: base },
          hint: 'Pages below a restricted page are shared with the same people. Ask someone with full access to that page to share it with you (Share in the editor, or share_document), or put the page elsewhere' })
      }
    }
  }

  // ---------------------------------------------------------------------------------------------- the API
  /** A document's access as the caller may see it (GET …/access/:dataset/:id, get_document_access). */
  describe(ctx: Ctx, id: string): AccessInfo {
    const { base, doc } = this.#readable(ctx, id)
    const rows = this.rows(ctx.ds)
    const own = rows.get(base) ?? null
    const lists = this.listsOf(ctx.ds, doc)
    const level = this.levelOn(ctx, doc)!
    const shown = own ?? lists.find((l) => l.general === 'none' && !l.derived) ?? lists.find((l) => l.general === 'none') ?? lists[0] ?? null
    const usable = this.#usable(ctx, doc)
    const privacy = this.#privateCapable(ctx, doc)
    const showEmails = ctx.access.principal.kind !== 'token' || can(ctx.access, 'admin')
    const people = shown ? [...shown.people].map(([userId, lv]) => this.#person(userId, lv, showEmails)).sort((a, b) => ACCESS_LEVELS.indexOf(b.level) - ACCESS_LEVELS.indexOf(a.level) || a.name.localeCompare(b.name)) : []
    const mayList = can(ctx.access, 'content:publish', ctx.ds.name, doc._type) && (lists.length === 0 || level === 'full') && (!!personOf(ctx.access) || seesAllRestricted(ctx.access))
    return {
      id: base, type: doc._type, restricted: hidesReads(lists), locked: isLock(lists), generalAccess: lists.length ? nameOf(generalOf(lists)) : null,
      own: !!own, inheritedFrom: !own && shown ? shown.id : null,
      people, level, canEdit: atLeast(level, 'edit'), admins: 'Project admins always have full access',
      canManage: level === 'full' && usable.ok,
      canRestrict: !own && usable.ok && privacy.ok && mayList,
      canLock: !own && usable.ok && !hidesReads(lists) && mayList,
      ...(usable.ok ? {} : { unavailable: usable.reason }),
      ...(usable.ok && !privacy.ok ? { restrictUnavailable: privacy.reason } : {}),
    }
  }

  /** The documents of a dataset the caller reads that are restricted or locked, with how (the badges of the Studio's lists). */
  list(ctx: Ctx): { dataset: string; documents: ListedDocument[] } {
    if (!can(ctx.access, 'content:read', ctx.ds.name)) throw forbidden('content:read')
    const out: ListedDocument[] = []
    const rows = this.rows(ctx.ds)
    if (rows.size) {
      const raw = this.app.store.load(ctx.ds)
      for (const [id, lists] of this.restricted(ctx.ds)) {
        const doc = raw.get(`drafts.${id}`) ?? raw.get(id)
        if (!doc || !this.app.content.canRead(ctx, doc)) continue
        const own = rows.has(id)
        const level = this.levelOn(ctx, doc) ?? 'view'
        out.push({ id, type: doc._type, own, inheritedFrom: own ? null : lists[0].id, level, restricted: hidesReads(lists), locked: isLock(lists), generalAccess: nameOf(generalOf(lists)), canEdit: atLeast(level, 'edit') })
      }
    }
    out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    return { dataset: ctx.ds.name, documents: out }
  }

  /**
   * Change a document's access (PATCH …/access/:dataset/:id, share_document, unshare_document). `restricted: true`
   * restricts it (the caller and the people it inherited first, then `add`); `generalAccess` sets what everyone not on
   * the list may do ('restricted', or 'view' / 'comment': a lock), giving it a list of its own when it has none; `add`
   * invites people or changes their level; `remove` takes people off; `restricted: false` removes the list (opens or
   * unlocks it; pages below a restricted page then inherit that page's list again). Restricting, locking and changing
   * the general access need content:publish on the type (like visibility); every change of a document's list needs
   * full access to it.
   */
  update(ctx: Ctx, id: string, input: AccessInput): AccessInfo & { dryRun: boolean; changed: boolean; visibility?: 'private'; editBack?: EditBack } {
    const { base, doc } = this.#readable(ctx, id)
    const dryRun = input.dryRun === true
    if (input.restricted !== undefined && typeof input.restricted !== 'boolean') throw badRequest('restricted must be true or false', undefined, 'Send restricted: true to share the document with chosen people only, false to remove its list (open or unlock it)')
    const general = parseGeneral(input.generalAccess)
    if (general !== undefined && input.restricted === false) throw badRequest('restricted: false removes the list, generalAccess sets it: send one of them', undefined, 'To unlock or open the document send { "restricted": false }; to lock it { "generalAccess": "view" }')
    if (general !== undefined && general !== 'none' && input.restricted === true) throw badRequest('restricted: true is generalAccess "restricted": send one of them', undefined, 'Restrict: { "restricted": true }. Lock (everyone reads it, only the list edits it): { "generalAccess": "view" }')
    const add = parsePeople(input.add)
    const remove = parseRemove(input.remove)
    if (input.restricted === undefined && general === undefined && !add.length && !remove.length) throw badRequest('Nothing to change', undefined, 'Send add: [{ user, level }], remove: [user], generalAccess: "restricted" | "view" | "comment", or restricted: true | false')
    const usable = this.#usable(ctx, doc)
    if (!usable.ok) throw new SepareError(422, 'sharing_not_available', usable.reason, { details: { id: base, type: doc._type },
      hint: 'Notes, files, templates and form submissions have their own rules; share or lock the documents that use them' })
    const rows = this.rows(ctx.ds)
    const own = rows.get(base) ?? null
    const lists = this.listsOf(ctx.ds, doc)
    const level = this.levelOn(ctx, doc)
    const me = personOf(ctx.access)
    const admin = seesAllRestricted(ctx.access)
    const target = general ?? (input.restricted === true ? 'none' : undefined)
    const creating = !own && (target !== undefined || add.length > 0)
    const opening = !!own && input.restricted === false
    const nextGeneral: GeneralAccess = target ?? own?.general ?? 'none'
    const generalChanged = !!own && !opening && nextGeneral !== own.general
    // Reads become limited to the list (a new restricted list, or a lock made restricted): the document must be private.
    const hiding = (creating || generalChanged) && nextGeneral === 'none'
    if (!own && input.restricted === false) {
      if (remove.length) throw new SepareError(409, 'not_restricted', `${base} has no list of its own`, { details: { id: base, inheritedFrom: lists[0]?.id ?? null }, hint: lists.length ? `It follows the list of ${lists[0].id}: change that page's access` : 'It is open to every member already' })
      return { ...this.describe(ctx, base), dryRun, changed: false }
    }
    if (!own && remove.length && !creating) throw new SepareError(409, 'not_restricted', `${base} has no list of its own`, { details: { id: base }, hint: lists.length ? `It follows the list of ${lists[0].id}: change that page's access, or give this page its own list (restricted: true, or generalAccess)` : 'Restrict or lock it first (restricted: true, generalAccess: "view", or add people)' })
    // Who may change it: full access to what applies now; restricting, locking and the general access also need the
    // publish permission (they change who reads or edits the document, like its visibility), and a person (a token
    // without one could not read or edit the document afterwards).
    if (lists.length && level !== 'full') throw sharingForbidden(base)
    if (creating || opening || generalChanged) {
      if (!can(ctx.access, 'content:publish', ctx.ds.name, doc._type)) throw forbidden('content:publish')
      if (!me && !admin) throw new SepareError(403, 'sharing_needs_person', 'Only a person (or a project admin) can restrict or lock a document', { details: { id: base }, hint: 'A token without a person could not read or edit the document afterwards. Use a member\'s session or their agent credential, or an admin token' })
    }
    if (hiding) {
      const privacy = this.#privateCapable(ctx, doc)
      if (!privacy.ok) throw new SepareError(422, 'sharing_not_available', privacy.reason, { details: { id: base, type: doc._type },
        hint: 'Only documents that can be private can be restricted: a private type, or a type with per-document visibility (perDocumentVisibility: true). Any document can be locked instead (generalAccess: "view")' })
    }
    // The list as the change leaves it.
    const next = new Map<string, AccessLevel>(own ? own.people : creating ? (lists[0]?.people ?? []) : [])
    if (creating && me) next.set(me, 'full')
    for (const p of add) {
      const user = this.#member(ctx, p.user)
      next.set(user, p.level)
    }
    for (const u of remove) next.delete(this.#userId(u))
    if (!opening && !admin && me && (own || creating) && next.get(me) !== 'full' && ![...next.values()].includes('full')) {
      throw new SepareError(409, 'sharing_last_full', `${base} would have nobody with full access`, { details: { id: base }, hint: 'Keep at least one person with full access (or ask a project admin: admins always have full access)' })
    }
    // Restricting makes the document private (a restricted document never reaches the public), on every version. A lock
    // changes nothing about who reads it, so its visibility stays.
    const type = this.app.schemas.get(ctx.project.id).get(doc._type)
    const versions = [this.app.store.load(ctx.ds).get(`drafts.${base}`), this.app.store.load(ctx.ds).get(base)].filter((d): d is Doc => !!d)
    const makePrivate = hiding && type?.perDocumentVisibility === true && versions.some((d) => (d as { _visibility?: unknown })._visibility !== 'private')
    // A dry run checks the visibility change now; a real one makes it in the transaction that writes the rows (below), so
    // no reader ever sees the document private but not yet restricted (the activity of that write included).
    if (makePrivate && dryRun) this.app.content.actions(ctx, [{ actionType: 'setVisibility', id: base, visibility: 'private' }], { dryRun })
    const priv = privacyOf(this.app.schemas.get(ctx.project.id))
    if (hiding && !makePrivate && versions.some((d) => !isPrivateDoc(d, priv))) throw new SepareError(422, 'sharing_not_available', `${base} is public and its type has no per-document visibility`, { details: { id: base }, hint: 'Make the type private, or turn on per-document visibility (perDocumentVisibility: true). Or lock it instead (generalAccess: "view"): everyone reads it, only the list edits it' })
    const before = own ? [...own.people] : []
    const changed = creating || opening || generalChanged || JSON.stringify([...next].sort()) !== JSON.stringify(before.sort())
    // Unlocking gives editing back to everyone whose role edits the type: say who (the Studio's confirmation, dry runs).
    const editBack = opening && own && own.general !== 'none' ? this.#editBack(ctx, doc._type, own) : undefined
    if (!dryRun && changed) {
      const db = this.app.admin.db
      const now = nowIso()
      const by = me ?? ctx.access.author
      const tx = () => {
        if (opening) {
          stmt(db, 'DELETE FROM document_access WHERE dataset_id = ? AND doc_id = ?').run(ctx.ds.id, base)
          stmt(db, 'DELETE FROM restricted_documents WHERE dataset_id = ? AND doc_id = ?').run(ctx.ds.id, base)
          return
        }
        if (creating) stmt(db, 'INSERT INTO restricted_documents (project_id, dataset_id, doc_id, restricted_by, created_at, general_access) VALUES (?,?,?,?,?,?) ON CONFLICT (dataset_id, doc_id) DO NOTHING').run(ctx.project.id, ctx.ds.id, base, by, now, nextGeneral)
        if (generalChanged) stmt(db, 'UPDATE restricted_documents SET general_access = ? WHERE dataset_id = ? AND doc_id = ?').run(nextGeneral, ctx.ds.id, base)
        stmt(db, 'DELETE FROM document_access WHERE dataset_id = ? AND doc_id = ?').run(ctx.ds.id, base)
        for (const [u, lv] of next) stmt(db, 'INSERT INTO document_access (project_id, dataset_id, doc_id, user_id, level, added_by, created_at) VALUES (?,?,?,?,?,?,?)').run(ctx.project.id, ctx.ds.id, base, u, lv, by, now)
      }
      if (makePrivate) this.app.content.actions(ctx, [{ actionType: 'setVisibility', id: base, visibility: 'private' }], { inTransaction: tx })
      else runTx(db, tx)
      const ref = documentRef(this.app, ctx, base)
      const wasLock = !!own && own.general !== 'none'
      const action = creating ? (nextGeneral === 'none' ? 'document_access.restricted' : 'document_access.locked')
        : opening ? (wasLock ? 'document_access.unlocked' : 'document_access.opened') : 'document_access.updated'
      const name = docName(ref.label, base)
      const summary = { 'document_access.restricted': `Restricted ${name}`, 'document_access.locked': `Locked ${name}`, 'document_access.unlocked': `Unlocked ${name}`,
        'document_access.opened': `Opened ${name} to every member`, 'document_access.updated': `Changed who has access to ${name}` }[action]
      this.app.activity.record({ action, projectId: ctx.project.id, dataset: ctx.ds.name, actor: ctx.access, target: { type: 'document', id: base, label: ref.label }, docType: ref.type, summary,
        details: { documentId: base, people: opening ? 0 : next.size, ...(opening ? {} : { generalAccess: nameOf(nextGeneral) }), added: add.map((p) => this.#userId(p.user)), removed: remove.map((u) => this.#userId(u)) } })
    }
    const extra = { ...(makePrivate ? { visibility: 'private' as const } : {}), ...(editBack ? { editBack } : {}) }
    if (dryRun) {
      const people = opening ? [] : [...next].map(([u, lv]) => this.#person(u, lv, true))
      const listed = !opening && (creating || !!own)
      const nextLists = listed ? [{ id: base, general: nextGeneral, people: next }] : opening ? [] : lists
      return { ...this.describe(ctx, base), restricted: hidesReads(nextLists), locked: isLock(nextLists), generalAccess: nextLists.length ? nameOf(generalOf(nextLists)) : null, own: listed, people, dryRun, changed, ...extra }
    }
    return { ...this.describe(ctx, base), dryRun, changed, ...extra }
  }

  /** TES-852: the people who edit a document again when its lock goes: members whose role writes the type, below edit on the list now. */
  #editBack(ctx: Ctx, type: string, list: AccessList): EditBack {
    const people = mentionable(this.app, ctx.project, ctx.access, (u) => {
      if (u.status === 'disabled' || atLeast(list.people.get(u.id), 'edit')) return false
      const a = this.app.identity.access({ kind: 'user', user: u }, ctx.project.id)
      return !seesAllRestricted(a) && can(a, 'content:write', ctx.ds.name, type)
    })
    return { count: people.length, names: people.slice(0, 5).map((p) => p.name) }
  }

  /**
   * Dataset copy and promote (security review B2): the restricted and locked documents that move to `dst` keep their
   * lists there. `ids` null: a copy of the whole dataset, so the rows are copied as they are (pages below keep
   * inheriting). With ids (a promotion): each moving document with a list in `src` gets its list in `dst`; one that only
   * inherits gets its own list with the people it inherits (the target's tree may not hold the page it inherits from).
   * A document with a list in `dst` only keeps it. Call it before the documents move (no window where they are open),
   * inside the caller's transaction when there is one. Answers how many documents keep their lists.
   */
  carry(src: Dataset, dst: Dataset | null, ids: Iterable<string> | null, opts: { dryRun?: boolean } = {}): number {
    const rows = this.rows(src)
    if (!rows.size) return 0
    const lists = new Map<string, { general: GeneralAccess; people: Map<string, AccessLevel> }>()
    if (!ids) for (const [id, l] of rows) lists.set(id, { general: l.general, people: new Map(l.people) })
    else {
      const map = this.restricted(src)
      for (const id of new Set([...ids].map((x) => baseOf(x)))) {
        const held = map.get(id)
        if (!held?.length) continue
        const own = rows.get(id)
        const people = new Map<string, AccessLevel>()
        if (own) for (const [u, lv] of own.people) people.set(u, lv)
        else for (const l of held) for (const u of l.people.keys()) { const lv = levelIn(held, u); if (lv) people.set(u, lv) }
        lists.set(id, { general: own ? own.general : generalOf(held), people })
      }
    }
    if (opts.dryRun || !dst || !lists.size) return lists.size
    const db = this.app.admin.db
    const now = nowIso()
    runTx(db, () => {
      for (const [id, { general, people }] of lists) {
        stmt(db, 'INSERT INTO restricted_documents (project_id, dataset_id, doc_id, restricted_by, created_at, general_access) VALUES (?,?,?,?,?,?) ON CONFLICT (dataset_id, doc_id) DO UPDATE SET general_access = excluded.general_access').run(dst.projectId, dst.id, id, 'system', now, general)
        stmt(db, 'DELETE FROM document_access WHERE dataset_id = ? AND doc_id = ?').run(dst.id, id)
        for (const [u, lv] of people) stmt(db, 'INSERT INTO document_access (project_id, dataset_id, doc_id, user_id, level, added_by, created_at) VALUES (?,?,?,?,?,?,?)').run(dst.projectId, dst.id, id, u, lv, 'system', now)
      }
    })
    return lists.size
  }

  /**
   * TES-850: a dataset's lists for a snapshot, read in the same tick as its documents: every stored list (deleted
   * documents' too), and for a page that only inherits a list the list it holds then (`inherited`), so a restore that
   * brings it back without the page above it keeps it restricted. People carry their email: another server (a copy to
   * another server) finds its own accounts by it.
   */
  snapshotOf(ds: Dataset): SnapshotAccessList[] {
    const rows = this.rows(ds)
    if (!rows.size) return []
    const out: SnapshotAccessList[] = []
    const person = (u: string, level: AccessLevel) => ({ user: u, email: this.app.admin.userById(u)?.email ?? null, level })
    for (const [id, l] of rows) out.push({ id, general: nameOf(l.general), people: [...l.people].map(([u, lv]) => person(u, lv)) })
    for (const [id, lists] of this.#ownLists(ds)) {
      if (rows.has(id)) continue
      const people = new Map<string, AccessLevel>()
      for (const l of lists) for (const u of l.people.keys()) { const lv = levelIn(lists, u); if (lv) people.set(u, lv) }
      out.push({ id, general: nameOf(generalOf(lists)), people: [...people].map(([u, lv]) => person(u, lv)), inherited: true })
    }
    return out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  }

  /**
   * TES-850: a snapshot restore (also a copy from another server) brings back the lists of the documents it restores,
   * before they are written (no moment they are open). A document that has a list in `dst` now keeps it; so does one
   * that exists there now when the snapshot is of this same dataset (its list, or the lack of one, belongs to it: a
   * restore never brings back an old list). An `inherited` list becomes the document's own only when it would not
   * hold one after the restore (the page above it is not restored or is open). People are found by user id with the
   * same email, else by email; someone without an account here is left out (`dropped`). A restricted list is applied
   * only to a document that is private after the restore. Answers how many documents got a list. A dry run passes
   * `dst` null for a dataset the restore would create, and `schema` when the restore would change the schema.
   */
  restoreLists(projectId: string, dst: Dataset | null, lists: unknown, o: { docs: Doc[]; only?: Set<string> | null; same: boolean; dryRun?: boolean; schema?: SchemaIndex }): { lists: number; dropped: number; skipped: number } {
    const res = { lists: 0, dropped: 0, skipped: 0 }
    if (!Array.isArray(lists) || !lists.length) return res
    const schema = o.schema ?? this.app.schemas.get(projectId)
    const inherits = (t: string) => isTreeDef(schema.get(t))
    const priv = privacyOf(schema)
    const next = new Map(o.docs.map((d) => [d._id, d]))
    const current: ReadonlyMap<string, Doc> = dst ? this.app.store.load(dst) : new Map()
    const have: DatasetAccess = dst ? this.rows(dst) : new Map()
    const restored = (id: string) => (next.has(id) || next.has(`drafts.${id}`)) && (!o.only || o.only.has(id))
    const userOf = (p: { user?: unknown; email?: unknown }): string | null => {
      const byId = typeof p.user === 'string' ? this.app.admin.userById(p.user) : null
      if (byId && (typeof p.email !== 'string' || !p.email || byId.email.toLowerCase() === p.email.toLowerCase())) return byId.id
      return typeof p.email === 'string' && p.email ? this.app.admin.userByEmail(p.email)?.id ?? null : null
    }
    const plan = new Map<string, { general: GeneralAccess; people: Map<string, AccessLevel>; inherited: boolean; dropped: number }>()
    for (const x of lists as unknown[]) {
      const l = x as { id?: unknown; general?: unknown; people?: unknown; inherited?: unknown }
      if (!l || typeof l.id !== 'string' || !l.id) continue
      const general = l.general === 'restricted' ? 'none' : isGeneralAccess(l.general) ? l.general : null
      if (!general || !restored(l.id) || have.has(l.id)) continue
      if (o.same && (current.has(l.id) || current.has(`drafts.${l.id}`))) continue
      const people = new Map<string, AccessLevel>()
      let dropped = 0
      for (const p of Array.isArray(l.people) ? l.people as { user?: unknown; email?: unknown; level?: unknown }[] : []) {
        if (!p || !isAccessLevel(p.level)) continue
        const u = userOf(p)
        if (u) people.set(u, p.level)
        else dropped++
      }
      plan.set(l.id, { general, people, inherited: l.inherited === true, dropped })
    }
    // Inherited lists: only where the restored tree would not hold one (rows after the restore: today's and the planned own lists).
    const after: Map<string, AccessList> = new Map(have)
    for (const [id, l] of plan) if (!l.inherited) after.set(id, { id, ...l })
    const get = (id: string) => next.get(id) ?? (o.only ? current.get(id) : undefined)
    for (const [id, l] of [...plan]) {
      if (!l.inherited) continue
      const held = listsOf(id, get, after, inherits)
      if (l.general === 'none' ? hidesReads(held) : held.length) plan.delete(id)
    }
    for (const [id, l] of [...plan]) {
      if (l.general !== 'none') continue
      const versions = [next.get(id), next.get(`drafts.${id}`)].filter((d): d is Doc => !!d)
      if (versions.some((d) => !isPrivateDoc(d, priv))) { plan.delete(id); res.skipped++ }
    }
    res.lists = plan.size
    for (const l of plan.values()) res.dropped += l.dropped
    if (o.dryRun || !plan.size || !dst) return res
    const db = this.app.admin.db
    const now = nowIso()
    runTx(db, () => {
      for (const [id, { general, people }] of plan) {
        stmt(db, 'INSERT INTO restricted_documents (project_id, dataset_id, doc_id, restricted_by, created_at, general_access) VALUES (?,?,?,?,?,?) ON CONFLICT (dataset_id, doc_id) DO NOTHING').run(dst.projectId, dst.id, id, 'system', now, general)
        for (const [u, lv] of people) stmt(db, 'INSERT INTO document_access (project_id, dataset_id, doc_id, user_id, level, added_by, created_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT (dataset_id, doc_id, user_id) DO NOTHING').run(dst.projectId, dst.id, id, u, lv, 'system', now)
      }
    })
    return res
  }

  /** Forget a document's access for good (the Trash purges it, or its dataset is emptied). */
  purge(ds: Dataset, ids: string[]) {
    for (const id of ids) {
      stmt(this.app.admin.db, 'DELETE FROM document_access WHERE dataset_id = ? AND doc_id = ?').run(ds.id, baseOf(id))
      stmt(this.app.admin.db, 'DELETE FROM restricted_documents WHERE dataset_id = ? AND doc_id = ?').run(ds.id, baseOf(id))
    }
  }

  #readable(ctx: Ctx, id: string): { base: string; doc: Doc } {
    if (typeof id !== 'string' || !id) throw badRequest('id is required')
    const base = baseOf(id)
    this.app.content.assertReadable(ctx, base)
    const raw = this.app.store.load(ctx.ds)
    const doc = raw.get(`drafts.${base}`) ?? raw.get(base)
    if (!doc) throw documentNotFound(base)
    return { base, doc }
  }

  /**
   * A schema change may not open restricted documents: their type must stay private-capable (private, or with
   * per-document visibility), and a page tree whose pages inherit a restriction or a lock must stay a page tree.
   */
  guardSchema(projectId: string, next: SchemaIndex): void {
    if (!this.any(projectId)) return
    const can = privacyOf(next).any
    const bad = new Map<string, number>()
    for (const ds of this.app.admin.datasets(projectId)) {
      const rows = this.rows(ds)
      if (!rows.size) continue
      const raw = this.app.store.load(ds)
      for (const [id, lists] of this.#ownLists(ds)) { // TES-850: derived lists follow the entries' citations, not the schema
        const type = (raw.get(`drafts.${id}`) ?? raw.get(id))?._type ?? this.app.store.trashItem(ds, id)?.type
        if (!type) continue
        const inherited = !rows.has(id) || lists.some((l) => l.id !== id)
        if ((hidesReads(lists) && !can.has(type)) || (inherited && !isTreeDef(next.get(type)))) bad.set(type, (bad.get(type) ?? 0) + 1)
      }
    }
    if (!bad.size) return
    const list = [...bad].map(([t, n]) => `${t} (${n})`).join(', ')
    throw new SepareError(409, 'restricted_documents_in_type', `The change would open restricted or locked documents: ${list}`, {
      details: { types: Object.fromEntries(bad) },
      hint: 'Keep these types private-capable (visibility "private" or perDocumentVisibility) and their page trees, or open or unlock the documents first: PATCH /p/<project>/v1/access/<dataset>/<id> { "restricted": false } (MCP unshare_document)',
    })
  }

  /** May the document have a list at all (restricted or locked)? */
  #usable(ctx: Ctx, doc: Doc): { ok: true } | { ok: false; reason: string } {
    if (ASSET_TYPES.has(doc._type) || doc._type.startsWith('separe.')) return { ok: false, reason: 'Files follow the documents that use them' }
    if (isNoteType(doc._type)) return { ok: false, reason: 'Notes have their own sharing (personal or shared)' }
    if (isTemplate(doc)) return { ok: false, reason: 'Templates are for everyone who creates documents' }
    // Security review S1: Submissions (the list, CSV and the inbox) read a form's submissions by type, not one by one.
    if (this.app.schemas.get(ctx.project.id).get(doc._type)?.form) return { ok: false, reason: 'Form submissions follow the access of their form (Submissions)' }
    return { ok: true }
  }

  /** May the document be restricted (it must be able to be private)? A lock needs nothing of the kind. */
  #privateCapable(ctx: Ctx, doc: Doc): { ok: true } | { ok: false; reason: string } {
    if (!privacyOf(this.app.schemas.get(ctx.project.id)).any.has(doc._type)) return { ok: false, reason: `"${doc._type}" documents are always public: the type is not private and has no per-document visibility` }
    return { ok: true }
  }

  /**
   * TES-852: why the caller may not act on a document at `need` (comment or edit), or null when they may: 404 when they
   * may not read it, 403 document_locked on a locked document, 403 document_view_only on a restricted one. For paths
   * outside the write pipeline (releases, schedules, comments); the pipeline asks checkWrite.
   */
  refusal(ctx: Pick<Ctx, 'access' | 'ds' | 'project'>, doc: Doc, need: 'comment' | 'edit'): SepareError | null {
    if (seesAllRestricted(ctx.access) || !this.any(ctx.project.id)) return null
    const lists = this.listsOf(ctx.ds, doc)
    const level = levelOfAll(lists, sharingCapOf(ctx.access))
    if (atLeast(level, need)) return null
    const id = baseOf(doc._id)
    if (!level) return documentNotFound(id)
    if (isLock(lists)) return documentLocked(id, level, lists, false, need)
    if (need === 'comment') return new SepareError(403, 'document_view_only', `You may read ${id} but not comment on it`, { details: { documentId: id, id, level },
      hint: 'Someone with full access to the document can give you the comment level (GET …/access/<dataset>/<id> lists them)' })
    return viewOnly(id, level)
  }

  /**
   * TES-852: the scheduler publishes what a person scheduled. When a schedule or a scheduled release runs, the person
   * (or token) who made it must still be allowed to edit each restricted or locked document it changes; else it fails
   * with their refusal, as their own publish would.
   */
  assertScheduled(ctx: Ctx, ids: Iterable<string>, by: string | null | undefined): void {
    if (!this.any(ctx.project.id)) return
    const raw = this.app.store.load(ctx.ds)
    let who: Access | null | undefined
    for (const id of ids) {
      const base = baseOf(id)
      const doc = raw.get(`drafts.${base}`) ?? raw.get(base)
      if (!doc || !this.listsOf(ctx.ds, doc).length) continue
      who ??= this.#accessOf(ctx.project.id, by)
      const as: Access = who ?? { principal: { kind: 'anonymous' }, projectId: ctx.project.id, perms: new Set(), datasets: null, types: ctx.access.types, author: by ?? 'anonymous' }
      const no = this.refusal({ ...ctx, access: as }, doc, 'edit')
      if (no) throw no
    }
  }

  /** The access of the person or token an author id names (who made a schedule), or null when it is gone or disabled. */
  #accessOf(projectId: string, author: string | null | undefined): Access | null {
    if (!author) return null
    const u = this.app.admin.userById(author)
    if (u) return u.status === 'disabled' ? null : this.app.identity.access({ kind: 'user', user: u }, projectId)
    const t = this.app.admin.tokens(projectId).find((x) => x.id === author)
    return t ? this.app.identity.access({ kind: 'token', token: t, via: 'api' } as Principal, projectId) : null
  }

  #userId(ref: string): string {
    if (ref.includes('@')) {
      const u = this.app.admin.userByEmail(ref)
      if (!u) throw new SepareError(404, 'user_not_found', `No account with the email ${ref}`, { hint: 'Invite the person to the project first (Settings › Members), then share the document with them' })
      return u.id
    }
    return ref
  }

  /** A person who may be invited: an account that reads private content of the dataset (a project member, an organization administrator). */
  /**
   * The people the caller may invite to a document (the Studio's picker): project members and organization
   * administrators who read the dataset and the document's type, minus those already on its list. Only for callers
   * who may change its access (full, or project admins). Emails only for Studio sessions (src/content/people.ts).
   */
  candidates(ctx: Ctx, id: string, q = ''): { people: { id: string; name: string; email?: string }[] } {
    const info = this.describe(ctx, id)
    if (!info.canManage && !info.canRestrict && !info.canLock) throw sharingForbidden(info.id)
    // TES-852: a locked document is read by everyone who reads its type; a restricted one needs its private content.
    const reads = info.locked ? 'any' : 'private'
    const on = new Set(info.people.map((p) => p.userId))
    const words = q.trim().toLowerCase()
    const people = mentionable(this.app, ctx.project, ctx.access, (u) => {
      if (on.has(u.id) || u.status === 'disabled') return false
      const a = this.app.identity.access({ kind: 'user', user: u }, ctx.project.id)
      // Project admins always open it: they are not offered.
      return !seesAllRestricted(a) && can(a, 'content:read', ctx.ds.name) && this.app.content.canReadType({ ...ctx, access: a }, info.type, reads)
    }).filter((p) => !words || `${p.name} ${p.email ?? ''}`.toLowerCase().includes(words))
    return { people: people.slice(0, 50) }
  }

  #member(ctx: Ctx, ref: string): string {
    const id = this.#userId(ref)
    const user = this.app.admin.userById(id)
    const reads = user && user.status !== 'disabled' && can(this.app.identity.access({ kind: 'user', user }, ctx.project.id), 'content:read', ctx.ds.name)
    if (!reads) throw new SepareError(422, 'not_a_member', `${ref} cannot read this project's content`, { details: { user: ref },
      hint: 'Share documents with members of the project who read content (Settings › Members); invite the person first' })
    return id
  }

  #person(userId: string, level: AccessLevel, emails: boolean): AccessPerson {
    const u = this.app.admin.userById(userId)
    return { userId, name: u?.name || (emails ? u?.email : null) || 'Former member', ...(emails && u ? { email: u.email } : {}), level }
  }

  /** The read rule as the content views use it (ContentViews.sharing). */
  rule(): SharingRule {
    return {
      any: (projectId) => this.any(projectId),
      hidden: (ctx) => this.hidden(ctx),
      allows: (ctx, doc, need = 'view') => (seesAllRestricted(ctx.access) || !this.any(ctx.project.id) ? true : atLeast(this.levelOn(ctx, doc), need)),
      checkWrite: (ctx, ids, before, after, isPrivate) => this.checkWrite(ctx, ids, before, after, isPrivate),
      copy: (ctx, copies) => this.copy(ctx, copies),
      hidesReads: (ctx, doc) => this.any(ctx.ds.projectId) && this.hidesReads(ctx.ds, doc),
    }
  }
}

const EMPTY = new Map<string, AccessList[]>()

export interface AccessPerson { userId: string; name: string; email?: string; level: AccessLevel }
/** TES-852: who edits a document again when it is unlocked (up to five names). */
export interface EditBack { count: number; names: string[] }
export interface ListedDocument { id: string; type: string; own: boolean; inheritedFrom: string | null; level: AccessLevel; restricted: boolean; locked: boolean; generalAccess: GeneralAccessName; canEdit: boolean }
export interface AccessInfo {
  id: string; type: string
  /** The document is shared with chosen people only (its own list, or one it inherits from a page above it). */
  restricted: boolean
  /** TES-852: everyone reads it by their role, only its people with edit or full (and project admins) change it. */
  locked: boolean
  /** TES-852: what everyone not on its list may do: 'restricted' (nothing), 'view', 'comment'; null without a list. */
  generalAccess: GeneralAccessName | null
  /** The list is the document's own (false: inherited from `inheritedFrom`, or not restricted). */
  own: boolean
  inheritedFrom: string | null
  people: AccessPerson[]
  /** The caller's level ('full' for project admins and documents without a list). */
  level: AccessLevel
  /** The level allows changing it (the role decides the rest). */
  canEdit: boolean
  admins: string
  canManage: boolean
  canRestrict: boolean
  /** TES-852: may the caller lock it (give it a list with general access view or comment)? */
  canLock: boolean
  unavailable?: string
  /** Why it cannot be restricted (it can still be locked). */
  restrictUnavailable?: string
}
export interface AccessInput { restricted?: unknown; generalAccess?: unknown; add?: unknown; remove?: unknown; dryRun?: unknown }

/** The general access of a set of lists: 'none' when one restricts, else the lowest of their locks. */
export const generalOf = (lists: readonly AccessList[]): GeneralAccess => (hidesReads(lists) ? 'none' : lists.some((l) => l.general === 'view') ? 'view' : 'comment')

function parseGeneral(v: unknown): GeneralAccess | undefined {
  if (v === undefined || v === null) return undefined
  if (v === 'restricted' || v === 'none') return 'none'
  if (v === 'view' || v === 'comment') return v
  throw new SepareError(400, 'invalid_general_access', `Unknown general access ${JSON.stringify(v)}`, { hint: 'generalAccess: "restricted" (only the list opens it), "view" or "comment" (everyone reads it, only the list edits it: a lock)' })
}

function parsePeople(v: unknown): { user: string; level: AccessLevel }[] {
  if (v === undefined || v === null) return []
  if (!Array.isArray(v) || v.length > 200) throw badRequest('add must be a list of at most 200 { user, level }', undefined, 'add: [{ "user": "<user id or email>", "level": "view" | "comment" | "edit" | "full" }]')
  return v.map((x) => {
    const o = x as { user?: unknown; level?: unknown }
    if (!o || typeof o !== 'object' || typeof o.user !== 'string' || !o.user || o.user.length > 320) throw badRequest('Each person needs user (a user id or an email)', undefined, 'add: [{ "user": "usr_…", "level": "edit" }]')
    const level = o.level ?? 'view'
    if (!isAccessLevel(level)) throw new SepareError(400, 'invalid_access_level', `Unknown level ${JSON.stringify(level)}`, { hint: 'Levels: view, comment, edit, full' })
    return { user: o.user, level }
  })
}

function parseRemove(v: unknown): string[] {
  if (v === undefined || v === null) return []
  if (!Array.isArray(v) || v.length > 200 || v.some((x) => typeof x !== 'string' || !x || x.length > 320)) throw badRequest('remove must be a list of at most 200 user ids or emails', undefined, 'remove: ["usr_…"]')
  return v as string[]
}


/** 403: the caller's level on a restricted document is view or comment. */
export function viewOnly(id: string, level: AccessLevel) {
  return new SepareError(403, 'document_view_only', `You can ${level === 'comment' ? 'view and comment on' : 'view'} ${id}, not edit it`, { details: { id, level },
    hint: 'This document is shared with you at the ' + level + ' level. Ask someone with full access to raise it to edit (Share in the editor, or share_document)' })
}

/**
 * TES-852: 403 document_locked: the caller reads a locked document (or would put a page inside a locked section) but
 * may not change it (`need` edit), or may not comment on it (`need` comment, general access view).
 */
export function documentLocked(id: string, level: AccessLevel, lists: readonly AccessList[], section = false, need: 'edit' | 'comment' = 'edit') {
  const from = lists.find((l) => l.id !== id)?.id ?? null
  const message = section ? `${id} would be inside a locked section you cannot edit` : need === 'comment' ? `${id} is locked: you can view it, not comment on it` : `${id} is locked: you can ${level === 'comment' ? 'view and comment on' : 'view'} it, not change it`
  return new SepareError(403, 'document_locked', message, { details: { id, level, ...(from ? { lockedBy: from } : {}) },
    hint: `Only the people on its Share list with Can edit or Full access, and project admins, change it${from ? ` (the lock is on ${from})` : ''}. Ask someone with full access to it or a project admin to give you Can edit (Share in the editor, or share_document), or to unlock it. A token without a person never edits a locked document: use the agent credential of a person who may` })
}

/** 403: changing who may read a restricted document needs `full` on it. */
export function sharingForbidden(id: string, why = 'Changing who may read it needs full access') {
  return new SepareError(403, 'sharing_forbidden', `${why}: ${id} is restricted`, { details: { id, required: 'full' },
    hint: 'Ask someone with full access to the document, or a project admin, to change its access (Share in the editor, or share_document)' })
}

/** 409: a restricted document must stay private. */
export function restrictedPublic(id: string) {
  return new SepareError(409, 'restricted_document_public', `${id} is restricted: it cannot be public`, { details: { id },
    hint: 'A restricted document is private. Open it to every member first (Share › Open to all members, or unshare_document { restricted: false }), then change its visibility' })
}
const NONE: ReadonlySet<string> = new Set()

/** Install the rule on the content service (App start). */
export function installSharing(app: App): SharingService {
  const svc = new SharingService(app)
  app.content.sharing = svc.rule()
  app.schemas.hooks.guards.add('sharing', (projectId, next) => svc.guardSchema(projectId, next))
  return svc
}
