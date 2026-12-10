// TES-551 (M5): the rows of feedback, eval cases and eval runs (migrations 011_ai_feedback.sql, 012_ai_evals.sql).
// Plain SQL; the services decide who may read and write.
import type { DatabaseSync } from 'node:sqlite'
import type { App } from '../../server/context.ts'
import { newId, nowIso } from '../../lib/ids.ts'
import { stmt } from '../../store/sqlite/db.ts'
import type { CaseInput, Check, CheckResult, EvalCase } from './model.ts'
import { parseJsonColumn, str as s, num as n } from '../../lib/json.ts'

type Row = Record<string, unknown>

// ------------------------------------------------------------------------------------------------ feedback
export interface Feedback {
  id: string; projectId: string; target: string; runId: string | null; messageId: string | null; threadId: string | null; agentId: string | null
  principal: string; userId: string | null; rating: 'up' | 'down'; comment: string | null; createdAt: string; updatedAt: string
}
const toFeedback = (r: Row): Feedback => ({
  id: String(r.id), projectId: String(r.project_id), target: String(r.target), runId: s(r.run_id), messageId: s(r.message_id), threadId: s(r.thread_id), agentId: s(r.agent_id),
  principal: String(r.principal), userId: s(r.user_id), rating: r.rating === 'down' ? 'down' : 'up', comment: s(r.comment), createdAt: String(r.created_at), updatedAt: String(r.updated_at),
})

// ------------------------------------------------------------------------------------------------ eval runs
export type EvalVariant = 'current' | 'draft'
export interface CaseResult {
  caseId: string; title: string; agentId: string; variant: EvalVariant; runId: string | null
  /** passed, failed, held (it waited for a person and was stopped), error (the run failed), skipped */
  status: 'passed' | 'failed' | 'held' | 'error' | 'skipped'
  pass: boolean; checks: CheckResult[]; costUsd: number; error?: string | null
  /** TES-769: the start of the answer the checks read (at most 2,000 characters). */
  answer?: string
}
export interface DraftInfo { instructionId: string | null; level: string; slug: string; chars: number; hash: string }
export interface EvalRun {
  id: string; projectId: string; agentId: string | null; status: 'running' | 'succeeded' | 'failed' | 'cancelled'; variants: EvalVariant[]; draft: DraftInfo | null
  judge: boolean; caseIds: string[]; results: CaseResult[]; summary: Record<string, { passed: number; failed: number; held: number; errors: number; total: number; passRate: number | null }> | null
  prefixVersion: string | null; model: string | null; estimateUsd: number | null; costUsd: number; startedBy: string; leaseUntil: string | null; error: string | null; createdAt: string; finishedAt: string | null
}
const toRun = (r: Row): EvalRun => ({
  id: String(r.id), projectId: String(r.project_id), agentId: s(r.agent_id), status: r.status as EvalRun['status'], variants: parseJsonColumn<EvalVariant[]>(r.variants, ['current']), draft: parseJsonColumn<DraftInfo | null>(r.draft, null),
  judge: n(r.judge) === 1, caseIds: parseJsonColumn<string[]>(r.case_ids, []), results: parseJsonColumn<CaseResult[]>(r.results, []), summary: parseJsonColumn(r.summary, null), prefixVersion: s(r.prefix_version), model: s(r.model),
  estimateUsd: r.estimate_usd === null || r.estimate_usd === undefined ? null : Number(r.estimate_usd), costUsd: Math.round(n(r.cost_usd) * 1e6) / 1e6, startedBy: String(r.started_by),
  leaseUntil: s(r.lease_until), error: s(r.error), createdAt: String(r.created_at), finishedAt: s(r.finished_at),
})
const toCase = (r: Row): EvalCase => ({
  id: String(r.id), projectId: String(r.project_id), agentId: String(r.agent_id), title: String(r.title), input: parseJsonColumn<CaseInput>(r.input, { task: '' }), checks: parseJsonColumn<Check[]>(r.checks, []),
  enabled: n(r.enabled) === 1, sourceRunId: s(r.source_run_id), createdBy: s(r.created_by), updatedBy: s(r.updated_by), createdAt: String(r.created_at), updatedAt: String(r.updated_at),
})

