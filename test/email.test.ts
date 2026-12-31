// WS-N: the email service. Dev inbox default, per-project settings (write-only credentials), every provider against a
// local mock, SMTP against a tiny local server (transcript redaction, 4xx retries, 5xx failures), the outbox
// (idempotency, backoff, worker), suppressions, sandbox, delivery events with each provider's signature (valid,
// invalid, replayed, stale), denial paths (viewer, editor, tokens, other project, form-mail bodies), MCP, CLI, SDK,
// retention and the SSRF guard. Runs on Postgres too (SEPARE_DATABASE_URL).
process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-for-automation-secrets-0123'
import '../src/cli/local-server.ts' // AA: commands without --url run the server in-process (sdk/cli/local-backend.ts)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer as createHttpServer, type IncomingMessage } from 'node:http'
import { createServer as createNetServer, type Socket, type AddressInfo } from 'node:net'
import { createHmac, generateKeyPairSync, sign as cryptoSign, randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { securityHarness } from './security-helpers.ts'
import { checkDomain } from '../src/email/domain.ts'
import { applyPatch, DEFAULT_EMAIL_SETTINGS } from '../src/email/settings.ts'
import { snsStringToSign, mailgunSignature } from '../src/email/events.ts'
import '../src/cli/local-server.ts' // separe api without --url runs the routes in-process
import { apiCli } from '../sdk/cli/api.ts'
import { CLI_COMMANDS } from '../sdk/cli/commands.ts'
import { resetEmail } from '../src/email/templates.ts'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { TOOL_GROUPS } from '../src/mcp/policy.ts'
import { runDoctor } from '../src/setup/doctor.ts'
import { emailDeliveryStatus } from '../src/email/status.ts'
import { defaultMailer } from '../src/email/mailer.ts'
import { onlyModules, setInstanceModules } from '../src/modules.ts'
import './all-modules.ts' // optional modules are off by default; this file runs with every module on

// ------------------------------------------------------------------------------------------------ provider mock
interface Seen { path: string; headers: IncomingMessage['headers']; body: string }
const seen: Seen[] = []
/** Responses to give next (FIFO); default 200 with a provider-shaped body. */
const replies: { status: number; body?: unknown }[] = []
const mock = createHttpServer((req, res) => {
  let b = ''
  req.on('data', (c) => (b += c))
  req.on('end', () => {
    seen.push({ path: req.url!, headers: req.headers, body: b })
    const next = replies.shift()
    res.setHeader('content-type', 'application/json')
    if (next && next.status >= 300) { res.statusCode = next.status; res.end(JSON.stringify(next.body ?? { message: `mock ${next.status}` })); return }
    const p = req.url!
    if (p.startsWith('/v3/mail/send')) { res.statusCode = 202; res.setHeader('x-message-id', `sg-${seen.length}`); res.end(''); return }
    res.end(JSON.stringify(p === '/emails' ? { id: `re-${seen.length}` } : p === '/email' ? { MessageID: `pm-${seen.length}`, ErrorCode: 0 } : p.startsWith('/v2/email') ? { MessageId: `ses-${seen.length}` }
      : p.startsWith('/v3/smtp') ? { messageId: `<bv-${seen.length}@relay>` } : { id: `<mg-${seen.length}@mg.acme.test>`, message: 'Queued' }))
  })
})
await new Promise<void>((r) => mock.listen(0, '127.0.0.1', () => r()))
const MOCK = `http://127.0.0.1:${(mock.address() as AddressInfo).port}`
process.env.SEPARE_TEST_EMAIL_API_URL = MOCK // every API provider talks to the mock

// ------------------------------------------------------------------------------------------------ tiny SMTP server
const smtpLog: { lines: string[]; messages: { from: string; to: string[]; data: string }[]; rcptReply: string } = { lines: [], messages: [], rcptReply: '250 2.1.5 Ok' }
const smtp = createNetServer((sock: Socket) => {
  let buf = '', data = false, from = '', to: string[] = [], body: string[] = []
  const send = (s: string) => sock.write(s + '\r\n')
  send('220 fake ESMTP')
  sock.on('data', (chunk) => {
    buf += chunk.toString('utf8')
    let i: number
    while ((i = buf.indexOf('\r\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 2)
      if (data) { if (line === '.') { data = false; smtpLog.messages.push({ from, to, data: body.join('\r\n') }); body = []; send('250 2.0.0 queued as SMTP1') } else body.push(line); continue }
      smtpLog.lines.push(line)
      const verb = line.split(' ')[0].toUpperCase()
      if (verb === 'EHLO') sock.write('250-fake\r\n250 AUTH PLAIN\r\n')
      else if (verb === 'AUTH') send(Buffer.from(line.split(' ')[2] ?? '', 'base64').toString().split('\0')[2] === 'smtp-pass-123' ? '235 ok' : '535 5.7.8 bad credentials')
      else if (verb === 'MAIL') { from = /<(.*)>/.exec(line)![1]; to = []; send('250 ok') }
      else if (verb === 'RCPT') { to.push(/<(.*)>/.exec(line)![1]); send(smtpLog.rcptReply) }
      else if (verb === 'DATA') { data = true; send('354 go') }
      else if (verb === 'QUIT') { send('221 bye'); sock.end() }
      else send('502 no')
    }
  })
  sock.on('error', () => {})
})
await new Promise<void>((r) => smtp.listen(0, '127.0.0.1', () => r()))
const SMTP_PORT = (smtp.address() as AddressInfo).port

// ------------------------------------------------------------------------------------------------ instance
const h = await securityHarness({ publicUrl: 'http://localhost:4498' })
const { call, pid, app } = h
const svc = app.email
test.after(() => { mock.close(); smtp.close(); h.cleanup() })
const E = `/v1/projects/${pid}/email`
const put = (body: unknown) => call('PATCH', E, { body })
const reset = async () => { await put({ provider: 'inherit', from: null, sandbox: { enabled: false, to: [] }, debug: { minutes: 0 }, log: { storeBodies: false, maskRecipients: false } }) }

await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { types: [
  { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] },
  { name: 'lead', type: 'document', visibility: 'private', fields: [{ name: 'email', type: 'email' }], form: { enabled: true } },
] } })

/** TES-647: a script's call of the management API with fetch (what separe/manage did): the JSON, or a thrown error with status and code. */
const fetchApi = (h: { http: { request: (url: string, init?: RequestInit) => Response | Promise<Response> } }, pid: string, token: string) => async (method: string, path: string, body?: unknown) => {
  const res = await h.http.request(`http://cms.test/v1/projects/${pid}${path}`, { method, headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined })
  const json = await res.json().catch(() => null) as any
  if (!res.ok) throw Object.assign(new Error(json?.error?.message ?? `HTTP ${res.status}`), { status: res.status, code: json?.error?.code, details: json?.error?.details })
  return json
}

test('dev inbox: the default on a loopback instance; project mail is captured with its body, account mail is logged on the instance', async () => {
  assert.equal(app.identity.mailer.transport.name, 'capture')
  const s = await call('GET', E)
  assert.equal(s.status, 200, s.text)
  assert.equal(s.json.settings.provider, 'inherit')
  assert.deepEqual(s.json.effective, { provider: 'capture', from: 'Separe <no-reply@localhost>', replyTo: null, delivers: false, inherited: true, level: 'server' })
  assert.equal(s.json.ready, true)
  const r = await svc.send({ projectId: pid, source: 'plugin', message: { to: 'reader@x.test', subject: 'Hello', text: 'Hi there', html: '<p>Hi there</p>' } })
  assert.equal(r.status, 'captured')
  const list = await call('GET', `${E}/messages`)
  assert.equal(list.json.messages[0].id, r.id)
  assert.equal(list.json.messages[0].hasBody, true)
  assert.ok(list.json.counts.captured >= 1)
  const one = await call('GET', `${E}/messages/${r.id}`)
  assert.equal(one.json.body.html, '<p>Hi there</p>')
  // Account mail goes to the instance log (bodies only because this is the dev inbox) and never to the project log.
  const sent = await app.identity.mailer.send(resetEmail({ to: 'owner@sec.test', url: 'http://localhost:4498/admin/reset#ticket=abc', expiresInMs: 3600e3 }))
  assert.equal(sent.ok, true)
  const inst = await call('GET', '/v1/instance/email/messages')
  const row = inst.json.messages.find((m: any) => m.id === sent.messageId)
  assert.ok(row && row.source === 'account' && row.sensitive)
  assert.match((await call('GET', `/v1/instance/email/messages/${row.id}`)).json.body.text, /ticket=abc/)
  assert.ok(!(await call('GET', `${E}/messages`)).json.messages.some((m: any) => m.id === row.id))
  assert.equal((await call('GET', `${E}/messages/${row.id}`)).status, 404, 'instance rows are not reachable through a project')
})

test('settings: validation, write-only credentials, no secrets in the audit log, SEPARE_SECRET_KEY required', async () => {
  const key = 're_live_secret_value_0123456789'
  const r = await put({ provider: 'resend', from: 'Acme <hello@acme.test>', resend: { apiKey: key } })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.secrets['resend.apiKey'].set, true)
  assert.equal(r.json.secrets['resend.apiKey'].hint, 're_l…6789')
  assert.ok(!r.text.includes(key), 'never returned')
  assert.ok(!(await call('GET', E)).text.includes(key))
  const raw = JSON.stringify(app.admin.db.prepare('SELECT * FROM email_settings').all())
  assert.ok(!raw.includes(key) && raw.includes('enc:v1:'), 'encrypted at rest')
  const audit = JSON.stringify(app.admin.db.prepare("SELECT * FROM audit_log WHERE action LIKE 'email.%'").all())
  assert.match(audit, /email\.settings_updated/)
  assert.ok(!audit.includes(key), 'the audit log names credentials, never values')
  for (const [body, field] of [[{ provider: 'pigeon' }, 'provider'], [{ from: 'not an address' }, 'from'], [{ nope: 1 }, 'nope'], [{ smtp: { host: 'x', pass: 'env:DATABASE_PASSWORD' } }, 'secrets.smtp.pass'],
    [{ sandbox: { enabled: true, to: [] } }, 'sandbox.to'], [{ branding: { logoUrl: 'http://x.test/logo.png' } }, 'branding.logoUrl'], [{ debug: { minutes: 5000 } }, 'debug.minutes'], [{ smtp: { port: 0 } }, 'smtp.port']] as const) {
    const bad = await put(body)
    assert.equal(bad.status, 422, `${JSON.stringify(body)}: ${bad.text}`)
    assert.equal(bad.json.error.code, 'invalid_email_settings')
    assert.equal(bad.json.error.details.field, field)
    assert.ok(bad.json.error.hint)
  }
  const prev = process.env.SEPARE_SECRET_KEY
  delete process.env.SEPARE_SECRET_KEY
  try {
    const nokey = await put({ postmark: { serverToken: 'pm-token-123' } })
    assert.equal(nokey.status, 400)
    assert.equal(nokey.json.error.code, 'secret_key_missing')
    assert.doesNotMatch(nokey.json.error.hint, /env:/, 'email takes no environment references, so the hint does not offer one')
  } finally { process.env.SEPARE_SECRET_KEY = prev }
  const removed = await put({ secrets: { 'resend.apiKey': null } })
  assert.equal(removed.json.secrets['resend.apiKey'].set, false)
  assert.equal(removed.json.ready, false)
  assert.deepEqual(removed.json.missing, ['resend.apiKey'])
  await reset()
})

