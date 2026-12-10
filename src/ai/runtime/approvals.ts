// TES-551 (M2): held tool calls of background runs (ai_run_approvals). A call the fixed floor or the agent's
// requireApproval holds waits here for a person, shown in Tasks as kind ai_call (src/agent/tasks.ts). An approval is
// bound to the exact call:
//
//   - call_key: the call's place in the run ("<run>:r<round>:<call id>"), unique per run;
//   - args_hash: SHA-256 of the canonical JSON of the arguments; the run runs the call only when the arguments it is
//     about to run hash the same;
//   - single use: the run moves it from approved to used in one conditional UPDATE before it runs the call.
//
// Deciding never runs the call: it wakes the run, and the run runs (or skips) it as its next step, with its access
// checked again then.
import type { DatabaseSync } from 'node:sqlite'
import { createHash, randomUUID } from 'node:crypto'
import { stmt } from '../../store/sqlite/db.ts'
import { nowIso } from '../../lib/ids.ts'
import { stableStringify } from '../../lib/json.ts'

export const APPROVAL_STATUSES = ['pending', 'approved', 'rejected', 'used', 'expired', 'cancelled'] as const
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number]
/** How long a held call waits for a person before it expires (the run then goes on without it). */
export const APPROVAL_TTL_MS = 7 * 86_400_000

export interface RunApproval {
  /** TES-781: '' for a call the instance-scope assistant holds (project_id NULL). */
  id: string; projectId: string; runId: string; agentId: string | null; dataset: string; tool: string; args: Record<string, unknown>; argsHash: string
  callKey: string; summary: string; reason: string; status: ApprovalStatus; comment: string | null; decidedBy: string | null; decidedAt: string | null
  usedAt: string | null; createdAt: string; expiresAt: string
}

/** The hash an approval is bound to: the canonical JSON of the call's arguments. */
export const argsHash = (args: unknown) => createHash('sha256').update(stableStringify(args ?? {})).digest('hex')

type Row = Record<string, unknown>
const s = (v: unknown) => (v === null || v === undefined ? null : String(v))
const toApproval = (r: Row): RunApproval => ({
  id: String(r.id), projectId: s(r.project_id) ?? '', runId: String(r.run_id), agentId: s(r.agent_id), dataset: String(r.dataset), tool: String(r.tool),
  args: (() => { try { return JSON.parse(String(r.args)) as Record<string, unknown> } catch { return {} } })(), argsHash: String(r.args_hash), callKey: String(r.call_key),
  summary: String(r.summary ?? ''), reason: String(r.reason), status: r.status as ApprovalStatus, comment: s(r.comment), decidedBy: s(r.decided_by), decidedAt: s(r.decided_at),
  usedAt: s(r.used_at), createdAt: String(r.created_at), expiresAt: String(r.expires_at),
})

export class RunApprovalStore {
  db: DatabaseSync
  constructor(db: DatabaseSync) { this.db = db }

  /** Hold a call (once per run and call key: a resumed step finds the one it made). */
  hold(a: { projectId: string | null; runId: string; agentId: string | null; dataset: string; tool: string; args: Record<string, unknown>; callKey: string; summary: string; reason: string; ttlMs?: number }): RunApproval {
    const again = this.byKey(a.runId, a.callKey)
    if (again) return again
    const id = `apr_${randomUUID().replace(/-/g, '').slice(0, 20)}`
    const now = nowIso()
    stmt(this.db, `INSERT INTO ai_run_approvals (id, project_id, run_id, agent_id, dataset, tool, args, args_hash, call_key, summary, reason, status, created_at, expires_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,'pending',?,?) ON CONFLICT (run_id, call_key) DO NOTHING`).run(id, a.projectId, a.runId, a.agentId, a.dataset, a.tool, JSON.stringify(a.args),
      argsHash(a.args), a.callKey, a.summary.slice(0, 500), a.reason, now, new Date(Date.now() + (a.ttlMs ?? APPROVAL_TTL_MS)).toISOString())
    return this.byKey(a.runId, a.callKey)!
  }
  get(id: string): RunApproval | null {
    const r = stmt(this.db, 'SELECT * FROM ai_run_approvals WHERE id = ?').get(id) as Row | undefined
    return r ? toApproval(r) : null
  }
  byKey(runId: string, callKey: string): RunApproval | null {
    const r = stmt(this.db, 'SELECT * FROM ai_run_approvals WHERE run_id = ? AND call_key = ?').get(runId, callKey) as Row | undefined
    return r ? toApproval(r) : null
  }
  /** Held calls of a project (newest first), or of one run. */
  list(projectId: string, f: { status?: ApprovalStatus[]; runId?: string; limit?: number } = {}): RunApproval[] {
    const where = ['project_id = ?'], params: unknown[] = [projectId]
    if (f.runId) { where.push('run_id = ?'); params.push(f.runId) }
    if (f.status?.length) { where.push(`status IN (${f.status.map(() => '?').join(',')})`); params.push(...f.status) }
    return (this.db.prepare(`SELECT * FROM ai_run_approvals WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT ?`).all(...(params as never[]), Math.min(f.limit ?? 200, 500)) as Row[]).map(toApproval)
  }
  /** A person's decision: pending → approved | rejected, once. */
  decide(id: string, status: 'approved' | 'rejected', by: string, comment: string | null): boolean {
    return Number(stmt(this.db, "UPDATE ai_run_approvals SET status = ?, decided_by = ?, decided_at = ?, comment = ? WHERE id = ? AND status = 'pending' AND expires_at > ?")
      .run(status, by, nowIso(), comment, id, nowIso()).changes) === 1
  }
  /** The run uses an approval for the call it is about to run: approved → used, once. */
  use(id: string): boolean {
    return Number(stmt(this.db, "UPDATE ai_run_approvals SET status = 'used', used_at = ? WHERE id = ? AND status = 'approved'").run(nowIso(), id).changes) === 1
  }
  /** Pending past their expiry → expired (the run goes on without the call). */
  expire(id: string): boolean {
    return Number(stmt(this.db, "UPDATE ai_run_approvals SET status = 'expired' WHERE id = ? AND status = 'pending' AND expires_at <= ?").run(id, nowIso()).changes) === 1
  }
  /** The run ended: its open calls are cancelled. */
  cancelForRun(runId: string): number {
    return Number(stmt(this.db, "UPDATE ai_run_approvals SET status = 'cancelled' WHERE run_id = ? AND status IN ('pending','approved')").run(runId).changes)
  }
  /** Open calls a person can decide (the Studio badge). */
  pendingCount(projectId: string): number {
    return Number((stmt(this.db, "SELECT COUNT(*) AS n FROM ai_run_approvals WHERE project_id = ? AND status = 'pending' AND expires_at > ?").get(projectId, nowIso()) as Row).n ?? 0)
  }
}

const stores = new WeakMap<DatabaseSync, RunApprovalStore>()
export function runApprovals(db: DatabaseSync): RunApprovalStore {
  let s2 = stores.get(db)
  if (!s2) stores.set(db, (s2 = new RunApprovalStore(db)))
  return s2
}
