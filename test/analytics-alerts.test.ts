// TES-996: analytics alerts with several servers on one database. Two App instances on one data directory, or one
// Postgres database, stand for two servers that evaluate the same rules at the same time: one of them sends.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { analytics } from '../src/analytics/index.ts'
import { SEP, addTo, emptyRollup, newBatch } from '../src/analytics/batch.ts'
import type { Collector } from '../src/analytics/collector.ts'
import { ANALYTICS_TUNING } from '../src/analytics/settings.ts'
import { MemoryTransport } from '../src/email/mailer.ts'
import { openPostgres } from '../src/store/postgres/db.ts'
import { PG_URL, POSTGRES_ONLY } from './engines.ts'
import './all-modules.ts'
ANALYTICS_TUNING.alertMs = 3_600_000 // the tests evaluate, with their own clock

const MIN = 60_000
const cleanup: (() => unknown)[] = []
after(async () => { for (const f of cleanup.reverse()) await f() })

function servers(place: 'sqlite' | 'postgres') {
  const dir = mkdtempSync(join(tmpdir(), 'separe-analytics-alerts-'))
  const schema = `alerts_${process.pid}_${randomBytes(4).toString('hex')}`
  const config = () => loadConfig({ dataDir: dir, publicUrl: 'http://cms.test',
    ...(place === 'postgres' ? { databaseUrl: PG_URL!, databaseSchema: schema, analyticsDatabaseUrl: 'main', analyticsDatabaseSchema: `${schema}_a` } : {}) })
  const apps = [new App(config()), new App(config())]
  // One mailbox for both: either server may be the one that sends, and the order of the emails counts.
  const mail = new MemoryTransport()
  for (const a of apps) a.identity.mailer.configured = mail
  const [one] = apps
  const project = one.admin.createProject({ name: 'Shop', datasets: [{ name: 'production', visibility: 'public' }] })
  const hook = one.admin.createHook({ projectId: project.id, datasetId: one.admin.datasets(project.id)[0].id, name: 'Pager', url: 'https://hooks.example.com/separe', events: ['published'], filter: null, projection: null, headers: {} }).id
  one.admin.updateProject(project.id, { settings: { ...project.settings, analytics: { alerts: { rules: [{ id: 'fives', metric: 'server_errors', threshold: 3, windowMinutes: 1, cooldownMinutes: 60 }], email: ['ops@a.test'], webhooks: [hook] } } } })
  const both = apps.map((a) => analytics(a))
  cleanup.push(async () => {
    for (const c of both) await c.close()
    if (place === 'postgres') { const db = openPostgres(PG_URL!, { schema }); db.exec(`DROP SCHEMA IF EXISTS "${schema}_a" CASCADE`); db.exec(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); db.close() }
    rmSync(dir, { recursive: true, force: true })
  })
  return {
    pid: project.id, both,
    errors: (at: number) => {
      const b = newBatch(), x = emptyRollup()
      addTo(x, 503, 5, 10, null, null, 10)
      b.minute.set([project.id, Math.floor(at / MIN) * 60, 'production', 'query', 'anonymous'].join(SEP), x)
      return both[0].engine.write(b)
    },
    /** Both servers evaluate, and neither goes on from the state of the rules before the other one has read it too. */
    together: async (now: number) => {
      let waiting: (() => void)[] = []
      const undo = both.map((c) => {
        const read = c.engine.read
        c.engine.read = (async (name: string, ...a: unknown[]) => {
          const out = await (read as any).call(c.engine, name, ...a)
          if (name === 'alertStates') await new Promise<void>((go) => { waiting.push(go); if (waiting.length === both.length) { for (const f of waiting) f(); waiting = [] } })
          return out
        }) as typeof read
        return () => { c.engine.read = read }
      })
      try { return (await Promise.all(both.map((c) => c.alerts.evaluate(now)))).map((e) => e.map((x) => x.kind)) } finally { for (const f of undo) f() }
    },
    sent: () => ({ mail: mail.sent.map((x) => x.subject.split(':')[0]), hooks: one.admin.deliveries(hook).map((d) => d.operation).reverse() }),
    history: async () => (await both[1].alerts.events(project.id)).map((e) => [e.kind, e.notified]).reverse(),
  }
}
const claim = (c: Collector, project: string, now: number) => c.engine.claimAlert(null, { project, rule: 'fives', state: 'firing', since: now, value: 10, checked: now, notified: now },
  { ts: now, project, rule: 'fives', label: 'Server errors', metric: 'server_errors', kind: 'fired', value: 10, threshold: 3, window: 1, notified: JSON.stringify({ sending: now }) })
