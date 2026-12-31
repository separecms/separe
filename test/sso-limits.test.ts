// TES-582: what a session with a limit is shown and may do outside the organizations: the pages about the person
// themselves, a confirmation of a recent sign-in, notices, and what the person carries outside the Studio. The two
// limited sessions are one of Acme's provider (it opens Acme only) and one with a password while Acme requires single
// sign-on (it opens everything but Acme).
import './all-modules.ts'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { LogTransport } from '../src/email/mailer.ts'
import { createHmac } from 'node:crypto'
import { ssoHarness, PASSWORD } from './sso-helpers.ts'
import { readSse } from './sse-helpers.ts'
import { organizationOfPath } from '../src/auth/sso/reach.ts'
import { SIGN_IN_ALERTS_KEY, type SignInAlert } from '../src/security/alerts.ts'
import { chat } from '../src/chat/service.ts'
import { setSlackApiBase } from '../src/chat/slack.ts'
import { live } from '../src/live/index.ts'
import { newId, nowIso } from '../src/lib/ids.ts'
import { UNSUBSCRIBE_PATH, unsubscribeToken } from '../src/email/unsubscribe.ts'

const h = await ssoHarness()
const { app, idp } = h
after(() => h.cleanup())
type Browser = ReturnType<typeof h.browser>
const A = h.organization('Acme'), B = h.organization('Globex')
const pa = h.project(A.id, 'Acme site'), pb = h.project(B.id, 'Globex site')
const conn = h.connect(A.id)
const connB = h.connect(B.id, idp, { domains: ['globex.test'] })
const run = (sql: string, ...a: unknown[]) => app.admin.db.prepare(sql).run(...a as never[])

// Ana works for both, and administers both; Boss is an instance admin, too. Everything of theirs exists once in each organization.
const ana = h.account('ana@acme.test', { in: { [A.id]: 'administrator', [B.id]: 'administrator' } })
const boss = h.account('boss@acme.test', { instanceAdmin: true, in: { [A.id]: 'administrator', [B.id]: 'administrator' } })
for (const u of [ana, boss]) {
  for (const [c, org] of [[conn, 'acme'], [connB, 'globex']] as const) app.sso.link({ connectionId: c.id, issuer: idp.issuer, subject: `${u.id}-${org}`, userId: u.id, email: `${u.name}@${org}.test` })
  for (const p of [pa, pb]) app.admin.setMember(p, u.id, 'owner')
}
const WORD = { [pa]: 'apricot', [pb]: 'gooseberry' } // in everything written in one organization
for (const pid of [pa, pb]) for (const u of [ana, boss]) {
  const id = newId('ait'), now = nowIso()
  run('INSERT INTO ai_threads (id,project_id,user_id,dataset,title,created_at,updated_at) VALUES (?,?,?,?,?,?,?)', id, pid, u.id, 'production', `About ${WORD[pid]}`, now, now)
  run('INSERT INTO ai_messages (id,conversation_id,seq,role,content,created_at) VALUES (?,?,?,?,?,?)', newId('aim'), id, 1, 'user', `Tell me about ${WORD[pid]}`, now)
  run('INSERT INTO ai_feedback (id,project_id,target,principal,user_id,rating,comment,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)', newId('fbk'), pid, `run:${id}`, `user:${u.id}`, u.id, 'down', `Wrong about ${WORD[pid]}`, now, now)
}
const as = (b: Browser) => (m: string, p: string, body?: unknown) => b.req(m, p, body)
const ok = async (r: ReturnType<Browser['req']>) => { const x = await r; assert.ok(x.status < 300, `${x.status} ${x.text.slice(0, 300)}`); return x.json }
{
  const full = as(await h.signIn(ana.email)), all = as(await h.signIn(boss.email))
  for (const pid of [pa, pb]) for (const go of [full, all]) {
    await ok(go('PATCH', `/v1/projects/${pid}/profiles/${go === full ? ana.id : boss.id}`, { public: true, slug: `me-${WORD[pid]}${go === full ? '' : '-2'}` }))
    await ok(go('POST', '/v1/auth/agent-tokens', { label: `Agent ${WORD[pid]}`, organizations: [{ id: pid === pa ? A.id : B.id, projects: [pid], permissions: ['content:read'] }], currentPassword: PASSWORD }))
    await ok(go('POST', `/v1/projects/${pid}/calendar/feeds`, { name: `Feed ${WORD[pid]}` }))
    await ok(go('POST', `/v1/projects/${pid}/ai/instructions/propose`, { title: `Say ${WORD[pid]}`, body: `Always say ${WORD[pid]}`, reason: 'x' }))
  }
}

