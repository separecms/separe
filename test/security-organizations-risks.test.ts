// 0.20 (WS-V, TES-330): regression tests for the residual risks of the 0.18 organizations audit
// (internal/security-audit-0.18.md): R-06 storage reservations (parallel uploads, form attachments), R-10 form
// retention in read-only projects, R-08 wait_for_changes re-checking access, R-05 agent policies on organization tokens.
// R-07 (project-prefixed CDN tags) is covered in test/cache-tags*.test.ts.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { securityHarness } from './security-helpers.ts'
import { reserveStorage, storageBytes } from '../src/organizations/usage.ts'
import { runRetention } from '../src/forms/retention.ts'
import { WAIT_LIMITS } from '../src/mcp/tools/live.ts'
import { decideTask } from './task-helpers.ts'

const h = await securityHarness()
after(() => h.cleanup())
const { app, call } = h

const newOrg = async (name: string) => (await call('POST', '/v1/organizations', { body: { name } })).json.organization.id as string
const newProject = async (oid: string, name: string) => {
  const r = await call('POST', `/v1/organizations/${oid}/projects`, { body: { name } })
  assert.equal(r.status, 201, r.text)
  return r.json.project.id as string
}
const setQuota = (oid: string, storageBytes: number | null) => call('PATCH', `/v1/organizations/${oid}`, { body: { quotas: { storageBytes } } })
const uploadFile = (pid: string, bytes: Uint8Array, token?: string) =>
  call('POST', `/p/${pid}/v1/assets/files/production?filename=f.bin`, { raw: bytes as BodyInit, headers: { 'content-type': 'application/octet-stream' }, ...(token ? { token } : {}) })
const reservedRows = (oid: string) => (app.admin.db.prepare('SELECT COUNT(*) AS n FROM organization_storage_reservations WHERE organization_id = ?').get(oid) as { n: number }).n
let rpc = 0
const tool = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } } })
  const text = r.json.result?.content?.[0]?.text ?? ''
  let body: any = null
  try { body = JSON.parse(text) } catch { body = text }
  return { error: r.json.result?.isError ? body?.error ?? body : null, result: r.json.result?.isError ? null : body, text, status: r.status }
}

// ---------------------------------------------------------------- R-06 storage quota reservations
test('R-06: parallel uploads never pass the storage quota together', async () => {
  const oid = await newOrg('Romeo Reserve')
  const pid = await newProject(oid, 'Romeo site')
  const size = 1000
  await setQuota(oid, Math.floor(size * 2.5))
  const files = Array.from({ length: 6 }, () => new Uint8Array(randomBytes(size)))
  const results = await Promise.all(files.map((f) => uploadFile(pid, f)))
  const ok = results.filter((r) => r.status === 201)
  const refused = results.filter((r) => r.status === 409)
  assert.equal(ok.length, 2, results.map((r) => `${r.status} ${r.text.slice(0, 120)}`).join('\n'))
  assert.equal(refused.length, 4)
  for (const r of refused) assert.equal(r.json.error.details.quota, 'storageBytes')
  assert.ok(storageBytes(app, oid, true) <= size * 2.5, 'usage stays within the quota')
  assert.equal(reservedRows(oid), 0, 'every reservation ended (committed or released)')
  await setQuota(oid, null)
})

test('R-06: a failed upload releases its reservation', async () => {
  const oid = await newOrg('Sierra Release')
  const pid = await newProject(oid, 'Sierra site')
  await setQuota(oid, 1500)
  // Not an image: ingest refuses it after the reservation was taken.
  const bad = await call('POST', `/p/${pid}/v1/assets/images/production`, { raw: new Uint8Array(randomBytes(1200)) as BodyInit, headers: { 'content-type': 'image/png' } })
  assert.ok(bad.status >= 400 && bad.status < 500 && bad.status !== 409, bad.text)
  assert.equal(reservedRows(oid), 0)
  const good = await uploadFile(pid, new Uint8Array(randomBytes(1200)))
  assert.equal(good.status, 201, good.text)
  // Directly: a reservation holds its bytes until released, and released bytes are free again.
  await setQuota(oid, 1200 + 1000)
  const r1 = reserveStorage(app, oid, 900)
  assert.throws(() => reserveStorage(app, oid, 900), (e: any) => e.code === 'quota_exceeded' && e.details.usage === 1200 + 900)
  r1.release(); r1.release() // idempotent
  const r2 = reserveStorage(app, oid, 900)
  r2.commit()
  assert.equal(reservedRows(oid), 0)
  await setQuota(oid, null)
})

