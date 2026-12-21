// TES-819: the second batch of project widgets, made for digests first: AI runs, the agents' standing goals,
// automation runs, comments waiting for you, AI spend and email delivery. Each is a dashboard widget too (the catalogue
// of the dashboard builder is the catalogue of digest sections; none is on the default dashboard) with its data
// provider and its digest section. Every one reads the HTTP route the Studio screen reads, as the viewer (ctx.call), so
// the route's checks apply: a section never tells a recipient more than they could open themselves.
//
//   ai-runs            AI runs started in the period (the assistant's and the agents'): failed, waiting and done; a
//                      project admin sees every run, anyone else their own (the route's rule)
//   ai-goals           the custom agents' standing goals whose check in the period found documents to fix (admins)
//   automation-runs    failed runs in the period and paused automations (automations:read)
//   comments-awaiting  open comment threads that wait for your answer (people only)
//   ai-spend           AI spend in the period by feature and agent, against the budget (admins and analytics readers)
//   email-delivery     emails that failed, bounced or were complained about in the period (email:read)
import type { DigestBlock, DigestSectionOut } from '../../digest/blocks.ts'
import type { DashboardWidgetDef, DigestPeriod, WidgetContext } from '../types.ts'
import { enc, limitOf, period, pid, rows, settingsOf, studioLink } from './shared.ts'

const nothing = (): DigestSectionOut => ({ empty: true, blocks: [] })
const inPeriod = (at: unknown, p: Pick<DigestPeriod, 'from' | 'to'>) => typeof at === 'string' && at >= p.from && at <= p.to
const usd = (n: unknown) => `$${(Number(n) || 0).toFixed(2)}`
const PERIOD_MS: Record<string, number> = { '24h': 864e5, '7d': 7 * 864e5, '30d': 30 * 864e5, '90d': 90 * 864e5 }
/** The dashboard's period setting as from/to (the digest passes its own). */
const span = (s: Record<string, unknown>, def = '7d') => {
  const to = Date.now()
  return { from: new Date(to - (PERIOD_MS[String(s.period ?? def)] ?? PERIOD_MS[def])).toISOString(), to: new Date(to).toISOString() }
}
const FAILED = ['failed', 'timed_out']
/** How many runs, automation runs or emails a section reads at most (the counts say how many more there were). */
const SCAN = 200

// ------------------------------------------------------------------------------------------------ AI runs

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

// ------------------------------------------------------------------------------------------------ goals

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

// ------------------------------------------------------------------------------------------------ automations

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

// ------------------------------------------------------------------------------------------------ comments

async function commentsAwaiting(ctx: WidgetContext, s: Record<string, unknown>) {
  const r = await ctx.call<{ threads?: Record<string, any>[]; documents?: Record<string, any>[]; total?: number }>({ method: 'GET', path: `/p/${pid(ctx)}/v1/comments/${enc(ctx.dataset!.name)}`, query: { awaiting: 'me', pageSize: String(limitOf(s, 5)) } })
  return {
    total: r.total ?? (r.threads ?? []).length,
    threads: (r.threads ?? []).map((t) => ({ id: t.id, documentId: t.documentId, documentType: t.documentType, documentTitle: t.documentTitle ?? null, reason: t.waiting?.reason ?? null, author: t.waiting?.author?.name ?? null, excerpt: t.waiting?.excerpt ?? '', at: t.waiting?.at ?? t.lastActivityAt })),
  }
}

// ------------------------------------------------------------------------------------------------ AI spend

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

// ------------------------------------------------------------------------------------------------ email

