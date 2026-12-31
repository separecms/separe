// TES-587: private asset documents as two file sources (src/files/registry.ts). A private asset (`private-image-…`,
// `private-file-…`, `private: true`, the blob at private/<project>/<file>) is never a media library asset. Two things make
// them:
//  - forms: a website visitor's upload with a form submission (src/forms/submit.ts) → source `forms`;
//  - private documents: a file uploaded into a private document, or a library file that followed its document into
//    private storage (src/media/follow.ts) → source `private`.
// A file is the form's when a submission of a form type uses it (a reference, or the submission's `_submission.files`
// list), also from the Trash; every other private asset is the private documents'. Access follows the documents that
// use the file (ContentService.canRead of a private asset); a file nothing uses is visible to callers who read all
// private content.
//
// Delete rules:
//  - forms: the file is removed from the submissions that use it (their field is emptied, `_submission.files` drops
//    it), then the asset and its blob go. Like the Submissions screen's erasure, it is a server-managed change of private documents
//    (commitPrivate): no draft, no review. A file whose submission is in the Trash is refused: restore the submission, or
//    delete it for good in the Trash, then delete the file;
//  - private: only a file no document uses (state `unused`). A file in use is removed in its document, by an editor.
import type { App } from '../../server/context.ts'
import type { Ctx } from '../../content/types.ts'
import type { Dataset, Project } from '../../store/types.ts'
import type { Doc } from '../../query/index.ts'
import { registerFileSource, type FileSource, type SourceFile, type FileState, type FileUse, type DeleteOutcome, type SourceStorageRow } from '../registry.ts'
import { assetsHeldByTypes, privateAssetHolders, type Holder } from '../holders.ts'
import { ASSET_TYPES } from '../../schema/builtins.ts'
import { privateFileOfAssetId, privateBlobKey } from '../../forms/signed.ts'
import { blobLocalPath, blobDelete } from '../../media/media.ts'
import { documentTitle } from '../../schema/title.ts'
import { commitPrivate } from '../../forms/retention.ts'
import { assertDatasetWritable } from '../../content/freeze.ts'
import { isObj } from '../../lib/json.ts'
import { isNoteType } from '../../notes/model.ts' // TES-586
import { baseOf } from '../../lib/names.ts'

type Owner = 'forms' | 'private'

interface Use { doc: Doc | null; id: string; type: string; trashed: boolean }
interface Info { doc: Doc; file: string; owner: Owner; state: FileState; uses: Use[]; holders: Holder[] }

// Security review (optional hardening): one scan serves the sources of one request (both private-asset sources, and
// list and get within it): it is cached per caller's access object, which each request resolves anew, and only while
// the dataset has not changed. Deletes always scan fresh.
const scans = new WeakMap<object, Map<string, { gen: number; at: number; data: Map<string, Info> }>>()

const formTypesOf = (app: App, project: Project) => new Set(app.schemas.get(project.id).documentTypes().filter((t) => t.form?.enabled).map((t) => t.name))

/** Files a submission lists in its metadata (its upload), whether or not a field still holds them, with the submissions. */
function listedFiles(raw: ReadonlyMap<string, Doc>, formTypes: ReadonlySet<string>): Map<string, Doc[]> {
  const listed = new Map<string, Doc[]>()
  if (!formTypes.size) return listed
  for (const d of raw.values()) {
    if (!formTypes.has(d._type)) continue
    const files = (d._submission as { files?: unknown } | undefined)?.files
    if (Array.isArray(files)) for (const f of files) if (typeof f === 'string') { const l = listed.get(f) ?? []; l.push(d); listed.set(f, l) }
  }
  return listed
}

/** The stored file of a private asset document; undefined for every other document. */
function privateAssetFile(id: string, doc: Doc) {
  if (!id.startsWith('private-') || doc.private !== true || !ASSET_TYPES.has(doc._type)) return undefined
  const own = privateFileOfAssetId(id)
  return own?.type === doc._type ? own : undefined
}

/**
 * The private assets of a dataset, each with its owner (forms or private documents), its state and where it is used:
 * live documents, a submission's own upload list, and every holder outside the live store (src/files/holders.ts:
 * waiting release versions and approvals, the Trash, history). Access is not applied here: toFile filters per caller.
 */
