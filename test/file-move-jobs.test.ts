// TES-509: a file move that fails (files follow the visibility of their documents, src/media/follow.ts) is retried
// with a growing delay, never blocks the other moves of its dataset, survives a restart, and is visible: in
// `separe doctor`, Server admin › Health, GET /v1/instance/file-moves and the MCP tools, with a retry by hand.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { securityHarness } from './security-helpers.ts'
import { fileFollow } from '../src/media/follow.ts'
import { MAX_ATTEMPTS, RETRY_BACKOFF_MS, STALE_MS, fileMoveReport, fileMoveCheck, describeJob, type FileJobRow } from '../src/media/follow-jobs.ts'
import { runDoctor, cliProbe, DOCTOR_CHECKS } from '../src/setup/doctor.ts'
import { collectRefs } from '../src/content/service.ts'
import type { BlobStorage } from '../src/media/media.ts'
import type { Doc } from '../src/query/index.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const follow = fileFollow(h.app)
const F = '/v1/instance/file-moves'
type Job = { id: string; moved: string | null; copied: string | null; attempts: number; error: string | null; next_attempt_at: string | null; last_attempt_at: string | null; failed_at: string | null }
const jobs = () => h.app.admin.db.prepare('SELECT * FROM visibility_file_jobs ORDER BY created_at, id').all() as unknown as Job[]
const raw = () => h.app.store.load(h.app.admin.dataset(h.pid, 'production')!)
const img = (id: string) => ({ _type: 'image', asset: { _type: 'reference', _ref: id } })
const setVisibility = (id: string, visibility: unknown) => h.call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'separe.action.document.visibility', publishedId: id, visibility }] } })
const mutate = (mutations: unknown[]) => h.call('POST', `${P}/data/mutate/production`, { body: { mutations } })
let n = 0
const upload = async () => {
  n++
  const body = new Uint8Array(await sharp({ create: { width: 30 + n, height: 20, channels: 3, background: { r: (n * 53) % 255, g: 120, b: (n * 17) % 255 } } }).png().toBuffer())
  const r = await h.call('POST', `${P}/assets/images/production`, { raw: body })
  assert.equal(r.status < 300, true, r.text)
  return r.json.document as Doc
}
const fileOf = (id: string) => id.replace(/^(private-)?image-/, '').replace(/-(\d+x\d+)-(\w+)$/, '-$1.$2')
const publicUrl = (id: string) => `http://cms.test/images/${h.pid}/production/${fileOf(id)}`
const served = async (id: string) => (await h.http.request(publicUrl(id))).status
const refsOf = (id: string) => collectRefs(raw().get(id)).map((r) => r.id).filter((x) => /image-/.test(x))
/** A post with its own library image. */
const post = async (id: string) => {
  const pic = await upload()
  assert.equal((await mutate([{ create: { _id: id, _type: 'post', title: id, cover: img(pic._id) } }])).status, 200)
  return pic._id
}
/** Private storage that refuses to store (as a bucket without write permission would). */
const breakStorage = (message = 'AccessDenied: the key may not write to the bucket') => {
  const store = h.app.privateBlobs as BlobStorage, put = store.put
  store.put = () => { throw new Error(message) }
  return () => { store.put = put }
}
/** The clock of the retry schedule, moved by hand. */
let clock = Date.now()
follow.now = () => clock
const activity = async (action: string) => {
  const r = await h.call('GET', `/v1/instance/activity?limit=50&action=${action}`)
  assert.equal(r.status, 200, r.text)
  return r.json.events as { action: string; outcome: string; details: Record<string, unknown>; actor: { kind: string }; summary: string }[]
}
const doctor = async () => (await runDoctor({ app: h.app, offline: true, only: ['file_moves'] })).checks[0]

test('setup', async () => {
  const d = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [
    { name: 'post', type: 'document', perDocumentVisibility: true, fields: [{ name: 'title', type: 'string' }, { name: 'cover', type: 'image' }] },
  ] } } })
  assert.equal(d.status, 200, d.text)
  assert.ok((DOCTOR_CHECKS as readonly string[]).includes('file_moves'))
  const c = await doctor()
  assert.deepEqual([c.status, c.message], ['ok', 'No files are waiting to follow their document\'s visibility'])
})

