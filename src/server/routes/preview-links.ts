// TES-561: preview links (core since TES-888; src/preview-links/). The project's Who can share (settings `share`)
// decides who makes links: 403 preview_sharing_not_allowed otherwise; with "nobody" the public page answers as it does
// for a link that does not exist. Listing and revoking stay with preview:share, so links can always be cleaned up.
//
// Management (a project; preview:share in the link's dataset, and read access to what the link shows):
//   GET    /v1/projects/:pid/preview-links            ?dataset= &document= | &release= | &file= &status=active,expiring,… &q= &sort= &order= &page= &pageSize=
//   POST   /v1/projects/:pid/preview-links            { document | release | files: [asset ids], dataset?, label?, expiresInDays? | expiresAt?, allowDownload? (files) } → 201 { link, url }
//   GET    /v1/projects/:pid/preview-links/settings   the settings in effect (preview:share reads, admin changes)
//   PATCH  /v1/projects/:pid/preview-links/settings   { share?, defaultExpiryDays?, maxExpiryDays?, releases?, dryRun? } (null: the default; retentionDays
//                                                     only through PATCH /v1/projects/:pid/retention { previewLinks }, TES-823)
//   POST   /v1/projects/:pid/preview-links/revoke     { ids: [...] } revoke several at once
//   GET    /v1/projects/:pid/preview-links/:id
//   PATCH  /v1/projects/:pid/preview-links/:id        { label?, expiresInDays? | expiresAt?, allowDownload? (files) }
//   DELETE /v1/projects/:pid/preview-links/:id        revoke (the row stays in the lists until the retention deletes it)
//
// Public (no sign-in; the secret in the path is the credential, redacted in the request log as a `token` parameter):
//   GET /preview/:token             the document, the list of the release's documents, or the files
//   GET /preview/:token/:document   one document of a release; for files, one file by its number in the link
//   GET /preview/:token/file/:file  the bytes of file <n> (?size=thumb|large a preview, ?dl=1 the download), or all.zip
import type { Context } from 'hono'
import type { App } from '../context.ts'
import type { Env, Http, Helpers } from './shared.ts'
import type { Access } from '../../auth/permissions.ts'
import { SepareError } from '../../lib/errors.ts'
import { can } from '../../auth/permissions.ts'
import { randomSecret } from '../../lib/ids.ts'
import { readPaging, pageArray } from '../../lib/paging.ts'
import { RateLimiter, networkKey } from '../../lib/rate-limit.ts'
import { clientIp } from '../../identity/request.ts'
import { dryRunOf, noStore } from './shared.ts'
import { previewLinks, PREVIEW_LINK_LIMITS, PREVIEW_PATH, PREVIEW_LINK_STATUSES, type PreviewLink, type PreviewLinkStatus } from '../../preview-links/service.ts'
import { previewPage } from '../../preview-links/page.ts'
import { statusPage, type PreviewPage } from '../../preview-links/shell.ts'
import { sharedFile, sharedZip } from '../../preview-links/files.ts' // TES-979
import {
  PREVIEW_LINK_DEFAULTS, PREVIEW_LINK_RANGES, effectivePreviewLinkSettings, mergePreviewLinkSettings, projectPreviewLinkSettings, setProjectPreviewLinkSettings,
} from '../../preview-links/settings.ts'
import { guardRetention } from './retention.ts'

const SORTS = ['createdAt', 'expiresAt', 'lastOpenedAt', 'openCount', 'label', 'target', 'status'] as const
const STATUS_ORDER: Record<PreviewLinkStatus, number> = { expiring: 0, active: 1, suspended: 2, expired: 3, revoked: 4 }

