import { DATASET_REQUESTS } from '../analytics/dataset-requests.ts'
import { ANALYTICS_WIDGETS } from '../dashboards/widgets/analytics.ts'
import { defineModule } from './define.ts'

export const analytics = defineModule({
  name: 'analytics',
  adds: () => ({ widgets: ANALYTICS_WIDGETS, datasetFields: [DATASET_REQUESTS] }),
})
