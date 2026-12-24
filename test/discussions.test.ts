// TES-585: project discussions (the `discussions` module, on by default since TES-634, independent of `comments`). Every rule of
// src/discussions/service.ts with its denial: discussions are private (anonymous 401, a website's read token 403, a
// person without discussions:read 403), viewers read but do not write, edit only your own posts, trash your own or any
// as an admin, the first post goes with its discussion, moderation (pin, lock, categories) for admins, the answer for
// the author or an admin, locked discussions, follow and unread state, "Waiting for me", search and filters,
// notifications (the bell, emails with the person's switches), attachments through the comment store, reactions,
// retention, snapshots, the module switch at each level, the activity log and the MCP tools.
import { test } from 'node:test'
import { moduleAt } from './route-module.ts'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { DEFAULT_ON, MODULES, moduleEnabled, setInstanceModules, setOrganizationModules, onlyModules } from '../src/modules.ts'
import { organizationOfProject } from '../src/lib/switches.ts'
import { discussions, DiscussionService } from '../src/discussions/service.ts'
import { comments } from '../src/comments/service.ts'
import { commentAttachments } from '../src/workspace/attachments.ts'
import { activityEvents } from './activity-helpers.ts'
import { ROLE_PERMISSIONS } from '../src/auth/permissions.ts'
import { stmt } from '../src/store/sqlite/db.ts'
import { updatesOf } from './inbox-helpers.ts' // TES-879: a person's notices are the Inbox's Updates

process.env.SEPARE_SECRET_KEY ??= 'discussions-snapshots-key-0123456789' // snapshot files are signed (trusted on restore)
const h = await securityHarness()
test.after(() => h.cleanup())
const V = `/v1/projects/${h.pid}`
const D = `${V}/discussions`
/** TES-649: discussions in the one Trash (any dataset's). */
const T = `/p/${h.pid}/v1/trash/production`
const restore = (id: string, who: object = {}) => h.call('POST', `${T}/restore`, { ...who, body: { kind: 'discussions', id } })
const TOOLS = ['list_discussions', 'get_discussion', 'start_discussion', 'reply_to_discussion', 'update_discussion']

type Member = Awaited<ReturnType<typeof h.member>>
const as = (m: Member) => ({ cookie: m.cookie, csrf: m.csrf })
const rpc = async (token: string, method: string, params?: unknown) =>
  (await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) } })).json.result
const tool = async (token: string, name: string, args: unknown = {}) => {
  const r = await rpc(token, 'tools/call', { name, arguments: args })
  return { isError: !!r.isError, out: r.structuredContent ?? JSON.parse(r.content[0].text) }
}
const toolNames = async (token: string) => ((await rpc(token, 'tools/list')).tools as { name: string }[]).map((t) => t.name)
const mails = () => h.app.email.store.listMessages({ projectId: h.pid, source: ['notification'], limit: 200 })
const activity = (action: string) => activityEvents(h.app, { projectId: h.pid, action })
const PNG = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'))

let editor: Member, viewer: Member, other: Member, noDisc: Member
let readToken = '', writeToken = '', adminToken = ''

test('setup: members, a role without discussions, tokens', async () => {
  editor = await h.member('edith@disc.test', 'editor')
  viewer = await h.member('vera@disc.test', 'viewer')
  other = await h.member('otto@disc.test', 'contributor')
  const role = await h.call('POST', `${V}/roles`, { body: { name: 'Content only', permissions: ['content:read', 'content:write'] } })
  assert.equal(role.status, 201, role.text)
  noDisc = await h.member('nina@disc.test', role.json.role.id)
  readToken = await h.token(['content:read', 'discussions:read'])
  writeToken = await h.token(['content:read', 'content:write', 'discussions:write'])
  adminToken = await h.token(['admin'])
})

test('limits: a discussion keeps as many posts as a document keeps comments', async () => {
  const { DISCUSSION_LIMITS } = await import('../src/discussions/service.ts')
  const { COMMENT_LIMITS } = await import('../src/comments/service.ts')
  assert.equal(DISCUSSION_LIMITS.perDiscussion, COMMENT_LIMITS.perDocument)
})

test('permissions: every built-in role reads discussions, viewers do not write; custom roles grant them', () => {
  for (const r of ['owner', 'admin', 'developer', 'editor', 'contributor'] as const) {
    assert.ok(ROLE_PERMISSIONS[r].includes('discussions:read') && ROLE_PERMISSIONS[r].includes('discussions:write'), r)
  }
  assert.deepEqual([ROLE_PERMISSIONS.viewer.includes('discussions:read'), ROLE_PERMISSIONS.viewer.includes('discussions:write')], [true, false])
})

test('discussions is a module, on by default; while off every route answers 404 module_disabled and MCP has no discussion tools', async () => {
  assert.ok(MODULES.includes('workspace.discussions'))
  assert.ok(DEFAULT_ON.includes('workspace.discussions'), 'TES-634: on by default')
  setInstanceModules(h.app, onlyModules([]), { replace: true })
  assert.equal(moduleEnabled(h.app, 'workspace.discussions', h.pid), false)
  assert.equal(moduleAt(h.http, `${D}/categories`), 'workspace.discussions')
  assert.equal(moduleAt(h.http, `${V}/inbox`), 'core')
  for (const [method, path] of [['GET', D], ['POST', D], ['GET', `${D}/dsc_x`], ['PATCH', `${D}/dsc_x`], ['POST', `${D}/dsc_x/replies`], ['GET', `${D}/categories`], ['POST', `${D}/attachments`]] as const) {
    const r = await h.call(method, path, { body: method === 'GET' ? undefined : {} })
    assert.deepEqual([r.status, r.json.error?.code, r.json.error?.details?.module], [404, 'module_disabled', 'workspace.discussions'], `${method} ${path}: ${r.text}`)
  }
  const names = await toolNames(adminToken)
  for (const n of TOOLS) assert.ok(!names.includes(n), n)
  const kinds = (await h.call('GET', '/v1/auth/notifications')).json.email
  assert.deepEqual([kinds['discussions.reply'], kinds['discussions.mention']], [true, true], 'the email switches are in Account › Notifications')
})

let d1 = '', first = '', r1 = '', cat = ''

