// TES-608: a project (or organization) that turns the automations module off never holds up other projects. Its waiting
// runs stay and continue when the module is on again; its schedules and date.relative timers that come due while it
// is off are skipped (no run, no burst afterwards). The same for the instance switch. TES-612: cron schedules across
// daylight saving changes. Runs on SQLite, and on Postgres with SEPARE_TEST_DB=postgres.
process.env.SEPARE_SECRET_KEY ??= 'automation-test-secret-key-0123456789'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { automations } from '../src/automations/service.ts'
import { nextScheduleFire } from '../src/automations/time.ts'
import { runActions } from '../src/releases/actions.ts'
import { stmt } from '../src/store/sqlite/db.ts'
import { setInstanceModules } from '../src/modules.ts'
import { setOrganizationSwitches } from '../src/lib/switches.ts'
import type { AutomationDefinition } from '../src/automations/definition/types.ts'
import type { Project, User } from '../src/store/types.ts'
import './all-modules.ts'

const dir = mkdtempSync(join(tmpdir(), 'separe-automations-off-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
const svc = automations(app)
const engine = svc.engine
const realNow = engine.now
after(() => { try { engine.stop() } catch { /* closed */ } rmSync(dir, { recursive: true, force: true }) })

let owner: User
let A: Project, B: Project
const ctx = (p: Project) => ({ project: p, access: app.identity.userAccess(p.id, owner)! })
let n = 0
function install(p: Project, def: Partial<AutomationDefinition> & Pick<AutomationDefinition, 'trigger' | 'steps'>) {
  const full = { id: `off-${++n}`, title: 'Off', ...def } as AutomationDefinition
  svc.save(ctx(p), full)
  return svc.enable(ctx(p), full.id) as ReturnType<typeof svc.enable> & { nextFireAt?: string | null; lastFireAt?: string | null }
}
const setProjectModule = (p: Project, on: boolean | null) => app.admin.updateProject(p.id, { settings: { modules: on === null ? {} : { automations: on } } as never })
const runsOf = (p: Project, id: string) => svc.runs(ctx(p), { automationId: id, limit: 200 }).runs
const pass = async (times = 1) => { for (let i = 0; i < times; i++) { engine.tick(); await engine.idle() } }
const at = (t: number) => { engine.now = () => t }

test('setup: two projects with events', () => {
  owner = app.admin.createUser({ email: 'owner@off.test', name: 'Owner', status: 'active' })
  A = app.admin.createProject({ name: 'Switched off', ownerId: owner.id })
  B = app.admin.createProject({ name: 'Still on', ownerId: owner.id })
  for (const p of [A, B]) app.schemas.save(p.id, { types: [{ name: 'event', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'eventDate', type: 'datetime' }] }] } as never, { via: 'code', author: owner.id })
})

test('runs: waiting runs of a switched-off project never hold up another project; they continue when it is on again', async () => {
  const t0 = Date.now()
  at(t0)
  try {
    const a = install(A, { trigger: { type: 'manual' }, steps: [{ id: 'wait', type: 'delay', with: { duration: 'PT1H' } }] })
    const b = install(B, { trigger: { type: 'manual' }, steps: [{ id: 'wait', type: 'delay', with: { duration: 'PT1H' } }] })
    const waiting: string[] = []
    for (let i = 0; i < 12; i++) { const r = await svc.run(ctx(A), a.id, {}); assert.equal(r.status, 'waiting'); waiting.push(r.id) }
    const rb = await svc.run(ctx(B), b.id, {})
    assert.equal(rb.status, 'waiting')
    setProjectModule(A, false)
    at(t0 + 2 * 3600_000)
    await pass(3)
    assert.equal(svc.store.run(rb.id)!.status, 'succeeded', 'project B is not held up by the runs of project A')
    for (const id of waiting) assert.equal(svc.store.run(id)!.status, 'waiting', 'nothing runs while the module is off')
    await engine.drain() // returns: the switched-off runs do not count as due
    setProjectModule(A, null)
    await engine.drain()
    for (const id of waiting) assert.equal(svc.store.run(id)!.status, 'succeeded', 'the waiting runs continue when the module is on')
    svc.disable(ctx(A), a.id); svc.disable(ctx(B), b.id)
  } finally { engine.now = realNow }
})

