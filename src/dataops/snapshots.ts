// Snapshots: consistent point-in-time backups of a project, stored on any BackupTarget.
//
// Layout on a target (one prefix per project):
//   snapshots/<id>/manifest.json         written last: a snapshot without a manifest is incomplete and ignored
//   snapshots/<id>/<dataset>.ndjson.gz   every document of the dataset (drafts and asset documents included); TES-430:
//                                        .ndjson.zst or .ndjson with the server backup settings' compression (manifest `compression`)
//   snapshots/<id>/<dataset>.comments.ndjson.gz   TES-538: the comments of those documents (manifest `datasets[].comments`;
//                                        no file when there are none). Never part of an export or a download.
//   blobs/images/<sha1>-<w>x<h>.<ext>    content-addressed asset files, uploaded once per target (incremental)
//   blobs/files/<sha1>.<ext>
import { commitBlob } from './core.ts' // P (TES-013)
import { assertDatasetWritable, withFreeze } from '../content/freeze.ts' // TES-536
import type { DatasetFreeze } from '../store/types.ts'
import { checkStorageAfterReplace } from '../organizations/usage.ts' // WS-O3 (O3-08)
import { guardedFetch, allowPrivateNetwork } from '../lib/outbound.ts'
import { createHash, randomBytes } from 'node:crypto'
import { join, dirname } from 'node:path'
import { createReadStream, createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { tmpdir } from 'node:os'
import type { App } from '../server/context.ts'
import type { Doc } from '../query/index.ts'
import { diffSchemas } from '../schema/diff.ts'
import { SepareError, notFound } from '../lib/errors.ts'
import { Mutex } from '../lib/mutex.ts'
import { stableStringify, isObj, type Obj } from '../lib/json.ts'
import type { SchemaDefinition } from '../schema/types.ts'
import { maxExpandedBytes, writableSink } from './tar.ts'
import { buildTarget, PrefixedTarget, type TargetRecord } from './targets/index.ts'
import type { BackupTarget } from './targets/types.ts'
import { DataOpsStore, type SnapshotRow, type SnapshotSummary } from './store.ts'
import { applyRetention, type Retention } from './retention.ts'
import {
  prepareIncomingSettings, applyRoles, captureProject, parseDocLine, eachNdjsonLine, ndjsonLineBatches, ndjsonChunks, assetFiles, schemaAssetFiles, rewriteSchemaAssets, uniqueAssets, blobPath, ensureDataset, replaceDataset, revalidate, diffDocs, stripSecrets,
  isDraft, isAssetDoc, type Capture, type DocDiff, type ReplaceResult, type PortableRole,
} from './core.ts'
import type { ExportDataset, ExportSource } from './archive.ts'
import { foldersUsedBy, mergeDatasetFolders, portableFolders, replaceDatasetFolders, type PortableFolder } from '../media/folders.ts' // TES-546
import { compressor, decompressor, compressionExt, type Compression } from '../backups/codec.ts' // TES-430
import { assertProjectBackupsAllowed, projectCompression } from '../backups/policy.ts' // TES-430
import { organizationBackups } from '../backups/organization.ts' // TES-925: the organization's targets and policy
import { RunStore } from '../backups/store.ts' // TES-430: the history of every backup
import { comments, CommentService, type SnapshotComment } from '../comments/service.ts' // TES-538
import { discussions as forum, DiscussionService } from '../discussions/service.ts' // TES-585
import type { RedirectRestoreReport, RedirectRow } from '../i18n/redirects.ts' // TES-750
import { announceChange } from '../i18n/notify.ts' // TES-750
import type { SnapshotAccessList } from '../sharing/service.ts' // TES-850
import { SchemaIndex } from '../schema/builtins.ts' // TES-850


export const SNAPSHOT_FORMAT = 'separe-snapshot'
export const SAFETY_KEEP = 20

export type SnapshotKind = 'manual' | 'scheduled' | 'safety' | 'deploy' | 'migration'
export const SNAPSHOT_KINDS: readonly SnapshotKind[] = ['manual', 'scheduled', 'safety', 'deploy', 'migration']
/** TES-736: who made a snapshot (the shape of a dataset freeze's `by`: freezeBy() of the caller). */
export type SnapshotBy = DatasetFreeze['by']

export interface SnapshotManifest {
  format: typeof SNAPSHOT_FORMAT
  version: 1
  id: string
  projectId: string
  projectName: string
  createdAt: string
  kind: SnapshotKind
  label: string
  scheduleId?: string
  schema: { version: number; definition: SchemaDefinition }
  settings: Obj
  roles?: PortableRole[]
  /** TES-430: `compression` (absent = gzip); `originalBytes` = the NDJSON before compression. */
  datasets: { name: string; visibility: 'public' | 'private'; documents: number; drafts: number; assets: number; key: string; sha256: string; bytes: number; contentVersion: number; compression?: Compression; originalBytes?: number
    /**
     * TES-538: the dataset's comments (`key` only when there are any; the dataset's `compression`). `hmac`: this server's
     * signature of the file for the project (SEPARE_SECRET_KEY); only a signed file's author ids are trusted on restore.
     * Absent in older snapshots: a restore then leaves comments alone.
     */
    comments?: { count: number; key?: string; sha256?: string; bytes?: number; hmac?: string }
    /** TES-546: the media folders. Absent in older snapshots: a restore then leaves the folders alone. */
    folders?: PortableFolder[]
    /**
     * TES-850: the lists of the dataset's restricted and locked documents (src/sharing/service.ts snapshotOf). A restore
     * gives the documents it brings back their lists, in a new dataset or on another server too. Absent in older
     * snapshots (and empty without lists): a restore then leaves access as it is.
     */
    access?: SnapshotAccessList[]
    /**
     * TES-750: the dataset's managed redirects (manual and automatic, as the redirects API lists them). Absent in older
     * snapshots: a restore then leaves the redirects alone.
     */
    redirects?: RedirectRow[] }[]
  assets: { path: string; key: string; size: number }[]
  missingAssets: string[]
  encrypted: boolean
  /**
   * TES-585: the project's discussions (categories, discussions, posts with their files' metadata and reactions), in
   * one file (`key` only when there are any; gzip unless `compression`). `hmac`: this server's signature for the project.
   * Absent in older snapshots: a restore then leaves the discussions alone.
   */
  discussions?: { count: number; key?: string; sha256?: string; bytes?: number; hmac?: string; compression?: Compression }
}

export interface RestoreOptions {
  target?: string
  /** Datasets to restore (default: all in the snapshot). */
  datasets?: string[]
  /** Restore only these document ids (base ids also restore their drafts). Others stay untouched. */
  ids?: string[]
  /** Map snapshot dataset → live dataset, e.g. { production: "staging" }. */
  mapDatasets?: Record<string, string>
  /** Restore the schema (default: true for full restores, false for selected documents). */
  schema?: boolean
  /** Restore project settings (default false). */
  settings?: boolean
  dryRun?: boolean
  notify?: boolean
  author: string
  /** TES-536: who the freeze of the restored datasets names, and how it describes the operation. */
  by?: DatasetFreeze['by']
  freezeLabel?: string
  /** TES-585: false leaves the project's discussions alone (default: a restore of whole datasets brings back the snapshot's discussions that are gone). */
  discussions?: boolean
  /** TES-750: false leaves the datasets' redirects alone (default: a restore of whole datasets puts back the snapshot's redirects). */
  redirects?: boolean
  /**
   * TES-925: the snapshot of another project, opened and read by the caller, into a project that is still being made
   * (src/projects/from-snapshot.ts): nothing of it is in use, so there is no safety snapshot, and the caller revalidates.
   */
  source?: SnapshotSource
}

/** A snapshot the caller opened: whose it is by the server's own records (never by the manifest), and what it holds. */
export interface SnapshotSource { projectId: string; target: BackupTarget; manifest: SnapshotManifest; docs: Map<string, Doc[]> }

export interface RestoreResult {
  snapshotId: string
  dryRun: boolean
  safetySnapshot?: string
  schema: 'restored' | 'unchanged' | 'skipped'
  schemaChanges?: number
  settings: boolean
  /** TES-538: `comments` when the snapshot holds the datasets' comments: restored, skipped (their document is not restored) and removed. */
  datasets: (ReplaceResult & { diff?: DocDiff; comments?: { restored: number; skipped: number; removed: number }; /** TES-750: when the snapshot holds the dataset's redirects and whole datasets are restored */ redirects?: RedirectRestoreReport
    /** TES-850: the restricted and locked documents that got their lists back; `dropped`: people without an account here; `skipped`: restricted lists of documents that would be public */
    access?: { lists: number; dropped: number; skipped: number } })[]
  assetsDownloaded: number
  /** TES-925: with `source`: files the snapshot should hold and its target did not have. */
  assetsMissing?: number
  /** TES-585: the discussions it brought back (merged: nothing newer is removed or changed). */
  discussions?: { categories: number; discussions: number; posts: number; skipped: number; attachments: number }
  /** WS-S (TES-240): settings or roles from the snapshot that were not applied. */
  warnings?: string[]
}

export function newSnapshotId(d = new Date()): string {
  // Sortable: 20261106T101500123Z-a1b2c3 (UTC, milliseconds, random suffix)
  return `${d.toISOString().replace(/[-:.]/g, '')}-${randomBytes(3).toString('hex')}`
}

const manifestKey = (id: string) => `snapshots/${id}/manifest.json`
export const isSnapshotId = (id: string) => /^[0-9]{8}T[0-9]{6,9}Z-[a-f0-9]{6}$/.test(id)

export class SnapshotService {
  app: App
  store: DataOpsStore
  #locks = new Map<string, Mutex>()
  /** Overridable for tests (fake servers). TES-212: by default guarded against private addresses. */
  fetch?: (url: string, init: RequestInit) => Promise<Response>

  constructor(app: App, store: DataOpsStore) {
    this.app = app
    this.store = store
    this.fetch = (url, init) => guardedFetch(url, init, allowPrivateNetwork(app.config.publicUrl))
  }

  /** TES-213: directories no custom local target may use (the instance's own data). */
  forbiddenRoots(): string[] {
    return [this.app.config.dataDir]
  }

  lock<T>(projectId: string, fn: () => Promise<T>): Promise<T> {
    let m = this.#locks.get(projectId)
    if (!m) this.#locks.set(projectId, (m = new Mutex()))
    return m.run(fn)
  }

  localRoot(projectId: string): string {
    return join(this.app.config.dataDir, 'snapshots', projectId)
  }

  targetRecord(projectId: string, idOrName: unknown = 'local'): TargetRecord {
    // TES-470: request bodies hand `target` (and `from`, `to`) over as they came; a number or an object answered 500.
    if (idOrName === null) idOrName = 'local'
    if (typeof idOrName !== 'string' || !idOrName) {
      throw new SepareError(400, 'bad_request', 'target must be the id or the name of a backup target', { details: { target: idOrName }, hint: `Use "local" (the server disk) or one of: ${this.store.targets(projectId).map((t) => t.name).join(', ') || 'no other targets yet'}` })
    }
    if (idOrName === 'local') {
      return { id: 'local', projectId, name: 'Local (server disk)', kind: 'local', config: { path: this.localRoot(projectId) }, secrets: {}, encrypt: false, builtin: true, createdAt: '', updatedAt: '' }
    }
    // TES-925: its own targets, then those of its organization (never another one's). While the organization's policy
    // covers the project, a name both have means the organization's; an id is always one target.
    const own = this.store.target(projectId, idOrName)
    const shared = organizationBackups(this.app).targetOf(projectId, idOrName)
    const r = own && shared && own.id !== idOrName && (shared.id === idOrName || organizationBackups(this.app).policyFor(projectId)) ? shared : own ?? shared
    if (!r) throw new SepareError(404, 'not_found', `Backup target "${idOrName}" not found`, { hint: `Targets: local${this.targets(projectId).map((t) => `, ${t.name}`).join('')}` })
    return r
  }

  /** The stored targets of the project: its own, and the organization targets it uses or has snapshots on (TES-925). */
  targets(projectId: string): TargetRecord[] {
    return [...this.store.targets(projectId), ...organizationBackups(this.app).targetsSeenBy(projectId, this.store.snapshotTargets(projectId))]
  }

  /** The target that holds a snapshot: the one named, else where the index has it (the server disk first). */
  holding(projectId: string, id: string, named?: unknown): string {
    if (named !== undefined && named !== null && named !== '') return this.targetRecord(projectId, named).id
    const reachable = new Set(['local', ...this.targets(projectId).map((t) => t.id)])
    return this.store.snapshots(projectId).filter((s) => s.id === id && reachable.has(s.targetId)).sort((a, b) => Number(b.targetId === 'local') - Number(a.targetId === 'local'))[0]?.targetId ?? 'local'
  }

  open(projectId: string, idOrName = 'local'): { rec: TargetRecord; target: BackupTarget } {
    const rec = this.targetRecord(projectId, idOrName)
    return { rec, target: this.part(rec, projectId) }
  }

  /** TES-925: a shared target shows a project its own part only. This is the one place that opens it for a project. */
  part(rec: TargetRecord, projectId: string): BackupTarget {
    const target = this.build(rec, projectId)
    return rec.organization ? new PrefixedTarget(target, `projects/${projectId}`) : target
  }

  /** The target itself (a connection test of an organization target; everything else goes through `open`). */
  build(rec: TargetRecord, projectId = rec.projectId): BackupTarget {
    return buildTarget(rec, { fetch: this.fetch, localRoot: this.localRoot(projectId), forbiddenRoots: this.forbiddenRoots(), allowPrivate: allowPrivateNetwork(this.app.config.publicUrl) })
  }

  // ------------------------------------------------------------------ create

  /** TES-430: every snapshot (and every failed one) is recorded in the backup history (backup_runs). */
  /**
   * TES-736: `by` is who made it (kept in the index); `activity` records the snapshot.create event here. By default the
   * snapshots an operation makes on its own (safety, deploy, migration) record it; routes that record it themselves pass false.
   */
  async create(projectId: string, opts: { target?: string; datasets?: string[]; label?: string; kind?: SnapshotKind; scheduleId?: string; capture?: Capture; actor?: string; by?: SnapshotBy; activity?: boolean } = {}): Promise<SnapshotRow & { uploadedAssets: number; reusedAssets: number }> {
    const kind = opts.kind ?? 'manual'
    // TES-925: a policy of the organization decides where snapshots made by hand (and before a code migration) go. The
    // server's own (safety, deploy) and the policy's are not asked; safety and migration snapshots may use the server disk.
    const policy = organizationBackups(this.app)
    if (kind === 'manual') opts = { ...opts, target: this.targetRecord(projectId, opts.target ?? policy.defaultTarget(projectId)).id }
    if (kind === 'manual' || (kind === 'migration' && opts.target && opts.target !== 'local')) policy.assertSnapshotTarget(projectId, this.targetRecord(projectId, opts.target))
    const startedAt = new Date().toISOString()
    const runs = new RunStore(this.app.admin.db)
    try { assertProjectBackupsAllowed(this.app, projectId, kind) } catch (e) { // TES-430: an instance admin may have turned them off
      try { runs.record({ kind: 'project', source: kind, actor: opts.actor ?? null, projectId, targetId: opts.target ?? 'local', status: 'skipped', startedAt, error: (e as SepareError).message, hint: (e as SepareError).hint ?? null }) } catch { /* history only */ }
      throw e
    }
    try {
      const r = await this.#create(projectId, opts)
      try {
        runs.record({ kind: 'project', source: kind, actor: opts.actor ?? null, projectId, targetId: r.targetId, snapshotId: r.id, status: 'ok', startedAt, bytes: r.summary.bytes, originalBytes: r.originalBytes, media: true,
          details: { label: r.label, scheduleId: r.scheduleId, compression: r.compression, uploadedAssets: r.uploadedAssets, reusedAssets: r.reusedAssets, encrypted: r.summary.encrypted } })
      } catch { /* the history must never fail a snapshot */ }
      // TES-736: every snapshot has its creation in the activity log, also those an operation makes on its own.
      if (opts.activity ?? (kind === 'safety' || kind === 'deploy' || kind === 'migration')) {
        const by = opts.by
        try {
          this.app.activity.record({ action: 'snapshot.create', projectId, target: { type: 'snapshot', id: r.id }, details: { target: r.targetId, kind, label: r.label },
            actor: by && by.kind !== 'system' ? { kind: by.kind === 'user' ? 'user' : 'token', id: by.id, label: by.label } : undefined })
        } catch { /* the log must never fail a snapshot */ }
      }
      const { originalBytes: _o, compression: _c, ...row } = r
      return row
    } catch (e) {
      const err = e as SepareError
      try { runs.record({ kind: 'project', source: kind, actor: opts.actor ?? null, projectId, targetId: opts.target ?? 'local', status: 'error', startedAt, error: err.message, hint: err.hint ?? null, details: { label: opts.label ?? '', scheduleId: opts.scheduleId ?? null } }) } catch { /* idem */ }
      throw e
    }
  }

  async #create(projectId: string, opts: { target?: string; datasets?: string[]; label?: string; kind?: SnapshotKind; scheduleId?: string; capture?: Capture; by?: SnapshotBy } = {}): Promise<SnapshotRow & { uploadedAssets: number; reusedAssets: number; originalBytes: number; compression: Compression | null }> {
    const { rec, target } = this.open(projectId, opts.target)
    const cap = opts.capture ?? captureProject(this.app, projectId, opts.datasets)
    // TES-538: the comments of the captured documents and of those in the Trash, read in the same tick as the capture.
    const discussions = new Map<string, SnapshotComment[]>()
    for (const d of cap.datasets) { const ds = this.app.admin.dataset(projectId, d.name); if (ds) discussions.set(d.name, comments(this.app).snapshotOf(ds, d.docs)) }
    // TES-585: the project's discussions (project-level: every snapshot of the project holds them).
    const threads = forum(this.app).snapshotOf(projectId)
    // TES-850: and who may open or change the restricted and locked documents, read in the same tick.
    const lists = new Map<string, SnapshotAccessList[]>()
    for (const d of cap.datasets) { const ds = this.app.admin.dataset(projectId, d.name); if (ds) lists.set(d.name, this.app.sharing.snapshotOf(ds)) }
    const id = newSnapshotId(new Date(cap.capturedAt))
    const kind = opts.kind ?? 'manual'
    const label = (opts.label ?? '').slice(0, 200)
    const counts = cap.datasets.map((d) => ({
      name: d.name, documents: d.docs.filter((x) => !isAssetDoc(x)).length, drafts: d.docs.filter((x) => isDraft(x._id)).length, assets: d.docs.filter(isAssetDoc).length,
    }))

    // Asset files: upload only what the target does not have yet (content-addressed → incremental).
    // feat/comment-attachments: and the files of the captured comments (blobs/comment-files/<file>).
    const commentFiles = [...[...discussions.values()].flatMap((l) => l.flatMap((c) => c.attachments ?? [])).map((a) => a.file), ...DiscussionService.snapshotFiles(threads)]
      .map((file) => ({ kind: 'private' as const, file, path: `comment-files/${file}` }))
    const files = uniqueAssets(assetFiles(cap.datasets.flatMap((d) => d.docs)), schemaAssetFiles(cap.schema.definition), commentFiles)
    let have = new Set<string>()
    if (target.listable) have = new Set((await target.list('blobs/')).map((i) => i.key))
    let uploaded = 0, reused = 0, bytes = 0, original = 0, data = 0
    const missing: string[] = []
    const assets: SnapshotManifest['assets'] = []
    const queue = [...files]
    const worker = async () => {
      while (queue.length) {
        const a = queue.shift()!
        const key = `blobs/${a.path}`
        const local = blobPath(this.app, projectId, a.path)
        if (!existsSync(local)) { missing.push(a.path); continue }
        const size = statSync(local).size
        assets.push({ path: a.path, key, size })
        if (have.has(key) || (!target.listable && await target.exists(key))) { reused++; continue }
        await target.put(key, { file: local, size }, { contentType: 'application/octet-stream' })
        uploaded++
        bytes += size
        original += size
      }
    }
    await Promise.all([worker(), worker(), worker(), worker()])
    assets.sort((a, b) => a.path.localeCompare(b.path))

    const datasets: SnapshotManifest['datasets'] = []
    // TES-430: the compression of the server backup settings; another Separe (deploy) always gets gzip, which every version reads.
    const compression = projectCompression(this.app, rec.kind === 'separe' || kind === 'deploy')
    // TES-570: every NDJSON object is written line by line through the compressor into a temporary file, then stored.
    const tmp = mkdtempSync(join(tmpdir(), 'separe-snapshot-'))
    const store = async (key: string, items: Iterable<unknown>, contentType: string) => {
      const file = join(tmp, 'object')
      const p = await packNdjson(items, compression, file)
      await target.put(key, { file, size: p.packed }, { contentType })
      rmSync(file, { force: true })
      bytes += p.packed
      data += p.packed
      original += p.bytes
      return p
    }
    let dsc: NonNullable<SnapshotManifest['discussions']> = { count: 0 }
    try {
      for (const d of cap.datasets) {
        const key = `snapshots/${id}/${d.name}.ndjson${compressionExt(compression)}`
        const nd = await store(key, d.docs, compression === 'gzip' ? 'application/gzip' : compression === 'zstd' ? 'application/zstd' : 'application/x-ndjson')
        const c = counts.find((x) => x.name === d.name)!
        // TES-538: the comments, compressed like the documents; only `count` when there are none.
        const list = discussions.get(d.name) ?? []
        let cm: NonNullable<SnapshotManifest['datasets'][number]['comments']> = { count: 0 }
        if (list.length) {
          const ckey = `snapshots/${id}/${d.name}.comments.ndjson${compressionExt(compression)}`
          const p = await store(ckey, list, 'application/octet-stream')
          const hmac = comments(this.app).sign(projectId, p.sha256)
          cm = { count: list.length, key: ckey, sha256: p.sha256, bytes: p.packed, ...(hmac ? { hmac } : {}) }
        }
        datasets.push({ name: d.name, visibility: d.visibility, documents: c.documents, drafts: c.drafts, assets: c.assets, key, sha256: nd.sha256, bytes: nd.packed, contentVersion: d.contentVersion,
          ...(compression !== 'gzip' ? { compression } : {}), originalBytes: nd.bytes, comments: cm, ...(d.folders ? { folders: d.folders } : {}), ...(d.redirects ? { redirects: d.redirects } : {}),
          ...(lists.get(d.name)?.length ? { access: lists.get(d.name) } : {}) })
      }
      // TES-585: the discussions file, compressed like the documents.
      if (threads.length) {
        const dkey = `snapshots/${id}/discussions.ndjson${compressionExt(compression)}`
        const p = await store(dkey, threads, 'application/octet-stream')
        const hmac = forum(this.app).sign(projectId, p.sha256)
        dsc = { count: threads.length, key: dkey, sha256: p.sha256, bytes: p.packed, ...(hmac ? { hmac } : {}), ...(compression !== 'gzip' ? { compression } : {}) }
      }
    } finally { rmSync(tmp, { recursive: true, force: true }) }
    const manifest: SnapshotManifest = {
      format: SNAPSHOT_FORMAT, version: 1, id, projectId, projectName: cap.projectName, createdAt: cap.capturedAt, kind, label,
      ...(opts.scheduleId ? { scheduleId: opts.scheduleId } : {}),
      schema: cap.schema, settings: stripSecrets(cap.settings), roles: cap.roles, datasets, assets, missingAssets: missing.sort(), encrypted: rec.encrypt, discussions: dsc,
    }
    await target.put(manifestKey(id), Buffer.from(JSON.stringify(manifest, null, 1)), { contentType: 'application/json' })
    // TES-736: what it added (bytes) next to the full size of what it restores (totalBytes), and who made it.
    const summary: SnapshotSummary = { datasets: counts, schemaVersion: cap.schema.version, assets: assets.length, bytes, totalBytes: data + assets.reduce((n, a) => n + a.size, 0),
      uploadedAssets: uploaded, reusedAssets: reused, ...(opts.by ? { by: opts.by } : {}), encrypted: rec.encrypt, ...(missing.length ? { missingAssets: missing.length } : {}) }
    const row: SnapshotRow = { id, projectId, targetId: rec.id, kind, label, scheduleId: opts.scheduleId ?? null, createdAt: cap.capturedAt, summary }
    this.store.upsertSnapshot(row)
    if (kind === 'safety') await this.#trimSafety(projectId, rec.id)
    return { ...row, uploadedAssets: uploaded, reusedAssets: reused, originalBytes: original, compression }
  }

  async #trimSafety(projectId: string, targetId: string) {
    const safety = this.store.snapshots(projectId, targetId).filter((s) => s.kind === 'safety')
    for (const s of safety.slice(SAFETY_KEEP)) await this.#delete(projectId, s.id, targetId).catch(() => {})
  }

  // ------------------------------------------------------------------ read

  async list(projectId: string, opts: { target?: string; rescan?: boolean } = {}): Promise<SnapshotRow[]> {
    if (opts.rescan) await this.rescan(projectId, opts.target ?? 'local')
    if (opts.target) return this.store.snapshots(projectId, this.targetRecord(projectId, opts.target).id)
    // TES-925: snapshots on a target of an organization the project left are out of its reach.
    const reachable = new Set(['local', ...this.targets(projectId).map((t) => t.id)])
    return this.store.snapshots(projectId).filter((s) => reachable.has(s.targetId))
  }

  /** Rebuilds the index for one target from what is actually stored there (disaster recovery on a fresh server). */
  async rescan(projectId: string, targetName: string): Promise<{ added: number; removed: number }> {
    const { rec, target } = this.open(projectId, targetName)
    let added = 0, removed = 0
    const known = new Map(this.store.snapshots(projectId, rec.id).map((s) => [s.id, s]))
    const found = new Set<string>()
    if (!target.listable) return { added: 0, removed: 0 }
    for (const item of await target.list('snapshots/')) {
      const m = /^snapshots\/([^/]+)\/manifest\.json$/.exec(item.key)
      if (!m || !isSnapshotId(m[1])) continue
      found.add(m[1])
      if (known.has(m[1])) continue
      const man = await this.manifest(projectId, m[1], rec.id).catch(() => null)
      if (!man) continue
      this.store.upsertSnapshot(rowFromManifest(man, rec.id, projectId))
      added++
    }
    for (const id of known.keys()) if (!found.has(id)) { this.store.deleteSnapshot(projectId, rec.id, id); removed++ }
    return { added, removed }
  }

  async manifest(projectId: string, id: string, targetName = 'local'): Promise<SnapshotManifest> {
    if (!isSnapshotId(id)) throw notFound(`Snapshot ${id}`)
    return this.readManifest(this.open(projectId, targetName).target, id)
  }

  /** The manifest of a snapshot on an opened target. It says what is stored there, never whose it is. */
  async readManifest(target: BackupTarget, id: string): Promise<SnapshotManifest> {
    if (!isSnapshotId(id)) throw notFound(`Snapshot ${id}`)
    const raw = await target.get(manifestKey(id))
    if (!raw) throw notFound(`Snapshot ${id}`)
    const m = JSON.parse(Buffer.from(raw).toString('utf8')) as SnapshotManifest
    if (m.format !== SNAPSHOT_FORMAT) throw new SepareError(422, 'invalid_snapshot', `snapshots/${id}/manifest.json is not a Separe snapshot`)
    if (m.version > 1) throw new SepareError(422, 'invalid_snapshot', `Snapshot format ${m.version} is newer than this server supports`)
    return m
  }

  /**
   * TES-570: reads one NDJSON object of a snapshot line by line: a local copy of it (a target streams it to disk),
   * decompressed as it is read, bounded by SEPARE_MAX_EXPANDED_MB (TES-216: gzip bombs on a target) and checked
   * against the manifest's SHA-256. A line that `onLine` refuses is reported after the checksum (a corrupt file is
   * invalid_snapshot, as when it was read whole). `unreadable`: the error for a file the codec cannot read (default:
   * the codec's own). `copy` also writes the decompressed bytes to that file (a snapshot download).
   */
  async #eachLine(target: BackupTarget, m: SnapshotManifest, o: { key: string; compression?: Compression; sha256: string | undefined; copy?: string; unreadable?: () => Error }, onLine: (text: string, line: number) => void): Promise<void> {
    const tmp = mkdtempSync(join(tmpdir(), 'separe-snapread-'))
    try {
      const file = join(tmp, 'object')
      if (!(await target.getFile(o.key, file))) throw new SepareError(422, 'invalid_snapshot', `Snapshot ${m.id} is missing ${o.key}`)
      const max = maxExpandedBytes()
      const hash = createHash('sha256')
      const out = o.copy ? createWriteStream(o.copy) : null
      const sink = out ? writableSink(out) : null
      let total = 0
      let refused: unknown = null
      const input = createReadStream(file)
      const z = decompressor(o.compression ?? 'gzip')
      const bytes = z ? input.pipe(z) : input
      if (z) input.on('error', (e) => z.destroy(e))
      const counted = async function* () {
        for await (const c of bytes as AsyncIterable<Buffer>) {
          total += c.length
          if (total > max) { input.destroy(); z?.destroy(); throw new SepareError(413, 'too_large', `${o.key} expands beyond SEPARE_MAX_EXPANDED_MB`) }
          hash.update(c)
          if (sink) await sink.write(c)
          yield c
        }
      }
      try {
        await eachNdjsonLine(counted(), (text, line) => { if (refused) return; try { onLine(text, line) } catch (e) { refused = e } })
        if (sink) await sink.end()
      } catch (e) {
        out?.destroy()
        if (e instanceof SepareError || !o.unreadable) throw e
        throw o.unreadable()
      }
      if (hash.digest('hex') !== o.sha256) throw new SepareError(422, 'invalid_snapshot', `Checksum mismatch for ${o.key} (corrupt snapshot)`)
      if (refused) throw refused
    } finally { rmSync(tmp, { recursive: true, force: true }) }
  }

  #dataset(m: SnapshotManifest, name: string) {
    const d = m.datasets.find((x) => x.name === name)
    if (!d) throw new SepareError(404, 'not_found', `Dataset "${name}" is not in snapshot ${m.id}`, { hint: `Datasets: ${m.datasets.map((x) => x.name).join(', ')}` })
    return d
  }

  /** The documents of a snapshot's dataset, read line by line (TES-570). */
  async datasetDocs(target: BackupTarget, m: SnapshotManifest, name: string): Promise<Doc[]> {
    const d = this.#dataset(m, name)
    const out: Doc[] = []
    await this.#eachLine(target, m, { key: d.key, compression: d.compression, sha256: d.sha256 }, (text, line) => { const doc = parseDocLine(text, line, d.key); if (doc) out.push(doc) })
    return out
  }

  /** Every line of an NDJSON object of comments or discussions as a record; a line that is not JSON makes it invalid_snapshot. */
  async #records(target: BackupTarget, m: SnapshotManifest, key: string, compression: Compression | undefined, sha256: string | undefined): Promise<unknown[]> {
    const out: unknown[] = []
    await this.#eachLine(target, m, { key, compression, sha256, unreadable: () => new SepareError(422, 'invalid_snapshot', `${key} cannot be read (${compression ?? 'gzip'})`) }, (text) => { // never the codec's own error
      if (!text.trim()) return
      try { out.push(JSON.parse(text)) } catch { throw new SepareError(422, 'invalid_snapshot', `${key} is not NDJSON`) }
    })
    return out
  }

  /**
   * TES-538: the comments of a snapshot's dataset, checked against the manifest. null when the snapshot does not hold
   * comments (older snapshots): a restore then leaves the dataset's comments as they are.
   */
  async datasetComments(target: BackupTarget, m: SnapshotManifest, name: string): Promise<unknown[] | null> {
    const d = m.datasets.find((x) => x.name === name)
    if (!d?.comments) return null
    if (!d.comments.key) return []
    return this.#records(target, m, d.comments.key, d.compression, d.comments.sha256)
  }

  /** TES-585: the discussions of a snapshot, checked against the manifest; null when it holds none (older snapshots). */
  async snapshotDiscussions(target: BackupTarget, m: SnapshotManifest): Promise<unknown[] | null> {
    const d = m.discussions
    if (!d) return null
    if (!d.key) return []
    return this.#records(target, m, d.key, d.compression, d.sha256)
  }

  /**
   * Inspect: manifest summary without the full schema definition. TES-736: with the target's id, the compression and
   * the sizes (snapshotSizes). An index row without the full size learns it here (rows made before it was recorded).
   */
  async inspect(projectId: string, id: string, targetName = 'local') {
    const { rec } = this.open(projectId, targetName)
    const m = await this.manifest(projectId, id, rec.id)
    const row = this.store.snapshot(projectId, id, rec.id)
    const sizes = snapshotSizes(m, row?.summary)
    if (row && row.summary.totalBytes === undefined) { try { this.store.upsertSnapshot({ ...row, summary: { ...row.summary, totalBytes: sizes.total } }) } catch { /* the index only */ } }
    const { schema, ...rest } = m
    return { ...rest, schema: { version: schema.version, types: schema.definition.types.map((t) => t.name) }, target: rec.name, targetId: rec.id, compression: m.datasets[0]?.compression ?? 'gzip', sizes }
  }

  // ------------------------------------------------------------------ diff

  async #docsOf(projectId: string, id: string, targetName: string, datasets?: string[]): Promise<{ schema: SchemaDefinition; datasets: Map<string, Doc[]> }> {
    const { rec, target } = this.open(projectId, targetName)
    const m = await this.manifest(projectId, id, rec.id)
    const out = new Map<string, Doc[]>()
    for (const d of m.datasets) if (!datasets?.length || datasets.includes(d.name)) out.set(d.name, await this.datasetDocs(target, m, d.name))
    return { schema: m.schema.definition, datasets: out }
  }

  /** Changes from snapshot `id` to `against` ("live" or another snapshot id). */
  async diff(projectId: string, id: string, opts: { target?: string; against?: string; againstTarget?: string; datasets?: string[]; limit?: number } = {}) {
    const from = await this.#docsOf(projectId, id, opts.target ?? 'local', opts.datasets)
    let to: { schema: SchemaDefinition; datasets: Map<string, Doc[]> }
    if (!opts.against || opts.against === 'live') {
      const cap = captureProject(this.app, projectId, [...from.datasets.keys()].filter((n) => this.app.admin.dataset(projectId, n)))
      to = { schema: cap.schema.definition, datasets: new Map(cap.datasets.map((d) => [d.name, d.docs])) }
    } else to = await this.#docsOf(projectId, opts.against, opts.againstTarget ?? opts.target ?? 'local', opts.datasets)
    const names = [...new Set([...from.datasets.keys(), ...to.datasets.keys()])].sort()
    const schemaChanges = diffSchemas(from.schema, to.schema)
    return {
      from: id, to: opts.against ?? 'live',
      schema: { changes: schemaChanges.length, breaking: schemaChanges.some((c) => c.breaking), list: schemaChanges.slice(0, 100) },
      datasets: names.map((name) => ({ name, ...diffDocs(from.datasets.get(name) ?? [], to.datasets.get(name) ?? [], opts.limit ?? 500) })),
    }
  }

  // ------------------------------------------------------------------ restore

  async restore(projectId: string, id: string, opts: RestoreOptions): Promise<RestoreResult> {
    return this.lock(projectId, () => this.#restore(projectId, id, opts))
  }

  async #restore(projectId: string, id: string, opts: RestoreOptions): Promise<RestoreResult> {
    const { rec, target } = opts.source ? { rec: null, target: opts.source.target } : this.open(projectId, opts.target)
    const snap = opts.source ? { schema: opts.source.manifest.schema.definition, datasets: opts.source.docs } : await this.#docsOf(projectId, id, rec!.id, opts.datasets)
    if (opts.datasets?.length) for (const n of opts.datasets) if (!snap.datasets.has(n)) throw new SepareError(404, 'not_found', `Dataset "${n}" is not in snapshot ${id}`)
    const manifest = opts.source?.manifest ?? await this.manifest(projectId, id, rec!.id)
    // The project the snapshot is of, by this server's records: a signature is checked for it.
    const sourceId = opts.source?.projectId ?? projectId
    const map = (n: string) => opts.mapDatasets?.[n] ?? n
    const idSet = opts.ids?.length ? new Set(opts.ids.flatMap((x) => { const b = x.replace(/^drafts\./, ''); return [b, `drafts.${b}`] })) : null
    // TES-538: the snapshot's comments per dataset (null: the snapshot holds none, the comments stay as they are). A
    // file that cannot be read leaves that dataset's comments as they are, with a warning; it never stops the restore.
    const discussions = new Map<string, { records: unknown[]; trusted: boolean } | null>()
    const commentWarnings: string[] = []
    for (const name of snap.datasets.keys()) {
      const entry = manifest.datasets.find((x) => x.name === name)?.comments
      try {
        const records = await this.datasetComments(target, manifest, name)
        discussions.set(name, records && { records, trusted: manifest.projectId === sourceId && comments(this.app).signedHere(sourceId, entry?.sha256, entry?.hmac) })
      } catch (e) {
        discussions.set(name, null)
        commentWarnings.push(`The comments of ${name} in snapshot ${id} could not be read (${e instanceof SepareError ? e.message : 'unreadable file'}); that dataset's comments were left as they are`)
      }
    }
    // TES-585: the snapshot's discussions, for a restore of whole datasets (merged afterwards; never for selected documents).
    let threads: { records: unknown[]; trusted: boolean } | null = null
    if (!idSet && opts.discussions !== false && manifest.discussions?.key) {
      try {
        const records = await this.snapshotDiscussions(target, manifest)
        threads = records && { records, trusted: manifest.projectId === sourceId && forum(this.app).signedHere(sourceId, manifest.discussions.sha256, manifest.discussions.hmac) }
      } catch (e) {
        commentWarnings.push(`The discussions in snapshot ${id} could not be read (${e instanceof SepareError ? e.message : 'unreadable file'}); the project's discussions were left as they are`)
      }
    }
    const only = idSet ? new Set([...idSet].filter((x) => !isDraft(x))) : undefined
    const restoreSchema = opts.schema ?? !idSet
    // TES-750: the snapshot's redirects of a dataset, for a restore of whole datasets (null: leave them as they are).
    const redirectsOf = (name: string): unknown[] | null => {
      if (idSet || opts.redirects === false) return null
      const rows = manifest.datasets.find((x) => x.name === name)?.redirects
      return Array.isArray(rows) ? rows : null
    }
    const result: RestoreResult = { snapshotId: id, dryRun: !!opts.dryRun, schema: 'skipped', settings: false, datasets: [], assetsDownloaded: 0 }
    // TES-850: the snapshot's lists of a dataset (null: an older snapshot, or none); the same dataset when the snapshot is
    // of this project and goes back to the dataset it was taken of.
    const accessOf = (name: string): SnapshotAccessList[] | null => {
      const l = manifest.datasets.find((x) => x.name === name)?.access
      return Array.isArray(l) && l.length ? l : null
    }
    const sameAs = (p: { name: string; liveName: string }) => manifest.projectId === projectId && p.name === p.liveName

    // Target document sets per dataset (built again once the datasets are frozen, so no write in between is lost).
    const buildPlans = () => {
    const plans: { name: string; liveName: string; next: Doc[]; current: Doc[]; visibility: 'public' | 'private' }[] = []
    for (const [name, docs] of snap.datasets) {
      const liveName = map(name)
      const ds = this.app.admin.dataset(projectId, liveName)
      const current = ds ? [...this.app.store.load(ds).values()] : []
      let next: Doc[]
      if (idSet) {
        const keep = current.filter((d) => !idSet.has(d._id))
        next = [...keep, ...docs.filter((d) => idSet.has(d._id) || (isAssetDoc(d) && referencedBy(docs.filter((x) => idSet.has(x._id)), d._id)))]
        // Asset docs pulled in for selected documents must not duplicate existing ones.
        const seen = new Set<string>(); next = next.filter((d) => (seen.has(d._id) ? false : (seen.add(d._id), true)))
      } else next = docs
      plans.push({ name, liveName, next, current, visibility: manifest.datasets.find((x) => x.name === name)?.visibility ?? ds?.visibility ?? 'private' })
    }
    return plans
    }
    let plans = buildPlans()
    // TES-536: a frozen dataset refuses the restore (dry runs say so too); the restore freezes the ones it replaces.
    for (const p of plans) if (this.app.admin.dataset(projectId, p.liveName)) assertDatasetWritable(this.app.admin, projectId, p.liveName)

    const liveSchema = this.app.schemas.get(projectId).def
    snap.schema = rewriteSchemaAssets(this.app, projectId, snap.schema) // preview-image paths of another project
    const schemaChanges = restoreSchema ? diffSchemas(liveSchema, snap.schema) : []
    result.schemaChanges = schemaChanges.length
    // WS-S (TES-240): settings are validated like PATCH /v1/projects/:pid before anything is written (dry runs too).
    const warnings: string[] = [...commentWarnings]
    const settings = opts.settings && isObj(manifest.settings) ? prepareIncomingSettings(this.app.project(projectId).settings as unknown as Obj, manifest.settings, warnings) : undefined
    if (warnings.length) result.warnings = warnings
    checkStorageAfterReplace(this.app, projectId, new Map(plans.map((p) => [p.liveName, p.next]))) // WS-O3 (O3-08): the organization's storage quota
    if (opts.dryRun) {
      result.schema = restoreSchema ? (schemaChanges.length ? 'restored' : 'unchanged') : 'skipped'
      // TES-850: the lists are judged against the schema the restore leaves (which documents are private).
      let compiled: SchemaIndex | undefined
      const nextSchema = () => {
        if (!restoreSchema || !schemaChanges.length) return undefined
        try { return (compiled ??= new SchemaIndex(snap.schema, 0)) } catch { return undefined }
      }
      result.settings = !!opts.settings
      for (const p of plans) {
        const diff = diffDocs(p.current, p.next)
        const c = discussions.get(p.name)
        const cm = c ? comments(this.app).restoreSnapshot(projectId, this.app.admin.dataset(projectId, p.liveName) ?? null, p.next, c.records, { before: p.current, only, trusted: c.trusted, dryRun: true }) : undefined
        const rd = redirectsOf(p.name)
        const live = this.app.admin.dataset(projectId, p.liveName)
        const rr = rd ? (live ? this.app.redirects.restoreSnapshot(projectId, live.id, rd, { dryRun: true }) : { restored: rd.length, removed: 0, unchanged: 0 }) : undefined
        const ac = accessOf(p.name)
        const ar = ac ? this.app.sharing.restoreLists(projectId, live ?? null, ac, { docs: p.next, only, same: sameAs(p), dryRun: true, schema: nextSchema() }) : undefined
        result.datasets.push({ dataset: p.liveName, upserted: diff.added + diff.changed, deleted: diff.removed, unchanged: diff.unchanged, diff, ...(cm ? { comments: cm } : {}), ...(rr ? { redirects: rr } : {}), ...(ar ? { access: ar } : {}) })
      }
      if (threads) result.discussions = forum(this.app).restoreSnapshot(projectId, threads.records, { trusted: threads.trusted, dryRun: true })
      return result
    }

    return withFreeze(this.app.admin, projectId, plans.map((p) => p.liveName), { reason: 'restore', label: opts.freezeLabel ?? `restore of ${id}`, by: opts.by }, async () => {
    plans = buildPlans()
    // Safety snapshot of everything we are about to touch (always, before the first write).
    const affected = plans.map((p) => p.liveName).filter((n) => this.app.admin.dataset(projectId, n))
    if (!opts.source) result.safetySnapshot = (await this.create(projectId, { target: 'local', datasets: affected.length ? affected : undefined, kind: 'safety', label: `before restore of ${id}`, by: opts.by })).id

    // Asset files the restored documents need.
    for (const a of uniqueAssets(assetFiles(plans.flatMap((p) => p.next)), restoreSchema ? schemaAssetFiles(snap.schema) : [])) {
      const dest = blobPath(this.app, projectId, a.path)
      if (existsSync(dest)) continue
      let ok = await target.getFile(`blobs/${a.path}`, dest)
      // WS-S (TES-216): blobs are content-addressed; a target must not plant other bytes under a hash name.
      const want = /^([a-f0-9]{40})/.exec(a.path.split('/').pop() ?? '')?.[1]
      if (ok && want && existsSync(dest) && createHash('sha1').update(readFileSync(dest)).digest('hex') !== want) {
        rmSync(dest, { force: true })
        ok = false
        console.warn(`[separe] restore: ${a.path} does not match its hash; skipped`)
      }
      if (ok) { await commitBlob(this.app, projectId, a.path); result.assetsDownloaded++ } // P: S3
      else if (opts.source) result.assetsMissing = (result.assetsMissing ?? 0) + 1
    }
    // feat/comment-attachments: the files of the comments it restores, checked against their hash like asset files.
    const commentFiles = new Set<string>()
    for (const file of [...CommentService.snapshotFiles([...discussions.values()].flatMap((c) => c?.records ?? [])), ...DiscussionService.snapshotFiles(threads?.records ?? [])]) {
      const path = `comment-files/${file}`
      const dest = blobPath(this.app, projectId, path)
      if (existsSync(dest)) { commentFiles.add(file); continue }
      let ok = await target.getFile(`blobs/${path}`, dest).catch(() => false)
      if (ok && existsSync(dest) && createHash('sha1').update(readFileSync(dest)).digest('hex') !== file.slice(0, 40)) { rmSync(dest, { force: true }); ok = false }
      if (ok) { await commitBlob(this.app, projectId, path); commentFiles.add(file) }
    }

    if (restoreSchema && schemaChanges.length) {
      this.app.schemas.save(projectId, snap.schema, { author: opts.author, force: true, via: 'system' })
      result.schema = 'restored'
    } else if (restoreSchema) result.schema = 'unchanged'
    if (settings) {
      this.app.admin.updateProject(projectId, { settings: settings as never })
      result.settings = true
    }
    for (const p of plans) {
      const ds = ensureDataset(this.app, projectId, p.liveName, p.visibility)
      // TES-546: the snapshot's folders: a full restore brings the tree back as it was, selected documents add the
      // folders their files use. Older snapshots (no `folders`) leave the folders alone.
      const folders = manifest?.datasets.find((x) => x.name === p.name)?.folders
      if (Array.isArray(folders)) {
        if (idSet) mergeDatasetFolders(this.app, ds.id, foldersUsedBy(portableFolders(folders), p.next.filter((d) => isAssetDoc(d))), opts.author)
        else replaceDatasetFolders(this.app, ds.id, portableFolders(folders), opts.author)
      }
      // TES-850: the lists of the documents it brings back, before they are written (never a moment they are open).
      const ac = accessOf(p.name)
      const ar = ac ? this.app.sharing.restoreLists(projectId, ds, ac, { docs: p.next, only, same: sameAs(p) }) : undefined
      const r: RestoreResult['datasets'][number] = replaceDataset(this.app, this.app.project(projectId), ds, p.next, { author: opts.author, kind: 'restore', notify: opts.notify, label: `restore ${id}`, ...(idSet ? { selected: true } : {}) })
      if (ar) r.access = ar
      // TES-538: then the comments of the restored documents, from the snapshot (comments of other documents stay).
      const c = discussions.get(p.name)
      if (c) r.comments = comments(this.app).restoreSnapshot(projectId, ds, p.next, c.records, { before: p.current, only, trusted: c.trusted, files: commentFiles })
      // TES-750: and the dataset's redirects as the snapshot holds them (a safety snapshot undoes a promotion's merge).
      const rd = redirectsOf(p.name)
      if (rd) {
        r.redirects = this.app.redirects.restoreSnapshot(projectId, ds.id, rd)
        if (r.redirects.restored || r.redirects.removed) announceChange(this.app, this.app.project(projectId), 'redirects', [ds])
      }
      result.datasets.push(r)
    }
    // TES-585: the discussions that are gone come back (merged; the files the restore has).
    if (threads) result.discussions = forum(this.app).restoreSnapshot(projectId, threads.records, { trusted: threads.trusted, files: commentFiles, copy: !!opts.source })
    // WS-S (TES-240): roles are validated like POST /v1/projects/:pid/roles, after the datasets they may name exist.
    if (settings && manifest) {
      const roles = applyRoles(this.app, projectId, manifest.roles)
      if (roles.warnings.length) result.warnings = [...(result.warnings ?? []), ...roles.warnings]
    }
    if (!opts.source) revalidate(this.app, projectId)
    return result
    })
  }

  // ------------------------------------------------------------------ delete, prune, retention, copy

  /** `organizationAdmin` (TES-925): the caller may remove what the organization's policy keeps. */
  async delete(projectId: string, id: string, targetName = 'local', opts: { organizationAdmin?: boolean } = {}): Promise<void> {
    const rec = this.targetRecord(projectId, targetName)
    organizationBackups(this.app).assertRemovable(projectId, rec, this.store.snapshot(projectId, id, rec.id), !!opts.organizationAdmin)
    await this.#delete(projectId, id, rec.id)
  }

  async #delete(projectId: string, id: string, targetName: string): Promise<void> {
    const { rec, target } = this.open(projectId, targetName)
    await this.removeFiles(target, id)
    this.store.deleteSnapshot(projectId, rec.id, id)
    try { new RunStore(this.app.admin.db).markSnapshotDeleted(projectId, rec.id, id) } catch { /* history only */ }
  }

  /**
   * Deletes the files of one snapshot on an opened target: what is listed under snapshots/<id>/, never a path its
   * manifest names. The manifest goes first, so a half deleted snapshot is none. A file that cannot be deleted throws,
   * and the delete can run again. Returns how many files there were.
   */
  async removeFiles(target: BackupTarget, id: string): Promise<number> {
    if (!isSnapshotId(id)) throw notFound(`Snapshot ${id}`)
    const keys = (await target.list(`snapshots/${id}/`)).map((i) => i.key).filter((k) => k.startsWith(`snapshots/${id}/`))
    for (const k of keys.sort((a, b) => Number(b === manifestKey(id)) - Number(a === manifestKey(id)))) await target.delete(k)
    return keys.length
  }

  /** Deletes blobs no remaining snapshot on the target references. */
  async prune(projectId: string, targetName = 'local'): Promise<{ deletedBlobs: number; keptBlobs: number; skipped?: string }> {
    return this.pruneTarget(this.open(projectId, targetName).target)
  }
  async pruneTarget(target: BackupTarget): Promise<{ deletedBlobs: number; keptBlobs: number; skipped?: string }> {
    if (!target.listable) return { deletedBlobs: 0, keptBlobs: 0, skipped: 'target cannot list objects' }
    const keys = await target.list('')
    const used = new Set<string>()
    for (const k of keys) {
      const m = /^snapshots\/([^/]+)\/manifest\.json$/.exec(k.key)
      if (!m) continue
      const man = await this.readManifest(target, m[1]).catch(() => null)
      if (!man) return { deletedBlobs: 0, keptBlobs: 0, skipped: `could not read manifest of ${m[1]}; not pruning` }
      for (const a of man.assets) used.add(a.key)
    }
    let deleted = 0, kept = 0
    for (const k of keys) {
      if (!k.key.startsWith('blobs/')) continue
      if (used.has(k.key)) { kept++; continue }
      await target.delete(k.key)
      deleted++
    }
    return { deletedBlobs: deleted, keptBlobs: kept }
  }

  /** Applies a retention policy to the snapshots one schedule created on one target. */
  async enforceRetention(projectId: string, targetName: string, retention: Retention, scheduleId?: string): Promise<{ deleted: string[]; pruned?: { deletedBlobs: number } }> {
    const rec = this.targetRecord(projectId, targetName)
    const candidates = this.store.snapshots(projectId, rec.id).filter((s) => (scheduleId ? s.scheduleId === scheduleId : s.kind === 'scheduled'))
    const { remove } = applyRetention(candidates, retention)
    for (const s of remove) await this.#delete(projectId, s.id, rec.id)
    if (!remove.length) return { deleted: [] }
    const pruned = await this.prune(projectId, rec.id)
    return { deleted: remove.map((s) => s.id), pruned }
  }

  /** Copies a snapshot to another target (only missing blobs are transferred). */
  async copy(projectId: string, id: string, fromName: string, toName: string): Promise<SnapshotRow> {
    const from = this.open(projectId, fromName)
    const to = this.open(projectId, toName)
    // TES-925: a copy is one more place that keeps the project's data; the server disk and another server stay allowed.
    if (to.rec.id !== 'local' && to.rec.kind !== 'separe') organizationBackups(this.app).assertSnapshotTarget(projectId, to.rec)
    const m = await this.manifest(projectId, id, from.rec.id)
    const have = to.target.listable ? new Set((await to.target.list('blobs/')).map((i) => i.key)) : new Set<string>()
    const tmp = mkdtempSync(join(tmpdir(), 'separe-copy-'))
    let added = 0 // TES-736: what the copy added to the other target (its data and the files that target did not have)
    try {
      for (const a of m.assets) {
        if (have.has(a.key) || (!to.target.listable && await to.target.exists(a.key))) continue
        const f = join(tmp, 'blob')
        const local = blobPath(this.app, projectId, a.path)
        const src = existsSync(local) ? local : (await from.target.getFile(a.key, f)) ? f : null
        if (!src) throw new SepareError(422, 'invalid_snapshot', `Snapshot ${id} references ${a.key}, which is missing on ${from.rec.name}`)
        await to.target.put(a.key, { file: src })
        added += a.size
      }
      // TES-570: through a local file, never the whole object in memory.
      const move = async (key: string, contentType: string) => {
        const f = join(tmp, 'object')
        if (!(await from.target.getFile(key, f))) throw new SepareError(422, 'invalid_snapshot', `Snapshot ${id} is missing ${key}`)
        added += statSync(f).size
        await to.target.put(key, { file: f }, { contentType })
        rmSync(f, { force: true })
      }
      for (const d of m.datasets) {
        for (const key of [d.key, ...(d.comments?.key ? [d.comments.key] : [])]) await move(key, 'application/gzip') // TES-538: the comments travel with the documents
      }
      if (m.discussions?.key) await move(m.discussions.key, 'application/octet-stream') // TES-585: the discussions travel with the snapshot
      const man = { ...m, encrypted: to.rec.encrypt }
      await to.target.put(manifestKey(id), Buffer.from(JSON.stringify(man, null, 1)), { contentType: 'application/json' })
    } finally { rmSync(tmp, { recursive: true, force: true }) }
    const base = rowFromManifest(m, to.rec.id, projectId, { added })
    const by = this.store.snapshot(projectId, id, from.rec.id)?.summary.by // TES-736: the copy keeps who made the snapshot
    const row = { ...base, summary: { ...base.summary, encrypted: to.rec.encrypt, ...(by ? { by } : {}) } }
    this.store.upsertSnapshot(row)
    return row
  }

  /**
   * An ExportSource for downloading a snapshot as a regular .tar.gz export (assets fetched to a temp dir). TES-570: each
   * dataset's NDJSON is unpacked to a temporary file line by line and copied into the archive from there, so a download
   * never holds a dataset in memory. `omit`: documents the download leaves out (TES-586: other people's personal notes),
   * with the private files only they use; `removed` counts the documents it left out.
   */
  async exportSource(projectId: string, id: string, targetName = 'local', opts: { omit?: (d: Doc) => boolean } = {}): Promise<{ source: ExportSource; removed: number; cleanup(): void }> {
    const { rec, target } = this.open(projectId, targetName)
    const m = await this.manifest(projectId, id, rec.id)
    const tmp = mkdtempSync(join(tmpdir(), 'separe-snapdl-'))
    try {
      const datasets: ExportDataset[] = []
      let removed = 0
      for (const [i, d] of m.datasets.entries()) {
        const path = join(tmp, `dataset-${i}.ndjson`)
        const u = await this.#unpack(target, m, d, path, opts.omit)
        removed += u.removed
        datasets.push({ name: d.name, visibility: d.visibility, folders: portableFolders(d.folders), file: { path: u.path, documents: u.documents, drafts: u.drafts, assets: u.assets } })
      }
      const files = new Map<string, string>()
      for (const a of m.assets) {
        const local = blobPath(this.app, projectId, a.path)
        if (existsSync(local)) { files.set(a.path, local); continue }
        const f = join(tmp, 'blobs', a.path)
        mkdirSync(dirname(f), { recursive: true })
        if (await target.getFile(a.key, f)) files.set(a.path, f)
      }
      return {
        source: { kind: 'project', snapshotId: id, capture: { projectId: m.projectId, projectName: m.projectName, capturedAt: m.createdAt, schema: m.schema, settings: m.settings, roles: m.roles ?? [], datasets }, assetFile: (p) => files.get(p) ?? null },
        removed,
        cleanup: () => rmSync(tmp, { recursive: true, force: true }),
      }
    } catch (e) {
      rmSync(tmp, { recursive: true, force: true })
      throw e
    }
  }

  /**
   * A snapshot dataset's NDJSON into a local file (checked against its SHA-256), with its counts and asset files. With
   * `omit`, a second pass copies the file without those documents and without the private asset documents only they
   * reference (TES-586); the rest of the documents are never held, only ids and line numbers.
   */
  async #unpack(target: BackupTarget, m: SnapshotManifest, d: SnapshotManifest['datasets'][number], path: string, omit?: (d: Doc) => boolean) {
    const PRIVATE_REF = /"_ref":"(private-[^"]+)"/g
    let documents = 0, drafts = 0
    const assetDocs: Doc[] = [] // asset documents are few next to the documents
    const omitted = new Map<number, Doc>() // line → a document the download leaves out
    const privateDocs = new Map<string, { line: number; doc: Doc }>() // private asset documents by id
    const refsOf = new Map<number, string[]>() // line → the private assets a document references
    await this.#eachLine(target, m, { key: d.key, compression: d.compression, sha256: d.sha256, copy: path }, (text, line) => {
      const doc = parseDocLine(text, line, d.key)
      if (!doc) return
      if (isAssetDoc(doc)) assetDocs.push(doc)
      else documents++
      if (isDraft(doc._id)) drafts++
      if (!omit) return
      if (omit(doc)) omitted.set(line, doc)
      if (doc._id.startsWith('private-')) privateDocs.set(doc._id, { line, doc })
      if (text.includes('"_ref":"private-')) refsOf.set(line, [...text.matchAll(PRIVATE_REF)].map((x) => x[1]))
    })
    if (!omitted.size) return { path, documents, drafts, assets: assetFiles(assetDocs), removed: 0 }
    // Their private files go too, unless something that stays uses them.
    const refs = new Set([...omitted.keys()].flatMap((l) => refsOf.get(l) ?? []))
    const goneFile = new Set([...refs].map((r) => privateDocs.get(r)?.line).filter((l) => l !== undefined))
    const used = new Set<string>()
    for (const [line, list] of refsOf) if (!omitted.has(line) && !goneFile.has(line)) for (const r of list) used.add(r)
    const drop = new Map<number, Doc>(omitted)
    for (const r of refs) { const p = privateDocs.get(r); if (p && !used.has(r)) drop.set(p.line, p.doc) }
    for (const doc of drop.values()) {
      if (isAssetDoc(doc)) assetDocs.splice(assetDocs.indexOf(doc), 1)
      else documents--
      if (isDraft(doc._id)) drafts--
    }
    const kept = `${path}.kept`
    const keep = async function* () {
      let n = 0
      for await (const batch of ndjsonLineBatches(createReadStream(path))) {
        const lines = batch.filter(() => !drop.has(++n))
        if (lines.length) yield Buffer.from(lines.join('\n') + '\n', 'utf8')
      }
    }
    await pipeline(Readable.from(keep()), createWriteStream(kept))
    rmSync(path, { force: true })
    return { path: kept, documents, drafts, assets: assetFiles(assetDocs), removed: omitted.size }
  }
}

