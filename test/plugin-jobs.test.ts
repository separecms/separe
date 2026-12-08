// TES-534: ctx.jobs, durable background jobs for plugins. Schedule, retry with backoff, every N, cancel; namespaced per
// plugin and project; run as the principal that scheduled them, re-checked on every run (revoked token, lost
// permission); paused while the plugin is off; a lease so a crashed process's job is taken over; admin routes and MCP.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { definePlugin, PluginError } from '../sdk/schema.js'

const quiet = async <T>(fn: () => Promise<T> | T) => { const e = console.error; console.error = () => {}; try { return await fn() } finally { console.error = e } }

const seen: { name: string; payload: unknown; attempt: number; actor: string; dataset: string | null; recurring: boolean }[] = []
let flakyFailUntil = 3
let gate: { release: () => void; promise: Promise<void> } | null = null

const jobber = definePlugin({
  name: 'jobber', version: '1.0.0',
  jobs: {
    echo: ({ ctx, payload, attempt, job }: any) => { seen.push({ name: 'echo', payload, attempt, actor: `${ctx.actor.kind}:${ctx.actor.id}`, dataset: ctx.dataset?.name ?? null, recurring: job.recurring }) },
    flaky: { retries: 3, backoffMs: [1000, 2000], run: ({ attempt }: any) => { if (attempt < flakyFailUntil) throw new Error(`try ${attempt} failed`); seen.push({ name: 'flaky', payload: null, attempt, actor: '', dataset: null, recurring: false }) } },
    never: { retries: 5, run: () => { throw new PluginError(422, 'jobber_bad_input', 'This cannot work', { retry: false }) } },
    always: { retries: 1, backoffMs: [1000], run: () => { throw new Error('down') } },
    writer: { permission: 'content:write', run: async ({ ctx, payload }: any) => { await ctx.content.mutate([{ createOrReplace: { _id: `drafts.${payload.id}`, _type: 'note', title: 'from a job' } }]) } },
    tick: ({ job }: any) => { seen.push({ name: 'tick', payload: null, attempt: 0, actor: '', dataset: null, recurring: job.recurring }) },
    slow: async ({ payload }: any) => { seen.push({ name: 'slow', payload, attempt: 0, actor: '', dataset: null, recurring: false }); await gate?.promise },
  },
  routes(router: any, api: any) {
    router.post('/:pid/schedule', async (c: any) => {
      const ctx = api.context(c, { permission: 'content:read' })
      const b = await c.req.json()
      return c.json(b.every ? ctx.jobs.every(b.name, b.every, b.opts) : ctx.jobs.schedule(b.name, b.payload, b.opts))
    })
    router.post('/:pid/public', async (c: any) => {
      const ctx = api.context(c, { permission: null })
      return c.json(ctx.jobs.schedule('echo', {}))
    })
    router.post('/:pid/cancel', async (c: any) => c.json({ cancelled: api.context(c, { permission: 'content:read' }).jobs.cancel((await c.req.json()).id) }))
    router.get('/:pid/list', (c: any) => c.json({ jobs: api.context(c, { permission: 'content:read' }).jobs.list() }))
    router.get('/:pid/get/:id', (c: any) => c.json({ job: api.context(c, { permission: 'content:read' }).jobs.get(c.req.param('id')) }))
  },
} as any)
// Another plugin: it sees none of jobber's jobs.
const other = definePlugin({
  name: 'other', version: '1.0.0', jobs: { mine: () => {} },
  routes(router: any, api: any) {
    router.post('/:pid/poke', async (c: any) => {
      const ctx = api.context(c, { permission: 'content:read' })
      const { id } = await c.req.json()
      return c.json({ get: ctx.jobs.get(id), cancelled: ctx.jobs.cancel(id), list: ctx.jobs.list().length })
    })
    router.post('/:pid/schedule-foreign', (c: any) => c.json(api.context(c, { permission: 'content:read' }).jobs.schedule('echo')))
  },
} as any)

