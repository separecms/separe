// TES-518: the SEO score widget of the project dashboard. The data provider runs the site audit (the same as
// GET /plugins/seo/:pid/audit and the MCP tool seo_audit without id) with the viewer's read-only access, so it covers only the
// documents they can read, and returns the summary the card shows: the average score, good / needs work / poor, the
// most common issues and the weakest pages. The Studio draws it (studio/index.js, dashboardWidgets "score").
import { auditSite } from './service.js'

export const dashboardWidgets = [{
  name: 'score',
  scope: 'project',
  title: 'SEO score',
  description: 'The average SEO score of the pages SEO covers, how many are good, need work or are poor, the most common issues and the weakest pages.',
  category: 'marketing',
  width: 6,
  settings: {
    type: 'object', additionalProperties: false,
    properties: {
      site: { type: 'string', title: 'Site', description: 'In a multisite project: the site to audit (default: the first one)', 'x-options': 'sites' },
      limit: { type: 'integer', minimum: 3, maximum: 10, default: 5, title: 'Rows', description: 'How many of the weakest pages to list' },
    },
  },
  visible: (access) => access.can('content:read'),
  async data(ctx, settings) {
    const r = await auditSite(ctx, { site: settings.site || undefined, limit: 200 })
    return {
      site: r.site, documents: r.documents, truncated: r.truncated, averageScore: r.averageScore, rating: r.rating, byRating: r.byRating,
      issues: r.issues.slice(0, 5).map((i) => ({ code: i.code, severity: i.severity, message: i.message, count: i.count })),
      weakest: r.results.slice(0, settings.limit ?? 5).map((x) => ({ id: x.id, type: x.type, title: x.title, url: x.url, score: x.score, rating: x.rating })),
    }
  },
}]
