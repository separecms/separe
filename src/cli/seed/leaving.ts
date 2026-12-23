// TES-981, TES-985: somebody leaves (docs/getting-started/demo/what-the-demo-shows.md, checked by
// test/demo-showcase.test.ts). Marek Kowalski left the team: his account is disabled, and he is still a member of the
// Demo site. A post he planned for yesterday waits for a person in the demo admin's Inbox, another one is planned for next
// week, two backlog items name him and one handbook page is restricted to him. Settings › Members › Marek › Hand over…
// (or Remove) shows all of it. No email goes out.
import type { App } from '../../server/context.ts'
import type { Action } from '../../content/types.ts'
import type { Ctx } from '../../content/service.ts'
import type { User } from '../../store/types.ts'
import { releases } from '../../releases/service.ts'
import { resolveAccess } from '../../auth/permissions.ts'
import { stmt } from '../../store/sqlite/db.ts'

export const DEMO_LEAVING = {
  email: 'marek@example.com', waiting: 'a-year-of-support-questions', planned: 'how-we-pick-case-studies',
  backlog: ['backlog-linking-orphans', 'backlog-alt-text-audit'], restricted: 'freelancer-rates',
} as const

export function seedLeaving(app: App, o: { ctx: Ctx; owner: User }) {
  const marek = app.admin.userByEmail(DEMO_LEAVING.email)
  const raw = app.store.load(o.ctx.ds)
  if (!marek || raw.has(`drafts.${DEMO_LEAVING.waiting}`) || raw.has(DEMO_LEAVING.waiting)) return // a seed over an existing project keeps it
  // He was an editor when he planned these; a contributor's plan would be refused.
  const as: Ctx = { ...o.ctx, access: resolveAccess({ kind: 'user', user: marek }, o.ctx.project.id, () => 'editor') }
  const person = { _type: 'userRef', id: marek.id }
  app.content.actions(as, [
    { actionType: 'create', type: 'post', id: DEMO_LEAVING.waiting, attributes: { _lang: 'en', title: 'A year of support questions', slug: 'a-year-of-support-questions', author: 'mira-novak', categories: ['guides'], _sites: ['blog'],
      excerpt: 'We read every question our readers sent in a year. Five of them became pages.',
      body: '## What people ask\n\nMost questions are about finding something that is already there. We moved those answers to the pages where people look first.\n\n## What we changed\n\nFive questions came back every month. Each has its own page now.' } },
    { actionType: 'create', type: 'post', id: DEMO_LEAVING.planned, attributes: { _lang: 'en', title: 'How we pick case studies', slug: 'how-we-pick-case-studies', author: 'mira-novak', categories: ['guides'], _sites: ['blog'],
      excerpt: 'A case study needs a problem, a number and a person who tells it.',
      body: '## Three things we look for\n\nA problem the reader has too. A number that changed. A person who tells it in their own words.\n\n## What we leave out\n\nProjects where we can only say that everybody was happy.' } },
    { actionType: 'create', type: 'handbook', id: DEMO_LEAVING.restricted, attributes: { title: 'Freelancer rates', icon: '💶', parent: { _type: 'reference', _ref: 'handbook-writing' }, order: 50, state: 'current', owner: person, team: 'editorial', summary: 'What we pay per article. Only the people on the Share list and the project admins open this page.',
      body: 'Rates are agreed once a year, in January.' } },
  ], { quietEmails: true })
  // Two items of the backlog are his (published ones: the change is published too).
  const items = DEMO_LEAVING.backlog.filter((id) => raw.has(id))
  if (items.length) app.content.actions(as, items.flatMap((id): Action[] => [{ actionType: 'edit', id, patch: { set: { assignee: person } } }, { actionType: 'publish', id }]), { quietEmails: true })
  app.sharing.update(as, DEMO_LEAVING.restricted, { restricted: true })
  const svc = releases(app), hours = (h: number) => new Date(Date.now() + h * 3600e3).toISOString()
  const late = svc.scheduleDocument(as, { documentId: DEMO_LEAVING.waiting, action: 'publish', at: hours(1), timezone: 'Europe/Bratislava' })
  svc.scheduleDocument(as, { documentId: DEMO_LEAVING.planned, action: 'publish', at: hours(7 * 24), timezone: 'Europe/Bratislava' })
  // Its time was yesterday: the scheduler finds that he may not publish any more, and the post waits.
  stmt(app.admin.db, 'UPDATE document_schedules SET run_at = ? WHERE id = ?').run(hours(-20), late.id)
  svc.runDue(new Date())
}
