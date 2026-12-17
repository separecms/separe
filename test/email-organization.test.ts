// 0.22 (WS-GG, TES-333): an email transport per organization (src/email/organization.ts). Precedence (project, then
// organization, then server; organization invitations through the organization, other account email through the
// server), sealed write-only credentials, the SSRF rule for organization administrators (public SMTP hosts only, unlike
// Server admin › Email), permission denials (member, developer, another organization, project admin, tokens), verify against
// a fake SMTP server written with node:net, the server's lock (Server admin › Email), suspended organizations, the log level, call_api and
// the MCP tools.
process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-for-automation-secrets-0123'
delete process.env.SEPARE_ALLOW_PRIVATE_NETWORK
import './all-modules.ts' // optional modules are off by default; this file runs with every module on
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer as createNetServer, type Socket, type AddressInfo } from 'node:net'
import { securityHarness } from './security-helpers.ts'
import { runDoctor } from '../src/setup/doctor.ts'
import { hashPassword } from '../src/auth/password.ts'
import { resetEmail } from '../src/email/templates.ts'
import { emailService } from '../src/email/service.ts'
import { organizationNet, organizationEmailLock } from '../src/email/organization.ts'
import { guardedLookup } from '../src/lib/outbound.ts'
import { needsConfirm, parseCall } from '../src/mcp/api.ts'

// ------------------------------------------------------------------------------------------------ fake SMTP server
const smtp = { user: 'agency', pass: 'agency-smtp-password-42', messages: [] as { from: string; to: string[]; data: string }[] }
const server = createNetServer((sock: Socket) => {
  let buf = '', data = false, from = '', to: string[] = [], body: string[] = []
  const send = (s: string) => sock.write(s + '\r\n')
  send('220 agency.test ESMTP')
  sock.on('data', (chunk) => {
    buf += chunk.toString('latin1')
    let i: number
    while ((i = buf.indexOf('\r\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 2)
      if (data) { if (line === '.') { data = false; smtp.messages.push({ from, to, data: body.join('\r\n') }); body = []; send('250 2.0.0 queued as A1') } else body.push(line); continue }
      const verb = line.split(' ')[0].toUpperCase()
      if (verb === 'EHLO') sock.write('250-agency.test\r\n250 AUTH PLAIN LOGIN\r\n')
      else if (verb === 'AUTH') {
        const [, u, p] = Buffer.from(line.split(' ')[2] ?? '', 'base64').toString().split('\0')
        send(u === smtp.user && p === smtp.pass ? '235 2.7.0 ok' : '535 5.7.8 Username and Password not accepted')
      } else if (verb === 'MAIL') { from = /<(.*)>/.exec(line)?.[1] ?? ''; to = []; send('250 ok') }
      else if (verb === 'RCPT') { to.push(/<(.*)>/.exec(line)![1]); send('250 ok') }
      else if (verb === 'DATA') { data = true; send('354 go') }
      else if (verb === 'QUIT') { send('221 bye'); sock.end() }
      else send('502 5.5.1 unknown command')
    }
  })
  sock.on('error', () => {})
})
await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
const PORT = (server.address() as AddressInfo).port

// publicUrl cms.test (not loopback): private networks are not allowed unless SEPARE_ALLOW_PRIVATE_NETWORK says so.
const h = await securityHarness()
const { app, call, pid } = h
after(() => { server.close(); h.cleanup() })
const svc = emailService(app)
const PW = 'member-password-1'
const pwHash = await hashPassword(PW)
type Session = { cookie: string; csrf: string }
const as = (s: Session) => ({ cookie: s.cookie, csrf: s.csrf })
async function person(email: string): Promise<Session & { id: string }> {
  const u = app.admin.createUser({ email, name: email.split('@')[0], passwordHash: pwHash, status: 'active' })
  const s = await h.login(email, PW)
  return { id: u.id, cookie: s.cookie, csrf: s.csrf }
}
const withEnv = async (vars: Record<string, string>, fn: () => Promise<void>) => {
  const prev = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]))
  Object.assign(process.env, vars)
  try { await fn() } finally { for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v } }
}
const allowPrivate = (fn: () => Promise<void>) => withEnv({ SEPARE_ALLOW_PRIVATE_NETWORK: '1' }, fn)
const smtpBody = (o: Record<string, unknown> = {}) => ({ kind: 'smtp', fromName: 'Acme Agency', fromAddress: 'web@acme.test', smtp: { host: '127.0.0.1', port: PORT, security: 'none', username: smtp.user, password: smtp.pass, timeoutSeconds: 3, ...o } })
let rpcId = 0
const tool = async (token: string, name: string, args: Record<string, unknown> = {}) => {
  const r = (await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } } })).json
  const text = r.result?.content?.[0]?.text
  let data: any
  try { data = JSON.parse(text) } catch { data = text }
  return { ok: !r.result?.isError && !r.error, data, raw: r }
}

