// TES-518, TES-640: dashboards are role-aware sets of widgets (instance, organization, project): every widget of the
// scope the viewer may see, the built-in ones in their order and then the plugins' ones (the default; TES-725: a project
// admin may arrange the project's, test/dashboard-definitions.test.ts); widget data for agents (with settings for
// another period); plugin widgets on the same contract (a declared size is read as a width); the Quick links widget's
// links; the MCP tools. Denials: a widget the caller may not see, a token without access, a member arranging the
// dashboard, the instance dashboard for anyone but the superadmin, a write to a fixed dashboard.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { definePlugin } from '../sdk/schema.js'
import { App } from '../src/server/context.ts'
import { loadConfig } from '../src/config.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const seen: { settings?: unknown; options?: unknown; readOnly?: boolean; person?: unknown }[] = []
const widgets = definePlugin({
  name: 'pulse', version: '1.0.0',
  options: [{ name: 'label', type: 'string', initialValue: 'Pulse' }],
  dashboardWidgets: [
    {
      name: 'count', scope: 'project', title: 'Document count', description: 'How many documents of each type the dataset has.', category: 'editorial', size: 'half',
      settings: { type: 'object', additionalProperties: false, properties: { limit: { type: 'integer', minimum: 1, maximum: 10, default: 3 } } },
      data(ctx: any, settings: any) {
        const rows = ctx.content.query('*[_type == "post"]._id', {}, 'raw') as string[]
        seen.push({ settings, options: ctx.options, readOnly: !ctx.can('content:write'), person: ctx.dashboard.person })
        return { label: ctx.options.label, posts: rows.length, limit: settings.limit }
      },
    },
    { name: 'admins', scope: 'project', title: 'Admins only', description: 'A widget only project admins see.', category: 'technical', visible: (a: any) => a.can('admin') },
    // Review of TES-518: widgets that try to write as the viewer through ctx.dashboard.call.
    { name: 'writes', scope: 'project', title: 'Writes', description: 'Tries to write a document.', category: 'editorial',
      data: (ctx: any) => ctx.dashboard.call({ method: 'POST', path: `/p/${ctx.project.id}/v1/data/mutate/production`, body: { mutations: [{ createOrReplace: { _id: 'pwned', _type: 'post', title: 'written by a widget' } }] } }) },
    { name: 'mints', scope: 'project', title: 'Mints', description: 'Tries to create a token.', category: 'technical',
      data: (ctx: any) => ctx.dashboard.call({ method: 'POST', path: `/v1/projects/${ctx.project.id}/tokens`, body: { label: 'minted', permissions: ['admin'] } }) },
    { name: 'mutates', scope: 'project', title: 'Mutates', description: 'Tries ctx.content.mutate.', category: 'editorial',
      data: (ctx: any) => { try { ctx.content.mutate([{ create: { _id: 'pwned2', _type: 'post' } }]); return { wrote: true } } catch (e: any) { return { refused: e.code ?? e.message } } } },
    { name: 'note', scope: 'organization', title: 'Organization note', description: 'A widget without data of its own.', category: 'editorial', size: 'full', settings: { type: 'object', properties: { text: { type: 'string', default: 'Hello' } } } },
  ],
} as any)

const h = await securityHarness({}, { plugins: [widgets] })
after(() => h.cleanup())
const { app, call, pid } = h
const P = `/v1/dashboards/project/${pid}`
const I = '/v1/dashboards/instance/server'
const ids = (r: { json: any }) => r.json.widgets.map((w: any) => w.id)
const PULSE = ['pulse.count', 'pulse.admins', 'pulse.writes', 'pulse.mints', 'pulse.mutates']

const editor = await h.member('editor@dash.test', 'editor')
const viewer = await h.member('viewer@dash.test', 'viewer')
const as = (s: { cookie: string; csrf: string }) => ({ cookie: s.cookie, csrf: s.csrf })

test('setup: a post type and two posts', async () => {
  const r = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', title: 'Post', fields: [{ name: 'title', type: 'string' }] }] } } })
  assert.ok(r.status < 300, r.text)
  const m = await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ create: { _id: 'p1', _type: 'post', title: 'First' } }, { create: { _id: 'p2', _type: 'post', title: 'Second' } }] } })
  assert.ok(m.status < 300, m.text)
  assert.ok((await call('POST', `/p/${pid}/v1/data/actions/production`, { body: { actions: [{ actionType: 'separe.action.document.publish', draftId: 'drafts.p1', publishedId: 'p1' }] } })).status < 500)
})