export function scanPrivateAssets(app: App, project: Project, ds: Dataset, o: { fresh?: boolean; cacheFor?: object } = {}): Map<string, Info> {
  const cacheKey = o.cacheFor ?? {}
  let byDs = scans.get(cacheKey)
  if (!byDs) scans.set(cacheKey, (byDs = new Map()))
  const gen = app.store.generation(ds)
  const hit = byDs.get(ds.id)
  if (!o.fresh && hit && hit.gen === gen && Date.now() - hit.at < 5000) return hit.data
  const raw = app.store.load(ds)
  const formTypes = formTypesOf(app, project)
  const listed = listedFiles(raw, formTypes)
  const held = privateAssetHolders(app, project.id, ds.id)
  const out = new Map<string, Info>()
  for (const [id, doc] of raw) {
    const own = privateAssetFile(id, doc)
    if (!own) continue
    const uses: Use[] = []
    const seen = new Set<string>()
    for (const s of app.content.referrers(ds, id)) {
      const b = baseOf(s)
      if (b === id || seen.has(b)) continue
      seen.add(b)
      const d = raw.get(`drafts.${b}`) ?? raw.get(b)
      if (d) uses.push({ doc: d, id: b, type: d._type, trashed: false })
    }
    for (const d of listed.get(id) ?? []) { const b = baseOf(d._id); if (!seen.has(b)) { seen.add(b); uses.push({ doc: d, id: b, type: d._type, trashed: false }) } }
    const holders = held.get(id) ?? []
    // The Trash keeps whole documents: it is a use (restoring the document brings the reference back).
    for (const h of holders) if (h.kind === 'trash' && h.documentId && !seen.has(h.documentId)) { seen.add(h.documentId); uses.push({ doc: null, id: h.documentId, type: h.documentType ?? '', trashed: true }) }
    const owner: Owner = uses.some((u) => formTypes.has(u.type)) || holders.some((h) => !!h.documentType && formTypes.has(h.documentType)) ? 'forms' : 'private'
    const state: FileState = uses.some((u) => !u.trashed) || holders.some((h) => h.kind === 'waiting') ? 'live'
      : uses.length ? 'trashed' : holders.some((h) => h.kind === 'history') ? 'history' : 'unused'
    out.set(id, { doc, file: own.file, owner, state, uses, holders })
  }
  byDs.set(ds.id, { gen, at: Date.now(), data: out })
  return out
}

/** The email addresses a submission is about: its top-level fields of type email (lowercase). */
function subjectsOf(app: App, project: Project, d: Doc): string[] {
  const t = app.schemas.get(project.id).get(d._type)
  const out: string[] = []
  for (const f of t?.fields ?? []) {
    if (f.type !== 'email') continue
    const v = d[f.name]
    if (typeof v === 'string' && v.includes('@')) out.push(v.trim().toLowerCase())
  }
  return out
}

/**
 * Security review D3: what a caller learns of the places a file is used follows its read access. A submission or
 * document it may not read is left out of `usedIn`, and gives neither the uploader nor the email addresses the "files
 * of this person" filter matches.
 */
function readableUse(app: App, ctx: Ctx, u: { doc: Doc | null; type: string; id?: string | null }): boolean {
  if (u.doc) return app.content.canRead(ctx, u.doc)
  if (u.id && app.content.hiddenIn(ctx).has(u.id.replace(/^drafts\./, ''))) return false // TES-556: a restricted document out of the live store
  if (!u.type || isNoteType(u.type)) return false // TES-586: a note out of the live store (history, Trash) is named only through its own rule
  const priv = app.schemas.get(ctx.project.id).get(u.type)?.visibility === 'private'
  return app.content.canReadType(ctx, u.type, priv ? 'private' : 'any')
}