// Organization Acme with an administrator, a developer, a member, a project and tokens; organization Other beside it.
const admin = await person('ada@acme.test')
const dev = await person('dev@acme.test')
const mem = await person('mem@acme.test')
const outsider = await person('olga@other.test')
const acme = (await call('POST', '/v1/organizations', { body: { currentPassword: 'owner-password-1', name: 'Acme', administratorEmail: 'ada@acme.test' } })).json.organization.id as string
const other = (await call('POST', '/v1/organizations', { body: { currentPassword: 'owner-password-1', name: 'Other', administratorEmail: 'olga@other.test' } })).json.organization.id as string
for (const [u, role] of [[dev, 'developer'], [mem, 'member']] as const) assert.equal((await call('POST', `/v1/organizations/${acme}/members`, { body: { currentPassword: 'owner-password-1', email: u === dev ? 'dev@acme.test' : 'mem@acme.test', role } })).status, 201)
const proj = (await call('POST', `/v1/organizations/${acme}/projects`, { ...as(admin), body: { name: 'Acme site' } })).json.project.id as string
const own = (await call('POST', `/v1/organizations/${acme}/projects`, { ...as(admin), body: { name: 'Acme own transport' } })).json.project.id as string
const adminToken = (await call('POST', `/v1/organizations/${acme}/tokens`, { ...as(admin), body: { currentPassword: 'member-password-1', label: 'agent', role: 'administrator' } })).json.secret as string
const devToken = (await call('POST', `/v1/organizations/${acme}/tokens`, { ...as(admin), body: { currentPassword: 'member-password-1', label: 'dev agent', role: 'developer' } })).json.secret as string
const E = `/v1/organizations/${acme}/email`

test('default: no organization transport; projects inherit the server default; the view says so', async () => {
  const r = await call('GET', E, as(admin))
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.source, 'none')
  assert.equal(r.json.locked, false)
  assert.equal(r.json.effective.level, 'server')
  assert.match(r.json.effective.label, /^Server default \(/)
  assert.equal(r.json.invitations.level, 'server')
  assert.deepEqual(r.json.kinds.map((k: any) => k.id), ['smtp', 'resend', 'postmark', 'ses', 'mailgun', 'sendgrid', 'brevo'])
  assert.equal(r.json.privateNetwork, false)
  assert.deepEqual(r.json.projects.map((p: any) => [p.name, p.uses]).sort(), [['Acme own transport', 'server'], ['Acme site', 'server']])
  const ps = await call('GET', `/v1/projects/${proj}/email`, as(admin))
  assert.equal(ps.json.inherits.level, 'server')
  assert.match(ps.json.inherits.label, /^Server default/)
  // A test email while the organization inherits: through the server's transport, nothing saved, logged with the organization.
  const t = await call('POST', `${E}/test`, { ...as(admin), body: { to: 'qa@acme.test' } })
  assert.equal(t.status, 200, t.text)
  assert.equal(t.json.through, 'server')
  assert.deepEqual(t.json.message.to, ['qa@acme.test'])
  assert.deepEqual(t.json.transcript, [], 'the conversation with the server transport stays with instance admins')
  assert.equal((await call('GET', E, as(admin))).json.source, 'none')
  assert.equal((await call('POST', `${E}/test`, { ...as(admin), body: { to: 'nope' } })).json.error.code, 'invalid_email')
  // Without an address: the caller's own.
  const mine = await call('POST', `${E}/test`, { ...as(admin), body: {} })
  assert.deepEqual(mine.json.message?.to, ['ada@acme.test'], mine.text)
})

