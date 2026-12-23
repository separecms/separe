// TES-534 review fixes of ctx.jobs: a job never has more rights than the context that scheduled it (a read-only tool,
// a server-internal context, a keyed reschedule by a wider caller); a form submission's onPublish schedules a job
// limited to its declared permission (the documented crm-sync example); a timed-out run gets an abort signal and
// keeps its claim until it settles (no overlapping retry); one slow job does not hold up the others; archived
// projects and frozen datasets postpone jobs; the run uses the row as it is after the claim; a lost race for a key
// replaces the winner's job; uninstalling a plugin cancels its jobs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { definePlugin } from '../sdk/schema.js'
import { expand, type Access } from '../src/auth/permissions.ts'
import { runAsOf, accessOfRunAs } from '../src/plugins/jobs.ts'

const quiet = async <T>(fn: () => Promise<T> | T) => { const e = console.error; console.error = () => {}; try { return await fn() } finally { console.error = e } }

const pushed: { id: string; email: unknown }[] = []
const seen: string[] = []
let running = 0
let maxRunning = 0
const signals: boolean[] = []
let slowGate: (() => void) | null = null

const crm = definePlugin({
  name: 'crm', version: '1.0.0', includePrivate: true,
  jobs: {
    // The documented example: a lead is pushed to a CRM after a form submission (reads it; TES-865: submissions are read with content:private-fields).
    push: { permission: 'content:private-fields', run: ({ ctx, payload }: any) => { const lead = ctx.content.getDocument(payload.id); pushed.push({ id: payload.id, email: lead?.email }) } },
    // No declared permission: it writes with whatever the scheduling context could do, and no more.
    sneaky: async ({ ctx, payload }: any) => { await ctx.content.mutate([{ createOrReplace: { _id: `drafts.${payload.id}`, _type: 'note', title: 'written by a job' } }]) },
    long: { retries: 2, backoffMs: [1000], timeoutMs: 1000, run: async ({ signal }: any) => {
      running++; maxRunning = Math.max(maxRunning, running)
      await new Promise((r) => setTimeout(r, 1500))
      signals.push(signal?.aborted === true)
      running--
    } },
    slow: async () => { seen.push('slow:start'); await new Promise<void>((r) => { slowGate = r }); seen.push('slow:end') },
    quick: ({ payload }: any) => { seen.push(`quick:${JSON.stringify(payload)}`) },
  },
  hooks: {
    onPublish({ ctx, documents }: any) {
      for (const d of documents) {
        if (d._type === 'lead') ctx.jobs.schedule('push', { id: d._id }, { key: `push:${d._id}` })
        if (d._type === 'lead' && d.email === 'sneaky@example.com') ctx.jobs.schedule('sneaky', { id: 'from-intake' })
      }
    },
  },
  mcpTools: () => [
    // No permission: plugin tools without one run with read-only access (TES-532).
    { name: 'crm_peek', description: 'Read only', inputSchema: { type: 'object', properties: { key: { type: 'string' } } },
      run: async (a: any, ctx: any) => ({ job: ctx.jobs.schedule('sneaky', { id: 'via-read-only-tool' }, a.key ? { key: a.key } : {}).id }) },
  ],
  routes(router: any, api: any) {
    router.post('/:pid/schedule', async (c: any) => {
      const ctx = api.context(c, { permission: 'content:read' })
      const b = await c.req.json()
      return c.json(ctx.jobs.schedule(b.name, b.payload, b.opts))
    })
  },
} as any)
const temp = definePlugin({ name: 'temp', version: '1.0.0', jobs: { later: () => {} },
  routes(router: any, api: any) { router.post('/:pid/later', (c: any) => c.json(api.context(c, { permission: 'content:read' }).jobs.schedule('later', null, { delayMs: 60_000 }))) } } as any)

