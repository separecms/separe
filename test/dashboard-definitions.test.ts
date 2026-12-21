// TES-725: a project dashboard is a stored definition a project admin arranges: sections of placed widgets with a width
// in a 12-column grid, settings checked against each widget's JSON schema, an optional title; a reset returns to the
// default. The catalogue lists the widgets a viewer could place. The generic widgets: View (a shared saved view in its
// layout), Query (a saved view as a number, a list, a table or a chart; no free GROQ), Text and Quick links. Every
// widget still runs with the viewer's permissions and its `visible` rule. Denials: a member or a token without admin
// arranging it, anonymous, another project's token, a view the viewer cannot read; activity records; call_api and
// describe_api reach the routes with a dry run.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { prepareSettingsPatch } from '../src/content/project-settings.ts'
import { activityEvents } from './activity-helpers.ts'

const h = await securityHarness({}, {})
after(() => h.cleanup())
const { app, call, pid } = h
const P = `/v1/dashboards/project/${pid}`
const D = `${P}/definition`
const editor = await h.member('editor@defs.test', 'editor')
const as = (s: { cookie: string; csrf: string }) => ({ cookie: s.cookie, csrf: s.csrf })
const views = `/v1/views/documents`
const scope = `scope=project:${pid}&dataset=production`

test('setup: posts and pages, and saved views of the posts (a table, a chart, a personal one)', async () => {
  const schema = { types: [
    { name: 'post', type: 'document', title: 'Post', fields: [{ name: 'title', type: 'string' }, { name: 'category', type: 'string', options: { list: ['news', 'guides'] } }, { name: 'publishedAt', type: 'date' }] },
    { name: 'page', type: 'document', title: 'Page', fields: [{ name: 'title', type: 'string' }] },
  ] }
  assert.ok((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema } })).status < 300)
  const docs = [['p1', 'news'], ['p2', 'news'], ['p3', 'guides']].map(([id, category]) => ({ create: { _id: id, _type: 'post', title: `Post ${id}`, category } }))
  const m = await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [...docs, { create: { _id: 'pg1', _type: 'page', title: 'About' } }] } })
  assert.ok(m.status < 300, m.text)
  for (const [id, body] of [
    ['all-posts', { type: 'post', name: 'All posts', kind: 'table', columns: ['category'], sort: [{ field: 'title', dir: 'asc' }] }],
    ['by-category', { type: 'post', name: 'By category', kind: 'chart', chart: { by: 'category' } }],
    ['news', { type: 'post', name: 'News', kind: 'list', filter: [{ field: 'category', op: '==', value: 'news' }] }],
    ['pages', { type: 'page', name: 'Pages', kind: 'table' }],
    ['mine', { type: 'post', name: 'Mine', kind: 'table', personal: true }],
  ] as const) {
    const r = await call('PUT', `${views}/${id}?${scope}`, { body })
    assert.ok(r.status < 300, `${id}: ${r.text}`)
  }
})

test('the catalogue: the widgets a viewer could place, with their widths, settings schemas and whether they repeat', async () => {
  const r = await call('GET', `${P}/catalog`)
  assert.equal(r.status, 200, r.text)
  const byId = Object.fromEntries(r.json.widgets.map((w: any) => [w.id, w]))
  for (const id of ['recently-edited', 'quick-links', 'view', 'query', 'text', 'health']) assert.ok(byId[id], id)
  assert.deepEqual([byId.view.repeatable, byId.view.inDefault, byId.view.width], [true, false, 12])
  assert.deepEqual([byId['recently-edited'].repeatable, byId['recently-edited'].inDefault], [true, true], 'TES-817: repeatable (Your pages and everyone\'s edits)')
  assert.deepEqual(byId.query.settingsSchema.properties.display.enum, ['number', 'list', 'table', 'chart'])
  assert.equal(byId.query.settingsSchema.properties.query, undefined, 'no free query')
  const e = await call('GET', `${P}/catalog`, as(editor))
  assert.ok(!e.json.widgets.some((w: any) => w.id === 'health'), 'an editor\'s catalogue holds what an editor may see')
  assert.equal((await call('GET', `${P}/catalog`, { anonymous: true })).status, 401)
})