export class EvalStore {
  db: DatabaseSync
  constructor(db: DatabaseSync) { this.db = db }

  // feedback
  feedback(projectId: string, target: string, principal: string): Feedback | null {
    const r = stmt(this.db, 'SELECT * FROM ai_feedback WHERE project_id = ? AND target = ? AND principal = ?').get(projectId, target, principal) as Row | undefined
    return r ? toFeedback(r) : null
  }
  upsertFeedback(f: Omit<Feedback, 'id' | 'createdAt' | 'updatedAt'>): Feedback {
    const prev = this.feedback(f.projectId, f.target, f.principal)
    const now = nowIso()
    if (prev) stmt(this.db, 'UPDATE ai_feedback SET rating = ?, comment = ?, updated_at = ? WHERE id = ?').run(f.rating, f.comment, now, prev.id)
    else stmt(this.db, `INSERT INTO ai_feedback (id, project_id, target, run_id, message_id, thread_id, agent_id, principal, user_id, rating, comment, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(newId('afb'), f.projectId, f.target, f.runId, f.messageId, f.threadId, f.agentId, f.principal, f.userId, f.rating, f.comment, now, now)
    return this.feedback(f.projectId, f.target, f.principal)!
  }
  deleteFeedback(projectId: string, target: string, principal: string) { stmt(this.db, 'DELETE FROM ai_feedback WHERE project_id = ? AND target = ? AND principal = ?').run(projectId, target, principal) }
  listFeedback(projectId: string, f: { rating?: string | null; agentId?: string | null; principal?: string | null; threadId?: string | null; runId?: string | null; limit?: number } = {}): Feedback[] {
    const where = ['project_id = ?']; const args: unknown[] = [projectId]
    if (f.rating) { where.push('rating = ?'); args.push(f.rating) }
    if (f.agentId) { where.push('agent_id = ?'); args.push(f.agentId) }
    if (f.principal) { where.push('principal = ?'); args.push(f.principal) }
    if (f.threadId) { where.push('thread_id = ?'); args.push(f.threadId) }
    if (f.runId) { where.push('run_id = ?'); args.push(f.runId) }
    return (stmt(this.db, `SELECT * FROM ai_feedback WHERE ${where.join(' AND ')} ORDER BY updated_at DESC, id LIMIT ?`).all(...(args as never[]), Math.min(f.limit ?? 100, 500)) as Row[]).map(toFeedback)
  }
  feedbackCounts(projectId: string): { up: number; down: number } {
    const rows = stmt(this.db, 'SELECT rating, COUNT(*) AS c FROM ai_feedback WHERE project_id = ? GROUP BY rating').all(projectId) as Row[]
    return { up: n(rows.find((r) => r.rating === 'up')?.c), down: n(rows.find((r) => r.rating === 'down')?.c) }
  }

  // cases
  getCase(id: string): EvalCase | null { const r = stmt(this.db, 'SELECT * FROM ai_eval_cases WHERE id = ?').get(id) as Row | undefined; return r ? toCase(r) : null }
  cases(projectId: string, agentId?: string | null): EvalCase[] {
    return (agentId ? stmt(this.db, 'SELECT * FROM ai_eval_cases WHERE project_id = ? AND agent_id = ? ORDER BY created_at, id').all(projectId, agentId)
      : stmt(this.db, 'SELECT * FROM ai_eval_cases WHERE project_id = ? ORDER BY created_at, id').all(projectId) as Row[]).map((r) => toCase(r as Row))
  }
  countCases(agentId: string): number { return n((stmt(this.db, 'SELECT COUNT(*) AS c FROM ai_eval_cases WHERE agent_id = ?').get(agentId) as Row).c) }
  insertCase(c: { projectId: string; agentId: string; title: string; input: CaseInput; checks: Check[]; enabled: boolean; sourceRunId: string | null; by: string | null }): EvalCase {
    const id = newId('aec'); const now = nowIso()
    stmt(this.db, `INSERT INTO ai_eval_cases (id, project_id, agent_id, title, input, checks, enabled, source_run_id, created_by, updated_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id, c.projectId, c.agentId, c.title, JSON.stringify(c.input), JSON.stringify(c.checks), c.enabled ? 1 : 0, c.sourceRunId, c.by, c.by, now, now)
    return this.getCase(id)!
  }
  updateCase(id: string, c: { agentId: string; title: string; input: CaseInput; checks: Check[]; enabled: boolean; by: string | null }): EvalCase {
    stmt(this.db, 'UPDATE ai_eval_cases SET agent_id = ?, title = ?, input = ?, checks = ?, enabled = ?, updated_by = ?, updated_at = ? WHERE id = ?')
      .run(c.agentId, c.title, JSON.stringify(c.input), JSON.stringify(c.checks), c.enabled ? 1 : 0, c.by, nowIso(), id)
    return this.getCase(id)!
  }
  deleteCase(id: string) { stmt(this.db, 'DELETE FROM ai_eval_cases WHERE id = ?').run(id) }

  // runs
  getRun(id: string): EvalRun | null { const r = stmt(this.db, 'SELECT * FROM ai_eval_runs WHERE id = ?').get(id) as Row | undefined; return r ? toRun(r) : null }
  runs(projectId: string, limit = 50): EvalRun[] {
    return (stmt(this.db, 'SELECT * FROM ai_eval_runs WHERE project_id = ? ORDER BY created_at DESC, id DESC LIMIT ?').all(projectId, Math.min(limit, 200)) as Row[]).map(toRun)
  }
  insertRun(r: { projectId: string; agentId: string | null; variants: EvalVariant[]; draft: DraftInfo | null; judge: boolean; caseIds: string[]; estimateUsd: number | null; startedBy: string; leaseUntil: string }): EvalRun {
    const id = newId('aer')
    stmt(this.db, `INSERT INTO ai_eval_runs (id, project_id, agent_id, status, variants, draft, judge, case_ids, results, estimate_usd, cost_usd, started_by, lease_until, created_at) VALUES (?,?,?,'running',?,?,?,?,'[]',?,0,?,?,?)`)
      .run(id, r.projectId, r.agentId, JSON.stringify(r.variants), r.draft ? JSON.stringify(r.draft) : null, r.judge ? 1 : 0, JSON.stringify(r.caseIds), r.estimateUsd, r.startedBy, r.leaseUntil, nowIso())
    return this.getRun(id)!
  }
  saveProgress(id: string, o: { results: CaseResult[]; costUsd: number; leaseUntil: string; prefixVersion?: string | null; model?: string | null }) {
    stmt(this.db, `UPDATE ai_eval_runs SET results = ?, cost_usd = ?, lease_until = ?, prefix_version = COALESCE(prefix_version, ?), model = COALESCE(model, ?) WHERE id = ? AND status = 'running'`)
      .run(JSON.stringify(o.results), o.costUsd, o.leaseUntil, o.prefixVersion ?? null, o.model ?? null, id)
  }
  finishRun(id: string, status: EvalRun['status'], o: { summary?: EvalRun['summary']; error?: string | null } = {}): boolean {
    return Number(stmt(this.db, `UPDATE ai_eval_runs SET status = ?, summary = COALESCE(?, summary), error = ?, finished_at = ?, lease_until = NULL WHERE id = ? AND status = 'running'`)
      .run(status, o.summary ? JSON.stringify(o.summary) : null, o.error ?? null, nowIso(), id).changes ?? 0) > 0
  }
}

const stores = new WeakMap<App, EvalStore>()
export function evalStore(app: App): EvalStore {
  let x = stores.get(app)
  if (!x) stores.set(app, (x = new EvalStore(app.admin.db)))
  return x
}
