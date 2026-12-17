// Export and reading of .tar.gz archives (Separe format), and the conversion of `sanity dataset export` archives.
// TES-622: an archive is imported into one dataset through the write pipeline: src/dataops/import.ts.
//
// Separe archive layout (format "separe-export", version 1); TES-517 C13: the only document archive, also for a
// selection of documents (src/dataops/selection.ts):
//   manifest.json            kind (dataset|project), datasets, asset list, schema version
//   schema.json              SchemaDefinition ({ types: [...] }, same JSON as the API)
//   project.json             name, settings (secrets stripped), datasets, locales, sites
//   data.ndjson              dataset export: every document (drafts and asset documents included)
//   datasets/<name>/data.ndjson   project export: one file per dataset
//   assets/images/<sha1>-<w>x<h>.<ext>, assets/files/<sha1>.<ext>
//   comments.ndjson, datasets/<name>/comments.ndjson   feat/comment-attachments: only with `comments` (off by default):
//                            the comments of the exported documents, as a snapshot holds them (with their attachments'
//                            metadata and reactions), signed for this project (manifest datasets[].comments)
//   assets/comment-files/<file>                         their attachments' files
//
// Sanity archives (<name>-export-<date>/data.ndjson, assets.json, images/, files/) are detected automatically.
import { ingestSettings, type MediaSettings } from '../media/settings.ts' // QQ
import { createHash } from 'node:crypto'
import { allowPrivateNetwork } from '../lib/outbound.ts'
import { createWriteStream, mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync, statSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import type { Readable } from 'node:stream'
import type { App } from '../server/context.ts'
import type { Doc } from '../query/index.ts'
import { collectRefs } from '../content/service.ts' // 0.121: the media a type export uses
import { ingest, fetchUrl } from '../media/media.ts'
import { ASSET_EDITABLE } from '../schema/builtins.ts'
import { foldersUsedBy, type PortableFolder } from '../media/folders.ts' // TES-546
import { SepareError } from '../lib/errors.ts'
import { isObj, type Obj } from '../lib/json.ts'
import { newKey } from '../lib/ids.ts'
import { DOC_ID } from '../lib/names.ts'
import { createTarGz, readTar, maybeGunzip, type TarWriter } from './tar.ts'
import { comments as commentService, type SnapshotComment } from '../comments/service.ts' // feat/comment-attachments
import { commentsEnabled } from '../schema/dates.ts'
import { selectDocs, type Selection } from './selection.ts' // TES-517 C13
import {
  captureProject, ndjsonChunks, ndjsonBytes, readNdjsonDocs, eachNdjsonLine, sortedDocs, assetFiles, schemaAssetFiles, uniqueAssets, blobPath, privateTypeNames, stripSecrets,
  isAssetDoc, isDraft, type Capture, type AssetFile,
} from './core.ts'

export const EXPORT_FORMAT = 'separe-export'

export interface ExportManifest {
  format: typeof EXPORT_FORMAT
  version: 1
  kind: 'dataset' | 'project'
  projectId: string
  projectName: string
  createdAt: string
  schemaVersion: number
  /** TES-546: `folders`, the media folders of the dataset (the ones its exported files use, for a selection). */
  datasets: { name: string; visibility: 'public' | 'private'; documents: number; drafts: number; path: string; folders?: PortableFolder[]
    /** feat/comment-attachments: the dataset's comments (exports with `comments` only): the file, its SHA-256 and this server's signature. */
    comments?: { count: number; path: string; sha256: string; hmac?: string } }[]
  assets: { path: string; size: number }[]
  missingAssets: string[]
  source?: { snapshotId: string }
  /** WS-I: document types whose documents are private (personal data such as form submissions); handle the archive accordingly. */
  privateTypes?: string[]
}

/**
 * One dataset of an export. TES-570: its data.ndjson is written line by line, from `docs` (sorted by id) or, for a
 * snapshot download, copied from `file` (the snapshot's NDJSON on local disk, with its counts and the asset files its
 * documents use).
 */
export interface ExportDataset {
  name: string; visibility: 'public' | 'private'; folders?: PortableFolder[]; comments?: SnapshotComment[]
  docs?: Doc[]
  file?: { path: string; documents: number; drafts: number; assets: AssetFile[] }
}

export interface ExportSource {
  capture: Pick<Capture, 'projectId' | 'projectName' | 'capturedAt' | 'schema' | 'settings'> & { roles?: Capture['roles'] } & { datasets: ExportDataset[] }
  /** feat/comment-attachments: this server's signature of a comments file (null without a secret key). */
  signComments?: (sha256: string) => string | null
  /** Local file for an asset path ("images/x.jpg"), or null when unavailable. */
  assetFile(path: string): string | null
  kind: 'dataset' | 'project'
  snapshotId?: string
}

export interface ExportOptions {
  datasets?: string[]; kind?: 'dataset' | 'project'; assets?: boolean; drafts?: boolean; types?: string[]; roles?: boolean
  /** WS-S (TES-217): the exporting principal's read rule (non-admin exports); private assets follow their documents. */
  visible?: (d: Doc, dataset: string) => boolean
  /** TES-858: each exported document as the principal may read it (without private fields unless it holds content:private-fields). */
  redact?: (d: Doc, dataset: string) => Doc
  /** WS-S (TES-217): only locale/site settings in project.json (non-admin exports). */
  publicSettings?: boolean
  /** TES-517 C13: only these documents (ids, a query, their references) and the media they use; one dataset. */
  selection?: Selection
  /**
   * feat/comment-attachments: also the comments of the exported documents, with their attachments and reactions (off by
   * default; the caller checks that the principal may read comments). `admin`: comments in the Trash too; otherwise a
   * trashed first comment with replies comes as its empty placeholder and other trashed comments are left out.
   */
  comments?: { admin: boolean }
}

/** Settings a non-admin export may carry: how content is localized and routed, nothing else. */
const PUBLIC_SETTING_KEYS = ['defaultDataset', 'sites', 'i18n']

/** Applies export filters (drafts/types) to a capture. Asset documents are kept when assets are exported or referenced. */
function filterDocs(docs: Doc[], opts: ExportOptions, dataset = ''): Doc[] {
  return docs.filter((d) => {
    if (opts.visible && !opts.visible(d, dataset)) return false
    if (opts.drafts === false && isDraft(d._id)) return false
    if (opts.types?.length && !isAssetDoc(d) && !opts.types.includes(d._type)) return false
    return true
  })
}

/**
 * 0.121: an export of some types carries the media its documents use, not every asset of the dataset (a 20-topic
 * export came with 127 unrelated assets, 48,000 tokens inline).
 */
function withUsedAssets(docs: Doc[]): Doc[] {
  const used = new Set<string>()
  for (const d of docs) if (!isAssetDoc(d)) for (const r of collectRefs(d)) used.add(r.id)
  return docs.filter((d) => !isAssetDoc(d) || used.has(d._id))
}

export function exportSourceFromApp(app: App, projectId: string, opts: ExportOptions = {}): ExportSource {
  const cap = captureProject(app, projectId, opts.datasets)
  const kind = opts.kind ?? (opts.datasets?.length === 1 ? 'dataset' : 'project')
  const datasets = cap.datasets.map((d) => {
    const kept = filterDocs(d.docs, opts, d.name)
    const filtered = opts.redact ? kept.map((x) => opts.redact!(x, d.name)) : kept
    const docs = opts.selection ? sortedDocs(selectDocs(filtered, opts.selection)) : opts.types?.length ? withUsedAssets(filtered) : filtered
    // TES-546: a filtered export carries the folders its files use (with their parents), a full one every folder.
    const folders = opts.selection || opts.visible || docs.length !== d.docs.length ? foldersUsedBy(d.folders, docs) : d.folders
    return { name: d.name, visibility: d.visibility, docs, folders,
      ...(opts.comments ? { comments: exportComments(app, projectId, d.name, docs, opts.comments.admin) } : {}) }
  })
  const settings = opts.publicSettings ? Object.fromEntries(Object.entries(cap.settings).filter(([k]) => PUBLIC_SETTING_KEYS.includes(k))) : cap.settings
  return {
    capture: { ...cap, settings, roles: opts.roles === false ? [] : cap.roles, datasets }, kind,
    assetFile: (path) => { const p = blobPath(app, projectId, path); return existsSync(p) ? p : null },
    ...(opts.comments ? { signComments: (sha: string) => commentService(app).sign(projectId, sha) } : {}),
  }
}

/** feat/comment-attachments: the comments of exported documents (of types with comments), as a snapshot holds them. */
function exportComments(app: App, projectId: string, dataset: string, docs: Doc[], admin: boolean): SnapshotComment[] {
  const ds = app.admin.dataset(projectId, dataset)
  if (!ds) return []
  const schema = app.schemas.get(projectId)
  const live = docs.filter((d) => !isAssetDoc(d) && commentsEnabled(schema.get(d._type)))
  const ids = new Set(live.map((d) => d._id.replace(/^drafts\./, '')))
  const rows = commentService(app).snapshotOf(ds, live).filter((r) => ids.has(r.document_id))
  if (admin) return rows
  const replied = new Set(rows.filter((r) => r.id !== r.thread_id && !r.deleted_at).map((r) => r.thread_id))
  return rows.filter((r) => !r.deleted_at || (r.id === r.thread_id && replied.has(r.id)))
    .map((r) => (r.deleted_at ? { ...r, body: '', mentions: '[]', attachments: undefined, reactions: undefined } : r))
}

/** Streams a .tar.gz export. Returns the byte stream immediately; `done` resolves with the manifest. */
export function streamExport(src: ExportSource, opts: { assets?: boolean } = {}): { stream: Readable; done: Promise<ExportManifest> } {
  const { tar, stream, close } = createTarGz()
  const done = (async () => {
    try {
      const m = await writeExport(tar, src, opts)
      await close()
      return m
    } catch (e) {
      stream.destroy(e as Error)
      throw e
    }
  })()
  done.catch(() => {}) // surfaced through the stream error as well
  return { stream, done }
}

export async function writeExport(tar: TarWriter, src: ExportSource, opts: { assets?: boolean } = {}): Promise<ExportManifest> {
  const c = src.capture
  if (src.kind === 'dataset' && c.datasets.length !== 1) throw new SepareError(400, 'bad_request', 'A dataset export needs exactly one dataset')
  // feat/comment-attachments: the files of exported comments travel as assets/comment-files/<file>.
  const commentFiles = c.datasets.flatMap((d) => d.comments ?? []).flatMap((r) => r.attachments ?? []).map((a) => ({ kind: 'private' as const, file: a.file, path: `comment-files/${a.file}` }))
  const files = uniqueAssets(...c.datasets.map((d) => d.file?.assets ?? assetFiles(d.docs ?? [])), schemaAssetFiles(c.schema.definition), commentFiles)
  const assets: ExportManifest['assets'] = []
  const missing: string[] = []
  if (opts.assets !== false) for (const a of files) {
    const f = src.assetFile(a.path)
    if (f) assets.push({ path: a.path, size: statSync(f).size })
    else missing.push(a.path)
  }
  // feat/comment-attachments: each dataset's comments file, signed like a snapshot's (only this server, this project).
  // TES-570: hashed line by line here and written line by line below.
  const commentFilesOut = new Map<string, { records: SnapshotComment[]; bytes: number }>()
  const commentEntries = new Map<string, NonNullable<ExportManifest['datasets'][number]['comments']>>()
  for (const d of c.datasets) {
    if (!d.comments) continue
    const path = src.kind === 'dataset' ? 'comments.ndjson' : `datasets/${d.name}/comments.ndjson`
    const hash = createHash('sha256')
    let bytes = 0
    for (const chunk of ndjsonChunks(d.comments)) { hash.update(chunk); bytes += chunk.length }
    const sha256 = hash.digest('hex')
    const hmac = src.signComments?.(sha256)
    commentFilesOut.set(path, { records: d.comments, bytes })
    commentEntries.set(d.name, { count: d.comments.length, path, sha256, ...(hmac ? { hmac } : {}) })
  }
  const counts = (d: ExportDataset) => d.file ? { documents: d.file.documents, drafts: d.file.drafts }
    : { documents: (d.docs ?? []).filter((x) => !isAssetDoc(x)).length, drafts: (d.docs ?? []).filter((x) => isDraft(x._id)).length }
  const manifest: ExportManifest = {
    format: EXPORT_FORMAT, version: 1, kind: src.kind, projectId: c.projectId, projectName: c.projectName, createdAt: c.capturedAt,
    schemaVersion: c.schema.version,
    datasets: c.datasets.map((d) => ({
      name: d.name, visibility: d.visibility, ...counts(d),
      path: src.kind === 'dataset' ? 'data.ndjson' : `datasets/${d.name}/data.ndjson`,
      ...(d.folders?.length ? { folders: d.folders } : {}),
      ...(commentEntries.has(d.name) ? { comments: commentEntries.get(d.name) } : {}),
    })),
    assets, missingAssets: missing, ...(src.snapshotId ? { source: { snapshotId: src.snapshotId } } : {}),
    ...(privateTypeNames(c.schema.definition).length ? { privateTypes: privateTypeNames(c.schema.definition) } : {}), // WS-I
  }
  const settings = stripSecrets(c.settings)
  await tar.addBuffer('manifest.json', JSON.stringify(manifest, null, 2) + '\n')
  await tar.addBuffer('schema.json', JSON.stringify(c.schema.definition, null, 2) + '\n')
  await tar.addBuffer('project.json', JSON.stringify({
    id: c.projectId, name: c.projectName, settings, datasets: c.datasets.map((d) => ({ name: d.name, visibility: d.visibility })),
    locales: (settings as Obj).locales, defaultLocale: (settings as Obj).defaultLocale, sites: (settings as Obj).sites, roles: c.roles ?? [],
  }, null, 2) + '\n')
  // TES-570: the documents line by line (a tar entry states its size first: ndjsonBytes counts it without holding it).
  for (const d of c.datasets) {
    const path = src.kind === 'dataset' ? 'data.ndjson' : `datasets/${d.name}/data.ndjson`
    if (d.file) await tar.addFile(path, d.file.path)
    else { const docs = d.docs ?? []; await tar.addChunks(path, ndjsonBytes(docs), ndjsonChunks(docs)) }
  }
  for (const [path, f] of commentFilesOut) await tar.addChunks(path, f.bytes, ndjsonChunks(f.records))
  for (const a of assets) await tar.addFile(`assets/${a.path}`, src.assetFile(a.path)!)
  return manifest
}

// ------------------------------------------------------------------ reading archives

export interface ArchiveContents {
  format: 'separe' | 'sanity' | 'ndjson'
  manifest?: ExportManifest
  schema?: Obj
  project?: Obj
  /** Dataset name ('' = the single dataset of a dataset export / Sanity export) → documents. */
  datasets: Map<string, Doc[]>
  /** "images/<file>" → spooled temp file (sha1-verified for Separe archives). */
  assets: Map<string, { file: string; sha1: string; size: number }>
  /** Sanity assets.json */
  sanityAssets?: Record<string, Obj>
  /** feat/comment-attachments: comments files by dataset name ('' = a dataset export), with the SHA-256 of their bytes. */
  comments?: Map<string, { records: unknown[]; sha256: string }>
  tmpDir: string
  cleanup(): void
}

const MAX_JSON_ENTRY = 64 * 1024 * 1024
const KNOWN_ROOTS = new Set(['manifest.json', 'schema.json', 'project.json', 'data.ndjson', 'assets.json', 'assets', 'datasets', 'images', 'files', 'comments.ndjson'])
/**
 * feat/comment-attachments: a comments file's records (one JSON object per line; a bad line is skipped, the restore
 * checks each record) and the SHA-256 of its bytes, read line by line (TES-570).
 */
async function readComments(body: AsyncIterable<Uint8Array>): Promise<{ records: unknown[]; sha256: string }> {
  const hash = createHash('sha256')
  const records: unknown[] = []
  const hashed = async function* () { for await (const c of body) { hash.update(c); yield c } }
  await eachNdjsonLine(hashed(), (line) => { if (!line.trim()) return; try { records.push(JSON.parse(line)) } catch { /* skipped */ } })
  return { records, sha256: hash.digest('hex') }
}

/**
 * Reads a .tar.gz / .tar / .ndjson(.gz) stream. Documents are parsed into memory line by line (TES-570: never the whole
 * file as one string); asset files are spooled to disk. The size limits are the upload's (SEPARE_MAX_IMPORT_MB) and
 * the expansion's (SEPARE_MAX_EXPANDED_MB).
 */
export async function readArchive(src: AsyncIterable<Uint8Array>): Promise<ArchiveContents> {
  const tmpDir = mkdtempSync(join(tmpdir(), 'separe-import-'))
  const out: ArchiveContents = { format: 'separe', datasets: new Map(), assets: new Map(), tmpDir, cleanup: () => rmSync(tmpDir, { recursive: true, force: true }) }
  try {
    const bytes = maybeGunzip(src)
    // Peek: NDJSON starts with "{", tar with a 512-byte header.
    const it = bytes[Symbol.asyncIterator]()
    const first = await it.next()
    if (first.done) throw new SepareError(400, 'empty_archive', 'The uploaded archive is empty')
    const head = first.value
    const replay = async function* () { yield head; while (true) { const n = await it.next(); if (n.done) return; yield n.value } }
    if (head[0] === 0x7b /* { */ || (head[0] === 0x0a && head[1] === 0x7b)) {
      out.format = 'ndjson'
      out.datasets.set('', await readNdjsonDocs(replay()))
      return out
    }
    let prefix: string | null = null
    let sawManifest = false
    let sanity = false
    for await (const e of readTar(replay())) {
      if (e.type !== 'file') continue
      // macOS metadata (AppleDouble "._x", __MACOSX/, .DS_Store) is noise in archives made with Finder or bsdtar.
      if (e.name.split('/').some((seg) => seg.startsWith('._') || seg === '__MACOSX' || seg === '.DS_Store')) continue
      if (prefix === null) {
        const seg = e.name.split('/')[0]
        prefix = e.name.includes('/') && !KNOWN_ROOTS.has(seg) ? `${seg}/` : ''
      }
      const name = prefix && e.name.startsWith(prefix) ? e.name.slice(prefix.length) : e.name
      // WS-S (TES-216): metadata files are parsed in memory; cap them.
      if (/^(manifest|schema|project|assets)\.json$/.test(name) && e.size > MAX_JSON_ENTRY) throw new SepareError(413, 'too_large', `${name} is too large`)
      if (name === 'manifest.json') {
        const m = JSON.parse((await e.buffer()).toString('utf8'))
        if (m.format !== EXPORT_FORMAT) throw new SepareError(400, 'unsupported_archive', `Unknown archive format ${JSON.stringify(m.format)}`)
        if (m.version > 1) throw new SepareError(400, 'unsupported_archive', `Archive format version ${m.version} is newer than this server supports (1)`)
        out.manifest = m
        sawManifest = true
      } else if (name === 'schema.json') out.schema = JSON.parse((await e.buffer()).toString('utf8'))
      else if (name === 'project.json') out.project = JSON.parse((await e.buffer()).toString('utf8'))
      else if (name === 'assets.json') { out.sanityAssets = JSON.parse((await e.buffer()).toString('utf8')); sanity = true }
      else if (name === 'data.ndjson') out.datasets.set('', await readNdjsonDocs(e.body(), name))
      else if (name === 'comments.ndjson' || /^datasets\/[a-z0-9][a-z0-9_-]{0,63}\/comments\.ndjson$/.test(name)) {
        ;(out.comments ??= new Map()).set(name === 'comments.ndjson' ? '' : name.split('/')[1], await readComments(e.body()))
      } else if (/^datasets\/[a-z0-9][a-z0-9_-]{0,63}\/data\.ndjson$/.test(name)) out.datasets.set(name.split('/')[1], await readNdjsonDocs(e.body(), name))
      else {
        // Private files (form uploads) travel under assets/private/ in Separe archives only.
        const m = /^(?:assets\/)?(images|files)\/([A-Za-z0-9._-]+)$/.exec(name) ?? /^assets\/(private|comment-files)\/([A-Za-z0-9._-]+)$/.exec(name)
        if (!m) continue // unknown entries are ignored
        if (!name.startsWith('assets/')) sanity = true
        const path = `${m[1]}/${m[2]}`
        const file = join(tmpDir, 'assets', m[1], m[2])
        mkdirSync(dirname(file), { recursive: true })
        const hash = createHash('sha1')
        const ws = createWriteStream(file)
        let size = 0
        for await (const c of e.body()) {
          hash.update(c)
          size += c.length
          if (!ws.write(c)) await new Promise<void>((r) => ws.once('drain', () => r()))
        }
        await new Promise<void>((resolve, reject) => ws.end((err?: Error | null) => (err ? reject(err) : resolve())))
        out.assets.set(path, { file, sha1: hash.digest('hex'), size })
      }
    }
    if (prefix === null) throw new SepareError(400, 'empty_archive', 'The archive contains no files')
    if (!sawManifest && (sanity || out.datasets.has(''))) out.format = 'sanity'
    if (!sawManifest && !sanity && !out.datasets.size) throw new SepareError(400, 'unsupported_archive', 'Not a Separe or Sanity export (no manifest.json or data.ndjson)')
    if (out.format === 'separe') {
      for (const [path, a] of out.assets) {
        const expected = /^[a-f0-9]{40}/.exec(path.split('/')[1])?.[0]
        if (expected && expected !== a.sha1) throw new SepareError(422, 'corrupt_asset', `Asset ${path} does not match its content hash (archive corrupt?)`)
      }
    }
    return out
  } catch (e) {
    out.cleanup()
    if (e instanceof SepareError) throw e
    throw new SepareError(400, 'invalid_archive', `Could not read archive: ${(e as Error).message}`)
  }
}

// ------------------------------------------------------------------ Sanity → Separe mapping

export interface SanityConversion { docs: Doc[]; assets: { doc: Obj; key: string; file: string }[]; renamed: Record<string, string>; skipped: { id: string; reason: string }[]; warnings: string[] }

const SANITY_ASSET_RE = /^(image|file)@(file:\/\/\.\/(images|files)\/([A-Za-z0-9._-]+)|https?:\/\/.+)$/

/** Turns Sanity export documents into Separe documents + asset documents (ingesting the asset files). */
export async function convertSanity(app: App, archive: ArchiveContents, docs: Doc[], opts: { maxBytes: number; allowRemote?: boolean; media?: MediaSettings }): Promise<SanityConversion> {
  const conv: SanityConversion = { docs: [], assets: [], renamed: {}, skipped: [], warnings: [] }
  const assetMeta = new Map<string, Obj>() // "image-<sha1>" → metadata (assets.json or raw sanity.*Asset docs)
  for (const [k, v] of Object.entries(archive.sanityAssets ?? {})) if (isObj(v)) assetMeta.set(k, v)
  const rawAssetDocs = new Map<string, Obj>()
  const content: Doc[] = []
  for (const d of docs) {
    if (d._type === 'sanity.imageAsset' || d._type === 'sanity.fileAsset') { rawAssetDocs.set(d._id, d); continue }
    if (/^(sanity|system)\./.test(d._type)) { conv.skipped.push({ id: d._id, reason: `system type ${d._type}` }); continue }
    if (d._id.startsWith('versions.')) { conv.skipped.push({ id: d._id, reason: 'release version (not supported)' }); continue }
    content.push(d)
  }
  // Ids: Separe allows one "drafts." prefix and [A-Za-z0-9_-]; other dots/characters are replaced.
  const idMap = new Map<string, string>()
  const used = new Set(content.map((d) => d._id))
  for (const d of content) {
    if (DOC_ID.test(d._id)) continue
    const draft = d._id.startsWith('drafts.')
    const base = (draft ? d._id.slice(7) : d._id)
    let next = base.replace(/\./g, '-').replace(/[^A-Za-z0-9_-]/g, '_').replace(/^[-]/, '_').slice(0, 128) || `doc_${newKey()}`
    while (used.has(next) && !idMap.has(base)) next = `${next.slice(0, 120)}_${newKey().slice(0, 4)}`
    if (!idMap.has(base)) { idMap.set(base, next); conv.renamed[base] = next }
    used.add(idMap.get(base)!)
  }
  const mapId = (id: string) => { const draft = id.startsWith('drafts.'); const b = draft ? id.slice(7) : id; const m = idMap.get(b); return m ? (draft ? `drafts.${m}` : m) : id }

  // Assets: ingest each referenced file once.
  const assetIdFor = new Map<string, string>() // sanity pointer or sanity asset id → separe asset id
  const ingestBytes = async (bytes: Uint8Array, kind: 'image' | 'file', meta: Obj | undefined, filename: string) => {
    const r = await ingest(bytes, { kind, filename: typeof meta?.originalFilename === 'string' ? meta.originalFilename : filename, maxBytes: opts.maxBytes, ...ingestSettings(opts.media) }) // QQ: the project's media settings
    const { file: _f, ...doc } = r.doc
    for (const k of [...ASSET_EDITABLE, 'creditLine', 'source']) if (meta && meta[k] !== undefined && k !== 'tags') (doc as Obj)[k] = meta[k]
    if (meta && Array.isArray(meta.tags)) doc.tags = meta.tags.filter((t) => typeof t === 'string')
    const tmp = join(archive.tmpDir, 'ingested', r.key)
    mkdirSync(dirname(tmp), { recursive: true })
    writeFileSync(tmp, r.bytes)
    if (!conv.assets.some((a) => a.doc._id === doc._id)) conv.assets.push({ doc: { ...doc, path: r.key }, key: r.key, file: tmp })
    return String(doc._id)
  }
  const resolvePointer = async (pointer: string): Promise<string | null> => {
    if (assetIdFor.has(pointer)) return assetIdFor.get(pointer)!
    const m = SANITY_ASSET_RE.exec(pointer)
    if (!m) { conv.warnings.push(`Unrecognized asset pointer ${pointer}`); return null }
    const kind = m[1] as 'image' | 'file'
    let bytes: Uint8Array, filename: string
    if (m[3]) {
      const a = archive.assets.get(`${m[3]}/${m[4]}`)
      if (!a) { conv.warnings.push(`Asset file ${m[3]}/${m[4]} is missing from the archive`); return null }
      bytes = readFileSync(a.file); filename = m[4]
    } else {
      if (!opts.allowRemote) { conv.warnings.push(`Remote asset ${m[2]} skipped (remote downloads disabled)`); return null }
      const f = await fetchUrl(m[2], opts.maxBytes, allowPrivateNetwork()); bytes = f.bytes; filename = f.filename
    }
    const sha1 = createHash('sha1').update(bytes).digest('hex')
    const id = await ingestBytes(bytes, kind, assetMeta.get(`${kind}-${sha1}`), filename)
    assetIdFor.set(pointer, id)
    return id
  }
  // Raw exports keep asset references as {_ref: "image-…"} with sanity.imageAsset documents (url on the Sanity CDN).
  const resolveRef = async (ref: string): Promise<string> => {
    if (assetIdFor.has(ref)) return assetIdFor.get(ref)!
    const m = /^(image|file)-([a-f0-9]{40})(?:-(\d+x\d+))?-([a-z0-9]+)$/.exec(ref)
    if (!m) return ref
    const local = m[1] === 'image' ? archive.assets.get(`images/${m[2]}-${m[3]}.${m[4]}`) : archive.assets.get(`files/${m[2]}.${m[4]}`)
    const raw = rawAssetDocs.get(ref)
    let id = ref
    if (local) id = await ingestBytes(readFileSync(local.file), m[1] as 'image' | 'file', raw ?? assetMeta.get(`${m[1]}-${m[2]}`), local.file.split('/').pop()!)
    else if (raw && typeof raw.url === 'string' && opts.allowRemote) {
      const f = await fetchUrl(raw.url, opts.maxBytes, false)
      id = await ingestBytes(f.bytes, m[1] as 'image' | 'file', raw, f.filename)
    } else conv.warnings.push(`Asset ${ref} has no file in the archive`)
    assetIdFor.set(ref, id)
    return id
  }
  const walk = async (v: unknown): Promise<unknown> => {
    if (Array.isArray(v)) { const out = []; for (const x of v) out.push(await walk(x)); return out }
    if (!isObj(v)) return v
    const o: Obj = {}
    for (const [k, x] of Object.entries(v)) {
      if (k === '_sanityAsset' && typeof x === 'string') {
        const id = await resolvePointer(x)
        if (id) o.asset = { _type: 'reference', _ref: id }
        continue
      }
      o[k] = await walk(x)
    }
    if (typeof o._ref === 'string') o._ref = /^(image|file)-[a-f0-9]{40}/.test(o._ref) ? await resolveRef(o._ref) : mapId(o._ref)
    return o
  }
  for (const d of content) {
    const next = (await walk(d)) as Doc
    next._id = mapId(d._id)
    conv.docs.push(next)
  }
  return conv
}