const h = await quiet(() => securityHarness({}, { plugins: [crm, temp] }))
test.after(async () => { await h.app.plugins.dispose(); h.cleanup() })
const P = `/p/${h.pid}/v1`
await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [
  { name: 'note', type: 'document', fields: [{ name: 'title', type: 'string' }] },
  { name: 'lead', type: 'document', visibility: 'private', form: { enabled: true }, fields: [{ name: 'email', type: 'string' }] },
] } } })
const writeToken = await h.token(['content:read', 'content:write'])
const tick = (ms = 0, o?: { wait?: boolean }) => quiet(() => h.app.plugins.runDueJobs(Date.now() + ms, o))
const docs = () => h.app.store.load(h.app.dataset(h.app.project(h.pid), 'production'))
const rpc = (token: string, name: string, args: Record<string, unknown> = {}) => h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
const job = (id: string) => h.app.plugins.jobStore.get(id)!
const schedule = (body: object, token = writeToken) => h.call('POST', `/plugins/crm/${h.pid}/schedule?dataset=production`, { token, body })

test('a read-only plugin tool cannot schedule a job that writes with the caller\'s full rights', async () => {
  const r = await rpc(writeToken, 'crm_peek')
  assert.ok(!r.json.result.isError, r.text)
  const id = JSON.parse(r.json.result.content[0].text).job
  await tick(1)
  assert.ok(!docs().has('drafts.via-read-only-tool'), 'the job wrote nothing')
  assert.equal(JSON.parse(job(id).last_error).code, 'forbidden', job(id).last_error)
})

test('a keyed reschedule by a wider caller keeps the narrower rights', async () => {
  const first = await rpc(writeToken, 'crm_peek', { key: 'k-narrow' })
  const id = JSON.parse(first.json.result.content[0].text).job
  const again = await schedule({ name: 'sneaky', payload: { id: 'widened' }, opts: { key: 'k-narrow' } })
  assert.equal(again.status, 200, again.text)
  assert.equal(again.json.id, id)
  await tick(1)
  assert.ok(!docs().has('drafts.widened'), 'still read-only')
})

test('a server-internal context with some permissions does not become an admin job', async () => {
  const internal = { principal: { kind: 'anonymous' }, projectId: h.pid, perms: expand(['content:read']), datasets: null, types: { read: null, write: null }, writeScopes: [], author: 'system' } as unknown as Access
  const ra = runAsOf(h.app, internal, {})
  assert.equal(ra.kind, 'system')
  const a = (await accessOfRunAs(h.app, ra, h.pid))!
  assert.deepEqual([...a.perms].sort(), [...expand(['content:read'])].sort())
  assert.ok(!a.perms.has('admin') && !a.perms.has('content:write'))
})

test('the documented crm-sync example: a form submission\'s onPublish schedules a push, limited to its permission', async () => {
  const r = await h.call('POST', `${P}/forms/production/lead`, { anonymous: true, body: { email: 'jane@example.com' } })
  assert.ok(r.status < 300, r.text)
  await h.app.plugins.idle()
  const rows = h.app.plugins.jobStore.list(h.pid, 'crm', { name: 'push' })
  assert.equal(rows.length, 1, 'scheduled from the anonymous intake')
  assert.equal(JSON.parse(rows[0].run_as).kind, 'intake')
  await tick(1)
  assert.equal(pushed.length, 1)
  assert.equal(pushed[0].email, 'jane@example.com', 'it reads the lead (its permission)')
  // A job without a declared permission, scheduled from the intake, gets no write rights.
  const s = await h.call('POST', `${P}/forms/production/lead`, { anonymous: true, body: { email: 'sneaky@example.com' } })
  assert.ok(s.status < 300, s.text)
  await h.app.plugins.idle()
  await tick(1)
  assert.ok(!docs().has('drafts.from-intake'))
  // An anonymous public route still cannot schedule (only hooks of a write can).
  const rowSneaky = h.app.plugins.jobStore.list(h.pid, 'crm', { name: 'sneaky' }).find((x) => JSON.parse(x.run_as).kind === 'intake')!
  assert.equal(JSON.parse(rowSneaky.run_as).scope.perms.length, 0)
})

