// TES-894: the automations module's dashboard widget (src/dashboards/registry.ts): failed runs in the period and paused
// automations (automations:read).
import type { DigestBlock } from '../../digest/blocks.ts'
import type { DashboardWidgetDef, WidgetContext } from '../types.ts'
import { FAILED, SCAN, enc, inPeriod, limitOf, nothing, period, pid, rows, settingsOf, span, studioLink } from './shared.ts'

async function automationRuns(ctx: WidgetContext, s: Record<string, unknown>, p: { from: string; to: string }) {
  const [runs, list] = await Promise.all([
    ctx.call<{ runs?: Record<string, any>[] }>({ method: 'GET', path: `/v1/projects/${pid(ctx)}/automation-runs`, query: { status: FAILED.join(','), pageSize: String(SCAN), sort: 'time', order: 'desc' } }),
    ctx.call<{ automations?: Record<string, any>[] }>({ method: 'GET', path: `/v1/projects/${pid(ctx)}/automations` }),
  ])
  const names = new Map((list.automations ?? []).map((a) => [String(a.id), String(a.title || a.id)]))
  const failed = (runs.runs ?? []).filter((r) => !r.dryRun && inPeriod(r.startedAt, p))
  return {
    failed: failed.length,
    runs: failed.slice(0, limitOf(s, 5)).map((r) => ({ id: r.id, automationId: r.automationId, automation: names.get(String(r.automationId)) ?? r.automationId, status: r.status, error: r.error?.message ?? null, startedAt: r.startedAt })),
    paused: (list.automations ?? []).filter((a) => a.enabled && a.paused).map((a) => ({ id: a.id, title: String(a.title || a.id), reason: String(a.paused.message ?? ''), at: a.paused.at })),
  }
}

export const AUTOMATION_WIDGETS: DashboardWidgetDef[] = [
  {
    id: 'automation-runs', before: 'email-delivery', scope: 'project', title: 'Automation runs', category: 'technical', width: 6, inDefault: false,
    description: 'Automation runs that failed or timed out in the period, newest first with their error, and the automations paused because their owner lost a permission.',
    settings: settingsOf({ period: period('7d'), limit: rows(5, 3, 10) }),
    visible: (a) => a.moduleOn('automations') && a.can('automations:read'),
    data: async (ctx, s) => ({ period: s.period ?? '7d', ...(await automationRuns(ctx, s, span(s))) }),
    digest: async (ctx, s, p) => {
      const d = await automationRuns(ctx, s, p)
      // A paused automation is news when it paused in the period; one paused earlier is shown, but never alone.
      const newlyPaused = d.paused.filter((x) => inPeriod(x.at, p))
      if (!d.failed && !newlyPaused.length) return nothing()
      const blocks: DigestBlock[] = [{ kind: 'counts', counts: [{ label: 'Failed runs', value: d.failed }, { label: 'Paused automations', value: d.paused.length }] }]
      if (d.runs.length) blocks.push({ kind: 'list', items: d.runs.map((r) => ({ label: r.automation, text: r.error || (r.status === 'timed_out' ? 'Timed out' : 'Failed'), url: studioLink(ctx, `automations/${enc(r.automationId)}/runs/${enc(r.id)}`) })), more: Math.max(0, d.failed - d.runs.length) })
      if (d.paused.length) blocks.push({ kind: 'list', items: d.paused.slice(0, 5).map((x) => ({ label: 'Paused', text: `${x.title}${x.reason ? `: ${x.reason}` : ''}`, url: studioLink(ctx, `automations/${enc(x.id)}`) })), more: Math.max(0, d.paused.length - 5) })
      return { empty: false, blocks, link: { label: 'Open Automations', url: studioLink(ctx, 'automations') } }
    },
  },
]
