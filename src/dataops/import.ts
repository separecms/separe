// TES-517 C13, TES-622: the one archive import. The documents and media of an archive (a Separe export, a Sanity export
// or NDJSON, src/dataops/archive.ts) go into one dataset through the write pipeline: POST /p/:pid/v1/import/:dataset,
// the MCP tool import_archive and `separe dataset import`. content:write imports documents (assets:write for files,
// content:publish for as "published"); an admin may also apply the archive's schema and settings, and gets its
// comments back.
//
// Dry run first (a plan per item), then one ContentService transaction for the documents (one history entry each).
// Of each document the draft wins over its published version; documents are written as drafts or published. Asset
// files go through the normal upload path (the project's media settings, dedupe by content hash) and keep their
// metadata and folder. Docs: docs/self-hosting/backups-and-migration.md#import-an-archive.
import { createHash, randomUUID } from 'node:crypto'
import { stampOf, unreviewed } from '../ai/provenance.ts' // TES-560
import { assertDatasetWritable } from '../content/freeze.ts' // TES-536
import { assertTypesUnlocked } from '../content/type-lock.ts' // TES-684
import { publishEmbargo } from '../content/embargo.ts' // TES-559
import { readFileSync, existsSync, mkdirSync, copyFileSync, renameSync } from 'node:fs'
import { dirname } from 'node:path'
import type { App } from '../server/context.ts'
import type { Ctx, Mutation } from '../content/service.ts'
import { collectRefs } from '../content/service.ts'
import { parsePath, getPath } from '../content/paths.ts'
import type { Doc } from '../query/index.ts'
import { ingest } from '../media/media.ts'
import { ASSET_TYPES } from '../schema/builtins.ts'
import { isPerSite } from '../schema/i18n.ts'
import { can, scopeWrites, assertCan } from '../auth/permissions.ts'
import { SepareError, forbidden, unauthorized } from '../lib/errors.ts'
import { isObj, stableStringify, clone, type Obj } from '../lib/json.ts'
import { convertSanity, type ArchiveContents } from './archive.ts'
import { documentTitle } from '../schema/title.ts'
import { withI18n } from '../i18n/settings.ts'
import { applyRoles, blobPath, commitBlob, prepareIncomingSettings, rewriteSchemaAssets, schemaAssetFiles } from './core.ts'
import { privateFolders } from '../media/visibility.ts' // TES-982
import { isPrivateLibraryFile, ownVisibility } from '../content/visibility.ts'
import { mergeDatasetFolders, portableFolders, datasetFolders } from '../media/folders.ts' // TES-546
import { comments as commentService, CommentService } from '../comments/service.ts' // feat/comment-attachments
import { baseOf, isDraftId } from '../lib/names.ts'

/** Documents and assets per import together: one import is one transaction. */
export const MAX_IMPORT_ITEMS = 10_000
/** Asset metadata that travels with the file (the fields people edit in the media library). */
const ASSET_META = ['title', 'altText', 'altTextI18n', 'description', 'tags', 'creditLine', 'source', 'license', 'hotspot', 'crop'] as const
const SYSTEM = ['_id', '_rev', '_createdAt', '_updatedAt']


const tooMany = () => new SepareError(413, 'too_large', `One import into a dataset holds at most ${MAX_IMPORT_ITEMS} documents and assets together`, {
  hint: 'Export a smaller selection (ids, types or query) and import it in parts; a whole project moves with a snapshot (copy to another server)',
})

// ------------------------------------------------------------------ import