test('the definition: the default to start from, then a saved one with sections, widths, titles and settings', async () => {
  const start = await call('GET', D)
  assert.equal(start.status, 200, start.text)
  assert.equal(start.json.dashboard.custom, false)
  assert.ok(start.json.definition.sections[0].widgets.some((w: any) => w.widget === 'recently-edited' && w.width === 6))
  const body = { sections: [
    { title: 'Editorial', widgets: [{ widget: 'recently-edited', width: 4, settings: { limit: 5 } }, { widget: 'text', width: 8, title: 'House rules', settings: { text: '**Be kind.**' } }] },
    { key: 'numbers', title: 'Numbers', widgets: [
      { key: 'count', widget: 'query', width: 3, title: 'Posts', settings: { view: 'all-posts' } },
      { widget: 'query', width: 9, settings: { view: 'by-category', display: 'chart' } },
      { widget: 'view', width: 12, settings: { view: 'all-posts' } },
    ] },
    { title: 'Admins', widgets: [{ widget: 'health', width: 6 }, { widget: 'backups', width: 6 }] },
  ] }
  const dry = await call('PUT', `${D}?dryRun=1`, { body })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.dryRun, true)
  assert.equal((await call('GET', P)).json.dashboard.custom, false, 'a dry run saves nothing')
  const r = await call('PUT', D, { body })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.created, true)
  // Keys left out are assigned; the ones given stay.
  assert.deepEqual(r.json.definition.sections.map((s: any) => s.key), ['s1', 'numbers', 's2'])
  assert.deepEqual(r.json.definition.sections[0].widgets.map((w: any) => w.key), ['w1', 'w2'])
  assert.deepEqual(r.json.definition.sections[1].widgets.map((w: any) => w.key), ['count', 'w3', 'w4'])
  const v = await call('GET', P)
  assert.equal(v.json.dashboard.custom, true)
  assert.equal(v.json.dashboard.updatedBy, app.admin.userByEmail('owner@sec.test')!.id)
  assert.deepEqual(v.json.sections.map((s: any) => [s.title, s.widgets.map((w: any) => `${w.id}:${w.width}`)]),
    [['Editorial', ['recently-edited:4', 'text:8']], ['Numbers', ['query:3', 'query:9', 'view:12']], ['Admins', ['health:6', 'backups:6']]])
  const text = v.json.widgets.find((w: any) => w.id === 'text')
  assert.deepEqual([text.itemTitle, text.title, text.settings], ['House rules', 'Text', { text: '**Be kind.**' }])
  assert.deepEqual(v.json.widgets.find((w: any) => w.id === 'recently-edited').settings, { limit: 5 })
  // An editor sees the same sections, without the widgets their role does not allow; the section stays, empty.
  const e = await call('GET', P, as(editor))
  assert.deepEqual(e.json.sections.map((s: any) => [s.title, s.widgets.length]), [['Editorial', 2], ['Numbers', 3], ['Admins', 0]])
  assert.equal(e.json.dashboard.editable, false)
  // The activity log.
  const [ev] = activityEvents(app, { projectId: pid, action: 'dashboard.updated' })
  assert.deepEqual(ev?.details, { sections: 3, widgets: 7, created: true })
  assert.equal(ev?.category, 'settings')
})

