// TES-548: near-duplicate images. Every raster image gets a perceptual hash, a 128-bit "double dHash": the image is
// flattened onto white, turned to greyscale and squeezed to 9×9 pixels (the aspect ratio is ignored, so resized copies
// match); 64 bits say whether each pixel is darker than its right neighbour, 64 whether it is darker than the one
// below. Re-saved, recompressed, resized or lightly edited copies differ in a few bits; different pictures in dozens.
//
// The hash is a function of the stored bytes, so it is kept per project and content hash (asset_phashes, both
// baselines), not in the asset document: uploads, copies between datasets and imports share it, and computing it never
// writes a document (no history, no webhooks). Uploads hash at once; a background job (`image-hashes`, like the search
// catch-up) hashes images stored before 0.82 or by other paths, a few at a time, yielding between them.
//
// Near matches are found by Hamming distance in a linear scan of one dataset's images (fine up to ~100k images), only
// among the assets the caller can read in the library (never private files), and only ever as a warning: flat graphics
// and gradients can look alike to the hash. Images with almost no detail (a single colour) get no hash.
import sharp from 'sharp'
import type { DatabaseSync } from 'node:sqlite'
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/service.ts'
import type { Doc } from '../query/index.ts'
import type { Obj } from '../lib/json.ts'
import { blobLocalPath, withTransformSlot } from './media.ts'
import { can } from '../auth/permissions.ts'
import { versionIds } from './versions.ts' // TES-545
import { isPrivateLibraryFile } from '../content/visibility.ts' // TES-982
import { seesPrivate } from './visibility.ts'

/** Bits of the hash. */
export const HASH_BITS = 128
/** The default largest distance (in bits of 128) that counts as similar; `maxDistance` may ask for 0-32. */
export const DEFAULT_MAX_DISTANCE = 12
export const MAX_DISTANCE_LIMIT = 32
/** Images hashed per run of the background job, and per chunk before it yields. */
const BACKFILL_PER_RUN = 500
/** A hash that failed (unreadable now, a storage hiccup) is tried again by the background job after this long. */
const RETRY_AFTER_MS = 60 * 60_000
const CHUNK = 10
/** Raster formats that are hashed (SVGs are vector drawings; their copies are exact duplicates or different). */
const HASHED_EXT = new Set(['jpg', 'png', 'webp', 'avif', 'gif'])
/** Below this standard deviation of the 9×9 greyscale pixels an image has no usable hash (flat colour). */
const FLAT_STDDEV = 2

/**
 * The 128-bit perceptual hash of an image (32 hex digits), '' for a confirmed flat image (too little detail to compare),
 * or null when it could not be read (nothing is stored then, so the background job tries again later).
 */
export async function imageHash(input: string | Uint8Array): Promise<string | null> {
  try {
    const { data } = await sharp(input, { limitInputPixels: 100e6, animated: false }).rotate().flatten({ background: '#ffffff' })
      .greyscale().resize(9, 9, { fit: 'fill', kernel: 'cubic' }).raw().toBuffer({ resolveWithObject: true })
    if (data.length < 81) return null
    const px = (r: number, c: number) => data[r * 9 + c]
    let sum = 0, sq = 0
    for (let i = 0; i < 81; i++) { sum += data[i]; sq += data[i] * data[i] }
    const mean = sum / 81
    if (Math.sqrt(Math.max(0, sq / 81 - mean * mean)) < FLAT_STDDEV) return ''
    const bits: number[] = []
    for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) bits.push(px(r, c) < px(r, c + 1) ? 1 : 0) // rows (9×8)
    for (let c = 0; c < 8; c++) for (let r = 0; r < 8; r++) bits.push(px(r, c) < px(r + 1, c) ? 1 : 0) // columns (8×9)
    let hex = ''
    for (let i = 0; i < HASH_BITS; i += 4) hex += ((bits[i] << 3) | (bits[i + 1] << 2) | (bits[i + 2] << 1) | bits[i + 3]).toString(16)
    return hex
  } catch {
    return null
  }
}

/** The hash as four 32-bit words (a fast Hamming distance). */
function words(hex: string): Uint32Array {
  const w = new Uint32Array(4)
  for (let i = 0; i < 4; i++) w[i] = parseInt(hex.slice(i * 8, i * 8 + 8), 16) >>> 0
  return w
}
function popcount(x: number): number {
  x -= (x >>> 1) & 0x55555555
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333)
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24
}
/** Bits that differ between two hashes (0-128). */
export function hashDistance(a: string, b: string): number {
  const x = words(a), y = words(b)
  return popcount(x[0] ^ y[0]) + popcount(x[1] ^ y[1]) + popcount(x[2] ^ y[2]) + popcount(x[3] ^ y[3])
}

