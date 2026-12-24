// TES-561: the demo's preview links (docs/getting-started/demo/what-the-demo-shows.md, checked by
// test/demo-showcase.test.ts): the draft post "Edit in two passes" shared with a freelance reviewer, the open release
// "Services rewrite" shared with a client, three files of the media library (one of them private) shared with a
// venue, a link that expired last week and one that was revoked. Their addresses are
// made here and shown nowhere: Settings › Preview links copies them again on a server with SEPARE_SECRET_KEY, and a
// new link is one click away (Share on the post, the release or a file).
import type { App } from '../../server/context.ts'
import type { Ctx } from '../../content/service.ts'
import type { User } from '../../store/types.ts'
import { resolveAccess } from '../../auth/permissions.ts'
import { previewLinks } from '../../preview-links/service.ts'

const DAY = 86_400_000

export function seedPreviewLinks(app: App, o: { ctx: Ctx; owner: User; people: Record<string, User>; release: string; /** Asset ids; one is private. */ files: string[] }) {
  const svc = previewLinks(app)
  if (svc.list(o.ctx.project, o.ctx.access).length) return // a seed over an existing project keeps its links
  const as = (user: User): Ctx => ({ ...o.ctx, access: resolveAccess({ kind: 'user', user }, o.ctx.project.id, () => 'owner') })
  const now = Date.now()
  svc.create(as(o.people.editor), { document: 'editing-in-two-passes', label: 'Jonas, freelance copy editor', expiresInDays: 7 }, now - 2 * DAY)
  svc.create(as(o.owner), { release: o.release, label: 'Northwind, review of the new Services copy', expiresInDays: 14 }, now - DAY)
  // Files for somebody without an account: the private contract opens through this link only.
  svc.create(as(o.people.editor), { files: o.files, label: 'Old Market Hall, contract and programme', expiresInDays: 30 }, now - DAY)
  // Ended links, so the list has every status: one that ran out, one that was turned off.
  svc.create(as(o.people.editor), { document: 'internal-links-that-help', label: 'Legal check', expiresInDays: 3 }, now - 9 * DAY)
  // By the editor as well: a seed over an existing data directory reuses its admin, whose account may not be active.
  const old = svc.create(as(o.people.editor), { document: 'editing-in-two-passes', label: 'Sent to the wrong address', expiresInDays: 7 }, now - 3 * DAY)
  svc.revoke(o.ctx.project, as(o.people.editor).access, [old.link.id], now - 3 * DAY + 600_000)
}