test('validation: the shape, widths, unknown widgets, a widget twice, settings against its schema, the saved view', async () => {
  const one = (widget: Record<string, unknown>) => ({ sections: [{ widgets: [widget] }] })
  const cases: [unknown, string, string?][] = [
    [{ sections: [] }, 'invalid_dashboard', 'sections'],
    [{ widgets: [] }, 'invalid_dashboard', 'widgets'],
    [one({ widget: 'recently-edited', width: 2 }), 'invalid_dashboard', 'sections[0].widgets[0].width'],
    [one({ widget: 'recently-edited', width: 13 }), 'invalid_dashboard', 'sections[0].widgets[0].width'],
    [one({ widget: 'recently-edited', width: 6.5 }), 'invalid_dashboard', 'sections[0].widgets[0].width'],
    [one({ widget: 'recently-edited', width: 6, colour: 'red' }), 'invalid_dashboard', 'sections[0].widgets[0].colour'],
    [one({ widget: 'recently-edited', width: 6, title: 'x'.repeat(81) }), 'invalid_dashboard', 'sections[0].widgets[0].title'],
    [{ sections: [{ key: 'a', widgets: [] }, { key: 'a', widgets: [] }] }, 'invalid_dashboard', 'sections[1].key'],
    [{ sections: [{ widgets: [{ widget: 'activity', width: 6 }, { widget: 'activity', width: 6 }] }] }, 'invalid_dashboard', 'sections[0].widgets[1].widget'],
    [one({ widget: 'nope', width: 6 }), 'unknown_dashboard_widget', 'sections[0].widgets[0].widget'],
    [one({ widget: 'getting-started', width: 12, settings: { x: 1 } }), 'invalid_widget_settings', 'sections[0].widgets[0].settings'],
    [one({ widget: 'recently-edited', width: 6, settings: { limit: 1 } }), 'invalid_widget_settings'],
    [one({ widget: 'view', width: 12 }), 'invalid_widget_settings'],
    [one({ widget: 'view', width: 12, settings: { view: 'gone' } }), 'invalid_widget_settings'],
    [one({ widget: 'view', width: 12, settings: { view: 'mine' } }), 'invalid_widget_settings'],
    [one({ widget: 'query', width: 6, settings: { view: 'all-posts', query: '*' } }), 'invalid_widget_settings'],
    [one({ widget: 'query', width: 6, settings: { view: 'all-posts', display: 'pie' } }), 'invalid_widget_settings'],
    [one({ widget: 'query', width: 6, settings: { view: 'all-posts', display: 'chart' } }), 'invalid_widget_settings'],
    [one({ widget: 'query', width: 6, settings: { view: 'all-posts', display: 'chart', by: 'nofield' } }), 'invalid_widget_settings'],
    [one({ widget: 'text', width: 6, settings: { text: 'x'.repeat(4001) } }), 'invalid_widget_settings'],
  ]
  for (const [body, code, path] of cases) {
    const r = await call('PUT', D, { body })
    assert.equal(r.status, 400, `${JSON.stringify(body).slice(0, 120)}: ${r.text}`)
    assert.equal(r.json.error.code, code, JSON.stringify(body).slice(0, 120))
    if (path) assert.equal(r.json.error.details.path, path, JSON.stringify(body).slice(0, 120))
    assert.ok(r.json.error.hint, code)
  }
  // Repeatable widgets may be placed more than once; a chart query with its own field is fine.
  const ok = await call('PUT', `${D}?dryRun=1`, { body: { sections: [{ widgets: [{ widget: 'text', width: 6, settings: { text: 'a' } }, { widget: 'text', width: 6, settings: { text: 'b' } },
    { widget: 'query', width: 6, settings: { view: 'all-posts', display: 'chart', by: 'category' } }] }] } })
  assert.equal(ok.status, 200, ok.text)
})