const UNDELIVERED = ['failed', 'bounced', 'complained']
async function emailDelivery(ctx: WidgetContext, s: Record<string, unknown>, p: { from: string; to: string }) {
  const r = await ctx.call<{ messages?: Record<string, any>[] }>({ method: 'GET', path: `/v1/projects/${pid(ctx)}/email/messages`, query: { status: UNDELIVERED.join(','), page: '1', pageSize: String(SCAN), sort: 'time', order: 'desc' } })
  const bad = (r.messages ?? []).filter((m) => inPeriod(m.createdAt, p))
  // Every message of the period, by status (the log's own counts; recipients stay masked as the route masks them).
  const counts = ctx.app.email.store.counts(ctx.project!.id, p.from)
  const sent = (counts.sent ?? 0) + (counts.delivered ?? 0)
  const by = (st: string) => bad.filter((m) => m.status === st).length
  return {
    sent, failed: by('failed'), bounced: by('bounced'), complained: by('complained'), queued: counts.queued ?? 0,
    messages: bad.slice(0, limitOf(s, 5)).map((m) => ({ id: m.id, status: m.status, subject: String(m.subject ?? ''), to: Array.isArray(m.to) ? m.to.join(', ') : String(m.to ?? ''), error: m.error ? String(m.error.message ?? m.error).slice(0, 200) : null, createdAt: m.createdAt })),
  }
}

// ------------------------------------------------------------------------------------------------ the widgets

export const OPS_WIDGETS: DashboardWidgetDef[] = [
  {
    id: 'ai-runs', scope: 'project', title: 'AI runs', category: 'technical', width: 6, inDefault: false,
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
    id: 'ai-goals', scope: 'project', title: 'Agent goals', category: 'technical', width: 6, inDefault: false,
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
  {
    id: 'automation-runs', scope: 'project', title: 'Automation runs', category: 'technical', width: 6, inDefault: false,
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
  {
    id: 'comments-awaiting', scope: 'project', title: 'Comments waiting for you', category: 'editorial', width: 6, inDefault: false,
    description: 'Open comment threads in this dataset that wait for your answer: you were mentioned and have not written since, or someone replied to a thread you started. People only.',
    settings: settingsOf({ limit: rows(5, 3, 10) }),
    visible: (a) => a.moduleOn('comments') && !!a.person && a.can('content:read'),
    data: (ctx, s) => commentsAwaiting(ctx, s),
    digest: async (ctx, s) => {
      const d = await commentsAwaiting(ctx, s)
      if (!d.total) return nothing()
      return {
        empty: false,
        blocks: [{ kind: 'list', items: d.threads.map((t) => ({ label: [t.author, t.reason === 'reply' ? 'replied' : 'mentioned you', t.documentTitle ? `in ${t.documentTitle}` : null].filter(Boolean).join(' '), text: t.excerpt || 'A comment',
          url: t.documentType && t.documentId ? studioLink(ctx, `content/${enc(t.documentType)}/${enc(String(t.documentId).replace(/^drafts\./, ''))}`) : null })), more: Math.max(0, d.total - d.threads.length) }],
      }
    },
  },
  {
    id: 'ai-spend', scope: 'project', title: 'AI spend', category: 'technical', width: 6, inDefault: false,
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
  {
    id: 'email-delivery', scope: 'project', title: 'Email delivery', category: 'technical', width: 6, inDefault: false,
    description: 'The project\'s emails in the period: how many went out, and the ones that failed, bounced or drew a complaint, newest first with the error (recipients masked as in the email log).',
    settings: settingsOf({ period: period('7d'), limit: rows(5, 3, 10) }),
    visible: (a) => a.can('email:read'),
    data: async (ctx, s) => ({ period: s.period ?? '7d', ...(await emailDelivery(ctx, s, span(s))) }),
    digest: async (ctx, s, p) => {
      const d = await emailDelivery(ctx, s, p)
      const bad = d.failed + d.bounced + d.complained
      if (!bad) return nothing()
      return {
        empty: false,
        blocks: [
          { kind: 'counts', counts: [{ label: 'Sent', value: d.sent }, { label: 'Failed', value: d.failed }, { label: 'Bounced', value: d.bounced }, ...(d.complained ? [{ label: 'Complaints', value: d.complained }] : [])] },
          { kind: 'list', items: d.messages.map((m) => ({ label: `${m.status} · ${m.to}`, text: `${m.subject || '(no subject)'}${m.error ? `: ${m.error}` : ''}`, url: studioLink(ctx, `email/log/${enc(m.id)}`) })), more: Math.max(0, bad - d.messages.length) },
        ],
        link: { label: 'Open the email log', url: studioLink(ctx, 'email') },
      }
    },
  },
]
