// 0.40 (T, TES-387): the Trash, like Sanity's trash plugin. Deleted documents and media assets of a dataset, each with
// its last versions (see 000_baseline.sql and ./trash-entries.ts):
//  - list:    filter by type, by who deleted and when, search by title or id; only types the reader may read (read
//             scope, dataset scope; private types are never in the Trash and never listed).
//  - item:    the last versions, read-only (the Studio's Trash item page); a media file's preview image.
//  - restore: as it was (published again if it was published and the caller may publish, else a draft) or as a draft.
//             Goes through ContentService, so references and URLs come back with it and a slug or URL another
//             document took meanwhile is a 409 restore_conflict naming the field. Assets get their file back.
//             0.43 (TES-389): a tree page takes back the child pages its deletion moved up, in the same transaction,
//             when they still sit where the deletion put them.
//  - purge:   Delete permanently (admins): the entry, the document's revisions and, for an asset nobody else holds,
//             its file.
// Items are kept as long as revision history (settings.history.days): the retention job empties older ones
// (expireTrash).
import { assertNotAiDestroy } from '../ai/runtime/scope.ts' // TES-551 (security review)
import { readFileSync, mkdirSync, renameSync } from 'node:fs'
import { activeFreeze } from './freeze.ts' // TES-536
import { assertContentWritable } from './gate.ts' // TES-878: the one write gate
import { assertTypesUnlocked } from './type-lock.ts' // TES-684
import { dirname, extname } from 'node:path'
import type { App } from '../server/context.ts'
import type { Ctx, Mutation } from './service.ts'
import { systemCommit } from './service.ts'
import type { Doc } from '../query/index.ts'
import type { Dataset, TrashChild, TrashQuery, TrashRow } from '../store/types.ts'
import { SepareError } from '../lib/errors.ts'
import { aroundHooks } from '../lib/hooks.ts'
import { can, scopeWrites, assertCan } from '../auth/permissions.ts'
import { privateTypes, canReadPrivate, isPrivateLibraryFile, privacyOf } from './visibility.ts'
import { seesPrivate } from '../media/visibility.ts' // TES-982
import { ASSET_TYPES } from '../schema/builtins.ts'
import { LocalBlobStorage, blobLocalPath, type BlobStorage } from '../media/media.ts'
import { historySettings } from './retention.ts'
import { contentSummary } from '../activity/summary.ts'
import { parentOf } from '../taxonomy/hierarchy.ts'
import { documentTitle } from '../schema/title.ts'
import { releases, type RestorePlan } from '../releases/service.ts' // TES-519
import { baseOf } from '../lib/names.ts'
import { assertVersionsInFilters } from './write-scope.ts' // TES-583
import { authorLabels } from '../identity/author-label.ts' // 0.121

/** At most this many ids per restore or purge call. */
export const TRASH_BATCH = 100

export interface TrashItem {
  id: string
  type: string
  title: string | null
  /** document, or asset for a media file */
  kind: 'document' | 'asset'
  deletedAt: string
  /** When the retention job empties it (deletedAt + settings.history.days); null while retention is off. */
  expiresAt: string | null
  deletedBy: { id: string; label: string }
  /** The surface of the deleting write when an agent or token made it (mcp, api, …). */
  via: string | null
  transactionId: string
  /** Which versions existed when it was deleted. */
  published: boolean
  draft: boolean
  /** What a restore without `as` does for this caller: published again, or a draft. */
  restoreAs: 'published' | 'draft'
}

// ------------------------------------------------------------------------------------------------ visibility

/** The reader's type scope as SQL filters (C15 canReadType): a read list without "*" lists its types; private types it may not read are excluded. */
function scopeOf(app: App, ctx: Ctx): { allow: string[] | null; deny: string[]; exclude?: string[] } {
  const schema = app.schemas.get(ctx.project.id)
  const priv = [...privateTypes(schema)]
  // TES-586, TES-894: types whose feature lists its own Trash (notes and notebooks) are not in these lists.
  const deny = [...new Set([...(canReadPrivate(ctx.access, ctx.ds.name) ? priv.filter((t) => !app.content.canReadType(ctx, t)) : priv), ...app.content.lifecycle.ownTrash])]
  const named = app.content.readableTypes(ctx)
  const allow = named ? [...new Set([...named, ...ASSET_TYPES])] : null
  const exclude = hiddenTrash(app, ctx)
  return { allow, deny, ...(exclude.length ? { exclude } : {}) }
}