const h = await quiet(() => securityHarness({}, { plugins: [jobber, other, definePlugin({ name: 'badjobs', version: '1.0.0', jobs: { 'Bad Name': () => {} } } as any)] }))
test.after(async () => { await h.app.plugins.dispose(); h.cleanup() })
const P = `/plugins/jobber/${h.pid}`
await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [{ name: 'note', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } } })
const writeToken = await h.token(['content:read', 'content:write'])
const readToken = await h.token(['content:read'])
const tick = (ms = 0) => quiet(() => h.app.plugins.runDueJobs(Date.now() + ms))
const schedule = (token: string, body: object) => h.call('POST', `${P}/schedule?dataset=production`, { token, body })
const row = (id: string) => h.app.plugins.jobStore.get(id)!

test('a definition with an invalid job is refused at load, with a hint', () => {
  const err = h.app.plugins.loadErrors.find((e) => e.name === 'badjobs')
  assert.ok(err && /invalid jobs: job name "Bad Name"/.test(err.message), JSON.stringify(h.app.plugins.loadErrors))
})

test('schedule: runs once as the caller, in the dataset, with its payload; then done', async () => {
  seen.length = 0
  const r = await schedule(writeToken, { name: 'echo', payload: { n: 1 } })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.status, 'pending')
  assert.equal(r.json.runAs.kind, 'token')
  assert.equal(r.json.dataset, 'production')
  const out = await tick(1)
  assert.equal(out.ran, 1)
  assert.equal(seen.length, 1)
  assert.deepEqual(seen[0].payload, { n: 1 })
  assert.match(seen[0].actor, /^token:/)
  assert.equal(seen[0].dataset, 'production')
  assert.equal(row(r.json.id).status, 'done')
  assert.equal((await tick(10_000)).ran, 0, 'a finished job does not run again')
})

test('delayMs and at: nothing runs before the time', async () => {
  seen.length = 0
  const r = await schedule(writeToken, { name: 'echo', payload: 2, opts: { delayMs: 60_000 } })
  assert.equal((await tick(30_000)).ran, 0)
  assert.equal((await tick(61_000)).ran, 1)
  assert.equal(row(r.json.id).status, 'done')
  const bad = await schedule(writeToken, { name: 'echo', opts: { at: 'tomorrow' } })
  assert.equal(bad.status, 400)
  assert.ok(bad.json.error.hint)
  assert.equal((await schedule(writeToken, { name: 'echo', opts: { delayMs: 400 * 86_400_000 } })).status, 400, 'at most a year ahead')
})

test('retries with the handler\'s backoff (its last delay repeats), then succeeds', async () => {
  seen.length = 0
  flakyFailUntil = 3
  const r = await schedule(writeToken, { name: 'flaky' })
  await tick(1)
  let j = row(r.json.id)
  assert.equal(j.status, 'pending')
  assert.equal(j.attempts, 1)
  assert.match(JSON.parse(j.last_error).message, /try 1 failed/)
  assert.equal((await tick(500)).ran + (await tick(500)).failed, 0, 'not before the first backoff (1 s)')
  await tick(1_500) // attempt 2 fails; next after 2 s
  j = row(r.json.id)
  assert.equal(j.attempts, 2)
  assert.ok(Date.parse(j.next_attempt_at) - Date.now() > 3_000, 'the second delay (2 s) counts from the worker clock')
  await tick(10_000)
  j = row(r.json.id)
  assert.equal(j.status, 'done')
  assert.equal(seen.filter((s) => s.name === 'flaky')[0].attempt, 3)
})

test('gives up after its retries; retry: false gives up at once; the last error is kept', async () => {
  const a = await schedule(writeToken, { name: 'always' })
  await tick(1)
  assert.equal(row(a.json.id).status, 'pending')
  await tick(5_000)
  const ja = row(a.json.id)
  assert.equal(ja.status, 'failed')
  assert.equal(ja.attempts, 2)
  assert.deepEqual(JSON.parse(ja.last_error), { code: 'error', message: 'down' })
  const n = await schedule(writeToken, { name: 'never' })
  await tick(1)
  const jn = row(n.json.id)
  assert.equal(jn.status, 'failed')
  assert.equal(jn.attempts, 1)
  assert.equal(JSON.parse(jn.last_error).code, 'jobber_bad_input')
  // Failures that are not PluginErrors land in the plugin's health.
  assert.ok(h.app.plugins.plugins.get('jobber')!.health.errors.some((e) => e.where === 'job' && /down/.test(e.message)))
})

