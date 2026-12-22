// TES-521 review: comments belong to the very document they were written on (a reused id never inherits them; hard
// deletes, erasures and dataset replaces forget them), the email log holds no document titles, a trashed
// first comment with live replies stays as a placeholder until they go, people lists keep emails to Studio sessions,
// the admin purge, the caps on comment emails and comment writes, paging and the unread count, edits re-check only
// new mentions, see-as, private titles in the activity log, anchor quotes, every credential kind, disabled and removed
// members, and retention while the module is off.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { setInstanceModules, onlyModules } from '../src/modules.ts'
import { comments, COMMENT_LIMITS, EMAIL_PER_SENDER } from '../src/comments/service.ts'
import { replaceDataset } from '../src/dataops/core.ts'
import { runRevisionRetention } from '../src/content/retention.ts'
import { parseCall } from '../src/mcp/api.ts'
import { activityEvents } from './activity-helpers.ts'
import { updatesOf } from './inbox-helpers.ts' // TES-879: a person's notices are the Inbox's Updates

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const V = `/v1/projects/${h.pid}`
const C = `${P}/comments/production`
type Member = Awaited<ReturnType<typeof h.member>>
const as = (m: Member) => ({ cookie: m.cookie, csrf: m.csrf })
const mutate = async (mutations: unknown[], o: Record<string, unknown> = {}) => {
  const r = await h.call('POST', `${P}/data/mutate/production`, { ...o, body: { mutations } })
  assert.equal(r.status, 200, r.text)
}
const add = async (who: Member | { token: string }, body: Record<string, unknown>) => {
  const r = await h.call('POST', C, { ...('token' in who ? who : as(who)), body })
  assert.equal(r.status, 201, r.text)
  return r.json as { comment: { id: string }; thread: { id: string } }
}
const rows = (documentId: string) => Number((h.app.admin.db.prepare('SELECT COUNT(*) AS n FROM comments WHERE document_id = ?').get(documentId) as { n: number }).n)
const ds = () => h.app.admin.dataset(h.pid, 'production')!
const mails = () => h.app.email.store.listMessages({ projectId: h.pid, source: ['notification'], limit: 500 })

const SCHEMA = { types: [
  { name: 'page', type: 'document', options: { comments: true }, fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'array', of: [{ type: 'block' }] }] },
  { name: 'note', type: 'document', perDocumentVisibility: true, options: { comments: true }, fields: [{ name: 'title', type: 'string' }] },
  { name: 'memo', type: 'document', visibility: 'private', options: { comments: true }, fields: [{ name: 'title', type: 'string' }] },
] }
let editor: Member, viewer: Member, scoped: Member, other: Member

test('setup', async () => {
  assert.equal((await h.call('POST', `${V}/schema/deploy`, { body: { schema: SCHEMA } })).status, 200)
  setInstanceModules(h.app, onlyModules(['workspace.comments']), { replace: true })
  editor = await h.member('edith@rev.test', 'editor')
  viewer = await h.member('vera@rev.test', 'viewer')
  other = await h.member('otto@rev.test', 'contributor')
  const role = await h.call('POST', `${V}/roles`, { body: { name: 'Pages only', permissions: ['content:read', 'content:write'], types: { read: ['page'], write: ['page'] } } })
  scoped = await h.member('sam@rev.test', role.json.role.id)
})

