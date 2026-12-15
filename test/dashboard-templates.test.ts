// TES-817: dashboards by purpose. A project's purposes are computed from its facts (never stored); each template is
// built for the project and never places a widget whose requirement fails (it lists it in `skipped`). Applying one has
// a dry run with the change list, replaces or appends, and records dashboard.updated. Denials: an editor (403),
// anonymous (401), an unknown template (404), a template that places nothing new (400), a dashboard managed in code
// (409, whose hint names the template's code route). MCP: list_dashboard_templates and apply_dashboard_template;
// get_project_context names the purposes.
import './all-modules.ts'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { activityEvents } from './activity-helpers.ts'
import { scorePurposes, type PurposeFacts } from '../src/dashboards/purposes.ts'
import { buildRecommended, type TemplateFacts } from '../src/dashboards/templates.ts'

const h = await securityHarness({}, {})
after(() => h.cleanup())
const { app, call, pid } = h
const P = `/v1/dashboards/project/${pid}`
const T = `${P}/templates`
const editor = await h.member('editor@tpl.test', 'editor')
const as = (s: { cookie: string; csrf: string }) => ({ cookie: s.cookie, csrf: s.csrf })

const none: PurposeFacts = { sites: false, publicSlugType: false, plugins: [], modules: [], webhooks: 0, pages: false, privateDataset: false, viewLayouts: [], templates: false, knowledgeBases: 0, formTypes: 0 }

test('purposes: computed from the facts; 2 points apply; knowledge and leads on their own signal; ties in order', () => {
  assert.deepEqual(scorePurposes(none), { primary: 'general', purposes: [] })
  assert.equal(scorePurposes({ ...none, publicSlugType: true }).primary, 'general', 'one point is not a purpose')
  const web = scorePurposes({ ...none, sites: true, publicSlugType: true, plugins: ['seo'], modules: ['analytics'], webhooks: 2 })
  assert.deepEqual(web.purposes, [{ id: 'website', score: 5, signals: ['sites', 'public pages with a slug', 'SEO plugin', 'analytics', 'webhooks'] }])
  const work = scorePurposes({ ...none, pages: true, privateDataset: true, viewLayouts: ['board'] })
  assert.deepEqual([work.primary, work.purposes[0].score], ['workspace', 3])
  // TES-849: page and database templates are a workspace signal (the design's fourth); with pages they make one.
  assert.deepEqual(scorePurposes({ ...none, pages: true, templates: true }).purposes, [{ id: 'workspace', score: 2, signals: ['pages', 'templates'] }])
  assert.equal(scorePurposes({ ...none, templates: true }).primary, 'general', 'templates alone are one signal')
  assert.equal(scorePurposes({ ...none, modules: ['knowledge'], knowledgeBases: 1 }).primary, 'knowledge')
  assert.equal(scorePurposes({ ...none, modules: ['knowledge'], knowledgeBases: 0 }).primary, 'general', 'the module alone is not a knowledge base')
  assert.equal(scorePurposes({ ...none, modules: ['forms'], formTypes: 1 }).primary, 'leads')
  const tie = scorePurposes({ ...none, publicSlugType: true, sites: true, modules: ['forms'], formTypes: 1 })
  assert.deepEqual(tie.purposes.map((p) => p.id), ['website', 'leads'], 'a tie goes knowledge, workspace, website, leads')
})

test('the recommended template keeps the built-in dashboard\'s plugin widgets it does not place, in a Plugins section', () => {
  const f: TemplateFacts = {
    purposes: { primary: 'leads', purposes: [{ id: 'leads', score: 2, signals: ['forms'] }] },
    problem: (w) => (w === 'off.widget' ? 'its plugin is off' : null), repeatable: () => false, title: (w) => w,
    views: [], slugTypes: [], formTypes: ['contact'], knowledgeSourceTypes: [],
    defaultWidgets: [{ widget: 'tasks', width: 6 }, { widget: 'reading-time.longest-reads', width: 6 }, { widget: 'off.widget', width: 6 }],
  }
  const r = buildRecommended(f)
  const last = r.definition.sections.at(-1)!
  assert.deepEqual([last.title, last.widgets.map((w) => w.widget)], ['Plugins', ['reading-time.longest-reads']])
})