// ---------------------------------------------------------------- storage (asset_phashes)

const loaded = new WeakMap<DatabaseSync, Map<string, Map<string, string>>>()
/** sha1 → hash ('' = no usable hash) of a project's images, cached in this process. */
export function projectHashes(db: DatabaseSync, projectId: string): Map<string, string> {
  let byProject = loaded.get(db)
  if (!byProject) loaded.set(db, (byProject = new Map()))
  let m = byProject.get(projectId)
  if (!m) {
    const rows = db.prepare('SELECT sha1, phash FROM asset_phashes WHERE project_id = ?').all(projectId) as { sha1: string; phash: string }[]
    m = new Map(rows.map((r) => [r.sha1, r.phash]))
    byProject.set(projectId, m)
  }
  return m
}
export function storeHash(db: DatabaseSync, projectId: string, sha1: string, phash: string) {
  db.prepare('INSERT OR REPLACE INTO asset_phashes (project_id, sha1, phash) VALUES (?, ?, ?)').run(projectId, sha1, phash)
  projectHashes(db, projectId).set(sha1, phash)
}
/** Delete a stored hash (its file is gone from every dataset of the project). */
export function deleteHash(db: DatabaseSync, projectId: string, sha1: string) {
  db.prepare('DELETE FROM asset_phashes WHERE project_id = ? AND sha1 = ?').run(projectId, sha1)
  projectHashes(db, projectId).delete(sha1)
}
/** Forget the cached hashes (another process may have added some; tests). */
export function forgetHashes(db: DatabaseSync, projectId?: string) {
  if (projectId) loaded.get(db)?.delete(projectId)
  else loaded.delete(db)
}

/** Is this asset document a hashable library image? */
export function isHashable(d: Doc | Obj | undefined): boolean {
  return !!d && d._type === 'separe.imageAsset' && d.private !== true && typeof d.assetId === 'string' && HASHED_EXT.has(String(d.extension))
}

/** Hashes that failed in this process, and when (`project/sha1` → ms): retried after RETRY_AFTER_MS. */
const failed = new Map<string, number>()

/**
 * Hash an image asset of a project from its stored file (once; later calls read the stored hash). A file that cannot
 * be read now (missing, unreadable, a storage error) stores nothing and returns '', so a later run tries again.
 */
export async function ensureHash(app: App, projectId: string, d: Doc | Obj): Promise<string> {
  if (!isHashable(d)) return ''
  const sha1 = String(d.assetId)
  const known = projectHashes(app.admin.db, projectId).get(sha1)
  if (known !== undefined) return known
  let hash: string | null = null
  try {
    const path = typeof d.path === 'string' ? await blobLocalPath(app.blobs, app.blobKey(projectId, d.path)) : null
    hash = path ? await withTransformSlot(() => imageHash(path)) : null
  } catch { hash = null }
  if (hash === null) { failed.set(`${projectId}/${sha1}`, Date.now()); return '' }
  storeHash(app.admin.db, projectId, sha1, hash)
  return hash
}
const recentlyFailed = (projectId: string, sha1: string) => {
  const t = failed.get(`${projectId}/${sha1}`)
  return t !== undefined && Date.now() - t < RETRY_AFTER_MS
}

// ---------------------------------------------------------------- finding near matches

export interface SimilarAsset {
  _id: string
  title: string | null
  filename: string | null
  url: string
  dimensions: { width: number; height: number } | null
  size: number | null
  createdAt: string
  /** Bits that differ (0 = the same picture to the hash). */
  distance: number
  /** 100 - distance as a share of the hash, rounded: a rough "how alike" for people. */
  similarity: number
}

const similarity = (distance: number) => Math.round((1 - distance / HASH_BITS) * 100)

function describe(d: Doc, distance: number): SimilarAsset {
  const dims = (d.metadata as Obj | undefined)?.dimensions as { width?: number; height?: number } | undefined
  return {
    _id: d._id, title: typeof d.title === 'string' && d.title ? d.title : null, filename: typeof d.originalFilename === 'string' ? d.originalFilename : null,
    url: String(d.url ?? ''), dimensions: dims?.width && dims.height ? { width: dims.width, height: dims.height } : null,
    size: typeof d.size === 'number' ? d.size : null, createdAt: String(d._createdAt ?? ''), distance, similarity: similarity(distance),
  }
}

/**
 * The library images of `ctx`'s dataset that look like `hash`, nearest first (at most `limit`). `assets` are the
 * candidates the caller may read (the media library's list); `exclude` is the asset itself.
 */
