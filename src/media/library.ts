// WS-P: media library service. Listing with server-side filters and paging, asset detail (usage, URLs, EXIF, history),
// metadata updates, replace-and-repoint with the versions of a file and their restore (TES-545), bulk tag/update/delete
// (TES-542), ZIP download and client-made thumbnails. Shared by the HTTP
// routes (src/server/routes/media.ts) and the MCP tools (src/mcp/tools/media.ts).
import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import sharp from 'sharp'
import type { App } from '../server/context.ts'
import { systemCommit, type Ctx } from '../content/service.ts'
import { assertCommitInScope, hasWriteScope } from '../content/write-scope.ts' // TES-583
import { can, type Access, assertCan } from '../auth/permissions.ts'
import { SepareError, badRequest } from '../lib/errors.ts'
import type { Obj } from '../lib/json.ts'
import type { Doc } from '../query/index.ts'
import { ASSET_TYPES } from '../schema/builtins.ts'
import { kindOf, matchesAccept, ASSET_KINDS, type AssetKind } from './kinds.ts'
import { normalizeAssetFields } from './fields.ts'
import { ingest, withTransformSlot, transformImage, blobLocalPath, forcedDeleteRefused, decoded } from './media.ts'
import { deliverySettings, uploadSettings, type MediaSettings } from './settings.ts' // QQ
import { presetUrls, transformSettings } from './presets.ts' // TES-543
import { ensureHash, isHashable, projectHashes, libraryImages, nearDuplicateIds, similarTo, DEFAULT_MAX_DISTANCE, MAX_DISTANCE_LIMIT } from './similar.ts'
import { aiTags } from './ai-tags.ts' // TES-549
import { deliveryTransform, isAnimated } from './optimize.ts' // QQ
import { sniff } from './detect.ts'
import { assetAlt } from '../query/image-alt.ts' // RR
import { parseExif, type ExifSummary } from './exif.ts'
import { assetUploaders } from './uploads.ts'
import { computeRect } from '../../sdk/image.js'
import { readPaging, pageInfo, refuseOffsetPaging, type Paging } from '../lib/paging.ts' // TES-539
import { assetFolders, type Tree } from './folders.ts' // TES-546
import { isPrivateLibraryFile, ownVisibility } from '../content/visibility.ts'
import { assertMayOpen, fileVisibility, followFile, parseVisibility, privateFolders, seesPrivate, stampAsset, withOwnVisibility } from './visibility.ts' // TES-982
import { visibilityEffect, type VisibilityEffect } from './visibility-plan.ts'
import { publicCopies } from './private.ts'
import type { Visibility } from '../forms/types.ts'
import { zipNames, zipStream, MAX_ZIP_BYTES, MAX_ZIP_ENTRIES, type ZipEntry } from './zip.ts'
import { nowIso } from '../lib/ids.ts'
import { assetEventGroup } from '../webhooks/assets.ts' // TES-544
import { chainIds, earlierVersions, headOf, versionIds } from './versions.ts' // TES-545
import { needTraffic, trafficFor, type LibraryTraffic } from './traffic.ts' // TES-983
import { documentTitle } from '../schema/title.ts'
import type { TypeDef } from '../schema/types.ts'
import { baseOf } from '../lib/names.ts'
import { authorLabels } from '../identity/author-label.ts' // 0.121
import { approvalFor, isAiTag, requiresHumanReview, writeTag } from '../ai/provenance.ts'

/** TES-539: the sort keys of the library list (the paging contract: `sort` and `order`; default newest first). */
export const SORTS = ['created', 'name', 'size', 'requests'] as const
export type Sort = typeof SORTS[number]
/** The page size of the library list: default 50, at most 200. */
export const LIST_PAGE = { defaultPageSize: 20, maxPageSize: 200 } // 0.121 (SIZE-5): 20 rows by default

interface ListQuery {
  kind?: AssetKind[]
  mime?: string[]
  tags?: string[]
  uploader?: string[]
  /** TES-983: `unrequested`: documents use the file and nobody but the Studio asked for it in 90 days (needs the traffic: ./traffic.ts). */
  usage?: 'used' | 'unused' | 'unrequested'
  /** RR: image assets with or without alt text in the default language (other kinds never match). */
  alt?: 'missing' | 'present'
  from?: string
  to?: string
  q?: string
  /** A field's accept list ("image/*,.pdf"): only matching assets. */
  accept?: string
  /** TES-548: only images that look like this asset (near-duplicates of it). */
  similarTo?: string
  /** TES-548: only images that have a near-duplicate in the dataset. */
  duplicates?: boolean
  /** TES-549: only images with AI tag suggestions waiting. */
  suggested?: boolean
  /** TES-546: a folder (id, path or "root" for the top level); `subfolders` also lists the folders below it. */
  folder?: string
  subfolders?: boolean
  /** TES-982: private files (own or because of a folder), or public ones. */
  visibility?: Visibility
  /** TES-545: "all" also lists earlier versions of replaced files (by default only the file in use). */
  versions?: 'current' | 'all'
  /** TES-539: page, pageSize, sort and order (src/lib/paging.ts). */
  paging: Paging & { sort: Sort }
}

/** RR: an image asset without alt text in the project's default language (the "Missing alt text" filter, the Storage overview). */
export function missingAlt(d: Obj, env: { defaultLocale?: string; fallbacks?: Record<string, string[]> }): boolean {
  return d._type === 'separe.imageAsset' && assetAlt(d, env.defaultLocale, env) === null
}

type Facet = 'visibility' | 'kind' | 'tags' | 'uploader' | 'usage' | 'mime' | 'alt' | 'duplicates' | 'suggested'

export interface Uploader { id: string; kind: 'user' | 'token' | 'system'; name: string }
export type LibraryAsset = Doc & { kind: AssetKind; usageCount: number; uploadedBy: Uploader | null; /** TES-549: tags AI suggested for the image, waiting for an editor */ suggestedTags?: string[]
  /** TES-983: requests of the last 90 days, in a list sorted or filtered by them. */
  requests?: number
  /** TES-982: who may open the file, its own state, and the folder that makes it private (null: no folder does). */
  visibility: Visibility; ownVisibility: Visibility; privateBecauseOf: { id: string; name: string } | null
  /** TES-982: public datasets with the same file as a public one: the address of a private file stays open there. */
  publicCopies?: string[] }

/** The aspect ratio of an asset's dimensions, if known. */
const aspectOf = (d: Obj) => ((d.metadata as Obj | undefined)?.dimensions as { aspectRatio?: number } | undefined)?.aspectRatio
const bad = (message: string, hint?: string) => new SepareError(400, 'bad_request', message, { hint })
const isAsset = (d: Doc | undefined): d is Doc => !!d && ASSET_TYPES.has(d._type) && d.private !== true
/** Library assets only (private files are never part of a library chain). */
const libraryGet = (raw: Map<string, Doc>) => (id: string) => { const d = raw.get(id); return isAsset(d) ? d : undefined }
const notCurrent = (id: string, current: string, what: string) => new SepareError(409, 'not_current_version', `${id} is an earlier version; ${current} is the file in use`,
  { details: { id, current }, hint: `${what} with id "${current}" (versions in get_asset lists the versions of a file)` })

/** Inclusive date bounds: "2026-11-06" → the whole UTC day; full ISO timestamps are used as given. */
export function parseDateBound(v: string | undefined, end: boolean): number | undefined {
  if (!v) return undefined
  const day = /^\d{4}-\d{2}-\d{2}$/.test(v)
  const t = Date.parse(day ? `${v}T${end ? '23:59:59.999' : '00:00:00.000'}Z` : v)
  if (Number.isNaN(t)) throw bad(`Invalid date "${v}"`, 'Use YYYY-MM-DD or an ISO 8601 timestamp, e.g. 2026-11-01 or 2026-11-01T00:00:00Z')
  return t
}

const list = (v: unknown): string[] | undefined => {
  if (v == null || v === '') return undefined
  const arr = (Array.isArray(v) ? v : String(v).split(',')).map((s) => String(s).trim()).filter(Boolean)
  return arr.length ? arr : undefined
}

/** Parse list filters from a query string or MCP arguments (arrays or comma-separated strings). */
export function parseListQuery(src: Record<string, unknown>): ListQuery {
  refuseOffsetPaging(src) // TES-539: page / pageSize only
  const kind = list(src.kind)
  for (const k of kind ?? []) if (!(ASSET_KINDS as readonly string[]).includes(k)) throw bad(`Unknown kind "${k}"`, `Kinds: ${ASSET_KINDS.join(', ')}`)
  const usage = src.usage === 'used' || src.usage === 'unused' || src.usage === 'unrequested' ? src.usage : undefined
  if (src.usage && !usage && src.usage !== 'all') throw badRequest('usage must be used, unused, unrequested or all')
  const alt = src.alt === 'missing' || src.alt === 'present' ? src.alt : undefined
  if (src.alt && !alt && src.alt !== 'all') throw bad('alt must be missing, present or all', 'alt=missing lists images without alt text in the default language')
  if (src.versions && src.versions !== 'current' && src.versions !== 'all') throw bad('versions must be current or all', 'versions=all also lists the earlier versions of replaced files')
  return {
    versions: src.versions === 'all' ? 'all' : 'current', visibility: src.visibility === 'all' ? undefined : parseVisibility(src.visibility),
    kind: kind as AssetKind[] | undefined, mime: list(src.mime), tags: list(src.tag ?? src.tags), uploader: list(src.uploader), usage, alt,
    from: src.from ? String(src.from) : undefined, to: src.to ? String(src.to) : undefined, q: src.q || src.search ? String(src.q ?? src.search) : undefined,
    accept: src.accept ? String(src.accept) : undefined,
    similarTo: src.similarTo ? String(src.similarTo) : undefined, duplicates: src.duplicates === true || src.duplicates === 'true' || src.duplicates === '1' || undefined, // TES-548
    suggested: src.suggested === true || src.suggested === 'true' || src.suggested === '1' || undefined,
    folder: src.folder === undefined || src.folder === null || src.folder === '' ? undefined : String(src.folder),
    subfolders: src.subfolders === true || src.subfolders === 'true' || src.subfolders === '1',
    paging: readPaging(src, { sorts: SORTS, defaultSort: 'created', defaultOrder: src.sort === 'name' ? 'asc' : 'desc', ...LIST_PAGE }), // A–Z unless order says otherwise
  }
}

