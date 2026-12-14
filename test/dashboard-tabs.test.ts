// TES-817 (K2): several project dashboards as tabs, each for the roles it names. A stored `{ sections }` reads as one
// tab (nothing rewritten); a viewer sees the tabs without roles and those of their role (built-in name or custom role
// id), admins every tab; a viewer no tab is for sees the dashboard of a project nobody arranged. Keys are unique across
// the definition. PATCH changes a tab's sections with `tab`; a template goes to a tab (a new key adds one); the code
// export and the deploy from code carry the tabs. Denials: an editor cannot save, an unknown role is refused.
import './all-modules.ts'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { defineDashboard, section, tab, widget } from '../sdk/dashboard.js'

const h = await securityHarness({}, {})
after(() => h.cleanup())
const { call, pid } = h
const P = `/v1/dashboards/project/${pid}`
const D = `${P}/definition`
const as = (s: { cookie: string; csrf: string }) => ({ cookie: s.cookie, csrf: s.csrf })

const role = await call('POST', `/v1/projects/${pid}/roles`, { body: { name: 'Reviewer', permissions: ['content:read'] } })
assert.equal(role.status, 201, role.text)
const reviewerRole = role.json.role.id as string
const editor = await h.member('editor@tabs.test', 'editor')
const viewer = await h.member('viewer@tabs.test', 'viewer')
const reviewer = await h.member('reviewer@tabs.test', reviewerRole)

const TABS = {
  tabs: [
    { key: 'all', title: 'Overview', sections: [{ key: 'today', widgets: [{ key: 'recent', widget: 'recently-edited', width: 6 }] }] },
    { key: 'ed', title: 'Editorial', roles: ['editor', reviewerRole], sections: [{ key: 'ed-s', widgets: [{ key: 'note', widget: 'text', width: 6, settings: { text: 'Style guide' } }, { key: 'recent-2', widget: 'recently-edited', width: 6 }] }] },
    { key: 'tech', title: 'Technical', roles: ['developer'], sections: [{ key: 'tech-s', widgets: [{ key: 'api', widget: 'api', width: 6 }] }] },
  ],
}

test('a stored { sections } reads as one tab; a single untitled tab without roles is stored as { sections }', async () => {
  const one = await call('PUT', D, { body: { sections: [{ key: 'a', widgets: [{ key: 'r', widget: 'recently-edited', width: 6 }] }] } })
  assert.equal(one.status, 200, one.text)
  const v = (await call('GET', P)).json
  assert.deepEqual([v.tabs, v.tab], [[{ key: 'main', title: null, roles: [] }], 'main'])
  const single = await call('PUT', D, { body: { tabs: [{ sections: [{ key: 'a', widgets: [{ key: 'r', widget: 'recently-edited', width: 6 }] }] }] } })
  assert.equal(single.status, 200, single.text)
  assert.ok(!('tabs' in single.json.definition), 'one plain tab is stored as sections')
})

test('tabs: each viewer sees the tabs for everyone and for their role; admins see all with their roles; ?tab= picks one', async () => {
  const r = await call('PUT', D, { body: TABS })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual((await call('GET', D)).json.definition.tabs.map((t: { key: string }) => t.key), ['all', 'ed', 'tech'])
  const admin = (await call('GET', P)).json
  assert.deepEqual(admin.tabs.map((t: { key: string; roles: string[] }) => [t.key, t.roles]), [['all', []], ['ed', ['editor', reviewerRole]], ['tech', ['developer']]])
  assert.equal(admin.tab, 'all')
  const ed = (await call('GET', `${P}?tab=ed`, as(editor))).json
  assert.deepEqual(ed.tabs, [{ key: 'all', title: 'Overview' }, { key: 'ed', title: 'Editorial' }], 'no roles for non-admins')
  assert.equal(ed.tab, 'ed')
  assert.deepEqual(ed.widgets.map((w: { key: string }) => w.key), ['note', 'recent-2'])
  const notMine = (await call('GET', `${P}?tab=tech`, as(editor))).json
  assert.equal(notMine.tab, 'all', 'a tab the viewer may not see falls back to the first')
  assert.deepEqual((await call('GET', P, as(reviewer))).json.tabs.map((t: { key: string }) => t.key), ['all', 'ed'], 'a custom role id')
  assert.deepEqual((await call('GET', P, as(viewer))).json.tabs.map((t: { key: string }) => t.key), ['all'])
})

