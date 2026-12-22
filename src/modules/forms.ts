import { FORM_WIDGETS } from '../dashboards/widgets/forms.ts'
import { FORMS_FILE_SECTION } from '../forms/settings-file.ts'
import { installForms } from '../forms/wire.ts'
import { startRetentionJob } from '../forms/retention.ts'
import { registerForms } from '../server/routes/forms.ts'
import { registerFormTools, registerFormAdminTools } from '../mcp/tools/forms.ts'
import { defineModule } from './define.ts'

export const forms = defineModule({
  name: 'forms',
  adds: () => ({
    tools: [registerFormTools, registerFormAdminTools],
    widgets: FORM_WIDGETS,
    fileSections: [FORMS_FILE_SECTION],
    settings: [
      { key: 'forms',
        notInFile: 'form settings are the top-level "forms" section of the file: { "<form type>": { "notify": …, "origins": … } }',
        ownRoute: 'Change form settings with PATCH /v1/projects/<project>/forms/<type> (MCP update_form)' },
    ],
  }),
  install: installForms,
  routes: [registerForms],
  // Submissions past their form's retentionDays, daily.
  jobs: startRetentionJob,
})
