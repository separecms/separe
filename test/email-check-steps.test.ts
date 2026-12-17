// TES-692: the connection check and the test email answer named steps ({ id, title, status, message, hint? }) at every
// level (server, organization, project), for SMTP, the API providers and the local kinds: the verdict agrees with the
// steps (a sending-only Resend key is fine, not a failure), a failed check carries the steps in details.steps with the
// failing step marked and the later ones skipped, provider errors become one sentence with the next step. Pure step
// builders first, then the routes against a fake SMTP server and a provider mock, then the agents' tools.
process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-for-automation-secrets-0123'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer as createNetServer, type Socket, type AddressInfo } from 'node:net'
import { createServer as createHttpServer } from 'node:http'
import { securityHarness } from './security-helpers.ts'
import { senderProvenAt } from '../src/email/store.ts'
import { nowIso } from '../src/lib/ids.ts'
import { smtpSteps, providerVerifySteps, providerSendSteps, translateProviderError, verdictOf, localSteps, type CheckStep } from '../src/email/check.ts'
import { newSmtpProgress, SmtpError, type SmtpProgress } from '../src/email/smtp.ts'

const byId = (steps: CheckStep[]) => Object.fromEntries(steps.map((s) => [s.id, s]))
const statuses = (steps: CheckStep[]) => steps.map((s) => `${s.id}:${s.status}`).join(' ')
const progress = (o: Partial<SmtpProgress>): SmtpProgress => ({ ...newSmtpProgress(), ...o })

// ------------------------------------------------------------------------------------------------ pure step builders
test('SMTP steps: success, auth failure, TLS mismatch, blocked port; the failing step is marked, later ones skipped', () => {
  const base = { host: 'smtp.acme.test', port: 587, security: 'starttls' as const, user: 'cms@acme.test', from: 'Acme <cms@acme.test>', send: false }
  const ok = smtpSteps({ ...base, progress: progress({ stage: 'done', encrypted: true, tls: 'TLSv1.3', auth: 'PLAIN', greeting: 'smtp.acme.test ESMTP' }) })
  assert.equal(statuses(ok.steps), 'connect:ok greeting:ok tls:ok auth:ok sender:skipped')
  assert.equal(verdictOf(ok.steps), 'ok')
  assert.match(byId(ok.steps).tls.message, /TLSv1\.3 \(STARTTLS\)/)
  assert.match(byId(ok.steps).auth.message, /Logged in as cms@acme\.test with AUTH PLAIN/)
  assert.match(byId(ok.steps).sender.message, /test email shows whether the server accepts cms@acme\.test/)

  const auth = smtpSteps({ ...base, progress: progress({ stage: 'auth', encrypted: true }), error: new SmtpError('SMTP AUTH PLAIN failed: 535 5.7.8 Username and Password not accepted', 535) })
  assert.equal(statuses(auth.steps), 'connect:ok greeting:ok tls:ok auth:fail sender:skipped')
  assert.match(byId(auth.steps).auth.message, /refused the login/)
  assert.match(byId(auth.steps).auth.hint!, /app password/)
  assert.equal(verdictOf(auth.steps), 'fail')

  // Security TLS on port 587: the TCP connection stands, the handshake fails.
  const tls = smtpSteps({ ...base, security: 'tls', progress: progress({ stage: 'tls' }), error: Object.assign(new Error('write EPROTO wrong version number'), { code: 'EPROTO' }) })
  assert.equal(statuses(tls.steps), 'connect:ok tls:fail greeting:skipped auth:skipped sender:skipped')
  assert.match(byId(tls.steps).tls.hint!, /Choose STARTTLS/)

  // A port the hosting provider blocks: the connection never stands.
  const blocked = smtpSteps({ ...base, progress: progress({ stage: 'connect' }), error: Object.assign(new SmtpError('SMTP connect timeout'), { code: 'ETIMEDOUT' }) })
  assert.equal(statuses(blocked.steps), 'connect:fail greeting:skipped tls:skipped auth:skipped sender:skipped')
  assert.equal(byId(blocked.steps).connect.message, 'smtp.acme.test:587 did not answer in time')
  assert.match(byId(blocked.steps).connect.hint!, /probably blocked for outgoing mail/)
  assert.equal(byId(blocked.steps).greeting.message, 'Not checked: an earlier step failed.')

  // No encryption: skipped for a relay on this machine, a warning elsewhere; no login: skipped.
  const local = smtpSteps({ ...base, host: '127.0.0.1', security: 'none', user: null, progress: progress({ stage: 'done' }) })
  assert.equal(statuses(local.steps), 'connect:ok greeting:ok tls:skipped auth:skipped sender:skipped')
  assert.equal(verdictOf(local.steps), 'ok')
  const lan = smtpSteps({ ...base, host: 'relay.lan', security: 'none', user: null, progress: progress({ stage: 'done' }) })
  assert.equal(byId(lan.steps).tls.status, 'warn')
  assert.equal(verdictOf(lan.steps), 'warn')

  // A test email: the sender, the recipients and the message are real steps.
  const sent = smtpSteps({ ...base, send: true, to: ['qa@acme.test'], progress: progress({ stage: 'done', encrypted: true, auth: 'PLAIN', reply: '2.0.0 queued as Q1' }) })
  assert.equal(statuses(sent.steps), 'connect:ok greeting:ok tls:ok auth:ok sender:ok recipients:ok message:ok')
  assert.match(byId(sent.steps).message.message, /queued as Q1/)
  const rcpt = smtpSteps({ ...base, send: true, to: ['gone@acme.test'], progress: progress({ stage: 'recipients', encrypted: true, auth: 'PLAIN' }), error: new SmtpError('SMTP RCPT TO:<gone@acme.test> failed: 550 5.1.1 mailbox unavailable', 550) })
  assert.equal(statuses(rcpt.steps), 'connect:ok greeting:ok tls:ok auth:ok sender:ok recipients:fail message:skipped')
  assert.match(byId(rcpt.steps).recipients.message, /refused the recipient/)
})

