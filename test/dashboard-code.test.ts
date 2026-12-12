// TES-725 (0.135): the project dashboard in code. defineDashboard (sdk/dashboard.js) in separe.config.ts is deployed
// with `separe schema deploy` (POST …/schema/deploy { dashboard }) and checked like a save in the Studio; the dry run
// lists the changes against the dashboard in effect. A dashboard deployed from code is owned by code: the live write
// routes and update_settings { section: "dashboard" } answer 409 dashboard_managed_in_code until an admin hands it back
// (PUT …/owner, `separe schema owner live --dashboard`); a deploy over a dashboard arranged live needs --takeover. The
// definition as code: GET …/definition/code, MCP call_api, `separe schema pull --format dashboard`.
import '../src/cli/local-server.ts'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { securityHarness } from './security-helpers.ts'
import { activityEvents } from './activity-helpers.ts'
import { defineDashboard, section, widget, DashboardDefinitionError } from '../sdk/dashboard.js'
import { schemaCli } from '../sdk/cli/schema.ts'
import { diffDefinitions } from '../src/dashboards/service.ts'
import { checkStoredDashboard } from '../src/dashboards/definition.ts'
import { flat } from './cli-helpers.ts'

const h = await securityHarness({}, {})
after(() => h.cleanup())
const { app, call, pid } = h
const P = `/v1/dashboards/project/${pid}`
const D = `${P}/definition`
const DASHBOARD_SDK = pathToFileURL(resolve(import.meta.dirname, '../sdk/dashboard.js')).href
const SCHEMA = { types: [{ name: 'post', type: 'document', title: 'Post', fields: [{ name: 'title', type: 'string' }, { name: 'category', type: 'string' }] }] }
const deploy = (body: Record<string, unknown>, token?: string) => call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: SCHEMA, ...body }, ...(token ? { token } : {}) })
const stored = () => app.project(pid).settings.dashboard

test('defineDashboard: widths and keys filled in (stable from one deploy to the next), checked with paths', () => {
  const d = defineDashboard({ sections: [
    section('Today', [widget('recently-edited', { settings: { limit: 6 } }), widget('text', { width: 4, title: 'Note', settings: { text: 'Hi' } }), widget('text', { settings: { text: 'Two' } })]),
    { title: 'Plugins', widgets: [{ widget: 'seo.score' }, { key: 'mine', widget: 'query', width: 3, settings: { view: 'all-posts', display: 'number' } }] },
    section(null, [widget('api', { settings: { period: '30d' } })]),
  ] })
  assert.deepEqual(d, { sections: [
    { key: 'today', title: 'Today', widgets: [
      { key: 'recently-edited', widget: 'recently-edited', width: 6, settings: { limit: 6 } },
      { key: 'text', widget: 'text', width: 4, title: 'Note', settings: { text: 'Hi' } },
      { key: 'text-2', widget: 'text', width: 6, settings: { text: 'Two' } },
    ] },
    { key: 'plugins', title: 'Plugins', widgets: [{ key: 'seo-score', widget: 'seo.score', width: 6 }, { key: 'mine', widget: 'query', width: 3, settings: { view: 'all-posts', display: 'number' } }] },
    { key: 's3', widgets: [{ key: 'api', widget: 'api', width: 6, settings: { period: '30d' } }] },
  ] })
  assert.deepEqual(defineDashboard(d), d, 'running it twice changes nothing')
  // A section titled like a widget id gets its own key.
  assert.deepEqual(defineDashboard({ sections: [section('API', [widget('api')])] }).sections[0].key, 'api-2')
  const fails = (input: unknown, path: string | undefined, message: RegExp) => assert.throws(() => defineDashboard(input as never), (e: unknown) => e instanceof DashboardDefinitionError && e.path === path && message.test(e.message))
  fails({ sections: [{ widgets: [{ widget: 'api', width: 2 }] }] }, 'sections[0].widgets[0].width', /3 to 12/)
  fails({ sections: [{ widgets: [{ widget: 'api', size: 'half' }] }] }, 'sections[0].widgets[0]', /unknown key "size"/)
  fails({ sections: [{ widgets: [{ key: 'a', widget: 'api' }, { key: 'a', widget: 'tasks' }] }] }, 'sections[0].widgets[1].key', /used twice/)
  fails({ sections: [{ widgets: [{ widget: 'Not An Id' }] }] }, 'sections[0].widgets[0].widget', /widget id/)
  fails({ sections: [] }, 'sections', /1 to 12 sections/)
  fails({ sections: [{ widgets: [] }], extra: 1 }, undefined, /unknown key "extra"/)

  // The types: the built-in widgets' settings are typed, a plugin's are open; View, Query and Text need settings.
  const typeChecks = () => {
    // @ts-expect-error View needs settings.view
    widget('view')
    // @ts-expect-error not a display of the Query widget
    widget('query', { settings: { view: 'x', display: 'pie' } })
    // @ts-expect-error not a built-in widget, and a plugin's has a dot
    widget('recently-edit')
    // @ts-expect-error a width is 3 to 12 grid columns
    widget('api', { width: 2 })
    // @ts-expect-error api takes a period
    defineDashboard({ sections: [{ widgets: [{ widget: 'api', settings: { period: 'weekly' } }] }] })
    widget('seo-insights.search', { settings: { anything: true } })
  }
  void typeChecks
})