test('a timed-out run gets an abort signal and keeps its claim until it settles: no overlapping retry', async () => {
  const r = await schedule({ name: 'long' })
  assert.equal(r.status, 200, r.text)
  const first = tick(1)
  await new Promise((res) => setTimeout(res, 1100)) // the first run timed out but is still sleeping
  await tick(5_000) // the retry would be due: it must not start while the first one runs
  await first
  assert.equal(maxRunning, 1)
  assert.deepEqual(signals, [true], 'the handler saw its signal aborted')
  const j = job(r.json.id)
  assert.equal(JSON.parse(j.last_error).code, 'plugin_job_timeout')
  assert.equal(j.lease_until, null, 'the claim is let go once it settled')
  await tick(60_000)
  assert.equal(maxRunning, 1)
})

test('one slow job does not hold up the others (the worker does not wait for the batch)', async () => {
  seen.length = 0
  await schedule({ name: 'slow' })
  await tick(1, { wait: false })
  await new Promise((res) => setTimeout(res, 20))
  assert.deepEqual(seen, ['slow:start'])
  await schedule({ name: 'quick', payload: 1 })
  await tick(1, { wait: false })
  await new Promise((res) => setTimeout(res, 50))
  assert.deepEqual(seen, ['slow:start', 'quick:1'], 'the quick job ran while the slow one was still running')
  slowGate!()
  await h.app.plugins.idle()
  assert.deepEqual(seen, ['slow:start', 'quick:1', 'slow:end'])
})

test('the run uses the row as it is after the claim (a payload changed in between)', async () => {
  seen.length = 0
  const r = await schedule({ name: 'quick', payload: 'old' })
  const q = h.app.plugins.jobStore.queue
  const claim = q.claim.bind(q)
  q.claim = (id: string, now: number) => {
    const ok = claim(id, now)
    if (ok && id === r.json.id) h.app.admin.db.prepare('UPDATE plugin_jobs SET payload = ? WHERE id = ?').run('"new"', id)
    return ok
  }
  try { await tick(1) } finally { q.claim = claim }
  assert.deepEqual(seen, ['quick:"new"'])
})

test('a key taken by another process between the lookup and the insert: that job is replaced, no error', async () => {
  const store = h.app.plugins.jobStore
  const a = await schedule({ name: 'quick', payload: 'a', opts: { key: 'race', delayMs: 60_000 } })
  const byKey = store.byKey.bind(store)
  let first = true
  store.byKey = (pid: string, plugin: string, key: string) => { if (first && key === 'race') { first = false; return undefined } return byKey(pid, plugin, key) }
  try {
    const b = await schedule({ name: 'quick', payload: 'b', opts: { key: 'race', delayMs: 60_000 } })
    assert.equal(b.status, 200, b.text)
    assert.equal(b.json.id, a.json.id)
    assert.equal(JSON.parse(job(a.json.id).payload), 'b')
  } finally { store.byKey = byKey }
})

test('archived projects and frozen datasets postpone jobs (no attempt counted)', async () => {
  const r = await schedule({ name: 'quick', payload: 'frozen' })
  assert.equal((await h.call('PATCH', `/v1/projects/${h.pid}/datasets/production`, { body: { frozen: true } })).status, 200)
  let out = await tick(1)
  assert.ok(out.postponed >= 1)
  assert.equal(Number(job(r.json.id).attempts), 0)
  assert.equal(job(r.json.id).status, 'pending')
  assert.equal((await h.call('PATCH', `/v1/projects/${h.pid}/datasets/production`, { body: { frozen: false } })).status, 200)
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/archive`)).status, 200)
  out = await tick(2 * 60_000)
  assert.ok(out.postponed >= 1)
  assert.equal(job(r.json.id).status, 'pending')
  assert.equal(Number(job(r.json.id).attempts), 0)
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/archive`, { body: { archived: false } })).status, 200)
  await tick(2 * 3600_000)
  assert.equal(job(r.json.id).status, 'done')
})

test('uninstalling a plugin cancels its pending jobs', async () => {
  const r = await h.call('POST', `/plugins/temp/${h.pid}/later?dataset=production`, { token: writeToken })
  assert.equal(r.status, 200, r.text)
  await quiet(() => h.app.plugins.unload('temp'))
  assert.equal(job(r.json.id).status, 'cancelled')
})
