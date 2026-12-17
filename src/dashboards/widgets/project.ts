// TES-518, TES-640, TES-661: the built-in widgets of the project dashboard, in the order it shows them, with their data
// providers. The Studio draws each one with the component of the same id (admin/src/components/dashboard/registry.tsx);
// `data` returns what that card shows, so an agent reads the same through get_widget_data. Providers call the HTTP
// route the card would call, as the viewer (ctx.call, GET only), or read through ContentService with the viewer's
// access, so the route's own checks apply and a widget never shows more than the viewer could read directly.
//
// Marketing widgets that need a plugin (SEO score, search insights, AI visibility) are the plugins' own widgets.
import { getLocaleConfig } from '../../content/i18n.ts'
import { documentTitle } from '../../schema/title.ts'
import { formSummaries } from '../../forms/submissions.ts'
import { taskRowsOf } from '../../agent/task-rows.ts'
import type { Task } from '../../agent/tasks.ts'
import type { DashboardWidgetDef, WidgetContext } from '../types.ts'
import { MAX_QUICK_LINKS, QUICK_LINK_LIMITS, quickLinksOf, quickLinksProblem } from '../settings.ts'
import { SepareError } from '../../lib/errors.ts'
import { ViewService } from '../../views/service.ts'
import type { DocumentView, ViewRows } from '../../views/types.ts'
import { enc, limitOf, pctx, period, pid, projectCan, rows, settingsOf, typesSetting, textWidget } from './shared.ts'
import { PROJECT_DIGESTS } from './project-digests.ts'
import { OPS_WIDGETS } from './project-ops.ts'

interface RecentRow { _id: string; _type: string; _updatedAt: string; [k: string]: unknown }

/** The document types of the project the viewer can read, narrowed to `settings.types` when it names some. */
function readableTypes(ctx: WidgetContext, s: Record<string, unknown>) {
  const c = pctx(ctx)
  const schema = ctx.app.schemas.get(c.project.id).expanded
  const wanted = Array.isArray(s.types) && s.types.length ? new Set(s.types as string[]) : null
  return schema.types.filter((t) => t.type === 'document' && ctx.app.content.canReadType(c, t.name) && (!wanted || wanted.has(t.name)))
}

/** The onboarding answer (the checklist and, for admins, the project's health), once per request. */
const onboarding = (ctx: WidgetContext) => ctx.memo('project-onboarding', () => ctx.call<Record<string, unknown>>({ method: 'GET', path: `/v1/projects/${pid(ctx)}/onboarding` }))
/** The analytics overview of a period without the Studio's own requests. */
const analyticsOverview = (ctx: WidgetContext, range: string) =>
  ctx.call<Record<string, any>>({ method: 'GET', path: `/v1/projects/${pid(ctx)}/analytics/overview`, query: { range, 'not.source': 'studio' } })

const TASKS_PAGE = 500
/** by: "me" looks at this many times `limit` of the newest edits for the viewer's own. */
const MINE_SCAN = 5
/** Content at a glance: at most this many type tiles, each with a series of this many buckets over the period. */
const STAT_TYPES = 6
const SERIES = 12
/** The knowledge widget reads at most this many bases. */
const KNOWLEDGE_BASES = 5
const PERIOD_MS: Record<string, number> = { '24h': 86_400_000, '7d': 7 * 86_400_000, '30d': 30 * 86_400_000, '90d': 90 * 86_400_000 }

