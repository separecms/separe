// TES-773: the rows of standing goals and their reports (ai_agent_goals, ai_agent_goal_reports; migration 058). Plain
// SQL on the admin database, the same text on SQLite and Postgres. The service (./service.ts) decides who may do what.
import type { AiEstimate } from '../estimate.ts'
import type { DatabaseSync } from 'node:sqlite'
import type { GoalMatch, GoalRule } from './rules.ts'
import { newId, nowIso } from '../../lib/ids.ts'
import { parseJsonColumn, str as s } from '../../lib/json.ts'
import { stmt } from '../../store/sqlite/db.ts'
import { notInTrash } from '../../store/live-projects.ts' // TES-925: nothing runs for a project in the trash

/** What a check looks for: the documents that miss the goal. */
export type GoalSpec =
  /** TES-935: `rules` are what a person or an agent picked instead of writing the filter; the filter is compiled from them (./rules.ts). */
  | { kind: 'query'; filter: string; types?: string[]; rules?: GoalRule[]; match?: GoalMatch }
  | { kind: 'validation'; types?: string[] }
  | { kind: 'references'; types?: string[] }
  | { kind: 'translations'; types?: string[] }
/** When a goal is checked besides its events: the shape of an automation's schedule trigger. */
export interface GoalSchedule { cron?: string; everyMinutes?: number; timezone?: string }
export type GoalEvent = 'document.published' | 'asset.uploaded' | /** TES-773 */ 'form.submitted' | 'goal.issues_found'
/** TES-773: what an automatic check does with what it finds: only report it, start the fixes as proposals, or act. */
export type GoalMode = 'dry_run' | 'propose' | 'act'
export type GoalTrigger = 'schedule' | 'event' | 'manual'

export interface Goal {
  id: string; projectId: string; agentId: string; title: string; spec: GoalSpec; fix: string; dataset: string | null
  schedule: GoalSchedule | null; events: GoalEvent[]; enabled: boolean
  /** TES-773: the mode, and who set a mode that starts runs (they start as this person: principal key). */
  mode: GoalMode; actBy: string | null
  nextCheckAt: string | null; lastCheckedAt: string | null; pendingSince: string | null
  createdBy: string | null; createdAt: string; updatedAt: string
}

/** One document of a report: its id, type, title and why it misses the goal. */
export interface ReportDocument { id: string; type: string; title: string; why?: string }
export interface ReportPlan {
  /** TES-773: suggest (proposals), or the agent's own autonomy for a goal in mode act */ autonomy: 'suggest' | 'approve' | 'auto'; batch: number; documents: number; runs: number; task: string; summary: string; canFix: boolean
  blocked: { code: string; message: string; hint?: string } | null
}
export interface ReportData {
  documents: ReportDocument[]
  /** More documents missed the goal than a report keeps. */
  truncated: boolean
  /** What the agent would do (null when the check failed). */
  plan: ReportPlan | null
  /** The first fix run's estimated cost (null when the check failed or found nothing). */
  estimate: (AiEstimate & { capUsd: number }) | null
  error: { code: string; message: string; hint?: string } | null
  dataset: string
  ms: number
  /** Who started the fixes and when (the run is fix_run_id). */
  fix?: { by: string; at: string; documents: number; /** TES-773: started by the goal's mode */ auto?: boolean } | null
  /** TES-773: why the goal's mode did not start the fixes after this check (null: it did, or nothing to start). */
  autoFix?: { code: string; message: string } | null
}
export interface Report {
  id: string; goalId: string; projectId: string; trigger: GoalTrigger; status: 'ok' | 'error'
  examined: number; missing: number; data: ReportData; fixRunId: string | null; createdAt: string
}

