// WS-R (TES-014): pruning old revisions. The history list itself (with optional grouping) is in ./data.ts; the settings
// and the last clean-up are part of GET /v1/projects/:pid/retention (TES-715, HTTP-6).
//   POST /v1/projects/:pid/history/prune    { dryRun?, datasets?, days?, keepLast?, via? } → report   (admin)
import type { App } from '../context.ts'
import type { Http, Helpers } from './shared.ts'
import { SepareError, badRequest } from '../../lib/errors.ts'
import { runRevisionRetention, type RetentionReport } from '../../content/retention.ts'

export function registerHistory(http: Http, app: App, h: Helpers) {
  const { access, need, body, bool } = h

  http.post('/v1/projects/:pid/history/prune', { dryRun: true }, async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    const raw = await body(c)
    const b = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
    const dryRun = bool(c.req.query('dryRun')) || b.dryRun === true
    if (b.datasets !== undefined && (!Array.isArray(b.datasets) || b.datasets.some((d: unknown) => typeof d !== 'string'))) throw badRequest('datasets must be an array of dataset names')
    // A dataset-scoped admin can only prune the datasets it may see.
    if (a.datasets) {
      const outside = ((b.datasets as string[] | undefined) ?? app.admin.datasets(a.projectId).map((d) => d.name)).filter((d) => !a.datasets!.includes(d))
      if (outside.length) throw new SepareError(403, 'forbidden', `You are limited to datasets: ${a.datasets.join(', ')}`, { details: { required: 'dataset scope', datasets: outside }, hint: 'Pass datasets with the ones you may manage' })
    }
    // `via` only labels the report and the audit entry (the CLI and the MCP tool set it).
    const trigger: RetentionReport['trigger'] = b.via === 'cli' || b.via === 'mcp' ? b.via : 'api'
    const report = await runRevisionRetention(app, a.projectId, { dryRun, datasets: b.datasets, days: num(b.days, 'days'), keepLast: num(b.keepLast, 'keepLast'), trigger, access: a })
    return c.json(report)
  })
}

function num(v: unknown, name: string): number | undefined {
  if (v === undefined || v === null) return undefined
  if (typeof v !== 'number' || !Number.isInteger(v)) throw new SepareError(400, 'invalid_history_settings', `${name} must be a whole number`)
  return v
}
