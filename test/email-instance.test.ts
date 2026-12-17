// 0.19 (WS-Q): the server's email transport configured in Server admin › Email. Precedence (env lock 409, stored, default),
// sealed write-only credentials (also out of the audit log), verify against a fake SMTP server written with node:net
// (success, auth failure, TLS mismatch) and a provider mock, reload without a restart, permission denials (not an
// instance admin, organization administrator, organization token, project token), the account-email log with
// "send again", call_api and the MCP tools.
process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-for-automation-secrets-0123'
import './all-modules.ts' // optional modules are off by default; this file runs with every module on
import { onlyModules, setInstanceModules } from '../src/modules.ts'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer as createNetServer, type Socket, type AddressInfo } from 'node:net'
import { createServer as createHttpServer } from 'node:http'
import { securityHarness } from './security-helpers.ts'
import { hashPassword } from '../src/auth/password.ts'
import { resetEmail } from '../src/email/templates.ts'
import { explainSmtpError, applyInstancePatch, defaultSettings } from '../src/email/instance.ts'
import { App } from '../src/server/context.ts'
import { loadConfig } from '../src/config.ts'

// ------------------------------------------------------------------------------------------------ fake SMTP server
const smtp = { user: 'mailer', pass: 'right-password-123', rcpt: '250 ok', messages: [] as { to: string[]; data: string }[], lines: [] as string[] }
const server = createNetServer((sock: Socket) => {
  let buf = '', data = false, to: string[] = [], body: string[] = []
  const send = (s: string) => sock.write(s + '\r\n')
  send('220 fake.test ESMTP')
  sock.on('data', (chunk) => {
    buf += chunk.toString('latin1')
    let i: number
    while ((i = buf.indexOf('\r\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 2)
      if (data) { if (line === '.') { data = false; smtp.messages.push({ to, data: body.join('\r\n') }); body = []; send('250 2.0.0 queued as Q1') } else body.push(line); continue }
      smtp.lines.push(line)
      const verb = line.split(' ')[0].toUpperCase()
      if (verb === 'EHLO') sock.write('250-fake.test\r\n250 AUTH PLAIN LOGIN\r\n')
      else if (verb === 'AUTH') {
        const [, u, p] = Buffer.from(line.split(' ')[2] ?? '', 'base64').toString().split('\0')
        send(u === smtp.user && p === smtp.pass ? '235 2.7.0 ok' : '535 5.7.8 Username and Password not accepted')
      } else if (verb === 'MAIL') { to = []; send('250 ok') }
      else if (verb === 'RCPT') { to.push(/<(.*)>/.exec(line)![1]); send(smtp.rcpt) }
      else if (verb === 'DATA') { data = true; send('354 go') }
      else if (verb === 'QUIT') { send('221 bye'); sock.end() }
      else send('502 5.5.1 unknown command')
    }
  })
  sock.on('error', () => {})
})
await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
const PORT = (server.address() as AddressInfo).port

// ------------------------------------------------------------------------------------------------ provider mock
const mock = createHttpServer((req, res) => {
  res.setHeader('content-type', 'application/json')
  const auth = String(req.headers.authorization ?? '')
  if (req.url === '/domains') {
    if (auth === 'Bearer re_good_key_0123456789') { res.end('{"data":[]}'); return }
    if (auth === 'Bearer re_send_only_0123456789') { res.statusCode = 401; res.end('{"statusCode":401,"name":"restricted_api_key","message":"This API key is restricted to only send emails"}'); return }
    res.statusCode = 400; res.end('{"statusCode":400,"name":"validation_error","message":"API key is invalid"}'); return
  }
  if (req.url === '/emails') { res.end('{"id":"re-1"}'); return }
  res.statusCode = 404; res.end('{}')
})
await new Promise<void>((r) => mock.listen(0, '127.0.0.1', () => r()))
process.env.SEPARE_TEST_EMAIL_API_URL = `http://127.0.0.1:${(mock.address() as AddressInfo).port}`

const h = await securityHarness({ publicUrl: 'http://localhost:4497' })
const { app, pid } = h
/**
 * TES-537 (second review): a person changes the server's email with a step-up confirmation (here the owner's password),
 * sent with every save and reset of the owner's session.
 */
const call: typeof h.call = (method, path, o = {}) => (path === '/v1/instance/email' && (method === 'PATCH' || method === 'DELETE') && !o.token && !o.anonymous && !o.cookie
  ? h.call(method, path, { ...o, body: { currentPassword: 'owner-password-1', ...((o.body as object | undefined) ?? {}) } }) : h.call(method, path, o))
after(() => { server.close(); mock.close(); h.cleanup() })
const smtpBody = (o: Record<string, unknown> = {}) => ({ kind: 'smtp', fromName: 'Acme CMS', fromAddress: 'cms@acme.test', smtp: { host: '127.0.0.1', port: PORT, security: 'none', username: smtp.user, password: smtp.pass, timeoutSeconds: 3, ...o } })
const withEnv = async (vars: Record<string, string>, fn: () => Promise<void>) => {
  Object.assign(process.env, vars)
  try { await fn() } finally { for (const k of Object.keys(vars)) delete process.env[k] }
}

test('default: nothing stored and no env: the dev inbox on a loopback server, every kind listed', async () => {
  const r = await call('GET', '/v1/instance/email')
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.source, 'default')
  assert.equal(r.json.lockedByEnv, undefined) // TES-517: Server admin › Email is the only source
  assert.equal(r.json.env, undefined)
  assert.equal(r.json.effective.transport, 'capture')
  assert.equal(r.json.defaultKind, 'capture')
  assert.deepEqual(r.json.kinds.map((k: any) => k.id), ['smtp', 'capture', 'log', 'resend', 'postmark', 'ses', 'mailgun', 'sendgrid', 'brevo'])
  assert.equal(r.json.secrets['smtp.password'].set, false)
  assert.ok(r.json.log && typeof r.json.log === 'object')
})

test('verify: SMTP success, auth failure, TLS mismatch and STARTTLS mismatch; failures save nothing', async () => {
  const ok = await call('PATCH', '/v1/instance/email', { body: { ...smtpBody(), dryRun: true, verify: true } })
  assert.equal(ok.status, 200, ok.text)
  assert.equal(ok.json.dryRun, true)
  assert.equal(ok.json.verify.ok, true)
  assert.match(ok.json.verify.summary, /logged in with AUTH PLAIN/)
  assert.ok(ok.json.verify.transcript.some((l: string) => /AUTH PLAIN <redacted>/.test(l)), JSON.stringify(ok.json.verify.transcript))
  assert.ok(!JSON.stringify(ok.json).includes(smtp.pass) && !JSON.stringify(ok.json).includes(Buffer.from(`\0${smtp.user}\0${smtp.pass}`).toString('base64')))
  assert.equal(ok.json.source, 'default', 'a dry run saves nothing')
  assert.equal(smtp.messages.length, 0, 'verify never sends')

  const auth = await call('PATCH', '/v1/instance/email', { body: { ...smtpBody({ password: 'wrong-password' }), verify: true } })
  assert.equal(auth.status, 422, auth.text)
  assert.equal(auth.json.error.code, 'email_transport_invalid')
  assert.equal(auth.json.error.details.stage, 'auth')
  assert.equal(auth.json.error.details.cause, 'auth_failed') // TES-396
  assert.equal(auth.json.error.details.smtpCode, 535)
  assert.match(auth.json.error.details.response, /Username and Password not accepted/)
  assert.match(auth.json.error.hint, /app password/)
  assert.ok(!auth.text.includes('wrong-password'))

  const tls = await call('PATCH', '/v1/instance/email', { body: { ...smtpBody({ security: 'tls' }), verify: true } })
  assert.equal(tls.status, 422, tls.text)
  assert.equal(tls.json.error.code, 'email_transport_invalid')
  assert.equal(tls.json.error.details.stage, 'tls')
  assert.equal(tls.json.error.details.cause, 'tls') // TES-396
  assert.match(tls.json.error.hint, /STARTTLS|465/)

  const starttls = await call('PATCH', '/v1/instance/email', { body: { ...smtpBody({ security: 'starttls' }), verify: true } })
  assert.equal(starttls.status, 422, starttls.text)
  assert.equal(starttls.json.error.details.stage, 'tls')
  assert.match(starttls.json.error.message, /does not offer STARTTLS/)

  const refused = await call('PATCH', '/v1/instance/email', { body: { ...smtpBody({ port: 1 }), verify: true } })
  assert.equal(refused.status, 422)
  assert.equal(refused.json.error.details.stage, 'connect')
  assert.equal((await call('GET', '/v1/instance/email')).json.source, 'default', 'nothing was saved')

  // Port/TLS hints for timeouts.
  assert.match(explainSmtpError(new Error('SMTP timeout'), { host: 'smtp.x.test', port: 587, security: 'tls' }).hint, /do not match/)
  assert.match(explainSmtpError(new Error('SMTP timeout'), { host: 'smtp.x.test', port: 465, security: 'starttls' }).hint, /try port 587|465/)
  // TES-396: the wizard tells a blocked port apart from a refused login.
  const blocked = explainSmtpError(Object.assign(new Error('SMTP timeout'), { code: 'ETIMEDOUT' }), { host: 'smtp.x.test', port: 587, security: 'starttls' })
  assert.equal(blocked.cause, 'port_blocked')
  assert.match(blocked.hint, /port 2525|HTTP API provider/)
  assert.equal(explainSmtpError(Object.assign(new Error('unreachable'), { code: 'EHOSTUNREACH' }), { host: 'smtp.x.test', port: 25, security: 'none' }).cause, 'port_blocked')
  assert.equal(explainSmtpError(new Error('SMTP timeout'), { host: 'smtp.x.test', port: 587, security: 'tls' }).cause, 'tls')
  assert.equal(explainSmtpError(Object.assign(new Error('getaddrinfo'), { code: 'ENOTFOUND' }), { host: 'nope.test', port: 587, security: 'starttls' }).cause, 'host_not_found')
  assert.equal(explainSmtpError(Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }), { host: 'smtp.x.test', port: 587, security: 'starttls' }).cause, 'connection_refused')
  assert.equal(explainSmtpError(new Error('AUTH PLAIN failed: 535 5.7.8 bad'), { host: 'smtp.x.test', port: 587, security: 'starttls' }).cause, 'auth_failed')
})

