// TES-587: Attachments (src/files/service.ts; docs/guides/images-and-media/other-files-and-privacy.md#attachments). Every route needs
// `files:manage` (project admins and owners, custom roles and tokens that grant it, the superadmin); without it in any
// dataset the answer is 403. The content route also takes a signed URL from a list answer (exp, sig).
//   GET  /v1/projects/:pid/files                     list: dataset?, source?, kind?, state?, uploader?, person?, from?, to?, minSize?, maxSize?, q?, page, pageSize, sort, order
//   GET  /v1/projects/:pid/files/sources             the file sources of the project (built-in and plugins)
//   GET  /v1/projects/:pid/files/usage               the project's stored bytes by source (library and each file source)
//   POST /v1/projects/:pid/files/zip                 { ids } several files as one streamed ZIP (≤ 500 files, ≤ 1 GB)
//   POST /v1/projects/:pid/files/delete              { ids, dryRun? } delete, each by its source's rule (activity: file.deleted)
//   POST /v1/projects/:pid/files/copy-to-library     { id, folder?, altText?, title?, visibility?, dryRun? } a new asset (activity: file.copied_to_library)
//   GET  /v1/projects/:pid/files/orphans             the last orphans report and the scan's state
//   POST /v1/projects/:pid/files/orphans/scan        queue a scan (the background job runs it)
//   POST /v1/projects/:pid/files/orphans/cleanup     { dryRun?, keys? } delete the reported orphans, each re-checked (activity: files.orphans_cleaned)
//   GET  /v1/projects/:pid/files/:id                 one file
//   GET  /v1/projects/:pid/files/:id/content         the bytes: a signed URL, or a caller with files:manage (?dl=1 downloads, ?w=&h= image previews)
//   GET  /v1/instance/storage/usage                  instance admins: stored bytes per project and source
import type { Context } from 'hono'
import type { App } from '../context.ts'
import type { Env, Http, Helpers } from './shared.ts'
import { SepareError, badRequest, unauthorized } from '../../lib/errors.ts'
import { otherFiles, FILE_LIMITS, type FileQuery } from '../../files/service.ts'
import { orphanState, requestScan, cleanupOrphans } from '../../files/orphans.ts'
import { assertWritable } from '../../content/archive.ts'
import { assetSecurityHeaders, parseTransform, transformPrivateImage } from '../../media/media.ts'
import { createReadStream, statSync } from 'node:fs'
import { Readable } from 'node:stream'
import { isObj } from '../../lib/json.ts'
import { storageRows, sumStorage, storageSources, LIBRARY_SOURCE } from '../../organizations/usage.ts'
import { builtinFileSources } from '../../files/registry.ts'

const list = (v: string | undefined) => (v ? v.split(',').map((x) => x.trim()).filter(Boolean) : undefined)
const num = (name: string, v: string | undefined, min = 0): number | undefined => {
  if (v === undefined || v === '') return undefined
  const n = Number(v)
  if (!Number.isFinite(n) || n < min) throw badRequest(`${name} must be a number of at least ${min}`)
  return n
}

