// TES-817 (K3): the organization dashboard as a definition, arranged by the organization's administrators (sections,
// tabs for organization roles, the Text widget), and dashboard templates an organization saves for its projects and its
// own dashboard. Denials: a member, a project admin who does not administer the organization, anonymous; an unknown
// role; the instance dashboard stays fixed; a built-in template cannot be deleted; at most 20 saved templates. MCP:
// update_settings { scope: "organization", section: "dashboard" } and list_dashboard_templates with saved templates.
import './all-modules.ts'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { activityEvents } from './activity-helpers.ts'

const h = await securityHarness({}, {})
after(() => h.cleanup())
const { app, call, pid } = h
const oid = app.admin.project(pid)!.organizationId!
const O = `/v1/dashboards/organization/${oid}`
const P = `/v1/dashboards/project/${pid}`
const as = (s: { cookie: string; csrf: string }) => ({ cookie: s.cookie, csrf: s.csrf })

// An administrator of the organization (not the superadmin), a developer and a member of it, and a project admin who
// does not administer the organization.
const orgAdmin = await h.member('orgadmin@org.test', 'viewer')
app.identity.orgs.setMember(oid, orgAdmin.user.id, 'administrator')
const developer = await h.member('dev@org.test', 'viewer')
app.identity.orgs.setMember(oid, developer.user.id, 'developer')
const member = await h.member('member@org.test', 'viewer')
app.identity.orgs.setMember(oid, member.user.id, 'member')
const projectAdmin = await h.member('padmin@org.test', 'admin')
app.identity.orgs.setMember(oid, projectAdmin.user.id, 'member')

const ORG_TABS = {
  tabs: [
    { key: 'home', title: 'Home', sections: [{ key: 'work', title: 'Work', widgets: [{ key: 'note', widget: 'text', width: 12, settings: { text: 'Monday: client reviews' } }, { key: 'projects', widget: 'projects', width: 12 }] }] },
    { key: 'team', title: 'Team', roles: ['member'], sections: [{ key: 'team-s', widgets: [{ key: 'attention', widget: 'attention', width: 6 }] }] },
  ],
}