test('the diff: added, removed, changed and moved sections and widgets, by key', () => {
  const before = [{ key: 'a', title: 'A', widgets: [{ key: 'x', widget: 'api', width: 6 }, { key: 'y', widget: 'tasks', width: 6 }, { key: 'z', widget: 'health', width: 6 }] }, { key: 'b', widgets: [] }]
  const after = [{ key: 'c', widgets: [{ key: 'y', widget: 'tasks', width: 6 }] }, { key: 'a', title: 'Renamed', widgets: [{ key: 'z', widget: 'health', width: 12 }, { key: 'x', widget: 'api', width: 6 }, { key: 'n', widget: 'text', width: 6, settings: { text: 'x' } }] }]
  const changes = diffDefinitions(before, after).map((c) => `${c.kind} ${c.key}${c.fields ? ` ${c.fields.join(',')}` : ''}${c.from ? ` from ${c.from}` : ''}`)
  assert.deepEqual(changes.sort(), [
    'section_added c', 'section_changed a title', 'section_removed b',
    'widget_added n', 'widget_changed z width', 'widget_moved x', 'widget_moved y from a',
  ].sort())
  assert.deepEqual(diffDefinitions(after, after), [])
})

const DEF = defineDashboard({ sections: [
  section('Today', [widget('recently-edited', { width: 4 }), widget('text', { width: 8, title: 'House rules', settings: { text: '**Be kind.**' } })]),
  section('Blog', [widget('query', { width: 3, title: 'Posts', settings: { view: 'all-posts' } })]),
] })

test('setup: the schema and a shared saved view', async () => {
  assert.ok((await deploy({})).status < 300)
  const r = await call('PUT', `/v1/views/documents/all-posts?scope=project:${pid}&dataset=production`, { body: { type: 'post', name: 'All posts', kind: 'table' } })
  assert.ok(r.status < 300, r.text)
})

test('deploy: the dry run lists the changes against the default; the first deploy takes the dashboard over; up to date after', async () => {
  const dry = await deploy({ dashboard: DEF, dryRun: true })
  assert.equal(dry.status, 200, dry.text)
  const d = dry.json.dashboard
  assert.deepEqual([d.dryRun, d.saved, d.changed, d.from, d.owner, d.firstDeploy, d.source, d.sections, d.widgets], [true, false, true, 'live', 'code', true, 'custom', 2, 3])
  assert.ok(d.changes.some((c: any) => c.kind === 'section_added' && c.key === 'today'))
  assert.ok(d.changes.some((c: any) => c.kind === 'widget_moved' && c.key === 'recently-edited' && c.from === 'main'), 'the default\'s widget keys are their ids')
  assert.equal(stored(), undefined, 'a dry run saves nothing')
  const r = await deploy({ dashboard: DEF })
  assert.equal(r.json.dashboard.saved, true, r.text)
  assert.equal(stored()?.owner, 'code')
  const v = await call('GET', P)
  assert.deepEqual([v.json.dashboard.custom, v.json.dashboard.owner, v.json.dashboard.editable], [true, 'code', false])
  assert.deepEqual(v.json.sections.map((s: any) => s.title), ['Today', 'Blog'])
  const [ev] = activityEvents(app, { projectId: pid, action: 'dashboard.updated' })
  assert.deepEqual(ev?.details, { sections: 2, widgets: 3, created: true, via: 'code' })
  const again = await deploy({ dashboard: DEF })
  assert.deepEqual([again.json.dashboard.changed, again.json.dashboard.saved, again.json.dashboard.changes], [false, false, []])
  // A schema deploy without `dashboard` leaves it alone.
  assert.equal((await deploy({})).json.dashboard, undefined)
  assert.equal(stored()?.owner, 'code')
})

