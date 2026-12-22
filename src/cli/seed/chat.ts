// TES-833: the demo's chat app (docs/getting-started/demo/what-the-demo-shows.md, checked by
// test/demo-showcase.test.ts):
//   - a Google Chat connection in its setup state: no Cloud project number and no key, so Settings › Notifications › Chat app
//     shows the events URL and the setup steps, and nothing ever reaches Google;
//   - the demo admin's linked chat account (a sample account id no real Google Chat user can have: Google's are
//     numeric), so Account › Chat accounts shows a linked account and the direct message switches.
import type { App } from '../../server/context.ts'
import type { User } from '../../store/types.ts'
import { chat } from '../../chat/service.ts'

/** The sample chat account of the demo admin. */
export const DEMO_CHAT_ACCOUNT = { workspace: '', platformUserId: 'users/separe-demo-admin', displayName: 'Demo admin (sample)' }

export async function seedChat(app: App, o: { projectId: string; owner: User }) {
  const svc = chat(app)
  if (svc.store.connections(o.projectId).length) return // a seed over an existing project keeps its connections
  const access = app.identity.userAccess(o.projectId, o.owner)
  if (!access) return
  const { connection } = await svc.upsert(access, null, { name: 'Google Chat' }, false) as { connection: { id: string } }
  if (!svc.store.linkOf('google_chat', DEMO_CHAT_ACCOUNT.workspace, DEMO_CHAT_ACCOUNT.platformUserId)) {
    svc.store.setLink({ userId: o.owner.id, platform: 'google_chat', ...DEMO_CHAT_ACCOUNT, connectionId: connection.id })
  }
}