test('providers: each one gets the expected request; test emails return a redacted transcript and save nothing', async () => {
  const drafts: [string, Record<string, unknown>, (s: Seen) => void][] = [
    ['resend', { resend: { apiKey: 're_key_abcdefghijklmnop' } }, (s) => { assert.equal(s.path, '/emails'); assert.equal(s.headers.authorization, 'Bearer re_key_abcdefghijklmnop'); assert.ok(s.headers['idempotency-key']); assert.deepEqual(JSON.parse(s.body).to, ['qa@acme.test']) }],
    ['postmark', { postmark: { serverToken: 'pm_token_1234567890', stream: 'broadcast' } }, (s) => { assert.equal(s.path, '/email'); assert.equal(s.headers['x-postmark-server-token'], 'pm_token_1234567890'); assert.equal(JSON.parse(s.body).MessageStream, 'broadcast') }],
    ['ses', { ses: { region: 'eu-central-1', accessKeyId: 'AKIAEXAMPLE', secretAccessKey: 'ses-secret-1234567890' } }, (s) => { assert.equal(s.path, '/v2/email/outbound-emails'); assert.match(String(s.headers.authorization), /^AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE\/\d{8}\/eu-central-1\/ses\/aws4_request/); assert.deepEqual(JSON.parse(s.body).Destination.ToAddresses, ['qa@acme.test']) }],
    ['mailgun', { mailgun: { domain: 'mg.acme.test', region: 'eu', apiKey: 'mg-key-1234567890' } }, (s) => { assert.equal(s.path, '/v3/mg.acme.test/messages'); assert.equal(s.headers.authorization, `Basic ${Buffer.from('api:mg-key-1234567890').toString('base64')}`); assert.equal(new URLSearchParams(s.body).get('to'), 'qa@acme.test') }],
    ['sendgrid', { sendgrid: { apiKey: 'SG.key-1234567890' } }, (s) => { assert.equal(s.path, '/v3/mail/send'); assert.equal(s.headers.authorization, 'Bearer SG.key-1234567890'); assert.equal(JSON.parse(s.body).from.email, 'hello@acme.test') }],
    ['brevo', { brevo: { apiKey: 'xkeysib-1234567890' } }, (s) => { assert.equal(s.path, '/v3/smtp/email'); assert.equal(s.headers['api-key'], 'xkeysib-1234567890'); assert.equal(JSON.parse(s.body).sender.name, 'Acme') }],
  ]
  for (const [provider, creds, check] of drafts) {
    const before = seen.length
    const r = await call('POST', `${E}/test`, { body: { to: 'qa@acme.test', settings: { provider, from: 'Acme <hello@acme.test>', ...creds } } })
    assert.equal(r.status, 200, r.text)
    assert.equal(r.json.ok, true, `${provider}: ${JSON.stringify(r.json.error)}`)
    assert.equal(r.json.message.provider, provider)
    assert.ok(r.json.message.providerMessageId, `${provider} message id`)
    assert.equal(seen.length, before + 1)
    check(seen.at(-1)!)
    const transcript = r.json.transcript.join('\n')
    assert.match(transcript, /> POST /)
    for (const v of Object.values(creds).flatMap((x) => Object.values(x as object))) if (typeof v === 'string' && v.length > 12) assert.ok(!transcript.includes(v), `${provider}: credential not in the transcript`)
    assert.ok(!transcript.includes('Your email settings work'), 'the message text is not in the transcript')
  }
  assert.equal((await call('GET', E)).json.settings.provider, 'inherit', 'a test with unsaved settings saves nothing')
})

test('SMTP: auth over a loopback relay with a redacted transcript; 4xx is retried with backoff, 5xx fails at once', async () => {
  const s = await put({ provider: 'smtp', from: 'Acme <hello@acme.test>', smtp: { host: '127.0.0.1', port: SMTP_PORT, user: 'mailer', pass: 'smtp-pass-123', requireTls: false } })
  assert.equal(s.json.ready, true, s.text)
  const t = await call('POST', `${E}/test`, { body: { to: 'qa@acme.test' } })
  assert.equal(t.json.ok, true, JSON.stringify(t.json))
  const transcript = t.json.transcript.join('\n')
  assert.match(transcript, /C: AUTH PLAIN <redacted>/)
  assert.match(transcript, /C: <message, \d+ bytes>/)
  assert.match(transcript, /S: 250 2\.0\.0 queued as SMTP1/)
  assert.ok(!transcript.includes(Buffer.from('\0mailer\0smtp-pass-123').toString('base64')) && !transcript.includes('smtp-pass-123'))
  assert.equal(smtpLog.messages.at(-1)!.to[0], 'qa@acme.test')
  // 4xx: queued for a retry; the worker sends it once the backoff passed.
  smtpLog.rcptReply = '451 4.7.1 try later'
  const clock = Date.now()
  svc.now = () => clock
  try {
    const r = await svc.send({ projectId: pid, source: 'plugin', message: { to: 'later@x.test', subject: 'Later', text: 'x' } })
    assert.equal(r.status, 'queued')
    let row = svc.store.message(r.id)!
    assert.equal(row.attempts, 1)
    assert.equal(row.error?.permanent, false)
    assert.equal(Date.parse(row.nextAttemptAt!) - clock, 30_000)
    assert.equal(await svc.tick(), 0, 'not due yet')
    svc.now = () => clock + 31_000
    await svc.tick()
    row = svc.store.message(r.id)!
    assert.equal(row.attempts, 2)
    assert.equal(row.status, 'queued')
    smtpLog.rcptReply = '250 2.1.5 Ok'
    svc.now = () => clock + 31_000 + 121_000
    await svc.tick()
    row = svc.store.message(r.id)!
    assert.equal(row.status, 'sent')
    assert.equal(row.attempts, 3)
    assert.equal(row.body, null, 'bodies are dropped once sent (log.storeBodies is off)')
    // 5xx: permanent.
    smtpLog.rcptReply = '550 5.1.1 no such user'
    const bad = await svc.send({ projectId: pid, source: 'plugin', message: { to: 'nobody@x.test', subject: 'Nope', text: 'x' } })
    assert.equal(bad.status, 'failed')
    assert.equal(bad.error?.code, 'email_rejected')
    assert.ok(bad.error?.hint)
  } finally { smtpLog.rcptReply = '250 2.1.5 Ok'; svc.now = () => Date.now() }
  // Wrong password: permanent, with a hint.
  await put({ smtp: { pass: 'wrong' } })
  const wrong = await svc.send({ projectId: pid, source: 'plugin', message: { to: 'x@x.test', subject: 'Auth', text: 'x' } })
  assert.equal(wrong.status, 'failed')
  assert.equal(wrong.error?.code, 'email_auth_failed')
  await reset()
})

test('TES-298: delivery status from the project settings and the email log: checklist, analytics, settings view, doctor (server and CLI)', async () => {
  await reset()
  // Earlier tests move the service clock forward; start from an empty log so their rows do not count as "last".
  app.admin.db.prepare('DELETE FROM email_messages WHERE project_id = ?').run(pid)
  const item = async () => (await call('GET', `/v1/projects/${pid}/onboarding`)).json.items.find((i: { id: string }) => i.id === 'email')
  const doctor = async () => (await runDoctor({ app, offline: true, only: ['project_email'] })).checks[0]
  const cliDoctor = async () => (await runDoctor({ offline: true, only: ['project_email'], env: { ...process.env, SEPARE_DATA_DIR: app.config.dataDir, SEPARE_PUBLIC_URL: 'http://localhost:4498' } })).checks[0]
  // Inherits the instance's dev inbox: accurate wording (not "kept in memory"), links to the project's email settings.
  let it = await item()
  assert.equal(it.done, false)
  assert.equal(it.href, 'settings/email/delivery')
  assert.equal(it.email.mode, 'dev_inbox')
  assert.match(it.detail, /^Emails go to the dev inbox \(the Email log\); nobody receives them \(server default\)$/)
  assert.equal((await call('GET', E)).json.status.mode, 'dev_inbox')
  assert.equal((await doctor()).status, 'ok', 'local instance: the dev inbox is fine')
  // A provider without its credential: not configured, with the missing field.
  await put({ provider: 'postmark', from: 'Acme <hello@acme.test>' })
  it = await item()
  assert.deepEqual([it.done, it.email.mode, it.email.missing], [false, 'not_configured', ['postmark.serverToken']])
  assert.match(it.detail, /The Postmark settings are incomplete: postmark\.serverToken missing/)
  const d1 = await doctor()
  assert.equal(d1.status, 'warn')
  assert.match(d1.message, /1 of \d+ projects? cannot send email\. .*Postmark settings are incomplete/)
  // Configured, nothing sent yet: done. Analytics alerts describe the project's email, not the instance transport.
  await put({ provider: 'resend', from: 'Acme <hello@acme.test>', resend: { apiKey: 're_key_abcdefghijklmnop' } })
  it = await item()
  assert.deepEqual([it.done, it.email.mode], [true, 'delivers'])
  assert.match(it.detail, /^Sending through Resend from Acme <hello@acme\.test>; nothing sent yet; invitations and password resets use the server transport \(the dev inbox\)$/)
  let an = (await call('GET', `/v1/projects/${pid}/analytics/settings`)).json
  assert.deepEqual([an.instance.emailDelivers, an.emailStatus.mode], [true, 'delivers'])
  // The last email failed: the checklist reopens with the provider's error; analytics, the settings view and doctor agree.
  replies.push({ status: 422, body: { message: 'Invalid `from` field' } })
  const f = await svc.send({ projectId: pid, source: 'automation', message: { to: 'b@x.test', subject: 'Fail', text: 'x' } })
  assert.equal(f.status, 'failed')
  it = await item()
  assert.deepEqual([it.done, it.email.mode, it.email.last.id, it.email.failed24h], [false, 'failing', f.id, 1])
  assert.match(it.detail, /^Sending through Resend, but the last email failed: .*Invalid `from` field/)
  an = (await call('GET', `/v1/projects/${pid}/analytics/settings`)).json
  assert.deepEqual([an.instance.emailDelivers, an.emailStatus.mode], [false, 'failing'])
  const view = (await call('GET', E)).json
  assert.deepEqual([view.ready, view.status.mode], [true, 'failing'])
  for (const d of [await doctor(), await cliDoctor()]) {
    assert.equal(d.status, 'warn', JSON.stringify(d))
    assert.match(d.message, /cannot send email\. .*the last email failed: .*Invalid `from` field/)
    assert.equal((d.details as { projects: { id: string; mode: string }[] }).projects.find((x) => x.id === pid)!.mode, 'failing')
  }
  // Suppressed messages and account mail do not count; the next accepted email clears the failure.
  const ok = await svc.send({ projectId: pid, source: 'plugin', message: { to: 'c@x.test', subject: 'Fine', text: 'x' } })
  assert.equal(ok.status, 'sent')
  it = await item()
  assert.deepEqual([it.done, it.email.mode, it.email.last.status], [true, 'delivers', 'sent'])
  assert.match(it.detail, /the last email was accepted/)
  assert.equal((await cliDoctor()).status, 'ok')
  // Sandbox: real delivery, but only to the sandbox addresses: not done.
  await put({ sandbox: { enabled: true, to: ['qa@acme.test'] } })
  it = await item()
  assert.deepEqual([it.done, it.email.mode, it.email.sandbox], [false, 'sandbox', ['qa@acme.test']])
  assert.match(it.detail, /in sandbox mode: every email goes to qa@acme\.test/)
  // Saving the settings again forgets an older failure (the fix is not judged by the error it fixed).
  await put({ sandbox: { enabled: false, to: [] } })
  replies.push({ status: 422, body: { message: 'Bad' } })
  await svc.send({ projectId: pid, source: 'automation', message: { to: 'd@x.test', subject: 'Fail', text: 'x' } })
  assert.equal((await item()).email.mode, 'failing')
  await new Promise((r) => setTimeout(r, 5))
  await put({ from: 'Acme <news@acme.test>' })
  assert.equal((await item()).email.mode, 'delivers')
  await reset()
})

