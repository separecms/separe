// 0.121 (workstream H): what an activity event records so its detail can say what happened, and for whom. The person
// an agent credential acts for (actor.onBehalfOf) for each credential kind, and who may see their email; a failed MCP
// call's message, hint and HTTP status (never secrets); the route a call_api reached; human sentences; one row per
// request (group=request); the actor filter matching what agents did for a person; the export columns; an agent
// publishing its own draft is no review.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness, type Res } from './security-helpers.ts'
import { agents } from '../src/agent/index.ts'
import { actorOf } from '../src/activity/log.ts'
import { eventSummary } from '../src/activity/summary.ts'
import type { Access, Principal } from '../src/auth/permissions.ts'

const h = await securityHarness()
after(() => h.cleanup())
const { app, call, pid } = h
const ok = (r: Res, status = 200) => { assert.equal(r.status, status, r.text.slice(0, 400)); return r.json }
const flush = () => (app.admin.db as unknown as { flush?: () => void }).flush?.()
const activity = (q = '', opts: { token?: string } = {}) => call('GET', `/v1/projects/${pid}/activity${q}`, opts)
let rpc = 1
const mcp = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = await call('POST', `/mcp?toolsets=all&project=${pid}`, { token, body: { jsonrpc: '2.0', id: rpc++, method: 'tools/call', params: { name, arguments: args } } })
  assert.equal(r.status, 200, r.text)
  return r.json.result as { isError?: boolean; content: { text: string }[] }
}
const owner = () => app.admin.userByEmail('owner@sec.test')!
const organizationId = () => app.project(pid).organizationId!

let pat = '', patId = ''

test('setup: a schema and a personal access token of the owner', async () => {
  ok(await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } } }))
  app.admin.updateUser?.(owner().id, { name: 'Olga Owner' })
  const c = agents(app).credentials.createPersonal({ userId: owner().id, kind: 'pat', label: 'Laptop agent', permissions: null, scope: 'organizations', organizations: [{ organizationId: organizationId(), projects: [pid] }] })
  pat = c.secret; patId = c.token.id
})

test('a personal access token over MCP: the agent, for its person (name, email for admins, the credential kind)', async () => {
  const r = await mcp(pat, 'create_document', { type: 'post', id: 'p1', attributes: { title: 'For Olga' } })
  assert.equal(r.isError, false, JSON.stringify(r))
  flush()
  const ev = ok(await activity('?target=p1')).events[0]
  assert.equal(ev.actor.kind, 'agent')
  assert.equal(ev.actor.id, patId)
  assert.equal(ev.actor.label, 'Laptop agent', 'the label is the credential, the person is onBehalfOf')
  assert.equal(ev.actor.onBehalfOf.id, owner().id)
  assert.equal(ev.actor.onBehalfOf.email, 'owner@sec.test')
  const detail = ok(await activity(`/${ev.id}`)).event
  assert.deepEqual(detail.actor.credential, { type: 'personal_token', exists: true })
  assert.equal(detail.actor.onBehalfOf.id, owner().id)
  // The actor filter: the person's id matches what agents did for them; with actorKind=agent only those.
  const mine = ok(await activity(`?actor=${owner().id}&actorKind=agent`)).events
  assert.ok(mine.length >= 1 && mine.every((e: any) => e.actor.onBehalfOf?.id === owner().id))
  assert.ok(ok(await activity(`?not.actor=${owner().id}`)).events.every((e: any) => e.actor.id !== owner().id && e.actor.onBehalfOf?.id !== owner().id))
  // The export carries the person.
  const csv = (await call('GET', `/v1/projects/${pid}/activity/export?format=csv&target=p1`)).text
  assert.match(csv.split('\n')[0], /onBehalfOfId,onBehalfOfName/)
  assert.ok(csv.includes(owner().id))
})

test('readers who may not see member emails get the person\'s name only', async () => {
  const reader = await h.token(['activity:read', 'content:read'], { label: 'Audit reader' })
  const ev = ok(await activity('?target=p1', { token: reader })).events[0]
  assert.equal(ev.actor.onBehalfOf.id, owner().id)
  assert.equal(ev.actor.onBehalfOf.email, undefined)
  assert.ok(!JSON.stringify(ev).includes('owner@sec.test'), 'no address anywhere in the event')
})

