// WS-P: media library client: types, API calls, TanStack Query hooks and the filter model (mirrored in the URL).
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, getCsrf, studioHeaders } from '@/lib/api'
import { qk } from '@/lib/queries'
import { useProject } from '@/lib/project'
import type { AssetDoc, SimilarAsset } from '@/lib/types'
import { ASSET_KINDS, type AssetKind } from '@separecms/media-kinds'
import { saveResponse } from '@/lib/download'
import { DATE_PRESETS, type DatePreset } from '@/lib/datefilter'
import type { MediaCounts } from '@/lib/analytics'

export type { AssetKind, SimilarAsset }
export { ASSET_KINDS }

export type Visibility = 'public' | 'private'
/** TES-982: who may open a file or a folder, as the server resolves it. */
export interface WithVisibility {
  /** The state that counts: private when it is private itself or when a folder above it is. */
  visibility?: Visibility
  ownVisibility?: Visibility
  /** The folder that makes it private. */
  privateBecauseOf?: { id: string; name: string } | null
  /** Private files: the datasets where the same bytes are public, so the address stays open. */
  publicCopies?: string[]
}
/** What a change does to who may open files (src/media/visibility-plan.ts): ids for files, counts for folders. */
export interface VisibilityEffect<T = string[] | number> {
  toPrivate: T; toPublic: T; already: number
  stayPrivate: { byFolder: number; own: number }
  documents: { id: string; type: string; title: string | null }[]
  documentCount: number
  publicCopies: T extends number ? number : { id: string; datasets: string[] }[]
  allowed: boolean
}
export interface Uploader { id: string; kind: 'user' | 'token' | 'system'; name: string }
export interface LibraryAsset extends AssetDoc, WithVisibility {
  kind: AssetKind
  usageCount: number
  uploadedBy: Uploader | null
  /** TES-549: tags AI suggested for the image, waiting for an editor. */
  suggestedTags?: string[]
  /** TES-983: requests of the last 90 days, in a list sorted by them or filtered to files nobody asked for. */
  requests?: number
  creditLine?: string
  license?: string
  source?: { name?: string; url?: string; id?: string; /** 0.18: AI-generated assets (plugins/ai-assets) */ prompt?: string; model?: string } | null
  altTextI18n?: Record<string, string>
  replaces?: string
  replacedBy?: string
  metadata?: AssetDoc['metadata'] & {
    duration?: number; pages?: number; frames?: number
    /** Animated images: one run of the animation, in seconds. */
    animationDuration?: number
    thumbnail?: { url: string; width: number; height: number }
    pdf?: { version?: string; title?: string; author?: string; producer?: string; createdAt?: string; encrypted?: boolean; hasJavaScript?: boolean; hasEmbeddedFiles?: boolean }
    sanitized?: { removedElements: string[]; removedAttributes: string[]; externalReferences: number }
    /** QQ: resized on upload (settings.media.upload) */
    optimized?: { from: ImageSize; to: ImageSize }
  }
}
export interface Facets {
  kinds: Record<AssetKind, number>
  mimeTypes: { mime: string; count: number }[]
  tags: { tag: string; count: number }[]
  uploaders: (Uploader & { count: number })[]
  usage: { used?: number; unused?: number }
  visibility?: Record<Visibility, number>
  /** RR: image assets with / without alt text in the default language. */
  altText?: { missing?: number; present?: number }
  /** TES-549: images with AI tag suggestions waiting (absent while there are none). */
  suggestedTags?: number
  /** TES-548: images with a near-duplicate in the dataset (only in answers to duplicates=1). */
  nearDuplicates?: number
}

