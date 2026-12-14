// TES-551 (M2): the documents a background run writes (ai_run_writes), for revert_ai_run and the run page. An
// in-transaction commit listener: when a write commits inside an AI run's tool call (./scope.ts), each document it
// touched gets one row per run, with its state before the run's first write to it (`before`) and the revision of the
// run's latest write (`last_rev`). The row commits or rolls back with the write itself. TES-772: the same per step
// (ai_run_step_writes), for revert per step.
import type { App } from '../../server/context.ts'
import { stmt } from '../../store/sqlite/db.ts'
import { nowIso } from '../../lib/ids.ts'
import { aiCall } from './scope.ts'

export function installRunWrites(app: App) {
  app.content.listen({ name: 'ai-run-writes', drafts: true, inTransaction: true, run: (ctx, w) => {
    const call = aiCall()
    if (!call || call.projectId !== ctx.project.id) return
    // A run that is gone (retention, a deleted project) records nothing; its writes stand on their own.
    if (!stmt(app.admin.db, 'SELECT 1 AS one FROM ai_runs WHERE id = ?').get(call.runId)) return
    const now = nowIso()
    const put = stmt(app.admin.db, `INSERT INTO ai_run_writes (run_id, project_id, dataset, document_id, doc_type, before, last_rev, first_tx, last_tx, writes, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,1,?,?) ON CONFLICT (run_id, dataset, document_id) DO UPDATE SET last_rev = excluded.last_rev, last_tx = excluded.last_tx,
      writes = ai_run_writes.writes + 1, updated_at = excluded.updated_at`)
    const touched: [string, string | null, string | null][] = [
      ...w.upserts.map((d) => [d._id, String(d._type ?? ''), String(d._rev ?? w.transactionId)] as [string, string, string]),
      ...w.deletes.map((id) => [id, (w.previous?.get(id)?._type as string | undefined) ?? null, null] as [string, string | null, null]),
    ]
    // TES-772: and per step (revert per step): the state before the step's first write, the revision of its last one.
    const step = call.seq === undefined ? null : stmt(app.admin.db, `INSERT INTO ai_run_step_writes (run_id, seq, project_id, dataset, document_id, doc_type, before, rev, tx, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT (run_id, seq, dataset, document_id) DO UPDATE SET rev = excluded.rev, tx = excluded.tx`)
    for (const [id, type, rev] of touched) {
      const before = w.previous?.get(id) ?? null
      put.run(call.runId, ctx.project.id, ctx.ds.name, id, type, before ? JSON.stringify(before) : null, rev, w.transactionId, w.transactionId, now, now)
      step?.run(call.runId, call.seq!, ctx.project.id, ctx.ds.name, id, type, before ? JSON.stringify(before) : null, rev, w.transactionId, now)
    }
    call.writes += touched.length
  } })
}