test('TES-298: emailDeliveryStatus covers every mode', () => {
  const inst = { transport: 'log', from: 'T <t@x.test>' }
  const st = (settings: unknown, extra: Partial<Parameters<typeof emailDeliveryStatus>[0]> = {}) => emailDeliveryStatus({ settings, secretKeys: [], instance: inst, last: null, ...extra })
  assert.equal(st(null).mode, 'log')
  assert.match(st(null).message, /server log; nobody receives them \(server default\)/)
  assert.equal(st(null, { instance: { transport: 'memory', from: 'x' } }).mode, 'memory')
  assert.equal(st({ provider: 'capture' }).mode, 'dev_inbox')
  assert.deepEqual(st({ provider: 'smtp' }).missing, ['smtp.host'])
  assert.equal(st({ provider: 'smtp', smtp: { host: 'mail.x.test' } }).mode, 'delivers')
  assert.equal(st({ provider: 'smtp', smtp: { host: 'mail.x.test' } }, { problem: { message: 'The SMTP host is a private address', hint: 'h' } }).mode, 'not_configured')
  const smtpOk = { provider: 'smtp', smtp: { host: 'mail.x.test' } }
  const last = (status: string, error: unknown = null) => ({ id: 'm1', status, source: 'form', provider: 'smtp', at: '2026-01-02T00:00:00.000Z', error: error as never })
  assert.equal(st(smtpOk, { last: last('queued', { message: 'timeout' }) }).mode, 'failing')
  assert.match(st(smtpOk, { last: last('queued', { message: 'timeout' }) }).message, /is being retried: timeout/)
  assert.equal(st(smtpOk, { last: last('failed', { message: 'x' }), settingsUpdatedAt: '2026-01-03T00:00:00.000Z' }).mode, 'delivers', 'a failure older than the settings does not count')
  assert.match(st(smtpOk, { last: last('delivered') }).message, /the last email was delivered/)
  assert.match(st(smtpOk, { last: last('bounced') }).message, /bounced/)
})

test('outbox: idempotency keys, 503 then success through the worker, 422 fails and the same key queues it again', async () => {
  await put({ provider: 'resend', from: 'Acme <hello@acme.test>', resend: { apiKey: 're_key_abcdefghijklmnop' } })
  const clock = Date.now()
  svc.now = () => clock
  try {
    replies.push({ status: 503 })
    const before = seen.length
    const a = await svc.send({ projectId: pid, source: 'automation', idempotencyKey: 'run1:step1:a@x.test', message: { to: 'a@x.test', subject: 'Once', text: 'x' } })
    assert.equal(a.status, 'queued')
    const again = await svc.send({ projectId: pid, source: 'automation', idempotencyKey: 'run1:step1:a@x.test', message: { to: 'a@x.test', subject: 'Once', text: 'x' } })
    assert.equal(again.duplicate, true)
    assert.equal(again.id, a.id)
    assert.equal(seen.length, before + 1, 'no second request')
    svc.now = () => clock + 30_001
    assert.equal(await svc.tick(), 1)
    assert.equal(svc.store.message(a.id)!.status, 'sent')
    assert.equal(seen.at(-1)!.headers['idempotency-key'], `${pid}:run1:step1:a@x.test`, 'the key reaches the provider')
    assert.equal((await svc.send({ projectId: pid, source: 'automation', idempotencyKey: 'run1:step1:a@x.test', message: { to: 'a@x.test', subject: 'Once', text: 'x' } })).duplicate, true)
    assert.equal(seen.length, before + 2)
    replies.push({ status: 422, body: { message: 'Invalid `from` field' } })
    const f = await svc.send({ projectId: pid, source: 'automation', idempotencyKey: 'k-fail', message: { to: 'b@x.test', subject: 'Fail', text: 'x' } })
    assert.equal(f.status, 'failed')
    assert.match(f.error!.message, /422: Invalid `from` field/)
    const retried = await svc.send({ projectId: pid, source: 'automation', idempotencyKey: 'k-fail', message: { to: 'b@x.test', subject: 'Fail', text: 'x' } })
    assert.equal(retried.id, f.id)
    assert.equal(retried.status, 'sent', 'a failed message with the same key is sent again')
  } finally { svc.now = () => Date.now() }
  await reset()
})

test('reserved addresses (example.com, .test, .invalid) are not handed to a real provider; a sender in such a domain is a test setup', async () => {
  // A demo seeded on a real server mails its demo people: the provider refused each one and the project read "Emails are failing".
  await put({ provider: 'resend', from: 'Acme <hello@acme-real.com>', resend: { apiKey: 're_key_abcdefghijklmnop' }, sandbox: { enabled: false, to: [] } })
  const before = seen.length
  const r = await svc.send({ projectId: pid, source: 'notification', message: { to: 'mira@example.com', subject: 'Reserved', text: 'x' } })
  assert.equal(r.status, 'suppressed')
  assert.equal(r.error?.code, 'email_reserved_address')
  assert.equal(seen.length, before, 'nothing reached the provider')
  for (const a of ['a@sub.example.org', 'a@shop.test', 'a@x.invalid', 'a@localhost']) assert.equal((await svc.send({ projectId: pid, source: 'plugin', message: { to: a, subject: 'R', text: 'x' } })).status, 'suppressed', a)
  const mixed = await svc.send({ projectId: pid, source: 'plugin', message: { to: ['leo@example.com', 'real@acme-real.com'], subject: 'Mixed reserved', text: 'x' } })
  assert.equal(mixed.status, 'sent')
  assert.deepEqual(mixed.to, ['real@acme-real.com'])
  assert.equal((await call('GET', `${E}/messages?status=failed`)).json.messages.filter((m: any) => /reserved/i.test(m.subject)).length, 0, 'not counted as failed')
  // With the sandbox on, the message goes to the test address instead.
  await put({ sandbox: { enabled: true, to: ['qa@acme-real.com'] } })
  assert.deepEqual((await svc.send({ projectId: pid, source: 'plugin', message: { to: 'mira@example.com', subject: 'SB', text: 'x' } })).to, ['qa@acme-real.com'])
  await put({ sandbox: { enabled: false, to: [] }, from: 'Acme <hello@acme.test>' })
  assert.equal((await svc.send({ projectId: pid, source: 'plugin', message: { to: 'mira@example.com', subject: 'Test setup', text: 'x' } })).status, 'sent', 'a reserved sender sends as before')
  // The demo seed is quiet: while it runs, a real provider gets nothing, whoever the recipient is.
  await put({ from: 'Acme <hello@acme-real.com>' })
  svc.quiet = true
  try {
    const n = seen.length
    const q = await svc.send({ projectId: pid, source: 'notification', message: { to: 'owner@acme-real.com', subject: 'From the seed', text: 'x' } })
    assert.equal(q.status, 'suppressed')
    assert.equal(q.error?.code, 'email_demo_seed')
    assert.equal(seen.length, n)
  } finally { svc.quiet = false }
  await put({ from: 'Acme <hello@acme.test>' })
})

test('suppressions and sandbox', async () => {
  await put({ provider: 'resend', from: 'Acme <hello@acme.test>', resend: { apiKey: 're_key_abcdefghijklmnop' } })
  const add = await call('POST', `${E}/suppressions`, { body: { address: 'Blocked@X.test', detail: 'asked us' } })
  assert.equal(add.status, 201, add.text)
  assert.equal((await call('POST', `${E}/suppressions`, { body: { address: 'blocked@x.test' } })).status, 200, 'idempotent')
  assert.equal((await call('POST', `${E}/suppressions`, { body: { address: 'nope' } })).json.error.code, 'invalid_email')
  const before = seen.length
  const r = await svc.send({ projectId: pid, source: 'plugin', message: { to: 'blocked@x.test', subject: 'S', text: 'x' } })
  assert.equal(r.status, 'suppressed')
  assert.equal(seen.length, before, 'nothing sent')
  const mixed = await svc.send({ projectId: pid, source: 'plugin', message: { to: ['blocked@x.test', 'ok@x.test'], subject: 'M', text: 'x' } })
  assert.equal(mixed.status, 'sent')
  assert.deepEqual(mixed.to, ['ok@x.test'])
  assert.ok((await call('GET', `${E}/messages?status=suppressed`)).json.messages.some((m: any) => m.subject === 'M'))
  assert.ok((await call('GET', `${E}/suppressions`)).json.suppressions.some((s: any) => s.address === 'blocked@x.test' && s.reason === 'manual'))
  assert.equal((await call('DELETE', `${E}/suppressions/blocked%40x.test`)).status, 200)
  assert.equal((await call('DELETE', `${E}/suppressions/blocked%40x.test`)).status, 404)
  // Sandbox: everything goes to the test address; the log keeps the intended recipient.
  await put({ sandbox: { enabled: true, to: ['qa@acme.test'] }, log: { storeBodies: true } })
  const sb = await svc.send({ projectId: pid, source: 'plugin', message: { to: 'customer@x.test', subject: 'Order', text: 'Thanks', html: '<html><body><p>Thanks</p></body></html>' } })
  assert.deepEqual(sb.to, ['qa@acme.test'])
  const row = svc.store.message(sb.id)!
  assert.deepEqual(row.originalTo, ['customer@x.test'])
  assert.equal(row.subject, '[Sandbox] Order')
  const req = JSON.parse(seen.at(-1)!.body)
  assert.deepEqual(req.to, ['qa@acme.test'])
  assert.equal(req.headers['X-Separe-Original-To'], 'customer@x.test')
  assert.match(req.html, /data-separe-sandbox>Sandbox: this email was meant for customer@x\.test/)
  assert.match(req.text, /^\[Sandbox\] This email was meant for: customer@x\.test/)
  // Resend goes to the original recipients again (and the sandbox, still on, redirects it once, not twice).
  const again = await call('POST', `${E}/messages/${sb.id}/resend`)
  assert.equal(again.status, 200, again.text)
  const rr = svc.store.message(again.json.message.id)!
  assert.deepEqual(rr.originalTo, ['customer@x.test'])
  assert.equal(rr.subject, '[Sandbox] Order')
  assert.equal((rr.body!.text.match(/\[Sandbox\]/g) ?? []).length, 1)
  assert.equal(rr.source, 'resend')
  await reset()
})

