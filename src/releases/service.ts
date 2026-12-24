// TES-010: content releases and scheduled publishing, in the spirit of Sanity Content Releases.
//  - A release groups version documents: the content a document gets when the release publishes (or "unpublish").
//  - `release:<id>` perspectives lay versions over published (or drafts) for queries and previews.
//  - Publishing writes every version in one transaction through ContentService (validation, reference integrity,
//    history, webhooks, cache invalidation); scheduled releases publish from the in-process scheduler.
//  - Single documents can be scheduled to publish or unpublish without a release (document_schedules).
import { guardPrivateFields } from '../content/private-fields.ts' // TES-858
import { SCHEDULER_AUTHOR } from '../sharing/model.ts'
import { assertNotAiDestroy } from '../ai/runtime/scope.ts' // TES-551 (security review)
import { randomUUID } from 'node:crypto'
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/service.ts'
import { takenDown, type PublishedVersion, type ReviewOptions } from '../content/types.ts' // TES-584
import { applyPatch } from '../content/service.ts'
import { checkIfMatch } from '../content/field-hash.ts' // TES-434
import { localizedSet } from '../content/normalize.ts' // TES-519
import type { Doc } from '../query/index.ts'
import type { Dataset, Project, PreparedWrite, TrashReleaseVersion } from '../store/types.ts'
import type { ValidationResult } from '../schema/types.ts'
import { ASSET_TYPES } from '../schema/builtins.ts'
import { SepareError, clientError, documentNotFound } from '../lib/errors.ts'
import { newTxId, nowIso } from '../lib/ids.ts'
import { isObj, clone, type Obj } from '../lib/json.ts'
import { can, expand, limitsReads, reportedTypes, UNRESTRICTED, type Access, assertCan } from '../auth/permissions.ts'
import { NO_WRITE_SCOPES } from '../auth/write-scope.ts' // TES-583
import { assertActionInScope, assertInWriteScope, assertVersionChangeInScope, assertVersionInScope } from '../content/write-scope.ts'
import { privacyOf, isPrivateDoc, readsSubmissions, formSubmissionsForbidden } from '../content/visibility.ts'
import { ReleaseStore, type Planner, type WaitingCode, type DocumentSchedule, type Release, type ReleaseError, type ReleaseState, type ReleaseSummary, type ReleaseType, type ReleaseVersion } from './store.ts'
import { RELEASE_ID } from './perspective.ts'
import { plannerAccess, plannerOf, waitingView } from './planner.ts' // TES-981
import { diffDocuments } from './diff.ts'
import { activeFreeze } from '../content/freeze.ts' // TES-536
import { assertContentWritable } from '../content/gate.ts' // WS-G, TES-878: archived projects and frozen datasets are read-only
import { assertTypesUnlocked } from '../content/type-lock.ts' // TES-684
import { publishEmbargo, embargoed, type Embargo } from '../content/embargo.ts' // TES-559
import { registerRevisionPins } from '../content/retention.ts' // WS-R: retention never prunes revisions releases need
import { BASE_DOC_ID } from '../lib/names.ts'
import { correctionsField, correctionsNotEnabled, newCorrection, type Correction } from '../schema/corrections.ts' // TES-688: a note with a schedule
import { schedulingEnabled } from '../schema/dates.ts' // 0.29
import { documentRef } from '../activity/content.ts'
import { docName } from '../activity/summary.ts'
import { notifyPublishFailed } from '../email/notices.ts' // TES-530
import { documentTitle } from '../schema/title.ts'
import { stampOf } from '../ai/provenance.ts' // TES-560
import type { ActivityAction } from '../activity/actions.ts'
import { tasksView } from '../inbox/paths.ts' // TES-879
import { authorLabels } from '../identity/author-label.ts'

export type { Release, ReleaseVersion, DocumentSchedule, ReleaseState, ReleaseType, ReleaseSummary }

/** TES-291: versions per bulk call (consecutive version actions on one release, add_to_release). */
export const MAX_BULK_VERSIONS = 500
const TYPES: ReleaseType[] = ['asap', 'scheduled', 'undecided']
/** Ids that would shadow the static routes under /releases/:dataset/…. */
const RESERVED = new Set(['membership', 'documents', 'schedules'])
const OPEN: ReleaseState[] = ['active', 'scheduled']
const SCHEDULER = SCHEDULER_AUTHOR // TES-852: the sharing rule knows it (src/sharing/model.ts)

/** TES-770: the longest stored summary (characters). */
export const MAX_SUMMARY_CHARS = 8000
/** TES-770: a summary as a write sends it: its text, or the text with what its draft said (POST …/summary/draft). */
export type SummaryInput = string | null | { text: string; draftedAt?: string | null; model?: string | null; unreadable?: number }
/** TES-770: one document of a release as the summary reads it: what the release does to it and its notable field changes. */
export interface SummaryDocument {
  id: string; type: string; typeTitle: string; title: string
  change: 'added' | 'changed' | 'removed'
  fields: { path: string; label: string; op: 'added' | 'removed' | 'changed'; before?: string; after?: string }[]
  /** Changed fields left out of `fields` (the most notable come first: top-level text, then the rest). */
  moreFields: number
}
/** TES-770: what a release does, as the summary reads it (the reader's access): documents it could not read are only counted. */
export interface SummaryFacts {
  release: { id: string; title: string; description: string; state: ReleaseState; releaseType: ReleaseType; publishAt: string | null }
  documents: SummaryDocument[]
  /** Versions the reader cannot read (their type or a private document), or that did not load: counted, never named. */
  unreadable: number
  /** Readable documents left out because the release has more than MAX_SUMMARY_DOCUMENTS. */
  moreDocuments: number
}
/** TES-770: documents a summary reads, and fields per document. */
export const MAX_SUMMARY_DOCUMENTS = 60
const MAX_SUMMARY_FIELDS = 10
const SUMMARY_VALUE_CHARS = 240

/** TES-770: a field value for the summary, as one short line (Portable Text as its text). */
function shortValue(v: unknown): string {
  const blocks = Array.isArray(v) && v.length > 0 && v.every((b) => isObj(b) && b._type === 'block')
  const text = typeof v === 'string' ? v
    : blocks ? (v as Obj[]).map((b) => ((b.children as Obj[] | undefined) ?? []).map((c) => String(c.text ?? '')).join('')).join(' ')
    : JSON.stringify(v)
  const one = String(text ?? '').replace(/\s+/g, ' ').trim()
  return one.length > SUMMARY_VALUE_CHARS ? `${one.slice(0, SUMMARY_VALUE_CHARS - 1)}…` : one
}

/** TES-770: the stored summary of a write (null or an empty text removes it). */
function summaryOf(input: SummaryInput, prev: ReleaseSummary | null, author: string): ReleaseSummary | null {
  if (input === null) return null
  const o = typeof input === 'string' ? { text: input } : isObj(input) ? input : null
  if (!o || typeof o.text !== 'string') {
    throw new SepareError(400, 'bad_request', 'summary must be a text, null, or { text, draftedAt?, model?, unreadable? }', {
      hint: `Send the summary text (at most ${MAX_SUMMARY_CHARS} characters), or null to remove it. Draft one with POST …/releases/<dataset>/<id>/summary/draft (MCP draft_release_summary).` })
  }
  const text = o.text.trim()
  if (!text) return null
  if (text.length > MAX_SUMMARY_CHARS) throw new SepareError(422, 'summary_too_long', `A release summary holds at most ${MAX_SUMMARY_CHARS} characters`, { details: { length: text.length, max: MAX_SUMMARY_CHARS }, hint: 'Shorten the summary' })
  const drafted = typeof o.draftedAt === 'string' && !Number.isNaN(Date.parse(o.draftedAt))
  const unreadable = Number.isInteger(o.unreadable) && Number(o.unreadable) >= 0 ? Number(o.unreadable) : 0
  return {
    text,
    // A draft's facts come with it; an edit without them keeps those of the draft it edits.
    unreadable: drafted ? unreadable : prev?.unreadable ?? 0,
    draftedAt: drafted ? new Date(o.draftedAt as string).toISOString() : prev?.draftedAt ?? null,
    draftedBy: drafted ? author : prev?.draftedBy ?? null,
    model: drafted ? (typeof o.model === 'string' ? o.model.slice(0, 200) : null) : prev?.model ?? null,
    updatedAt: nowIso(), updatedBy: author,
  }
}

const services = new WeakMap<App, ReleaseService>()
/** The app's release service (created on first use; installs the perspective hooks). */
export function releases(app: App): ReleaseService {
  let s = services.get(app)
  if (!s) services.set(app, (s = new ReleaseService(app)))
  return s
}

// WS-Y (Y-08): release errors are shown to readers and sent in release.failed webhooks: never raw SQL/driver messages.
const errorOf = (e: unknown): ReleaseError => e instanceof SepareError
  ? { code: e.code, message: e.message, at: nowIso(), ...(e.details !== undefined ? { details: Array.isArray(e.details) ? e.details.slice(0, 20) : e.details } : {}) }
  : { ...clientError(e, 'release publish'), at: nowIso() } as ReleaseError

function isoTime(v: unknown, field: string): string {
  const t = typeof v === 'string' || typeof v === 'number' ? Date.parse(String(v)) : NaN
  if (!Number.isFinite(t)) throw new SepareError(422, 'invalid_date', `${field} must be an ISO date-time, e.g. 2026-12-01T09:00:00Z`, { hint: 'Send UTC (Z) or an explicit offset; timezone only records the zone it was picked in' })
  return new Date(t).toISOString()
}
function zone(v: unknown): string | null {
  if (v === undefined || v === null || v === '') return null
  try { new Intl.DateTimeFormat('en', { timeZone: String(v) }); return String(v) } catch {
    throw new SepareError(422, 'invalid_timezone', `Unknown time zone "${String(v)}"`, { hint: 'Use an IANA name such as Europe/Bratislava or America/New_York' })
  }
}

export interface VersionInput {
  /** Full content of the version (system fields are ignored). */
  document?: Obj
  /** Patch the version (created from `from` first when the document is not in the release yet). */
  patch?: { set?: Obj; unset?: string[]; setIfMissing?: Obj; inc?: Record<string, number>; dec?: Record<string, number>; insert?: { before?: string; after?: string; replace?: string; items: unknown[] } }
  /** Where a new version starts: the draft (default, falls back to published) or the published document. */
  from?: 'draft' | 'published'
  /** `unpublish` makes the release take the document offline. Default `upsert`. */
  action?: 'upsert' | 'unpublish'
  /** Type of a brand new document (not published or drafted yet). */
  type?: string
  /** Guard: the version's current `rev`. */
  ifRevisionID?: string
}

/** What the scheduler did with one plan; `waiting`: held back for a person (error: why). */
interface Ran { id: string; ok: boolean; error?: string; waiting?: true }

class ReleaseService {
  app: App
  store: ReleaseStore
  /** Called after release changes (scheduler pokes); set by the scheduler. */
  onScheduleChange?: () => void
  /** TES-281: release events (`release.published`, …) inside the transaction that makes them (automation triggers). */
  eventListeners: ((ctx: Ctx, op: string, release: Release, transactionId: string, versions: ReleaseVersion[]) => void)[] = []

  constructor(app: App) {
    this.app = app
    this.store = new ReleaseStore(app.admin.db)
    // Retention (WS-R): the base revision of every open version, and the revisions before and after a published
    // release (revert needs them) are never pruned.
    registerRevisionPins(app, { pinnedRevisions: (ds) => this.store.pinnedRevisions(ds.id) })
    // TES-519: a deleted document leaves its pending schedules and the open releases it was in.
    app.content.listen({ name: 'releases', drafts: true, inTransaction: false, run: (ctx, w) => this.#onCommit(ctx, w) })
    app.content.releases = {
      generation: (ds) => this.store.generation(ds.id),
      overrides: (ds, ids) => ids.map((id) => {
        if (!this.store.release(ds.id, id)) throw this.#missing(ds, id)
        const m = new Map<string, Doc | null>()
        for (const v of this.store.versions(ds.id, id)) m.set(v.documentId, v.action === 'unpublish' ? null : this.#overlayDoc(ds, v))
        return m
      }),
      staged: (ds, id) => this.store.versionsOf(ds.id, id).filter((v) => OPEN.includes(this.store.release(ds.id, v.releaseId)?.state as (typeof OPEN)[number])),
      holds: (ds, id) => this.store.schedules(ds.id, { documentId: id, states: ['scheduled'] }).length > 0
        || this.store.versionsOf(ds.id, id).some((v) => OPEN.includes(this.store.release(ds.id, v.releaseId)?.state as (typeof OPEN)[number])),
    }
  }

  #overlayDoc(ds: Dataset, v: ReleaseVersion): Doc {
    const pub = this.app.store.load(ds).get(v.documentId)
    return { ...(v.document ?? {}), _id: v.documentId, _type: v.type, _rev: v.rev, _originalId: `versions.${v.releaseId}.${v.documentId}`,
      _createdAt: pub?._createdAt ?? v.createdAt, _updatedAt: v.updatedAt } as Doc
  }

  #missing(ds: Dataset, id: string) {
    const open = this.store.list(ds.id, OPEN).slice(0, 10).map((r) => r.id)
    return new SepareError(404, 'release_not_found', `Release ${id} not found in dataset "${ds.name}"`, { hint: open.length ? `Open releases: ${open.join(', ')} (list_releases)` : 'Create one with create_release (action sanity.action.release.create)' })
  }

  #need(ctx: Ctx, perm: 'content:read' | 'content:write' | 'content:publish') {
    if (ctx.access.principal.kind === 'anonymous' && !ctx.access.perms.size) throw new SepareError(401, 'unauthorized', 'Authentication required')
    assertCan(ctx.access, perm, ctx.ds.name)
    if (perm !== 'content:read') {
      assertContentWritable(this.app.admin, ctx.project.id, ctx.ds.name) // WS-G, TES-536: releases, versions and schedules too (dry runs too)
    }
  }