type Row = Record<string, unknown>
const bool = (v: unknown) => v === 1 || v === true || v === '1'
const goalOf = (r: Row): Goal => ({
  id: String(r.id), projectId: String(r.project_id), agentId: String(r.agent_id), title: String(r.title), spec: parseJsonColumn<GoalSpec>(r.spec, { kind: 'validation' }),
  fix: String(r.fix ?? ''), dataset: s(r.dataset), schedule: parseJsonColumn<GoalSchedule | null>(r.schedule, null), events: parseJsonColumn<GoalEvent[]>(r.events, []),
  enabled: bool(r.enabled), mode: r.mode === 'propose' || r.mode === 'act' ? r.mode : 'dry_run', actBy: s(r.act_by), nextCheckAt: s(r.next_check_at), lastCheckedAt: s(r.last_checked_at), pendingSince: s(r.pending_since),
  createdBy: s(r.created_by), createdAt: String(r.created_at), updatedAt: String(r.updated_at),
})
const reportOf = (r: Row): Report => ({
  id: String(r.id), goalId: String(r.goal_id), projectId: String(r.project_id), trigger: r.trigger as GoalTrigger, status: r.status === 'error' ? 'error' : 'ok',
  examined: Number(r.examined ?? 0), missing: Number(r.missing ?? 0),
  data: parseJsonColumn<ReportData>(r.data, { documents: [], truncated: false, plan: null, estimate: null, error: null, dataset: '', ms: 0 }), fixRunId: s(r.fix_run_id), createdAt: String(r.created_at),
})

/** The fields a goal is saved with. */
export interface GoalFields { title: string; spec: GoalSpec; fix: string; dataset: string | null; schedule: GoalSchedule | null; events: GoalEvent[]; enabled: boolean; nextCheckAt: string | null; mode: GoalMode; actBy: string | null }

export class GoalStore {
  readonly db: DatabaseSync
  constructor(db: DatabaseSync) { this.db = db }