export function registerPreviewLinks(http: Http, app: App, h: Helpers) {
  const svc = previewLinks(app) // made at boot: its listeners revoke the links of a deleted document or release
  const base = '/v1/projects/:pid/preview-links'

  /** The caller, with preview:share in at least one dataset of the project (each link is then checked in its own dataset). */
  const caller = (c: Context<Env>): { a: Access; project: NonNullable<ReturnType<App['admin']['project']>> } => {
    const a = h.access(c, c.req.param('pid')!)
    const project = app.admin.project(a.projectId)!
    if (!app.admin.datasets(project.id).some((d) => can(a, 'preview:share', d.name))) h.need(a, 'preview:share')
    return { a, project }
  }
  const one = (v: string | undefined) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)

  http.get(base, (c) => {
    const { a, project } = caller(c)
    const q = c.req.query()
    const dataset = one(q.dataset)
    if (dataset) { const ds = app.dataset(project, dataset); h.need(a, 'preview:share', ds.name) }
    if ([q.document, q.release, q.file].filter((v) => one(v)).length > 1) throw new SepareError(400, 'bad_request', 'Filter by a document, a release or a file, one of them', { hint: 'Send ?document=<id>, ?release=<id> or ?file=<asset id>' })
    const statuses = one(q.status)?.split(',').map((s) => s.trim()).filter(Boolean)
    const bad = statuses?.filter((s) => !(PREVIEW_LINK_STATUSES as string[]).includes(s))
    if (bad?.length) throw new SepareError(400, 'bad_request', `Unknown status: ${bad.join(', ')}`, { details: { allowed: PREVIEW_LINK_STATUSES }, hint: `Send ?status= with one or more of ${PREVIEW_LINK_STATUSES.join(', ')}, separated by commas` })
    const paging = readPaging(q, { sorts: SORTS, defaultSort: 'createdAt', defaultOrder: 'desc', defaultPageSize: 50 })
    const all = svc.list(project, a, {
      dataset, kind: one(q.document) ? 'document' : one(q.release) ? 'release' : one(q.file) ? 'files' : undefined, targetId: one(q.document) ?? one(q.release) ?? one(q.file),
      statuses: statuses as PreviewLinkStatus[] | undefined, q: one(q.q),
    })
    const { rows, ...page } = pageArray<PreviewLink, (typeof SORTS)[number]>(all, paging, {
      createdAt: (l) => l.createdAt, expiresAt: (l) => l.expiresAt, lastOpenedAt: (l) => l.lastOpenedAt, openCount: (l) => l.openCount,
      label: (l) => l.label.toLowerCase(), target: (l) => l.target.title.toLowerCase(), status: (l) => STATUS_ORDER[l.status],
    })
    noStore(c); return c.json({ links: rows, ...page, canCopy: svc.storesLinks })
  })

  http.post(base, async (c) => {
    const { a, project } = caller(c)
    const b = await h.body<Record<string, unknown>>(c)
    if (Array.isArray(b)) throw new SepareError(400, 'invalid_preview_link', 'The body must be an object', { hint: 'Send { "document": "<id>" }, { "release": "<id>" } or { "files": ["<asset id>", …] }, with "label" and "expiresInDays" or "expiresAt" (both optional)' })
    const ds = app.dataset(project, typeof b.dataset === 'string' && b.dataset ? b.dataset : undefined)
    h.need(a, 'preview:share', ds.name)
    const { link, url } = svc.create({ project, ds, access: a }, b)
    noStore(c); return c.json({ link, url, shownOnce: !svc.storesLinks }, 201)
  })

  // ---- settings (static paths before /:id)
  const settingsView = (pid: string, a: Access, stored = projectPreviewLinkSettings(app, pid)) => ({
    settings: stored, effective: effectivePreviewLinkSettings(stored), defaults: PREVIEW_LINK_DEFAULTS, ranges: PREVIEW_LINK_RANGES,
    limits: { perTarget: PREVIEW_LINK_LIMITS.perTarget, perProject: PREVIEW_LINK_LIMITS.perProject, label: PREVIEW_LINK_LIMITS.label, files: PREVIEW_LINK_LIMITS.files },
    canCopy: svc.storesLinks, canManage: can(a, 'admin'),
    // TES-888: whether the caller may make links now (the project's Who can share; preview:share is checked per dataset).
    canShare: svc.shareRefusal(app.admin.project(pid)!, a) === null,
  })
  http.get(`${base}/settings`, (c) => {
    const { a, project } = caller(c)
    return c.json(settingsView(project.id, a))
  })
  http.patch(`${base}/settings`, { dryRun: true }, async (c) => {
    const a = h.access(c, c.req.param('pid')!)
    h.need(a, 'admin')
    const b = await h.body<Record<string, unknown>>(c)
    if (Array.isArray(b)) throw new SepareError(400, 'invalid_preview_link_settings', 'Preview link settings must be an object', { hint: 'Send { "share"?, "defaultExpiryDays"?, "maxExpiryDays"?, "releases"?, "retentionDays"? }' })
    const { dry, rest } = dryRunOf(c, b)
    // TES-823: how long ended links stay is set on Data retention (PATCH …/retention { previewLinks }).
    // Invalid values are refused first (400 invalid_preview_link_settings).
    const cur = projectPreviewLinkSettings(app, a.projectId)
    const next = mergePreviewLinkSettings(cur, rest)
    if ('retentionDays' in rest && !(rest.retentionDays === null && cur.retentionDays === undefined)) {
      guardRetention(c, a.projectId, 'previewLinks', 'retentionDays', rest.retentionDays, effectivePreviewLinkSettings(cur).retentionDays)
    }
    if (dry) return c.json({ ...settingsView(a.projectId, a, next), dryRun: true })
    setProjectPreviewLinkSettings(app, a.projectId, next)
    svc.cleanUp() // a shorter retention applies at once
    app.activity.record({ action: 'preview_link.settings_updated', category: 'settings', projectId: a.projectId, actor: a, target: { type: 'settings', id: 'previewLinks' }, details: { changed: Object.keys(rest), settings: next } })
    return c.json(settingsView(a.projectId, a))
  })

  http.post(`${base}/revoke`, { whileReadOnly: true }, async (c) => {
    const { a, project } = caller(c)
    const b = await h.body<Record<string, unknown>>(c)
    const ids = Array.isArray(b.ids) ? b.ids : null
    if (!ids || !ids.length || ids.length > 200 || ids.some((x) => typeof x !== 'string' || !x)) {
      throw new SepareError(400, 'bad_request', 'ids must be a list of 1 to 200 preview link ids', { hint: 'Send { "ids": ["plk_…", …] }; GET /v1/projects/<project>/preview-links lists them' })
    }
    const links = svc.revoke(project, a, ids as string[])
    noStore(c); return c.json({ revoked: links.length, links })
  })

  http.get(`${base}/:id`, (c) => {
    const { a, project } = caller(c)
    noStore(c); return c.json({ link: svc.get(project, a, c.req.param('id')!) })
  })
  http.patch(`${base}/:id`, async (c) => {
    const { a, project } = caller(c)
    const b = await h.body<Record<string, unknown>>(c)
    if (Array.isArray(b)) throw new SepareError(400, 'invalid_preview_link', 'The body must be an object', { hint: 'Send { "label"?: "…", "expiresAt"?: "<ISO time>" | "expiresInDays"?: <days>, "allowDownload"?: true | false (links of files) }' })
    noStore(c); return c.json({ link: svc.update(project, a, c.req.param('id')!, b) })
  })
  http.delete(`${base}/:id`, { whileReadOnly: true }, (c) => {
    const { a, project } = caller(c)
    noStore(c); return c.json({ link: svc.revoke(project, a, [c.req.param('id')!])[0] })
  })

  // ---- the public page
  // Wrong links from one network (IPv6 by /64): after 30 in a minute every further wrong one answers 429 until the minute
  // passes. A link that exists keeps opening: its holder may share a network with whoever is guessing.
  const wrongLinks = new RateLimiter([{ limit: 30, windowMs: 60_000 }])
  const origin = (u: string) => { try { return new URL(u).origin } catch { return '' } }
  const send = (c: Context<Env>, page: PreviewPage, nonce: string) => {
    const media = [...new Set([origin(app.config.publicUrl), origin(app.mediaBase)].filter(Boolean))].join(' ')
    return c.body(page.html, page.status, {
      'content-type': 'text/html; charset=utf-8',
      ...(page.status === 503 ? { 'retry-after': '30' } : {}),
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'x-robots-tag': 'noindex, nofollow, noarchive',
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'content-security-policy': `default-src 'none'; style-src 'nonce-${nonce}'; img-src 'self' ${media}; media-src 'self' ${media}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    })
  }
  /** The link of the request, or the page that says why it shows nothing. Every public route starts here, on every request. */
  const enter = (c: Context<Env>) => {
    const nonce = randomSecret(16)
    const secret = c.req.param('token') ?? ''
    const res = svc.resolve(secret)
    if (res.state === 'unknown') {
      const ip = networkKey(clientIp(c))
      if (!wrongLinks.allowed(ip)) return { refused: send(c, statusPage('limited', nonce), nonce) }
      wrongLinks.hit(ip)
      return { refused: send(c, statusPage('unknown', nonce), nonce) }
    }
    return res.state === 'ok' ? { res, secret, nonce } : { refused: send(c, statusPage(res.state, nonce), nonce) }
  }
  const open = (c: Context<Env>) => {
    const e = enter(c)
    if (e.refused) return e.refused
    const { res, secret, nonce } = e
    const page = previewPage(app, res, secret, { documentId: c.req.param('document'), lang: c.req.query('lang'), nonce, acceptLanguage: c.req.header('accept-language') })
    if (page.status === 200) svc.opened(res.link.id)
    return send(c, page, nonce)
  }
  http.get('/preview/:token', { fromAnywhere: true }, open)
  http.get('/preview/:token/:document', { fromAnywhere: true }, open)
  // TES-979: the files of a link. No other address opens them for a visitor, and this one asks the link every time.
  http.get('/preview/:token/file/:file', { fromAnywhere: true }, async (c) => {
    const e = enter(c)
    if (e.refused) return e.refused
    const { res, secret, nonce } = e
    const file = c.req.param('file')!
    const r = res.link.kind !== 'files' ? 'unknown' as const : file === 'all.zip' ? await sharedZip(app, c, res) : await sharedFile(app, c, res, file, `${PREVIEW_PATH}${secret}/${file}`)
    return typeof r === 'string' ? send(c, statusPage(r, nonce), nonce) : r
  })
}
