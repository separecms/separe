// TES-521: comments (the `comments` module, off by default) on every type except forms; TES-623: `options.comments:
// false` opts a type out. Every rule of
// src/comments/service.ts with its denial: comments are private (anonymous 401, a website's read token and a forms
// token 403, a role without the type 404, a type without comments 422), mentions only of people who may read the
// document, edit only your own (admins included), trash your own or any as an admin, restore from the Trash (TES-649), resolve and reopen,
// notifications (in-app, email with the person's switches and the 15-minute window, hidden after losing access,
// trashed or deleted), deleted documents, retention, the module switch at each level, and the MCP tools (a person's
// agent credential acts as that person).
import { test } from 'node:test'
import { moduleAt } from './route-module.ts'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { MODULES, moduleEnabled, setInstanceModules, setOrganizationModules, onlyModules } from '../src/modules.ts'
import { organizationOfProject } from '../src/lib/switches.ts'
import { checkSchema } from '../src/schema/meta.ts'
import { comments, mentionsOf } from '../src/comments/service.ts'
import { commentsEnabled } from '../src/schema/dates.ts'
import { activityEvents } from './activity-helpers.ts'
import { generateTypes } from '../src/schema/typegen.ts'
import { commentsOf, commentsPatch, contextOf, proposalToType } from '../src/schema/type-editor.ts'
import { schemaDigest, digestContext } from '../src/schema/digest.ts'
import { updatesOf, readUpdates } from './inbox-helpers.ts' // TES-879: a person's notices are the Inbox's Updates

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const V = `/v1/projects/${h.pid}`
const C = `${P}/comments/production`
const I = `${V}/inbox` // TES-879: a person's notifications are the Inbox's Updates

type Member = Awaited<ReturnType<typeof h.member>>
const as = (m: Member) => ({ cookie: m.cookie, csrf: m.csrf })
const rpc = async (token: string, method: string, params?: unknown) =>
  (await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) } })).json.result
const tool = async (token: string, name: string, args: unknown = {}) => {
  const r = await rpc(token, 'tools/call', { name, arguments: args })
  return { isError: !!r.isError, out: r.structuredContent ?? JSON.parse(r.content[0].text) }
}
const toolNames = async (token: string) => ((await rpc(token, 'tools/list')).tools as { name: string }[]).map((t) => t.name)
const mutate = async (mutations: unknown[]) => {
  const r = await h.call('POST', `${P}/data/mutate/production`, { body: { mutations } })
  assert.equal(r.status, 200, r.text)
}
const mails = () => h.app.email.store.listMessages({ projectId: h.pid, source: ['notification'], limit: 200 })
const activity = (action: string) => activityEvents(h.app, { projectId: h.pid, action })
const TOOLS = ['list_comments', 'add_comment', 'edit_comment', 'resolve_comment', 'delete_comment']

const SCHEMA = { types: [
  { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'array', of: [{ type: 'block' }] }] },
  { name: 'post', type: 'document', options: { comments: false }, fields: [{ name: 'title', type: 'string' }] },
  { name: 'memo', type: 'document', visibility: 'private', options: { comments: true }, fields: [{ name: 'title', type: 'string' }] },
  { name: 'note', type: 'document', perDocumentVisibility: true, options: { comments: true }, fields: [{ name: 'title', type: 'string' }] },
] }

let editor: Member, viewer: Member, scoped: Member, other: Member
let ownerId = ''
let readToken = '', writeToken = '', formsToken = '', adminToken = ''

test('the schema option: options.comments is true or false, on document types that are not forms', () => {
  const errors = (t: Record<string, unknown>) => checkSchema({ types: [{ name: 'x', type: 'document', fields: [{ name: 'title', type: 'string' }], ...t }] }).map((e) => e.message)
  assert.deepEqual(errors({ options: { comments: true } }), [])
  assert.deepEqual(errors({ options: { comments: false } }), [])
  assert.match(errors({ options: { comments: 'yes' } }).join(' '), /comments must be true or false/)
  assert.match(errors({ options: { comments: { discussion: true } } }).join(' '), /comments must be true or false/, 'TES-623: no object form')
  assert.match(checkSchema({ types: [{ name: 'o', type: 'object', options: { comments: true }, fields: [{ name: 'a', type: 'string' }] }] }).map((e) => e.message).join(' '), /options\.comments applies to document types only/)
  assert.match(errors({ visibility: 'private', form: { enabled: true }, options: { comments: true } }).join(' '), /Form types cannot have comments/)
  assert.deepEqual(mentionsOf('Hi <@usr_a> and <@usr_b>, <@usr_a> again; not <@>'), ['usr_a', 'usr_b'])
})