test('a viewer no tab is for sees the dashboard of a project nobody arranged', async () => {
  const only = await call('PUT', D, { body: { tabs: [{ key: 'ed', title: 'Editorial', roles: ['editor'], sections: [{ widgets: [{ widget: 'recently-edited', width: 6 }] }] }] } })
  assert.equal(only.status, 200, only.text)
  const v = (await call('GET', P, as(viewer))).json
  assert.deepEqual([v.tabs.map((t: { key: string }) => t.key), v.tab], [['main'], 'main'])
  assert.ok(v.widgets.length > 0)
})

test('the shape: unknown role, untitled tab of several, sections and tabs at once, a key used twice; a widget once per tab', async () => {
  const bad = async (body: unknown, path: RegExp) => {
    const r = await call('PUT', D, { body: { ...(body as object), dryRun: true } })
    assert.equal(r.status, 400, r.text)
    assert.equal(r.json.error.code, 'invalid_dashboard')
    assert.match(String(r.json.error.details.path), path)
    assert.ok(r.json.error.hint)
  }
  await bad({ tabs: [TABS.tabs[0], { ...TABS.tabs[2], roles: ['nobody'] }] }, /^tabs\[1\]\.roles\[0\]$/)
  await bad({ tabs: [TABS.tabs[0], { ...TABS.tabs[2], title: undefined }] }, /^tabs\[1\]\.title$/)
  await bad({ sections: TABS.tabs[0].sections, tabs: TABS.tabs }, /^tabs$/)
  await bad({ tabs: [TABS.tabs[0], { ...TABS.tabs[2], key: 'all' }] }, /^tabs\[1\]\.key$/)
  const twice = await call('PUT', D, { body: { tabs: [TABS.tabs[0], { ...TABS.tabs[2], sections: [{ key: 'x', widgets: [{ key: 'tasks1', widget: 'tasks', width: 6 }, { key: 'tasks2', widget: 'tasks', width: 6 }] }] }], dryRun: true } })
  assert.equal(twice.status, 400, 'twice in one tab')
  const two = await call('PUT', D, { body: { tabs: [TABS.tabs[0], { ...TABS.tabs[2], sections: [{ key: 'x', widgets: [{ key: 'recent-3', widget: 'recently-edited', width: 6 }, { key: 't', widget: 'tasks', width: 6 }] }] }], dryRun: true } })
  assert.equal(two.status, 200, `once in each of two tabs: ${two.text}`)
})

test('PATCH: widgets by key in any tab; sections of the tab it names; sections without tab on tabs answer 400', async () => {
  assert.equal((await call('PUT', D, { body: TABS })).status, 200)
  const w = await call('PATCH', D, { body: { widgets: { api: { width: 12 } } } })
  assert.equal(w.status, 200, w.text)
  assert.equal(w.json.definition.tabs[2].sections[0].widgets[0].width, 12)
  const s = await call('PATCH', D, { body: { tab: 'tech', sections: [{ key: 'tech-s', title: 'APIs', widgets: [{ key: 'api', widget: 'api', width: 6 }] }] } })
  assert.equal(s.status, 200, s.text)
  assert.equal(s.json.definition.tabs[2].sections[0].title, 'APIs')
  const noTab = await call('PATCH', D, { body: { sections: [] } })
  assert.equal(noTab.status, 400)
  assert.equal(noTab.json.error.details.path, 'tab')
  assert.equal((await call('PATCH', D, { body: { tab: 'nope', sections: [] } })).json.error.details.path, 'tab')
})

