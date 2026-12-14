// TES-842: the demo's notifications to channels (docs/getting-started/demo/what-the-demo-shows.md, checked by
// test/demo-showcase.test.ts): an email channel to a sample team inbox, a signed JSON webhook to a sample address when
// the server can seal secrets (SEPARE_SECRET_KEY), and the rule "Published posts to the team", off. Nothing is sent:
// the addresses are example.com, and the rule waits for someone to turn it on with a real channel.
import type { App } from '../../server/context.ts'
import type { User } from '../../store/types.ts'
import type { Principal } from '../../auth/permissions.ts'
import { notifications } from '../../notifications/service.ts'
import { secretKeyMaterial } from '../../lib/secrets.ts'

export function seedNotifications(app: App, o: { projectId: string; owner: User }) {
  const svc = notifications(app)
  const owner = { level: 'project' as const, organizationId: null, projectId: o.projectId } // as the routes store a project's
  if (svc.channels(owner).length) return // a seed over an existing project keeps its channels
  const actor: Principal = { kind: 'user', user: o.owner }
  const ids = [svc.upsertChannel(owner, null, { name: 'Editorial team inbox', kind: 'email', addresses: ['editorial-team@example.com'] }, actor).channel.id]
  if (secretKeyMaterial()) ids.push(svc.upsertChannel(owner, null, { name: 'Team chat (sample)', kind: 'webhook', format: 'json', url: 'https://hooks.example.com/separe-demo' }, actor).channel.id)
  svc.upsertRule(owner, null, {
    name: 'Published posts to the team', enabled: false, channels: ids,
    filters: { action: ['document.published'], docType: ['post'] }, batchSeconds: 60,
    quietHours: { from: '22:00', to: '07:00', timeZone: 'Europe/Bratislava' },
  }, actor)
}