export type Conflict = 'skip' | 'overwrite' | 'newIds'
export interface ImportArchiveOptions {
  dryRun?: boolean; conflict?: unknown; as?: unknown
  /** A project archive with several datasets: the one to import. */
  sourceDataset?: string
  /** Apply the archive's schema before its documents (admin): its types replace this project's. */
  schema?: boolean
  /** Apply the archive's project settings (locales, sites, …) and custom roles (admin). */
  settings?: boolean
  /** Sanity exports: download the assets they reference by URL. */
  allowRemoteAssets?: boolean
  /** Admins: put the archive's comments of the documents it writes back (default true when it has them). */
  comments?: boolean
  /** Called before the first write when the import overwrites documents (the service takes a safety snapshot). */
  beforeOverwrite?: () => Promise<string | undefined>
}
export type ItemStatus = 'create' | 'update' | 'unchanged' | 'skip' | 'error'
export interface ItemPlan {
  kind: 'document' | 'asset'
  /** The id in the archive (documents: without "drafts."). */
  id: string
  /** The id in this dataset (documents: the published id; newIds and re-encoded files change it). */
  targetId: string
  type: string
  title: string | null
  status: ItemStatus
  /** Why an item is skipped or failed: exists, unknown_type, type_not_allowed, type_change, validation_failed, invalid_asset. */
  reason?: string
  message?: string
  /** Assets: the file is already in the library (same content). */
  existing?: boolean
  issues?: { path: string; code: string; level: string; message: string }[]
}
export interface ImportArchiveResult {
  dryRun: boolean
  /** The archive: a Separe export, a Sanity export or NDJSON. */
  format: ArchiveContents['format']
  dataset: string
  conflict: Conflict
  /** draft: every document as a draft; published: published; archive: each version as the archive has it. */
  as: 'draft' | 'published' | 'archive'
  /** Where the archive was exported: project and dataset (null for an NDJSON file). */
  source: { projectId: string; dataset: string } | null
  /** applied: the archive's schema replaced this project's (unchanged: they were the same; none: not asked for, or the archive has none). */
  schema: { sourceVersion: number | null; targetVersion: number; sameProject: boolean; applied: 'applied' | 'unchanged' | 'none' }
  /** The archive's settings were applied (and `roles` custom roles). */
  settings: boolean
  roles?: number
  counts: Record<ItemStatus, number>
  items: ItemPlan[]
  missingReferences: { from: string; to: string; asset: boolean }[]
  warnings: string[]
  /** Sanity exports: ids made valid for Separe (references follow), and documents left out (system types, release versions). */
  renamedIds?: Record<string, string>
  skipped?: { id: string; reason: string }[]
  comments?: { restored: number; skipped: number; removed: number; attachments?: number }
  /** The snapshot taken before documents were overwritten. */
  safetySnapshot?: string
  transactionId?: string
}

interface ArchiveAsset { document: Obj & { _id: string; _type: string }; file: string | null }

/** The documents and assets of the archive's dataset (one dataset; a Sanity export is converted first). */
async function archiveItems(app: App, ctx: Ctx, archive: ArchiveContents, opts: ImportArchiveOptions): Promise<{ documents: Doc[]; assets: ArchiveAsset[]; dataset: string; key: string; sanity?: { renamed: Record<string, string>; skipped: { id: string; reason: string }[]; warnings: string[] } }> {
  if (archive.format === 'sanity') {
    // TES-622: Sanity ids, asset pointers and system types become Separe documents and asset files (ingested once).
    const conv = await convertSanity(app, archive, [...archive.datasets.values()].flat(), { maxBytes: app.config.maxFileBytes, allowRemote: opts.allowRemoteAssets, media: ctx.project.settings.media })
    const documents = conv.docs.filter((d) => isObj(d) && typeof d._id === 'string' && typeof d._type === 'string' && !ASSET_TYPES.has(d._type))
    const assets = conv.assets.map((a) => ({ document: a.doc as ArchiveAsset['document'], file: a.file }))
    if (!documents.length && !assets.length) throw new SepareError(400, 'empty_archive', 'The archive contains no documents')
    if (new Set(documents.map((d) => baseOf(d._id))).size + assets.length > MAX_IMPORT_ITEMS) throw tooMany()
    return { documents, assets, dataset: '', key: '', sanity: { renamed: conv.renamed, skipped: conv.skipped, warnings: conv.warnings } }
  }
  const sourceDataset = opts.sourceDataset
  const names = [...archive.datasets.keys()]
  let name = names.length === 1 ? names[0] : sourceDataset
  if (names.length > 1 && !sourceDataset) {
    throw new SepareError(400, 'bad_request', `The archive has ${names.length} datasets: ${names.join(', ')}`, { details: { datasets: names }, hint: 'Pass sourceDataset with the one to import' })
  }
  if (sourceDataset && names.length === 1 && names[0] !== '' && names[0] !== sourceDataset) name = undefined
  const docs = name === undefined ? undefined : archive.datasets.get(name)
  if (!docs) throw new SepareError(404, 'not_found', `Dataset "${sourceDataset}" is not in the archive`, { details: { datasets: names } })
  const documents: Doc[] = []
  const assets: ArchiveAsset[] = []
  for (const d of docs) {
    if (!isObj(d) || typeof d._id !== 'string' || typeof d._type !== 'string') continue
    if (ASSET_TYPES.has(d._type)) {
      const path = typeof d.path === 'string' ? d.path : ''
      assets.push({ document: d as ArchiveAsset['document'], file: archive.assets.get(path)?.file ?? null })
    } else documents.push(d)
  }
  if (!documents.length && !assets.length) throw new SepareError(400, 'empty_archive', 'The archive contains no documents')
  if (new Set(documents.map((d) => baseOf(d._id))).size + assets.length > MAX_IMPORT_ITEMS) throw tooMany()
  return { documents, assets, dataset: name || archive.manifest?.datasets[0]?.name || '', key: name ?? '' }
}

