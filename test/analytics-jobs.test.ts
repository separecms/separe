// TES-679: the periodic work of analytics (compaction, alert evaluation, the content snapshot) runs as jobs of the
// analytics module in app.jobs: listed with the other jobs, skipped while the module is off, stopped with the
// collector. The retention job is not tied to the module (TES-517 B14). This file runs with the module off by default.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { analytics } from '../src/analytics/index.ts'
import { newBatch } from '../src/analytics/batch.ts'
import { DEFAULT_ON, moduleEnabled, setModuleDefaults } from '../src/modules.ts'
import { ANALYTICS_TUNING } from '../src/analytics/settings.ts'

const dir = mkdtempSync(join(tmpdir(), 'separe-analytics-jobs-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-jobs'
const http = createHttpApp(app)
const defaults = [...DEFAULT_ON]
after(() => { setModuleDefaults(defaults); app.jobs.stopAll(); analytics(app).close(); rmSync(dir, { recursive: true, force: true }) })

const JOBS = ['analytics-compaction', 'analytics-alerts', 'analytics-snapshot']
const job = (name: string) => app.jobs.list().find((j) => j.name === name)

test('the analytics jobs are in the jobs list, tied to the module; retention is not', () => {
  for (const name of JOBS) assert.equal(job(name)?.module, 'analytics', name)
  assert.deepEqual(JOBS.map((n) => job(n)!.intervalMs), [10 * 60_000, ANALYTICS_TUNING.alertMs, 3600_000])
  assert.equal(job('analytics-retention')?.module, null, 'personal data never outlives its limit while the module is off')
})

test('while the module is off the jobs do no work; once it is on they compact, evaluate and snapshot', async () => {
  const s = await http.request('http://cms.test/v1/auth/setup', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ setupToken: 'setup-jobs', email: 'owner@jobs.test', password: 'password1234', projectName: 'Jobs' }) })
  assert.equal(s.status, 201)
  const pid = ((await s.json()) as { project: { id: string } }).project.id
  assert.equal(moduleEnabled(app, 'analytics'), false, 'analytics is off by default')
  const c = analytics(app)
  const store = c.store()
  const row = (days: number, rid: string) => ({ ts: Date.now() - days * 864e5, project: pid, dataset: 'production', method: 'GET', route: '/x', grp: 'other', status: 200, ms: 1, bytes: 1, cache: null,
    principal: 'anonymous', actor: null, actorLabel: null, tool: null, fwAction: null, fwRule: null, ip: '192.0.2.0', ua: 'ua', fp: null, params: null, error: null, rid })
  const b = newBatch()
  b.raw.push(row(30, 'old'), row(0, 'new'))
  store.write(b)
  const rids = async () => (await store.requests({ project: pid, scope: null }, { limit: 10 })).map((x) => x.requestId).sort()
  const day = new Date().toISOString().slice(0, 10)

  for (const name of JOBS) await app.jobs.runNow(name)
  assert.deepEqual(JOBS.map((n) => job(n)!.runs), [0, 0, 0], 'skipped ticks do not count as runs')
  assert.deepEqual(await rids(), ['new', 'old'], 'nothing compacted')
  assert.equal(await store.hasContentDay(pid, day), false, 'no content snapshot')

  setModuleDefaults([...defaults, 'analytics'])
  try {
    assert.equal(moduleEnabled(app, 'analytics'), true)
    for (const name of JOBS) await app.jobs.runNow(name)
    assert.deepEqual(JOBS.map((n) => [n, job(n)!.runs, job(n)!.lastError]), JOBS.map((n) => [n, 1, null]))
    assert.deepEqual(await rids(), ['new'], 'the request log past its retention (7 days) is gone')
    assert.equal(await store.hasContentDay(pid, day), true, "today's content snapshot")
    // While the module is on and the store is open, the retention job leaves compaction to analytics-compaction.
    const again = newBatch()
    again.raw.push(row(30, 'old2'))
    store.write(again)
    await c.compactIdle()
    assert.deepEqual(await rids(), ['new', 'old2'])
  } finally {
    setModuleDefaults(defaults)
  }
  // Off again: the retention job compacts by itself.
  await c.compactIdle()
  assert.deepEqual(await rids(), ['new'])
})

test('closing the collector stops its jobs', () => {
  analytics(app).close()
  for (const name of JOBS) assert.equal(job(name), undefined, name)
  assert.ok(job('analytics-retention'))
})