// TES-725: the generic data widgets read a saved view of the dataset the dashboard shows, as the viewer.
const views = (ctx: WidgetContext) => ctx.memo('views', () => new ViewService(ctx.app))
/** `x-options: "views"`: the Studio offers the dataset's shared saved views. */
const viewSetting = { type: 'string', minLength: 1, maxLength: 64, title: 'Saved view', description: 'A shared saved view of this dataset (Content › a type › its view tabs)', 'x-options': 'views' }
/** The saved view a View or Query widget names, as the admin saving the dashboard sees it: shared, of a type they read. */
function viewProblem(ctx: WidgetContext, id: unknown): string | null {
  if (typeof id !== 'string' || !id) return 'settings.view names no saved view'
  try {
    const v = views(ctx).get(pctx(ctx), id)
    if (v.personal) return `the view "${id}" is a personal view; a dashboard shows shared views (save it as a shared view first)`
    return null
  } catch (e) {
    if (e instanceof SepareError && e.status === 404) return `there is no saved view "${id.slice(0, 64)}" in the dataset ${ctx.dataset?.name ?? ''} (list them with GET /v1/views/documents?scope=project:<project>)`.replace(' )', ')')
    throw e
  }
}
/** The view layouts a View widget shows at least 8 columns wide. */
const WIDE_VIEWS = new Set(['board', 'calendar', 'timeline'])
const viewOf = (v: DocumentView) => ({ id: v.id, name: v.name, type: v.type, kind: v.kind })
const rowOf = (r: ViewRows['rows'][number], columns: string[]) => ({
  id: r._id.replace(/^drafts\./, ''), title: r.title, ...(r.status ? { status: r.status } : {}),
  ...(columns.length ? { values: Object.fromEntries(columns.map((c) => [c, r.values?.[c] ?? null])) } : {}),
})
/** Field types a table cell shows as short text; a table widget leaves out the view's other columns (objects, arrays, references). */
const PLAIN_COLUMN = new Set(['string', 'text', 'number', 'boolean', 'date', 'datetime', 'slug', 'url', 'email'])
/** The view's first four columns a Query table can show as text (fields of the view's type of a plain type, or `_` system fields). */
function tableColumns(ctx: WidgetContext, v: DocumentView): string[] {
  const t = ctx.app.schemas.get(pctx(ctx).project.id).expanded.types.find((x) => x.name === v.type)
  const fields = new Map(((t as { fields?: { name: string; type: string }[] } | undefined)?.fields ?? []).map((f) => [f.name, f.type]))
  return v.columns.filter((c) => c.startsWith('_') || PLAIN_COLUMN.has(fields.get(c) ?? '')).slice(0, 4)
}
/** The view as a plain list (any layout): its filters and sort, the rows in order and how many match. */
const asList = (v: DocumentView) => ({ name: v.name, kind: 'table' as const, columns: v.columns, sort: v.sort, filter: v.filter })
const QUERY_DISPLAYS = ['number', 'list', 'table', 'chart'] as const
/** TES-819: the actions an Activity widget or digest section shows (empty: every action). */
const activityActions = { type: 'array', maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 80, pattern: '^[a-z0-9_.*-]+$' }, title: 'Actions', description: 'Only these actions, such as document.published or document.* (left empty: every action)' }
const WIDGETS: DashboardWidgetDef[] = [
  {
    // TES-801: the default dashboard starts with what an editor needs: Tasks for you, then Recently edited.
    id: 'tasks', scope: 'project', title: 'Tasks for you', category: 'editorial', width: 6,
    description: 'Open tasks you may decide, one row per document: agent drafts to review, agent calls and automation steps that wait for approval, failed schedules. Shows only when something waits for you.',
    settings: settingsOf({ limit: rows(5, 3, 15) }),
    visible: projectCan('content:read'),
    data: async (ctx, s) => {
      // The route builds every open task and pages after; 500 (the most a page holds, and what the Studio's badge counts)
      // covers all of them unless more than 500 are open: then `waiting` is a lower bound (complete: false).
      const r = await ctx.call<{ tasks?: Record<string, any>[]; open?: number }>({ method: 'GET', path: `/v1/projects/${pid(ctx)}/tasks`, query: { status: 'open', pageSize: TASKS_PAGE, sort: 'time', order: 'desc' } })
      const waiting = (r.tasks ?? []).filter((t) => t.canDecide)
      const byId = new Map(waiting.map((t) => [t.id as string, t]))
      return {
        open: r.open ?? 0, waiting: waiting.length, complete: (r.open ?? 0) <= TASKS_PAGE,
        // TES-824: one row per document, as on the organization's home (taskRowsOf).
        tasks: taskRowsOf(waiting as Task[]).slice(0, limitOf(s, 5)).map((t) => ({ id: t.id, kind: t.kind, kinds: t.kinds, count: t.count, title: t.title, summary: t.summary, createdAt: t.createdAt,
          requestedBy: t.count === 1 ? byId.get(t.id)?.requestedBy?.label ?? null : null, document: t.document ?? null })),
      }
    },
  },
  {
    // TES-817: repeatable (a workspace places "Your pages" and everyone's edits), and `by: "me"`: the documents whose
    // newest revision is the viewer's (read from each candidate's history: the content layer keeps no editor field).
    id: 'recently-edited', scope: 'project', title: 'Recently edited', category: 'editorial', width: 6, repeatable: true,
    description: 'The newest edits, one row per document (a draft over its published version counts once), with its status. by: "me" lists only the documents you edited last.',
    settings: settingsOf({ types: typesSetting, limit: rows(8), by: { type: 'string', enum: ['anyone', 'me'], title: 'Edited by', description: 'anyone (left out): every edit; me: only documents you edited last' } }),
    visible: projectCan('content:read'),
    data: (ctx, s) => {
      const c = pctx(ctx)
      const types = readableTypes(ctx, s)
      const limit = limitOf(s, 8)
      const mine = s.by === 'me'
      if (!types.length || (mine && !ctx.access.person)) return { dataset: c.ds.name, types: types.map((t) => t.name), by: mine ? 'me' : 'anyone', documents: [] }
      let found = (ctx.app.content.query(c, `*[_type in $types] | order(_updatedAt desc)[0...${limit * (mine ? MINE_SCAN : 2)}]`, { types: types.map((t) => t.name) }, 'raw').result ?? []) as RecentRow[]
      if (mine) found = found.filter((d) => ctx.app.store.history(c.ds, d._id, 1)[0]?.author === ctx.access.person)
      const locale = getLocaleConfig(c.project.settings).defaultLocale
      const groups = new Map<string, { id: string; type: string; typeTitle: string; title: string; updatedAt: string; draft: boolean; published: boolean }>()
      for (const d of found) {
        const draft = d._id.startsWith('drafts.')
        const id = draft ? d._id.slice(7) : d._id
        const t = types.find((x) => x.name === d._type)
        const g = groups.get(id) ?? { id, type: d._type, typeTitle: t?.title ?? d._type, title: '', updatedAt: d._updatedAt, draft: false, published: false }
        const title = documentTitle(t, d as never, locale)
        if (draft) { g.draft = true; if (title) g.title = title } else { g.published = true; if (!g.title) g.title = title }
        if (d._updatedAt > g.updatedAt) g.updatedAt = d._updatedAt
        groups.set(id, g)
      }
      const documents = [...groups.values()].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1)).slice(0, limit)
        .map(({ draft, published, ...d }) => ({ ...d, title: d.title || d.id, status: draft && published ? 'changed' : draft ? 'draft' : 'published' }))
      return { dataset: c.ds.name, types: types.map((t) => t.name), by: mine ? 'me' : 'anyone', documents }
    },
  },
  {
    id: 'getting-started', scope: 'project', title: 'Getting started', category: 'editorial', width: 12,
    description: 'The project\'s setup checklist: the next step, what is done and what is left. It hides itself when everything is done or the person hid it.',
    data: (ctx) => onboarding(ctx),
  },
  {
    id: 'publish-blockers', scope: 'project', title: 'Documents that cannot be published', category: 'editorial', width: 12,
    description: 'Documents with a required field left empty or a value that no longer fits the schema. Shows only when there are some.',
    visible: projectCan('content:read'),
    data: async (ctx) => {
      const r = await ctx.call<{ documents?: unknown[] }>({ method: 'GET', path: `/p/${pid(ctx)}/v1/data/issues/${enc(ctx.dataset!.name)}` })
      const documents = r.documents ?? []
      return { dataset: ctx.dataset!.name, total: documents.length, documents: documents.slice(0, 6) }
    },
  },
  {
    id: 'submissions', scope: 'project', title: 'Submissions', category: 'editorial', width: 6,
    description: 'Form submissions at a glance: how many are new and the forms with the most new ones.',
    visible: (a) => a.can('content:read') && a.moduleOn('forms'),
    data: (ctx) => {
      const forms = formSummaries(ctx.app, pctx(ctx))
      return { dataset: ctx.dataset!.name, unread: forms.reduce((n, f) => n + (f.unread ?? 0), 0), forms }
    },
  },
  {
    // TES-725: Quick links became a generic Links widget: each placed one keeps its own list (settings.links). TES-801:
    // not on the default dashboard (the edit mode adds it), unless the project saved links before TES-725 (service.ts).
    id: 'quick-links', scope: 'project', title: 'Quick links', category: 'editorial', width: 6, repeatable: true, inDefault: false,
    description: 'Links to screens of this project (content/post, media, calendar), other Studio pages or web addresses. Each placed Quick links widget has its own list (settings.links); without one it shows Content and Media.',
    settings: settingsOf({
      links: {
        type: 'array', maxItems: MAX_QUICK_LINKS, title: 'Links', description: 'A project screen (content/post), a Studio path (/organizations) or a web address (https://…)',
        items: { type: 'object', additionalProperties: false, required: ['label', 'url'], properties: {
          label: { type: 'string', minLength: 1, maxLength: QUICK_LINK_LIMITS.label, title: 'Label' },
          url: { type: 'string', minLength: 1, maxLength: QUICK_LINK_LIMITS.url, title: 'Address' },
        } },
      },
    }),
    check: (_ctx, s) => quickLinksProblem(s.links),
    data: (ctx, s) => ({ links: quickLinksOf(ctx.project!.settings, s.links) }),
  },
  {
    id: 'api', scope: 'project', title: 'API traffic', category: 'technical', width: 6,
    description: 'Requests, error rate and p95 latency of the project\'s API (websites, apps and agents, not the Studio), with the change against the period before.',
    settings: settingsOf({ period: period('7d') }),
    visible: (a) => a.moduleOn('analytics') && a.can('analytics:read'),
    data: async (ctx, s) => {
      const r = await analyticsOverview(ctx, String(s.period ?? '7d'))
      return { period: s.period ?? '7d', totals: r.totals ?? null, change: r.change ?? null }
    },
  },
  {
    id: 'activity', scope: 'project', title: 'Recent activity', category: 'technical', width: 6,
    description: 'The project\'s newest events: changes by people, agents and automations. action narrows them to some actions (document.published, document.*).',
    // TES-819: `action` (the activity filter grammar's action values) and `limit` serve the digest section most.
    settings: settingsOf({ period: period('30d'), action: activityActions, limit: rows(5, 3, 20) }),
    visible: projectCan('activity:read'),
    // TES-819: as a digest section it reaches readers of the content too, with the content changes they may read.
    digestVisible: (a) => a.can('activity:read') || a.can('content:read'),
    data: async (ctx, s) => {
      const action = Array.isArray(s.action) && s.action.length ? (s.action as string[]).join(',') : undefined
      const r = await ctx.call<{ events?: unknown[]; total?: number }>({ method: 'GET', path: `/v1/projects/${pid(ctx)}/activity`, query: { range: String(s.period ?? '30d'), page: 1, pageSize: limitOf(s, 5), sort: 'time', order: 'desc', ...(action ? { action } : {}) } })
      return { period: s.period ?? '30d', total: r.total ?? null, events: r.events ?? [] }
    },
  },
  {
    // TES-661: the project admins' view of what needs fixing and of the backups.
    id: 'health', scope: 'project', title: 'Project health', category: 'technical', width: 6,
    description: 'What needs fixing in the project: failing emails, webhooks or backups, or an archived project. Project admins only.',
    visible: projectCan('admin'),
    data: async (ctx) => (await onboarding(ctx)).health ?? { status: 'ok', issues: [] },
  },
  {
    id: 'backups', scope: 'project', title: 'Backups', category: 'technical', width: 6,
    description: 'The project\'s snapshots: the last one, the next scheduled run and schedules whose last run failed. Project admins only.',
    visible: projectCan('admin'),
    data: async (ctx) => {
      const base = `/v1/projects/${pid(ctx)}`
      const [policy, sch, snaps] = await Promise.all([
        ctx.call<{ enabled: boolean; policy: unknown; hint: string | null }>({ method: 'GET', path: `${base}/backup/policy` }),
        ctx.call<{ schedules?: Record<string, any>[] }>({ method: 'GET', path: `${base}/backup/schedules` }),
        ctx.call<{ snapshots?: Record<string, any>[]; total?: number }>({ method: 'GET', path: `${base}/snapshots`, query: { pageSize: 1, sort: 'created', order: 'desc' } }),
      ])
      const schedules = (sch.schedules ?? []).map((x) => ({ id: x.id, name: x.name, cron: x.cron, enabled: !!x.enabled, lastRunAt: x.lastRunAt ?? null, lastStatus: x.lastStatus ?? null, lastError: x.lastError ?? null, nextRunAt: x.nextRunAt ?? null }))
      const last = snaps.snapshots?.[0]
      const next = schedules.filter((x) => x.enabled && x.nextRunAt).map((x) => x.nextRunAt as string).sort()[0] ?? null
      return {
        enabled: policy.enabled, policy: policy.policy ?? null, hint: policy.hint ?? null,
        snapshots: snaps.total ?? (snaps.snapshots?.length ?? 0),
        last: last ? { id: last.id, createdAt: last.createdAt, kind: last.kind, label: last.label ?? null, target: last.targetId ?? null, bytes: last.summary?.bytes ?? null } : null,
        nextRunAt: policy.enabled ? next : null,
        failing: schedules.filter((x) => x.enabled && x.lastStatus === 'error').length,
        schedules,
      }
    },
  },
  {
    id: 'webhook-deliveries', scope: 'project', title: 'Webhook deliveries', category: 'technical', width: 6,
    description: 'The last webhook deliveries (deploy hooks are webhooks): what went out, what waits and what failed. Shows only when the project has webhooks.',
    visible: projectCan('admin'),
    data: async (ctx) => {
      const r = await ctx.call<{ deliveries?: unknown[]; total?: number }>({ method: 'GET', path: `/v1/projects/${pid(ctx)}/hooks/deliveries`, query: { pageSize: 6, sort: 'time', order: 'desc' } })
      return { total: r.total ?? 0, deliveries: r.deliveries ?? [] }
    },
  },
  // TES-817: the widgets the purpose templates need (./templates.ts). Not on the default dashboard (a project that fits
  // no purpose keeps today's list); the templates and the edit mode place them.
  {
    id: 'content-stats', scope: 'project', title: 'Content at a glance', category: 'editorial', width: 12, inDefault: false,
    description: 'Stat tiles for the document types you can read (at most 6): how many documents, published and drafts, and how many were created in the period with the change against the period before.',
    settings: settingsOf({ types: typesSetting, period: period('30d') }),
    visible: projectCan('content:read'),
    data: (ctx, s) => {
      const c = pctx(ctx)
      const p = String(s.period ?? '30d')
      const span = PERIOD_MS[p] ?? PERIOD_MS['30d']
      const now = Date.now()
      const since = new Date(now - span).toISOString(), before = new Date(now - 2 * span).toISOString()
      const order = Array.isArray(s.types) ? s.types as string[] : []
      const rank = (n: string) => (order.includes(n) ? order.indexOf(n) : order.length) // the tiles in the order of settings.types
      const types = readableTypes(ctx, s).filter((t) => !(t as { form?: unknown }).form).sort((a, b) => rank(a.name) - rank(b.name)).slice(0, STAT_TYPES)
      const by = new Map(types.map((t) => [t.name, { type: t.name, title: t.title ?? t.name, ids: new Set<string>(), published: 0, drafts: 0, created: 0, createdBefore: 0, series: new Array<number>(SERIES).fill(0) }]))
      const raw = ctx.app.content.viewFor(c, 'raw')
      for (const row of by.values()) for (const d of raw.byType(row.type)) {
        const draft = d._id.startsWith('drafts.')
        const id = draft ? d._id.slice(7) : d._id
        if (draft) row.drafts++
        else row.published++
        if (row.ids.has(id)) continue
        row.ids.add(id)
        const at = typeof d._createdAt === 'string' ? d._createdAt : ''
        if (at >= since) { row.created++; row.series[Math.min(SERIES - 1, Math.floor((Date.parse(at) - (now - span)) / (span / SERIES)))]++ }
        else if (at >= before) row.createdBefore++
      }
      return {
        dataset: c.ds.name, period: p,
        types: [...by.values()].map(({ ids, ...r }) => ({ ...r, total: ids.size, change: r.createdBefore ? (r.created - r.createdBefore) / r.createdBefore : null })),
      }
    },
  },
  {
    id: 'upcoming', scope: 'project', title: 'Coming up', category: 'editorial', width: 6, inDefault: false,
    description: 'Scheduled publishes, unpublishes, releases and planned dates of the next 7 days, from the publishing calendar.',
    settings: settingsOf({ limit: rows(6, 3, 15) }),
    visible: (a) => a.moduleOn('calendar') && a.can('content:read'),
    data: async (ctx, s) => {
      const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10)
      const r = await ctx.call<{ entries?: Record<string, any>[]; total?: number }>({ method: 'GET', path: `/p/${pid(ctx)}/v1/calendar/${enc(ctx.dataset!.name)}`,
        query: { from: day(0), to: day(7), kind: 'publish,unpublish,release,planned', limit: String(limitOf(s, 6)) } })
      const entries = (r.entries ?? []).map((e) => ({ id: e.id, kind: e.kind, status: e.status, at: e.at, date: e.date, allDay: !!e.allDay, title: e.title, type: e.type ?? null, typeTitle: e.typeTitle ?? null, documentId: e.documentId ?? null, releaseId: e.releaseId ?? null }))
      return { dataset: ctx.dataset!.name, from: day(0), to: day(7), total: r.total ?? entries.length, entries }
    },
  },
  {
    id: 'comments-for-you', scope: 'project', title: 'Comments for you', category: 'editorial', width: 6, inDefault: false,
    description: 'Your unread mentions and replies in this project, newest first, each linking to its document or discussion. People only.',
    settings: settingsOf({ limit: rows(5, 3, 15) }),
    visible: (a) => a.moduleOn('comments') && !!a.person && a.can('content:read'),
    data: async (ctx, s) => {
      const r = await ctx.call<{ notifications?: Record<string, any>[]; unread?: number }>({ method: 'GET', path: `/v1/projects/${pid(ctx)}/comments/notifications`, query: { unread: 'true', limit: String(limitOf(s, 5)) } })
      return { unread: r.unread ?? 0, notifications: (r.notifications ?? []).map((n) => ({ id: n.id, reason: n.reason, createdAt: n.createdAt, excerpt: n.comment?.excerpt ?? n.note?.excerpt ?? n.mention?.text ?? '', author: n.comment?.author?.name ?? n.note?.author?.name ?? null, document: n.document ?? null, discussion: n.discussion ?? null })) }
    },
  },
  {
    id: 'site-status', scope: 'project', title: 'Website', category: 'technical', width: 6, inDefault: false,
    description: 'The project\'s websites (name and address), the last publish, the last deploy hook delivery with its status (project admins), and whether preview is set up.',
    visible: projectCan('content:read'),
    data: async (ctx) => {
      const c = pctx(ctx)
      const st = c.project.settings
      const published = ctx.app.content.viewFor(c, 'published')
      let last: { id: string; type: string; at: string } | null = null
      for (const d of published.all()) if (typeof d._updatedAt === 'string' && (!last || d._updatedAt > last.at)) last = { id: d._id, type: d._type, at: d._updatedAt }
      const t = last ? ctx.app.schemas.get(c.project.id).get(last.type) : undefined
      const lastPublish = last ? { ...last, title: documentTitle(t, published.byId(last.id) as never, getLocaleConfig(st).defaultLocale) || last.id } : null
      let delivery: Record<string, unknown> | null = null
      if (ctx.access.can('admin')) {
        const r = await ctx.call<{ deliveries?: Record<string, any>[] }>({ method: 'GET', path: `/v1/projects/${pid(ctx)}/hooks/deliveries`, query: { pageSize: 1, sort: 'time', order: 'desc' } })
        const d = r.deliveries?.[0]
        if (d) delivery = { webhook: d.webhookName ?? null, status: d.status, lastStatus: d.lastStatus ?? null, createdAt: d.createdAt, error: d.lastError ?? null }
      }
      return {
        sites: (st.sites ?? []).map((x) => ({ id: x.id, name: x.name, url: x.url })),
        preview: !!st.preview?.url || (st.sites ?? []).some((x) => !!x.previewUrl),
        lastPublish, lastDelivery: delivery,
      }
    },
  },
  {
    id: 'knowledge', scope: 'project', title: 'Knowledge bases', category: 'editorial', width: 12, inDefault: false,
    description: 'Each knowledge base (at most 5) with its entries and the entries whose sources changed or are gone (stale), so agents read what is current.',
    visible: (a) => a.moduleOn('knowledge') && a.can('content:read'),
    data: async (ctx) => {
      const r = await ctx.call<{ bases?: Record<string, any>[] }>({ method: 'GET', path: `/v1/projects/${pid(ctx)}/knowledge` })
      const bases = await Promise.all((r.bases ?? []).slice(0, KNOWLEDGE_BASES).map(async (b) => {
        if (b.entries === null) return { id: b.id, name: b.name, dataset: b.dataset, entries: null, stale: null }
        const o = await ctx.call<{ total?: number; stale?: number; entries?: Record<string, any>[] }>({ method: 'GET', path: `/v1/projects/${pid(ctx)}/knowledge/${enc(b.id)}/outline`, query: { limit: '200' } }).catch(() => null)
        return { id: b.id, name: b.name, dataset: b.dataset, entries: o?.total ?? b.entries ?? 0, stale: o ? (o.entries ?? []).filter((e) => e.stale).length : null }
      }))
      return { bases, total: (r.bases ?? []).length }
    },
  },
  {
    id: 'agent-activity', scope: 'project', title: 'AI agents', category: 'technical', width: 6, inDefault: false,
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
        last: runs.slice(0, 3).map((x) => ({ id: x.id, status: x.status, agent: x.agent?.name ?? null, task: typeof x.task === 'string' ? x.task.slice(0, 120) : null, createdAt: x.createdAt, costUsd: x.costUsd ?? 0 })),
        budget,
      }
    },
  },
  // TES-725: the generic widgets. They need settings first, so they are in the catalogue, not on the default dashboard.
  {
    id: 'view', scope: 'project', title: 'View', category: 'editorial', width: 12, repeatable: true, inDefault: false,
    description: 'A shared saved view of a document type in its own layout (table, board, list, gallery, calendar, timeline, map or chart), read with the viewer\'s permissions. Its data: the view and its first rows.',
    settings: { type: 'object', additionalProperties: false, required: ['view'], properties: { view: viewSetting } },
    visible: projectCan('content:read'),
    check: (ctx, s) => viewProblem(ctx, s.view),
    // TES-817: a board, calendar or timeline needs room: at least 8 of the 12 columns
    minWidth: (ctx, s) => (WIDE_VIEWS.has(views(ctx).get(pctx(ctx), String(s.view)).kind) ? 8 : 3),
    data: (ctx, s) => {
      const c = pctx(ctx)
      const r = views(ctx).rows(c, String(s.view), { limit: 20 })
      return { dataset: c.ds.name, view: viewOf(r.view), total: r.total, rows: r.rows.map((x) => rowOf(x, r.view.columns)), ...(r.chart ? { chart: r.chart } : {}), ...(r.groups ? { groups: r.groups } : {}) }
    },
  },
  {
    id: 'query', scope: 'project', title: 'Query', category: 'editorial', width: 6, repeatable: true, inDefault: false,
    description: 'The documents of a shared saved view as a number (how many match), a list, a table of its columns or a chart grouped by a field. It runs the view\'s filters and sort with the viewer\'s permissions; nobody types a query into a dashboard.',
    settings: {
      type: 'object', additionalProperties: false, required: ['view'], properties: {
        view: viewSetting,
        display: { type: 'string', enum: [...QUERY_DISPLAYS], default: 'number', title: 'Show as', description: 'number: how many documents match; list: their titles; table: the view\'s first columns of text, numbers and dates; chart: a count per value of a field' },
        // `x-when`: the Studio's form shows the property only for these values of another (its default counts).
        limit: { ...rows(5, 3, 20), 'x-when': { display: ['list', 'table'] } },
        by: { type: 'string', maxLength: 100, title: 'Chart by', description: 'Charts: the field to group by (left empty: the chart view\'s own field, or a board\'s group field)', 'x-options': 'chart-fields', 'x-when': { display: ['chart'] } },
      },
    },
    visible: projectCan('content:read'),
    check: (ctx, s) => {
      const problem = viewProblem(ctx, s.view)
      if (problem || s.display !== 'chart') return problem
      const v = views(ctx).get(pctx(ctx), String(s.view))
      const by = typeof s.by === 'string' && s.by ? s.by : v.chart?.by ?? v.groupBy
      if (!by) return `a chart needs settings.by: the field to group the documents of "${v.name}" by`
      try { views(ctx).check(pctx(ctx), { type: v.type, ...asList(v), kind: 'chart', chart: { by } }, v) } catch (e) { if (e instanceof SepareError) return `settings.by: ${e.message}`; throw e }
      return null
    },
    data: (ctx, s) => {
      const c = pctx(ctx)
      const id = String(s.view)
      const v = views(ctx).get(c, id)
      const display = (QUERY_DISPLAYS as readonly unknown[]).includes(s.display) ? s.display as (typeof QUERY_DISPLAYS)[number] : 'number'
      const base = { dataset: c.ds.name, view: viewOf(v), display }
      if (display === 'chart') {
        const by = typeof s.by === 'string' && s.by ? s.by : v.chart?.by ?? v.groupBy
        if (!by) return { ...base, total: null, chart: null, hint: 'Set the widget\'s "Chart by" field, or pick a chart view' }
        const r = views(ctx).rows(c, id, { limit: 1, view: { ...asList(v), kind: 'chart', chart: { by, ...(v.chart?.by === by && v.chart.sum ? { sum: v.chart.sum } : {}) } } })
        return { ...base, total: r.chart?.total ?? r.total, chart: r.chart ?? null }
      }
      const limit = display === 'number' ? 1 : limitOf(s, 5)
      const r = views(ctx).rows(c, id, { limit, view: asList(v) })
      if (display === 'number') return { ...base, total: r.total }
      const columns = display === 'table' ? tableColumns(ctx, v) : []
      return { ...base, total: r.total, ...(display === 'table' ? { columns } : {}), rows: r.rows.map((x) => rowOf(x, columns)) }
    },
  },
  textWidget('project'),
]

/**
 * TES-819: every project widget, each with its digest adapter (./project-digests.ts) when it has one: the dashboard's
 * catalogue is the digests' catalogue (src/digest/sources.ts).
 */
const WITH_DIGESTS: DashboardWidgetDef[] = WIDGETS.map((w) => {
  const adapter = PROJECT_DIGESTS[w.id]
  if (!adapter || !w.data) return w
  const data = w.data
  return { ...w, digest: (ctx, settings, p) => adapter(ctx, settings, p, async (x) => data(ctx, x)) }
})
/** The generic widgets (View, Query, Text) close the catalogue; the second batch (./project-ops.ts) comes before them. */
const GENERIC_AT = WITH_DIGESTS.findIndex((w) => w.id === 'view')
export const PROJECT_WIDGETS: DashboardWidgetDef[] = [...WITH_DIGESTS.slice(0, GENERIC_AT), ...OPS_WIDGETS, ...WITH_DIGESTS.slice(GENERIC_AT)]
