// 0.12.1: "Test the preview URL". The Studio cannot read the Presentation frame (another origin), so when a site answers
// "Invalid secret" the editor only sees the raw response. This check calls each site's draft-mode route from the server,
// the way the Studio does (POST, a fresh short-lived token as `secret`), and says what is wrong and how to fix it.
// Shared by POST /p/:pid/v1/preview/:dataset/check and the MCP tool check_preview.
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/service.ts'
import { SepareError } from '../lib/errors.ts'
import { limitsTypes } from '../auth/permissions.ts'
import { guardedFetch, allowPrivateNetwork } from '../lib/outbound.ts'
import { fillPreviewUrl, previewTargetConfigs, signPreviewToken } from './preview.ts'
import { exampleCommand, hasDemoContentModel } from '../../sdk/cli/demo-website.ts' // TES-780

export type PreviewCheckStatus = 'ok' | 'invalid_secret' | 'not_found' | 'method_not_allowed' | 'site_error' | 'unreachable' | 'blocked' | 'no_preview_url' | 'no_secret'

export interface PreviewCheck {
  site: string
  label: string
  /** The draft-mode URL that was called (the template filled in), or null when there is none. */
  url: string | null
  status: PreviewCheckStatus
  /** The site's HTTP status, when it answered. */
  httpStatus?: number
  /** The first characters of the site's answer for failures ("Invalid secret"), as text. */
  response?: string
  /** TES-748: `unreachable` because a loopback address refused the connection: nothing runs there (the demo's website). */
  notRunning?: boolean
  message: string
  hint?: string
}

const DOCS = 'docs/guides/visual-editing.md#check-the-preview-connection'
const DEMO_DOCS = 'docs/getting-started/demo.md#the-website'
const TIMEOUT_MS = 8000

