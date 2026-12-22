// TES-925: nothing runs for a project in the trash, and nothing runs late after a restore. The demo is seeded, every
// time in the Demo site's rows that a job waits for is moved to the past, and work is put in every queue. Then every job
// of a server process runs: once while the project is in the trash (no row of it may change and nothing is sent), and
// once after the restore (nothing of what was due may run).
//
// A new job, queue or schedule is covered without a change here as long as its column is named like the others (DUE).
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import type { App } from '../src/server/context.ts'
import { startJobs } from '../src/main.ts'
import { deleteProject, restoreProject } from '../src/projects/trash.ts'
import { seededDemo } from './demo-seed.ts'

const sqliteOnly = { skip: process.env.SEPARE_TEST_DB === 'postgres' ? 'reads the SQLite catalog; test/project-trash.test.ts runs on Postgres' : false }
const PAST = new Date(Date.now() - 2 * 864e5).toISOString()
const DUE = /^(publish_at|run_at|next_run_at|next_fire_at|next_check_at|next_attempt_at|due_at|fire_at|pending_since)$/

const sent: string[] = []
const realFetch = globalThis.fetch
globalThis.fetch = (async (u: unknown) => { if (!String(u).includes('registry.npmjs.org')) sent.push(String(u)); return new Response('{}') }) as typeof fetch
let app: App, pid: string
if (!sqliteOnly.skip) {
  const demo = await seededDemo()
  app = demo.app
  pid = demo.seeded.project.id
  after(() => { app.jobs.stopAll(); rmSync(demo.dir, { recursive: true, force: true }) })
}
after(() => { globalThis.fetch = realFetch })

type Row = Record<string, unknown>
const all = (sql: string, ...p: unknown[]) => app.admin.db.prepare(sql).all(...(p as never[])) as Row[]
const run = (sql: string, ...p: unknown[]) => { app.admin.db.prepare(sql).run(...(p as never[])) }

/** Every table with rows of the project and the condition that finds them: through its column, or its parents'. */
function tables(): Map<string, string> {
  const out = new Map<string, string>()
  const names = all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '%_fts%' AND name NOT LIKE 'sqlite_%'").map((r) => String(r.name))
  const cols = new Map(names.map((n) => [n, all(`PRAGMA table_info("${n}")`).map((c) => String(c.name))]))
  const DATASETS = `SELECT id FROM datasets WHERE project_id = '${pid}'`
  for (const n of names) {
    const c = cols.get(n)!
    if (n === 'projects') out.set(n, `id = '${pid}'`)
    else if (c.includes('project_id')) out.set(n, `project_id = '${pid}'`)
    else if (c.includes('dataset_id')) out.set(n, `dataset_id IN (${DATASETS})`)
  }
  for (let more = true; more;) {
    more = false
    for (const n of names) {
      if (out.has(n)) continue
      const fk = all(`PRAGMA foreign_key_list("${n}")`).find((f) => out.has(String(f.table)) && f.table !== n)
      if (fk) { out.set(n, `"${fk.from}" IN (SELECT "${fk.to ?? 'id'}" FROM "${fk.table}" WHERE ${out.get(String(fk.table))})`); more = true }
    }
  }
  // Records that go on whatever happens to the project: the activity log, and who looks at what right now.
  for (const n of ['audit_log', 'activity_archives', 'presence']) out.delete(n)
  return out
}
const OWNED = sqliteOnly.skip ? new Map<string, string>() : tables()
const rows = () => new Map([...OWNED].map(([t, w]) => [t, all(`SELECT * FROM "${t}" WHERE ${w}`).map((r) => JSON.stringify(r)).sort()]))

/** The tables whose rows differ, with the first difference. */
function changed(a: Map<string, string[]>, b: Map<string, string[]>): string[] {
  const out: string[] = []
  for (const [t, before] of a) {
    const now = b.get(t)!
    const gone = before.filter((x) => !now.includes(x)), came = now.filter((x) => !before.includes(x))
    if (gone.length || came.length) out.push(`${t}: -${gone.length} +${came.length} ${(came[0] ?? gone[0]).slice(0, 300)}`)
  }
  return out
}

