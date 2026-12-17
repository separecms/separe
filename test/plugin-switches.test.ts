// TES-677: plugins switch the same way at every level. `PATCH /v1/instance/plugins`, `PATCH /v1/organizations/:oid/plugins`
// and `PATCH /v1/projects/:pid/plugins` take `{ plugins: { "<name>": true | false | null } }`; MCP reaches them with
// update_settings / get_settings section "plugins" at each scope (set_plugins is gone). The per-plugin route keeps the
// options and refuses `enabled`. Turning off a plugin whose types the schema uses needs force, at the project.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { definePlugin } from '../sdk/schema.js'
import { handleMcp } from '../src/mcp/server.ts'
import { pluginEnabled } from '../src/plugins/enablement.ts'
import { activityEvents } from './activity-helpers.ts'
import { agents } from '../src/agent/index.ts'

const switchy = definePlugin({ name: 'switchy', version: '1.0.0', schemaTypes: [{ name: 'switchyBox', type: 'object', fields: [{ name: 'label', type: 'string' }] }] } as never)
const plain = definePlugin({ name: 'plain', version: '1.0.0', options: [{ name: 'speed', type: 'number', validation: { min: 1, max: 10 } }] } as never)
const h = await securityHarness({}, { plugins: [switchy, plain] })
after(() => h.cleanup())
const V = `/v1/projects/${h.pid}`
const project = () => h.app.project(h.pid)
const ownerUser = h.app.admin.userByEmail('owner@sec.test')!
const oid = project().organizationId
const editor = await h.member('editor@sec.test', 'editor')
await h.member('padmin@sec.test', 'admin') // a project admin, neither an organization administrator nor an instance admin

