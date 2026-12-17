// TES-429: session lifetime: Remember me, idle timeout, absolute maximum, passive requests, the 401 codes that say
// why a session ended, GET/POST /v1/auth/session, the instance setting (env lock) and the MCP tools. The session rules
// run on a controllable clock (sessionClock).
import { test, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { hashPassword } from '../src/auth/password.ts'
import { hotp, totpStep, base32Decode } from '../src/auth/crypto.ts'
import { sessionClock, sessionDeadline, DEFAULT_LIMITS, cookieMaxAge, durationWords } from '../src/auth/sessions.ts'

const dir = mkdtempSync(join(tmpdir(), 'separe-sessions-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'https://cms.test' }))
app.setupToken = 'setup-sessions'
const http = createHttpApp(app)
after(() => rmSync(dir, { recursive: true, force: true }))

// A controllable clock for the session rules: tests move it forward.
let offset = 0
sessionClock.now = () => Date.now() + offset
const advance = (ms: number) => { offset += ms; app.admin.cache.clear() }
afterEach(() => { offset = 0 })
const H = 3600e3, D = 864e5

/** The session's Set-Cookie of a response (TES-537: a sign-in also sets the known-browser cookie separe_device). */
const sessionCookie = (h: Headers) => h.getSetCookie().find((c) => c.startsWith('separe_session=')) ?? null

/** A browser-like client: its own cookie jar and CSRF token. */
class Client {
  cookie = ''
  csrf = ''
  token = ''
  setCookie: string | null = null
  async call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const h: Record<string, string> = {}
    if (this.token) h.authorization = `Bearer ${this.token}`
    else if (this.cookie) { h.cookie = this.cookie; if (this.csrf) h['x-csrf-token'] = this.csrf }
    if (body !== undefined) h['content-type'] = 'application/json'
    Object.assign(h, headers)
    const res = await http.request(`https://cms.test${path}`, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined })
    // The session cookie (TES-537: a sign-in also sets separe_device, the known-browser cookie of the sign-in links).
    this.setCookie = res.headers.getSetCookie().find((c) => c.startsWith('separe_session=')) ?? null
    if (this.setCookie?.startsWith('separe_session=')) {
      const v = this.setCookie.split(';')[0]
      this.cookie = v === 'separe_session=' ? '' : v
    }
    const text = await res.text()
    let json: any
    try { json = JSON.parse(text) } catch { json = text }
    if (json?.csrfToken) this.csrf = json.csrfToken
    return { status: res.status, json, headers: res.headers }
  }
  async login(email: string, password: string, extra: Record<string, unknown> = {}) {
    const r = await this.call('POST', '/v1/auth/login', { email, password, ...extra })
    assert.equal(r.status, 200, JSON.stringify(r.json))
    return r
  }
  /** Another tab of the same browser: the same cookie. */
  tab() { const t = new Client(); t.cookie = this.cookie; t.csrf = this.csrf; return t }
}

const PW = 'owner-password-1'
const owner = new Client()
let editorEmail = ''

test('setup: owner and an editor account', async () => {
  const s = await owner.call('POST', '/v1/auth/setup', { setupToken: 'setup-sessions', email: 'owner@cms.test', password: PW })
  assert.equal(s.status, 201, JSON.stringify(s.json))
  assert.ok(owner.setCookie && !/max-age/i.test(owner.setCookie), 'setup without remember: a browser-session cookie')
  editorEmail = 'ed@cms.test'
  app.admin.createUser({ email: editorEmail, passwordHash: await hashPassword(PW) })
})

test('login without Remember me: a browser-session cookie, the 12-hour idle timeout', async () => {
  const c = new Client()
  const r = await c.login(editorEmail, PW)
  const set = sessionCookie(r.headers)!
  assert.match(set, /HttpOnly/i)
  assert.match(set, /SameSite=Lax/i)
  assert.match(set, /Secure/i)
  assert.match(set, /Path=\//)
  assert.doesNotMatch(set, /Max-Age|Expires/i, 'no lifetime: the cookie ends with the browser session')
  const me = await c.call('GET', '/v1/auth/me')
  assert.equal(me.json.session.remember, false)
  assert.equal(me.json.session.idleTimeoutMinutes, 720)
  assert.equal(me.json.session.maxDays, 90)
  assert.equal(me.json.session.endsBy, 'idle')
  const left = Date.parse(me.json.session.expiresAt) - Date.parse(me.json.session.serverTime)
  assert.ok(Math.abs(left - 12 * H) < 5000, `about 12 hours left, got ${left}`)
  // the sessions list says which kind it is
  const list = await c.call('GET', '/v1/auth/sessions')
  const mine = list.json.sessions.find((s: any) => s.current)
  assert.equal(mine.remember, false)
  assert.equal(mine.endsBy, 'idle')
})

test('login with Remember me: a persistent cookie for 30 days that slides with activity; bad flags are refused', async () => {
  const c = new Client()
  const r = await c.login(editorEmail, PW, { remember: true })
  const set = sessionCookie(r.headers)!
  const age = Number(/Max-Age=(\d+)/i.exec(set)?.[1])
  assert.ok(Math.abs(age - 30 * 86400) <= 2, `Max-Age about 30 days, got ${age}`)
  assert.match(set, /HttpOnly/i)
  const me = await c.call('GET', '/v1/auth/me')
  assert.equal(me.json.session.remember, true)
  assert.equal(me.json.session.idleTimeoutMinutes, 30 * 1440)
  // activity after 10 days: the cookie is issued again with a fresh 30 days
  advance(10 * D)
  const later = await c.call('GET', '/v1/auth/me')
  assert.equal(later.status, 200)
  const age2 = Number(/Max-Age=(\d+)/i.exec(sessionCookie(later.headers) ?? '')?.[1])
  assert.ok(Math.abs(age2 - 30 * 86400) <= 2, `the remembered cookie slides, got ${age2}`)
  // a flag that is not a boolean costs nothing and says how to send it
  const bad = await new Client().call('POST', '/v1/auth/login', { email: editorEmail, password: PW, remember: 'yes' })
  assert.equal(bad.status, 400)
  assert.equal(bad.json.error.code, 'bad_request')
  assert.ok(bad.json.error.hint)
})

test('idle timeout: activity keeps a session alive; 12 hours without it ends the session with session_expired', async () => {
  const c = new Client()
  await c.login(editorEmail, PW)
  advance(11 * H)
  assert.equal((await c.call('GET', '/v1/auth/me')).status, 200, 'activity after 11 hours')
  advance(11 * H)
  assert.equal((await c.call('GET', '/v1/auth/me')).status, 200, '22 hours after sign-in, 11 after the last activity')
  advance(12 * H + 60e3)
  const cookie = c.cookie
  const gone = await c.call('GET', '/v1/auth/me')
  assert.equal(gone.status, 401)
  assert.equal(gone.json.error.code, 'session_expired')
  assert.equal(gone.json.error.details.reason, 'idle')
  assert.equal(gone.json.error.details.idleTimeoutMinutes, 720)
  assert.match(gone.json.error.message, /12 hours without activity/)
  assert.match(gone.json.error.hint, /remember/)
  assert.match(gone.headers.get('set-cookie') ?? '', /separe_session=;.*Max-Age=0/i, 'the browser drops the cookie')
  // the same cookie in another tab: the same answer (the row stays until cleanup), and writes are refused too
  const other = new Client(); other.cookie = cookie; other.csrf = c.csrf
  const again = await other.call('POST', '/v1/auth/session')
  assert.equal(again.status, 401)
  assert.equal(again.json.error.code, 'session_expired')
  // public reads with the old cookie still work anonymously
  assert.equal((await other.call('GET', '/v1/auth/status')).status, 200)
})

test('passive requests (X-Separe-Passive, live streams) do not count as activity', async () => {
  const c = new Client()
  await c.login(editorEmail, PW)
  advance(11 * H)
  assert.equal((await c.call('GET', '/v1/auth/me', undefined, { 'x-separe-passive': '1' })).status, 200)
  assert.equal((await c.call('GET', '/v1/auth/me', undefined, { accept: 'text/event-stream' })).status, 200)
  const s = await c.call('GET', '/v1/auth/session')
  assert.ok(Date.parse(s.json.session.expiresAt) - Date.parse(s.json.session.serverTime) < 1.01 * H, 'GET /v1/auth/session and passive requests did not move the deadline')
  advance(1 * H + 60e3)
  const gone = await c.call('GET', '/v1/auth/me', undefined, { 'x-separe-passive': '1' })
  assert.equal(gone.status, 401)
  assert.equal(gone.json.error.code, 'session_expired')
})

test('POST /v1/auth/session ("Stay signed in") extends at once; it needs the CSRF token', async () => {
  const c = new Client()
  await c.login(editorEmail, PW)
  advance(11 * H + 50 * 60e3)
  const noCsrf = await c.call('POST', '/v1/auth/session', undefined, { 'x-csrf-token': 'wrong' })
  assert.equal(noCsrf.status, 403)
  assert.equal(noCsrf.json.error.code, 'csrf')
  const stay = await c.call('POST', '/v1/auth/session')
  assert.equal(stay.status, 200, JSON.stringify(stay.json))
  assert.ok(Math.abs(Date.parse(stay.json.session.expiresAt) - Date.parse(stay.json.session.serverTime) - 12 * H) < 5000, 'a fresh 12 hours')
  assert.equal(stay.json.session.lastSeenAt, stay.json.session.serverTime)
  advance(11 * H)
  assert.equal((await c.call('GET', '/v1/auth/session')).status, 200)
})

test('absolute maximum: a remembered session that is used every day still ends after 90 days', async () => {
  const c = new Client()
  await c.login(editorEmail, PW, { remember: true })
  for (let day = 0; day < 84; day += 7) { advance(7 * D); assert.equal((await c.call('GET', '/v1/auth/me')).status, 200, `day ${day + 7}`) }
  const s = (await c.call('GET', '/v1/auth/session')).json.session
  assert.equal(s.endsBy, 'max', 'near the maximum the absolute limit decides')
  advance(7 * D)
  const gone = await c.call('GET', '/v1/auth/me')
  assert.equal(gone.status, 401)
  assert.equal(gone.json.error.code, 'session_expired')
  assert.equal(gone.json.error.details.reason, 'max')
  assert.equal(gone.json.error.details.maxDays, 90)
})

test('a remembered session ends after 30 days without activity', async () => {
  const c = new Client()
  await c.login(editorEmail, PW, { remember: true })
  advance(29 * D)
  assert.equal((await c.call('GET', '/v1/auth/me', undefined, { 'x-separe-passive': '1' })).status, 200)
  advance(1 * D + 60e3)
  const gone = await c.call('GET', '/v1/auth/me')
  assert.equal(gone.json.error.code, 'session_expired')
  assert.equal(gone.json.error.details.reason, 'idle')
  assert.equal(gone.json.error.details.remember, true)
  assert.match(gone.json.error.message, /30 days without activity/)
})

test('signed out, revoked, disabled: session_revoked in every other tab', async () => {
  // sign out in one tab: the other tab (same cookie) is told the session was signed out
  const a = new Client()
  await a.login(editorEmail, PW)
  const b = a.tab()
  assert.equal((await a.call('POST', '/v1/auth/logout')).status, 200)
  const r = await b.call('GET', '/v1/auth/me')
  assert.equal(r.status, 401)
  assert.equal(r.json.error.code, 'session_revoked')
  assert.ok(r.json.error.hint)
  // sign out everywhere else
  const x = new Client(); await x.login(editorEmail, PW)
  const y = new Client(); await y.login(editorEmail, PW)
  assert.equal((await x.call('POST', '/v1/auth/sessions/revoke-others')).status, 200)
  assert.equal((await y.call('GET', '/v1/auth/me')).json.error.code, 'session_revoked')
  assert.equal((await x.call('GET', '/v1/auth/me')).status, 200)
  // a disabled user
  const u = app.admin.userByEmail(editorEmail)!
  app.admin.updateUser(u.id, { status: 'disabled' })
  const off = await x.call('GET', '/v1/auth/me')
  assert.equal(off.json.error.code, 'session_revoked')
  app.admin.updateUser(u.id, { status: 'active' })
  // a request without any cookie is plain unauthorized
  assert.equal((await new Client().call('GET', '/v1/auth/me')).json.error.code, 'unauthorized')
  assert.equal((await new Client().call('GET', '/v1/auth/session')).json.error.code, 'unauthorized')
})

test('cleanup: ended sessions are kept a day (to say why), then deleted; active ones stay', async () => {
  const old = new Client(); await old.login(editorEmail, PW)
  const keep = new Client(); await keep.login(editorEmail, PW, { remember: true })
  const hashes = [old, keep].map((c) => hashOf(c.cookie))
  const later = old.tab() // the same cookie, kept after the first answer drops it
  const count = () => (app.admin.db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE id_hash IN (?, ?)').get(...hashes) as { n: number }).n
  advance(13 * H)
  assert.equal(app.identity.store.pruneSessions(app.admin.sessionLimits()) >= 0, true)
  assert.equal(count(), 2, 'ended an hour ago: kept')
  assert.equal((await old.call('GET', '/v1/auth/me')).json.error.code, 'session_expired')
  advance(1 * D)
  app.identity.store.pruneSessions(app.admin.sessionLimits())
  assert.equal(count(), 1, 'ended more than a day ago: deleted')
  assert.equal((await later.call('GET', '/v1/auth/me')).json.error.code, 'session_revoked', 'after cleanup the reason is gone')
  assert.equal((await keep.call('GET', '/v1/auth/me')).status, 200)
  offset = 0
  await owner.login('owner@cms.test', PW) // the cleanup also removed the owner's session (idle at the moved clock)
})
const hashOf = (cookie: string) => require_sha256(cookie.replace(/^separe_session=/, ''))
import { createHash } from 'node:crypto'
function require_sha256(s: string) { return createHash('sha256').update(s).digest('hex') }

test('tokens are not sessions: GET /v1/auth/session says so, and tokens keep working', async () => {
  const pr = await owner.call('POST', '/v1/projects', { name: 'Site' })
  assert.equal(pr.status, 201, JSON.stringify(pr.json))
  const tok = await owner.call('POST', `/v1/projects/${pr.json.project.id}/tokens`, { currentPassword: PW, label: 'ci', permissions: ['content:read'] })
  const t = new Client(); t.token = tok.json.secret ?? tok.json.token?.secret
  assert.ok(t.token, JSON.stringify(tok.json))
  const r = await t.call('GET', '/v1/auth/session')
  assert.equal(r.status, 400)
  assert.equal(r.json.error.code, 'not_a_session')
  advance(400 * D)
  assert.equal((await t.call('GET', '/v1/auth/me')).status, 200, 'a token does not expire with inactivity')
})

test('2FA: Remember me chosen with the password carries to the session', async () => {
  const email = 'tf@cms.test'
  app.admin.createUser({ email, passwordHash: await hashPassword(PW) })
  const c = new Client()
  await c.login(email, PW)
  const setup = await c.call('POST', '/v1/auth/2fa/setup', { password: PW })
  const secret = base32Decode(setup.json.secret)
  const step = totpStep()
  const en = await c.call('POST', '/v1/auth/2fa/enable', { code: hotp(secret, step) })
  assert.equal(en.status, 200)
  const l = await new Client().call('POST', '/v1/auth/login', { email, password: PW, remember: true })
  assert.equal(l.json.twoFactorRequired, true)
  assert.equal(l.headers.get('set-cookie'), null)
  const d = new Client()
  const ok = await d.call('POST', '/v1/auth/login/2fa', { challenge: l.json.challenge, code: hotp(secret, step + 1) })
  assert.equal(ok.status, 200, JSON.stringify(ok.json))
  assert.match(sessionCookie(ok.headers) ?? '', /Max-Age=\d+/i)
  assert.equal((await d.call('GET', '/v1/auth/session')).json.session.remember, true)
  // without remember: a browser-session cookie
  const l2 = await new Client().call('POST', '/v1/auth/login', { email, password: PW })
  const e = new Client()
  const ok2 = await e.call('POST', '/v1/auth/login/2fa', { challenge: l2.json.challenge, recoveryCode: en.json.recoveryCodes[0] })
  assert.equal(ok2.status, 200, JSON.stringify(ok2.json))
  assert.doesNotMatch(sessionCookie(ok2.headers) ?? '', /Max-Age/i)
})

test('Server admin › Sign-in methods › Sessions: instance admins read and change the limits; changes apply to existing sessions; denials', async () => {
  const ed = new Client(); await ed.login(editorEmail, PW)
  // not an instance admin
  assert.equal((await ed.call('GET', '/v1/instance/sessions')).status, 403)
  assert.equal((await ed.call('PATCH', '/v1/instance/sessions', { idleMinutes: 10 })).status, 403)
  assert.equal((await ed.call('DELETE', '/v1/instance/sessions')).status, 403)
  assert.equal((await new Client().call('GET', '/v1/instance/sessions')).status, 401)
  const v = await owner.call('GET', '/v1/instance/sessions')
  assert.equal(v.status, 200)
  assert.deepEqual(v.json.settings, { idleMinutes: 720, rememberDays: 30, maxDays: 90, stepUpMinutes: 60 })
  assert.deepEqual(v.json.source, { idleMinutes: 'default', rememberDays: 'default', maxDays: 'default', stepUpMinutes: 'default' })
  // invalid values
  const bad = await owner.call('PATCH', '/v1/instance/sessions', { idleMinutes: 2, rememberDays: 1.5 })
  assert.equal(bad.status, 422)
  assert.equal(bad.json.error.code, 'invalid_session_settings')
  assert.equal(bad.json.error.details.length, 2)
  const tooLong = await owner.call('PATCH', '/v1/instance/sessions', { rememberDays: 120 })
  assert.equal(tooLong.json.error.code, 'invalid_session_settings')
  assert.equal((await owner.call('PATCH', '/v1/instance/sessions', { nope: 1 })).json.error.code, 'bad_request')
  // a dry run saves nothing
  const dry = await owner.call('PATCH', '/v1/instance/sessions', { idleMinutes: 60, dryRun: true })
  assert.equal(dry.status, 200)
  assert.equal(dry.json.dryRun, true)
  assert.equal(dry.json.effective.idleMinutes, 60)
  assert.equal(dry.json.settings.idleMinutes, 720)
  // a shorter idle timeout applies to the editor's existing session
  const put = await owner.call('PATCH', '/v1/instance/sessions', { idleMinutes: 60 })
  assert.equal(put.status, 200, JSON.stringify(put.json))
  assert.equal(put.json.source.idleMinutes, 'stored')
  assert.ok(JSON.stringify(app.admin.db.prepare("SELECT * FROM audit_log WHERE action = 'instance.sessions_updated'").all()).includes('idleMinutes'))
  assert.equal((await ed.call('GET', '/v1/auth/session')).json.session.idleTimeoutMinutes, 60)
  advance(61 * 60e3)
  const gone = await ed.call('GET', '/v1/auth/me')
  assert.equal(gone.json.error.code, 'session_expired')
  assert.match(gone.json.error.message, /1 hour without activity/)
  // reset: back to the defaults (at the real time, where the owner's session is still fresh)
  offset = 0
  const reset = await owner.call('DELETE', '/v1/instance/sessions')
  assert.equal(reset.json.settings.idleMinutes, 720)
})

test('the environment has no say: SEPARE_SESSION_* is ignored and every value can be changed', async () => {
  process.env.SEPARE_SESSION_IDLE_MINUTES = '30'
  try {
    const v = await owner.call('GET', '/v1/instance/sessions')
    assert.equal(v.json.settings.idleMinutes, 720)
    assert.equal(v.json.source.idleMinutes, 'default')
    assert.equal(v.json.env, undefined)
    const changed = await owner.call('PATCH', '/v1/instance/sessions', { idleMinutes: 60 })
    assert.equal(changed.status, 200, JSON.stringify(changed.json))
    assert.equal((await owner.call('GET', '/v1/instance/sessions')).json.source.idleMinutes, 'stored')
  } finally {
    delete process.env.SEPARE_SESSION_IDLE_MINUTES
    await owner.call('DELETE', '/v1/instance/sessions')
  }
})

test('MCP: an instance admin\'s agent token reads the session limits; changing them is Studio only (TES-856); refused for others', async () => {
  const pat = (await owner.call('POST', '/v1/auth/agent-tokens', { label: 'ops agent', currentPassword: PW })).json.secret as string
  assert.ok(pat)
  const ed = new Client(); await ed.login(editorEmail, PW)
  const edPat = (await ed.call('POST', '/v1/auth/agent-tokens', { currentPassword: PW, label: 'mine' })).json.secret as string
  let id = 0
  const rpc = async (token: string, method: string, params?: unknown) => {
    const c = new Client(); c.token = token
    return (await c.call('POST', '/mcp?toolsets=all', { jsonrpc: '2.0', id: ++id, method, params }, { accept: 'application/json, text/event-stream' })).json
  }
  const tool = async (token: string, name: string, args: Record<string, unknown>) => {
    const r = await rpc(token, 'tools/call', { name, arguments: args })
    if (r.error) return { ok: false, data: r.error }
    const parsed = JSON.parse(r.result.content[0].text)
    return { ok: !r.result.isError, data: r.result.isError ? parsed.error : parsed }
  }
  const listed = (await rpc(pat, 'tools/list')).result.tools as { name: string; annotations?: any }[]
  const upd = listed.find((t) => t.name === 'update_settings')
  assert.ok(upd && listed.some((t) => t.name === 'get_settings'))
  assert.equal(upd!.annotations.readOnlyHint, false)
  const get = await tool(pat, 'get_settings', { scope: 'instance', section: 'sessions' })
  assert.ok(get.ok, JSON.stringify(get.data))
  assert.equal(get.data.settings.idleMinutes, 720)
  // The session limits are Studio only for agents: refused with the screen, with or without confirm or a dry run.
  for (const extra of [{}, { dryRun: true }, { confirm: true }]) {
    const r = await tool(pat, 'update_settings', { scope: 'instance', section: 'sessions', value: { idleMinutes: 120 }, ...extra })
    assert.equal(r.ok, false, JSON.stringify(extra))
    assert.equal(r.data.code, 'studio_only')
    assert.match(r.data.details.url, /\/admin\/instance\/sign-in$/)
  }
  assert.equal((await owner.call('GET', '/v1/instance/sessions')).json.settings.idleMinutes, 720, 'nothing changed')
  // A person changes them in the Studio.
  assert.equal((await owner.call('PATCH', '/v1/instance/sessions', { idleMinutes: 120 })).status, 200)
  assert.equal((await tool(pat, 'get_settings', { scope: 'instance', section: 'sessions' })).data.settings.idleMinutes, 120)
  await owner.call('DELETE', '/v1/instance/sessions')
  // an editor's agent token: no instance tools
  const edGet = await tool(edPat, 'get_settings', { scope: 'instance', section: 'sessions' })
  assert.equal(edGet.ok, false)
})

test('rules: deadline, cookie lifetime and words', () => {
  const t0 = '2026-01-01T00:00:00.000Z'
  const d = sessionDeadline({ createdAt: t0, lastSeenAt: t0, remember: false }, DEFAULT_LIMITS)
  assert.equal(d.by, 'idle')
  assert.equal(d.at, Date.parse(t0) + 12 * H)
  const late = sessionDeadline({ createdAt: t0, lastSeenAt: new Date(Date.parse(t0) + 89.9 * D).toISOString(), remember: true }, DEFAULT_LIMITS)
  assert.equal(late.by, 'max')
  assert.equal(late.at, Date.parse(t0) + 90 * D)
  assert.equal(cookieMaxAge({ createdAt: t0, lastSeenAt: t0, remember: false }, DEFAULT_LIMITS), undefined)
  assert.equal(cookieMaxAge({ createdAt: t0, lastSeenAt: t0, remember: true }, DEFAULT_LIMITS, Date.parse(t0)), 30 * 86400)
  assert.equal(durationWords(720), '12 hours')
  assert.equal(durationWords(45), '45 minutes')
  assert.equal(durationWords(1440), '1 day')
})