// ------------------------------------------------------------------------------------------------ delivery events
const ev = (provider: string, body: string, headers: Record<string, string> = {}, query = '') =>
  call('POST', `/p/${pid}/v1/email/events/${provider}${query}`, { anonymous: true, raw: body, headers: { 'content-type': 'application/json', ...headers } })

test('events: Resend (Svix) valid, invalid, replayed and stale; a bounce suppresses the address', async () => {
  const secretBytes = randomBytes(24)
  await put({ provider: 'resend', from: 'Acme <hello@acme.test>', resend: { apiKey: 're_key_abcdefghijklmnop', webhookSecret: `whsec_${secretBytes.toString('base64')}` } })
  const m = await svc.send({ projectId: pid, source: 'plugin', message: { to: 'reader@x.test', subject: 'Tracked', text: 'x' } })
  const svix = (id: string, body: string, ts = Math.floor(Date.now() / 1000)) => ({ 'svix-id': id, 'svix-timestamp': String(ts), 'svix-signature': `v1,${createHmac('sha256', secretBytes).update(`${id}.${ts}.${body}`).digest('base64')}` })
  const delivered = JSON.stringify({ type: 'email.delivered', created_at: new Date().toISOString(), data: { email_id: m.providerMessageId, to: ['reader@x.test'] } })
  const ok = await ev('resend', delivered, svix('msg_1', delivered))
  assert.equal(ok.status, 200, ok.text)
  assert.equal(ok.json.applied, 1)
  assert.equal(svc.store.message(m.id)!.status, 'delivered')
  assert.equal((await ev('resend', delivered, svix('msg_1', delivered))).json.duplicates, 1, 'a replay changes nothing')
  const bad = await ev('resend', delivered, { ...svix('msg_2', delivered), 'svix-signature': 'v1,AAAA' })
  assert.equal(bad.status, 401)
  assert.equal(bad.json.error.code, 'invalid_event_signature')
  assert.equal((await ev('resend', delivered, svix('msg_3', delivered, Math.floor(Date.now() / 1000) - 3600))).status, 401, 'stale timestamp')
  assert.equal((await ev('resend', delivered, svix('msg_4', delivered.replace('delivered', 'bounced')))).status, 401, 'body changed after signing')
  const bounced = JSON.stringify({ type: 'email.bounced', created_at: new Date().toISOString(), data: { email_id: m.providerMessageId, to: ['reader@x.test'], bounce: { type: 'Permanent', message: 'mailbox does not exist' } } })
  await ev('resend', bounced, svix('msg_5', bounced))
  assert.equal(svc.store.message(m.id)!.status, 'bounced')
  const sup = (await call('GET', `${E}/suppressions`)).json.suppressions.find((s: any) => s.address === 'reader@x.test')
  assert.equal(sup.reason, 'bounce')
  assert.equal(sup.messageId, m.id)
  const detail = await call('GET', `${E}/messages/${m.id}`)
  assert.deepEqual(detail.json.events.map((e: any) => e.type), ['delivered', 'bounced'])
  assert.equal((await ev('pigeon', '{}')).status, 404)
  assert.equal((await call('POST', `/p/nope/v1/email/events/resend`, { anonymous: true, raw: delivered, headers: svix('msg_6', delivered) })).status, 404, 'unknown project: the answer of a project the caller cannot see (TES-915)')
  // A malformed secret decodes to an empty key: an event signed with the empty key must not pass.
  const junk = await put({ provider: 'resend', from: 'Acme <hello@acme.test>', resend: { apiKey: 're_key_abcdefghijklmnop', webhookSecret: 'whsec_!!!' } })
  assert.equal(junk.status, 200, junk.text)
  const ts = Math.floor(Date.now() / 1000)
  const forged = { 'svix-id': 'msg_7', 'svix-timestamp': String(ts), 'svix-signature': `v1,${createHmac('sha256', Buffer.alloc(0)).update(`msg_7.${ts}.${delivered}`).digest('base64')}` }
  assert.equal((await ev('resend', delivered, forged)).status, 401, 'an empty key signs nothing')
  await call('DELETE', `${E}/suppressions/reader%40x.test`)
  await reset()
})