for (const pid of [pa, pb]) {
  const { store } = chat(app)
  const app1 = store.insertConnection({ projectId: pid, platform: 'slack', name: `Chat ${WORD[pid]}`, dataset: null, config: { teamId: 'T0TEAM' }, secrets: {}, enabled: true, sharedSpaces: false, createdBy: null } as never)
  for (const u of [ana, boss]) store.setLink({ userId: u.id, platform: 'slack', workspace: `T0TEAM/${app1}`, platformUserId: `U0${u.id}`, displayName: 'x', connectionId: app1 })
}

const provider = async (u: { id: string; email: string }) => { const r = await h.sso(conn.id, { sub: `${u.id}-acme`, email: u.email }); assert.equal(r.signedIn, true, JSON.stringify(r.at)); return r.browser }
const required = (on: boolean) => app.sso.update(conn.id, { required: on })

test('every page outside the organizations: a session is shown nothing of an organization it does not open', async () => {
  const routes = [...new Set(h.http.routes.filter((r) => r.method === 'GET' && r.path.startsWith('/v1/') && !organizationOfPath(app, r.path)).map((r) => r.path))]
  assert.ok(routes.length > 80 && routes.includes('/v1/auth/ai/export') && routes.includes('/v1/profiles/:uid'), `${routes.length} routes`)
  const shows = async (b: Browser, me: string, words: string[]) => {
    const found: string[] = []
    let answered = 0
    for (const r of routes) {
      if (/sso\/(start|callback)|\/live$|\/stream$/.test(r)) continue
      const p = r.replace(/:uid/, me).replace(/:([a-zA-Z]+)(\{[^}]*\})?/g, 'x').replace(/\*$/, 'x')
      const x = await b.req('GET', p)
      if (x.status < 300) answered++
      for (const w of words) if (x.text.includes(w)) found.push(`${r} shows ${w}`)
    }
    return { found, answered }
  }
  for (const u of [ana, boss]) {
    const only = await shows(await provider(u), u.id, [WORD[pb], pb, B.id, connB.id, 'Globex', 'globex.test'])
    assert.deepEqual(only.found, [], `${u.email}, the provider of Acme`)
    assert.ok(only.answered > 15, `${only.answered} answered`)
  }
  // Acme requires single sign-on: the password opens the rest. That Acme exists, and how to get there, is no secret of it.
  required(true)
  const other = await shows(await h.signIn(ana.email), ana.id, [WORD[pa], pa, 'Acme site'])
  required(false)
  // One exception: the name the person gave to a token of their own, so they can always revoke it (not where it works).
  assert.deepEqual(other.found, [`/v1/auth/agent-access shows ${WORD[pa]}`], 'a password, while Acme requires single sign-on')
  assert.ok(other.answered > 15)
  // The same pages show it to a session that opens it, so the words above are the right ones to look for.
  const full = await shows(await h.signIn(ana.email), ana.id, [WORD[pa]])
  for (const r of ['/v1/auth/ai/export', '/v1/profiles/:uid', '/v1/calendar/feeds', '/v1/auth/chat-links', '/v1/auth/agent-access']) assert.ok(full.found.includes(`${r} shows ${WORD[pa]}`), `${r}: ${full.found}`)
})

test('an unsubscribe link works for anybody who has it, in a session of single sign-on too', async () => {
  const b = await provider(ana)
  const link = `${UNSUBSCRIBE_PATH}${unsubscribeToken(app, ana.id, 'review.requested')}`
  const page = await b.req('GET', link)
  assert.equal(page.status, 200, page.text.slice(0, 300))
  assert.match(page.text, /<form/)
  const done = await b.req('POST', link)
  assert.equal(done.status, 200, done.text.slice(0, 300))
  assert.equal(done.json.unsubscribed, true)
  // The token decides, not the session: a wrong one gets the public answer.
  assert.equal((await b.req('POST', `${UNSUBSCRIBE_PATH}x`)).json.error.code, 'invalid_unsubscribe_link')
  // Nothing else opens with it: other methods, addresses below and next to it, the rest of the person's email settings.
  for (const [m, p] of [['DELETE', link], ['PUT', link], ['GET', `${link}/more`], ['GET', '/v1/email/unsubscribe'], ['GET', '/v1/auth/digests'], ['GET', '/v1/auth/sign-ins'], ['GET', '/v1/auth/ai/instructions']]) {
    const r = await b.req(m, p)
    assert.deepEqual([r.status, r.json?.error?.code], [403, 'sso_session_limited'], `${m} ${p}`)
  }
})

