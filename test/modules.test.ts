// 0.17 (WS-C): optional modules are off by default; the instance setting, the organization and the per-project
// off-switch; 404 module_disabled on module routes; the project view lists `modules`; denial paths.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { hashPassword } from '../src/auth/password.ts'
import { analytics } from '../src/analytics/index.ts'
import { agents } from '../src/agent/index.ts'
import { DEFAULT_ON, MODULES, moduleEnabled, moduleForPath, onlyModules } from '../src/modules.ts'
import { resolveSwitch, mergeSwitchMap, readSwitchMap } from '../src/lib/switches.ts'
import { flat } from './cli-helpers.ts'

const dir = mkdtempSync(join(tmpdir(), 'separe-modules-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-m'
const http = createHttpApp(app)
test.after(() => { analytics(app).close(); rmSync(dir, { recursive: true, force: true }) })

interface Session { cookie: string; csrf: string }
async function call(method: string, path: string, opts: { body?: unknown; token?: string; session?: Session } = {}) {
  const headers: Record<string, string> = {}
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  if (opts.session) { headers.cookie = opts.session.cookie; headers['x-csrf-token'] = opts.session.csrf }
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined })
  const text = await res.text()
  let json: any
  try { json = JSON.parse(text) } catch { json = text }
  return { status: res.status, json }
}
async function login(email: string, password: string): Promise<Session> {
  const res = await http.request('http://cms.test/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) })
  const body = await res.json() as any
  return { cookie: res.headers.get('set-cookie')!.split(';')[0], csrf: body.csrfToken }
}

let owner: Session
let projectAdmin: Session
let pid = ''

test('setup', async () => {
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-m', email: 'owner@m.test', password: 'password1234', projectName: 'Modules' } })
  assert.equal(s.status, 201)
  pid = s.json.project.id
  owner = await login('owner@m.test', 'password1234')
  const u = app.admin.createUser({ email: 'padmin@m.test', name: 'PA', passwordHash: await hashPassword('password1234'), status: 'active' })
  app.admin.setMember(pid, u.id, 'admin')
  projectAdmin = await login('padmin@m.test', 'password1234')
})

test('modules are off by default, except ai, forms, discussions and type_locks; the project view lists them', async () => {
  for (const m of MODULES) assert.equal(moduleEnabled(app, m, pid), DEFAULT_ON.includes(m), m)
  const r = await call('GET', `/v1/projects/${pid}`, { session: owner })
  assert.equal(r.status, 200)
  assert.deepEqual(r.json.modules.map((m: any) => [m.name, m.enabled, m.source]), MODULES.map((m) => [m, DEFAULT_ON.includes(m), 'default']))
})

test('module routes answer 404 module_disabled with a hint', async () => {
  for (const path of [`/v1/projects/${pid}/automations`, `/v1/projects/${pid}/analytics/settings`, `/v1/projects/${pid}/firewall`, `/v1/projects/${pid}/translation/jobs`, '/v1/instance/analytics/overview', '/v1/instance/firewall']) {
    const r = await call('GET', path, { session: owner })
    assert.equal(r.status, 404, path)
    assert.equal(r.json.error.code, 'module_disabled', path)
    assert.match(r.json.error.hint, /Server admin › Modules & plugins/)
    assert.doesNotMatch(r.json.error.hint, /SEPARE_MODULES/)
  }
})

test('TES-517: email providers, Presentation and server backups are core: no module, no gate, no switch', async () => {
  assert.ok(!(MODULES as readonly string[]).some((m) => ['email', 'presentation', 'backups'].includes(m)))
  for (const path of [`/v1/projects/${pid}/email/suppressions`, `/v1/projects/${pid}/email/messages`, '/v1/instance/backups', `/p/${pid}/v1/preview/production/config`]) {
    const r = await call('GET', path, { session: owner })
    assert.equal(r.status, 200, `${path}: ${JSON.stringify(r.json)}`)
  }
  assert.equal((await call('GET', '/v1/instance/backups', { session: projectAdmin })).status, 403, 'server backups stay with instance admins')
  // Their names are not modules: a switch that names one is a mistake at every level.
  assert.equal((await call('PATCH', `/v1/projects/${pid}/modules`, { session: projectAdmin, body: { modules: { presentation: false } } })).status, 400)
  assert.equal((await call('PATCH', '/v1/instance/modules', { session: owner, body: { modules: { email: true } } })).status, 400)
  // A stored value in another shape (the list of 0.68) decides nothing: the defaults apply.
  app.admin.settings.set('instance.modules', ['analytics'])
  try { for (const m of MODULES) assert.equal(moduleEnabled(app, m), DEFAULT_ON.includes(m), m) } finally { app.admin.settings.delete('instance.modules') }
})

test('TES-517 (B12): one resolver and one stored shape for modules and plugins', () => {
  const d = { instance: false }
  assert.deepEqual(resolveSwitch('a', {}, d), { enabled: false, source: 'default' })
  assert.deepEqual(resolveSwitch('a', { instance: { a: true } }, d), { enabled: true, source: 'instance' })
  // A lower level cannot turn on what the instance keeps off.
  assert.deepEqual(resolveSwitch('a', { instance: { a: false }, organization: { a: true }, project: { a: true } }, { instance: true }), { enabled: false, source: 'instance' })
  assert.deepEqual(resolveSwitch('a', { instance: { a: true }, organization: { a: false }, project: { a: true } }, d), { enabled: false, source: 'organization' })
  assert.deepEqual(resolveSwitch('a', { instance: { a: true }, organization: {}, project: { a: false } }, d), { enabled: false, source: 'project' })
  // The project default: on, except where the caller says off (a plugin with defaultEnabled: false).
  assert.deepEqual(resolveSwitch('a', { project: {} }, { instance: true }), { enabled: true, source: 'default' })
  assert.deepEqual(resolveSwitch('a', { project: {} }, { instance: true, project: false }), { enabled: false, source: 'default' })
  assert.deepEqual(resolveSwitch('a', { project: { a: true } }, { instance: true, project: false }), { enabled: true, source: 'project' })
  // Without a project level the question is about the instance or the organization.
  assert.deepEqual(resolveSwitch('a', {}, { instance: true, project: false }), { enabled: true, source: 'default' })
  assert.deepEqual(mergeSwitchMap({ b: true, a: false }, { a: null, c: false }), { b: true, c: false })
  assert.equal(mergeSwitchMap({ a: false }, { a: null }), null)
  assert.deepEqual(readSwitchMap({ a: true, b: 'x', c: { enabled: true } }), { a: true })
  assert.equal(readSwitchMap(['a']), null)
})

test('the instance setting turns modules on; only instance admins may change it', async () => {
  const denied = await call('PATCH', '/v1/instance/modules', { session: projectAdmin, body: { modules: { analytics: true } } })
  assert.equal(denied.status, 403)
  assert.equal((await call('PATCH', '/v1/instance/modules', { session: owner, body: { modules: { nope: true } } })).status, 400)
  assert.equal((await call('PATCH', '/v1/instance/modules', { session: owner, body: { modules: { analytics: 'yes' } } })).status, 400)
  assert.equal((await call('PATCH', '/v1/instance/modules', { session: owner, body: { enabled: ['analytics'] } })).status, 400, 'the list of 0.68 is gone')
  const r = await call('PATCH', '/v1/instance/modules', { session: owner, body: { modules: { analytics: true, automations: true } } })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.deepEqual(r.json.stored, { analytics: true, automations: true })
  assert.equal(r.json.lockedByEnv, undefined)
  assert.deepEqual(r.json.modules.find((m: any) => m.name === 'ai').source, 'default', 'a module left out keeps its default')
  assert.equal(r.json.modules.find((m: any) => m.name === 'analytics').enabled, true)
  assert.equal(r.json.modules.find((m: any) => m.name === 'analytics').source, 'instance')
  assert.equal((await call('GET', '/v1/instance/modules', { session: projectAdmin })).status, 200)
  assert.equal((await call('GET', '/v1/instance/modules')).status, 401)
  assert.equal((await call('GET', `/v1/projects/${pid}/analytics/settings`, { session: owner })).status, 200)
  assert.equal((await call('GET', `/v1/projects/${pid}/firewall`, { session: owner })).json.error.code, 'module_disabled')
})

test('a project admin turns a module off for one project, never on beyond the instance', async () => {
  const off = await call('PATCH', `/v1/projects/${pid}/modules`, { session: projectAdmin, body: { modules: { analytics: false } } })
  assert.equal(off.status, 200, JSON.stringify(off.json))
  assert.equal(moduleEnabled(app, 'analytics', pid), false)
  assert.equal(moduleEnabled(app, 'analytics'), true)
  const view = await call('GET', `/v1/projects/${pid}`, { session: projectAdmin })
  assert.deepEqual(view.json.modules.find((m: any) => m.name === 'analytics'), { name: 'analytics', enabled: false, source: 'project' })
  assert.equal((await call('GET', `/v1/projects/${pid}/analytics/settings`, { session: owner })).json.error.code, 'module_disabled')
  // true for a module the instance keeps off changes nothing
  assert.equal((await call('PATCH', `/v1/projects/${pid}/modules`, { session: projectAdmin, body: { modules: { firewall: true } } })).status, 200)
  assert.equal(moduleEnabled(app, 'firewall', pid), false)
  assert.equal((await call('PATCH', `/v1/projects/${pid}/modules`, { session: projectAdmin, body: { modules: { bogus: true } } })).status, 400)
  assert.equal((await call('PATCH', `/v1/projects/${pid}/modules`, { session: projectAdmin, body: { modules: { analytics: 'no' } } })).status, 400)
  assert.equal((await call('PATCH', `/v1/projects/${pid}/modules`, { session: projectAdmin, body: { modules: { analytics: true } } })).status, 200)
  assert.equal(moduleEnabled(app, 'analytics', pid), true)
})

test('TES-677: PATCH …/modules answers like the organization route; PATCH refuses settings.modules; only admins switch (an agent\'s switch waits for a person)', async () => {
  const r = await call('PATCH', `/v1/projects/${pid}/modules`, { session: projectAdmin, body: { modules: { analytics: false } } })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.equal(r.json.stored.analytics, false)
  assert.deepEqual(r.json.modules.find((m: any) => m.name === 'analytics'), { name: 'analytics', enabled: false, source: 'project' })
  const back = await call('PATCH', `/v1/projects/${pid}/modules`, { session: projectAdmin, body: { modules: { analytics: null } } })
  assert.equal('analytics' in back.json.stored, false, 'null removes the project\'s choice')
  assert.equal('analytics' in (app.project(pid).settings.modules ?? {}), false)
  // The project PATCH names the route and writes nothing (not the other keys either).
  const before = JSON.stringify(app.project(pid).settings)
  const refused = await call('PATCH', `/v1/projects/${pid}`, { session: projectAdmin, body: { settings: { exposeSchema: true, modules: { analytics: false } } } })
  assert.deepEqual([refused.status, refused.json.error.code], [400, 'bad_request'])
  assert.match(refused.json.error.hint, /PATCH \/v1\/projects\/<project>\/modules \{ "modules": \{ "<module>": false \} \}.*update_settings \{ section: "modules" \}/)
  assert.equal(JSON.stringify(app.project(pid).settings), before)
  // Members who are not admins, and anonymous callers, are refused.
  const editorToken = app.admin.createToken({ projectId: pid, label: 'editor', permissions: ['content:read', 'content:write'] }).secret
  assert.equal((await call('PATCH', `/v1/projects/${pid}/modules`, { token: editorToken, body: { modules: { analytics: false } } })).status, 403)
  assert.equal((await call('PATCH', `/v1/projects/${pid}/modules`, { body: { modules: { analytics: false } } })).status, 401)
  assert.equal(moduleEnabled(app, 'analytics', pid), true)
  // MCP: update_settings section "modules" at the project uses the route (an editor's call is refused). Switching a
  // module is approval tier (TES-856): an admin agent's call waits in Tasks and runs once a person approves it.
  const adminToken = app.admin.createToken({ projectId: pid, label: 'agent', permissions: ['admin'] }).secret
  const mcp = async (token: string, args: Record<string, unknown>) => (await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'update_settings', arguments: args } } })).json
  const viaMcp = await mcp(adminToken, { section: 'modules', value: { analytics: false } })
  assert.equal(viaMcp.result.isError, false, JSON.stringify(viaMcp))
  const held = JSON.parse(viaMcp.result.content[0].text)
  assert.equal(held.status, 'approval_required', JSON.stringify(held))
  assert.equal(moduleEnabled(app, 'analytics', pid), true, 'nothing changed yet')
  const decided = await call('POST', `/v1/projects/${pid}/tasks/decide`, { session: owner, body: { ids: [`call:${held.approval.id}`], decision: 'approve' } })
  assert.equal(decided.json.ok, 1, JSON.stringify(decided.json))
  assert.equal((agents(app).credentials.approval(held.approval.id)!.result as any).stored.analytics, false)
  const denied = await mcp(editorToken, { section: 'modules', value: { analytics: null } })
  assert.ok(denied.error || denied.result?.isError, JSON.stringify(denied))
  assert.equal(moduleEnabled(app, 'analytics', pid), false)
  await call('PATCH', `/v1/projects/${pid}/modules`, { session: projectAdmin, body: { modules: { analytics: null } } })
})

