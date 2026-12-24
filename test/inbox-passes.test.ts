// One pass over the open Inbox streams computes a person's Inbox once for the sessions that reach the same, and lets
// other requests run between two people. A session of single sign-on reaches one organization and "See as" shows
// another person's rights: what was computed for one session is never sent to one with another reach.
import './all-modules.ts'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { ssoHarness } from './sso-helpers.ts'
import { readSse } from './sse-helpers.ts'
import { INBOX_LIVE, inboxLive } from '../src/inbox/live.ts'
import { inboxPulse, type InboxPulse } from '../src/inbox/service.ts'
import { STEP_TASKS } from '../src/automations/step-tasks.ts'
import { stmt } from '../src/store/sqlite/db.ts'

const h = await ssoHarness()
after(() => h.cleanup())
const { app, idp } = h
const A = h.organization('Acme'), pa = h.project(A.id, 'Acme site')
const conn = h.connect(A.id)
const ben = h.account('ben@acme.test', { in: { [A.id]: 'member' } })
app.admin.setMember(pa, ben.id, 'editor')
app.sso.link({ connectionId: conn.id, issuer: idp.issuer, subject: 'ben', userId: ben.id, email: ben.email })
h.account('root@acme.test', { instanceAdmin: true })
type Browser = ReturnType<typeof h.browser>
const open = async (b: Browser) => {
  const r = await h.http.request(`http://cms.test/v1/projects/${pa}/inbox/events`, { headers: { cookie: [...b.jar].map(([k, v]) => `${k}=${v}`).join('; ') } }) as Response
  assert.equal(r.status, 200)
  return r
}
const hub = inboxLive(app)

test('two plain sessions share one computation; single sign-on and See as have their own', async () => {
  const [one, two] = [await h.signIn(ben.email), await h.signIn(ben.email)]
  const sso = await h.sso(conn.id, { sub: 'ben', email: ben.email })
  assert.equal(sso.signedIn, true)
  const admin = await h.signIn('root@acme.test')
  const seeAs = await admin.req('POST', '/v1/see-as', { userId: ben.id })
  assert.equal(seeAs.status, 201, seeAs.text)
  const streams: Response[] = []
  for (const b of [one, two, sso.browser, admin]) streams.push(await open(b))
  const subs = hub.subscribers().filter((s) => s.projectId === pa)
  assert.deepEqual(subs.map((s) => s.userId), Array(4).fill(ben.id), 'all four are this person\'s Inbox')
  const shared = new Map<string, InboxPulse>()
  const sizes = subs.map((s) => { s.refresh(shared); return shared.size })
  assert.deepEqual(sizes, [1, 1, 2, 3])
  // Whatever stands in the pass for one session is never sent to a session with another reach.
  const key = [...shared.keys()][0]
  const wrong = new Map<string, InboxPulse>([[key, { counts: { ...shared.get(key)!.counts, needs: 4242 }, sig: 'another' }]])
  const read = streams.map((s) => readSse(s, (e) => e.some((x) => x.event === 'inbox'), 600))
  for (const s of subs) s.refresh(wrong)
  const needs = (await Promise.all(read)).map((e) => e.find((x) => x.event === 'inbox')?.data.counts.needs ?? null)
  assert.deepEqual(needs, [4242, 4242, null, null])
})