test('a dashboard managed in code: the live write routes and update_settings answer 409 with the way to change it', async () => {
  const body = { sections: [{ widgets: [{ widget: 'tasks', width: 6 }] }] }
  for (const [method, path, b] of [['PUT', D, body], ['PUT', `${D}?dryRun=1`, body], ['PATCH', D, { widgets: { text: { width: 6 } } }], ['DELETE', D, undefined]] as const) {
    const r = await call(method, path, b ? { body: b } : {})
    assert.equal(r.status, 409, `${method} ${path}: ${r.text}`)
    assert.equal(r.json.error.code, 'dashboard_managed_in_code')
    assert.match(r.json.error.hint, /separe\.config\.ts/)
    assert.match(r.json.error.hint, /\/owner/)
  }
  const admin = await h.token(['admin'])
  const mcp = await call('POST', '/mcp?toolsets=core', { token: admin, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'update_settings', arguments: { section: 'dashboard', value: body, dryRun: true } } } })
  assert.equal(mcp.json.result.isError, true)
  assert.match(mcp.json.result.content[0].text, /dashboard_managed_in_code/)
  // Reading still works and says who owns it.
  const read = await call('GET', D)
  assert.deepEqual([read.status, read.json.dashboard.owner, read.json.dashboard.editable], [200, 'code', false])
})

test('deploy: changes come back as a diff; problems in the answer with code, path and hint; the schema part is unaffected', async () => {
  const next = defineDashboard({ sections: [
    section('Today', [widget('recently-edited', { width: 6 }), widget('tasks')]),
    section('Blog', [widget('query', { width: 6, title: 'Posts', settings: { view: 'all-posts' } })]),
  ] })
  const dry = await deploy({ dashboard: next, dryRun: true })
  const kinds = dry.json.dashboard.changes.map((c: any) => `${c.kind} ${c.key}${c.fields ? ` ${c.fields.join(',')}` : ''}`)
  assert.deepEqual(kinds.sort(), ['widget_added tasks', 'widget_changed query width', 'widget_changed recently-edited width', 'widget_removed text'].sort())
  for (const [dashboard, code, path] of [
    [{ sections: [{ widgets: [{ widget: 'nope', width: 6 }] }] }, 'unknown_dashboard_widget', 'sections[0].widgets[0].widget'],
    [{ sections: [{ widgets: [{ widget: 'query', width: 6, settings: { view: 'missing-view' } }] }] }, 'invalid_widget_settings', 'sections[0].widgets[0].settings'],
    [{ sections: [{ widgets: [{ widget: 'api', width: 6, settings: { period: 'weekly' } }] }] }, 'invalid_widget_settings', 'sections[0].widgets[0].settings'],
    [{ sections: [{ widgets: [{ widget: 'api', width: 1 }] }] }, 'invalid_dashboard', 'sections[0].widgets[0].width'],
  ] as const) {
    const r = await deploy({ dashboard })
    assert.equal(r.status, 200, r.text)
    assert.deepEqual([r.json.dashboard.saved, r.json.dashboard.code, r.json.dashboard.path], [false, code, path], JSON.stringify(r.json.dashboard))
    assert.ok(r.json.dashboard.hint, 'a hint')
  }
  assert.deepEqual(stored()?.sections, DEF.sections, 'nothing changed')
  assert.ok((await deploy({ dashboard: next })).json.dashboard.saved)
})

