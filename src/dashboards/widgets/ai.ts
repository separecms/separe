// TES-894: the dashboard widgets of the ai and agents modules (src/dashboards/registry.ts).
//   ai-runs         AI runs started in the period (the assistant's and the agents'): failed, waiting and done; a project
//                   admin sees every run, anyone else their own (the route's rule)
//   ai-spend        AI spend in the period by feature and agent, against the budget (admins and analytics readers)
//   agent-activity  the agents' background runs in the period
//   ai-goals        the custom agents' standing goals whose check in the period found documents to fix (admins)
import type { DigestBlock } from '../../digest/blocks.ts'
import type { DashboardWidgetDef, WidgetContext } from '../types.ts'
import { FAILED, PERIOD_MS, SCAN, enc, inPeriod, limitOf, nearestPeriod, nothing, period, pid, rows, settingsOf, span, studioLink, usd, withDigest } from './shared.ts'

async function aiRuns(ctx: WidgetContext, s: Record<string, unknown>, p: { from: string; to: string }) {
  const limit = limitOf(s, 5)
  const r = await ctx.call<{ runs?: Record<string, any>[] }>({ method: 'GET', path: `/v1/projects/${pid(ctx)}/ai/runs`, query: { from: p.from, to: p.to, limit: String(SCAN) } })
  const runs = r.runs ?? []
  const count = (...st: string[]) => runs.filter((x) => st.includes(x.status)).length
  // The runs that need a look first (failed, then waiting for a person), with their report line (one call: at most 50).
  const flagged = runs.filter((x) => FAILED.includes(x.status) || x.status === 'waiting').slice(0, limit)
  let lines = new Map<string, string>()
  if (flagged.length) {
    const rep = await ctx.call<{ runs?: Record<string, any>[] }>({ method: 'GET', path: `/v1/projects/${pid(ctx)}/ai/runs`, query: { from: p.from, to: p.to, limit: '50', report: '1' } }).catch(() => null)
    lines = new Map((rep?.runs ?? []).map((x) => [String(x.id), String(x.report?.line ?? '')]))
  }
  return {
    total: runs.length, succeeded: count('succeeded'), failed: count(...FAILED), waiting: count('waiting'), running: count('queued', 'running'),
    costUsd: Math.round(runs.reduce((n, x) => n + (Number(x.costUsd) || 0), 0) * 100) / 100,
    flagged: flagged.map((x) => ({ id: x.id, status: x.status, stopped: x.stopped?.limit ?? null, agent: x.agent?.name ?? null, report: lines.get(String(x.id)) || null, createdAt: x.createdAt })),
  }
}

async function aiSpend(ctx: WidgetContext, p: { from: string; to: string }) {
  const u = await ctx.call<Record<string, any>>({ method: 'GET', path: `/v1/projects/${pid(ctx)}/ai/usage`, query: { from: p.from, to: p.to, compare: 'previous' } })
  const total = u.total ?? {}
  const prev = u.previous?.total ?? null
  const b = u.budget ?? null
  return {
    calls: Number(total.calls) || 0, costUsd: Number(total.costUsd) || 0, errors: Number(total.errors) || 0,
    previousCostUsd: prev ? Number(prev.costUsd) || 0 : null,
    byFeature: ((u.byFeature ?? []) as Record<string, any>[]).slice(0, 5).map((f) => ({ feature: String(f.feature), costUsd: Number(f.costUsd) || 0, calls: Number(f.calls) || 0 })),
    byAgent: ((u.byAgent ?? []) as Record<string, any>[]).slice(0, 5).map((a) => ({ name: String(a.name || a.slug || a.agentId), costUsd: Number(a.costUsd) || 0, calls: Number(a.calls) || 0 })),
    budget: b ? { period: b.period, spentUsd: b.spentUsd, limitUsd: b.limitUsd, over: !!b.over, resetsAt: b.resetsAt } : null,
  }
}

async function aiGoals(ctx: WidgetContext, p: { from: string; to: string }) {
  const r = await ctx.call<{ agents?: Record<string, any>[] }>({ method: 'GET', path: `/v1/projects/${pid(ctx)}/ai/agents` })
  const custom = (r.agents ?? []).filter((a) => a.kind === 'custom')
  const out: { agent: string; agentSlug: string; goal: string; missing: number; examined: number; status: string; fixRunId: string | null; at: string; sample: string[] }[] = []
  let checked = 0
  for (const a of custom.slice(0, 20)) {
    const g = await ctx.call<{ goals?: Record<string, any>[] }>({ method: 'GET', path: `/v1/projects/${pid(ctx)}/ai/agents/${enc(a.id)}/goals` }).catch(() => null)
    for (const goal of g?.goals ?? []) {
      const rep = goal.lastReport
      if (!rep || !inPeriod(rep.createdAt, p)) continue
      checked++
      if (rep.status !== 'error' && !(rep.missing > 0)) continue
      out.push({ agent: String(a.name), agentSlug: String(a.slug ?? a.id), goal: String(goal.title), missing: Number(rep.missing) || 0, examined: Number(rep.examined) || 0, status: rep.status, fixRunId: rep.fixRunId ?? null, at: rep.createdAt,
        sample: (rep.sample ?? []).slice(0, 3).map((d: Record<string, any>) => String(d.title || d.id)) })
    }
  }
  return { checked, needWork: out.sort((a, b) => b.missing - a.missing) }
}

