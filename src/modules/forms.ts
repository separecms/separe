import { FORM_WIDGETS } from '../dashboards/widgets/forms.ts'
import { defineModule } from './define.ts'

export const forms = defineModule({
  name: 'forms',
  adds: () => ({ widgets: FORM_WIDGETS }),
})
