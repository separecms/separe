// TES-368: dataset operations as MCP tools (copy_dataset, promote_dataset, export_dataset): annotations, dry runs first,
// confirm for the destructive ones, get_dataset.operations pointing at them, the HTTP dry runs of copy and delete, and the
// denial paths (a content:read token, a dataset-scoped token). TES-856: deleting a dataset and pruning revisions are
// Studio only (no tools; agents get 403 studio_only), and promoting waits for a person's approval.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { agents } from '../src/agent/index.ts'
const { securityHarness } = await import('./security-helpers.ts')

const h = await securityHarness()
after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const D = `/v1/projects/${h.pid}/datasets`

assert.equal((await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [
  { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] },
] } } })).status, 200)
const mutate = async (dataset: string, mutations: unknown[]) => {
  const r = await h.call('POST', `${P}/data/mutate/${dataset}`, { body: { mutations } })
  assert.equal(r.status, 200, r.text)
}
await mutate('production', [
  { createOrReplace: { _id: 'p1', _type: 'post', title: 'One' } }, { createOrReplace: { _id: 'p2', _type: 'post', title: 'Two' } },
  { createOrReplace: { _id: 'drafts.p3', _type: 'post', title: 'Draft' } },
])
await mutate('production', [{ patch: { id: 'p1', set: { title: 'One, edited' } } }])

const admin = await h.token(['admin'])
const reader = await h.token(['content:read'])
const scoped = await h.token(['content:read', 'content:write'], { datasets: ['production'] })
const rpc = async (name: string, args: Record<string, unknown>, token = admin) => {
  const r = await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  const res = r.json.result
  const text = res?.content?.[0]?.text ?? JSON.stringify(r.json.error ?? r.json)
  let json: any = null
  try { json = JSON.parse(text) } catch { /* plain text */ }
  return { isError: !!res?.isError || !!r.json.error, json, text }
}
const TOOLS = ['copy_dataset', 'promote_dataset', 'export_dataset']
/** The owner approves a held call in Tasks; the stored result of the call that then ran. */
const approve = async (approvalId: string) => {
  const d = await h.call('POST', `/v1/projects/${h.pid}/tasks/decide`, { body: { ids: [`call:${approvalId}`], decision: 'approve' } })
  assert.equal(d.json.ok, 1, d.text)
  const r = agents(h.app).credentials.approval(approvalId)!
  assert.equal(r.status, 'approved', JSON.stringify(r.result))
  return r.result as any
}

test('the tools are listed with titles, annotations and confirm where they destroy; delete_dataset and prune_revisions are not tools', async () => {
  const r = await h.call('POST', '/mcp?toolsets=all', { token: admin, body: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} } })
  const tools = Object.fromEntries(r.json.result.tools.map((t: any) => [t.name, t]))
  for (const n of TOOLS) {
    assert.ok(tools[n], `${n} is listed`)
    assert.ok(tools[n].title, `${n} has a title`)
    for (const k of ['readOnlyHint', 'destructiveHint', 'idempotentHint']) assert.equal(typeof tools[n].annotations[k], 'boolean', `${n}.${k}`)
  }
  assert.equal(tools.export_dataset.annotations.readOnlyHint, true)
  assert.equal(tools.copy_dataset.annotations.destructiveHint, false)
  assert.equal(tools.promote_dataset.annotations.destructiveHint, true)
  assert.ok(tools.promote_dataset.inputSchema.properties.confirm, 'promote_dataset declares confirm')
  assert.ok(tools.promote_dataset.inputSchema.properties.dryRun, 'promote_dataset has a dry run')
  for (const n of ['delete_dataset', 'prune_revisions']) {
    assert.equal(tools[n], undefined, `${n} is not a tool`)
    const r = await h.call('POST', '/mcp?toolsets=all', { token: admin, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: n, arguments: { dataset: 'production' } } } })
    assert.equal(r.json.error?.data?.code, 'unknown_tool', r.text)
  }
})

