// A new project: POST /v1/projects, MCP create_project and the first project of POST /v1/auth/setup take a name and
// the name of the first dataset, nothing else. Plus the Projects home status (include=status), the Getting started
// next step with its MCP tools, and the denials.
import { test, describe, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { hashPassword } from '../src/auth/password.ts'
import { normalizeNewProject } from '../src/setup/project.ts'
import { httpCachePolicy } from '../src/cache/settings.ts'

const tmp = mkdtempSync(join(tmpdir(), 'separe-new-project-'))
after(() => rmSync(tmp, { recursive: true, force: true }))
const dirFor = (name: string) => { const d = join(tmp, name); mkdirSync(d, { recursive: true }); return d }

test('the input: a name and a dataset; every other key is refused with a hint', () => {
  assert.deepEqual(normalizeNewProject({ name: '  Acme  ' }), { name: 'Acme', dataset: 'production' })
  assert.deepEqual(normalizeNewProject({ name: 'Acme', dataset: 'staging' }), { name: 'Acme', dataset: 'staging' })
  const code = (input: Record<string, unknown>) => { try { normalizeNewProject(input); return 'ok' } catch (e) { return (e as { code: string }).code } }
  assert.equal(code({}), 'bad_request')
  assert.equal(code({ name: 'x'.repeat(121) }), 'bad_request')
  assert.equal(code({ name: 'Acme', dataset: 'Not Valid' }), 'invalid_dataset')
  for (const k of ['site', 'features', 'examples', 'starter', 'forms', 'formsLater', 'website', 'team', 'datasets', 'schema', 'settings', 'locales', 'timeZone', 'dryRun']) {
    try { normalizeNewProject({ name: 'Acme', [k]: true }); assert.fail(k) } catch (e) {
      const err = e as { code: string; hint: string; details: { unknown: string[] } }
      assert.equal(err.code, 'bad_request', k)
      assert.deepEqual(err.details.unknown, [k])
      assert.match(err.hint, /upsert_type/)
    }
  }
})

describe('POST /v1/projects, MCP create_project and the Projects home', () => {
  const app = new App(loadConfig({ dataDir: dirFor('http'), publicUrl: 'http://localhost:4499' }))
  app.setupToken = 'setup-new-project'
  const http = createHttpApp(app)
  let admin = { cookie: '', csrf: '' }
  let editor = { cookie: '', csrf: '' }
  async function call(method: string, path: string, opts: { body?: unknown; token?: string; anon?: boolean; session?: { cookie: string; csrf: string } } = {}) {
    const headers: Record<string, string> = {}
    const s = opts.session ?? admin
    if (opts.token) headers.authorization = `Bearer ${opts.token}`
    else if (!opts.anon && s.cookie) { headers.cookie = s.cookie; headers['x-csrf-token'] = s.csrf }
    if (opts.body !== undefined) headers['content-type'] = 'application/json'
    const res = await http.request(`http://localhost:4499${path}`, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) })
    const set = res.headers.get('set-cookie')
    const text = await res.text()
    let json: any
    try { json = JSON.parse(text) } catch { json = text }
    return { status: res.status, json, headers: res.headers, cookie: (set && /^separe_session(_\d+)?=/.test(set)) ? set.split(';')[0] : '' }
  }
  const rpc = async (token: string, method: string, params?: unknown) => (await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method, params } })).json
  let pid = ''

  test('first-run setup: the first admin and, optionally, the first project (a name and a dataset)', async () => {
    const bad = await call('POST', '/v1/auth/setup', { anon: true, body: { setupToken: 'setup-new-project', email: 'owner@np.test', password: 'orbit-lantern-quiet-maple7', projectName: 'First', dataset: 'Bad Name' } })
    assert.equal(bad.status, 400)
    assert.equal(bad.json.error.code, 'invalid_dataset')
    assert.equal((await call('GET', '/v1/auth/status', { anon: true })).json.needsSetup, true, 'no account yet: a bad project input does not burn the token')
    const ok = await call('POST', '/v1/auth/setup', { anon: true, body: { setupToken: 'setup-new-project', email: 'owner@np.test', password: 'orbit-lantern-quiet-maple7', name: 'Owner', projectName: 'First', dataset: 'live' } })
    assert.equal(ok.status, 201, JSON.stringify(ok.json))
    admin = { cookie: ok.cookie, csrf: ok.json.csrfToken }
    assert.equal(ok.json.project.name, 'First')
    assert.equal(ok.json.project.settings.defaultDataset, 'live')
    assert.deepEqual(app.admin.datasets(ok.json.project.id).map((d) => `${d.name}:${d.visibility}`), ['live:public'])
    app.admin.createUser({ email: 'editor@np.test', name: 'E', passwordHash: await hashPassword('orbit-lantern-quiet-maple7') })
    const login = await call('POST', '/v1/auth/login', { anon: true, body: { email: 'editor@np.test', password: 'orbit-lantern-quiet-maple7' } })
    editor = { cookie: login.cookie, csrf: login.json.csrfToken }
  })

  test('create: an empty project with one public dataset and a hint that names the next tools', async () => {
    const r = await call('POST', '/v1/projects', { body: { name: 'Acme' } })
    assert.equal(r.status, 201, JSON.stringify(r.json))
    pid = r.json.project.id
    assert.equal(r.json.project.name, 'Acme')
    assert.equal(app.schemas.get(pid).def.types.length, 0)
    assert.deepEqual(app.admin.datasets(pid).map((d) => `${d.name}:${d.visibility}`), ['production:public'])
    for (const tool of ['upsert_type', 'create_form', 'update_settings', 'call_api', 'describe_api']) assert.match(r.json.hint, new RegExp(tool))
    assert.equal(r.json.project.settings.delivery, undefined)
    const named = await call('POST', '/v1/projects', { body: { name: 'Staged', dataset: 'staging' } })
    assert.equal(named.status, 201)
    assert.equal(app.project(named.json.project.id).settings.defaultDataset, 'staging')
  })

  test('a stored settings.delivery from an older project is ignored', () => {
    const row = app.admin.db.prepare('SELECT settings FROM projects WHERE id = ?').get(pid) as { settings: string }
    app.admin.db.prepare('UPDATE projects SET settings = ? WHERE id = ?').run(JSON.stringify({ ...JSON.parse(row.settings), delivery: { maxAge: 5, staleWhileRevalidate: 7 } }), pid)
    const fresh = new App(loadConfig({ dataDir: join(tmp, 'http'), publicUrl: 'http://localhost:4499' }))
    const settings = fresh.project(pid).settings as unknown as Record<string, unknown>
    assert.equal(settings.delivery, undefined)
    assert.deepEqual(httpCachePolicy(settings), { maxAge: 60, sMaxAge: 60, staleWhileRevalidate: 600 })
  })

  test('removed inputs and routes answer clearly', async () => {
    const r = await call('POST', '/v1/projects', { body: { name: 'Old', starter: 'blog', locales: ['en'] } })
    assert.equal(r.status, 400)
    assert.equal(r.json.error.code, 'bad_request')
    assert.deepEqual(r.json.error.details.unknown, ['starter', 'locales'])
    assert.ok(r.json.error.hint)
    for (const path of ['/v1/starters', '/v1/project-setup']) assert.equal((await call('GET', path)).status, 404, path)
  })

  test('denials: anonymous, non-admin users and project tokens cannot create projects', async () => {
    const before = app.admin.listProjects().length
    assert.equal((await call('POST', '/v1/projects', { anon: true, body: { name: 'X' } })).status, 401)
    const denied = await call('POST', '/v1/projects', { session: editor, body: { name: 'X' } })
    assert.equal(denied.status, 403)
    const tok = await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'orbit-lantern-quiet-maple7', label: 'admin token', permissions: ['admin'] } })
    assert.ok([401, 403].includes((await call('POST', '/v1/projects', { token: tok.json.secret, body: { name: 'X' } })).status))
    assert.equal(app.admin.listProjects().length, before)
  })

  test('Projects home: include=status has the next step with its tools and, for admins, the health and member count', async () => {
    const list = (await call('GET', '/v1/projects?include=status')).json.projects
    const p = list.find((x: { id: string }) => x.id === pid)
    assert.equal(p.status.next.id, 'content_model')
    assert.deepEqual(p.status.next.tools, ['get_schema', 'upsert_type'])
    // TES-791: a project without a content model is not "Healthy": nothing fails, but it is not set up yet.
    assert.equal(p.status.health.status, 'setup')
    assert.ok(p.status.total >= p.status.done)
    assert.equal((await call('GET', '/v1/projects')).json.projects[0].status, undefined, 'only on request')
    app.identity.store.setMember(pid, app.admin.userByEmail('editor@np.test')!.id, 'editor', null)
    const mine = (await call('GET', '/v1/projects?include=status', { session: editor })).json.projects
    assert.equal(mine.length, 1)
    assert.equal(mine[0].status.health, undefined, 'health is for admins')
    assert.equal(mine[0].status.members, undefined, 'the member count is for admins')
    const asAdmin = (await call('GET', '/v1/projects?include=status')).json.projects.find((x: { id: string }) => x.id === pid)
    assert.equal(asAdmin.status.members, app.admin.members(pid).length)
    assert.ok(asAdmin.status.members >= 1)
    assert.notEqual(mine[0].status.next?.adminOnly, true, 'an editor gets a step they can do')
    // A webhook that keeps failing shows up.
    const hook = await call('POST', `/v1/projects/${pid}/hooks`, { body: { name: 'Deploy', url: 'https://example.com/hook', dataset: 'production' } })
    assert.equal(hook.status, 201, JSON.stringify(hook.json))
    app.admin.db.prepare('UPDATE webhooks SET consecutive_failures = 3 WHERE id = ?').run(hook.json.hook.id)
    const again = (await call('GET', '/v1/projects?include=status')).json.projects.find((x: { id: string }) => x.id === pid)
    assert.equal(again.status.health.status, 'warning')
    assert.equal(again.status.health.issues[0].id, 'webhooks')
  })

  test('MCP: create_project takes a name and a dataset; its hint and get_project_context name the next tools', async () => {
    const pat = await call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'orbit-lantern-quiet-maple7', label: 'setup agent' } })
    assert.equal(pat.status, 201, JSON.stringify(pat.json))
    const tools = (await rpc(pat.json.secret, 'tools/list')).result.tools as { name: string; annotations: Record<string, boolean>; inputSchema: { properties: Record<string, unknown>; required: string[] } }[]
    const create = tools.find((t) => t.name === 'create_project')!
    assert.equal(create.annotations.readOnlyHint, false)
    assert.deepEqual(Object.keys(create.inputSchema.properties).sort(), ['dataset', 'name', 'organizationId']) // 0.18: the organization
    assert.deepEqual(create.inputSchema.required, ['name'])
    for (const gone of ['get_project_setup', 'list_starters']) assert.ok(!tools.some((t) => t.name === gone), gone)
    const made = JSON.parse((await rpc(pat.json.secret, 'tools/call', { name: 'create_project', arguments: { name: 'Agent site', dataset: 'main' } })).result.content[0].text)
    assert.ok(made.project.id)
    assert.equal(app.project(made.project.id).settings.defaultDataset, 'main')
    assert.match(made.hint, /upsert_type.*create_form.*update_settings.*call_api/s)
    const gs = JSON.parse((await rpc(pat.json.secret, 'tools/call', { name: 'get_project_context', arguments: { project: made.project.id, setup: true } })).result.content[0].text).setup
    assert.deepEqual(gs.next.tools, ['get_schema', 'upsert_type'])
    assert.ok(gs.items.every((i: { tools: unknown }) => Array.isArray(i.tools)))
    const old = await rpc(pat.json.secret, 'tools/call', { name: 'create_project', arguments: { name: 'Old agent', site: 'landing' } })
    assert.ok(old.result?.isError, JSON.stringify(old))
    assert.equal(JSON.parse(old.result.content[0].text).error.code, 'invalid_arguments', 'the removed site argument is refused, not ignored (TES-526)')
  })

  test('denial: a personal agent token of a plain organization member (not an administrator or developer) cannot create projects', async () => {
    const pat = await call('POST', '/v1/auth/agent-tokens', { session: editor, body: { label: 'editor agent' } })
    assert.equal(pat.status, 201, JSON.stringify(pat.json))
    const tools = (await rpc(pat.json.secret, 'tools/list')).result.tools as { name: string }[]
    assert.ok(!tools.some((t) => t.name === 'create_project'))
    const before = app.admin.listProjects().length
    const r = await rpc(pat.json.secret, 'tools/call', { name: 'create_project', arguments: { name: 'Sneaky' } })
    assert.ok(r.error || r.result?.isError, JSON.stringify(r))
    assert.equal(app.admin.listProjects().length, before)
  })
})
