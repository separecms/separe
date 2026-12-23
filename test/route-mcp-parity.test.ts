// 0.30 (TES-314): the HTTP routes and the MCP tools that show the same thing agree. R6 (agent drafts waiting for
// review) and R10 (tool calls waiting for approval) share src/agent/tasks.ts; R11 (the caller's scope) shares
// accessScope(). Each check runs both paths, plus the denied ones.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHttpApp } from '../src/server/http.ts'
import { hashPassword } from '../src/auth/password.ts'
import { agents } from '../src/agent/index.ts'
import { queryInt } from '../src/server/routes/shared.ts'
import { badRequest } from '../src/lib/errors.ts'
import { rowsToCsv } from '../src/analytics/report.ts'
import { redirectsFromCsv, redirectsToCsv } from '../src/i18n/redirects.ts'
import { seededDemo } from './demo-seed.ts' // one seed per test run, a copy per file

const dir = mkdtempSync(join(tmpdir(), 'separe-parity-'))
test.after(() => rmSync(dir, { recursive: true, force: true }))
const { app, seeded: { project: { id: pid } } } = await seededDemo({ dataDir: dir, secondOrganization: false })
const http = createHttpApp(app)
const svc = agents(app)
const ds = app.dataset(app.project(pid))

const person = app.admin.createUser({ email: 'person@test.dev', name: 'Person', passwordHash: await hashPassword('password1234') })
app.identity.store.setMember(pid, person.id, 'admin', null)
const login = await http.request('http://cms.test/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: person.email, password: 'password1234' }) })
assert.equal(login.status, 200)
const cookie = login.headers.get('set-cookie')!.split(';')[0]

const token = (label: string, permissions: string[], extra: { types?: { read: string[] | null; write: string[] | null }; datasets?: string[] } = {}) =>
  app.admin.createToken({ projectId: pid, label, permissions: permissions as any, ...extra })
const agentA = token('Agent A', ['content:read', 'content:write'])
const agentB = token('Agent B', ['content:read', 'content:write'])
const writeOnly = token('Write only', ['content:create'])
const scoped = token('Scoped', ['content:read', 'content:write'], { types: { read: ['*'], write: ['post'] }, datasets: [ds.name] })

const get = async (path: string, secret?: string) => {
  const r = await http.request(`http://cms.test${path}`, { headers: secret ? { authorization: `Bearer ${secret}` } : { cookie } })
  return { status: r.status, json: await r.json() as any }
}
const mcp = async (secret: string, name: string, args: Record<string, unknown> = {}) => {
  const r = await http.request('http://cms.test/mcp?toolsets=all', { method: 'POST', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })
  const j = await r.json() as any
  if (j.error) return { ok: false, data: j.error }
  const data = JSON.parse(j.result.content[0].text)
  return { ok: !j.result.isError, data: j.result.isError ? data.error : data }
}

test('R11: get_project_context and GET /v1/projects/:pid return the same scope object', async () => {
  const route = await get(`/v1/projects/${pid}`, scoped.secret)
  assert.equal(route.status, 200)
  const tool = await mcp(scoped.secret, 'get_project_context', { setup: false })
  assert.ok(tool.ok, JSON.stringify(tool.data))
  assert.deepEqual(Object.keys(tool.data.scope).sort(), ['datasets', 'types', 'writeScopes'])
  assert.deepEqual(tool.data.scope.writeScopes, []) // no limit on documents or fields (TES-583)
  assert.deepEqual(tool.data.scope, route.json.scope)
  assert.deepEqual(tool.data.scope.types, { read: ['*'], write: ['post'] })
  assert.deepEqual(tool.data.scope.datasets, [ds.name])
  // Unrestricted tokens: every dataset and type (no private content, C15 read ["*"]), on both paths.
  assert.deepEqual((await mcp(agentA.secret, 'get_project_context', { setup: false })).data.scope, { datasets: null, types: { read: ['*'], write: null }, writeScopes: [] })
  assert.deepEqual((await get(`/v1/projects/${pid}`, agentA.secret)).json.scope, { datasets: null, types: { read: ['*'], write: null }, writeScopes: [] })
})

test('R6: the review queue is the same on both paths, and proposals whose draft is gone leave it', async () => {
  const created = await mcp(agentA.secret, 'create_document', { type: 'author', id: 'parity-a', attributes: { name: 'Ada' } })
  assert.ok(created.ok, JSON.stringify(created.data))
  // A proposal whose draft no longer exists (e.g. removed by a restore that bypassed the commit listener).
  svc.store.upsertProposal({ datasetId: ds.id, projectId: pid, documentId: 'parity-ghost', type: 'author', agent: { kind: 'token', tokenId: agentA.token.id, label: 'Agent A', via: 'mcp' }, actor: agentA.token.id, actorLabel: 'Agent A', transactionId: 'tx-ghost', change: null })
  assert.ok(svc.store.proposals(ds.id).some((p) => p.documentId === 'parity-ghost'))

  const viaRoute = await get(`/v1/projects/${pid}/tasks?kind=draft_review`)
  assert.equal(viaRoute.status, 200)
  const viaMcp = await mcp(agentA.secret, 'list_tasks', { kind: ['draft_review'] })
  assert.ok(viaMcp.ok, JSON.stringify(viaMcp.data))
  const ids = (tasks: { id: string }[]) => tasks.map((t) => t.id).sort()
  assert.deepEqual(ids(viaMcp.data.tasks), ids(viaRoute.json.tasks))
  assert.ok(ids(viaRoute.json.tasks).includes(`review:${ds.name}:parity-a`))
  assert.ok(!ids(viaRoute.json.tasks).some((id) => id.endsWith(':parity-ghost')), 'the stale proposal is not listed')
  assert.ok(!svc.store.proposals(ds.id).some((p) => p.documentId === 'parity-ghost'), 'and it is removed')

  // A dataset- and type-scoped credential gets the same list on both paths too.
  const scopedRoute = await get(`/v1/projects/${pid}/tasks?kind=draft_review`, scoped.secret)
  const scopedMcp = await mcp(scoped.secret, 'list_tasks', { kind: ['draft_review'] })
  assert.equal(scopedRoute.status, 200)
  assert.deepEqual(ids(scopedMcp.data.tasks), ids(scopedRoute.json.tasks))
})

test('R6/R10 denied: anonymous and write-only callers get no queue on either path', async () => {
  const anon = await http.request(`http://cms.test/v1/projects/${pid}/tasks`)
  assert.equal(anon.status, 401)
  const wo = await get(`/v1/projects/${pid}/tasks`, writeOnly.secret)
  assert.equal(wo.status, 403)
  const woMcp = await mcp(writeOnly.secret, 'list_tasks', {})
  assert.equal(woMcp.ok, false)
  assert.ok(!JSON.stringify(woMcp.data).includes('review:'), JSON.stringify(woMcp.data))
})

test('R10: tool calls waiting for approval: an agent sees only its own, args are redacted on both paths', async () => {
  const req = svc.credentials.createApproval({ projectId: pid, credential: { kind: 'token', id: agentA.token.id, label: 'Agent A' }, userId: null, tool: 'call_api',
    args: { dataset: ds.name, method: 'POST', body: { apiKey: 'k-123', note: 'tsk_not-a-real-secret' } }, summary: 'POST something' })
  const id = `call:${req.id}`
  const find = (tasks: { id: string }[]) => tasks.find((t) => t.id === id) as any

  const own = find((await mcp(agentA.secret, 'list_tasks', { kind: ['tool_call'] })).data.tasks)
  const ownRoute = find((await get(`/v1/projects/${pid}/tasks?kind=tool_call`, agentA.secret)).json.tasks)
  const people = find((await get(`/v1/projects/${pid}/tasks?kind=tool_call`)).json.tasks)
  for (const t of [own, ownRoute, people]) {
    assert.ok(t, 'listed for the agent that asked and for people')
    assert.equal(t.details.args.body.apiKey, '[redacted]')
    assert.equal(t.details.args.body.note, '[redacted]')
  }
  assert.deepEqual(own, ownRoute, 'MCP and HTTP return the same task')
  assert.equal(people.canDecide, true)
  assert.equal(own.canDecide, false, 'agents never decide tool calls')

  // Another agent sees nothing of it: not in the list, not by id, on both paths.
  assert.equal(find((await mcp(agentB.secret, 'list_tasks', { kind: ['tool_call'], status: 'all' })).data.tasks), undefined)
  assert.equal(find((await get(`/v1/projects/${pid}/tasks?kind=tool_call&status=all`, agentB.secret)).json.tasks), undefined)
  assert.equal((await get(`/v1/projects/${pid}/tasks/${encodeURIComponent(id)}`, agentB.secret)).status, 404)
  const decide = await mcp(agentB.secret, 'decide_task', { id, decision: 'cancel' })
  assert.equal(decide.ok, false)
  assert.equal(decide.data.code, 'forbidden')
})

test('TES-316 H10/H11: one integer rule for list limits, with a hint on the 400', async () => {
  assert.equal(queryInt(undefined, { def: 50, max: 200 }), 50)
  assert.equal(queryInt('', { def: 50, max: 200 }), 50)
  assert.equal(queryInt('7', { def: 50, max: 200 }), 7)
  assert.equal(queryInt('5000', { def: 50, max: 200 }), 200, 'above the cap: capped')
  assert.equal(queryInt('0', { def: 0, min: 0, name: 'offset' }), 0)
  for (const bad of ['abc', '1.5', '0', '-3', '1e3', '0x10']) assert.throws(() => queryInt(bad, { def: 50, max: 200 }), (e: any) => e.code === 'bad_request' && /limit/.test(e.hint), bad)
  assert.throws(() => queryInt('-1', { def: 0, min: 0, name: 'offset' }), (e: any) => e.code === 'bad_request' && /offset must be/.test(e.message))
  // The same on routes: tasks (paged), docs search.
  for (const path of [`/v1/projects/${pid}/tasks?pageSize=abc`, '/v1/docs/search?q=mcp&limit=x']) {
    const r = await get(path)
    assert.equal(r.status, 400, path)
    assert.equal(r.json.error.code, 'bad_request', path)
    assert.ok(r.json.error.hint, path)
  }
  assert.equal((await get(`/v1/projects/${pid}/tasks?pageSize=99999`)).status, 200)
  assert.deepEqual(badRequest('m', { x: 1 }, 'do this').toJSON(), { error: { code: 'bad_request', message: 'm', details: { x: 1 }, hint: 'do this' } })
  assert.deepEqual(badRequest('m').toJSON(), { error: { code: 'bad_request', message: 'm' } })
})

test('TES-316: one CSV writer for analytics and redirect exports', () => {
  assert.equal(rowsToCsv([]), '')
  assert.equal(rowsToCsv([{ path: '/a,b', ua: '=cmd|x', n: 2, tags: ['x'] }]), 'path,ua,n,tags\r\n"/a,b",\'=cmd|x,2,"[""x""]"\r\n', 'analytics cells cannot run as formulas')
  const row = { id: 'r1', from: '/old', to: '/new', status: 301, match: 'exact', site: '', lang: '', enabled: false, auto: false, docId: null, note: 'a "quoted", note', position: 0, createdAt: '', updatedAt: '' } as const
  const csv = redirectsToCsv([row as any])
  assert.equal(csv, 'from,to,status,match,site,lang,enabled,note\r\n/old,/new,301,exact,,,false,"a ""quoted"", note"\r\n')
  assert.deepEqual(redirectsFromCsv(csv).map((r) => [r.from, r.to, r.status, r.note]), [['/old', '/new', 301, 'a "quoted", note']], 'the export imports back')
})
