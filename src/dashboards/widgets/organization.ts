// TES-518, TES-640: the built-in widgets of the organization dashboard. Most of them read the organization overview,
// computed once per request (GET /v1/organizations/:oid/overview).
import { organizationOverview } from '../../organizations/overview.ts'
import type { DashboardWidgetDef, WidgetContext } from '../types.ts'
import { enc, organizationLink, textWidget } from './shared.ts'
import type { DigestSectionOut } from '../../digest/blocks.ts'
import { introWidget } from './intro.ts'

/** TES-819: a Studio link of one project of the organization. */
const projectLink = (ctx: WidgetContext, p: { id: string; dataset: string }, path = '') => `${ctx.app.config.publicUrl.replace(/\/$/, '')}/admin/p/${enc(p.id)}/${enc(p.dataset)}${path ? `/${path}` : ''}`
const nothing = (): DigestSectionOut => ({ empty: true, blocks: [] })
const gb = (bytes: number) => `${(bytes / 1e9).toFixed(bytes >= 1e10 ? 0 : 2)} GB`

/** The organization overview, computed once for every widget of one request (GET /v1/organizations/:oid/overview). */
const overviewOf = (ctx: WidgetContext) => ctx.memo('organization-overview', () => organizationOverview(ctx.app, ctx.organization!, ctx.access.principal))

export const ORGANIZATION_WIDGETS: DashboardWidgetDef[] = [
  // TES-823: the server's checklist and status live on Server admin › Health (the instance dashboard's server-setup);
  // the organization home links there ("Server needs attention").
  {
    id: 'projects', scope: 'organization', title: 'Projects', category: 'editorial', width: 12,
    description: 'The organization\'s projects you can open, each with its setup progress and health.',
    data: (ctx) => overviewOf(ctx).projects,
    // TES-819: in a digest, the projects that need attention (failing or warning health) only.
    digest: (ctx) => {
      const bad = overviewOf(ctx).projects.items.filter((x) => x.status?.health && (x.status.health.status === 'error' || x.status.health.status === 'warning'))
      if (!bad.length) return nothing()
      return { empty: false, blocks: [{ kind: 'list', items: bad.map((x) => ({ label: x.status!.health!.status === 'error' ? 'Failing' : 'Needs a look', text: x.name, url: projectLink(ctx, x) })) }] }
    },
  },
  {
    id: 'attention', scope: 'organization', title: 'Needs your attention', category: 'editorial', width: 6,
    description: 'What needs you in each project (the Inbox\'s Needs you: tasks, comment threads and direct asks) and new form submissions, per project.',
    data: (ctx) => { const o = overviewOf(ctx); return { tasks: o.tasks, submissions: o.submissions } },
    digest: (ctx) => {
      const o = overviewOf(ctx)
      if (!o.tasks.open && !o.submissions.unread) return nothing()
      const per = new Map<string, { project: { id: string; name: string; dataset: string }; tasks: number; submissions: number }>()
      for (const t of o.tasks.byProject) per.set(t.project.id, { project: t.project, tasks: t.open, submissions: 0 })
      for (const x of o.submissions.byProject) { const r = per.get(x.project.id) ?? { project: x.project, tasks: 0, submissions: 0 }; r.submissions = x.unread; per.set(x.project.id, r) }
      return {
        empty: false,
        blocks: [
          { kind: 'counts', counts: [{ label: 'Needs you', value: o.tasks.open }, { label: 'New submissions', value: o.submissions.unread }] },
          { kind: 'list', items: [...per.values()].map((r) => ({ label: r.project.name, text: [r.tasks ? `${r.tasks} need${r.tasks === 1 ? 's' : ''} you` : '', r.submissions ? `${r.submissions} new submission${r.submissions === 1 ? '' : 's'}` : ''].filter(Boolean).join(', '),
            url: projectLink(ctx, r.project, r.tasks ? 'inbox' : '') })) },
        ],
      }
    },
  },
  {
    id: 'usage', scope: 'organization', title: 'Usage', category: 'technical', width: 6,
    description: 'What the organization uses against the quotas the superadmin set: projects, API requests this month, storage. Its administrators only.',
    visible: (a) => a.superadmin || a.can('admin'), // TES-820: the whole organization's figures, not a member's
    data: (ctx) => { const o = overviewOf(ctx); return { usage: o.usage, quotas: o.quotas } },
    digest: (ctx) => {
      const { usage, quotas } = overviewOf(ctx)
      const q = (quotas ?? {}) as Record<string, number | null | undefined>
      const of = (n: number | null | undefined, text: string) => (n ? ` of ${text}` : '')
      const rows = [
        { label: 'Projects', value: `${usage.projects}${of(q.projects, String(q.projects))}` },
        { label: 'Storage', value: `${gb(usage.storageBytes)}${of(q.storageBytes, gb(Number(q.storageBytes)))}` },
        ...(usage.apiRequestsThisMonth !== null && usage.apiRequestsThisMonth !== undefined ? [{ label: 'API requests this month', value: `${usage.apiRequestsThisMonth.toLocaleString('en-US')}${of(q.apiRequestsPerMonth, Number(q.apiRequestsPerMonth).toLocaleString('en-US'))}` }] : []),
      ]
      // Usage is a standing report, not news: a digest of usage alone is not sent.
      return { empty: false, note: true, blocks: [{ kind: 'rows', rows }], link: { label: 'Open Usage', url: organizationLink(ctx, 'settings/usage') } }
    },
  },
  {
    id: 'activity', scope: 'organization', title: 'Recent activity', category: 'technical', width: 12,
    description: 'The newest events across the projects whose activity you may read (administrators: the organization\'s log).',
    visible: (a) => a.can('activity:read'),
    data: (ctx) => overviewOf(ctx).activity,
    digest: (ctx, _s, p) => {
      const events = overviewOf(ctx).activity.events.filter((e) => e.ts >= p.from && e.ts <= p.to)
      if (!events.length) return nothing()
      return { empty: false, blocks: [{ kind: 'list', items: events.map((e) => ({ label: [e.project?.name, e.actor.label].filter(Boolean).join(' · ') || undefined, text: e.summary || e.action })) }],
        link: { label: 'Open Activity', url: organizationLink(ctx, 'settings/activity') } }
    },
  },
  // TES-817 (K3): a note an administrator places on the arranged organization dashboard (not on the default one).
  textWidget('organization'),
  // A banner that introduces the organization (no image here: an organization has no media library).
  introWidget('organization'),
]