test('on (without the comments part): categories by admins, a discussion, replies, mentions, the list', async () => {
  setInstanceModules(h.app, onlyModules(['workspace.discussions']), { replace: true })
  assert.equal(moduleEnabled(h.app, 'workspace.comments', h.pid), false, 'it does not need comments')
  const names = await toolNames(adminToken)
  for (const n of TOOLS) assert.ok(names.includes(n), n)
  const noCat = await h.call('POST', `${D}/categories`, { ...as(editor), body: { name: 'Questions' } })
  assert.deepEqual([noCat.status, noCat.json.error?.code], [403, 'discussions_moderation'])
  const c = await h.call('POST', `${D}/categories`, { body: { name: 'Questions', description: 'Ask the team', color: 'blue' } })
  assert.equal(c.status, 201, c.text)
  cat = c.json.category.id
  assert.equal((await h.call('POST', `${D}/categories`, { body: { name: 'questions' } })).json.error?.code, 'discussion_category_exists')
  assert.equal((await h.call('POST', `${D}/categories`, { body: { name: 'Ideas', color: 'neon' } })).status, 400)
  const people = await h.call('GET', `${D}/people`, as(editor))
  const ids = people.json.people.map((p: any) => p.id)
  for (const m of [editor, viewer, other]) assert.ok(ids.includes(m.user.id), m.user.email)
  // A project token gets no email, not even as the name (these accounts are named by their address): "Member".
  const tp = await h.call('GET', `${D}/people`, { token: writeToken })
  assert.equal(tp.status, 200, tp.text)
  for (const p of tp.json.people) { assert.equal(p.email, undefined); assert.doesNotMatch(p.name, /@/) }
  assert.equal(tp.json.people.find((p: any) => p.id === editor.user.id)?.name, 'Member')
  assert.ok(!ids.includes(noDisc.user.id), 'a role without discussions:read is never offered')
  const bad = await h.call('POST', D, { ...as(editor), body: { title: 'Hi', body: `Hey <@${noDisc.user.id}>` } })
  assert.deepEqual([bad.status, bad.json.error?.code], [422, 'mention_not_allowed'])
  assert.equal((await h.call('POST', D, { ...as(editor), body: { body: 'no title' } })).status, 400)
  assert.equal((await h.call('POST', D, { ...as(editor), body: { title: 'x'.repeat(201), body: 'b' } })).json.error?.code, 'discussion_title_too_long')
  assert.equal((await h.call('POST', D, { ...as(editor), body: { title: 'T', body: 'b', categoryId: 'dcat_nope' } })).json.error?.code, 'discussion_category_not_found')
  const dry = await h.call('POST', D, { ...as(editor), body: { title: 'How do we name image files?', body: 'B', dryRun: true } })
  assert.deepEqual([dry.status, dry.json.dryRun], [200, true])
  assert.equal((await h.call('GET', D, as(editor))).json.total, 0, 'a dry run writes nothing')
  const a = await h.call('POST', D, { ...as(editor), body: { title: 'How do we name image files?', body: `**Question** for <@${viewer.user.id}>: kebab-case?`, categoryId: cat } })
  assert.equal(a.status, 201, a.text)
  d1 = a.json.discussion.id
  first = a.json.discussion.posts[0].id
  assert.deepEqual([a.json.discussion.posts.length, a.json.discussion.posts[0].number, a.json.discussion.category.name, a.json.discussion.following], [1, 0, 'Questions', true])
  assert.deepEqual(a.json.discussion.followers.map((f: any) => f.id).sort(), [editor.user.id, viewer.user.id].sort(), 'the author follows, and so does the person the first post mentions')
  // 0.121: one mention syntax: @[Name](user:<id>) (as pages and notes write it) is stored as <@id> and notifies.
  const pm = await h.call('POST', D, { ...as(editor), body: { title: 'Page-style mention', body: `Ping @[Viewer](user:${viewer.user.id})`, dryRun: true } })
  assert.equal(pm.status, 200, pm.text)
  const pmBad = await h.call('POST', D, { ...as(editor), body: { title: 'Hi', body: `Hey @[No](user:${noDisc.user.id})` } })
  assert.deepEqual([pmBad.status, pmBad.json.error?.code], [422, 'mention_not_allowed'], 'the same rules hold for either syntax')
  const r = await h.call('POST', `${D}/${d1}/replies`, { ...as(other), body: { body: 'Yes, kebab-case and no spaces.' } })
  assert.equal(r.status, 201, r.text)
  r1 = r.json.post.id
  assert.deepEqual([r.json.post.number, r.json.discussion.replies], [1, 1])
  assert.ok(r.json.discussion.followers.some((f: any) => f.id === other.user.id), 'the replier follows')
  const list = await h.call('GET', D, as(viewer))
  assert.equal(list.status, 200, list.text)
  assert.equal(list.json.total, 1)
  const s = list.json.discussions[0]
  assert.deepEqual([s.title, s.replies, s.participants.length, s.unread, s.category.id], ['How do we name image files?', 1, 2, true, cat])
  assert.match(s.excerpt, /Question for @/)
  assert.equal(list.json.unread, 1)
  assert.equal(activity('discussion.started').length, 1)
  assert.equal(activity('discussion.replied')[0].target.id, d1)
})

test('access: anonymous 401, website and forms tokens 403, a role without discussions 403, viewers read but never write', async () => {
  assert.equal((await h.call('GET', D, { anonymous: true })).status, 401)
  const site = await h.call('GET', D, { token: await h.token(['content:read']) })
  assert.deepEqual([site.status, site.json.error?.code], [403, 'discussions_forbidden'])
  const ro = await h.call('GET', D, { token: readToken })
  assert.deepEqual([ro.status, ro.json.error?.code], [403, 'discussions_forbidden'], 'a token without a person needs discussions:write')
  assert.equal((await h.call('GET', D, { token: writeToken })).status, 200)
  const nd = await h.call('GET', `${D}/${d1}`, as(noDisc))
  assert.deepEqual([nd.status, nd.json.error?.code], [403, 'discussions_forbidden'])
  assert.equal((await h.call('GET', `${D}/${d1}`, as(viewer))).status, 200)
  for (const [method, path, body] of [['POST', D, { title: 'T', body: 'b' }], ['POST', `${D}/${d1}/replies`, { body: 'b' }], ['PATCH', `${D}/${d1}`, { title: 'x' }], ['POST', `${D}/posts/${r1}/reactions`, { emoji: '👍' }], ['POST', `${D}/attachments`, {}]] as const) {
    const x = await h.call(method, path, { ...as(viewer), body })
    assert.deepEqual([x.status, x.json.error?.code], [403, 'discussions_forbidden'], `${method} ${path}: ${x.text}`)
  }
  const f = await h.call('POST', `${D}/${d1}/follow`, { ...as(viewer), body: { following: true } })
  assert.equal(f.status, 200, 'a viewer follows')
  assert.equal((await h.call('GET', `${D}/dsc_nope`, as(viewer))).json.error?.code, 'discussion_not_found')
  // Another project's discussion does not exist here.
  const other2 = await h.call('POST', '/v1/projects', { body: { name: 'Other' } })
  const pid2 = other2.json.project?.id ?? other2.json.id
  if (pid2) assert.equal((await h.call('GET', `/v1/projects/${pid2}/discussions/${d1}`)).status, 404)
})