export const AI_WIDGETS: DashboardWidgetDef[] = [
  {
    id: 'ai-runs', before: 'email-delivery', scope: 'project', title: 'AI runs', category: 'technical', width: 6, inDefault: false,
    description: 'AI runs started in the period (the assistant\'s and the agents\'): done, failed and waiting for a person, the ones that need a look with their report line, and what they cost. Project admins see every run, others their own.',
    settings: settingsOf({ period: period('7d'), limit: rows(5, 3, 10) }),
    visible: (a) => a.moduleOn('ai') && a.can('content:read'),
    data: async (ctx, s) => ({ period: s.period ?? '7d', ...(await aiRuns(ctx, s, span(s))) }),
    digest: async (ctx, s, p) => {
      const d = await aiRuns(ctx, s, p)
      if (!d.total) return nothing()
      const blocks: DigestBlock[] = [{ kind: 'counts', counts: [{ label: 'Done', value: d.succeeded }, { label: 'Failed', value: d.failed }, { label: 'Waiting for a person', value: d.waiting }] }]
      if (d.flagged.length) blocks.push({ kind: 'list', items: d.flagged.map((r) => ({ label: [r.agent ?? 'Assistant', r.status === 'waiting' ? 'waiting' : r.stopped ? 'not finished' : 'failed'].join(' · '), text: r.report || 'A run', url: studioLink(ctx, `settings/ai/calls/${enc(r.id)}`) })), more: Math.max(0, d.failed + d.waiting - d.flagged.length) })
      if (d.costUsd > 0) blocks.push({ kind: 'rows', rows: [{ label: 'Cost of these runs', value: usd(d.costUsd) }] })
      return { empty: false, blocks, link: { label: 'Open the runs', url: studioLink(ctx, 'settings/ai/calls?show=runs') } }
    },
  },
  {
    id: 'ai-spend', before: 'email-delivery', scope: 'project', title: 'AI spend', category: 'technical', width: 6, inDefault: false,
    description: 'What AI cost in the period, against the period before, by feature and by agent, and the project\'s budget (spent, limit, over). Project admins and analytics readers.',
    settings: settingsOf({ period: period('7d') }),
    visible: (a) => a.moduleOn('ai') && (a.can('admin') || a.can('analytics:read')),
    data: async (ctx, s) => ({ period: s.period ?? '7d', ...(await aiSpend(ctx, span(s))) }),
    digest: async (ctx, _s, p) => {
      const d = await aiSpend(ctx, p)
      if (!d.calls && !d.budget?.over) return nothing()
      const change = d.previousCostUsd ? (d.costUsd - d.previousCostUsd) / d.previousCostUsd : null
      const blocks: DigestBlock[] = [{ kind: 'counts', counts: [{ label: 'AI calls', value: d.calls }, { label: 'Cost (USD)', value: Math.round(d.costUsd * 100) / 100, change }] }]
      const rows = [
        ...d.byFeature.filter((f) => f.costUsd > 0).slice(0, 3).map((f) => ({ label: f.feature, value: `${usd(f.costUsd)} (${f.calls} calls)` })),
        ...d.byAgent.filter((a) => a.costUsd > 0).slice(0, 3).map((a) => ({ label: `Agent ${a.name}`, value: usd(a.costUsd) })),
        ...(d.budget?.limitUsd ? [{ label: `Budget this ${d.budget.period}`, value: `${usd(d.budget.spentUsd)} of ${usd(d.budget.limitUsd)}${d.budget.over ? ' (over: AI is stopped until it resets)' : ''}` }] : []),
      ]
      if (rows.length) blocks.push({ kind: 'rows', rows })
      return { empty: false, blocks, link: { label: 'Open AI usage', url: studioLink(ctx, 'settings/ai/usage') } }
    },
  },
]

