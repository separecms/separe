import { NOTIFICATIONS_FILE_SECTION } from '../notifications/settings-file.ts'
import { defineModule } from './define.ts'

export const notifications = defineModule({
  name: 'notifications',
  adds: () => ({
    fileSections: [NOTIFICATIONS_FILE_SECTION],
  }),
})