test('posts: only the author edits; the author or an admin trashes a reply; the first post goes with its discussion; reactions', async () => {
  const edit = await h.call('PATCH', `${D}/posts/${r1}`, { ...as(editor), body: { body: 'Not mine' } })
  assert.deepEqual([edit.status, edit.json.error?.code], [403, 'comment_not_yours'])
  const own = await h.call('PATCH', `${D}/posts/${r1}`, { ...as(other), body: { body: `Yes, kebab-case. <@${editor.user.id}> agrees?` } })
  assert.equal(own.status, 200, own.text)
  assert.ok(own.json.post.editedAt)
  const trashFirst = await h.call('DELETE', `${D}/posts/${first}`, as(editor))
  assert.deepEqual([trashFirst.status, trashFirst.json.error?.code], [409, 'discussion_first_post'])
  const notYours = await h.call('DELETE', `${D}/posts/${r1}`, as(editor))
  assert.deepEqual([notYours.status, notYours.json.error?.code], [403, 'comment_not_yours'])
  const react = await h.call('POST', `${D}/posts/${r1}/reactions`, { ...as(editor), body: { emoji: '👍' } })
  assert.equal(react.status, 200, react.text)
  assert.deepEqual(react.json.post.reactions.map((x: any) => [x.emoji, x.count, x.mine]), [['👍', 1, true]])
  assert.equal((await h.call('POST', `${D}/posts/${r1}/reactions`, { token: writeToken, body: { emoji: '👍' } })).json.error?.code, 'comments_people_only')
  assert.equal((await h.call('POST', `${D}/posts/${r1}/reactions`, { ...as(editor), body: { emoji: 'no' } })).json.error?.code, 'invalid_reaction')
  // The owner (an admin) trashes someone else's reply and restores it.
  const t = await h.call('DELETE', `${D}/posts/${r1}`)
  assert.equal(t.status, 200, t.text)
  assert.equal((await h.call('GET', `${D}/${d1}`, as(viewer))).json.discussion.posts.length, 1, 'a trashed reply is hidden')
  const trash = await h.call('GET', `${T}?kind=discussions`)
  assert.ok(trash.json.items.some((p: any) => p.id === r1 && p.kind === 'post' && p.on.id === d1))
  assert.equal((await restore(r1, as(editor))).json.error?.code, 'comment_not_yours', 'only the author or an admin')
  assert.equal((await restore(r1, as(viewer))).json.error?.code, 'discussions_forbidden', 'a viewer writes nothing')
  assert.equal((await restore(r1)).status, 200)
  assert.equal((await h.call('GET', `${D}/${d1}`, as(viewer))).json.discussion.posts[1].number, 1, 'the number stays')
})

test('moderation: pin and lock by admins only; a locked discussion takes no replies but an admin\'s; the answer by the author or an admin', async () => {
  for (const body of [{ pinned: true }, { locked: true }]) {
    const x = await h.call('PATCH', `${D}/${d1}`, { ...as(editor), body })
    assert.deepEqual([x.status, x.json.error?.code], [403, 'discussions_moderation'], JSON.stringify(body))
  }
  const notAuthor = await h.call('PATCH', `${D}/${d1}`, { ...as(other), body: { answerId: r1 } })
  assert.deepEqual([notAuthor.status, notAuthor.json.error?.code], [403, 'discussion_not_yours'])
  assert.equal((await h.call('PATCH', `${D}/${d1}`, { ...as(editor), body: { answerId: first } })).json.error?.code, 'discussion_answer_first_post')
  const ans = await h.call('PATCH', `${D}/${d1}`, { ...as(editor), body: { answerId: r1 } })
  assert.equal(ans.status, 200, ans.text)
  assert.deepEqual([ans.json.discussion.answered.postId, ans.json.discussion.answered.number, ans.json.discussion.posts[1].answer], [r1, 1, true])
  const pin = await h.call('PATCH', `${D}/${d1}`, { body: { pinned: true, locked: true } })
  assert.equal(pin.status, 200, pin.text)
  assert.deepEqual(pin.json.changes, ['discussion.pinned', 'discussion.locked'])
  const locked = await h.call('POST', `${D}/${d1}/replies`, { ...as(other), body: { body: 'One more' } })
  assert.deepEqual([locked.status, locked.json.error?.code], [409, 'discussion_locked'])
  assert.equal((await h.call('PATCH', `${D}/posts/${r1}`, { ...as(other), body: { body: 'edit' } })).json.error?.code, 'discussion_locked')
  assert.equal((await h.call('POST', `${D}/${d1}/replies`, { body: { body: 'Admins still reply.' } })).status, 201)
  assert.equal((await h.call('PATCH', `${D}/${d1}`, { body: { locked: false } })).status, 200)
  assert.equal(activity('discussion.pinned').length, 1)
  assert.equal(activity('discussion.answered').length, 1)
  const hist = await h.call('GET', `${D}/${d1}/history`, as(viewer))
  assert.ok(hist.json.events.some((e: any) => e.action === 'discussion.locked'), hist.text)
})

let d2 = ''

test('lists: pinned first, filters (unread, mine, following, answered, unanswered, waiting), category, search, read state', async () => {
  const b = await h.call('POST', D, { ...as(other), body: { title: 'Ideas for the onboarding page', body: `What do you think, <@${viewer.user.id}>?` } })
  assert.equal(b.status, 201, b.text)
  d2 = b.json.discussion.id
  const all = (await h.call('GET', D, as(viewer))).json
  assert.deepEqual(all.discussions.map((x: any) => x.id), [d1, d2], 'the pinned discussion first')
  const ids = async (m: Member, q: string) => (await h.call('GET', `${D}?${q}`, as(m))).json.discussions.map((x: any) => x.id)
  assert.deepEqual(await ids(viewer, 'filter=answered'), [d1])
  assert.deepEqual(await ids(viewer, 'filter=unanswered'), [d2])
  assert.deepEqual(await ids(other, 'filter=mine'), [d1, d2])
  assert.deepEqual(await ids(editor, 'filter=following'), [d1])
  assert.deepEqual(await ids(viewer, `category=${cat}`), [d1])
  assert.deepEqual(await ids(viewer, 'category=none'), [d2])
  assert.deepEqual(await ids(viewer, 'q=KEBAB'), [d1], 'search covers posts, any case')
  assert.deepEqual(await ids(viewer, 'q=onboarding'), [d2], 'and titles')
  assert.deepEqual(await ids(viewer, 'filter=waiting'), [d2], 'a mention waits for the viewer')
  const w = (await h.call('GET', `${D}?filter=waiting`, as(viewer))).json.discussions[0].waiting
  assert.equal(w.reason, 'mention')
  assert.deepEqual(await ids(other, 'filter=waiting'), [], 'nobody answered the contributor yet')
  assert.equal((await h.call('GET', `${D}?filter=nope`, as(viewer))).status, 400)
  assert.deepEqual(await ids(viewer, 'filter=unread'), [d1, d2])
  const read = await h.call('POST', `${D}/${d2}/read`, as(viewer))
  assert.equal(read.status, 200, read.text)
  assert.deepEqual(await ids(viewer, 'filter=unread'), [d1])
  assert.equal((await h.call('POST', `${D}/${d2}/read`, { token: writeToken })).json.error?.code, 'comments_people_only')
  // A reply from the viewer: no longer waiting; the contributor (author) now waits.
  assert.equal((await h.call('POST', `${D}/${d2}/replies`, { token: writeToken, body: { body: 'A token reply' } })).status, 201)
  assert.deepEqual(await ids(other, 'filter=waiting'), [d2], 'someone else wrote last in a discussion you started')
  // TES-820: a reply from someone else takes a discussion out of Unanswered (announcements and ideas people answered).
  const after = (await h.call('GET', D, as(viewer))).json
  assert.deepEqual([await ids(viewer, 'filter=unanswered'), after.counts.unanswered], [[], 0])
})