function toFile(app: App, ctx: Ctx, id: string, info: Info): SourceFile {
  const schema = app.schemas.get(ctx.project.id)
  const lang = ctx.project.settings.i18n.defaultLanguage
  const d = info.doc
  const uses = info.uses.filter((u) => readableUse(app, ctx, u))
  const usedIn: FileUse[] = uses.map((u) => {
    const t = schema.get(u.type)
    const form = !!t?.form?.enabled
    const label = form ? (typeof t?.title === 'string' ? t.title : u.type) : u.doc ? (documentTitle(t, u.doc, lang) || null) : null
    return { kind: form ? 'submission' : 'document', id: u.id, label, documentId: u.id, documentType: u.type, ...(u.trashed ? { trashed: true } : {}) }
  })
  // Holders outside the live store (review D4): releases, history, approvals; a document's id only when readable.
  for (const h of info.holders) {
    if (h.kind === 'trash') continue // listed above as a use in the Trash
    const withDoc = !!h.documentId && !!h.documentType && readableUse(app, ctx, { doc: null, type: h.documentType, id: h.documentId })
    if (h.documentId && !withDoc) continue
    if (h.place === 'revision' && uses.some((u) => u.id === h.documentId)) continue // the document itself is listed: its own earlier versions say nothing more
    usedIn.push({
      kind: h.place === 'release' && h.kind === 'waiting' ? 'release' : h.kind === 'history' ? 'history' : 'other',
      id: withDoc ? `${h.place}:${h.documentId}` : h.place, label: h.label,
      ...(withDoc ? { documentId: h.documentId, documentType: h.documentType } : {}),
    })
  }
  const sub = uses.find((u) => u.doc && schema.get(u.type)?.form?.enabled)?.doc
  const via = (sub?._submission as { via?: string; test?: boolean } | undefined)?.via
  const meta = d.metadata as { dimensions?: { width?: number; height?: number }; pages?: number } | undefined
  const subjects = [...new Set(uses.filter((u) => u.doc && schema.get(u.type)?.form?.enabled).flatMap((u) => subjectsOf(app, ctx.project, u.doc!)))]
  return {
    id, name: String(d.originalFilename ?? info.file), mimeType: String(d.mimeType ?? 'application/octet-stream'), size: typeof d.size === 'number' ? d.size : 0,
    createdAt: String(d._createdAt ?? ''), state: info.state, private: true, usedIn,
    uploadedBy: sub ? (via === 'token' ? { kind: 'token', id: null } : via === 'api' ? { kind: 'system', id: null } : { kind: 'visitor', id: null }) : null,
    ...(meta?.dimensions?.width ? { width: Math.round(meta.dimensions.width), height: Math.round(meta.dimensions.height ?? 0) } : {}),
    ...(typeof meta?.pages === 'number' ? { pages: meta.pages } : {}),
    ...(subjects.length ? { subjects } : {}),
  }
}

/** Remove every reference to `assetId` from a document (fields emptied, array items dropped, `_submission.files` filtered). */
export function withoutAsset(doc: Doc, assetId: string): Doc {
  const uses = (v: unknown): boolean => isObj(v) && (v._ref === assetId || (isObj(v.asset) && v.asset._ref === assetId))
  const walk = (v: unknown, depth: number): unknown => {
    if (depth > 12) return v
    if (Array.isArray(v)) return v.filter((x) => !uses(x)).map((x) => walk(x, depth + 1))
    if (!isObj(v)) return v
    const o: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v)) { if (!uses(x)) o[k] = walk(x, depth + 1) }
    return o
  }
  const next = walk(doc, 0) as Doc
  const m = next._submission as { files?: unknown } | undefined
  if (m && Array.isArray(m.files)) next._submission = { ...m, files: m.files.filter((f) => f !== assetId) }
  return next
}