/**
 * TES-570: the NDJSON of `items` (written line by line, ndjsonChunks) through the compressor into `file`. Returns the
 * SHA-256 and the size of the NDJSON (the manifest's `sha256` and `originalBytes`) and the size of the file.
 */
export async function packNdjson(items: Iterable<unknown>, compression: Compression, file: string): Promise<{ sha256: string; bytes: number; packed: number }> {
  const hash = createHash('sha256')
  let bytes = 0
  const counted = function* () { for (const c of ndjsonChunks(items)) { hash.update(c); bytes += c.length; yield c } }
  const z = compressor(compression)
  if (z) await pipeline(Readable.from(counted()), z, createWriteStream(file))
  else await pipeline(Readable.from(counted()), createWriteStream(file))
  return { sha256: hash.digest('hex'), bytes, packed: statSync(file).size }
}

function referencedBy(docs: Doc[], id: string): boolean {
  return docs.some((d) => stableStringify(d).includes(`"_ref":"${id}"`))
}

/**
 * TES-736: the sizes of a snapshot from its manifest. `data`: its packed documents, comments and discussions; `files`:
 * every asset file it references; `total`: what a restore brings back (data + files); `documents`: the documents' NDJSON
 * before compression (null when a dataset does not record it); `added`: what it added to its target (null when that is
 * not known: the row was found by a rescan, or there is no row).
 */
