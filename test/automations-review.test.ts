// 0.56 review of automations (TES-450): fixes found by walking the real flows.
process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-for-automation-review-0001'
import './all-modules.ts' // optional modules are off by default; this file runs with every module on
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type IncomingHttpHeaders } from 'node:http'
import type { AddressInfo } from 'node:net'
import { outboundRequest } from '../src/lib/outbound.ts'
import { securityHarness } from './security-helpers.ts'
import { automations } from '../src/automations/service.ts'

test('outbound: a redirect to another origin drops credentials; the same origin keeps them', async () => {
  const seen: Record<string, IncomingHttpHeaders> = {}
  // The other origin is another port on 127.0.0.1, not `localhost` (which may resolve to ::1 first, where nothing listens).
  const other = createServer((req, res) => { seen[`other${req.url}`] = req.headers; res.end('ok') })
  await new Promise<void>((r) => other.listen(0, '127.0.0.1', r))
  const otherPort = (other.address() as AddressInfo).port
  const first = createServer((req, res) => {
    seen[`first${req.url}`] = req.headers
    if (req.url === '/away') { res.writeHead(302, { location: `http://127.0.0.1:${otherPort}/landed` }); return res.end() }
    if (req.url === '/same') { res.writeHead(302, { location: '/here' }); return res.end() }
    res.end('ok')
  })
  await new Promise<void>((r) => first.listen(0, '127.0.0.1', r))
  const port = (first.address() as AddressInfo).port
  try {
    const headers = { authorization: 'Bearer s3cret-value', 'x-api-key': 'k3y-value', accept: 'application/json', 'user-agent': 'Separe-Automations/1' }
    await outboundRequest(`http://127.0.0.1:${port}/away`, { headers, allowPrivate: true })
    assert.equal(seen['first/away'].authorization, 'Bearer s3cret-value')
    const landed = seen['other/landed']
    assert.ok(landed, 'the redirect was followed')
    assert.equal(landed.authorization, undefined)
    assert.equal(landed['x-api-key'], undefined)
    assert.equal(landed.accept, 'application/json')
    assert.equal(landed['user-agent'], 'Separe-Automations/1')
    await outboundRequest(`http://127.0.0.1:${port}/same`, { headers, allowPrivate: true })
    assert.equal(seen['first/here'].authorization, 'Bearer s3cret-value')
  } finally {
    for (const s of [first, other]) { s.closeAllConnections(); s.close() }
  }
})