/**
 * TES-556: Trash rows of restricted documents the caller is not invited to: the documents restricted by their own list
 * (their rows outlive the deletion), and deleted pages of tree types that inherited a restriction from a page still in
 * the tree. TES-850: the sharing rule's hidden set holds both (it judges deleted pages on their last versions, all
 * Trash rows of tree types in one query); the Trash filters by it as one SQL parameter. Empty where nothing is
 * restricted, and for admins.
 */
function hiddenTrash(app: App, ctx: Ctx): string[] {
  // TES-982: private files, for a token without the grant.
  const files = seesPrivate(ctx) ? [] : app.store.trashOfTypes(ctx.ds, [...ASSET_TYPES]).filter((r) => [r.published, r.draft].some((d) => d && isPrivateLibraryFile(d))).map((r) => r.id)
  if (!app.content.sharing?.any(ctx.project.id)) return files
  return [...files, ...app.content.hiddenIn(ctx)]
}

/** May the caller see Trash rows of this type? (The SQL scope already filters; this is the per-row check.) */
function visible(app: App, ctx: Ctx, type: string): boolean {
  if (ASSET_TYPES.has(type)) return true
  if (app.content.lifecycle.ownTrash.has(type)) return false
  if (privateTypes(app.schemas.get(ctx.project.id)).has(type) && !canReadPrivate(ctx.access, ctx.ds.name)) return false
  return app.content.canReadType(ctx, type)
}

/**
 * TES-455: one row, for a token without the private grant of a type with per-document visibility: its versions must be
 * public (the row is listed by type; a deleted private document must not show up among the public ones).
 */
function rowVisible(app: App, ctx: Ctx, row: Pick<TrashRow, 'id' | 'type'> & Partial<Pick<TrashRow, 'published' | 'draft'>>): boolean {
  if (!visible(app, ctx, row.type)) return false
  if (ASSET_TYPES.has(row.type) && !seesPrivate(ctx)) { // TES-982
    const file = row.published !== undefined || row.draft !== undefined ? row : app.store.trashItem(ctx.ds, row.id)
    if (!file || [file.published, file.draft].some((d) => d && isPrivateLibraryFile(d))) return false
  }
  // TES-556: a restricted document (or a page below one) only for its people: the read rule on its last versions.
  if (app.content.sharing?.any(ctx.project.id) && !can(ctx.access, 'admin')) {
    const full = row.published !== undefined || row.draft !== undefined ? row : app.store.trashItem(ctx.ds, row.id)
    if (!full || [full.published, full.draft].some((d) => d && !app.content.canRead(ctx, d))) return false
  }
  const privacy = privacyOf(app.schemas.get(ctx.project.id))
  if (!privacy.perDocument.has(row.type) || app.content.canReadType(ctx, row.type, 'private')) return true
  const full = row.published !== undefined || row.draft !== undefined ? row : app.store.trashItem(ctx.ds, row.id)
  return !!full && [full.published, full.draft].every((d) => !d || app.content.canRead(ctx, d))
}

function notInTrash(id: string, dataset: string): SepareError {
  return new SepareError(404, 'not_found', `Document ${id} is not in the Trash of "${dataset}"`, {
    hint: `List what can be restored with GET /p/<project>/v1/trash/${dataset} or the MCP tool list_deleted_documents`,
  })
}

/** A Trash row the caller may see, or 404 (rows outside the read scope behave as missing). */
function rowFor(app: App, ctx: Ctx, id: string): TrashRow {
  const row = app.store.trashItem(ctx.ds, baseOf(String(id)))
  if (!row || !rowVisible(app, ctx, row)) throw notInTrash(baseOf(String(id)), ctx.ds.name)
  return row
}

// ------------------------------------------------------------------------------------------------ labels and items