test('a failed move is retried with a growing delay; doctor and Health say what waits and why', async () => {
  const pic = await post('fail1')
  const repair = breakStorage()
  const r = await setVisibility('fail1', 'private')
  assert.equal(r.status, 200, r.text) // the document is private at once; its file could not follow
  let [job] = jobs()
  assert.equal(jobs().length, 1)
  assert.deepEqual([job.attempts, job.failed_at, job.moved], [1, null, null])
  assert.match(String(job.error), /AccessDenied/)
  assert.equal(Date.parse(job.next_attempt_at!) - Date.parse(job.last_attempt_at!), RETRY_BACKOFF_MS[0])
  assert.deepEqual(refsOf('fail1'), [pic], 'no broken reference')
  assert.equal(await served(pic), 200, 'the library file is still public: this is what the check reports')

  // Health (the server checks itself) and the CLI's read-only look at the database say the same.
  const c = await doctor()
  assert.equal(c.status, 'fail', c.message)
  assert.match(c.message, /1 file move is waiting to follow their document's visibility in Security\/production/)
  assert.match(c.message, /became private can still be public/)
  assert.match(c.message, /Last error: AccessDenied/)
  assert.match(String(c.hint), /storage.*file-moves\/retry/s)
  const d = c.details as { total: number; retrying: number; stillPublic: number; jobs: { id: string; state: string; stillPublic: boolean; project: string; dataset: string }[] }
  assert.deepEqual([d.total, d.retrying, d.stillPublic], [1, 1, 1])
  assert.deepEqual([d.jobs[0].id, d.jobs[0].state, d.jobs[0].stillPublic, d.jobs[0].project, d.jobs[0].dataset], [job.id, 'retrying', true, 'Security', 'production'])
  const probe = cliProbe(h.app.config)!
  try { assert.equal(fileMoveCheck(fileMoveReport((sql, params) => probe.all(sql, params)), Date.now()).status, 'fail') } finally { probe.close() }

  // Before the delay is over nothing retries: not the sweep, not another write of the dataset.
  await follow.sweep()
  assert.equal((await mutate([{ create: { _id: 'other', _type: 'post', title: 'Other' } }])).status, 200)
  assert.equal(jobs()[0].attempts, 1)
  // When it is over the sweep tries again, and the delay grows.
  clock += RETRY_BACKOFF_MS[0] + 1000
  await follow.sweep()
  job = jobs()[0]
  assert.equal(job.attempts, 2)
  assert.equal(Date.parse(job.next_attempt_at!) - Date.parse(job.last_attempt_at!), RETRY_BACKOFF_MS[1])
  // The storage works again: the next try finishes the move.
  repair()
  clock += RETRY_BACKOFF_MS[1] + 1000
  await follow.sweep()
  assert.equal(jobs().length, 0)
  assert.deepEqual(refsOf('fail1'), [`private-${pic}`])
  assert.equal(await served(pic), 404, 'the public URL stops working')
  assert.equal((await doctor()).status, 'ok')
})

test('a failing move does not hold up the next one of its dataset', async () => {
  const stuck = await post('stuck1')
  const repair = breakStorage()
  assert.equal((await setVisibility('stuck1', 'private')).status, 200)
  repair()
  assert.equal(jobs().length, 1)
  const next = await post('next1')
  assert.equal((await setVisibility('next1', 'private')).status, 200)
  assert.deepEqual(refsOf('next1'), [`private-${next}`], 'the later move ran')
  assert.deepEqual(jobs().map((j) => j.attempts), [1], 'the failed one waits for its own time')
  assert.deepEqual(refsOf('stuck1'), [stuck])
  // A restart tries everything that waits, whatever its schedule (the row is the state).
  await follow.resume()
  assert.equal(jobs().length, 0)
  assert.deepEqual(refsOf('stuck1'), [`private-${stuck}`])
})

test('a storage call that hangs runs into its time limit and the next move goes on', async () => {
  const hung = await post('hang1')
  const store = h.app.privateBlobs as BlobStorage
  const calls: string[] = []
  // Remote storage (the async variants) that never answers for one file.
  store.existsAsync = async (key) => store.exists(key)
  store.putAsync = (key, body) => { calls.push(key); return key.includes(fileOf(hung)) ? new Promise<void>(() => {}) : Promise.resolve(store.put(key, body)) }
  follow.storageTimeoutMs = 50
  try {
    const t0 = Date.now()
    assert.equal((await setVisibility('hang1', 'private')).status, 200)
    assert.ok(Date.now() - t0 < 10_000, 'the write does not wait for the storage for ever')
    assert.equal(calls.length, 1)
    const [job] = jobs()
    assert.match(String(job.error), /The storage did not answer within \d+ s \(copying images\//)
    assert.equal(job.attempts, 1)
    assert.equal(await served(hung), 200)
    // The dataset's worker is free: the next move of the dataset is done.
    const ok = await post('hang2')
    assert.equal((await setVisibility('hang2', 'private')).status, 200)
    assert.deepEqual(refsOf('hang2'), [`private-${ok}`])
    assert.equal(jobs().length, 1)
  } finally { delete store.existsAsync; delete store.putAsync; follow.storageTimeoutMs = 60_000 }
  await follow.resume()
  assert.equal(jobs().length, 0)
  assert.deepEqual(refsOf('hang1'), [`private-${hung}`])
})

test('after the last automatic try the move is failed: recorded once, shown, and retried by hand or on a restart', async () => {
  const pic = await post('gone1')
  const repair = breakStorage('SignatureDoesNotMatch')
  assert.equal((await setVisibility('gone1', 'private')).status, 200)
  for (let i = 1; i < MAX_ATTEMPTS; i++) {
    assert.equal(jobs()[0].failed_at, null, `try ${i} is not the last`)
    clock += RETRY_BACKOFF_MS[i - 1] + 1000
    await follow.sweep()
  }
  let [job] = jobs()
  assert.equal(job.attempts, MAX_ATTEMPTS)
  assert.ok(job.failed_at)
  assert.equal(job.next_attempt_at, null)
  // Nothing retries it on its own any more.
  clock += 30 * 86_400_000
  await follow.sweep()
  assert.equal(jobs()[0].attempts, MAX_ATTEMPTS)
  let failed = await activity('visibility.files_failed')
  assert.equal(failed.length, 1)
  assert.deepEqual([failed[0].outcome, failed[0].actor.kind, failed[0].details.attempts, failed[0].details.stillPublic], ['failed', 'system', MAX_ATTEMPTS, true])
  assert.match(failed[0].summary, /could not follow.*SignatureDoesNotMatch/)
  const c = await doctor()
  assert.equal(c.status, 'fail')
  assert.match(c.message, /1 stopped retrying/)

  // The list (instance admins).
  const list = await h.call('GET', F)
  assert.equal(list.status, 200, list.text)
  assert.equal(list.headers.get('cache-control'), 'no-store')
  assert.deepEqual([list.json.status, list.json.summary.failed, list.json.summary.stillPublic, list.json.maxAttempts], ['fail', 1, 1, MAX_ATTEMPTS])
  assert.deepEqual([list.json.jobs[0].id, list.json.jobs[0].state, list.json.jobs[0].step, list.json.jobs[0].documents, list.json.jobs[0].error], [job.id, 'failed', 'copied', 1, 'SignatureDoesNotMatch'])
  assert.match(list.json.hint, /storage/)

  // A restart tries a failed move once more; a failure is not recorded a second time.
  await follow.resume()
  job = jobs()[0]
  assert.equal(job.attempts, MAX_ATTEMPTS + 1)
  assert.ok(job.failed_at)
  assert.equal((await activity('visibility.files_failed')).length, 1)

  // Retry by hand. A dry run lists and changes nothing.
  const dry = await h.call('POST', `${F}/retry`, { body: { dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.deepEqual([dry.json.dryRun, dry.json.retried, dry.json.wouldRetry.map((j: { id: string }) => j.id)], [true, 0, [job.id]])
  assert.equal(jobs()[0].attempts, MAX_ATTEMPTS + 1)
  assert.equal((await activity('visibility.files_retried')).length, 0)
  // Still broken: the retry says so, with the error and what to check; the schedule starts again.
  const again = await h.call('POST', `${F}/retry`, { body: { ids: [job.id] } })
  assert.equal(again.status, 200, again.text)
  assert.deepEqual([again.json.retried, again.json.done, again.json.remaining.length, again.json.remaining[0].state, again.json.remaining[0].error], [1, 0, 1, 'retrying', 'SignatureDoesNotMatch'])
  assert.match(again.json.hint, /storage/)
  assert.deepEqual([jobs()[0].attempts, jobs()[0].failed_at], [1, null])
  // Fixed: the retry finishes it.
  repair()
  const done = await h.call('POST', `${F}/retry`, { body: {} })
  assert.equal(done.status, 200, done.text)
  assert.deepEqual([done.json.retried, done.json.done, done.json.remaining, done.json.hint], [1, 1, [], undefined])
  assert.equal(jobs().length, 0)
  assert.deepEqual(refsOf('gone1'), [`private-${pic}`])
  assert.equal(await served(pic), 404)
  const retried = await activity('visibility.files_retried')
  assert.deepEqual(retried.map((e) => [e.outcome, e.details.retried, e.details.done, e.actor.kind]), [['success', 1, 1, 'user'], ['failed', 1, 0, 'user']])
  // Nothing waits: a retry is a no-op and is not recorded.
  const none = await h.call('POST', `${F}/retry`, { body: {} })
  assert.deepEqual([none.status, none.json.retried], [200, 0])
  assert.equal((await activity('visibility.files_retried')).length, 2)
  // An id that is not waiting, and bad input.
  const missing = await h.call('POST', `${F}/retry`, { body: { ids: ['vfj_nope'] } })
  assert.deepEqual([missing.status, missing.json.error.code], [404, 'file_move_not_found'])
  assert.ok(missing.json.error.hint)
  assert.equal((await h.call('POST', `${F}/retry`, { body: { ids: 'vfj_nope' } })).status, 400)
  assert.equal((await h.call('POST', `${F}/retry`, { body: { dryRun: 'yes' } })).status, 400)
})

test('who may see and retry: instance admins; ops tokens read; nobody else', async () => {
  const editor = await h.member('editor@moves.test', 'admin')
  const projectToken = await h.token(['content:read', 'content:write', 'admin'])
  const instance = async (scope: string) => { const r = await h.call('POST', '/v1/instance/tokens', { body: { currentPassword: 'owner-password-1', label: scope, scope, expiresInDays: 1 } }); assert.equal(r.status, 201, r.text); return r.json.secret as string }
  const ops = await instance('ops'), read = await instance('read')
  for (const [who, auth, status] of [['anonymous', { anonymous: true }, 401], ['a project administrator', { cookie: editor.cookie, csrf: editor.csrf }, 403], ['a project token', { token: projectToken }, 403], ['a read instance token', { token: read }, 403]] as const) {
    const g = await h.call('GET', F, auth)
    assert.equal(g.status, status, `GET as ${who}: ${g.text}`)
    assert.doesNotMatch(g.text, /"jobs"/)
    const p = await h.call('POST', `${F}/retry`, { ...auth, body: { dryRun: true } })
    assert.ok([401, 403].includes(p.status), `POST as ${who}: ${p.status} ${p.text}`)
  }
  // An ops token reads the list (operations are read-only for it) and cannot retry.
  assert.equal((await h.call('GET', F, { token: ops })).status, 200)
  const denied = await h.call('POST', `${F}/retry`, { token: ops, body: {} })
  assert.equal(denied.status, 403, denied.text)
  assert.equal(denied.json.error.code, 'forbidden')

  // MCP.
  const pat = await h.call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'ops agent' } })
  assert.equal(pat.status, 201, pat.text)
  const rpc = async (token: string, method: string, params?: unknown) => (await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method, params } })).json
  const tools = async (token: string) => ((await rpc(token, 'tools/list')).result?.tools ?? []) as { name: string; annotations: Record<string, boolean> }[]
  const callTool = async (token: string, name: string, args: Record<string, unknown> = {}) => { const r = await rpc(token, 'tools/call', { name, arguments: args }); return { error: !!r.error || !!r.result?.isError, data: (() => { try { return JSON.parse(r.result?.content?.[0]?.text) } catch { return r } })() } }
  const mine = await tools(pat.json.secret)
  // 0.121 (FAM-7): the waiting moves are a part of get_instance_status; TES-712: the retry is call_api.
  assert.ok(!mine.some((t) => t.name === 'list_file_moves' || t.name === 'retry_file_moves'))
  const retry = (token: string, body: Record<string, unknown>, dryRun = false) => callTool(token, 'call_api', { method: 'POST', path: '/v1/instance/file-moves/retry', body, ...(dryRun ? { dryRun: true } : {}) })
  const moves = async (token: string) => { const r = await callTool(token, 'get_instance_status', { part: 'file_moves' }); return { error: r.error, data: r.data.file_moves ?? r.data } }

  const pic = await post('mcp1')
  const repair = breakStorage()
  assert.equal((await setVisibility('mcp1', 'private')).status, 200)
  const listed = await moves(pat.json.secret)
  assert.equal(listed.error, false, JSON.stringify(listed.data))
  assert.deepEqual([listed.data.status, listed.data.jobs.length, listed.data.jobs[0].stillPublic], ['fail', 1, true])
  const dry = await retry(pat.json.secret, {}, true)
  assert.deepEqual([dry.error, dry.data.dryRun, dry.data.wouldRetry.length], [false, true, 1])
  assert.equal(jobs()[0].attempts, 1)
  repair()
  const done = await retry(pat.json.secret, { ids: [listed.data.jobs[0].id] })
  assert.deepEqual([done.error, done.data.done, done.data.remaining], [false, 1, []])
  assert.deepEqual(refsOf('mcp1'), [`private-${pic}`])

  const opsTools = (await tools(ops)).map((t) => t.name)
  assert.ok(opsTools.includes('get_instance_status'))
  assert.equal((await moves(ops)).error, false, 'an ops instance token reads the waiting moves')
  assert.equal((await retry(ops, {})).error, true, 'an ops instance token cannot retry')
  for (const token of [projectToken, read]) {
    const names = (await tools(token)).map((t) => t.name)
    assert.ok(!names.includes('get_instance_status'))
    assert.equal((await moves(token)).error, true)
    assert.equal((await retry(token, {})).error, true, 'TES-712: call_api refuses the instance route')
  }
})