test('setup: posts with a slug in a public dataset, a contact form; every module on', async () => {
  const schema = { types: [
    { name: 'post', type: 'document', title: 'Post', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'featured', type: 'boolean' }] },
    { name: 'contact', type: 'document', title: 'Contact', visibility: 'private', form: { enabled: true }, fields: [{ name: 'email', type: 'string' }] },
  ] }
  const r = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema } })
  assert.ok(r.status < 300, r.text)
  const v = await call('PUT', `/v1/views/documents/all-posts?scope=project:${pid}&dataset=production`, { body: { type: 'post', name: 'All posts', kind: 'table' } })
  assert.ok(v.status < 300, v.text)
})

test('the gallery: the purposes, each template built for the project, the suggested one with the stacked purposes', async () => {
  const r = await call('GET', T)
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.purposes.primary, 'website')
  assert.deepEqual(r.json.purposes.purposes.map((p: any) => p.id), ['website', 'leads'])
  assert.deepEqual(r.json.templates.map((t: any) => t.id), ['website', 'workspace', 'knowledge', 'leads', 'default'])
  const byId = Object.fromEntries(r.json.templates.map((t: any) => [t.id, t]))
  assert.equal(byId.website.recommended, true)
  assert.deepEqual(byId.website.includes, ['leads'], 'leads stacks its sections below the website')
  const titles = byId.website.definition.sections.map((s: any) => s.title)
  assert.deepEqual(titles, ['Today', 'Content', 'Website', 'Team', 'Inbox'])
  const placed = byId.website.definition.sections.flatMap((s: any) => s.widgets.map((w: any) => w.widget))
  assert.equal(placed.filter((w: string) => w === 'tasks').length, 1, 'no widget placed twice when purposes stack')
  assert.ok(placed.includes('query'), 'a Query number of the shared view of a type with a slug')
  assert.ok(byId.website.skipped.some((s: any) => s.widget === 'seo.score' && /plugin/.test(s.reason)), 'a plugin that is not installed is skipped with its reason')
  assert.ok(byId.workspace.skipped.some((s: any) => s.widget === 'view' && /board/.test(s.reason)), 'no shared board view: no View widget')
  assert.equal(byId.default.definition.sections[0].key, 'main')
  // The project nobody arranged shows the suggested template.
  const d = await call('GET', P)
  assert.equal(d.json.dashboard.custom, false)
  assert.deepEqual(d.json.sections.map((s: any) => s.title), titles)
})

test('a module that is off: its widget is skipped with the reason', async () => {
  assert.equal((await call('PATCH', `/v1/projects/${pid}/modules`, { body: { modules: { calendar: false } } })).status, 200)
  try {
    const r = await call('GET', T)
    const web = r.json.templates.find((t: any) => t.id === 'website')
    assert.deepEqual(web.skipped.find((s: any) => s.widget === 'upcoming'), { widget: 'upcoming', title: 'Coming up', reason: 'the Calendar module is off' })
    assert.ok(!web.definition.sections.some((s: any) => s.widgets.some((w: any) => w.widget === 'upcoming')))
  } finally { await call('PATCH', `/v1/projects/${pid}/modules`, { body: { modules: { calendar: true } } }) }
})