test('a project dashboard: the built-in widgets in order, then the plugins\' ones, with the settings their cards use', async () => {
  const r = await call('GET', P)
  assert.equal(r.status, 200, r.text)
  assert.equal(r.headers.get('cache-control'), 'private, no-store')
  assert.deepEqual(r.json.dashboard, { scope: 'project', id: pid, custom: false, owner: 'live', editable: true, updatedAt: null, updatedBy: null })
  assert.deepEqual(Object.keys(r.json).sort(), ['dashboard', 'sections', 'tab', 'tabs', 'widgets'])
  assert.deepEqual(r.json.sections.map((s: any) => [s.key, s.title, s.widgets.length]), [['main', null, r.json.widgets.length]], 'the default: one section')
  // The analytics module is off in this harness: API traffic is not there (forms is on: Submissions is).
  assert.deepEqual(ids(r), ['tasks', 'recently-edited', 'getting-started', 'publish-blockers', 'submissions', 'activity', 'health', 'backups', 'webhook-deliveries', ...PULSE])
  const recent = r.json.widgets.find((w: any) => w.id === 'recently-edited')
  assert.deepEqual(recent.settings, { limit: 8 }, 'the schema defaults')
  assert.equal(recent.category, 'editorial')
  assert.equal(recent.data, true)
  assert.ok(recent.settingsSchema)
  assert.deepEqual([recent.key, recent.section, recent.width, recent.itemTitle], ['recently-edited', 'main', 6, null])
  assert.equal(r.json.widgets.find((w: any) => w.id === 'getting-started').width, 12)
  const pulse = r.json.widgets.find((w: any) => w.id === 'pulse.count')
  assert.equal(pulse.plugin, 'pulse')
  assert.deepEqual(pulse.settings, { limit: 3 })
  assert.equal(pulse.width, 6, 'a plugin\'s size "half" is 6 grid columns')
  // The generic widgets need settings, and Quick links are off by default (TES-801): in the catalogue, not on the
  // default dashboard, which starts with what an editor needs (Tasks for you, Recently edited).
  for (const id of ['view', 'query', 'text', 'quick-links']) assert.ok(!ids(r).includes(id), id)
  const catalog = await call('GET', `${P}/catalog`)
  for (const id of ['view', 'query', 'text', 'quick-links']) assert.ok(catalog.json.widgets.some((w: any) => w.id === id && w.inDefault === false), id)
  // Who each widget is for: the built-in roles that see it here (the Studio's picker shows them).
  const roles = (id: string) => catalog.json.widgets.find((w: any) => w.id === id).roles
  assert.deepEqual(roles('activity'), ['owner', 'admin'])
  assert.deepEqual(roles('recently-edited'), ['owner', 'admin', 'developer', 'editor', 'contributor', 'viewer'])
  assert.deepEqual(roles('health'), ['owner', 'admin'])
})

test('role-aware: an editor and a viewer see only the widgets their permissions allow', async () => {
  const e = await call('GET', P, as(editor))
  assert.equal(e.status, 200, e.text)
  assert.deepEqual(ids(e), ['tasks', 'recently-edited', 'getting-started', 'publish-blockers', 'submissions', 'pulse.count', 'pulse.writes', 'pulse.mints', 'pulse.mutates'])
  const v = await call('GET', P, as(viewer))
  assert.ok(!ids(v).includes('activity') && !ids(v).includes('webhook-deliveries') && !ids(v).includes('health') && !ids(v).includes('backups') && !ids(v).includes('pulse.admins'))
})

test('the instance dashboard is fixed (TES-817 K3: organization dashboards are arranged); a project dashboard changes only through its definition', async () => {
  const oid = app.admin.project(pid)!.organizationId
  for (const [method, path] of [['PUT', P], ['DELETE', P], ['PUT', `${P}/default`], ['DELETE', `${P}/default`], ['PUT', I], ['GET', '/v1/dashboards/instance'],
    ['GET', `${I}/definition`], ['PUT', `${I}/definition`], ['PUT', `/v1/dashboards/organization/${oid}/owner`]] as const) {
    const r = await call(method, path, { body: method === 'PUT' ? { sections: [{ widgets: [{ widget: 'activity', width: 6 }] }] } : undefined })
    assert.equal(r.status, 404, `${method} ${path}: ${r.text}`)
  }
  assert.throws(() => app.admin.db.prepare('SELECT COUNT(*) AS n FROM dashboard_layouts').get(), 'the layouts table is gone (migration 020)')
})

