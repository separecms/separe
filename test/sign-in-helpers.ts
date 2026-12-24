// TES-537: shared helpers of the sign-in tests: a harness whose instance mail goes to a fake SMTP transport (it
// "delivers"), browsers with their own cookie jar and IP, and the links the fake transport received.
import { securityHarness } from './security-helpers.ts'
import { EmailSendError, type EmailMessage, type EmailTransport } from '../src/email/mailer.ts'

/** An SMTP-like transport that delivers (in memory); `fail` makes every send fail. */
export class FakeSmtp implements EmailTransport {
  readonly name = 'smtp'
  sent: (EmailMessage & { from: string })[] = []
  fail = false
  async send(m: EmailMessage & { from: string }) {
    if (this.fail) throw new EmailSendError('connection refused', { code: 'email_send_failed' })
    this.sent.push(m); return { id: `fake-${this.sent.length}` }
  }
}

export const settle = (ms = 40) => new Promise((r) => setTimeout(r, ms))

export async function signInHarness() {
  const trustProxy = process.env.SEPARE_TRUSTED_PROXIES
  process.env.SEPARE_TRUSTED_PROXIES = 'loopback' // in-process requests count as loopback: X-Forwarded-For names each "network"
  const h = await securityHarness()
  const smtp = new FakeSmtp()
  h.app.identity.mailer.transport = smtp
  let ipSeq = 1
  const freshIp = () => `10.${20 + Math.floor(ipSeq / 62500)}.${Math.floor(ipSeq / 250) % 250}.${(ipSeq++ % 250) + 1}`

  /** A browser: its own cookie jar (session, the sign-in and step-up nonces, the known-device cookie) and IP. */
  function browser(ip = freshIp()) {
    const jar = new Map<string, string>()
    let csrf = ''
    async function req(method: string, path: string, body?: unknown, extra: Record<string, string> = {}) {
      const headers: Record<string, string> = { 'x-forwarded-for': ip, ...extra }
      if (body !== undefined) headers['content-type'] = 'application/json'
      if (jar.size) headers.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ')
      if (csrf && method !== 'GET') headers['x-csrf-token'] = csrf
      const res = await h.http.request(`http://cms.test${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
      for (const c of res.headers.getSetCookie()) {
        const [kv] = c.split(';'); const i = kv.indexOf('='); const k = kv.slice(0, i), v = kv.slice(i + 1)
        if (!v || /max-age=0/i.test(c)) jar.delete(k); else jar.set(k, v)
      }
      const text = await res.text()
      let json: any; try { json = JSON.parse(text) } catch { json = text }
      if (json?.csrfToken) csrf = json.csrfToken
      return { status: res.status, json, text, headers: res.headers, cookies: res.headers.getSetCookie() }
    }
    return { req, jar, ip, get csrf() { return csrf }, set csrf(v: string) { csrf = v } }
  }
  /** The newest link of `tag` (magic-link, step-up, sso-confirm) the fake transport sent to `to`. */
  const linkOf = (to: string, tag = 'magic-link') => {
    const m = [...smtp.sent].reverse().find((x) => [x.to].flat().includes(to) && x.tag === tag)
    return m ? /#(?:ticket|confirm)=([A-Za-z0-9_-]{43})/.exec(m.text)?.[1] ?? null : null
  }
  const mails = (to: string, tag = 'magic-link') => smtp.sent.filter((x) => [x.to].flat().includes(to) && x.tag === tag).length
  /** Earlier requests stop counting towards the rate limits (their links keep their own expiry). */
  const forgetLimits = () => h.app.admin.db.prepare("UPDATE magic_links SET created_at = '2000-01-01T00:00:00.000Z'").run()
  const cleanup = () => { h.cleanup(); if (trustProxy === undefined) delete process.env.SEPARE_TRUSTED_PROXIES; else process.env.SEPARE_TRUSTED_PROXIES = trustProxy }
  return { ...h, smtp, browser, linkOf, mails, forgetLimits, cleanup }
}