test('a partial change keeps the other modules; null puts one back to its default', async () => {
  const off = await call('PATCH', '/v1/instance/modules', { session: owner, body: { modules: { ai: false } } })
  assert.equal(off.status, 200, JSON.stringify(off.json))
  assert.deepEqual(off.json.stored, { ai: false, analytics: true, automations: true })
  assert.deepEqual(off.json.modules.find((m: any) => m.name === 'ai'), { ...off.json.modules.find((m: any) => m.name === 'ai'), enabled: false, source: 'instance' })
  const back = await call('PATCH', '/v1/instance/modules', { session: owner, body: { modules: { ai: null } } })
  assert.deepEqual(back.json.stored, { analytics: true, automations: true })
  assert.equal(back.json.modules.find((m: any) => m.name === 'ai').enabled, true)
  // The environment has no say any more.
  process.env.SEPARE_MODULES = 'none'
  try { assert.equal(moduleEnabled(app, 'analytics', pid), true) } finally { delete process.env.SEPARE_MODULES }
})

test('moduleForPath maps module routes and leaves core routes alone', () => {
  assert.deepEqual(moduleForPath('/v1/projects/p1/automation-runs/r1/retry'), { module: 'automations', projectId: 'p1' })
  assert.deepEqual(moduleForPath('/p/p1/v1/automations/a/hooks/k'), { module: 'automations', projectId: 'p1' })
  assert.deepEqual(moduleForPath('/v1/instance/analytics/overview'), { module: 'analytics' })
  assert.equal(moduleForPath('/p/p1/v1/email/events/resend'), null)
  assert.equal(moduleForPath('/p/p1/v1/preview/production/token'), null)
  assert.equal(moduleForPath('/v1/instance/backups/run'), null)
  assert.equal(moduleForPath('/v1/projects/p1/email/messages'), null)
  assert.equal(moduleForPath('/v1/projects/p1/settings'), null)
  assert.equal(moduleForPath('/p/p1/v1/data/query/production'), null)
})