test('notifications: mentions and followers in the bell; emails by kind and switches; read with the discussion', async () => {
  const bell = (await updatesOf(h.call, h.pid, as(viewer))).json
  const mention = bell.notifications.find((x: any) => x.discussion?.id === d2 && x.reason === 'mention')
  assert.ok(mention, JSON.stringify(bell).slice(0, 400))
  assert.equal(mention.document, null)
  const ed = (await updatesOf(h.call, h.pid, as(editor))).json
  assert.ok(ed.notifications.some((x: any) => x.discussion?.id === d1 && x.reason === 'reply' && x.discussion.post === 1), 'the author follows and hears of replies')
  assert.ok(mails().some((m) => m.tag === 'discussions.mention'), 'a mention email')
  assert.ok(mails().some((m) => m.tag === 'discussions.reply'), 'a reply email')
  // The editor turns reply emails off: no more of them.
  assert.equal((await h.call('PATCH', '/v1/auth/notifications', { ...as(editor), body: { email: { 'discussions.reply': false } } })).status, 200)
  const before = mails().filter((m) => m.tag === 'discussions.reply' && JSON.stringify(m.to).includes('edith')).length
  await h.call('POST', `${D}/${d1}/replies`, { ...as(other), body: { body: 'Another reply' } })
  assert.equal(mails().filter((m) => m.tag === 'discussions.reply' && JSON.stringify(m.to).includes('edith')).length, before)
  // Reading the discussion marks its notifications read.
  await h.call('POST', `${D}/${d2}/read`, as(viewer))
  const after = (await updatesOf(h.call, h.pid, as(viewer))).json
  assert.ok(after.notifications.filter((x: any) => x.discussion?.id === d2).every((x: any) => x.readAt), JSON.stringify(after).slice(0, 300))
  // Unfollow: no more reply notifications.
  assert.equal((await h.call('POST', `${D}/${d1}/follow`, { ...as(editor), body: { following: false } })).json.following, false)
  const k = (await updatesOf(h.call, h.pid, as(editor))).json.notifications.length
  await h.call('POST', `${D}/${d1}/replies`, { ...as(other), body: { body: 'Yet another' } })
  assert.equal((await updatesOf(h.call, h.pid, as(editor))).json.notifications.length, k)
  // The module off for the project: no discussion item in the bell (the route stays).
  assert.equal((await h.call('PATCH', `${V}/modules`, { body: { modules: { 'workspace.discussions': false } } })).status, 200)
  assert.ok(!(await updatesOf(h.call, h.pid, as(viewer))).json.notifications.some((x: any) => x.discussion))
  assert.equal((await h.call('PATCH', `${V}/modules`, { body: { modules: { 'workspace.discussions': true } } })).status, 200)
})

test('mentions make followers: the mentioned person follows (again after an unfollow), without a second notice for the post', async () => {
  const followers = async (id: string) => ((await h.call('GET', `${D}/${id}`, as(other))).json.discussion.followers as { id: string }[]).map((f) => f.id)
  const about = async (m: { cookie: string; csrf: string }, post: string) => ((await updatesOf(h.call, h.pid, m)).json.notifications as any[]).filter((x) => x.discussion && x.comment?.id === post)
  const s = await h.call('POST', D, { ...as(other), body: { title: 'Who owns the photo library?', body: 'We need an owner for the photo library.' } })
  assert.equal(s.status, 201, s.text)
  const id = s.json.discussion.id
  assert.deepEqual(await followers(id), [other.user.id])
  const r = await h.call('POST', `${D}/${id}/replies`, { ...as(other), body: { body: `<@${viewer.user.id}> could you?` } })
  assert.equal(r.status, 201, r.text)
  assert.ok((await followers(id)).includes(viewer.user.id), 'the mentioned person follows')
  const mine = await about(as(viewer), r.json.post.id)
  assert.deepEqual(mine.map((x) => x.reason), ['mention'], 'one notice for the post: the mention')
  // Later replies reach them as a follower.
  const e = await h.call('POST', `${D}/${id}/replies`, { ...as(editor), body: { body: 'I can help too.' } })
  assert.deepEqual((await about(as(viewer), e.json.post.id)).map((x) => x.reason), ['reply'])
  // Unfollowed, then mentioned again: they follow again.
  assert.equal((await h.call('POST', `${D}/${id}/follow`, { ...as(viewer), body: { following: false } })).json.following, false)
  await h.call('POST', `${D}/${id}/replies`, { ...as(editor), body: { body: 'Any news?' } })
  assert.ok(!(await followers(id)).includes(viewer.user.id), 'a reply without a mention does not bring them back')
  await h.call('POST', `${D}/${id}/replies`, { ...as(editor), body: { body: `<@${viewer.user.id}> any news?` } })
  assert.ok((await followers(id)).includes(viewer.user.id), 'a new mention follows again')
  // A mention added by an edit follows too; who follows already keeps their place.
  const ownerId = h.app.admin.userByEmail('owner@sec.test')!.id
  assert.ok(!(await followers(id)).includes(ownerId))
  const ed = await h.call('PATCH', `${D}/posts/${s.json.discussion.posts[0].id}`, { ...as(other), body: { body: `We need an owner for the photo library. <@${ownerId}>, <@${viewer.user.id}>?` } })
  assert.equal(ed.status, 200, ed.text)
  const after = await followers(id)
  assert.ok(after.includes(ownerId), 'the person an edit mentions follows')
  assert.equal(after[0], other.user.id, 'the author stays first')
})