test('SSRF: organization administrators may not point SMTP at private hosts (unlike Server admin › Email) unless SEPARE_ALLOW_PRIVATE_NETWORK', async () => {
  assert.equal(organizationNet(app).lookup, guardedLookup, 'every connection resolves through the SSRF guard')
  for (const host of ['127.0.0.1', '10.0.0.5', '192.168.1.10', 'localhost', 'mail.localhost', '[::1]', '169.254.169.254']) {
    const r = await call('PATCH', E, { ...as(admin), body: smtpBody({ host }) })
    assert.equal(r.status, 422, `${host}: ${r.text}`)
    assert.ok(['email_host_blocked', 'invalid_email_settings'].includes(r.json.error.code), r.text)
    assert.equal(r.json.error.details.field, 'smtp.host')
    assert.ok(r.json.error.hint)
  }
  const blocked = await call('PATCH', E, { ...as(admin), body: { ...smtpBody(), dryRun: true, verify: true } })
  assert.equal(blocked.json.error.code, 'email_host_blocked')
  assert.match(blocked.json.error.hint, /SEPARE_ALLOW_PRIVATE_NETWORK/)
  // The instance admin's Server admin › Email allows a relay on a private network.
  const inst = await call('PATCH', '/v1/instance/email', { body: { ...smtpBody(), dryRun: true } })
  assert.equal(inst.status, 200, inst.text)
  // A self-hosted server may allow private networks for everyone.
  await allowPrivate(async () => {
    assert.equal(organizationNet(app).lookup, undefined)
    const ok = await call('PATCH', E, { ...as(admin), body: { ...smtpBody(), dryRun: true } })
    assert.equal(ok.status, 200, ok.text)
    assert.equal(ok.json.dryRun, true)
    assert.equal(ok.json.source, 'none', 'a dry run saves nothing')
  })
  // A host saved while private networks were allowed is refused at send time once they are not.
  await allowPrivate(async () => { assert.equal((await call('PATCH', E, { ...as(admin), body: smtpBody() })).status, 200) })
  const before = smtp.messages.length
  const r = await svc.send({ projectId: proj, source: 'plugin', message: { to: 'reader@x.test', subject: 'Blocked', text: 'x' } })
  assert.equal(r.status, 'failed')
  assert.equal(r.error?.code, 'email_host_blocked')
  assert.equal(smtp.messages.length, before, 'nothing reached the private host')
  const v = await call('GET', E, as(admin))
  assert.equal(v.json.problem.code, 'email_host_blocked')
  assert.equal((await call('DELETE', E, as(admin))).status, 200)
})

test('verify against a fake SMTP server: success and auth failure; failures save nothing', async () => {
  await allowPrivate(async () => {
    const ok = await call('PATCH', E, { ...as(admin), body: { ...smtpBody(), dryRun: true, verify: true } })
    assert.equal(ok.status, 200, ok.text)
    assert.equal(ok.json.verify.ok, true)
    assert.match(ok.json.verify.summary, /logged in with AUTH PLAIN/)
    assert.ok(!ok.text.includes(smtp.pass))
    assert.equal(ok.json.source, 'none')
    const auth = await call('PATCH', E, { ...as(admin), body: { ...smtpBody({ password: 'wrong-password' }), verify: true } })
    assert.equal(auth.status, 422, auth.text)
    assert.equal(auth.json.error.code, 'email_transport_invalid')
    assert.equal(auth.json.error.details.stage, 'auth')
    assert.ok(!auth.text.includes('wrong-password'))
    assert.equal((await call('GET', E, as(admin))).json.source, 'none', 'nothing saved')
  })
  // Validation: kinds the organization cannot use, a missing sender, incomplete settings.
  for (const [body, field] of [[{ kind: 'capture' }, 'kind'], [{ kind: 'log' }, 'kind'], [{ ...smtpBody(), fromAddress: null, smtp: { host: 'smtp.acme.test' } }, 'fromAddress'], [{ kind: 'smtp', fromAddress: 'web@acme.test', smtp: { host: null } }, 'smtp.host'], [{ kind: 'resend', fromAddress: 'web@acme.test' }, 'resend.apiKey']] as const) {
    const r = await call('PATCH', E, { ...as(admin), body })
    assert.equal(r.status, 422, `${JSON.stringify(body)}: ${r.text}`)
    assert.equal(r.json.error.details.field, field, r.text)
    assert.ok(!String(r.json.error.hint).includes('/v1/instance/email'), 'hints point at the organization route')
  }
})