test('events: Mailgun HMAC, SendGrid ECDSA, Postmark and Brevo tokens, SES through signed SNS messages', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  await put({ mailgun: { webhookSigningKey: 'mg-signing-key-123' }, sendgrid: { webhookPublicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64') } })
  const tok = await call('POST', `${E}/events-token`)
  assert.equal(tok.status, 200)
  const token = tok.json.token as string
  assert.match(tok.json.urls.postmark, new RegExp(`/p/${pid}/v1/email/events/postmark\\?token=`))
  assert.equal((await call('GET', E)).json.events.tokenSet, true)
  assert.ok(!(await call('GET', E)).text.includes(token), 'the token is shown once')
  const m = svc.store.message((await svc.send({ projectId: pid, source: 'plugin', message: { to: 'p@x.test', subject: 'E', text: 'x' } })).id)!
  const pmid = 'provider-msg-1'
  svc.store.updateMessage(m.id, { providerMessageId: pmid, status: 'sent' })

  // Mailgun
  const mg = (t: string, tsOff = 0, sigKey = 'mg-signing-key-123') => {
    const ts = String(Math.floor(Date.now() / 1000) + tsOff)
    return JSON.stringify({ signature: { timestamp: ts, token: t, signature: mailgunSignature(sigKey, ts, t) }, 'event-data': { event: 'delivered', recipient: 'p@x.test', timestamp: Number(ts), message: { headers: { 'message-id': pmid } } } })
  }
  assert.equal((await ev('mailgun', mg('tok-1'))).json.applied, 1)
  assert.equal((await ev('mailgun', mg('tok-1'))).json.duplicates, 1)
  assert.equal((await ev('mailgun', mg('tok-2', 0, 'wrong-key'))).status, 401)
  assert.equal((await ev('mailgun', mg('tok-3', -900))).status, 401)
  assert.equal(svc.store.message(m.id)!.status, 'delivered')

  // SendGrid
  const sgBody = JSON.stringify([{ email: 'p@x.test', event: 'spamreport', sg_message_id: `${pmid}.filter-1`, sg_event_id: 'sg-ev-1', timestamp: Math.floor(Date.now() / 1000) }])
  const ts = String(Math.floor(Date.now() / 1000))
  const sig = cryptoSign('sha256', Buffer.from(ts + sgBody), privateKey).toString('base64')
  assert.equal((await ev('sendgrid', sgBody, { 'x-twilio-email-event-webhook-signature': sig, 'x-twilio-email-event-webhook-timestamp': ts })).json.applied, 1)
  assert.equal((await ev('sendgrid', sgBody.replace('spamreport', 'delivered'), { 'x-twilio-email-event-webhook-signature': sig, 'x-twilio-email-event-webhook-timestamp': ts })).status, 401)
  assert.equal(svc.store.message(m.id)!.status, 'complained')
  assert.equal((await call('GET', `${E}/suppressions`)).json.suppressions.find((s: any) => s.address === 'p@x.test')?.reason, 'complaint')

  // Postmark and Brevo: the events token (basic auth password or ?token=)
  const pm = JSON.stringify({ RecordType: 'Delivery', MessageID: 'pm-x', Recipient: 'q@x.test', DeliveredAt: new Date().toISOString() })
  assert.equal((await ev('postmark', pm, {}, `?token=${token}`)).status, 200)
  assert.equal((await ev('postmark', pm, { authorization: `Basic ${Buffer.from(`events:${token}`).toString('base64')}` })).json.duplicates, 1)
  assert.equal((await ev('postmark', pm, {}, '?token=wrong')).status, 401)
  assert.equal((await ev('postmark', pm)).status, 401)
  assert.equal((await ev('brevo', JSON.stringify({ event: 'hard_bounce', email: 'gone@x.test', 'message-id': '<bv-1@relay>', ts_event: 1 }), {}, `?token=${token}`)).status, 200)
  assert.equal((await call('GET', `${E}/suppressions`)).json.suppressions.find((s: any) => s.address === 'gone@x.test')?.reason, 'bounce')

  // SES through SNS: the signature is checked with the certificate from sns.<region>.amazonaws.com.
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const pem = rsa.publicKey.export({ type: 'spki', format: 'pem' }).toString()
  const fetched: string[] = []
  const fetchText = async (u: string) => { fetched.push(u); return pem }
  const sns = (o: Record<string, unknown>) => {
    const msg: Record<string, unknown> = { Timestamp: new Date().toISOString(), TopicArn: 'arn:aws:sns:eu-central-1:1:ses', SignatureVersion: '2', SigningCertURL: 'https://sns.eu-central-1.amazonaws.com/SimpleNotificationService-x.pem', ...o }
    msg.Signature = cryptoSign('sha256', Buffer.from(snsStringToSign(msg)), rsa.privateKey).toString('base64')
    return msg
  }
  const req = (body: unknown, q = `?token=${token}`) => ({ header: (_n: string) => undefined, rawBody: JSON.stringify(body), query: Object.fromEntries(new URLSearchParams(q.slice(1))) })
  const confirm = sns({ Type: 'SubscriptionConfirmation', MessageId: 'sns-0', Token: 't', Message: 'confirm', SubscribeURL: 'https://sns.eu-central-1.amazonaws.com/?Action=ConfirmSubscription&Token=t' })
  assert.equal((await svc.ingest(pid, 'ses', req(confirm), fetchText)).confirmed, true)
  assert.ok(fetched.some((u) => u.includes('ConfirmSubscription')))
  const sesMsg = await svc.send({ projectId: pid, source: 'plugin', message: { to: 's@x.test', subject: 'SES', text: 'x' } })
  svc.store.updateMessage(sesMsg.id, { providerMessageId: 'ses-mail-1', status: 'sent' })
  const note = sns({ Type: 'Notification', MessageId: 'sns-1', Message: JSON.stringify({ eventType: 'Bounce', mail: { messageId: 'ses-mail-1', destination: ['s@x.test'] }, bounce: { bounceType: 'Permanent', bounceSubType: 'General', bouncedRecipients: [{ emailAddress: 's@x.test' }] } }) })
  assert.equal((await svc.ingest(pid, 'ses', req(note), fetchText)).applied, 1)
  assert.equal(svc.store.message(sesMsg.id)!.status, 'bounced')
  await assert.rejects(svc.ingest(pid, 'ses', req({ ...note, Message: '{}' }), fetchText), (e: any) => e.code === 'invalid_event_signature', 'tampered')
  await assert.rejects(svc.ingest(pid, 'ses', req(sns({ Type: 'Notification', MessageId: 'sns-2', Message: '{}', SigningCertURL: 'https://evil.example/cert.pem' })), fetchText), (e: any) => e.code === 'invalid_event_signature', 'cert host pinned')
  await assert.rejects(svc.ingest(pid, 'ses', req(note, '?token=wrong'), fetchText), (e: any) => e.code === 'invalid_event_signature', 'token required')
  // TES-303: with ses.topicArn set, a validly signed message from another topic is refused.
  assert.equal((await put({ ses: { topicArn: 'not-an-arn' } })).status, 422)
  assert.equal((await put({ ses: { topicArn: 'arn:aws:sns:eu-central-1:123456789012:other' } })).status, 200)
  await assert.rejects(svc.ingest(pid, 'ses', req(sns({ Type: 'Notification', MessageId: 'sns-3', Message: '{}' })), fetchText), (e: any) => e.code === 'invalid_event_signature', 'topic pinned')
  assert.equal((await put({ ses: { topicArn: null } })).status, 200)
  for (const a of ['p@x.test', 'gone@x.test', 's@x.test']) await call('DELETE', `${E}/suppressions/${encodeURIComponent(a)}`)
  await reset()
})

// ------------------------------------------------------------------------------------------------ permissions
test('permissions: viewer, editor, anonymous, tokens without email:*, another project; form-mail bodies need the submission grant', async () => {
  const viewer = await h.member('viewer@mail.test', 'viewer')
  const editor = await h.member('editor@mail.test', 'editor')
  const as = (m: { cookie: string; csrf: string }) => ({ cookie: m.cookie, csrf: m.csrf })
  for (const m of [viewer, editor]) {
    assert.equal((await call('GET', E, as(m))).status, 403)
    assert.equal((await call('GET', `${E}/messages`, as(m))).status, 403)
    assert.equal((await call('POST', `${E}/test`, { ...as(m), body: { to: 'x@x.test' } })).status, 403)
    assert.equal((await call('GET', '/v1/instance/email/messages', as(m))).status, 403, 'instance log: instance admins only')
  }
  assert.equal((await call('GET', E, { anonymous: true })).status, 401)
  const content = await h.token(['content:read', 'content:write'])
  assert.equal((await call('GET', `${E}/messages`, { token: content })).status, 403)
  const reader = await h.token(['email:read'])
  assert.equal((await call('GET', E, { token: reader })).status, 200)
  assert.equal((await call('PATCH', E, { token: reader, body: { provider: 'log' } })).status, 403)
  assert.equal((await call('POST', `${E}/test`, { token: reader, body: { to: 'x@x.test' } })).status, 403)
  assert.equal((await call('POST', `${E}/suppressions`, { token: reader, body: { address: 'x@x.test' } })).status, 403)
  const other = (await call('POST', '/v1/projects', { body: { name: 'Other mail' } })).json.project
  const otherTok = await h.token(['email:read', 'email:manage'], {}, other.id)
  assert.equal((await call('GET', E, { token: otherTok })).status, 404, 'a token of another project (TES-743: as for an unknown project)')
  const otherMsg = await svc.send({ projectId: other.id, source: 'test', message: { to: 'o@x.test', subject: 'Other', text: 'x' } })
  assert.equal((await call('GET', `${E}/messages/${otherMsg.id}`)).status, 404, 'rows of another project are not reachable through this one')

  // Form notifications contain the submission: the body needs read access to the private type.
  const form = await svc.send({ projectId: pid, source: 'form', ref: { dataset: 'production', type: 'lead', documentId: 'lead-1' }, message: { to: 'sales@x.test', subject: 'New lead', text: 'Name: Jane, phone 123' } })
  const hidden = await call('GET', `${E}/messages/${form.id}`, { token: reader })
  assert.equal(hidden.status, 200)
  assert.equal(hidden.json.body, null)
  assert.match(hidden.json.bodyHidden, /lead/)
  assert.ok(!hidden.text.includes('Jane'))
  // TES-450: … and its recipients are masked, in the detail and in the list; finding it by address needs admin.
  assert.deepEqual(hidden.json.message.to, ['s***@x.test'])
  assert.equal(hidden.json.message.recipientsHidden, true)
  const listed = (await call('GET', `${E}/messages?source=form`, { token: reader })).json.messages.find((m: any) => m.id === form.id)
  assert.deepEqual(listed.to, ['s***@x.test'])
  assert.equal((await call('GET', `${E}/messages?to=sales@x.test`, { token: reader })).status, 403)
  assert.equal((await call('GET', `${E}/messages?q=${encodeURIComponent('sales@x')}`, { token: reader })).status, 403)
  assert.deepEqual((await call('GET', `${E}/messages/${form.id}`)).json.message.to, ['sales@x.test'], 'owners see the address')
  const contentReader = await h.token(['email:read', 'content:read'])
  assert.equal((await call('GET', `${E}/messages/${form.id}`, { token: contentReader })).json.body, null, 'content:read without the private-type grant')
  const granted = await h.token(['email:read', 'content:read', 'content:private-fields'], { types: { read: ['*', 'lead'] } }) // TES-865
  assert.match((await call('GET', `${E}/messages/${form.id}`, { token: granted })).json.body.text, /Jane/)
  assert.match((await call('GET', `${E}/messages/${form.id}`)).json.body.text, /Jane/, 'owners read it')
  const manager = await h.token(['email:read', 'email:manage'])
  assert.equal((await call('POST', `${E}/messages/${form.id}/resend`, { token: manager })).status, 403, 'resending needs body access too')
  // Account mail (project invitations) is admin-only.
  const inv = await call('POST', `/v1/projects/${pid}/invitations`, { body: { email: 'new@mail.test', role: 'editor' } })
  assert.ok(inv.status < 300, inv.text)
  const invite = (await call('GET', `${E}/messages?source=invite`)).json.messages[0]
  assert.ok(invite, 'project invitations are logged under the project')
  assert.equal(invite.provider, 'capture', 'and use the instance transport')
  assert.equal((await call('GET', `${E}/messages/${invite.id}`, { token: granted })).json.body, null)
  assert.equal((await call('POST', `${E}/messages/${invite.id}/resend`)).json.error.code, 'email_not_resendable')
})

test('MCP: tools are listed and annotated; send_test_email needs confirm; agents get the same body rule; the transport is Studio only', async () => {
  let id = 0
  const rpc = async (token: string, method: string, params?: unknown) => (await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++id, method, params } })).json
  const tool = async (token: string, name: string, args: Record<string, unknown> = {}) => {
    const r = await rpc(token, 'tools/call', { name, arguments: args })
    if (r.error) return { ok: false, data: { code: `jsonrpc_${r.error.code}`, message: r.error.message } }
    const parsed = JSON.parse(r.result.content[0].text)
    return { ok: !r.result.isError, data: r.result.isError ? parsed.error : parsed }
  }
  const all = await h.token(['content:read', 'email:read', 'email:manage'])
  const tools = (await rpc(all, 'tools/list')).result.tools as any[]
  const names = ['send_test_email', 'list_email_messages', 'get_email_message']
  for (const n of names) {
    const t = tools.find((x) => x.name === n)
    assert.ok(t, `${n} listed`)
    for (const k of ['readOnlyHint', 'destructiveHint', 'idempotentHint']) assert.equal(typeof t.annotations[k], 'boolean', `${n}.${k}`)
  }
  assert.equal(tools.find((x) => x.name === 'send_test_email').annotations.destructiveHint, true)
  // TES-604 (review): adding and removing suppressions by hand is for admins (the list is masked for everyone else).
  assert.ok(!tools.some((x) => x.name === 'set_email_suppression'), 'not offered without admin')
  const adminTools = (await rpc(await h.token(['admin']), 'tools/list')).result.tools as any[]
  assert.equal(typeof adminTools.find((x) => x.name === 'set_email_suppression')?.annotations.destructiveHint, 'boolean')
  assert.ok(TOOL_GROUPS.some((g) => g.name === 'email.read') && TOOL_GROUPS.some((g) => g.name === 'email.manage'))
  const reader = await h.token(['content:read', 'email:read'])
  assert.ok(!(await rpc(reader, 'tools/list')).result.tools.some((x: any) => x.name === 'update_settings'), 'tools need their permission')
  // 0.17: settings are one model: get_settings { section: "email" }; an email manager (not admin) changes the log,
  // sandbox, debug and rate limit through call_api. The transport, its credentials and the sender are Studio only
  // (TES-856): studio_only with the Studio address, for every agent.
  const settings = await tool(all, 'get_settings', { section: 'email' })
  assert.equal(settings.ok, true)
  assert.equal(settings.data.settings.provider, 'inherit')
  const upd = await tool(all, 'call_api', { method: 'PATCH', path: `/v1/projects/${pid}/email`, body: { from: 'Agent <agent@acme.test>', brevo: { apiKey: 'xkeysib-agent-123456789' } } })
  assert.equal(upd.ok, false)
  assert.equal(upd.data.code, 'studio_only', JSON.stringify(upd.data))
  assert.match(upd.data.details.url, new RegExp(`/admin/p/${pid}/production/settings/email$`))
  assert.ok(!JSON.stringify(upd.data).includes('xkeysib-agent-123456789'), 'credentials are never echoed')
  assert.equal((await tool(reader, 'call_api', { method: 'PATCH', path: `/v1/projects/${pid}/email`, body: { from: 'x@y.test' } })).data.code, 'studio_only')
  const after = await tool(all, 'get_settings', { section: 'email' })
  assert.equal(after.data.settings.provider, 'inherit')
  assert.notEqual(after.data.settings.from, 'Agent <agent@acme.test>')
  assert.equal((await tool(reader, 'call_api', { method: 'PATCH', path: `/v1/projects/${pid}/email`, body: { rateLimitPerHour: 400 } })).data.code, 'forbidden', 'the rate limit needs email:manage')
  const limit = await tool(all, 'call_api', { method: 'PATCH', path: `/v1/projects/${pid}/email`, body: { rateLimitPerHour: 400 } })
  assert.equal(limit.ok, true, JSON.stringify(limit.data))
  assert.equal((await tool(all, 'send_test_email', { recipient: 'qa@acme.test' })).data.code, 'confirmation_required')
  // TES-604 (final review): without admin, a test goes to a project member's address (a guessed one is refused before the suppression list is read).
  assert.equal((await tool(all, 'send_test_email', { recipient: 'qa@acme.test', confirm: true })).data.code, 'forbidden')
  const member = app.admin.members(pid)[0].email
  const sent = await tool(all, 'send_test_email', { recipient: member, confirm: true })
  assert.equal(sent.ok, true, JSON.stringify(sent.data))
  assert.equal(sent.data.ok, true)
  assert.equal(sent.data.message.status, 'captured')
  const form = await svc.send({ projectId: pid, source: 'form', ref: { dataset: 'production', type: 'lead', documentId: 'lead-2' }, message: { to: 'sales@x.test', subject: 'Agent lead', text: 'Secret phone 555' } })
  const got = await tool(reader, 'get_email_message', { id: form.id })
  assert.equal(got.ok, true)
  assert.equal(got.data.body, null)
  assert.ok(!JSON.stringify(got.data).includes('Secret phone'), 'no body text') // not '555': ids and timestamps may contain it
  const list = await tool(reader, 'list_email_messages', { source: ['form'], pageSize: 5 })
  assert.ok(list.data.messages.some((m: any) => m.id === form.id))
  assert.equal((await tool(reader, 'call_api', { method: 'POST', path: `/v1/projects/${pid}/email/messages/${form.id}/resend`, confirm: true })).ok, false, 'resending needs email:manage')
  // 0.121: sends through call_api need confirm: true, like their tools.
  assert.equal((await tool(all, 'call_api', { method: 'POST', path: `/v1/projects/${pid}/email/messages/${form.id}/resend` })).data.code, 'confirmation_required')
  assert.equal((await tool(all, 'call_api', { method: 'POST', path: `/v1/projects/${pid}/email/test`, body: { to: member } })).data.code, 'confirmation_required')
  // SIZE-5: the log answers one page of 20 by default.
  assert.equal((await tool(all, 'list_email_messages', {})).data.pageSize, 20)
  await reset()
})

