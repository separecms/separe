// TES-556: restricted documents, the service. The rows (migration 080) are read through the admin store's read cache
// (both tables are tracked: a change by any process drops it), and turned into the one read rule the content views ask
// (ContentViews.sharing, src/content/views.ts): which documents of a dataset a caller may not read (`hidden`), and the
// caller's level on one document (`levelOn`). The model and its rules are in ./model.ts.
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
import { restrictedIn, listWalker, listsOf, listsKey, levelIn, atLeast, type AccessLevel, type AccessList, type DatasetAccess } from './model.ts'

interface Row { doc_id: string; user_id: string | null; level: AccessLevel | null }
interface Loaded { sig: string; rows: [string, [string, AccessLevel][]][] }

/** May the caller read and manage every restricted document (project admins, the server's own work)? */
export const seesAllRestricted = (a: Access): boolean => can(a, 'admin')

export class SharingService {
  app: App
  /** Rows as maps, by the signature of what was loaded (the read cache hands out frozen arrays). */
  #maps = new Map<string, DatasetAccess>()
  /** Restricted documents of a dataset (own lists and inherited ones), by dataset id: for one content generation and one signature. */
  #restricted = new Map<string, { key: string; map: Map<string, AccessList[]>; hidden: Map<string, ReadonlySet<string>> }>()

  constructor(app: App) { this.app = app }

