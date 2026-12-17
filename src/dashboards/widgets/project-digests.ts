// TES-819: the digest adapters of the project widgets: what each widget tells in a digest section (src/digest/), for
// one recipient and period. Each one reads the widget's own data provider (`data`, so the route checks and the
// recipient's access apply exactly as on the dashboard) and turns it into email-safe blocks (src/digest/blocks.ts).
// A widget without an adapter here is not a digest source (Getting started, Quick links, Website, View: they say
// nothing about a period). ./project.ts attaches them to PROJECT_WIDGETS, so the dashboard's catalogue is the
// digest's catalogue too.
import type { DigestBlock, DigestSectionOut } from '../../digest/blocks.ts'
import type { DigestPeriod, WidgetContext } from '../types.ts'
import { enc, limitOf, nearestPeriod, studioLink } from './shared.ts'

type Data = (settings: Record<string, unknown>) => Promise<any>
export type ProjectDigest = (ctx: WidgetContext, settings: Record<string, unknown>, period: DigestPeriod, data: Data) => Promise<DigestSectionOut> | DigestSectionOut

const inPeriod = (at: unknown, p: DigestPeriod) => typeof at === 'string' && at >= p.from && at <= p.to
const nothing = (): DigestSectionOut => ({ empty: true, blocks: [] })
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const docPath = (type: string, id: string) => `content/${enc(type)}/${enc(id)}`

