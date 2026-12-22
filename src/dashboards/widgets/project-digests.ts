// TES-819: the digest adapters of the project widgets: what each widget tells in a digest section (src/digest/), for
// one recipient and period. Each one reads the widget's own data provider (`data`, so the route checks and the
// recipient's access apply exactly as on the dashboard) and turns it into email-safe blocks (src/digest/blocks.ts).
// A widget without an adapter here is not a digest source (Getting started, Quick links, Website, View: they say
// nothing about a period). ./project.ts attaches them to PROJECT_WIDGETS, so the dashboard's catalogue is the
// digest's catalogue too.
import type { DigestBlock } from '../../digest/blocks.ts'
import { docPath, enc, inPeriod, limitOf, nearestPeriod, nothing, studioLink, type Digest } from './shared.ts'



export const PROJECT_DIGESTS: Record<string, Digest> = {
  tasks: async (ctx, s, _p, data) => {
    // TES-879: Needs you, as the Inbox lists it.
    const d = await data(s)
    if (!d.needs) return nothing()
    return {
      empty: false,
      blocks: [
        { kind: 'counts', counts: [{ label: 'Needs you', value: d.needs }] },
        { kind: 'list', items: (d.items as Record<string, any>[]).map((it) => ({ text: String(it.title || it.summary || 'An item'), url: studioLink(ctx, String(it.path)) })),
          more: Math.max(0, d.needs - d.items.length) },
      ],
      link: { label: 'Open the Inbox', url: studioLink(ctx, 'inbox') },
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
  query: async (ctx, s, _p, data) => {
    const display = s.display === 'list' || s.display === 'table' ? 'list' : 'number'
    const d = await data({ ...s, display })
    if (!d.total) return nothing()
    const blocks: DigestBlock[] = [{ kind: 'counts', counts: [{ label: String(d.view?.name ?? 'Documents'), value: d.total }] }]
    if (display === 'list') blocks.push({ kind: 'list', items: (d.rows as Record<string, any>[]).map((r) => ({ text: String(r.title || r.id), url: d.view?.type ? studioLink(ctx, docPath(d.view.type, r.id)) : null })), more: Math.max(0, d.total - d.rows.length) })
    return { empty: false, blocks, link: d.view?.type ? { label: 'Open the view', url: studioLink(ctx, `content/${enc(d.view.type)}?view=${enc(d.view.id)}`) } : null }
  },
}