/** TES-631: the shared document title (no schema at hand: the first title-like field), else an asset's file name. */
const labelOf = (d: Obj): string | null => documentTitle(null, d, null, { max: 200 }) || (typeof d.originalFilename === 'string' && d.originalFilename.trim() ? d.originalFilename.trim().slice(0, 200) : null)
const strip = (d: Obj) => { const o: Obj = { ...d }; for (const k of SYSTEM) delete o[k]; return o }

/** Rewrites references (and `_translationOf`) through the id map. */
function remap(v: unknown, map: Map<string, string>): unknown {
  if (Array.isArray(v)) return v.map((x) => remap(x, map))
  if (!isObj(v)) return v
  const o: Obj = {}
  for (const [k, x] of Object.entries(v)) {
    if ((k === '_ref' || k === '_translationOf') && typeof x === 'string') o[k] = map.get(baseOf(x)) ?? x
    else o[k] = remap(x, map)
  }
  return o
}

interface AssetWork { plan: ItemPlan; src: Obj; kind: 'image' | 'file'; private: boolean; bytes?: Uint8Array; filename: string; patch?: Obj; /** Already in this dataset, no file in the archive. */ present?: boolean }

/**
 * Plans (dry run) or imports an archive into ctx.ds. TES-349: files are uploaded before the documents are written;
 * when anything after the first upload fails, the assets this import created (not deduplicated existing ones) are
 * deleted again, so a failed import leaves no files behind.
 */
export async function importArchive(app: App, ctx: Ctx, archive: ArchiveContents, opts: ImportArchiveOptions = {}): Promise<ImportArchiveResult> {
  assertDatasetWritable(app.admin, ctx.project.id, ctx.ds.name) // TES-536: before any file or document (dry runs say so too)
  const created: string[] = []
  try {
    return await importOnce(app, ctx, archive, opts, created)
  } catch (e) {
    for (const id of created.reverse()) {
      try { app.deleteAsset(ctx, id) } catch { /* referenced by now, or already gone: keep it */ }
    }
    throw e
  }
}