test('validation: kinds, fields, incomplete settings, link-local hosts; API kinds need no module', async () => {
  for (const [body, field] of [[{ kind: 'pigeon' }, 'kind'], [{ fromAddress: 'nope' }, 'fromAddress'], [{ fromName: 'A <b>' }, 'fromName'], [{ smtp: { security: 'ssl' } }, 'smtp.security'],
    [{ smtp: { port: 70000 } }, 'smtp.port'], [{ smtp: { host: '169.254.169.254' } }, 'smtp.host'], [{ nope: 1 }, 'nope'], [{ kind: 'smtp', smtp: { host: null } }, 'smtp.host'],
    [{ kind: 'resend' }, 'resend.apiKey']] as const) {
    const r = await call('PATCH', '/v1/instance/email', { body })
    assert.equal(r.status, 422, `${JSON.stringify(body)}: ${r.text}`)
    assert.equal(r.json.error.code, 'invalid_email_settings')
    assert.equal(r.json.error.details.field, field)
    assert.ok(r.json.error.hint)
  }
  setInstanceModules(h.app, onlyModules([]), { replace: true })
  try {
    const r = await call('PATCH', '/v1/instance/email', { body: { kind: 'resend', fromAddress: 'cms@acme.test', resend: { apiKey: 're_good_key_0123456789' }, dryRun: true } })
    assert.equal(r.status, 200, r.text) // TES-517: a transport choice, not a module
    assert.equal((await call('GET', '/v1/instance/email')).json.kinds.find((k: any) => k.id === 'resend').api, true)
  } finally { setInstanceModules(h.app, {}, { replace: true }) }
  // The stored password goes only to the host it was saved for.
  const cur = { ...defaultSettings('smtp'), smtp: { ...defaultSettings().smtp, host: 'smtp.a.test' } }
  assert.deepEqual(applyInstancePatch(cur, { smtp: { host: 'smtp.evil.test' } }).secrets, { 'smtp.password': null })
})

