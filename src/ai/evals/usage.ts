// TES-551 (M5): cost and prompt-cache use per agent (design §11.4; Settings › AI › Activity, by agent; MCP get_ai_usage { by: "agent" }). From the AI log
// (ai_calls: agent_id, tokens, tokens_cached, cost) and the runs (ai_runs). Calls without an agent (AI actions outside
// the actions agent, translation, plugins) are grouped by their feature. Cache numbers are the provider's: input tokens
// served from its prompt cache (tokens_cached); providers without a cache report none.
import type { App } from '../../server/context.ts'
import { SepareError } from '../../lib/errors.ts'
import { stmt } from '../../store/sqlite/db.ts'
import { listAgents } from '../agents.ts'

export interface UsagePeriod { days?: unknown; from?: unknown; to?: unknown }

export function periodOf(q: UsagePeriod): { from: string; to: string | null } {
  if (typeof q.from === 'string' && q.from) {
    const f = Date.parse(q.from)
    if (!Number.isFinite(f)) throw new SepareError(400, 'bad_request', 'from must be an ISO date or date-time')
    const t = typeof q.to === 'string' && q.to ? Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(q.to) ? `${q.to}T23:59:59.999Z` : q.to) : NaN
    return { from: new Date(f).toISOString(), to: Number.isFinite(t) ? new Date(t).toISOString() : null }
  }
  const days = q.days === undefined || q.days === null || q.days === '' ? 30 : Number(q.days)
  if (!Number.isInteger(days) || days < 1 || days > 3650) throw new SepareError(400, 'bad_request', 'days must be 1 to 3650')
  return { from: new Date(Date.now() - days * 86_400_000).toISOString(), to: null }
}

const num = (v: unknown) => Number(v ?? 0) || 0
const round = (x: number, d = 6) => Math.round(x * 10 ** d) / 10 ** d

/** The project's AI use per agent (and per feature for calls without one), most expensive first. */
export function usageByAgent(app: App, projectId: string, q: UsagePeriod = {}) {
  const p = periodOf(q)
  const db = app.admin.db
  const to = p.to ?? '9999'
  const rows = stmt(db, `SELECT agent_id, CASE WHEN agent_id IS NULL THEN feature ELSE NULL END AS feature, COUNT(*) AS calls, SUM(tokens_in) AS tin, SUM(tokens_out) AS tout, SUM(tokens_cached) AS tcached,
    SUM(CASE WHEN tokens_cached > 0 THEN 1 ELSE 0 END) AS hits, SUM(COALESCE(cost_usd, 0)) AS cost, SUM(CASE WHEN status = 'ok' THEN 0 ELSE 1 END) AS failed
    FROM ai_calls WHERE project_id = ? AND ts >= ? AND ts <= ? GROUP BY agent_id, CASE WHEN agent_id IS NULL THEN feature ELSE NULL END`).all(projectId, p.from, to) as Record<string, unknown>[]
  const runs = new Map((stmt(db, `SELECT agent_id, COUNT(*) AS runs, SUM(cost_usd) AS cost, SUM(CASE WHEN dry_run = 1 THEN 1 ELSE 0 END) AS dry FROM ai_runs WHERE project_id = ? AND agent_id IS NOT NULL AND created_at >= ? AND created_at <= ? GROUP BY agent_id`)
    .all(projectId, p.from, to) as Record<string, unknown>[]).map((r) => [String(r.agent_id), { runs: num(r.runs), cost: num(r.cost), dry: num(r.dry) }]))
  const agents = new Map(listAgents(app, projectId).map((a) => [a.id, a]))
  const out = rows.map((r) => {
    const id = r.agent_id ? String(r.agent_id) : null
    const a = id ? agents.get(id) : null
    const tin = num(r.tin), cached = num(r.tcached), calls = num(r.calls), cost = num(r.cost)
    const rr = id ? runs.get(id) : undefined
    return {
      key: id ?? `feature:${String(r.feature)}`, agent: id ? { id, slug: a?.slug ?? null, name: a?.name ?? 'Deleted agent', kind: a?.kind ?? null } : null, feature: id ? null : String(r.feature),
      calls, failed: num(r.failed), tokensIn: tin, tokensOut: num(r.tout), tokensCached: cached, cacheHitCalls: num(r.hits), cacheRatio: tin > 0 ? round(cached / tin, 4) : null,
      costUsd: round(cost), avgCallUsd: calls ? round(cost / calls) : null, runs: rr?.runs ?? null, dryRuns: rr?.dry ?? null, avgRunUsd: rr && rr.runs ? round(rr.cost / rr.runs) : null,
    }
  }).sort((a, b) => b.costUsd - a.costUsd || b.calls - a.calls)
  const total = out.reduce((t, r) => ({ calls: t.calls + r.calls, tokensIn: t.tokensIn + r.tokensIn, tokensCached: t.tokensCached + r.tokensCached, costUsd: round(t.costUsd + r.costUsd) }), { calls: 0, tokensIn: 0, tokensCached: 0, costUsd: 0 })
  return {
    from: p.from, to: p.to, agents: out,
    totals: { ...total, cacheRatio: total.tokensIn > 0 ? round(total.tokensCached / total.tokensIn, 4) : null },
    // Whether any provider reported cached input tokens in the period (the Studio shows the cache columns then).
    cache: { reported: out.some((r) => r.tokensCached > 0) },
  }
}