function labeler(app: App, projectId: string) {
  const label = authorLabels(app, projectId, { email: true }) // 0.121: the one author resolver
  return (author: string, agent: TrashRow['agent']): string => agent?.label || label(author).name
}

function canPublishType(ctx: Ctx, type: string): boolean {
  return ASSET_TYPES.has(type) ? can(ctx.access, 'assets:write', ctx.ds.name) : can(ctx.access, 'content:publish', ctx.ds.name) && scopeWrites(ctx.access, type)
}

function toItem(ctx: Ctx, r: TrashRow, label: (a: string, g: TrashRow['agent']) => string, days: number | null): TrashItem {
  const asset = ASSET_TYPES.has(r.type)
  return {
    id: r.id, type: r.type, title: r.title, kind: asset ? 'asset' : 'document', deletedAt: r.deletedAt,
    expiresAt: days === null ? null : new Date(Date.parse(r.deletedAt) + days * 864e5).toISOString(),
    deletedBy: { id: r.deletedBy, label: label(r.deletedBy, r.agent) }, via: r.agent?.via ?? null, transactionId: r.transactionId,
    published: asset || r.hasPublished, draft: !asset && r.hasDraft,
    restoreAs: asset || (r.hasPublished && canPublishType(ctx, r.type)) ? 'published' : 'draft',
  }
}

/** Days items are kept (settings.history.days), or null while retention is off. */
function keptDays(ctx: Ctx): number | null {
  const hs = historySettings(ctx.project.settings)
  return hs.retention ? hs.days : null
}

// ------------------------------------------------------------------------------------------------ stale rows

const swept = new WeakMap<App, Map<string, number>>()
/**
 * Rows of ids that exist again without passing the write pipeline's create path (a snapshot restore, a dataset
 * import, a file edit) are removed before a list. Once per content generation of the dataset; reads ids only.
 */
function sweep(app: App, ds: Dataset) {
  let m = swept.get(app)
  if (!m) swept.set(app, (m = new Map()))
  const gen = app.store.generation(ds)
  if (m.get(ds.id) === gen) return
  const raw = app.store.load(ds)
  const stale = app.store.trashIds(ds).filter((id) => raw.has(id) || raw.has(`drafts.${id}`))
  if (stale.length) app.store.trashRemove(ds, stale)
  m.set(ds.id, gen)
}

// ------------------------------------------------------------------------------------------------ list and item

export interface TrashListQuery {
  q?: string
  types?: string[]
  deletedBy?: string
  from?: string
  to?: string
  sort?: TrashQuery['sort']
  order?: TrashQuery['order']
  limit: number
  offset: number
}

export function listTrash(app: App, ctx: Ctx, q: TrashListQuery) {
  const days = keptDays(ctx)
  sweep(app, ctx.ds)
  const scope = scopeOf(app, ctx)
  const { rows, total } = app.store.trashList(ctx.ds, { ...scope, types: q.types, deletedBy: q.deletedBy, q: q.q?.trim() || undefined, from: q.from, to: q.to, sort: q.sort, order: q.order, limit: q.limit, offset: q.offset })
  const label = labeler(app, ctx.project.id)
  const f = app.store.trashFacets(ctx.ds, scope)
  return {
    keptDays: days,
    items: rows.filter((r) => rowVisible(app, ctx, r)).map((r) => toItem(ctx, r, label, days)), total,
    facets: { types: f.types.filter((t) => visible(app, ctx, t.type)), deletedBy: f.deletedBy.map((d) => ({ ...d, label: label(d.id, null) })) },
  }
}

/**
 * One Trash item with its last versions (read-only); `document` is the version a restore brings back first (draft, else
 * published). 0.43 (TES-389): `children` are the child pages its deletion moved up, each with what a restore does to it
 * now: `back` (moved back under it), `moved` (moved since: stays) or `missing` (deleted since).
 */