  ofAgent(agentId: string): Goal[] {
    return (stmt(this.db, 'SELECT * FROM ai_agent_goals WHERE agent_id = ? ORDER BY created_at, id').all(agentId) as Row[]).map(goalOf)
  }
  /** The goals of a project that are on and listen to an event (the commit listener). */
  listening(projectId: string): Goal[] {
    return (stmt(this.db, "SELECT * FROM ai_agent_goals WHERE project_id = ? AND enabled = 1 AND events <> '[]'").all(projectId) as Row[]).map(goalOf)
  }
  get(projectId: string, id: string): Goal | null {
    const r = stmt(this.db, 'SELECT * FROM ai_agent_goals WHERE project_id = ? AND id = ?').get(projectId, id) as Row | undefined
    return r ? goalOf(r) : null
  }
  insert(projectId: string, agentId: string, f: GoalFields, by: string | null): Goal {
    const id = newId('goal')
    const now = nowIso()
    stmt(this.db, `INSERT INTO ai_agent_goals (id, project_id, agent_id, title, spec, fix, dataset, schedule, events, enabled, next_check_at, created_by, created_at, updated_at, mode, act_by)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, projectId, agentId, f.title, JSON.stringify(f.spec), f.fix, f.dataset, f.schedule ? JSON.stringify(f.schedule) : null,
      JSON.stringify(f.events), f.enabled ? 1 : 0, f.nextCheckAt, by, now, now, f.mode, f.actBy)
    return this.get(projectId, id)!
  }
  update(g: Goal, f: GoalFields): Goal {
    stmt(this.db, `UPDATE ai_agent_goals SET title = ?, spec = ?, fix = ?, dataset = ?, schedule = ?, events = ?, enabled = ?, next_check_at = ?, pending_since = CASE WHEN ? = 1 THEN pending_since ELSE NULL END,
      mode = ?, act_by = ?, updated_at = ? WHERE id = ?`).run(f.title, JSON.stringify(f.spec), f.fix, f.dataset, f.schedule ? JSON.stringify(f.schedule) : null, JSON.stringify(f.events), f.enabled ? 1 : 0, f.nextCheckAt,
      f.enabled ? 1 : 0, f.mode, f.actBy, nowIso(), g.id)
    return this.get(g.projectId, g.id)!
  }
  delete(id: string) { stmt(this.db, 'DELETE FROM ai_agent_goals WHERE id = ?').run(id) }
  countOf(agentId: string): number { return Number((stmt(this.db, 'SELECT COUNT(*) AS n FROM ai_agent_goals WHERE agent_id = ?').get(agentId) as { n: number }).n ?? 0) }

  /** Mark goals as due for a check after an event (the first event since the last check counts). */
  markPending(ids: string[], at: string) {
    for (const id of ids) stmt(this.db, 'UPDATE ai_agent_goals SET pending_since = ? WHERE id = ? AND pending_since IS NULL AND enabled = 1').run(at, id)
  }
  /**
   * Goals that are on and due: their schedule time came, or an event came and the last check is older than `gapSince`.
   * Several processes may ask at once: claim() decides which one checks.
   */
  due(now: string, gapSince: string, limit: number): Goal[] {
    return (stmt(this.db, `SELECT * FROM ai_agent_goals WHERE enabled = 1 AND ((next_check_at IS NOT NULL AND next_check_at <= ?)
      OR (pending_since IS NOT NULL AND (last_checked_at IS NULL OR last_checked_at <= ?))) AND ${notInTrash()} ORDER BY COALESCE(next_check_at, pending_since) LIMIT ?`).all(now, gapSince, limit) as Row[]).map(goalOf)
  }
  /**
   * Take a due goal for one check: moves its next schedule time, clears the event mark and sets the check time, only
   * when nobody did so since it was read (one conditional UPDATE). Returns whether this caller checks it.
   */
  claim(g: Goal, next: string | null, now: string): boolean {
    const r = stmt(this.db, `UPDATE ai_agent_goals SET next_check_at = ?, pending_since = NULL, last_checked_at = ?
      WHERE id = ? AND enabled = 1 AND COALESCE(next_check_at, '') = ? AND COALESCE(pending_since, '') = ? AND COALESCE(last_checked_at, '') = ?`)
      .run(next, now, g.id, g.nextCheckAt ?? '', g.pendingSince ?? '', g.lastCheckedAt ?? '') as { changes?: number | bigint }
    return Number(r.changes ?? 0) === 1
  }
  /** A check that a person or an agent asked for: the time of the check (the event mark is answered too). */
  checked(id: string, now: string) { stmt(this.db, 'UPDATE ai_agent_goals SET last_checked_at = ?, pending_since = NULL WHERE id = ?').run(now, id) }

  // ---------------------------------------------------------------------------------------------- reports
  addReport(r: Omit<Report, 'id' | 'createdAt' | 'fixRunId'>, keep: number): Report {
    const id = newId('grep')
    const now = nowIso()
    stmt(this.db, 'INSERT INTO ai_agent_goal_reports (id, goal_id, project_id, trigger, status, examined, missing, data, created_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(id, r.goalId, r.projectId, r.trigger, r.status, r.examined, r.missing, JSON.stringify(r.data), now)
    // Keep the newest `keep` reports of the goal (and every report whose fixes ran: the run links to it).
    const all = stmt(this.db, 'SELECT id FROM ai_agent_goal_reports WHERE goal_id = ? AND fix_run_id IS NULL ORDER BY created_at DESC, id DESC').all(r.goalId) as Row[]
    for (const o of all.slice(keep)) stmt(this.db, 'DELETE FROM ai_agent_goal_reports WHERE id = ?').run(String(o.id))
    return this.report(r.projectId, id)!
  }
  report(projectId: string, id: string): Report | null {
    const r = stmt(this.db, 'SELECT * FROM ai_agent_goal_reports WHERE project_id = ? AND id = ?').get(projectId, id) as Row | undefined
    return r ? reportOf(r) : null
  }
  /** The newest reports of a goal, newest first. */
  reports(goalId: string, limit: number): Report[] {
    return (stmt(this.db, 'SELECT * FROM ai_agent_goal_reports WHERE goal_id = ? ORDER BY created_at DESC, id DESC LIMIT ?').all(goalId, limit) as Row[]).map(reportOf)
  }
  /** The newest report of each goal of an agent. */
  latest(goalIds: string[]): Map<string, Report> {
    const out = new Map<string, Report>()
    for (const id of goalIds) { const r = this.reports(id, 1)[0]; if (r) out.set(id, r) }
    return out
  }
  /** TES-773: why the goal's mode did not start the fixes after this report's check. */
  setAutoFix(r: Report, autoFix: NonNullable<ReportData['autoFix']>) {
    stmt(this.db, 'UPDATE ai_agent_goal_reports SET data = ? WHERE id = ?').run(JSON.stringify({ ...r.data, autoFix }), r.id)
  }
  setFix(r: Report, runId: string, fix: NonNullable<ReportData['fix']>) {
    stmt(this.db, 'UPDATE ai_agent_goal_reports SET fix_run_id = ?, data = ? WHERE id = ?').run(runId, JSON.stringify({ ...r.data, fix }), r.id)
  }
}