/** TES-983: how much of the 90 days the recording covers. */
export interface TrafficCover { days: number; since: string | null; coveredDays: number; complete: boolean }
/** TES-983: who asked for a file in the last 90 days (its earlier versions count with it). */
export interface FileTraffic {
  days: number; since: string | null; mediaHost: string | null; totals: MediaCounts; lastDay: string | null; large: { requests: number; bytes: number } | null
  series: (MediaCounts & { t: number })[]; sources: { source: string; requests: number }[]; origins: { origin: string; requests: number }[]; versions: number
}
export interface ListPage { traffic?: TrafficCover; assets: LibraryAsset[]; page: number; pageSize: number; total: number; pages: number; sort: string; order: 'asc' | 'desc'; facets: Facets }
export interface UsageDoc { id: string; type: string; typeTitle: string; title: string | null; draft: boolean; published: boolean }
export interface Exif { make?: string; model?: string; lens?: string; software?: string; takenAt?: string; exposureTime?: string; fNumber?: number; iso?: number; focalLength?: number; gps?: { lat: number; lng: number; altitude?: number } }
export interface HistoryEntry { rev: string; kind: string; createdAt: string; author: Uploader | null; agent: { label?: string } | null }
export interface AssetDetail {
  asset: LibraryAsset
  kind: AssetKind
  usage: { count: number; documents: UsageDoc[] }
  /** QQ: raster images: `optimized` is the plain URL (optimized rendition), `original` adds ?original=1. */
  urls: { original: string; download: string; optimized?: string; thumbnail?: string; presets?: Record<string, string>; /** TES-543 */ namedPresets?: string[]; /** Animated images: why they have no presets (served as uploaded) */ animated?: string }
  /** QQ: images only. `upload` null while resize on upload is off, `delivery` null while optimized delivery is off. */
  optimization?: Optimization
  exif?: Exif
  exifLocationHidden?: boolean
  replaces?: string
  replacedBy?: string
  history?: HistoryEntry[]
  /** TES-548: raster images: library images that look like this one, nearest first. */
  similar?: SimilarAsset[]
  /** TES-545: the versions of the file, newest first (the file in use is `current`). */
  versions?: AssetVersion[]
  /** TES-983: for people who read analytics, while the module is on. */
  traffic?: FileTraffic
}
/** TES-545: one version of a file (a deleted one has only its id). */
export interface AssetVersion { _id: string; current: boolean; deleted: boolean; originalFilename?: string | null; mimeType?: string | null; size?: number | null; dimensions?: { width: number; height: number } | null; url?: string | null; thumbnail?: string | null; createdAt?: string | null; replacedAt?: string | null }
export interface ImageSize { width: number; height: number; size: number }
export type UploadOptimization =
  | { state: 'optimized'; from: ImageSize; to: ImageSize }
  | { state: 'within'; maxDimension: number }
  | { state: 'notOptimized'; reason: 'before'; maxDimension: number; longEdge: number }
  | { state: 'never'; reason: 'svg' | 'gif' | 'animated' }
export interface Optimization { upload: UploadOptimization | null; canOptimize: boolean; delivery: { maxDimension: number; quality: number } | null }
export interface Rendition { format: string; original: boolean; size: number; originalSize: number; width: number | null; height: number | null; reason?: 'svg' | 'animated' | 'smaller' }
/** TES-547: the image editor's operations (crop in pixels of the rotated and flipped image). */
export interface ImageEditOps { rotate?: 0 | 90 | 180 | 270; flipHorizontal?: boolean; flipVertical?: boolean; crop?: { left: number; top: number; width: number; height: number } | null; maxWidth?: number; maxHeight?: number }
export interface EditNote { field: 'hotspot' | 'crop'; action: 'moved' | 'reset'; message: string }
export interface EditResult extends ReplaceResult { width: number; height: number; notes: EditNote[]; preview?: string }
export interface ReplaceResult { restored?: boolean; previousId: string; newId: string; scope: 'all' | 'drafts'; documents: { id: string; type: string; draft: boolean }[]; aspectRatioChanged: boolean; dryRun: boolean; asset?: LibraryAsset; deletedOld?: boolean; size?: number; dimensions?: { width: number; height: number }; optimized?: { from: ImageSize; to: ImageSize } }

// ---------------------------------------------------------------- TES-546: folders
export interface AssetFolder extends WithVisibility {
  id: string; name: string; parent: string | null
  /** Names from the top level, joined by " / ". */
  path: string
  depth: number
  /** Files directly inside / with every folder below. */
  assetCount: number; totalCount: number
  folderCount: number
  createdAt: string; updatedAt: string
}
export interface FolderList { folders: AssetFolder[]; root: { assetCount: number; totalCount: number }; maxDepth: number }
/** The `folder` filter value of files at the top level (in no folder). */
export const ROOT_FOLDER = 'root'
export interface DeleteFolderResult { deleted: { id: string; path: string }; moveTo: { id: string; path: string } | 'root' | null; movedAssets: string[]; movedFolders: string[]; effect: VisibilityEffect<number>; dryRun: boolean }
export interface FolderChange { folder: AssetFolder; effect: VisibilityEffect<number>; dryRun: boolean }

