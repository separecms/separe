import { DATASET_REQUESTS } from '../analytics/dataset-requests.ts'
import { LIBRARY_TRAFFIC } from '../analytics/media.ts'
import { normalizeAnalyticsSettings } from '../analytics/settings.ts'
import { ANALYTICS_WIDGETS } from '../dashboards/widgets/analytics.ts'
import { analytics as collector, installAnalytics } from '../analytics/index.ts'
import { registerAnalytics } from '../server/routes/analytics.ts'
import { registerAnalyticsTools } from '../mcp/tools/analytics.ts'
import { defineModule } from './define.ts'

export const analytics = defineModule({
  name: 'analytics',
  adds: () => ({
    tools: [registerAnalyticsTools],
    widgets: ANALYTICS_WIDGETS,
    datasetFields: [DATASET_REQUESTS],
    mediaTraffic: LIBRARY_TRAFFIC,
    settings: [
      // 400 invalid_analytics_settings
      { key: 'analytics',
        normalize: normalizeAnalyticsSettings,
        inFile: true },
    ],
  }),
  middleware: installAnalytics,
  routes: [registerAnalytics],
  stop: (app) => collector(app).close(),
})
