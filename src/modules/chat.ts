import { installChat, startChat } from '../chat/service.ts'
import { registerChat } from '../server/routes/chat.ts'
import { defineModule } from './define.ts'

export const chat = defineModule({
  name: 'chat',
  install: installChat,
  routes: [registerChat],
  jobs: startChat,
})