async function importOnce(app: App, ctx: Ctx, archive: ArchiveContents, opts: ImportArchiveOptions, created: string[]): Promise<ImportArchiveResult> {
  // systemAccess (the local CLI) has no principal but admin permissions.
  if (ctx.access.principal.kind === 'anonymous' && !can(ctx.access, 'content:write', ctx.ds.name)) throw unauthorized()
  const conflict = (opts.conflict ?? 'skip') as Conflict
  if (!['skip', 'overwrite', 'newIds'].includes(conflict)) throw new SepareError(400, 'bad_request', 'conflict must be skip, overwrite or newIds')
  const as = (opts.as ?? 'draft') as 'draft' | 'published' | 'archive'
  if (as !== 'draft' && as !== 'published' && as !== 'archive') throw new SepareError(400, 'bad_request', 'as must be draft, published or archive', { hint: 'draft writes every document as a draft, published publishes them, archive keeps each version as the archive has it' })
  const ds = ctx.ds.name
  assertCan(ctx.access, 'content:write', ds)
  // TES-622: the schema and the settings are the project's: admin only, checked before the archive is converted.
  const admin = can(ctx.access, 'admin')
  if ((opts.schema || opts.settings) && !admin) {
    throw new SepareError(403, 'forbidden', 'Missing permission: admin', { details: { required: 'admin', for: opts.schema ? 'schema' : 'settings' }, hint: 'Import the documents without schema and settings, or ask a project admin to import the archive' })
  }
  if (opts.schema && !can(ctx.access, 'schema:write')) throw forbidden('schema:write')
  const file = await archiveItems(app, ctx, archive, opts)
  // TES-684: an import with documents of a locked type is refused before any file or schema is written (dry runs too).
  assertTypesUnlocked(app, ctx.project.id, file.documents.map((d) => d._type))
  if (as !== 'draft' && !can(ctx.access, 'content:publish', ds)) throw new SepareError(403, 'forbidden', 'Missing permission: content:publish', { details: { required: 'content:publish' }, hint: 'Import as drafts (as: "draft") and let someone who may publish review them' })
  if (file.assets.length && !can(ctx.access, 'assets:write', ds)) throw forbidden('assets:write')
  const dryRun = opts.dryRun === true
  const warnings: string[] = [...(file.sanity?.warnings ?? [])]
  const m = archive.manifest

  // ---- the schema and the settings first: the documents are checked against them (a dry run only plans them).
  let schemaApplied: ImportArchiveResult['schema']['applied'] = 'none'
  const archiveTypes = new Set<string>()
  if (opts.schema && archive.schema && Array.isArray(archive.schema.types)) {
    for (const t of archive.schema.types as Obj[]) if (isObj(t) && typeof t.name === 'string' && t.type === 'document') archiveTypes.add(t.name)
    const def = rewriteSchemaAssets(app, ctx.project.id, archive.schema)
    if (dryRun) schemaApplied = stableStringify((def as Obj).types) === stableStringify(app.schemas.get(ctx.project.id).def.types) ? 'unchanged' : 'applied'
    else {
      for (const a of schemaAssetFiles(archive.schema)) {
        const dest = blobPath(app, ctx.project.id, a.path), src = archive.assets.get(a.path)?.file
        if (existsSync(dest) || !src) continue
        mkdirSync(dirname(dest), { recursive: true })
        copyFileSync(src, `${dest}.import.tmp`)
        renameSync(`${dest}.import.tmp`, dest)
        await commitBlob(app, ctx.project.id, a.path)
      }
      const r = app.schemas.save(ctx.project.id, def as never, { author: ctx.access.author, force: true, via: 'system' })
      schemaApplied = r.saved ? 'applied' : 'unchanged'
    }
  } else if (opts.schema) warnings.push('The archive has no schema; the documents are checked against this project\'s.')
  let settingsApplied = false
  if (opts.settings) {
    if (archive.project && isObj(archive.project.settings)) {
      // WS-S (TES-240): validated like PATCH /v1/projects/:pid before anything is written (dry runs too).
      const next = prepareIncomingSettings(app.project(ctx.project.id).settings as unknown as Obj, archive.project.settings as Obj, warnings)
      if (!dryRun) app.admin.updateProject(ctx.project.id, { settings: next as never })
      // The documents are checked against the new settings (locales, sites), in a dry run too.
      const stored = app.project(ctx.project.id)
      ctx = { ...ctx, project: dryRun ? { ...stored, settings: withI18n({ ...stored.settings, ...next } as never) as never } : stored }
      settingsApplied = true
    } else warnings.push('The archive has no project settings (a dataset export); nothing to apply.')
  }
  const schema = app.schemas.get(ctx.project.id)
  // A dry run with the archive's schema: types it brings count as known; their documents are checked when it is applied.
  const pendingSchema = dryRun && schemaApplied === 'applied'

  // ---- assets: the target id comes from the stored bytes (this project's media settings may re-encode them)
  // TES-546: the archive's folders join this dataset's; a new file keeps its folder, an existing one stays where it is.
  const folders = file.assets.length ? portableFolders(m?.datasets.find((d) => d.name === file.dataset)?.folders) : []
  const knownFolders = new Set([...datasetFolders(app, ctx.ds.id), ...folders].map((f) => f.id))
  if (!dryRun && folders.length) mergeDatasetFolders(app, ctx.ds.id, folders, ctx.access.author)
  const closedFolders = privateFolders(app.admin.db, ctx.ds.id) // TES-982
  const assetMap = new Map<string, string>()
  const work: AssetWork[] = []
  const here = app.store.load(ctx.ds)
  for (const entry of file.assets) {
    const src = entry.document as Obj
    const kind = src._type === 'separe.imageAsset' ? 'image' : 'file'
    const priv = src.private === true
    const filename = String(src.originalFilename || String(src.path ?? src._id).split('/').pop() || 'file')
    const plan: ItemPlan = { kind: 'asset', id: String(src._id), targetId: String(src._id), type: String(src._type), title: labelOf(src), status: 'create' }
    const w: AssetWork = { plan, src, kind, private: priv, filename }
    work.push(w)
    if (!entry.file) {
      // An archive exported without files (assets=0): an asset this dataset already has is used as it is.
      if (here.get(plan.id)?._type === src._type) { assetMap.set(plan.id, plan.targetId); w.present = true; continue }
      plan.status = 'error'; plan.reason = 'invalid_asset'; plan.message = 'The file is not in the archive (exported without files)'
      continue
    }
    try {
      const bytes = new Uint8Array(readFileSync(entry.file))
      const sha1 = createHash('sha1').update(bytes).digest('hex')
      if (typeof src.sha1hash === 'string' && src.sha1hash !== sha1) throw new SepareError(422, 'corrupt_asset', 'The file does not match its sha1 (the archive is damaged)')
      const r = await ingest(bytes, { kind, filename, ...app.ingestOptions(ctx, kind) })
      plan.targetId = priv ? `private-${r.doc._id}` : String(r.doc._id)
      w.bytes = bytes
    } catch (e) {
      if (!(e instanceof SepareError)) throw e
      plan.status = 'error'; plan.reason = 'invalid_asset'; plan.message = e.message
      continue
    }
    assetMap.set(plan.id, plan.targetId)
  }
  if (!dryRun) {
    for (const w of work) {
      if (w.plan.status === 'error' || w.present || app.store.load(ctx.ds).has(w.plan.targetId)) continue
      try {
        // TES-982: a private file arrives private, in its folder from its first commit; its own state stands in for a folder that is not private here.
        const folder = typeof w.src.folder === 'string' && knownFolders.has(w.src.folder) ? w.src.folder : null
        const asset = w.src as unknown as Doc
        const own = isPrivateLibraryFile(asset) && (ownVisibility(asset) === 'private' || !folder || !closedFolders.has(folder))
        const r = await app.uploadAsset(ctx, w.bytes!, { kind: w.kind, filename: w.filename, private: w.private, folder, ...(own ? { visibility: 'private' as const } : {}) })
        w.plan.targetId = String(r.document._id)
        assetMap.set(w.plan.id, w.plan.targetId)
        w.plan.existing = r.deduplicated
        if (!r.deduplicated) created.push(w.plan.targetId)
      } catch (e) {
        if (!(e instanceof SepareError) || e.code === 'quota_exceeded' || e.status === 403) throw e
        w.plan.status = 'error'; w.plan.reason = 'invalid_asset'; w.plan.message = e.message
        assetMap.delete(w.plan.id)
      }
    }
  }
  const raw = app.store.load(ctx.ds)
  // Metadata: new assets get the file's; existing ones keep theirs (skip, newIds: only empty fields are filled) or take the file's (overwrite).
  for (const w of work) {
    if (w.plan.status === 'error') continue
    const existing = raw.get(w.plan.targetId)
    const isNew = w.present ? false : dryRun ? !existing : w.plan.existing === false // uploaded by this import
    w.plan.existing = !isNew
    const set: Obj = {}
    for (const k of ASSET_META) {
      const v = w.src[k]
      if (v === undefined || v === null || (w.kind !== 'image' && (k === 'hotspot' || k === 'crop'))) continue
      const cur = existing?.[k]
      const empty = cur === undefined || cur === null || cur === '' || (Array.isArray(cur) && !cur.length)
      if ((isNew || conflict === 'overwrite' || empty) && stableStringify(cur) !== stableStringify(v)) set[k] = v
    }
    if (isNew && typeof w.src.folder === 'string' && knownFolders.has(w.src.folder) && existing?.folder !== w.src.folder) set.folder = w.src.folder
    if (Object.keys(set).length) w.patch = set
    w.plan.status = isNew ? 'create' : w.patch ? 'update' : 'unchanged'
  }

  // ---- documents
  const idMap = new Map<string, string>(assetMap)
  if (conflict === 'newIds') {
    for (const d of file.documents) {
      const def = schema.get(d._type)
      const b = baseOf(d._id)
      if (!idMap.has(b) && !(def?.singleton === true || isPerSite(def))) idMap.set(b, randomUUID())
    }
  }
  // One document per id: the draft wins over the published version of the same document. TES-622: as "archive" keeps
  // both versions as the archive has them (a published version published, a draft as the draft).
  const picked = new Map<string, Doc>()
  const versionsOf = new Map<string, Doc[]>()
  for (const d of file.documents) {
    const b = baseOf(d._id)
    if (!picked.has(b) || isDraftId(d._id)) picked.set(b, d)
    const list = versionsOf.get(b) ?? []
    versionsOf.set(b, isDraftId(d._id) ? [...list.filter((x) => !isDraftId(x._id)), d] : [d, ...list.filter((x) => isDraftId(x._id))])
  }
  interface Version { destId: string; body: Obj; src: Doc }
  interface DocWork { plan: ItemPlan; versions: Version[] }
  const docWork: DocWork[] = []
  const unknownTypes = new Set<string>()
  for (const [b, d] of picked) {
    const targetBase = idMap.get(b) ?? b
    const plan: ItemPlan = { kind: 'document', id: b, targetId: targetBase, type: d._type, title: labelOf(d), status: 'create' }
    const versions = (as === 'archive' ? versionsOf.get(b)! : [d]).map((v): Version => ({
      destId: as === 'draft' || (as === 'archive' && isDraftId(v._id)) ? `drafts.${targetBase}` : targetBase, body: strip(remap(clone(v), idMap) as Obj), src: v,
    }))
    docWork.push({ plan, versions })
    const def = schema.get(d._type)
    if ((!def || def.type !== 'document') && !(pendingSchema && archiveTypes.has(d._type))) { unknownTypes.add(d._type); Object.assign(plan, { status: 'error', reason: 'unknown_type', message: `This project has no document type "${d._type}"` }); continue }
    if (!scopeWrites(ctx.access, d._type)) { Object.assign(plan, { status: 'error', reason: 'type_not_allowed', message: `You may not write "${d._type}" documents` }); continue }
    const draft = raw.get(`drafts.${targetBase}`), published = raw.get(targetBase)
    const existing = [draft, published].filter((x): x is Doc => !!x)
    if (existing.some((x) => !app.content.canRead(ctx, x))) { Object.assign(plan, { status: 'error', reason: 'exists', message: 'A document with this id exists' }); continue }
    if (existing.some((x) => x._type !== d._type)) { Object.assign(plan, { status: 'error', reason: 'type_change', message: `The existing document is a "${existing[0]._type}"` }); continue }
    if (!existing.length) continue
    const same = versions.every((v) => { const cur = as === 'draft' ? draft ?? published : raw.get(v.destId); return !!cur && stableStringify(strip(cur)) === stableStringify(v.body) })
    if (same) plan.status = 'unchanged'
    else if (conflict === 'overwrite') plan.status = 'update'
    else if (conflict === 'skip' || targetBase === b) Object.assign(plan, { status: 'skip', reason: 'exists', message: 'Already in this dataset (conflict: skip)' })
  }
  // TES-559: a published version that is still embargoed is not imported (that document only; import it as a draft and
  // schedule the publish). The same rule as every publish path: a version published already with that embargo passes.
  const nowMs = Date.now()
  for (const w of docWork) {
    if (w.plan.status !== 'create' && w.plan.status !== 'update') continue
    const def = schema.get(w.plan.type)
    const e = w.versions.map((v) => publishEmbargo(def, { ...v.body, _id: v.destId, _type: w.plan.type }, raw.get(v.destId), nowMs)).find(Boolean)
    if (e) Object.assign(w.plan, { status: 'error', reason: 'embargoed', message: `Embargoed until ${e.until} (${e.field}): import it as a draft and schedule the publish at or after that time` })
  }
  if (unknownTypes.size) warnings.push(`This project's schema has no document type ${[...unknownTypes].map((t) => `"${t}"`).join(', ')}; those documents are not imported. Add the types first (Schema, or upsert_type), or import with the archive's schema (admins), then import again.`)
  if (pendingSchema) warnings.push('The archive\'s schema replaces this project\'s first; the documents are validated against it when the import runs.')
  if (m && m.projectId === ctx.project.id && m.schemaVersion !== schema.version && schemaApplied === 'none') {
    warnings.push(`Exported with schema version ${m.schemaVersion}; this project is at version ${schema.version}. Documents are checked against the current schema.`)
  }

  // ---- validation through the write pipeline (dry run). Published documents must be valid: invalid ones are left
  // out, and the check runs again, since leaving one out can break references to it.
  const newAssets = new Set(work.filter((w) => w.plan.status === 'create').map((w) => w.plan.targetId))
  const altOf = new Map(work.map((w) => [w.plan.targetId, !!(w.src.altText || (isObj(w.src.altTextI18n) && Object.keys(w.src.altTextI18n).length))]))
  /** Dry runs: issues about assets this import uploads (not there yet), which the import itself resolves. */
  const pendingAsset = (body: Obj, i: Obj) => {
    if (!dryRun) return false
    if (i.code === 'asset_missing') return newAssets.has(String(i.received))
    if (i.code !== 'alt_text_missing') return false
    let v: unknown
    try { v = getPath(body, parsePath(String(i.keyedPath ?? i.path ?? ''))) } catch { return false }
    const ref = isObj(v) && isObj(v.asset) ? String(v.asset._ref) : ''
    return newAssets.has(ref) && altOf.get(ref) === true
  }
  // 0.29: admins keep the exported creation time of new documents (ContentService ignores it for everyone else).
  const keepCreatedAt = can(ctx.access, 'admin', ds)
  const mutationsOf = (w: DocWork): Mutation[] => w.versions.map((v) => ({ createOrReplace: { ...v.body, ...(keepCreatedAt && typeof v.src._createdAt === 'string' ? { _createdAt: v.src._createdAt } : {}), _id: v.destId, _type: w.plan.type } }))
  /** TES-560: exported AI content comes back stamped as AI content, never as reviewed (an archive's review is not trusted). */
  const aiOf = (list: DocWork[]) => new Map(list.flatMap((w) => w.versions.map((v) => [v.destId, unreviewed(stampOf(v.src._ai))] as const)))
  // Asset metadata (alt text) is written in the same transaction as the documents, so validation sees it too.
  const assetPatches = (): Mutation[] => work.filter((w) => w.plan.status !== 'error' && w.patch && app.store.load(ctx.ds).has(w.plan.targetId))
    .map((w): Mutation => ({ patch: { id: w.plan.targetId, set: w.patch! } }))
  for (let round = 0; round < 5 && !pendingSchema; round++) {
    const writable = docWork.filter((w) => w.plan.status === 'create' || w.plan.status === 'update')
    if (!writable.length) break
    const r = app.content.mutate(ctx, [...assetPatches(), ...writable.flatMap(mutationsOf)], { dryRun: true, report: true, keepCreatedAt, maxMutations: MAX_IMPORT_ITEMS * 2 } as never, aiOf(writable))
    let dropped = false
    for (const w of writable) {
      // Assets this import uploads do not exist yet in a dry run.
      const checked = w.versions.map((ver) => {
        const v = r.validation.find((x) => x.id === ver.destId)
        return { published: !isDraftId(ver.destId), issues: ((v?.errors ?? []) as Obj[]).concat((v?.warnings ?? []) as Obj[]).filter((i) => !pendingAsset(ver.body, i)) }
      })
      const issues = checked.flatMap((c) => c.issues)
      w.plan.issues = issues.slice(0, 10).map((i) => ({ path: String(i.path ?? ''), code: String(i.code ?? ''), level: String(i.level ?? 'error'), message: String(i.message ?? '') }))
      if (!w.plan.issues.length) delete w.plan.issues
      if (checked.some((c) => c.published && c.issues.some((i) => i.level === 'error'))) {
        // TES-584: what a review rule covers is imported as a draft; only its missing approval is wrong with it.
        if (checked.every((c) => !c.published || c.issues.every((i) => i.level !== 'error' || i.code === 'review_required'))) Object.assign(w.plan, { status: 'error', reason: 'review_required', message: 'Published only after a review: import it as a draft and request the review' })
        else Object.assign(w.plan, { status: 'error', reason: 'validation_failed', message: 'Published documents must be valid; import as a draft to fix it in the Studio' })
        dropped = true
      }
    }
    if (!dropped) break
  }

  // ---- references that point nowhere (not in the file, not in this dataset)
  const written = new Set(docWork.filter((w) => w.plan.status !== 'error' && w.plan.status !== 'skip').map((w) => w.plan.targetId))
  const missingReferences: ImportArchiveResult['missingReferences'] = []
  for (const w of docWork) {
    if (w.plan.status === 'skip' || w.plan.reason === 'unknown_type') continue
    for (const r of w.versions.flatMap((v) => collectRefs(v.body))) {
      if (r.weak) continue // weak references may point nowhere
      const to = baseOf(r.id)
      const asset = ASSET_TYPES.has(String(raw.get(to)?._type)) || /^(private-)?(image|file)-/.test(to)
      if (written.has(to) || raw.has(to) || raw.has(`drafts.${to}`) || newAssets.has(to)) continue
      if (!missingReferences.some((m) => m.from === w.plan.targetId && m.to === to)) missingReferences.push({ from: w.plan.targetId, to, asset })
    }
  }
  if (missingReferences.length) warnings.push(`${missingReferences.length} reference(s) point to items that are neither in the archive nor in this dataset (export with references: "direct" to bring referenced documents along)`)

  // ---- comments (feat/comment-attachments): admins get the archive's comments of the documents this import writes.
  // Trusted authors only from a file this server signed for this project; new ids leave them out.
  const writes = docWork.filter((w) => w.plan.status === 'create' || w.plan.status === 'update')
  const records = archive.format === 'separe' && opts.comments !== false ? archive.comments?.get(file.key) : undefined
  let restore: { records: unknown[]; trusted: boolean; only: Set<string> } | undefined
  if (records && (!admin || conflict === 'newIds')) warnings.push(admin ? 'The archive\'s comments are left out: with new ids they would belong to other documents.' : 'The archive\'s comments are left out: only a project admin imports comments.')
  else if (records) {
    const entry = m?.datasets.find((d) => d.name === file.dataset)?.comments
    const trusted = m?.projectId === ctx.project.id && !!entry && entry.sha256 === records.sha256 && commentService(app).signedHere(ctx.project.id, records.sha256, entry.hmac)
    // Overwrite: every document of the archive that is here takes its comments back; skip: only the documents it writes.
    const own = docWork.filter((w) => w.plan.status === 'create' || w.plan.status === 'update' || (conflict === 'overwrite' && w.plan.status === 'unchanged'))
    restore = { records: records.records, trusted, only: new Set(own.map((w) => w.plan.targetId)) }
  }

  // ---- write: one transaction (one history entry per document; asset metadata in the same transaction)
  let transactionId: string | undefined
  let safetySnapshot: string | undefined
  let comments: ImportArchiveResult['comments']
  if (!dryRun) {
    const mutations: Mutation[] = [...assetPatches(), ...writes.flatMap(mutationsOf)]
    if (opts.beforeOverwrite && writes.some((w) => w.plan.status === 'update')) safetySnapshot = await opts.beforeOverwrite()
    if (mutations.length) transactionId = app.content.mutate(ctx, mutations, { keepCreatedAt, maxMutations: MAX_IMPORT_ITEMS * 2, revisionKind: 'import' }, aiOf(writes)).transactionId
    if (restore?.only.size) {
      const files = new Set<string>()
      for (const f of CommentService.snapshotFiles(restore.records)) {
        const path = `comment-files/${f}`, dest = blobPath(app, ctx.project.id, path), src = archive.assets.get(path)?.file
        if (!existsSync(dest)) {
          if (!src) continue
          mkdirSync(dirname(dest), { recursive: true })
          copyFileSync(src, `${dest}.import.tmp`)
          renameSync(`${dest}.import.tmp`, dest)
          await commitBlob(app, ctx.project.id, path)
        }
        files.add(f)
      }
      comments = commentService(app).restoreSnapshot(ctx.project.id, ctx.ds, app.store.load(ctx.ds).values(), restore.records, { before: raw.values(), only: restore.only, trusted: restore.trusted, files })
    }
  } else if (restore?.only.size) {
    const planned = [...raw.values(), ...writes.flatMap((w) => w.versions.map((v) => ({ ...v.body, _id: v.destId, _type: w.plan.type }) as Doc))]
    comments = commentService(app).restoreSnapshot(ctx.project.id, ctx.ds, planned, restore.records, { before: raw.values(), only: restore.only, trusted: restore.trusted, dryRun: true })
  }
  // Custom roles after the documents (a role may be limited to this dataset).
  let roles: number | undefined
  if (settingsApplied && !dryRun && archive.project) {
    const r = applyRoles(app, ctx.project.id, archive.project.roles)
    roles = r.applied
    warnings.push(...r.warnings)
  }
  const items = [...docWork.map((w) => w.plan), ...work.map((w) => w.plan)]
  const counts: Record<ItemStatus, number> = { create: 0, update: 0, unchanged: 0, skip: 0, error: 0 }
  for (const i of items) counts[i.status]++
  return {
    dryRun, format: archive.format, dataset: ds, conflict, as, source: m ? { projectId: m.projectId, dataset: file.dataset } : null,
    schema: { sourceVersion: m ? m.schemaVersion : null, targetVersion: app.schemas.get(ctx.project.id).version, sameProject: m?.projectId === ctx.project.id, applied: schemaApplied },
    settings: settingsApplied, ...(roles !== undefined ? { roles } : {}),
    counts, items, missingReferences, warnings,
    ...(file.sanity ? { renamedIds: file.sanity.renamed, skipped: file.sanity.skipped } : {}),
    ...(comments ? { comments } : {}), ...(safetySnapshot ? { safetySnapshot } : {}), ...(transactionId ? { transactionId } : {}),
  }
}