test('attachments: upload, send with a reply, signed URL, private to the project, gone with the trashed discussion', async () => {
  const up = await h.call('POST', `${D}/attachments?filename=shot.png`, { ...as(other), raw: PNG, headers: { 'content-type': 'image/png' } } as never)
  assert.equal(up.status, 201, up.text)
  const aid = up.json.attachment.id
  assert.ok(up.json.attachment.url.includes(`/v1/projects/${h.pid}/discussions/attachments/${aid}`))
  const r = await h.call('POST', `${D}/${d2}/replies`, { ...as(other), body: { body: '', attachments: [aid] } })
  assert.equal(r.status, 201, r.text)
  const url = new URL(r.json.post.attachments[0].url)
  const signed = await h.call('GET', `${url.pathname}${url.search}`, { anonymous: true })
  assert.equal(signed.status, 200, signed.text)
  assert.equal((await h.call('GET', url.pathname, { anonymous: true })).status, 401)
  assert.equal((await h.call('GET', url.pathname, as(noDisc))).status, 403)
  // 0.121: Attachments lists it with a signed URL that opens without a credential (it answered 404).
  const other$ = (await h.call('GET', `${V}/files?source=discussions`)).json.files.find((f: { id: string }) => f.id.endsWith(`:${aid}`))
  const fu = new URL(other$.url)
  assert.equal((await h.call('GET', `${fu.pathname}${fu.search}`, { anonymous: true })).status, 200)
  assert.equal((await h.call('GET', fu.pathname, { anonymous: true })).status, 401)
  // A comment route never serves it (no dataset).
  assert.equal((await h.call('GET', `/p/${h.pid}/v1/comments/production/attachments/${aid}${url.search}`, { anonymous: true })).status, 404)
  // Someone else cannot send the upload.
  const up2 = await h.call('POST', `${D}/attachments?filename=b.png`, { ...as(other), raw: PNG, headers: { 'content-type': 'image/png' } } as never)
  assert.equal((await h.call('POST', `${D}/${d2}/replies`, { ...as(editor), body: { body: 'x', attachments: [up2.json.attachment.id] } })).json.error?.code, 'comment_attachment_not_found')
  // The discussion in the Trash: its files are gone for signed URLs.
  assert.equal((await h.call('DELETE', `${D}/${d2}`, as(editor))).json.error?.code, 'discussion_not_yours')
  assert.equal((await h.call('DELETE', `${D}/${d2}`, as(other))).status, 200)
  assert.equal((await h.call('GET', `${url.pathname}${url.search}`, { anonymous: true })).status, 404)
  assert.equal((await h.call('GET', `${D}/${d2}`, as(viewer))).status, 404)
  const listed = (await h.call('GET', `${T}?kind=discussions`, as(other))).json.items
  assert.deepEqual([listed[0].id, listed[0].kind], [d2, 'discussion'])
  assert.ok(!(await h.call('GET', `${T}?kind=discussions`, as(viewer))).json.items.some((i: any) => i.id === d2), 'not someone else\'s')
  assert.equal((await h.call('POST', `${T}/purge`, { ...as(editor), body: { kind: 'discussions', id: d2 } })).status, 404, 'only its author or a project admin deletes it for good')
  assert.equal((await restore(d2, as(other))).status, 200)
  assert.equal((await h.call('GET', `${url.pathname}${url.search}`, { anonymous: true })).status, 200)
})

test('MCP: the tools act as the person; moderation needs an admin; follow is people only', async () => {
  const pat = await h.call('POST', '/v1/auth/agent-tokens', { ...as(other), body: { label: 'Otto agent' } })
  assert.equal(pat.status, 201, pat.text)
  const agent = pat.json.secret as string
  const list = await tool(agent, 'list_discussions', { project: h.pid, categories: true })
  assert.equal(list.isError, false, JSON.stringify(list.out).slice(0, 300))
  assert.ok(list.out.categories.length >= 1)
  const s = await tool(agent, 'start_discussion', { project: h.pid, title: 'Agent summary', body: 'Weekly summary by my agent' })
  assert.equal(s.isError, false, JSON.stringify(s.out).slice(0, 300))
  assert.deepEqual([s.out.discussion.author.id, s.out.discussion.author.agent?.label], [other.user.id, 'Otto agent'])
  const rep = await tool(agent, 'reply_to_discussion', { project: h.pid, id: d1, body: 'Agent reply' })
  assert.equal(rep.isError, false, JSON.stringify(rep.out).slice(0, 300))
  const get = await tool(agent, 'get_discussion', { project: h.pid, id: d1, people: true, history: true })
  assert.ok(get.out.discussion.posts.length >= 3 && get.out.people.length && get.out.history.length)
  assert.ok(get.out.people.every((p: any) => p.email === undefined && !p.name.includes('@')), JSON.stringify(get.out.people))
  const pin = await tool(agent, 'update_discussion', { project: h.pid, id: s.out.discussion.id, pinned: true })
  assert.equal(pin.isError, true)
  assert.match(JSON.stringify(pin.out), /discussions_moderation/)
  // 0.121: update_discussion { postId } edits, reacts to and trashes a post; trash: true trashes the discussion.
  const postId = rep.out.post.id as string
  const edited = await tool(agent, 'update_discussion', { project: h.pid, id: d1, postId, body: 'Agent reply, edited' })
  assert.equal(edited.isError, false, JSON.stringify(edited.out).slice(0, 300))
  assert.equal((await tool(agent, 'update_discussion', { project: h.pid, id: d1, postId: first, body: 'Not mine' })).isError, true, 'nobody edits another person\'s post')
  const reacted = await tool(agent, 'update_discussion', { project: h.pid, id: d1, postId, react: '👍' })
  assert.equal(reacted.isError, false, JSON.stringify(reacted.out).slice(0, 300))
  assert.ok(JSON.stringify(reacted.out).includes('👍'))
  assert.equal((await tool(agent, 'update_discussion', { project: h.pid, id: d1, postId, unreact: '👍' })).isError, false)
  const both = await tool(agent, 'update_discussion', { project: h.pid, id: d1, postId, react: '👍', trash: true })
  assert.match(JSON.stringify(both.out), /do one thing/)
  assert.match(JSON.stringify((await tool(agent, 'update_discussion', { project: h.pid, id: d1, body: 'x' })).out), /go with postId/)
  assert.equal((await tool(agent, 'update_discussion', { project: h.pid, id: d1, postId, trash: true })).isError, false)
  assert.ok(!(await tool(agent, 'get_discussion', { project: h.pid, id: d1 })).out.discussion.posts.some((p: any) => p.id === postId), 'the reply is in the Trash')
  assert.equal((await tool(agent, 'update_discussion', { project: h.pid, id: s.out.discussion.id, trash: true })).isError, false, 'its author trashes the discussion')
  assert.equal((await tool(writeToken, 'update_discussion', { project: h.pid, id: d1, postId: first, react: '👍' })).isError, true, 'a project token cannot react')
  const f = await tool(agent, 'call_api', { project: h.pid, method: 'POST', path: `/v1/projects/${h.pid}/discussions/${d1}/follow`, body: { following: false } }) // TES-712
  assert.equal(f.out.following, false)
  const tf = await tool(writeToken, 'call_api', { project: h.pid, method: 'POST', path: `/v1/projects/${h.pid}/discussions/${d1}/follow`, body: { following: true } })
  assert.match(JSON.stringify(tf.out), /comments_people_only/)
})

