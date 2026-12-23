// TES-925: what came due while a project was in the trash. Nothing of it runs late when the project is restored: a page
// scheduled for last month does not go live today, a customer does not get a mail from March. The restore moves
// schedules to their next time, settles the rest, and lists all of it, so a person decides what still makes sense.
//
// Each kind of work that waits for a time has one entry here: `due` finds what is late (read only, a dry run shows it)
// and gives each item its `settle`. A new queue or schedule of a project gets an entry (test/project-trash-jobs.test.ts
// runs every job against a project in the trash and against a restored one).
import type { App } from '../server/context.ts'
import type { TrashedProject } from '../store/sqlite/admin-store.ts'
import { stmt } from '../store/sqlite/db.ts'
import { nowIso } from '../lib/ids.ts'
import { automations } from '../automations/service.ts'
import { nextScheduleFire } from '../automations/time.ts'
import { releases } from '../releases/service.ts'
import { dataops } from '../dataops/service.ts'
import { parseSchedule } from '../dataops/retention.ts'
import { ORGANIZATION_SCHEDULE_NAME, organizationBackups } from '../backups/organization.ts'
import { digests } from '../digest/service.ts'
import { GoalStore } from '../ai/goals/store.ts'
import { nextCheck } from '../ai/goals/service.ts'
import { RunStore } from '../ai/runtime/store.ts'
import { runApprovals } from '../ai/runtime/approvals.ts'

/** A restore this soon after the delete (Undo) goes on as if nothing happened: what came due meanwhile still runs. */
export const UNDO_MS = 10 * 60_000

export const MISSED_KINDS = {
  release: 'Scheduled release', schedule: 'Scheduled publishing', automation: 'Automation', automation_run: 'Automation run', backup: 'Backup',
  digest: 'Digest', agent_run: 'AI agent run', agent_goal: 'AI agent goal', translation: 'Translation job', webhook: 'Webhook deliveries',
  email: 'Emails', notification: 'Notifications to channels', plugin_job: 'Plugin job', reminder: 'Note reminder', notice: 'Notices in email digests', chat: 'Chat messages',
} as const
export type MissedKind = keyof typeof MISSED_KINDS

export interface MissedItem {
  kind: MissedKind
  /** What it was: the release's title, the document's id, the automation's name, … */
  name: string
  /** When it would have run first (null: it was waiting when the project was deleted). */
  dueAt: string | null
  /** How many (deliveries and emails are counted per webhook or subject, not listed one by one). */
  count: number
  /** `next`: its schedule goes on, from `nextAt`. `stopped`: it does not run; start it by hand if it still makes sense. */
  outcome: 'next' | 'stopped'
  nextAt?: string | null
}
export interface Missed { total: number; items: MissedItem[] }
/** The answer names this many; `total` counts all of them. */
export const MISSED_LISTED = 200

type Late = MissedItem & { settle: () => void }
type Row = Record<string, unknown>
const text = (v: unknown) => (v === null || v === undefined ? null : String(v))
const MESSAGE = 'Not run: the project was in the trash when it was due'
const ERROR = { code: 'project_was_deleted', message: MESSAGE }