test('an organization administrator arranges the organization dashboard: tabs for organization roles, the Text widget', async () => {
  const start = await call('GET', `${O}/definition`, as(orgAdmin))
  assert.equal(start.status, 200, start.text)
  assert.equal(start.json.dashboard.custom, false)
  assert.ok(start.json.definition.sections[0].widgets.some((w: { widget: string }) => w.widget === 'projects'), 'the default to start from')
  assert.ok((await call('GET', `${O}/catalog`, as(orgAdmin))).json.widgets.some((w: { id: string }) => w.id === 'text'), 'a note on the organization home')
  const dry = await call('PUT', `${O}/definition`, { ...as(orgAdmin), body: { ...ORG_TABS, dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.equal((await call('GET', `${O}/definition`, as(orgAdmin))).json.dashboard.custom, false, 'a dry run saves nothing')
  const saved = await call('PUT', `${O}/definition`, { ...as(orgAdmin), body: ORG_TABS })
  assert.equal(saved.status, 200, saved.text)
  const ev = activityEvents(app).find((e) => e.action === 'dashboard.updated')
  assert.ok(ev, 'recorded on the organization')
  assert.equal((ev!.details as Record<string, unknown>).scope, 'organization')

  const mine = (await call('GET', O, as(orgAdmin))).json
  assert.equal(mine.dashboard.editable, true)
  assert.deepEqual(mine.tabs.map((t: { key: string }) => t.key), ['home', 'team'])
  assert.deepEqual(mine.widgets.map((w: { id: string }) => w.id), ['text', 'projects'])
  const note = await call('GET', `${O}/widgets/text/data?settings=${encodeURIComponent(JSON.stringify({ text: 'Hi' }))}`, as(member))
  assert.equal(note.status, 200, note.text)
  assert.equal(note.json.data.text, 'Hi')

  // A member sees both tabs (Team is theirs), not the edit control; a developer only Home.
  const m = (await call('GET', O, as(member))).json
  assert.deepEqual([m.tabs, m.dashboard.editable], [[{ key: 'home', title: 'Home' }, { key: 'team', title: 'Team' }], false])
  const d = (await call('GET', `${O}?tab=team`, as(developer))).json
  assert.deepEqual([d.tabs.map((t: { key: string }) => t.key), d.tab], [['home'], 'home'])

  // PATCH one widget; back to the default.
  const patched = await call('PATCH', `${O}/definition`, { ...as(orgAdmin), body: { widgets: { note: { width: 6 } } } })
  assert.equal(patched.status, 200, patched.text)
  assert.equal(patched.json.definition.tabs[0].sections[0].widgets[0].width, 6)
})

test('denials: a member, a project admin who does not administer the organization, anonymous; an unknown role; the instance stays fixed', async () => {
  for (const who of [member, developer, projectAdmin]) {
    for (const [m, path] of [['GET', `${O}/definition`], ['PUT', `${O}/definition`], ['DELETE', `${O}/definition`], ['GET', `${O}/templates`], ['POST', `${O}/templates`]] as const) {
      const r = await call(m, path, { ...as(who), body: m === 'GET' || m === 'DELETE' ? undefined : { sections: [{ widgets: [{ widget: 'projects', width: 12 }] }], title: 'x' } })
      assert.equal(r.status, 403, `${who.user.email} ${m} ${path}: ${r.text}`)
    }
  }
  assert.equal((await call('GET', `${O}/definition`, { anonymous: true })).status, 401)
  const role = await call('PUT', `${O}/definition`, { ...as(orgAdmin), body: { tabs: [{ title: 'A', sections: [{ widgets: [{ widget: 'projects', width: 12 }] }] }, { title: 'B', roles: ['editor'], sections: [{ widgets: [{ widget: 'projects', width: 12 }] }] }] } })
  assert.equal(role.status, 400, role.text)
  assert.deepEqual([role.json.error.code, role.json.error.details.path], ['invalid_dashboard', 'tabs[1].roles[0]'])
  assert.match(role.json.error.hint, /administrator, developer, member/)
  const unknown = await call('PUT', `${O}/definition`, { ...as(orgAdmin), body: { sections: [{ widgets: [{ widget: 'recently-edited', width: 6 }] }] } })
  assert.equal(unknown.json.error.code, 'unknown_dashboard_widget', 'a project widget is not an organization widget')
  assert.equal((await call('PUT', `${O}/owner`, { ...as(orgAdmin), body: { owner: 'code' } })).status, 404, 'an organization dashboard is never from code')
  assert.equal((await call('GET', `${O}/definition/code`, as(orgAdmin))).status, 404)
  assert.equal((await call('GET', '/v1/dashboards/instance/server/definition')).status, 404, 'the instance dashboard is fixed')
})

test('saved templates: an organization administrator saves a project dashboard; its projects list and apply it; delete', async () => {
  const placed = await call('PUT', `${P}/definition`, { body: { sections: [{ key: 'desk', title: 'Desk', widgets: [{ key: 'n', widget: 'text', width: 6, settings: { text: 'House rules' } }, { key: 'r', widget: 'recently-edited', width: 6 }] }] } })
  assert.equal(placed.status, 200, placed.text)
  const dry = await call('POST', `${P}/templates`, { ...as(orgAdmin), body: { title: 'Client site', description: 'Where client projects start', dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.deepEqual([dry.json.dryRun, dry.json.template.id, dry.json.template.scope], [true, 'client-site', 'project'])
  const saved = await call('POST', `${P}/templates`, { ...as(orgAdmin), body: { title: 'Client site', description: 'Where client projects start' } })
  assert.equal(saved.status, 200, saved.text)
  assert.equal(saved.json.replaced, false)
  assert.ok(activityEvents(app).some((e) => e.action === 'dashboard.template_saved'))

  // A project admin who does not administer the organization lists and applies it, but cannot save or delete.
  const list = await call('GET', `${P}/templates`, as(projectAdmin))
  assert.equal(list.status, 200, list.text)
  assert.equal(list.json.saveable, false)
  const mine = list.json.templates.find((t: { id: string }) => t.id === 'client-site')
  assert.deepEqual([mine.saved, mine.title, mine.widgets], [true, 'Client site', 2])
  assert.equal((await call('GET', `${P}/templates`, as(orgAdmin))).json.saveable, true)
  assert.equal((await call('POST', `${P}/templates`, { ...as(projectAdmin), body: { title: 'Mine' } })).status, 403)
  assert.equal((await call('DELETE', `${P}/templates/client-site`, as(projectAdmin))).status, 403)
  assert.equal((await call('POST', `${P}/templates`, { ...as(member), body: { title: 'Mine' } })).status, 403)
  await call('PUT', `${P}/definition`, { body: { sections: [{ widgets: [{ widget: 'tasks', width: 6 }] }] } })
  const applied = await call('POST', `${P}/templates/client-site/apply`, { ...as(projectAdmin), body: { dryRun: true } })
  assert.equal(applied.status, 200, applied.text)
  assert.ok(applied.json.changes.some((c: { kind: string; widget?: string }) => c.kind === 'widget_added' && c.widget === 'text'))
  // The organization dashboard does not list a project template.
  assert.ok(!(await call('GET', `${O}/templates`, as(orgAdmin))).json.templates.some((t: { id: string }) => t.id === 'client-site'))

  // The same title replaces it; errors; delete.
  assert.equal((await call('POST', `${P}/templates`, { ...as(orgAdmin), body: { title: 'Client site' } })).json.replaced, true)
  const noTitle = await call('POST', `${P}/templates`, { ...as(orgAdmin), body: { title: ' ' } })
  assert.deepEqual([noTitle.status, noTitle.json.error.code], [400, 'invalid_dashboard_template'])
  const builtIn = await call('DELETE', `${P}/templates/website`, as(orgAdmin))
  assert.equal(builtIn.status, 400)
  assert.equal((await call('DELETE', `${P}/templates/nope`, as(orgAdmin))).json.error.code, 'unknown_dashboard_template')
  const gone = await call('DELETE', `${P}/templates/client-site`, as(orgAdmin))
  assert.equal(gone.status, 200, gone.text)
  assert.ok(activityEvents(app).some((e) => e.action === 'dashboard.template_deleted'))
  assert.ok(!(await call('GET', `${P}/templates`)).json.templates.some((t: { id: string }) => t.id === 'client-site'))
})

test('organization templates: save the organization dashboard, apply it, the default; at most 20 saved', async () => {
  assert.equal((await call('PUT', `${O}/definition`, { ...as(orgAdmin), body: ORG_TABS })).status, 200)
  const saved = await call('POST', `${O}/templates`, { ...as(orgAdmin), body: { title: 'Agency', tab: 'home' } })
  assert.equal(saved.status, 200, saved.text)
  const list = (await call('GET', `${O}/templates`, as(orgAdmin))).json
  assert.deepEqual(list.templates.map((t: { id: string }) => t.id), ['default', 'agency'])
  const back = await call('POST', `${O}/templates/default/apply`, { ...as(orgAdmin), body: {} })
  assert.equal(back.status, 200, back.text)
  const agency = await call('POST', `${O}/templates/agency/apply`, { ...as(orgAdmin), body: { tab: 'agency' } })
  assert.equal(agency.status, 200, agency.text)
  assert.ok(agency.json.changes.some((c: { kind: string }) => c.kind === 'tab_added'))
  assert.equal((await call('POST', `${O}/templates/website/apply`, { ...as(orgAdmin), body: {} })).status, 404, 'project templates are not organization templates')
  for (let i = 1; i < 20; i++) assert.equal((await call('POST', `${O}/templates`, { ...as(orgAdmin), body: { title: `T ${i}` } })).status, 200)
  const over = await call('POST', `${O}/templates`, { ...as(orgAdmin), body: { title: 'One too many' } })
  assert.deepEqual([over.status, over.json.error.code], [400, 'dashboard_template_limit'])
  assert.equal((await call('POST', `${O}/templates`, { ...as(orgAdmin), body: { title: 'Agency' } })).status, 200, 'replacing one still works')
})

test('MCP: update_settings arranges the organization dashboard; list_dashboard_templates names the saved ones', async () => {
  const tok = await call('POST', `/v1/organizations/${oid}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'org robot', role: 'administrator' } })
  assert.equal(tok.status, 201, tok.text)
  const mcp = async (token: string, name: string, args: Record<string, unknown>) => {
    const r = await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
    return r.json.result
  }
  const set = await mcp(tok.json.secret, 'update_settings', { scope: 'organization', section: 'dashboard', value: { sections: [{ title: 'Ours', widgets: [{ widget: 'projects', width: 12 }] }] } })
  assert.ok(!set.isError, JSON.stringify(set))
  assert.equal((await call('GET', O, as(orgAdmin))).json.sections[0].title, 'Ours')
  const ptoken = await h.token(['admin'])
  assert.equal((await call('DELETE', `${O}/templates/t-1`, as(orgAdmin))).status, 200, 'room for one more')
  assert.equal((await call('POST', `${P}/templates`, { ...as(orgAdmin), body: { title: 'Desk' } })).status, 200)
  const listed = await mcp(ptoken, 'list_dashboard_templates', {})
  assert.ok(!listed.isError, JSON.stringify(listed))
  assert.match(JSON.stringify(listed.structuredContent ?? listed.content), /"saved":true/)
})
