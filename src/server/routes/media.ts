// WS-P: media library API (/p/:pid/v1/assets/:dataset…): list with filters and paging, asset detail, metadata
// updates, replace with reference repointing, (TES-545) restore of an earlier version, (TES-547) the image editor, bulk tag/update/delete (TES-542),
// ZIP download, (TES-707) warming image sizes, client-made thumbnails and (QQ) the
// delivered rendition and optimize, (RR) the storage overview, (TES-546) folders.
// Uploads and DELETE stay in data.ts. See docs/reference/http-api/assets.md#media-library.
import type { Context } from 'hono'
import { Readable } from 'node:stream'
import type { App } from '../context.ts'
import { SepareError, badRequest } from '../../lib/errors.ts'
import { mediaLibrary, parseListQuery } from '../../media/library.ts'
import { mediaStats, parseStatsQuery } from '../../media/stats.ts' // RR
import { editImage } from '../../media/edit.ts' // TES-547
import { assetFolders } from '../../media/folders.ts' // TES-546
import { rewriteAssetUrls } from '../../media/rewrite-urls.ts' // H (0.15)
import { imageWarm } from '../../media/warm.ts' // TES-707
import { type Env, type Http, type Helpers } from './shared.ts'

export function registerMedia(http: Http, app: App, h: Helpers) {
  const { body, bool } = h
  const m = http.scope({ base: '/p/:pid/:ver' })
  const lib = mediaLibrary(app)
  const folders = assetFolders(app) // TES-546

  const { pctx } = h
  /** Raw body or multipart `file` field, with the size checked before reading. */
  const readUpload = async (c: Context<Env>, max: number): Promise<{ bytes: Uint8Array; filename?: string }> => {
    if (Number(c.req.header('content-length') ?? 0) > max) throw new SepareError(413, 'too_large', 'Upload too large')
    let filename = c.req.query('filename')
    if ((c.req.header('content-type') ?? '').startsWith('multipart/form-data')) {
      const file = (await c.req.formData()).get('file')
      if (!(file instanceof File)) throw badRequest('multipart upload needs a "file" field')
      filename ??= file.name
      return { bytes: new Uint8Array(await file.arrayBuffer()), filename }
    }
    return { bytes: new Uint8Array(await c.req.arrayBuffer()), filename }
  }
  const noStore = (c: Context<Env>) => c.header('Cache-Control', 'private, no-store')

  m.get('/assets/:dataset', async (c) => {
    const ctx = pctx(c)
    noStore(c)
    return c.json(await lib.listWithTraffic(ctx, parseListQuery(c.req.query())))
  })
  // RR: storage overview (totals by kind, growth, largest, unused, missing alt, project and quota). Before /:assetId.
  m.get('/assets/:dataset/stats', (c) => {
    const ctx = pctx(c)
    noStore(c)
    lib.needRead(ctx) // before the query is validated: no 400 for callers who may not read
    return c.json(mediaStats(app, ctx, parseStatsQuery(c.req.query())))
  })
  // TES-542: { action: "update" | "delete", ids, … }; update also moves files into a folder (TES-546: folder).
  m.post('/assets/:dataset/bulk', { dryRun: true }, async (c) => c.json(await lib.bulk(pctx(c), await body(c))))
  // TES-546: folders (virtual, nested, one per asset); files move with the bulk update's folder. Before /:assetId.
  m.get('/assets/:dataset/folders', (c) => { noStore(c); return c.json(folders.list(pctx(c))) })
  m.post('/assets/:dataset/folders', { dryRun: true }, async (c) => {
    const b = await body(c)
    const r = folders.create(pctx(c), { name: b.name, parent: b.parent, visibility: b.visibility, dryRun: b.dryRun === true || bool(c.req.query('dryRun')) })
    return c.json(r, r.dryRun ? 200 : 201)
  })
  m.get('/assets/:dataset/folders/:folderId', (c) => { noStore(c); return c.json({ folder: folders.get(pctx(c), c.req.param('folderId')) }) })
  m.patch('/assets/:dataset/folders/:folderId', { dryRun: true }, async (c) => {
    const b = await body(c)
    return c.json(folders.update(pctx(c), c.req.param('folderId'), { name: b.name, parent: b.parent, visibility: b.visibility, dryRun: b.dryRun === true || bool(c.req.query('dryRun')) }))
  })
  m.delete('/assets/:dataset/folders/:folderId', { dryRun: true }, async (c) => {
    const q = c.req.query()
    return c.json(await folders.delete(pctx(c), c.req.param('folderId'), { moveTo: q.moveTo, dryRun: bool(q.dryRun) }))
  })
  // TES-549: drop AI tag suggestions of an image (?tags=a,b: only these).
  m.delete('/assets/:dataset/:assetId/suggested-tags', (c) => {
    const tags = c.req.query('tags')
    return c.json(lib.dismissTags(pctx(c), c.req.param('assetId'), tags ? tags.split(',').map((t) => t.trim()).filter(Boolean) : undefined))
  })
  // TES-707: make the sizes websites ask for ahead of the first visitor ({ documentId | assetIds | all, dryRun?, wait? }; assets:write).
  m.post('/assets/:dataset/warm', { dryRun: true }, async (c) => {
    const b = await body(c).catch(() => ({}))
    const dry = bool(c.req.query('dryRun'))
    noStore(c)
    return c.json(await imageWarm(app).request(pctx(c), dry && b && typeof b === 'object' && !Array.isArray(b) ? { ...b, dryRun: true } : b))
  })
  m.post('/assets/:dataset/zip', { reads: true }, async (c) => {
    const ctx = pctx(c)
    const b = await body<{ ids?: string[] }>(c)
    const { stream, filename } = lib.zip(ctx, Array.isArray(b.ids) ? b.ids.map(String) : [])
    return new Response(Readable.toWeb(Readable.from(stream)) as ReadableStream, {
      headers: { 'content-type': 'application/zip', 'content-disposition': `attachment; filename="${filename}"`, 'cache-control': 'private, no-store' },
    })
  })
  m.get('/assets/:dataset/:assetId', async (c) => {
    const ctx = pctx(c)
    noStore(c)
    return c.json(await lib.detail(ctx, c.req.param('assetId'), { history: c.req.query('history') !== '0' }))
  })
  m.patch('/assets/:dataset/:assetId', { dryRun: true }, async (c) => c.json(lib.update(pctx(c), c.req.param('assetId'), await body(c), { dryRun: bool(c.req.query('dryRun')) })))
  m.post('/assets/:dataset/:assetId/replace', { dryRun: true }, async (c) => {
    const ctx = pctx(c)
    lib.needWrite(ctx)
    const old = lib.get(ctx, c.req.param('assetId'))
    const { bytes, filename } = await readUpload(c, old._type === 'separe.imageAsset' ? app.config.maxImageBytes : app.config.maxFileBytes)
    const q = c.req.query()
    const r = await lib.replace(ctx, old._id, bytes, { filename, scope: (q.scope ?? 'all') as 'all' | 'drafts', deleteOld: bool(q.deleteOld), dryRun: bool(q.dryRun) })
    return c.json(r, r.dryRun ? 200 : 201)
  })
  // TES-545: make an earlier version of the file current again ({ versionId, scope?, dryRun? }; the versions are in the detail).
  m.post('/assets/:dataset/:assetId/restore', { dryRun: true }, async (c) => {
    const ctx = pctx(c)
    lib.needWrite(ctx)
    const b = await body<{ versionId?: unknown; scope?: unknown; dryRun?: unknown }>(c)
    if (typeof b?.versionId !== 'string' || !b.versionId) throw new SepareError(400, 'bad_request', 'versionId is required', { hint: 'Pass the id of an earlier version from versions in GET /assets/<dataset>/<id>' })
    if (b.scope !== undefined && b.scope !== 'all' && b.scope !== 'drafts') throw badRequest('scope must be "all" or "drafts"')
    const r = await lib.restoreVersion(ctx, c.req.param('assetId'), b.versionId, { scope: (b.scope ?? 'all') as 'all' | 'drafts', dryRun: b.dryRun === true || bool(c.req.query('dryRun')) })
    return c.json(r, r.dryRun ? 200 : 201)
  })
  // TES-547: the image editor: rotate, flip, crop and scale down, saved as the file's new version through replace
  // ({ rotate?, flipHorizontal?, flipVertical?, crop?, maxWidth?, maxHeight?, scope?, dryRun?, preview? }).
  m.post('/assets/:dataset/:assetId/edit', { dryRun: true }, async (c) => {
    const ctx = pctx(c)
    lib.needWrite(ctx)
    const b = await body<Record<string, unknown>>(c)
    if (!b || typeof b !== 'object' || Array.isArray(b)) throw badRequest('Send a JSON object with the edit, e.g. { "rotate": 90 }')
    const { scope, dryRun, preview, dataset: _d, ...ops } = b
    if (scope !== undefined && scope !== 'all' && scope !== 'drafts') throw badRequest('scope must be "all" or "drafts"')
    const r = await editImage(app, ctx, c.req.param('assetId'), ops, { scope: (scope ?? 'all') as 'all' | 'drafts', dryRun: dryRun === true || bool(c.req.query('dryRun')), preview: preview === true })
    return c.json(r, r.dryRun ? 200 : 201)
  })
  // QQ: what the plain image URL delivers (format, size, dimensions of the cached rendition) and the upload
  // optimization for an image stored before it existed (a replace with the downscaled file; dryRun shows the plan).
  // TES-548: library images that look like this one (near-duplicates), nearest first.
  m.get('/assets/:dataset/:assetId/similar', async (c) => {
    noStore(c)
    const num = (k: string) => (c.req.query(k) === undefined ? undefined : Number(c.req.query(k)))
    return c.json(await lib.similar(pctx(c), c.req.param('assetId'), { maxDistance: num('maxDistance'), limit: num('limit') }))
  })
  m.get('/assets/:dataset/:assetId/rendition', { fromAnywhere: true }, async (c) => {
    const ctx = pctx(c)
    noStore(c)
    return c.json(await lib.rendition(ctx, c.req.param('assetId')))
  })
  m.post('/assets/:dataset/:assetId/optimize', { dryRun: true }, async (c) => {
    const ctx = pctx(c)
    const b = await body<{ dryRun?: boolean }>(c).catch(() => ({} as { dryRun?: boolean }))
    const r = await lib.optimize(ctx, c.req.param('assetId'), { dryRun: b.dryRun === true || bool(c.req.query('dryRun')) })
    return c.json(r, r.dryRun ? 200 : 201)
  })
  m.put('/assets/:dataset/:assetId/thumbnail', async (c) => {
    const ctx = pctx(c)
    lib.needWrite(ctx)
    const { bytes } = await readUpload(c, 4 * 1048576)
    const q = c.req.query()
    return c.json(await lib.setThumbnail(ctx, c.req.param('assetId'), bytes, { duration: q.duration, width: q.width, height: q.height, pages: q.pages }))
  })


  // H (0.15): recompute stored asset URLs after SEPARE_MEDIA_URL or SEPARE_PUBLIC_URL changed (project admins).
  //   POST /v1/projects/:pid/media/rewrite-urls   { dryRun?, datasets? } (or ?dryRun=1) → report
  http.post('/v1/projects/:pid/media/rewrite-urls', { dryRun: true }, async (c) => {
    const a = h.access(c, c.req.param('pid')); h.need(a, 'admin')
    const raw = await body(c)
    const b = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
    if (b.datasets !== undefined && (!Array.isArray(b.datasets) || b.datasets.some((d: unknown) => typeof d !== 'string'))) throw badRequest('datasets must be an array of dataset names')
    const datasets = (b.datasets as string[] | undefined) ?? (a.datasets ? [...a.datasets] : undefined)
    // A dataset-scoped admin only rewrites the datasets it may see.
    if (a.datasets) {
      const outside = (datasets ?? []).filter((d) => !a.datasets!.includes(d))
      if (outside.length) throw new SepareError(403, 'forbidden', `You are limited to datasets: ${a.datasets.join(', ')}`, { details: { required: 'dataset scope', datasets: outside }, hint: 'Pass datasets with the ones you may manage' })
    }
    c.header('Cache-Control', 'no-store')
    return c.json(rewriteAssetUrls(app, app.project(a.projectId), { dryRun: bool(c.req.query('dryRun')) || b.dryRun === true, datasets, author: a.author }))
  })
}