test('the option elsewhere: the type builder, the schema proposal, get_schema; typegen adds nothing (comments are not content)', () => {
  const t = { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }] }
  assert.equal(commentsOf(t), true, 'TES-623: on by default')
  assert.equal(commentsOf({ ...t, options: { comments: false } }), false)
  assert.deepEqual(commentsPatch(t, false), { options: { comments: false } })
  assert.deepEqual(commentsPatch({ ...t, options: { comments: false, schedule: false } }, true), { options: { schedule: false } })
  const proposed = proposalToType({ title: 'Meeting note', name: 'meetingNote', description: 'Notes', fields: [{ title: 'Title', name: 'title', kind: 'text' }], notes: '' }, contextOf([]))
  assert.equal(proposed.type.options, undefined, 'a proposed type has comments by default')
  assert.equal(commentsEnabled(proposed.type as never), true)
  assert.equal(commentsEnabled({ name: 'f', type: 'document', form: { enabled: true }, fields: [] } as never), false, 'not on forms')
  assert.equal(commentsEnabled({ name: 'separe.imageAsset', type: 'document', fields: [] } as never), false, 'not on built-in types without the option')
  const withOption = generateTypes({ types: [{ ...t, options: { comments: true } }] as never }, ['en'])
  assert.equal(withOption, generateTypes({ types: [t] as never }, ['en']))
})

test('setup: schema, members, tokens and documents', async () => {
  const d = await h.call('POST', `${V}/schema/deploy`, { body: { schema: SCHEMA } })
  assert.equal(d.status, 200, d.text)
  editor = await h.member('edith@sec.test', 'editor')
  viewer = await h.member('vera@sec.test', 'viewer')
  other = await h.member('otto@sec.test', 'contributor')
  const role = await h.call('POST', `${V}/roles`, { body: { name: 'Pages only', permissions: ['content:read', 'content:write'], types: { read: ['page'], write: ['page'] } } })
  assert.equal(role.status, 201, role.text)
  scoped = await h.member('sam@sec.test', role.json.role.id)
  ownerId = h.app.admin.userByEmail('owner@sec.test')!.id
  readToken = await h.token(['content:read'])
  writeToken = await h.token(['content:read', 'content:write'])
  formsToken = await h.token(['content:create'], { types: { write: ['memo'] } })
  adminToken = await h.token(['admin'])
  await mutate([
    { create: { _id: 'drafts.p1', _type: 'page', title: 'Onboarding', body: [{ _type: 'block', _key: 'b1', children: [{ _type: 'span', _key: 's1', text: 'Welcome aboard' }] }] } },
    { create: { _id: 'drafts.p2', _type: 'page', title: 'Second page' } },
    { create: { _id: 'drafts.n1', _type: 'post', title: 'A post' } },
    { create: { _id: 'drafts.m1', _type: 'memo', title: 'Board memo' } },
    { create: { _id: 'drafts.note1', _type: 'note', title: 'Secret note', _visibility: 'private' } },
  ])
})

test('comments is a module, off by default; while off every route answers 404 module_disabled and MCP has no comment tools', async () => {
  assert.ok(MODULES.includes('workspace.comments'))
  assert.equal(moduleEnabled(h.app, 'workspace.comments', h.pid), false)
  assert.equal(moduleAt(h.http, `${C}/counts`), 'workspace.comments') // TES-586: a note's discussion is served while the notes part is on
  assert.equal(moduleAt(h.http, I), 'core', 'the Inbox of a person is core (TES-482 N3: page mentions notify without comments)')
  assert.equal(moduleAt(h.http, `${I}/state`), 'core')
  assert.equal(moduleAt(h.http, `${V}/comments/notifications`), null, 'TES-879: no notification route of its own')
  assert.equal(moduleAt(h.http, '/v1/auth/notifications'), 'core', 'a person can always turn comment emails off')
  for (const [method, path] of [['GET', C], ['POST', C], ['GET', `${C}/counts?ids=p1`], ['GET', `${C}/people?documentId=p1`], ['PATCH', `${C}/cmt_x`], ['DELETE', `${C}/cmt_x`]] as const) {
    const r = await h.call(method, path, { body: method === 'GET' || method === 'DELETE' ? undefined : {} })
    assert.deepEqual([r.status, r.json.error?.code, r.json.error?.details?.module], [404, 'module_disabled', 'workspace.comments'], `${method} ${path}: ${r.text}`)
    assert.match(r.json.error.hint, /"workspace\.comments": true/)
  }
  const names = await toolNames(adminToken)
  for (const n of TOOLS) assert.ok(!names.includes(n), n)
  assert.ok(!names.includes('list_comment_notifications'), 'TES-879: the Inbox (list_inbox) lists a person\'s notifications')
  const own = await updatesOf(h.call, h.pid)
  assert.deepEqual([own.status, own.json.notifications], [200, []], 'the route answers, with no comment item')
  const kinds = (await h.call('GET', '/v1/auth/notifications')).json.email
  assert.deepEqual([kinds['comments.mention'], kinds['comments.reply']], [true, true], 'the email switches stay, in Account › Notifications')
  // The type option is not an error while the module is off.
  assert.equal((await h.call('POST', `${V}/schema/deploy`, { body: { schema: SCHEMA } })).status, 200)
})

let t1 = '', reply = '', t2 = ''

