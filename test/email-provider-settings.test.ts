// The rules email settings share on the three levels (server, organization, project): src/email/provider-settings.ts.
// Credentials take no line breaks and no environment references, and an SMTP host is never a link-local address, also
// where private networks are allowed. Settings stored before a rule existed still load.
process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-for-automation-secrets-0123'
delete process.env.SEPARE_ALLOW_PRIVATE_NETWORK
import './all-modules.ts' // optional modules are off by default; this file runs with every module on
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { encryptSecret } from '../src/lib/secrets.ts'

// A loopback site address: private networks are allowed for organizations and projects too.
const h = await securityHarness({ publicUrl: 'http://localhost:4496' })
const { app, pid } = h
after(() => h.cleanup())
const org = app.identity.orgs.ofProject(pid)!
const stepUp = { currentPassword: 'owner-password-1' } // a change of the server's transport asks for it

/** One level: its route, a complete SMTP setting and a complete Resend setting. */
const LEVELS = [
  { level: 'server', path: '/v1/instance/email', pass: 'password', smtp: { ...stepUp, kind: 'smtp', fromAddress: 'cms@acme.test' }, resend: { ...stepUp, kind: 'resend', fromAddress: 'cms@acme.test' } },
  { level: 'organization', path: `/v1/organizations/${org}/email`, pass: 'password', smtp: { kind: 'smtp', fromAddress: 'web@acme.test' }, resend: { kind: 'resend', fromAddress: 'web@acme.test' } },
  { level: 'project', path: `/v1/projects/${pid}/email`, pass: 'pass', smtp: { provider: 'smtp', from: 'hello@acme.test' }, resend: { provider: 'resend', from: 'hello@acme.test' } },
] as const
const refused = async (path: string, body: unknown, field: string) => {
  const before = JSON.stringify((await h.call('GET', path)).json.settings)
  for (const dryRun of [true, false]) {
    const r = await h.call('PATCH', path, { body: { ...(body as object), dryRun } })
    assert.equal(r.status, 422, `${path} dryRun ${dryRun}: ${r.text}`)
    assert.equal(r.json.error.code, 'invalid_email_settings')
    assert.equal(r.json.error.details.field, field)
    assert.ok(r.json.error.hint)
  }
  assert.equal(JSON.stringify((await h.call('GET', path)).json.settings), before, 'nothing was saved')
}

for (const l of LEVELS) {
  test(`${l.level}: a credential with a line break is refused, inline and in secrets`, async () => {
    for (const bad of ['re_key_0123456789\r\nX-Injected: 1', 're_key_0123456789\nX-Injected: 1', 're_key_0123456789\r']) {
      await refused(l.path, { ...l.resend, resend: { apiKey: bad } }, 'secrets.resend.apiKey')
      await refused(l.path, { ...l.resend, secrets: { 'resend.apiKey': bad } }, 'secrets.resend.apiKey')
      await refused(l.path, { ...l.smtp, smtp: { host: 'smtp.acme.test', [l.pass]: bad } }, `secrets.smtp.${l.pass}`)
    }
  })

  test(`${l.level}: an environment reference is refused as a credential, whoever sends it`, async () => {
    for (const ref of ['env:SMTP_PASSWORD', 'env:SEPARE_SECRET_KEY', ' env:HOME', 'env:']) {
      await refused(l.path, { ...l.smtp, smtp: { host: 'smtp.acme.test', [l.pass]: ref } }, `secrets.smtp.${l.pass}`)
      await refused(l.path, { ...l.resend, secrets: { 'resend.apiKey': ref } }, 'secrets.resend.apiKey')
    }
    const r = await h.call('PATCH', l.path, { body: { ...l.resend, resend: { apiKey: 'env:RESEND_KEY' } } })
    assert.match(r.json.error.message, /environment references/)
    assert.match(r.json.error.hint, /Paste the value/)
    // A value that only contains the word is a password like any other.
    const ok = await h.call('PATCH', l.path, { body: { ...l.smtp, smtp: { host: 'smtp.acme.test', [l.pass]: 'my-env:password' }, dryRun: true } })
    assert.equal(ok.status, 200, ok.text)
  })

  test(`${l.level}: a link-local SMTP host is refused where private networks are allowed`, async () => {
    for (const host of ['169.254.169.254', '[fe80::1]', 'fd00:ec2::254', '::ffff:169.254.169.254', '0.0.0.0']) {
      await refused(l.path, { ...l.smtp, smtp: { host } }, 'smtp.host')
    }
    const relay = await h.call('PATCH', l.path, { body: { ...l.smtp, smtp: { host: '10.0.0.5' }, dryRun: true } })
    assert.equal(relay.status, 200, relay.text)
    // A name that resolves to one is refused when it connects (a decimal IPv4 address goes through the resolver, without a network).
    const named = await h.call('PATCH', l.path, { body: { ...l.smtp, smtp: { host: '2852039166' }, dryRun: true, verify: true } })
    assert.equal(named.status, 422, named.text)
    assert.equal(named.json.error.code, 'email_transport_invalid')
    assert.equal(named.json.error.details.cause, 'private_address', named.text)
    assert.match(named.json.error.hint, /never reachable/, 'allowing private networks would not help')
  })
}