// ---------------------------------------------------------------- RR: storage overview
export interface Bucket { count: number; bytes: number }
export interface LargestFile {
  _id: string; _type: string; title: string | null; originalFilename: string | null; kind: AssetKind; mimeType: string; extension: string | null
  size: number; dimensions: { width: number; height: number } | null; usageCount: number; optimizable: boolean; url: string; thumbnail: string | null; createdAt: string
}
export interface MediaStats {
  dataset: string
  generatedAt: string
  totals: Bucket
  byKind: Record<AssetKind, Bucket>
  growth: { months: number; series: { month: string; count: number; bytes: number; totalCount: number; totalBytes: number }[] }
  largest: LargestFile[]
  unused: Bucket
  /** TES-979: unused files anyone can open, with the biggest of them; null in a private dataset. */
  unusedPublic: (Bucket & { files: LargestFile[] }) | null
  missingAlt: { count: number; images: number }
  project: Bucket & { byKind: Record<AssetKind, Bucket>; datasets: ({ name: string } & Bucket)[] }
  quota: { limit: number; used: number } | null
  transformCache?: { bytes: number; files: number; maxBytes: number }
}

// ---------------------------------------------------------------- filters
export const SORTS = [
  { value: 'newest', label: 'Newest first' }, { value: 'oldest', label: 'Oldest first' },
  { value: 'name', label: 'Name A–Z' }, { value: 'name-desc', label: 'Name Z–A' },
  { value: 'size', label: 'Largest first' }, { value: 'size-asc', label: 'Smallest first' },
  { value: 'requests', label: 'Most requested' }, { value: 'requests-asc', label: 'Least requested' }, // TES-983
] as const
export type Sort = typeof SORTS[number]['value']
/** TES-539: each menu choice as the list's sort and order. */
const SORT_QUERY: Record<Sort, { sort: 'created' | 'name' | 'size' | 'requests'; order: 'asc' | 'desc' }> = {
  newest: { sort: 'created', order: 'desc' }, oldest: { sort: 'created', order: 'asc' }, name: { sort: 'name', order: 'asc' }, 'name-desc': { sort: 'name', order: 'desc' },
  size: { sort: 'size', order: 'desc' }, 'size-asc': { sort: 'size', order: 'asc' },
  requests: { sort: 'requests', order: 'desc' }, 'requests-asc': { sort: 'requests', order: 'asc' },
}
/** TES-824: the date presets are lib/datefilter.ts's, the document lists' too. */
export type { DatePreset }

export interface MediaFilters {
  kind: AssetKind[]
  mime: string[]
  tags: string[]
  uploader: string[]
  /** TES-983: `unrequested`: used in documents, no request in 90 days. */
  usage: '' | 'used' | 'unused' | 'unrequested'
  visibility: '' | Visibility
  /** RR: images without alt text in the default language. */
  alt: '' | 'missing'
  /** TES-549: images with AI tag suggestions waiting. */
  suggested: boolean
  /** TES-548: images with a near-duplicate, and the images that look like one asset. */
  duplicates: boolean
  similarTo: string
  date: '' | DatePreset
  /** custom range, local dates YYYY-MM-DD */
  from: string
  to: string
  q: string
  sort: Sort
  /** TES-546: '' = every file, ROOT_FOLDER = files in no folder, else a folder id. */
  folder: string
  /** With a folder: also the files in the folders below it. */
  subfolders: boolean
}
export const EMPTY_FILTERS: MediaFilters = { kind: [], mime: [], tags: [], uploader: [], usage: '', visibility: '', alt: '', suggested: false, duplicates: false, similarTo: '', date: '', from: '', to: '', q: '', sort: 'newest', folder: '', subfolders: true }