  /** The rows of a dataset (restricted base id → people), through the read cache. */
  rows(ds: Pick<Dataset, 'id'>): DatasetAccess {
    const loaded = this.app.admin.cache.get(`sharing:${ds.id}`, () => this.#load(ds.id))
    let m = this.#maps.get(`${ds.id}|${loaded.sig}`)
    if (!m) {
      m = new Map(loaded.rows.map(([id, people]) => [id, { id, people: new Map(people) }]))
      if (this.#maps.size > 256) this.#maps.clear()
      this.#maps.set(`${ds.id}|${loaded.sig}`, m)
    }
    return m
  }

  #load(dsId: string): Loaded {
    const rows = stmt(this.app.admin.db, `SELECT r.doc_id AS doc_id, a.user_id AS user_id, a.level AS level FROM restricted_documents r
      LEFT JOIN document_access a ON a.dataset_id = r.dataset_id AND a.doc_id = r.doc_id WHERE r.dataset_id = ? ORDER BY r.doc_id, a.user_id`).all(dsId) as unknown as Row[]
    const by = new Map<string, [string, AccessLevel][]>()
    for (const r of rows) {
      let l = by.get(r.doc_id)
      if (!l) by.set(r.doc_id, (l = []))
      if (r.user_id && r.level) l.push([r.user_id, r.level])
    }
    const out = [...by.entries()]
    return { sig: JSON.stringify(out), rows: out }
  }

  /** Does the project have any restricted document (any dataset)? The fast path of every reader: usually false. */
  any(projectId: string): boolean {
    return this.app.admin.cache.get(`sharing:any:${projectId}`, () => !!stmt(this.app.admin.db, 'SELECT 1 AS x FROM restricted_documents WHERE project_id = ? LIMIT 1').get(projectId))
  }

  /** The restricted documents of a dataset with the lists each is held to (own or inherited), cached per generation. */
  restricted(ds: Dataset): Map<string, AccessList[]> {
    const rows = this.rows(ds)
    if (!rows.size) return EMPTY
    const schema = this.app.schemas.get(ds.projectId)
    const key = `${this.app.store.generation(ds)}|${this.app.admin.cache.get(`sharing:${ds.id}`, () => this.#load(ds.id)).sig}|${schema.version}`
    const hit = this.#restricted.get(ds.id)
    if (hit && hit.key === key) return hit.map
    const inherits = (t: string) => isTreeDef(schema.get(t))
    const raw = this.app.store.load(ds)
    const map = restrictedIn(raw.values(), rows, inherits)
    // Deleted documents stay restricted (their activity, Trash rows and notifications): their own list, and for a page of
    // a tree type in the Trash what its last versions inherit along their parents in today's tree.
    for (const [id, l] of rows) if (!map.has(id)) map.set(id, [l])
    let walk: ((d: Doc) => AccessList | null) | undefined
    for (const id of this.app.store.trashIds(ds)) {
      if (map.has(id) || raw.has(id) || raw.has(`drafts.${id}`)) continue
      const row = this.app.store.trashItem(ds, id)
      if (!row || !inherits(row.type)) continue
      walk ??= listWalker((x) => raw.get(x), rows)
      const lists = [...new Set([row.published, row.draft].map((d) => (d ? walk!(d) : null)).filter((x): x is AccessList => !!x))]
      if (lists.length) map.set(id, lists)
    }
    this.#restricted.set(ds.id, { key, map, hidden: new Map() })
    return map
  }

  /** The lists a document is held to: its base id's (every stored version), and for a version that is not stored (a
   *  revision, a release version, a Trash item) also what it inherits along its own parents in today's tree. */
  listsOf(ds: Dataset, doc: Doc): AccessList[] {
    const rows = this.rows(ds)
    if (!rows.size) return []
    const base = baseOf(doc._id)
    const live = this.restricted(ds).get(base) ?? []
    const raw = this.app.store.load(ds)
    if (raw.get(doc._id) === doc || !isTreeDef(this.app.schemas.get(ds.projectId).get(doc._type))) return live
    const l = listWalker((id) => raw.get(id), rows)(doc)
    return l && !live.includes(l) ? [...live, l] : live
  }

  /** The caller's level on a document: 'full' for admins and documents that are not restricted, null for no access. */
  levelOn(ctx: Pick<Ctx, 'access' | 'ds'>, doc: Doc): AccessLevel | null {
    if (seesAllRestricted(ctx.access)) return 'full'
    return levelIn(this.listsOf(ctx.ds, doc), personOf(ctx.access))
  }

  /** The base ids of a dataset the caller may not read (empty for admins and datasets without restrictions). */
  hidden(ctx: Pick<Ctx, 'access' | 'ds' | 'project'>): ReadonlySet<string> {
    if (seesAllRestricted(ctx.access) || !this.any(ctx.project.id)) return NONE
    const map = this.restricted(ctx.ds)
    if (!map.size) return NONE
    const person = personOf(ctx.access)
    const entry = this.#restricted.get(ctx.ds.id)!
    const k = person ?? ''
    let out = entry.hidden.get(k)
    if (!out) {
      const s = new Set<string>()
      for (const [id, lists] of map) if (levelIn(lists, person) === null) s.add(id)
      if (entry.hidden.size > 512) entry.hidden.clear()
      entry.hidden.set(k, (out = s))
    }
    return out
  }

  /** SharingRule.copy: inside the write's transaction (no transaction of its own). */
  copy(ctx: Pick<Ctx, 'access' | 'ds' | 'project'>, copies: { to: string; from: Doc }[]): void {
    const db = this.app.admin.db
    const now = new Date().toISOString()
    const by = personOf(ctx.access) ?? ctx.access.author ?? 'system'
    for (const { to, from } of copies) {
      const lists = this.listsOf(ctx.ds, from)
      if (!lists.length) continue
      // Who reads the source reads the copy, each at their level on the source (the lowest across its lists).
      const people = new Map<string, AccessLevel>()
      for (const l of lists) for (const u of l.people.keys()) { const lv = levelIn(lists, u); if (lv) people.set(u, lv) }
      stmt(db, 'INSERT INTO restricted_documents (project_id, dataset_id, doc_id, restricted_by, created_at) VALUES (?,?,?,?,?) ON CONFLICT (dataset_id, doc_id) DO NOTHING').run(ctx.project.id, ctx.ds.id, to, by, now)
      for (const [u, lv] of people) {
        stmt(db, 'INSERT INTO document_access (project_id, dataset_id, doc_id, user_id, level, added_by, created_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT (dataset_id, doc_id, user_id) DO NOTHING').run(ctx.project.id, ctx.ds.id, to, u, lv, by, now)
      }
    }
  }

  /** The write pipeline's check (SharingRule.checkWrite, src/content/types.ts). */
  checkWrite(ctx: Ctx, ids: Iterable<string>, before: (id: string) => Doc | undefined, after: (id: string) => Doc | undefined, isPrivate: (d: Doc) => boolean): void {
    const rows = this.rows(ctx.ds)
    if (!rows.size) return
    const schema = this.app.schemas.get(ctx.project.id)
    const inherits = (t: string) => isTreeDef(schema.get(t))
    const admin = seesAllRestricted(ctx.access)
    const person = personOf(ctx.access)
    const walkAfter = listWalker(after, rows)
    const bases = new Set<string>()
    for (const id of ids) {
      bases.add(baseOf(id))
      // A restricted version stays private, whoever writes it: its own list, or the one it inherits along its own tree.
      const d = after(id)
      if (d && (rows.has(baseOf(id)) || (inherits(d._type) && walkAfter(d))) && !isPrivate(d)) throw restrictedPublic(baseOf(id))
    }
    if (admin) return
    for (const base of bases) {
      const was = listsOf(base, before, rows, inherits)
      const now = listsOf(base, after, rows, inherits)
      const gone = !after(base) && !after(`drafts.${base}`)
      if (was.length) {
        const level = levelIn(was, person)
        if (!level) throw documentNotFound(base)
        if (!atLeast(level, 'edit')) throw viewOnly(base, level)
        if (!gone && listsKey(was) !== listsKey(now) && level !== 'full') throw sharingForbidden(base, 'This write would change who may read it (a move out of its restricted section, or a page below it made public)')
      }
      if (now.length && !atLeast(levelIn(now, person), 'edit')) {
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
    const shown = own ?? lists[0] ?? null
    const available = this.#available(ctx, doc)
    const showEmails = ctx.access.principal.kind !== 'token' || can(ctx.access, 'admin')
    const people = shown ? [...shown.people].map(([userId, lv]) => this.#person(userId, lv, showEmails)).sort((a, b) => ACCESS_LEVELS.indexOf(b.level) - ACCESS_LEVELS.indexOf(a.level) || a.name.localeCompare(b.name)) : []
    return {
      id: base, type: doc._type, restricted: lists.length > 0, own: !!own, inheritedFrom: !own && shown ? shown.id : null,
      people, level, admins: 'Project admins always have full access',
      canManage: level === 'full' && available.ok,
      canRestrict: !own && available.ok && can(ctx.access, 'content:publish', ctx.ds.name, doc._type) && (lists.length === 0 || level === 'full') && (!!personOf(ctx.access) || seesAllRestricted(ctx.access)),
      ...(available.ok ? {} : { unavailable: available.reason }),
    }
  }

  /** The documents of a dataset the caller reads that are restricted, with how (the badges of the Studio's lists). */
  list(ctx: Ctx): { dataset: string; documents: { id: string; type: string; own: boolean; inheritedFrom: string | null; level: AccessLevel }[] } {
    if (!can(ctx.access, 'content:read', ctx.ds.name)) throw forbidden('content:read')
    const out: { id: string; type: string; own: boolean; inheritedFrom: string | null; level: AccessLevel }[] = []
    const rows = this.rows(ctx.ds)
    if (rows.size) {
      const raw = this.app.store.load(ctx.ds)
      for (const [id, lists] of this.restricted(ctx.ds)) {
        const doc = raw.get(`drafts.${id}`) ?? raw.get(id)
        if (!doc || !this.app.content.canRead(ctx, doc)) continue
        const own = rows.has(id)
        out.push({ id, type: doc._type, own, inheritedFrom: own ? null : lists[0].id, level: this.levelOn(ctx, doc) ?? 'view' })
      }
    }
    out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    return { dataset: ctx.ds.name, documents: out }
  }

  /**
   * Change a document's access (PATCH …/access/:dataset/:id, share_document, unshare_document). `restricted: true`
   * restricts it (the caller and the people it inherited first, then `add`); `add` invites people or changes their
   * level; `remove` takes people off; `restricted: false` opens it to every member again (pages below a restricted
   * page then inherit that page's list again). Restricting needs content:publish on the type (like visibility);
   * every change of a restricted document's list needs full access to it.
   */
  update(ctx: Ctx, id: string, input: AccessInput): AccessInfo & { dryRun: boolean; changed: boolean; visibility?: 'private' } {
    const { base, doc } = this.#readable(ctx, id)
    const dryRun = input.dryRun === true
    if (input.restricted !== undefined && typeof input.restricted !== 'boolean') throw badRequest('restricted must be true or false', undefined, 'Send restricted: true to share the document with chosen people only, false to open it to every member')
    const add = parsePeople(input.add)
    const remove = parseRemove(input.remove)
    if (input.restricted === undefined && !add.length && !remove.length) throw badRequest('Nothing to change', undefined, 'Send add: [{ user, level }], remove: [user], or restricted: true | false')
    const available = this.#available(ctx, doc)
    if (!available.ok) throw new SepareError(422, 'sharing_not_available', available.reason, { details: { id: base, type: doc._type },
      hint: 'Only documents that can be private can be restricted: a private type, or a type with per-document visibility (perDocumentVisibility: true). Notes, files and templates have their own rules' })
    const rows = this.rows(ctx.ds)
    const own = rows.get(base) ?? null
    const lists = this.listsOf(ctx.ds, doc)
    const level = this.levelOn(ctx, doc)
    const me = personOf(ctx.access)
    const admin = seesAllRestricted(ctx.access)
    const restricting = !own && (input.restricted === true || add.length > 0)
    const opening = !!own && input.restricted === false
    if (!own && input.restricted === false) {
      if (remove.length) throw new SepareError(409, 'not_restricted', `${base} has no list of its own`, { details: { id: base, inheritedFrom: lists[0]?.id ?? null }, hint: lists.length ? `It is shared with the people of ${lists[0].id}: change that page's access` : 'It is open to every member already' })
      return { ...this.describe(ctx, base), dryRun, changed: false }
    }
    if (!own && remove.length && !restricting) throw new SepareError(409, 'not_restricted', `${base} has no list of its own`, { details: { id: base }, hint: lists.length ? `It is shared with the people of ${lists[0].id}: change that page's access, or restrict this page with its own list (restricted: true)` : 'Restrict it first (restricted: true, or add people)' })
    // Who may change it: full access to what applies now; restricting also needs the publish permission (it changes
    // who reads the document, like its visibility), and a person (a token without one could not read it afterwards).
    if (lists.length && level !== 'full') throw sharingForbidden(base)
    if (restricting || opening) {
      if (!can(ctx.access, 'content:publish', ctx.ds.name, doc._type)) throw forbidden('content:publish')
      if (!me && !admin) throw new SepareError(403, 'sharing_needs_person', 'Only a person (or a project admin) can restrict a document', { details: { id: base }, hint: 'A token without a person could not read the document afterwards. Use a member\'s session or their agent credential, or an admin token' })
    }
    // The list as the change leaves it.
    const next = new Map<string, AccessLevel>(own ? own.people : restricting ? (lists[0]?.people ?? []) : [])
    if (restricting && me) next.set(me, 'full')
    for (const p of add) {
      const user = this.#member(ctx, p.user)
      next.set(user, p.level)
    }
    for (const u of remove) next.delete(this.#userId(u))
    if (!opening && !admin && me && (own || restricting) && next.get(me) !== 'full' && ![...next.values()].includes('full')) {
      throw new SepareError(409, 'sharing_last_full', `${base} would have nobody with full access`, { details: { id: base }, hint: 'Keep at least one person with full access (or ask a project admin: admins always have full access)' })
    }
    // Restricting makes the document private (a restricted document never reaches the public), on every version.
    const type = this.app.schemas.get(ctx.project.id).get(doc._type)
    const versions = [this.app.store.load(ctx.ds).get(`drafts.${base}`), this.app.store.load(ctx.ds).get(base)].filter((d): d is Doc => !!d)
    const makePrivate = restricting && type?.perDocumentVisibility === true && versions.some((d) => (d as { _visibility?: unknown })._visibility !== 'private')
    // A dry run checks the visibility change now; a real one makes it in the transaction that writes the rows (below), so
    // no reader ever sees the document private but not yet restricted (the activity of that write included).
    if (makePrivate && dryRun) this.app.content.actions(ctx, [{ actionType: 'setVisibility', id: base, visibility: 'private' }], { dryRun })
    const priv = privacyOf(this.app.schemas.get(ctx.project.id))
    if (restricting && !makePrivate && versions.some((d) => !isPrivateDoc(d, priv))) throw new SepareError(422, 'sharing_not_available', `${base} is public and its type has no per-document visibility`, { details: { id: base }, hint: 'Make the type private, or turn on per-document visibility (perDocumentVisibility: true)' })
    const before = own ? [...own.people] : []
    const changed = restricting || opening || JSON.stringify([...next].sort()) !== JSON.stringify(before.sort())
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
        if (restricting) stmt(db, 'INSERT INTO restricted_documents (project_id, dataset_id, doc_id, restricted_by, created_at) VALUES (?,?,?,?,?) ON CONFLICT (dataset_id, doc_id) DO NOTHING').run(ctx.project.id, ctx.ds.id, base, by, now)
        stmt(db, 'DELETE FROM document_access WHERE dataset_id = ? AND doc_id = ?').run(ctx.ds.id, base)
        for (const [u, lv] of next) stmt(db, 'INSERT INTO document_access (project_id, dataset_id, doc_id, user_id, level, added_by, created_at) VALUES (?,?,?,?,?,?,?)').run(ctx.project.id, ctx.ds.id, base, u, lv, by, now)
      }
      if (makePrivate) this.app.content.actions(ctx, [{ actionType: 'setVisibility', id: base, visibility: 'private' }], { inTransaction: tx })
      else runTx(db, tx)
      const ref = documentRef(this.app, ctx, base)
      const action = restricting ? 'document_access.restricted' : opening ? 'document_access.opened' : 'document_access.updated'
      this.app.activity.record({ action, projectId: ctx.project.id, dataset: ctx.ds.name, actor: ctx.access, target: { type: 'document', id: base, label: ref.label }, docType: ref.type,
        summary: `${restricting ? 'Restricted' : opening ? 'Opened to every member' : 'Changed who has access to'} ${docName(ref.label, base)}`,
        details: { documentId: base, people: opening ? 0 : next.size, added: add.map((p) => this.#userId(p.user)), removed: remove.map((u) => this.#userId(u)) } })
    }
    if (dryRun) {
      const people = opening ? [] : [...next].map(([u, lv]) => this.#person(u, lv, true))
      return { ...this.describe(ctx, base), restricted: !opening && (restricting || !!own || lists.length > 0), own: !opening && (restricting || !!own), people, dryRun, changed, ...(makePrivate ? { visibility: 'private' as const } : {}) }
    }
    return { ...this.describe(ctx, base), dryRun, changed, ...(makePrivate ? { visibility: 'private' as const } : {}) }
  }

  /**
   * Dataset copy and promote (security review B2): the restricted documents that move to `dst` stay restricted there,
   * to the same people. `ids` null: a copy of the whole dataset, so the rows are copied as they are (pages below keep
   * inheriting). With ids (a promotion): each moving document restricted in `src` gets its list in `dst`; one that only
   * inherits gets its own list with the people it inherits (the target's tree may not hold the page it inherits from).
   * A document restricted in `dst` only stays restricted. Call it before the documents move (no window where they are
   * open), inside the caller's transaction when there is one. Answers how many documents keep their people.
   */
  carry(src: Dataset, dst: Dataset | null, ids: Iterable<string> | null, opts: { dryRun?: boolean } = {}): number {
    const rows = this.rows(src)
    if (!rows.size) return 0
    const lists = new Map<string, Map<string, AccessLevel>>()
    if (!ids) for (const [id, l] of rows) lists.set(id, new Map(l.people))
    else {
      const map = this.restricted(src)
      for (const id of new Set([...ids].map((x) => baseOf(x)))) {
        const held = map.get(id)
        if (!held?.length) continue
        const own = rows.get(id)
        const people = new Map<string, AccessLevel>()
        if (own) for (const [u, lv] of own.people) people.set(u, lv)
        else for (const l of held) for (const u of l.people.keys()) { const lv = levelIn(held, u); if (lv) people.set(u, lv) }
        lists.set(id, people)
      }
    }
    if (opts.dryRun || !dst || !lists.size) return lists.size
    const db = this.app.admin.db
    const now = nowIso()
    runTx(db, () => {
      for (const [id, people] of lists) {
        stmt(db, 'INSERT INTO restricted_documents (project_id, dataset_id, doc_id, restricted_by, created_at) VALUES (?,?,?,?,?) ON CONFLICT (dataset_id, doc_id) DO NOTHING').run(dst.projectId, dst.id, id, 'system', now)
        stmt(db, 'DELETE FROM document_access WHERE dataset_id = ? AND doc_id = ?').run(dst.id, id)
        for (const [u, lv] of people) stmt(db, 'INSERT INTO document_access (project_id, dataset_id, doc_id, user_id, level, added_by, created_at) VALUES (?,?,?,?,?,?,?)').run(dst.projectId, dst.id, id, u, lv, 'system', now)
      }
    })
    return lists.size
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
   * per-document visibility), and a page tree whose pages inherit a restriction must stay a page tree.
   */
  guardSchema(projectId: string, next: SchemaIndex): void {
    if (!this.any(projectId)) return
    const can = privacyOf(next).any
    const bad = new Map<string, number>()
    for (const ds of this.app.admin.datasets(projectId)) {
      const rows = this.rows(ds)
      if (!rows.size) continue
      const raw = this.app.store.load(ds)
      for (const [id, lists] of this.restricted(ds)) {
        const type = (raw.get(`drafts.${id}`) ?? raw.get(id))?._type ?? this.app.store.trashItem(ds, id)?.type
        if (!type) continue
        const inherited = !rows.has(id) || lists.some((l) => l.id !== id)
        if (!can.has(type) || (inherited && !isTreeDef(next.get(type)))) bad.set(type, (bad.get(type) ?? 0) + 1)
      }
    }
    if (!bad.size) return
    const list = [...bad].map(([t, n]) => `${t} (${n})`).join(', ')
    throw new SepareError(409, 'restricted_documents_in_type', `The change would open restricted documents: ${list}`, {
      details: { types: Object.fromEntries(bad) },
      hint: 'Keep these types private-capable (visibility "private" or perDocumentVisibility) and their page trees, or open the restricted documents first: PATCH /p/<project>/v1/access/<dataset>/<id> { "restricted": false } (MCP unshare_document)',
    })
  }

  #available(ctx: Ctx, doc: Doc): { ok: true } | { ok: false; reason: string } {
    if (ASSET_TYPES.has(doc._type) || doc._type.startsWith('separe.')) return { ok: false, reason: 'Files follow the documents that use them' }
    if (isNoteType(doc._type)) return { ok: false, reason: 'Notes have their own sharing (personal or shared)' }
    if (isTemplate(doc)) return { ok: false, reason: 'Templates are for everyone who creates documents' }
    // Security review S1: Submissions (the list, CSV and the inbox) read a form's submissions by type, not one by one.
    if (this.app.schemas.get(ctx.project.id).get(doc._type)?.form) return { ok: false, reason: 'Form submissions follow the access of their form (Submissions)' }
    if (!privacyOf(this.app.schemas.get(ctx.project.id)).any.has(doc._type)) return { ok: false, reason: `"${doc._type}" documents are always public: the type is not private and has no per-document visibility` }
    return { ok: true }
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
    if (!info.canManage && !info.canRestrict) throw sharingForbidden(info.id)
    const on = new Set(info.people.map((p) => p.userId))
    const words = q.trim().toLowerCase()
    const people = mentionable(this.app, ctx.project, ctx.access, (u) => {
      if (on.has(u.id) || u.status === 'disabled') return false
      const a = this.app.identity.access({ kind: 'user', user: u }, ctx.project.id)
      // Project admins always open it: they are not offered.
      return !seesAllRestricted(a) && can(a, 'content:read', ctx.ds.name) && this.app.content.canReadType({ ...ctx, access: a }, info.type, 'private')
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
    }
  }
}

const EMPTY = new Map<string, AccessList[]>()

export interface AccessPerson { userId: string; name: string; email?: string; level: AccessLevel }
export interface AccessInfo {
  id: string; type: string
  /** The document is shared with chosen people only (its own list, or one it inherits from a page above it). */
  restricted: boolean
  /** The list is the document's own (false: inherited from `inheritedFrom`, or not restricted). */
  own: boolean
  inheritedFrom: string | null
  people: AccessPerson[]
  /** The caller's level ('full' for project admins and documents that are not restricted). */
  level: AccessLevel
  admins: string
  canManage: boolean
  canRestrict: boolean
  unavailable?: string
}
export interface AccessInput { restricted?: unknown; add?: unknown; remove?: unknown; dryRun?: unknown }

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
  app.schemas.guardSchema = (projectId, next) => svc.guardSchema(projectId, next)
  return svc
}
