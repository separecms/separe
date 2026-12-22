// TES-509: the file moves that wait (files follow the visibility of their documents, src/media/follow.ts). A move
// normally takes a moment; one that stays failed, and a library file of a private document can still be public.
//   GET  /v1/instance/file-moves        what waits: instance admins and `ops` instance tokens (read-only)
//   POST /v1/instance/file-moves/retry  try again now ({ ids?, dryRun? }): instance admins
// The same report is the `file_moves` check of `separe doctor` and Server admin › Health. MCP: get_instance_status { part: "file_moves" },
// MCP call_api on these routes. Guide: docs/guides/access-control/private-content.md#when-a-file-move-fails.
import type { Http, Helpers } from './shared.ts'
import type { App } from '../context.ts'
import { SepareError } from '../../lib/errors.ts'
import { fileFollow } from '../../media/follow.ts'
import { FILE_MOVES_HINT, MAX_ATTEMPTS, fileMoveCheck } from '../../media/follow-jobs.ts'

export function registerFileMoves(http: Http, app: App, h: Helpers) {
  const F = '/v1/instance/file-moves'

  http.get(F, (c) => {
    h.instanceOps(c)
    c.header('Cache-Control', 'no-store')
    const report = fileFollow(app).report()
    const check = fileMoveCheck(report, Date.now())
    return c.json({ status: check.status, message: check.message, ...(check.hint ? { hint: check.hint } : {}), maxAttempts: MAX_ATTEMPTS, ...report })
  })

  http.post(`${F}/retry`, { dryRun: true }, async (c) => {
    h.instanceAdmin(c)
    c.header('Cache-Control', 'no-store')
    const b = await h.body<{ ids?: unknown; dryRun?: unknown }>(c)
    if (b.ids !== undefined && (!Array.isArray(b.ids) || !b.ids.length || b.ids.some((x) => typeof x !== 'string'))) {
      throw new SepareError(400, 'bad_request', 'ids must be a non-empty array of file move ids', { hint: 'Leave ids out to retry every waiting move; the ids are in GET /v1/instance/file-moves' })
    }
    if (b.dryRun !== undefined && typeof b.dryRun !== 'boolean') throw new SepareError(400, 'bad_request', 'dryRun must be true or false')
    const r = await fileFollow(app).retry({ ids: b.ids as string[] | undefined, dryRun: b.dryRun === true })
    if (r.retried) {
      const failed = r.remaining.filter((j) => j.attempts > 0)
      app.activity.record({
        action: 'visibility.files_retried', category: 'media', actor: c.get('principal'), outcome: failed.length ? 'failed' : 'success', target: { type: 'instance', id: 'file-moves' },
        details: { jobs: r.jobs.map((j) => j.id).slice(0, 50), retried: r.retried, done: r.done, failed: failed.length, ...(failed[0]?.error ? { error: failed[0].error } : {}) },
      })
    }
    const failing = r.remaining.some((j) => j.attempts > 0)
    // 2026-12-10: `message` and `status`, the answer of a check's `call` (Server admin › Health shows them).
    const moves = (n: number) => `${n} file move${n === 1 ? '' : 's'}`
    const left = r.dryRun ? 0 : r.remaining.length
    const message = r.dryRun ? (r.jobs.length ? `${moves(r.jobs.length)} would be retried` : 'No file moves are waiting')
      : !r.retried ? 'No file moves are waiting'
      : !left ? `${moves(r.done)} finished`
      : `${moves(left)} ${left === 1 ? 'is' : 'are'} still waiting${r.remaining.find((j) => j.error)?.error ? `: ${r.remaining.find((j) => j.error)!.error}` : '. Run the checks again in a moment'}`
    return c.json({ dryRun: r.dryRun, retried: r.retried, done: r.done, message, status: left ? 'warn' : 'ok', ...(r.dryRun ? { wouldRetry: r.jobs } : { remaining: r.remaining }), ...(failing ? { hint: FILE_MOVES_HINT } : {}) })
  })
}
