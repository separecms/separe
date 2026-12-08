// TES-716: the Who filter offers the people agents acted for, not only the actors. GET …/activity/facets?dim=actor
// counts each event for its actor and for the person an agent acted for (kind user, onBehalf = the agents' share), so a
// person reads with the same events the actor filter matches (what they did and what agents did for them). The MCP tool
// list_activity counts them with facets: ["actor"]. The checks of the list apply: activity:read, emails for admins only.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness, type Res } from './security-helpers.ts'
import { agents } from '../src/agent/index.ts'
import { hashPassword } from '../src/auth/password.ts'

const h = await securityHarness()
after(() => h.cleanup())
const { app, call, pid } = h
const ok = (r: Res, status = 200) => { assert.equal(r.status, status, r.text.slice(0, 400)); return r.json }
const flush = () => (app.admin.db as unknown as { flush?: () => void }).flush?.()
const owner = () => app.admin.userByEmail('owner@sec.test')!
let rpc = 1
const mcp = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = await call('POST', `/mcp?toolsets=all&project=${pid}`, { token, body: { jsonrpc: '2.0', id: rpc++, method: 'tools/call', params: { name, arguments: args } } })
  assert.equal(r.status, 200, r.text)
  return r.json.result as { isError?: boolean; content: { text: string }[] }
}

let mia = '', pat = ''
type Facet = { value: string | null; label: string | null; count: number; kind?: string; onBehalf?: number }
const actors = async (q = '', token?: string): Promise<{ facets: { actor: Facet[] }; total: number }> => ok(await call('GET', `/v1/projects/${pid}/activity/facets?dim=actor${q}`, token ? { token } : {}))

test('setup: the owner acts; an agent acts for Mia, who never acts herself', async () => {
  mia = app.admin.createUser({ email: 'mia@sec.test', name: 'Mia Member', passwordHash: await hashPassword('member-password-1'), status: 'active' }).id
  const organizationId = app.project(pid).organizationId!
  const c = agents(app).credentials.createPersonal({ userId: owner().id, kind: 'pat', label: 'Owner laptop', permissions: null, scope: 'organizations', organizations: [{ organizationId, projects: [pid] }] })
  pat = c.secret
  ok(await call('PATCH', `/v1/projects/${pid}`, { body: { name: 'Who test' } }))
  for (const tool of ['publish', 'edit_document']) {
    app.activity.record({ action: 'mcp.tool', projectId: pid, actor: { kind: 'agent', id: 'pat_mia', label: 'Mia\'s agent', onBehalfOf: { id: mia, name: null } }, target: { type: 'tool', id: tool }, details: { tool, outcome: 'ok' } })
  }
  flush()
})

test('the Who suggestions list the people agents acted for, with the events agents made for them', async () => {
  const r = await actors()
  const person = r.facets.actor.find((f) => f.value === mia)
  assert.ok(person, `Mia is offered: ${JSON.stringify(r.facets.actor)}`)
  assert.deepEqual({ kind: person.kind, label: person.label, count: person.count, onBehalf: person.onBehalf }, { kind: 'user', label: 'Mia Member', count: 2, onBehalf: 2 })
  const agent = r.facets.actor.find((f) => f.value === 'pat_mia')!
  assert.equal(agent.kind, 'agent')
  assert.equal(agent.onBehalf, undefined)
  const me = r.facets.actor.find((f) => f.value === owner().id)!
  assert.equal(me.kind, 'user')
  assert.equal(me.label, owner().name || owner().email, 'a person reads by their current name, not the label their events stored')
  // The total counts every event once, though an agent's event counts for the agent and the person.
  const list = ok(await call('GET', `/v1/projects/${pid}/activity?pageSize=1`))
  assert.equal(r.total, list.total)
  // Each person's count is what the actor filter lists.
  for (const f of [person, me]) assert.equal(ok(await call('GET', `/v1/projects/${pid}/activity?actor=${f.value}&pageSize=1`)).total, f.count, String(f.label))
  // Only what agents did for her, or only what she did herself.
  assert.equal(ok(await call('GET', `/v1/projects/${pid}/activity?actor=${mia}&actorKind=agent`)).total, 2)
  assert.equal(ok(await call('GET', `/v1/projects/${pid}/activity?actor=${mia}&actorKind=user`)).total, 0)
})

test('a person agents acted for is counted once per event, also with their own credential', async () => {
  // An event that names the owner as the actor and as the person (an instance-level call of their own session).
  app.activity.record({ action: 'mcp.tool', projectId: pid, actor: { kind: 'user', id: owner().id, label: 'Owner', onBehalfOf: { id: owner().id, name: null } }, target: { type: 'tool', id: 'x' }, details: { tool: 'x', outcome: 'ok' } })
  flush()
  const f = (await actors()).facets.actor.find((x) => x.value === owner().id)!
  assert.equal(ok(await call('GET', `/v1/projects/${pid}/activity?actor=${owner().id}&pageSize=1`)).total, f.count, 'an event naming the owner as actor and person counts once')
})

test('readers who may not see emails get names; readers without activity:read get nothing', async () => {
  app.admin.updateUser?.(mia, { name: '' })
  const reader = await h.token(['activity:read', 'content:read'], { label: 'Audit reader' })
  const r = await actors('', reader)
  const person = r.facets.actor.find((f) => f.value === mia)!
  assert.equal(person.label, 'Member', 'no address for a reader without admin')
  assert.ok(!JSON.stringify(r).includes('mia@sec.test'))
  assert.equal((await actors()).facets.actor.find((f) => f.value === mia)!.label, 'mia@sec.test', 'admins see the address of a person without a name')
  const editor = await h.token(['content:read', 'content:write'], { label: 'Editor token' })
  const denied = await call('GET', `/v1/projects/${pid}/activity/facets?dim=actor`, { token: editor })
  assert.equal(denied.status, 403)
  app.admin.updateUser?.(mia, { name: 'Mia Member' })
})

test('MCP: list_activity counts who acted with facets, under the same checks', async () => {
  const r = await mcp(pat, 'list_activity', { facets: ['actor'], range: '24h' })
  assert.equal(r.isError, false, r.content[0].text)
  const out = JSON.parse(r.content[0].text)
  const person = out.facets.actor.find((f: Facet) => f.value === mia)
  assert.equal(person.kind, 'user')
  assert.equal(person.onBehalf, 2)
  assert.equal(typeof out.total, 'number')
  // The filter it offers works in the same tool.
  const list = JSON.parse((await mcp(pat, 'list_activity', { filters: { actor: mia } })).content[0].text)
  assert.equal(list.total, 2)
  // Not with one document's activity; not for a credential without activity:read.
  const bad = await mcp(pat, 'list_activity', { facets: ['actor'], document: 'p1' })
  assert.equal(bad.isError, true)
  assert.match(bad.content[0].text, /facets cannot be combined with document/)
  const editor = await h.token(['content:read', 'content:write'], { label: 'Editor agent' })
  const denied = await mcp(editor, 'list_activity', { facets: ['actor'] })
  assert.equal(denied.isError, true)
  assert.match(denied.content[0].text, /activity:read/)
})
