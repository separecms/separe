// TES-673: `separe-server tokens create --project` and `separe-server users create` run the rules of their routes
// (src/auth/project-tokens.ts, src/identity/accounts.ts): the same refusals with the same error codes, the same
// activity entries, the same security notices. The CLI runs in this process against the harness's database.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { inProcess, withEnv } from './cli-helpers.ts'
import { activityEvents } from './activity-helpers.ts'
import { tokensCli } from '../src/cli/tokens.ts'
import { usersCli } from '../src/cli/users.ts'
import { MemoryTransport } from '../src/email/mailer.ts'
import { announceProjectToken, assertAdminProjectWide, checkProjectToken } from '../src/auth/project-tokens.ts'
import { checkNewAccount, createAccount } from '../src/identity/accounts.ts'
import { SIGN_IN_KEY, passwordSignInEnabled } from '../src/auth/sign-in-methods.ts'
import { SepareError } from '../src/lib/errors.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const { app, call, pid } = h
const mail = new MemoryTransport()
app.identity.mailer.transport = mail
const cli = (fn: (argv: string[]) => Promise<number>, ...argv: string[]) => withEnv({ SEPARE_DATA_DIR: app.config.dataDir, NO_COLOR: '1' }, () => inProcess(() => fn(argv)))
const codeOf = (fn: () => unknown) => { try { fn() } catch (e) { return e instanceof SepareError ? e.code : `not a SepareError: ${e}` } return 'no error' }
const CLI_ACTOR = { kind: 'system', id: 'cli' }
const actorOf = (e: { actor?: unknown }) => { const a = (e.actor ?? {}) as { kind?: string; id?: string }; return { kind: a.kind, id: a.id } }

test('tokens create --project: an activity entry, a role like the route\'s, and its refusals', async () => {
  const before = activityEvents(app, { projectId: pid, action: 'token.created' }).length
  const ok = await cli(tokensCli, 'create', '--project', pid, '--label', 'From the shell', '--role', 'editor')
  assert.equal(ok.code, 0, ok.all)
  assert.match(ok.out, /The token, shown once \(copy it now; it is not shown again\):\n {2}tsk_\S+\n/) // TES-811: the secret last, alone
  const created = app.admin.tokens(pid).find((t) => t.label === 'From the shell')!
  const made = await call('POST', `/v1/projects/${pid}/tokens`, { body: { label: 'From the route', role: 'editor' } })
  assert.equal(made.status, 201, made.text)
  const viaRoute = made.json.token
  assert.deepEqual([...created.permissions].sort(), [...viaRoute.permissions].sort(), '--role: the permissions the route gives')
  assert.equal(created.role, viaRoute.role)
  // Without --role and --permissions: the draft-only agent token of the connect command.
  const agentRun = await cli(tokensCli, 'create', '--project', pid, '--label', 'Agent')
  assert.equal(agentRun.code, 0, agentRun.all)
  assert.equal(agentRun.err, '')
  // The CLI wrote from its own App (another process to this one): on Postgres this App hears about it a moment later.
  let events = activityEvents(app, { projectId: pid, action: 'token.created' })
  for (let i = 0; i < 100 && events.length < before + 3; i++) { await new Promise((r) => setTimeout(r, 20)); events = activityEvents(app, { projectId: pid, action: 'token.created' }) }
  assert.equal(events.length, before + 3, JSON.stringify(events.map((e) => [(e.details as { label?: string }).label, actorOf(e).kind])))
  const agent = events.find((e) => (e.details as { label?: string }).label === 'Agent')!
  assert.deepEqual([...(agent.details as { permissions: string[] }).permissions].sort(), ['assets:write', 'content:read', 'content:write'])
  const mine = events.find((e) => (e.target as { id?: string } | undefined)?.id === created.id)!
  assert.ok(mine, 'the CLI\'s token is in the activity log')
  assert.deepEqual(actorOf(mine), CLI_ACTOR)
  assert.equal((mine.details as { label?: string }).label, 'From the shell')

  // admin limited to datasets: refused by both, with one message and one code.
  const route = await call('POST', `/v1/projects/${pid}/tokens`, { body: { role: 'admin', datasets: ['production'], currentPassword: 'owner-password-1' } })
  assert.equal(route.status, 400, route.text)
  assert.equal(route.json.error.code, 'bad_request')
  const n = app.admin.tokens(pid).length
  for (const flags of [['--role', 'admin'], ['--permissions', 'admin']]) {
    const bad = await cli(tokensCli, 'create', '--project', pid, ...flags, '--datasets', 'production')
    assert.equal(bad.code, 1)
    assert.ok(bad.err.includes(route.json.error.message), bad.err)
  }
  assert.equal(codeOf(() => assertAdminProjectWide(['admin'], ['production'])), 'bad_request')
  // The other checks of the route: an unknown role, permission or dataset, role and permissions together.
  for (const [flags, body] of [[['--role', 'boss'], { role: 'boss' }], [['--permissions', 'content:fly'], { permissions: ['content:fly'] }], [['--datasets', 'nowhere'], { datasets: ['nowhere'] }],
    [['--role', 'editor', '--permissions', 'content:read'], { role: 'editor', permissions: ['content:read'] }]] as const) {
    const r = await call('POST', `/v1/projects/${pid}/tokens`, { body })
    const bad = await cli(tokensCli, 'create', '--project', pid, ...flags)
    assert.equal(bad.code, 1, bad.all)
    assert.ok(bad.err.includes(r.json.error.message), `${flags.join(' ')}: ${bad.err}`)
    assert.equal(codeOf(() => checkProjectToken(app, pid, body)), r.json.error.code)
  }
  assert.equal(app.admin.tokens(pid).length, n, 'a refused command creates nothing')
})