test('runs: an organization that turns the module off does not hold up other projects either', async () => {
  const org = app.identity.orgs.create({ name: 'Off Org', slug: 'off-org' })
  const C = app.admin.createProject({ name: 'In the org', ownerId: owner.id, organizationId: org.id })
  const t0 = Date.now()
  at(t0)
  try {
    const c = install(C, { trigger: { type: 'manual' }, steps: [{ id: 'wait', type: 'delay', with: { duration: 'PT1H' } }] })
    const b = install(B, { trigger: { type: 'manual' }, steps: [{ id: 'wait', type: 'delay', with: { duration: 'PT1H' } }] })
    const waiting: string[] = []
    for (let i = 0; i < 12; i++) waiting.push((await svc.run(ctx(C), c.id, {})).id)
    const rb = await svc.run(ctx(B), b.id, {})
    setOrganizationSwitches(app, org.id, 'modules', { automations: false })
    at(t0 + 2 * 3600_000)
    await pass(3)
    assert.equal(svc.store.run(rb.id)!.status, 'succeeded')
    for (const id of waiting) assert.equal(svc.store.run(id)!.status, 'waiting')
    setOrganizationSwitches(app, org.id, 'modules', { automations: null })
    await engine.drain()
    for (const id of waiting) assert.equal(svc.store.run(id)!.status, 'succeeded')
    svc.disable(ctx(C), c.id); svc.disable(ctx(B), b.id)
  } finally { engine.now = realNow }
})

test('runs: 2000 switched-off projects with due runs cost two queries per pass, and a project that is on still runs', async () => {
  const org = app.identity.orgs.create({ name: 'Big Off Org', slug: 'big-off-org' })
  const t0 = Date.now()
  at(t0)
  const old = new Date(t0 - 3600_000).toISOString() // due before the run of project B
  // Bare project rows in one transaction (fast on both engines): every other one off by the organization, the rest by
  // their own project switch, so both stored levels are read from the query rows.
  svc.store.transaction(() => {
    for (let i = 0; i < 2000; i++) {
      const id = `offbulk${i}`
      stmt(app.admin.db, 'INSERT INTO projects (id, name, settings, created_at, updated_at, organization_id) VALUES (?,?,?,?,?,?)')
        .run(id, `Off ${i}`, i % 2 ? JSON.stringify({ modules: { automations: false } }) : '{}', old, old, i % 2 ? B.organizationId : org.id)
      svc.store.insertRun({ id: `run_off_${i}`, projectId: id, automationId: 'gone', version: 1, dataset: 'production', status: 'waiting', dryRun: false, triggerType: 'manual',
        triggerSummary: 'off', documentId: null, scope: null, state: null, error: null, waiting: null, depth: 0, perform: [], dueAt: old, dedupeKey: null, startedBy: null, startedAt: old })
    }
  })
  try {
    setOrganizationSwitches(app, org.id, 'modules', { automations: false })
    const b = install(B, { trigger: { type: 'manual' }, steps: [{ id: 'wait', type: 'delay', with: { duration: 'PT1H' } }] })
    const rb = await svc.run(ctx(B), b.id, {})
    at(t0 + 2 * 3600_000)
    const store = svc.store
    const calls = { dueRuns: 0, dueRunProjects: 0 }
    const dueRuns = store.dueRuns.bind(store), dueRunProjects = store.dueRunProjects.bind(store)
    store.dueRuns = (...a: Parameters<typeof dueRuns>) => { calls.dueRuns++; assert.ok((a[3]?.length ?? 0) <= 8, 'a short project list'); return dueRuns(...a) }
    store.dueRunProjects = (...a: Parameters<typeof dueRunProjects>) => { calls.dueRunProjects++; return dueRunProjects(...a) }
    try {
      const started = performance.now()
      engine.tick()
      const ms = performance.now() - started
      await engine.idle()
      assert.deepEqual(calls, { dueRuns: 1, dueRunProjects: 1 }, 'two queries, whatever the number of switched-off projects')
      assert.ok(ms < 2000, `one pass took ${Math.round(ms)} ms`)
    } finally { store.dueRuns = dueRuns; store.dueRunProjects = dueRunProjects }
    assert.equal(svc.store.run(rb.id)!.status, 'succeeded')
    assert.equal(svc.store.run('run_off_0')!.status, 'waiting')
    assert.equal(svc.store.run('run_off_1')!.status, 'waiting')
    svc.disable(ctx(B), b.id)
  } finally {
    svc.store.transaction(() => {
      stmt(app.admin.db, "DELETE FROM automation_runs WHERE id LIKE 'run_off_%'").run()
      stmt(app.admin.db, "DELETE FROM projects WHERE id LIKE 'offbulk%'").run()
    })
    engine.now = realNow
  }
})

