// TES-771: the Demo site's Inbox (docs/getting-started/demo/what-the-demo-shows.md, checked by
// test/demo-showcase.test.ts). demo@example.com opens Inbox with updates of every kind: a review request from the editor
// and an agent's question (TES-879: both direct asks, so they wait in Needs you too until opened), a standing goal's
// report, a failed automation run and a saved view's new match; one of them is read, one is snoozed until tomorrow. They follow the saved view "Reading list". An approval rule asks two
// people to approve publishing policies, and one of the organization (TES-890) makes agents wait before they publish one. Client projects are reviewed before they are published (TES-584), and one
// request of the editor waits. No email goes out from the seed (email: false).
import type { App } from '../../server/context.ts'
import type { User } from '../../store/types.ts'
import { notify, type InboxNotice } from '../../inbox/notify.ts'
import { subscribeView } from '../../inbox/jobs.ts'
import { stmt } from '../../store/sqlite/db.ts'
import { DEMO_PROJECTS } from './projects.ts'
import { nowIso } from '../../lib/ids.ts'

/** TES-584: the editor changed a published case study and asks for its review: it waits in the owner's Needs you. */
function seedReview(app: App, { projectId, dataset, editor }: { projectId: string; dataset: string; editor?: User }) {
  const access = editor && app.identity.userAccess(projectId, editor), ds = app.admin.dataset(projectId, dataset)
  if (!access || !ds) return
  const ctx = { project: app.project(projectId), ds, access }
  const id = DEMO_PROJECTS[1]
  app.content.actions(ctx, [{ actionType: 'edit', id, patch: { set: {
    title: 'Track gauges for a regional railway, in the field', year: 2025,
    summary: 'Calibration of 140 track gauges in the field, with a mobile lab that visits nine depots twice a year.' } } }])
  app.reviews.request(ctx, { id, note: 'The client confirmed the numbers. Please check the summary before it goes live.' })
}

type Person = 'editor' | 'contributor' | 'developer'

export function seedInbox(app: App, { projectId, dataset, owner, people, policyType, reviewType }: { projectId: string; dataset: string; owner: User; people: Record<string, User>; policyType: string; reviewType: string }) {
  const by = (k: Person) => { const u = people[k] ?? owner; return { kind: 'user', id: u.id, label: u.name || u.email } }
  app.admin.updateProject(projectId, { settings: { approvals: { rules: [{ id: 'two-for-policies', title: 'Two people approve publishing policies', actions: ['publish'], types: [policyType], count: 2 },
    { id: 'review-client-projects', title: 'Client projects are reviewed before they are published', review: true, takedown: true, types: [reviewType], count: 1 }], remindAfterHours: 24 } } })
  seedReview(app, { projectId, dataset, editor: people.editor })
  const org = app.identity.orgs.get(app.project(projectId).organizationId)
  if (org && !org.settings.approvals) app.identity.orgs.update(org.id, { settings: { ...org.settings, approvals: { rules: [{ id: 'agents-ask-for-policies', title: 'Agents ask before they publish a policy', kinds: ['tool_call', 'ai_call'], actions: ['publish'], types: [policyType], hold: true }] } } })
  const hours = (h: number) => new Date(Date.now() - h * 3600e3).toISOString()
  const notices: (Omit<InboxNotice, 'projectId' | 'dataset' | 'email'> & { at: string; read?: boolean; snooze?: boolean })[] = [
    { kind: 'review.requested', key: 'demo:review-request', at: hours(2), actor: by('editor'),
      subject: { title: `${by('editor').label} asks you to review “Hello world”`, text: 'Is the intro clear for someone new to headless CMSs?', path: 'content/post/hello-world', documentId: 'hello-world', type: 'post' } },
    { kind: 'agents.escalated', key: 'demo:agent-question', at: hours(5), actor: { kind: 'agent', id: 'seo-reviewer', label: 'SEO reviewer' },
      subject: { title: 'SEO reviewer asks for you: two posts share the same meta title. Which one should change?', path: 'settings/ai/agents' } },
    { kind: 'agents.goals', key: 'demo:goal-issues', at: hours(9), read: true,
      subject: { title: 'SEO reviewer\'s goal “Every post has a meta description” found 2 issues', path: 'settings/ai/agents' } },
    { kind: 'automations.failed', key: 'demo:automation-failed', at: hours(20),
      subject: { title: '“Notify Slack on publish” failed: the hook answered 500', text: 'Step send (http_500)', path: 'automations' } },
    { kind: 'views.matched', key: 'demo:view-match', at: hours(26), snooze: true,
      subject: { title: '“Hello world” entered the view Reading list', path: 'content/post/hello-world', documentId: 'hello-world', type: 'post', viewId: 'reading-list' } },
  ]
  for (const n of notices) {
    const [row] = notify(app, [owner], { ...n, projectId, dataset, email: false })
    if (!row) continue
    stmt(app.admin.db, 'UPDATE inbox_notifications SET created_at = ?, read_at = ? WHERE id = ?').run(n.at, n.read ? n.at : null, row.id)
    if (n.snooze) {
      const until = new Date(Date.now() + 864e5); until.setUTCHours(8, 0, 0, 0)
      stmt(app.admin.db, 'INSERT INTO inbox_state (user_id, project_id, item_id, snoozed_until, done_at, updated_at) VALUES (?,?,?,?,?,?) ON CONFLICT (user_id, project_id, item_id) DO NOTHING')
        .run(owner.id, projectId, row.id, until.toISOString(), null, nowIso())
    }
  }
  // Following the saved view "Reading list": what matches now is not news.
  const access = app.identity.userAccess(projectId, owner)
  if (access) try { subscribeView(app, access, { viewId: 'reading-list', dataset, on: true }) } catch { /* the view is not in this seed */ }
}