export const PROJECT_DIGESTS: Record<string, ProjectDigest> = {
  tasks: async (ctx, s, _p, data) => {
    const d = await data(s)
    if (!d.waiting) return nothing()
    return {
      empty: false,
      blocks: [
        { kind: 'counts', counts: [{ label: 'Waiting for you', value: d.waiting }] },
        { kind: 'list', items: (d.tasks as Record<string, any>[]).map((t) => ({ label: t.count > 1 ? plural(t.count, 'task') : undefined, text: String(t.title || t.summary || 'A task'), url: studioLink(ctx, `tasks/${enc(t.id)}`) })),
          more: Math.max(0, d.waiting - d.tasks.length) },
      ],
      link: { label: 'Open Tasks', url: studioLink(ctx, 'tasks') },
    }
  },
  'recently-edited': async (ctx, s, p, data) => {
    const limit = limitOf(s, 8)
    const d = await data({ ...s, limit: Math.min(20, limit * 3) })
    const docs = (d.documents as Record<string, any>[]).filter((x) => inPeriod(x.updatedAt, p))
    if (!docs.length) return nothing()
    const word = { published: 'Published', draft: 'Draft', changed: 'Changed' } as Record<string, string>
    return {
      empty: false,
      blocks: [{ kind: 'list', items: docs.slice(0, limit).map((x) => ({ label: `${x.typeTitle} · ${word[x.status] ?? x.status}`, text: String(x.title), url: studioLink(ctx, docPath(x.type, x.id)) })), more: Math.max(0, docs.length - limit) }],
    }
  },
  'publish-blockers': async (ctx, s, _p, data) => {
    const d = await data(s)
    if (!d.total) return nothing()
    return {
      empty: false,
      blocks: [
        { kind: 'counts', counts: [{ label: 'Cannot be published', value: d.total }] },
        { kind: 'list', items: (d.documents as Record<string, any>[]).map((x) => ({ text: String(x.title || x.id), url: x.type && x.id ? studioLink(ctx, docPath(x.type, String(x.id).replace(/^drafts\./, ''))) : null })), more: Math.max(0, d.total - d.documents.length) },
      ],
    }
  },
  submissions: async (ctx, s, _p, data) => {
    // New submissions (the first status of each form) wait for someone; never a field value (personal data stays in the Studio).
    const d = await data(s)
    const forms = (d.forms as Record<string, any>[]).filter((f) => f.unread > 0)
    if (!forms.length) return nothing()
    return {
      empty: false,
      blocks: [{ kind: 'counts', counts: forms.slice(0, 6).map((f) => ({ label: `New in ${f.title}`, value: f.unread })) }],
      link: { label: 'Open Submissions', url: studioLink(ctx, `submissions/${enc(forms[0].type)}`) },
    }
  },
  api: async (ctx, s, p, data) => {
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
  },
  // TES-819: a reader of the log (activity:read) gets every event; a reader of the content only the content changes
  // they may read (view=content: their datasets, types and documents, names instead of emails), linked to the documents.
  activity: async (ctx, s, p) => {
    const limit = limitOf(s, 10)
    const actions = Array.isArray(s.action) && s.action.length ? (s.action as string[]).join(',') : undefined
    const full = ctx.access.can('activity:read')
    const r = await ctx.call<{ events?: Record<string, any>[]; total?: number }>({ method: 'GET', path: `/v1/projects/${enc(ctx.project!.id)}/activity`,
      query: { from: p.from, to: p.to, page: 1, pageSize: limit, sort: 'time', order: 'desc', ...(actions ? { action: actions } : {}), ...(full ? {} : { view: 'content' }) } })
    const items = r.events ?? []
    if (!items.length) return nothing()
    const urlOf = (e: Record<string, any>) => (full ? studioLink(ctx, `activity/${enc(e.id)}`)
      : e.target?.type === 'document' && e.target.id && e.docType ? studioLink(ctx, docPath(String(e.docType), String(e.target.id))) : undefined)
    return {
      empty: false,
      blocks: [{ kind: 'list', items: items.map((e) => ({ label: [e.actor?.label, e.docType].filter(Boolean).join(' · ') || undefined, text: String(e.summary || e.action), url: urlOf(e) })),
        more: Math.max(0, (r.total ?? items.length) - items.length) }],
      ...(full ? { link: { label: 'Open Activity', url: studioLink(ctx, 'activity') } } : {}),
    }
  },
  health: async (ctx, s, _p, data) => {
    const d = await data(s)
    const issues = (d.issues ?? []) as Record<string, any>[]
    if (!issues.length) return nothing()
    return { empty: false, blocks: [{ kind: 'rows', rows: issues.map((i) => ({ label: String(i.title), value: String(i.detail ?? '') })) }], link: { label: 'Open the project', url: studioLink(ctx) } }
  },
  backups: async (ctx, s, _p, data) => {
    const d = await data(s)
    if (!d.enabled || !d.failing) return nothing() // only news: a schedule whose last run failed
    return {
      empty: false,
      blocks: [{ kind: 'rows', rows: (d.schedules as Record<string, any>[]).filter((x) => x.enabled && x.lastStatus === 'error').map((x) => ({ label: String(x.name), value: `The last run failed${x.lastError ? `: ${x.lastError}` : ''}` })) }],
      link: { label: 'Open Backups', url: studioLink(ctx, 'settings/data/backups') },
    }
  },
  'webhook-deliveries': async (ctx, s, p, data) => {
    const d = await data(s)
    const failed = (d.deliveries as Record<string, any>[]).filter((x) => x.status === 'failed' && inPeriod(x.createdAt, p))
    if (!failed.length) return nothing()
    return {
      empty: false,
      blocks: [{ kind: 'list', items: failed.map((x) => ({ label: x.webhookName ?? 'Webhook', text: `A delivery failed${x.lastStatus ? ` (HTTP ${x.lastStatus})` : ''}` })) }],
      link: { label: 'Open Webhooks', url: studioLink(ctx, 'settings/api/webhooks') },
    }
  },
  'content-stats': async (ctx, s, p, data) => {
    const d = await data({ ...s, period: nearestPeriod(p.ms) })
    const types = (d.types as Record<string, any>[]).filter((t) => t.created > 0)
    if (!types.length) return nothing()
    return { empty: false, blocks: [{ kind: 'counts', counts: types.map((t) => ({ label: `New ${t.title}`, value: t.created, change: t.change })) }] }
  },
  upcoming: async (ctx, s, _p, data) => {
    const d = await data(s)
    const entries = d.entries as Record<string, any>[]
    if (!entries.length) return nothing()
    const word = { publish: 'Publishes', unpublish: 'Unpublishes', release: 'Release', planned: 'Planned' } as Record<string, string>
    return {
      empty: false,
      blocks: [{ kind: 'list', items: entries.map((e) => ({ label: `${word[e.kind] ?? e.kind} · ${String(e.date ?? e.at ?? '').slice(0, 10)}`, text: String(e.title), url: e.documentId && e.type ? studioLink(ctx, docPath(e.type, e.documentId)) : null })),
        more: Math.max(0, (d.total ?? entries.length) - entries.length) }],
      link: { label: 'Open the calendar', url: studioLink(ctx, 'calendar') },
    }
  },
  'comments-for-you': async (ctx, s, _p, data) => {
    const d = await data(s)
    const list = d.notifications as Record<string, any>[]
    if (!list.length) return nothing()
    return {
      empty: false,
      blocks: [{ kind: 'list', items: list.map((n) => ({ label: [n.author, n.reason === 'reply' ? 'replied' : 'mentioned you'].filter(Boolean).join(' '), text: String(n.excerpt || n.document?.title || 'A comment'),
        url: n.document?.type && n.document?.id ? studioLink(ctx, docPath(n.document.type, n.document.id)) : null })), more: Math.max(0, (d.unread ?? 0) - list.length) }],
    }
  },
  knowledge: async (ctx, s, _p, data) => {
    const d = await data(s)
    const stale = (d.bases as Record<string, any>[]).filter((b) => b.stale > 0)
    if (!stale.length) return nothing()
    return { empty: false, blocks: [{ kind: 'rows', rows: stale.map((b) => ({ label: String(b.name), value: `${plural(b.stale, 'entry', 'entries')} whose sources changed` })) }], link: { label: 'Open Knowledge', url: studioLink(ctx, 'knowledge') } }
  },
  'agent-activity': async (ctx, s, p, data) => {
    const d = await data({ ...s, period: nearestPeriod(p.ms) })
    if (!d.total) return nothing()
    const blocks: DigestBlock[] = [{ kind: 'counts', counts: [{ label: 'Done', value: d.done }, { label: 'Failed', value: d.failed }, { label: 'Waiting for approval', value: d.waiting }] }]
    if (d.last.length) blocks.push({ kind: 'list', items: (d.last as Record<string, any>[]).map((r) => ({ label: [r.agent, r.status].filter(Boolean).join(' · '), text: String(r.task || 'A run') })) })
    if (d.budget) blocks.push({ kind: 'rows', rows: [{ label: `AI spend this ${d.budget.period ?? 'period'}`, value: `$${Number(d.budget.spentUsd ?? 0).toFixed(2)}${d.budget.limitUsd ? ` of $${Number(d.budget.limitUsd).toFixed(2)}` : ''}${d.budget.over ? ' (over the budget)' : ''}` }] })
    return { empty: false, blocks, link: { label: 'Open the agents', url: studioLink(ctx, 'settings/ai/agents') } }
  },
  query: async (ctx, s, _p, data) => {
    const display = s.display === 'list' || s.display === 'table' ? 'list' : 'number'
    const d = await data({ ...s, display })
    if (!d.total) return nothing()
    const blocks: DigestBlock[] = [{ kind: 'counts', counts: [{ label: String(d.view?.name ?? 'Documents'), value: d.total }] }]
    if (display === 'list') blocks.push({ kind: 'list', items: (d.rows as Record<string, any>[]).map((r) => ({ text: String(r.title || r.id), url: d.view?.type ? studioLink(ctx, docPath(d.view.type, r.id)) : null })), more: Math.max(0, d.total - d.rows.length) })
    return { empty: false, blocks, link: d.view?.type ? { label: 'Open the view', url: studioLink(ctx, `content/${enc(d.view.type)}?view=${enc(d.view.id)}`) } : null }
  },
}