test('an admin token: the project\'s owners and admins get the security notice, from the CLI\'s function too', async () => {
  const { token } = app.admin.createToken({ projectId: pid, label: 'Admin from the shell', permissions: ['admin'], datasets: null, createdBy: null })
  mail.sent.length = 0
  await announceProjectToken(app, { projectId: pid, token, actor: { kind: 'system', id: 'cli', label: 'separe CLI' }, by: null })
  assert.ok(mail.sent.some((m) => [m.to].flat().includes('owner@sec.test') && /Admin from the shell/.test(`${m.subject}\n${m.text}`)), 'the owner hears about it')
})

test('users create: an activity entry, the new-admin notice, and the route\'s refusals', async () => {
  const ok = await cli(usersCli, 'create', '--email', 'Shell@Example.com', '--password', 'long-enough-password', '--admin')
  assert.equal(ok.code, 0, ok.all)
  const user = app.admin.userByEmail('shell@example.com')!
  assert.equal(user.isInstanceAdmin, true)
  const e = activityEvents(app, { action: 'user.created' }).find((x) => (x.target as { id?: string } | undefined)?.id === user.id)!
  assert.ok(e, 'user.created is in the activity log')
  assert.deepEqual(actorOf(e), CLI_ACTOR)
  assert.deepEqual(e.details, { email: 'shell@example.com', instanceAdmin: true })
  // The notice (the CLI's App has its own transport: the shared function is checked on this one).
  mail.sent.length = 0
  const { noticed } = await createAccount(app, { email: 'second@example.com', password: 'long-enough-password', isInstanceAdmin: true, actor: { kind: 'system', id: 'cli', label: 'separe users' }, by: 'The server command line' })
  await noticed
  assert.ok(mail.sent.some((m) => [m.to].flat().includes('owner@sec.test') && /second@example\.com/.test(`${m.subject}\n${m.text}`)), 'the instance admins hear about a new one')

  // One user per address: the route's code.
  const again = await cli(usersCli, 'create', '--email', 'shell@example.com', '--password', 'long-enough-password')
  assert.equal(again.code, 1)
  assert.equal(codeOf(() => checkNewAccount(app, { email: 'shell@example.com', password: 'long-enough-password' })), 'user_exists')
  assert.equal((await call('POST', '/v1/instance/users', { body: { email: 'shell@example.com', password: 'long-enough-password' } })).json.error.code, 'user_exists')

  // Password sign-in off: an account with a password could not sign in; the route and the CLI refuse it alike.
  app.admin.settings.set(SIGN_IN_KEY, { password: false }) // as the Studio stores it (its lock-out checks are not what is tested here)
  assert.equal(passwordSignInEnabled(app), false)
  const route = await call('POST', '/v1/instance/users', { body: { email: 'late@example.com', password: 'long-enough-password' } })
  assert.equal(route.json.error.code, 'password_sign_in_disabled', route.text)
  const refused = await cli(usersCli, 'create', '--email', 'late@example.com', '--password', 'long-enough-password')
  assert.equal(refused.code, 1)
  assert.ok(refused.err.includes(route.json.error.message), refused.err)
  assert.match(refused.err, /Next: Turn it on first: separe-server instance on password/)
  assert.equal(codeOf(() => checkNewAccount(app, { email: 'late@example.com', password: 'long-enough-password' })), 'password_sign_in_disabled')
  assert.equal(app.admin.userByEmail('late@example.com'), undefined)
})