test('schedules: due schedules of a switched-off project are skipped and move on; others still fire; no burst when it is on again', async () => {
  const t0 = Math.floor(Date.now() / 3600_000) * 3600_000 + 60 * 60_000 // the next full hour
  at(t0 - 30_000)
  try {
    const many = Array.from({ length: 55 }, () => install(A, { trigger: { type: 'schedule', everyMinutes: 1 }, steps: [{ id: 's', type: 'set', with: { at: { expr: '$trigger.at' } } }] }))
    const b = install(B, { trigger: { type: 'schedule', everyMinutes: 1 }, steps: [{ id: 's', type: 'set', with: { at: { expr: '$trigger.at' } } }] })
    for (const x of [...many, b]) assert.equal(x.nextFireAt, new Date(t0).toISOString())
    setProjectModule(A, false)
    at(t0 + 5 * 60_000 + 1000) // five slots passed
    await pass(2) // at most 50 schedules per pass
    assert.equal(runsOf(B, b.id).length, 1, 'the other project\'s schedule fires once')
    for (const x of many) {
      assert.equal(runsOf(A, x.id).length, 0, 'no run while the module is off')
      const row = svc.store.automation(A.id, x.id)!
      assert.equal(row.nextFireAt, new Date(t0 + 6 * 60_000).toISOString(), 'skipped: moved on to the next time')
      assert.equal(row.lastFireAt, null, 'lastFireAt stays the last tick that ran')
    }
    setProjectModule(A, null)
    await pass(2)
    assert.equal(many.reduce((s, x) => s + runsOf(A, x.id).length, 0), 0, 'no burst of missed ticks')
    at(t0 + 6 * 60_000 + 1000)
    await pass(2)
    for (const x of many) assert.equal(runsOf(A, x.id).length, 1, 'the next tick runs')
    for (const x of [...many, b]) svc.disable(ctx(x.id === b.id ? B : A), x.id)
  } finally { engine.now = realNow }
})

test('schedules: the instance switch skips them too, without a burst when it is on again', async () => {
  const t0 = Math.floor(Date.now() / 3600_000) * 3600_000 + 3 * 3600_000
  at(t0 - 30_000)
  try {
    const b = install(B, { trigger: { type: 'schedule', everyMinutes: 1 }, steps: [{ id: 's', type: 'set', with: { x: 1 } }] })
    setInstanceModules(app, { automations: false })
    at(t0 + 3 * 60_000 + 1000)
    await pass()
    assert.equal(runsOf(B, b.id).length, 0)
    assert.equal(svc.store.automation(B.id, b.id)!.nextFireAt, new Date(t0 + 4 * 60_000).toISOString())
    setInstanceModules(app, { automations: null })
    await pass()
    assert.equal(runsOf(B, b.id).length, 0, 'no catch-up run')
    at(t0 + 4 * 60_000 + 1000)
    await pass()
    assert.equal(runsOf(B, b.id).length, 1)
    svc.disable(ctx(B), b.id)
  } finally { setInstanceModules(app, { automations: null }); engine.now = realNow }
})