function makeSource(owner: Owner): FileSource {
  const label = owner === 'forms' ? 'Form uploads' : 'Private document files'
  return {
    id: owner,
    label,
    description: owner === 'forms'
      ? 'Files website visitors sent with a form (Submissions), including files of submissions in the Trash.'
      : 'Files of private documents (uploaded into a private page, or moved into private storage with their document) and private files nothing uses.',
    deleteRule: owner === 'forms'
      ? 'The file is removed from the submissions that use it (their field is emptied), then deleted. Files of submissions in the Trash are kept until the submission is restored or deleted for good.'
      : 'Only a file no document uses can be deleted here; remove a file in use from its document first.',
    blobPrefixes: owner === 'forms' ? [''] : [],

    list(app, ctx) {
      const out: SourceFile[] = []
      for (const [id, info] of scanPrivateAssets(app, ctx.project, ctx.ds, { cacheFor: ctx.access })) {
        if (info.owner !== owner || !app.content.canRead(ctx, info.doc)) continue
        out.push(toFile(app, ctx, id, info))
      }
      return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    },

    get(app, ctx, id) {
      if (!privateFileOfAssetId(id)) return undefined
      const info = scanPrivateAssets(app, ctx.project, ctx.ds, { cacheFor: ctx.access }).get(id)
      if (!info || info.owner !== owner || !app.content.canRead(ctx, info.doc)) return undefined
      return toFile(app, ctx, id, info)
    },

    async open(app, ctx, file) {
      const own = privateFileOfAssetId(file.id) // the file comes from the id, never from a document field
      if (!own) return null
      const path = await blobLocalPath(app.privateBlobs, privateBlobKey(ctx.project.id, own.file))
      return path ? { path } : null
    },

    async delete(app, ctx, files, o): Promise<DeleteOutcome> {
      const out: DeleteOutcome = { deleted: [], skipped: [] }
      if (!files.length) return out
      assertDatasetWritable(app.admin, ctx.project.id, ctx.ds.name)
      const all = scanPrivateAssets(app, ctx.project, ctx.ds, { fresh: true })
      const raw = app.store.load(ctx.ds)
      const upserts = new Map<string, Doc>()
      const deletes: string[] = []
      for (const f of files) {
        const info = all.get(f.id)
        if (!info || info.owner !== owner) { out.skipped.push({ id: f.id, code: 'not_found', reason: 'The file is gone' }); continue }
        if (info.state === 'trashed') { out.skipped.push({ id: f.id, code: 'file_in_trash', reason: 'A submission or document in the Trash uses it: restore it, or delete it for good in the Trash first' }); continue }
        if (owner === 'private' && info.state === 'history') { out.skipped.push({ id: f.id, code: 'file_in_history', reason: 'Earlier versions of a document use it (history, a published release or an AI run\'s undo): restoring one would need the file' }); continue }
        if (owner === 'private' && info.state !== 'unused') { out.skipped.push({ id: f.id, code: 'file_in_use', reason: `Used by ${info.uses.length + info.holders.filter((h) => h.kind === 'waiting').length} document(s) or waiting change(s): remove it there first` }); continue }
        // forms: every live submission (published and draft) that names it loses the reference. A document of another
        // type that uses the same file (reused in a private page) is content: it is changed by its editors, not here.
        const schema = app.schemas.get(ctx.project.id)
        const other = info.uses.filter((u) => !u.trashed && !schema.get(u.type)?.form?.enabled)
        if (other.length) { out.skipped.push({ id: f.id, code: 'file_in_use', reason: `Also used by ${other.length} document(s) that are not submissions: remove it there first` }); continue }
        // Review D4: a release version, an approval or a proposal waiting to write it, or another document's history.
        const subs = new Set(info.uses.map((u) => u.id))
        if (info.holders.some((h) => h.kind === 'waiting')) { out.skipped.push({ id: f.id, code: 'file_in_use', reason: 'A release version or a change waiting for approval uses it' }); continue }
        if (info.holders.some((h) => h.kind === 'history' && (!h.documentId || !subs.has(h.documentId)))) { out.skipped.push({ id: f.id, code: 'file_in_history', reason: 'Earlier versions of another document use it' }); continue }
        for (const u of info.uses) {
          for (const x of [u.id, `drafts.${u.id}`]) {
            const d = upserts.get(x) ?? raw.get(x)
            if (d) upserts.set(x, withoutAsset(d, f.id))
          }
        }
        deletes.push(f.id)
        out.deleted.push(f.id)
      }
      if (o.dryRun || !deletes.length) return out
      // Upserts carry no _rev/_updatedAt of their own: commitPrivate stamps them.
      const clean = [...upserts.values()].map((d) => { const { _rev: _r, _updatedAt: _u, ...rest } = d as Doc & { _rev?: string; _updatedAt?: string }; return rest as Doc })
      commitPrivate(app, ctx, clean, 'file-removed', deletes)
      for (const id of deletes) {
        const own = privateFileOfAssetId(id)!
        // Blobs are content-addressed per project: another dataset may still hold the same asset.
        const still = app.admin.datasets(ctx.project.id).some((d) => d.id !== ctx.ds.id && app.store.load(d).has(id))
        if (!still) { try { await blobDelete(app.privateBlobs, privateBlobKey(ctx.project.id, own.file)) } catch (e) { console.error('[separe] private file delete failed:', (e as Error).message) } }
      }
      app.store.purgeHistory(ctx.ds, deletes)
      return out
    },

    // Both sources' rows come from one pass in `forms` (each row tagged with its owner), so a file is counted once.
    ...(owner === 'forms' ? { storage: privateAssetStorage } : {}),

    references(app, projectId) {
      if (owner !== 'forms') return new Set<string>() // `forms` reports every private asset of the project
      const keys = new Set<string>()
      for (const ds of app.admin.datasets(projectId)) {
        for (const [id, d] of app.store.load(ds)) {
          if (!id.startsWith('private-')) continue
          const own = privateFileOfAssetId(id)
          if (own) keys.add(privateBlobKey(projectId, own.file))
          // A document's own `path` too (an older private asset whose id does not name its file): kept, to be safe.
          if (typeof d.path === 'string' && d.path.startsWith('private/')) keys.add(privateBlobKey(projectId, d.path.slice(8)))
        }
      }
      return keys
    },
  }
}