test('settings stored before these rules load and read as they are; a link-local host is never connected to', async () => {
  const at = '2026-01-01T00:00:00.000Z'
  const secret = (v: string) => ({ value: encryptSecret(v), hint: null, updatedAt: at })
  app.email.store.saveSettings(pid, { provider: 'smtp', from: 'a@acme.test', smtp: { host: '169.254.169.254', port: 25 } }, { 'smtp.pass': secret('env:OLD\nx') }, null)
  const P = LEVELS[2].path
  const view = await h.call('GET', P)
  assert.equal(view.status, 200, view.text)
  assert.equal(view.json.settings.smtp.host, '169.254.169.254')
  assert.equal(view.json.secrets['smtp.pass'].set, true)
  assert.match(view.json.problem.message, /link-local/)
  const sent = await app.email.test(pid, { to: 'qa@acme.test' }, null)
  assert.equal(sent.error?.code, 'email_host_blocked')
  assert.doesNotMatch(sent.error!.hint!, /SEPARE_ALLOW_PRIVATE_NETWORK/)
  // Another field can still change, and so can the host.
  assert.equal((await h.call('PATCH', P, { body: { rateLimitPerHour: 400 } })).status, 200)
  assert.equal((await h.call('PATCH', P, { body: { provider: 'inherit', smtp: { host: null } } })).status, 200)

  // The server: an IPv6 spelling of the metadata address.
  const S = LEVELS[0].path
  app.admin.settings.set('instance.email', { settings: { kind: 'smtp', fromAddress: 'cms@acme.test', smtp: { host: '::ffff:169.254.169.254' } }, secrets: { 'smtp.password': secret('env:OLD') }, updatedAt: at, updatedBy: null })
  app.identity.mailer.refresh?.()
  const server = await h.call('GET', S)
  assert.equal(server.status, 200, server.text)
  assert.equal(server.json.settings.smtp.host, '::ffff:169.254.169.254')
  assert.equal(server.json.secrets['smtp.password'].set, true)
  assert.equal(server.json.problem.code, 'email_host_blocked')
  const kept = await h.call('PATCH', S, { body: { ...stepUp, fromName: 'Acme' } })
  assert.equal(kept.status, 422, kept.text)
  assert.equal(kept.json.error.details.field, 'smtp.host')
  assert.equal((await h.call('PATCH', S, { body: { ...stepUp, smtp: { host: 'smtp.acme.test', password: 'new-password' } } })).status, 200)
  assert.equal((await h.call('DELETE', S, { body: stepUp })).status, 200)
})