function late(app: App, project: TrashedProject, now: number): Late[] {
  const db = app.admin.db
  const pid = project.id
  const at = new Date(now).toISOString()
  const all = (sql: string, ...p: unknown[]) => stmt(db, sql).all(...(p as never[])) as Row[]
  const run = (sql: string, ...p: unknown[]) => { stmt(db, sql).run(...(p as never[])) }
  const out: Late[] = []
  const stopped = (kind: MissedKind, name: unknown, dueAt: unknown, settle: () => void, count = 1) => out.push({ kind, name: String(name), dueAt: text(dueAt), count, outcome: 'stopped', settle })
  const next = (kind: MissedKind, name: unknown, dueAt: unknown, nextAt: string | null, settle: () => void) => out.push({ kind, name: String(name), dueAt: text(dueAt), count: 1, outcome: 'next', nextAt, settle })

  // Publishing. A release goes back to open and a document's schedule is marked failed: both can be scheduled again.
  // What waited for a person already (TES-981) goes on waiting.
  const rel = releases(app).store
  for (const r of all("SELECT dataset_id, id, title, publish_at FROM releases WHERE project_id = ? AND state = 'scheduled' AND waiting IS NULL AND publish_at <= ? ORDER BY publish_at", pid, at)) {
    stopped('release', r.title || r.id, r.publish_at, () => rel.update(String(r.dataset_id), String(r.id), { state: 'active', error: { ...ERROR, at } }, ['scheduled']))
  }
  for (const r of all("SELECT id, document_id, action, run_at FROM document_schedules WHERE project_id = ? AND state = 'scheduled' AND waiting IS NULL AND run_at <= ? ORDER BY run_at", pid, at)) {
    stopped('schedule', `${r.document_id} (${r.action})`, r.run_at, () => rel.updateSchedule(String(r.id), { state: 'failed', error: { ...ERROR, at } }))
  }

  // Automations: a schedule goes on at its next time, timers of documents and runs that waited are over.
  const { engine } = automations(app)
  for (const r of all('SELECT id FROM automations WHERE project_id = ? AND enabled = 1 AND next_fire_at IS NOT NULL AND next_fire_at <= ?', pid, at)) {
    const a = engine.store.automation(pid, String(r.id))!
    const def = a.activeVersion !== null ? engine.definition(pid, a.id, a.activeVersion, a.createdAt) : null
    let t: number | null = null
    try { t = def?.trigger.type === 'schedule' ? nextScheduleFire(def.trigger as { cron?: string; everyMinutes?: number; timezone?: string }, now) : null } catch { /* a schedule that is not valid any more has no next time */ }
    const nextFireAt = t === null ? null : new Date(t).toISOString()
    next('automation', a.title || a.id, a.nextFireAt, nextFireAt, () => engine.store.updateAutomation(pid, a.id, { nextFireAt }))
  }
  for (const r of all(`SELECT a.title, a.id, COUNT(*) AS n, MIN(m.fire_at) AS t FROM automation_match_state m JOIN automations a ON a.project_id = m.project_id AND a.id = m.automation_id
      WHERE m.project_id = ? AND a.enabled = 1 AND m.fire_at <= ? AND m.fired_at IS NULL GROUP BY a.id, a.title`, pid, at)) {
    stopped('automation', r.title || r.id, r.t, () => run('UPDATE automation_match_state SET fired_at = ?, updated_at = ? WHERE project_id = ? AND automation_id = ? AND fire_at <= ? AND fired_at IS NULL', at, at, pid, r.id, at), Number(r.n))
  }
  for (const r of all(`SELECT r.id, r.due_at, a.title, r.automation_id FROM automation_runs r LEFT JOIN automations a ON a.project_id = r.project_id AND a.id = r.automation_id
      WHERE r.project_id = ? AND (r.status = 'queued' OR (r.status = 'waiting' AND r.due_at <= ?) OR (r.status = 'running' AND (r.lease_until IS NULL OR r.lease_until < ?)))`, pid, at, now)) {
    stopped('automation_run', r.title || r.automation_id, r.due_at, () => engine.store.finishRun(String(r.id), 'cancelled', ERROR))
  }

  // Schedules that repeat go on.
  const backups = dataops(app).store
  for (const s of backups.schedules(pid)) {
    if (!s.enabled || !s.nextRunAt || s.nextRunAt > at) continue
    let nextAt: string | null = null
    try { nextAt = parseSchedule(s.cron).next(new Date(now)).toISOString() } catch { /* as above */ }
    next('backup', s.name, s.nextRunAt, nextAt, () => backups.skipRun(s.id, nextAt))
  }
  const slot = organizationBackups(app).missedSlot(project, new Date(now))
  if (slot) next('backup', ORGANIZATION_SCHEDULE_NAME, slot.dueAt, slot.nextAt, slot.settle)
  const dig = digests(app)
  for (const r of all('SELECT id FROM digests WHERE project_id = ? AND enabled = 1 AND next_run_at <= ?', pid, at)) {
    const d = dig.store.get(String(r.id))!
    const t = dig.nextRunAt(d, now)
    const nextAt = t === null ? null : new Date(t).toISOString()
    next('digest', d.definition.name, d.nextRunAt, nextAt, () => dig.store.scheduled(d.id, nextAt))
  }
  for (const r of all('SELECT id FROM ai_agent_goals WHERE project_id = ? AND enabled = 1 AND (next_check_at <= ? OR pending_since IS NOT NULL)', pid, at)) {
    const g = new GoalStore(db).get(pid, String(r.id))!
    let nextAt: string | null = null
    try { nextAt = nextCheck(g.schedule, now) } catch { /* as above */ }
    next('agent_goal', g.title, g.nextCheckAt ?? g.pendingSince, nextAt, () => run('UPDATE ai_agent_goals SET next_check_at = ?, pending_since = NULL WHERE id = ?', nextAt, g.id))
  }

  // Work of agents and translators: a person starts it again.
  const runs = new RunStore(db)
  for (const r of all(`SELECT r.id, r.due_at, r.task, a.name FROM ai_runs r LEFT JOIN ai_agents a ON a.id = r.agent_id
      WHERE r.project_id = ? AND r.state IS NOT NULL AND (r.status = 'queued' OR (r.status = 'waiting' AND r.due_at <= ?) OR (r.status = 'running' AND (r.lease_until IS NULL OR r.lease_until < ?)))`, pid, at, now)) {
    stopped('agent_run', r.name || r.task || r.id, r.due_at, () => { if (runs.finishAny(String(r.id), 'cancelled', { error: ERROR })) runApprovals(db).cancelForRun(String(r.id)) })
  }
  for (const r of all("SELECT id, target_locales FROM translation_jobs WHERE project_id = ? AND status IN ('queued','running')", pid)) {
    stopped('translation', `To ${(JSON.parse(String(r.target_locales)) as string[]).join(', ')}`, null, () => run("UPDATE translation_jobs SET status = 'failed', error = ?, updated_at = ?, finished_at = ? WHERE id = ?", `${MESSAGE}: resume the job to continue`, at, at, r.id))
  }

  // Queues: what waited to be sent is not sent (each can be sent again by hand where its log offers it).
  for (const r of all(`SELECT w.id, w.name, COUNT(*) AS n, MIN(d.created_at) AS t FROM webhook_deliveries d JOIN webhooks w ON w.id = d.webhook_id
      WHERE w.project_id = ? AND d.status = 'pending' AND (d.next_attempt_at IS NULL OR d.next_attempt_at <= ?) GROUP BY w.id, w.name`, pid, at)) {
    stopped('webhook', r.name, r.t, () => run("UPDATE webhook_deliveries SET status = 'failed', next_attempt_at = NULL, lease_until = NULL, last_error = ?, completed_at = ? WHERE webhook_id = ? AND status = 'pending' AND (next_attempt_at IS NULL OR next_attempt_at <= ?)", MESSAGE, at, r.id, at), Number(r.n))
  }
  for (const r of all(`SELECT subject, COUNT(*) AS n, MIN(created_at) AS t FROM email_messages WHERE project_id = ? AND status = 'queued' AND (next_attempt_at IS NULL OR next_attempt_at <= ?) GROUP BY subject`, pid, at)) {
    stopped('email', r.subject, r.t, () => run("UPDATE email_messages SET status = 'failed', next_attempt_at = NULL, lease_until = NULL, error = ?, updated_at = ? WHERE project_id = ? AND subject = ? AND status = 'queued' AND (next_attempt_at IS NULL OR next_attempt_at <= ?)", MESSAGE, at, pid, r.subject, at), Number(r.n))
  }
  for (const r of all(`SELECT c.id, c.name, COUNT(*) AS n, MIN(d.created_at) AS t FROM notification_deliveries d JOIN notification_channels c ON c.id = d.channel_id
      WHERE c.project_id = ? AND d.status = 'pending' AND (d.next_attempt_at IS NULL OR d.next_attempt_at <= ?) GROUP BY c.id, c.name`, pid, at)) {
    stopped('notification', r.name, r.t, () => run("UPDATE notification_deliveries SET status = 'skipped', next_attempt_at = NULL, lease_until = NULL, last_error = ?, completed_at = ? WHERE channel_id = ? AND status = 'pending' AND (next_attempt_at IS NULL OR next_attempt_at <= ?)", MESSAGE, at, r.id, at), Number(r.n))
  }
  for (const r of all(`SELECT c.id, c.name, COUNT(*) AS n, MIN(e.created_at) AS t FROM chat_events e JOIN chat_connections c ON c.id = e.connection_id WHERE c.project_id = ? AND e.status = 'pending' GROUP BY c.id, c.name`, pid)) {
    stopped('chat', r.name, r.t, () => run("UPDATE chat_events SET status = 'skipped', next_attempt_at = NULL, lease_until = NULL, last_error = ?, completed_at = ? WHERE connection_id = ? AND status = 'pending'", MESSAGE, at, r.id), Number(r.n))
  }
  for (const r of all("SELECT id, plugin, name, interval_ms, next_attempt_at FROM plugin_jobs WHERE project_id = ? AND status = 'pending' AND (next_attempt_at IS NULL OR next_attempt_at <= ?)", pid, at)) {
    const name = `${r.plugin}: ${r.name}`
    if (r.interval_ms) {
      const nextAt = new Date(now + Number(r.interval_ms)).toISOString()
      next('plugin_job', name, r.next_attempt_at, nextAt, () => run('UPDATE plugin_jobs SET next_attempt_at = ?, lease_until = NULL, updated_at = ? WHERE id = ?', nextAt, at, r.id))
    } else stopped('plugin_job', name, r.next_attempt_at, () => run("UPDATE plugin_jobs SET status = 'cancelled', next_attempt_at = NULL, lease_until = NULL, last_error = ?, updated_at = ?, finished_at = ? WHERE id = ?", MESSAGE, at, at, r.id))
  }
  for (const r of all('SELECT id, at, text, note_id FROM note_reminders WHERE project_id = ? AND sent_at IS NULL AND at <= ?', pid, at)) {
    stopped('reminder', r.text || r.note_id, r.at, () => run('UPDATE note_reminders SET sent_at = ? WHERE id = ?', at, r.id))
  }
  // Notices the grouped emails still held: they stay in the Inbox, no mail talks about them any more.
  const held = Number(all('SELECT COUNT(*) AS n FROM notification_digest WHERE project_id = ? AND sent_at IS NULL', pid)[0].n)
  const notes = Number(all("SELECT COUNT(*) AS n FROM note_notifications WHERE project_id = ? AND reason = 'updated' AND emailed_at IS NULL AND read_at IS NULL", pid)[0].n)
  if (held + notes) stopped('notice', 'held for the next email', null, () => {
    run('UPDATE notification_digest SET batch = ?, claimed_at = ?, sent_at = ? WHERE project_id = ? AND sent_at IS NULL', 'dropped', at, at, pid)
    run("UPDATE note_notifications SET emailed_at = ? WHERE project_id = ? AND reason = 'updated' AND emailed_at IS NULL", at, pid)
  }, held + notes)
  return out
}

/**
 * What came due while the project was in the trash; with `settle`, moved on or stopped as well (the caller's transaction
 * takes the project out of the trash with it, so no job sees one without the other).
 */
export function missedWork(app: App, project: TrashedProject, o: { settle?: boolean; now?: number } = {}): Missed {
  const now = o.now ?? Date.parse(nowIso())
  if (now - Date.parse(project.deletedAt) < UNDO_MS) return { total: 0, items: [] }
  const found = late(app, project, now)
  if (o.settle) for (const x of found) x.settle()
  const items = found.map(({ settle: _s, ...x }) => x).sort((a, b) => (a.dueAt ?? '').localeCompare(b.dueAt ?? ''))
  return { total: items.reduce((n, x) => n + x.count, 0), items: items.slice(0, MISSED_LISTED) }
}