test('save: sealed, write-only credentials kept out of the audit log; applies without a restart; account email goes out over SMTP', async () => {
  const r = await call('PATCH', '/v1/instance/email', { body: { ...smtpBody(), replyTo: 'help@acme.test', verify: true } })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.source, 'stored')
  assert.equal(r.json.effective.transport, 'smtp')
  assert.equal(r.json.effective.from, 'Acme CMS <cms@acme.test>')
  assert.equal(r.json.effective.replyTo, 'help@acme.test')
  assert.equal(r.json.effective.delivers, true)
  assert.equal(r.json.secrets['smtp.password'].set, true)
  assert.equal(r.json.settings.smtp.username, 'mailer')
  assert.ok(!r.text.includes(smtp.pass), 'never returned')
  assert.ok(!(await call('GET', '/v1/instance/email')).text.includes(smtp.pass))
  const raw = String((app.admin.db.prepare("SELECT value FROM meta WHERE key = 'instance.email'").get() as { value: string }).value)
  assert.ok(!raw.includes(smtp.pass) && raw.includes('enc:v1:'), 'sealed at rest')
  const audit = JSON.stringify(app.admin.db.prepare("SELECT * FROM audit_log WHERE action = 'instance.email_updated'").all())
  assert.match(audit, /smtp\.password:set/)
  assert.ok(!audit.includes(smtp.pass), 'the audit log names the credential, never its value')
  // No restart: the next account email uses SMTP, with the sender and Reply-To.
  const before = smtp.messages.length
  const sent = await app.identity.mailer.send(resetEmail({ to: 'someone@acme.test', url: 'http://localhost:4497/admin/reset#ticket=t1', expiresInMs: 3600e3 }))
  assert.equal(sent.ok, true, String(sent.error))
  assert.equal(smtp.messages.length, before + 1)
  assert.match(smtp.messages.at(-1)!.data, /^From: Acme CMS <cms@acme\.test>$/m)
  assert.match(smtp.messages.at(-1)!.data, /^Reply-To: help@acme\.test$/m)
  // Partial updates keep the password; a project on "Server default" reports where the setting comes from.
  const name = await call('PATCH', '/v1/instance/email', { body: { fromName: 'Acme' } })
  assert.equal(name.json.secrets['smtp.password'].set, true)
  assert.equal(name.json.effective.from, 'Acme <cms@acme.test>')
  const proj = await call('GET', `/v1/projects/${pid}/email`)
  assert.deepEqual(proj.json.instance, { transport: 'smtp', from: 'Acme <cms@acme.test>', delivers: true, source: 'stored' })
})

