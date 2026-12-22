// TES-538: people who leave. A deleted account's comments stay, shown with the author "Former member" (`former: true`,
// no email), as are mentions of them and who resolved or trashed; they are not in the mention list, cannot be
// mentioned and are never notified or emailed. A member removed from the project (the account kept) keeps their name.
// And the purge flags the Studio's Trash tab reads: `can.purge` for project admins only, a purged placeholder leaves the
// Trash, and a second purge is 409 comment_purged.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { setInstanceModules, onlyModules } from '../src/modules.ts'
import { FORMER_MEMBER } from '../src/comments/service.ts'
import { updatesOf } from './inbox-helpers.ts' // TES-879: a person's notices are the Inbox's Updates

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const V = `/v1/projects/${h.pid}`
const C = `${P}/comments/production`
/** TES-649: the comments in the one Trash, of one document (or every one). */
const trashOf = async (doc: string | null, who: object = {}) => ((await h.call('GET', `${P}/trash/production?kind=comments`, who)).json.items as any[]).filter((i) => !doc || i.on?.id === doc)
type Member = Awaited<ReturnType<typeof h.member>>
const as = (m: Member) => ({ cookie: m.cookie, csrf: m.csrf })
const mutate = async (mutations: unknown[]) => { const r = await h.call('POST', `${P}/data/mutate/production`, { body: { mutations } }); assert.equal(r.status, 200, r.text) }
const add = async (who: Member, body: Record<string, unknown>) => {
  const r = await h.call('POST', C, { ...as(who), body })
  assert.equal(r.status, 201, r.text)
  return r.json as { comment: { id: string }; thread: { id: string } }
}
const mails = () => h.app.email.store.listMessages({ projectId: h.pid, source: ['notification'], limit: 500 })
const notificationsOf = (userId: string) => Number((h.app.admin.db.prepare('SELECT COUNT(*) AS n FROM comment_notifications WHERE user_id = ?').get(userId) as { n: number }).n)
let editor: Member

test('setup', async () => {
  const schema = { types: [{ name: 'page', type: 'document', options: { comments: true }, fields: [{ name: 'title', type: 'string' }] }] }
  assert.equal((await h.call('POST', `${V}/schema/deploy`, { body: { schema } })).status, 200)
  setInstanceModules(h.app, onlyModules(['workspace.comments']), { replace: true })
  editor = await h.member('edith@people.test', 'editor')
})

test('a deleted account: its comments stay as "Former member", without email or notifications', async () => {
  await mutate([{ create: { _id: 'drafts.a1', _type: 'page', title: 'Leaving' } }])
  const lea = await h.member('lea@people.test', 'admin')
  const t = await add(lea, { documentId: 'a1', body: 'Lea starts a thread' })
  await add(editor, { documentId: 'a1', body: `Thanks <@${lea.user.id}>` })
  const trashed = await add(editor, { documentId: 'a1', body: 'Trashed by Lea' })
  assert.equal((await h.call('DELETE', `${C}/${trashed.comment.id}`, as(lea))).status, 200)
  assert.equal((await h.call('POST', `${C}/${t.comment.id}/resolve`, { ...as(lea), body: { resolved: true } })).status, 200)
  assert.ok(notificationsOf(lea.user.id) >= 1)

  // An instance admin deletes the account (not only the membership).
  const del = await h.call('DELETE', `/v1/instance/users/${lea.user.id}`)
  assert.equal(del.status, 200, del.text)
  assert.equal(h.app.admin.userById(lea.user.id), undefined)
  assert.equal(notificationsOf(lea.user.id), 0, 'their notifications go with the account')

  const all = (await h.call('GET', `${C}?documentId=a1&status=all`, as(editor))).json
  const thread = all.threads.find((x: any) => x.id === t.comment.id)
  const first = thread.comments[0]
  assert.deepEqual([first.body, first.author.name, first.author.former, first.author.kind, first.author.id], ['Lea starts a thread', FORMER_MEMBER, true, 'user', lea.user.id])
  assert.ok(!JSON.stringify(all).includes('lea@people.test'), 'no email anywhere')
  assert.equal(thread.resolved.by.name, FORMER_MEMBER, 'who resolved')
  const mention = all.threads.flatMap((x: any) => x.comments).find((c: any) => c.body.startsWith('Thanks'))
  assert.deepEqual(mention.mentions, [{ id: lea.user.id, name: FORMER_MEMBER, former: true }])
  const bin = await trashOf('a1')
  assert.equal(bin.find((c: any) => c.id === trashed.comment.id).deletedBy, FORMER_MEMBER, 'who trashed')
  assert.ok(!all.threads.flatMap((x: any) => x.comments).some((c: any) => c.author.id === editor.user.id && c.author.former), 'living authors are not former')

  // Not in the mention list, refused as a mention, never notified or emailed (a reply in their thread).
  const people = (await h.call('GET', `${C}/people?documentId=a1`, as(editor))).json.people
  assert.ok(!people.some((p: any) => p.id === lea.user.id))
  assert.equal((await h.call('POST', C, { ...as(editor), body: { documentId: 'a1', body: `<@${lea.user.id}> are you there?` } })).json.error.code, 'mention_not_allowed')
  const before = mails().length
  await h.call('POST', `${C}/${t.comment.id}/resolve`, { ...as(editor), body: { resolved: false } })
  await add(editor, { threadId: t.comment.id, body: 'A reply in Lea\'s thread' })
  assert.equal(notificationsOf(lea.user.id), 0)
  assert.equal(mails().length, before, 'nobody to email: the only other author is gone')
  // Notifications of others show the former member's comment by that name.
  await add(editor, { documentId: 'a1', body: 'Edith keeps going' })
  const n = (await updatesOf(h.call, h.pid, as(editor))).json.notifications as any[]
  assert.ok(n.every((x) => x.comment.author.name !== 'lea@people.test'))

  // The thread can be trashed by an admin, and its replies still answer as before.
  assert.equal((await h.call('DELETE', `${C}/${t.comment.id}`)).status, 200, 'an admin trashes a former member\'s comment')
})