test('project tokens act for nobody; the detail names who created the token', async () => {
  const tok = await h.token(['content:read', 'content:write'], { label: 'Website build' })
  ok(await call('POST', `/p/${pid}/v1/data/actions/production`, { token: tok, body: { actions: [{ actionType: 'sanity.action.document.create', publishedId: 't1', attributes: { _type: 'post', title: 'By token' } }] } }))
  flush()
  const ev = ok(await activity('?target=t1')).events[0]
  assert.equal(ev.actor.kind, 'token')
  assert.equal(ev.actor.onBehalfOf, undefined)
  const detail = ok(await activity(`/${ev.id}`)).event
  assert.equal(detail.actor.credential.type, 'project_token')
  assert.equal(detail.actor.createdBy.id, owner().id)
})

test('other credential kinds: an OAuth connection, a one-project OAuth grant, an instance-level call, automations', () => {
  const user = owner()
  const oauth = agents(app).credentials.createPersonal({ userId: user.id, kind: 'oauth', label: 'Claude Code (OAuth)', scope: 'organizations', organizations: [{ organizationId: organizationId() }] }).token
  assert.deepEqual(actorOf({ kind: 'personal', user, credential: oauth } as Principal).onBehalfOf, { id: user.id, name: 'Olga Owner' })
  // An instance-level MCP tool: the credential acting as its user.
  const inst = actorOf({ kind: 'user', user, agent: { kind: 'token', tokenId: oauth.id, label: oauth.label, via: 'mcp' } } as Principal)
  assert.equal(inst.kind, 'agent')
  assert.equal(inst.label, 'Claude Code (OAuth)')
  assert.equal(inst.onBehalfOf!.id, user.id)
  // A project access whose agent tag names the person (personal credentials per project, one-project OAuth grants).
  const token = { id: 'tok_grant', projectId: pid, label: 'Claude Code', prefix: 'x', permissions: [], datasets: null, createdBy: user.id, createdAt: '', lastUsedAt: null }
  const svc = agents(app)
  const orig = svc.oauth.clientNameForToken
  svc.oauth.clientNameForToken = () => 'Claude Code'
  try {
    const tag = svc.tagFor(token, 'mcp')
    assert.equal(tag.userId, user.id, 'a one-project OAuth grant acts for the person who approved it')
    const a = { principal: { kind: 'token', token, via: 'mcp' }, agent: tag } as unknown as Access
    assert.deepEqual(actorOf(a), { kind: 'agent', id: 'tok_grant', label: 'Claude Code', onBehalfOf: { id: user.id, name: null } })
  } finally { svc.oauth.clientNameForToken = orig }
  assert.equal(svc.tagFor(token, 'api').userId, undefined, 'a plain project token acts for nobody')
  // An automation run's writes are not "for" a person.
  const auto = { principal: { kind: 'token', token, via: 'automation' }, agent: { kind: 'token', tokenId: 'tok_grant', via: 'automation', userId: user.id } } as unknown as Access
  assert.equal(actorOf(auto).onBehalfOf, undefined)
})

test('a removed account still reads: the name kept with the event, marked removed', async () => {
  const { hashPassword } = await import('../src/auth/password.ts')
  const gone = app.admin.createUser({ email: 'gone@sec.test', name: 'Gina Gone', passwordHash: await hashPassword('member-password-1'), status: 'active' })
  const id = app.activity.record({ action: 'mcp.tool', projectId: pid, actor: { kind: 'agent', id: 'pat_gone', label: 'Old agent', onBehalfOf: { id: gone.id, name: null } }, target: { type: 'tool', id: 'publish' }, details: { tool: 'publish', outcome: 'ok' } })!
  flush()
  app.admin.deleteUser(gone.id)
  const ev = ok(await activity(`/${id}`)).event
  assert.deepEqual(ev.actor.onBehalfOf, { id: gone.id, name: 'Gina Gone', removed: true })
  assert.deepEqual(ev.actor.credential, { type: 'personal', exists: false })
})

