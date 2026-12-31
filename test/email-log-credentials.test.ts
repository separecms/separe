// TES-1017: what a failed send leaves behind. The email log, its transcript, the server log and a connection check
// never hold the credential of a transport: neither one that cannot be sent (stored with a line break inside), nor one
// the server or the provider repeats in its answer. And an SMTP host that resolves to a private address is a permanent
// error, not a temporary one. Local mocks only.
process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-for-automation-secrets-0123'
delete process.env.SEPARE_ALLOW_PRIVATE_NETWORK
import './all-modules.ts' // optional modules are off by default; this file runs with every module on
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createServer as createNetServer, type AddressInfo } from 'node:net'
import { securityHarness } from './security-helpers.ts'
import { encryptSecret } from '../src/lib/secrets.ts'

/** A provider that refuses every request and repeats the credential it was sent, as its header and in clear. */
let calls = 0
const api = createServer((req, res) => {
  calls++
  const sent = String(req.headers['x-postmark-server-token'] ?? req.headers['api-key'] ?? req.headers.authorization)
  const clear = sent.startsWith('Basic ') ? Buffer.from(sent.slice(6), 'base64').toString().replace('api:', '') : sent.replace('Bearer ', '')
  req.resume().on('end', () => { res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify({ message: `Key ${clear} (${sent}) is not valid` })) })
})
await new Promise<void>((r) => api.listen(0, '127.0.0.1', () => r()))
process.env.SEPARE_TEST_EMAIL_API_URL = `http://127.0.0.1:${(api.address() as AddressInfo).port}`

/** An SMTP server that refuses the login and repeats the whole command. */
let mechanism = 'PLAIN', connections = 0
const smtp = createNetServer((sock) => {
  connections++
  let step = 0
  sock.on('error', () => {})
  sock.write('220 fake ESMTP\r\n')
  sock.on('data', (d) => {
    const line = d.toString().trim()
    if (line.startsWith('EHLO')) sock.write(`250-fake\r\n250 AUTH ${mechanism}\r\n`)
    else if (line === 'AUTH LOGIN' || (mechanism === 'LOGIN' && ++step === 1)) sock.write('334 next\r\n')
    else sock.write(`535 5.7.8 refused: ${line} ${Buffer.from(line.replace('AUTH PLAIN ', ''), 'base64').toString().split('\0').at(-1)}\r\n`)
  })
})
await new Promise<void>((r) => smtp.listen(0, '127.0.0.1', () => r()))
const PORT = (smtp.address() as AddressInfo).port

const local = await securityHarness({ publicUrl: 'http://localhost:4497' }) // loopback: private networks are allowed
const pub = await securityHarness() // a public address: they are not
after(() => { api.close(); smtp.close(); local.cleanup(); pub.cleanup() })
const { app, pid, call } = local
const E = `/v1/projects/${pid}/email`
const stored = (v: string) => ({ value: encryptSecret(v), hint: null, updatedAt: '2026-01-01T00:00:00.000Z' })
/** Everything a send leaves behind: the log's row and view, and what was printed. */
async function trail(h: typeof local, send: () => Promise<{ id: string }>): Promise<{ row: any; text: string }> {
  const printed: string[] = []
  const { error, log } = console
  console.error = console.log = (...a: unknown[]) => { printed.push(a.join(' ')) }
  let id: string
  try { id = (await send()).id } finally { console.error = error; console.log = log }
  const row = h.app.email.store.message(id)
  const view = await h.call('GET', `/v1/projects/${h.pid}/email/messages/${id}`)
  assert.equal(view.status, 200, view.text)
  return { row, text: JSON.stringify(row) + view.text + printed.join('\n') }
}
const mail = (h: typeof local) => () => h.app.email.send({ projectId: h.pid, source: 'plugin', message: { to: 'reader@acme.test', subject: 'Hello', text: 'Hi' } })
const PROVIDERS: Record<string, { secret: string; extra?: object }> = {
  resend: { secret: 'resend.apiKey' }, postmark: { secret: 'postmark.serverToken' }, sendgrid: { secret: 'sendgrid.apiKey' }, brevo: { secret: 'brevo.apiKey' },
  mailgun: { secret: 'mailgun.apiKey', extra: { mailgun: { domain: 'mg.acme.test', region: 'us' } } },
}
const KEY = 'key-0123456789-abcdef'
const holds = (text: string) => [KEY, Buffer.from(`api:${KEY}`).toString('base64')].filter((v) => text.includes(v))