test('outbound: a request never waits on a connection the other server is closing (TES-918)', async () => {
  // The server offers keep-alive and drops the connection when a second request comes on it: what a client meets when the
  // server's idle timer closes a kept connection just as the next request goes out.
  const used = new WeakSet<object>()
  const server = createServer((req, res) => {
    if (used.has(req.socket)) return req.socket.destroy()
    used.add(req.socket)
    req.resume().on('end', () => res.end('ok'))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`
  try {
    for (let i = 0; i < 3; i++) {
      assert.equal((await outboundRequest(url, { method: 'POST', body: '{}', allowPrivate: true })).status, 200)
      await new Promise((r) => setImmediate(r)) // an agent takes its free connections back after the answer
    }
  } finally { server.closeAllConnections(); server.close() }
})

// ---------------------------------------------------------------- HTTP flows on a test server
const h = await securityHarness()
test.after(() => { try { automations(h.app).engine.stop() } catch { /* closed */ } h.cleanup() })
const { call, pid } = h
const A = `/v1/projects/${pid}`
h.app.schemas.save(pid, { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }, { name: 'memo', type: 'document', visibility: 'private', fields: [{ name: 'title', type: 'string' }] }] } as never, { via: 'code', author: 'test' })
h.app.admin.createDataset(pid, 'staging', 'public')
const project = h.app.project(pid)
const owner = h.app.identity.userAccess(pid, h.app.admin.userByEmail('owner@sec.test')!)!
h.app.content.actions({ project, ds: h.app.admin.dataset(pid, 'staging')!, access: owner }, [{ actionType: 'create', type: 'post', id: 'p1', attributes: { title: 'Staged post' } }, { actionType: 'publish', id: 'p1' }] as never)
async function save(def: Record<string, unknown>) {
  const r = await call('PUT', `${A}/automations/${def.id}`, { body: { definition: def } })
  assert.equal(r.status, 200, r.text)
  const on = await call('PATCH', `${A}/automations/${def.id}`, { body: { enabled: true } })
  assert.equal(on.status, 200, on.text)
}

test('approval tasks name the run\'s dataset, the automation\'s title and the document\'s type and title', async () => {
  await save({ id: 'staged-review', title: 'Review staged posts', trigger: { type: 'manual', dataset: 'staging', on: ['document'], types: ['post'] },
    steps: [{ id: 'ok', type: 'approval', with: { title: 'Publish it?', assignees: { roles: ['editor'] } } }] })
  const run = await call('POST', `${A}/automations/staged-review/run`, { body: { documentId: 'p1' } })
  assert.equal(run.json.status, 'waiting', run.text)
  const list = await call('GET', `${A}/tasks?kind=automation_step`)
  const task = list.json.tasks.find((t: { details: { runId: string } }) => t.details.runId === run.json.id)
  assert.deepEqual(task.document, { id: 'p1', type: 'post', dataset: 'staging', title: 'Staged post' })
  assert.equal(task.requestedBy.label, 'Review staged posts')
  const one = await call('GET', `${A}/tasks/${encodeURIComponent(task.id)}`)
  assert.equal((one.json.task ?? one.json).document.dataset, 'staging', one.text)
})

test('run summaries and cancel messages name the person, not a user id', async () => {
  await save({ id: 'wait-a-bit', title: 'Wait a bit', trigger: { type: 'manual' }, steps: [{ id: 'w', type: 'delay', with: { duration: 'PT1H' } }] })
  const run = await call('POST', `${A}/automations/wait-a-bit/run`, { body: {} })
  assert.match(run.json.trigger.summary, /^manual run by /)
  assert.doesNotMatch(run.json.trigger.summary, /usr_/)
  const c = await call('POST', `${A}/automation-runs/${run.json.id}/cancel`)
  assert.equal(c.status, 200, c.text)
  assert.doesNotMatch(c.json.error.message, /usr_/)
})

test('incoming hook: a new key replaces a lost one; only for automations with a hook; needs automations:write', async () => {
  const r = await call('PUT', `${A}/automations/inbound`, { body: { definition: { id: 'inbound', title: 'Inbound', trigger: { type: 'incoming' }, steps: [{ id: 's', type: 'set', with: { got: { expr: '$trigger.input.n' } } }] } } })
  assert.equal(r.status, 200, r.text)
  const on = await call('PATCH', `${A}/automations/inbound`, { body: { enabled: true } })
  const first = on.json.incoming.url as string
  assert.ok(on.json.incoming.key)
  const hook = (url: string) => call('POST', url.replace('http://cms.test', ''), { anonymous: true, body: { n: 1 } })
  assert.equal((await hook(first)).status, 202)
  const editor = await h.member('editor@review.test', 'editor')
  const denied = await call('POST', `${A}/automations/inbound/hook-key`, { cookie: editor.cookie, csrf: editor.csrf })
  assert.equal(denied.status, 403, denied.text)
  const rotated = await call('POST', `${A}/automations/inbound/hook-key`)
  assert.equal(rotated.status, 200, rotated.text)
  assert.notEqual(rotated.json.incoming.url, first)
  assert.equal((await hook(first)).status, 404, 'the old URL stops working')
  assert.equal((await hook(rotated.json.incoming.url)).status, 202)
  const none = await call('POST', `${A}/automations/wait-a-bit/hook-key`)
  assert.equal(none.status, 409)
  assert.equal(none.json.error.code, 'no_incoming_hook')
  const tools = (await call('POST', '/mcp?toolsets=all', { token: (await h.token(['automations:read', 'automations:write'])), body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).json.result.tools
  const tool = tools.find((t: { name: string }) => t.name === 'rotate_automation_hook_key')
  assert.ok(tool, 'the MCP tool is listed')
  assert.equal(tool.annotations.destructiveHint, true)
})

test('run-as: a credential without private-type grants cannot run as one that reads private types', async () => {
  const wide = await h.token(['content:read', 'content:write', 'automations:read', 'automations:write'], { types: { read: null } })
  const wideId = h.app.admin.tokens(pid).find((t) => t.types?.read === null)!.id
  const agent = await h.token(['content:read', 'content:write', 'automations:read', 'automations:write'])
  const def = { id: 'copy-private', title: 'Copy', trigger: { type: 'manual' }, runAs: { credential: wideId }, steps: [{ id: 'q', type: 'query', with: { query: '*[_type == "post"]' } }] }
  assert.equal((await call('PUT', `${A}/automations/copy-private`, { token: agent, body: { definition: def } })).status, 200)
  const denied = await call('PATCH', `${A}/automations/copy-private`, { token: agent, body: { enabled: true } })
  assert.equal(denied.status, 403, denied.text)
  assert.equal(denied.json.error.code, 'run_as_scope_wider')
  const allowed = await call('PATCH', `${A}/automations/copy-private`, { token: wide, body: { enabled: true } })
  assert.equal(allowed.status, 200, allowed.text)
})

test('content triggers skip documents the run-as credential cannot read (private types)', async () => {
  const agent = await h.token(['content:read', 'content:write', 'automations:read', 'automations:write'])
  const def = { id: 'on-any-change', title: 'On any change', trigger: { type: 'content.changed', events: ['published'] }, steps: [{ id: 's', type: 'set', with: { t: { expr: '$trigger.document.title' } } }] }
  assert.equal((await call('PUT', `${A}/automations/on-any-change`, { token: agent, body: { definition: def } })).status, 200)
  const on = await call('PATCH', `${A}/automations/on-any-change`, { token: agent, body: { enabled: true } })
  assert.equal(on.status, 200, on.text)
  const ds = h.app.dataset(project)
  h.app.content.actions({ project, ds, access: owner }, [{ actionType: 'create', type: 'memo', id: 'm1', attributes: { title: 'Salaries' } }, { actionType: 'publish', id: 'm1' }] as never)
  h.app.content.actions({ project, ds, access: owner }, [{ actionType: 'create', type: 'post', id: 'pub1', attributes: { title: 'Public' } }, { actionType: 'publish', id: 'pub1' }] as never)
  const runs = (await call('GET', `${A}/automation-runs?automationId=on-any-change`)).json.runs as { trigger: { documentId?: string } }[]
  assert.deepEqual(runs.map((r) => r.trigger.documentId), ['pub1'], 'no run for the private memo')
})

test('forEach on an object holding a list says which field to use', async () => {
  const r = await call('POST', `${A}/automations/dry-run`, { body: { definition: { id: 'each', title: 'Each', trigger: { type: 'manual' }, steps: [
    { id: 'q', type: 'query', with: { query: '*[_type == "post"]' } }, { id: 'f', type: 'forEach', with: { items: { expr: '$steps.q' } }, body: ['s'] }, { id: 's', type: 'set', with: { x: 1 } }] } } })
  const step = r.json.steps.find((s: { stepId: string }) => s.stepId === 'f')
  assert.equal(step.error.code, 'foreach_not_array')
  assert.match(step.error.hint, /\$steps\.<id>\.result/)
})
