// TES-518: the AI visibility widget of the project dashboard. The data provider reads, with the viewer's read-only
// access, what GET /plugins/seo/:pid/hits and GET /plugins/seo/:pid/ai/audit answer: AI crawler visits in the period (by
// group and the busiest crawlers) and how citation-ready the site's pages are (the average score, how many are ready,
// the weakest pages). The Studio draws it (studio/index.js, dashboardWidgets "ai-visibility").
import { auditSite } from './engine.js'
import { hitsReport } from './hits.js'

const DAYS = { '7d': 7, '30d': 30, '90d': 90 }

export const dashboardWidgets = [{
  name: 'ai-visibility',
  scope: 'project',
  title: 'AI visibility',
  description: 'How AI assistants and search engines see the site: AI crawler visits in the period by group (training, search, user) and crawler, and how citation-ready the pages are, with the weakest ones.',
  category: 'marketing',
  width: 6,
  settings: {
    type: 'object', additionalProperties: false,
    properties: {
      period: { type: 'string', enum: ['7d', '30d', '90d'], default: '30d', title: 'Period', description: 'How far back the crawler visits go' },
      site: { type: 'string', title: 'Site', description: 'In a multisite project: the site to check (default: the first one)', 'x-options': 'sites' },
      limit: { type: 'integer', minimum: 3, maximum: 10, default: 3, title: 'Rows', description: 'How many of the least ready pages to list' },
    },
  },
  visible: (access) => access.can('content:read'),
  data(ctx, settings) {
    const hits = hitsReport(ctx, DAYS[settings.period] ?? 30)
    const audit = auditSite(ctx, { site: settings.site || undefined, limit: 100 })
    return {
      period: settings.period ?? '30d',
      crawlers: { tracking: hits.tracking, total: hits.total, byGroup: hits.byGroup, top: hits.bots.slice(0, 5).map((b) => ({ token: b.token, vendor: b.vendor, group: b.group, total: b.total })) },
      readiness: {
        site: audit.site, pages: audit.total, audited: audit.audited, averageScore: audit.averageScore, ready: audit.ready,
        weakest: audit.documents.slice(0, settings.limit ?? 3).map((d) => ({ id: d.id, type: d.type, title: d.title, url: d.url, score: d.score, ready: d.ready })),
      },
    }
  },
}]