test('the check: in progress is fine, old or failing warns, a file left public fails', () => {
  const now = Date.parse('2026-11-18T12:00:00Z')
  const row = (o: Partial<FileJobRow>): FileJobRow => ({ id: 'vfj_1', dataset_id: 'd1', project_id: 'p1', author: 'u', changes: '[{"id":"a","to":"public"}]', copied: null, moved: null, attempts: 0, error: null, created_at: new Date(now - 5000).toISOString(), ...o })
  const check = (...rows: FileJobRow[]) => {
    const jobs = rows.map((r) => describeJob(r, { project: 'Site', dataset: 'production' }))
    const count = (s: string) => jobs.filter((j) => j.state === s).length
    return fileMoveCheck({ jobs, summary: { total: jobs.length, waiting: count('waiting'), retrying: count('retrying'), failed: count('failed'), stillPublic: jobs.filter((j) => j.stillPublic).length, oldest: jobs[0]?.createdAt ?? null } }, now)
  }
  assert.deepEqual([check(row({})).status, check(row({})).message, check(row({})).hint], ['ok', '1 file move in progress', undefined])
  // A move to private that just started is not a finding yet.
  assert.equal(check(row({ changes: '[{"id":"a","to":"private"}]' })).status, 'ok')
  // To public and failing, or old: a warning (the website misses a file; nothing is exposed).
  const warn = check(row({ attempts: 2, error: 'boom', last_attempt_at: new Date(now).toISOString() }))
  assert.equal(warn.status, 'warn')
  assert.match(warn.message, /^1 file move is waiting to follow their document's visibility in Site\/production \(oldest 5 s ago\)\. Last error: boom$/)
  assert.ok(warn.hint)
  assert.equal(check(row({ created_at: new Date(now - STALE_MS - 1000).toISOString() })).status, 'warn')
  // To private: what the job copied decides; before that, the change itself.
  const toPrivate = '[{"id":"a","to":"private"}]'
  assert.equal(check(row({ attempts: 1, changes: toPrivate })).status, 'fail')
  assert.equal(check(row({ attempts: 1, changes: toPrivate, copied: '[{"to":"public","from":"private-image-x"}]' })).status, 'warn', 'only files on their way to the library')
  assert.equal(check(row({ attempts: 1, moved: '[{"to":"private","from":"image-x"}]' })).status, 'fail', 'the old public file is not deleted yet')
  assert.deepEqual(describeJob(row({ attempts: 3, failed_at: 'x', moved: '[]' }), { project: null, dataset: null }).state, 'failed')
  assert.equal(describeJob(row({ moved: '[]' }), { project: null, dataset: null }).step, 'swapped')
})

test('start() finishes what waits and returns the stop function', async () => {
  const pic = await post('start1')
  const repair = breakStorage()
  assert.equal((await setVisibility('start1', 'private')).status, 200)
  repair()
  assert.equal(jobs().length, 1)
  const stop = follow.start(3_600_000)
  try {
    for (let i = 0; i < 200 && jobs().length; i++) await new Promise((r) => setTimeout(r, 10))
    assert.equal(jobs().length, 0)
    assert.deepEqual(refsOf('start1'), [`private-${pic}`])
  } finally { stop() }
})
