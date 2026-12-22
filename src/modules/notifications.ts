import { startChat, installChat } from '../chat/service.ts'
import { startDigests } from '../digest/service.ts'
import { NOTIFICATIONS_FILE_SECTION } from '../notifications/settings-file.ts'
import { installNotifications, notifications as service } from '../notifications/service.ts'
import { registerChat } from '../server/routes/chat.ts'
import { registerDigests } from '../server/routes/digests.ts'
import { registerNotificationChannels } from '../server/routes/notification-channels.ts'
import { registerDigestTools } from '../mcp/tools/digests.ts'
import { registerNotificationTools } from '../mcp/tools/notifications.ts'
import { defineModule } from './define.ts'

/** What leaves Separe for a team: rules, digests and the chat app, through the channels of src/channels/. */
export const notifications = defineModule({
  name: 'notifications',
  adds: () => ({
    tools: [registerNotificationTools, registerDigestTools],
    fileSections: [NOTIFICATIONS_FILE_SECTION],
  }),
  install: (app) => { installNotifications(app); installChat() },
  routes: [registerNotificationChannels, registerDigests, registerChat],
  jobs: (app) => { service(app).start(); startDigests(app); startChat(app) },
})