test('apply: the dry run returns the changes and saves nothing; replace saves and records dashboard.updated', async () => {
  const dry = await call('POST', `${T}/workspace/apply`, { body: { dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.dryRun, true)
  assert.equal(dry.json.template, 'workspace')
  assert.equal(dry.json.mode, 'replace')
  assert.ok(dry.json.changes.some((c: any) => c.kind === 'widget_added' && c.widget === 'comments-for-you'))
  assert.ok(dry.json.changes.some((c: any) => c.kind === 'section_removed'))
  assert.equal((await call('GET', `${P}/definition`)).json.dashboard.custom, false, 'a dry run saves nothing')
  const r = await call('POST', `${T}/workspace/apply`, { body: {} })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.created, true)
  const def = (await call('GET', `${P}/definition`)).json
  assert.equal(def.dashboard.custom, true)
  const mine = def.definition.sections.flatMap((s: any) => s.widgets).find((w: any) => w.key === 'mine')
  assert.deepEqual([mine.widget, mine.title, mine.settings], ['recently-edited', 'Your pages', { by: 'me' }])
  assert.ok(activityEvents(app, { projectId: pid, action: 'dashboard.updated' }).length > 0)
})

test('append: the template\'s sections below, without the widgets already placed; nothing new answers 400', async () => {
  const r = await call('POST', `${T}/leads/apply`, { body: { mode: 'append' } })
  assert.equal(r.status, 200, r.text)
  const sections = r.json.definition.sections
  assert.equal(sections[0].key, 'today', 'the current sections stay first')
  assert.ok(sections.some((s: any) => s.title === 'Inbox' && s.widgets.some((w: any) => w.widget === 'submissions')))
  assert.equal(sections.flatMap((s: any) => s.widgets).filter((w: any) => w.widget === 'tasks').length, 1, 'tasks is placed once')
  const again = await call('POST', `${T}/leads/apply`, { body: { mode: 'append' } })
  assert.equal(again.status, 400, again.text)
  assert.equal(again.json.error.code, 'template_not_applicable')
  assert.ok(again.json.error.hint)
})

test('a View widget of a board is at least 8 columns wide; recently-edited by "me" lists what the viewer edited last', async () => {
  const v = await call('PUT', `/v1/views/documents/post-board?scope=project:${pid}&dataset=production`, { body: { type: 'post', name: 'Post board', kind: 'board', groupBy: 'featured' } })
  assert.ok(v.status < 300, v.text)
  const r = await call('PUT', `${P}/definition`, { body: { sections: [{ key: 'main', widgets: [{ key: 'board', widget: 'view', width: 6, settings: { view: 'post-board' } }, { key: 'list', widget: 'view', width: 6, settings: { view: 'all-posts' } }] }] } })
  assert.equal(r.status, 200, r.text)
  const widths = Object.fromEntries(r.json.definition.sections[0].widgets.map((w: any) => [w.key, w.width]))
  assert.deepEqual(widths, { board: 8, list: 6 }, 'the board is widened when saved; a table keeps its width')
  const mine = async (s: { cookie: string; csrf: string } | null) => (await call('GET', `${P}/widgets/recently-edited/data?dataset=production&settings=${encodeURIComponent(JSON.stringify({ by: 'me' }))}`, s ? as(s) : {})).json
  const created = await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ create: { _id: 'drafts.mine-1', _type: 'post', title: 'Owner post' } }] } })
  assert.ok(created.status < 300, created.text)
  const own = await mine(null)
  assert.equal(own.data.by, 'me')
  assert.ok(own.data.documents.some((d: any) => d.title === 'Owner post'), JSON.stringify(own.data))
  const theirs = await mine(editor)
  assert.ok(!theirs.data.documents.some((d: any) => d.title === 'Owner post'), 'an editor who did not edit it does not see it under "me"')
  await call('DELETE', `${P}/definition`)
})