test('provider steps: Resend full key (domain verified, pending, unknown), sending-only key, invalid key', () => {
  const list = JSON.stringify({ data: [{ name: 'acme.test', status: 'verified' }, { name: 'pending.test', status: 'pending' }] })
  const verified = providerVerifySteps('resend', { status: 200, text: list }, { from: 'Acme <hello@acme.test>' })
  assert.equal(verified.failure, null)
  assert.equal(statuses(verified.steps), 'key:ok access:ok sender:ok')
  assert.equal(byId(verified.steps).sender.message, 'acme.test is verified with Resend.')
  assert.equal(verified.summary, 'Resend accepted the API key.')

  const pending = providerVerifySteps('resend', { status: 200, text: list }, { from: 'hello@pending.test' })
  assert.equal(byId(pending.steps).sender.status, 'warn')
  assert.match(byId(pending.steps).sender.message, /pending\.test is not verified with Resend yet \(pending\)/)
  assert.equal(verdictOf(pending.steps), 'warn')
  assert.match(pending.summary, /not verified with Resend yet/)
  const unknown = providerVerifySteps('resend', { status: 200, text: list }, { from: 'hello@other.test' })
  assert.match(byId(unknown.steps).sender.message, /other\.test is not a domain of this Resend account/)

  // A sending-only key: GET /domains answers 401 restricted_api_key for a sending-only key. That key is fine.
  const sendOnly = providerVerifySteps('resend', { status: 401, text: '{"statusCode":401,"name":"restricted_api_key","message":"This API key is restricted to only send emails"}' }, { from: 'hello@acme.test' })
  assert.equal(sendOnly.failure, null)
  assert.equal(statuses(sendOnly.steps), 'key:ok access:ok sender:skipped')
  assert.equal(byId(sendOnly.steps).access.message, 'A sending-only key: enough to send; the domain list cannot be read with it.')
  assert.match(byId(sendOnly.steps).sender.message, /a test email proves that Resend accepts acme\.test/)
  assert.equal(verdictOf(sendOnly.steps), 'ok')
  // TES-732: an email the provider accepted from the domain (the email log) proves the sender the key cannot read.
  const proven = providerVerifySteps('resend', { status: 401, text: '{"statusCode":401,"name":"restricted_api_key","message":"This API key is restricted to only send emails"}' }, { from: 'hello@acme.test', provenAt: '2026-12-01T10:00:00.000Z' })
  assert.equal(statuses(proven.steps), 'key:ok access:ok sender:ok')
  assert.equal(byId(proven.steps).sender.message, 'Resend accepted an email from acme.test on 2026-12-01 (the email log).')

  const invalid = providerVerifySteps('resend', { status: 400, text: '{"statusCode":400,"name":"validation_error","message":"API key is invalid"}' }, {})
  assert.equal(statuses(invalid.steps), 'key:fail sender:skipped')
  assert.equal(invalid.failure?.message, 'Resend refused the API key: it is not valid.')
  assert.match(invalid.failure!.hint, /resend\.com → API Keys/)
  assert.equal(invalid.failure?.cause, 'auth_failed')

  const down = providerVerifySteps('resend', { error: 'getaddrinfo ENOTFOUND api.resend.com' })
  assert.equal(statuses(down.steps), 'connect:fail key:skipped sender:skipped')
})