test('R-06: form attachments count toward the storage quota and are refused past it', async () => {
  const oid = await newOrg('Tango Forms')
  const pid = await newProject(oid, 'Tango site')
  const d = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [
    { name: 'lead', type: 'document', visibility: 'private', form: { enabled: true, accept: 'application/pdf', maxFileMb: 1 }, fields: [{ name: 'email', type: 'string' }, { name: 'cv', type: 'file' }] },
  ] } } })
  assert.equal(d.status, 200, d.text)
  const pdf = (n: number) => new File([new TextEncoder().encode(`%PDF-1.4\n%${'x'.repeat(n)}\n%%EOF\n`)], 'cv.pdf', { type: 'application/pdf' })
  const send = (file: File) => {
    const fd = new FormData()
    fd.set('email', 'a@b.test'); fd.set('cv', file)
    return call('POST', `/p/${pid}/v1/forms/production/lead`, { anonymous: true, raw: fd, headers: { 'x-forwarded-for': `198.51.100.${++rpc % 250}` } })
  }
  const before = storageBytes(app, oid, true)
  const first = await send(pdf(2000))
  assert.equal(first.status, 201, first.text)
  const after1 = storageBytes(app, oid, true)
  assert.ok(after1 >= before + 2000, `attachments are counted (${before} → ${after1})`)
  await setQuota(oid, after1 + 500)
  const refused = await send(pdf(3000))
  assert.equal(refused.status, 409, refused.text)
  assert.equal(refused.json.error.code, 'quota_exceeded')
  assert.deepEqual(refused.json.error.details, { quota: 'storageBytes' }, 'anonymous visitors learn no usage figures')
  assert.equal(storageBytes(app, oid, true), after1, 'nothing was stored')
  assert.equal(reservedRows(oid), 0)
  await setQuota(oid, null)
})

// ---------------------------------------------------------------- R-10 retention in read-only projects
test('R-10: form retention erases in archived projects and suspended organizations; other writes stay refused', async () => {
  const oid = await newOrg('Uniform Retention')
  const archived = await newProject(oid, 'Uniform archived')
  const suspended = await newProject(oid, 'Uniform suspended')
  for (const pid of [archived, suspended]) {
    assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [{ name: 'lead', type: 'document', visibility: 'private', form: { enabled: true }, fields: [{ name: 'email', type: 'string' }] }] } } })).status, 200)
    assert.ok((await call('PATCH', `/v1/projects/${pid}/forms/lead`, { body: { retentionDays: 1 } })).status < 300)
    const m = await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ create: { _id: `old-${pid}`, _type: 'lead', email: 'x@y.test' } }] } })
    assert.equal(m.status, 200, m.text)
  }
  assert.equal((await call('POST', `/v1/projects/${archived}/archive`, { body: {} })).status, 200)
  const doc = (pid: string) => app.store.load(app.dataset(app.project(pid), 'production')).get(`old-${pid}`)
  // Only the archived project is read-only for now (the other one is erased as usual).
  let out = runRetention(app, Date.now() + 10 * 864e5)
  assert.ok(out.some((r) => r.project === archived && r.deleted === 1), JSON.stringify(out))
  assert.equal(doc(archived), undefined, 'erased in the archived project')
  // Now the organization is suspended: the other project's old submission goes too.
  const m = await call('POST', `/p/${suspended}/v1/data/mutate/production`, { body: { mutations: [{ create: { _id: `older-${suspended}`, _type: 'lead', email: 'z@y.test' } }] } })
  assert.equal(m.status, 200, m.text)
  assert.equal((await call('PATCH', `/v1/organizations/${oid}`, { body: { suspended: true } })).status, 200)
  try {
    out = runRetention(app, Date.now() + 10 * 864e5)
    assert.ok(out.some((r) => r.project === suspended && r.deleted === 1), JSON.stringify(out))
    assert.equal(doc(suspended), undefined)
    // Everything else stays read-only: content writes and submission erasures by people.
    const w = await call('POST', `/p/${suspended}/v1/data/mutate/production`, { body: { mutations: [{ create: { _type: 'lead', email: 'n@y.test' } }] } })
    assert.equal(w.status, 423, w.text)
    assert.throws(() => app.store.commit(app.dataset(app.project(suspended), 'production'), {
      transactionId: 'tx-fake', author: 'system:retention', upserts: [{ _id: 'sneak', _type: 'lead' } as never], deletes: [], validation: new Map(), mutations: [], kinds: new Map(), schemaVersion: 0, erasure: 'retention',
    }), (e: any) => e.code === 'organization_suspended', 'the exemption covers deletes only')
  } finally { await call('PATCH', `/v1/organizations/${oid}`, { body: { suspended: false } }) }
  const w2 = await call('POST', `/p/${archived}/v1/data/mutate/production`, { body: { mutations: [{ create: { _type: 'lead', email: 'n@y.test' } }] } })
  assert.equal(w2.status, 409, w2.text)
  assert.equal(w2.json.error.code, 'project_archived')
})