test('sign-in alerts of the whole server: a session without the instance admin\'s rights neither sees nor marks them', async () => {
  const alert = (o: Partial<SignInAlert>): SignInAlert => ({ id: newId('sal'), at: nowIso(), scope: 'server', minutes: 10, from: nowIso(), failures: 60, accounts: 9, addresses: 3, to: [boss.id], ...o } as SignInAlert)
  const server = alert({}), own = alert({ scope: 'organization', organizationId: A.id, userId: ana.id })
  app.admin.settings.set(SIGN_IN_ALERTS_KEY, { paused: {}, recent: [server, own] })
  const recent = () => (app.admin.settings.get<{ recent: SignInAlert[] }>(SIGN_IN_ALERTS_KEY)!.recent).map((a) => !!a.read?.[boss.id])
  const inbox = (b: Browser) => b.req('GET', `/v1/projects/${pa}/inbox?tab=updates`)
  const b = await provider(boss)
  const seen = await inbox(b)
  assert.ok(seen.text.includes(own.id), seen.text.slice(0, 300))
  assert.ok(!seen.text.includes(server.id), 'the alert of the server is not listed')
  await ok(b.req('POST', `/v1/projects/${pa}/inbox/state`, { ids: [server.id], read: true }))
  assert.deepEqual(recent(), [false, false], 'nor marked read')
  await ok(b.req('POST', `/v1/projects/${pa}/inbox/state`, { ids: [own.id], read: true }))
  assert.deepEqual(recent(), [false, true], 'the one of the organization is')
  const full = await h.signIn(boss.email)
  assert.ok((await inbox(full)).text.includes(server.id), 'the full session has it')
  await ok(full.req('POST', `/v1/projects/${pa}/inbox/state`, { ids: [server.id], read: true }))
  assert.deepEqual(recent(), [true, true])
  await ok(b.req('POST', `/v1/projects/${pa}/inbox/state`, { ids: [server.id, own.id], read: false }))
  assert.deepEqual(recent(), [true, false], 'unread, too')
})

test('an approval rule for owners is not met by an instance admin in a session without those rights', async () => {
  const { namesPerson } = await import('../src/inbox/rules.ts')
  const cleo = h.account('cleo@acme.test', { instanceAdmin: true, in: { [A.id]: 'member' } })
  app.admin.setMember(pa, cleo.id, 'viewer')
  const { withReach } = await import('../src/auth/permissions.ts')
  assert.equal(namesPerson(app, pa, cleo, { roles: ['owner'] }), true)
  assert.equal(namesPerson(app, pa, withReach(cleo, { only: A.id, closed: [], noAdmin: true }), { roles: ['owner'] }), false)
})

test('a recent single sign-on confirms nothing for an instance admin: every change that asks sends a link', async () => {
  app.sso.update(conn.id, { reach: 'server' })
  // Rita signed up with the provider: no password, no second factor. An instance admin made her one, too.
  const first = await h.sso(conn.id, { sub: 'rita', email: 'rita@acme.test' })
  const rita = app.admin.userByEmail('rita@acme.test')!
  const asked = async (b: Browser, m: string, p: string, body: Record<string, unknown>) => { const r = await b.req(m, p, body); return [r.status, r.json.error?.code] }
  const state = async (b: Browser) => { const s = await ok(b.req('GET', '/v1/auth/step-up?always=1')); return [s.recent, s.confirmed, s.methods.link] }
  assert.deepEqual(await state(first.browser), [true, true, true], 'somebody without instance rights: the recent sign-in is all they have')
  app.admin.updateUser(rita.id, { isInstanceAdmin: true })
  app.identity.orgs.setMember(A.id, rita.id, 'administrator'); app.admin.setMember(pa, rita.id, 'owner')
  const b = (await h.sso(conn.id, { sub: 'rita', email: 'rita@acme.test' })).browser
  assert.deepEqual(await state(b), [false, false, true])
  const changes = [
    ['PATCH', '/v1/auth/me', { password: 'a-first-password-1' }], ['POST', '/v1/auth/2fa/setup', {}], ['POST', '/v1/auth/email', { email: 'other@acme.test' }],
    ['POST', '/v1/auth/agent-tokens', { label: 'x', permissions: ['admin'] }], ['POST', '/v1/instance/tokens', { label: 'x', scope: 'read' }],
    ['PATCH', '/v1/instance/sign-in-methods', { methods: { password: false } }], ['POST', `/v1/projects/${pa}/tokens`, { label: 'x', permissions: ['admin'] }],
    ['POST', '/v1/instance/invitations', { email: 'x@acme.test', instanceAdmin: true }], ['POST', `/v1/organizations/${A.id}/tokens`, { label: 'x', role: 'administrator' }],
  ] as const
  for (const [m, p, body] of changes) {
    const [status, code] = await asked(b, m, p, body)
    assert.ok(status === 403 && ['reauth_required', 'sso_second_factor_required', 'instance_admin_required'].includes(code as string), `${m} ${p}: ${status} ${code}`)
  }
  assert.ok(!app.admin.userByEmail(rita.email)!.passwordHash, 'no password was set')
  // The way on: the link by email, in the same browser.
  await ok(b.req('POST', '/v1/auth/step-up/link', { action: 'password' }))
  await new Promise((r) => setTimeout(r, 40))
  await ok(b.req('POST', '/v1/auth/step-up/verify', { ticket: h.linkOf(rita.email, 'step-up') }))
  assert.equal((await b.req('PATCH', '/v1/auth/me', { password: 'a-first-password-1' })).status, 200)
  app.sso.update(conn.id, { reach: 'organization' })
})