test('date.relative: a timer that falls due while the module is off is skipped, also after it is on again; other projects fire', async () => {
  const base = Date.now()
  at(base)
  try {
    const def = { trigger: { type: 'date.relative', types: ['event'], field: 'eventDate', offset: '-P1D' }, steps: [{ id: 's', type: 'set', with: { id: { expr: '$trigger.documentId' } } }] } as const
    const a = install(A, def as never)
    const b = install(B, def as never)
    for (const p of [A, B]) {
      const access = ctx(p).access
      runActions(app, { project: p, ds: app.dataset(p), access }, [
        { actionType: 'sanity.action.document.create', publishedId: 'ev', attributes: { _type: 'event', title: 'Soon', eventDate: new Date(base + 2 * 864e5).toISOString() } },
        { actionType: 'sanity.action.document.publish', publishedId: 'ev' }])
    }
    const timer = () => svc.store.matchState(A.id, a.id, app.dataset(A).id, 'ev')
    assert.ok(timer()?.fireAt && !timer()?.firedAt, 'the timer is set')
    setProjectModule(A, false)
    at(base + 1.5 * 864e5)
    await pass()
    assert.equal(runsOf(B, b.id).length, 1)
    assert.equal(runsOf(A, a.id).length, 0)
    assert.ok(timer()?.firedAt, 'skipped: marked fired without a run')
    setProjectModule(A, null)
    await pass(2)
    assert.equal(runsOf(A, a.id).length, 0, 'the timer that fell due while off does not fire later')
    svc.disable(ctx(A), a.id); svc.disable(ctx(B), b.id)
  } finally { engine.now = realNow }
})

test('cron across daylight saving changes: no week or month is skipped (TES-612)', () => {
  const next = (cron: string, timezone: string, after: string) => new Date(nextScheduleFire({ cron, timezone }, Date.parse(after))!).toISOString()
  // Clocks go forward (a 23-hour day).
  assert.equal(next('0 0 * * 1', 'Europe/Bratislava', '2027-03-27T12:00:00Z'), '2027-03-28T22:00:00.000Z') // Mon 29 Mar 00:00 CEST
  assert.equal(next('0 0 1 * *', 'Europe/Bratislava', '2024-03-30T12:00:00Z'), '2024-03-31T22:00:00.000Z') // 1 Apr 00:00 CEST
  assert.equal(next('30 0 * * 1', 'America/New_York', '2027-03-13T12:00:00Z'), '2027-03-15T04:30:00.000Z') // Mon 15 Mar 00:30 EDT
  // Clocks go back (a 25-hour day).
  assert.equal(next('0 0 * * 1', 'Europe/Bratislava', '2027-10-30T12:00:00Z'), '2027-10-31T23:00:00.000Z') // Mon 1 Nov 00:00 CET
  assert.equal(next('30 0 * * 1', 'America/New_York', '2027-11-06T12:00:00Z'), '2027-11-08T05:30:00.000Z') // Mon 8 Nov 00:30 EST
  assert.equal(next('0 23 * * 0', 'Europe/Bratislava', '2027-10-30T12:00:00Z'), '2027-10-31T22:00:00.000Z') // Sun 31 Oct 23:00 CET
  // An ordinary week.
  assert.equal(next('0 0 * * 1', 'Europe/Bratislava', '2027-03-20T12:00:00Z'), '2027-03-21T23:00:00.000Z')
  assert.equal(next('0 7 * * 1', 'UTC', '2026-11-09T07:00:00Z'), '2026-11-16T07:00:00.000Z')
})