test('a pass answers person by person, with a turn for other requests between two, and never runs twice at once', async () => {
  const log: string[] = []
  const maps = new Map<string, Set<unknown>>()
  const stop: (() => void)[] = []
  const add = (userId: string, name: string, more?: () => void) => stop.push(hub.subscribe({
    projectId: pa, userId, close() {}, beat() {},
    refresh(shared: unknown) { log.push(name); const m = maps.get(userId) ?? new Set(); m.add(shared); maps.set(userId, m); more?.() },
  } as never))
  let again: Promise<void> | null = null
  add('u1', 'u1 a', () => { setImmediate(() => log.push('other work')); if (!again) { hub.changed(pa, ['u3']); again = hub.flush(pa) } })
  add('u2', 'u2 a'); add('u1', 'u1 b'); add('u3', 'u3 a', () => { if (log.length > 6) throw new Error('a stream that ended') }); add('u3', 'u3 b')
  hub.changed(pa)
  const done = hub.flush()
  assert.deepEqual(log, ['u1 a', 'u1 b'], 'the first person at once, both streams together')
  await done; await again
  assert.deepEqual(log.filter((x) => x !== 'other work'), ['u1 a', 'u1 b', 'u2 a', 'u3 a', 'u3 b', 'u3 a', 'u3 b'], 'the change during the pass comes after it, for its person alone; one failure stops nobody')
  assert.ok(log.indexOf('other work') < log.indexOf('u2 a'), log.join(', '))
  assert.equal(maps.get('u1')!.size, 1)
  assert.equal(new Set([...maps.values()].flatMap((s) => [...s])).size, 4, 'no two people and no two passes share')
  // A stream that closes while the pass waits is left out.
  log.length = 0
  hub.changed(pa, ['u1', 'u2'])
  const pass = hub.flush()
  stop[1]()
  await pass
  assert.deepEqual(log.filter((x) => x !== 'other work'), ['u1 a', 'u1 b'])
  for (const s of stop) s()
})

test('the heartbeat still finds what no listener heard', async () => {
  const b = await h.signIn(ben.email)
  const res = await open(b)
  const events = readSse(res, (e) => e.some((x) => x.event === 'inbox'), INBOX_LIVE.debounceMs + 3000)
  const access = app.identity.userAccess(pa, app.admin.userById(ben.id)!)!
  const before = inboxPulse(app, access).counts
  // Written past every listener, as another server process does.
  const now = new Date().toISOString()
  stmt(app.admin.db, "INSERT INTO automation_runs (id, project_id, automation_id, version, dataset, status, trigger_type, trigger_summary, started_at, updated_at) VALUES ('run_hb', ?, 'aut_x', 1, 'production', 'waiting', 'manual', '', ?, ?)").run(pa, now, now)
  stmt(app.admin.db, "INSERT INTO automation_tasks (id, project_id, automation_id, run_id, step_id, title, assignees, status, created_at, updated_at) VALUES ('tsk_hb', ?, 'aut_x', 'run_hb', 's', 'Approve', ?, 'open', ?, ?)").run(pa, JSON.stringify({ users: [ben.id] }), now, now)
  hub.heartbeat()
  const got = (await events).find((e) => e.event === 'inbox')
  assert.equal(got?.data.counts.needs, before.needs + 1)
})

test('the approval steps of a list read their runs in one query', () => {
  const now = new Date().toISOString()
  for (let i = 0; i < 40; i++) {
    stmt(app.admin.db, "INSERT INTO automation_runs (id, project_id, automation_id, version, dataset, status, trigger_type, trigger_summary, started_at, updated_at) VALUES (?, ?, 'aut_x', 1, ?, 'waiting', 'manual', '', ?, ?)").run(`run_${i}`, pa, i % 2 ? 'production' : 'gone', now, now)
    stmt(app.admin.db, "INSERT INTO automation_tasks (id, project_id, automation_id, run_id, step_id, title, assignees, document_id, status, created_at, updated_at) VALUES (?, ?, 'aut_x', ?, 's', 'Approve', ?, 'doc', 'open', ?, ?)").run(`tsk_${i}`, pa, `run_${i}`, JSON.stringify({ users: [ben.id] }), now, now)
  }
  const access = app.identity.userAccess(pa, app.admin.userById(ben.id)!)!
  const S = Object.getPrototypeOf(stmt(app.admin.db, 'SELECT 1'))
  const counts: string[] = []
  const saved = { all: S.all, get: S.get }
  for (const m of ['all', 'get'] as const) S[m] = function (this: any, ...a: unknown[]) { if (/FROM automation_runs/.test(this.sourceSQL ?? '')) counts.push(this.sourceSQL); return saved[m].apply(this, a) }
  let tasks
  try { tasks = STEP_TASKS.list(app, access, { status: 'open' }) } finally { Object.assign(S, saved) }
  assert.equal(tasks.length, 41)
  assert.ok(tasks.every((t: any) => !t.document || t.document.dataset === 'production'), 'a dataset that is gone falls back to the default')
  if (saved.all && 'sourceSQL' in stmt(app.admin.db, 'SELECT 1')) assert.equal(counts.length, 1, counts.join('\n'))
})
