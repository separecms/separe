// TES-894: a dataset's API requests of the last 7 days on its page (src/content/dataset-fields.ts), Studio traffic
// left out.
import { moduleEnabled } from '../modules.ts'
import { can } from '../auth/permissions.ts'
import type { DatasetField } from '../content/dataset-fields.ts'
import { analytics } from './index.ts'
import { effectiveAnalytics } from './settings.ts'
import { Approx, parseDims, parseRange } from './filters.ts'
import { totalsFor } from './report.ts'

export const DATASET_REQUESTS: DatasetField = {
  field: 'requests',
  read(app, a, ds) {
    if (!moduleEnabled(app, 'analytics', a.projectId)) return { unavailable: 'The analytics module is off for this project' }
    if (!can(a, 'analytics:read', ds.name)) return { unavailable: 'Needs analytics:read' }
    if (effectiveAnalytics(app.project(a.projectId).settings.analytics).enabled === false) return { unavailable: 'Analytics is turned off in the project settings' }
    try {
      const c = analytics(app)
      if (!c.opts.enabled) return { unavailable: 'Analytics is not recording on this server' }
      c.flush()
      const r = parseRange({ range: '7d' })
      const approx = new Approx()
      const f = { project: a.projectId, scope: a.datasets ?? null, dims: parseDims({ dataset: ds.name, 'not.source': 'studio' }, { instance: false, scope: a.datasets ?? null }) }
      const t = totalsFor({ c, f, r, approx })
      return { value: {
        range: '7d', from: new Date(r.from).toISOString(), to: new Date(r.to).toISOString(), excluded: ['studio'],
        requests: t.requests, errors: t.s4 + t.s5, serverErrors: t.s5, errorRate: t.errorRate, p95: t.p95,
        approximate: approx.list,
      } }
    } catch (e) {
      return { unavailable: `Analytics could not be read: ${(e as Error).message}` }
    }
  },
}