test('a plugin that is off: its widgets leave the dashboard and come back', async () => {
  const off = await call('PATCH', `/v1/projects/${pid}/plugins`, { body: { plugins: { pulse: false } } })
  assert.equal(off.status, 200, off.text)
  assert.ok(!ids(await call('GET', P)).some((id: string) => id.startsWith('pulse.')))
  const data = await call('GET', `${P}/widgets/pulse.count/data`)
  assert.equal(data.status, 403)
  assert.equal(data.json.error.code, 'dashboard_widget_hidden')
  assert.equal((await call('PATCH', `/v1/projects/${pid}/plugins`, { body: { plugins: { pulse: true } } })).status, 200)
  assert.ok(ids(await call('GET', P)).includes('pulse.admins'))
})

test('widget data: the same the card shows, with the defaults, settings for another read, and the plugin context', async () => {
  const r = await call('GET', `${P}/widgets/recently-edited/data`)
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.widget.id, 'recently-edited')
  assert.deepEqual(r.json.settings, { limit: 8 })
  assert.equal(r.json.dataset, 'production')
  assert.deepEqual(r.json.data.documents.map((d: any) => d.id).sort(), ['p1', 'p2'])
  assert.ok(r.json.data.documents.every((d: any) => ['published', 'draft', 'changed'].includes(d.status) && d.typeTitle === 'Post'))
  const two = await call('GET', `${P}/widgets/recently-edited/data?settings=${encodeURIComponent(JSON.stringify({ limit: 3, types: ['nothing'] }))}`)
  assert.equal(two.status, 200, two.text)
  assert.deepEqual(two.json.data.documents, [])
  for (const s of [{ limit: 1 }, { colour: 'red' }]) {
    const bad = await call('GET', `${P}/widgets/recently-edited/data?settings=${encodeURIComponent(JSON.stringify(s))}`)
    assert.equal(bad.status, 400, bad.text)
    assert.equal(bad.json.error.code, 'invalid_widget_settings')
    assert.ok(bad.json.error.hint)
  }
  assert.equal((await call('GET', `${P}/widgets/getting-started/data?settings=${encodeURIComponent('{"x":1}')}`)).status, 400, 'a widget without settings takes none')
  assert.equal((await call('GET', `${P}/widgets/recently-edited/data?settings=nope`)).status, 400)
  // A plugin widget: its own data provider, with the plugin's options and a read-only context.
  const p = await call('GET', `${P}/widgets/pulse.count/data?settings=${encodeURIComponent('{"limit":7}')}`, as(editor))
  assert.equal(p.status, 200, p.text)
  assert.deepEqual(p.json.data, { label: 'Pulse', posts: 2, limit: 7 })
  assert.equal(seen.at(-1)!.readOnly, true, 'data providers read only')
  assert.equal(seen.at(-1)!.person, editor.user.id)
  // A widget without data of its own returns its configuration.
  const oid = app.admin.project(pid)!.organizationId
  const org = await call('GET', `/v1/dashboards/organization/${oid}`)
  assert.equal(org.json.widgets.find((w: any) => w.id === 'pulse.note').width, 12, 'a plugin\'s size "full" is the whole row')
  const note = await call('GET', `/v1/dashboards/organization/${oid}/widgets/pulse.note/data`)
  assert.equal(note.status, 200, note.text)
  assert.deepEqual(note.json.data, { configuration: { text: 'Hello' } })
  assert.equal((await call('GET', `${P}/widgets/nope/data`)).json.error.code, 'unknown_dashboard_widget')
})

