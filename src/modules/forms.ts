import { FORM_WIDGETS } from '../dashboards/widgets/forms.ts'
import { FORMS_FILE_SECTION } from '../forms/settings-file.ts'
import { defineModule } from './define.ts'

export const forms = defineModule({
  name: 'forms',
  adds: () => ({
    widgets: FORM_WIDGETS,
    fileSections: [FORMS_FILE_SECTION],
    settings: [
      { key: 'forms',
        notInFile: 'form settings are the top-level "forms" section of the file: { "<form type>": { "notify": …, "origins": … } }',
        ownRoute: 'Change form settings with PATCH /v1/projects/<project>/forms/<type> (MCP update_form)' },
    ],
  }),
})