const csv = (v: string | null) => (v ? v.split(',').map((s) => s.trim()).filter(Boolean) : [])
export function filtersFromParams(p: URLSearchParams): MediaFilters {
  const date = p.get('date') ?? ''
  const sort = p.get('sort') ?? 'newest'
  return {
    kind: csv(p.get('kind')).filter((k): k is AssetKind => (ASSET_KINDS as readonly string[]).includes(k)),
    mime: csv(p.get('mime')), tags: csv(p.get('tag')), uploader: csv(p.get('uploader')),
    usage: (['used', 'unused', 'unrequested'] as const).find((u) => u === p.get('usage')) ?? '',
    visibility: p.get('visibility') === 'private' ? 'private' : p.get('visibility') === 'public' ? 'public' : '',
    alt: p.get('alt') === 'missing' ? 'missing' : '', suggested: p.get('suggested') === '1',
    duplicates: p.get('duplicates') === '1', similarTo: p.get('similarTo') ?? '',
    date: ([...DATE_PRESETS.map((d) => d.id), 'custom'] as string[]).includes(date) ? (date as DatePreset) : '',
    from: p.get('from') ?? '', to: p.get('to') ?? '', q: p.get('q') ?? '',
    sort: SORTS.some((s) => s.value === sort) ? (sort as Sort) : 'newest',
    folder: p.get('folder') ?? '', subfolders: p.get('sub') !== '0', // 2026-11-23 (owner): a folder shows the files of its subfolders too, unless sub=0
  }
}
/** Writes only non-default values, so the plain library URL stays /media. Other params (view, asset) are kept. */
export function filtersToParams(f: MediaFilters, base: URLSearchParams): URLSearchParams {
  const p = new URLSearchParams(base)
  for (const k of ['kind', 'mime', 'tag', 'uploader', 'usage', 'visibility', 'alt', 'suggested', 'duplicates', 'similarTo', 'date', 'from', 'to', 'q', 'sort', 'folder', 'sub']) p.delete(k)
  if (f.kind.length) p.set('kind', f.kind.join(','))
  if (f.mime.length) p.set('mime', f.mime.join(','))
  if (f.tags.length) p.set('tag', f.tags.join(','))
  if (f.uploader.length) p.set('uploader', f.uploader.join(','))
  if (f.usage) p.set('usage', f.usage)
  if (f.visibility) p.set('visibility', f.visibility)
  if (f.alt) p.set('alt', f.alt)
  if (f.suggested) p.set('suggested', '1')
  if (f.duplicates) p.set('duplicates', '1')
  if (f.similarTo) p.set('similarTo', f.similarTo)
  if (f.date) p.set('date', f.date)
  if (f.date === 'custom') { if (f.from) p.set('from', f.from); if (f.to) p.set('to', f.to) }
  if (f.q) p.set('q', f.q)
  if (f.sort !== 'newest') p.set('sort', f.sort)
  if (f.folder) p.set('folder', f.folder)
  if (f.folder && !f.subfolders) p.set('sub', '0')
  return p
}
/** TES-983: does the list need the traffic (the Analytics module and analytics:read)? */
export const needsTraffic = (f: MediaFilters) => f.usage === 'unrequested' || f.sort.startsWith('requests')
export const activeFilterCount = (f: MediaFilters) => [f.kind.length, f.mime.length, f.tags.length, f.uploader.length, f.usage, f.visibility, f.alt, f.suggested, f.duplicates, f.similarTo, f.date].filter(Boolean).length
/** Resets every filter (search and sort stay). */
export const NO_FILTERS: Partial<MediaFilters> = { kind: [], mime: [], tags: [], uploader: [], usage: '', visibility: '', alt: '', suggested: false, duplicates: false, similarTo: '', date: '', from: '', to: '' }

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate())
/** Local-time date range → ISO bounds for the server. */
export function dateBounds(f: Pick<MediaFilters, 'date' | 'from' | 'to'>, now = new Date()): { from?: string; to?: string } {
  const today = startOfDay(now)
  switch (f.date) {
    case 'today': return { from: today.toISOString() }
    case '7d': return { from: new Date(today.getTime() - 6 * 864e5).toISOString() }
    case '30d': return { from: new Date(today.getTime() - 29 * 864e5).toISOString() }
    case 'year': return { from: new Date(now.getFullYear(), 0, 1).toISOString() }
    case 'custom': {
      const parse = (s: string) => { const [y, m, d] = s.split('-').map(Number); return y && m && d ? new Date(y, m - 1, d) : undefined }
      const a = parse(f.from), b = parse(f.to)
      return { from: a?.toISOString(), to: b ? new Date(b.getTime() + 864e5 - 1).toISOString() : undefined }
    }
    default: return {}
  }
}