test('every: runs once per interval until cancelled; a key replaces the series', async () => {
  seen.length = 0
  const r = await schedule(writeToken, { name: 'tick', every: 60_000 })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.recurring, true)
  assert.equal(r.json.key, 'tick', 'the key defaults to the name')
  assert.equal((await tick(30_000)).ran, 0)
  assert.equal((await tick(61_000)).ran, 1)
  let j = row(r.json.id)
  assert.equal(j.status, 'pending')
  assert.equal(j.runs, 1)
  assert.ok(Date.parse(j.next_attempt_at) - Date.now() >= 120_000 - 1000, 'one interval after the run started')
  // Calling every() again with the same interval (a plugin may do it on every request) keeps the next run.
  const repeat = await schedule(writeToken, { name: 'tick', every: 60_000 })
  assert.equal(repeat.json.id, r.json.id)
  assert.equal(row(r.json.id).next_attempt_at, j.next_attempt_at, 'the series keeps its next run')
  assert.equal(row(r.json.id).updated_at, j.updated_at, 'nothing was rewritten')
  const again = await schedule(writeToken, { name: 'tick', every: 120_000 })
  assert.equal(again.json.id, r.json.id, 'the same series')
  assert.equal(again.json.intervalMs, 120_000)
  assert.equal((await schedule(writeToken, { name: 'tick', every: 1000 })).status, 400, 'at least a minute')
  const c = await h.call('POST', `${P}/cancel`, { token: writeToken, body: { id: 'tick' } })
  assert.equal(c.json.cancelled, true)
  assert.equal(row(r.json.id).status, 'cancelled')
  assert.equal((await tick(10 * 60_000)).ran, 0)
  j = row(r.json.id)
  assert.equal(j.runs, 1)
  assert.ok(seen.every((s) => s.recurring))
})

test('a key replaces a pending job instead of adding one', async () => {
  const a = await schedule(writeToken, { name: 'echo', payload: 'a', opts: { key: 'k1', delayMs: 60_000 } })
  const b = await schedule(writeToken, { name: 'echo', payload: 'b', opts: { key: 'k1', delayMs: 60_000 } })
  assert.equal(a.json.id, b.json.id)
  assert.equal(JSON.parse(row(a.json.id).payload), 'b')
  assert.equal((await h.call('POST', `${P}/cancel`, { token: writeToken, body: { id: 'k1' } })).json.cancelled, true)
})

test('a new schedule of a key while it runs is kept: the running outcome is dropped, the new one runs next', async () => {
  seen.length = 0
  let release!: () => void
  gate = { release: () => release(), promise: new Promise<void>((r) => { release = r }) }
  const a = await schedule(writeToken, { name: 'slow', payload: 1, opts: { key: 'slow' } })
  const running = tick(1)
  await new Promise((r) => setTimeout(r, 20))
  assert.equal((await h.call('GET', `${P}/get/slow`, { token: writeToken })).json.job.running, true)
  assert.equal((await tick(2)).ran, 0, 'a held job is not run twice')
  await schedule(writeToken, { name: 'slow', payload: 2, opts: { key: 'slow' } })
  gate.release()
  await running
  gate = null
  const j = row(a.json.id)
  assert.equal(j.status, 'pending', 'not marked done by the run that started before the new schedule')
  assert.equal(JSON.parse(j.payload), 2)
  assert.equal(j.lease_until, null, 'the claim is let go')
  await tick(5)
  assert.deepEqual(seen.map((s) => s.payload), [1, 2])
  assert.equal(row(a.json.id).status, 'done')
})

test('crash: a job whose worker died is taken over when its lease runs out', async () => {
  seen.length = 0
  const r = await schedule(writeToken, { name: 'echo', payload: 'crash' })
  const now = Date.now()
  assert.ok(h.app.plugins.jobStore.queue.claim(r.json.id, now), 'another process claims it and dies')
  assert.equal((await tick(1)).ran, 0, 'held')
  assert.equal((await tick(21 * 60_000)).ran, 1, 'taken over after the lease')
  assert.equal(row(r.json.id).status, 'done')
})