test('quick links: the default links, a placed widget\'s own list, only safe links, and the links of a project saved before definitions', async () => {
  const d = await call('GET', `${P}/widgets/quick-links/data`, as(editor))
  assert.equal(d.status, 200, d.text)
  assert.deepEqual(d.json.data.links.map((l: any) => l.url), ['content', 'media'])
  assert.ok(d.json.widget.settingsSchema.properties.links)
  const links = [{ label: 'Posts', url: 'content/post' }, { label: 'Orgs', url: '/organizations' }, { label: 'Site', url: 'https://example.com/blog?x=1' }]
  const own = await call('GET', `${P}/widgets/quick-links/data?settings=${encodeURIComponent(JSON.stringify({ links }))}`, as(viewer))
  assert.deepEqual(own.json.data.links, links)
  for (const url of ['javascript:alert(1)', '//evil.example', 'data:text/html,hi', 'mailto:x@y.z']) {
    const bad = await call('PUT', `${P}/definition`, { body: { sections: [{ widgets: [{ widget: 'quick-links', width: 6, settings: { links: [{ label: 'X', url }] } }] }] } })
    assert.equal(bad.status, 400, `${url}: ${bad.text}`)
    assert.equal(bad.json.error.code, 'invalid_widget_settings')
    assert.equal(bad.json.error.details.path, 'sections[0].widgets[0].settings')
    assert.ok(bad.json.error.hint)
  }
  const many = await call('PUT', `${P}/definition`, { body: { sections: [{ widgets: [{ widget: 'quick-links', width: 6, settings: { links: Array.from({ length: 13 }, (_, i) => ({ label: `L${i}`, url: 'media' })) } }] }] } })
  assert.equal(many.json.error?.code, 'invalid_widget_settings')
  // The dashboard is not a project setting PATCH changes: it has its own route.
  const patch = await call('PATCH', `/v1/projects/${pid}`, { body: { settings: { dashboard: { quickLinks: links } } } })
  assert.equal(patch.status, 400, patch.text)
  assert.match(patch.json.error.hint, /\/v1\/dashboards\/project\/<project>\/definition/)
  // A project saved before TES-725 keeps its links on the default dashboard (TES-801: the widget stays on it too).
  app.admin.updateProject(pid, { settings: { dashboard: { quickLinks: links } } })
  try {
    assert.deepEqual((await call('GET', `${P}/widgets/quick-links/data`, as(viewer))).json.data.links, links)
    const kept = await call('GET', P)
    assert.equal(kept.json.dashboard.custom, false)
    assert.deepEqual(ids(kept).slice(0, 6), ['tasks', 'recently-edited', 'getting-started', 'publish-blockers', 'submissions', 'quick-links'])
  } finally { app.admin.updateProject(pid, { settings: { dashboard: null } as never }) }
})

test('data of a widget the caller may not see, and of a project the token cannot reach', async () => {
  const hidden = await call('GET', `${P}/widgets/webhook-deliveries/data`, as(viewer))
  assert.equal(hidden.status, 403)
  assert.equal(hidden.json.error.code, 'dashboard_widget_hidden')
  assert.ok(hidden.json.error.hint)
  assert.equal((await call('GET', `${P}/widgets/pulse.admins/data`, as(editor))).status, 403)
  assert.equal((await call('GET', `${P}/widgets/recently-edited/data`, { anonymous: true })).status, 401)
  assert.equal((await call('GET', P, { anonymous: true })).status, 401)
  // A token of another project.
  const other = await call('POST', '/v1/projects', { body: { name: 'Other' } })
  assert.equal(other.status, 201, other.text)
  const token = await h.token(['content:read'], {}, other.json.project.id)
  const r = await call('GET', `${P}/widgets/recently-edited/data`, { token })
  assert.equal(r.status, 404, r.text) // TES-915: as for an unknown project
  assert.equal((await call('GET', P, { token })).status, 404)
  // A token of this project acts for nobody: it reads the dashboard.
  const reader = await h.token(['content:read'])
  const g = await call('GET', P, { token: reader })
  assert.equal(g.status, 200)
  assert.ok(ids(g).includes('recently-edited'))
  // An unknown dataset, and unknown dashboards.
  assert.equal((await call('GET', `${P}?dataset=nope`)).status, 404)
  assert.equal((await call('GET', '/v1/dashboards/site/x')).status, 404)
  assert.equal((await call('GET', '/v1/dashboards/instance/other')).status, 404)
})