test('save and send a test email: testTo sends through the new transport and logs it; a dry run tests the unsaved setting', async () => {
  const before = smtp.messages.length
  const r = await call('PATCH', '/v1/instance/email', { body: { verify: true, testTo: 'qa@acme.test' } })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.test.ok, true, JSON.stringify(r.json.test))
  assert.equal(r.json.test.message.source, 'test')
  assert.equal(r.json.test.message.projectId, null)
  assert.ok(r.json.test.transcript.some((l: string) => /RCPT TO:<qa@acme\.test>/.test(l)))
  assert.equal(smtp.messages.length, before + 2, 'TES-537: the notice to the instance admins (through the old transport), then the test')
  const dry = await call('PATCH', '/v1/instance/email', { body: { kind: 'capture', dryRun: true, testTo: 'qa@acme.test' } })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.test.message.status, 'captured')
  assert.equal(dry.json.source, 'stored')
  assert.equal(dry.json.effective.transport, 'smtp', 'the dry run left the saved transport alone')
  assert.equal(smtp.messages.length, before + 2)
  const bad = await call('PATCH', '/v1/instance/email', { body: { testTo: 'not-an-address' } })
  assert.equal(bad.status, 422)
  assert.equal(bad.json.error.code, 'invalid_email')  // TES-715 (HTTP-3): POST …/test answers 200 at every level: the test ran, and ok, error and steps say how the send went.
  smtp.rcpt = '550 5.1.1 mailbox unavailable'
  try {
    const failed = await call('POST', '/v1/instance/email/test', { body: { to: 'gone@acme.test' } })
    assert.equal(failed.status, 200, failed.text)
    assert.equal(failed.json.ok, false)
    assert.equal(failed.json.message.status, 'failed')
    assert.ok(failed.json.error?.message && Array.isArray(failed.json.steps), failed.text)
  } finally { smtp.rcpt = '250 ok' }
})