const DONE = { email: 1, emailFailed: 0, webhooks: 1 }

for (const place of ['sqlite', 'postgres'] as const) {
  const skip = place === 'postgres' ? POSTGRES_ONLY : false

  test(`${place}: two servers evaluate at the same time: one fires and sends, one resolves and sends, the cooldown holds for both`, { skip }, async () => {
    const s = servers(place), now = Date.now()
    await s.errors(now)
    assert.deepEqual((await s.together(now)).flat(), ['fired'])
    assert.deepEqual(s.sent(), { mail: ['Analytics alert'], hooks: ['alert.fired'] })
    assert.deepEqual((await s.together(now + 1000)).flat(), [])
    assert.deepEqual((await s.together(now + 5 * MIN)).flat(), ['resolved'])
    assert.deepEqual(s.sent(), { mail: ['Analytics alert', 'Analytics alert resolved'], hooks: ['alert.fired', 'alert.resolved'] })
    // Again within the cooldown: recorded once, sent by nobody, and resolved quietly.
    await s.errors(now + 10 * MIN)
    assert.deepEqual((await s.together(now + 10 * MIN)).flat(), ['fired'])
    assert.deepEqual((await s.together(now + 15 * MIN)).flat(), ['resolved'])
    assert.equal(s.sent().mail.length + s.sent().hooks.length, 4)
    assert.deepEqual(await s.history(), [['fired', DONE], ['resolved', DONE], ['fired', { suppressed: 'cooldown' }], ['resolved', null]])
  })

  test(`${place}: a server that looked before the claim does not undo it`, { skip }, async () => {
    const s = servers(place), now = Date.now(), [a, b] = s.both
    await a.alerts.evaluate(now) // ok
    // The second server read "ok" and a quiet minute, then waits; the first one fires meanwhile.
    const measure = b.alerts.measure
    b.alerts.measure = async (...x) => { const v = await measure.apply(b.alerts, x); await s.errors(now); assert.deepEqual((await a.alerts.evaluate(now + 1)).map((e) => e.kind), ['fired']); return v }
    assert.deepEqual(await b.alerts.evaluate(now), [])
    b.alerts.measure = measure
    assert.equal((await b.engine.read('alertStates', { project: s.pid }))[0].state, 'firing')
    assert.deepEqual((await s.together(now + 2)).flat(), [])
    assert.deepEqual(s.sent().hooks, ['alert.fired'])
  })

  test(`${place}: a server that died after the claim: another one sends it after the lease, once, without what was handed over`, { skip }, async () => {
    const s = servers(place), now = Date.now()
    await s.errors(now)
    await claim(s.both[0], s.pid, now)
    assert.deepEqual(await s.history(), [['fired', null]])
    await s.together(now + 4 * MIN) // resolves; the event is still the first server's
    assert.deepEqual(s.sent().hooks, ['alert.resolved'])
    await s.together(now + 6 * MIN)
    assert.deepEqual(s.sent(), { mail: ['Analytics alert resolved', 'Analytics alert'], hooks: ['alert.resolved', 'alert.fired'] })
    assert.deepEqual(await s.history(), [['fired', DONE], ['resolved', DONE]])
    // It had sent everything and died before it noted that: nothing goes out again.
    const [fired] = (await s.both[0].engine.read('alertEvents', { project: s.pid })).filter((e) => e.kind === 'fired')
    await s.both[0].engine.setAlertNotified(fired.id, JSON.stringify({ sending: now }))
    await s.together(now + 7 * MIN)
    assert.equal(s.sent().mail.length + s.sent().hooks.length, 4)
    assert.deepEqual((await s.history())[0], ['fired', DONE])
  })

  test(`${place}: an unsent event of more than an hour ago stays in the history`, { skip }, async () => {
    const s = servers(place), now = Date.now()
    await claim(s.both[0], s.pid, now)
    await s.together(now + 61 * MIN)
    assert.deepEqual(s.sent().hooks, ['alert.resolved'])
    assert.deepEqual((await s.history())[0], ['fired', null])
  })
}