export function trashItem(app: App, ctx: Ctx, id: string) {
  const row = rowFor(app, ctx, id)
  const item = toItem(ctx, row, labeler(app, ctx.project.id), keptDays(ctx))
  const raw = app.store.load(ctx.ds)
  const def = app.schemas.get(ctx.project.id).get(row.type)
  const children = (row.children ?? []).map((c) => {
    const state = childState(raw, c)
    const doc = raw.get(`drafts.${c.id}`) ?? raw.get(c.id)
    const hidden = doc && !app.content.canRead(ctx, doc)
    return { id: c.id, title: hidden ? null : documentTitle(def, doc, ctx.project.settings.i18n.defaultLanguage) || null, state: hidden ? 'moved' as const : state }
  })
  // TES-519: the releases its versions go back into on a restore, and those they do not (published, archived or deleted meanwhile).
  const plan = row.releaseVersions?.length ? releases(app).restorePlan(ctx, row.id, row.releaseVersions) : null
  // TES-858: the stored versions without private fields unless the caller reads them.
  const seen = (d: Doc | null | undefined): Doc | null => (d ? app.content.redact(ctx, { ...d, _type: d._type ?? row.type }) : null)
  return { ...item, document: seen(row.draft ?? row.published), versions: { published: seen(row.published), draft: seen(row.draft) }, children,
    ...(plan ? { releases: { restored: plan.restored, skipped: plan.skipped } } : {}) }
}

// ------------------------------------------------------------------------------------------------ child pages (TES-389)

/** Where a moved child page is now: still where the deletion put it (`back`), moved since, or deleted since. */
function childState(raw: Map<string, Doc>, c: TrashChild): 'back' | 'moved' | 'missing' {
  const versions = [raw.get(c.id), raw.get(`drafts.${c.id}`)].filter((d): d is Doc => !!d)
  if (!versions.length) return 'missing'
  return versions.every((d) => parentOf(d) === c.parent) ? 'back' : 'moved'
}

/**
 * The mutations that move a restored page's children back under it (same transaction as the restore). A published
 * restore moves every existing version; a draft restore moves drafts only (a published child without a draft gets one),
 * so the published tree never points at a page that is not published.
 */
function childMoves(app: App, ctx: Ctx, row: TrashRow, published: boolean) {
  const raw = app.store.load(ctx.ds)
  const mutations: Mutation[] = []
  const movedBack: string[] = []
  const skipped: { id: string; reason: 'moved' | 'missing' }[] = []
  for (const c of row.children ?? []) {
    const state = childState(raw, c)
    const pub = raw.get(c.id), draft = raw.get(`drafts.${c.id}`)
    if (state !== 'back' || [pub, draft].some((d) => d && !app.content.canRead(ctx, d))) { skipped.push({ id: c.id, reason: state === 'missing' ? 'missing' : 'moved' }); continue }
    const set: Record<string, unknown> = { parent: { _type: 'reference', _ref: row.id } }
    if (c.order !== null) set.order = c.order
    const unset = c.order === null ? ['order'] : []
    const patch = (id: string) => mutations.push({ patch: { id, set, ...(unset.length ? { unset } : {}) } } as Mutation)
    if (published) {
      if (pub) patch(c.id)
      if (draft) patch(`drafts.${c.id}`)
    } else if (draft) patch(`drafts.${c.id}`)
    else {
      const { order: _o, ...rest } = pub as Doc
      mutations.push({ createOrReplace: { ...rest, ...set, _id: `drafts.${c.id}` } } as Mutation)
    }
    movedBack.push(c.id)
  }
  return { mutations, children: row.children?.length ? { movedBack, skipped } : undefined }
}

// ------------------------------------------------------------------------------------------------ restore

export interface RestoreResult {
  id: string
  ok: boolean
  restoredAs?: 'published' | 'draft'
  transactionId?: string
  dryRun?: boolean
  /** 0.43 (TES-389): a tree page's child pages that its deletion moved up: moved back, or left where they are now. */
  children?: { movedBack: string[]; skipped: { id: string; reason: 'moved' | 'missing' }[] }
  /** TES-519: the versions it had in releases when it was deleted: back in the releases that are still open, or not (with why). */
  releases?: Pick<RestorePlan, 'restored' | 'skipped'>
  warnings?: { code: string; message: string; hint?: string; details?: unknown }[]
  error?: { status: number; code: string; message: string; hint?: string; details?: unknown }
}

