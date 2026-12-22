import { NOTIFICATIONS_FILE_SECTION } from '../notifications/settings-file.ts'
import { installNotifications, notifications as service } from '../notifications/service.ts'
import { registerNotificationChannels } from '../server/routes/notification-channels.ts'
import { registerNotificationTools } from '../mcp/tools/notifications.ts'
import { defineModule } from './define.ts'

export const notifications = defineModule({
  name: 'notifications',
  adds: () => ({
    tools: [registerNotificationTools],
    fileSections: [NOTIFICATIONS_FILE_SECTION],
  }),
  install: installNotifications,
  routes: [registerNotificationChannels],
  jobs: (app) => { service(app).start() },
})