for (const [provider, p] of Object.entries(PROVIDERS)) {
  test(`${provider}: the credential is in no trace of a refused send, a retried one or a check`, async () => {
    const save = (key: string) => app.email.store.saveSettings(pid, { provider, from: 'a@acme.test', debug: { until: '2999-01-01T00:00:00.000Z' }, ...p.extra }, { [p.secret]: stored(key) }, null)
    save(KEY)
    const refused = await trail(local, mail(local))
    assert.equal(refused.row.error.code, 'email_rejected')
    assert.match(refused.row.error.message, /Key \[redacted\] \(\[redacted\]\) is not valid/)
    assert.deepEqual(holds(refused.text), [])
    const check = await call('PATCH', E, { body: { provider, dryRun: true, verify: true } })
    assert.equal(check.status, 422, check.text)
    assert.match(check.text, /\[redacted\]/)
    assert.deepEqual(holds(check.text), [])

    // Stored before line breaks were refused: nothing is sent, and it is not tried again.
    save(`${KEY}\nX-Injected: 1`)
    const before = calls
    const broken = await trail(local, mail(local))
    assert.equal(calls, before)
    assert.deepEqual([broken.row.status, broken.row.error.code, broken.row.attempts, broken.row.nextAttemptAt], ['failed', 'email_not_configured', 1, null])
    assert.match(broken.row.error.message, /line break/)
    assert.deepEqual(holds(broken.text), [])
    const recheck = await call('PATCH', E, { body: { provider, dryRun: true, verify: true } })
    assert.deepEqual([recheck.status, recheck.json.error.code], [422, 'invalid_email_settings'], recheck.text)
    assert.deepEqual(holds(recheck.text), [])

    // A line break at the end is not part of the header that goes out.
    save(`${KEY}\n`)
    assert.equal((await trail(local, mail(local))).row.error.code, 'email_rejected')
  })
}

for (const m of ['PLAIN', 'LOGIN']) {
  test(`SMTP AUTH ${m}: a refused login does not leave the password behind, in clear or as it is sent`, async () => {
    mechanism = m
    const pass = 'smtp-Pass-0123'
    app.email.store.saveSettings(pid, { provider: 'smtp', from: 'a@acme.test', debug: { until: '2999-01-01T00:00:00.000Z' }, smtp: { host: '127.0.0.1', port: PORT, user: 'mailer', requireTls: false } }, { 'smtp.pass': stored(pass) }, null)
    const forms = [pass, Buffer.from(pass).toString('base64'), Buffer.from(`\0mailer\0${pass}`).toString('base64')]
    const t = await trail(local, mail(local))
    assert.deepEqual([t.row.status, t.row.error.code], ['failed', 'email_auth_failed'], t.text)
    assert.match(t.row.error.message, /^SMTP AUTH failed: 535/)
    assert.deepEqual(forms.filter((f) => t.text.includes(f)), [], t.text)
    const check = await call('PATCH', E, { body: { provider: 'smtp', dryRun: true, verify: true } })
    assert.equal(check.status, 422, check.text)
    assert.equal(check.json.error.details.cause, 'auth_failed')
    assert.deepEqual(forms.filter((f) => check.text.includes(f)), [], check.text)
  })
}

test('an SMTP host that resolves to a private address: email_host_blocked, and it is not tried again', async () => {
  // Decimal IPv4 addresses go through the resolver like a name, without a network.
  for (const [h, host, hint] of [[pub, '2130706433', /SEPARE_ALLOW_PRIVATE_NETWORK/], [local, '2852039166', /never reachable/]] as const) {
    h.app.email.store.saveSettings(h.pid, { provider: 'smtp', from: 'a@acme.test', smtp: { host, port: PORT } }, {}, null)
    const before = connections
    const { row } = await trail(h, mail(h))
    assert.deepEqual([row.status, row.error.code, row.error.permanent, row.attempts, row.nextAttemptAt], ['failed', 'email_host_blocked', true, 1, null], JSON.stringify(row.error))
    assert.match(row.error.hint, hint)
    assert.equal(connections, before)
  }
})