test('an instance admin with nothing to confirm with, on a server without email: the hint names a way that works', async () => {
  app.sso.update(conn.id, { reach: 'server' })
  await h.sso(conn.id, { sub: 'ruth', email: 'ruth@acme.test' })
  const ruth = app.admin.userByEmail('ruth@acme.test')!
  app.admin.updateUser(ruth.id, { isInstanceAdmin: true })
  const b = (await h.sso(conn.id, { sub: 'ruth', email: ruth.email })).browser
  const smtp = app.identity.mailer.transport
  const refused = await b.req('POST', '/v1/auth/2fa/setup', {})
  assert.doesNotMatch(refused.json.error.hint, /reset-link/, 'with email, the link by email is the way')
  app.identity.mailer.transport = new LogTransport()
  try {
    const command = 'separe-server users reset-link ruth@acme.test'
    for (const [m, p, body] of [['PATCH', '/v1/auth/me', { password: 'a-first-password-1' }], ['POST', '/v1/auth/2fa/setup', {}]] as const) {
      const r = await b.req(m, p, body)
      assert.equal(r.json.error.code, 'reauth_required')
      assert.ok(r.json.error.hint.includes(command), r.json.error.hint)
      assert.doesNotMatch(r.json.error.hint, /Account › Security/)
    }
    assert.deepEqual((await ok(b.req('GET', '/v1/auth/step-up?always=1'))).recovery, [command])
    // It does work: the command, the link, the password, the change.
    const cli = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(import.meta.dirname, '../src/cli.ts'), ...command.split(' ').slice(1), '--json'], {
      encoding: 'utf8', env: { ...process.env, SEPARE_DATA_DIR: app.config.dataDir, SEPARE_PUBLIC_URL: 'http://cms.test', SEPARE_ENV_FILE: 'none', SEPARE_TRUSTED_PROXIES: '' }, timeout: 60_000 })
    assert.equal(cli.status, 0, cli.stderr)
    const ticket = new URLSearchParams(new URL(JSON.parse(cli.stdout).url).hash.slice(1)).get('ticket')
    const fresh = h.browser()
    await ok(fresh.req('POST', '/v1/auth/reset-password', { ticket, password: PASSWORD }))
    await ok(fresh.req('POST', '/v1/auth/login', { email: ruth.email, password: PASSWORD }))
    assert.equal((await fresh.req('POST', '/v1/auth/2fa/setup', { currentPassword: PASSWORD })).status, 200)
  } finally { app.identity.mailer.transport = smtp; app.sso.update(conn.id, { reach: 'organization' }) }
})