test('provider steps: Mailgun domain state and region, SendGrid scopes, SES sandbox and permissions, Postmark sandbox, Brevo IP', () => {
  const unverified = providerVerifySteps('mailgun', { status: 200, text: '{"domain":{"name":"mg.acme.test","state":"unverified"}}' }, { from: 'cms@mg.acme.test', mailgun: { domain: 'mg.acme.test', region: 'us' } })
  assert.equal(statuses(unverified.steps), 'key:ok sender:warn')
  assert.match(byId(unverified.steps).sender.hint!, /Mailgun → Sending → Domains → mg\.acme\.test/)
  const active = providerVerifySteps('mailgun', { status: 200, text: '{"domain":{"name":"mg.acme.test","state":"active"}}' }, { mailgun: { domain: 'mg.acme.test', region: 'us' } })
  assert.equal(byId(active.steps).sender.status, 'ok')
  const region = providerVerifySteps('mailgun', { status: 404, text: '{"message":"Domain not found"}' }, { mailgun: { domain: 'mg.acme.test', region: 'us' } })
  assert.equal(statuses(region.steps), 'key:ok sender:fail')
  assert.equal(region.failure?.message, 'Mailgun does not know mg.acme.test in the US region.')
  assert.match(region.failure!.hint, /EU region needs that region/)

  const noSend = providerVerifySteps('sendgrid', { status: 200, text: '{"scopes":["user.profile.read"]}' })
  assert.equal(statuses(noSend.steps), 'key:ok access:fail sender:skipped')
  assert.match(noSend.failure!.message, /lacks the Mail Send permission/)
  assert.equal(byId(providerVerifySteps('sendgrid', { status: 200, text: '{"scopes":["mail.send"]}' }).steps).access.status, 'ok')

  const sandbox = providerVerifySteps('ses', { status: 200, text: '{"SendingEnabled":true,"ProductionAccessEnabled":false}' }, { ses: { region: 'eu-central-1' } })
  assert.equal(byId(sandbox.steps).access.status, 'warn')
  assert.match(byId(sandbox.steps).access.message, /SES sandbox in eu-central-1/)
  const denied = providerVerifySteps('ses', { status: 403, text: '{"message":"User: arn:aws:iam::1:user/cms is not authorized to perform: ses:GetAccount"}' }, { ses: { region: 'eu-central-1' } })
  assert.equal(denied.failure, null, 'a key that may send but not read the account is valid')
  assert.equal(statuses(denied.steps), 'key:ok access:warn sender:skipped')
  const badKey = providerVerifySteps('ses', { status: 403, text: '{"message":"The security token included in the request is invalid."}' })
  assert.equal(badKey.failure?.message, 'Amazon SES does not know this access key id.')
  const paused = providerVerifySteps('ses', { status: 200, text: '{"SendingEnabled":false,"ProductionAccessEnabled":true}' }, { ses: { region: 'us-east-1' } })
  assert.equal(statuses(paused.steps), 'key:ok access:fail sender:skipped')

  const pm = providerVerifySteps('postmark', { status: 200, text: '{"Name":"Acme","DeliveryType":"Sandbox"}' })
  assert.equal(statuses(pm.steps), 'key:ok access:warn sender:skipped')
  assert.equal(byId(pm.steps).key.title, 'Server token')
  const pmBad = providerVerifySteps('postmark', { status: 401, text: '{"ErrorCode":10,"Message":"No Account or Server API tokens were supplied in the HTTP headers."}' })
  assert.match(pmBad.failure!.hint, /not the account token/)

  const ip = providerVerifySteps('brevo', { status: 401, text: '{"message":"unrecognised IP address 203.0.113.7","code":"unauthorized"}' })
  assert.equal(ip.failure?.message, 'Brevo refused this server\'s IP address.')
  assert.match(ip.failure!.hint, /Authorised IPs/)

  // An answer nobody translated keeps the provider's message.
  const other = translateProviderError('brevo', 400, '{"message":"Something new went wrong","code":"bad_request"}')
  assert.equal(other.message, 'Brevo answered 400: Something new went wrong')
})