test('get_dataset.operations names the tools; the Studio-only ones have none and are not allowed to agents', async () => {
  const ops = Object.fromEntries((await h.call('GET', `${D}/production`)).json.operations.map((o: any) => [o.id, o.mcp]))
  assert.deepEqual([ops.copy, ops.delete, ops.retention, ops.promote, ops.export, ops.backup], ['copy_dataset', null, null, 'promote_dataset', 'export_dataset', 'create_snapshot'])
  const forAgent = Object.fromEntries((await h.call('GET', `${D}/production`, { token: admin })).json.operations.map((o: any) => [o.id, o]))
  assert.equal(forAgent.retention.allowed, false)
  assert.match(forAgent.retention.reason, /Studio only/)
  const forOwner = Object.fromEntries((await h.call('GET', `${D}/production`)).json.operations.map((o: any) => [o.id, o]))
  assert.equal(forOwner.retention.allowed, true, 'the owner in the Studio prunes')
})

test('copy_dataset: dry run, copy, name checks with hints', async () => {
  const dry = await rpc('copy_dataset', { target: 'staging', dryRun: true })
  assert.ok(!dry.isError, dry.text)
  assert.equal(dry.json.dryRun, true)
  assert.deepEqual(dry.json.dataset, { name: 'staging', visibility: 'public' })
  assert.deepEqual(dry.json.wouldCopy.documents, { published: 2, drafts: 1, types: 1 })
  assert.equal(h.app.admin.dataset(h.pid, 'staging'), undefined, 'the dry run creates nothing')
  const done = await rpc('copy_dataset', { target: 'staging', visibility: 'private' })
  assert.ok(!done.isError, done.text)
  assert.equal(done.json.dataset.name, 'staging')
  assert.equal(done.json.dataset.visibility, 'private')
  assert.equal(h.app.store.load(h.app.admin.dataset(h.pid, 'staging')!).size, 3)
  const exists = await rpc('copy_dataset', { target: 'staging', dryRun: true })
  assert.ok(exists.isError)
  assert.match(exists.text, /already exists/)
  assert.match(exists.text, /promote_dataset/, 'the hint names the tool for existing datasets')
  const bad = await h.call('POST', `${D}/production/copy`, { body: { to: 'Bad Name' } })
  assert.equal(bad.status, 400)
  assert.equal(bad.json.error.code, 'invalid_dataset')
  assert.ok(bad.json.error.hint)
})

test('promote_dataset: a dry run on request, confirm to write, a person approves, a sample of the diff (CON-4)', async () => {
  await mutate('staging', [{ createOrReplace: { _id: 'p9', _type: 'post', title: 'New in staging' } }])
  const dry = await rpc('promote_dataset', { dataset: 'staging', target: 'production', dryRun: true })
  assert.ok(!dry.isError, dry.text)
  assert.equal(dry.json.dryRun, true)
  assert.equal(dry.json.diff.added, 1)
  assert.ok(Array.isArray(dry.json.diff.sample))
  const refused = await rpc('promote_dataset', { dataset: 'staging', target: 'production', dryRun: false })
  assert.ok(refused.isError)
  assert.match(refused.text, /confirmation_required|confirm: true/)
  // The promotion waits for a person (approval tier); approved, it runs.
  const held = await rpc('promote_dataset', { dataset: 'staging', target: 'production', dryRun: false, confirm: true })
  assert.ok(!held.isError, held.text)
  assert.equal(held.json.status, 'approval_required', held.text)
  assert.ok(!h.app.store.load(h.app.admin.dataset(h.pid, 'production')!).has('p9'), 'not promoted yet')
  const done = await approve(held.json.approval.id)
  assert.equal(done.dryRun, false)
  assert.ok(done.safetySnapshot, 'a safety snapshot of the target')
  assert.ok(h.app.store.load(h.app.admin.dataset(h.pid, 'production')!).has('p9'))
})