  #release(ctx: Ctx, id: string): Release {
    const r = this.store.release(ctx.ds.id, id)
    if (!r) throw this.#missing(ctx.ds, id)
    return r
  }

  /** Versions the principal may see (custom roles and type-scoped tokens only see their types). */
  #visible(ctx: Ctx, list: ReleaseVersion[]): ReleaseVersion[] {
    // 0.63 review: a page inherits along the parent pages as its release leaves them, so each version is judged with
    // the other versions of its release at hand (one read per release, only for types that inherit).
    const inheriting = privacyOf(this.app.schemas.get(ctx.project.id)).inheriting
    const peers = new Map<string, Map<string, Doc | null>>()
    const peerOf = (v: ReleaseVersion) => {
      if (!inheriting.has(v.type)) return undefined
      let m = peers.get(v.releaseId)
      if (!m) {
        m = new Map()
        for (const x of this.store.versions(ctx.ds.id, v.releaseId)) m.set(x.documentId, x.action === 'unpublish' || !x.document ? null : { ...x.document, _id: x.documentId, _type: x.type } as Doc)
        peers.set(v.releaseId, m)
      }
      const map = m
      return (id: string) => map.get(id)
    }
    return list.filter((v) => this.app.content.canReadType(ctx, v.type) && this.#versionVisible(ctx, v.documentId, v.type, v.document, peerOf(v)))
  }

  /**
   * TES-455: the document behind a version, as the principal may see it: the version itself and the live versions
   * (draft, published) must all be visible, so a private document (per-document visibility) stays hidden either way.
   */
  #versionVisible(ctx: Ctx, documentId: string, type: string, version?: Doc | null, peer?: (id: string) => Doc | null | undefined): boolean {
    const raw = this.app.store.load(ctx.ds)
    const own = version ? { ...version, _id: documentId, _type: type } as Doc : null
    // TES-477 (0.63 review): and the version as it inherits in the release's tree (a new page under a private page).
    const docs = [own, own && this.app.content.releaseVersionDoc(ctx.ds, own, peer), raw.get(documentId), raw.get(`drafts.${documentId}`)].filter((d): d is Doc => !!d && d._type === type)
    if (!docs.length) docs.push({ _id: documentId, _type: type } as Doc)
    return docs.every((d) => this.app.content.canRead(ctx, d, 'raw'))
  }

  /** WS-Y (Y-10): a published or draft document as the principal may see it (another type may reuse a version's id). */
  #readableDoc(ctx: Ctx, d: Doc | undefined): Doc | undefined {
    return d && this.app.content.canRead(ctx, d) ? this.app.content.redact(ctx, d) : undefined // TES-858: private fields only for content:private-fields
  }

  /** TES-858: a version as the principal may read it (without private fields unless it holds content:private-fields). */
  #readOverlay(ctx: Ctx, v: ReleaseVersion): Doc {
    return this.app.content.redact(ctx, this.#overlayDoc(ctx.ds, v))
  }

  /**
   * WS-Y (Y-09): changes to a whole release (schedule, unschedule, archive, unarchive, delete, revert) touch every
   * document in it, so the caller needs `perm` for each version's type and must be able to read each version.
   */
  #assertScope(ctx: Ctx, versions: ReleaseVersion[], perm: 'content:write' | 'content:publish') {
    this.#assertNoHidden(ctx, versions)
    const outside = versions.filter((v) => !this.#visible(ctx, [v]).length || !can(ctx.access, perm, ctx.ds.name, v.type))
    if (outside.length) {
      throw new SepareError(403, 'type_not_allowed', `The release contains ${outside.length} document(s) outside your type scope`, {
        details: { documents: outside.length }, hint: 'Ask someone whose role covers every document type in the release',
      })
    }
    for (const v of versions) assertVersionInScope(this.app.content, ctx, v) // TES-583
  }

  /**
   * TES-850: a release that holds restricted documents the caller may not open is changed as a whole (published,
   * scheduled, archived, reverted) only by someone who may open every one: 403 release_hidden_documents, with how many
   * (never which). Release managers who are not invited do not publish content they cannot see. The scheduler
   * checks whoever planned it when it runs (runDue).
   */
  #assertNoHidden(ctx: Ctx, versions: ReleaseVersion[]) {
    const n = this.#hiddenCount(ctx, versions)
    if (n) {
      throw new SepareError(403, 'release_hidden_documents', `The release holds ${n} document${n === 1 ? '' : 's'} you cannot open`, {
        details: { hidden: n },
        hint: 'Restricted documents are for the people they are shared with. Ask someone who may open every document of the release, or a project admin, to publish or change it; or ask to be invited (Share in the editor)',
      })
    }
  }

  /** TES-850: versions whose document is restricted to people the caller is not among (counted, never named). */
  #hiddenCount(ctx: Ctx, versions: ReleaseVersion[]): number {
    const hidden = this.app.content.hiddenIn(ctx)
    if (!hidden.size && !this.app.sharing.any(ctx.project.id)) return 0
    const raw = this.app.store.load(ctx.ds)
    let n = 0
    for (const v of versions) {
      if (hidden.has(v.documentId)) { n++; continue }
      // A new page that exists only in the release, below a restricted page: judged as the release places it.
      if (!raw.has(v.documentId) && !raw.has(`drafts.${v.documentId}`) && v.document && this.app.content.canReadType(ctx, v.type) && !this.#visible(ctx, [v]).length) n++
    }
    return n
  }

  /** TES-852: every document of the release that is restricted or locked must be editable by the caller. */
  #assertEditable(ctx: Ctx, versions: ReleaseVersion[]) {
    const raw = this.app.store.load(ctx.ds)
    for (const v of versions) {
      const d = raw.get(`drafts.${v.documentId}`) ?? raw.get(v.documentId)
      const no = d && this.app.sharing.refusal(ctx, d, 'edit')
      if (no) throw no
    }
  }

  /** The API shape of a release. */
  view(r: Release, documentCount?: number) {
    return { ...r, waiting: waitingView(r.waiting), perspective: `release:${r.id}`, ...(documentCount !== undefined ? { documentCount } : {}) }
  }

  /** The API shape of a single-document schedule. */
  scheduleView<T extends DocumentSchedule>(s: T) { return { ...s, waiting: waitingView(s.waiting) } }

  // ------------------------------------------------------------------ reads
  list(ctx: Ctx, opts: { states?: ReleaseState[] } = {}) {
    this.#need(ctx, 'content:read')
    const list = this.store.list(ctx.ds.id, opts.states)
    const counts = this.store.counts([ctx.ds.id])
    // WS-Y (Y-10): principals with a type scope count only the versions they can see.
    const scoped = !this.app.content.readsEverything(ctx)
    return list.map((r) => this.view(r, scoped ? this.#visible(ctx, this.store.versions(ctx.ds.id, r.id)).length : counts.get(r.id) ?? 0))
  }

  /** What a version does to its document. A published release answers for the moment it went live: a document it created is `new`. */
  #status(r: Release, v: ReleaseVersion, pub: Doc | undefined): 'new' | 'changed' | 'unpublish' {
    if (r.publishedAt) return v.action === 'unpublish' ? 'unpublish' : v.previousRev ? 'changed' : 'new'
    return !pub ? 'new' : v.action === 'unpublish' ? 'unpublish' : 'changed'
  }

  /**
   * What a list of releases shows about each one beyond its own row (one page of them): how many documents it adds,
   * changes and takes offline with the first titles, and for an open release whether it would publish. Only what the
   * caller may read is counted and named, as in get().
   */
  overview(ctx: Ctx, rows: { id: string }[]) {
    this.#need(ctx, 'content:read')
    const raw = this.app.store.load(ctx.ds)
    const schema = this.app.schemas.get(ctx.project.id)
    const locale = ctx.project.settings.i18n.defaultLanguage
    return rows.map(({ id }) => {
      const r = this.#release(ctx, id)
      const contents = { new: 0, changed: 0, unpublish: 0, titles: [] as string[] }
      for (const v of this.#visible(ctx, this.store.versions(ctx.ds.id, id))) {
        const pub = this.#readableDoc(ctx, raw.get(v.documentId))
        contents[this.#status(r, v, pub)]++
        if (contents.titles.length < 3) contents.titles.push(documentTitle(schema.get(v.type), v.document ?? pub ?? this.#readableDoc(ctx, raw.get(`drafts.${v.documentId}`)), locale, { max: 200 }) || 'Untitled')
      }
      if (!OPEN.includes(r.state)) return { id, contents, check: null }
      const report = this.validate(ctx, id)
      const bad = report.documents.filter((d) => !d.valid)
      const reviews = bad.filter((d) => d.errors.every((e) => (e as { code?: string }).code === 'review_required')).length
      return { id, contents, check: { valid: report.valid, invalid: bad.length - reviews, reviews, ...('error' in report && report.error ? { error: { code: report.error.code, message: report.error.message } } : {}) } }
    })
  }

  /** One release with its documents: action, type, title, whether the published document changed since the version was made. */
  get(ctx: Ctx, id: string) {
    this.#need(ctx, 'content:read')
    const r = this.#release(ctx, id)
    const raw = this.app.store.load(ctx.ds)
    const versions = this.#visible(ctx, this.store.versions(ctx.ds.id, id))
    const schema = this.app.schemas.get(ctx.project.id)
    const locale = ctx.project.settings.i18n.defaultLanguage
    const label = authorLabels(this.app, ctx.project.id)
    const other = (x: Release | null | undefined) => (x ? { id: x.id, title: x.title, state: x.state } : null)
    return {
      ...this.view(r, versions.length),
      /** Who made it, planned its time and published it, by name. */
      people: { createdBy: label(r.createdBy), scheduledBy: r.scheduledBy ? label(r.scheduledBy) : null, publishedBy: r.publishedBy ? label(r.publishedBy) : null },
      /** The release this one reverts, and the newest one that reverts this one. */
      revertOf: other(r.reverts ? this.store.release(ctx.ds.id, r.reverts) : null),
      revertedBy: other(r.publishedAt ? this.store.list(ctx.ds.id).filter((x) => x.reverts === r.id && x.state !== 'archived').sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] : null),
      documents: versions.map((v) => {
        const pub = this.#readableDoc(ctx, raw.get(v.documentId))
        const draft = this.#readableDoc(ctx, raw.get(`drafts.${v.documentId}`))
        return {
          id: v.documentId, type: v.type, action: v.action, rev: v.rev, baseRev: v.baseRev, previousRev: v.previousRev, publishedRev: v.publishedRev,
          status: this.#status(r, v, pub),
          published: !!pub, hasDraft: !!draft,
          /** The published document changed after this version was made (publishing overwrites it). */
          outdated: !!pub && !r.publishedAt && v.baseRev !== null && pub._rev !== v.baseRev,
          title: documentTitle(schema.get(v.type), v.document ?? pub ?? draft, locale, { max: 200 }),
          updatedAt: v.updatedAt, createdBy: v.createdBy,
        }
      }),
    }
  }

  /**
   * One version with the published and draft documents, a field diff and draft-level validation. The diff is against
   * `base`: the published document, or for a release that went live what was published before it (null: nothing was).
   */
  version(ctx: Ctx, id: string, documentId: string) {
    this.#need(ctx, 'content:read')
    const r = this.#release(ctx, id)
    const v = this.store.version(ctx.ds.id, id, documentId)
    if (!v || !this.#visible(ctx, [v]).length) throw new SepareError(404, 'version_not_found', `Document ${documentId} is not in release ${id}`, { hint: 'add_to_release adds it' })
    const raw = this.app.store.load(ctx.ds)
    const pub = this.#readableDoc(ctx, raw.get(documentId)) ?? null
    const doc = v.action === 'unpublish' ? null : this.#readOverlay(ctx, v)
    // A release that went live checks nothing any more: its content is what it published.
    const validation = doc && !r.publishedAt ? this.app.content.validateDocs(ctx, [doc], { forPublish: true })[0] : { valid: true, errors: [], warnings: [] }
    const before = r.publishedAt && v.previousRev ? this.app.store.revision(ctx.ds, documentId, v.previousRev) ?? undefined : undefined
    const base = r.publishedAt ? this.#readableDoc(ctx, before) ?? null : pub
    return {
      release: this.view(r), id: documentId, type: v.type, action: v.action, rev: v.rev, baseRev: v.baseRev,
      document: doc, published: pub, draft: this.#readableDoc(ctx, raw.get(`drafts.${documentId}`)) ?? null,
      base, diff: diffDocuments(base, doc), validation: { valid: validation.valid, errors: validation.errors, warnings: validation.warnings },
    }
  }

  /**
   * TES-770: what the release adds, changes and removes, for its summary: each readable version against the published
   * document (the most notable field changes, values cut short), and how many versions the reader cannot read. Read
   * with the caller's access, like get().
   */
  summaryFacts(ctx: Ctx, id: string): SummaryFacts {
    this.#need(ctx, 'content:read')
    const r = this.#release(ctx, id)
    const all = this.store.versions(ctx.ds.id, id)
    const versions = this.#visible(ctx, all)
    const raw = this.app.store.load(ctx.ds)
    const schema = this.app.schemas.get(ctx.project.id)
    const locale = ctx.project.settings.i18n.defaultLanguage
    let unreadable = all.length - versions.length
    const documents: SummaryDocument[] = []
    for (const v of versions.slice(0, MAX_SUMMARY_DOCUMENTS)) {
      try {
        const type = schema.get(v.type)
        const pub = this.#readableDoc(ctx, raw.get(v.documentId))
        const doc = v.action === 'unpublish' ? null : this.#readOverlay(ctx, v)
        const change: SummaryDocument['change'] = v.action === 'unpublish' ? 'removed' : pub ? 'changed' : 'added'
        const label = (path: string) => {
          const top = path.split(/[.[]/)[0]
          const f = type?.fields?.find((x) => x.name === top)
          const title = f ? (f.title || f.name) : top
          return path === top ? title : `${title} (${path})`
        }
        const diff = change === 'removed' ? [] : diffDocuments(pub ?? null, doc).filter((c) => !c.path.startsWith('_'))
        // Top-level text first (titles, excerpts), then the rest in document order.
        const rank = (c: { path: string; before?: unknown; after?: unknown }) => (!/[.[]/.test(c.path) && (typeof c.after === 'string' || typeof c.before === 'string') ? 0 : 1)
        const sorted = diff.map((c, i) => ({ c, i })).sort((a, b) => rank(a.c) - rank(b.c) || a.i - b.i).map((x) => x.c)
        documents.push({
          id: v.documentId, type: v.type, typeTitle: type?.title || v.type, title: documentTitle(type, doc ?? pub, locale, { max: 200 }),
          change,
          fields: sorted.slice(0, MAX_SUMMARY_FIELDS).map((c) => ({ path: c.path, label: label(c.path), op: c.op,
            ...(c.before !== undefined ? { before: shortValue(c.before) } : {}), ...(c.after !== undefined ? { after: shortValue(c.after) } : {}) })),
          moreFields: Math.max(0, sorted.length - MAX_SUMMARY_FIELDS),
        })
      } catch { unreadable++ } // a version that does not load is counted, like one the reader cannot see
    }
    return {
      release: { id: r.id, title: r.title, description: r.description, state: r.state, releaseType: r.releaseType, publishAt: r.publishAt },
      documents, unreadable, moreDocuments: Math.max(0, versions.length - MAX_SUMMARY_DOCUMENTS),
    }
  }

  /** Releases and schedules of one document (the editor's release picker). */
  documentReleases(ctx: Ctx, documentId: string) {
    this.#need(ctx, 'content:read')
    const id = documentId.replace(/^drafts\./, '')
    const raw = this.app.store.load(ctx.ds)
    if (raw.has(id) || raw.has(`drafts.${id}`)) this.app.content.assertReadable(ctx, id) // documents that exist only in a release have no other version to check
    const versions = this.#visible(ctx, this.store.versionsOf(ctx.ds.id, id))
    if (!versions.length && !raw.has(id) && !raw.has(`drafts.${id}`)) throw documentNotFound(id)
    return {
      id,
      releases: versions.map((v) => ({ release: this.view(this.store.release(ctx.ds.id, v.releaseId)!), action: v.action, rev: v.rev, updatedAt: v.updatedAt })),
      schedules: this.store.schedules(ctx.ds.id, { documentId: id, states: ['scheduled', 'failed'] }).map((s) => this.scheduleView(s)),
    }
  }

  /** Document id → open releases (and pending single-document schedules), for list badges. */
  membership(ctx: Ctx) {
    this.#need(ctx, 'content:read')
    const titles = new Map(this.store.list(ctx.ds.id, OPEN).map((r) => [r.id, r]))
    const docs: Record<string, { releaseId: string; title: string; state: ReleaseState; publishAt: string | null; action: string; waiting?: true }[]> = {}
    const raw = this.app.store.load(ctx.ds)
    // 0.63 review: a page that only exists in a release is judged on its version (it may sit under a private page).
    const inheriting = privacyOf(this.app.schemas.get(ctx.project.id)).inheriting
    const visible = (m: { documentId: string; releaseId: string; type: string }) => {
      if (!this.app.content.canReadType(ctx, m.type)) return false
      if (inheriting.has(m.type) && !raw.has(m.documentId) && !raw.has(`drafts.${m.documentId}`)) {
        const v = this.store.version(ctx.ds.id, m.releaseId, m.documentId)
        return !!v && this.#visible(ctx, [v]).length > 0
      }
      return this.#versionVisible(ctx, m.documentId, m.type)
    }
    for (const v of this.store.openMembership(ctx.ds.id).filter(visible)) {
      const r = titles.get(v.releaseId)
      if (r) (docs[v.documentId] ??= []).push({ releaseId: r.id, title: r.title, state: r.state, publishAt: r.publishAt, action: v.action, ...(r.waiting ? { waiting: true } : {}) })
    }
    const schedules: Record<string, { id: string; action: string; runAt: string; waiting?: true }[]> = {}
    for (const s of this.store.schedules(ctx.ds.id, { states: ['scheduled'] })) {
      const d = raw.get(s.documentId) ?? raw.get(`drafts.${s.documentId}`)
      if (d && this.app.content.canRead(ctx, d)) (schedules[s.documentId] ??= []).push({ id: s.id, action: s.action, runAt: s.runAt, ...(s.waiting ? { waiting: true } : {}) })
    }
    return { documents: docs, schedules }
  }

  // ------------------------------------------------------------------ release metadata
  create(ctx: Ctx, input: { id?: string; title?: string; description?: string; releaseType?: ReleaseType; publishAt?: string | null; timezone?: string | null }, reverts: string | null = null) {
    this.#need(ctx, 'content:write')
    const title = String(input.title ?? '').trim()
    if (!title) throw new SepareError(422, 'title_required', 'A release needs a title', { hint: 'e.g. { "title": "Spring campaign" }' })
    const id = input.id ?? `r${randomUUID().replace(/-/g, '').slice(0, 10)}`
    if (!RELEASE_ID.test(id) || RESERVED.has(id)) throw new SepareError(400, 'invalid_id', `Invalid release id "${id}"`, { hint: 'Letters, digits, "_" and "-", up to 64 characters (not membership, documents or schedules); omit id to get one' })
    if (this.store.release(ctx.ds.id, id)) throw new SepareError(409, 'release_exists', `Release ${id} already exists`, { hint: 'Omit id to get a generated one' })
    const releaseType = input.releaseType ?? (input.publishAt ? 'scheduled' : 'asap')
    if (!TYPES.includes(releaseType)) throw new SepareError(422, 'invalid_release_type', `releaseType must be ${TYPES.join(', ')}`)
    const publishAt = releaseType === 'scheduled' && input.publishAt ? isoTime(input.publishAt, 'publishAt') : null
    const r = this.store.create({ id, projectId: ctx.project.id, datasetId: ctx.ds.id, title: title.slice(0, 200), description: String(input.description ?? '').slice(0, 4000),
      releaseType, state: 'active', publishAt, timezone: zone(input.timezone), reverts, createdBy: ctx.access.author })
    this.#audit(ctx, 'release.created', r)
    return this.view(r, 0)
  }

  update(ctx: Ctx, id: string, patch: { title?: string; description?: string; releaseType?: ReleaseType; publishAt?: string | null; timezone?: string | null; summary?: SummaryInput }) {
    this.#need(ctx, 'content:write')
    const r = this.#release(ctx, id)
    const changesSchedule = patch.releaseType !== undefined || patch.publishAt !== undefined || patch.timezone !== undefined
    if (r.state === 'published' || r.state === 'archived') throw this.#state(r, 'change')
    if (r.state === 'scheduled' && changesSchedule) throw new SepareError(409, 'release_locked', `Release ${id} is scheduled`, { hint: 'Unschedule it first (sanity.action.release.unschedule), change it, then schedule it again' })
    const next: Parameters<ReleaseStore['update']>[2] = {}
    if (patch.title !== undefined) { const t = String(patch.title).trim(); if (!t) throw new SepareError(422, 'title_required', 'A release needs a title'); next.title = t.slice(0, 200) }
    if (patch.description !== undefined) next.description = String(patch.description ?? '').slice(0, 4000)
    if (patch.releaseType !== undefined) {
      if (!TYPES.includes(patch.releaseType)) throw new SepareError(422, 'invalid_release_type', `releaseType must be ${TYPES.join(', ')}`)
      next.releaseType = patch.releaseType
      if (patch.releaseType !== 'scheduled') next.publishAt = null
    }
    if (patch.publishAt !== undefined && (next.releaseType ?? r.releaseType) === 'scheduled') next.publishAt = patch.publishAt === null ? null : isoTime(patch.publishAt, 'publishAt')
    if (patch.timezone !== undefined) next.timezone = zone(patch.timezone)
    if (patch.summary !== undefined) next.summary = summaryOf(patch.summary, r.summary, ctx.access.author)
    this.store.update(ctx.ds.id, id, next)
    const out = this.store.release(ctx.ds.id, id)!
    this.#audit(ctx, 'release.updated', out, { fields: Object.keys(next) })
    return this.view(out)
  }

  #state(r: Release, verb: string) {
    return new SepareError(409, 'release_state', `Release ${r.id} is ${r.state}; cannot ${verb} it`, {
      details: { state: r.state },
      hint: r.state === 'scheduled' ? 'Unschedule it first' : r.state === 'published' ? 'Published releases are read-only; the separe.action.release.revert action creates a release that undoes it' : r.state === 'archived' ? 'Unarchive it first' : undefined,
    })
  }

  // ------------------------------------------------------------------ versions
  /** Add a document to an active release, or change its version there. */
  putVersion(ctx: Ctx, id: string, documentId: string, input: VersionInput = {}) {
    this.#need(ctx, 'content:write')
    const r = this.#editable(ctx, id)
    const p = this.#prepareVersion(ctx, id, documentId, input)
    this.store.putVersion(ctx.ds.id, p.record)
    if (r.error) this.store.update(ctx.ds.id, id, { error: null })
    if (!p.existing) this.#audit(ctx, 'release.document_added', r, { documentId: p.docId, type: p.type, action: p.action })
    const v = this.store.version(ctx.ds.id, id, p.docId)!
    return { release: this.view(this.store.release(ctx.ds.id, id)!), id: p.docId, type: p.type, action: p.action, rev: v.rev, created: !p.existing,
      document: v.action === 'unpublish' ? null : this.#readOverlay(ctx, v), validation: { valid: p.validation.valid, errors: p.validation.errors, warnings: p.validation.warnings } }
  }

  /**
   * TES-291: add or change many versions in one call and one transaction (one round trip on Postgres). Every item is
   * checked first (permissions, type, revision guard, content); the first failing item fails the call and nothing is
   * written. `dryRun` stops after the checks and returns what would be written.
   */
  putVersions(ctx: Ctx, id: string, items: unknown, opts: { dryRun?: boolean; returnDocuments?: boolean } = {}) {
    this.#need(ctx, 'content:write')
    const r = this.#editable(ctx, id)
    if (!Array.isArray(items) || !items.length) throw new SepareError(400, 'bad_request', 'documents must be a non-empty array', { hint: '{ "documents": [{ "documentId": "post-1" }, { "documentId": "post-2", "patch": { "set": { "title": "New" } } }] }' })
    if (items.length > MAX_BULK_VERSIONS) throw new SepareError(400, 'too_many_documents', `${items.length} documents in one call; the limit is ${MAX_BULK_VERSIONS}`, { details: { documents: items.length, limit: MAX_BULK_VERSIONS }, hint: `Send them in batches of up to ${MAX_BULK_VERSIONS}` })
    const seen = new Set<string>()
    const versions = new Map(this.store.versions(ctx.ds.id, id).map((v) => [v.documentId, v])) // one read for every item
    const prepared = items.map((item, i) => {
      const at = (e: unknown, docId: string) => {
        if (!(e instanceof SepareError)) return e
        return new SepareError(e.status, e.code, `documents[${i}]${docId ? ` (${docId})` : ''}: ${e.message}`, { details: { index: i, documentId: docId || null, ...(isObj(e.details) ? e.details : e.details === undefined ? {} : { error: e.details }) }, hint: e.hint })
      }
      if (!isObj(item)) throw at(new SepareError(400, 'bad_request', 'Each item needs a documentId', { hint: '{ "documentId": "post-1", "document"?: {…}, "patch"?: {…}, "action"?: "upsert" | "unpublish" }' }), '')
      const docId = String(item.documentId ?? '').replace(/^drafts\./, '')
      if (seen.has(docId)) throw at(new SepareError(400, 'duplicate_document', `Document ${docId} is listed twice`, { hint: 'List each document once; combine its changes into one item' }), docId)
      seen.add(docId)
      try { return this.#prepareVersion(ctx, id, item.documentId as string, item as VersionInput, versions) } catch (e) { throw at(e, docId) }
    })
    const documents = prepared.map((p) => ({ id: p.docId, type: p.type, action: p.action, created: !p.existing, validation: { valid: p.validation.valid, errors: p.validation.errors, warnings: p.validation.warnings } }))
    const summary = { added: documents.filter((d) => d.created).length, updated: documents.filter((d) => !d.created).length }
    const count = versions.size + summary.added
    if (opts.dryRun) return { dryRun: true, release: this.view(r, count), ...summary, documents }
    this.store.transaction(() => {
      this.store.putVersions(ctx.ds.id, id, prepared.map((p) => p.record))
      if (r.error) this.store.update(ctx.ds.id, id, { error: null })
    })
    for (const p of prepared) if (!p.existing) this.#audit(ctx, 'release.document_added', r, { documentId: p.docId, type: p.type, action: p.action, bulk: true })
    const revs = new Map(prepared.map((p) => [p.docId, p.record.rev]))
    const content = (docId: string) => { const v = this.store.version(ctx.ds.id, id, docId); return !v || v.action === 'unpublish' ? null : this.#readOverlay(ctx, v) }
    return { release: this.view(this.store.release(ctx.ds.id, id)!, count), ...summary,
      documents: documents.map((d) => ({ ...d, rev: revs.get(d.id)!, ...(opts.returnDocuments ? { document: content(d.id) } : {}) })) }
  }

  /** The release, when its documents may change (active). */
  #editable(ctx: Ctx, id: string): Release {
    const r = this.#release(ctx, id)
    if (r.state !== 'active') throw r.state === 'scheduled'
      ? new SepareError(409, 'release_locked', `Release ${id} is scheduled; its documents are locked`, { hint: 'Unschedule it to edit its documents' })
      : this.#state(r, 'edit')
    return r
  }

  /** Check one version change and build the row to write (nothing is written). */
  #prepareVersion(ctx: Ctx, id: string, documentId: string, input: VersionInput, versions?: Map<string, ReleaseVersion>) {
    const docId = String(documentId ?? '').replace(/^drafts\./, '')
    if (!BASE_DOC_ID.test(docId)) throw new SepareError(400, 'invalid_id', `Invalid document id ${JSON.stringify(documentId)}`, { hint: 'Document ids: letters, digits, "_" and "-", max 128 characters' })
    const raw = this.app.store.load(ctx.ds)
    const pub = raw.get(docId)
    const draft = raw.get(`drafts.${docId}`)
    for (const d of [pub, draft]) if (d && (!this.app.content.canRead(ctx, d))) throw documentNotFound(docId)
    // TES-852: a version of a restricted or locked document only from someone who may edit it (dry runs too).
    const current = draft ?? pub
    if (current) { const no = this.app.sharing.refusal(ctx, current, 'edit'); if (no) throw no }
    const existing = versions ? versions.get(docId) : this.store.version(ctx.ds.id, id, docId)
    if (input.ifRevisionID && existing && existing.rev !== input.ifRevisionID) {
      throw new SepareError(409, 'revision_mismatch', `The version of ${docId} changed (rev ${existing.rev})`, { details: { current: existing.rev, expected: input.ifRevisionID }, hint: 'Someone else changed the version meanwhile: read it again (get_release with documentId), apply your change to it and send it with the new rev (details.current)' })
    }
    const schema = this.app.schemas.get(ctx.project.id)
    const type = existing?.type ?? pub?._type ?? draft?._type ?? input.type ?? (isObj(input.document) && typeof input.document._type === 'string' ? input.document._type : undefined)
    if (!type) throw new SepareError(422, 'unknown_type', `Document ${docId} does not exist yet; pass its type`, { hint: `"type": one of ${schema.documentTypes().map((t) => t.name).join(', ')}` })
    const def = schema.get(type)
    if (!def || def.type !== 'document' || ASSET_TYPES.has(type)) throw new SepareError(422, 'unknown_type', `"${type}" is not a document type`, { hint: `Document types: ${schema.documentTypes().map((t) => t.name).join(', ')}` })
    if (isObj(input.document) && input.document._type !== undefined && input.document._type !== type) throw new SepareError(409, 'type_change', `Cannot change _type of ${docId} from ${type} to ${String(input.document._type)}`)
    if (def.singleton === true && docId !== type) throw new SepareError(422, 'singleton_id', `Singleton ${type} must have id "${type}"`)
    assertTypesUnlocked(this.app, ctx.project.id, [type]) // TES-684: no version of a locked type's document (dry runs too)
    if (!can(ctx.access, 'content:write', ctx.ds.name, type)) {
      throw new SepareError(403, 'type_not_allowed', `You may not write "${type}" documents`, { details: { type, types: reportedTypes(ctx.access) }, hint: 'Ask a project admin to extend your role or token' })
    }
    const action = input.action ?? (input.document || input.patch ? 'upsert' : existing?.action ?? 'upsert')
    if (action !== 'upsert' && action !== 'unpublish') throw new SepareError(422, 'bad_request', 'action must be upsert or unpublish')
    let started: Doc | undefined // TES-583: what the version starts from
    let written: Obj | null = null // and what the caller makes of it, before the server's own changes
    let document: Doc | null = null
    let validation: ValidationResult = { valid: true, errors: [], warnings: [] }
    if (action === 'unpublish') {
      if (!pub) throw new SepareError(422, 'not_published', `Document ${docId} is not published`, { hint: 'Only published documents can be unpublished by a release' })
    } else {
      let content: Obj
      if (isObj(input.document)) content = clone(input.document)
      else {
        // TES-450: `from: "published"` of a document that is not published started from nothing: an empty version
        // that would publish over the draft's content.
        if (!existing?.document && input.from === 'published' && !pub && draft) {
          throw new SepareError(422, 'not_published', `Document ${docId} is not published, so a version cannot start from its published content`, { hint: 'Leave out from (the action: baseId) to start the version from the draft' })
        }
        const start = existing?.document ?? (input.from === 'published' ? pub : draft ?? pub)
        content = start ? clone(start) as Obj : {}
        if (input.patch) {
          checkIfMatch(docId, content, (input.patch as { ifMatch?: unknown }).ifMatch) // TES-434: per-field preconditions on the version
          try { content = applyPatch(content, localizedSet(input.patch, { ...content, _type: type }, this.app.content.normalizeCtx(ctx.project))) } catch (e) { throw e instanceof SepareError ? e : new SepareError(400, 'invalid_patch', (e as Error).message) }
        }
      }
      // TES-560: the version's AI stamp starts from the content it starts from; adding a document unchanged is no AI write.
      const from = existing?.document ?? (input.from === 'published' ? pub : draft ?? pub)
      // TES-858: without content:private-fields the version keeps the private values it starts from.
      guardPrivateFields(ctx.access, ctx.ds.name, schema, type, content, (existing?.document ?? draft ?? pub) as Doc | undefined, !isObj(input.document))
      started = from as Doc | undefined
      written = clone(content)
      const prepared = this.app.content.prepareVersion(ctx, content, docId, type, { base: stampOf(from?._ai), changed: isObj(input.document) || !!input.patch })
      document = prepared.document
      validation = prepared.validation
    }
    assertVersionChangeInScope(this.app.content, ctx, { existing: existing ?? null, from: started, to: { documentId: docId, type, action, document: written } }) // TES-583
    if (document) assertInWriteScope(schema, ctx, docId, [document], { when: 'after', isNew: !started })
    const record = { releaseId: id, documentId: docId, action, type, document: document ? stripSystem(document) : null, rev: newTxId(),
      baseRev: existing ? existing.baseRev : (pub?._rev as string | undefined) ?? null, createdBy: existing?.createdBy ?? ctx.access.author, editors: this.#editors(ctx, docId, existing, input, !!draft) }
    return { docId, type, action, existing, validation, record }
  }

  /** TES-584: who wrote the version: its editors so far, the authors of the draft it starts from, and who changes it now. */
  #editors(ctx: Ctx, docId: string, existing: ReleaseVersion | null | undefined, input: VersionInput, hasDraft: boolean): string[] {
    const out = new Set(existing ? existing.editors ?? [existing.createdBy] : [])
    if (!existing?.document && !isObj(input.document) && input.from !== 'published' && hasDraft) for (const a of this.app.reviews.authorsOf(ctx, docId)) out.add(a)
    if (isObj(input.document) || input.patch) {
      out.add(ctx.access.author)
      if (ctx.access.agent?.userId) out.add(ctx.access.agent.userId)
    }
    return [...out]
  }

  removeVersion(ctx: Ctx, id: string, documentId: string) {
    assertNotAiDestroy('remove a document from a release', { id, documentId }) // TES-551 (security review): outside the content write pipeline, so the floor is checked here
    this.#need(ctx, 'content:write')
    const r = this.#release(ctx, id)
    if (r.state !== 'active') throw r.state === 'scheduled' ? new SepareError(409, 'release_locked', `Release ${id} is scheduled; its documents are locked`, { hint: 'Unschedule it first' }) : this.#state(r, 'edit')
    const v = this.store.version(ctx.ds.id, id, documentId)
    if (!v || !this.#visible(ctx, [v]).length) throw new SepareError(404, 'version_not_found', `Document ${documentId} is not in release ${id}`)
    assertCan(ctx.access, 'content:write', ctx.ds.name, v.type)
    assertVersionInScope(this.app.content, ctx, v) // TES-583
    this.store.removeVersion(ctx.ds.id, id, documentId)
    this.#audit(ctx, 'release.document_removed', r, { documentId })
    return { ok: true, release: this.view(this.store.release(ctx.ds.id, id)!) }
  }

  // ------------------------------------------------------------------ publishing
  #items(versions: ReleaseVersion[]) {
    return versions.map((v) => ({ id: v.documentId, action: v.action, document: v.document ? { ...v.document, _type: v.type } : null }))
  }

  /**
   * Validate the whole release as it would publish: every version against the dataset with all other versions applied
   * (references between documents of the same release resolve), reference integrity and URL conflicts included.
   */
  validate(ctx: Ctx, id: string) {
    this.#need(ctx, 'content:read')
    const r = this.#release(ctx, id)
    const versions = this.store.versions(ctx.ds.id, id)
    // TES-583: the report is about the documents; who may publish them is asked by the publish and its dry run.
    return this.#check({ ...ctx, access: { ...ctx.access, writeScopes: NO_WRITE_SCOPES } }, r, versions, r.state === 'scheduled' ? r.publishAt ?? undefined : undefined)
  }

  /**
   * TES-559: the documents of the release that are embargoed at `atMs` (the ones the caller may read). Checked before a
   * publish (all of them named in one error) and before scheduling (against the planned time).
   */
  #embargoes(ctx: Ctx, versions: ReleaseVersion[], atMs: number): Embargo[] {
    const schema = this.app.schemas.get(ctx.project.id)
    const raw = this.app.store.load(ctx.ds)
    const out: Embargo[] = []
    for (const v of this.#visible(ctx, versions)) {
      if (v.action !== 'upsert' || !v.document) continue
      const e = publishEmbargo(schema.get(v.type), { ...v.document, _id: v.documentId, _type: v.type }, raw.get(v.documentId), atMs)
      if (e) out.push(e)
    }
    return out
  }

  /** TES-559: 409 embargoed when a document of the release is embargoed at `at` (a scheduled time: the error says so). */
  #assertNoEmbargo(ctx: Ctx, versions: ReleaseVersion[], at?: string) {
    const list = this.#embargoes(ctx, versions, at ? Date.parse(at) : Date.now())
    if (!list.length) return
    throw embargoed(list[0], at ? { at, what: 'release' } : undefined, list)
  }

  #check(ctx: Ctx, r: Release, versions: ReleaseVersion[], at?: string, review?: ReviewOptions) {
    if (!versions.length) return { release: this.view(r, 0), valid: false, documents: [], error: { code: 'release_empty', message: 'The release has no documents' } }
    // Validation runs as the system (no publish permission needed to read the report), scoped to what the caller sees.
    const sys: Ctx = { ...ctx, access: { ...ctx.access, perms: new Set([...ctx.access.perms, 'content:publish']) } }
    const shown = this.#visible(ctx, versions)
    const visible = new Set(shown.map((v) => v.documentId))
    // TES-850: a release with documents the caller may not open: their count only (never their ids or their validation).
    const hidden = this.#hiddenCount(ctx, versions)
    if (hidden) return { release: this.view(r, shown.length), valid: false, documents: [], error: { code: 'release_hidden_documents', message: `The release holds ${hidden} document${hidden === 1 ? '' : 's'} you cannot open`, details: { hidden }, hint: 'Ask someone who may open every document of the release, or a project admin, to publish it' } }
    try {
      const w = this.app.content.publishVersions(sys, this.#items(versions), { dryRun: true, report: true, ...(at ? { embargoAt: at } : {}), review: { ...review, releaseId: r.id } }) // TES-559: as of the planned time
      const byId = new Map(w.validation.map((x) => [x.id, x]))
      const documents = versions.filter((v) => visible.has(v.documentId)).map((v) => {
        const x = byId.get(v.documentId)
        return { id: v.documentId, type: v.type, action: v.action, valid: x ? x.valid : true, errors: x?.errors ?? [], warnings: x?.warnings ?? [] }
      })
      return { release: this.view(r, shown.length), valid: documents.every((d) => d.valid) && w.validation.every((x) => x.valid), documents }
    } catch (e) {
      if (!(e instanceof SepareError) || e.status >= 500 || e.status === 401) throw e
      return { release: this.view(r, shown.length), valid: false, documents: [], error: e.toJSON().error }
    }
  }

  /** TES-584: a plan that only misses approvals says so (409 review_required), before what is wrong with the documents. */
  #assertReviewed(ctx: Ctx, releaseId: string, versions: ReleaseVersion[], report: { valid: boolean; error?: unknown; documents: { valid: boolean; errors: unknown[] }[] }, exception?: { reason: unknown }) {
    if (report.valid || report.error || !report.documents.every((d) => d.valid || d.errors.every((e) => (e as { code?: string }).code === 'review_required'))) return
    this.app.reviews.assertApproved(ctx, this.#changes(ctx, versions), { exception, releaseId })
  }
  /** What the release publishes and takes down, for the review gate. */
  #changes(ctx: Ctx, versions: ReleaseVersion[]): PublishedVersion[] {
    const raw = this.app.store.load(ctx.ds)
    return versions.flatMap((v): PublishedVersion[] => {
      if (v.action === 'unpublish') { const live = raw.get(v.documentId); return live ? [takenDown(live, 'unpublish')] : [] } // TES-973
      const d = v.action === 'upsert' && v.document ? { ...v.document, _id: v.documentId, _type: v.type } as Doc : null
      return d ? [{ id: v.documentId, type: v.type, before: raw.get(v.documentId), after: d, source: d, draft: false }] : []
    })
  }

  /**
   * Publish every version atomically. Dry runs return the validation report instead. Fails (nothing written) when any
   * version is invalid, a referenced document would go missing, or a URL clashes.
   */
  publish(ctx: Ctx, id: string, opts: { dryRun?: boolean; scheduled?: boolean; /** TES-584 */ review?: ReviewOptions } = {}) {
    this.#need(ctx, 'content:publish')
    const r = this.#release(ctx, id)
    if (r.state !== 'active' && r.state !== 'scheduled') throw this.#state(r, 'publish')
    const versions = this.store.versions(ctx.ds.id, id)
    if (opts.dryRun) return { dryRun: true, ...this.#check(ctx, r, versions, undefined, opts.review) }
    if (!versions.length) throw new SepareError(422, 'release_empty', `Release ${id} has no documents`, { hint: 'Add documents first (add_to_release)' })
    if (!opts.scheduled) this.#assertNoHidden(ctx, versions) // TES-850: runDue checks whoever planned it instead (TES-981)
    const raw = this.app.store.load(ctx.ds)
    const before = new Map(versions.map((v) => [v.documentId, (raw.get(v.documentId)?._rev as string | undefined) ?? null]))
    const txId = newTxId()
    const now = nowIso()
    const finish = () => {
      if (!this.store.update(ctx.ds.id, id, { state: 'published', publishedAt: now, publishedBy: ctx.access.author, transactionId: txId, error: null }, OPEN)) {
        throw new SepareError(409, 'release_state', `Release ${id} was published or changed meanwhile`, { hint: 'Reload the release' })
      }
      this.store.markPublished(ctx.ds.id, id, versions.map((v) => ({ documentId: v.documentId, previousRev: before.get(v.documentId) ?? null, publishedRev: v.action === 'upsert' ? txId : null })))
      this.#webhooks(ctx, this.store.release(ctx.ds.id, id)!, 'release.published', txId, versions)
    }
    let result
    try {
      this.#assertNoEmbargo(ctx, versions) // TES-559: every embargoed document named at once (the write refuses the first anyway)
      // TES-482 (N3): a scheduled publish notifies the people it newly mentions in the name of who scheduled it.
      result = this.app.content.publishVersions(ctx, this.#items(versions), { transactionId: txId, inTransaction: finish, review: { ...opts.review, releaseId: id }, ...(opts.scheduled ? { mentionsBy: r.scheduledBy ?? r.createdBy } : {}) })
      if (!result.transactionId) this.store.transaction(finish) // every version was an unpublish of an offline document
    } catch (e) {
      this.#failed(ctx, r, e, !!opts.scheduled)
      throw e
    }
    const out = this.store.release(ctx.ds.id, id)!
    this.#audit(ctx, 'release.published', out, { transactionId: txId, documents: versions.length, scheduled: !!opts.scheduled })
    return { release: this.view(out, versions.length), transactionId: txId, results: result.results, validation: result.validation }
  }

  /** A failed publish: keep the error on the release; a scheduled release goes back to active (nothing was written). */
  #failed(ctx: Ctx, r: Release, e: unknown, scheduled: boolean) {
    const error = errorOf(e)
    const ok = this.store.update(ctx.ds.id, r.id, scheduled ? { state: 'active', error } : { error }, scheduled ? ['scheduled'] : OPEN)
    if (!ok) return
    const now = this.store.release(ctx.ds.id, r.id)!
    this.#audit(ctx, 'release.failed', now, { error: error.code, message: error.message, scheduled })
    if (scheduled) this.store.transaction(() => this.#webhooks(ctx, now, 'release.failed', `fail-${newTxId()}`, this.store.versions(ctx.ds.id, r.id), { error }))
    // TES-530: the person who scheduled the release gets one email (switch publishing.failed); its creator for releases scheduled before scheduledBy existed.
    if (scheduled) {
      try { notifyPublishFailed(this.app, ctx.project, ctx.ds, { scheduledBy: r.scheduledBy ?? r.createdBy, key: `release-failed:${r.id}:${r.publishAt ?? ''}`, action: 'publish', error: error.message, path: `releases/${encodeURIComponent(r.id)}`, what: () => `the release “${r.title}”` }) } catch { /* the release's state is what counts */ }
    }
  }

  schedule(ctx: Ctx, id: string, input: { publishAt?: string; timezone?: string | null; /** TES-584 */ reviewException?: { reason: unknown } } = {}) {
    this.#need(ctx, 'content:publish')
    const r = this.#release(ctx, id)
    if (r.state !== 'active' && !r.waiting) throw this.#state(r, 'schedule') // TES-981: one that waits for a person is planned again
    const raw = input.publishAt ?? r.publishAt
    if (!raw) throw new SepareError(422, 'publish_at_required', 'Scheduling needs publishAt', { hint: 'Pass "publishAt": "2026-12-01T09:00:00Z" (ISO, UTC or with an offset)' })
    const publishAt = isoTime(raw, 'publishAt')
    if (Date.parse(publishAt) <= Date.now()) throw new SepareError(422, 'publish_at_in_past', `publishAt ${publishAt} is in the past`, { hint: 'Pick a future time, or publish it now (sanity.action.release.publish)' })
    const versions = this.store.versions(ctx.ds.id, id)
    this.#assertScope(ctx, versions, 'content:publish') // WS-Y (Y-09): the scheduler publishes with full rights later
    this.#assertEditable(ctx, versions) // TES-852: and asks at the due time whether whoever scheduled it still may (TES-981)
    this.#assertNoEmbargo(ctx, versions, publishAt) // TES-559: not before an embargo (checked again when it runs)
    const exception = input.reviewException
    const report = this.#check(ctx, r, versions, publishAt, exception ? { exception } : undefined)
    this.#assertReviewed(ctx, id, versions, report)
    if (!report.valid) {
      throw new SepareError(422, 'release_invalid', `Release ${id} cannot be scheduled: ${report.error?.message ?? `${report.documents.filter((d) => !d.valid).length} document(s) have errors`}`, {
        details: report.error ?? report.documents.filter((d) => !d.valid).map((d) => ({ documentId: d.id, errors: d.errors })), hint: 'Fix the listed documents (validate_release shows them), then schedule again',
      })
    }
    this.store.update(ctx.ds.id, id, { state: 'scheduled', releaseType: 'scheduled', publishAt, timezone: input.timezone !== undefined ? zone(input.timezone) : r.timezone, error: null, scheduledBy: ctx.access.author, planner: plannerOf(this.app, ctx.access) }, [r.state])
    if (exception) this.app.reviews.except(ctx, this.#changes(ctx, versions), exception, id) // TES-584: holds when the scheduler publishes it
    const out = this.store.release(ctx.ds.id, id)!
    this.#audit(ctx, 'release.scheduled', out, { publishAt })
    this.store.transaction(() => this.#webhooks(ctx, out, 'release.scheduled', `sch-${newTxId()}`, versions))
    this.onScheduleChange?.()
    return this.view(out, versions.length)
  }

  unschedule(ctx: Ctx, id: string) {
    this.#need(ctx, 'content:publish')
    const r = this.#release(ctx, id)
    if (r.state !== 'scheduled') throw this.#state(r, 'unschedule')
    this.#assertScope(ctx, this.store.versions(ctx.ds.id, id), 'content:publish') // WS-Y (Y-09)
    this.store.update(ctx.ds.id, id, { state: 'active' }, ['scheduled'])
    const out = this.store.release(ctx.ds.id, id)!
    this.#audit(ctx, 'release.unscheduled', out)
    this.store.transaction(() => this.#webhooks(ctx, out, 'release.unscheduled', `uns-${newTxId()}`, this.store.versions(ctx.ds.id, id)))
    this.onScheduleChange?.()
    return this.view(out)
  }

  /**
   * TES-501: move a release to another time (the calendar's drag, MCP reschedule_calendar_entry). A scheduled release
   * stays scheduled: the same checks as scheduling it (content:publish, every document in the caller's scope, a future
   * time, a valid release), and the caller is its planner from then on (TES-981). An active release with a planned time only changes its plan (content:write, like editing it).
   * `dryRun` runs every check and writes nothing.
   */
  reschedule(ctx: Ctx, id: string, input: { publishAt?: string; timezone?: string | null }, opts: { dryRun?: boolean } = {}) {
    const r = this.#release(ctx, id)
    if (r.state !== 'scheduled' && r.state !== 'active') { this.#need(ctx, 'content:read'); throw this.#state(r, 'reschedule') }
    this.#need(ctx, r.state === 'scheduled' ? 'content:publish' : 'content:write')
    if (!input.publishAt) throw new SepareError(422, 'publish_at_required', 'Rescheduling needs publishAt', { hint: 'Pass "publishAt": "2026-12-01T09:00:00Z" (ISO, UTC or with an offset)' })
    const publishAt = isoTime(input.publishAt, 'publishAt')
    if (Date.parse(publishAt) <= Date.now()) throw new SepareError(422, 'publish_at_in_past', `publishAt ${publishAt} is in the past`, { hint: 'Pick a future time, or publish it now (sanity.action.release.publish)' })
    const timezone = input.timezone !== undefined ? zone(input.timezone) : r.timezone
    const versions = this.store.versions(ctx.ds.id, id)
    if (r.state === 'scheduled') {
      this.#assertScope(ctx, versions, 'content:publish')
      this.#assertEditable(ctx, versions) // TES-981: whoever moves it is its planner
      this.#assertNoEmbargo(ctx, versions, publishAt) // TES-559
      const report = this.#check(ctx, r, versions, publishAt)
      this.#assertReviewed(ctx, id, versions, report)
      if (!report.valid) {
        throw new SepareError(422, 'release_invalid', `Release ${id} cannot be rescheduled: ${report.error?.message ?? `${report.documents.filter((d) => !d.valid).length} document(s) have errors`}`, {
          details: report.error ?? report.documents.filter((d) => !d.valid).map((d) => ({ documentId: d.id, errors: d.errors })), hint: 'Fix the listed documents (validate_release shows them), then reschedule',
        })
      }
    } else this.#assertScope(ctx, versions, 'content:write')
    const change = { from: r.publishAt, to: publishAt }
    if (opts.dryRun) return { dryRun: true, release: this.view({ ...r, publishAt, timezone, releaseType: 'scheduled' }, versions.length), ...change }
    if (!this.store.update(ctx.ds.id, id, { releaseType: 'scheduled', publishAt, timezone, error: null, ...(r.state === 'scheduled' ? { scheduledBy: ctx.access.author, planner: plannerOf(this.app, ctx.access) } : {}) }, [r.state])) throw this.#state(this.#release(ctx, id), 'reschedule')
    const out = this.store.release(ctx.ds.id, id)!
    this.#audit(ctx, 'release.rescheduled', out, change)
    if (out.state === 'scheduled') {
      this.store.transaction(() => this.#webhooks(ctx, out, 'release.scheduled', `rsc-${newTxId()}`, versions))
      this.onScheduleChange?.()
    }
    return { dryRun: false, release: this.view(out, versions.length), ...change }
  }

  archive(ctx: Ctx, id: string) {
    this.#need(ctx, 'content:publish')
    const r = this.#release(ctx, id)
    if (r.state !== 'active' && r.state !== 'published') throw this.#state(r, 'archive')
    this.#assertScope(ctx, this.store.versions(ctx.ds.id, id), 'content:publish') // WS-Y (Y-09)
    this.store.update(ctx.ds.id, id, { state: 'archived', archivedAt: nowIso() }, ['active', 'published'])
    const out = this.store.release(ctx.ds.id, id)!
    this.#audit(ctx, 'release.archived', out)
    this.store.transaction(() => this.#webhooks(ctx, out, 'release.archived', `arc-${newTxId()}`, this.store.versions(ctx.ds.id, id)))
    return this.view(out)
  }

  unarchive(ctx: Ctx, id: string) {
    this.#need(ctx, 'content:publish')
    const r = this.#release(ctx, id)
    if (r.state !== 'archived') throw this.#state(r, 'unarchive')
    this.#assertScope(ctx, this.store.versions(ctx.ds.id, id), 'content:publish') // WS-Y (Y-09)
    this.store.update(ctx.ds.id, id, { state: r.publishedAt ? 'published' : 'active', archivedAt: null }, ['archived'])
    const out = this.store.release(ctx.ds.id, id)!
    this.#audit(ctx, 'release.unarchived', out)
    this.store.transaction(() => this.#webhooks(ctx, out, 'release.unarchived', `una-${newTxId()}`, this.store.versions(ctx.ds.id, id)))
    return this.view(out)
  }

  /** Delete an archived release (or an empty active one) for good. */
  delete(ctx: Ctx, id: string) {
    assertNotAiDestroy('delete a release', { id }) // TES-551 (security review): outside the content write pipeline, so the floor is checked here
    this.#need(ctx, 'content:publish')
    const r = this.#release(ctx, id)
    const empty = r.state === 'active' && !this.store.versions(ctx.ds.id, id).length
    if (r.state !== 'archived' && !empty) throw new SepareError(409, 'release_state', `Release ${id} is ${r.state}; only archived (or empty) releases can be deleted`, { hint: 'Archive it first (sanity.action.release.archive)' })
    this.#assertScope(ctx, this.store.versions(ctx.ds.id, id), 'content:publish') // WS-Y (Y-09)
    this.store.transaction(() => {
      this.#webhooks(ctx, r, 'release.deleted', `del-${newTxId()}`, [])
      this.store.delete(ctx.ds.id, id)
    })
    this.#audit(ctx, 'release.deleted', r)
    return { ok: true, id }
  }

  /**
   * Revert a published release: a new release whose versions restore each document as it was before (documents the
   * release created are unpublished). `publish: true` publishes it right away.
   */
  revert(ctx: Ctx, id: string, opts: { publish?: boolean; title?: string } = {}) {
    this.#need(ctx, 'content:publish')
    const r = this.#release(ctx, id)
    if (!r.publishedAt) throw new SepareError(409, 'release_state', `Release ${id} was never published; nothing to revert`, { details: { state: r.state }, hint: 'Archive or delete it instead' })
    const raw = this.app.store.load(ctx.ds)
    const versions = this.store.versions(ctx.ds.id, id)
    // WS-Y (Y-09): the revert release would carry (and name, in changedSince) documents outside the caller's scope.
    this.#assertScope(ctx, versions, 'content:publish')
    const plan: { documentId: string; type: string; action: 'upsert' | 'unpublish'; document: Doc | null }[] = []
    const changedSince: string[] = []
    for (const v of versions) {
      const cur = raw.get(v.documentId)
      if ((cur?._rev ?? null) !== v.publishedRev) changedSince.push(v.documentId)
      if (v.previousRev) {
        const snap = this.app.store.revision(ctx.ds, v.documentId, v.previousRev)
        if (!snap) throw new SepareError(409, 'revision_missing', `Revision ${v.previousRev} of ${v.documentId} no longer exists`, { details: { documentId: v.documentId, rev: v.previousRev }, hint: 'Restore that document by hand (get_history, then the separe.action.document.restore action)' })
        plan.push({ documentId: v.documentId, type: v.type, action: 'upsert', document: snap })
      } else if (cur) plan.push({ documentId: v.documentId, type: v.type, action: 'unpublish', document: null })
    }
    for (const p of plan) assertVersionInScope(this.app.content, ctx, p) // TES-583: what it brings back, too
    if (!plan.length) throw new SepareError(409, 'nothing_to_revert', `Every document of release ${id} is already as it was before`)
    const created = this.create(ctx, { title: opts.title ?? `Revert “${r.title}”`.slice(0, 200), description: `Restores the documents of release ${r.id} (published ${r.publishedAt}) to their previous revisions.`, releaseType: 'asap' }, r.id)
    for (const p of plan) {
      this.store.putVersion(ctx.ds.id, { releaseId: created.id, documentId: p.documentId, action: p.action, type: p.type,
        document: p.document ? stripSystem(this.app.content.prepareVersion(ctx, p.document, p.documentId, p.type, { base: stampOf(p.document._ai), changed: false }).document) : null, rev: newTxId(), baseRev: (raw.get(p.documentId)?._rev as string | undefined) ?? null, createdBy: ctx.access.author })
    }
    this.#audit(ctx, 'release.reverted', r, { revertRelease: created.id, documents: plan.length })
    const published = opts.publish ? this.publish(ctx, created.id, { review: { restore: true } }) : undefined
    return { release: this.view(this.store.release(ctx.ds.id, created.id)!, plan.length), reverts: r.id, changedSince, ...(published ? { transactionId: published.transactionId } : {}) }
  }

  // ------------------------------------------------------------------ single-document schedules
  /**
   * TES-688: `correction` ({ kind, text }, optional) adds a note for readers to the draft's corrections log with the
   * schedule, dated the scheduled time (when the change goes live). Safe order: every check of the schedule, then the note
   * as a dry run (permissions, a locked type, the corrections log), then the note, then the schedule. A refused schedule
   * adds no note.
   */
  scheduleDocument(ctx: Ctx, input: { documentId?: string; action?: 'publish' | 'unpublish'; at?: string; timezone?: string | null; correction?: unknown; /** TES-584 */ reviewException?: { reason: unknown } }): ReturnType<ReleaseService['scheduleView']> & { correction?: Correction } {
    this.#need(ctx, 'content:publish')
    const docId = String(input.documentId ?? '').replace(/^drafts\./, '')
    if (!BASE_DOC_ID.test(docId)) throw new SepareError(400, 'invalid_id', 'documentId is required', { hint: '{ "documentId": "<id>", "action": "publish", "at": "2026-12-01T09:00:00Z" }' })
    const action = input.action ?? 'publish'
    if (action !== 'publish' && action !== 'unpublish') throw new SepareError(422, 'bad_request', 'action must be publish or unpublish')
    if (!input.at) throw new SepareError(422, 'publish_at_required', 'Scheduling needs "at"', { hint: '"at": "2026-12-01T09:00:00Z"' })
    const runAt = isoTime(input.at, 'at')
    if (Date.parse(runAt) <= Date.now()) throw new SepareError(422, 'publish_at_in_past', `${runAt} is in the past`, { hint: 'Pick a future time, or publish now' })
    const raw = this.app.store.load(ctx.ds)
    const pub = raw.get(docId), draft = raw.get(`drafts.${docId}`)
    const doc = draft ?? pub
    if (!doc) throw documentNotFound(docId)
    this.#assertDocument(ctx, docId, action)
    assertTypesUnlocked(this.app, ctx.project.id, [doc._type]) // TES-684: a locked type's documents are not scheduled
    if (!schedulingEnabled(this.app.schemas.get(ctx.project.id).get(doc._type))) { // 0.29: options.schedule false
      throw new SepareError(422, 'scheduling_disabled', `"${doc._type}" documents cannot be scheduled (the type sets options.schedule to false)`,
        { details: { type: doc._type }, hint: 'Publish or unpublish it now, or add it to a release; an admin can allow scheduling by removing options.schedule from the type' })
    }
    if (action === 'publish' && !draft) throw new SepareError(422, 'nothing_to_publish', `Document ${docId} has no draft to publish`, { hint: 'Edit it first; the draft as it is at the scheduled time is published' })
    if (action === 'unpublish' && !pub) throw new SepareError(422, 'not_published', `Document ${docId} is not published`)
    if (action === 'publish') this.#assertScheduleAfterEmbargo(ctx, docId, draft!, pub, runAt) // TES-559
    const note = this.#scheduleNote(ctx, input.correction, { docId, type: String(doc._type), action, runAt })
    // TES-584: the approval must be there now, and it is checked again for the draft that goes live. A note for readers
    // changes the draft, so what was approved is not what would go live.
    const version = () => (action === 'publish' ? this.app.reviews.draftVersion(ctx, docId) : this.app.reviews.takedownVersion(ctx, docId, 'unpublish'))
    const planned = version()
    const exception = input.reviewException
    if (planned) this.app.reviews.assertApproved(ctx, [note ? { ...planned, source: { ...planned.source, _note: note.text } } : planned], { exception })
    let correction: Correction | undefined
    if (note) {
      this.app.content.actions(ctx, [note]) // the draft (made from the published version when needed) gets the note
      const log = correctionsField(this.app.schemas.get(ctx.project.id).get(String(doc._type)))!
      correction = (this.app.store.load(ctx.ds).get(`drafts.${docId}`)?.[log] as Correction[] | undefined)?.[0]
    }
    if (planned && exception) this.app.reviews.except(ctx, [version()!], exception)
    const s = this.store.createSchedule({ id: `sch_${randomUUID().replace(/-/g, '').slice(0, 16)}`, projectId: ctx.project.id, datasetId: ctx.ds.id, documentId: docId, action, runAt, timezone: zone(input.timezone), createdBy: ctx.access.author }, plannerOf(this.app, ctx.access))
    this.#audit(ctx, 'schedule.created', null, { scheduleId: s.id, documentId: docId, action, runAt, ...(correction ? { correction: true } : {}) })
    this.onScheduleChange?.()
    return this.scheduleView(correction ? { ...s, correction } : s)
  }

  /**
   * TES-688: the note of a schedule as an addCorrection action, checked without writing: only with a publish, only for
   * a type with a corrections log, a valid kind and text, and a dry run of the write itself (content:write on the type,
   * a locked type). Null without a note.
   */
  #scheduleNote(ctx: Ctx, raw: unknown, p: { docId: string; type: string; action: string; runAt: string }) {
    if (raw === undefined || raw === null) return null
    if (!isObj(raw)) throw new SepareError(400, 'invalid_correction', 'correction must be an object: { kind, text }', { details: { field: 'correction' }, hint: '{ "correction": { "kind": "update", "text": "Added the speakers of the second day." } }' })
    if (p.action !== 'publish') throw new SepareError(400, 'invalid_correction', 'A note for readers goes with a scheduled publish, not an unpublish', { details: { field: 'correction' }, hint: 'Leave correction out, or schedule action "publish"' })
    if (!correctionsField(this.app.schemas.get(ctx.project.id).get(p.type))) throw correctionsNotEnabled(p.type)
    const c = newCorrection({ kind: raw.kind, text: raw.text, date: p.runAt })
    const action = { actionType: 'addCorrection' as const, id: p.docId, kind: c.kind, text: c.text, date: c.date }
    this.app.content.actions(ctx, [action], { dryRun: true })
    return action
  }

  /**
   * TES-559: a publish schedule before the draft's embargo is refused (409 embargoed, the hint names the embargo time);
   * at or after it is accepted. The draft may still change: the scheduled publish is checked again when it runs.
   */
  #assertScheduleAfterEmbargo(ctx: Ctx, docId: string, draft: Doc, pub: Doc | undefined, runAt: string) {
    const e = publishEmbargo(this.app.schemas.get(ctx.project.id).get(draft._type), { ...draft, _id: docId }, pub, Date.parse(runAt))
    if (e) throw embargoed(e, { at: runAt, what: 'schedule' })
  }

  listSchedules(ctx: Ctx, opts: { documentId?: string; states?: DocumentSchedule['state'][] } = {}) {
    this.#need(ctx, 'content:read')
    const raw = this.app.store.load(ctx.ds)
    return this.store.schedules(ctx.ds.id, { documentId: opts.documentId?.replace(/^drafts\./, ''), states: opts.states }).filter((s) => {
      const d = raw.get(`drafts.${s.documentId}`) ?? raw.get(s.documentId)
      // TES-450: the type of a deleted document is unknown, so its schedule is only shown to callers who read every type.
      return d ? this.app.content.canRead(ctx, d) : !limitsReads(ctx.access) && !this.app.content.hiddenIn(ctx).has(s.documentId) // TES-556
    }).map((s) => this.scheduleView(s))
  }

  cancelSchedule(ctx: Ctx, scheduleId: string) {
    this.#need(ctx, 'content:publish')
    const s = this.store.schedule(scheduleId)
    if (!s || s.datasetId !== ctx.ds.id) throw new SepareError(404, 'schedule_not_found', `Schedule ${scheduleId} not found`, { hint: 'list_schedules shows the pending ones' })
    // WS-Y (Y-09): only someone who may publish the document's type cancels its schedule.
    const raw = this.app.store.load(ctx.ds)
    const d = raw.get(`drafts.${s.documentId}`) ?? raw.get(s.documentId)
    if (d && !this.app.content.canRead(ctx, d)) throw new SepareError(404, 'schedule_not_found', `Schedule ${scheduleId} not found`, { hint: 'list_schedules shows the pending ones' })
    if (d && !can(ctx.access, 'content:publish', ctx.ds.name, d._type)) throw new SepareError(403, 'type_not_allowed', `You may not publish "${d._type}" documents`)
    if (d && s.plannedBy !== ctx.access.author) assertActionInScope(this.app.content, ctx, s.documentId, s.action) // TES-583: everybody may take back their own plan
    if (!this.store.updateSchedule(s.id, { state: 'cancelled' }, ['scheduled', 'failed'])) throw new SepareError(409, 'schedule_state', `Schedule ${scheduleId} is ${s.state}`)
    this.#audit(ctx, 'schedule.cancelled', null, { scheduleId: s.id, documentId: s.documentId, action: s.action })
    this.onScheduleChange?.()
    return this.scheduleView(this.store.schedule(s.id)!)
  }

  /**
   * TES-501: move a pending (or failed) single-document schedule to another time, with the checks of making it
   * (content:publish on the type, a readable document, a type that allows scheduling, a future time). The caller is its
   * planner from then on (TES-981). `dryRun` writes nothing.
   */
  rescheduleDocument(ctx: Ctx, scheduleId: string, input: { at?: string; timezone?: string | null }, opts: { dryRun?: boolean } = {}) {
    this.#need(ctx, 'content:publish')
    const missing = () => new SepareError(404, 'schedule_not_found', `Schedule ${scheduleId} not found`, { hint: 'list_schedules shows the pending ones' })
    const s = this.store.schedule(scheduleId)
    if (!s || s.datasetId !== ctx.ds.id) throw missing()
    const raw = this.app.store.load(ctx.ds)
    const pub = raw.get(s.documentId), draft = raw.get(`drafts.${s.documentId}`)
    const d = draft ?? pub
    if (!d || !this.#readableDoc(ctx, d) || (pub && !this.#readableDoc(ctx, pub))) throw missing()
    if (!can(ctx.access, 'content:publish', ctx.ds.name, d._type)) throw new SepareError(403, 'type_not_allowed', `You may not publish "${d._type}" documents`)
    const locked = this.app.sharing.refusal(ctx, d, 'edit') // TES-852
    if (locked) throw locked
    assertActionInScope(this.app.content, ctx, s.documentId, s.action) // TES-583
    if (s.state !== 'scheduled' && s.state !== 'failed') throw new SepareError(409, 'schedule_state', `Schedule ${scheduleId} is ${s.state}`, { hint: 'Only pending and failed schedules can move; make a new one with schedule_document' })
    if (!schedulingEnabled(this.app.schemas.get(ctx.project.id).get(d._type))) {
      throw new SepareError(422, 'scheduling_disabled', `"${d._type}" documents cannot be scheduled (the type sets options.schedule to false)`, { details: { type: d._type }, hint: 'Cancel the schedule, or let an admin remove options.schedule from the type' })
    }
    assertTypesUnlocked(this.app, ctx.project.id, [d._type]) // TES-684: cancel it instead; it would fail at its time
    if (!input.at) throw new SepareError(422, 'publish_at_required', 'Rescheduling needs "at"', { hint: '"at": "2026-12-01T09:00:00Z"' })
    const runAt = isoTime(input.at, 'at')
    if (Date.parse(runAt) <= Date.now()) throw new SepareError(422, 'publish_at_in_past', `${runAt} is in the past`, { hint: 'Pick a future time, or publish now' })
    if (s.action === 'publish' && draft) this.#assertScheduleAfterEmbargo(ctx, s.documentId, draft, pub, runAt) // TES-559
    const timezone = input.timezone !== undefined ? zone(input.timezone) : s.timezone
    const change = { from: s.runAt, to: runAt }
    if (opts.dryRun) return { dryRun: true, schedule: { ...s, runAt, timezone, state: 'scheduled' as const, error: null, plannedBy: ctx.access.author, waiting: null }, ...change }
    if (!this.store.moveSchedule(s.id, runAt, timezone, plannerOf(this.app, ctx.access))) throw new SepareError(409, 'schedule_state', `Schedule ${scheduleId} already ran or was cancelled`)
    this.#audit(ctx, 'schedule.rescheduled', null, { scheduleId: s.id, documentId: s.documentId, action: s.action, runAt, ...change })
    this.onScheduleChange?.()
    return { dryRun: false, schedule: this.scheduleView(this.store.schedule(s.id)!), ...change }
  }

  // ------------------------------------------------------------------ scheduler
  /**
   * System context the scheduler publishes with (revisions are authored by "system:scheduler"). TES-910: with
   * content:private-fields, so private fields and form submissions publish as scheduled; form submissions only while who
   * scheduled them may still read them (mayPublish).
   */
  systemCtx(project: Project, ds: Dataset): Ctx {
    const access: Access = { principal: { kind: 'anonymous' }, projectId: project.id, perms: expand(['content:read', 'content:write', 'content:publish', 'assets:write', 'content:private-fields']), datasets: null, types: UNRESTRICTED, writeScopes: NO_WRITE_SCOPES, author: SCHEDULER }
    return { project, ds, access }
  }

  /**
   * TES-981: why `ctx`'s access may not publish these versions or this document (the checks of planning it now), or null.
   * TES-910: form submissions (visitors' personal data) also need content:private-fields.
   */
  mayPublish(ctx: Ctx, what: { release: string } | { schedule: DocumentSchedule }): SepareError | null {
    try {
      assertCan(ctx.access, 'content:publish', ctx.ds.name)
      let types: string[]
      if ('release' in what) {
        const versions = this.store.versions(ctx.ds.id, what.release)
        this.#assertScope(ctx, versions, 'content:publish')
        this.#assertEditable(ctx, versions)
        types = versions.map((v) => v.type)
      } else {
        const raw = this.app.store.load(ctx.ds), id = what.schedule.documentId
        const doc = raw.get(`drafts.${id}`) ?? raw.get(id)
        if (!doc) return null // gone: the run says so
        this.#assertDocument(ctx, id, what.schedule.action)
        types = [doc._type]
      }
      const forms = privacyOf(this.app.schemas.get(ctx.project.id)).forms
      const form = types.find((t) => forms.has(t))
      if (form && !readsSubmissions(ctx.access, ctx.ds.name)) throw formSubmissionsForbidden(form, true)
      return null
    } catch (e) {
      if (e instanceof SepareError && e.status < 500) return e
      throw e
    }
  }
  /** The caller reads the document (both versions), may publish its type, and may edit it when it is restricted or locked (TES-852). */
  #assertDocument(ctx: Ctx, docId: string, action: 'publish' | 'unpublish') {
    const raw = this.app.store.load(ctx.ds)
    const pub = raw.get(docId), draft = raw.get(`drafts.${docId}`)
    const doc = draft ?? pub
    if (!doc || !this.app.content.canRead(ctx, doc) || (pub && !this.app.content.canRead(ctx, pub))) throw documentNotFound(docId)
    if (!can(ctx.access, 'content:publish', ctx.ds.name, doc._type)) throw new SepareError(403, 'type_not_allowed', `You may not publish "${doc._type}" documents`)
    const locked = this.app.sharing.refusal(ctx, doc, 'edit')
    if (locked) throw locked
    assertActionInScope(this.app.content, ctx, docId, action) // TES-583: their write limits, with the draft as it is now
  }
  /** TES-981: why the plan may not run now: everybody whose right it needs must be able to publish it. */
  #heldBack(ctx: Ctx, planner: Planner, what: Parameters<ReleaseService['mayPublish']>[1]): WaitingCode | null {
    const who = plannerAccess(this.app, ctx.project.id, planner)
    if (who === null) return null
    if (typeof who === 'string') return who
    return who.every((access) => !this.mayPublish({ ...ctx, access }, what)) ? null : 'planner_not_allowed'
  }

  /** Undefined for archived projects: their schedules wait (and publish on the first run after unarchiving). */
  #ctxFor(datasetId: string, projectId: string): Ctx | undefined {
    if (this.app.admin.isArchived(projectId)) return undefined
    if (this.app.admin.suspendedOrganization(projectId)) return undefined // WS-O3 (O3-11): they wait out a suspension too
    const project = this.app.admin.project(projectId)
    const ds = project && this.app.admin.datasets(projectId).find((d) => d.id === datasetId)
    if (ds && activeFreeze(this.app.admin.dataset(projectId, ds.name))) return undefined // TES-536: they wait out a freeze too
    return project && ds ? this.systemCtx(project, ds) : undefined
  }

  /**
   * Publish every due release and run every due single-document schedule. Idempotent: state guards run inside the commit.
   * TES-981: a plan whose planner may not publish it (every document of a release) is held back whole and waits for a
   * person (`waiting: true`): it never runs by itself after that.
   */
  runDue(now = new Date()): { releases: Ran[]; schedules: Ran[] } {
    const out = { releases: [] as Ran[], schedules: [] as Ran[] }
    const iso = now.toISOString()
    for (const r of this.store.dueReleases(iso)) {
      const ctx = this.#ctxFor(r.datasetId, r.projectId)
      if (!ctx) continue
      const held = this.#heldBack(ctx, this.store.releasePlanner(r), { release: r.id })
      if (held) {
        if (this.store.holdRelease(ctx.ds.id, r.id, { since: nowIso(), code: held })) this.#audit(ctx, 'release.waiting', this.store.release(ctx.ds.id, r.id)!, { reason: held, publishAt: r.publishAt })
        out.releases.push({ id: r.id, ok: false, waiting: true, error: held })
        continue
      }
      try { this.publish(ctx, r.id, { scheduled: true }); out.releases.push({ id: r.id, ok: true }) } catch (e) { out.releases.push({ id: r.id, ok: false, error: errorOf(e).code }) }
    }
    for (const s of this.store.dueSchedules(iso)) {
      const ctx = this.#ctxFor(s.datasetId, s.projectId)
      if (!ctx) continue
      const held = this.#heldBack(ctx, this.store.schedulePlanner(s), { schedule: s })
      if (held) {
        if (this.store.holdSchedule(s.id, { since: nowIso(), code: held })) this.#audit(ctx, 'schedule.waiting', null, { scheduleId: s.id, documentId: s.documentId, action: s.action, reason: held, runAt: s.runAt })
        out.schedules.push({ id: s.id, ok: false, waiting: true, error: held })
        continue
      }
      out.schedules.push(this.#runSchedule(ctx, s))
    }
    return out
  }

  #runSchedule(ctx: Ctx, s: DocumentSchedule): Ran {
    const txId = newTxId()
    let claimed = false
    try {
      const w = this.app.content.actions(ctx, [{ actionType: s.action, id: s.documentId }], {
        mentionsBy: s.plannedBy, // TES-482 (N3): new mentions are notified in the name of who scheduled it
        transactionId: txId,
        inTransaction: () => {
          claimed = this.store.updateSchedule(s.id, { state: 'done', transactionId: txId })
          if (!claimed) throw new SepareError(409, 'schedule_state', `Schedule ${s.id} already ran`)
        },
      })
      if (!w.transactionId) this.store.updateSchedule(s.id, { state: 'done' }) // nothing left to do (already published / offline)
      this.#audit(ctx, `schedule.${s.action === 'publish' ? 'published' : 'unpublished'}`, null, { scheduleId: s.id, documentId: s.documentId, transactionId: w.transactionId || null })
      return { id: s.id, ok: true }
    } catch (e) {
      if (e instanceof SepareError && e.code === 'schedule_state') return { id: s.id, ok: true }
      const error = errorOf(e)
      this.store.updateSchedule(s.id, { state: 'failed', error })
      this.#audit(ctx, 'schedule.failed', null, { scheduleId: s.id, documentId: s.documentId, error: error.code, message: error.message })
      // TES-528 (TES-519): like release.failed, a webhook; the person who scheduled it finds it in Tasks (schedule_failed).
      try { this.#scheduleWebhook(ctx, this.store.schedule(s.id) ?? { ...s, state: 'failed', error }, 'schedule.failed') } catch { /* the schedule's state is what counts */ }
      // TES-530: and gets one email (switch publishing.failed), naming the document only when they may read it.
      try {
        notifyPublishFailed(this.app, ctx.project, ctx.ds, { scheduledBy: s.plannedBy, key: `schedule-failed:${s.id}:${s.runAt}`, action: s.action === 'unpublish' ? 'unpublish' : 'publish', error: error.message, path: tasksView('schedules'),
          what: (access) => {
            const raw = this.app.store.load(ctx.ds)
            const doc = raw.get(`drafts.${s.documentId}`) ?? raw.get(s.documentId)
            const title = doc && this.app.content.canRead({ ...ctx, access }, doc) ? documentTitle(this.app.schemas.get(ctx.project.id).get(doc._type as string), doc, ctx.project.settings.i18n.defaultLanguage) : null
            return title ? `“${title}”` : null // null: the email says "a document" and leaves the error out
          } })
      } catch { /* the schedule's state is what counts */ }
      return { id: s.id, ok: false, error: error.code }
    }
  }

  /**
   * TES-981: a person publishes (or unpublishes) what a waiting schedule planned, now and with their own right. `rev`:
   * the draft they looked at. The schedule is closed in the same transaction.
   */
  runWaiting(ctx: Ctx, scheduleId: string, opts: { rev?: string; dryRun?: boolean } = {}) {
    this.#need(ctx, 'content:publish')
    const s = this.store.schedule(scheduleId)
    if (!s || s.datasetId !== ctx.ds.id || s.state !== 'scheduled' || !s.waiting) throw new SepareError(409, 'schedule_state', `Schedule ${scheduleId} does not wait for a person`, { hint: 'list_schedules shows what is planned and what waits' })
    this.#assertDocument(ctx, s.documentId, s.action)
    const txId = newTxId()
    const action = { actionType: s.action, id: s.documentId, ...(s.action === 'publish' && opts.rev ? { ifDraftRevisionId: opts.rev } : {}) }
    if (opts.dryRun) { this.app.content.actions(ctx, [action], { dryRun: true }); return s }
    const w = this.app.content.actions(ctx, [action], {
      transactionId: txId,
      inTransaction: () => { if (!this.store.updateSchedule(s.id, { state: 'done', transactionId: txId })) throw new SepareError(409, 'schedule_state', `Schedule ${s.id} was decided meanwhile`, { hint: 'Reload the Inbox' }) },
    })
    if (!w.transactionId) this.store.updateSchedule(s.id, { state: 'done' })
    this.#audit(ctx, `schedule.${s.action === 'publish' ? 'published' : 'unpublished'}`, null, { scheduleId: s.id, documentId: s.documentId, transactionId: w.transactionId || null })
    return this.store.schedule(s.id)!
  }

  // ------------------------------------------------------------------ deleted documents (TES-519)
  /**
   * After a committed write that deletes documents, on every delete path (they all commit through ContentService):
   *  - a document that is gone (no draft, no published version) has its pending schedules cancelled, and its versions
   *    leave the open releases, so publishing a release does not create it again. The versions are kept with its Trash
   *    row; a restore puts them back (restorePlan, restoreVersions);
   *  - a discarded draft cancels the pending publishes of the document: there is nothing left for them to publish.
   * A schedule that waits for a person is done when its document was published (or taken offline) another way.
   * A scheduled release that loses a version stays scheduled and publishes the rest.
   */
  #onCommit(ctx: Ctx, w: PreparedWrite) {
    if (!w.deletes.length) return
    const raw = this.app.store.load(ctx.ds)
    const gone = new Set<string>(), discarded = new Set<string>()
    for (const id of w.deletes) {
      const base = id.replace(/^drafts\./, '')
      if (!raw.has(base) && !raw.has(`drafts.${base}`)) gone.add(base)
      else if (id !== base && w.kinds.get(id) === 'discard') discarded.add(base)
    }
    let cancelled = false
    for (const s of this.store.schedules(ctx.ds.id, { states: ['scheduled'] })) {
      // TES-981: what a waiting schedule planned happened another way (somebody published it): nothing waits any more.
      if (s.waiting && !gone.has(s.documentId) && !discarded.has(s.documentId) && w.deletes.some((id) => id.replace(/^drafts\./, '') === s.documentId)
        && (s.action === 'publish' ? !raw.has(`drafts.${s.documentId}`) : !raw.has(s.documentId))) {
        this.store.updateSchedule(s.id, { state: 'done', transactionId: w.transactionId })
        continue
      }
      const reason = gone.has(s.documentId) ? 'document_deleted' : discarded.has(s.documentId) && s.action === 'publish' ? 'draft_discarded' : null
      if (!reason || !this.store.updateSchedule(s.id, { state: 'cancelled' }, ['scheduled'])) continue
      cancelled = true
      this.#audit(ctx, 'schedule.cancelled', null, { scheduleId: s.id, documentId: s.documentId, action: s.action, reason }, w.previous)
    }
    if (cancelled) this.onScheduleChange?.()
    if (!gone.size) return
    const kept = new Map<string, TrashReleaseVersion[]>()
    for (const m of this.store.openMembership(ctx.ds.id)) {
      if (!gone.has(m.documentId)) continue
      const v = this.store.version(ctx.ds.id, m.releaseId, m.documentId)
      const r = this.store.release(ctx.ds.id, m.releaseId)
      if (!v || !r || !this.store.removeVersion(ctx.ds.id, m.releaseId, m.documentId)) continue
      let list = kept.get(m.documentId)
      if (!list) kept.set(m.documentId, (list = []))
      list.push({ releaseId: v.releaseId, action: v.action, type: v.type, document: v.document, rev: v.rev, baseRev: v.baseRev, createdBy: v.createdBy, editors: v.editors ?? null })
      this.#audit(ctx, 'release.document_removed', r, { documentId: m.documentId, type: v.type, reason: 'document_deleted' }, w.previous)
    }
    for (const [id, list] of kept) this.app.store.trashAttachVersions(ctx.ds, id, list)
  }

  /**
   * What a restore from the Trash does with the versions a deleted document had in releases: back into the releases
   * that are still open; not into one that was published, archived or deleted meanwhile, or that holds the document again.
   */
  restorePlan(ctx: Ctx, documentId: string, saved: TrashReleaseVersion[] | null | undefined): RestorePlan {
    const out: RestorePlan = { restore: [], restored: [], skipped: [] }
    for (const v of saved ?? []) {
      const r = this.store.release(ctx.ds.id, v.releaseId)
      const reason = !r ? 'deleted' : r.state === 'archived' ? 'archived' : r.state === 'published' ? 'published' : this.store.version(ctx.ds.id, v.releaseId, documentId) ? 'exists' : null
      if (reason) out.skipped.push({ releaseId: v.releaseId, title: r?.title ?? null, reason })
      else { out.restore.push(v); out.restored.push({ releaseId: v.releaseId, title: r!.title }) }
    }
    return out
  }

  /** Put the versions of a restored document back (the restore's transaction calls it); the releases' activity says so. */
  restoreVersions(ctx: Ctx, documentId: string, list: TrashReleaseVersion[]) {
    for (const v of list) {
      const r = this.store.release(ctx.ds.id, v.releaseId)
      if (!r || !OPEN.includes(r.state)) continue
      this.store.putVersion(ctx.ds.id, { releaseId: v.releaseId, documentId, action: v.action, type: v.type, document: v.document, rev: v.rev, baseRev: v.baseRev, createdBy: v.createdBy, editors: v.editors ?? null })
      this.#audit(ctx, 'release.document_added', r, { documentId, type: v.type, action: v.action, reason: 'document_restored' })
    }
  }

  // ------------------------------------------------------------------ events
  #audit(ctx: Ctx, action: ActivityAction, r: Release | null, details: Record<string, unknown> = {}, previous?: ReadonlyMap<string, Doc | null>) {
    const system = ctx.access.author === SCHEDULER
    // TES-472: the summary names the release and the document by their titles. The document's type goes on the event,
    // so readers who may not read that type (or its private documents) never see it; private documents keep no title.
    const docId = typeof details.documentId === 'string' && details.documentId ? details.documentId : null
    const ref = docId ? documentRef(this.app, ctx, docId, previous) : null
    const doc = docId ? docName(ref!.label, docId) : ''
    const rel = r ? `the release “${r.title}”` : ''
    const verb = details.action === 'unpublish' ? 'unpublishing' : 'publishing'
    const summary: Record<string, string> = {
      'release.document_added': details.reason === 'document_restored' ? `Put ${doc} back into ${rel} (restored from the Trash)` : `Added ${doc} to ${rel}`,
      'release.document_removed': details.reason === 'document_deleted' ? `Removed ${doc} from ${rel} (the document was deleted)` : `Removed ${doc} from ${rel}`,
      'schedule.created': `Scheduled the ${verb} of ${doc}${typeof details.runAt === 'string' ? ` for ${details.runAt}` : ''}`,
      'schedule.rescheduled': `Moved the scheduled ${verb} of ${doc}${typeof details.runAt === 'string' ? ` to ${details.runAt}` : ''}`,
      'schedule.cancelled': `Cancelled the scheduled ${verb} of ${doc}${details.reason === 'document_deleted' ? ' (the document was deleted)' : details.reason === 'draft_discarded' ? ' (its draft was discarded)' : ''}`, 'schedule.failed': `The scheduled ${verb} of ${doc} failed`,
      'schedule.waiting': `Held back the scheduled ${verb} of ${doc}: whoever planned it may not publish it`,
    }
    this.app.activity?.record({
      action, projectId: ctx.project.id, dataset: ctx.ds.name,
      actor: system ? { kind: 'system', id: SCHEDULER, label: 'Scheduler' } : ctx.access,
      target: r ? { type: 'release', id: r.id, label: r.title } : { type: 'document', id: docId ?? '', label: ref?.label ?? null },
      docType: ref?.type ?? (typeof details.type === 'string' ? details.type : null),
      ...(summary[action] && (r || !action.startsWith('release.')) ? { summary: summary[action] } : {}),
      details: r ? { title: r.title, state: r.state, ...details } : details,
    })
  }

  /** Release webhooks (`release.*` events). Runs inside the caller's transaction so deliveries commit with the change. */
  /**
   * TES-528: `schedule.failed` to the dataset's hooks that subscribe to it: the schedule, its document and the error.
   * A private document is named only to hooks that opted into private data (as for release events).
   */
  #scheduleWebhook(ctx: Ctx, s: DocumentSchedule, op: 'schedule.failed') {
    const hooks = this.app.admin.hooksForDataset(ctx.ds.id).filter((h) => (h.events as string[]).includes(op))
    if (!hooks.length) return
    const raw = this.app.store.load(ctx.ds)
    const doc = raw.get(`drafts.${s.documentId}`) ?? raw.get(s.documentId)
    const priv = !!doc && isPrivateDoc(doc, privacyOf(this.app.schemas.get(ctx.project.id)))
    const schedule = { id: s.id, action: s.action, runAt: s.runAt, timezone: s.timezone, state: s.state }
    const tx = `sfail-${newTxId()}`
    for (const h of hooks) {
      if (priv && !h.includePrivate) continue
      this.app.admin.enqueueDelivery({ webhookId: h.id, transactionId: tx, documentId: s.documentId, operation: op,
        body: JSON.stringify({ _operation: op, schedule, document: { _id: s.documentId, _type: doc?._type ?? null }, error: s.error }) }, h.debounceSeconds)
    }
  }

  #webhooks(ctx: Ctx, r: Release, op: string, txId: string, versions: ReleaseVersion[], extra: Record<string, unknown> = {}) {
    for (const l of this.eventListeners) l(ctx, op, r, txId, versions) // TES-281: in the same transaction (a throw rolls it back)
    const hooks = this.app.admin.hooksForDataset(ctx.ds.id).filter((h) => (h.events as string[]).includes(op))
    if (!hooks.length) return
    const privacy = privacyOf(this.app.schemas.get(ctx.project.id))
    const live = this.app.store.load(ctx.ds)
    const release = { id: r.id, title: r.title, description: r.description, releaseType: r.releaseType, state: r.state, publishAt: r.publishAt, timezone: r.timezone, publishedAt: r.publishedAt, reverts: r.reverts }
    for (const h of hooks) {
      // Private documents (form submissions; TES-455: private documents of per-document types) are only named to hooks that opted in.
      const documents = versions.filter((v) => h.includePrivate || !isPrivateDoc(live.get(v.documentId) ?? { _type: v.type }, privacy)).map((v) => ({ _id: v.documentId, _type: v.type, action: v.action }))
      this.app.admin.enqueueDelivery({ webhookId: h.id, transactionId: txId, documentId: r.id, operation: op,
        body: JSON.stringify({ _operation: op, release, documents, ...(op === 'release.published' ? { transactionId: txId } : {}), ...extra }) }, h.debounceSeconds)
    }
  }
}

/** TES-519: what a restore from the Trash does with a document's kept release versions. */
export interface RestorePlan {
  restore: TrashReleaseVersion[]
  restored: { releaseId: string; title: string }[]
  skipped: { releaseId: string; title: string | null; reason: 'published' | 'archived' | 'deleted' | 'exists' }[]
}

function stripSystem(d: Doc): Doc {
  const { _rev: _r, _createdAt: _c, _updatedAt: _u, _originalId: _o, ...rest } = d as Obj
  return rest as Doc
}