test('test-email steps of a provider: accepted, unverified domain, invalid key; local kinds', () => {
  const ok = providerSendSteps('resend', { ok: true, status: 200, response: '{"id":"re-1"}', id: 're-1' }, { from: 'Acme <hello@acme.test>' })
  assert.equal(statuses(ok), 'key:ok sender:ok message:ok')
  assert.match(byId(ok).message.message, /accepted the message \(re-1\)/)
  const domain = providerSendSteps('resend', { ok: false, status: 403, response: '{"statusCode":403,"name":"validation_error","message":"The pending.test domain is not verified. Please, add and verify your domain on https://resend.com/domains"}' }, { from: 'hello@pending.test' })
  assert.equal(statuses(domain), 'key:ok sender:fail message:skipped')
  assert.equal(byId(domain).sender.message, 'pending.test is not verified with Resend.')
  const key = providerSendSteps('sendgrid', { ok: false, status: 401, response: '{"errors":[{"message":"The provided authorization grant is invalid, expired, or revoked"}]}' })
  assert.equal(statuses(key), 'key:fail sender:skipped message:skipped')
  const net = providerSendSteps('postmark', { ok: false, error: 'connect ECONNREFUSED' })
  assert.equal(statuses(net), 'connect:fail key:skipped sender:skipped message:skipped')
  assert.equal(statuses(localSteps('capture')), 'local:ok')
  assert.match(localSteps('log', 'send')[0].message, /server log/)
})