test('the doctor names SEPARE_MODULES as an unknown variable (it is gone)', async () => {
  const { runDoctor } = await import('../src/setup/doctor.ts')
  const r = await runDoctor({ app, where: 'server', offline: true, only: ['config'], env: { SEPARE_MODULES: 'analytics', SEPARE_PUBLIC_URL: 'http://cms.test', SEPARE_HOST_PORT: '8080', SEPARE_URL: 'http://cms.test' } })
  const c = r.checks.find((x) => x.id === 'config')!
  assert.equal(c.status, 'warn')
  assert.match(c.message, /Unknown variables: SEPARE_MODULES/)
  assert.doesNotMatch(c.message, /SEPARE_HOST_PORT|SEPARE_URL/, 'names Docker Compose and the client CLI read are known')
})

test('MCP: tools of modules that are off are not offered', async () => {
  const tok = await call('POST', `/v1/projects/${pid}/tokens`, { session: owner, body: { currentPassword: 'password1234', label: 'mcp', role: 'admin' } })
  assert.equal(tok.status, 201, JSON.stringify(tok.json))
  const names = async () => ((await call('POST', '/mcp?toolsets=all', { token: tok.json.secret, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).json.result.tools as { name: string }[]).map((t) => t.name)
  assert.equal((await call('PATCH', '/v1/instance/modules', { session: owner, body: { modules: { ...onlyModules([]), magic_link: undefined } } })).status, 200) // TES-687: not the magic link
  let list = await names()
  for (const n of ['list_automations', 'get_analytics_overview', 'start_translation_job']) assert.ok(!list.includes(n), `${n} hidden`)
  assert.ok(list.includes('list_tasks') && list.includes('query'))
  // 0.121: calling one by name says the module is off and how to turn it on (not "unknown tool"); a misspelt tool is still unknown.
  const callTool = async (name: string) => (await call('POST', '/mcp?toolsets=all', { token: tok.json.secret, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {} } } })).json
  for (const n of ['start_translation_job', 'review_translation']) {
    const r = await callTool(n)
    assert.equal(r.result.isError, true, n)
    const e = JSON.parse(r.result.content[0].text).error
    assert.equal(e.code, 'module_disabled', n)
    assert.match(e.hint, /update_settings/)
  }
  assert.equal((await callTool('get_translation_overvew')).error.data.code, 'unknown_tool')
  // Field-level translating by hand stays (it is not the translation module).
  assert.ok(list.includes('get_translation_status'))
  assert.equal((await call('PATCH', '/v1/instance/modules', { session: owner, body: { modules: { ...onlyModules(['automations', 'analytics', 'firewall', 'translation']), magic_link: undefined } } })).status, 200)
  list = await names()
  for (const n of ['list_automations', 'get_analytics_overview']) assert.ok(list.includes(n), `${n} offered`)
  // The firewall has no tools with its module on either: it is Studio only, reads too (TES-856).
  for (const n of ['get_firewall', 'update_firewall', 'test_firewall']) assert.ok(!list.includes(n), `${n} is not a tool`)
})