/**
 * Which of these assets are the forms' (`owner` in scanPrivateAssets, the same rule): a submission uses or lists the
 * file, or holds it outside the live store. Most are settled in memory; only the rest are looked up in the history.
 */
function formOwned(app: App, project: Project, ds: Dataset, ids: string[]): Set<string> {
  const out = new Set<string>()
  const formTypes = formTypesOf(app, project)
  if (!formTypes.size) return out
  const raw = app.store.load(ds)
  const listed = listedFiles(raw, formTypes)
  const open = new Set<string>()
  for (const id of ids) {
    const doc = raw.get(id)
    if (!doc || !privateAssetFile(id, doc)) continue
    const used = listed.has(id) || app.content.referrers(ds, id).some((s) => { const b = baseOf(s); return b !== id && formTypes.has((raw.get(`drafts.${b}`) ?? raw.get(b))?._type ?? '') })
    if (used) out.add(id); else open.add(id)
  }
  for (const id of assetsHeldByTypes(app, project.id, ds, formTypes, open)) out.add(id)
  return out
}

/**
 * The storage rows of every private asset of an organization: fresh from the database, each tagged with its owner
 * (forms or private documents). A total counts a file once per project and owner, so with `totalOnly` the owner matters
 * only for a file that several datasets of a project have, and only those are looked up; the others say `private`.
 */
function privateAssetStorage(app: App, organizationId: string, o: { totalOnly?: boolean } = {}): (SourceStorageRow & { source: Owner })[] {
  const rows = app.identity.orgs.assetRows(organizationId).filter((r) => r.private)
    .map((r) => ({ projectId: r.projectId, key: privateFileOfAssetId(r.id)?.file ?? r.assetId ?? r.id, size: r.size, datasetId: r.datasetId, docId: r.id }))
  const copies = new Map<string, number>()
  const fileOf = (r: SourceStorageRow) => `${r.projectId}\0${r.key}`
  if (o.totalOnly) for (const r of rows) copies.set(fileOf(r), (copies.get(fileOf(r)) ?? 0) + 1)
  const ask = new Map<string, { projectId: string; ids: string[] }>()
  for (const r of rows) {
    if (o.totalOnly && copies.get(fileOf(r)) === 1) continue
    const d = ask.get(r.datasetId)
    if (d) d.ids.push(r.docId); else ask.set(r.datasetId, { projectId: r.projectId, ids: [r.docId] })
  }
  const forms = new Map<string, Set<string>>()
  for (const [datasetId, { projectId, ids }] of ask) {
    const project = app.admin.project(projectId)
    const ds = project ? app.admin.datasets(projectId).find((d) => d.id === datasetId) : undefined
    try { if (project && ds) forms.set(datasetId, formOwned(app, project, ds, ids)) } catch { /* a dataset that cannot be loaded: its files count as private */ }
  }
  return rows.map((r) => ({ ...r, source: forms.get(r.datasetId)?.has(r.docId) ? 'forms' : 'private' }))
}

export const formsFileSource = makeSource('forms')
export const privateFileSource = makeSource('private')
registerFileSource(formsFileSource)
registerFileSource(privateFileSource)