const asError = (e: unknown): RestoreResult['error'] => (e instanceof SepareError
  ? { status: e.status, code: e.code, message: e.message, ...(e.hint ? { hint: e.hint } : {}), ...(e.details !== undefined ? { details: e.details } : {}) }
  : { status: 500, code: 'internal_error', message: 'Internal server error' })

/** Restore one item; throws on failure (restoreFromTrash collects the errors of a bulk call). */
export function restoreOne(app: App, ctx: Ctx, id: string, opts: { as?: 'auto' | 'draft'; dryRun?: boolean } = {}): RestoreResult {
  assertContentWritable(app.admin, ctx.project.id, ctx.ds.name, { datasetOnly: true }) // TES-536: before any file moves (dry runs say so too)
  const row = rowFor(app, ctx, id)
  const raw = app.store.load(ctx.ds)
  if (raw.has(row.id) || raw.has(`drafts.${row.id}`)) {
    app.store.trashRemove(ctx.ds, [row.id])
    throw new SepareError(409, 'document_exists', `Document ${row.id} exists again`, { details: { id: row.id }, hint: 'It was created again after it was deleted; edit it instead. Its Trash entry was removed.' })
  }
  if (ASSET_TYPES.has(row.type)) return restoreAsset(app, ctx, row, !!opts.dryRun)
  assertCan(ctx.access, 'content:write', ctx.ds.name)
  assertTypesUnlocked(app, ctx.project.id, [row.type]) // TES-684: before any file moves (dry runs say so too)
  // TES-584: a version a review rule covers comes back live when an administrator restores it, or when it was approved.
  const review = opts.as !== 'draft' && row.published && canPublishType(ctx, row.type) ? app.reviews.needed(ctx, [{ after: { ...row.published, _id: row.id } }], { restore: true }) : null
  const asPublished = opts.as !== 'draft' && !!row.published && canPublishType(ctx, row.type) && !review
  const docs: Doc[] = []
  if (asPublished) {
    docs.push({ ...row.published!, _id: row.id })
    if (row.draft) docs.push({ ...row.draft, _id: `drafts.${row.id}` })
  } else docs.push({ ...(row.draft ?? row.published)!, _id: `drafts.${row.id}` })
  const kids = childMoves(app, ctx, row, asPublished)
  // TES-519: its versions go back into the releases that are still open, in the same transaction.
  const plan = releases(app).restorePlan(ctx, row.id, row.releaseVersions)
  assertVersionsInFilters(app.schemas.get(ctx.project.id), ctx, plan.restore.map((v) => ({ documentId: row.id, type: v.type, action: v.action, document: v.document }))) // TES-583
  try {
    const r = app.content.restoreDocuments(ctx, docs, { dryRun: opts.dryRun, inTransaction: plan.restore.length ? () => releases(app).restoreVersions(ctx, row.id, plan.restore) : undefined }, kids.mutations)
    // The commit took the id out of the Trash (any create does); nothing else to do.
    const note = releaseNote(plan)
    const warnings = [...publishedNote(ctx, row, asPublished), ...(note.warnings ?? [])]
    if (review) warnings.push({ code: 'review_required', message: 'It came back as a draft: this type is published only after a review', details: { id: row.id }, hint: review.hint })
    return { id: row.id, ok: true, restoredAs: asPublished ? 'published' : 'draft', transactionId: r.transactionId || undefined, dryRun: !!opts.dryRun, ...(kids.children ? { children: kids.children } : {}), ...note, ...(warnings.length ? { warnings } : {}) }
  } catch (e) {
    if (asPublished && e instanceof SepareError && (e.code === 'validation_failed' || e.code === 'path_conflict')) throw conflict(row, e)
    throw e
  }
}

/**
 * TES-620: a draft restore of a document that had both versions brings back the draft only, and the Trash entry goes
 * with the commit. The published version is still in the document's history (until the revision retention removes it):
 * the warning names its revision, so whoever may publish can restore it from History.
 */