test('providers: verify calls the cheap authenticated endpoint; a sending-only Resend key is valid, a wrong key is refused', async () => {
  const base = { kind: 'resend', fromAddress: 'cms@acme.test', dryRun: true, verify: true }
  const good = await call('PATCH', '/v1/instance/email', { body: { ...base, resend: { apiKey: 're_good_key_0123456789' } } })
  assert.equal(good.status, 200, good.text)
  assert.match(good.json.verify.summary, /Resend accepted the API key/)
  const sendOnly = await call('PATCH', '/v1/instance/email', { body: { ...base, resend: { apiKey: 're_send_only_0123456789' } } })
  assert.equal(sendOnly.status, 200, sendOnly.text)
  const wrong = await call('PATCH', '/v1/instance/email', { body: { ...base, resend: { apiKey: 're_wrong_key_0123456789' } } })
  assert.equal(wrong.status, 422)
  assert.equal(wrong.json.error.code, 'email_transport_invalid')
  assert.equal(wrong.json.error.details.status, 400)
  assert.ok(!wrong.text.includes('re_wrong_key_0123456789'))
})

test('reload without a restart: a setting saved by another process is picked up; reset goes back to the default', async () => {
  const other = new App(loadConfig({ dataDir: h.dir, publicUrl: 'http://localhost:4497' }))
  assert.equal(other.identity.mailer.transport.name, 'smtp', 'a second process on the same database starts with the stored setting')
  try {
    const r = await call('PATCH', '/v1/instance/email', { body: { kind: 'log' } })
    assert.equal(r.json.effective.transport, 'log')
    await new Promise((r) => setImmediate(r)) // the other connection looks for other processes' commits once per event-loop turn
    assert.equal(other.identity.mailer.transport.name, 'log', 'the other process sees the change')
    const reset = await call('DELETE', '/v1/instance/email')
    assert.equal(reset.status, 200)
    assert.equal(reset.json.source, 'default')
    assert.equal(reset.json.effective.transport, 'capture')
    assert.equal(reset.json.effective.from, 'Separe <no-reply@localhost>')
    await new Promise((r) => setImmediate(r)) // the other connection looks for other processes' commits once per event-loop turn
    assert.equal(other.identity.mailer.transport.name, 'capture')
  } finally { /* nothing to restore */ }
})

test('the environment has no say: SEPARE_EMAIL_URL and SEPARE_EMAIL_FROM are ignored and the settings stay editable', async () => {
  await withEnv({ SEPARE_EMAIL_URL: `smtp://u:secret-in-url@127.0.0.1:${PORT}`, SEPARE_EMAIL_FROM: 'Ops <ops@acme.test>' }, async () => {
    const g = await call('GET', '/v1/instance/email')
    assert.notEqual(g.json.source, 'env')
    assert.notEqual(g.json.effective.from, 'Ops <ops@acme.test>')
    const r = await call('PATCH', '/v1/instance/email', { body: { fromName: 'Still editable', dryRun: true } })
    assert.equal(r.status, 200, r.text)
  })
})

