// MCP endpoint, asset CDN (images with transforms, files) and the Studio SPA.
import { type Context } from 'hono'
import { env } from '../../config.ts'
import { createReadStream, statSync, existsSync, readFileSync } from 'node:fs'
import { join, resolve, extname } from 'node:path'
import { Readable } from 'node:stream'
import { createHash } from 'node:crypto'
import { brotliCompressSync, gzipSync, constants as zlibConstants } from 'node:zlib'
import type { App } from '../context.ts'
import { SepareError, notFound } from '../../lib/errors.ts'
import { reachesProject } from '../../auth/permissions.ts'
import { handleMcp, defaultProjectError, mcpLimits } from '../../mcp/server.ts'
import { sseMessages, declaresVersion, refusalCode, OWN, MCP_UNAUTHORIZED_HINT } from '../../mcp/protocol.ts' // TES-726
import { listenResponse } from '../../mcp/subscriptions.ts' // TES-728
import { parseToolsets, unknownToolsets, validToolsets } from '../../mcp/toolsets.ts' // TES-747
import { live, liveCapKey } from '../../live/index.ts'
import { principalRecheck } from '../sse.ts'
import { noteMcpClient } from '../../analytics/collector.ts' // TES-361
import { parseTransform, transformImage, cachedTransform, isTransformBusy, noteTransformFallback, noteInterimAnswer, transformInBackground, canonicalTransform, storedImageSize, MIME_BY_EXT, assetSecurityHeaders, safeDownloadName, blobLocalPath, type TransformParams } from '../../media/media.ts'
import { type Env, type Http, type Helpers, ROOT } from './shared.ts'
import { agents } from '../../agent/index.ts'
import { mcpCredential, withDefaultProject, credentialFromRef } from '../../mcp/credential.ts'
import { addPreviewOriginsToCsp, previewOrigins } from '../../preview/preview.ts' // TES-009
import { addMapOriginsToCsp, DEFAULT_MAP_ORIGINS, mapOrigins } from '../../maps/settings.ts' // TES-385
import { DATASET_NAME } from '../../lib/names.ts'
import { assetCacheTag } from '../../cache/http.ts' // H (0.15)
import { mediaAccess, privateCacheHeaders, type MediaKind } from '../../media/private.ts' // TES-022
import { deliverySettings } from '../../media/settings.ts' // QQ
import { deliveryTransform, isAnimated, servesStored, wantsOriginal } from '../../media/optimize.ts' // QQ
import { resolveImageQuery } from '../../media/presets.ts' // TES-543
import { can } from '../../auth/permissions.ts'