test('a failed call_api keeps the route, the message, the hint and the status; never secrets', async () => {
  const r = await mcp(pat, 'call_api', { method: 'GET', path: `/v1/projects/${pid}/no-such-route`, query: { token: 'tsk_abcdefghijklmnopqrstuvwx', page: '2' } })
  assert.equal(r.isError, true)
  flush()
  const ev = ok(await activity('?action=mcp.tool&outcome=failed')).events[0]
  assert.equal(ev.details.tool, 'call_api')
  assert.equal(ev.details.title, 'Call an HTTP API route')
  assert.equal(ev.details.args.method, 'GET')
  assert.equal(ev.details.args.path, `/v1/projects/${pid}/no-such-route`)
  assert.equal(ev.details.error, 'not_found')
  assert.equal(ev.details.status, 404)
  assert.ok(typeof ev.details.message === 'string' && ev.details.message.length > 0 && ev.details.message.length <= 300)
  assert.ok(!JSON.stringify(ev).includes('tsk_abcdefghijklmnopqrstuvwx'), 'a secret in the arguments is never recorded')
  assert.equal(ev.summary, `Tried to call GET /v1/projects/${pid}/no-such-route: ${ev.details.message.replace(/\s+/g, ' ').slice(0, 159)}${ev.details.message.length > 160 ? '…' : ''}`)
  assert.ok(!ev.summary.includes('not_found'), 'the code is not repeated in the sentence')
})

test('summaries: tools in words, the error message once, no "with <tool>", no project id', () => {
  assert.equal(eventSummary('mcp.tool', { tool: 'call_api', outcome: 'ok', args: { method: 'patch', path: '/v1/projects/p/i18n' } }, {}), 'Called PATCH /v1/projects/p/i18n')
  assert.equal(eventSummary('mcp.tool', { tool: 'publish', title: 'Publish', outcome: 'denied', error: 'forbidden', message: 'Missing permission: content:publish' }, {}), 'Was not allowed to run “Publish”: Missing permission: content:publish')
  assert.equal(eventSummary('mcp.tool', { tool: 'edit_document', outcome: 'error', error: 'not_found' }, {}), 'Tried to run “Edit document”: not found', 'old events: the code in words')
  assert.equal(eventSummary('mcp.tool', { tool: 'publish', title: 'Publish', outcome: 'ok', dryRun: true }, {}), 'Checked “Publish” without saving (dry run)')
  assert.equal(eventSummary('project.i18n_updated', { fields: ['locales'] }, { type: 'project', id: pid }), 'Changed the language settings (locales)')
  assert.equal(eventSummary('project.something_new', {}, { type: 'project', id: pid }), 'Project something new')
  // Stored sentences of older events lose their " with <tool>" ending when read.
  const id = app.activity.store.insert({ firstTs: null, count: 1, projectId: pid, organizationId: null, dataset: 'production', category: 'content', action: 'document.published', outcome: 'success', via: 'mcp', client: null, requestId: null,
    actor: { kind: 'agent', id: 'tok_x', label: 'x' }, target: { type: 'document', id: 'old', label: 'Old' }, docType: 'post', revision: null, changes: null, ip: null, userAgent: null,
    summary: 'Published “Old” (post) with publish', details: { tool: 'publish' } })
  flush()
  assert.equal(app.activity.store.get(id)!.summary, 'Published “Old” (post)')
})