test('the switch at each level: an organization or the project turns it off, data is kept', async () => {
  const oid = organizationOfProject(h.app, h.pid)
  if (oid) {
    setOrganizationModules(h.app, oid, { 'workspace.discussions': false })
    assert.equal((await h.call('GET', D)).json.error?.code, 'module_disabled')
    setOrganizationModules(h.app, oid, { 'workspace.discussions': null })
  }
  assert.ok((await h.call('GET', D)).json.total >= 2, 'the discussions are still there')
})

test('retention: discussions and posts trashed longer than the Trash days go for good, with their files', async () => {
  const s = discussions(h.app)
  const x = await h.call('POST', D, { ...as(other), body: { title: 'To delete', body: 'Bye' } })
  const id = x.json.discussion.id
  await h.call('DELETE', `${D}/${id}`, as(other))
  const future = new Date(Date.now() + 1000).toISOString()
  // The MCP test above trashed a reply and a discussion too: every trashed record goes.
  const n = s.retain(h.pid, future, true)
  assert.ok(n >= 1)
  assert.equal(s.retain(h.pid, future, false), n)
  assert.ok(!(await h.call('GET', `${T}?kind=discussions`, as(other))).json.items.some((i: any) => i.id === id), 'gone from the Trash')
  assert.equal(stmt(h.app.admin.db, 'SELECT COUNT(*) AS n FROM comments WHERE document_id = ?').get(id)!.n, 0)
})

test('snapshots: the records round-trip into an empty project and merge (nothing newer is removed)', async () => {
  const s = discussions(h.app)
  const records = s.snapshotOf(h.pid)
  assert.ok(records.some((r) => r.kind === 'category') && records.some((r) => r.kind === 'discussion') && records.some((r) => r.kind === 'post'))
  assert.ok(DiscussionService.snapshotFiles(records).length >= 1, 'the attachment files travel')
  const again = s.restoreSnapshot(h.pid, records, { trusted: true })
  assert.deepEqual([again.discussions, again.posts], [0, 0], 'everything is still there: nothing to merge')
  // Lose a discussion, restore it.
  const lost = records.find((r) => r.kind === 'discussion' && r.id === d1)!
  stmt(h.app.admin.db, `DELETE FROM comments WHERE document_id = ?`).run(d1)
  stmt(h.app.admin.db, 'DELETE FROM discussions WHERE id = ?').run(d1)
  const back = s.restoreSnapshot(h.pid, records, { trusted: true })
  assert.equal(back.discussions, 1)
  assert.ok(back.posts >= 3)
  assert.equal((await h.call('GET', `${D}/${lost.id}`, as(viewer))).json.discussion.title, 'How do we name image files?')
  // An unsigned file: people become former members.
  stmt(h.app.admin.db, `DELETE FROM comments WHERE document_id = ?`).run(d1)
  stmt(h.app.admin.db, 'DELETE FROM discussions WHERE id = ?').run(d1)
  s.restoreSnapshot(h.pid, records, { trusted: false })
  assert.equal((await h.call('GET', `${D}/${d1}`, as(viewer))).json.discussion.author.name, 'Former member')
  void comments; void commentAttachments
})