test('precedence: project own > organization > server; organization invitations use the organization, account email the server', async () => {
  await allowPrivate(async () => {
    const r = await call('PATCH', E, { ...as(admin), body: { ...smtpBody(), replyTo: 'hello@acme.test', verify: true } })
    assert.equal(r.status, 200, r.text)
    assert.equal(r.json.source, 'stored')
    assert.equal(r.json.effective.level, 'organization')
    assert.equal(r.json.effective.label, 'Organization: Acme (SMTP 127.0.0.1)')
    assert.equal(r.json.effective.from, 'Acme Agency <web@acme.test>')
    assert.equal(r.json.invitations.level, 'organization')
    // One project keeps its own transport (the dev inbox).
    assert.equal((await call('PATCH', `/v1/projects/${own}/email`, { ...as(admin), body: { provider: 'capture' } })).status, 200)
    const view = await call('GET', E, as(admin))
    assert.deepEqual(Object.fromEntries(view.json.projects.map((p: any) => [p.name, p.uses])), { 'Acme site': 'organization', 'Acme own transport': 'project' })

    // 2. inherit → the organization's SMTP, with its sender and Reply-To.
    const before = smtp.messages.length
    const sent = await svc.send({ projectId: proj, source: 'plugin', message: { to: 'reader@x.test', subject: 'Via the agency', text: 'Hi' } })
    assert.equal(sent.status, 'sent', JSON.stringify(sent.error))
    assert.equal(smtp.messages.length, before + 1)
    assert.equal(smtp.messages.at(-1)!.from, 'web@acme.test')
    assert.match(smtp.messages.at(-1)!.data, /^Reply-To: hello@acme\.test$/m)
    const row = svc.store.message(sent.id)!
    assert.equal(row.level, 'organization')
    assert.equal(row.organizationId, acme)
    const logged = await call('GET', `/v1/projects/${proj}/email/messages/${sent.id}`, as(admin))
    assert.equal(logged.json.message.level, 'organization', 'the log records which level sent it')
    const ps = await call('GET', `/v1/projects/${proj}/email`, as(admin))
    assert.equal(ps.json.inherits.level, 'organization')
    assert.equal(ps.json.inherits.label, 'Organization: Acme (SMTP 127.0.0.1)')
    assert.equal(ps.json.effective.level, 'organization')
    assert.equal(ps.json.effective.provider, 'smtp')
    assert.match(ps.json.status.message, /organization Acme/)
    // TES-345: `separe doctor` without a running server reads the same inheritance from the database.
    const cli = (await runDoctor({ offline: true, only: ['project_email'], env: { ...process.env, SEPARE_DATA_DIR: app.config.dataDir, SEPARE_PUBLIC_URL: 'http://localhost:4498' } })).checks[0]
    const inDoctor = (cli.details as { projects: { id: string; provider: string; inherited: boolean; message: string }[] }).projects.find((x) => x.id === proj)!
    assert.deepEqual([inDoctor.provider, inDoctor.inherited], ['smtp', true], JSON.stringify(cli))
    assert.match(inDoctor.message, /organization Acme/)

    // 1. a project's own provider wins.
    const mine = await svc.send({ projectId: own, source: 'plugin', message: { to: 'reader@x.test', subject: 'Own', text: 'Hi' } })
    assert.equal(mine.status, 'captured')
    assert.equal(svc.store.message(mine.id)!.level, 'project')
    assert.equal(smtp.messages.length, before + 1)

    // 3. a project of another organization (no transport) uses the server's.
    const srv = await svc.send({ projectId: pid, source: 'plugin', message: { to: 'reader@x.test', subject: 'Server', text: 'Hi' } })
    assert.equal(svc.store.message(srv.id)!.level, 'server')
    assert.equal(smtp.messages.length, before + 1)

    // Account email (a password reset) always goes through the server's transport.
    const reset = await app.identity.mailer.send(resetEmail({ to: 'ada@acme.test', url: 'http://cms.test/admin/reset#ticket=t1', expiresInMs: 3600e3 }))
    assert.equal(reset.ok, true)
    assert.equal(svc.store.message(reset.messageId!)!.level, 'server')
    assert.equal(smtp.messages.length, before + 1)

    // Organization invitations go through the organization's transport and sender; project invitations do not.
    const inv = await call('POST', `/v1/organizations/${acme}/members`, { ...as(admin), body: { email: 'newbie@x.test', role: 'member' } })
    assert.equal(inv.status, 201, inv.text)
    assert.equal(inv.json.emailSent, true)
    assert.equal(smtp.messages.length, before + 2)
    assert.equal(smtp.messages.at(-1)!.to[0], 'newbie@x.test')
    const invRow = svc.store.listMessages({ projectId: null, source: ['invite'], limit: 1 })[0]
    assert.equal(invRow.level, 'organization')
    assert.equal(invRow.organizationId, acme)
    assert.equal(invRow.from, 'Acme Agency <web@acme.test>')
    const pinv = await call('POST', `/v1/projects/${proj}/invitations`, { ...as(admin), body: { email: 'editor@x.test', role: 'editor' } })
    assert.ok(pinv.status < 300, pinv.text)
    assert.equal(smtp.messages.length, before + 2, 'project invitations use the server transport')
    assert.equal(svc.store.listMessages({ projectId: proj, source: ['invite'], limit: 1 })[0].level, 'server')

    // Save and send a test email: through the organization transport, logged with the organization.
    const t = await call('PATCH', E, { ...as(admin), body: { testTo: 'qa@acme.test' } })
    assert.equal(t.status, 200, t.text)
    assert.equal(t.json.test.ok, true, JSON.stringify(t.json.test))
    assert.equal(t.json.test.message.level, 'organization')
    assert.equal(t.json.test.message.organizationId, acme)
    assert.equal(smtp.messages.length, before + 3)
    assert.ok((t.json.log.sent ?? 0) >= 3, JSON.stringify(t.json.log))
  })
})