test('permissions: only instance admins; organization administrators, organization tokens and project tokens are refused', async () => {
  const pw = await hashPassword('member-password-1')
  app.admin.createUser({ email: 'orgadmin@acme.test', name: 'Org admin', passwordHash: pw, status: 'active' })
  const A = app.admin.project(pid)!.organizationId
  assert.equal((await call('POST', `/v1/organizations/${A}/members`, { body: { currentPassword: 'owner-password-1', email: 'orgadmin@acme.test', role: 'administrator' } })).status < 300, true)
  const orgAdmin = await h.login('orgadmin@acme.test', 'member-password-1')
  const projectAdmin = await h.member('padmin@acme.test', 'admin')
  const orgToken = (await call('POST', `/v1/organizations/${A}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'robot', role: 'administrator' } })).json.secret as string
  const projectToken = await h.token(['admin'])
  const failed = app.email.store.listMessages({ projectId: null, limit: 1 })[0]?.id ?? 'eml_x'
  const who = [
    { label: 'project admin', opts: { cookie: projectAdmin.cookie, csrf: projectAdmin.csrf } },
    { label: 'organization administrator', opts: { cookie: orgAdmin.cookie, csrf: orgAdmin.csrf } },
    { label: 'organization token', opts: { token: orgToken } },
    { label: 'project token', opts: { token: projectToken } },
  ]
  for (const w of who) {
    for (const [m, path, body] of [['GET', '/v1/instance/email'], ['PATCH', '/v1/instance/email', { kind: 'log' }], ['DELETE', '/v1/instance/email'], ['GET', '/v1/instance/email/messages'], ['POST', `/v1/instance/email/messages/${failed}/resend`]] as const) {
      const r = await call(m, path, { ...w.opts, body })
      assert.ok(r.status === 401 || r.status === 403, `${w.label} ${m} ${path}: ${r.status} ${r.text}`)
    }
  }
  assert.equal((await call('GET', '/v1/instance/email')).json.source, 'default', 'nothing changed')
})

test('account-email log: failures list with filters, the body stays hidden, send again after the fix; only failed emails', async () => {
  await call('PATCH', '/v1/instance/email', { body: smtpBody() })
  smtp.rcpt = '550 5.1.1 mailbox unavailable'
  let failedId: string
  try {
    const r = await app.identity.mailer.send(resetEmail({ to: 'gone@acme.test', url: 'http://localhost:4497/admin/reset#ticket=secret-ticket', expiresInMs: 3600e3 }))
    assert.equal(r.ok, false)
    failedId = r.messageId!
  } finally { smtp.rcpt = '250 ok' }
  const list = await call('GET', '/v1/instance/email/messages?status=failed&source=account')
  assert.equal(list.status, 200, list.text)
  const row = list.json.messages.find((m: any) => m.id === failedId)
  assert.ok(row, 'listed under failed account emails')
  assert.equal(row.error.code, 'email_rejected')
  assert.equal(row.hasBody, true, 'the body is kept so it can be sent again')
  assert.ok(!(await call('GET', '/v1/instance/email/messages?status=sent')).json.messages.some((m: any) => m.id === failedId))
  const one = await call('GET', `/v1/instance/email/messages/${failedId}`)
  assert.equal(one.json.body, null)
  assert.match(one.json.bodyHidden, /sign-in links/)
  assert.ok(!one.text.includes('secret-ticket'), 'the reset link is not shown to the admin')
  const again = await call('POST', `/v1/instance/email/messages/${failedId}/resend`)
  assert.equal(again.status, 200, again.text)
  assert.equal(again.json.message.status, 'sent')
  assert.equal(again.json.message.source, 'resend')
  assert.match(smtp.messages.at(-1)!.data, /Subject: /)
  assert.deepEqual(smtp.messages.at(-1)!.to, ['gone@acme.test'])
  const twice = await call('POST', `/v1/instance/email/messages/${again.json.message.id}/resend`)
  assert.equal(twice.status, 409)
  assert.equal(twice.json.error.code, 'email_not_resendable')
  assert.equal((await call('POST', '/v1/instance/email/messages/eml_missing/resend')).status, 404)
  const audit = JSON.stringify(app.admin.db.prepare("SELECT * FROM audit_log WHERE action = 'email.resent'").all())
  assert.match(audit, new RegExp(failedId))
})

test('MCP: an instance admin\'s agent token reads the server\'s email and cannot change the transport (studio_only, masked secrets); not for organization tokens', async () => {
  const pat = (await call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'ops agent' } })).json.secret as string
  const A = app.admin.project(pid)!.organizationId
  const orgToken = (await call('POST', `/v1/organizations/${A}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'robot 2', role: 'administrator' } })).json.secret as string
  let id = 0
  const rpc = async (token: string, method: string, params?: unknown) => (await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++id, method, params } })).json
  const tool = async (token: string, name: string, args: Record<string, unknown>) => {
    const r = await rpc(token, 'tools/call', { name, arguments: args })
    if (r.error) return { ok: false, data: r.error }
    const parsed = JSON.parse(r.result.content[0].text)
    return { ok: !r.result.isError, data: r.result.isError ? parsed.error : parsed }
  }
  const names = async (token: string) => ((await rpc(token, 'tools/list')).result.tools as { name: string; annotations?: any }[])
  const listed = await names(pat)
  const upd = listed.find((t) => t.name === 'update_settings')
  assert.ok(listed.some((t) => t.name === 'get_settings') && upd)
  assert.equal(upd!.annotations.readOnlyHint, false)
  // An organization token has the same two tools for its projects and its organization, never for the instance: it
  // cannot read the server's email, and the transport is Studio only for every agent.
  const deniedRead = await tool(orgToken, 'get_settings', { scope: 'instance', section: 'email' })
  assert.equal(deniedRead.ok, false)
  assert.equal(deniedRead.data.code, 'forbidden', JSON.stringify(deniedRead.data))
  const deniedWrite = await tool(orgToken, 'update_settings', { scope: 'instance', section: 'email', value: { kind: 'log' }, confirm: true })
  assert.equal(deniedWrite.ok, false)
  assert.equal(deniedWrite.data.code, 'studio_only', JSON.stringify(deniedWrite.data))

  const get = await tool(pat, 'get_settings', { scope: 'instance', section: 'email' })
  assert.ok(get.ok, JSON.stringify(get.data))
  assert.equal(get.data.effective.transport, 'smtp')
  const fromBefore = get.data.effective.from
  // The transport, its credentials and the sender are a person's (TES-856): every change, the dry run too, is
  // studio_only with the Studio address of the server's email, and nothing is saved.
  for (const args of [
    { value: { kind: 'log' } },
    { value: { kind: 'smtp', smtp: { host: '127.0.0.1', port: PORT, security: 'none', username: smtp.user, timeoutSeconds: 3 }, password: smtp.pass, verify: true }, dryRun: true },
    { value: { password: 'mcp-wrong-password', verify: true }, confirm: true },
    { value: { password: smtp.pass, fromName: 'Agent set', verify: true }, confirm: true },
  ]) {
    const r = await tool(pat, 'update_settings', { scope: 'instance', section: 'email', ...args })
    assert.equal(r.ok, false)
    assert.equal(r.data.code, 'studio_only', JSON.stringify(r.data))
    assert.match(r.data.details.url, /\/admin\/instance\/email$/)
  }
  const after = await tool(pat, 'get_settings', { scope: 'instance', section: 'email' })
  assert.equal(after.data.effective.transport, 'smtp')
  assert.equal(after.data.effective.from, fromBefore)
  const audit = JSON.stringify(app.admin.db.prepare('SELECT * FROM audit_log').all())
  assert.ok(!audit.includes(smtp.pass) && !audit.includes('mcp-wrong-password'), 'MCP arguments are masked in the audit log')
  // call_api reads the instance routes with this credential, refuses the transport change, and refuses project tokens.
  const viaApi = await tool(pat, 'call_api', { project: pid, method: 'GET', path: '/v1/instance/email' })
  assert.ok(viaApi.ok, JSON.stringify(viaApi.data))
  assert.equal(viaApi.data.source, 'stored')
  const putViaApi = await tool(pat, 'call_api', { project: pid, method: 'PATCH', path: '/v1/instance/email', body: { kind: 'log' } })
  assert.equal(putViaApi.data.code, 'studio_only', JSON.stringify(putViaApi.data))
  const projectToken = await h.token(['admin'])
  const denied = await tool(projectToken, 'call_api', { method: 'GET', path: '/v1/instance/email' })
  assert.equal(denied.ok, false)
  assert.equal(denied.data.code, 'path_not_allowed')
  await call('DELETE', '/v1/instance/email')
})