export function listQuery(f: MediaFilters, extra: { accept?: string; kind?: AssetKind[] } = {}): Record<string, string | undefined> {
  const { from, to } = dateBounds(f)
  const kinds = extra.kind && !f.kind.length ? extra.kind : extra.kind ? f.kind.filter((k) => extra.kind!.includes(k)) : f.kind
  return {
    kind: kinds.join(',') || undefined, mime: f.mime.join(',') || undefined, tag: f.tags.join(',') || undefined, uploader: f.uploader.join(',') || undefined,
    usage: f.usage || undefined, visibility: f.visibility || undefined, alt: f.alt || undefined, suggested: f.suggested ? '1' : undefined, duplicates: f.duplicates ? '1' : undefined, similarTo: f.similarTo || undefined, from, to, q: f.q || undefined, ...SORT_QUERY[f.sort], accept: extra.accept || undefined,
    folder: f.folder || undefined, subfolders: f.folder && f.subfolders ? 'true' : undefined,
  }
}

// ---------------------------------------------------------------- API
export function mediaApi(base: string, ds: string) {
  const root = `${base}/assets/${encodeURIComponent(ds)}`
  const one = (id: string) => `${root}/${encodeURIComponent(id)}`
  return {
    list: (query: Record<string, string | number | undefined>) => api<ListPage>(root, { query, tag: 'studio.media.library' }),
    detail: (id: string) => api<AssetDetail>(one(id)),
    update: (id: string, patch: Record<string, unknown>) => api<{ asset: LibraryAsset }>(one(id), { method: 'PATCH', body: patch }),
    /** TES-549: drop AI tag suggestions (adding a suggested tag to the file drops it too). */
    dismissTags: (id: string, tags: string[]) => api<{ id: string; suggestedTags?: string[] }>(`${one(id)}/suggested-tags`, { method: 'DELETE', query: { tags: tags.join(',') } }),
    replace: (id: string, file: File, opts: { scope: 'all' | 'drafts'; deleteOld?: boolean; dryRun?: boolean }) =>
      api<ReplaceResult>(`${one(id)}/replace`, { method: 'POST', raw: true, body: file, headers: { 'content-type': file.type || 'application/octet-stream' },
        query: { filename: file.name, scope: opts.scope, deleteOld: opts.deleteOld ? 1 : undefined, dryRun: opts.dryRun ? 1 : undefined } }),
    /** TES-545: make an earlier version current again (id: the file in use). */
    restore: (id: string, versionId: string, opts: { scope: 'all' | 'drafts'; dryRun?: boolean }) => api<ReplaceResult>(`${one(id)}/restore`, { method: 'POST', body: { versionId, scope: opts.scope, dryRun: !!opts.dryRun } }),
    /** TES-547: rotate, flip, crop and scale down; saved as the file's next version (dryRun + preview: the result). */
    edit: (id: string, ops: ImageEditOps, opts: { scope: 'all' | 'drafts'; dryRun?: boolean; preview?: boolean }) =>
      api<EditResult>(`${one(id)}/edit`, { method: 'POST', body: { ...ops, scope: opts.scope, dryRun: !!opts.dryRun, preview: !!opts.preview } }),
    rendition: (id: string) => api<Rendition>(`${one(id)}/rendition`), // QQ
    optimize: (id: string, opts: { dryRun?: boolean } = {}) => api<ReplaceResult>(`${one(id)}/optimize`, { method: 'POST', body: { dryRun: !!opts.dryRun } }), // QQ
    /** update: the same change on every asset (tags, credit, licence, folder: a move); delete: with the usage check. */
    bulk: (body: { action: 'delete' | 'update'; ids: string[]; force?: boolean; addTags?: string[]; removeTags?: string[]; creditLine?: string | null; license?: string | null; folder?: string; visibility?: Visibility; dryRun?: boolean }) =>
      api<{ deleted?: string[]; blocked?: { id: string; referencedBy: string[]; outsideScope?: number; notWritable?: string[] }[]; updated?: string[]; unchanged?: string[]; deletedVersions?: string[]; effect?: VisibilityEffect<string[]> }>(`${root}/bulk`, { body }),
    thumbnail: (id: string, blob: Blob, hints: Record<string, number | undefined> = {}) =>
      api<{ asset: LibraryAsset }>(`${one(id)}/thumbnail`, { method: 'PUT', raw: true, body: blob, headers: { 'content-type': blob.type || 'image/webp' }, query: hints }),
    stats: () => api<MediaStats>(`${root}/stats`), // RR
    similar: (id: string) => api<{ id: string; hashed: boolean; similar: SimilarAsset[] }>(`${one(id)}/similar`), // TES-548
    // TES-546: folders
    folders: () => api<FolderList>(`${root}/folders`),
    createFolder: (name: string, parent: string | null, visibility?: Visibility) => api<{ folder: AssetFolder }>(`${root}/folders`, { body: { name, parent: parent ?? ROOT_FOLDER, visibility } }),
    updateFolder: (id: string, patch: { name?: string; parent?: string; visibility?: Visibility; dryRun?: boolean }) => api<FolderChange>(`${root}/folders/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch }),
    deleteFolder: (id: string, opts: { moveTo?: string; dryRun?: boolean } = {}) =>
      api<DeleteFolderResult>(`${root}/folders/${encodeURIComponent(id)}`, { method: 'DELETE', query: { moveTo: opts.moveTo, dryRun: opts.dryRun ? 1 : undefined } }),
    zipUrl: `${root}/zip`,
  }
}

/** Download a ZIP of the originals (POST with the CSRF header, then save the blob). */
export async function downloadZip(base: string, ds: string, ids: string[]) {
  const res = await fetch(mediaApi(base, ds).zipUrl, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-csrf-token': getCsrf(), ...studioHeaders('', 'studio.media.zip') }, body: JSON.stringify({ ids }) })
  if (!res.ok) {
    const e = await res.json().catch(() => null)
    throw new Error(e?.error?.message ?? `Download failed (${res.status})`)
  }
  await saveResponse(res, 'media.zip')
}

// ---------------------------------------------------------------- hooks
export const mk = {
  list: (pid: string, ds: string, q: unknown) => [...qk.assets(pid, ds), 'list', q] as const,
  detail: (pid: string, ds: string, id: string) => [...qk.assets(pid, ds), 'detail', id] as const,
  stats: (pid: string, ds: string) => [...qk.assets(pid, ds), 'stats'] as const,
  folders: (pid: string, ds: string) => [...qk.assets(pid, ds), 'folders'] as const,
}
export const PAGE_SIZE = 60

export function useMediaList(filters: MediaFilters, extra: { accept?: string; kind?: AssetKind[]; enabled?: boolean } = {}) {
  const p = useProject()
  const query = listQuery(filters, extra)
  const m = mediaApi(p.papi.base, p.ds)
  return useInfiniteQuery({
    queryKey: mk.list(p.pid, p.ds, query),
    queryFn: ({ pageParam }) => m.list({ ...query, page: pageParam, pageSize: PAGE_SIZE }),
    initialPageParam: 1,
    getNextPageParam: (last) => (last.page < last.pages ? last.page + 1 : undefined),
    enabled: extra.enabled !== false,
    placeholderData: (prev) => prev,
  })
}

export function useAssetDetail(id: string | null | undefined) {
  const p = useProject()
  return useQuery({ queryKey: mk.detail(p.pid, p.ds, id ?? ''), queryFn: () => mediaApi(p.papi.base, p.ds).detail(id!), enabled: !!id, retry: (n, e: any) => e?.status !== 404 && n < 2 })
}

/** RR: the Storage overview. Under qk.assets, so uploads, edits and live media events refresh it. */
export function useMediaStats() {
  const p = useProject()
  return useQuery({ queryKey: mk.stats(p.pid, p.ds), queryFn: () => mediaApi(p.papi.base, p.ds).stats() })
}

/** TES-546: the folder tree. Under qk.assets, so uploads, moves and live media events refresh the counts. */
export function useFolders(enabled = true) {
  const p = useProject()
  return useQuery({ queryKey: mk.folders(p.pid, p.ds), queryFn: () => mediaApi(p.papi.base, p.ds).folders(), enabled })
}

export function useInvalidateMedia() {
  const p = useProject()
  const qc = useQueryClient()
  return () => qc.invalidateQueries({ queryKey: qk.assets(p.pid, p.ds) })
}