test('TES-604: masked recipients cannot be probed: log search, sort, events, suppressions (HTTP and MCP)', async () => {
  const form = await svc.send({ projectId: pid, source: 'form', ref: { dataset: 'production', type: 'lead', documentId: 'lead-604' }, message: { to: 'zed.probe@hidden604.test', subject: 'Lead 604', text: 'x' } })
  svc.store.updateMessage(form.id, { error: { code: 'email_bounced', message: '550 5.1.1 <Zed.Probe@hidden604.test>: Recipient address rejected', permanent: true, hint: 'Check zed.probe@hidden604.test' } as never,
    transcript: ['RCPT TO:<zed.probe@hidden604.test>', '250 OK'] })
  svc.store.insertEvent({ id: 'evt-604', projectId: pid, messageId: form.id, provider: 'brevo', type: 'bounced', recipient: 'zed.probe@hidden604.test', detail: 'Bounce for zed.probe@hidden604.test', dedupeKey: 'evt-604', occurredAt: new Date().toISOString() })
  assert.equal((await call('POST', `${E}/suppressions`, { body: { address: 'zed.probe@hidden604.test', detail: 'zed.probe@hidden604.test asked by phone' } })).status, 201)
  const ids = async (q: string, token?: string) => ((await call('GET', `${E}/messages?q=${encodeURIComponent(q)}`, token ? { token } : {})).json.messages ?? []).map((m: any) => m.id)
  // Owners (admin) search recipients as before.
  assert.ok((await ids('zed.probe')).includes(form.id))
  for (const perms of [['email:read'], ['email:read', 'email:manage']]) {
    const t = await h.token(perms)
    // A fragment of an address without "@" no longer matches the masked recipients; the subject still does.
    assert.ok(!(await ids('zed.probe', t)).includes(form.id), 'local part')
    assert.ok(!(await ids('hidden604', t)).includes(form.id), 'domain')
    assert.ok((await ids('Lead 604', t)).includes(form.id), 'subject')
    assert.equal((await call('GET', `${E}/messages?q=Lead&sort=to`, { token: t })).status, 403, 'the order of sort=to would rank the hidden addresses')
    // The detail keeps them masked in the error, the events and the transcript.
    const d = await call('GET', `${E}/messages/${form.id}`, { token: t })
    assert.equal(d.status, 200)
    assert.ok(!d.text.toLowerCase().includes('zed.probe'), d.text.slice(0, 400))
    assert.match(d.json.message.error.message, /z\*\*\*@hidden604\.test/i)
    // Suppressions: masked, searched by domain only, "@" refused.
    const s = await call('GET', `${E}/suppressions`, { token: t })
    assert.equal(s.status, 200)
    assert.equal(s.json.masked, true)
    assert.ok(!s.text.includes('zed.probe'), 'address and detail masked')
    assert.ok(s.json.suppressions.some((x: any) => x.address === 'z***@hidden604.test' && x.masked === true))
    assert.equal((await call('GET', `${E}/suppressions?q=zed`, { token: t })).json.suppressions.length, 0, 'the local part is not searched')
    assert.equal((await call('GET', `${E}/suppressions?q=hidden604`, { token: t })).json.suppressions.length, 1, 'the domain is')
    assert.equal((await call('GET', `${E}/suppressions?q=${encodeURIComponent('zed.probe@hidden604.test')}`, { token: t })).status, 403)
  }
  // The developer role (email:read and email:manage without admin) is masked the same way.
  const dev = await h.member('dev604@mail.test', 'developer')
  const ds = await call('GET', `${E}/suppressions?q=hidden604`, { cookie: dev.cookie, csrf: dev.csrf })
  assert.equal(ds.status, 200)
  assert.equal(ds.json.suppressions[0].address, 'z***@hidden604.test')
  assert.ok(!(await call('GET', `${E}/messages?q=zed.probe`, { cookie: dev.cookie, csrf: dev.csrf })).json.messages.some((m: any) => m.id === form.id))
  // Review: adding or removing addresses by hand needs admin (the answer or the row count would confirm a guess).
  const asDev = { cookie: dev.cookie, csrf: dev.csrf }
  const rows = (await call('GET', `${E}/suppressions`, asDev)).json.suppressions.length
  for (const address of ['zed.probe@hidden604.test', 'new604@hidden604.test']) {
    const r = await call('POST', `${E}/suppressions`, { ...asDev, body: { address } })
    assert.equal(r.status, 403, r.text)
    assert.equal(r.json.error.details.required, 'admin')
  }
  for (const address of ['nobody604@hidden604.test', 'zed.probe@hidden604.test']) assert.equal((await call('DELETE', `${E}/suppressions/${encodeURIComponent(address)}`, asDev)).status, 403)
  assert.equal((await call('GET', `${E}/suppressions`, asDev)).json.suppressions.length, rows, 'the list is unchanged')
  const manager = await h.token(['email:read', 'email:manage'])
  assert.equal((await call('POST', `${E}/suppressions`, { token: manager, body: { address: 'x604@hidden604.test' } })).status, 403, 'an email:manage token without admin too')
  // Final review: a test email would tell whether a guessed address is suppressed; without admin it goes only to the
  // caller's own address or a member's, and the same refusal answers listed and unlisted guesses.
  const listed = await call('POST', `${E}/test`, { ...asDev, body: { to: 'zed.probe@hidden604.test' } })
  const unlisted = await call('POST', `${E}/test`, { ...asDev, body: { to: 'nobody604@hidden604.test' } })
  assert.deepEqual([listed.status, listed.json.error.code], [403, 'forbidden'])
  assert.deepEqual(unlisted.json, listed.json)
  assert.ok(!listed.text.includes('suppress'))
  const own = await call('POST', `${E}/test`, { ...asDev, body: {} })
  assert.equal(own.status, 200, own.text)
  assert.deepEqual(own.json.message.to, ['dev604@mail.test'])
  // Owners see the full address.
  assert.equal((await call('GET', `${E}/suppressions?q=zed.probe`)).json.suppressions[0].address, 'zed.probe@hidden604.test')
  // MCP goes through the same routes.
  const agent = await h.token(['email:read'])
  const r = (await call('POST', '/mcp?toolsets=all', { token: agent, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'call_api', arguments: { path: `${E}/suppressions`, query: { q: 'hidden604' } } } } })).json
  const text = r.result.content[0].text
  assert.ok(text.includes('z***@hidden604.test') && !text.includes('zed.probe'), text.slice(0, 300))
  const l = (await call('POST', '/mcp?toolsets=all', { token: agent, body: { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_email_messages', arguments: { q: 'zed.probe' } } } })).json
  assert.ok(!l.result.content[0].text.includes(form.id), 'the agent cannot find it by a fragment of the address')
  await call('DELETE', `${E}/suppressions/${encodeURIComponent('zed.probe@hidden604.test')}`)
})

test('TES-799: the log filters by template and address; templates lists the names with counts; the address is for admins (HTTP and MCP)', async () => {
  const a = await svc.send({ projectId: pid, source: 'notification', message: { to: 'tpl799@mail.test', subject: 'Tpl 799 a', text: 'x', tag: 'tpl799-assigned' } })
  const b = await svc.send({ projectId: pid, source: 'notification', message: { to: 'other799@mail.test', subject: 'Tpl 799 b', text: 'x', tag: 'tpl799-digest' } })
  const ids = async (qs: string, opts: { token?: string } = {}) => ((await call('GET', `${E}/messages?${qs}`, opts)).json.messages ?? []).map((m: any) => m.id)
  assert.deepEqual(await ids('template=tpl799-assigned'), [a.id])
  assert.deepEqual(new Set(await ids('template=tpl799-assigned,tpl799-digest')), new Set([a.id, b.id]))
  assert.deepEqual(await ids(`to=${encodeURIComponent('other799@')}&q=799`), [b.id])
  const page = await call('GET', `${E}/messages?pageSize=1`)
  assert.ok(page.json.templates.some((t: any) => t.template === 'tpl799-digest' && t.count === 1), JSON.stringify(page.json.templates))
  const bad = await call('GET', `${E}/messages?template=${Array.from({ length: 21 }, (_, i) => `t${i}`).join(',')}`)
  assert.equal(bad.status, 400)
  assert.ok(bad.json.error.hint)
  // Denials: the address filter needs admin; anonymous callers and tokens without email:read get nothing.
  const reader = await h.token(['email:read'])
  assert.deepEqual(await ids('template=tpl799-digest', { token: reader }), [b.id], 'the template filter is for every reader')
  assert.equal((await call('GET', `${E}/messages?to=other799`, { token: reader })).status, 403)
  assert.equal((await call('GET', `${E}/messages?template=tpl799-digest`, { anonymous: true })).status, 401)
  const noMail = await h.token(['content:read'])
  assert.equal((await call('GET', `${E}/messages?template=tpl799-digest`, { token: noMail })).status, 403)
  // MCP: template and to pass through list_email_messages.
  const admin = await h.token(['admin'])
  const l = (await call('POST', '/mcp?toolsets=all', { token: admin, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_email_messages', arguments: { template: ['tpl799-assigned'] } } } })).json
  assert.equal(l.result.isError, false, l.result.content[0].text)
  assert.deepEqual(l.result.structuredContent.messages.map((m: any) => m.id), [a.id])
  const denied = (await call('POST', '/mcp?toolsets=all', { token: reader, body: { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_email_messages', arguments: { recipient: 'other799' } } } })).json
  assert.equal(denied.result.isError, true)
})

// ------------------------------------------------------------------------------------------------ automation, CLI, SDK, domain, retention, SSRF
test('automation email.send: log entries linked to the run, ids in the step output', async () => {
  // As the owner: enabling an automation with external side effects from a token waits for a human approval.
  const def = { id: 'mailer', title: 'Mailer', trigger: { type: 'manual' }, steps: [{ id: 'mail', type: 'email.send', with: { to: ['team@acme.test', 'boss@acme.test'], subject: 'Report', text: 'All good.' } }] }
  assert.equal((await call('PUT', `/v1/projects/${pid}/automations/mailer`, { body: { definition: def } })).status, 200)
  const en = await call('PATCH', `/v1/projects/${pid}/automations/mailer`, { body: { enabled: true } })
  assert.equal(en.json.enabled, true, en.text)
  const run = await call('POST', `/v1/projects/${pid}/automations/mailer/run`, { body: {} })
  assert.equal(run.json.status, 'succeeded', run.text)
  const full = await call('GET', `/v1/projects/${pid}/automation-runs/${run.json.id}`)
  const out = full.json.steps.find((s: any) => s.stepId === 'mail').output
  assert.equal(out.sent, 2)
  assert.equal(out.messages.length, 2)
  const byRun = await call('GET', `${E}/messages?runId=${run.json.id}`)
  assert.deepEqual(byRun.json.messages.map((m: any) => m.id).sort(), out.messages.map((m: any) => m.id).sort())
  assert.equal(byRun.json.messages[0].ref.automationId, 'mailer')
})

test('CLI and SDK', async () => {
  // TES-517: `separe email …` gave way to `separe api` (one route each).
  assert.equal(CLI_COMMANDS.find((c) => c.name === 'email'), undefined)
  const cli = async (args: string[]) => { const lines: string[] = []; const code = await apiCli([...args, '--project', pid], (l) => { lines.push(l) }, { app, cwd: h.dir, error: (l) => { lines.push(l) } }); const out = lines.join('\n'); return { code, out, json: code === 0 ? JSON.parse(out) : undefined } }
  const s = await cli(['GET', 'email'])
  assert.equal(s.code, 0, s.out)
  assert.equal(s.json.settings.provider, 'inherit')
  const t = await cli(['POST', 'email/test', '--data', '{"to":"cli@acme.test"}'])
  assert.equal(t.code, 0, t.out)
  assert.equal(t.json.ok, true)
  const log = await cli(['GET', 'email/messages', '--query', 'source=test', '--query', 'pageSize=3'])
  assert.equal(log.json.messages[0].to[0], 'cli@acme.test')
  assert.equal((await cli(['GET', `email/messages/${log.json.messages[0].id}`])).json.message.id, log.json.messages[0].id)
  assert.equal((await cli(['GET', 'email/messages', '--query', 'status=weird'])).code, 1)
  const token = await h.token(['email:read', 'email:manage'])
  // TES-647: scripts call the routes with fetch (separe/manage is gone).
  const j = fetchApi(h, pid, token)
  assert.equal((await j('GET', '/email')).settings.provider, 'inherit')
  await assert.rejects(j('POST', '/email/test', { to: 'sdk@acme.test' }), (e: any) => e.status === 403, 'a guessed address needs admin')
  const memberAddress = app.admin.members(pid)[0].email
  const r = await j('POST', '/email/test', { to: memberAddress })
  assert.equal(r.ok, true)
  assert.equal((await j('GET', '/email/messages?source=test&pageSize=1')).messages[0].to[0], memberAddress)
  assert.equal((await j('GET', `/email/messages/${r.message.id}`)).message.id, r.message.id)
  // TES-604: a token without admin sees the addresses masked, and adding or removing them needs admin.
  await call('POST', `${E}/suppressions`, { body: { address: 'sdk-block@acme.test' } })
  assert.ok((await j('GET', '/email/suppressions')).suppressions.some((x: any) => x.address === 's***@acme.test' && x.masked === true))
  await assert.rejects(j('DELETE', `/email/suppressions/${encodeURIComponent('sdk-block@acme.test')}`), (e: any) => e.status === 403)
  const ja = fetchApi(h, pid, await h.token(['admin']))
  await ja('POST', '/email/suppressions', { address: 'sdk-block2@acme.test' })
  assert.ok((await ja('GET', '/email/suppressions')).suppressions.some((x: any) => x.address === 'sdk-block2@acme.test'))
  await ja('DELETE', `/email/suppressions/${encodeURIComponent('sdk-block2@acme.test')}`)
  await ja('DELETE', `/email/suppressions/${encodeURIComponent('sdk-block@acme.test')}`)
  assert.equal((await j('PATCH', '/email', { rateLimitPerHour: 100 })).settings.rateLimitPerHour, 100)
  await reset()
})

test('domain check: SPF, DKIM and DMARC in plain language', async () => {
  const records: Record<string, string[]> = {
    'acme.test': ['v=spf1 include:amazonses.com ~all', 'google-site-verification=x'],
    'resend._domainkey.acme.test': ['p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQ'],
    '_dmarc.acme.test': ['v=DMARC1; p=none; rua=mailto:d@acme.test'],
  }
  const resolve = async (n: string) => { if (!records[n]) throw Object.assign(new Error('nx'), { code: 'ENOTFOUND' }); return records[n].map((r) => [r]) }
  const ok = await checkDomain('acme.test', { provider: 'resend', resolve })
  assert.deepEqual(ok.checks.map((c) => [c.id, c.status]), [['spf', 'pass'], ['dkim', 'pass'], ['dmarc', 'warn']])
  assert.equal(ok.checks[1].selector, 'resend')
  assert.match(ok.checks[2].hint!, /p=quarantine/)
  const none = await checkDomain('empty.test', { provider: 'sendgrid', selector: 's1', resolve })
  assert.equal(none.status, 'fail')
  assert.match(none.checks[0].hint!, /include:sendgrid\.net/)
  assert.equal(none.checks[1].status, 'fail')
  await assert.rejects(checkDomain('not a domain', { resolve }), (e: any) => e.code === 'invalid_domain')
  await assert.rejects(checkDomain('acme.test', { selector: 'x y', resolve }), (e: any) => e.code === 'bad_request')
  assert.equal((await call('POST', `${E}/domain-check`, { body: { domain: 'acme.test', selector: '../x' } })).json.error.code, 'bad_request')
  // A failing resolver: DKIM says it could not be checked (not "no key found"), and the selectors are asked side by side.
  let inFlight = 0, most = 0
  const flaky = async (n: string) => {
    inFlight++; most = Math.max(most, inFlight)
    await new Promise((r) => setTimeout(r, 5))
    inFlight--
    if (n.includes('_domainkey')) throw Object.assign(new Error('timeout'), { code: 'ETIMEOUT' })
    return resolve(n)
  }
  const down = await checkDomain('acme.test', { provider: 'resend', resolve: flaky })
  assert.equal(down.checks[1].status, 'warn')
  assert.match(down.checks[1].summary, /could not be checked/)
  assert.ok(most > 5, `DKIM selectors are looked up in parallel (at most ${most} at once)`)
  assert.equal((await call('POST', `${E}/domain-check`, { body: { domain: '../x' } })).json.error.code, 'invalid_domain')
})

test('retention: old rows and old bodies are pruned per project', async () => {
  await put({ log: { storeBodies: true, bodyDays: 2 } })
  // TES-517 (B14): the log's retention is set on Data retention; the email settings refuse another value with the way there.
  const elsewhere = await put({ log: { retentionDays: 5 } })
  assert.equal(elsewhere.status, 400)
  assert.match(elsewhere.json.error.hint, /\/retention \{ "email": 5 \}/)
  assert.equal((await put({ log: { retentionDays: 30 } })).status, 200, 'the value in effect may be repeated')
  assert.equal((await call('PATCH', `/v1/projects/${pid}/retention`, { body: { email: 5 } })).status, 200)
  const old = await svc.send({ projectId: pid, source: 'plugin', message: { to: 'old@x.test', subject: 'Old', text: 'x' } })
  const mid = await svc.send({ projectId: pid, source: 'plugin', message: { to: 'mid@x.test', subject: 'Mid', text: 'x' } })
  const at = (days: number) => new Date(Date.now() - days * 864e5).toISOString()
  app.admin.db.prepare('UPDATE email_messages SET created_at = ? WHERE id = ?').run(at(10), old.id)
  app.admin.db.prepare('UPDATE email_messages SET created_at = ?, provider = ? WHERE id = ?').run(at(3), 'resend', mid.id)
  // Delivery events that match no message (a provider account shared with other senders) expire with the log.
  svc.store.insertEvent({ id: 'eev_old_unmatched', projectId: pid, messageId: null, provider: 'postmark', type: 'opened', recipient: 'x@x.test', detail: null, dedupeKey: 'pm:old', occurredAt: at(10) })
  svc.store.insertEvent({ id: 'eev_new_unmatched', projectId: pid, messageId: null, provider: 'postmark', type: 'opened', recipient: 'x@x.test', detail: null, dedupeKey: 'pm:new', occurredAt: at(0) })
  app.admin.db.prepare('UPDATE email_events SET received_at = ? WHERE id = ?').run(at(10), 'eev_old_unmatched')
  svc.prune()
  assert.equal(svc.store.message(old.id), undefined)
  assert.equal(svc.store.message(mid.id)!.body, null)
  const left = (app.admin.db.prepare("SELECT id FROM email_events WHERE id LIKE 'eev_%_unmatched'").all() as { id: string }[]).map((r) => r.id)
  assert.deepEqual(left, ['eev_new_unmatched'])
  await reset()
})

test('review: suppressions with "%" are removed; a failed email queued again by its key goes to the real recipients; final failures do not promise a retry', async () => {
  await put({ provider: 'resend', from: 'Acme <hello@acme.test>', resend: { apiKey: 're_key_abcdefghijklmnop' } })
  assert.equal((await call('POST', `${E}/suppressions`, { body: { address: 'a%41b@x.test' } })).status, 201)
  const del = await call('DELETE', `${E}/suppressions/${encodeURIComponent('a%41b@x.test')}`)
  assert.equal(del.status, 200, del.text)
  assert.ok(!(await call('GET', `${E}/suppressions`)).json.suppressions.some((s: any) => s.address === 'a%41b@x.test'))

  // log.maskRecipients stores j***@… on a failed row; the same key queues it again to the address of this send.
  await put({ log: { maskRecipients: true } })
  replies.push({ status: 422, body: { message: 'Invalid `from` field' } })
  const f = await svc.send({ projectId: pid, source: 'automation', idempotencyKey: 'k-masked', message: { to: 'jane@x.test', subject: 'Masked', text: 'x' } })
  assert.equal(f.status, 'failed')
  assert.deepEqual(svc.store.message(f.id)!.to, ['j***@x.test'])
  const again = await svc.send({ projectId: pid, source: 'automation', idempotencyKey: 'k-masked', message: { to: 'jane@x.test', subject: 'Masked', text: 'x' } })
  assert.equal(again.id, f.id)
  assert.equal(again.status, 'sent')
  assert.deepEqual(JSON.parse(seen.at(-1)!.body).to, ['jane@x.test'], 'the provider gets the real address, not the masked one')
  // The same key after the address was suppressed: logged as suppressed, nothing sent.
  await put({ log: { maskRecipients: false } })
  replies.push({ status: 422, body: { message: 'Invalid `from` field' } })
  const g = await svc.send({ projectId: pid, source: 'automation', idempotencyKey: 'k-supp', message: { to: 'gone@x.test', subject: 'Gone', text: 'x' } })
  assert.equal(g.status, 'failed')
  await call('POST', `${E}/suppressions`, { body: { address: 'gone@x.test' } })
  const before = seen.length
  const g2 = await svc.send({ projectId: pid, source: 'automation', idempotencyKey: 'k-supp', message: { to: 'gone@x.test', subject: 'Gone', text: 'x' } })
  assert.equal(g2.status, 'suppressed')
  assert.equal(seen.length, before)
  await call('DELETE', `${E}/suppressions/gone%40x.test`)

  // A transient error after the last attempt, and a failed test email: the hint no longer says "is retried".
  const clock = Date.now()
  svc.now = () => clock
  try {
    replies.push({ status: 503 })
    const r = await svc.send({ projectId: pid, source: 'plugin', message: { to: 'late@x.test', subject: 'Late', text: 'x' } })
    assert.match(svc.store.message(r.id)!.error!.hint!, /retried/)
    svc.store.updateMessage(r.id, { attempts: 5, nextAttemptAt: new Date(clock).toISOString() })
    replies.push({ status: 503 })
    await svc.tick()
    const row = svc.store.message(r.id)!
    assert.equal(row.status, 'failed')
    assert.match(row.error!.hint!, /Gave up after 6 attempts/)
  } finally { svc.now = () => Date.now() }
  replies.push({ status: 503 })
  const t = await call('POST', `${E}/test`, { body: { to: 'qa@acme.test' } })
  assert.equal(t.json.ok, false)
  assert.equal(t.json.message.status, 'failed')
  assert.match(t.json.error.hint, /not retried/)
  await reset()
})

test('SSRF: a project SMTP host on a private address is refused on a public instance', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'separe-email-ssrf-'))
  const pub = new App(loadConfig({ dataDir: dir, publicUrl: 'https://cms.example' }))
  try {
    assert.equal(pub.identity.mailer.transport.name, 'log', 'no dev inbox on a public instance')
    const p = pub.admin.createProject({ name: 'Public', datasets: [{ name: 'production', visibility: 'public' }] })
    for (const host of ['127.0.0.1', '10.0.0.5', 'localhost']) {
      pub.email.store.saveSettings(p.id, { provider: 'smtp', from: 'a@acme.test', smtp: { host, port: SMTP_PORT } }, {}, null)
      const r = await pub.email.test(p.id, { to: 'qa@acme.test' }, null)
      assert.equal(r.ok, false)
      assert.equal(r.error?.code, 'email_host_blocked', host)
      assert.match(r.error!.hint!, /SEPARE_ALLOW_PRIVATE_NETWORK/)
    }
    // Project mail never prints its text with the log transport (form submissions are personal data).
    const logs: string[] = []
    const orig = console.log
    console.log = (...a: unknown[]) => { logs.push(a.join(' ')) }
    try { await pub.email.send({ projectId: p.id, source: 'form', message: { to: 'x@acme.test', subject: 'Lead', text: 'phone 777' } }).catch(() => {}) } finally { console.log = orig }
    pub.email.store.saveSettings(p.id, { provider: 'inherit' }, {}, null)
    const logged = await pub.email.send({ projectId: p.id, source: 'form', message: { to: 'x@acme.test', subject: 'Lead', text: 'phone 777' } })
    assert.equal(logged.status, 'captured')
    assert.ok(!logs.join('\n').includes('777'))
  } finally { pub.admin.db.close(); rmSync(dir, { recursive: true, force: true }) }
})

test('0.11: the stored SMTP password follows only the host it was saved for', () => {
  const saved = applyPatch(DEFAULT_EMAIL_SETTINGS, { provider: 'smtp', smtp: { host: 'smtp.acme.test', user: 'u', pass: 'secret-1' } }).settings
  // Another host without the password again: the stored one is dropped (saved settings and draft test sends alike).
  assert.deepEqual(applyPatch(saved, { smtp: { host: 'mail.attacker.test' } }).secrets, { 'smtp.pass': null })
  // Another host with a new password, or the same host: nothing else changes.
  assert.deepEqual(applyPatch(saved, { smtp: { host: 'mail.other.test', pass: 'secret-2' } }).secrets, { 'smtp.pass': 'secret-2' })
  assert.deepEqual(applyPatch(saved, { smtp: { host: 'smtp.acme.test', port: 2525 } }).secrets, {})
  assert.deepEqual(applyPatch(saved, { from: 'Acme <a@acme.test>' }).secrets, {})
})

test('TES-517: API providers, suppressions, the domain check, delivery events and their MCP tools need no module', async () => {
  await reset()
  setInstanceModules(h.app, onlyModules([]), { replace: true })
  try {
    assert.equal((await put({ provider: 'resend', from: 'Acme <hello@acme.test>', resend: { apiKey: 're_key_abcdefghijklmnop' } })).status, 200)
    const view = (await call('GET', E)).json
    assert.equal(view.module, undefined)
    assert.equal(view.problem, null)
    assert.match(view.events.urls.resend, /\/email\/events\/resend$/)
    const before = seen.length
    assert.equal((await svc.send({ projectId: pid, source: 'plugin', message: { to: 'a@x.test', subject: 'On', text: 'x' } })).status, 'sent')
    assert.equal(seen.length, before + 1, 'the provider got it')
    for (const [m, p, body] of [['GET', `${E}/suppressions`], ['POST', `${E}/domain-check`, {}], ['POST', `${E}/events-token`, {}]] as const) {
      const r = await call(m, p, body ? { body } : {})
      assert.equal(r.status, 200, `${p}: ${r.text}`)
    }
    const token = await h.token(['admin'])
    const tools = ((await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).json.result.tools as { name: string }[]).map((t) => t.name)
    for (const name of ['set_email_suppression', 'call_api']) assert.ok(tools.includes(name), `${name} is offered`)
  } finally { setInstanceModules(h.app, {}, { replace: true }); await reset() }
})

test('TES-517: no variable names the transport: the default is the log, or the dev inbox in development', async () => {
  assert.equal(defaultMailer().transport.name, 'log')
  assert.equal(defaultMailer({ dev: true }).transport.name, 'capture')
  // The doctor reads the transport Server admin › Email saved; SEPARE_EMAIL_URL is an unknown variable now.
  const env = { SEPARE_EMAIL_URL: 'smtp://', SEPARE_DATA_DIR: mkdtempSync(join(tmpdir(), 'separe-doc-')), SEPARE_PUBLIC_URL: 'https://cms.example.com' }
  const r = await runDoctor({ offline: true, only: ['email', 'config'], env })
  assert.notEqual(r.checks.find((x) => x.id === 'email')!.status, 'fail', 'a bad URL in the old variable breaks nothing')
  assert.match(r.checks.find((x) => x.id === 'config')!.message, /Unknown variables: SEPARE_EMAIL_URL/)
})

test('TES-450: a message has at most 50 recipients (the providers refuse more); the instance test email uses the layout', async () => {
  const many = Array.from({ length: 51 }, (_, i) => `r${i}@x.test`)
  await assert.rejects(svc.send({ projectId: pid, source: 'plugin', message: { to: many, subject: 'Hi', text: 't' } }), (e: any) => e.code === 'too_many_recipients' && /at most 50/.test(e.message) && !!e.hint)
  const r = await call('POST', '/v1/instance/email/test', { body: { to: 'owner@sec.test' } })
  assert.equal(r.status, 200, r.text)
  const row = (await call('GET', '/v1/instance/email/messages?limit=1')).json.messages[0]
  assert.equal(row.subject, 'Test email from Separe')
})

test('TES-450: extra send() headers survive the worker: a retry, a deferred send and a resend from the log carry them', async () => {
  await put({ provider: 'resend', from: 'Acme <hello@acme.test>', resend: { apiKey: 're_key_abcdefghijklmnop' }, log: { storeBodies: true } })
  const headersOf = () => JSON.parse(seen.at(-1)!.body).headers as Record<string, string>
  const clock = Date.now()
  svc.now = () => clock
  try {
    replies.push({ status: 503 })
    const a = await svc.send({ projectId: pid, source: 'plugin', message: { to: 'a@x.test', subject: 'Retry', text: 'x', headers: { 'X-Campaign': 'spring' } } })
    assert.equal(a.status, 'queued')
    assert.equal(headersOf()['X-Campaign'], 'spring', 'the first attempt has it')
    svc.now = () => clock + 30_001
    assert.equal(await svc.tick(), 1)
    assert.equal(svc.store.message(a.id)!.status, 'sent')
    assert.equal(headersOf()['X-Campaign'], 'spring', 'the retry has it too')
    assert.equal(headersOf()['X-Separe-Message-Id'], a.id)
    const d = await svc.send({ projectId: pid, source: 'plugin', defer: true, message: { to: 'b@x.test', subject: 'Later', text: 'x', headers: { 'X-Campaign': 'summer' } } })
    assert.equal(d.status, 'queued')
    assert.equal(await svc.tick(), 1)
    assert.equal(headersOf()['X-Campaign'], 'summer', 'a deferred send keeps them')
    const again = await call('POST', `${E}/messages/${d.id}/resend`)
    assert.equal(again.status, 200, again.text)
    assert.equal(headersOf()['X-Campaign'], 'summer', 'a resend from the log keeps them')
  } finally { svc.now = () => Date.now() }
  await reset()
})