export function snapshotSizes(m: SnapshotManifest, summary?: SnapshotSummary): { added: number | null; total: number; data: number; files: number; documents: number | null } {
  const data = m.datasets.reduce((n, d) => n + d.bytes + (d.comments?.bytes ?? 0), 0) + (m.discussions?.bytes ?? 0)
  const files = m.assets.reduce((n, a) => n + a.size, 0)
  const documents = m.datasets.every((d) => typeof d.originalBytes === 'number') ? m.datasets.reduce((n, d) => n + (d.originalBytes ?? 0), 0) : null
  return { added: summary && !summary.rescanned ? summary.bytes : null, total: data + files, data, files, documents }
}

/** The index row of a manifest. `added`: what it added to the target (a copy knows it); without it the row is a rescan's. */
export function rowFromManifest(m: SnapshotManifest, targetId: string, projectId: string, opts: { added?: number } = {}): SnapshotRow {
  const { total } = snapshotSizes(m)
  return {
    id: m.id, projectId, targetId, kind: m.kind, label: m.label, scheduleId: m.scheduleId ?? null, createdAt: m.createdAt,
    summary: { datasets: m.datasets.map((d) => ({ name: d.name, documents: d.documents, drafts: d.drafts, assets: d.assets })), schemaVersion: m.schema.version, assets: m.assets.length,
      bytes: opts.added ?? total, totalBytes: total, ...(opts.added === undefined ? { rescanned: true } : {}), encrypted: m.encrypted, ...(m.missingAssets.length ? { missingAssets: m.missingAssets.length } : {}) },
  }
}