test('conversations outside projects: only for a session that opens every organization of the person', async () => {
  const id = newId('ait'), now = nowIso(), word = 'persimmon'
  run('INSERT INTO ai_threads (id,project_id,user_id,dataset,title,created_at,updated_at) VALUES (?,?,?,?,?,?,?)', id, null, ana.id, '', `All about ${word}`, now, now)
  run('INSERT INTO ai_messages (id,conversation_id,seq,role,content,created_at) VALUES (?,?,?,?,?,?)', newId('aim'), id, 1, 'user', `Compare ${word}`, now)
  const at = '/v1/ai/assistant'
  const pages = [`${at}/conversations`, `${at}/conversations/${id}`, '/v1/auth/ai/export']
  const b = await h.signIn(ana.email)
  for (const p of pages) { const r = await b.req('GET', p); assert.ok(r.text.includes(word), `${p}: ${r.status} ${r.text.slice(0, 200)}`) }
  required(true)
  try {
    for (const p of pages) assert.ok(!(await b.req('GET', p)).text.includes(word), p)
    const asks = [['GET', `${at}/conversations`], ['GET', `${at}/conversations/${id}`], ['PATCH', `${at}/conversations/${id}`, { title: 'x' }], ['DELETE', `${at}/conversations/${id}`],
      ['POST', at, { conversationId: id, message: 'Say it again' }], ['POST', `${at}/memory`, { conversationId: id, target: 'user', title: 'x', body: 'x' }], ['POST', `${at}/calls/x/run`, { conversationId: id }], ['GET', `${at}/attachments/x`]] as const
    for (const [m, p, body] of asks) { const r = await b.req(m, p, body); assert.deepEqual([r.status, r.json?.error?.code], [403, 'sso_session_limited'], `${m} ${p}: ${r.text.slice(0, 200)}`) }
    const status = await ok(b.req('GET', `${at}/status`))
    assert.deepEqual([status.available, status.reason.code], [false, 'sso_session_limited'])
    assert.match(status.reason.message, /Acme/)
    // Somebody who is not in Acme notices nothing.
    h.account('gus@globex.test', { in: { [B.id]: 'member' } })
    assert.equal((await (await h.signIn('gus@globex.test')).req('GET', `${at}/conversations`)).status, 200)
  } finally { required(false) }
  assert.equal((await b.req('GET', `${at}/conversations/${id}`)).status, 200)
})

test('while Acme requires single sign-on: calendar addresses and chat accounts end with the last sign-in there', async () => {
  // Slack, on a local server that answers as Slack does.
  const SECRET = '0123456789abcdef0123456789abcdef', said: string[] = []
  const slack = createServer(async (req, res) => {
    let raw = ''; for await (const c of req) raw += c
    if (req.url === '/chat.postMessage' || req.url === '/chat.update') said.push(raw)
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(req.url === '/auth.test' ? { ok: true, team_id: 'T0TEAM', team: 'Local', user_id: 'U0BOT', user: 'separe' } : { ok: true, channel: 'D0ANA', ts: '1700000000.000001' }))
  })
  await new Promise<void>((r) => slack.listen(0, '127.0.0.1', r))
  setSlackApiBase(`http://127.0.0.1:${(slack.address() as { port: number }).port}`)
  const svc = chat(app); svc.allowPrivate = true
  try {
    const full = await h.signIn(ana.email)
    const feed = await ok(full.req('POST', `/v1/projects/${pa}/calendar/feeds`, { name: 'Mine' }))
    const calendar = async () => { const u = new URL(feed.url); return (await h.http.request(`http://cms.test${u.pathname}`)).status }
    const made = (await ok(full.req('POST', `/v1/projects/${pa}/chat-connections`, { platform: 'slack', name: 'Team', signingSecret: SECRET, botToken: 'xoxb-1111111111-2222222222-localstandin' }))).connection
    let n = 0
    const say = async (text: string) => {
      const ts = `1700000000.${String(++n).padStart(6, '0')}`
      const raw = JSON.stringify({ type: 'event_callback', team_id: 'T0TEAM', api_app_id: 'A0', event_id: `Ev${n}`, event: { type: 'message', channel_type: 'im', user: 'U0ANA', text, ts, channel: 'D0ANA', event_ts: ts } })
      const at = String(Math.floor(Date.now() / 1000))
      const r = await h.call('POST', `/p/${pa}/v1/chat/${made.id}/events`, { anonymous: true, raw, headers: { 'content-type': 'application/json', 'x-slack-request-timestamp': at, 'x-slack-signature': `v0=${createHmac('sha256', SECRET).update(`v0:${at}:${raw}`).digest('hex')}` } })
      assert.equal(r.status, 200, r.text)
      const before = said.length
      await svc.settle()
      return said.slice(before).join('\n')
    }
    const code = (await ok(full.req('POST', '/v1/auth/chat-link-codes', { connectionId: made.id }))).code
    await say(`link ${code}`)
    assert.ok(svc.directTo(pa, ana.id), 'the chat account is linked')
    assert.equal(await calendar(), 200)
    const last = (at: string | null) => run('UPDATE sso_identities SET last_sign_in_at = ? WHERE user_id = ? AND connection_id = ?', at, ana.id, conn.id)
    required(true)
    for (const at of [null, '2020-01-01T00:00:00.000Z']) {
      last(at)
      assert.equal(await calendar(), 404, `the calendar, last sign-in ${at}`)
      assert.equal(svc.directTo(pa, ana.id), null, 'no notice goes to the chat account')
      const answer = await say('What is new?')
      assert.match(answer, /single sign-on/, answer.slice(0, 300))
      assert.ok(!answer.includes(WORD[pa]))
    }
    await provider(ana)
    assert.equal(await calendar(), 200, 'after a sign-in both work again')
    assert.ok(svc.directTo(pa, ana.id))
  } finally { required(false); setSlackApiBase(null); slack.close() }
})