test('group=request: one row per request, the others folded; scope and filters decide the lead; paging counts rows', async () => {
  const base = { firstTs: null, count: 1, projectId: pid, organizationId: null, category: 'agents' as const, outcome: 'success' as const, via: 'mcp' as const, client: 'claude-code/2',
    actor: { kind: 'agent' as const, id: patId, label: 'Laptop agent' }, docType: null, revision: null, changes: null, ip: null, userAgent: null, details: null }
  const at = (s: number) => new Date(Date.UTC(2030, 0, 1, 10, 0, s)).toISOString()
  const ins = (o: Record<string, unknown>) => app.activity.store.insert({ ...base, dataset: 'production', target: { type: null, id: null, label: null }, summary: 's', action: 'mcp.tool', requestId: 'req-g1', ...o } as never)
  const tool = ins({ ts: at(1), action: 'mcp.tool', target: { type: 'tool', id: 'publish', label: null }, details: { tool: 'publish', outcome: 'ok' } })
  const review = ins({ ts: at(2), action: 'agent.review_approved', target: { type: 'document', id: 'g1', label: 'G' }, docType: 'post' })
  const pub = ins({ ts: at(3), action: 'document.published', category: 'content', target: { type: 'document', id: 'g1', label: 'G' }, docType: 'post' })
  const alone = ins({ ts: at(4), action: 'schema.saved', category: 'schema', requestId: null })
  ok(await call('POST', `/v1/projects/${pid}/datasets`, { body: { name: 'hidden', visibility: 'private' } }), 201)
  const hiddenLead = ins({ ts: at(5), action: 'document.published', category: 'content', dataset: 'hidden', requestId: 'req-g2', target: { type: 'document', id: 'h1', label: 'H' } })
  const visible = ins({ ts: at(5), action: 'mcp.tool', requestId: 'req-g2', target: { type: 'tool', id: 'publish', label: null } })
  flush()
  const q = `?from=${at(0)}&to=${at(9)}`
  const flat = ok(await activity(q))
  assert.equal(flat.total, 6)
  const g = ok(await activity(`${q}&group=request`))
  assert.equal(g.group, 'request')
  assert.equal(g.total, 3, 'req-g1 is one row, the event without a request stands alone, req-g2 is one row for the owner')
  const lead = g.events.find((e: any) => e.requestId === 'req-g1')
  assert.equal(lead.id, pub, 'the content event leads')
  assert.deepEqual(lead.folded.map((e: any) => e.id), [tool, review])
  assert.ok(g.events.some((e: any) => e.id === alone && !e.folded))
  assert.equal(g.events.find((e: any) => e.requestId === 'req-g2').id, hiddenLead)
  // A reader without the private dataset: the visible event leads its request (the hidden one takes no part).
  const narrow = await h.token(['activity:read', 'content:read'], { label: 'Production reader', datasets: ['production'] })
  const narrowed = ok(await activity(`${q}&group=request`, { token: narrow }))
  assert.equal(narrowed.total, narrowed.events.length, 'TES-716: the total counts the rows shown (a request id once, an event without one each)')
  const own = narrowed.events.find((e: any) => e.requestId === 'req-g2')
  assert.equal(own.id, visible)
  assert.equal(own.folded, undefined, 'the hidden event is not folded in either')
  // Filters decide too: only the MCP tool events → each request's tool event.
  const toolRows = ok(await activity(`${q}&group=request&action=mcp.tool`))
  assert.equal(toolRows.total, 2)
  const tools = toolRows.events
  assert.deepEqual(tools.map((e: any) => e.id).sort(), [tool, visible].sort())
  assert.equal(ok(await activity(`${q}&group=request&pageSize=1`)).events.length, 1)
  assert.equal((await activity(`${q}&group=other`)).status, 400)
  assert.equal((await activity(`?group=request&after=${encodeURIComponent(at(0))}`)).status, 400)
  // The MCP tool passes it on.
  const r = await call('POST', '/mcp?toolsets=all', { body: { jsonrpc: '2.0', id: rpc++, method: 'tools/call', params: { name: 'list_activity', arguments: { from: at(0), to: at(9), group: 'request' } } }, token: pat })
  assert.equal(JSON.parse(r.json.result.content[0].text).total, 3)
})

test('an agent publishing its own draft records no review decision', async () => {
  const before = ok(await activity('?action=agent.review_approved')).total
  assert.equal((await mcp(pat, 'create_document', { type: 'post', id: 'own', attributes: { title: 'Own draft' } })).isError, false)
  const p = await mcp(pat, 'publish', { ids: ['own'] })
  assert.equal(p.isError, false, JSON.stringify(p))
  flush()
  assert.equal(ok(await activity('?action=agent.review_approved')).total, before)
  assert.equal(ok(await activity('?target=own&action=document.published')).total, 1)
})