test('sealed secrets: write-only, encrypted at rest, kept out of the audit log; changing the host drops the password', async () => {
  const r = await call('GET', E, as(admin))
  assert.equal(r.json.secrets['smtp.password'].set, true)
  assert.ok(!r.text.includes(smtp.pass), 'never returned')
  const raw = String((app.admin.db.prepare('SELECT secrets FROM organization_email WHERE organization_id = ?').get(acme) as { secrets: string }).secrets)
  assert.ok(!raw.includes(smtp.pass) && raw.includes('enc:v1:'), 'sealed at rest')
  const audit = JSON.stringify(app.admin.db.prepare("SELECT * FROM audit_log WHERE action = 'organization.email_updated'").all())
  assert.match(audit, /smtp\.password:set/)
  assert.ok(!audit.includes(smtp.pass))
  // Pointing the host elsewhere without the password again removes it (a stolen session cannot redirect it).
  const moved = await call('PATCH', E, { ...as(admin), body: { smtp: { host: 'smtp.elsewhere.test', username: null } } })
  assert.equal(moved.status, 200, moved.text)
  assert.equal(moved.json.secrets['smtp.password'].set, false)
  await allowPrivate(async () => { assert.equal((await call('PATCH', E, { ...as(admin), body: smtpBody() })).status, 200) })
})