test('the generic widgets\' data, as the viewer: Query as a number, a list, a table and a chart; View; Text', async () => {
  const data = async (widget: string, settings: Record<string, unknown>, who = {}) => call('GET', `${P}/widgets/${widget}/data?settings=${encodeURIComponent(JSON.stringify(settings))}`, who)
  const n = await data('query', { view: 'all-posts' })
  assert.equal(n.status, 200, n.text)
  assert.deepEqual([n.json.data.display, n.json.data.total, n.json.data.view.name], ['number', 3, 'All posts'])
  const list = await data('query', { view: 'news', display: 'list', limit: 3 })
  assert.deepEqual(list.json.data.rows.map((r: any) => r.id).sort(), ['p1', 'p2'])
  assert.equal(list.json.data.total, 2)
  const table = await data('query', { view: 'all-posts', display: 'table', limit: 3 })
  assert.deepEqual(table.json.data.columns, ['category'])
  assert.deepEqual(table.json.data.rows.map((r: any) => [r.title, r.values.category]), [['Post p1', 'news'], ['Post p2', 'news'], ['Post p3', 'guides']])
  const chart = await data('query', { view: 'by-category', display: 'chart' })
  assert.deepEqual(chart.json.data.chart.buckets.map((b: any) => [b.label, b.count]).sort(), [['guides', 1], ['news', 2]].sort())
  const byOwn = await data('query', { view: 'all-posts', display: 'chart', by: 'category' })
  assert.equal(byOwn.json.data.chart.total, 3)
  const view = await data('view', { view: 'by-category' }, as(editor))
  assert.equal(view.status, 200, view.text)
  assert.equal(view.json.data.view.kind, 'chart')
  assert.ok(view.json.data.chart)
  assert.deepEqual((await data('text', { text: 'Hi' })).json.data, { text: 'Hi' })
  // A View or Query widget without its view reads nothing.
  const none = await call('GET', `${P}/widgets/view/data`)
  assert.equal(none.status, 400)
  assert.equal(none.json.error.code, 'invalid_widget_settings')
  // A credential that cannot read pages gets nothing of the pages' view (the same answer as a view that does not exist).
  const postsOnly = await h.token(['content:read'], { types: { read: ['post'] } })
  const hidden = await data('query', { view: 'pages' }, { token: postsOnly })
  assert.equal(hidden.status, 400, hidden.text)
  assert.equal(hidden.json.error.code, 'invalid_widget_settings')
  assert.ok(!JSON.stringify(hidden.json).includes('About'))
  const gone = await data('query', { view: 'gone' }, { token: postsOnly })
  assert.equal(gone.json.error.message.replace('gone', 'pages'), hidden.json.error.message, 'a view it cannot read and one that does not exist answer alike')
})

test('denials: a member, a token without admin, anonymous and another project\'s token cannot read or change the definition', async () => {
  const body = { sections: [{ widgets: [{ widget: 'recently-edited', width: 6 }] }] }
  for (const [what, who] of [['editor', as(editor)], ['reader token', { token: await h.token(['content:read', 'content:write']) }]] as const) {
    assert.equal((await call('PUT', D, { ...who, body })).status, 403, what)
    assert.equal((await call('DELETE', D, who)).status, 403, what)
    assert.equal((await call('GET', D, who)).status, 403, what)
  }
  assert.equal((await call('PUT', D, { anonymous: true, body })).status, 401)
  const other = await call('POST', '/v1/projects', { body: { name: 'Other' } })
  const foreign = await h.token(['admin'], {}, other.json.project.id)
  assert.equal((await call('PUT', D, { token: foreign, body })).status, 404) // TES-915: as for an unknown project
  assert.equal((await call('GET', P)).json.dashboard.custom, true, 'nothing changed')
  // A project admin token may.
  const admin = await h.token(['admin'])
  assert.equal((await call('PUT', `${D}?dryRun=1`, { token: admin, body })).status, 200)
})