export const AGENT_WIDGETS: DashboardWidgetDef[] = [
  withDigest({
    id: 'agent-activity', before: 'email-delivery', scope: 'project', title: 'AI agents', category: 'technical', width: 6, inDefault: false,
    description: 'The agents\' background runs in the period: done, failed and waiting for approval, the last 3 runs, and (for project admins and analytics readers) the AI spend against the budget.',
    settings: settingsOf({ period: period('7d') }),
    visible: (a) => a.moduleOn('agents') && a.can('content:read'),
    data: async (ctx, s) => {
      const p = String(s.period ?? '7d')
      const since = new Date(Date.now() - (PERIOD_MS[p] ?? PERIOD_MS['7d'])).toISOString()
      const r = await ctx.call<{ runs?: Record<string, any>[] }>({ method: 'GET', path: `/v1/projects/${pid(ctx)}/ai/runs`, query: { kind: 'background', limit: '200' } })
      const runs = (r.runs ?? []).filter((x) => String(x.createdAt ?? '') >= since)
      const count = (...st: string[]) => runs.filter((x) => st.includes(x.status)).length
      let budget: Record<string, unknown> | null = null
      if (ctx.access.can('admin') || ctx.access.can('analytics:read')) {
        const u = await ctx.call<{ budget?: Record<string, any> }>({ method: 'GET', path: `/v1/projects/${pid(ctx)}/ai/usage` }).catch(() => null)
        if (u?.budget) budget = { period: u.budget.period, spentUsd: u.budget.spentUsd, limitUsd: u.budget.limitUsd, over: !!u.budget.over }
      }
      return {
        period: p, total: runs.length, done: count('succeeded'), failed: count('failed', 'timed_out'), waiting: count('waiting'), running: count('queued', 'running'),
        last: runs.slice(0, 3).map((x) => ({ id: x.id, status: x.status, stopped: x.stopped?.limit ?? null, agent: x.agent?.name ?? null, task: typeof x.task === 'string' ? x.task.slice(0, 120) : null, createdAt: x.createdAt, costUsd: x.costUsd ?? 0 })),
        budget,
      }
    },
  }, async (ctx, s, p, data) => {
    const d = await data({ ...s, period: nearestPeriod(p.ms) })
    if (!d.total) return nothing()
    const blocks: DigestBlock[] = [{ kind: 'counts', counts: [{ label: 'Done', value: d.done }, { label: 'Failed', value: d.failed }, { label: 'Waiting for approval', value: d.waiting }] }]
    if (d.last.length) blocks.push({ kind: 'list', items: (d.last as Record<string, any>[]).map((r) => ({ label: [r.agent, r.status].filter(Boolean).join(' · '), text: String(r.task || 'A run') })) })
    if (d.budget) blocks.push({ kind: 'rows', rows: [{ label: `AI spend this ${d.budget.period ?? 'period'}`, value: `$${Number(d.budget.spentUsd ?? 0).toFixed(2)}${d.budget.limitUsd ? ` of $${Number(d.budget.limitUsd).toFixed(2)}` : ''}${d.budget.over ? ' (over the budget)' : ''}` }] })
    return { empty: false, blocks, link: { label: 'Open the agents', url: studioLink(ctx, 'settings/ai/agents') } }
  }),
  {
    id: 'ai-goals', before: 'email-delivery', scope: 'project', title: 'Agent goals', category: 'technical', width: 6, inDefault: false,
    description: 'The custom agents\' standing goals checked in the period whose report found documents to fix (or whose check failed), the most first, with a few of the documents. Project admins, the agents module on.',
    settings: settingsOf({ period: period('7d') }),
    visible: (a) => a.moduleOn('agents') && a.can('admin'),
    data: async (ctx, s) => ({ period: s.period ?? '7d', ...(await aiGoals(ctx, span(s))) }),
    digest: async (ctx, _s, p) => {
      const d = await aiGoals(ctx, p)
      if (!d.needWork.length) return nothing()
      return {
        empty: false,
        blocks: [
          { kind: 'counts', counts: [{ label: 'Goals checked', value: d.checked }, { label: 'Need work', value: d.needWork.length }] },
          { kind: 'list', items: d.needWork.slice(0, 8).map((g) => ({ label: `${g.agent} · ${g.status === 'error' ? 'check failed' : `${g.missing} of ${g.examined} to fix${g.fixRunId ? ', fixes started' : ''}`}`, text: g.sample.length ? `${g.goal}: ${g.sample.join(', ')}` : g.goal, url: studioLink(ctx, `settings/ai/agents/${enc(g.agentSlug)}`) })), more: Math.max(0, d.needWork.length - 8) },
        ],
        link: { label: 'Open the agents', url: studioLink(ctx, 'settings/ai/agents') },
      }
    },
  },
]