test('a reused id never inherits comments: after the Trash, a private-type erasure and a dataset replace', async () => {
  // A private document in the Trash; a role that cannot read it makes a page with the same id.
  await mutate([{ create: { _id: 'drafts.q1', _type: 'note', title: 'Secret', _visibility: 'private' } }])
  const c = await add(editor, { documentId: 'q1', body: 'private remark' })
  await mutate([{ delete: { id: 'drafts.q1' } }])
  assert.ok((await h.call('GET', `${P}/trash/production`)).json.items.some((i: any) => i.id === 'q1'), 'in the Trash')
  await mutate([{ create: { _id: 'drafts.q1', _type: 'page', title: 'Mine' } }], as(scoped))
  const l = await h.call('GET', `${C}?documentId=q1&status=all`, as(scoped))
  assert.deepEqual([l.status, l.json.total], [200, 0], JSON.stringify(l.json).slice(0, 200))
  assert.equal((await h.call('GET', `${C}/${c.comment.id}`, as(scoped))).status, 404)
  assert.deepEqual((await h.call('GET', `${C}/counts?ids=q1`, as(scoped))).json.counts, {})
  assert.equal((await h.call('POST', C, { ...as(scoped), body: { threadId: c.comment.id, body: 'x' } })).status, 404)
  assert.ok(!(await h.call('GET', C, as(editor))).json.threads.some((t: any) => t.documentId === 'q1'), 'not in the list across documents either')
  // Even the editor (who could read the note) sees nothing on the new page.
  assert.equal((await h.call('GET', `${C}?documentId=q1&status=all`, as(editor))).json.total, 0)

  // A private type has no Trash: deleting it erases the document, and its comments go with it.
  await mutate([{ create: { _id: 'drafts.m1', _type: 'memo', title: 'Layoff plan' } }])
  await add(editor, { documentId: 'm1', body: 'SECRET' })
  await mutate([{ delete: { id: 'drafts.m1' } }])
  assert.equal(rows('m1'), 0, 'erased with the document')
  await mutate([{ create: { _id: 'drafts.m1', _type: 'page', title: 'Hello' } }], as(scoped))
  assert.equal((await h.call('GET', `${C}?documentId=m1&status=all`, as(scoped))).json.total, 0)

  // A dataset replace (an import or a snapshot restore) that leaves a document out deletes its comments.
  await mutate([{ create: { _id: 'drafts.r1', _type: 'page', title: 'Replaced away' } }])
  await add(editor, { documentId: 'r1', body: 'gone soon' })
  const project = h.app.project(h.pid)
  const docs = [...h.app.store.load(ds()).values()].filter((d) => !String(d._id).endsWith('r1'))
  replaceDataset(h.app, project, ds(), docs as never, { author: 'test', kind: 'import' })
  assert.equal(rows('r1'), 0, 'gone with the document')
})

test('a trashed first comment with live replies stays as a placeholder through retention; reply and resolve still work', async () => {
  await mutate([{ create: { _id: 'drafts.y1', _type: 'page', title: 'Y' } }])
  const root = await add(editor, { documentId: 'y1', body: 'root' })
  const rep = await add(viewer, { threadId: root.comment.id, body: 'reply by vera' })
  assert.equal((await h.call('DELETE', `${C}/${root.comment.id}`, as(editor))).status, 200)
  const far = new Date(Date.now() + 1000).toISOString()
  assert.equal(comments(h.app).expireTrashed(ds(), far, true), 0, 'a first comment with live replies does not expire')
  assert.equal(comments(h.app).expireTrashed(ds(), far, false), 0)
  const list = await h.call('GET', `${C}?documentId=y1&status=all`, as(viewer))
  assert.equal(list.json.total, 1)
  assert.equal(list.json.threads[0].comments[0].body, '')
  assert.equal((await h.call('GET', `${C}/${rep.comment.id}`, as(viewer))).status, 200)
  assert.equal((await h.call('POST', C, { ...as(editor), body: { threadId: rep.comment.id, body: 'reply 2' } })).status, 201)
  assert.equal((await h.call('POST', `${C}/${rep.comment.id}/resolve`, { ...as(editor), body: {} })).status, 200)
  assert.equal((await h.call('PATCH', `${C}/${rep.comment.id}`, { ...as(viewer), body: { body: 'edited' } })).status, 200)
  // Once the replies are gone too, the whole thread expires.
  const thread = (await h.call('GET', `${C}/${rep.comment.id}`, as(viewer))).json.thread
  for (const c of thread.comments.filter((x: any) => !x.trashed)) assert.equal((await h.call('DELETE', `${C}/${c.id}`)).status, 200)
  assert.equal(comments(h.app).expireTrashed(ds(), new Date(Date.now() + 1000).toISOString(), false), 3)
  assert.equal(rows('y1'), 0)
})