test('denials: members, developers, project admins, other organizations, project and developer tokens', async () => {
  for (const [who, s] of [['member', mem], ['developer', dev]] as const) {
    for (const [m, body] of [['GET', undefined], ['PATCH', { fromName: 'x' }], ['DELETE', undefined]] as const) {
      const r = await call(m, E, { ...as(s), ...(body ? { body } : {}) })
      assert.equal(r.status, 403, `${who} ${m}: ${r.text}`)
      assert.equal(r.json.error.details.required, 'organization:administrator')
    }
  }
  // A project admin who is only a member of the organization.
  const padmin = await person('padmin@acme.test')
  assert.equal((await call('POST', `/v1/organizations/${acme}/members`, { body: { email: 'padmin@acme.test', role: 'member' } })).status, 201)
  const added = await call('POST', `/v1/projects/${proj}/members`, { body: { currentPassword: 'owner-password-1', email: 'padmin@acme.test', role: 'admin' } })
  assert.ok(added.status < 300, added.text)
  assert.equal(app.identity.access({ kind: 'user', user: app.admin.userById(padmin.id)! } as never, proj).role, 'admin')
  assert.equal((await call('GET', E, as(padmin))).status, 403)
  // Another organization's administrator learns nothing (404), and cannot touch it.
  for (const m of ['GET', 'PATCH', 'DELETE']) assert.equal((await call(m, E, { ...as(outsider), ...(m === 'PATCH' ? { body: { fromName: 'x' } } : {}) })).status, 404)
  // The test email is an administrator's too.
  assert.equal((await call('POST', `${E}/test`, { ...as(mem), body: {} })).status, 403)
  assert.equal((await call('POST', `${E}/test`, { ...as(dev), body: {} })).status, 403)
  assert.equal((await call('POST', `${E}/test`, { ...as(outsider), body: {} })).status, 404)
  const sent = await call('POST', `${E}/test`, { ...as(admin), body: { to: 'qa@acme.test' } })
  assert.equal(sent.status, 200, sent.text)
  assert.equal(sent.json.through, 'organization')
  // Tokens: a project token reaches no organization route; a developer organization token is refused; the administrator token works.
  const ptok = await h.token(['admin'], {}, proj)
  assert.equal((await call('GET', E, { token: ptok })).status, 404)
  assert.equal((await call('GET', E, { token: devToken })).status, 403)
  assert.equal((await call('GET', E, { token: adminToken })).status, 200)
  assert.equal((await call('GET', `/v1/organizations/${other}/email`, { token: adminToken })).status, 404)
  assert.equal((await call('GET', E, { anonymous: true })).status, 401)
  // Still stored after all that.
  assert.equal((await call('GET', E, as(admin))).json.source, 'stored')
})

test('TES-715 (HTTP-3): the sender domain check at the organization level: administrators only, a DNS read for call_api', async () => {
  // An invalid domain stops before any DNS lookup: the answer shows the check ran.
  assert.equal((await call('POST', `${E}/domain-check`, { ...as(admin), body: { domain: '../x' } })).json.error.code, 'invalid_domain')
  assert.equal((await call('POST', `${E}/domain-check`, { token: adminToken, body: { domain: '../x' } })).json.error.code, 'invalid_domain')
  for (const s of [mem, dev]) assert.equal((await call('POST', `${E}/domain-check`, { ...as(s), body: { domain: '../x' } })).status, 403)
  assert.equal((await call('POST', `${E}/domain-check`, { token: devToken, body: { domain: '../x' } })).status, 403)
  assert.equal((await call('POST', `${E}/domain-check`, { ...as(outsider), body: { domain: '../x' } })).status, 404)
  assert.equal((await call('POST', `${E}/domain-check`, { anonymous: true, body: {} })).status, 401)
  const p = parseCall({ method: 'POST', path: `${E}/domain-check`, body: {} })
  assert.deepEqual([p.readOnly, needsConfirm(p)], [true, false])
  // An organization's log has no resend (its mail is invitations and notices).
  assert.equal((await call('POST', `${E}/messages/x/resend`, as(admin))).status, 404)
})

