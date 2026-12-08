// WS-R (TES-014): the last revision-retention run per project (000_baseline.sql).
import type { DatabaseSync } from 'node:sqlite'

export interface RetentionRun { ranAt: string; trigger: string; deleted: number; report: unknown }

export class RetentionRunStore {
  db: DatabaseSync
  constructor(db: DatabaseSync) { this.db = db }

  save(projectId: string, run: RetentionRun) {
    this.db.prepare(`INSERT INTO revision_retention_runs (project_id, ran_at, trigger, deleted, report) VALUES (?,?,?,?,?)
      ON CONFLICT (project_id) DO UPDATE SET ran_at = excluded.ran_at, trigger = excluded.trigger, deleted = excluded.deleted, report = excluded.report`)
      .run(projectId, run.ranAt, run.trigger, run.deleted, JSON.stringify(run.report))
  }

  last(projectId: string): RetentionRun | null {
    const r = this.db.prepare('SELECT ran_at, trigger, deleted, report FROM revision_retention_runs WHERE project_id = ?').get(projectId) as
      { ran_at: string; trigger: string; deleted: number; report: string } | undefined
    return r ? { ranAt: r.ran_at, trigger: r.trigger, deleted: r.deleted, report: JSON.parse(r.report) } : null
  }
}