/** Title of a referencing document for usage lists (TES-631: the shared title, else its slug). */
function usageTitle(type: TypeDef | undefined, d: Doc, locale: string): string | null {
  const title = documentTitle(type, d, locale, { max: 200 })
  if (title) return title
  const slug = (d.slug as Obj | undefined)?.current
  return typeof slug === 'string' ? slug : null
}

/** Deep copy of a document with every reference to `from` pointed at `to`. */
export function repoint<T>(v: T, from: string, to: string): T {
  if (Array.isArray(v)) return v.map((x) => repoint(x, from, to)) as T
  if (v && typeof v === 'object') {
    const out: Obj = {}
    for (const [k, x] of Object.entries(v as Obj)) out[k] = k === '_ref' && x === from ? to : repoint(x, from, to)
    return out as T
  }
  return v
}

/** TES-230: `left,top,width,height` for an image asset's default crop/hotspot at a target size; null when it is the whole image. */
function defaultRect(d: Obj, w?: number, h?: number): string | null {
  const dims = (d.metadata as Obj | undefined)?.dimensions as { width?: number; height?: number } | undefined
  if (!dims?.width || !dims.height || (!d.hotspot && !d.crop)) return null
  const rect = computeRect({ asset: { width: dims.width, height: dims.height }, crop: { top: 0, bottom: 0, left: 0, right: 0, ...(d.crop as Obj) }, hotspot: { x: 0.5, y: 0.5, width: 1, height: 1, ...(d.hotspot as Obj) } } as never, w, h)
  if (rect.left === 0 && rect.top === 0 && rect.width === dims.width && rect.height === dims.height) return null
  return `${rect.left},${rect.top},${rect.width},${rect.height}`
}

/** TES-542: the fields update_assets sets on many assets at once (besides addTags and removeTags). */
export const BULK_FIELDS = ['creditLine', 'license', 'source'] as const

/** TES-545: one version of a file: the current asset, an earlier one, or one that was deleted (only its id is known). */
export interface AssetVersion {
  _id: string
  current: boolean
  deleted: boolean
  originalFilename?: string | null
  mimeType?: string | null
  size?: number | null
  dimensions?: Obj | null
  url?: string | null
  thumbnail?: string | null
  createdAt?: string | null
  /** When a newer file took its place (null for the current version). */
  replacedAt?: string | null
}

const COPY_FIELDS = ['title', 'altText', 'altTextI18n', 'description', 'tags', 'creditLine', 'source', 'license', 'hotspot', 'crop'] as const
/** TES-230: the default hotspot/crop only exist on images. */
const IMAGE_ONLY = new Set(['hotspot', 'crop'])
const exifCache = new Map<string, ExifSummary | null>()

const byTraffic = (q: ListQuery) => q.usage === 'unrequested' || q.paging.sort === 'requests'

class MediaLibrary {
  app: App
  constructor(app: App) { this.app = app }

  /** content:read on the dataset (the library is a Studio/agent view; files themselves stay public by URL). */
  needRead(ctx: Ctx) {
    if (ctx.access.principal.kind === 'anonymous') throw new SepareError(401, 'unauthorized', 'Send a token or sign in to browse the media library')
    assertCan(ctx.access, 'content:read', ctx.ds.name)
  }
  needWrite(ctx: Ctx) {
    if (ctx.access.principal.kind === 'anonymous') throw new SepareError(401, 'unauthorized', 'Send a token or sign in')
    assertCan(ctx.access, 'assets:write', ctx.ds.name)
  }

  /** Every library file, also private ones the caller may not see: for writes that must not miss any (a folder's delete). */
  every(ctx: Ctx): Doc[] {
    const out: Doc[] = []
    for (const d of this.app.store.load(ctx.ds).values()) if (isAsset(d)) out.push(d)
    return out
  }

  /** The library files the caller sees. TES-982: a token without the grant for private files does not see them. */
  assets(ctx: Ctx): Doc[] {
    const all = this.every(ctx)
    return seesPrivate(ctx) ? all : all.filter((d) => !isPrivateLibraryFile(d))
  }

  get(ctx: Ctx, id: string): Doc {
    const d = this.app.store.load(ctx.ds).get(id)
    if (!isAsset(d) || (isPrivateLibraryFile(d) && !seesPrivate(ctx))) { // TES-982: unknown to a token without the grant
      // The hint follows the id's prefix only (never whether a private file exists).
      const hint = id.startsWith('private-') ? 'Private files are not in the media library: list_other_files lists them (a person deletes them in Media › Attachments) (DELETE /assets/<dataset>/<id> deletes one you can read)'
        : 'Asset ids look like image-<sha1>-<w>x<h>-<ext> or file-<sha1>-<ext>; list them with GET /assets/<dataset> or list_assets'
      throw new SepareError(404, 'not_found', `Asset ${id} not found`, { hint })
    }
    return d
  }

  /** Referencing documents as raw ids the principal may read (drafts and published). */
  referrers(ctx: Ctx, id: string): string[] {
    const raw = this.app.store.load(ctx.ds)
    return this.app.content.referrers(ctx.ds, id).filter((s) => baseOf(s) !== id && this.app.content.canRead(ctx, raw.get(s)))
  }
  usageCount(ctx: Ctx, id: string): number { return new Set(this.referrers(ctx, id).map(baseOf)).size }