function publishedNote(ctx: Ctx, row: TrashRow, asPublished: boolean): NonNullable<RestoreResult['warnings']> {
  if (asPublished || !row.published || !row.draft) return []
  const revision = typeof row.published._rev === 'string' ? row.published._rev : null
  const where = `the document's History${revision ? ` (revision ${revision})` : ''}`
  return [{ code: 'published_version_not_restored', message: 'Only the draft came back. The published version was not restored',
    details: { id: row.id, revision },
    hint: `${canPublishType(ctx, row.type) ? 'To make it live again, restore' : 'Someone who may publish can restore'} the published version from ${where} and publish it. Restoring it replaces the draft; the draft's changes stay in History` }]
}

/** TES-519: `releases` and, for versions that did not come back, a warning that names the releases and why. */
function releaseNote(plan: RestorePlan): Pick<RestoreResult, 'releases' | 'warnings'> {
  if (!plan.restored.length && !plan.skipped.length) return {}
  const releases = { restored: plan.restored, skipped: plan.skipped }
  if (!plan.skipped.length) return { releases }
  const why: Record<string, string> = { published: 'was published', archived: 'was archived', deleted: 'was deleted', exists: 'holds the document again' }
  return { releases, warnings: [{ code: 'release_versions_not_restored', details: { releases: plan.skipped },
    message: `Its version${plan.skipped.length > 1 ? 's' : ''} did not go back into ${plan.skipped.map((s) => `${s.title ? `“${s.title}”` : s.releaseId} (the release ${why[s.reason]})`).join(', ')}`,
    hint: 'Add the document to an open release again if it should still change with one (add_to_release)' }] }
}

/** A published restore that the write pipeline refused: name the fields (a slug or URL another document took meanwhile). */
function conflict(row: TrashRow, e: SepareError): SepareError {
  const errors = Array.isArray(e.details) ? (e.details as { documentId?: string; path?: string; code?: string; message?: string }[]).filter((x) => !x.documentId || baseOf(x.documentId) === row.id) : []
  const taken = errors.filter((x) => x.code === 'unique' || x.code === 'path_conflict')
  const first = taken[0] ?? errors[0]
  const what = row.title ? `“${row.title}”` : row.id
  const message = e.code === 'path_conflict' ? `${what} cannot be published again: ${e.message}`
    : first ? `${what} cannot be published again: ${first.path ? `${first.path}: ` : ''}${first.message ?? first.code}` : `${what} cannot be published again: ${e.message}`
  return new SepareError(409, 'restore_conflict', message, {
    details: { id: row.id, cause: e.code, errors: errors.length ? errors : e.details },
    hint: taken.length || e.code === 'path_conflict'
      ? 'Another document uses this slug or URL now. Restore it as a draft (as: "draft"), change the slug, then publish'
      : 'Restore it as a draft (as: "draft"), fix the listed fields, then publish',
  })
}

/** Restore many items, each in its own transaction: one failure does not stop the others. */
export function restoreFromTrash(app: App, ctx: Ctx, ids: string[], opts: { as?: 'auto' | 'draft'; dryRun?: boolean } = {}) {
  const results: RestoreResult[] = []
  for (const id of [...new Set(ids.map((x) => baseOf(String(x))))]) {
    try { results.push(restoreOne(app, ctx, id, opts)) } catch (e) { results.push({ id, ok: false, error: asError(e) }) }
  }
  return { dryRun: !!opts.dryRun, restored: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results }
}

// ------------------------------------------------------------------------------------------------ media files

const trashKey = (key: string) => `trash/${key}`

/** Move a blob (a rename on local disk; a copy and delete on remote storage). No-op when the source does not exist. */
function moveBlob(blobs: BlobStorage, from: string, to: string): boolean {
  if (!blobs.exists(from)) return false
  if (blobs instanceof LocalBlobStorage) {
    const dest = blobs.path(to)
    mkdirSync(dirname(dest), { recursive: true })
    renameSync(blobs.path(from), dest)
  } else {
    blobs.put(to, readFileSync(blobs.path(from)))
    blobs.delete(from)
  }
  return true
}