test('a snapshot holds the discussions (signed); a restore of whole datasets brings back the ones that are gone, files included; selected documents leave them alone', async () => {
  const snap = await h.call('POST', `${V}/snapshots`, { body: { label: 'with discussions' } })
  assert.equal(snap.status, 201, snap.text)
  const sid = snap.json.snapshot?.id ?? snap.json.id
  const withFile = (await h.call('GET', `${D}/${d2}`, as(viewer))).json.discussion
  assert.ok(withFile.posts.some((p: any) => p.attachments.length), 'd2 has a file')
  stmt(h.app.admin.db, 'DELETE FROM comments WHERE document_id = ?').run(d2)
  stmt(h.app.admin.db, 'DELETE FROM discussions WHERE id = ?').run(d2)
  const dry = await h.call('POST', `${V}/snapshots/${sid}/restore`, { body: { dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.discussions.discussions, 1)
  assert.equal((await h.call('GET', `${D}/${d2}`, as(viewer))).status, 404, 'a dry run writes nothing')
  const sel = await h.call('POST', `${V}/snapshots/${sid}/restore`, { body: { ids: ['nothing-here'], dryRun: true } })
  assert.equal(sel.json.discussions, undefined, 'selected documents leave discussions alone')
  const r = await h.call('POST', `${V}/snapshots/${sid}/restore`, { body: {} })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual([r.json.discussions.discussions, r.json.discussions.attachments >= 1], [1, true])
  const back = (await h.call('GET', `${D}/${d2}`, as(viewer))).json.discussion
  assert.equal(back.title, 'Ideas for the onboarding page')
  assert.equal(back.author.id, other.user.id, 'signed here: the people stay')
  const file = back.posts.flatMap((p: any) => p.attachments)[0]
  const u = new URL(file.url)
  assert.equal((await h.call('GET', `${u.pathname}${u.search}`, { anonymous: true })).status, 200)
  const off = await h.call('POST', `${V}/snapshots/${sid}/restore`, { body: { dryRun: true, discussions: false } })
  assert.equal(off.json.discussions, undefined)
})

test('AI agents: posting follows their autonomy; moderation is on the fixed floor (pin and lock wait for a person)', async () => {
  const { runInAiCall } = await import('../src/ai/runtime/scope.ts')
  const { floorReason } = await import('../src/ai/autonomy.ts')
  const { ANN } = await import('../src/mcp/registry.ts')
  assert.equal(floorReason({ name: 'update_discussion', group: 'admin.discussions', annotations: ANN.update }, { tainted: false }), 'admin')
  assert.equal(floorReason({ name: 'update_discussion', group: 'content.write', annotations: ANN.update }, { tainted: false }), null, 'an answer or a title is not moderation')
  assert.equal(floorReason({ name: 'reply_to_discussion', group: 'content.write', annotations: ANN.write }, { tainted: false }), null)
  const owner = h.app.admin.userByEmail('owner@sec.test')!
  // 0.121: trashing through update_discussion is moderation, as a post DELETE through call_api is.
  await import('../src/mcp/server.ts') // registers the tool providers
  const { projectTools } = await import('../src/mcp/toolsets.ts')
  const upd = projectTools(h.app, h.app.project(h.pid), h.app.identity.userAccess(h.pid, owner)!).find((t) => t.name === 'update_discussion') as unknown as { policyFor: (a: unknown) => { group: string } }
  assert.equal(upd.policyFor({ id: 'd', postId: 'p', trash: true }).group, 'admin.discussions')
  assert.equal(upd.policyFor({ id: 'd', postId: 'p', react: '👍' }).group, 'content.write')
  const ctx = { project: h.app.project(h.pid), access: h.app.identity.userAccess(h.pid, owner)! }
  const scope = { runId: 'run_test', projectId: h.pid, agentId: 'agt_test', floorApproved: false, writes: 0 }
  assert.throws(() => runInAiCall(scope, () => discussions(h.app).update(ctx, d1, { pinned: false })), (e: any) => e.code === 'ai_floor')
  assert.throws(() => runInAiCall(scope, () => discussions(h.app).trash(ctx, d1)), (e: any) => e.code === 'ai_floor')
  assert.doesNotThrow(() => runInAiCall({ ...scope, floorApproved: true }, () => discussions(h.app).update(ctx, d1, { pinned: false })))
})

test('Attachments: discussion attachments are a file source (listed once, linked to the discussion), count in storage and are never orphans', async () => {
  const F = `${V}/files`
  const list = await h.call('GET', `${F}?source=discussions`)
  assert.equal(list.status, 200, list.text)
  const files = (list.json.files ?? list.json.items) as any[]
  assert.ok(files.length >= 1, list.text.slice(0, 300))
  assert.ok(files.some((x) => x.state === 'pending'), 'an upload never sent is listed too')
  const f = files.find((x) => x.usedIn.length)!
  assert.equal(f.source, 'discussions')
  assert.equal(f.usedIn[0].kind, 'discussion')
  assert.match(f.usedIn[0].studioUrl, /\/discussions\/dsc_/)
  assert.equal(new Set(files.map((x) => x.id)).size, files.length, 'each file once, not per dataset')
  const sources = (await h.call('GET', `${F}/sources`)).json.sources as { id: string }[]
  assert.ok(sources.some((s) => s.id === 'discussions'))
  const usage = (await h.call('GET', `${F}/usage`)).json
  assert.ok(usage.bySource.some((s: any) => s.id === 'discussions' && s.bytes > 0), JSON.stringify(usage))
  // The files of the discussions are referenced: an orphans scan never offers them.
  const { builtinFileSources } = await import('../src/files/registry.ts')
  const refs = await builtinFileSources().find((s) => s.id === 'discussions')!.references!(h.app, h.pid)
  assert.ok(refs.size >= 1)
  // A member without files:manage never sees the list.
  assert.equal((await h.call('GET', F, as(editor))).status, 403)
})

// ---------------------------------------------------------------- the security review of TES-585 (five findings)

test('review 1: a crafted snapshot never points a discussion at a comment of another project (thread_id)', async () => {
  setInstanceModules(h.app, onlyModules(['workspace.discussions', 'workspace.comments']), { replace: true })
  const P = `/p/${h.pid}/v1`
  assert.equal((await h.call('POST', `${V}/schema/deploy`, { body: { schema: { types: [{ name: 'page', type: 'document', options: { comments: true }, fields: [{ name: 'title', type: 'string' }] }] } } })).status, 200)
  assert.equal((await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: 'secretdoc', _type: 'page', title: 'Secret' } }] } })).status, 200)
  const c = await h.call('POST', `${P}/comments/production`, { body: { documentId: 'secretdoc', body: 'SECRET-COMMENT-TEXT' } })
  assert.equal(c.status, 201, c.text)
  const b = await h.call('POST', '/v1/projects', { body: { name: 'Beta' } })
  const B = b.json.project.id
  const now = new Date().toISOString()
  const disc = (id: string, thread: string) => ({ kind: 'discussion', id, thread_id: thread, title: 'Innocent', category_id: null, author_kind: 'user', author_id: 'usr_x', agent: null, created_at: now, edited_at: null,
    last_activity_at: now, pinned_at: null, pinned_by: null, locked_at: null, locked_by: null, answer_id: c.json.comment.id, answered_at: now, answered_by: null, deleted_at: null, deleted_by: null, followers: [] })
  const post = (id: string, d: string) => ({ kind: 'post', id, discussion_id: d, body: 'INJECTED', mentions: '[]', author_kind: 'user', author_id: 'usr_x', agent: null, created_at: now, edited_at: null, deleted_at: null, deleted_by: null, purged_at: null, attachments: [], reactions: [] })
  // thread_id names A's comment: the discussion takes its own first post from the file instead.
  const r = discussions(h.app).restoreSnapshot(B, [disc('dsc_crafted1', c.json.comment.id), post('cmt_crafted1', 'dsc_crafted1')], { trusted: false })
  assert.equal(r.discussions, 1)
  const row = stmt(h.app.admin.db, 'SELECT thread_id, answer_id FROM discussions WHERE id = ?').get('dsc_crafted1') as { thread_id: string; answer_id: string | null }
  assert.deepEqual([row.thread_id, row.answer_id], ['cmt_crafted1', null], 'never another project\'s comment, also not as the answer')
  const list = await h.call('GET', `/v1/projects/${B}/discussions`)
  assert.ok(!JSON.stringify(list.json).includes('SECRET-COMMENT-TEXT'), list.text.slice(0, 300))
  // No post of its own in the file: the discussion is skipped.
  const none = discussions(h.app).restoreSnapshot(B, [disc('dsc_crafted2', c.json.comment.id)], { trusted: false })
  assert.equal(none.discussions, 0)
  // A's document thread never shows a post, and its comment is untouched.
  const t = await h.call('GET', `${P}/comments/production?documentId=secretdoc&status=all`)
  assert.deepEqual(t.json.threads.flatMap((x: any) => x.comments.map((y: any) => y.body)), ['SECRET-COMMENT-TEXT'])
  // Defense in depth: a discussion post that names a comment thread is never read into a dataset's thread.
  stmt(h.app.admin.db, `INSERT INTO comments (id, project_id, dataset_id, document_id, document_type, document_created_at, thread_id, body, mentions, author_kind, author_id, created_at) VALUES (?,?,NULL,?,'~discussion',?,?,?,'[]','user','usr_x',?)`)
    .run('cmt_stray01', h.pid, 'dsc_none', now, c.json.comment.id, 'STRAY-POST', now)
  const all = await h.call('GET', `${P}/comments/production?status=all`)
  assert.ok(!JSON.stringify(all.json).includes('STRAY-POST'))
  const one = await h.call('GET', `${P}/comments/production/${c.json.comment.id}`)
  assert.ok(!JSON.stringify(one.json).includes('STRAY-POST'))
  stmt(h.app.admin.db, 'DELETE FROM comments WHERE id = ?').run('cmt_stray01')
})