test('ownership: an admin hands the dashboard to live editing (dry run first) and back; a deploy over a live arrangement needs takeover', async () => {
  const editor = await h.member('editor@code.test', 'editor')
  const developer = await h.token(['schema:write', 'content:read'])
  const O = `${P}/owner`
  assert.equal((await call('PUT', O, { body: { owner: 'live' }, cookie: editor.cookie, csrf: editor.csrf })).status, 403, 'an editor')
  assert.equal((await call('PUT', O, { body: { owner: 'live' }, token: developer })).status, 403, 'a token without admin')
  assert.equal((await call('PUT', O, { body: { owner: 'live' }, anonymous: true })).status, 401)
  assert.equal((await call('PUT', O, { body: { owner: 'nobody' } })).status, 400)
  assert.equal((await call('PUT', `/v1/dashboards/organization/${app.project(pid).organizationId}/owner`, { body: { owner: 'live' } })).status, 404, 'organization dashboards are fixed')
  const dry = await call('PUT', O, { body: { owner: 'live', dryRun: true } })
  assert.deepEqual([dry.json.from, dry.json.owner, dry.json.changed, dry.json.saved], ['code', 'live', true, false])
  assert.equal(stored()?.owner, 'code')
  const r = await call('PUT', O, { body: { owner: 'live' } })
  assert.equal(r.json.saved, true, r.text)
  assert.match(r.json.note, /--takeover/)
  assert.equal(stored()?.owner, undefined)
  assert.ok(stored()?.sections, 'the definition stays')
  assert.equal(activityEvents(app, { projectId: pid, action: 'dashboard.owner_changed' }).at(0)?.details?.owner, 'live')
  // Live again: the Studio's save works, and the view is editable.
  assert.equal((await call('PATCH', D, { body: { widgets: { tasks: { width: 12 } } } })).status, 200)
  assert.equal((await call('GET', P)).json.dashboard.editable, true)
  // A deploy would replace the arrangement: refused without takeover, nothing saved.
  const blocked = await deploy({ dashboard: DEF }, developer)
  assert.equal(blocked.json.dashboard.code, 'dashboard_managed_live', blocked.text)
  assert.match(blocked.json.dashboard.hint, /--format dashboard/)
  assert.equal(stored()?.owner, undefined)
  const taken = await deploy({ dashboard: DEF, takeover: true }, developer)
  assert.equal(taken.json.dashboard.saved, true, taken.text)
  assert.equal(stored()?.owner, 'code')
  // Back to code without a deploy: the stored definition becomes read-only.
  await call('PUT', O, { body: { owner: 'live' } })
  assert.equal((await call('PUT', O, { body: { owner: 'code' } })).json.owner, 'code')
  assert.equal((await call('DELETE', D)).status, 409)
})

test('dashboard: null deploys the default dashboard, managed in code; archives keep the owner', async () => {
  const r = await deploy({ dashboard: null })
  assert.deepEqual([r.json.dashboard.saved, r.json.dashboard.source], [true, 'default'], r.text)
  assert.deepEqual(Object.keys(stored() ?? {}).sort(), ['owner', 'updatedAt', 'updatedBy'])
  const v = await call('GET', P)
  assert.deepEqual([v.json.dashboard.custom, v.json.dashboard.owner, v.json.dashboard.editable], [false, 'code', false])
  assert.deepEqual(checkStoredDashboard(stored()), stored())
  assert.deepEqual(checkStoredDashboard({ ...DEF, owner: 'code' }), { ...DEF, owner: 'code' })
  assert.throws(() => checkStoredDashboard({ owner: 'robots' }), /owner/)
  assert.equal((await deploy({ dashboard: DEF })).json.dashboard.saved, true)
})

test('the definition as code: GET …/definition/code (schema:write, also over MCP call_api) write a module that deploys back unchanged', async () => {
  const developer = await h.token(['schema:write', 'content:read'])
  const reader = await h.token(['content:read'])
  const r = await call('GET', `${D}/code`, { token: developer })
  assert.equal(r.status, 200, r.text)
  assert.match(r.text, /import \{ defineDashboard \} from 'separe\/dashboard'/)
  assert.match(r.text, /from the dashboard deployed from code/)
  assert.equal((await call('GET', `${D}/code`, { token: reader })).status, 403)
  assert.equal((await call('GET', `${D}/code`, { anonymous: true })).status, 401)
  const file = join(h.dir, 'separe.dashboard.ts')
  writeFileSync(file, r.text.replace("'separe/dashboard'", JSON.stringify(DASHBOARD_SDK)))
  const mod = await import(pathToFileURL(file).href)
  assert.deepEqual(mod.default, stored() && { sections: stored()!.sections })
  // MCP: the same text, for a coding agent.
  const mcp = async (token: string) => (await call('POST', '/mcp', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'call_api', arguments: { method: 'GET', path: `${D}/code` } } } })).json.result
  const res = await mcp(developer)
  assert.ok(!res.isError, JSON.stringify(res))
  assert.match(res.content[0].text, /defineDashboard\(\{/)
  assert.equal((await mcp(reader)).isError, true, 'a reader without schema:write')
})

