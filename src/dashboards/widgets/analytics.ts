// TES-894: the analytics module's dashboard widget (src/dashboards/registry.ts).
import type { DashboardWidgetDef, WidgetContext } from '../types.ts'
import { nearestPeriod, nothing, period, pid, settingsOf, studioLink, withDigest } from './shared.ts'

/** The analytics overview of a period without the Studio's own requests. */
const analyticsOverview = (ctx: WidgetContext, range: string) =>
  ctx.call<Record<string, any>>({ method: 'GET', path: `/v1/projects/${pid(ctx)}/analytics/overview`, query: { range, 'not.source': 'studio' } })

export const ANALYTICS_WIDGETS: DashboardWidgetDef[] = [
  withDigest({
    id: 'api', before: 'activity', scope: 'project', title: 'API traffic', category: 'technical', width: 6,
    description: 'Requests, error rate and p95 latency of the project\'s API (websites, apps and agents, not the Studio), with the change against the period before.',
    settings: settingsOf({ period: period('7d') }),
    visible: (a) => a.moduleOn('analytics') && a.can('analytics:read'),
    data: async (ctx, s) => {
      const r = await analyticsOverview(ctx, String(s.period ?? '7d'))
      return { period: s.period ?? '7d', totals: r.totals ?? null, change: r.change ?? null }
    },
  }, async (ctx, s, p, data) => {
    const d = await data({ ...s, period: nearestPeriod(p.ms) })
    const t = d.totals
    if (!t || !t.requests) return nothing()
    return {
      empty: false,
      blocks: [{ kind: 'counts', counts: [
        { label: 'Requests', value: t.requests, change: d.change?.requests ?? null },
        { label: 'Error rate %', value: Math.round((t.errorRate ?? 0) * 10000) / 100, change: d.change?.errorRate ?? null },
        { label: 'p95 ms', value: Math.round(t.p95 ?? 0), change: d.change?.p95 ?? null },
      ] }],
      link: { label: 'Open Analytics', url: studioLink(ctx, 'analytics') },
    }
  }),
]