test('on: a thread on a block, a reply, a mention, and the lists', async () => {
  setInstanceModules(h.app, onlyModules(['workspace.comments']), { replace: true })
  assert.ok((await toolNames(adminToken)).includes('add_comment'))
  const people = await h.call('GET', `${C}/people?documentId=p1`, as(editor))
  assert.equal(people.status, 200, people.text)
  const ids = people.json.people.map((p: any) => p.id)
  for (const m of [editor, viewer, other, scoped]) assert.ok(ids.includes(m.user.id), m.user.email)
  assert.ok(people.json.people[0].email, 'people see emails')
  const dry = await h.call('POST', C, { ...as(editor), body: { documentId: 'p1', body: 'Check this', anchor: { field: 'body', block: 'b1', text: 'Welcome' }, dryRun: true } })
  assert.deepEqual([dry.status, dry.json.dryRun, dry.json.thread], [200, true, null])
  assert.equal((await h.call('GET', `${C}?documentId=p1`, as(editor))).json.total, 0, 'a dry run writes nothing')
  const a = await h.call('POST', C, { ...as(editor), body: { documentId: 'drafts.p1', body: `Is this right, <@${viewer.user.id}>?`, anchor: { field: 'body', block: 'b1', text: 'Welcome' } } })
  assert.equal(a.status, 201, a.text)
  t1 = a.json.thread.id
  assert.equal(a.json.comment.id, t1)
  assert.deepEqual(a.json.thread.anchor, { field: 'body', block: 'b1', text: 'Welcome' })
  assert.deepEqual(a.json.comment.mentions, [{ id: viewer.user.id, name: 'vera@sec.test' }])
  assert.deepEqual(a.json.comment.can, { edit: true, trash: true, restore: false, purge: false, react: true })
  assert.equal(a.json.thread.documentId, 'p1', 'the base id')
  // A viewer (content:read) replies: commenting is not a content write.
  const r = await h.call('POST', C, { ...as(viewer), body: { threadId: t1, body: 'Yes, but shorter' } })
  assert.equal(r.status, 201, r.text)
  reply = r.json.comment.id
  assert.equal(r.json.thread.comments.length, 2)
  assert.deepEqual(r.json.comment.can, { edit: true, trash: true, restore: false, purge: false, react: true })
  // A second thread on the whole document by a project token with content:write.
  const t = await h.call('POST', C, { token: writeToken, body: { documentId: 'p1', body: 'Needs a summary' } })
  assert.equal(t.status, 201, t.text)
  t2 = t.json.thread.id
  assert.deepEqual([t.json.comment.author.kind, t.json.comment.author.name, t.json.thread.anchor], ['token', 'sec', null])
  const list = await h.call('GET', `${C}?documentId=p1`, as(viewer))
  assert.equal(list.status, 200, list.text)
  assert.equal(list.headers.get('cache-control'), 'private, no-store')
  assert.deepEqual(list.json.threads.map((x: any) => x.id), [t1, t2])
  assert.deepEqual(list.json.threads[0].comments.map((c: any) => c.can.edit), [false, true], 'only your own')
  const across = await h.call('GET', C, as(viewer))
  assert.equal(across.json.threads[0].documentTitle, 'Onboarding')
  const one = await h.call('GET', `${C}/${reply}`, as(viewer))
  assert.equal(one.json.thread.id, t1)
  const counts = await h.call('GET', `${C}/counts?ids=p1,p2,n1,nope`, as(viewer))
  assert.deepEqual(counts.json.counts, { p1: { open: 2, resolved: 0, comments: 3 } })
  // get_schema marks the types with comments.
  const digest = schemaDigest(h.app.schemas.get(h.pid), { ...digestContext(h.app.project(h.pid).settings as never), comments: true })
  assert.match(digest, /- post[^\n]*\[no comments\]/)
  assert.doesNotMatch(digest, /- page[^\n]*\[no comments/)
  assert.match(digest, /Comments \(list_comments, add_comment\): on every document type except forms/)
  assert.doesNotMatch(schemaDigest(h.app.schemas.get(h.pid), digestContext(h.app.project(h.pid).settings as never)), /\[no comments|Comments \(list_comments/, 'not while the module is off (the default)')
  // Activity: created, with the document as the target; never the text.
  const ev = activity('comment.created')
  assert.equal(ev.length, 3)
  assert.equal(ev[0].target.id, 'p1')
  assert.ok(!JSON.stringify(ev).includes('Is this right'), 'no text in the log')
})

test('comments are private: anonymous, a website read token, a forms token and a role without the type are refused', async () => {
  for (const [method, path, body] of [['GET', `${C}?documentId=p1`], ['GET', `${C}/counts?ids=p1`], ['POST', C, { documentId: 'p1', body: 'x' }], ['GET', `${C}/${t1}`]] as const) {
    const anon = await h.call(method, path, { anonymous: true, body })
    assert.equal(anon.status, 401, `anonymous ${path}`)
    const web = await h.call(method, path, { token: readToken, body })
    assert.deepEqual([web.status, web.json.error.code], [403, 'comments_forbidden'], `read token ${path}`)
    const forms = await h.call(method, path, { token: formsToken, body })
    assert.deepEqual([forms.status, forms.json.error.code], [403, 'comments_forbidden'], `forms token ${path}`)
  }
  // Public dataset or not: anonymous never reads comments.
  assert.equal((await h.call('PATCH', `${V}/datasets/production`, { body: { visibility: 'public' } })).status < 300, true)
  assert.equal((await h.call('GET', `${C}?documentId=p1`, { anonymous: true })).status, 401)
  // A private type the role cannot read: 404, as if the document did not exist; the list across documents leaves it out.
  const memo = await h.call('POST', C, { ...as(editor), body: { documentId: 'm1', body: 'On the memo' } })
  assert.equal(memo.status, 201, memo.text)
  assert.equal((await h.call('GET', `${C}?documentId=m1`, as(scoped))).status, 404)
  assert.equal((await h.call('GET', `${C}/${memo.json.comment.id}`, as(scoped))).status, 404)
  assert.equal((await h.call('POST', C, { ...as(scoped), body: { threadId: memo.json.comment.id, body: 'x' } })).status, 404)
  assert.ok(!(await h.call('GET', C, as(scoped))).json.threads.some((t: any) => t.documentId === 'm1'))
  assert.deepEqual((await h.call('GET', `${C}/counts?ids=m1,p1`, as(scoped))).json.counts.m1, undefined)
  // A private document of a public type (per-document visibility) follows canRead the same way.
  assert.equal((await h.call('POST', C, { ...as(editor), body: { documentId: 'note1', body: 'Private note' } })).status, 201)
  assert.equal((await h.call('GET', `${C}?documentId=note1`, as(scoped))).status, 404)
  // A type without comments.
  const post = await h.call('POST', C, { ...as(editor), body: { documentId: 'n1', body: 'x' } })
  assert.deepEqual([post.status, post.json.error.code], [422, 'comments_not_enabled'])
  assert.match(post.json.error.hint, /options\.comments/)
  // Unknown documents and bad input.
  assert.equal((await h.call('POST', C, { ...as(editor), body: { documentId: 'nope', body: 'x' } })).status, 404)
  assert.equal((await h.call('POST', C, { ...as(editor), body: { documentId: 'p1', body: '  ' } })).status, 400)
  assert.equal((await h.call('POST', C, { ...as(editor), body: { documentId: 'p1', body: 'x', anchor: { field: 'missing' } } })).json.error.code, 'invalid_anchor')
  assert.equal((await h.call('POST', C, { ...as(editor), body: { documentId: 'p1', body: 'x', anchor: { block: 'b1' } } })).json.error.code, 'invalid_anchor')
  assert.equal((await h.call('POST', C, { ...as(editor), body: { threadId: t1, body: 'x', anchor: { field: 'body' } } })).status, 400)
  assert.equal((await h.call('POST', C, { ...as(editor), body: { documentId: 'p1', body: 'x'.repeat(10_001) } })).json.error.code, 'comment_too_long')
  // Comments never reach the content: GROQ sees no comment documents and the document has no comment field.
  const q = await h.call('GET', `${P}/data/query/production?query=${encodeURIComponent('*[_id in ["p1", "drafts.p1"]]')}&perspective=raw`)
  assert.ok(!JSON.stringify(q.json.result).includes('Is this right'))
})

test('mentions: only people who may read the document; the people list follows the same rule', async () => {
  // The scoped role cannot read memos: mentioning them on one is refused, and they are not offered.
  const memoPeople = (await h.call('GET', `${C}/people?documentId=m1`, as(editor))).json.people.map((p: any) => p.id)
  assert.ok(!memoPeople.includes(scoped.user.id))
  assert.ok(memoPeople.includes(viewer.user.id))
  const r = await h.call('POST', C, { ...as(editor), body: { documentId: 'm1', body: `FYI <@${scoped.user.id}>` } })
  assert.deepEqual([r.status, r.json.error.code, r.json.error.details.userIds], [422, 'mention_not_allowed', [scoped.user.id]])
  // Someone who is not a member, and an unknown id.
  const { hashPassword } = await import('../src/auth/password.ts')
  const stranger = h.app.admin.createUser({ email: 'stranger@sec.test', name: 'Stranger', passwordHash: await hashPassword('member-password-1'), status: 'active' })
  assert.equal((await h.call('POST', C, { ...as(editor), body: { documentId: 'p1', body: `<@${stranger.id}>` } })).json.error.code, 'mention_not_allowed')
  assert.equal((await h.call('POST', C, { ...as(editor), body: { documentId: 'p1', body: '<@usr_unknown>' } })).json.error.code, 'mention_not_allowed')
  // Token callers get names without emails: never an email, not even as the name (these accounts are named by their
  // address), "Member" for them (src/content/people.ts).
  const tp = await h.call('GET', `${C}/people?documentId=p1`, { token: writeToken })
  assert.equal(tp.status, 200, tp.text)
  assert.ok(tp.json.people.length)
  for (const p of tp.json.people) { assert.equal(p.email, undefined); assert.doesNotMatch(p.name, /@/) }
  assert.equal(tp.json.people.find((p: any) => p.id === editor.user.id).name, 'Member')
})

test('edit: only the author, admins included; a person\'s agent credential acts as that person', async () => {
  const own = await h.call('PATCH', `${C}/${reply}`, { ...as(viewer), body: { body: 'Yes, but much shorter' } })
  assert.equal(own.status, 200, own.text)
  assert.ok(own.json.comment.editedAt)
  for (const caller of [as(editor), {}, { token: adminToken }, { token: writeToken }]) {
    const r = await h.call('PATCH', `${C}/${reply}`, { ...caller, body: { body: 'Hijacked' } })
    assert.deepEqual([r.status, r.json.error?.code], [403, 'comment_not_yours'], JSON.stringify(caller).slice(0, 40))
  }
  // The token edits its own comment.
  assert.equal((await h.call('PATCH', `${C}/${t2}`, { token: writeToken, body: { body: 'Needs a short summary' } })).status, 200)
  // A personal agent token of the viewer: edits the viewer's comment, not the editor's.
  const pat = await h.call('POST', '/v1/auth/agent-tokens', { ...as(viewer), body: { label: 'Vera agent' } })
  assert.equal(pat.status, 201, pat.text)
  const agent = pat.json.secret as string
  const mine = await tool(agent, 'edit_comment', { project: h.pid, id: reply, body: 'Edited by my agent' })
  assert.equal(mine.isError, false, JSON.stringify(mine.out).slice(0, 300))
  const theirs = await tool(agent, 'edit_comment', { project: h.pid, id: t1, body: 'Nope' })
  assert.equal(theirs.isError, true)
  assert.match(JSON.stringify(theirs.out), /comment_not_yours/)
  // The agent's comment is the person's, tagged with the agent.
  const added = await tool(agent, 'add_comment', { project: h.pid, documentId: 'p2', body: 'Agent review: the title is vague' })
  assert.equal(added.isError, false, JSON.stringify(added.out).slice(0, 300))
  assert.deepEqual([added.out.comment.author.id, added.out.comment.author.kind, added.out.comment.author.agent?.label], [viewer.user.id, 'user', 'Vera agent'])
  const listed = await tool(agent, 'list_comments', { project: h.pid, documentId: 'p2', people: true })
  assert.equal(listed.out.threads.length, 1)
  // SIZE-5: one page of 20 threads by default; a comment does not repeat its thread's document, type, dataset and id.
  assert.equal(listed.out.pageSize, 20)
  assert.equal(listed.out.threads[0].documentId, 'p2')
  for (const k of ['threadId', 'documentId', 'documentType', 'dataset']) assert.ok(!(k in listed.out.threads[0].comments[0]), k)
  assert.ok(listed.out.people.some((p: any) => p.id === editor.user.id))
  assert.ok(listed.out.people.every((p: any) => p.email === undefined && !p.name.includes('@')), JSON.stringify(listed.out.people))
  // See as another user (changes allowed): reading works, writing is refused (a comment carries its author's name).
  const start = await h.call('POST', '/v1/see-as', { body: { userId: editor.user.id, projectId: h.pid, allowChanges: true } })
  assert.equal(start.status, 201, start.text)
  try {
    assert.equal((await h.call('GET', `${C}?documentId=p1`)).status, 200)
    const w = await h.call('POST', C, { body: { documentId: 'p1', body: 'As Edith' } })
    assert.deepEqual([w.status, w.json.error?.code], [403, 'comments_see_as'])
  } finally { await h.call('DELETE', '/v1/see-as') }
})

test('trash and restore: your own, or any as an admin; a trashed comment leaves lists, counts and notifications', async () => {
  // The viewer cannot trash the editor's comment; the editor cannot trash the viewer's.
  assert.deepEqual((await h.call('DELETE', `${C}/${t1}`, as(viewer))).json.error.code, 'comment_not_yours')
  assert.deepEqual((await h.call('DELETE', `${C}/${reply}`, as(editor))).json.error.code, 'comment_not_yours')
  // The viewer has a notification for the mention in t1.
  const before = await updatesOf(h.call, h.pid, as(viewer))
  assert.ok(before.json.notifications.some((n: any) => n.comment.id === t1 && n.reason === 'mention'))
  // The author trashes their own first comment: the thread stays with a placeholder while the reply is there.
  const tr = await h.call('DELETE', `${C}/${t1}`, as(editor))
  assert.equal(tr.status, 200, tr.text)
  assert.ok(tr.json.comment.trashed.at)
  const th = (await h.call('GET', `${C}?documentId=p1`, as(viewer))).json.threads.find((t: any) => t.id === t1)
  assert.equal(th.comments[0].body, '')
  assert.ok(th.comments[0].trashed)
  assert.equal(th.comments.length, 2)
  assert.ok(!(await updatesOf(h.call, h.pid, as(viewer))).json.notifications.some((n: any) => n.comment.id === t1), 'its notification is gone')
  assert.equal((await h.call('GET', `${C}/counts?ids=p1`, as(viewer))).json.counts.p1.comments, 2)
  assert.equal((await h.call('DELETE', `${C}/${t1}`, as(editor))).json.error.code, 'comment_trashed')
  assert.equal((await h.call('PATCH', `${C}/${t1}`, { ...as(editor), body: { body: 'x' } })).json.error.code, 'comment_trashed')
  // A project admin (the owner) trashes someone else's reply: the whole thread disappears.
  assert.equal((await h.call('DELETE', `${C}/${reply}`)).status, 200)
  assert.ok(!(await h.call('GET', `${C}?documentId=p1`, as(viewer))).json.threads.some((t: any) => t.id === t1))
  assert.equal((await h.call('GET', `${C}/counts?ids=p1`, as(viewer))).json.counts.p1.open, 1)
  // TES-649: the one Trash lists what each caller may restore.
  const T = `${P}/trash/production`
  const onP1 = (r: any) => (r.json.items as any[]).filter((i) => i.on?.id === 'p1').map((i) => i.id)
  const editorTrash = await h.call('GET', `${T}?kind=comments`, as(editor))
  assert.deepEqual(onP1(editorTrash), [t1])
  assert.deepEqual([editorTrash.json.items[0].kind, editorTrash.json.items[0].can.restore, editorTrash.json.items[0].on.title], ['comment', true, 'Onboarding'])
  assert.deepEqual(onP1(await h.call('GET', `${T}?kind=comments`)).sort(), [reply, t1].sort(), 'admins see every trashed comment')
  assert.equal((await h.call('GET', `${T}?kind=comments`, { token: readToken })).json.error.code, 'comments_forbidden', 'a website token never lists them')
  // Restore: the author or an admin.
  const restore = (id: string, who?: Member) => h.call('POST', `${T}/restore`, { ...(who ? as(who) : {}), body: { kind: 'comments', id } })
  assert.equal((await restore(t1, viewer)).json.error.code, 'comment_not_yours')
  assert.equal((await restore(t1, editor)).status, 200)
  assert.equal((await restore(reply, viewer)).status, 200, 'the author restores what an admin trashed')
  assert.equal((await restore(reply, viewer)).json.error.code, 'comment_not_trashed')
  assert.equal((await h.call('GET', `${C}/counts?ids=p1`, as(viewer))).json.counts.p1.comments, 3)
  assert.ok((await updatesOf(h.call, h.pid, as(viewer))).json.notifications.some((n: any) => n.comment.id === t1), 'back with the comment')
  assert.deepEqual(activity('comment.trashed').length, 2)
  assert.deepEqual(activity('comment.restored').length, 2)
})

test('resolve and reopen: anyone who may comment; a reply reopens; activity events', async () => {
  const r = await h.call('POST', `${C}/${reply}/resolve`, { ...as(viewer), body: {} })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual([r.json.thread.id, r.json.thread.status, r.json.thread.resolved.by.id], [t1, 'resolved', viewer.user.id])
  assert.deepEqual((await h.call('GET', `${C}?documentId=p1`, as(viewer))).json.threads.map((t: any) => t.id), [t2])
  assert.deepEqual((await h.call('GET', `${C}?documentId=p1&status=resolved`, as(viewer))).json.threads.map((t: any) => t.id), [t1])
  assert.deepEqual((await h.call('GET', `${C}/counts?ids=p1`, as(viewer))).json.counts.p1, { open: 1, resolved: 1, comments: 3 })
  assert.equal(activity('comment.resolved').length, 1)
  assert.equal((await h.call('POST', `${C}/${t1}/resolve`, { token: readToken, body: {} })).status, 403)
  const reopen = await h.call('POST', `${C}/${t1}/resolve`, { ...as(editor), body: { resolved: false } })
  assert.equal(reopen.json.thread.status, 'open')
  assert.equal(activity('comment.reopened').length, 1)
  await h.call('POST', `${C}/${t1}/resolve`, { ...as(editor), body: {} })
  const again = await h.call('POST', C, { ...as(other), body: { threadId: t1, body: 'One more thing' } })
  assert.equal(again.json.thread.status, 'open', 'a reply reopens the thread')
  assert.equal((await h.call('POST', `${C}/${t1}/resolve`, { ...as(editor), body: { resolved: 'yes' } })).status, 400)
})

test('notifications: mentions and replies in-app, emails with the person\'s switches and the 15-minute window, marked read, gone after losing access', async () => {
  // The editor (thread author) and the viewer (replied before) were notified of the contributor's reply.
  const ed = await updatesOf(h.call, h.pid, as(editor))
  assert.equal(ed.status, 200, ed.text)
  const n1 = ed.json.notifications.find((n: any) => n.reason === 'reply')
  assert.ok(n1, JSON.stringify(ed.json).slice(0, 300))
  assert.deepEqual([n1.document.id, n1.document.title, n1.comment.excerpt], ['p1', 'Onboarding', 'One more thing'])
  assert.ok(ed.json.unread >= 1)
  // Emails: the viewer's mention and the reply notices went out once; never the comment text; subject per the conventions.
  const sent = mails()
  const toViewer = sent.filter((m) => m.to.includes(viewer.user.email))
  assert.ok(toViewer.some((m) => m.subject === 'Mention from edith@sec.test · Security'), JSON.stringify(sent.map((m) => m.subject)))
  assert.ok(!sent.some((m) => m.subject.includes('Is this right') || m.subject.includes('Onboarding')), 'no text and no title in subjects (the email log shows them to every email:read holder)')
  // One email per person and thread in 15 minutes: the viewer was mentioned in t1, then got a reply notice there: in-app only.
  assert.equal(toViewer.filter((m) => m.ref?.documentId === 'p1').length, 1)
  // The person's switches: replies off.
  const off = await h.call('PATCH', '/v1/auth/notifications', { ...as(other), body: { email: { 'comments.reply': false } } })
  assert.equal(off.status, 200, off.text)
  const mine = (await h.call('GET', '/v1/auth/notifications', as(other))).json.email
  assert.deepEqual([mine['comments.mention'], mine['comments.reply']], [true, false])
  const before = mails().filter((m) => m.to.includes(other.user.email)).length
  await h.call('POST', C, { ...as(editor), body: { threadId: t2, body: 'Replying' } }) // other did not write in t2: nothing
  await h.call('POST', C, { ...as(editor), body: { threadId: t1, body: 'Thanks, Otto' } }) // a reply: in-app only for Otto
  assert.equal(mails().filter((m) => m.to.includes(other.user.email)).length, before)
  assert.ok((await updatesOf(h.call, h.pid, as(other))).json.notifications.some((n: any) => n.comment.excerpt === 'Thanks, Otto'))
  // Mark read: one, then all.
  assert.equal((await readUpdates(h.call, h.pid, as(editor), [n1.id])).json.changed, 1)
  assert.equal((await readUpdates(h.call, h.pid, as(editor))).status, 200)
  assert.equal((await updatesOf(h.call, h.pid, as(editor), { unread: true })).json.unread, 0)
  assert.equal((await h.call('POST', `${I}/state`, { ...as(editor), body: {} })).status, 400)
  // Project tokens have no notifications.
  assert.equal((await updatesOf(h.call, h.pid, { token: writeToken })).json.error.code, 'inbox_people_only')
  // The viewer loses access to pages (a role that reads only memos): the notifications on p1 are no longer listed.
  const role = await h.call('POST', `${V}/roles`, { body: { name: 'Memos only', permissions: ['content:read'], types: { read: ['memo'], write: [] } } })
  const vid = viewer.user.id
  assert.equal((await h.call('PATCH', `${V}/members/${vid}`, { body: { role: role.json.role.id } })).status, 200)
  assert.ok(!(await updatesOf(h.call, h.pid, as(viewer))).json.notifications.some((n: any) => n.document.id === 'p1'))
  assert.equal((await h.call('PATCH', `${V}/members/${vid}`, { body: { role: 'viewer' } })).status, 200)
  assert.ok((await updatesOf(h.call, h.pid, as(viewer))).json.notifications.some((n: any) => n.document.id === 'p1'))
  // A mention notifies once, even when the comment is edited later; new mentions in an edit are notified.
  const c = await h.call('POST', C, { ...as(editor), body: { documentId: 'p2', body: 'Plain text' } })
  const ed2 = await h.call('PATCH', `${C}/${c.json.comment.id}`, { ...as(editor), body: { body: `Now <@${other.user.id}>` } })
  assert.equal(ed2.status, 200, ed2.text)
  assert.ok((await updatesOf(h.call, h.pid, as(other))).json.notifications.some((n: any) => n.comment.id === c.json.comment.id && n.reason === 'mention'))
  // Own actions never notify the author.
  assert.ok(!(await updatesOf(h.call, h.pid, as(editor))).json.notifications.some((n: any) => n.comment.author.id === editor.user.id))
})

test('deleted documents: comments disappear with the document, come back with a restore, and go when it is deleted for good', async () => {
  await mutate([{ create: { _id: 'drafts.p3', _type: 'page', title: 'Short-lived' } }])
  const c = await h.call('POST', C, { ...as(editor), body: { documentId: 'p3', body: `Look <@${viewer.user.id}>` } })
  assert.equal(c.status, 201, c.text)
  await mutate([{ delete: { id: 'drafts.p3' } }])
  assert.equal((await h.call('GET', `${C}?documentId=p3`, as(editor))).status, 404)
  assert.equal((await h.call('GET', `${C}/${c.json.comment.id}`, as(editor))).status, 404)
  assert.deepEqual((await h.call('GET', `${C}/counts?ids=p3`, as(editor))).json.counts, {})
  assert.ok(!(await updatesOf(h.call, h.pid, as(viewer))).json.notifications.some((n: any) => n.document.id === 'p3'))
  assert.equal((await h.call('POST', `${P}/trash/production/restore`, { body: { id: 'p3' } })).status, 200)
  assert.equal((await h.call('GET', `${C}?documentId=p3`, as(editor))).json.total, 1)
  await mutate([{ delete: { id: 'drafts.p3' } }])
  assert.equal((await h.call('POST', `${P}/trash/production/purge`, { body: { id: 'p3' } })).status, 200)
  assert.equal(h.app.admin.db.prepare('SELECT COUNT(*) AS n FROM comments WHERE document_id = ?').get('p3')!.n, 0, 'deleted for good with the document')
})

test('retention: trashed comments follow the Trash; the Data retention page lists them', async () => {
  const c = await h.call('POST', C, { ...as(editor), body: { documentId: 'p2', body: 'Old news' } })
  await h.call('DELETE', `${C}/${c.json.comment.id}`, as(editor))
  const svc = comments(h.app)
  const ds = h.app.admin.dataset(h.pid, 'production')!
  assert.equal(svc.expireTrashed(ds, new Date(Date.now() - 864e5).toISOString(), false), 0, 'not old enough')
  assert.equal(svc.expireTrashed(ds, new Date(Date.now() + 1000).toISOString(), true), 1, 'a dry run counts')
  assert.equal(svc.expireTrashed(ds, new Date(Date.now() + 1000).toISOString(), false), 1)
  assert.equal((await h.call('POST', `${P}/trash/production/restore`, { ...as(editor), body: { kind: 'comments', id: c.json.comment.id } })).status, 404)
  const items = (await h.call('GET', `${V}/retention`)).json.items as { id: string; setting: string }[]
  assert.equal(items.find((i) => i.id === 'comments')?.setting, 'settings.history.days')
})

test('the module switch at each level: project, organization; tools and routes follow, data stays', async () => {
  assert.equal((await h.call('PATCH', `${V}/modules`, { body: { modules: { 'workspace.comments': false } } })).status, 200)
  assert.equal((await h.call('GET', `${C}?documentId=p1`)).json.error.code, 'module_disabled')
  assert.ok(!(await toolNames(adminToken)).includes('list_comments'))
  assert.equal((await h.call('PATCH', `${V}/modules`, { body: { modules: { 'workspace.comments': true } } })).status, 200)
  const oid = organizationOfProject(h.app, h.pid)!
  assert.ok(oid)
  assert.equal((await h.call('PATCH', `/v1/organizations/${oid}/modules`, { body: { modules: { 'workspace.comments': false } } })).status, 200)
  // TES-482 (N3): a person's notifications are core; while comments are off they hold no comment item.
  const offList = await updatesOf(h.call, h.pid)
  assert.equal(offList.status, 200, offList.text)
  assert.ok(offList.json.notifications.every((n: any) => n.reason === 'text_mention'))
  assert.equal((await h.call('GET', `${C}/counts?ids=p1`)).json.error.code, 'module_disabled')
  assert.ok(!(await toolNames(adminToken)).includes('add_comment'))
  assert.equal((await h.call('PATCH', `/v1/organizations/${oid}/modules`, { body: { modules: { 'workspace.comments': null } } })).status, 200)
  setOrganizationModules(h.app, oid, {}) // nothing stored for comments
  const back = await h.call('GET', `${C}?documentId=p1&status=all`)
  assert.equal(back.status, 200)
  assert.ok(back.json.total >= 2, 'the comments are kept')
  // A type that turns its comments off: its threads are refused with the hint, and kept.
  const off = { types: SCHEMA.types.map((t) => (t.name === 'page' ? { ...t, options: { comments: false } } : t)) }
  assert.equal((await h.call('POST', `${V}/schema/deploy`, { body: { schema: off } })).status, 200)
  assert.equal((await h.call('GET', `${C}?documentId=p1`)).json.error.code, 'comments_not_enabled')
  assert.equal((await h.call('POST', `${V}/schema/deploy`, { body: { schema: SCHEMA } })).status, 200)
  assert.ok((await h.call('GET', `${C}?documentId=p1&status=all`)).json.total >= 2)
  // The owner id is the project's admin: admin tools list them.
  assert.ok(ownerId)
})

test('replies posted in the same millisecond keep the order they were written in', async () => {
  const root = await h.call('POST', C, { body: { documentId: 'p1', body: 'Order check' } })
  assert.equal(root.status, 201, root.text)
  const tid = root.json.comment.id
  for (let i = 1; i <= 5; i++) assert.equal((await h.call('POST', C, { body: { threadId: tid, body: `Order reply ${i}` } })).status, 201)
  const t = await h.call('GET', `${C}/${tid}`)
  assert.equal(t.status, 200, t.text)
  const bodies = (t.json.thread?.comments ?? t.json.comments).map((c: { body: string }) => c.body)
  assert.deepEqual(bodies, ['Order check', 'Order reply 1', 'Order reply 2', 'Order reply 3', 'Order reply 4', 'Order reply 5'])
  const stamps = (t.json.thread?.comments ?? t.json.comments).map((c: { createdAt: string }) => c.createdAt)
  assert.deepEqual([...stamps].sort(), stamps, 'created times rise with the order')
  assert.equal(new Set(stamps).size, stamps.length, 'no two replies share a created time')
})