test('email subjects name no document; the body does', async () => {
  await mutate([{ create: { _id: 'drafts.z1', _type: 'page', title: 'Acquisition of Foo Corp' } }])
  await add(editor, { documentId: 'z1', body: `<@${viewer.user.id}> look` })
  const tok = await h.token(['email:read'])
  const log = await h.call('GET', `${V}/email/messages?source=notification`, { token: tok })
  assert.equal(log.status, 200, log.text)
  assert.ok(log.json.messages.length >= 1)
  assert.ok(log.json.messages.every((m: any) => !m.subject.includes('Acquisition')), JSON.stringify(log.json.messages.map((m: any) => m.subject)))
  const sent = mails().find((m) => m.to.includes(viewer.user.email))!
  assert.equal(sent.subject, 'Mention from edith@rev.test · Security')
})

test('people: emails for admins and publishers in the Studio; agent credentials and tokens get ids and names; organization administrators are listed', async () => {
  const session = (await h.call('GET', `${C}/people?documentId=z1`, as(viewer))).json.people
  assert.ok(session.length > 0 && session.every((p: any) => p.email === undefined), 'TES-865: a viewer gets names only')
  const owner = (await h.call('GET', `${C}/people?documentId=z1`)).json.people
  assert.ok(owner.every((p: any) => typeof p.email === 'string'), 'an admin in the Studio gets the emails')
  const pat = (await h.call('POST', '/v1/auth/agent-tokens', { ...as(viewer), body: { label: 'agent' } })).json.secret as string
  const r = await h.call('POST', '/mcp?toolsets=all', { token: pat, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_comments', arguments: { project: h.pid, documentId: 'z1', people: true } } } })
  const out = r.json.result.structuredContent ?? JSON.parse(r.json.result.content[0].text)
  assert.ok(out.people.length > 0 && out.people.every((p: any) => p.email === undefined && p.id && p.name), JSON.stringify(out.people).slice(0, 200))
  const tok = await h.token(['content:read', 'content:write'])
  assert.ok((await h.call('GET', `${C}/people?documentId=z1`, { token: tok })).json.people.every((p: any) => p.email === undefined))
  // An administrator of the project's organization who is not a member.
  const { hashPassword } = await import('../src/auth/password.ts')
  const boss = h.app.admin.createUser({ email: 'boss@rev.test', name: 'Org Boss', passwordHash: await hashPassword('member-password-1'), status: 'active' })
  const oid = h.app.identity.orgs.ofProject(h.pid)!
  const added = await h.call('POST', `/v1/organizations/${oid}/members`, { body: { currentPassword: 'owner-password-1', email: 'boss@rev.test', role: 'administrator' } })
  assert.ok(added.status < 300, added.text)
  assert.ok((await h.call('GET', `${C}/people?documentId=z1`, as(viewer))).json.people.some((p: any) => p.id === boss.id))
  await add(editor, { documentId: 'z1', body: `<@${boss.id}> for you` })
})

test('purge: admins delete a trashed comment for good; a first comment with replies stays as an empty placeholder', async () => {
  await mutate([{ create: { _id: 'drafts.p9', _type: 'page', title: 'Purge' } }])
  const leaf = await add(editor, { documentId: 'p9', body: 'leaf' })
  const root = await add(editor, { documentId: 'p9', body: 'root text' })
  await add(viewer, { threadId: root.comment.id, body: 'a reply' })
  assert.equal((await h.call('POST', `${P}/trash/production/purge`, { body: { kind: 'comments', id: leaf.comment.id } })).json.error.code, 'comment_not_trashed')
  await h.call('DELETE', `${C}/${leaf.comment.id}`, as(editor))
  await h.call('DELETE', `${C}/${root.comment.id}`, as(editor))
  assert.equal((await h.call('POST', `${P}/trash/production/purge`, { ...as(editor), body: { kind: 'comments', id: leaf.comment.id } })).status, 403, 'admins only')
  const dry = await h.call('POST', `${P}/trash/production/purge`, { body: { kind: 'comments', id: root.comment.id, dryRun: true } })
  assert.deepEqual([dry.status, dry.json.placeholder, dry.json.dryRun], [200, true, true])
  assert.equal((await h.call('POST', `${P}/trash/production/purge`, { body: { kind: 'comments', id: leaf.comment.id } })).status, 200)
  assert.equal((await h.call('POST', `${P}/trash/production/purge`, { body: { kind: 'comments', id: root.comment.id } })).status, 200)
  assert.equal(h.app.admin.db.prepare('SELECT COUNT(*) AS n FROM comments WHERE id = ?').get(leaf.comment.id)!.n, 0)
  const kept = h.app.admin.db.prepare('SELECT body FROM comments WHERE id = ?').get(root.comment.id) as { body: string }
  assert.equal(kept.body, '', 'the text is gone')
  assert.equal((await h.call('POST', `${P}/trash/production/restore`, { body: { kind: 'comments', id: root.comment.id } })).json.error.code, 'comment_purged')
  assert.equal(activityEvents(h.app, { projectId: h.pid, action: 'comment.purged' }).length, 2)
})

test('caps: at most a few emails from one author to one person; a write limit per author', async () => {
  await mutate([{ create: { _id: 'drafts.s1', _type: 'page', title: 'Spam' } }])
  const before = mails().filter((m) => m.to.includes(other.user.email)).length
  for (let i = 0; i < EMAIL_PER_SENDER + 3; i++) await add(editor, { documentId: 's1', body: `<@${other.user.id}> ping ${i}` })
  assert.equal(mails().filter((m) => m.to.includes(other.user.email)).length - before, EMAIL_PER_SENDER, 'new threads too')
  assert.ok((await updatesOf(h.call, h.pid, as(other))).json.unread >= EMAIL_PER_SENDER + 3, 'in-app they all show')
  // The write limit: a token writes until it is reached, then gets 429.
  const tok = await h.token(['content:read', 'content:write'])
  let status = 0
  for (let i = 0; i <= COMMENT_LIMITS.perAuthor; i++) status = (await h.call('POST', C, { token: tok, body: { documentId: 's1', body: `bulk ${i}` } })).status
  assert.equal(status, 429)
  assert.equal((await h.call('POST', C, { token: tok, body: { documentId: 's1', body: 'more' } })).json.error.code, 'comment_rate_limited')
})

test('paging across documents keeps total; unread counts every notification', async () => {
  // TES-638: page and pageSize with the paging answer; limit and offset are refused.
  const first = await h.call('GET', `${C}?pageSize=2`, as(editor))
  assert.equal(first.json.threads.length, 2)
  assert.deepEqual([first.json.page, first.json.pageSize, first.json.sort, first.json.order, first.json.pages], [1, 2, 'time', 'desc', Math.ceil(first.json.total / 2)])
  const all = await h.call('GET', `${C}?pageSize=200`, as(editor))
  assert.equal(all.json.total, first.json.total)
  const second = await h.call('GET', `${C}?pageSize=2&page=2`, as(editor))
  assert.notDeepEqual(second.json.threads.map((t: any) => t.id), first.json.threads.map((t: any) => t.id))
  assert.deepEqual(second.json.threads.map((t: any) => t.id), all.json.threads.slice(2, 4).map((t: any) => t.id))
  const oldest = await h.call('GET', `${C}?pageSize=200&order=asc`, as(editor))
  assert.deepEqual(oldest.json.threads.map((t: any) => t.id), [...all.json.threads].reverse().map((t: any) => t.id))
  for (const old of ['limit=2', 'offset=2']) {
    const r = await h.call('GET', `${C}?${old}`, as(editor))
    assert.deepEqual([r.status, r.json.error.code], [400, 'bad_request'], old)
  }
  // 600 unread notifications for one person: the Inbox counts them all (TES-879: no cap at 100), the list shows a page.
  const c = await add(editor, { documentId: 's1', body: 'many' })
  const counted = async () => (await h.call('GET', `${V}/inbox/counts`, as(scoped))).json.updates as number
  const before = await counted()
  const insert = h.app.admin.db.prepare("INSERT INTO comments (id, project_id, dataset_id, document_id, document_type, document_created_at, thread_id, body, mentions, author_kind, author_id, created_at) SELECT ?, project_id, dataset_id, document_id, document_type, document_created_at, ?, body, mentions, author_kind, author_id, '2020-01-01T00:00:00.000Z' FROM comments WHERE id = ?")
  const note = h.app.admin.db.prepare('INSERT INTO comment_notifications (id, user_id, project_id, comment_id, reason, created_at) VALUES (?,?,?,?,?,?)')
  for (let i = 0; i < 600; i++) { insert.run(`cmt_bulk${i}`, `cmt_bulk${i}`, c.comment.id); note.run(`cnt_bulk${i}`, scoped.user.id, h.pid, `cmt_bulk${i}`, 'mention', new Date().toISOString()) }
  assert.equal(await counted(), before + 600)
  const mine = await updatesOf(h.call, h.pid, as(scoped))
  assert.equal(mine.json.notifications.length, 200, 'a page of the newest')
  assert.ok(mine.json.notifications.every((x: any) => x.reason === 'mention' && x.comment.id.startsWith('cmt_bulk')))
})

test('edits re-check only new mentions; see-as cannot mark notifications read; activity keeps no private titles; quotes over 500 characters are 400', async () => {
  await mutate([{ create: { _id: 'drafts.e1', _type: 'page', title: 'Edits' } }])
  const c = await add(editor, { documentId: 'e1', body: `<@${other.user.id}> please` })
  // Otto loses access to pages; the edit keeps his mention but cannot add Sam's... Sam reads pages: allowed. A memo-only member cannot be added.
  const memoOnly = await h.call('POST', `${V}/roles`, { body: { name: 'Memos only', permissions: ['content:read'], types: { read: ['memo'], write: [] } } })
  assert.equal((await h.call('PATCH', `${V}/members/${other.user.id}`, { body: { role: memoOnly.json.role.id } })).status, 200)
  assert.equal((await h.call('PATCH', `${C}/${c.comment.id}`, { ...as(editor), body: { body: `<@${other.user.id}> please, now` } })).status, 200, 'the earlier mention is not checked again')
  assert.equal((await h.call('PATCH', `${C}/${c.comment.id}`, { ...as(editor), body: { body: `<@${other.user.id}> and <@${scoped.user.id}>` } })).status, 200)
  const vic = await h.member('vic@rev.test', memoOnly.json.role.id)
  assert.equal((await h.call('PATCH', `${C}/${c.comment.id}`, { ...as(editor), body: { body: `<@${vic.user.id}>` } })).json.error.code, 'mention_not_allowed')
  assert.equal((await h.call('PATCH', `${V}/members/${other.user.id}`, { body: { role: 'contributor' } })).status, 200)
  // See as another user: marking their notifications read is a write in their name.
  const start = await h.call('POST', '/v1/see-as', { body: { userId: other.user.id, projectId: h.pid, allowChanges: true } })
  assert.equal(start.status, 201, start.text)
  try {
    assert.equal((await updatesOf(h.call, h.pid)).status, 200)
    const r = await h.call('POST', `${V}/inbox/state`, { body: { ids: ['cnt_x'], read: true } })
    assert.deepEqual([r.status, r.json.error?.code], [403, 'see_as_read_only'])
  } finally { await h.call('DELETE', '/v1/see-as') }
  // A comment on a private document: the activity event names its type, never its title.
  await mutate([{ create: { _id: 'drafts.m2', _type: 'memo', title: 'Secret memo title' } }])
  await add(editor, { documentId: 'm2', body: 'noted' })
  const ev = activityEvents(h.app, { projectId: h.pid, action: 'comment.created' }).filter((e) => e.target.id === 'm2')
  assert.equal(ev.length, 1)
  assert.ok(!JSON.stringify(ev).includes('Secret memo title'))
  assert.equal(ev[0].docType, 'memo')
  // Quotes: up to 500 characters; more is refused, not cut.
  assert.equal((await h.call('POST', C, { ...as(editor), body: { documentId: 'e1', body: 'x', anchor: { text: 'a'.repeat(501) } } })).status, 400)
  assert.equal((await h.call('POST', C, { ...as(editor), body: { documentId: 'e1', body: 'x', anchor: { text: 'a'.repeat(500) } } })).status, 201)
})

test('credentials: a token of another dataset, an organization token and instance tokens', async () => {
  assert.equal((await h.call('POST', `${V}/datasets/staging`, { body: {} })).status < 300 || true, true)
  await h.call('POST', `${V}/datasets`, { body: { name: 'staging', visibility: 'private' } })
  const staging = await h.token(['content:read', 'content:write'], { datasets: ['staging'] })
  assert.equal((await h.call('GET', `${C}?documentId=z1`, { token: staging })).json.error.code, 'comments_forbidden')
  const oid = h.app.identity.orgs.ofProject(h.pid)!
  const orgTok = await h.call('POST', `/v1/organizations/${oid}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'org robot', role: 'administrator' } })
  assert.equal(orgTok.status, 201, orgTok.text)
  const o = await h.call('GET', `${C}?documentId=z1`, { token: orgTok.json.secret })
  assert.equal(o.status, 200, o.text)
  const inst = await h.call('POST', '/v1/instance/tokens', { body: { currentPassword: 'owner-password-1', label: 'Reader', scope: 'read', expiresInDays: 1 } })
  assert.equal(inst.status, 201, inst.text)
  assert.equal((await h.call('GET', `${C}?documentId=z1`, { token: inst.json.secret })).json.error.code, 'comments_forbidden', 'a read-only instance token is a website reader')
  // call_api judges the comment routes like the comment tools.
  assert.deepEqual([parseCall({ method: 'GET', path: `${P}/comments/production` }).group, parseCall({ method: 'POST', path: `${P}/comments/production` }).group], ['content.read', 'content.write'])
})

test('a disabled or removed member: mentions refused, notifications and emails dropped', async () => {
  await mutate([{ create: { _id: 'drafts.d1', _type: 'page', title: 'Leavers' } }])
  const dora = await h.member('dora@rev.test', 'editor')
  const t = await add(dora, { documentId: 'd1', body: 'Dora starts a thread' })
  await add(editor, { documentId: 'd1', body: `<@${dora.user.id}> hello` })
  assert.ok((await updatesOf(h.call, h.pid, as(dora))).json.notifications.length >= 1)
  h.app.admin.updateUser(dora.user.id, { status: 'disabled' })
  assert.equal((await h.call('POST', C, { ...as(editor), body: { documentId: 'd1', body: `<@${dora.user.id}> again` } })).json.error.code, 'mention_not_allowed')
  const before = mails().filter((m) => m.to.includes(dora.user.email)).length
  await add(editor, { threadId: t.comment.id, body: 'a reply Dora would hear about' })
  assert.equal(mails().filter((m) => m.to.includes(dora.user.email)).length, before, 'no email to a disabled account')
  h.app.admin.updateUser(dora.user.id, { status: 'active' })
  assert.equal((await h.call('DELETE', `${V}/members/${dora.user.id}`)).status < 300, true)
  assert.equal((await h.call('POST', C, { ...as(editor), body: { documentId: 'd1', body: `<@${dora.user.id}> gone` } })).json.error.code, 'mention_not_allowed')
  const n = await updatesOf(h.call, h.pid, as(dora))
  assert.ok(n.status >= 400 || n.json.notifications.length === 0, 'a removed member has no notifications')
})

test('retention while the module is off: runRevisionRetention still empties the comment Trash', async () => {
  await mutate([{ create: { _id: 'drafts.o1', _type: 'page', title: 'Off' } }])
  const c = await add(editor, { documentId: 'o1', body: 'old' })
  await h.call('DELETE', `${C}/${c.comment.id}`, as(editor))
  setInstanceModules(h.app, onlyModules([]), { replace: true })
  try {
    const report = await runRevisionRetention(h.app, h.pid, { now: Date.now() + 400 * 864e5, days: 30 })
    assert.ok((report.commentsExpired ?? 0) >= 1)
    assert.equal(h.app.admin.db.prepare('SELECT COUNT(*) AS n FROM comments WHERE id = ?').get(c.comment.id)!.n, 0)
  } finally { setInstanceModules(h.app, onlyModules(['workspace.comments']), { replace: true }) }
})