test('PATCH: change placed widgets by key (width, heading, settings, remove) on top of the stored definition', async () => {
  const before = (await call('GET', D)).json.definition
  const dry = await call('PATCH', D, { body: { widgets: { count: { width: 6, title: 'Every post' } }, dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.dryRun, true)
  assert.deepEqual((await call('GET', D)).json.definition, before, 'a dry run changes nothing')
  const r = await call('PATCH', D, { body: { widgets: { count: { width: 6, title: null, settings: { view: 'news', display: 'list' } }, w4: null } } })
  assert.equal(r.status, 200, r.text)
  const numbers = r.json.definition.sections.find((s: any) => s.key === 'numbers')
  assert.deepEqual(numbers.widgets.map((w: any) => w.key), ['count', 'w3'])
  assert.deepEqual(numbers.widgets[0], { key: 'count', widget: 'query', width: 6, settings: { view: 'news', display: 'list' } })
  assert.equal(r.json.definition.sections.length, before.sections.length, 'the other sections stay')
  for (const [body, code, path] of [
    [{ widgets: { nope: { width: 6 } } }, 'invalid_dashboard', 'widgets.nope'],
    [{ widgets: { count: { colour: 'red' } } }, 'invalid_dashboard', 'widgets.count.colour'],
    [{ widgets: { count: { width: 2 } } }, 'invalid_dashboard', 'sections[1].widgets[0].width'],
    [{ widgets: { count: { settings: { view: 'gone' } } } }, 'invalid_widget_settings', 'sections[1].widgets[0].settings'],
    [{}, 'invalid_dashboard', ''],
  ] as const) {
    const x = await call('PATCH', D, { body })
    assert.equal(x.status, 400, x.text)
    assert.deepEqual([x.json.error.code, x.json.error.details.path], [code, path], JSON.stringify(body))
  }
  assert.equal((await call('PATCH', D, { ...as(editor), body: { widgets: { count: { width: 12 } } } })).status, 403)
})

test('reset: back to the default dashboard, recorded; a reset of the default changes nothing', async () => {
  const dry = await call('DELETE', `${D}?dryRun=1`)
  assert.deepEqual([dry.status, dry.json.dryRun, dry.json.reset], [200, true, true])
  assert.equal((await call('GET', P)).json.dashboard.custom, true)
  const r = await call('DELETE', D)
  assert.deepEqual([r.status, r.json.reset], [200, true])
  const v = await call('GET', P)
  assert.equal(v.json.dashboard.custom, false)
  assert.ok(v.json.widgets.some((w: any) => w.id === 'recently-edited'))
  assert.equal((await call('DELETE', D)).json.reset, false)
  assert.equal(app.project(pid).settings.dashboard, undefined)
  assert.equal(activityEvents(app, { projectId: pid, action: 'dashboard.reset' }).length, 1, 'one reset recorded; the second changed nothing')
})

test('settings from an archive or a snapshot: a definition of the right shape is kept, a bad one refused', () => {
  const prev = app.project(pid).settings
  const ok = prepareSettingsPatch(prev, { dashboard: { sections: [{ widgets: [{ widget: 'activity', width: 6 }] }], updatedAt: '2026-12-01T00:00:00.000Z' } } as never)
  assert.deepEqual((ok.patch as any).dashboard.sections[0].widgets[0], { key: 'w1', widget: 'activity', width: 6 })
  assert.throws(() => prepareSettingsPatch(prev, { dashboard: { sections: [{ widgets: [{ widget: 'activity', width: 20 }] }] } } as never), /invalid_dashboard|width/)
  const legacy = prepareSettingsPatch(prev, { dashboard: { quickLinks: [{ label: 'Posts', url: 'content/post' }, { label: 'Bad', url: 'javascript:x' }] } } as never)
  assert.deepEqual((legacy.patch as any).dashboard, { quickLinks: [{ label: 'Posts', url: 'content/post' }] })
})

test('call_api and describe_api: the definition routes with a dry run; a write needs admin', async () => {
  const mcp = async (token: string, name: string, args: Record<string, unknown>) => {
    const r = await call('POST', '/mcp?toolsets=core', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
    const res = r.json.result
    return { error: !!res?.isError, json: res?.content?.[0]?.text ? JSON.parse(res.content[0].text) : null }
  }
  const admin = await h.token(['admin'])
  const d = await mcp(admin, 'describe_api', { filter: 'dashboards' })
  assert.ok(!d.error, JSON.stringify(d.json))
  const routes = (d.json.routes ?? d.json) as { method: string; path: string; dryRun: boolean; group: string }[]
  const put = routes.find((r) => r.method === 'PUT' && r.path === `${D}`)
  assert.ok(put, JSON.stringify(routes).slice(0, 400))
  assert.deepEqual([put!.dryRun, put!.group], [true, 'settings'])
  assert.ok(routes.some((r) => r.method === 'GET' && r.path === `${P}/catalog`))
  const body = { sections: [{ widgets: [{ widget: 'text', width: 6, settings: { text: 'From an agent' } }] }] }
  const dry = await mcp(admin, 'call_api', { method: 'PUT', path: D, body, dryRun: true })
  assert.ok(!dry.error, JSON.stringify(dry.json))
  assert.equal(dry.json.dryRun, true)
  const reader = await h.token(['content:read', 'content:write'])
  const denied = await mcp(reader, 'call_api', { method: 'PUT', path: D, body })
  assert.ok(denied.error)
})