test('the six new widgets: their data for an admin; site-status and agent-activity keep deliveries and spend from an editor; anonymous is refused', async () => {
  const data = async (w: string, s?: { cookie: string; csrf: string }) => call('GET', `${P}/widgets/${w}/data?dataset=production`, s ? as(s) : {})
  const stats = await data('content-stats')
  assert.equal(stats.status, 200, stats.text)
  const post = stats.json.data.types.find((t: any) => t.type === 'post')
  assert.ok(post && post.total >= 1 && post.series.length === 12, JSON.stringify(stats.json.data))
  assert.ok(!stats.json.data.types.some((t: any) => t.type === 'contact'), 'form types are not content')
  for (const w of ['upcoming', 'comments-for-you', 'site-status', 'knowledge', 'agent-activity']) {
    const r = await data(w)
    assert.equal(r.status, 200, `${w}: ${r.text}`)
  }
  const site = await data('site-status', editor)
  assert.equal(site.status, 200, site.text)
  assert.equal(site.json.data.lastDelivery, null, 'webhook deliveries are for admins')
  const agents = await data('agent-activity', editor)
  assert.equal(agents.status, 200, agents.text)
  assert.equal(agents.json.data.budget, null, 'the AI spend is for admins and analytics readers')
  assert.equal((await call('GET', `${P}/widgets/content-stats/data?dataset=production`, { anonymous: true })).status, 401)
})

test('denials: an editor, anonymous, an unknown template, a bad mode', async () => {
  for (const [m, path] of [['GET', T], ['POST', `${T}/website/apply`], ['GET', `${T}/website/code`]] as const) {
    const r = await call(m, path, { ...as(editor), body: m === 'POST' ? { dryRun: true } : undefined })
    assert.equal(r.status, 403, `${m} ${path}: ${r.text}`)
  }
  assert.equal((await call('GET', T, { anonymous: true })).status, 401)
  const u = await call('POST', `${T}/nope/apply`, { body: { dryRun: true } })
  assert.equal(u.status, 404)
  assert.equal(u.json.error.code, 'unknown_dashboard_template')
  assert.match(u.json.error.hint, /website/)
  const bad = await call('POST', `${T}/website/apply`, { body: { mode: 'merge' } })
  assert.equal(bad.status, 400)
  assert.equal((await call('GET', '/v1/dashboards/instance/server/templates')).status, 404, 'the instance dashboard is fixed (TES-817 K3: organizations have templates)')
})

test('a dashboard managed in code: apply answers 409 naming the code route; Copy as code returns defineDashboard', async () => {
  assert.equal((await call('PUT', `${P}/owner`, { body: { owner: 'code' } })).status, 200)
  try {
    const r = await call('POST', `${T}/website/apply`, { body: { dryRun: true } })
    assert.equal(r.status, 409, r.text)
    assert.equal(r.json.error.code, 'dashboard_managed_in_code')
    assert.match(r.json.error.hint, /templates\/website\/code/)
    const code = await call('GET', `${T}/website/code`)
    assert.equal(code.status, 200, code.text)
    assert.match(code.text, /defineDashboard\(/)
    assert.match(code.text, /the "Website" template/)
    assert.match(code.text, /widget: 'site-status'/)
  } finally { await call('PUT', `${P}/owner`, { body: { owner: 'live' } }) }
})

test('MCP: list_dashboard_templates and apply_dashboard_template for a project admin; refused for an editor; purposes in get_project_context', async () => {
  const tool = async (token: string, name: string, args: Record<string, unknown> = {}) => {
    const r = await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
    return r.json.result as { isError?: boolean; content: { text: string }[] }
  }
  const admin = await h.token(['admin'], { label: 'tpl admin' })
  assert.ok(admin)
  const list = await tool(admin, 'list_dashboard_templates')
  assert.ok(!list.isError, list.content[0].text)
  assert.equal(JSON.parse(list.content[0].text).purposes.primary, 'website')
  const dry = await tool(admin, 'apply_dashboard_template', { template: 'website', dryRun: true })
  assert.ok(!dry.isError, dry.content[0].text)
  assert.equal(JSON.parse(dry.content[0].text).dryRun, true)
  const ctx = await tool(admin, 'get_project_context')
  assert.equal(JSON.parse(ctx.content[0].text).purposes.primary, 'website')
  const mine = (await call('POST', '/v1/auth/agent-tokens', { ...as(editor), body: { label: 'tpl editor', permissions: ['content:read', 'content:write'] } })).json.secret as string
  const denied = await tool(mine, 'apply_dashboard_template', { template: 'website', dryRun: true })
  assert.ok(denied.isError)
})