  #uploaderNames(ctx: Ctx): (author: string | undefined) => Uploader | null {
    const label = authorLabels(this.app, ctx.project.id, { email: true }) // 0.121: the one author resolver
    return (author) => (author ? label(author) : null)
  }

  decorate(ctx: Ctx, docs: Doc[], uploaders = assetUploaders(this.app.admin.db, ctx.ds.id)): LibraryAsset[] {
    const name = this.#uploaderNames(ctx)
    const suggested = aiTags(this.app).suggestions(ctx.ds.id)
    let tree: Tree | undefined
    const shown = (d: Doc) => { // TES-982
      const v = fileVisibility(d)
      const by = v.inherited && typeof d.folder === 'string' ? (tree ??= assetFolders(this.app).tree(ctx)).closedBy(d.folder) : undefined
      const copies = v.visibility === 'private' ? publicCopies(this.app, ctx.project.id, String(d.assetId ?? '')) : []
      return { visibility: v.visibility, ownVisibility: v.ownVisibility, privateBecauseOf: by ? { id: by.id, name: by.name } : null, ...(copies.length ? { publicCopies: copies } : {}) }
    }
    return docs.map((d) => ({ ...d, ...shown(d), kind: kindOf(String(d.mimeType)), usageCount: this.usageCount(ctx, d._id), uploadedBy: name(uploaders.get(d._id)), ...(suggested.has(d._id) ? { suggestedTags: suggested.get(d._id) } : {}) }))
  }

  /** The list with what it needs of the files' traffic (the sort by requests, the files nobody asks for). */
  async listWithTraffic(ctx: Ctx, q: ListQuery) {
    this.needRead(ctx)
    return this.list(ctx, q, byTraffic(q) ? await needTraffic(this.app, ctx).library(this.app, ctx) : null)
  }
  list(ctx: Ctx, q: ListQuery, traffic: LibraryTraffic | null = null) {
    this.needRead(ctx)
    if (byTraffic(q) && !traffic) throw new Error('This list needs the traffic of the files: use listWithTraffic')
    const from = parseDateBound(q.from, false), to = parseDateBound(q.to, true)
    const uploaders = assetUploaders(this.app.admin.db, ctx.ds.id)
    const every = this.assets(ctx)
    // TES-545: an earlier version of a replaced file shows in the Versions of the file in use, not as a file of its own.
    const versions = q.versions === 'all' ? null : versionIds(every, libraryGet(this.app.store.load(ctx.ds)))
    const all = versions ? every.filter((d) => !versions.has(d._id)) : every
    const usage = new Map(all.map((d) => [d._id, this.usageCount(ctx, d._id)]))
    const terms = (q.q ?? '').toLowerCase().split(/\s+/).filter(Boolean)
    const tagSet = q.tags?.map((t) => t.toLowerCase())
    const mimes = q.mime?.map((m) => m.toLowerCase())
    const env = { defaultLocale: ctx.project.settings.i18n.defaultLanguage, fallbacks: ctx.project.settings.i18n.fallbacks }
    const noAlt = (d: Doc) => missingAlt(d as Obj, env)
    // TES-548: near-duplicates among the library's images (only when the "Near-duplicates" filter asks; then also its
    // facet), and the images that look like one asset (similarTo; the list keeps its sort).
    const dups = q.duplicates ? nearDuplicateIds(this.app, ctx, all) : null
    const suggested = aiTags(this.app).suggestions(ctx.ds.id)
    let like: Set<string> | null = null
    if (q.similarTo) {
      const target = this.get(ctx, q.similarTo)
      like = new Set(similarTo(this.app, ctx, isHashable(target) ? this.hashOf(ctx, target) : '', all, { exclude: target._id, limit: 100 }).map((x) => x._id))
    }
    // TES-983: how often each file was asked for. An earlier version counts with the file in use.
    const get = libraryGet(this.app.store.load(ctx.ds))
    const withVersions = (d: Doc) => [d, ...earlierVersions(get, d)]
    const requests = traffic && new Map(all.map((d) => [d._id, traffic.requests(withVersions(d))]))
    // Only files that were there the whole period; nothing is said before anything is recorded.
    const old = traffic ? Date.now() - traffic.days * 86400_000 : 0
    const unrequested = traffic && q.usage === 'unrequested' ? new Set(!traffic.since ? [] : all.filter((d) => usage.get(d._id)! > 0 && Date.parse(String(d._createdAt)) < old && traffic.quiet(withVersions(d))).map((d) => d._id)) : null
    const inFolder = q.folder === undefined ? undefined : assetFolders(this.app).filter(ctx, q.folder, !!q.subfolders) // TES-546
    const match = (d: Doc, skip?: Facet) => {
      if (inFolder && !inFolder(d)) return false
      if (like && !like.has(d._id)) return false
      if (skip !== 'duplicates' && dups && !dups.has(d._id)) return false
      if (skip !== 'visibility' && q.visibility && isPrivateLibraryFile(d) !== (q.visibility === 'private')) return false // TES-982
      if (skip !== 'suggested' && q.suggested && !suggested.has(d._id)) return false
      const mime = String(d.mimeType ?? '').toLowerCase()
      if (skip !== 'kind' && q.kind && !q.kind.includes(kindOf(mime))) return false
      if (skip !== 'mime' && mimes && !mimes.some((m) => (m.endsWith('/*') ? mime.startsWith(m.slice(0, -1)) : m === mime))) return false
      if (skip !== 'tags' && tagSet && !((d.tags as string[] | undefined) ?? []).some((t) => tagSet.includes(t.toLowerCase()))) return false
      if (skip !== 'uploader' && q.uploader && !q.uploader.includes(uploaders.get(d._id) ?? '')) return false
      if (skip !== 'usage' && q.usage && (unrequested ? !unrequested.has(d._id) : (usage.get(d._id)! > 0) !== (q.usage === 'used'))) return false
      if (skip !== 'alt' && q.alt && (d._type !== 'separe.imageAsset' || noAlt(d) !== (q.alt === 'missing'))) return false
      if (q.accept && !matchesAccept(d as Obj, q.accept)) return false
      if (from !== undefined || to !== undefined) {
        const t = Date.parse(String(d._createdAt))
        if (from !== undefined && t < from) return false
        if (to !== undefined && t > to) return false
      }
      if (terms.length) {
        const hay = [d._id, d.originalFilename, d.title, d.altText, d.description, d.mimeType, d.creditLine, ...((d.tags as string[]) ?? [])].filter(Boolean).join(' ').toLowerCase()
        if (!terms.every((t) => hay.includes(t))) return false
      }
      return true
    }
    const rows = all.filter((d) => match(d))
    const name = (d: Doc) => String(d.title || d.originalFilename || d._id).toLowerCase()
    // Ascending comparisons; `order` turns them around. Ties keep the id order in both directions.
    const cmp: Record<Sort, (a: Doc, b: Doc) => number> = {
      created: (a, b) => String(a._createdAt).localeCompare(String(b._createdAt)),
      name: (a, b) => name(a).localeCompare(name(b)),
      size: (a, b) => (Number(a.size) || 0) - (Number(b.size) || 0),
      requests: (a, b) => (requests?.get(a._id) ?? 0) - (requests?.get(b._id) ?? 0),
    }
    const pg = q.paging
    const dir = pg.order === 'asc' ? 1 : -1
    rows.sort((a, b) => cmp[pg.sort](a, b) * dir || a._id.localeCompare(b._id))
    const page = rows.slice(pg.offset, pg.offset + pg.pageSize)
    // Facets count every asset matching the other filters, so a filter menu shows what choosing an option yields.
    const count = <K extends string>(skip: Facet, key: (d: Doc) => K[]) => {
      const m = new Map<K, number>()
      for (const d of all) if (match(d, skip)) for (const k of key(d)) m.set(k, (m.get(k) ?? 0) + 1)
      return m
    }
    const nameOf = this.#uploaderNames(ctx)
    const facets = {
      kinds: Object.fromEntries(ASSET_KINDS.map((k) => [k, 0]).concat([...count('kind', (d) => [kindOf(String(d.mimeType))])])),
      mimeTypes: [...count('mime', (d) => [String(d.mimeType)])].sort((a, b) => b[1] - a[1]).map(([mime, n]) => ({ mime, count: n })),
      tags: [...count('tags', (d) => (d.tags as string[] | undefined) ?? [])].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 200).map(([tag, n]) => ({ tag, count: n })),
      uploaders: [...count('uploader', (d) => [uploaders.get(d._id) ?? ''])].filter(([id]) => id).map(([id, n]) => ({ ...nameOf(id)!, count: n })).sort((a, b) => b.count - a.count),
      usage: Object.fromEntries([...count('usage', (d) => [usage.get(d._id)! > 0 ? 'used' : 'unused'])]) as { used?: number; unused?: number },
      visibility: { public: 0, private: 0, ...Object.fromEntries(count('visibility', (d) => [isPrivateLibraryFile(d) ? 'private' : 'public'])) }, // TES-982
      altText: Object.fromEntries([...count('alt', (d) => (d._type === 'separe.imageAsset' ? [noAlt(d) ? 'missing' : 'present'] : []))]) as { missing?: number; present?: number },
      ...(suggested.size ? { suggestedTags: count('suggested', (d) => (suggested.has(d._id) ? ['yes'] : [])).get('yes') ?? 0 } : {}), // TES-549
      ...(dups ? { nearDuplicates: count('duplicates', (d) => (dups.has(d._id) ? ['yes'] : [])).get('yes') ?? 0 } : {}), // TES-548: with duplicates=1 only
    }
    const assets = this.decorate(ctx, page, uploaders)
    if (requests) for (const a of assets) a.requests = requests.get(a._id) ?? 0
    return { assets, ...pageInfo(pg, rows.length), facets,
      ...(traffic ? { traffic: { days: traffic.days, since: traffic.since, coveredDays: traffic.coveredDays, complete: traffic.complete } } : {}) }
  }

  async detail(ctx: Ctx, id: string, opts: { history?: boolean } = {}) {
    this.needRead(ctx)
    const d = this.get(ctx, id)
    const [asset] = this.decorate(ctx, [d])
    const raw = this.app.store.load(ctx.ds)
    const schema = this.app.schemas.get(ctx.project.id)
    const locale = ctx.project.settings.i18n.defaultLanguage
    const byBase = new Map<string, { id: string; type: string; typeTitle: string; title: string | null; draft: boolean; published: boolean }>()
    for (const src of this.referrers(ctx, id)) {
      const doc = raw.get(src)!
      const b = baseOf(src)
      const e = byBase.get(b) ?? { id: b, type: doc._type, typeTitle: schema.get(doc._type)?.title ?? doc._type, title: null, draft: false, published: false }
      const title = usageTitle(schema.get(doc._type), doc, locale)
      if (src.startsWith('drafts.')) { e.draft = true; e.title = title ?? e.title } else { e.published = true; e.title ??= title }
      byBase.set(b, e)
    }
    const documents = [...byBase.values()].sort((a, b) => (a.title ?? a.id).localeCompare(b.title ?? b.id))
    const out: Obj = { asset, kind: asset.kind, usage: { count: documents.length, documents }, urls: this.urls(d, ctx.project.settings.media) }
    if (d._type === 'separe.imageAsset') out.optimization = this.optimization(ctx, d) // QQ
    const exif = await this.exif(ctx, d)
    if (exif) {
      const { gps, ...rest } = exif
      // Location is personal data: only principals who can edit assets see it.
      const showGps = !!gps && can(ctx.access, 'assets:write', ctx.ds.name)
      out.exif = showGps ? exif : rest
      if (gps && !showGps) out.exifLocationHidden = true
    }
    // TES-548: library images that look like this one (a warning: flat graphics and gradients can look alike).
    if (isHashable(d)) out.similar = similarTo(this.app, ctx, await ensureHash(this.app, ctx.project.id, d), libraryImages(this.app, ctx), { exclude: d._id, limit: 12 })
    if (d.replaces) out.replaces = d.replaces
    if (d.replacedBy) out.replacedBy = d.replacedBy
    out.versions = this.versions(ctx, d) // TES-545
    // TES-983: who asked for it, for callers who read analytics (the module is on). Earlier versions count with it.
    const traffic = trafficFor(this.app, ctx)
    // The file does not wait for its numbers: without the analytics database it has none.
    if (traffic) try { out.traffic = await traffic.file(this.app, ctx, [d, ...earlierVersions(libraryGet(raw), d)]) } catch (e) { out.trafficUnavailable = (e as Error).message }
    if (opts.history !== false) {
      const name = this.#uploaderNames(ctx)
      out.history = this.app.store.history(ctx.ds, id, 50).map((r) => ({ rev: r.rev, kind: r.kind, createdAt: r.createdAt, author: name(r.author), agent: r.agent ?? null }))
    }
    return out
  }

  /** TES-549: drop AI tag suggestions of an image (some, or all of them); adding a suggested tag to the image does it too. */
  dismissTags(ctx: Ctx, id: string, tags?: string[]) {
    this.needWrite(ctx)
    return { id: this.get(ctx, id)._id, suggestedTags: aiTags(this.app).dismiss(ctx.ds.id, id, tags) }
  }

  /** The stored hash of an image ('' when it has none yet: the background job or ensureHash adds it). */
  hashOf(ctx: Ctx, d: Doc): string {
    return projectHashes(this.app.admin.db, ctx.project.id).get(String(d.assetId)) ?? ''
  }

  /**
   * TES-548: library images of the dataset that look like asset `id`, nearest first. `maxDistance` (bits of 128,
   * 0-32, default 12) sets how alike they must be. Hashes the image first when the background job has not yet.
   */
  async similar(ctx: Ctx, id: string, opts: { maxDistance?: number; limit?: number } = {}) {
    this.needRead(ctx)
    const d = this.get(ctx, id)
    if (d._type !== 'separe.imageAsset') throw new SepareError(400, 'not_an_image', `${id} is not an image`, { hint: 'Near-duplicates are found among raster images (JPEG, PNG, WebP, AVIF, GIF)' })
    const max = opts.maxDistance ?? DEFAULT_MAX_DISTANCE
    if (!Number.isFinite(max) || max < 0 || max > MAX_DISTANCE_LIMIT) throw bad(`maxDistance must be a number from 0 to ${MAX_DISTANCE_LIMIT}`, `Bits of the 128-bit hash that may differ; default ${DEFAULT_MAX_DISTANCE}. Lower finds closer copies only`)
    const limit = opts.limit ?? 20
    if (!Number.isFinite(limit) || limit < 1 || limit > 100) throw bad('limit must be a number from 1 to 100')
    const hash = isHashable(d) ? await ensureHash(this.app, ctx.project.id, d) : ''
    const similar = similarTo(this.app, ctx, hash, libraryImages(this.app, ctx), { exclude: d._id, maxDistance: max, limit })
    return { id: d._id, maxDistance: max, hashed: !!hash, ...(hash ? {} : { reason: d.extension === 'svg' ? 'svg' : 'no_detail' }), similar }
  }

  /**
   * Ready-made URLs: original, download, and transform presets for raster images. TES-543: the project's named presets
   * (`?preset=<name>`) come first; in a "presets only" project they are the only ones (the others need free parameters).
   */
  urls(d: Doc, media?: MediaSettings) {
    const url = String(d.url ?? '')
    const filename = String(d.originalFilename || `${d.assetId}.${d.extension}`)
    const served = !url.startsWith('/media/') && !!url
    const download = served ? `${url}?dl=${encodeURIComponent(filename)}` : url
    const out: Obj = { original: url, download }
    const raster = d._type === 'separe.imageAsset' && d.extension !== 'svg' && served
    // Animated images are served as uploaded at every image URL (transforms keep one frame): no presets, a note instead.
    if (raster && Number((d.metadata as Obj | undefined)?.frames ?? 1) > 1) {
      out.optimized = url
      out.original = `${url}?original=1`
      out.animated = 'Animated images are served as uploaded; transform parameters do not apply. Only fm=jpg, fm=pjpg or fm=png gives a still of the first frame (e.g. a poster).'
    } else if (raster) {
      // QQ: the plain URL is the optimized rendition (settings.media.delivery); ?original=1 is the stored file.
      out.optimized = url
      out.original = `${url}?original=1`
      // TES-230: presets honour the asset's default crop and hotspot, with the SDK's math (an image field that sets
      // neither gets the same URLs from createImageUrlBuilder when the asset is dereferenced).
      const r = (w?: number, h?: number) => { const rect = defaultRect(d, w, h); return rect ? `rect=${rect}&` : '' }
      const named = presetUrls(url, media)
      out.presets = transformSettings(media).mode === 'presets' ? named : {
        ...named,
        thumbnail: `${url}?${r(400, 400)}w=400&h=400&fit=crop&auto=format`,
        medium: `${url}?${r(1200)}w=1200&auto=format&fit=max`, // fit=max: a smaller image is not enlarged
        large: `${url}?${r(2400)}w=2400&auto=format&fit=max`,
        social: `${url}?${r(1200, 630)}w=1200&h=630&fit=crop&fm=jpg`,
        webp: `${url}?${r()}fm=webp&q=80`,
        ...named,
      }
      if (Object.keys(named).length) out.namedPresets = Object.keys(named)
    }
    const thumb = (d.metadata as Obj | undefined)?.thumbnail as Obj | undefined
    if (thumb?.url) out.thumbnail = thumb.url
    return out
  }

  /**
   * QQ: what image optimization did and does for one image (the asset detail's Optimization block). `upload` is null
   * while settings.media.upload.resize is off, `delivery` null while settings.media.delivery.optimize is off.
   */
  optimization(ctx: Ctx, d: Doc) {
    const media = ctx.project.settings.media
    const up = uploadSettings(media), del = deliverySettings(media)
    const meta = (d.metadata ?? {}) as Obj
    const dims = (meta.dimensions ?? {}) as { width?: number; height?: number }
    const longEdge = Math.max(dims.width ?? 0, dims.height ?? 0)
    const optimized = meta.optimized as { from: Obj; to: Obj } | undefined
    const never = d.extension === 'svg' ? 'svg' : d.extension === 'gif' ? 'gif' : Number(meta.frames ?? 1) > 1 ? 'animated' : null
    let upload: Obj | null = null
    if (up.resize) {
      if (optimized) upload = { state: 'optimized', from: optimized.from, to: optimized.to }
      else if (never) upload = { state: 'never', reason: never }
      else if (longEdge <= up.maxDimension) upload = { state: 'within', maxDimension: up.maxDimension }
      else upload = { state: 'notOptimized', reason: 'before', maxDimension: up.maxDimension, longEdge }
    }
    return {
      upload,
      canOptimize: upload?.state === 'notOptimized' && can(ctx.access, 'assets:write', ctx.ds.name),
      delivery: del.optimize && d.extension !== 'svg' ? { maxDimension: del.maxDimension, quality: del.quality } : null,
    }
  }

  /** The stored file of an image on local disk (downloaded into the cache first on S3). */
  /** TES-830: the stored bytes of an asset the caller may read (an image chosen as a brand image). */
  async bytes(ctx: Ctx, id: string): Promise<{ doc: Doc; bytes: Uint8Array }> {
    this.needRead(ctx)
    const doc = this.get(ctx, id)
    return { doc, bytes: new Uint8Array(readFileSync(await this.#storedPath(ctx, doc))) }
  }

  async #storedPath(ctx: Ctx, d: Doc): Promise<string> {
    const path = await blobLocalPath(this.app.blobs, this.app.blobKey(ctx.project.id, String(d.path)))
    if (!path) throw new SepareError(404, 'not_found', `The file of ${d._id} is missing`, { hint: 'Upload it again or replace the file' })
    return path
  }

  /**
   * QQ: what websites receive from the plain image URL for a typical browser (AVIF, else WebP): format, size and
   * dimensions of the cached rendition (made now when it is not cached yet), next to the stored file's size.
   */
  async rendition(ctx: Ctx, id: string) {
    const d = this.get(ctx, id)
    if (d._type !== 'separe.imageAsset') throw new SepareError(400, 'not_an_image', `${id} is not an image`, { hint: 'Only image assets have delivery renditions' })
    const del = deliverySettings(ctx.project.settings.media)
    if (!del.optimize) throw new SepareError(409, 'optimization_disabled', 'Optimized delivery is off for this project', { hint: 'Plain image URLs serve the stored file. Turn it on with settings.media.delivery.optimize: true (Settings › Media)' })
    const path = await this.#storedPath(ctx, d)
    const ext = String(d.extension)
    const originalSize = Number(d.size ?? 0)
    if (ext === 'svg' || await isAnimated(path, ext)) return { format: ext, original: true, size: originalSize, originalSize, width: null, height: null, reason: ext === 'svg' ? 'svg' : 'animated' }
    const out = await transformImage(path, ext, deliveryTransform(del, 'image/avif,image/webp,*/*'), this.app.cacheDir, { maxCacheBytes: this.app.config.imageCacheMb * 1024 * 1024 })
    const m = await sharp(out.path).metadata()
    const size = statSync(out.path).size
    // The route serves the stored file when the rendition would not be smaller (src/server/routes/delivery.ts).
    if (size >= originalSize) {
      const dims = ((d.metadata as Obj)?.dimensions ?? {}) as Obj
      return { format: ext === 'jpg' ? 'jpeg' : ext, original: true, size: originalSize, originalSize, width: dims.width ?? null, height: dims.height ?? null, reason: 'smaller' }
    }
    return { format: out.contentType.replace('image/', ''), original: false, size, originalSize, width: m.width ?? null, height: m.height ?? null, maxDimension: del.maxDimension, quality: del.quality }
  }

  /**
   * QQ: apply the upload optimization to an image stored before it existed (or before the limit was lowered): the stored
   * file is re-ingested through replace(), so the result is a new asset (ids are content hashes) that inherits the
   * metadata, hotspot and crop, every reference is repointed, and the old asset is removed. dryRun returns the plan.
   */
  async optimize(ctx: Ctx, id: string, opts: { dryRun?: boolean } = {}) {
    this.needWrite(ctx)
    const d = this.get(ctx, id)
    if (!uploadSettings(ctx.project.settings.media).resize) {
      throw new SepareError(409, 'optimization_disabled', 'Resizing on upload is off for this project', { hint: 'Turn it on with settings.media.upload.resize: true (Settings › Media), then optimize the image' })
    }
    const state = d._type === 'separe.imageAsset' ? (this.optimization(ctx, d).upload as Obj | null) : null
    if (state?.state !== 'notOptimized') {
      const why = !state ? 'Only raster images can be optimized' : state.state === 'optimized' ? 'The image was optimized on upload'
        : state.state === 'within' ? `The image is within the limit (${state.maxDimension} px)` : 'Animated images, GIF and SVG are never changed'
      throw new SepareError(409, 'nothing_to_optimize', why, { details: { id, state: state?.state ?? null }, hint: 'Nothing to do: optimize is for images over settings.media.upload.maxDimension that were stored before optimization' })
    }
    const bytes = new Uint8Array(readFileSync(await this.#storedPath(ctx, d)))
    try {
      return await this.replace(ctx, id, bytes, { filename: d.originalFilename ? String(d.originalFilename) : undefined, scope: 'all', deleteOld: true, dryRun: opts.dryRun })
    } catch (e) {
      if (e instanceof SepareError && e.code === 'replace_same_file') throw new SepareError(409, 'nothing_to_optimize', 'A smaller file would not be smaller in bytes', { details: { id }, hint: 'The stored file is already compact; plain image URLs still serve an optimized rendition' })
      throw e
    }
  }

  async exif(ctx: Ctx, d: Doc): Promise<ExifSummary | undefined> {
    if (d._type !== 'separe.imageAsset' || ['svg', 'gif'].includes(String(d.extension))) return undefined
    const key = String(d.assetId)
    if (exifCache.has(key)) return exifCache.get(key) ?? undefined
    let summary: ExifSummary | undefined
    // WS-S (S-39): uploads since 0.3 carry a GPS-free summary; the stored file has no EXIF left to read.
    const stored = (d.metadata as Obj | undefined)?.exif as ExifSummary | undefined
    if (stored && typeof stored === 'object') return stored
    try {
      const path = this.app.blobs.path(this.app.blobKey(ctx.project.id, String(d.path)))
      summary = parseExif((await sharp(path, { limitInputPixels: 100e6 }).metadata()).exif)
    } catch { /* blob missing or unreadable */ }
    if (exifCache.size > 1000) exifCache.delete(exifCache.keys().next().value!)
    exifCache.set(key, summary ?? null)
    return summary
  }

  update(ctx: Ctx, id: string, patch: Obj, opts: { dryRun?: boolean } = {}) {
    this.needWrite(ctx)
    this.get(ctx, id)
    const fields = normalizeAssetFields(Object.fromEntries(Object.entries(patch ?? {}).filter(([k]) => (COPY_FIELDS as readonly string[]).includes(k))))
    const unknown = Object.keys(patch ?? {}).filter((k) => !(COPY_FIELDS as readonly string[]).includes(k) && k !== 'dataset' && k !== 'id')
    if (unknown.length) throw new SepareError(400, 'invalid_asset_field', `Not editable: ${unknown.join(', ')}`, { details: { fields: unknown }, hint: `Editable: ${COPY_FIELDS.join(', ')}${unknown.includes('folder') ? '. Move assets into a folder with update_assets { ids, folder } (POST /assets/<dataset>/bulk { action: "update" })' : ''}` })
    const imageOnly = Object.keys(fields).filter((k) => IMAGE_ONLY.has(k))
    if (imageOnly.length && this.get(ctx, id)._type !== 'separe.imageAsset') {
      throw new SepareError(400, 'invalid_asset_field', `${imageOnly.join(' and ')} can only be set on images`, { details: { fields: imageOnly }, hint: 'Hotspot and crop are image settings; remove them from the update' })
    }
    if (!Object.keys(fields).length) throw bad('Nothing to update', `Send one of: ${COPY_FIELDS.join(', ')}`)
    const set: Obj = {}, unset: string[] = []
    for (const [k, v] of Object.entries(fields)) { if (v === null) unset.push(k); else set[k] = v }
    const r = this.app.content.mutate(ctx, [{ patch: { id, ...(Object.keys(set).length ? { set } : {}), ...(unset.length ? { unset } : {}) } }], { dryRun: opts.dryRun, returnDocuments: !!opts.dryRun })
    // A dry run answers with the asset as it would be (nothing is written, so there is no transaction).
    const after = opts.dryRun ? (r.documents?.find((d) => d._id === id) as Doc | undefined) ?? this.get(ctx, id) : this.get(ctx, id)
    return { asset: this.decorate(ctx, [after])[0], changed: Object.keys(fields).sort(), transactionId: opts.dryRun ? null : r.transactionId, dryRun: !!opts.dryRun }
  }

  /**
   * The documents that reference `from`, rewritten to reference `to` (TES-545: shared by replace and restore). scope
   * "all" rewrites drafts and published documents; "drafts" only drafts, creating one for a published-only document.
   * Refused when a document outside the caller's read scope uses the file.
   */
  #repointPlan(ctx: Ctx, from: string, to: string, scope: 'all' | 'drafts') {
    if (scope !== 'all' && scope !== 'drafts') throw badRequest('scope must be "all" or "drafts"')
    const raw = this.app.store.load(ctx.ds)
    const refs = this.app.content.referrers(ctx.ds, from).filter((s) => baseOf(s) !== from)
    const hidden = refs.filter((s) => !this.app.content.canRead(ctx, raw.get(s)))
    if (hidden.length) throw new SepareError(403, 'forbidden', `The asset is used by ${hidden.length} document(s) outside your read scope`, { details: { required: 'content:read' }, hint: 'Ask an admin to replace it' })
    const mutations: Obj[] = []
    const touched: { id: string; type: string; draft: boolean }[] = []
    for (const b of [...new Set(refs.map(baseOf))]) {
      const draft = raw.get(`drafts.${b}`), pub = raw.get(b)
      const targets: Doc[] = []
      if (scope === 'all') targets.push(...[draft, pub].filter((x): x is Doc => !!x && refs.includes(x._id)))
      else if (draft) { if (refs.includes(draft._id)) targets.push(draft) } else if (pub) targets.push({ ...pub, _id: `drafts.${b}` })
      for (const t of targets) {
        const { _rev, _createdAt, _updatedAt, _originalId, ...doc } = repoint(t, from, to) as Obj
        mutations.push({ createOrReplace: doc })
        touched.push({ id: String(doc._id), type: t._type, draft: String(doc._id).startsWith('drafts.') })
      }
    }
    return { mutations, touched, ...this.#access(ctx, touched, scope, mutations) }
  }

  /**
   * TES-547: may the caller change these documents? A draft needs content:write on its type, a published document
   * content:publish. Checked before anything is uploaded, so a refused replace leaves no file behind; a dry run says it.
   */
  #access(ctx: Ctx, touched: { id: string; type: string; draft: boolean }[], scope: 'all' | 'drafts', mutations: Obj[]) {
    const needs = [...new Set(touched.map((t) => (t.draft ? 'content:write' : 'content:publish')))].sort()
    // TES-583: a write limit that keeps the save out says so before the upload; the pipeline asks again.
    const limited = touched.length && hasWriteScope(ctx.access) ? this.#outsideScope(ctx, touched, mutations) : []
    if (limited.length) {
      return { needs, allowed: false as const, required: 'write_scope', denied: limited,
        hint: 'Your role or token may change only some documents or fields, and the file is used outside them. Ask someone without that limit to replace the file' }
    }
    const denied = touched.filter((t) => !can(ctx.access, t.draft ? 'content:write' : 'content:publish', ctx.ds.name, t.type))
    if (!denied.length) {
      // An agent's change of a published document of a type with ai.requireHumanReview is refused by the write
      // pipeline (409 human_review_required): say so in the plan, so a dry run does not promise what the save refuses.
      const schema = this.app.schemas.get(ctx.project.id)
      const tag = writeTag(ctx.access)
      const review = isAiTag(tag) && !approvalFor(tag) ? touched.filter((t) => !t.draft && requiresHumanReview(schema.get(t.type))) : []
      // TES-584: and published documents a review rule covers change in their drafts, then ask for the review.
      const covered = review.length ? [] : touched.filter((t) => !t.draft && this.app.reviews.covering(ctx, t.type).length)
      if (covered.length) {
        return { needs, allowed: false as const, required: 'review', denied: covered.map((t) => t.id),
          hint: `${[...new Set(covered.map((t) => t.type))].join(', ')} documents are published only after a review: use scope "drafts", then request the review of each draft` }
      }
      if (!review.length) return { needs, allowed: true as const }
      return { needs, allowed: false as const, required: 'human_review', denied: review.map((t) => t.id),
        hint: `${[...new Set(review.map((t) => t.type))].join(', ')} documents are published only after a person's review: use scope "drafts" (each document changes when a person publishes it)` }
    }
    const publish = denied.some((t) => !t.draft)
    const hint = publish && scope === 'all' ? 'Scope "all" changes published documents, which needs content:publish: use scope "drafts" (each document changes when it is published) or ask someone who may publish'
      : `You may not edit ${[...new Set(denied.map((t) => t.type))].join(', ')} documents that use the file; ask someone who may`
    return { needs, allowed: false as const, required: publish ? 'content:publish' : 'content:write', denied: denied.map((t) => t.id), hint }
  }

  /** TES-583: the versions a write scope keeps the caller from changing. */
  #outsideScope(ctx: Ctx, touched: { id: string }[], mutations: Obj[]): string[] {
    return touched.filter((t, i) => {
      try { assertCommitInScope(this.app.content, ctx, [mutations[i].createOrReplace as Doc], []); return false } catch (e) { if (e instanceof SepareError) return true; throw e }
    }).map((t) => t.id)
  }

  /** Refuse a plan the caller may not carry out (before an upload or a write). */
  #assertAllowed(p: { allowed: boolean; required?: string; denied?: string[]; hint?: string }) {
    if (p.allowed) return
    if (p.required === 'review') throw new SepareError(409, 'review_required', `${p.denied!.length} published document(s) that use the file are published only after a review`, { details: { documents: p.denied!.map((id) => ({ id })) }, hint: p.hint })
    if (p.required === 'human_review') {
      throw new SepareError(409, 'human_review_required', `${p.denied!.length} published document(s) that use the file are published only after a person's review`, { details: { rule: 'ai.requireHumanReview', documents: p.denied }, hint: p.hint })
    }
    if (p.required === 'write_scope') throw new SepareError(403, 'document_out_of_scope', `${p.denied!.length} document version(s) that use the file are outside what you may change`, { details: { documents: p.denied }, hint: p.hint })
    throw new SepareError(403, 'forbidden', `Missing permission: ${p.required} (for ${p.denied!.length} document version(s) that use the file)`, { details: { required: p.required, documents: p.denied }, hint: p.hint })
  }

  /**
   * TES-547: what a replace of the file in use would touch, before there is a new file (an AI edit checks this before it
   * pays a provider): { previousId, scope, documents, needs, allowed, hint? }.
   */
  planReplace(ctx: Ctx, id: string, scope: 'all' | 'drafts' = 'all') {
    this.needWrite(ctx)
    const old = this.get(ctx, id)
    const chain = chainIds(libraryGet(this.app.store.load(ctx.ds)), old)
    if (chain[0] !== id) throw notCurrent(id, chain[0], 'Replace the file in use')
    const { mutations: _m, touched, ...access } = this.#repointPlan(ctx, id, `${id}#new`, scope)
    return { previousId: id, scope, documents: touched, ...access, dryRun: true }
  }

  /** Commit the repointing mutations; on a failure the hint says what was already done. */
  #repoint(ctx: Ctx, mutations: Obj[], done: string, newAssetId: string): string | null {
    if (!mutations.length) return null
    try {
      return this.app.content.mutate(ctx, mutations as any).transactionId
    } catch (e) {
      if (e instanceof SepareError) {
        e.hint = `${e.hint ? e.hint.replace(/\.?$/, '. ') : ''}${done} Fix the documents or retry with scope "drafts".`
        e.details = { ...(typeof e.details === 'object' && e.details && !Array.isArray(e.details) ? e.details : { errors: e.details }), newAssetId }
      }
      throw e
    }
  }

  /** The metadata `to` takes from `from` where it has none (hotspot and crop only when the shape is the same). */
  #inherit(from: Doc, to: Doc, aspectRatioChanged: boolean): Obj {
    const inherited: Obj = {}
    for (const k of COPY_FIELDS) {
      if (IMAGE_ONLY.has(k) && aspectRatioChanged) continue // a focal point and crop drawn for another shape would be wrong
      const cur = to[k], prev = from[k]
      const empty = cur == null || cur === '' || (Array.isArray(cur) && !cur.length) || (typeof cur === 'object' && !Array.isArray(cur) && !Object.keys(cur as Obj).length)
      if (empty && prev != null) inherited[k] = prev
    }
    return inherited
  }

  /**
   * Replace an asset's file. Asset ids are content hashes, so new bytes mean a new asset: the new asset inherits the
   * metadata, and references are repointed in one transaction. scope "all" rewrites drafts and published documents
   * (published changes go live immediately; needs content:publish); scope "drafts" only touches drafts, creating a
   * draft for published-only documents, so the change goes live when each document is published. The new asset
   * records `replaces`, the old one `replacedBy` and `replacedAt`: the versions of the file (TES-545). Webhooks hear
   * one `asset.replaced` (TES-544). Anything that saves a changed file as a new version (an image editor) uses this.
   * TES-547: `metadata` sets fields on the new asset instead of inheriting them (the editor's transformed hotspot and
   * crop); null means "do not inherit this field".
   */
  async replace(ctx: Ctx, id: string, bytes: Uint8Array, opts: { filename?: string; scope?: 'all' | 'drafts'; deleteOld?: boolean; dryRun?: boolean; metadata?: Obj } = {}) {
    this.needWrite(ctx)
    const old = this.get(ctx, id)
    const scope = opts.scope ?? 'all'
    if (scope !== 'all' && scope !== 'drafts') throw badRequest('scope must be "all" or "drafts"')
    const kind = old._type === 'separe.imageAsset' ? 'image' : 'file'
    const prepared = await ingest(bytes, { kind, filename: opts.filename ?? String(old.originalFilename ?? ''), ...this.app.ingestOptions(ctx, kind) }) // QQ: the same options as the upload below
    const newId = String(prepared.doc._id)
    if (newId === id) throw new SepareError(409, 'replace_same_file', 'The new file is identical to the current one', { hint: 'Choose a different file' })
    // TES-545: a chain stays one line. Only the file in use is replaced; the bytes of one of its earlier versions make
    // that version current again (a restore); a file that is part of another file's versions is refused.
    const raw = this.app.store.load(ctx.ds), get = libraryGet(raw)
    const chain = chainIds(get, old)
    if (chain[0] !== id) throw notCurrent(id, chain[0], 'Replace the file in use')
    if (chain.includes(newId)) return this.restoreVersion(ctx, id, newId, { scope, dryRun: opts.dryRun })
    const existing = get(newId)
    if (existing && (typeof existing.replaces === 'string' || get(String(existing.replacedBy ?? '')))) {
      throw new SepareError(409, 'version_conflict', `The new file is already ${newId}, which belongs to the versions of another file`, { details: { id: newId }, hint: 'Upload a different file, or restore that file from its own Versions' })
    }
    const { mutations, touched, ...access } = this.#repointPlan(ctx, id, newId, scope)
    const ar0 = aspectOf(old), ar1 = aspectOf(prepared.doc)
    const aspectRatioChanged = !!ar0 && !!ar1 && Math.abs(ar0 - ar1) > 0.01
    const pm = (prepared.doc.metadata ?? {}) as Obj
    const plan = { previousId: id, newId, scope, documents: touched, aspectRatioChanged, mimeType: prepared.doc.mimeType, size: prepared.doc.size,
      ...(pm.dimensions ? { dimensions: pm.dimensions } : {}), ...(pm.optimized ? { optimized: pm.optimized } : {}), // QQ
      ...(isPrivateLibraryFile(old) || (existing && isPrivateLibraryFile(existing)) ? { visibility: 'private' as const } : {}) } // TES-982: the new file is private when either is
    if (opts.dryRun) return { ...plan, ...access, dryRun: true }
    this.#assertAllowed(access) // TES-547: before the upload, so a refusal leaves no file behind

    return assetEventGroup(this.app, ctx, async (events) => {
      events.replaced({ previousId: id, newId, documents: touched })
      // TES-982: private from its first commit when the file it replaces is.
      const up = await this.app.uploadAsset(ctx, bytes, { kind, filename: opts.filename ?? (old.originalFilename ? String(old.originalFilename) : undefined), folder: typeof old.folder === 'string' ? old.folder : null, visibility: ownVisibility(old) === 'private' ? 'private' : 'public' })
      // Documents first. When they cannot be changed (validation), a file this replace uploaded is removed again
      // (TES-547), and a file that was already in the library stays as it was.
      let transactionId: string | null
      try {
        transactionId = this.#repoint(ctx, mutations, up.deduplicated ? `${newId} was already in the library; no document was changed.` : 'No document was changed, and the uploaded file was removed again.', newId)
      } catch (e) {
        if (!up.deduplicated) { try { this.app.deleteAsset(ctx, newId, true) } catch { /* best effort: the error below says what happened */ } }
        throw e
      }
      const fresh = this.get(ctx, newId)
      const { replacedBy: _b, replacedAt: _a, ...rest } = fresh // a file uploaded again is the newest version again
      const inherited = this.#inherit(old, fresh, aspectRatioChanged)
      for (const [k, v] of Object.entries(opts.metadata ?? {})) { if (v === null) delete inherited[k]; else inherited[k] = v } // TES-547
      systemCommit(this.app.content, ctx, { upserts: [followFile({ ...rest, ...inherited, replaces: id }, old) as unknown as Doc], kind: 'edit' })
      const cur = this.app.store.load(ctx.ds).get(id)
      if (cur) systemCommit(this.app.content, ctx, { upserts: [{ ...cur, replacedBy: newId, replacedAt: nowIso() } as Doc], kind: 'edit' })
      // deleteOld: the old file goes when nothing uses it any more; the chain closes over it (src/media/versions.ts).
      let deletedOld = false
      if (opts.deleteOld && cur && !this.app.content.referrers(ctx.ds, id).some((s) => baseOf(s) !== id)) {
        this.app.deleteAsset(ctx, id)
        deletedOld = true
      }
      return { ...plan, asset: this.decorate(ctx, [this.get(ctx, newId)])[0], deduplicated: up.deduplicated, transactionId, deletedOld, dryRun: false }
    })
  }

  /**
   * TES-545: the versions of a file, newest first. From the asset, the chain is followed forward (`replacedBy`) to the
   * file in use now and from there back (`replaces`); an earlier file that was deleted ends the list as `deleted`.
   */
  versions(ctx: Ctx, d: Doc): AssetVersion[] {
    const raw = this.app.store.load(ctx.ds)
    return chainIds(libraryGet(raw), d).map((id, i) => {
      const v = raw.get(id)
      if (!isAsset(v)) return { _id: id, current: i === 0, deleted: true }
      const m = (v.metadata ?? {}) as Obj
      const urls = this.urls(v)
      return {
        _id: id, current: i === 0, deleted: false, originalFilename: (v.originalFilename as string | undefined) ?? null, mimeType: (v.mimeType as string | undefined) ?? null,
        size: typeof v.size === 'number' ? v.size : null, dimensions: (m.dimensions as Obj | undefined) ?? null, url: (v.url as string | undefined) ?? null,
        thumbnail: ((urls.presets as Obj | undefined)?.thumbnail as string | undefined) ?? (urls.thumbnail as string | undefined) ?? null,
        createdAt: (v._createdAt as string | undefined) ?? null, replacedAt: i === 0 ? null : ((v.replacedAt as string | undefined) ?? (v._updatedAt as string | undefined) ?? null),
      }
    })
  }

  /**
   * TES-545: make an earlier version of a file current again. Like a replace with that version's file: every document
   * that uses the current file is repointed (scope "all" or "drafts"), the version takes the current file's metadata
   * where it has none, and the current file becomes the newest earlier version. Webhooks hear one `asset.replaced`
   * with `restored: true`. dryRun returns the plan.
   */
  async restoreVersion(ctx: Ctx, id: string, versionId: string, opts: { scope?: 'all' | 'drafts'; dryRun?: boolean } = {}) {
    this.needWrite(ctx)
    const cur = this.get(ctx, id)
    const raw = this.app.store.load(ctx.ds)
    const chain = chainIds(libraryGet(raw), cur)
    if (chain[0] !== id) throw notCurrent(id, chain[0], `Restore from the file in use (versionId "${versionId}")`)
    if (versionId === id) throw new SepareError(409, 'already_current', `${id} is already the current version`, { hint: 'Pick an earlier version from versions in get_asset (GET /assets/<dataset>/<id>)' })
    const k = chain.indexOf(versionId)
    if (k < 1) throw new SepareError(404, 'not_found', `${versionId} is not a version of ${id}`, { details: { versions: chain }, hint: 'versions in get_asset (GET /assets/<dataset>/<id>) lists the versions of a file' })
    const v = raw.get(versionId)
    if (!isAsset(v)) throw new SepareError(409, 'version_deleted', `The version ${versionId} was deleted`, { details: { id: versionId }, hint: 'Restore it from the Trash first (list_deleted_documents, restore_deleted_document), or replace the file with an upload' })
    const scope = opts.scope ?? 'all'
    const { mutations, touched, ...access } = this.#repointPlan(ctx, id, versionId, scope)
    const ar0 = aspectOf(cur), ar1 = aspectOf(v)
    const aspectRatioChanged = !!ar0 && !!ar1 && Math.abs(ar0 - ar1) > 0.01
    const vm = (v.metadata ?? {}) as Obj
    const plan = { previousId: id, newId: versionId, scope, documents: touched, aspectRatioChanged, mimeType: v.mimeType, size: v.size, ...(vm.dimensions ? { dimensions: vm.dimensions } : {}), restored: true }
    if (opts.dryRun) return { ...plan, ...access, dryRun: true }
    this.#assertAllowed(access)

    return assetEventGroup(this.app, ctx, async (events) => {
      events.replaced({ previousId: id, newId: versionId, documents: touched, restored: true })
      // Documents first: when they cannot be changed, the versions stay as they were.
      const transactionId = this.#repoint(ctx, mutations, 'Nothing was changed.', versionId)
      // Take the version out of the chain and put it at the head: version → current → … (the rest, in order).
      const now = this.app.store.load(ctx.ds)
      const docs = new Map<string, Obj>()
      const edit = (x: string) => { let e = docs.get(x); if (!e) docs.set(x, (e = { ...now.get(x)! })); return e }
      const newerId = chain[k - 1], olderId = chain[k + 1]
      const newer = edit(newerId)
      if (olderId) newer.replaces = olderId; else delete newer.replaces
      if (olderId && isAsset(now.get(olderId))) edit(olderId).replacedBy = newerId
      const restored = edit(versionId)
      followFile(Object.assign(restored, this.#inherit(cur, v, aspectRatioChanged), { replaces: id }), cur)
      delete restored.replacedBy; delete restored.replacedAt
      Object.assign(edit(id), { replacedBy: versionId, replacedAt: nowIso() })
      systemCommit(this.app.content, ctx, { upserts: [...docs.values()] as Doc[], kind: 'edit' })
      return { ...plan, asset: this.decorate(ctx, [this.get(ctx, versionId)])[0], transactionId, dryRun: false }
    })
  }

  /**
   * What deleting a library asset takes (TES-545): the file in use goes with its earlier versions (a deleted file leaves
   * no copy behind); an earlier version goes alone and the chain closes over it. Every one of them must be deletable:
   * documents outside the caller's read scope block it, used files need force, and force needs write access to every
   * type that uses one (TES-450, TES-532).
   */
  deletePlanOf(ctx: Ctx, a: Doc, force: boolean) {
    const raw = this.app.store.load(ctx.ds)
    const members = [a, ...earlierVersions(libraryGet(raw), a)]
    const users = new Set<string>()
    let outsideScope = 0
    for (const m of members) {
      for (const u of this.referrers(ctx, m._id)) users.add(baseOf(u))
      outsideScope += this.app.content.referrers(ctx.ds, m._id).filter((s) => baseOf(s) !== m._id && !this.app.content.canRead(ctx, raw.get(s))).length
    }
    const referencedBy = [...users]
    const versions = members.slice(1).map((m) => m._id)
    let blocked: { id: string; referencedBy: string[]; versions?: string[]; outsideScope?: number; notWritable?: string[] } | null = null
    const v = versions.length ? { versions } : {} // listed when there are any
    if (outsideScope) blocked = { id: a._id, referencedBy, ...v, outsideScope }
    else if (referencedBy.length && !force) blocked = { id: a._id, referencedBy, ...v }
    else if (referencedBy.length) {
      const notWritable = [...new Set(members.flatMap((m) => this.app.assetUsersNotWritable(ctx, m._id)))].sort()
      if (notWritable.length) blocked = { id: a._id, referencedBy, ...v, notWritable }
    }
    return { members, referencedBy, versions, blocked }
  }

  /**
   * What the single delete (DELETE /assets/:dataset/:id) may name: a library asset, or a private file (a form upload, a
   * private document's file) the caller can read. A private file has no versions; it is unknown to callers who may not
   * read it. The bulk delete takes library files only.
   */
  #deletable(ctx: Ctx, id: string): Doc {
    const d = this.app.store.load(ctx.ds).get(id)
    if (d && ASSET_TYPES.has(d._type) && d.private === true && this.app.content.canRead(ctx, d)) return d
    return this.get(ctx, id)
  }

  /** The earlier versions first (oldest first), then the asset: each delete keeps what is left of the chain whole. */
  #deleteMembers(ctx: Ctx, members: Doc[]) {
    for (const m of [...members].reverse()) if (this.app.store.load(ctx.ds).has(m._id)) this.app.deleteAsset(ctx, m._id, true)
  }

  /**
   * Delete one library asset, and when it is the file in use, its earlier versions (TES-545). Refuses while documents
   * use one of them unless force (their references then point at nothing). One webhook delivery (TES-544).
   */
  async delete(ctx: Ctx, id: string, opts: { force?: boolean; dryRun?: boolean } = {}) {
    this.needWrite(ctx)
    const p = this.deletePlanOf(ctx, this.#deletable(ctx, id), opts.force === true)
    if (p.blocked?.outsideScope) throw new SepareError(403, 'forbidden', `The asset${p.versions.length ? ' or one of its earlier versions' : ''} is used by ${p.blocked.outsideScope} document(s) outside your read scope`, { details: { required: 'content:read' }, hint: 'Ask a project admin to delete it' })
    if (p.blocked?.notWritable) throw forcedDeleteRefused(p.blocked.notWritable)
    if (p.blocked) {
      throw new SepareError(409, 'reference_integrity', `Asset${p.versions.length ? ' or one of its earlier versions' : ''} is used by ${p.referencedBy.length} document(s)`, { details: { referencedBy: p.referencedBy, versions: p.versions },
        hint: 'Remove it from those documents first, replace the file instead, or pass force: true' })
    }
    if (!opts.dryRun) await assetEventGroup(this.app, ctx, () => this.#deleteMembers(ctx, p.members))
    return { deleted: id, versions: p.versions, referencedBy: p.referencedBy, dryRun: !!opts.dryRun }
  }

  /**
   * Bulk actions on up to 500 assets: update (TES-542: addTags, removeTags, creditLine, license, source; TES-546: folder)
   * and delete (with the reference checks of the single delete). Library files only: private files keep their own
   * rules (Attachments). One call is one webhook delivery per event (TES-544).
   */
  async bulk(ctx: Ctx, input: Obj) {
    this.needWrite(ctx)
    const ids = list(input?.ids)
    if (!ids) throw badRequest('ids is required (asset ids)')
    if (ids.length > 500) throw new SepareError(413, 'too_large', 'At most 500 assets per bulk action', { hint: 'Split the ids into calls of 500 or fewer' })
    if (input.action !== 'update' && input.action !== 'delete') throw new SepareError(400, 'bad_request', 'action must be "update" or "delete"', { hint: 'update sets addTags, removeTags, creditLine, license, source or folder on every asset in ids; delete deletes them' })
    const assets = [...new Set(ids)].map((id) => this.get(ctx, id))
    const dryRun = input.dryRun === true
    if (input.action === 'update') {
      const { action: _a, ids: _i, dryRun: _r, dataset: _d, ...fields } = input
      return { action: 'update', ...this.#bulkUpdate(ctx, assets, fields, dryRun) }
    }
    return assetEventGroup(this.app, ctx, () => {
      const blocked: NonNullable<ReturnType<MediaLibrary['deletePlanOf']>['blocked']>[] = []
      const deleted: string[] = [], deletedVersions: string[] = []
      const gone = new Set<string>()
      for (const a of assets) {
        if (gone.has(a._id)) continue // an earlier version of a file this call deletes: listed under deletedVersions
        // TES-450, TES-532, TES-545: the checks of the single delete, for the file and its earlier versions.
        const p = this.deletePlanOf(ctx, a, input.force === true)
        if (p.blocked) { blocked.push(p.blocked); continue }
        if (!dryRun) this.#deleteMembers(ctx, p.members)
        for (const m of p.members) gone.add(m._id)
        deleted.push(a._id)
        deletedVersions.push(...p.versions)
      }
      // An id that came in as an earlier version of another id of the call is deleted with it, not on its own.
      return { action: 'delete', deleted: deleted.filter((x) => !deletedVersions.includes(x)), deletedVersions, blocked, dryRun }
    })
  }

  /** TES-982: what moving the files or setting their visibility does to who may open them, without doing it. */
  effect(ctx: Ctx, input: { ids: unknown; folder?: unknown; visibility?: unknown }): VisibilityEffect | null {
    const assets = [...new Set(list(input.ids) ?? [])].slice(0, 500).map((id) => this.get(ctx, id))
    return this.#bulkUpdate(ctx, assets, { ...(input.folder === undefined ? {} : { folder: input.folder }), ...(input.visibility === undefined ? {} : { visibility: input.visibility }) }, true).effect ?? null
  }

  /**
   * TES-542: the same metadata change on many assets in one transaction. addTags and removeTags change the tag list
   * (case-insensitive); creditLine, license and source replace the value, null or "" clears it. Assets the change
   * would not alter are listed as unchanged and not written.
   */
  #bulkUpdate(ctx: Ctx, assets: Doc[], input: Obj, dryRun: boolean) {
    const allowed: string[] = ['addTags', 'removeTags', ...BULK_FIELDS, 'folder', 'visibility']
    const unknown = Object.keys(input).filter((k) => !allowed.includes(k))
    if (unknown.length) throw new SepareError(400, 'invalid_asset_field', `Not a bulk field: ${unknown.join(', ')}`, { details: { fields: unknown }, hint: `Bulk updates set ${allowed.join(', ')}; edit other fields one asset at a time (PATCH /assets/<dataset>/<id>, update_assets with one id)` })
    const tagList = (k: 'addTags' | 'removeTags') => (input[k] == null ? [] : normalizeAssetFields({ tags: list(input[k]) ?? [] }).tags as string[])
    const add = tagList('addTags'), remove = tagList('removeTags').map((t) => t.toLowerCase())
    const fields = normalizeAssetFields(Object.fromEntries(BULK_FIELDS.filter((k) => k in input).map((k) => [k, input[k]])))
    // TES-546: `folder` (an id, a path or "root") goes through the folders' checked move: the folder must exist, and the
    // earlier versions of a file in use move with it, in the same transaction.
    const folders = assetFolders(this.app)
    const tree = 'folder' in input ? folders.tree(ctx) : null
    const folderTo = tree ? folders.target(ctx, input.folder) : undefined
    const folderPlan = tree ? folders.movePlan(ctx, tree, assets, folderTo ?? null) : null
    // TES-982: a file's own state; its earlier versions follow it.
    const visibility = parseVisibility(input.visibility)
    const get = libraryGet(this.app.store.load(ctx.ds))
    const follow = new Map<string, Doc>()
    if (visibility) {
      for (const a of assets) {
        const head = headOf(get, a)
        if (head._id !== a._id) throw notCurrent(a._id, head._id, 'Earlier versions follow the file in use: set its visibility')
        for (const v of earlierVersions(get, a)) follow.set(v._id, v)
      }
      for (const a of assets) follow.delete(a._id)
    }
    if (!add.length && !remove.length && !Object.keys(fields).length && !folderPlan && !visibility) throw bad('Nothing to update', `Send one of: ${allowed.join(', ')}`)
    const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
    const mutations: Obj[] = []
    const changes: { id: string; fields: string[] }[] = []
    const unchanged: string[] = []
    for (const a of assets) {
      const set: Obj = {}
      if (add.length || remove.length) {
        const cur = (a.tags as string[] | undefined) ?? []
        const next = [...cur, ...add.filter((t) => !cur.some((c) => c.toLowerCase() === t.toLowerCase()))].filter((c) => !remove.includes(c.toLowerCase()))
        if (next.length > 50) throw new SepareError(400, 'invalid_asset_field', `tags: ${a._id} would have more than 50 tags`, { details: { field: 'tags', id: a._id }, hint: 'Remove some of its tags first (removeTags)' })
        if (!same(next, cur)) set.tags = next
      }
      // Asset fields are cleared by an empty value (an unset of an asset field keeps the stored one).
      for (const [k, v] of Object.entries(fields)) {
        const empty = v === null || v === ''
        if (empty ? a[k] != null && a[k] !== '' : !same(v, a[k])) set[k] = empty ? (k === 'source' ? null : '') : v
      }
      const toRoot = !!folderPlan?.moved.includes(a._id) && !folderTo
      if (folderPlan?.moved.includes(a._id) && folderTo) set.folder = folderTo
      const flips = !!visibility && ownVisibility(a) !== visibility && !(visibility === 'public' && ownVisibility(a) === undefined)
      if (flips && visibility === 'private') set._visibility = 'private'
      const open = flips && visibility === 'public'
      const changed = [...Object.keys(set).map((k) => (k === '_visibility' ? 'visibility' : k)), ...(toRoot ? ['folder'] : []), ...(open ? ['visibility'] : [])].sort()
      if (!changed.length) { unchanged.push(a._id); continue }
      changes.push({ id: a._id, fields: changed })
      mutations.push({ patch: { id: a._id, ...(Object.keys(set).length ? { set } : {}), ...(toRoot || open ? { unset: [...(toRoot ? ['folder'] : []), ...(open ? ['_visibility'] : [])] } : {}) } })
    }
    for (const v of folderPlan?.versions ?? []) mutations.push({ patch: folderTo ? { id: v, set: { folder: folderTo } } : { id: v, unset: ['folder'] } })
    for (const v of follow.values()) {
      if (visibility === 'private' && ownVisibility(v) !== 'private') mutations.push({ patch: { id: v._id, set: { _visibility: 'private' } } })
      if (visibility === 'public' && ownVisibility(v) === 'private') mutations.push({ patch: { id: v._id, unset: ['_visibility'] } })
    }
    // TES-982: what the change does to who may open the files, before it is written (and before a refusal).
    const moved = new Set([...(folderPlan?.moved ?? []), ...(folderPlan?.versions ?? [])])
    const closed = privateFolders(this.app.admin.db, ctx.ds.id)
    const after = (d: Doc): Doc => {
      let n = visibility ? withOwnVisibility(d, visibility) : d
      if (moved.has(d._id)) { const { folder: _f, ...rest } = n; n = (folderTo ? { ...rest, folder: folderTo } : rest) as Doc }
      return stampAsset(n, closed)
    }
    const effect = folderPlan || visibility ? visibilityEffect(this.app, ctx, assets.map((d) => ({ before: d, after: after(d) })), visibility) : null
    if (effect && !dryRun) assertMayOpen(ctx, effect.toPublic)
    // A dry run of a caller who may not open the files still answers with the numbers and `allowed: false`.
    const r = mutations.length && !(dryRun && effect && !effect.allowed) ? this.app.content.mutate(ctx, mutations as any, { dryRun, media: true }) : null
    return { updated: changes.map((c) => c.id), unchanged, changes, ...(folderPlan ? { versions: folderPlan.versions } : {}), ...(effect ? { effect } : {}), transactionId: dryRun ? null : r?.transactionId ?? null, dryRun }
  }

  /** ZIP of the original files (store-only, streamed). */
  zip(ctx: Ctx, ids: string[]): { stream: AsyncGenerator<Buffer>; filename: string } {
    this.needRead(ctx)
    if (!ids.length) throw badRequest('ids is required')
    if (ids.length > MAX_ZIP_ENTRIES) throw new SepareError(413, 'too_large', `At most ${MAX_ZIP_ENTRIES} files per download`)
    const docs = ids.map((id) => this.get(ctx, id))
    let total = 0
    const paths: string[] = []
    for (const d of docs) {
      const key = this.app.blobKey(ctx.project.id, String(d.path))
      if (!this.app.blobs.exists(key)) throw new SepareError(404, 'not_found', `File of ${d._id} is missing`)
      total += Number(d.size ?? 0)
      paths.push(this.app.blobs.path(key))
    }
    if (total > MAX_ZIP_BYTES) throw new SepareError(413, 'too_large', 'Selection is larger than 2 GB', { hint: 'Download fewer files at once' })
    const names = zipNames(docs.map((d) => String(d.originalFilename || `${d.assetId}.${d.extension}`)))
    const entries: ZipEntry[] = docs.map((_, i) => ({ name: names[i], path: paths[i] }))
    const stamp = new Date().toISOString().slice(0, 10)
    return { stream: zipStream(entries), filename: `${ctx.ds.name}-media-${stamp}.zip` }
  }

  /**
   * Store a preview image made by a client (first PDF page, a video frame) as the asset's thumbnail. The upload is
   * sniffed, must be a raster image and is re-encoded by sharp (≤ 640 px WebP), so only pixels are kept. Optional
   * hints fill metadata the server could not read (duration, frame size, page count); they never overwrite values.
   */
  async setThumbnail(ctx: Ctx, id: string, bytes: Uint8Array, hints: { duration?: unknown; width?: unknown; height?: unknown; pages?: unknown } = {}) {
    this.needWrite(ctx)
    const d = this.get(ctx, id)
    if (d._type !== 'separe.fileAsset') throw badRequest('Thumbnails are for file assets (PDF, video, documents); images have their own previews')
    // WS-S (S-42): a private file (a form upload) never gets a public preview image.
    if (d.private === true) throw new SepareError(422, 'private_asset', 'Private files have no public thumbnail', { hint: 'Private files are shown through signed URLs only' })
    if (bytes.byteLength > 4 * 1048576) throw new SepareError(413, 'too_large', 'Thumbnails are at most 4 MB')
    const mime = sniff(bytes)
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(mime)) throw new SepareError(415, 'unsupported_media_type', `Thumbnail must be PNG, JPEG or WebP (detected ${mime})`)
    // WS-S (S-42): decoded in the bounded transform pool, like every other image operation.
    const { data, info } = await withTransformSlot(() => decoded(sharp(bytes, { limitInputPixels: 40e6 }).rotate().resize({ width: 640, height: 640, fit: 'inside', withoutEnlargement: true }).webp({ quality: 78 }).toBuffer({ resolveWithObject: true }))) // TES-812
    const sha1 = String(d.assetId)
    // WS-S (S-42): per dataset, so a writer limited to one dataset cannot replace another dataset's preview of the same file.
    this.app.blobs.put(this.app.blobKey(ctx.project.id, thumbKey(ctx.ds.name, sha1)), data)
    const url = this.app.assetUrl(ctx, `${sha1}.webp`, 'thumbs') // H: on the media host when SEPARE_MEDIA_URL is set
    const version = createHash('sha1').update(data).digest('hex').slice(0, 8)
    const meta: Obj = { ...((d.metadata as Obj) ?? {}), thumbnail: { url: `${url}?v=${version}`, width: info.width, height: info.height } }
    const num = (v: unknown, max: number) => { const n = Number(v); return Number.isFinite(n) && n > 0 && n <= max ? n : undefined }
    const mimeType = String(d.mimeType)
    if (meta.duration === undefined && (mimeType.startsWith('video/') || mimeType.startsWith('audio/'))) { const v = num(hints.duration, 1e7); if (v) meta.duration = Math.round(v * 1000) / 1000 }
    if (!meta.dimensions && mimeType.startsWith('video/')) {
      const w = num(hints.width, 100000), h = num(hints.height, 100000)
      if (w && h) meta.dimensions = { width: Math.round(w), height: Math.round(h), aspectRatio: Math.round((w / h) * 10000) / 10000 }
    }
    if (meta.pages === undefined && mimeType === 'application/pdf') { const v = num(hints.pages, 1e6); if (v) meta.pages = Math.round(v) }
    systemCommit(this.app.content, ctx, { upserts: [{ ...d, metadata: meta } as Doc], kind: 'edit' })
    return { asset: this.decorate(ctx, [this.get(ctx, id)])[0] }
  }
}

/** Blob key of a client-made thumbnail: per dataset. */
const thumbKey = (dataset: string, sha1: string) => `thumbs/${dataset}/${sha1}.webp`

const libs = new WeakMap<App, MediaLibrary>()
export function mediaLibrary(app: App): MediaLibrary {
  let l = libs.get(app)
  if (!l) libs.set(app, (l = new MediaLibrary(app)))
  return l
}

export type { Access }