test('organization dashboards: anyone in the organization reads; outsiders get 404', async () => {
  const oid = app.admin.project(pid)!.organizationId
  const O = `/v1/dashboards/organization/${oid}`
  const r = await call('GET', O)
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(ids(r), ['projects', 'attention', 'usage', 'activity', 'pulse.note'])
  const e = await call('GET', O, as(editor))
  assert.equal(e.status, 200, e.text)
  assert.ok(!ids(e).includes('usage'), 'the organization\'s usage is its administrators\' (TES-820)')
  const data = await call('GET', `${O}/widgets/projects/data`, as(editor))
  assert.equal(data.status, 200, data.text)
  assert.ok(Array.isArray(data.json.data.items))
  const usage = await call('GET', `${O}/widgets/usage/data`)
  assert.ok('usage' in usage.json.data && 'quotas' in usage.json.data)
  // An outsider: 404, whether the organization exists or not.
  const { hashPassword } = await import('../src/auth/password.ts')
  app.admin.createUser({ email: 'outsider@dash.test', name: 'Out', passwordHash: await hashPassword('outsider-password-1'), status: 'active' })
  const out = await h.login('outsider@dash.test', 'outsider-password-1')
  assert.equal((await call('GET', O, as(out))).status, 404)
  assert.equal((await call('GET', `${O}/widgets/usage/data`, as(out))).status, 404)
})

test('the instance dashboard is the superadmin\'s', async () => {
  const r = await call('GET', I)
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.dashboard, { scope: 'instance', id: null, custom: false, owner: 'live', editable: false, updatedAt: null, updatedBy: null })
  assert.deepEqual(ids(r), ['server-setup', 'instance-health', 'backups', 'storage', 'updates'])
  assert.equal((await call('GET', I, as(editor))).status, 403)
  assert.equal((await call('GET', `${I}/widgets/updates/data`, as(editor))).status, 403)
})

