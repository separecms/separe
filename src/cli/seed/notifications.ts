// TES-842, TES-847: the demo's notifications to channels (docs/getting-started/demo/what-the-demo-shows.md, checked by
// test/demo-showcase.test.ts and e2e/tests/notification-channels.spec.ts):
//   - an email channel to a sample team inbox, and a signed JSON webhook to a sample address when the server can seal
//     secrets (SEPARE_SECRET_KEY);
//   - the rule "Published posts to the team", on, to the email channel, with one sent delivery of the latest published
//     post in the delivery log;
//   - the rule "Night digest (sample)", off, with quiet hours, to the sample webhook (or the email channel).
// Nothing leaves the server: the addresses are example.com, which the email pipeline never hands to a provider (reserved
// addresses, src/email/service.ts; the seed's email is quiet as well), and the sample webhook's rule is off.
import type { App } from '../../server/context.ts'
import type { User } from '../../store/types.ts'
import type { Principal } from '../../auth/permissions.ts'
import { notifications } from '../../notifications/service.ts'
import { deliveryEvent } from '../../notifications/render.ts'
import { secretKeyMaterial } from '../../lib/secrets.ts'

export async function seedNotifications(app: App, o: { projectId: string; owner: User }) {
  const svc = notifications(app)
  const owner = { level: 'project' as const, organizationId: null, projectId: o.projectId } // as the routes store a project's
  if (svc.channels(owner).length) return // a seed over an existing project keeps its channels
  const actor: Principal = { kind: 'user', user: o.owner }
  const email = svc.upsertChannel(owner, null, { name: 'Editorial team inbox', kind: 'email', addresses: ['editorial-team@example.com'] }, actor).channel.id
  const chat = secretKeyMaterial() ? svc.upsertChannel(owner, null, { name: 'Team chat (sample)', kind: 'webhook', format: 'json', url: 'https://hooks.example.com/separe-demo' }, actor).channel.id : null
  const rule = svc.upsertRule(owner, null, {
    name: 'Published posts to the team', enabled: true, channels: [email],
    filters: { action: ['document.published'], docType: ['post'] }, batchSeconds: 60,
  }, actor).rule
  svc.upsertRule(owner, null, {
    name: 'Night digest (sample)', enabled: false, channels: [chat ?? email],
    filters: { action: ['document.published', 'document.unpublished', 'document.deleted'] }, batchSeconds: 600,
    quietHours: { from: '22:00', to: '07:00', timeZone: 'Europe/Bratislava' },
  }, actor)

  // One delivery in the log: the latest published post, sent now (the email pipeline records it, nothing leaves).
  const published = app.activity.store.latest({ projectId: o.projectId }, 500).find((e) => e.action === 'document.published' && e.docType === 'post')
  const stored = svc.store.rule(rule.id)
  const channel = svc.store.channel(email)
  if (!published || !stored || !channel) return
  const ev = deliveryEvent(published, svc.eventUrl(published))
  const id = svc.store.insertDelivery({ channelId: channel.id, ruleId: stored.id, status: 'pending', batchKey: null, events: [ev], eventCount: 1, message: svc.message(stored, [ev], 1), nextAttemptAt: new Date().toISOString() })
  svc.store.ruleMatched(stored.id)
  if (svc.store.claim(id, Date.now())) await svc.deliver(svc.store.delivery(id)!)
}