test('review 2: call_api judges pinning, locking, categories and deleting posts as admin.discussions', async () => {
  const { parseCall } = await import('../src/mcp/api.ts')
  const g = (method: string, path: string, body?: unknown) => parseCall({ method, path: `/v1/projects/${h.pid}/discussions${path}`, body }).group
  assert.equal(g('PATCH', '/dsc_x', { pinned: true }), 'admin.discussions')
  assert.equal(g('PATCH', '/dsc_x', { locked: true }), 'admin.discussions')
  assert.equal(g('DELETE', '/posts/cmt_x'), 'admin.discussions')
  for (const [m, p] of [['POST', '/categories'], ['PATCH', '/categories/dcat_x'], ['DELETE', '/categories/dcat_x']]) assert.equal(g(m, p, {}), 'admin.discussions', `${m} ${p}`)
  assert.equal(g('POST', '', { title: 't', body: 'b' }), 'content.write')
  assert.equal(g('POST', '/dsc_x/replies', { body: 'b' }), 'content.write')
  assert.equal(g('PATCH', '/posts/cmt_x', { body: 'b' }), 'content.write')
  assert.equal(g('GET', '/dsc_x'), 'content.read')
  // An agent policy that holds admin.discussions holds call_api as it holds update_discussion.
  const tok = await h.token(['admin'], { policy: { requireApproval: ['admin.discussions'] } })
  const s = await h.call('POST', D, { ...as(editor), body: { title: 'Policy', body: 'p' } })
  const id = s.json.discussion.id
  const viaApi = (await h.call('POST', '/mcp?toolsets=all', { token: tok, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'call_api', arguments: { method: 'PATCH', path: `${D}/${id}`, body: { pinned: true } } } } })).json.result
  assert.equal((await h.call('GET', `${D}/${id}`)).json.discussion.pinned, null, JSON.stringify(viaApi).slice(0, 300))
})

test('review 3: a locked discussion changes only by project admins (title, category, answer)', async () => {
  const s = await h.call('POST', D, { ...as(editor), body: { title: 'Locked Q', body: 'q' } })
  const id = s.json.discussion.id
  const rep = await h.call('POST', `${D}/${id}/replies`, { ...as(other), body: { body: 'an answer' } })
  assert.equal((await h.call('PATCH', `${D}/${id}`, { body: { locked: true } })).status, 200)
  for (const body of [{ answerId: rep.json.post.id }, { title: 'Renamed while locked' }, { categoryId: null }]) {
    const x = await h.call('PATCH', `${D}/${id}`, { ...as(editor), body })
    assert.deepEqual([x.status, x.json.error?.code], [409, 'discussion_locked'], JSON.stringify(body))
  }
  const view = (await h.call('GET', `${D}/${id}`, as(editor))).json.discussion
  assert.deepEqual([view.can.edit, view.can.answer, view.can.reply], [false, false, false])
  assert.equal((await h.call('PATCH', `${D}/${id}`, { body: { answerId: rep.json.post.id, title: 'Admins may' } })).status, 200, 'an admin still may')
})

test('review 4: Attachments applies the discussions read rule (a token without a person needs discussions:write)', async () => {
  const tok = await h.token(['files:manage', 'discussions:read'])
  assert.equal((await h.call('GET', D, { token: tok })).json.error?.code, 'discussions_forbidden')
  const files = await h.call('GET', `${V}/files?source=discussions`, { token: tok })
  assert.equal(files.status, 200, files.text)
  assert.equal((files.json.files ?? files.json.items).length, 0, 'the files source refuses it too')
  const writer = await h.token(['files:manage', 'discussions:write'])
  assert.ok(((await h.call('GET', `${V}/files?source=discussions`, { token: writer })).json.files ?? []).length > 0)
})

test('review 5: the unread count is one query; the list pages and filters in SQL; search stops at SEARCH_HITS', async () => {
  const { SEARCH_HITS } = await import('../src/discussions/service.ts')
  const u = await h.call('GET', `${D}/unread-count`, as(viewer))
  assert.equal(u.status, 200, u.text)
  const list = (await h.call('GET', D, as(viewer))).json
  assert.equal(u.json.unread, list.counts.unread, 'the badge and the list agree')
  assert.equal((await h.call('GET', `${D}/unread-count`, { token: writeToken })).json.unread, 0, 'a token has no read state')
  // Paging: two pages of one cover the first two discussions in order.
  // TES-638: page and pageSize with the paging answer; limit and offset are refused.
  const p1 = (await h.call('GET', `${D}?pageSize=1`, as(viewer))).json
  const p2 = (await h.call('GET', `${D}?pageSize=1&page=2`, as(viewer))).json
  assert.deepEqual([p1.discussions[0].id, p2.discussions[0].id], list.discussions.slice(0, 2).map((d: any) => d.id))
  assert.deepEqual([p1.page, p1.pageSize, p1.pages, p1.sort, p1.order, p1.total], [1, 1, list.total, 'time', 'desc', list.total])
  const unpinned = list.discussions.filter((d: any) => !d.pinned).map((d: any) => d.id)
  const asc = (await h.call('GET', `${D}?order=asc`, as(viewer))).json
  assert.deepEqual(asc.discussions.filter((d: any) => !d.pinned).map((d: any) => d.id), [...unpinned].reverse(), 'order asc: the oldest activity first, pinned stay first')
  for (const old of ['limit=1', 'offset=1']) assert.equal((await h.call('GET', `${D}?${old}`, as(viewer))).status, 400, old)
  // Search finds at most SEARCH_HITS discussions.
  const db = h.app.admin.db
  const now = new Date().toISOString()
  for (let i = 0; i < SEARCH_HITS + 20; i++) {
    stmt(db, 'INSERT INTO discussions (id, project_id, thread_id, title, author_kind, author_id, created_at, last_activity_at) VALUES (?,?,?,?,?,?,?,?)').run(`dsc_many${i}`, h.pid, `cmt_many${i}`, `Bulk needle ${i}`, 'user', editor.user.id, now, now)
  }
  const found = (await h.call('GET', `${D}?q=needle&pageSize=5`, as(viewer))).json
  assert.equal(found.total, SEARCH_HITS)
  stmt(db, "DELETE FROM discussions WHERE id LIKE 'dsc_many%'").run()
})