// ------------------------------------------------------------------------------------------------ routes
const smtp = { user: 'mailer', pass: 'right-password-123', rcpt: '250 ok', messages: 0 }
const server = createNetServer((sock: Socket) => {
  let buf = '', data = false
  const send = (s: string) => sock.write(s + '\r\n')
  send('220 fake.test ESMTP')
  sock.on('data', (chunk) => {
    buf += chunk.toString('latin1')
    let i: number
    while ((i = buf.indexOf('\r\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 2)
      if (data) { if (line === '.') { data = false; smtp.messages++; send('250 2.0.0 queued as Q1') } continue }
      const verb = line.split(' ')[0].toUpperCase()
      if (verb === 'EHLO') sock.write('250-fake.test\r\n250 AUTH PLAIN LOGIN\r\n')
      else if (verb === 'AUTH') {
        const [, u, p] = Buffer.from(line.split(' ')[2] ?? '', 'base64').toString().split('\0')
        send(u === smtp.user && p === smtp.pass ? '235 2.7.0 ok' : '535 5.7.8 Username and Password not accepted')
      } else if (verb === 'MAIL') send('250 ok')
      else if (verb === 'RCPT') send(smtp.rcpt)
      else if (verb === 'DATA') { data = true; send('354 go') }
      else if (verb === 'QUIT') { send('221 bye'); sock.end() }
      else send('502 5.5.1 unknown command')
    }
  })
  sock.on('error', () => {})
})
await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
const PORT = (server.address() as AddressInfo).port

const mock = createHttpServer((req, res) => {
  res.setHeader('content-type', 'application/json')
  const auth = String(req.headers.authorization ?? '')
  let body = ''
  req.on('data', (c) => { body += c })
  req.on('end', () => {
    if (req.url === '/domains') {
      if (auth === 'Bearer re_full_key_0123456789') { res.end(JSON.stringify({ data: [{ name: 'acme.test', status: 'verified' }, { name: 'pending.test', status: 'pending' }] })); return }
      if (auth === 'Bearer re_send_only_0123456789') { res.statusCode = 401; res.end('{"statusCode":401,"name":"restricted_api_key","message":"This API key is restricted to only send emails"}'); return }
      res.statusCode = 400; res.end('{"statusCode":400,"name":"validation_error","message":"API key is invalid"}'); return
    }
    if (req.url === '/emails') {
      if (/pending\.test/.test(body)) { res.statusCode = 403; res.end('{"statusCode":403,"name":"validation_error","message":"The pending.test domain is not verified. Please, add and verify your domain on https://resend.com/domains"}'); return }
      res.end('{"id":"re-1"}'); return
    }
    res.statusCode = 404; res.end('{}')
  })
})
await new Promise<void>((r) => mock.listen(0, '127.0.0.1', () => r()))
process.env.SEPARE_TEST_EMAIL_API_URL = `http://127.0.0.1:${(mock.address() as AddressInfo).port}`

const h = await securityHarness({ publicUrl: 'http://localhost:4496' })
const { app, pid } = h
after(() => { server.close(); mock.close(); h.cleanup() })
const step = { currentPassword: 'owner-password-1' } // TES-537: the owner changes the server's email with a step-up
const smtpInstance = (o: Record<string, unknown> = {}) => ({ kind: 'smtp', fromAddress: 'cms@acme.test', smtp: { host: '127.0.0.1', port: PORT, security: 'none', username: smtp.user, password: smtp.pass, timeoutSeconds: 3, ...o } })
const smtpProject = (o: Record<string, unknown> = {}) => ({ provider: 'smtp', from: 'Acme <cms@acme.test>', smtp: { host: '127.0.0.1', port: PORT, user: smtp.user, pass: smtp.pass, requireTls: false, ...o } })

test('server: the check answers steps and a verdict; a failure carries details.steps; a sending-only Resend key passes', async () => {
  const ok = await h.call('PATCH', '/v1/instance/email', { body: { ...smtpInstance(), dryRun: true, verify: true, ...step } })
  assert.equal(ok.status, 200, ok.text)
  assert.equal(ok.json.verify.status, 'ok')
  assert.equal(statuses(ok.json.verify.steps), 'connect:ok greeting:ok tls:skipped auth:ok sender:skipped')
  assert.match(ok.json.verify.summary, /logged in with AUTH PLAIN/)
  assert.ok(Array.isArray(ok.json.verify.transcript) && ok.json.verify.transcript.length > 0, 'the transcript stays')

  const bad = await h.call('PATCH', '/v1/instance/email', { body: { ...smtpInstance({ password: 'wrong-password' }), dryRun: true, verify: true, ...step } })
  assert.equal(bad.status, 422, bad.text)
  const d = bad.json.error.details
  assert.equal(d.stage, 'auth') // kept as it was
  assert.equal(d.cause, 'auth_failed')
  assert.ok(d.transcript.length > 0 && d.response)
  assert.equal(statuses(d.steps), 'connect:ok greeting:ok tls:skipped auth:fail sender:skipped')
  assert.equal(byId(d.steps).auth.message, bad.json.error.message)
  assert.equal(byId(d.steps).auth.hint, bad.json.error.hint)

  const blocked = await h.call('PATCH', '/v1/instance/email', { body: { ...smtpInstance({ port: 1 }), dryRun: true, verify: true, ...step } })
  assert.equal(blocked.status, 422)
  assert.equal(byId(blocked.json.error.details.steps).connect.status, 'fail')
  // TLS from the first byte against a server that speaks plain SMTP: connected, then the handshake fails.
  const tls = await h.call('PATCH', '/v1/instance/email', { body: { ...smtpInstance({ security: 'tls' }), dryRun: true, verify: true, ...step } })
  assert.equal(tls.status, 422, tls.text)
  assert.equal(tls.json.error.details.stage, 'tls')
  assert.equal(statuses(tls.json.error.details.steps), 'connect:ok tls:fail greeting:skipped auth:skipped sender:skipped')

  const resend = (key: string, from = 'cms@acme.test') => h.call('PATCH', '/v1/instance/email', { body: { kind: 'resend', fromAddress: from, resend: { apiKey: key }, dryRun: true, verify: true, ...step } })
  const sendOnly = await resend('re_send_only_0123456789')
  assert.equal(sendOnly.status, 200, sendOnly.text)
  assert.equal(sendOnly.json.verify.status, 'ok', 'a sending-only key is a working key')
  assert.equal(statuses(sendOnly.json.verify.steps), 'key:ok access:ok sender:skipped')
  assert.match(sendOnly.json.verify.transcript.join('\n'), /restricted_api_key/, 'the raw answer stays in the transcript')
  const full = await resend('re_full_key_0123456789')
  assert.equal(statuses(full.json.verify.steps), 'key:ok access:ok sender:ok')
  const pending = await resend('re_full_key_0123456789', 'cms@pending.test')
  assert.equal(pending.status, 200, 'an unverified domain is a warning: the key works')
  assert.equal(pending.json.verify.status, 'warn')
  assert.equal(byId(pending.json.verify.steps).sender.status, 'warn')
  const wrong = await resend('re_wrong_key_0123456789')
  assert.equal(wrong.status, 422)
  assert.equal(wrong.json.error.code, 'email_transport_invalid')
  assert.equal(wrong.json.error.message, 'Resend refused the API key: it is not valid.')
  assert.equal(statuses(wrong.json.error.details.steps), 'key:fail sender:skipped')
  assert.ok(!wrong.text.includes('re_wrong_key_0123456789'))

  // The dev inbox: one step.
  const local = await h.call('PATCH', '/v1/instance/email', { body: { kind: 'capture', dryRun: true, verify: true, ...step } })
  assert.equal(statuses(local.json.verify.steps), 'local:ok')

  // The server's test email answers its steps too.
  const before = smtp.messages
  const sent = await h.call('PATCH', '/v1/instance/email', { body: { ...smtpInstance(), dryRun: true, testTo: 'qa@acme.test', ...step } })
  assert.equal(sent.status, 200, sent.text)
  assert.equal(statuses(sent.json.test.steps), 'connect:ok greeting:ok tls:skipped auth:ok sender:ok recipients:ok message:ok')
  assert.equal(smtp.messages, before + 1)
})

test('project: PATCH …/email with dryRun and verify checks without saving; verify on a save refuses a failed check', async () => {
  const P = `/v1/projects/${pid}/email`
  const dry = await h.call('PATCH', P, { body: { ...smtpProject(), dryRun: true, verify: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.dryRun, true)
  assert.equal(dry.json.preview.settings.provider, 'smtp')
  assert.equal(dry.json.settings.provider, 'inherit', 'a dry run saves nothing')
  assert.equal(dry.json.verify.status, 'ok')
  assert.equal(statuses(dry.json.verify.steps), 'connect:ok greeting:ok tls:skipped auth:ok sender:skipped')
  assert.ok(!dry.text.includes(smtp.pass))

  const bad = await h.call('PATCH', P, { body: { ...smtpProject({ pass: 'wrong-password' }), verify: true } })
  assert.equal(bad.status, 422, bad.text)
  assert.equal(bad.json.error.code, 'email_transport_invalid')
  assert.equal(byId(bad.json.error.details.steps).auth.status, 'fail')
  assert.equal((await h.call('GET', P)).json.settings.provider, 'inherit', 'a failed check saves nothing')

  const missing = await h.call('PATCH', P, { body: { provider: 'resend', from: 'hello@acme.test', dryRun: true, verify: true } })
  assert.equal(missing.status, 422)
  assert.equal(missing.json.error.code, 'invalid_email_settings')
  assert.deepEqual(missing.json.error.details.missing, ['resend.apiKey'])

  // Saved with verify (the inline password is used once for the check and once for the save).
  const saved = await h.call('PATCH', P, { body: { ...smtpProject(), verify: true } })
  assert.equal(saved.status, 200, saved.text)
  assert.equal(saved.json.settings.provider, 'smtp')
  assert.equal(saved.json.secrets['smtp.pass'].set, true)
  assert.equal(saved.json.verify.status, 'ok')
  // Check connection on the saved transport: an empty change.
  const check = await h.call('PATCH', P, { body: { dryRun: true, verify: true } })
  assert.equal(check.status, 200, check.text)
  assert.equal(byId(check.json.verify.steps).auth.status, 'ok')

  // A Resend key with a domain that is not verified: the check warns; the test email fails at the sender.
  const rd = await h.call('PATCH', P, { body: { provider: 'resend', from: 'Acme <hello@pending.test>', resend: { apiKey: 're_full_key_0123456789' }, dryRun: true, verify: true } })
  assert.equal(rd.json.verify.status, 'warn', rd.text)
  const owner = app.admin.members(pid)[0].email
  const t = await h.call('POST', `/v1/projects/${pid}/email/test`, { body: { to: owner, settings: { provider: 'resend', from: 'Acme <hello@pending.test>', resend: { apiKey: 're_full_key_0123456789' } } } })
  assert.equal(t.status, 200, t.text)
  assert.equal(t.json.ok, false)
  assert.equal(statuses(t.json.steps), 'key:ok sender:fail message:skipped')
  assert.equal(byId(t.json.steps).sender.message, 'pending.test is not verified with Resend.')

  // The saved SMTP transport: a refused recipient fails at that step.
  smtp.rcpt = '550 5.1.1 mailbox unavailable'
  try {
    const r = await h.call('POST', `/v1/projects/${pid}/email/test`, { body: { to: owner } })
    assert.equal(r.json.ok, false)
    assert.equal(statuses(r.json.steps), 'connect:ok greeting:ok tls:skipped auth:ok sender:ok recipients:fail message:skipped')
  } finally { smtp.rcpt = '250 ok' }

  // Inherit: nothing of the project's own to check.
  await h.call('PATCH', P, { body: { provider: 'inherit' } })
  const inh = await h.call('PATCH', P, { body: { dryRun: true, verify: true } })
  assert.equal(inh.status, 200, inh.text)
  assert.equal(statuses(inh.json.verify.steps), 'inherit:skipped')
})

test('project: the check needs email:manage (a reader is refused; the check never runs)', async () => {
  // A token is an agent: the transport is Studio only for it, whatever its permissions.
  const reader = await h.token(['content:read', 'email:read'])
  const r = await h.call('PATCH', `/v1/projects/${pid}/email`, { token: reader, body: { ...smtpProject(), dryRun: true, verify: true } })
  assert.equal(r.status, 403, r.text)
  assert.equal(r.json.error.code, 'studio_only')
  // A person without email:manage is refused by the permission.
  const viewer = await h.member('email-viewer@sec.test', 'viewer')
  const v = await h.call('PATCH', `/v1/projects/${pid}/email`, { cookie: viewer.cookie, csrf: viewer.csrf, body: { ...smtpProject(), dryRun: true, verify: true } })
  assert.equal(v.status, 403, v.text)
  assert.equal(v.json.error.code, 'forbidden')
})

test('organization: a test through the server\'s transport gives an organization administrator the outcome, not the server\'s steps', async () => {
  const oid = app.admin.project(pid)!.organizationId!
  const orgToken = (await h.call('POST', `/v1/organizations/${oid}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'robot', role: 'administrator' } })).json.secret as string
  // The server's transport is the SMTP setting of the first test; organization tokens are not instance admins.
  await h.call('PATCH', '/v1/instance/email', { body: { ...smtpInstance(), verify: true, ...step } })
  const r = await h.call('POST', `/v1/organizations/${oid}/email/test`, { token: orgToken, body: { to: 'qa@acme.test' } })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.through, 'server')
  assert.equal(statuses(r.json.steps), 'send:ok')
  assert.ok(!JSON.stringify(r.json.steps).includes('127.0.0.1'), 'the server\'s host stays with instance admins')
})

test('MCP: update_settings section email refuses the transport (Studio only, the dry run too); send_test_email answers steps', async () => {
  let id = 0
  const rpc = async (token: string, method: string, params?: unknown) => (await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++id, method, params } })).json
  const tool = async (token: string, name: string, args: Record<string, unknown>) => {
    const r = await rpc(token, 'tools/call', { name, arguments: args })
    if (r.error) return { ok: false, data: r.error }
    const parsed = JSON.parse(r.result.content[0].text)
    return { ok: !r.result.isError, data: r.result.isError ? parsed.error : parsed }
  }
  const admin = await h.token(['admin'])
  const about = await tool(admin, 'get_settings', { section: 'email', about: true })
  assert.equal(about.data.sections.email.dryRun, true)
  assert.match(about.data.sections.email.about, /steps/)
  // The transport and its check are a person's (the steps over HTTP: the tests above).
  for (const value of [{ ...smtpProject({ pass: 'wrong-password' }), verify: true }, { ...smtpProject(), verify: true }]) {
    const dry = await tool(admin, 'update_settings', { section: 'email', dryRun: true, value })
    assert.equal(dry.ok, false)
    assert.equal(dry.data.code, 'studio_only', JSON.stringify(dry.data))
    assert.match(dry.data.details.url, new RegExp(`/admin/p/${pid}/production/settings/email$`))
  }
  const tools = (await rpc(admin, 'tools/list')).result.tools as { name: string; description: string }[]
  assert.match(tools.find((t) => t.name === 'send_test_email')!.description, /steps/)
  const owner = app.admin.members(pid)[0].email
  const sent = await tool(admin, 'send_test_email', { recipient: owner, confirm: true, settings: { provider: 'capture' } })
  assert.equal(sent.ok, true, JSON.stringify(sent.data))
  assert.equal(statuses(sent.data.steps), 'local:ok')
})

test('TES-732: the sender is proven by an accepted email of the same level, provider and domain, within 30 days', () => {
  const row = (id: string, o: { projectId?: string | null; status?: string; from?: string; provider?: string; level?: string; sentAt?: string; organizationId?: string | null }) =>
    app.email.store.insertMessage({ id, projectId: o.projectId ?? null, status: (o.status ?? 'sent') as never, source: 'test', ref: null, tag: null, idempotencyKey: null, from: o.from ?? 'Acme <hello@proof.test>', replyTo: null,
      to: ['a@x.test'], originalTo: null, subject: 's', body: null, provider: o.provider ?? 'resend', providerMessageId: null, attempts: 1, nextAttemptAt: null, leaseUntil: null, error: null, transcript: null,
      sensitive: false, createdAt: o.sentAt ?? nowIso(), sentAt: o.sentAt ?? nowIso(), level: (o.level ?? 'project') as never, organizationId: o.organizationId ?? null })
  const db = app.admin.db
  const project = { level: 'project' as const, projectId: pid }
  assert.equal(senderProvenAt(db, project, 'resend', 'proof.test'), null)
  row('eml_p_failed', { projectId: pid, status: 'failed' })
  row('eml_p_other_domain', { projectId: pid, from: 'hello@notproof.test' })
  row('eml_p_other_provider', { projectId: pid, provider: 'postmark' })
  row('eml_p_inherited', { projectId: pid, level: 'server' }) // sent through the server's transport: says nothing about the project's key
  row('eml_p_old', { projectId: pid, sentAt: new Date(Date.now() - 40 * 86_400_000).toISOString() })
  assert.equal(senderProvenAt(db, project, 'resend', 'proof.test'), null)
  const at = new Date(Date.now() - 86_400_000).toISOString()
  row('eml_p_good', { projectId: pid, status: 'delivered', sentAt: at })
  assert.equal(senderProvenAt(db, project, 'resend', 'proof.test'), at)
  assert.equal(senderProvenAt(db, project, 'resend', 'PROOF.test'), at)
  assert.equal(senderProvenAt(db, project, 'resend', null), null)
  assert.equal(senderProvenAt(db, { level: 'project', projectId: 'other' }, 'resend', 'proof.test'), null)
  assert.notEqual(senderProvenAt(db, { level: 'server' }, 'resend', 'proof.test'), null) // the inherited one
})