export function registerFiles(http: Http, app: App, h: Helpers) {
  const F = '/v1/projects/:pid/files'
  const svc = otherFiles(app)
  const caller = (c: Context<Env>) => {
    const pid = c.req.param('pid')!
    const project = app.project(pid)
    const access = h.access(c, pid)
    c.header('Cache-Control', 'private, no-store')
    return { project, access }
  }
  const body = async (c: Context<Env>, hint: string) => {
    const b = await h.body(c)
    if (!isObj(b)) throw badRequest('Body must be an object', undefined, hint)
    return b
  }

  http.get(F, async (c) => {
    const { project, access } = caller(c)
    const q = c.req.query()
    const query: FileQuery = {
      dataset: q.dataset || undefined, source: list(q.source), kind: list(q.kind), state: list(q.state), uploader: list(q.uploader), person: q.person || undefined,
      from: q.from || undefined, to: q.to || undefined, minSize: num('minSize', q.minSize), maxSize: num('maxSize', q.maxSize), q: q.q || undefined,
      page: num('page', q.page, 1), pageSize: num('pageSize', q.pageSize, 1), sort: q.sort || undefined, order: q.order || undefined,
    }
    return c.json(await svc.list(project, access, query))
  })
  http.get(`${F}/sources`, (c) => { const { project, access } = caller(c); return c.json({ sources: svc.sources(project, access) }) })
  http.get(`${F}/usage`, (c) => { const { project, access } = caller(c); return c.json(svc.usage(project, access)) })

  http.post(`${F}/zip`, { reads: true }, async (c) => {
    const { project, access } = caller(c)
    const b = await body(c, `Body: { "ids": ["comments:production:catt_…"] } (at most ${FILE_LIMITS.zipFiles} files)`)
    const z = await svc.zip(project, access, b.ids)
    return new Response(Readable.toWeb(Readable.from(z.stream)) as ReadableStream, {
      headers: { 'content-type': 'application/zip', 'content-disposition': `attachment; filename="${z.filename}"`, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' },
    })
  })
  http.post(`${F}/delete`, { dryRun: true }, async (c) => {
    const { project, access } = caller(c)
    const b = await body(c, 'Body: { "ids": ["forms:production:private-file-…"], "dryRun"?: true }')
    const dryRun = b.dryRun === true || h.bool(c.req.query('dryRun'))
    if (!dryRun) assertWritable(app.admin, project.id)
    return c.json(await svc.delete(project, access, b.ids, { dryRun }))
  })
  http.post(`${F}/copy-to-library`, { dryRun: true }, async (c) => {
    const { project, access } = caller(c)
    const b = await body(c, 'Body: { "id": "<file id>", "folder"?: "<folder id or path>", "altText"?: "…", "title"?: "…", "visibility"?: "private" | "library", "dryRun"?: true }')
    const dryRun = b.dryRun === true || h.bool(c.req.query('dryRun'))
    if (!dryRun) assertWritable(app.admin, project.id)
    const r = await svc.copyToLibrary(project, access, { id: b.id, folder: b.folder, altText: b.altText, title: b.title, visibility: b.visibility, dryRun })
    return c.json(r, dryRun ? 200 : 201)
  })

  http.get(`${F}/orphans`, (c) => { const { project, access } = caller(c); return c.json(orphanState(app, project, access)) })
  http.post(`${F}/orphans/scan`, (c) => { const { project, access } = caller(c); return c.json(requestScan(app, project, access), 202) })
  http.post(`${F}/orphans/cleanup`, { dryRun: true }, async (c) => {
    const { project, access } = caller(c)
    const b = await body(c, 'Body: { "dryRun"?: true, "keys"?: ["private/<pid>/…"] }')
    const dryRun = b.dryRun === true || h.bool(c.req.query('dryRun'))
    if (!dryRun) assertWritable(app.admin, project.id)
    return c.json(await cleanupOrphans(app, project, access, { dryRun, keys: b.keys }))
  })

  http.get(`${F}/:id`, async (c) => {
    const { project, access } = caller(c)
    return c.json({ file: await svc.get(project, access, c.req.param('id')) })
  })

  http.get(`${F}/:id/content`, async (c) => {
    const pid = c.req.param('pid')!, id = c.req.param('id')
    const project = app.project(pid)
    const check = svc.verify(pid, id, c.req.query('exp'), c.req.query('sig'))
    let l
    if (check === 'ok') l = await svc.locateSigned(project, id)
    else {
      const pr = c.get('principal')
      if (!pr || pr.kind === 'anonymous') {
        if (check === 'expired') throw new SepareError(410, 'url_expired', 'This file link has expired', { hint: 'List the files again: the answer carries fresh signed URLs' })
        if (check === 'invalid') throw new SepareError(403, 'invalid_signature', 'Missing or invalid signature', { hint: 'Use the url of the file from a list answer, or send a credential with files:manage' })
        throw unauthorized('These files are private', 'Use a signed url from GET /v1/projects/<pid>/files, or send Authorization: Bearer <token> with files:manage')
      }
      l = await svc.locate(project, h.access(c, pid), id)
    }
    const fileBody = await svc.open(l)
    const raw = l.file.mimeType
    // Only a plain MIME type is ever served; anything else downloads as bytes.
    const type = /^[a-z]+\/[a-z0-9][a-z0-9.+-]{0,100}$/i.test(raw) ? raw.toLowerCase() : 'application/octet-stream'
    const dl = c.req.query('dl') !== undefined
    const rasterType = /^image\/(jpeg|png|gif|webp|avif)$/.test(type)
    const inline = !dl && (rasterType || /^(video|audio)\//.test(type) || (type === 'application/pdf' && c.req.header('sec-fetch-site') === 'same-origin'))
    const name = l.file.name.replace(/[\u0000-\u001f"\\/]/g, '').trim().slice(0, 200) || 'file'
    const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, '_')
    const star = /[^\x20-\x7e]/.test(name) ? `; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (ch) => '%' + ch.charCodeAt(0).toString(16).toUpperCase())}` : ''
    const exp = Number(c.req.query('exp'))
    const left = check === 'ok' ? Math.max(0, Math.min(exp - Math.floor(Date.now() / 1000), 3600)) : 0
    const headers = (contentType: string): Record<string, string> => ({
      'content-type': /^text\//.test(contentType) && !/charset/.test(contentType) ? `${contentType}; charset=utf-8` : contentType, ...assetSecurityHeaders(contentType),
      'cache-control': left > 0 ? `private, max-age=${left}` : 'private, no-store', 'referrer-policy': 'no-referrer',
      'content-disposition': `${inline ? 'inline' : 'attachment'}; filename="${ascii}"${star}`,
      ...(type === 'application/pdf' ? { 'x-frame-options': 'SAMEORIGIN' } : {}),
    })
    if ('bytes' in fileBody) return c.body(fileBody.bytes as unknown as ArrayBuffer, 200, { ...headers(type), 'content-length': String(fileBody.bytes.byteLength) })
    const path = fileBody.path
    if (rasterType && !dl) {
      const url = new URL(c.req.url)
      const params = parseTransform(url.searchParams, c.req.header('accept') ?? '')
      if (params) {
        // In memory: never in the shared image cache. TES-707: under load AVIF may be WebP, and a variant not ready in
        // time is the stored file; neither is kept by the browser (private, no-store).
        const vary: Record<string, string> = url.searchParams.get('auto') === 'format' ? { vary: 'Accept' } : {}
        const out = await transformPrivateImage(path, type.split('/')[1] === 'jpeg' ? 'jpg' : type.split('/')[1], params, { autoFormat: url.searchParams.get('auto') === 'format' && !url.searchParams.has('fm') })
        if (out) return c.body(new Uint8Array(out.body), 200, { ...headers(out.contentType), 'content-length': String(out.body.length), ...vary, ...(out.fallback ? { 'cache-control': 'private, no-store', 'x-image-fallback': out.fallback } : {}) })
        return new Response(Readable.toWeb(createReadStream(path)) as ReadableStream, { status: 200, headers: { ...headers(type), 'accept-ranges': 'bytes', 'content-length': String(statSync(path).size), 'cache-control': 'private, no-store', 'x-image-fallback': 'original' } })
      }
    }
    const size = statSync(path).size
    // Ranges: video and audio previews seek.
    const range = /^bytes=(\d*)-(\d*)$/.exec(c.req.header('range') ?? '')
    if (range && (range[1] || range[2])) {
      let start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]))
      let end = range[1] && range[2] ? Math.min(size - 1, Number(range[2])) : size - 1
      if (start >= size || start > end) return c.body(null, 416, { 'content-range': `bytes */${size}` })
      start = Math.max(0, start); end = Math.max(start, end)
      return new Response(Readable.toWeb(createReadStream(path, { start, end })) as ReadableStream, { status: 206, headers: { ...headers(type), 'accept-ranges': 'bytes', 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': String(end - start + 1) } })
    }
    return new Response(Readable.toWeb(createReadStream(path)) as ReadableStream, { status: 200, headers: { ...headers(type), 'accept-ranges': 'bytes', 'content-length': String(size) } })
  })

  // Server admin › Database & storage › Stored files: the stored bytes of every project, by source (instance admins).
  http.get('/v1/instance/storage/usage', (c) => {
    h.instanceAdmin(c)
    c.header('Cache-Control', 'no-store')
    const labels = new Map<string, string>([[LIBRARY_SOURCE, 'Media library'], ...builtinFileSources().map((s) => [s.id, s.label] as [string, string])])
    const sources = storageSources().map((id) => ({ id, label: labels.get(id) ?? id }))
    const projects: { id: string; name: string; organizationId: string; dataset: string; total: number; bySource: Record<string, number> }[] = []
    const totals: Record<string, number> = Object.fromEntries(sources.map((s) => [s.id, 0]))
    for (const org of new Set(app.admin.listProjects().map((p) => p.organizationId))) {
      const sum = sumStorage(storageRows(app, org))
      for (const [pid, by] of sum.byProjectSource) {
        const p = app.admin.project(pid)
        if (!p) continue
        const bySource = { ...Object.fromEntries(sources.map((s) => [s.id, 0])), ...by }
        for (const [k, v] of Object.entries(by)) totals[k] = (totals[k] ?? 0) + v
        projects.push({ id: pid, name: p.name, organizationId: org, dataset: p.settings.defaultDataset, total: Object.values(by).reduce((a, b) => a + b, 0), bySource })
      }
    }
    for (const p of app.admin.listProjects()) if (!projects.some((x) => x.id === p.id)) projects.push({ id: p.id, name: p.name, organizationId: p.organizationId, dataset: p.settings.defaultDataset, total: 0, bySource: Object.fromEntries(sources.map((s) => [s.id, 0])) })
    const trashed = app.admin.trashedProjects() // TES-925: apart, their space is not in the totals (no quota counts it)
    projects.sort((a, b) => b.total - a.total || a.name.localeCompare(b.name))
    return c.json({ sources, total: Object.values(totals).reduce((a, b) => a + b, 0), bySource: totals, projects, deleted: { projects: trashed.length, bytes: trashed.reduce((n, p) => n + app.identity.orgs.trashedFileBytes(p.id), 0) } })
  })
}