test('TES-655: Server admin › Email turns organization transports off; the server transport is used; only an instance admin changes it', async () => {
  assert.equal(organizationEmailLock(app), null)
  assert.equal((await call('GET', E, as(admin))).json.locked, false)
  assert.equal((await call('GET', '/v1/instance/email')).json.organizations, true)
  // Organization administrators and their tokens cannot change the server's setting.
  assert.equal((await call('PATCH', '/v1/instance/email', { ...as(admin), body: { organizations: false } })).status, 403)
  assert.equal((await call('PATCH', '/v1/instance/email', { body: { organizations: 'no' } })).status, 400)
  const dry = await call('PATCH', '/v1/instance/email', { body: { organizations: false, dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(organizationEmailLock(app), null, 'a dry run changes nothing')
  const off = await call('PATCH', '/v1/instance/email', { body: { organizations: false, currentPassword: 'owner-password-1' } })
  assert.equal(off.status, 200, off.text)
  assert.equal(off.json.organizations, false)
  try {
    assert.deepEqual(organizationEmailLock(app), { reason: 'off' })
    const v = await call('GET', E, as(admin))
    assert.deepEqual([v.json.locked, v.json.lock, v.json.effective.level], [true, { reason: 'off' }, 'server'], 'the stored transport is not used')
    const sent = await svc.send({ projectId: proj, source: 'plugin', message: { to: 'reader@x.test', subject: 'Locked', text: 'x' } })
    assert.equal(svc.store.message(sent.id)!.level, 'server')
    const r = await call('PATCH', E, { ...as(admin), body: { fromName: 'Off' } })
    assert.equal(r.status, 409)
    assert.equal(r.json.error.details.reason, 'off')
    assert.match(r.json.error.hint, /Server admin › Email/)
  } finally {
    assert.equal((await call('PATCH', '/v1/instance/email', { body: { organizations: true, currentPassword: 'owner-password-1' } })).json.organizations, true)
  }
  assert.equal(organizationEmailLock(app), null)
})

test('suspended organization: settings are read-only and nothing is sent through it or for its projects', async () => {
  assert.equal((await call('PATCH', `/v1/organizations/${acme}`, { body: { suspended: true } })).status, 200)
  try {
    const put = await call('PATCH', E, { ...as(admin), body: { fromName: 'x' } })
    assert.equal(put.status, 423)
    assert.equal(put.json.error.code, 'organization_suspended')
    assert.equal((await call('GET', E, as(admin))).json.suspended, true)
    await allowPrivate(async () => {
      const before = smtp.messages.length
      const r = await svc.send({ projectId: proj, source: 'plugin', message: { to: 'reader@x.test', subject: 'Suspended', text: 'x' } })
      assert.equal(r.status, 'failed')
      assert.equal(r.error?.code, 'organization_suspended')
      const r2 = await svc.send({ projectId: own, source: 'plugin', message: { to: 'reader@x.test', subject: 'Suspended own', text: 'x' } })
      assert.equal(r2.error?.code, 'organization_suspended', 'a project transport of a suspended organization sends nothing either')
      assert.equal(smtp.messages.length, before)
      // Account email of its members is not the organization's: it still goes out (through the server).
      const reset = await app.identity.mailer.send(resetEmail({ to: 'ada@acme.test', url: 'http://cms.test/admin/reset#ticket=t2', expiresInMs: 3600e3 }))
      assert.equal(reset.ok, true)
    })
  } finally {
    assert.equal((await call('PATCH', `/v1/organizations/${acme}`, { body: { suspended: false } })).status, 200)
  }
})

test('call_api: the organization email route needs confirm for PUT and DELETE; agents read it, and its changes are Studio only', async () => {
  const put = parseCall({ method: 'PATCH', path: `/v1/organizations/${acme}/email` })
  assert.equal(put.organizationId, acme)
  assert.equal(needsConfirm(put), true)
  assert.equal(needsConfirm(parseCall({ method: 'DELETE', path: `/v1/organizations/${acme}/email` })), true)
  assert.equal(needsConfirm(parseCall({ method: 'GET', path: `/v1/organizations/${acme}/email` })), false)
  const ptok = await h.token(['admin'], {}, proj)
  // Through MCP with an organization administrator token, in a project of the organization.
  const r = await tool(adminToken, 'call_api', { project: proj, method: 'GET', path: E })
  assert.equal(r.ok, true, JSON.stringify(r.raw).slice(0, 400))
  assert.equal(r.data.source, 'stored')
  // A change of the transport or the sender is Studio only (TES-856): refused with the Studio address, the dry run too.
  for (const more of [{}, { dryRun: true }, { confirm: true }]) {
    const r = await tool(adminToken, 'call_api', { project: proj, method: 'PATCH', path: E, body: { fromName: 'Agent' }, ...more })
    assert.equal(r.ok, false)
    assert.equal(r.data.error.code, 'studio_only', JSON.stringify(r.raw).slice(0, 400))
    assert.match(r.data.error.details.url, new RegExp(`/admin/organizations/${acme}/settings/email$`))
  }
  const removed = await tool(adminToken, 'call_api', { project: proj, method: 'DELETE', path: E, confirm: true })
  assert.equal(removed.data.error?.code, 'studio_only', JSON.stringify(removed.raw).slice(0, 400))
  // A project token cannot reach organization routes.
  const denied = await tool(ptok, 'call_api', { method: 'GET', path: E })
  assert.equal(denied.ok, false)
})

test('MCP: get_settings reads the organization\'s email; update_settings refuses the transport (Studio only, credentials out of the audit log)', async () => {
  const listed = (await call('POST', '/mcp', { token: adminToken, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).json.result.tools
  const upd = listed.find((t: any) => t.name === 'update_settings')
  assert.ok(listed.some((t: any) => t.name === 'get_settings'))
  assert.ok(upd, 'in the core tool set')
  assert.equal(upd.annotations.readOnlyHint, false)
  assert.equal(listed.find((t: any) => t.name === 'get_settings').annotations.readOnlyHint, true)

  const g = await tool(adminToken, 'get_settings', { scope: 'organization', section: 'email' })
  assert.equal(g.ok, true, JSON.stringify(g.raw).slice(0, 400))
  assert.equal(g.data.effective.level, 'organization')
  assert.ok(!JSON.stringify(g.data).includes(smtp.pass))

  // The transport, its credentials and the sender are a person's (TES-856): every change, the dry run too, is
  // studio_only with the Studio address, and nothing is saved; people change them in the Studio (the tests above).
  await allowPrivate(async () => {
    for (const args of [
      { value: { fromName: 'Agent Agency' } },
      { value: { kind: 'smtp', smtp: { host: '127.0.0.1', port: PORT, security: 'none', username: smtp.user }, password: smtp.pass, verify: true }, dryRun: true },
      { value: { fromName: 'Agent Agency', password: smtp.pass, verify: true }, confirm: true },
    ]) {
      const r = await tool(adminToken, 'update_settings', { scope: 'organization', section: 'email', ...args })
      assert.equal(r.ok, false)
      assert.equal(r.data.error.code, 'studio_only', JSON.stringify(r.raw).slice(0, 400))
      assert.match(r.data.error.details.url, new RegExp(`/admin/organizations/${acme}/settings/email$`))
    }
  })
  const after = await tool(adminToken, 'get_settings', { scope: 'organization', section: 'email' })
  assert.equal(after.data.effective.from, g.data.effective.from, 'nothing saved')
  const audit = JSON.stringify(app.admin.db.prepare("SELECT details FROM audit_log WHERE action = 'mcp.tool' AND details LIKE '%update_settings%'").all())
  assert.ok(audit.includes('redacted'), audit.slice(0, 300))
  assert.ok(!audit.includes(smtp.pass), 'the password is kept out of the audit log')

  // A developer organization token is refused; a project token does not get the tool's organization.
  const devCall = await tool(devToken, 'update_settings', { scope: 'organization', section: 'email', value: {}, confirm: true })
  assert.equal(devCall.ok, false)
  assert.match(JSON.stringify(devCall.raw), /organization:administrator/)
  const devTransport = await tool(devToken, 'update_settings', { scope: 'organization', section: 'email', value: { fromName: 'x' }, confirm: true })
  assert.equal(devTransport.data.error?.code, 'studio_only', JSON.stringify(devTransport.raw).slice(0, 400))
  const ptok = await h.token(['admin'], {}, proj)
  const pCall = await tool(ptok, 'get_settings', { scope: 'organization', section: 'email', organizationId: acme })
  assert.equal(pCall.ok, false)
})