test('the CLI: deploy with a dry run and its diff, up to date, pull --format dashboard, owner --dashboard, the takeover', async () => {
  const developer = await h.token(['schema:write', 'content:read'])
  const admin = await h.token(['admin'])
  const viaHttp = ((url: string, init?: RequestInit) => h.http.request(url, init)) as never
  let n = 0
  let config = ''
  // A new file each time: the config is an ES module, imported once per path.
  const writeConfig = (dashboard: string) => writeFileSync(config = join(h.dir, `separe-${++n}.config.ts`), [
    `import { defineConfig } from ${JSON.stringify(pathToFileURL(resolve(import.meta.dirname, '../sdk/schema.js')).href)}`,
    `import { defineDashboard, section, widget } from ${JSON.stringify(DASHBOARD_SDK)}`,
    `export default defineConfig({ projectId: ${JSON.stringify(pid)}, api: { url: 'http://cms.test' }, schema: ${JSON.stringify(SCHEMA)}, dashboard: ${dashboard} })`,
  ].join('\n'))
  const run = async (args: string[], token = developer) => {
    const out: string[] = []
    const err = process.stderr.write.bind(process.stderr)
    process.stderr.write = ((s: string) => { out.push(String(s)); return true }) as typeof process.stderr.write
    const stdout = process.stdout.write.bind(process.stdout)
    process.stdout.write = ((s: string) => { out.push(String(s)); return true }) as typeof process.stdout.write
    try { return { code: await schemaCli(['schema', ...args, '--config', config, '--token', token], (s) => out.push(s), { fetch: viaHttp }), out: out.join('') } } finally { process.stderr.write = err; process.stdout.write = stdout }
  }
  writeConfig("defineDashboard({ sections: [section('Today', [widget('recently-edited', { width: 4 }), widget('text', { width: 8, title: 'House rules', settings: { text: '**Be kind.**' } })]), section('Blog', [widget('query', { width: 3, title: 'Posts', settings: { view: 'all-posts' } })])] })")
  const same = await run(['deploy'])
  assert.equal(same.code, 0, same.out)
  assert.match(flat(same.out), /Dashboard: 2 sections, 3 widgets, valid, up to date/)
  writeConfig("defineDashboard({ sections: [section('Today', [widget('recently-edited', { width: 6 }), widget('tasks')])] })")
  const diff = await run(['diff', '--exit-code'])
  assert.equal(diff.code, 1, diff.out)
  assert.match(flat(diff.out), /Dashboard: 1 section, 2 widgets, valid, will be updated/)
  assert.match(diff.out, /\+ widget tasks in today/)
  assert.match(diff.out, /~ widget recently-edited in today: width/)
  assert.match(diff.out, /- section blog/)
  const skipped = await run(['deploy', '--dry-run', '--skip-dashboard'])
  assert.doesNotMatch(skipped.out, /Dashboard:/)
  const done = await run(['deploy'])
  assert.equal(done.code, 0, done.out)
  assert.match(flat(done.out), /Deployed the project dashboard \(1 section, 2 widgets\)/)
  assert.deepEqual(stored()?.sections?.map((s) => s.key), ['today'])
  // An invalid dashboard: exit 1 with the code and hint; nothing changes.
  writeConfig("{ sections: [{ widgets: [{ widget: 'nope', width: 6 }] }] }")
  const bad = await run(['deploy'])
  assert.equal(bad.code, 1, bad.out)
  assert.match(bad.out, /Dashboard not deployed: unknown_dashboard_widget/)
  // pull --format dashboard writes the module.
  const out = join(h.dir, 'pulled.dashboard.ts')
  const pulled = await run(['pull', '--format', 'dashboard', '--out', out])
  assert.equal(pulled.code, 0, pulled.out)
  assert.match(readFileSync(out, 'utf8'), /widget: 'tasks'/)
  // owner --dashboard: shown with any token; changed by an admin; then the deploy needs --takeover.
  assert.match((await run(['owner', '--dashboard'])).out, /Dashboard owner: code/)
  assert.equal((await run(['owner', 'live', '--dashboard'])).code, 1, 'schema:write cannot hand it over')
  const live = await run(['owner', 'live', '--dashboard'], admin)
  assert.equal(live.code, 0, live.out)
  assert.match(live.out, /Changed the dashboard owner: code → live/)
  writeConfig("defineDashboard({ sections: [section('Today', [widget('tasks')])] })")
  const blocked = await run(['deploy'])
  assert.equal(blocked.code, 2, blocked.out)
  assert.match(blocked.out, /--format dashboard/)
  const taken = await run(['deploy', '--takeover'])
  assert.equal(taken.code, 0, taken.out)
  assert.match(taken.out, /managed in code from now on/)
  assert.equal(stored()?.owner, 'code')
})