/** Where a Trash operation acts: the project and the dataset. */
interface Place { pid: string; ds: Dataset }
const placeOf = (ctx: Ctx): Place => ({ pid: ctx.project.id, ds: ctx.ds })

/** The stored files of an asset in one dataset: the file itself (project level, shared) and its preview thumbnails. */
function assetKeys(app: App, at: Place, doc: Doc) {
  return {
    file: app.blobKey(at.pid, String(doc.path)),
    thumbs: [app.blobKey(at.pid, `thumbs/${at.ds.name}/${doc.assetId}.webp`), app.blobKey(at.pid, `thumbs/${doc.assetId}.webp`)],
  }
}

/**
 * Called by App.deleteAsset after the asset went to the Trash: its files move to `trash/…` keys, so its URLs stop
 * working, until it is restored or purged. `shared` = another dataset still holds the asset (the file stays).
 */
export function trashAssetFiles(app: App, ctx: Ctx, doc: Doc, shared: boolean) {
  const k = assetKeys(app, placeOf(ctx), doc)
  moveBlob(app.blobs, k.thumbs[0], trashKey(k.thumbs[0]))
  if (shared) return
  moveBlob(app.blobs, k.file, trashKey(k.file))
  moveBlob(app.blobs, k.thumbs[1], trashKey(k.thumbs[1]))
}

/**
 * A deleted media file's preview for the Trash item page, whose public URLs stop working in the Trash: the image itself,
 * or the stored preview thumbnail (WebP) of a PDF or a video. Null when there is none (another kind of file, no
 * thumbnail). The file is read from its Trash key, or from its own key while another dataset still holds it.
 */
export async function trashAssetPreview(app: App, ctx: Ctx, id: string): Promise<{ path: string; ext: string } | null> {
  const row = rowFor(app, ctx, id)
  if (!ASSET_TYPES.has(row.type)) return null
  const doc = row.published ?? row.draft
  if (!doc) return null
  const k = assetKeys(app, placeOf(ctx), doc)
  const keys = row.type === 'separe.imageAsset' ? [trashKey(k.file), k.file] : [trashKey(k.thumbs[0]), k.thumbs[0], trashKey(k.thumbs[1]), k.thumbs[1]]
  for (const key of keys) {
    const path = await blobLocalPath(app.blobs, key)
    if (path) return { path, ext: extname(path).slice(1).toLowerCase() }
  }
  return null
}

function restoreAsset(app: App, ctx: Ctx, row: TrashRow, dryRun: boolean): RestoreResult {
  assertCan(ctx.access, 'assets:write', ctx.ds.name)
  const doc = row.published ?? row.draft
  if (!doc) throw notInTrash(row.id, ctx.ds.name)
  const k = assetKeys(app, placeOf(ctx), doc)
  if (!app.blobs.exists(k.file) && !app.blobs.exists(trashKey(k.file))) {
    throw new SepareError(409, 'asset_file_missing', `The file of ${row.id} is no longer stored`, { details: { id: row.id, path: doc.path }, hint: 'Upload the file again; Delete permanently removes this Trash entry' })
  }
  if (dryRun) return { id: row.id, ok: true, restoredAs: 'published', dryRun: true }
  if (!app.blobs.exists(k.file)) moveBlob(app.blobs, trashKey(k.file), k.file)
  for (const t of k.thumbs) if (!app.blobs.exists(t)) moveBlob(app.blobs, trashKey(t), t)
  const transactionId = systemCommit(app.content, ctx, { upserts: [{ ...doc, _id: row.id }], kind: 'restore', carried: true }) // TES-982: never more visible than it was
  return { id: row.id, ok: true, restoredAs: 'published', transactionId, dryRun: false }
}

/** After an asset row left the Trash for good: remove its files unless another dataset holds it or still has it in its Trash. */
function purgeAssetFiles(app: App, at: Place, doc: Doc) {
  const k = assetKeys(app, at, doc)
  app.blobs.delete(trashKey(k.thumbs[0]))
  const others = app.admin.datasets(at.pid).filter((d) => d.id !== at.ds.id)
  const held = app.admin.datasets(at.pid).some((d) => app.store.load(d).has(String(doc._id)))
  if (held) { app.blobs.delete(trashKey(k.file)); app.blobs.delete(trashKey(k.thumbs[1])); return }
  if (others.some((d) => app.store.trashItem(d, String(doc._id)))) return
  for (const key of [k.file, trashKey(k.file), k.thumbs[1], trashKey(k.thumbs[1])]) app.blobs.delete(key)
}