test('pruning revisions: Studio only; a person runs the dry run for one dataset, then prunes (CON-4)', async () => {
  const agent = await h.call('POST', `/v1/projects/${h.pid}/history/prune`, { token: admin, body: { datasets: ['production'], days: 1, keepLast: 1, dryRun: true } })
  assert.equal(agent.status, 403, agent.text)
  assert.equal(agent.json.error.code, 'studio_only')
  assert.match(agent.json.error.details.url, /\/settings\/retention$/)
  const viaApi = await rpc('call_api', { method: 'POST', path: `/v1/projects/${h.pid}/history/prune`, body: { datasets: ['production'] }, confirm: true })
  assert.equal(viaApi.json?.error?.code ?? viaApi.json?.code, 'studio_only', viaApi.text)
  const dry = await h.call('POST', `/v1/projects/${h.pid}/history/prune`, { body: { datasets: ['production'], days: 1, keepLast: 1, dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.dryRun, true)
  assert.deepEqual(dry.json.datasets.map((d: any) => d.dataset ?? d.name), ['production'])
  const done = await h.call('POST', `/v1/projects/${h.pid}/history/prune`, { body: { datasets: ['production'], days: 1, keepLast: 1 } })
  assert.equal(done.status, 200, done.text)
  assert.equal(done.json.dryRun, false)
  assert.equal(done.json.deleted, dry.json.deleted)
})

test('deleting a dataset: Studio only; a person runs the dry run, never deletes the default dataset, confirms to delete (CON-4)', async () => {
  const http = await h.call('DELETE', `${D}/staging?dryRun=true`)
  assert.equal(http.status, 200, http.text)
  assert.equal(http.json.wouldDelete.documents.published, 3)
  assert.ok(h.app.admin.dataset(h.pid, 'staging'), 'the dry run deletes nothing')
  // Agents: a token over HTTP and call_api are refused with the Studio address.
  const agent = await h.call('DELETE', `${D}/staging?confirm=staging`, { token: admin })
  assert.equal(agent.status, 403, agent.text)
  assert.equal(agent.json.error.code, 'studio_only')
  assert.match(agent.json.error.details.url, /\/settings\/data\/datasets$/)
  const viaApi = await rpc('call_api', { method: 'DELETE', path: `${D}/staging`, query: { confirm: 'staging' }, confirm: true })
  assert.equal(viaApi.json?.error?.code ?? viaApi.json?.code, 'studio_only', viaApi.text)
  assert.ok(h.app.admin.dataset(h.pid, 'staging'))
  // The person: the default dataset is refused with a hint; another one goes.
  const plain = await h.call('DELETE', `${D}/production`)
  assert.equal(plain.status, 400)
  assert.ok(plain.json.error.hint)
  const done = await h.call('DELETE', `${D}/staging?confirm=staging`)
  assert.equal(done.status, 200, done.text)
  assert.equal(h.app.admin.dataset(h.pid, 'staging'), undefined)
})

test('denials: a content:read token and a dataset-scoped token cannot run the admin tools; export needs content:read only', async () => {
  for (const [name, args] of [['copy_dataset', { target: 'x1', dryRun: true }], ['promote_dataset', { target: 'x2' }]] as const) {
    for (const token of [reader, scoped]) {
      const r = await rpc(name, args, token)
      assert.ok(r.isError, `${name} is denied`)
      assert.match(r.text, /forbidden|admin/, `${name}: ${r.text}`)
    }
  }
  assert.equal(h.app.admin.dataset(h.pid, 'x1'), undefined)
  const ex = await rpc('export_dataset', { dataset: 'production' }, reader)
  assert.ok(!ex.isError, ex.text)
  assert.equal(ex.json.dataset, 'production')
  assert.equal((await h.call('POST', `${D}/production/copy`, { token: reader, body: { to: 'x3', dryRun: true } })).status, 403)
  assert.equal((await h.call('DELETE', `${D}/production?dryRun=true`, { token: reader })).status, 403)
})