test('a member removed from the project keeps their name on their comments', async () => {
  await mutate([{ create: { _id: 'drafts.a2', _type: 'page', title: 'Moving on' } }])
  const max = await h.member('max@people.test', 'editor')
  await h.call('PATCH', '/v1/auth/me', { ...as(max), body: { name: 'Max Mover' } })
  const c = await add(max, { documentId: 'a2', body: 'Max was here' })
  const removed = await h.call('DELETE', `${V}/members/${max.user.id}`)
  assert.ok(removed.status < 300, removed.text)
  const t = (await h.call('GET', `${C}?documentId=a2`, as(editor))).json.threads[0]
  const mine = t.comments.find((x: any) => x.id === c.comment.id)
  assert.equal(mine.author.name, h.app.admin.userById(max.user.id)!.name || 'max@people.test')
  assert.notEqual(mine.author.name, FORMER_MEMBER)
  assert.equal(mine.author.former, undefined)
  assert.ok(!(await h.call('GET', `${C}/people?documentId=a2`, as(editor))).json.people.some((p: any) => p.id === max.user.id), 'not mentionable once removed')
})

test('purge flags: admins only; a purged placeholder leaves the Trash; a second purge is 409 comment_purged', async () => {
  await mutate([{ create: { _id: 'drafts.a3', _type: 'page', title: 'Purge flags' } }])
  const root = await add(editor, { documentId: 'a3', body: 'Root' })
  await add(editor, { threadId: root.comment.id, body: 'Reply' })
  const leaf = await add(editor, { documentId: 'a3', body: 'Leaf' })
  for (const id of [root.comment.id, leaf.comment.id]) assert.equal((await h.call('DELETE', `${C}/${id}`, as(editor))).status, 200)
  const mine = await trashOf('a3', as(editor))
  assert.deepEqual(mine.map((c) => [c.can.restore, c.can.purge]), [[true, false], [true, false]], 'the author restores but does not purge')
  const asAdmin = await trashOf('a3')
  assert.ok(asAdmin.every((c) => c.can.purge && c.can.restore))
  const live = (await h.call('GET', `${C}?documentId=a3`)).json.threads.flatMap((t: any) => t.comments) as any[]
  assert.ok(live.every((c) => c.can.purge === !!c.trashed), 'only comments in the Trash (the trashed first comment shows as its placeholder)')
  assert.equal((await h.call('POST', `${P}/trash/production/purge`, { ...as(editor), body: { kind: 'comments', id: root.comment.id } })).json.error.code, 'forbidden')
  assert.equal((await h.call('POST', `${P}/trash/production/purge`, { body: { kind: 'comments', id: root.comment.id } })).json.placeholder, true)
  const after = await trashOf('a3')
  assert.deepEqual(after.map((c: any) => c.id), [leaf.comment.id], 'the placeholder is no longer in the Trash')
  assert.equal((await trashOf(null)).some((c: any) => c.id === root.comment.id), false, 'across documents either')
  const again = await h.call('POST', `${P}/trash/production/purge`, { body: { kind: 'comments', id: root.comment.id } })
  assert.deepEqual([again.status, again.json.error.code], [409, 'comment_purged'])
  const placeholder = (await h.call('GET', `${C}?documentId=a3`)).json.threads[0].comments[0]
  assert.deepEqual([placeholder.body, placeholder.can.purge, placeholder.can.restore], ['', false, false])
})