test('CLI: separe instance | on | off against a data directory (the way out of a firewall lockout)', async () => {
  const { spawnSync } = await import('node:child_process')
  const d = mkdtempSync(join(tmpdir(), 'separe-modules-cli-'))
  try {
    const cli = (...args: string[]) => spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(import.meta.dirname, '../src/cli.ts'), 'instance', ...args], {
      encoding: 'utf8', env: { ...process.env, SEPARE_DATA_DIR: d, SEPARE_PUBLIC_URL: '', SEPARE_ENV_FILE: 'none', SEPARE_SECRET_KEY: 'test-secret-key-for-modules-cli-0123456789' }, timeout: 60_000,
    })
    // The refusals return before the data directory is opened: instanceCli in this process (a spawn costs about a
    // second). The spawned runs below change and list the modules in the data directory.
    const { instanceCli } = await import('../src/cli/instance.ts')
    const { inProcess: capture } = await import('./cli-helpers.ts')
    const inProcess = async (...args: string[]) => { const r = await capture(() => instanceCli(args)); return { status: r.code, all: r.all } }
    assert.equal((await inProcess('nosuchsub')).status, 1, 'an unknown subcommand exits 1')
    assert.equal((await inProcess('on')).status, 2, 'on needs a module or a sign-in method')
    const bad = await inProcess('on', 'nope')
    assert.equal(bad.status, 1)
    assert.match(bad.all, /Unknown module or sign-in method: nope/)
    assert.match(flat(bad.all), /Next: separe instance on ai \(modules: ai, .*; sign-in methods: password, magic_link/, 'TES-531: a hint for the CLI')
    assert.doesNotMatch(bad.all, /Send \{/, 'not the HTTP API\'s hint')
    const badJson = await inProcess('off', 'nope', '--json')
    assert.equal(JSON.parse(badJson.all).error.code, 'unknown_module')
    assert.match((await inProcess('--help')).all, /separe instance on\|off <name/)
    const on = cli('on', 'firewall', 'analytics', '--json')
    assert.equal(on.status, 0, on.stderr)
    const states = Object.fromEntries((JSON.parse(on.stdout).modules as { name: string; enabled: boolean; source: string }[]).map((m) => [m.name, [m.enabled, m.source]]))
    assert.deepEqual([states.firewall, states.analytics, states.ai, states.calendar], [[true, 'instance'], [true, 'instance'], [true, 'default'], [false, 'default']])
    assert.equal(cli('off', 'firewall').status, 0)
    assert.match(cli().stdout, /off\s+firewall\s+module/)
  } finally { rmSync(d, { recursive: true, force: true }) }
})