// ------------------------------------------------------------------------------------------------ purge and expiry

/** Remove rows for good: the entries, the documents' revisions (transaction payloads redacted) and unheld asset files. */
function removeForGood(app: App, at: Place, rows: TrashRow[]) {
  if (!rows.length) return
  // TES-894: what the features keep about these rows (comments, access, a note's private files) goes with them.
  aroundHooks(app.content.lifecycle.purge, [at.ds, rows], () => {
    app.store.trashRemove(at.ds, rows.map((r) => r.id))
    app.store.purgeHistory(at.ds, rows.flatMap((r) => [r.id, `drafts.${r.id}`]))
  })
  for (const r of rows) {
    const doc = r.published ?? r.draft
    if (doc && ASSET_TYPES.has(r.type)) {
      try { purgeAssetFiles(app, at, { ...doc, _id: r.id }) } catch (e) { console.error('[separe] trash: removing asset files failed', e) }
    }
  }
}

/**
 * TES-660: a deleted document of a type with its own Trash (a note) leaves it for good through its service, which
 * decides who may (the Trash lists and the document purge never show these types).
 */
export function removeOwnForGood(app: App, ctx: Ctx, type: string, id: string): void {
  const row = app.store.trashItem(ctx.ds, id)
  if (!row || row.type !== type) throw notInTrash(id, ctx.ds.name)
  removeForGood(app, placeOf(ctx), [row])
}

/** Delete permanently (admins). Each id: its own result; a single missing id is a 404 for the caller (see the route). */
export function purgeFromTrash(app: App, ctx: Ctx, ids: string[], opts: { dryRun?: boolean } = {}) {
  assertNotAiDestroy('delete documents for good', { ids: ids.slice(0, 20) }) // TES-551 (security review): outside the content write pipeline, so the floor is checked here
  assertCan(ctx.access, 'admin', ctx.ds.name)
  assertContentWritable(app.admin, ctx.project.id, ctx.ds.name, { datasetOnly: true }) // TES-536 (dry runs say so too)
  const results: RestoreResult[] = []
  for (const id of [...new Set(ids.map((x) => baseOf(String(x))))]) {
    try {
      const row = rowFor(app, ctx, id)
      if (!opts.dryRun) {
        removeForGood(app, placeOf(ctx), [row])
        const asset = ASSET_TYPES.has(row.type)
        const action = asset ? 'asset.purged' : 'document.purged'
        app.activity.record({ action, projectId: ctx.project.id, dataset: ctx.ds.name, target: { type: asset ? 'asset' : 'document', id: row.id, label: row.title }, docType: row.type,
          summary: contentSummary({ action, label: row.title, type: asset ? null : row.type, id: row.id }), details: { deletedAt: row.deletedAt, deletedBy: row.deletedBy }, actor: ctx.access })
      }
      results.push({ id: row.id, ok: true, dryRun: !!opts.dryRun })
    } catch (e) { results.push({ id, ok: false, error: asError(e) }) }
  }
  return { dryRun: !!opts.dryRun, purged: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results }
}

/**
 * The retention job (src/content/retention.ts): Trash items deleted before `before` leave it for good, like the
 * revisions of that age. Returns how many (dry run: how many would).
 */
export function expireTrash(app: App, pid: string, ds: Dataset, before: string, dryRun: boolean): number {
  if (activeFreeze(app.admin.dataset(pid, ds.name))) return 0 // TES-536: a frozen dataset's Trash waits for the next run
  if (dryRun) return app.store.trashList(ds, { to: before, limit: 1, offset: 0 }).total
  let n = 0
  for (;;) {
    const rows = app.store.trashExpired(ds, before, 500)
    removeForGood(app, { pid, ds }, rows)
    n += rows.length
    if (rows.length < 500) return n
  }
}
