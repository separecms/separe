// TES-556: the demo's restricted document (docs/getting-started/demo/what-the-demo-shows.md, checked by
// test/demo-showcase.test.ts): the guide page "Pay review 2027" and the page below it, restricted by the demo admin and
// shared with Mira (an editor) at the edit level. Other members (Leo, the viewers) do not see either page anywhere:
// lists, search, the page tree, activity, the assistant. Project admins always do.
// TES-852: and a locked one: the guide page "Publishing" (and "Scheduled releases" below it) is read by everyone and
// on the website as before, but only Mira (edit) and the project admins change it.
import type { App } from '../../server/context.ts'
import type { Ctx } from '../../content/service.ts'
import type { User } from '../../store/types.ts'
import { resolveAccess } from '../../auth/permissions.ts'

export const DEMO_RESTRICTED = { id: 'guide-pay-review', child: 'guide-pay-bands', title: 'Pay review 2027', childTitle: 'Pay bands', sharedWith: 'mira@example.com', level: 'edit' } as const

export const DEMO_LOCKED = { id: 'guide-publishing', child: 'guide-releases', title: 'Publishing', editor: 'mira@example.com', reader: 'leo@example.com' } as const

export function seedRestricted(app: App, o: { ctx: Ctx; owner: User }) {
  const raw = app.store.load(o.ctx.ds)
  if (raw.has(DEMO_RESTRICTED.id) || raw.has(`drafts.${DEMO_RESTRICTED.id}`)) return // a seed over an existing project keeps it
  const mira = app.admin.userByEmail(DEMO_RESTRICTED.sharedWith) // Mira Novak, an editor (./people.ts)
  if (!mira) return
  app.content.actions(o.ctx, [
    { actionType: 'create', type: 'guide', id: DEMO_RESTRICTED.id, attributes: { _lang: 'en', title: DEMO_RESTRICTED.title, slug: 'pay-review-2027', order: 50, _visibility: 'private',
      summary: 'How the 2027 pay review runs. Shared with Mira only.',
      body: 'The review runs in March. Only the people on this page\'s Share list and the project admins can open it, and the page below it follows.' } },
    { actionType: 'create', type: 'guide', id: DEMO_RESTRICTED.child, attributes: { _lang: 'en', title: DEMO_RESTRICTED.childTitle, slug: 'pay-bands', order: 10, parent: DEMO_RESTRICTED.id,
      summary: 'The bands for each role.', body: 'Inherits the access of "Pay review 2027": nobody else sees it in lists, search or the page tree.' } },
  ])
  app.content.actions(o.ctx, [{ actionType: 'publish', id: DEMO_RESTRICTED.id }, { actionType: 'publish', id: DEMO_RESTRICTED.child }])
  const asOwner: Ctx = { ...o.ctx, access: resolveAccess({ kind: 'user', user: o.owner }, o.ctx.project.id, () => 'owner') }
  app.sharing.update(asOwner, DEMO_RESTRICTED.id, { restricted: true, add: [{ user: mira.id, level: DEMO_RESTRICTED.level }] })
}

/** TES-852: lock the guide page "Publishing" (the demo admin with full, Mira with edit); the page below it follows. */
export function seedLocked(app: App, o: { ctx: Ctx; owner: User }) {
  const raw = app.store.load(o.ctx.ds)
  if (!raw.has(DEMO_LOCKED.id) || app.sharing.rows(o.ctx.ds).has(DEMO_LOCKED.id)) return
  const mira = app.admin.userByEmail(DEMO_LOCKED.editor)
  if (!mira) return
  const asOwner: Ctx = { ...o.ctx, access: resolveAccess({ kind: 'user', user: o.owner }, o.ctx.project.id, () => 'owner') }
  app.sharing.update(asOwner, DEMO_LOCKED.id, { generalAccess: 'view', add: [{ user: mira.id, level: 'edit' }] })
}
