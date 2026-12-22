import { ANALYTICS_WIDGETS } from '../dashboards/widgets/analytics.ts'
import { DATASET_REQUESTS } from '../analytics/dataset-requests.ts'
import { defineModule } from './define.ts'

export const analytics = defineModule({
  name: 'analytics',
  widgets: ANALYTICS_WIDGETS,
  datasetFields: [DATASET_REQUESTS],
})