/** Work in every queue and schedule of the project, all of it due two days ago. */
function makeDue(a: App) {
  const project = a.project(pid)
  const user = a.admin.listUsers()[0].id
  const ds = a.dataset(project).id
  for (const h of all('SELECT id FROM webhooks WHERE project_id = ?', pid)) run("INSERT INTO webhook_deliveries (id, webhook_id, transaction_id, document_id, operation, body, status, created_at) VALUES (?, ?, 'tx', 'doc', 'update', '{}', 'pending', ?)", `whd_${h.id}`, h.id, PAST)
  for (const c of all('SELECT id FROM notification_channels WHERE project_id = ?', pid)) run("INSERT INTO notification_deliveries (id, channel_id, status, events, event_count, message, created_at) VALUES (?, ?, 'pending', '[]', 1, '{}', ?)", `ntd_${c.id}`, c.id, PAST)
  run("INSERT INTO email_messages (id, project_id, status, source, sender, recipients, subject, body, provider, created_at, updated_at) VALUES ('eml_late', ?, 'queued', 'form', 'a@x.test', '[\"b@x.test\"]', 'Late mail', '{}', 'log', ?, ?)", pid, PAST, PAST)
  run("INSERT INTO note_reminders (id, project_id, dataset_id, note_id, at, text, created_by, created_at) VALUES ('rem_late', ?, ?, 'note', ?, 'Late reminder', ?, ?)", pid, ds, PAST, `user:${user}`, PAST)
  run("INSERT INTO plugin_jobs (id, project_id, plugin, name, payload, run_as, status, attempts, max_attempts, backoff_ms, runs, next_attempt_at, created_at, updated_at) VALUES ('pjb_late', ?, 'seo', 'late', '{}', '{}', 'pending', 0, 1, '[]', 0, ?, ?, ?)", pid, PAST, PAST, PAST)
  run("INSERT INTO releases (dataset_id, id, project_id, title, release_type, state, publish_at, created_by, created_at, updated_at) VALUES (?, 'rlate', ?, 'Late release', 'scheduled', 'scheduled', ?, ?, ?, ?)", ds, pid, PAST, `user:${user}`, PAST, PAST)
  run("INSERT INTO document_schedules (id, dataset_id, project_id, document_id, action, run_at, state, created_by, created_at, updated_at) VALUES ('sch_late', ?, ?, 'late-doc', 'publish', ?, 'scheduled', ?, ?, ?)", ds, pid, PAST, `user:${user}`, PAST, PAST)
  for (const [t, w] of OWNED) for (const c of all(`PRAGMA table_info("${t}")`)) {
    if (DUE.test(String(c.name))) run(`UPDATE "${t}" SET "${c.name}" = ? WHERE ${w} AND "${c.name}" IS NOT NULL`, PAST)
  }
  run('UPDATE automations SET enabled = 1 WHERE project_id = ? AND active_version IS NOT NULL', pid)
  const nightly = { id: 'nightly', title: 'Nightly', trigger: { type: 'schedule', cron: '0 3 * * *' }, steps: [{ id: 'a', type: 'transform', with: { value: 1 } }] }
  run("INSERT INTO automations (project_id, id, title, enabled, draft_version, active_version, trigger_type, run_as, next_fire_at, created_by, created_at, updated_at) VALUES (?, 'nightly', 'Nightly', 1, 1, 1, 'schedule', NULL, ?, 'system', ?, ?)", pid, PAST, PAST, PAST)
  run("INSERT INTO automation_versions (project_id, automation_id, version, definition, saved_by, saved_at) VALUES (?, 'nightly', 1, ?, 'system', ?)", pid, JSON.stringify(nightly), PAST)
  run('UPDATE backup_schedules SET enabled = 1, next_run_at = ? WHERE project_id = ?', PAST, pid)
}

async function everyJob() {
  const jobs = app.jobs.list().map((j) => j.name)
  assert.ok(jobs.length > 30, `the jobs of a server are registered (${jobs.length})`)
  for (const name of jobs) await app.jobs.runNow(name)
  await new Promise((r) => setTimeout(r, 300)) // what a job started without waiting for it
  for (const name of jobs) await app.jobs.runNow(name)
  await new Promise((r) => setTimeout(r, 300))
}

test('no job works on a project in the trash, and a restore runs nothing late', sqliteOnly, async () => {
  const warn = console.warn, log = console.log
  console.warn = console.log = () => {}
  try {
    // The work is put there after the delete: what a process would leave due, without a job of this process taking it first.
    makeDue(app)
    await deleteProject(app, pid, { userId: null, actor: undefined })
    run('UPDATE projects SET deleted_at = ? WHERE id = ?', new Date(Date.now() - 3 * 864e5).toISOString(), pid)
    sent.length = 0
    const before = rows()
    startJobs(app)
    await everyJob()
    assert.deepEqual(changed(before, rows()), [], 'a job changed rows of a project in the trash')
    assert.deepEqual(sent, [], 'nothing was sent')

    const runs = (t: string) => all(`SELECT id FROM ${t} WHERE project_id = ?`, pid).length
    const [backups, automationRuns] = [runs('backup_runs'), runs('automation_runs')]
    const restored = await restoreProject(app, pid, { actor: undefined })
    const missed = new Map(restored.missed.items.map((x) => [x.kind, x]))
    console.warn = warn; console.log = log
    for (const kind of ['release', 'schedule', 'automation', 'backup', 'digest', 'webhook', 'email', 'notification', 'plugin_job', 'reminder'] as const) assert.ok(missed.has(kind), `the restore lists what was due: ${kind}; it lists ${[...missed.keys()].join(', ')}`)
    for (const x of restored.missed.items) if (x.outcome === 'next' && x.nextAt) assert.ok(x.nextAt > new Date().toISOString(), `${x.kind} ${x.name} goes on in the future`)
    console.warn = console.log = () => {}
    await everyJob()
    assert.deepEqual(sent, [], 'nothing was sent late')
    assert.equal(all("SELECT state FROM releases WHERE id = 'rlate'")[0].state, 'active')
    assert.equal(all("SELECT state FROM document_schedules WHERE id = 'sch_late'")[0].state, 'failed')
    assert.deepEqual(all("SELECT DISTINCT status, attempts FROM webhook_deliveries WHERE id LIKE 'whd_%' AND transaction_id = 'tx'"), [{ status: 'failed', attempts: 0 }].map((x) => Object.assign(Object.create(null), x)))
    assert.equal(all("SELECT status FROM email_messages WHERE id = 'eml_late'")[0].status, 'failed')
    assert.deepEqual([runs('backup_runs'), runs('automation_runs')], [backups, automationRuns], 'no late backup or automation run')
  } finally { console.warn = warn; console.log = log }
})