test('a live stream that is open ends when its session stops opening the organization', async () => {
  const ping = live(app).options.pingMs
  live(app).options.pingMs = 25
  const open = (b: Browser, pid: string) => h.http.request(`http://cms.test/p/${pid}/v1/data/live/production`, { headers: { cookie: [...b.jar].map(([k, v]) => `${k}=${v}`).join('; '), accept: 'text/event-stream', 'x-forwarded-for': b.ip } })
  /** Opens the stream, waits for its first ping, does `change`, and returns what came after it. */
  const cut = async (b: Browser, change: () => void) => {
    const res = await open(b, pa)
    assert.deepEqual([res.status, !!res.headers.get('content-type')?.includes('event-stream')], [200, true])
    let changed = false
    const events = await readSse(res, (e) => { if (!changed && e.some((x) => x.event === 'ping')) { changed = true; change() } return e.some((x) => x.event === 'goaway') }, 2000)
    assert.ok(changed, 'the stream was open')
    return events.at(-1)?.event
  }
  try {
    assert.equal(await cut(await provider(ana), () => app.sso.update(conn.id, { enabled: false })), 'goaway', 'single sign-on is turned off')
    app.sso.update(conn.id, { enabled: true })
    assert.equal(await cut(await provider(ana), () => run("UPDATE sessions SET sso_at = '2020-01-01T00:00:00.000Z' WHERE user_id = ? AND sso_connection_id = ?", ana.id, conn.id)), 'goaway', 'the sign-in is too long ago')
    assert.equal(await cut(await h.signIn(ana.email), () => required(true)), 'goaway', 'a password session, when the organization starts to require it')
    required(false)
  } finally { live(app).options.pingMs = ping; app.sso.update(conn.id, { enabled: true, required: false }) }
})

test('"See as" keeps the limit of the session that started it', async () => {
  app.sso.update(conn.id, { reach: 'organization' })
  const both = h.account('zoe@acme.test', { in: { [A.id]: 'member', [B.id]: 'member' } })
  for (const p of [pa, pb]) app.admin.setMember(p, both.id, 'editor')
  const projects = async (b: Browser) => (await ok(b.req('GET', '/v1/projects'))).projects.map((p: { id: string }) => p.id).sort()
  // The administrator of Acme, in through its provider, sees Zoe in Acme only.
  const b = await provider(ana)
  assert.equal((await b.req('POST', '/v1/see-as', { userId: both.id, organizationId: B.id })).status, 403)
  await ok(b.req('POST', '/v1/see-as', { userId: both.id, organizationId: A.id }))
  const me = await ok(b.req('GET', '/v1/auth/me'))
  assert.deepEqual([me.user.id, me.sso.only.id], [both.id, A.id])
  assert.deepEqual(await projects(b), [pa])
  assert.equal((await b.req('GET', `/v1/projects/${pb}`)).json.error?.code, 'sso_session_limited')
  assert.ok(![200, 201].includes((await b.req('GET', `/p/${pb}/v1/data/query/production?query=*`)).status))
  // An instance admin with a password sees everybody, but not in an organization that requires single sign-on.
  const full = await h.signIn(boss.email)
  await ok(full.req('POST', '/v1/see-as', { userId: both.id }))
  assert.deepEqual(await projects(full), [pa, pb].sort())
  required(true)
  assert.deepEqual(await projects(full), [pb])
  assert.equal((await full.req('GET', `/v1/projects/${pa}`)).json.error?.code, 'sso_required')
  required(false)
})
