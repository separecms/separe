// TES-517 (B5): the registry of periodic jobs (src/lib/jobs.ts, `app.jobs`).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Jobs } from '../src/lib/jobs.ts'

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** Waits until `ok()` holds (polling), at most 5 s: no assertion on how fast timers fire, which a loaded machine stretches. */
const until = async (ok: () => boolean) => { for (const end = Date.now() + 5_000; !ok() && Date.now() < end;) await wait(5) }

test('a job runs on its interval, after firstMs first, and stops', async () => {
  const jobs = new Jobs()
  // firstMs 0 queues the first run with setImmediate: it has run once the next immediate runs, and the hour-long
  // interval cannot fire in between. (It used to be a 5 ms wait next to a 15 ms interval, flaky under load.)
  let first = 0
  jobs.every('first', { intervalMs: 3_600_000, firstMs: 0, run: () => { first++ } })
  assert.equal(first, 0, 'not run synchronously')
  await new Promise((r) => setImmediate(r))
  assert.equal(first, 1, 'firstMs 0 runs right after the start')
  jobs.stop('first')
  let n = 0
  const stop = jobs.every('count', { intervalMs: 5, run: () => { n++ } })
  await until(() => n >= 3)
  assert.ok(n >= 3, `ran on the interval (${n})`)
  stop()
  const at = n
  await wait(40)
  assert.equal(n, at, 'stopped')
  assert.deepEqual(jobs.list(), [])
})

test('the overlap guard: a run that is still going is not started again', async () => {
  const jobs = new Jobs()
  let started = 0, release = () => {}
  jobs.every('slow', { intervalMs: 5, run: () => { started++; return new Promise<void>((r) => { release = r }) } })
  await until(() => started >= 1)
  await wait(40) // eight intervals while the first run is still going
  assert.equal(started, 1)
  assert.equal(jobs.list()[0].running, true)
  release()
  await until(() => started >= 2)
  assert.ok(started >= 2, 'the next tick runs once the first finished')
  release()
  jobs.stopAll()
})

test('a failure is logged in one format, recorded, and does not stop the job; sync and async', async () => {
  const lines: string[] = []
  const jobs = new Jobs({ log: (m) => lines.push(m) })
  let n = 0
  jobs.every('sync-fail', { intervalMs: 60_000, run: () => { n++; if (n === 1) throw new Error('boom') } })
  jobs.every('async-fail', { intervalMs: 60_000, run: async () => { throw new Error('later') } })
  await jobs.runNow('sync-fail')
  await jobs.runNow('async-fail')
  assert.deepEqual(lines, ['[separe] job sync-fail failed: boom', '[separe] job async-fail failed: later'])
  const state = () => jobs.list().find((j) => j.name === 'sync-fail')!
  assert.deepEqual([state().runs, state().lastError], [1, 'boom'])
  await jobs.runNow('sync-fail')
  assert.deepEqual([state().runs, state().lastError], [2, null])
  assert.ok(state().lastRunAt && state().lastMs! >= 0)
  jobs.stopAll()
})

test('a module job is skipped while its module is off (checked on every run)', async () => {
  let on = false
  const jobs = new Jobs({ moduleEnabled: (m) => m === 'firewall' && on })
  let n = 0
  jobs.every('gated', { intervalMs: 60_000, module: 'firewall', run: () => { n++ } })
  await jobs.runNow('gated')
  assert.equal(n, 0)
  assert.deepEqual([jobs.list()[0].module, jobs.list()[0].runs], ['firewall', 0])
  on = true
  await jobs.runNow('gated')
  assert.equal(n, 1)
  jobs.stopAll()
})

test('stopAll stops every job and calls each stop hook once; a job of the same name replaces the old one', () => {
  const jobs = new Jobs()
  const stopped: string[] = []
  jobs.every('a', { intervalMs: 60_000, run: () => {}, stop: () => stopped.push('a1') })
  const stopOld = jobs.every('b', { intervalMs: 60_000, run: () => {}, stop: () => stopped.push('b') })
  jobs.every('a', { intervalMs: 30_000, run: () => {}, stop: () => stopped.push('a2') })
  assert.deepEqual(stopped, ['a1'])
  assert.deepEqual(jobs.list().map((j) => [j.name, j.intervalMs]), [['b', 60_000], ['a', 30_000]])
  jobs.stopAll()
  stopOld() // already stopped: nothing happens
  jobs.stopAll()
  assert.deepEqual(stopped, ['a1', 'b', 'a2'])
})