/** What a status means for the person fixing it. `env` is where the site keeps the secret. */
function explain(status: PreviewCheckStatus, label: string, httpStatus?: number, url?: string | null, notRunning?: boolean, demo?: string): { message: string; hint?: string } {
  const env = 'SEPARE_PREVIEW_SECRET'
  if (status === 'unreachable' && notRunning) {
    let at = url ?? ''
    try { at = new URL(at).origin } catch { /* the URL as it is */ }
    return {
      message: `${label}: nothing answers at ${at}, so the website is not running`,
      hint: `Start the website${demo ? ` (the demo's website, the Next.js example: ${demo})` : ''}. The check runs on the Separe server's computer: a website on another computer can still work in your browser.`,
    }
  }
  switch (status) {
    case 'ok': return { message: `${label}: the draft-mode route accepted the token and turned draft mode on` }
    case 'invalid_secret': return {
      message: `${label}: the website rejected the preview secret (${httpStatus})`,
      hint: `Give the website the same secret as the project: set ${env} on the site (e.g. .env.local) to Settings › Websites › Draft preview (secret), and restart the site. ` +
        'The draft-mode route must check it with defineEnableDraftMode({ secret: process.env.' + env + ', projectId, dataset }); projectId and dataset must be this project and dataset.',
    }
    case 'not_found': return { message: `${label}: the draft-mode URL does not exist on the website (404)`, hint: 'Add the route (app/api/draft-mode/enable/route.ts for Next.js) or correct the preview URL in Settings › Websites › Draft preview (or Settings › Websites).' }
    case 'method_not_allowed': return { message: `${label}: the draft-mode route does not accept POST (405)`, hint: 'Export { GET, POST } from the enable route and update separe on the site: the Studio posts a short-lived token instead of putting the secret in the URL.' }
    case 'site_error': return { message: `${label}: the draft-mode route answered ${httpStatus}`, hint: 'Check the website\'s server log for the error.' }
    case 'unreachable': return { message: `${label}: the Separe server could not reach the website`, hint: 'Check that the site is running at that address. The check runs from the Separe server: a site that only runs on your computer can still work in your browser.' }
    case 'blocked': return { message: `${label}: the address is private, so the Separe server does not call it`, hint: 'Outbound requests follow the webhook policy: set SEPARE_ALLOW_PRIVATE_NETWORK=1 on a self-hosted server to allow private addresses. Your browser may still reach the site.' }
    case 'no_preview_url': return { message: `${label}: no draft-mode URL is set, so Presentation shows published content`, hint: 'Set the preview URL in Settings › Websites › Draft preview (or the site\'s preview URL in Settings › Websites).' }
    case 'no_secret': return { message: `${label}: the project has no preview secret, so draft mode cannot be turned on`, hint: `Set a secret in Settings › Websites › Draft preview and give the same value to the website as ${env}.` }
  }
}

const result = (t: { site: string; label: string }, url: string | null, status: PreviewCheckStatus, extra: { httpStatus?: number; response?: string; notRunning?: boolean } = {}, demo?: string): PreviewCheck =>
  ({ site: t.site, label: t.label, url, status, ...extra, ...explain(status, t.label, extra.httpStatus, url, extra.notRunning, demo) })

/** A loopback host (localhost, *.localhost, 127.0.0.0/8, ::1). */
function isLoopbackUrl(url: string): boolean {
  let host: string
  try { host = new URL(url).hostname.replace(/^\[|\]$/g, '').toLowerCase() } catch { return false }
  return host === 'localhost' || host.endsWith('.localhost') || /^127\.\d+\.\d+\.\d+$/.test(host) || host === '::1'
}

/** The connection was refused (nothing listens on the port), also when every address of a name refused it. */
function refused(e: unknown): boolean {
  const err = e as { code?: string; errors?: unknown[] } | null
  if (err?.code === 'ECONNREFUSED') return true
  return Array.isArray(err?.errors) && err.errors.length > 0 && err.errors.every(refused)
}

/** The first bytes of a response as one line of text (the body is never read in full). */
async function excerpt(res: Response): Promise<string | undefined> {
  if (!res.body) return undefined
  const reader = res.body.getReader()
  let text = ''
  try {
    const dec = new TextDecoder()
    while (text.length < 300) {
      const { value, done } = await reader.read()
      if (done) break
      text += dec.decode(value, { stream: true })
    }
  } catch { /* a broken body is not the point */ } finally { reader.cancel().catch(() => {}) }
  const plain = text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200)
  return plain || undefined
}

interface PreviewCheckOptions { site?: string; path?: string; fetch?: typeof guardedFetch }

export interface PreviewCheckResult {
  ok: boolean
  checks: PreviewCheck[]
  docs: string
  /**
   * TES-780: a project with the demo's content model: the command that starts its website (the Next.js example,
   * `separe demo website`), which the Studio and agents offer when the website does not answer.
   */
  demoWebsite?: { command: string; docs: string }
}

/** Call each preview target's draft-mode route the way the Studio does and classify the answer. */
export async function checkPreview(app: App, ctx: Ctx, opts: PreviewCheckOptions = {}): Promise<PreviewCheckResult> {
  // A token is minted for the call, so the same rule as POST …/preview/:dataset/token applies (WS-Y, Y-15).
  if (limitsTypes(ctx.access)) {
    throw new SepareError(403, 'preview_not_allowed', 'Draft mode on the website shows drafts of every document type; your role or token is limited to some types', {
      hint: 'Ask a project admin for a role without a type scope, or review the documents in the Studio',
    })
  }
  const demo = hasDemoContentModel(app.schemas.get(ctx.project.id).documentTypes().map((t) => t.name)) ? exampleCommand(app.config.publicUrl, ctx.project.id) : undefined
  const demoWebsite = demo ? { demoWebsite: { command: demo, docs: DEMO_DOCS } } : {}
  const path = typeof opts.path === 'string' && /^\/(?![/\\])/.test(opts.path) ? opts.path : '/'
  let targets = previewTargetConfigs(ctx.project.settings)
  try { const self = new URL(app.config.publicUrl).origin; targets = targets.filter((t) => t.origin !== self) } catch { /* no public URL */ }
  if (opts.site !== undefined) {
    targets = targets.filter((t) => t.site === opts.site)
    if (!targets.length) throw new SepareError(404, 'not_found', `Unknown site "${opts.site}" or it has no URL`, { hint: 'Sites and their URLs are in settings.sites; leave site out to check every site' })
  }
  if (!targets.length) {
    const none = { site: '', label: 'Preview' }
    return { ok: false, checks: [result(none, null, 'no_preview_url')], docs: DOCS, ...demoWebsite }
  }
  const secret = ctx.project.settings.preview?.secret
  const doFetch = opts.fetch ?? guardedFetch
  const allowPrivate = allowPrivateNetwork(app.config.publicUrl)
  const checks = await Promise.all(targets.map(async (t): Promise<PreviewCheck> => {
    if (!t.url) return result(t, null, 'no_preview_url')
    const url = fillPreviewUrl(t.url, { path, site: t.site })
    if (!secret) return result(t, url, 'no_secret')
    const { token } = signPreviewToken(secret, { projectId: ctx.project.id, dataset: ctx.ds.name })
    let res: Response
    try {
      res = await doFetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'Separe preview check' },
        body: new URLSearchParams({ secret: token, redirect: path, perspective: 'drafts' }).toString(),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      }, allowPrivate)
    } catch (e) {
      if (e instanceof SepareError && e.code === 'private_address') return result(t, url, 'blocked')
      return result(t, url, 'unreachable', { response: (e as Error)?.message?.slice(0, 200), ...(refused(e) && isLoopbackUrl(url) ? { notRunning: true } : {}) }, demo)
    }
    const s = res.status
    if (s < 400) { res.body?.cancel().catch(() => {}); return result(t, url, 'ok', { httpStatus: s }) }
    const response = await excerpt(res)
    const status: PreviewCheckStatus = s === 401 || s === 403 ? 'invalid_secret' : s === 404 ? 'not_found' : s === 405 ? 'method_not_allowed' : 'site_error'
    return result(t, url, status, { httpStatus: s, response })
  }))
  return { ok: checks.every((c) => c.status === 'ok'), checks, docs: DOCS, ...demoWebsite }
}
