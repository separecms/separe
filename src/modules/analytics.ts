import { DATASET_REQUESTS } from '../analytics/dataset-requests.ts'
import { normalizeAnalyticsSettings } from '../analytics/settings.ts'
import { ANALYTICS_WIDGETS } from '../dashboards/widgets/analytics.ts'
import { defineModule } from './define.ts'

export const analytics = defineModule({
  name: 'analytics',
  adds: () => ({
    widgets: ANALYTICS_WIDGETS,
    datasetFields: [DATASET_REQUESTS],
    settings: [
      // 400 invalid_analytics_settings
      { key: 'analytics',
        normalize: normalizeAnalyticsSettings,
        inFile: true },
    ],
  }),
})
