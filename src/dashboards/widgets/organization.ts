// TES-518, TES-640: the built-in widgets of the organization dashboard. Most of them read the organization overview,
// computed once per request (GET /v1/organizations/:oid/overview).
import { organizationOverview } from '../../organizations/overview.ts'
import type { DashboardWidgetDef, WidgetContext } from '../types.ts'

/** The organization overview, computed once for every widget of one request (GET /v1/organizations/:oid/overview). */
const overviewOf = (ctx: WidgetContext) => ctx.memo('organization-overview', () => organizationOverview(ctx.app, ctx.organization!, ctx.access.principal))

export const ORGANIZATION_WIDGETS: DashboardWidgetDef[] = [
  {
    id: 'server-setup', scope: 'organization', title: 'Getting started with the server', category: 'technical', width: 12,
    description: 'What is left to set up on the server (site address, email, first project, backups). The superadmin only.',
    visible: (a) => a.superadmin,
    data: async (ctx) => (await ctx.call<{ checklist?: unknown }>({ method: 'GET', path: '/v1/instance/setup' })).checklist ?? null,
  },
  {
    id: 'projects', scope: 'organization', title: 'Projects', category: 'editorial', width: 12,
    description: 'The organization\'s projects you can open, each with its setup progress and health.',
    data: (ctx) => overviewOf(ctx).projects,
  },
  {
    id: 'attention', scope: 'organization', title: 'Needs your attention', category: 'editorial', width: 6,
    description: 'Open tasks you may decide and new form submissions, per project.',
    data: (ctx) => { const o = overviewOf(ctx); return { tasks: o.tasks, submissions: o.submissions } },
  },
  {
    id: 'usage', scope: 'organization', title: 'Usage', category: 'technical', width: 6,
    description: 'What the organization uses against the quotas the superadmin set: projects, API requests this month, storage. Its administrators only.',
    visible: (a) => a.superadmin || a.can('admin'), // TES-820: the whole organization's figures, not a member's
    data: (ctx) => { const o = overviewOf(ctx); return { usage: o.usage, quotas: o.quotas } },
  },
  {
    id: 'activity', scope: 'organization', title: 'Recent activity', category: 'technical', width: 12,
    description: 'The newest events across the projects whose activity you may read (administrators: the organization\'s log).',
    visible: (a) => a.can('activity:read'),
    data: (ctx) => overviewOf(ctx).activity,
  },
]