export function similarTo(app: App, ctx: Ctx, hash: string, assets: Doc[], opts: { exclude?: string; maxDistance?: number; limit?: number } = {}): SimilarAsset[] {
  if (!hash) return []
  const max = Math.min(MAX_DISTANCE_LIMIT, Math.max(0, Math.round(opts.maxDistance ?? DEFAULT_MAX_DISTANCE)))
  const hashes = projectHashes(app.admin.db, ctx.project.id)
  const out: SimilarAsset[] = []
  for (const d of assets) {
    if (d._id === opts.exclude || !isHashable(d)) continue
    const h = hashes.get(String(d.assetId))
    if (!h) continue
    const dist = hashDistance(hash, h)
    if (dist <= max) out.push(describe(d, dist))
  }
  out.sort((a, b) => a.distance - b.distance || b.createdAt.localeCompare(a.createdAt) || a._id.localeCompare(b._id))
  return out.slice(0, Math.max(1, Math.min(100, opts.limit ?? 10)))
}

/** Bit `i` (0 = the most significant of the first word) of a hash's words. */
const bit = (w: Uint32Array, i: number) => (w[i >>> 5] >>> (31 - (i & 31))) & 1

/**
 * The ids of the library images that have at least one near match in the same list (the "Near-duplicates" filter).
 * Exact, without comparing every pair: the 128 bits are cut into `maxDistance + 1` bands, so two hashes at most
 * `maxDistance` bits apart agree on at least one whole band (pigeonhole). Only hashes that share a band are compared.
 * Cached per dataset until the set of hashed images in `assets` changes (not on every write of the dataset).
 */
const dupCache = new WeakMap<App, Map<string, { key: string; ids: Set<string> }>>()
export function nearDuplicateIds(app: App, ctx: Ctx, assets: Doc[], maxDistance = DEFAULT_MAX_DISTANCE): Set<string> {
  const hashes = projectHashes(app.admin.db, ctx.project.id)
  const rows: { id: string; w: Uint32Array }[] = []
  let xor = 0, sum = 0
  for (const d of assets) {
    if (!isHashable(d)) continue
    const sha = String(d.assetId)
    const h = hashes.get(sha)
    if (!h) continue
    rows.push({ id: d._id, w: words(h) })
    const k = parseInt(sha.slice(0, 8), 16) | 0
    xor ^= k; sum = (sum + k) | 0
  }
  const key = `${maxDistance}:${rows.length}:${xor}:${sum}`
  let byDs = dupCache.get(app)
  if (!byDs) dupCache.set(app, (byDs = new Map()))
  const hit = byDs.get(ctx.ds.id)
  if (hit?.key === key) return hit.ids
  const ids = new Set<string>()
  const bands = Math.max(1, maxDistance + 1)
  for (let b = 0; b < bands; b++) {
    const from = Math.floor((b * HASH_BITS) / bands), to = Math.floor(((b + 1) * HASH_BITS) / bands)
    const buckets = new Map<number, number[]>()
    for (let r = 0; r < rows.length; r++) {
      let v = 0
      for (let i = from; i < to; i++) v = (v * 2) + bit(rows[r].w, i)
      const list = buckets.get(v)
      if (list) list.push(r); else buckets.set(v, [r])
    }
    for (const list of buckets.values()) {
      for (let x = 0; x < list.length; x++) {
        const a = rows[list[x]]
        for (let y = x + 1; y < list.length; y++) {
          const c = rows[list[y]]
          if (ids.has(a.id) && ids.has(c.id)) continue
          const dist = popcount(a.w[0] ^ c.w[0]) + popcount(a.w[1] ^ c.w[1]) + popcount(a.w[2] ^ c.w[2]) + popcount(a.w[3] ^ c.w[3])
          if (dist <= maxDistance) { ids.add(a.id); ids.add(c.id) }
        }
      }
    }
  }
  byDs.set(ctx.ds.id, { key, ids })
  return ids
}

/**
 * TES-548 (GDPR): drop the stored hashes of image files no asset of the project uses any more (deleted, replaced, a
 * dataset removed). A file in the Trash keeps no hash; a restore hashes it again.
 */
export function dropUnusedHashes(app: App, projectId: string, sha1s?: Iterable<string>): number {
  const stored = projectHashes(app.admin.db, projectId)
  const candidates = sha1s ? [...sha1s].filter((s) => stored.has(s)) : [...stored.keys()]
  if (!candidates.length) return 0
  const used = new Set<string>()
  for (const ds of app.admin.datasets(projectId)) {
    for (const d of app.store.load(ds).values()) if (typeof d.assetId === 'string' && (d._type === 'separe.imageAsset')) used.add(d.assetId)
  }
  let n = 0
  for (const sha of candidates) if (!used.has(sha)) { deleteHash(app.admin.db, projectId, sha); n++ }
  return n
}