// ---------------------------------------------------------------- R-08 wait_for_changes
test('R-08: wait_for_changes ends with unauthorized when its token is revoked while it waits', async () => {
  const prev = WAIT_LIMITS.recheckMs
  WAIT_LIMITS.recheckMs = 50
  try {
    const oid = await newOrg('Victor Wait')
    const pid = await newProject(oid, 'Victor site')
    await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } } })
    const t = (await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'waiter', role: 'editor' } })).json
    const t0 = Date.now()
    const waiting = tool(t.secret, 'wait_for_changes', { timeoutSeconds: 30, perspective: 'drafts' })
    await new Promise((r) => setTimeout(r, 100))
    assert.equal((await call('DELETE', `/v1/projects/${pid}/tokens/${t.token.id}`)).status, 200)
    // A change right after the revocation must not reach the revoked credential.
    await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ create: { _id: 'p1', _type: 'post', title: 'secret' } }] } })
    const r = await waiting
    assert.equal(r.error?.code, 'unauthorized', r.text)
    assert.ok(!r.text.includes('p1'), 'no event data')
    assert.ok(Date.now() - t0 < 5000, 'ended long before its timeout')
  } finally { WAIT_LIMITS.recheckMs = prev }
})

test('R-08: wait_for_changes of an organization token ends with project_not_allowed when the project is transferred', async () => {
  const prev = WAIT_LIMITS.recheckMs
  WAIT_LIMITS.recheckMs = 50
  try {
    const oid = await newOrg('Whiskey Source')
    const dst = await newOrg('Whiskey Target')
    const pid = await newProject(oid, 'Whiskey site')
    const ot = (await call('POST', `/v1/organizations/${oid}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'org agent', role: 'developer' } })).json.secret as string
    const waiting = tool(ot, 'wait_for_changes', { timeoutSeconds: 30 })
    await new Promise((r) => setTimeout(r, 100))
    const tr = await call('POST', `/v1/projects/${pid}/transfer`, { body: { organizationId: dst } })
    assert.equal(tr.status, 200, tr.text)
    const r = await waiting
    assert.equal(r.error?.code, 'project_not_allowed', r.text)
  } finally { WAIT_LIMITS.recheckMs = prev }
})

// ---------------------------------------------------------------- R-05 agent policies on organization tokens
test('R-05: organization tokens carry an agent policy; queued calls wait in the project\'s Tasks and only people decide them', async () => {
  const oid = await newOrg('Xray Policy')
  const pid = await newProject(oid, 'Xray site')
  await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } } })
  const bad = await call('POST', `/v1/organizations/${oid}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'x', policy: { requireApproval: 'writes' } } })
  assert.equal(bad.status, 400, bad.text)
  const created = await call('POST', `/v1/organizations/${oid}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'careful agent', role: 'administrator', policy: { requireApproval: ['writes'] } } })
  assert.equal(created.status, 201, created.text)
  assert.deepEqual(created.json.token.agentPolicy, { requireApproval: ['writes'] })
  const secret = created.json.secret as string
  const listed = (await call('GET', `/v1/organizations/${oid}/tokens`)).json.tokens.find((t: any) => t.id === created.json.token.id)
  assert.deepEqual(listed.agentPolicy, { requireApproval: ['writes'] })
  assert.match(listed.policySummary, /every change/)

  // Reads run; a write waits for a person in the project's Tasks.
  assert.equal((await tool(secret, 'query', { query: 'count(*)' })).error, null)
  const q = await tool(secret, 'create_document', { type: 'post', attributes: { title: 'Needs a person' } })
  assert.equal(q.result?.status, 'approval_required', q.text)
  assert.equal(q.result.approval.project, pid)
  const tasks = (await call('GET', `/v1/projects/${pid}/tasks?kind=tool_call`)).json.tasks
  assert.ok(tasks.some((t: any) => t.id === `call:${q.result.approval.id}`), JSON.stringify(tasks).slice(0, 400))
  // The organization token itself (an administrator) cannot approve its own call, over HTTP or MCP.
  const self = await decideTask(call, `/v1/projects/${pid}/tasks`, `call:${q.result.approval.id}`, { token: secret, body: { decision: 'approve' } })
  assert.equal(self.status, 403, self.text)
  assert.equal(self.json.error.code, 'agent_policy_requires_mcp') // TES-528: a token with a policy writes over MCP only
  // Over MCP, decide_task is itself a change, so this policy queues it too; either way nothing is decided.
  const viaMcp = await tool(secret, 'decide_task', { id: `call:${q.result.approval.id}`, decision: 'approve' })
  assert.ok(viaMcp.error?.code === 'human_required' || viaMcp.result?.status === 'approval_required', viaMcp.text)
  assert.equal((await call('GET', `/v1/projects/${pid}/tasks/call:${q.result.approval.id}`)).json.task.status, 'open')
  // A person approves: the call runs as the organization token.
  const ok = await decideTask(call, `/v1/projects/${pid}/tasks`, `call:${q.result.approval.id}`, { body: { decision: 'approve' } })
  assert.equal(ok.status, 200, ok.text)
  const posts = [...app.store.load(app.dataset(app.project(pid), 'production')).values()].filter((d) => d._type === 'post')
  assert.equal(posts.length, 1)

  // Only people change the policy; clearing it lets writes run directly.
  const agentPatch = await call('PATCH', `/v1/organizations/${oid}/tokens/${created.json.token.id}`, { token: secret, body: { policy: null } })
  assert.equal(agentPatch.status, 403, agentPatch.text)
  const cleared = await call('PATCH', `/v1/organizations/${oid}/tokens/${created.json.token.id}`, { body: { policy: null, currentPassword: 'owner-password-1' } }) // TES-596: fewer approvals on an administrator token
  assert.equal(cleared.status, 200, cleared.text)
  assert.equal(cleared.json.token.agentPolicy, null)
  const direct = await tool(secret, 'create_document', { type: 'post', attributes: { title: 'Runs now' } })
  assert.equal(direct.error, null, direct.text)
  assert.notEqual(direct.result?.status, 'approval_required')
  assert.equal((await call('PATCH', `/v1/organizations/${oid}/tokens/${created.json.token.id}`, { body: { label: 'renamed' } })).status, 400)
  // Another organization's administrator cannot see or change it.
  const other = await newOrg('Yankee Other')
  assert.equal((await call('PATCH', `/v1/organizations/${other}/tokens/${created.json.token.id}`, { body: { policy: null } })).status, 404)
})