test('permissions: a job\'s permission is checked when scheduling and on every run; a revoked token ends the job', async () => {
  const denied = await schedule(readToken, { name: 'writer', payload: { id: 'n1' } })
  assert.equal(denied.status, 403)
  assert.equal(denied.json.error.code, 'forbidden')
  // A token that may write schedules it; it runs as that token and writes through the content pipeline.
  const ok = await schedule(writeToken, { name: 'writer', payload: { id: 'n1' } })
  assert.equal(ok.status, 200, ok.text)
  await tick(1)
  assert.equal(row(ok.json.id).status, 'done', row(ok.json.id).last_error)
  assert.ok(h.app.store.load(h.app.dataset(h.app.project(h.pid), 'production')).has('drafts.n1'))
  // Revoked before the run: the job fails for good instead of running with stale rights.
  const created = await h.call('POST', `/v1/projects/${h.pid}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'short', permissions: ['content:read', 'content:write'] } })
  const pending = await schedule(created.json.secret, { name: 'writer', payload: { id: 'n2' }, opts: { delayMs: 1000 } })
  assert.equal((await h.call('DELETE', `/v1/projects/${h.pid}/tokens/${created.json.token.id}`)).status, 200)
  await tick(2000)
  const j = row(pending.json.id)
  assert.equal(j.status, 'failed')
  assert.equal(JSON.parse(j.last_error).code, 'plugin_job_run_as_missing')
  assert.ok(!h.app.store.load(h.app.dataset(h.app.project(h.pid), 'production')).has('drafts.n2'))
})

test('permissions: a member demoted before the run: the job fails with forbidden', async () => {
  const ed = await h.member('editor@jobs.test', 'editor')
  const r = await h.call('POST', `${P}/schedule?dataset=production`, { cookie: ed.cookie, csrf: ed.csrf, body: { name: 'writer', payload: { id: 'n3' }, opts: { delayMs: 1000 } } })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.runAs.kind, 'user')
  assert.equal((await h.call('PATCH', `/v1/projects/${h.pid}/members/${ed.user.id}`, { body: { role: 'viewer' } })).status, 200)
  await tick(2000)
  const j = row(r.json.id)
  assert.equal(j.status, 'failed')
  assert.equal(JSON.parse(j.last_error).code, 'forbidden')
})

test('anonymous callers cannot schedule; unknown job names, foreign jobs and big payloads are refused', async () => {
  const anon = await h.call('POST', `${P}/public?dataset=production`, { anonymous: true })
  assert.equal(anon.status, 401, anon.text)
  assert.ok(anon.json.error.hint)
  const unknown = await schedule(writeToken, { name: 'nope' })
  assert.equal(unknown.status, 400)
  assert.equal(unknown.json.error.code, 'plugin_job_unknown')
  assert.match(unknown.json.error.hint, /echo/)
  // Job names are per plugin: "echo" is jobber's, not other's.
  const foreign = await h.call('POST', `/plugins/other/${h.pid}/schedule-foreign`, { token: writeToken })
  assert.equal(foreign.json.error.code, 'plugin_job_unknown')
  const big = await schedule(writeToken, { name: 'echo', payload: 'x'.repeat(70 * 1024) })
  assert.equal(big.status, 413)
  // Another plugin sees none of jobber's jobs, and cannot cancel them.
  const mine = await schedule(writeToken, { name: 'echo', opts: { delayMs: 60_000, key: 'mine' } })
  const poke = await h.call('POST', `/plugins/other/${h.pid}/poke`, { token: writeToken, body: { id: mine.json.id } })
  assert.deepEqual(poke.json, { get: null, cancelled: false, list: 0 })
  assert.equal(row(mine.json.id).status, 'pending')
  assert.equal((await h.call('POST', `/plugins/other/${h.pid}/poke`, { token: writeToken, body: { id: 'mine' } })).json.cancelled, false, 'nor by key')
  await h.call('POST', `${P}/cancel`, { token: writeToken, body: { id: 'mine' } })
})

test('a plugin turned off in the project: its jobs wait (no attempt counted) and run once it is on again', async () => {
  seen.length = 0
  const r = await schedule(writeToken, { name: 'echo', payload: 'paused' })
  assert.equal((await h.call('PATCH', `/v1/projects/${h.pid}/plugins`, { body: { plugins: { jobber: false } } })).status, 200)
  const out = await tick(1)
  assert.equal(out.postponed, 1)
  assert.equal(row(r.json.id).attempts, 0)
  assert.equal(seen.length, 0)
  assert.equal((await h.call('PATCH', `/v1/projects/${h.pid}/plugins`, { body: { plugins: { jobber: true } } })).status, 200)
  assert.equal((await tick(30 * 60_000)).ran, 0, 'looked at again an hour later')
  assert.equal((await tick(61 * 60_000)).ran, 1)
  assert.deepEqual(seen.map((s) => s.payload), ['paused'])
})

test('admins list and cancel a plugin\'s jobs over HTTP and MCP; others are denied', async () => {
  const r = await schedule(writeToken, { name: 'echo', opts: { delayMs: 60_000, key: 'admin-view' } })
  const list = await h.call('GET', `/v1/projects/${h.pid}/plugins/jobber/jobs?status=pending`)
  assert.equal(list.status, 200, list.text)
  assert.ok(list.json.jobs.some((j: any) => j.id === r.json.id && j.key === 'admin-view' && j.runAs.kind === 'token'))
  // 0.121 (CON-3): pages of 20 by default; page and pageSize, with total and pages.
  assert.deepEqual([list.json.page, list.json.pageSize, list.json.total >= 1, list.json.pages >= 1], [1, 20, true, true])
  const one = (await h.call('GET', `/v1/projects/${h.pid}/plugins/jobber/jobs?pageSize=1&page=1`)).json
  assert.equal(one.jobs.length, 1)
  assert.equal((await h.call('GET', `/v1/projects/${h.pid}/plugins/jobber/jobs?pageSize=500`)).status, 400)
  assert.equal((await h.call('GET', `/v1/projects/${h.pid}/plugins/jobber/jobs`, { token: writeToken })).status, 403)
  assert.equal((await h.call('DELETE', `/v1/projects/${h.pid}/plugins/jobber/jobs/${r.json.id}`, { token: writeToken })).status, 403)
  assert.equal((await h.call('GET', `/v1/projects/${h.pid}/plugins/jobber/jobs?status=sleeping`)).status, 400)
  assert.equal((await h.call('DELETE', `/v1/projects/${h.pid}/plugins/other/jobs/${r.json.id}`)).status, 404, 'another plugin\'s path')
  // MCP (TES-712): call_api on the same routes, with the same admin check.
  const admin = await h.token(['admin'])
  const rpc = (token: string, method: string, params?: unknown) => h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method, params } })
  const names = (await rpc(admin, 'tools/list')).json.result.tools.map((t: any) => t.name)
  assert.ok(names.includes('call_api'))
  const denied = await rpc(writeToken, 'tools/call', { name: 'call_api', arguments: { path: `/v1/projects/${h.pid}/plugins/jobber/jobs` } })
  assert.ok(denied.json.result.isError, denied.text)
  const listed = await rpc(admin, 'tools/call', { name: 'call_api', arguments: { path: `/v1/projects/${h.pid}/plugins/jobber/jobs`, query: { status: 'pending' } } })
  assert.match(listed.json.result.content[0].text, /admin-view/)
  const cancelled = await rpc(admin, 'tools/call', { name: 'call_api', arguments: { method: 'DELETE', path: `/v1/projects/${h.pid}/plugins/jobber/jobs/${r.json.id}`, confirm: true } })
  assert.ok(!cancelled.json.result.isError, cancelled.text)
  assert.equal(row(r.json.id).status, 'cancelled')
  const again = await h.call('DELETE', `/v1/projects/${h.pid}/plugins/jobber/jobs/${r.json.id}`)
  assert.equal(again.status, 409)
})

test('finished jobs are pruned after a week', async () => {
  const r = await schedule(writeToken, { name: 'echo' })
  await tick(1)
  assert.equal(row(r.json.id).status, 'done')
  await tick(8 * 86_400_000)
  assert.equal(h.app.plugins.jobStore.get(r.json.id), undefined)
})

test('TES-536: a job of a frozen dataset waits (no attempt counted) and runs after the unfreeze', async () => {
  assert.equal((await h.call('PATCH', `/v1/projects/${h.pid}/datasets/production`, { body: { frozen: true } })).status, 200)
  const r = await schedule(writeToken, { name: 'writer', payload: { id: 'frozen-1' } })
  await tick(1)
  let j = row(r.json.id)
  assert.equal(j.status, 'pending')
  assert.equal(Number(j.attempts), 0)
  assert.equal(j.last_error, null)
  assert.equal((await h.call('PATCH', `/v1/projects/${h.pid}/datasets/production`, { body: { frozen: false } })).status, 200)
  await tick(2 * 60_000)
  j = row(r.json.id)
  assert.equal(j.status, 'done', j.last_error)
})