test('a template goes to a tab: append into one, a new key adds a tab with the template\'s title; keys stay unique', async () => {
  assert.equal((await call('PUT', D, { body: TABS })).status, 200)
  const dry = await call('POST', `${P}/templates/default/apply`, { body: { tab: 'more', dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.ok(dry.json.changes.some((c: { kind: string; key: string }) => c.kind === 'tab_added' && c.key === 'more'))
  const added = await call('POST', `${P}/templates/default/apply`, { body: { tab: 'more' } })
  assert.equal(added.status, 200, added.text)
  const tabs = added.json.definition.tabs as { key: string; title: string; sections: { key: string; widgets: { key: string }[] }[] }[]
  assert.deepEqual(tabs.map((t) => t.key), ['all', 'ed', 'tech', 'more'])
  assert.equal(tabs[3].title, 'Default')
  const keys = tabs.flatMap((t) => [t.key, ...t.sections.flatMap((s) => [s.key, ...s.widgets.map((x) => x.key)])])
  assert.equal(new Set(keys).size, keys.length, 'keys unique across tabs')
  const forbidden = await call('POST', `${P}/templates/default/apply`, { ...as(editor), body: { tab: 'ed', dryRun: true } })
  assert.equal(forbidden.status, 403)
})

test('a plain dashboard whose section is "main" takes a new tab: the first becomes Overview with a key of its own', async () => {
  assert.equal((await call('PUT', D, { body: { sections: [{ key: 'main', widgets: [{ widget: 'tasks', width: 6 }] }] } })).status, 200)
  const r = await call('POST', `${P}/templates/default/apply`, { body: { tab: 'extra' } })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.definition.tabs.map((t: { key: string; title: string }) => [t.key, t.title]), [['overview', 'Overview'], ['extra', 'Default']])
  assert.equal(r.json.definition.tabs[0].sections[0].key, 'main')
})

test('denials: an editor cannot save tabs; anonymous cannot read the dashboard', async () => {
  assert.equal((await call('PUT', D, { ...as(editor), body: TABS })).status, 403)
  assert.equal((await call('GET', P, { anonymous: true })).status, 401)
})

test('code: the export carries the tabs and their roles; defineDashboard({ tabs }) deploys with the same checks', async () => {
  assert.equal((await call('PUT', D, { body: TABS })).status, 200)
  const code = await call('GET', `${D}/code`)
  assert.equal(code.status, 200, code.text)
  assert.match(code.text, /tabs: \[/)
  assert.match(code.text, /roles: \['editor', '/)
  const def = defineDashboard({ tabs: [
    tab('Overview', [section('Today', [widget('recently-edited')])]),
    tab('Technical', [section('APIs', [widget('api')])], { roles: ['developer'] }),
  ] })
  const schema = { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] }
  const r = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema, dashboard: def, takeover: true } })
  assert.ok(r.status < 300, r.text)
  assert.equal(r.json.dashboard.saved, true, JSON.stringify(r.json.dashboard))
  assert.ok(r.json.dashboard.changes.some((c: { kind: string }) => c.kind === 'tab_removed'))
  const v = (await call('GET', P)).json
  assert.deepEqual([v.dashboard.owner, v.tabs.map((t: { key: string }) => t.key)], ['code', ['overview', 'technical']])
  assert.equal((await call('PUT', `${P}/owner`, { body: { owner: 'live' } })).status, 200)
})

test('MCP: get_dashboard opens a tab', async () => {
  assert.equal((await call('PUT', D, { body: TABS })).status, 200)
  const token = await h.token(['admin'], { label: 'tabs admin' })
  const r = await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_dashboard', arguments: { tab: 'tech' } } } })
  const out = JSON.parse(r.json.result.content[0].text)
  assert.equal(out.tab, 'tech')
  assert.deepEqual(out.widgets.map((w: { key: string }) => w.key), ['api'])
})