/** Deleted image assets drop their hash when no other asset of the project shares the file (a commit listener). */
export function installHashCleanup(app: App) {
  // Quiet writes (imports, restores without notify) are left to the background job's sweep.
  app.content.listen({ name: 'image-hashes', drafts: true, inTransaction: false, run: (ctx, write) => {
    const shas = new Set<string>()
    for (const id of write.deletes) {
      const before = write.previous?.get(id)
      if (before?._type === 'separe.imageAsset' && typeof before.assetId === 'string') shas.add(before.assetId)
    }
    if (shas.size) dropUnusedHashes(app, ctx.project.id, shas)
  } })
}

/** May the caller see the library (the media library's read rule: a signed-in user or token with content:read)? */
export function canSeeLibrary(ctx: Ctx): boolean {
  return ctx.access.principal.kind !== 'anonymous' && can(ctx.access, 'content:read', ctx.ds.name)
}

/** The dataset's library images (never private files, nor earlier versions of a replaced file), the candidates of a search. */
export function libraryImages(app: App, ctx: Ctx): Doc[] {
  const raw = app.store.load(ctx.ds)
  const out: Doc[] = []
  const all = seesPrivate(ctx) // TES-982
  for (const d of raw.values()) if (isHashable(d) && (all || !isPrivateLibraryFile(d))) out.push(d)
  const earlier = versionIds(out, (id) => raw.get(id)) // TES-545: an earlier version looks like its file, by design
  return earlier.size ? out.filter((d) => !earlier.has(d._id)) : out
}

/**
 * TES-548: hash a new upload (or the asset it deduplicated to) and name the library images that look like it, for the
 * upload result. undefined for files, private files and callers who cannot see the library; never throws (an upload
 * must not fail over a warning).
 */
export async function uploadSimilar(app: App, ctx: Ctx, doc: Obj, bytes?: Uint8Array): Promise<SimilarAsset[] | undefined> {
  if (!isHashable(doc)) return undefined
  try {
    const sha1 = String(doc.assetId)
    let hash = projectHashes(app.admin.db, ctx.project.id).get(sha1)
    if (hash === undefined) {
      if (bytes) {
        const h = await withTransformSlot(() => imageHash(bytes))
        if (h !== null) storeHash(app.admin.db, ctx.project.id, sha1, h) // null: unreadable now, the background job tries again
        hash = h ?? ''
      } else hash = await ensureHash(app, ctx.project.id, doc)
    }
    if (!canSeeLibrary(ctx)) return undefined
    return similarTo(app, ctx, hash, libraryImages(app, ctx), { exclude: String(doc._id), limit: 5 })
  } catch (e) {
    console.error('[separe] near-duplicate check failed', e)
    return undefined
  }
}

// ---------------------------------------------------------------- the background job

export interface BackfillReport { hashed: number; remaining: number; /** Hashes of files no asset uses any more, deleted. */ dropped: number }

/**
 * Hash library images that have no hash yet, over every project and dataset: at most `limit` per run, `CHUNK` at a
 * time, yielding to the event loop between chunks (the transform pool bounds the CPU it takes). Runs as the job
 * `image-hashes` every 10 minutes and after start.
 */
export async function backfillImageHashes(app: App, opts: { limit?: number } = {}): Promise<BackfillReport> {
  const limit = opts.limit ?? BACKFILL_PER_RUN
  let hashed = 0, remaining = 0, dropped = 0
  for (const project of app.admin.listProjects()) {
    forgetHashes(app.admin.db, project.id) // another process may have hashed some
    dropped += dropUnusedHashes(app, project.id) // the sweep: files deleted while no listener heard it (another process, a purge)
    const known = projectHashes(app.admin.db, project.id)
    const seen = new Set<string>()
    for (const ds of app.admin.datasets(project.id)) {
      const todo: Doc[] = []
      for (const d of app.store.load(ds).values()) {
        if (!isHashable(d) || known.has(String(d.assetId)) || seen.has(String(d.assetId)) || recentlyFailed(project.id, String(d.assetId))) continue
        seen.add(String(d.assetId))
        todo.push(d)
      }
      for (let i = 0; i < todo.length; i++) {
        if (hashed >= limit) { remaining += todo.length - i; break }
        await ensureHash(app, project.id, todo[i])
        hashed++
        if (hashed % CHUNK === 0) await new Promise((r) => setImmediate(r))
      }
    }
  }
  return { hashed, remaining, dropped }
}