/** An MCP tools/call as a user of the project (the Studio-style credential of a signed-in person). */
async function tool(email: string, name: string, args: Record<string, unknown>) {
  const access = h.app.identity.userAccess(h.pid, h.app.admin.userByEmail(email)!)!
  const r = await handleMcp(h.app, access, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { toolsets: 'all' }) as { json: any }
  const res = r.json.result
  if (!res) return { error: r.json.error, isError: true, out: undefined as any }
  return { isError: !!res.isError, out: res.structuredContent ?? (() => { try { return JSON.parse(res.content[0].text) } catch { return res.content[0].text } })() }
}
/** The owner's personal agent token (an instance admin's MCP credential across projects, organizations and the server). */
const ownerAgent = (await h.call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'owner agent' } })).json.secret as string
/** An MCP tools/call with the owner's agent token. */
async function agentTool(name: string, args: Record<string, unknown>) {
  const r = await h.call('POST', '/mcp?toolsets=all', { token: ownerAgent, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  const res = r.json.result
  if (!res) return { error: r.json.error, isError: true, out: undefined as any }
  return { isError: !!res.isError, out: res.structuredContent ?? (() => { try { return JSON.parse(res.content[0].text) } catch { return res.content[0].text } })() }
}
/**
 * TES-856: switching plugins is approval tier, so an MCP call waits for a person whatever the caller's role. The owner
 * approves it where it waits (the project's Tasks, the organization's or the server's Approvals); the call then runs and
 * this returns its result (from the store: Tasks redacts error codes).
 */
async function approved(held: { isError: boolean; out: any }) {
  assert.equal(held.out?.status, 'approval_required', JSON.stringify(held.out))
  const a = held.out.approval as { id: string; scope: string; project?: string; organization?: string }
  const d = a.scope === 'project' ? await h.call('POST', `/v1/projects/${a.project}/tasks/decide`, { body: { ids: [`call:${a.id}`], decision: 'approve' } })
    : a.scope === 'organization' ? await h.call('POST', `/v1/organizations/${a.organization}/approvals/${a.id}/decide`, { body: { decision: 'approve' } })
      : await h.call('POST', `/v1/instance/approvals/${a.id}/decide`, { body: { decision: 'approve' } })
  assert.equal(d.status, 200, d.text)
  const r = agents(h.app).credentials.approval(a.id)!
  assert.equal(r.status, 'approved', JSON.stringify(r.result))
  return r.result as any
}

test('project: PATCH …/plugins takes the body of the instance and organization routes; null takes the default again', async () => {
  const off = await h.call('PATCH', `${V}/plugins`, { body: { plugins: { plain: false } } })
  assert.equal(off.status, 200, off.text)
  assert.deepEqual(off.json.stored, { plain: false })
  assert.deepEqual(off.json.changed, ['plain'])
  assert.deepEqual(off.json.plugins.find((p: any) => p.name === 'plain'), { name: 'plain', title: 'plain', enabled: false, source: 'project' })
  assert.equal(pluginEnabled(h.app, 'plain', { projectId: h.pid }), false)
  // The read shows the same switch: enabled and source per plugin, stored for the project.
  const read = await h.call('GET', `${V}/plugins`)
  assert.deepEqual(read.json.stored, { plain: false })
  assert.equal(read.json.plugins.find((p: any) => p.name === 'plain').source, 'project')
  const back = await h.call('PATCH', `${V}/plugins`, { body: { plugins: { plain: null } } })
  assert.deepEqual(back.json.stored, {})
  assert.equal(back.json.plugins.find((p: any) => p.name === 'plain').enabled, true)
  assert.equal(project().settings.plugins?.plain, undefined, 'nothing left of the switch')
  // The three routes refuse the same bad input the same way.
  for (const path of ['/v1/instance/plugins', `/v1/organizations/${oid}/plugins`, `${V}/plugins`]) {
    const bad = await h.call('PATCH', path, { body: { plugins: { plain: 'yes' } } })
    assert.deepEqual([bad.status, bad.json.error.code], [400, 'bad_request'], path)
    assert.match(bad.json.error.hint, /"plugins": \{ "<plugin>": true \| false \}/, path)
  }
  const unknown = await h.call('PATCH', `${V}/plugins`, { body: { plugins: { nope: true } } })
  assert.deepEqual([unknown.status, unknown.json.error.details.allowed.includes('plain')], [400, true])
  const events = activityEvents(h.app, { projectId: h.pid, action: 'project.plugins' })
  assert.deepEqual(events[0]?.details?.changes, { plain: null })
})

test('project: options go through the settings pages (0.121: no per-plugin options route); the switch stays apart', async () => {
  assert.equal((await h.call('PUT', `${V}/plugins/plain`, { body: { options: { speed: 4 } } })).status, 404)
  assert.equal(pluginEnabled(h.app, 'plain', { projectId: h.pid }), true)
  const ok = await h.call('PUT', `${V}/plugins/plain/settings/general`, { body: { values: { speed: 4 } } })
  assert.equal(ok.status, 200, ok.text)
  assert.equal(project().settings.plugins?.plain?.options?.speed, 4)
})

test('project: turning off a plugin whose types the schema uses needs force; dryRun saves nothing', async () => {
  assert.equal((await h.call('POST', `${V}/schema/deploy`, { body: { schema: { types: [{ name: 'page', type: 'document', fields: [{ name: 'box', type: 'switchyBox' }] }] } } })).status, 200)
  const refused = await h.call('PATCH', `${V}/plugins`, { body: { plugins: { switchy: false } } })
  assert.deepEqual([refused.status, refused.json.error.code, refused.json.error.details.types], [409, 'plugin_types_in_use', ['switchyBox']])
  assert.match(refused.json.error.hint, /force: true/)
  const dry = await h.call('PATCH', `${V}/plugins?dryRun=true&force=true`, { body: { plugins: { switchy: false } } })
  assert.deepEqual([dry.status, dry.json.dryRun, dry.json.changed], [200, true, ['switchy']])
  assert.equal(pluginEnabled(h.app, 'switchy', { projectId: h.pid }), true, 'a dry run saves nothing')
  const forced = await h.call('PATCH', `${V}/plugins`, { body: { plugins: { switchy: false }, force: true } })
  assert.equal(forced.status, 200, forced.text)
  assert.equal(pluginEnabled(h.app, 'switchy', { projectId: h.pid }), false)
  assert.equal((await h.call('PATCH', `${V}/plugins`, { body: { plugins: { switchy: null } } })).status, 200)
})

test('project: only admins switch plugins (HTTP and MCP)', async () => {
  const viaHttp = await h.call('PATCH', `${V}/plugins`, { cookie: editor.cookie, csrf: editor.csrf, body: { plugins: { plain: false } } })
  assert.equal(viaHttp.status, 403, viaHttp.text)
  const token = await h.token(['content:read', 'content:write'])
  assert.equal((await h.call('PATCH', `${V}/plugins`, { token, body: { plugins: { plain: false } } })).status, 403)
  const viaMcp = await tool('editor@sec.test', 'update_settings', { section: 'plugins', value: { plain: false } })
  assert.equal(viaMcp.isError, true)
  assert.equal(pluginEnabled(h.app, 'plain', { projectId: h.pid }), true)
})

test('MCP: get_settings and update_settings section "plugins" at the project, the organization and the instance (a person approves each switch)', async () => {
  // Project.
  const about = await tool('owner@sec.test', 'get_settings', { section: 'plugins', about: true })
  assert.match(about.out.sections.plugins.about, /"<plugin>": true \| false/)
  assert.equal(about.out.sections.plugins.dryRun, true)
  const dry = await tool('owner@sec.test', 'update_settings', { section: 'plugins', value: { plain: false }, dryRun: true })
  assert.equal(dry.isError, false, JSON.stringify(dry.out))
  assert.deepEqual([dry.out.dryRun, dry.out.changed], [true, ['plain']])
  assert.equal(pluginEnabled(h.app, 'plain', { projectId: h.pid }), true)
  // The switch waits for a person (approval tier), even when the owner's own agent asks; approved, it runs.
  const held = await agentTool('update_settings', { project: h.pid, section: 'plugins', value: { plain: false } })
  assert.equal(pluginEnabled(h.app, 'plain', { projectId: h.pid }), true, 'nothing changed yet')
  const set = await approved(held)
  assert.deepEqual(set.stored, { plain: false })
  const got = await tool('owner@sec.test', 'get_settings', { section: 'plugins' })
  assert.deepEqual(got.out.plugins.find((p: any) => p.name === 'plain'), { name: 'plain', title: 'plain', enabled: false, source: 'project' })
  // mode "replace" stores exactly the map: plain's switch goes back to the default.
  const replaced = await approved(await agentTool('update_settings', { project: h.pid, section: 'plugins', value: { switchy: true }, mode: 'replace' }))
  assert.deepEqual(replaced.stored, { switchy: true })
  assert.equal(pluginEnabled(h.app, 'plain', { projectId: h.pid }), true)
  await h.call('PATCH', `${V}/plugins`, { body: { plugins: { switchy: null } } })

  // Organization: administrators only.
  const org = await approved(await agentTool('update_settings', { scope: 'organization', section: 'plugins', value: { plain: false } }))
  assert.deepEqual(org.stored, { plain: false })
  assert.equal(pluginEnabled(h.app, 'plain', { projectId: h.pid }), false)
  const orgDenied = await tool('padmin@sec.test', 'update_settings', { scope: 'organization', section: 'plugins', value: { plain: null } })
  assert.equal(orgDenied.isError, true, JSON.stringify(orgDenied.out))
  assert.equal(h.app.identity.orgs.get(oid)!.settings.plugins?.plain, false)
  await approved(await agentTool('update_settings', { scope: 'organization', section: 'plugins', value: { plain: null } }))

  // Instance: instance admins only; off there is off in every project.
  const inst = await approved(await agentTool('update_settings', { scope: 'instance', section: 'plugins', value: { plain: false } }))
  assert.deepEqual(inst.stored, { plain: false })
  assert.deepEqual(inst.plugins.find((p: any) => p.name === 'plain'), { name: 'plain', title: 'plain', enabled: false, source: 'instance' })
  assert.equal(pluginEnabled(h.app, 'plain', { projectId: h.pid }), false)
  const instRead = await tool('owner@sec.test', 'get_settings', { scope: 'instance', section: 'plugins' })
  assert.deepEqual(instRead.out.stored, { plain: false })
  const instDenied = await tool('padmin@sec.test', 'update_settings', { scope: 'instance', section: 'plugins', value: { plain: null } })
  assert.equal(instDenied.isError, true, JSON.stringify(instDenied.out))
  assert.equal(pluginEnabled(h.app, 'plain'), false)
  // A project cannot turn on what the instance keeps off.
  await h.call('PATCH', `${V}/plugins`, { body: { plugins: { plain: true } } })
  assert.equal(pluginEnabled(h.app, 'plain', { projectId: h.pid }), false)
  await approved(await agentTool('update_settings', { scope: 'instance', section: 'plugins', value: { plain: null } }))
  assert.equal(pluginEnabled(h.app, 'plain', { projectId: h.pid }), true)
})

test('MCP: set_plugins is gone; the plugins sections are listed in get_settings', async () => {
  const access = h.app.identity.userAccess(h.pid, ownerUser)!
  const list = await handleMcp(h.app, access, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { toolsets: 'all' }) as { json: any }
  const names = list.json.result.tools.map((t: any) => t.name)
  assert.ok(!names.includes('set_plugins'))
  const desc = list.json.result.tools.find((t: any) => t.name === 'get_settings').description
  assert.match(desc, /scope "project" \(default\): [^.]*plugins/)
  assert.match(desc, /scope "organization": email, activity, modules, [^.]*plugins/) // TES-838: clientDetails is listed with the module off too
  assert.match(desc, /scope "instance" \(instance admins\): [^.]*plugins/)
})