export function registerDelivery(http: Http, app: App, h: Helpers) {
  const { body } = h
  // ---------------------------------------------------------------- MCP
  http.post('/mcp', { whilePaused: true }, async (c) => {
    const pr = c.get('principal')
    // WS-O: project tokens, OAuth grants (one project or several) and personal agent tokens (src/mcp/credential.ts).
    const cred = mcpCredential(app, pr)
    // Browser-originated MCP calls must come from an origin allowed in the project's CORS list (DNS-rebinding/CSRF guard).
    const origin = c.req.header('origin')
    if (cred && origin && !h.isSelfOrigin(c, origin)) {
      const allowed = cred.projects().some((p) => app.admin.cors(p.id).some((r) => r.origin === origin && r.allowCredentials))
      if (!allowed) throw new SepareError(403, 'cors', `Origin ${origin} may not call the MCP endpoint`, { hint: 'Add it under Settings › API › CORS origins with "allow credentials"' })
    }
    const rpc = await body(c)
    if (cred) noteMcpClient(c, `${cred.kind}:${cred.id}`, rpc) // TES-361: the MCP client (clientInfo) for analytics
    // TES-728: a 2026-07-28 request gets Separe's own codes for 401 and 403, outside the JSON-RPC reserved range.
    const modern = !Array.isArray(rpc) && declaresVersion(rpc)
    if (!cred) {
      // WS-D: unauthenticated MCP requests get 401 + WWW-Authenticate so remote clients can start OAuth.
      c.header('WWW-Authenticate', agents(app).oauth.challenge())
      const id = Array.isArray(rpc) ? null : rpc?.id ?? null
      return c.json({ jsonrpc: '2.0', id, error: { code: refusalCode(modern, 'unauthorized'), message: 'Unauthorized: connect with OAuth or send Authorization: Bearer <separe token>', data: { code: 'unauthorized', hint: MCP_UNAUTHORIZED_HINT } } }, 401)
    }
    // A JSON-RPC batch is bounded, and spends one request of the credential's per-minute budget for every request in it
    // (the middleware took the first): batching is not a way around a token's rate limit.
    if (Array.isArray(rpc)) {
      if (rpc.length > mcpLimits.batch) {
        return c.json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: `A batch may hold at most ${mcpLimits.batch} requests (got ${rpc.length})`, data: { code: 'batch_too_large', max: mcpLimits.batch, hint: 'Send the requests in several batches, or one by one' } } }, 400)
      }
      for (let i = 1; i < rpc.length; i++) { const r = agents(app).takeRequest(pr); if (r && !r.decision.ok) throw r.refuse() }
    }
    // TES-446: a default project (/mcp?project=<id> or X-MCP-Project, like toolsets): a repository's connection works in its
    // project without a "project" argument; one outside the credential is refused on every request, with a hint.
    const defaultProject = (c.req.query('project') ?? c.req.header('x-mcp-project') ?? '').trim()
    let conn = cred
    if (defaultProject) {
      const err = defaultProjectError(cred, defaultProject)
      if (err) {
        const id = Array.isArray(rpc) ? null : rpc?.id ?? null
        return c.json({ jsonrpc: '2.0', id, error: { code: refusalCode(modern, 'forbidden'), message: err.message, data: { code: err.code, hint: err.hint, ...(err.details ? { details: err.details } : {}) } } }, err.status as 403)
      }
      conn = withDefaultProject(cred, defaultProject)
    } else {
      // A one-project OAuth grant whose organization turned off personal agent access: say so instead of offering nothing.
      const only = cred.projects()
      const err = only.length === 1 && cred.kind === 'token' ? cred.denial?.(only[0].id) : null
      if (err) {
        const id = Array.isArray(rpc) ? null : rpc?.id ?? null
        return c.json({ jsonrpc: '2.0', id, error: { code: refusalCode(modern, 'forbidden'), message: err.message, data: { code: err.code, hint: err.hint } } }, 403)
      }
    }
    // 0.17: tool sets (default "core"): /mcp?toolsets=core,i18n or the X-MCP-Toolsets header (GitHub's MCP convention).
    // TES-726: the headers go along, so a 2026-07-28 request is checked against them (MCP-Protocol-Version, Mcp-Method,
    // Mcp-Name); a JSON-RPC error of that revision comes with its HTTP status (400, 404).
    // TES-747: a name that is not a toolset is refused like an unknown default project, never answered with an empty list.
    const toolsets = c.req.query('toolsets') ?? c.req.header('x-mcp-toolsets') ?? null
    const unknownSets = unknownToolsets(app, parseToolsets(toolsets))
    if (unknownSets.length) {
      const id = Array.isArray(rpc) ? null : rpc?.id ?? null
      const valid = validToolsets(app)
      const first = unknownSets[0]
      return c.json({ jsonrpc: '2.0', id, error: { code: -32602, message: `${unknownSets.map((u) => `"${u.name}"`).join(', ')} ${unknownSets.length > 1 ? 'are not toolsets' : 'is not a toolset'} (?toolsets= of the MCP URL)`,
        data: { code: 'unknown_toolset', unknown: unknownSets.map((u) => u.name), valid, hint: `${first.closest ? `Did you mean "${first.closest}"? ` : ''}Toolsets: ${valid.join(', ')}. Leave ?toolsets out for the core tools; get_project_context { tools: true } lists each toolset's tools.` } } }, 400)
    }
    const res = await handleMcp(app, conn, rpc, { toolsets, http: { header: (n) => c.req.header(n) } })
    if (res.status === 202) return c.body(null, 202)
    // 2026-07-28 subscriptions/listen: the acknowledgement and the end of the subscription, as one finished SSE response.
    if (res.sse) return sseMessages(res.sse)
    // TES-728: an open subscription. It holds a live connection slot of the credential (like a live stream and a
    // waiting wait_for_changes call), and reads the credential again on every check.
    if (res.listen) {
      const key = liveCapKey(pr)
      const slot = live(app).admit(key)
      if (!slot) {
        return c.json({ jsonrpc: '2.0', id: res.listen.id, error: { code: OWN.tooManyConnections, message: 'Too many open live connections for this credential', data: { code: 'too_many_connections', limit: live(app).options.maxPerClient, hint: 'Close subscriptions and live streams you no longer read, and wait for your wait_for_changes calls to return; one subscription can carry every list and up to 100 resources' } } }, 429, { 'Retry-After': '10' })
      }
      const recheck = principalRecheck(app, c, (p) => (p.kind === 'personal' && !credentialFromRef(app, { kind: 'personal', id: p.credential.id }, null) ? null : p))
      const current = () => {
        const now = recheck()
        const cr = now ? mcpCredential(app, now) : null
        return cr && defaultProject ? (defaultProjectError(cr, defaultProject) ? null : withDefaultProject(cr, defaultProject)) : cr
      }
      return listenResponse(app, res.listen, { current, key, slot, signal: c.req.raw.signal })
    }
    return c.json(res.json as object, res.status as 200, res.headers)
  })
  // Stateless in every revision: no session (an Mcp-Session-Id header is ignored, none is minted), no GET stream.
  http.get('/mcp', (c) => c.body('This MCP endpoint is stateless (POST JSON-RPC only)', 405))
  http.delete('/mcp', (c) => c.body(null, 405))

  // ---------------------------------------------------------------- CDN: images (with transforms) & files
  const serveFile = (c: Context<Env>, path: string, contentType: string, extra: Record<string, string> = {}) => {
    const st = statSync(path)
    const range = c.req.header('range')
    const headers: Record<string, string> = { 'content-type': contentType, 'cache-control': 'public, max-age=31536000, immutable', 'accept-ranges': 'bytes', ...assetSecurityHeaders(contentType), ...extra }
    if (range) {
      // The first range of `bytes=start-end`, `bytes=start-` or `bytes=-suffix` (OO: a suffix longer than the file is the
      // whole file; a range past the end is 416 with the size, as RFC 9110 says, instead of the whole file).
      const m = /^bytes=(\d*)-(\d*)/.exec(range.trim())
      if (m && (m[1] || m[2])) {
        const start = m[1] ? Number(m[1]) : Math.max(0, st.size - Number(m[2]))
        const end = m[1] && m[2] ? Math.min(Number(m[2]), st.size - 1) : st.size - 1
        if (start <= end && start < st.size && !(!m[1] && Number(m[2]) === 0)) {
          headers['content-range'] = `bytes ${start}-${end}/${st.size}`
          headers['content-length'] = String(end - start + 1)
          return new Response(Readable.toWeb(createReadStream(path, { start, end })) as ReadableStream, { status: 206, headers })
        }
        if (!m[1] || start >= st.size) return new Response(null, { status: 416, headers: { ...headers, 'content-range': `bytes */${st.size}` } })
      }
    }
    headers['content-length'] = String(st.size)
    return new Response(Readable.toWeb(createReadStream(path)) as ReadableStream, { status: 200, headers })
  }
  const blobPath = async (pid: string, kind: 'images' | 'files' | 'thumbs', file: string) => {
    if (!/^[a-f0-9]{40}(-\d+x\d+)?\.[a-z0-9]{1,8}$/.test(file)) throw notFound('Asset')
    if (!app.admin.project(pid)) throw notFound('Asset')
    const path = await blobLocalPath(app.blobs, app.blobKey(pid, `${kind}/${file}`)) // P: S3 reads through a local cache
    if (!path) throw notFound('Asset')
    return path
  }
  /** H (0.15): CDN cache tags of an asset response (Cloudflare Cache-Tag, Fastly Surrogate-Key); purged when the file is deleted. */
  const assetTags = (pid: string, file: string) => { const t = assetCacheTag(pid, file.slice(0, 40)); return { 'cache-tag': t, 'surrogate-key': t } }
  /**
   * TES-022: headers that replace the public caching of an asset: none for public assets; for an asset protected by a
   * private dataset `private` caching and no CDN cache tags (an asset purge must never name it, a CDN never keeps it).
   */
  const gate = (c: Context<Env>, kind: MediaKind, file: string): Record<string, string> | null => {
    const a = mediaAccess(app, c, kind, c.req.param('pid')!, c.req.param('dataset')!, file)
    return a.protected ? privateCacheHeaders(a) : null
  }
  /**
   * TES-543: may this request use any transform parameter in a "presets only" project? The Studio (session cookie) and
   * tokens with content:read on the dataset may; anonymous requests, the media host (credentials are ignored there)
   * and signed URLs (the signature covers the asset, not its parameters) may not.
   */
  const canTransformFreely = (c: Context<Env>, pid: string, dataset: string): boolean => {
    const pr = c.get('principal')
    return !!pr && pr.kind !== 'anonymous' && can(app.identity.access(pr, pid), 'content:read', dataset)
  }
  http.get('/images/:pid/:dataset/:file', { fromAnywhere: true }, async (c) => {
    const file = c.req.param('file')
    const path = await blobPath(c.req.param('pid'), 'images', file)
    const priv = gate(c, 'images', file)
    const res = await serveImage(c, path, priv)
    if (priv) return res
    // TES-982: a size can take seconds to make. A file that turned private meanwhile does not leave with public caching:
    // the CDN was purged at the change, so it would keep this copy for a year.
    let now: Record<string, string> | null
    try { now = gate(c, 'images', file) } catch (e) { await res.body?.cancel(); throw e }
    if (now) { for (const k of ['cache-tag', 'surrogate-key']) res.headers.delete(k); for (const [k, v] of Object.entries(now)) res.headers.set(k, v) }
    return res
  })
  const serveImage = async (c: Context<Env>, path: string, priv: Record<string, string> | null): Promise<Response> => {
    const file = c.req.param('file')!
    const pid = c.req.param('pid')!
    const tags = priv ?? assetTags(pid, file)
    const ext = extname(file).slice(1)
    const url = new URL(c.req.url)
    const type = MIME_BY_EXT[ext] ?? 'application/octet-stream'
    // QQ: `dl` downloads the stored original (named like the file asset download), `original=1` shows it.
    const dl = url.searchParams.get('dl')
    if (dl !== null) return serveFile(c, path, type, { ...tags, 'content-disposition': `attachment; filename="${safeDownloadName(dl && dl !== '1' ? dl : file)}"` })
    if (ext === 'svg') return serveFile(c, path, 'image/svg+xml', tags) // never rasterized; sandboxed by assetSecurityHeaders (TES-210)
    const accept = c.req.header('accept') ?? ''
    // TES-543: a named preset (?preset=card), and "presets only" for requests that cannot read the dataset.
    const media = app.admin.project(pid)?.settings.media
    const query = resolveImageQuery(url.searchParams, media, { free: () => canTransformFreely(c, pid, c.req.param('dataset')!) })
    // TES-707: a request wider than the image (fit max) is the image at its own width: one cache entry for all of them.
    const size = storedImageSize(file)
    const parsed = parseTransform(query, accept)
    const params = parsed && size ? canonicalTransform(parsed, size.width, size.height) : parsed
    const delivery = deliverySettings(media)
    const maxCacheBytes = app.config.imageCacheMb * 1024 * 1024
    /**
     * A variant that is not ready in time (busy transform pool) is still an image a browser can show, since browsers
     * never retry an <img>: the optimized rendition when it is cached, else the stored file. Never kept by a browser or
     * CDN (no-store), so the next request gets the real variant, which is made meanwhile.
     */
    const transformOrFallback = async (p: Parameters<typeof transformImage>[2]): Promise<Response | Awaited<ReturnType<typeof transformImage>>> => {
      try {
        return await transformImage(path, ext, p, app.cacheDir, { maxCacheBytes })
      } catch (e) {
        if (!isTransformBusy(e)) throw e
        noteTransformFallback()
        const rendition = delivery.optimize ? cachedTransform(path, ext, deliveryTransform(delivery, accept), app.cacheDir) : null
        const fallback = rendition && statSync(rendition.path).size < statSync(path).size ? rendition : { path, contentType: type }
        return serveFile(c, fallback.path, fallback.contentType, { ...tags, 'cache-control': priv ? 'private, no-store' : 'no-store', 'x-image-fallback': fallback.path === path ? 'original' : 'rendition' })
      }
    }
    /**
     * TES-707: a fast first answer. AVIF that `Accept` chose (auto=format, or a plain URL) and that is not cached yet is
     * answered with the WebP of the same size (cached, or made now: about half the time of AVIF) while the AVIF is made
     * in the background, ahead of other background work, for the next request. The WebP answer is interim: no ETag,
     * `X-Image-Fallback: webp`, and cacheable for 60 s only (`Vary: Accept`): long enough that a burst of visitors behind
     * a CDN or a browser re-rendering the page does not come back to the origin, short enough that they get the AVIF
     * (immutable, a year) on the next visit. An explicit fm=avif is always answered with AVIF.
     */
    const webpFirst = async (p: TransformParams): Promise<Response | Awaited<ReturnType<typeof transformImage>>> => {
      if (p.fm !== 'avif' || cachedTransform(path, ext, p, app.cacheDir)) return transformOrFallback(p)
      const webp = await transformOrFallback({ ...p, fm: 'webp' })
      transformInBackground(path, ext, p, app.cacheDir, { maxCacheBytes, front: true }) // also after a fallback: the next visitor gets the AVIF
      if (webp instanceof Response) return webp
      noteInterimAnswer()
      // The plain URL is never worse than the file itself.
      const original = !hasParams && statSync(webp.path).size >= statSync(path).size
      return serveFile(c, original ? path : webp.path, original ? type : webp.contentType, { ...tags, 'cache-control': priv ? 'private, max-age=60' : 'public, max-age=60', vary: 'Accept', 'x-image-fallback': original ? 'original' : 'webp' })
    }
    const hasParams = !!params
    if (!params) {
      // QQ: a plain URL serves the optimized rendition (settings.media.delivery), unless ?original=1 asks for the file.
      if (wantsOriginal(url.searchParams) || !delivery.optimize || await isAnimated(path, ext)) return serveFile(c, path, type, tags)
      const out = await webpFirst(deliveryTransform(delivery, accept))
      if (out instanceof Response) return out
      const vary = { vary: 'Accept' }
      // TES-452: a 304 of a protected asset repeats its private caching (a shared cache must never start keeping it).
      if (c.req.header('if-none-match') === `"${out.etag}"`) return c.body(null, 304, { etag: `"${out.etag}"`, ...vary, ...(priv ?? {}) })
      // Never worse than the file itself: a small or already well-compressed image is served as stored.
      if (statSync(out.path).size >= statSync(path).size) return serveFile(c, path, type, { etag: `"${out.etag}"`, ...tags, ...vary })
      return serveFile(c, out.path, out.contentType, { etag: `"${out.etag}"`, ...tags, ...vary })
    }
    // An animated image is served as uploaded whatever the parameters (a transform keeps one frame); an explicit
    // fm=jpg/pjpg/png is the exception: a still of the first frame, for a poster.
    if (await isAnimated(path, ext) && servesStored(query)) return serveFile(c, path, type, tags)
    const out = await (query.get('auto') === 'format' && !query.has('fm') ? webpFirst(params) : transformOrFallback(params))
    if (out instanceof Response) return out
    if (c.req.header('if-none-match') === `"${out.etag}"`) return c.body(null, 304, priv ?? {})
    return serveFile(c, out.path, out.contentType, { etag: `"${out.etag}"`, ...tags, ...(query.get('auto') === 'format' ? { vary: 'Accept' } : {}) })
  }
  http.get('/files/:pid/:dataset/:file', { fromAnywhere: true }, async (c) => {
    const file = c.req.param('file')
    const path = await blobPath(c.req.param('pid'), 'files', file)
    const priv = gate(c, 'files', file)
    const ext = extname(file).slice(1)
    const dl = c.req.query('dl')
    const type = MIME_BY_EXT[ext] ?? 'application/octet-stream'
    // WS-P: the quoted filename is WS-S's safe ASCII fallback; RFC 6266 filename* keeps non-ASCII names (Výroční zpráva.pdf).
    const raw = dl && dl !== '1' ? dl : file
    const utf = raw.replace(/[\u0000-\u001f"\\/]/g, '').slice(0, 200)
    const star = /[^\x20-\x7e]/.test(utf) ? `; filename*=UTF-8''${encodeURIComponent(utf).replace(/['()*]/g, (ch) => '%' + ch.charCodeAt(0).toString(16).toUpperCase())}` : ''
    // Unknown types (HTML, XML, executables end up here) are never shown inline.
    // WS-S (S-40): a PDF cannot carry a CSP (browsers' PDF viewers break under object-src/sandbox), and a PDF opened on
    // the CMS origin runs in a viewer next to the Studio session. PDFs are shown inline only to the Studio's own viewer
    // (same-origin frame or tab) or when the project opts in (settings.media.inlinePdf); otherwise they download.
    const pdfInline = type === 'application/pdf' && !dl && (isStudioRequest(c) || app.admin.project(c.req.param('pid'))?.settings.media?.inlinePdf === true)
    const disposition = dl || type === 'application/octet-stream' || (type === 'application/pdf' && !pdfInline) ? `attachment; filename="${safeDownloadName(raw)}"${star}` : 'inline'
    // TES-386: a public video and its WebVTT tracks play on websites with <video crossorigin> (cross-origin <track>s need
    // CORS), as on the media host. Files of private datasets never get it.
    const cors: Record<string, string> = !priv ? { 'access-control-allow-origin': '*' } : {}
    return serveFile(c, path, type, { 'content-disposition': disposition, ...(priv ?? assetTags(c.req.param('pid'), file)), ...cors, ...(type === 'application/pdf' ? { 'x-frame-options': 'SAMEORIGIN' } : {}) })
  })
  // WS-P (TES-223): preview images of PDFs and videos (made in the Studio, re-encoded to WebP by the server).
  http.get('/thumbs/:pid/:dataset/:file', { fromAnywhere: true }, async (c) => {
    const file = c.req.param('file')
    if (!/^[a-f0-9]{40}\.webp$/.test(file)) throw notFound('Thumbnail')
    // WS-S (S-42): thumbnails are stored per dataset.
    const pid = c.req.param('pid'), dataset = c.req.param('dataset')
    if (!app.admin.project(pid) || !DATASET_NAME.test(dataset)) throw notFound('Thumbnail')
    const path = await blobLocalPath(app.blobs, app.blobKey(pid, `thumbs/${dataset}/${file}`))
    const priv = gate(c, 'thumbs', file) // after the wait for the storage: the file as it is now
    if (!path) throw notFound('Thumbnail')
    return serveFile(c, path, 'image/webp', priv ?? { 'cache-control': 'public, max-age=86400', ...assetTags(pid, file) })
  })
  /** A request made by the Studio itself: same-origin fetch metadata (browsers send Sec-Fetch-Site). */
  const isStudioRequest = (c: Context<Env>) => c.req.header('sec-fetch-site') === 'same-origin'

  // ---------------------------------------------------------------- Studio (admin SPA)
  // Production: the Vite build in admin/dist. Fallback for a fresh checkout without a build: a hint page.
  const TYPES: Record<string, string> = { '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.html': 'text/html; charset=utf-8',
    '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff', '.webp': 'image/webp', '.txt': 'text/plain; charset=utf-8' }
  const adminHeaders = { 'referrer-policy': 'same-origin', 'x-frame-options': 'DENY', 'cross-origin-opener-policy': 'same-origin-allow-popups' }
  // WS-S (TES-218): Content-Security-Policy for the Studio. Inline scripts of index.html (theme bootstrap, plugin import
  // map) are allowed by hash; everything else loads from this origin. Images and media may come from https (site
  // previews, OAuth client logos); connect-src adds map style hosts (TES-385). SEPARE_STUDIO_CSP replaces the policy ("off" disables it).
  // L2: the embed field's "Play" shows the provider's player in a sandboxed iframe; only these origins are framed
  // (keep in sync with PLAYER_HOSTS in admin/src/fields/EmbedInput.tsx).
  const EMBED_PLAYER_ORIGINS = ['https://www.youtube.com', 'https://www.youtube-nocookie.com', 'https://player.vimeo.com', 'https://open.spotify.com', 'https://w.soundcloud.com', 'https://www.loom.com']
  // H (0.15): asset URLs on an http:// media host (local setups) must load in the Studio too; https: already covers the rest.
  const mediaSrc = app.config.mediaUrl?.startsWith('http://') ? ` ${new URL(app.config.mediaUrl).origin}` : ''
  let cspCache: { key: string; csp: string } | null = null
  const studioCsp = (html: string, key: string): string | null => {
    const override = env.raw('SEPARE_STUDIO_CSP')
    if (override === 'off') return null
    if (override) return override
    if (cspCache?.key === key) return cspCache.csp
    const hashes = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => `'sha256-${createHash('sha256').update(m[1]).digest('base64')}'`)
    const csp = [
      "default-src 'self'", `script-src 'self' ${hashes.join(' ')}`.trim(), "style-src 'self' 'unsafe-inline'", `img-src 'self' data: blob: https:${mediaSrc}`,
      "font-src 'self' data:", `connect-src 'self' ${DEFAULT_MAP_ORIGINS.join(' ')}` /* TES-385: the default map style (MapLibre fetches style, tiles, glyphs) */, `media-src 'self' blob: https:${mediaSrc}`, "worker-src 'self' blob:", `frame-src 'self' ${EMBED_PLAYER_ORIGINS.join(' ')}` /* WS-P: 'self' for the inline PDF viewer (asset responses carry their own CSP; Studio pages send X-Frame-Options: DENY) */,
      "frame-ancestors 'none'", "object-src 'none'", "base-uri 'self'", "form-action 'self'",
    ].join('; ')
    cspCache = { key, csp }
    return csp
  }
  // TES-009: the Presentation tool frames the website and posts the draft-mode form to it (so does the editor's "Open
  // preview"). TES-287 (audit R-21): a Studio page under /admin/p/<project>/… carries the preview origins of that one
  // project, and only when the signed-in user may use it; every other page carries none. Tenants no longer widen each
  // other's CSP and large instances have no shared budget to overflow. The page names its project in
  // <meta name="separe-csp-project">, and the Studio does a full navigation when a client-side move to another
  // project needs its origins (admin/src/lib/csp.ts).
  const PREVIEW_CSP_BUDGET = 2048 // bytes of origins, added twice (frame-src and form-action); proxies cap headers at 4-8 KB
  const cspProject = (c: Context<Env>): string | null => {
    const pr = c.get('principal')
    if (pr?.kind !== 'user') return null
    const m = /^\/admin\/p\/([^/]+)/.exec(c.req.path)
    if (!m) return null
    let pid: string
    try { pid = decodeURIComponent(m[1]) } catch { return null }
    const project = app.admin.project(pid)
    if (!project) return null
    return reachesProject(pr, project) && app.identity.userAccess(project.id, pr.user) ? project.id : null // TES-493: a see-as session of one project
  }
  const withPreviewOrigins = (csp: string | null, pid: string | null): string | null => {
    if (!csp || !pid || env.isSet('SEPARE_STUDIO_CSP')) return csp
    const origins: string[] = []
    let size = 0
    for (const o of previewOrigins(app.admin.project(pid)!.settings)) {
      if (size + o.length + 1 > PREVIEW_CSP_BUDGET) break
      origins.push(o); size += o.length + 1
    }
    return addPreviewOriginsToCsp(csp, origins)
  }
  // TES-385: a project's own map style (settings.map) loads from its origins; only on that project's pages.
  const withMapOrigins = (csp: string | null, pid: string | null): string | null => {
    if (!csp || !pid || env.isSet('SEPARE_STUDIO_CSP')) return csp
    return addMapOriginsToCsp(csp, mapOrigins(app.admin.project(pid)!.settings).filter((o) => !DEFAULT_MAP_ORIGINS.includes(o)))
  }
  const indexResponse = (c: Context<Env>, index: string) => {
    let html = readFileSync(index).toString('utf8')
    const pid = cspProject(c)
    const csp = withMapOrigins(withPreviewOrigins(studioCsp(html, `${index}:${statSync(index).mtimeMs}`), pid), pid)
    // A <meta> element, not a script: the script hashes of the CSP stay valid. Project ids are generated ([a-z0-9_-]).
    html = html.replace(/<head>/i, `<head><meta name="separe-csp-project" content="${pid && /^[\w-]+$/.test(pid) ? pid : ''}">`)
    return c.body(html, 200, { 'content-type': TYPES['.html'], 'cache-control': 'no-cache', ...adminHeaders, ...(csp ? { 'content-security-policy': csp } : {}) })
  }
  const distDir = resolve(ROOT, 'admin', 'dist')
  // Without a build, Studio pages answer with admin/index.html (the dev entry and its CSP: the unit tests run without a
  // build); no other file under admin/ is ever served (TES-218).
  const devDir = resolve(ROOT, 'admin')
  http.get('/admin', { fromAnywhere: true }, (c) => c.redirect('/admin/'))
  http.get('/admin/*', { fromAnywhere: true }, (c) => {
    const base = existsSync(join(distDir, 'index.html')) ? distDir : devDir
    const rel = decodeURIComponent(c.req.path.replace(/^\/admin\/?/, '')) || 'index.html'
    const file = resolve(base, rel)
    const inside = file.startsWith(base + '/') || file === base
    if (!inside || !existsSync(file) || statSync(file).isDirectory()) {
      const index = join(base, 'index.html')
      if (!existsSync(index)) return c.text('Studio not built yet: run `npm run build:admin`', 503)
      return indexResponse(c, index)
    }
    if (base === devDir) return c.text('Studio not built yet: run `npm run build:admin`', 503) // TES-218: never serve admin/ sources
    if (extname(file) === '.html') return indexResponse(c, file) // TES-218: every Studio page carries the CSP
    // Vite emits content-hashed files under assets/: cache them forever.
    const hashed = rel.startsWith('assets/')
    const cache = hashed ? 'public, max-age=31536000, immutable' : 'no-cache'
    const type = TYPES[extname(file)] ?? 'application/octet-stream'
    // TES-311: the Studio's scripts and styles go out compressed (about 1.2 MB → 0.35 MB on the first Content load).
    // Hashed files never change, so each one is compressed once and kept in memory.
    const enc = hashed && COMPRESSIBLE.test(type) ? pickEncoding(c.req.header('accept-encoding')) : null
    if (enc) {
      const body = compressedAsset(file, enc)
      return c.body(body, 200, { 'content-type': type, 'content-encoding': enc, vary: 'Accept-Encoding', 'cache-control': cache, ...adminHeaders })
    }
    return c.body(readFileSync(file), 200, { 'content-type': type, 'cache-control': cache, ...(hashed && COMPRESSIBLE.test(type) ? { vary: 'Accept-Encoding' } : {}), ...adminHeaders })
  })

}

const COMPRESSIBLE = /^(text\/|application\/(javascript|json)|image\/svg)/
const compressedCache = new Map<string, Uint8Array<ArrayBuffer>>()
/** Brotli when the browser takes it, else gzip; null for identity. */
function pickEncoding(accept: string | undefined): 'br' | 'gzip' | null {
  const a = (accept ?? '').toLowerCase()
  return /\bbr\b/.test(a) ? 'br' : /\bgzip\b/.test(a) ? 'gzip' : null
}
function compressedAsset(file: string, enc: 'br' | 'gzip'): Uint8Array<ArrayBuffer> {
  const key = `${enc}:${file}`
  let out = compressedCache.get(key)
  if (!out) {
    const raw = readFileSync(file)
    out = (enc === 'br' ? brotliCompressSync(raw, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 9, [zlibConstants.BROTLI_PARAM_SIZE_HINT]: raw.length } }) : gzipSync(raw, { level: 9 })) as Uint8Array<ArrayBuffer>
    if (compressedCache.size > 2000) compressedCache.clear() // a rebuilt Studio has new names; never grow without bound
    compressedCache.set(key, out)
  }
  return out
}
