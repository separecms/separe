// TES-763 (M3): the records of the knowledge builder (migration 093): builds (knowledge_builds) and the issues they raise
// for people (knowledge_issues; Tasks kind knowledge_issue, src/knowledge/issues.ts). The entries themselves are
// documents (ContentService, releases); these tables only say what a build did and what waits for a person.
import type { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { nowIso } from '../lib/ids.ts'
import { stmt } from '../store/sqlite/db.ts'
import { parseJsonColumn, str as s } from '../lib/json.ts'

export type BuildStatus = 'running' | 'succeeded' | 'failed' | 'cancelled'
export interface BuildRecord {
  id: string; projectId: string; base: string; dataset: string; runId: string | null; releaseId: string | null; status: BuildStatus
  full: boolean; startedBy: string | null; report: unknown; error: { code: string; message: string; hint?: string } | null; costUsd: number
  createdAt: string; finishedAt: string | null
}
export const ISSUE_KINDS = ['conflict', 'gap'] as const
export type IssueKind = (typeof ISSUE_KINDS)[number]
export type IssueStatus = 'open' | 'resolved' | 'dismissed' | 'outdated'
/** One side of a conflict: a value a source states, with the passage it is in. */
export interface IssueValue { value: string; dataset: string; document: string; passage?: string; revision?: string; quote?: string }
export interface IssueData {
  /** conflict: what the sources disagree about ("the longest alt text"). */
  fact?: string
  values?: IssueValue[]
  /** gap: what the sources do not answer. */
  question?: string
  /** The sources of the topic when it was raised (dataset, document, revision). */
  sources?: { dataset: string; document: string; revision?: string }[]
}
export interface IssueResolution {
  /** conflict: the value the entry states. */
  value?: string
  /** The person's reason or note. */
  note?: string
  /** The instruction the resolution saved (dataset level, for the entry type): the next build follows it. */
  instructionId?: string
  /** Why an issue went out of date by itself (the sources agree now, the topic is gone). */
  reason?: string
}
export interface IssueRecord {
  id: string; projectId: string; base: string; dataset: string; buildId: string | null; kind: IssueKind; topic: string; entryId: string | null
  signature: string; title: string; data: IssueData; status: IssueStatus; resolution: IssueResolution | null; decidedBy: string | null
  createdAt: string; decidedAt: string | null
}

type Row = Record<string, unknown>
const toBuild = (r: Row): BuildRecord => ({
  id: String(r.id), projectId: String(r.project_id), base: String(r.base), dataset: String(r.dataset), runId: s(r.run_id), releaseId: s(r.release_id),
  status: r.status as BuildStatus, full: Number(r.full_build) === 1, startedBy: s(r.started_by), report: parseJsonColumn(r.report, null), error: parseJsonColumn(r.error, null),
  costUsd: Math.round(Number(r.cost_usd ?? 0) * 1e6) / 1e6, createdAt: String(r.created_at), finishedAt: s(r.finished_at),
})
const toIssue = (r: Row): IssueRecord => ({
  id: String(r.id), projectId: String(r.project_id), base: String(r.base), dataset: String(r.dataset), buildId: s(r.build_id), kind: r.kind as IssueKind, topic: String(r.topic),
  entryId: s(r.entry_id), signature: String(r.signature), title: String(r.title), data: parseJsonColumn<IssueData>(r.data, {}) ?? {}, status: r.status as IssueStatus,
  resolution: parseJsonColumn<IssueResolution | null>(r.resolution, null), decidedBy: s(r.decided_by), createdAt: String(r.created_at), decidedAt: s(r.decided_at),
})

export class KnowledgeStore {
  db: DatabaseSync
  constructor(db: DatabaseSync) { this.db = db }

  // ------------------------------------------------------------------------------------------------ builds
  createBuild(b: { projectId: string; base: string; dataset: string; runId: string | null; full: boolean; startedBy: string | null }): BuildRecord {
    const id = `kb_${randomUUID().replace(/-/g, '').slice(0, 16)}`
    stmt(this.db, 'INSERT INTO knowledge_builds (id, project_id, base, dataset, run_id, status, full_build, started_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, b.projectId, b.base, b.dataset, b.runId, 'running', b.full ? 1 : 0, b.startedBy, nowIso())
    return this.build(id)!
  }
  build(id: string): BuildRecord | null {
    const r = stmt(this.db, 'SELECT * FROM knowledge_builds WHERE id = ?').get(id) as Row | undefined
    return r ? toBuild(r) : null
  }
  builds(projectId: string, base: string, limit = 20): BuildRecord[] {
    return (stmt(this.db, 'SELECT * FROM knowledge_builds WHERE project_id = ? AND base = ? ORDER BY created_at DESC, id DESC LIMIT ?').all(projectId, base, limit) as Row[]).map(toBuild)
  }
  /** The newest build of a base that wrote a release (the release a next build adds to while it is open). */
  lastWithRelease(projectId: string, base: string): BuildRecord | null {
    const r = stmt(this.db, 'SELECT * FROM knowledge_builds WHERE project_id = ? AND base = ? AND release_id IS NOT NULL ORDER BY created_at DESC, id DESC LIMIT 1').get(projectId, base) as Row | undefined
    return r ? toBuild(r) : null
  }
  setRelease(id: string, releaseId: string) { stmt(this.db, 'UPDATE knowledge_builds SET release_id = ? WHERE id = ?').run(releaseId, id) }
  finishBuild(id: string, status: Exclude<BuildStatus, 'running'>, o: { report?: unknown; error?: BuildRecord['error']; costUsd?: number }) {
    stmt(this.db, 'UPDATE knowledge_builds SET status = ?, report = ?, error = ?, cost_usd = ?, finished_at = ? WHERE id = ? AND status = ?')
      .run(status, o.report === undefined ? null : JSON.stringify(o.report), o.error ? JSON.stringify(o.error) : null, o.costUsd ?? 0, nowIso(), id, 'running')
  }

  // ------------------------------------------------------------------------------------------------ issues
  addIssue(i: Omit<IssueRecord, 'id' | 'status' | 'resolution' | 'decidedBy' | 'createdAt' | 'decidedAt'>): IssueRecord {
    const id = `ki_${randomUUID().replace(/-/g, '').slice(0, 16)}`
    stmt(this.db, 'INSERT INTO knowledge_issues (id, project_id, base, dataset, build_id, kind, topic, entry_id, signature, title, data, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, i.projectId, i.base, i.dataset, i.buildId, i.kind, i.topic, i.entryId, i.signature, i.title.slice(0, 200), JSON.stringify(i.data), 'open', nowIso())
    return this.issue(id)!
  }
  issue(id: string): IssueRecord | null {
    const r = stmt(this.db, 'SELECT * FROM knowledge_issues WHERE id = ?').get(id) as Row | undefined
    return r ? toIssue(r) : null
  }
  /** The issues of a project (newest first): `status` open, closed (every other) or all; `base` one base. */
  issues(projectId: string, o: { status?: 'open' | 'closed' | 'all'; base?: string; limit?: number } = {}): IssueRecord[] {
    const where = ['project_id = ?']
    const args: string[] = [projectId]
    if (o.base) { where.push('base = ?'); args.push(o.base) }
    if (o.status === 'open') where.push("status = 'open'")
    else if (o.status === 'closed') where.push("status <> 'open'")
    return (stmt(this.db, `SELECT * FROM knowledge_issues WHERE ${where.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT ?`).all(...args, o.limit ?? 500) as Row[]).map(toIssue)
  }
  /** Every issue of a base with this signature (a build checks them before it raises one again). */
  bySignature(projectId: string, base: string, signature: string): IssueRecord[] {
    return (stmt(this.db, 'SELECT * FROM knowledge_issues WHERE project_id = ? AND base = ? AND signature = ? ORDER BY created_at DESC').all(projectId, base, signature) as Row[]).map(toIssue)
  }
  /** Move an open issue to a decision (false: it was decided already). */
  decide(id: string, status: Exclude<IssueStatus, 'open'>, by: string | null, resolution: IssueResolution | null): boolean {
    const r = stmt(this.db, "UPDATE knowledge_issues SET status = ?, decided_by = ?, resolution = ?, decided_at = ? WHERE id = ? AND status = 'open'")
      .run(status, by, resolution ? JSON.stringify(resolution) : null, nowIso(), id) as { changes?: number | bigint }
    return Number(r.changes ?? 0) > 0
  }
  /** A resolved issue whose sources no longer disagree (the build archives its instruction). */
  markOutdated(id: string, reason: string) {
    const prev = this.issue(id)
    stmt(this.db, 'UPDATE knowledge_issues SET status = ?, resolution = ?, decided_at = COALESCE(decided_at, ?) WHERE id = ?')
      .run('outdated', JSON.stringify({ ...(prev?.resolution ?? {}), reason }), nowIso(), id)
  }
}

const stores = new WeakMap<DatabaseSync, KnowledgeStore>()
export function knowledgeStore(db: DatabaseSync): KnowledgeStore {
  let s = stores.get(db)
  if (!s) stores.set(db, (s = new KnowledgeStore(db)))
  return s
}