const mcp = async (token: string, name: string, args: Record<string, unknown> = {}, toolsets = 'analytics') => {
  const r = await call('POST', `/mcp?toolsets=${toolsets}`, { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  const res = r.json.result
  return { error: !!res?.isError, json: res?.content?.[0]?.text ? JSON.parse(res.content[0].text) : null, raw: r.json }
}

test('MCP: get_dashboard and get_widget_data, read-only and annotated, for a person and for a token without one', async () => {
  const secret = (await call('POST', '/v1/auth/agent-tokens', { ...as(editor), body: { label: 'dash agent', permissions: ['content:read', 'content:write'] } })).json.secret as string
  const list = (await call('POST', '/mcp?toolsets=analytics,content', { token: secret, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).json.result.tools
  const t = (n: string) => list.find((x: any) => x.name === n)
  for (const n of ['get_dashboard', 'get_widget_data']) { assert.ok(t(n), n); assert.equal(t(n).annotations.readOnlyHint, true, n); assert.ok(t(n).title) }
  for (const n of ['list_dashboard_widgets', 'update_dashboard']) assert.ok(!t(n), `${n} is gone`)

  const g = await mcp(secret, 'get_dashboard', {})
  assert.ok(!g.error, JSON.stringify(g.raw))
  assert.ok(g.json.widgets.some((x: any) => x.id === 'recently-edited' && x.settingsSchema))
  assert.ok(g.json.widgets.every((x: any) => !('studio' in x)))
  const data = await mcp(secret, 'get_widget_data', { widget: 'recently-edited', settings: { limit: 5 } })
  assert.ok(!data.error, JSON.stringify(data.raw))
  assert.equal(data.json.settings.limit, 5)
  assert.ok(data.json.data.documents.length > 0)
  // 0.121: the definition is get_dashboard's; the data answer only names the widget.
  assert.deepEqual(Object.keys(data.json.widget).sort(), ['id', 'title'])
  const hidden = await mcp(secret, 'get_widget_data', { widget: 'webhook-deliveries' })
  assert.ok(hidden.error)
  assert.match(JSON.stringify(hidden.json), /dashboard_widget_hidden/)
  const org = await mcp(secret, 'get_dashboard', { scope: 'organization' })
  assert.ok(!org.error, JSON.stringify(org.raw))
  assert.equal(org.json.dashboard.scope, 'organization')
  const inst = await mcp(secret, 'get_dashboard', { scope: 'instance' })
  assert.ok(inst.error, 'the instance dashboard needs the superadmin')

  // A project token acts for nobody: it reads the same dashboard.
  const token = await h.token(['content:read', 'content:write'])
  const tg = await mcp(token, 'get_dashboard', {})
  assert.ok(!tg.error, JSON.stringify(tg.raw))
})

test('MCP: update_settings section "dashboard" arranges the project dashboard (project admins), with a dry run and a reset', async () => {
  const admin = await h.token(['admin'])
  const read = await mcp(admin, 'get_settings', { section: 'dashboard' }, 'admin')
  assert.ok(!read.error, JSON.stringify(read.raw))
  assert.equal(read.json.dashboard.custom, false)
  assert.ok(read.json.definition.sections[0].widgets.some((w: any) => w.widget === 'recently-edited'), 'the default to start from')
  const value = { sections: [{ title: 'Mine', widgets: [{ widget: 'recently-edited', width: 4 }, { widget: 'quick-links', width: 8, settings: { links: [{ label: 'Posts', url: 'content/post' }] } }] }] }
  const dry = await mcp(admin, 'update_settings', { section: 'dashboard', value, dryRun: true }, 'admin')
  assert.ok(!dry.error, JSON.stringify(dry.raw))
  assert.equal(dry.json.dryRun, true)
  assert.equal((await call('GET', P)).json.dashboard.custom, false, 'a dry run saves nothing')
  const r = await mcp(admin, 'update_settings', { section: 'dashboard', value }, 'admin')
  assert.ok(!r.error, JSON.stringify(r.raw))
  assert.deepEqual((await call('GET', P)).json.sections.map((s: any) => [s.title, s.widgets.map((w: any) => `${w.id}:${w.width}`)]), [['Mine', ['recently-edited:4', 'quick-links:8']]])
  const editorToken = await h.token(['content:read', 'content:write'])
  const denied = await mcp(editorToken, 'update_settings', { section: 'dashboard', value }, 'admin')
  assert.ok(denied.error, 'a credential without admin cannot arrange the dashboard')
  const reset = await mcp(admin, 'update_settings', { section: 'dashboard', value: { sections: null } }, 'admin')
  assert.ok(!reset.error, JSON.stringify(reset.raw))
  assert.equal((await call('GET', P)).json.dashboard.custom, false)
})

test('a plugin with an invalid widget definition does not load', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'separe-dash-'))
  try {
    const a = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
    await a.plugins.register([definePlugin({ name: 'broken', version: '1.0.0', dashboardWidgets: [{ name: 'x', scope: 'site', title: 'X', description: 'x', category: 'editorial' }] } as any)])
    assert.ok(!a.plugins.plugins.has('broken'))
    assert.match(a.plugins.loadErrors.at(-1)!.message, /dashboardWidgets/)
    await a.plugins.register([definePlugin({ name: 'dup', version: '1.0.0', dashboardWidgets: [{ name: 'x', scope: 'project', title: 'X', description: 'x', category: 'editorial' }, { name: 'x', scope: 'project', title: 'Y', description: 'y', category: 'editorial' }] } as any)])
    assert.ok(!a.plugins.plugins.has('dup'))
    assert.throws(() => definePlugin({ name: 'bad', version: '1.0.0', dashboardWidgets: {} } as any), /dashboardWidgets/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('the catalog says what a plugin adds: its widgets', async () => {
  const r = await call('GET', `/v1/projects/${pid}/plugins`)
  const p = r.json.plugins.find((x: any) => x.name === 'pulse')
  assert.deepEqual(p.provides.dashboardWidgets.map((w: any) => w.id), [...PULSE, 'pulse.note'])
})

test('review: a widget only reads; a GET of its data never writes as the viewer, built-in or plugin', async () => {
  const tokensBefore = (await call('GET', `/v1/projects/${pid}/tokens`)).json.tokens.length
  for (const [who, widget] of [[as(viewer), 'pulse.writes'], [{}, 'pulse.writes'], [{}, 'pulse.mints']] as const) {
    const r = await call('GET', `${P}/widgets/${widget}/data`, who)
    assert.equal(r.status, 403, r.text)
    assert.equal(r.json.error.code, 'widget_call_read_only')
    assert.ok(r.json.error.hint)
  }
  const q = await call('GET', `/p/${pid}/v1/data/query/production?query=${encodeURIComponent('*[_id in ["pwned", "drafts.pwned", "pwned2", "drafts.pwned2"]]._id')}&perspective=raw`)
  assert.deepEqual(q.json.result, [], 'nothing was written')
  assert.equal((await call('GET', `/v1/projects/${pid}/tokens`)).json.tokens.length, tokensBefore, 'no token was created')
  const m = await call('GET', `${P}/widgets/pulse.mutates/data`)
  assert.equal(m.status, 200, m.text)
  assert.ok(m.json.data.refused, 'the plugin context of a widget is read-only')
})
