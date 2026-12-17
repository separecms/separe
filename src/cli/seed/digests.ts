// TES-819: the demo's digests (docs/getting-started/demo/what-the-demo-shows.md, checked by test/demo-showcase.test.ts):
//   - "Weekly editorial digest": every Monday at 08:00 to the editors, admins and the owner: tasks, recent edits,
//     documents that cannot be published, submissions and a short note; sent once, so its history has a run. It also
//     goes to the notification channel "Editorial team inbox" (src/cli/seed/notifications.ts), rendered as a viewer
//     (no private types, no submissions), so the history has a channel's delivery too (TES-819). Its AI summary is off;
//   - "Daily agent report": on working days at 07:00, for members who subscribe (admins and developers may): the AI
//     runs that failed or wait for a person, the agents' goals that found work, the AI spend, AI activity and project
//     health; demo@example.com subscribes.
// Nothing leaves the server: the demo's people have example.com addresses, which the email pipeline never hands to a
// provider (reserved addresses, src/email/service.ts), and the seed's email is quiet as well.
import type { App } from '../../server/context.ts'
import type { User } from '../../store/types.ts'
import type { Principal } from '../../auth/permissions.ts'
import { digests } from '../../digest/service.ts'
import { notifications } from '../../notifications/service.ts'
import { moduleEnabled } from '../../modules.ts'

export const DEMO_DIGESTS = { weekly: 'Weekly editorial digest', agents: 'Daily agent report' } as const

export async function seedDigests(app: App, o: { projectId: string; owner: User }) {
  const svc = digests(app)
  const owner = { level: 'project' as const, projectId: o.projectId, organizationId: null }
  if (svc.store.count(owner)) return // a seed over an existing project keeps its digests
  const principal: Principal = { kind: 'user', user: o.owner }
  const access = app.identity.userAccess(o.projectId, o.owner)
  const place = access ? svc.projectPlace(o.projectId, null, access, o.owner.id) : null
  if (!place) return
  const caller = { place, principal, user: o.owner }
  const timeZone = 'Europe/Bratislava'
  // The demo's email channel (example.com: nothing leaves the server), when the notifications module seeded it.
  const inbox = moduleEnabled(app, 'notifications', o.projectId)
    ? notifications(app).store.channels({ organizationId: null, projectId: o.projectId }).find((c) => c.name === 'Editorial team inbox') : undefined
  await svc.upsert(owner, null, {
    name: DEMO_DIGESTS.weekly, description: 'What the team edited, what waits for you and what blocks publishing',
    sections: [
      { source: 'tasks', title: 'Waiting for you' },
      { source: 'recently-edited', title: 'Edited this week', settings: { limit: 8 } },
      { source: 'publish-blockers' },
      { source: 'submissions', title: 'Form submissions' },
      { source: 'text', title: 'From the editor', settings: { text: 'The **spring issue** closes on Friday. Questions? Ask in [Discussions](https://example.com/discussions).' } },
    ],
    recipients: { mode: 'assigned', roles: ['owner', 'admin', 'editor'] },
    schedule: { preset: 'weekly', hour: 8, weekday: 1, timeZone },
    ...(inbox ? { targets: [{ channel: inbox.id }], audienceRole: 'viewer' } : {}),
  }, caller, false)
  await svc.upsert(owner, null, {
    name: DEMO_DIGESTS.agents, description: 'AI runs, the agents\' goals, AI spend and activity, and project health, every working day',
    sections: [
      { source: 'ai-runs', title: 'AI runs' },
      { source: 'ai-goals', title: 'Goals that found work' },
      { source: 'ai-spend' },
      { source: 'activity', title: 'AI activity', settings: { action: ['ai.*'], limit: 8 } },
      { source: 'health' },
    ],
    recipients: { mode: 'subscribe', roles: ['owner', 'admin', 'developer'] },
    schedule: { preset: 'daily', hour: 7, timeZone, quietWeekdays: [0, 6] },
  }, caller, false)
  const named = (name: string) => svc.store.list(owner).find((x) => x.definition.name === name)
  const agents = named(DEMO_DIGESTS.agents)
  if (agents) svc.choose(o.owner, agents.id, true)
  // One run in the weekly digest's history (each recipient rendered with their own access).
  const weekly = named(DEMO_DIGESTS.weekly)
  if (weekly) await svc.send(weekly, { kind: 'manual', principal })
}
