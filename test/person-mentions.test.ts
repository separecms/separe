// TES-482 (N3): mentions of people in page text ({ _type: "mention", user }). The schema opt-in (people: true, on by
// default in Notion-style page bodies), the write-time warnings, who is notified (once, never the author, never someone
// who cannot read the page, never from a template or a copy), retries, the notifications list and email, the public
// projection without user ids, the "@" picker's people list and its denial, and the Markdown agents read and write.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { setInstanceModules, onlyModules } from '../src/modules.ts'
import { inlineBlock, blocksToMarkdown } from '../src/content/markdown.ts'
import { textMentions } from '../src/workspace/mentions.ts'
import { updatesOf, readUpdates } from './inbox-helpers.ts' // TES-879: a person's notices are the Inbox's Updates

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const V = `/v1/projects/${h.pid}`
type Member = Awaited<ReturnType<typeof h.member>>
const as = (m: Member) => ({ cookie: m.cookie, csrf: m.csrf })
const mutate = async (mutations: unknown[], who?: Member, tx = '') => {
  const r = await h.call('POST', `${P}/data/mutate/production`, { ...(who ? as(who) : {}), body: { mutations, ...(tx ? { transactionId: tx } : {}) } })
  assert.equal(r.status, 200, r.text)
  return r.json
}
const block = (key: string, ...children: unknown[]) => ({ _type: 'block', _key: key, style: 'normal', markDefs: [], children })
const span = (text: string) => ({ _type: 'span', text, marks: [] })
const person = (user: string, key?: string) => ({ _type: 'mention', ...(key ? { _key: key } : {}), user })
const rows = (userId: string, doc?: string) => (h.app.admin.db.prepare('SELECT * FROM mention_notifications WHERE user_id = ? ORDER BY created_at').all(userId) as any[]).filter((r) => !doc || r.document_id === doc)
const mails = () => h.app.email.store.listMessages({ projectId: h.pid, source: ['notification'], limit: 500 })
const inbox = async (m: Member) => (await updatesOf(h.call, h.pid, as(m))).json as { notifications: any[]; unread: number }

let editor: Member, viewer: Member, scoped: Member, ownerId: string, readToken: string, writeToken: string, adminToken: string

test('setup', async () => {
  const schema = { types: [
    // A Notion-style page: people are mentionable in its body by default.
    { name: 'page', type: 'document', editor: { mode: 'document' }, fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'array', of: [{ type: 'block' }] }] },
    // A form-mode type that opts in with people: true on its mention member.
    { name: 'note', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'text', type: 'array', of: [{ type: 'block', of: [{ type: 'mention', people: true }] }] }] },
    // Rich text without mentions.
    { name: 'plain', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'text', type: 'array', of: [{ type: 'block' }] }] },
    // A Notion-style type that turns people off.
    { name: 'quiet', type: 'document', editor: { mode: 'document', mentions: { people: false } }, fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'array', of: [{ type: 'block' }] }] },
  ] }
  const r = await h.call('POST', `${V}/schema/deploy`, { body: { schema } })
  assert.equal(r.status, 200, r.text)
  setInstanceModules(h.app, onlyModules(['workspace.comments']), { replace: true })
  editor = await h.member('edith@mention.test', 'editor')
  viewer = await h.member('vera@mention.test', 'viewer')
  const role = await h.call('POST', `${V}/roles`, { body: { name: 'Notes only', permissions: ['content:read', 'content:write'], types: { read: ['note'], write: ['note'] } } })
  assert.equal(role.status, 201, role.text)
  scoped = await h.member('sam@mention.test', role.json.role.id)
  ownerId = h.app.admin.userByEmail('owner@sec.test')!.id
  readToken = await h.token(['content:read'])
  writeToken = await h.token(['content:read', 'content:write'])
  adminToken = await h.token(['admin'])
})

test('the schema: people in page bodies by default, people: true elsewhere, and the digest says so', async () => {
  const schema = h.app.schemas.get(h.pid)
  const mentionOf = (type: string, field: string) => (schema.get(type)!.fields.find((f) => f.name === field)!.of![0].of ?? []).find((m) => m.type === 'mention')
  assert.deepEqual(mentionOf('page', 'body'), { type: 'mention', people: true }, 'document mode: people only (documents need editor.mentions)')
  assert.equal(mentionOf('quiet', 'body'), undefined, 'mentions: { people: false } turns them off')
  assert.equal(mentionOf('plain', 'text'), undefined)
  const r = await h.call('POST', '/mcp?toolsets=all', { token: adminToken, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_schema', arguments: {} } } })
  const digest = r.text
  assert.match(digest, /\[mentions → people\]/)
  // A mention member without people and without `to` is refused; with people, `to` is optional.
  const bad = await h.call('POST', `${V}/schema/deploy`, { body: { dryRun: true, schema: { types: [{ name: 'x', type: 'document', fields: [{ name: 't', type: 'array', of: [{ type: 'block', of: [{ type: 'mention' }] }] }] }] } } })
  assert.equal(bad.status, 422, bad.text)
})

test('write-time checks: the shape, fields that do not take people, members and access as warnings', async () => {
  // Only the id is stored: a name or an email sent along is dropped by normalization.
  const r = await mutate([{ create: { _id: 'drafts.n1', _type: 'note', title: 'N', text: [block('b1', span('Ask '), { _type: 'mention', user: { id: editor.user.id }, name: 'Edith', email: 'edith@mention.test' })] } }])
  assert.deepEqual(r.results.map((x: any) => x.operation), ['create'])
  const stored = h.app.store.load(h.app.admin.dataset(h.pid, 'production')!).get('drafts.n1') as any
  const m = stored.text[0].children[1]
  assert.deepEqual(Object.keys(m).sort(), ['_key', '_type', 'user'])
  assert.equal(m.user, editor.user.id)

  // A field without people: 422 unknown_member_type.
  const plain = await h.call('POST', `${P}/data/mutate/production?strict=true`, { body: { mutations: [{ create: { _id: 'drafts.x1', _type: 'plain', title: 'P', text: [block('b1', person(editor.user.id))] } }] } })
  assert.equal(plain.status, 422, plain.text)
  assert.match(plain.text, /unknown_member_type/)
  // Saved as an invalid draft by a non-strict write: it notifies nobody.
  const loose = await mutate([{ create: { _id: 'drafts.x2', _type: 'plain', title: 'P', text: [block('b1', person(editor.user.id))] } }])
  assert.equal(loose.validation[0].valid, false)
  assert.equal(rows(editor.user.id, 'x2').length, 0)
  assert.equal(rows(editor.user.id, 'n1').length, 1, 'the note that takes people notified')

  // Someone who is no member, and a member who cannot read this type: saved, with warnings (and nobody notified).
  const w = await mutate([{ create: { _id: 'drafts.p0', _type: 'page', title: 'Warnings', body: [block('b1', person('usr_nobody'), span(' and '), person(scoped.user.id))] } }])
  const warnings = w.validation[0].warnings.map((x: any) => x.code).sort()
  assert.deepEqual(warnings, ['mention_no_access', 'user_missing'])
  assert.equal(rows(scoped.user.id).length, 0, 'no notification for someone who cannot read the page')
})

test('saving a mention notifies once: not again on later saves, publish or a retry; never the author', async () => {
  const before = mails().length
  await mutate([{ create: { _id: 'drafts.p1', _type: 'page', title: 'Launch plan', body: [block('b1', span('Thanks '), person(editor.user.id, 'm1'), span(' and '), person(ownerId, 'm2'))] } }], undefined, 'tx-p1')
  assert.equal(rows(editor.user.id, 'p1').length, 1, 'the mentioned person is notified')
  assert.equal(rows(ownerId).length, 0, 'the author mentioning themselves is not')
  const row = rows(editor.user.id, 'p1')[0]
  assert.deepEqual([row.document_id, row.field, row.block, row.mention_key, row.author_id], ['p1', 'body', 'b1', 'm1', ownerId])
  assert.equal(mails().length, before + 1, 'one email')
  const mail = mails()[0] as any
  assert.match(JSON.stringify(mail), /edith@mention\.test/)
  assert.match(mail.subject, /^Mention from /)
  assert.equal(mail.tag, 'content.mention')

  // The same request again: 409 transaction_exists, nothing more.
  const again = await h.call('POST', `${P}/data/mutate/production`, { body: { transactionId: 'tx-p1', mutations: [{ createOrReplace: { _id: 'drafts.p1', _type: 'page', title: 'Launch plan', body: [block('b1', person(editor.user.id, 'm1'))] } }] } })
  assert.equal(again.status, 409, again.text)
  // An edit that keeps the mention (a new _key, as a paste would make), then a publish: no new notification.
  await mutate([{ patch: { id: 'drafts.p1', set: { body: [block('b1', span('Thanks '), person(editor.user.id, 'm9'), span('!'))] } } }])
  const pub = await h.call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.publish', publishedId: 'p1' }] } })
  assert.equal(pub.status, 200, pub.text)
  await mutate([{ createOrReplace: { ...(h.app.store.load(h.app.admin.dataset(h.pid, 'production')!).get('p1') as any), _id: 'drafts.p1', title: 'Launch plan v2' } }])
  assert.equal(rows(editor.user.id, 'p1').length, 1, 'still one')
  assert.equal(mails().length, before + 1)

  // The bell lists it (reason text_mention) with the block's text; reading it marks it read.
  const n = await inbox(editor)
  const item = n.notifications.find((x) => x.reason === 'text_mention')
  assert.ok(item, JSON.stringify(n))
  assert.equal(item.comment, null)
  assert.deepEqual([item.document.id, item.document.title, item.mention.block, item.mention.author.id], ['p1', 'Launch plan v2', 'b1', ownerId])
  // 0.93: the block's text when the mention was written (the block was rewritten since), names by the profile rules of
  // now: an account named by its email reads "Member", never the email. The row keeps ids, never names.
  assert.equal(item.mention.excerpt, 'Thanks @Member and @Member', 'the text at the time of the mention')
  assert.deepEqual(JSON.parse(rows(editor.user.id, 'p1')[0].excerpt), ['Thanks ', { user: editor.user.id }, ' and ', { user: ownerId }])
  assert.doesNotMatch(rows(editor.user.id, 'p1')[0].excerpt, /@|mention\.test|sec\.test/)
  // A row from before 0.93 (no excerpt) shows the block's current text.
  h.app.admin.db.prepare('UPDATE mention_notifications SET excerpt = NULL WHERE id = ?').run(item.id)
  assert.equal((await inbox(editor)).notifications.find((x) => x.id === item.id).mention.excerpt, 'Thanks @Member!')
  assert.ok(n.unread >= 1)
  const read = await readUpdates(h.call, h.pid, as(editor), [item.id])
  assert.equal(read.json.changed, 1)
  assert.equal((await inbox(editor)).notifications.find((x) => x.id === item.id).readAt !== null, true)

  // A person mentioned later is notified; one removed and mentioned again in a new save is too (a new mention).
  await mutate([{ patch: { id: 'drafts.p1', set: { body: [block('b1', person(editor.user.id, 'm9')), block('b2', person(viewer.user.id, 'v1'))] } } }])
  assert.equal(rows(viewer.user.id).length, 1)

  // The activity log records who was told, never the text.
  const act = (await h.call('GET', `${V}/activity?action=document.mentioned`)).json
  const ev = (act.events ?? act.items ?? []).find((e: any) => e.action === 'document.mentioned')
  assert.ok(ev, JSON.stringify(act).slice(0, 400))
  assert.equal(ev.target.id, 'p1')
})

test('the email follows the person\'s switch (off: in the bell, no email)', async () => {
  const off = await h.call('PATCH', '/v1/auth/notifications', { ...as(viewer), body: { email: { 'content.mention': false } } })
  assert.equal(off.status, 200, off.text)
  const before = mails().length
  await mutate([{ create: { _id: 'drafts.p2', _type: 'page', title: 'Quiet', body: [block('b1', person(viewer.user.id))] } }])
  assert.equal(rows(viewer.user.id).filter((r) => r.document_id === 'p2').length, 1)
  assert.equal(mails().length, before)
})

test('templates, copies and bulk writes never notify', async () => {
  const count = () => rows(editor.user.id).length
  const start = count()
  await mutate([{ create: { _id: 'drafts.t1', _type: 'page', _template: true, title: 'Meeting notes', body: [block('b1', span('Owner: '), person(editor.user.id))] } }])
  assert.equal(count(), start, 'a template')
  const use = await h.call('POST', `${V}/datasets/production/templates/t1/use`, { body: { id: 'meet1', attributes: { title: 'Weekly' } } })
  assert.equal(use.status, 201, use.text)
  assert.equal(count(), start, 'a document made from a template')
  const dup = await h.call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'separe.action.document.duplicate', publishedId: 'p1', newId: 'p1copy' }] } })
  assert.equal(dup.status, 200, dup.text)
  assert.equal(count(), start, 'a copy')

  // A bulk write: eleven documents that each mention someone, in one transaction, notify nobody.
  await mutate(Array.from({ length: 11 }, (_, i) => ({ create: { _id: `drafts.bulk${i}`, _type: 'page', title: `Row ${i}`, body: [block('b1', person(editor.user.id))] } })))
  assert.equal(count(), start, 'a bulk write')

})

test('with the comments part off, a page mention still emails and shows in the bell; comment items do not', async () => {
  const olive = await h.member('olive@mention.test', 'editor')
  // A comment notification while the module is on (a type with comments), to see it disappear when the module is off.
  const schema = (await h.call('GET', `${V}/schema`)).json.schema
  schema.types.push({ name: 'memo', type: 'document', options: { comments: true }, fields: [{ name: 'title', type: 'string' }] })
  assert.equal((await h.call('POST', `${V}/schema/deploy`, { body: { schema } })).status, 200)
  await mutate([{ create: { _id: 'drafts.memo1', _type: 'memo', title: 'Memo' } }])
  const c = await h.call('POST', `${P}/comments/production`, { body: { documentId: 'memo1', body: `<@${olive.user.id}> have a look` } })
  assert.equal(c.status, 201, c.text)
  assert.ok((await inbox(olive)).notifications.some((n) => n.reason === 'mention'))

  setInstanceModules(h.app, onlyModules([]), { replace: true })
  try {
    const before = mails().length
    await mutate([{ create: { _id: 'drafts.p3', _type: 'page', title: 'Module off', body: [block('b1', span('Ask '), person(olive.user.id))] } }])
    assert.equal(rows(olive.user.id, 'p3').length, 1, 'notified')
    assert.equal(mails().length, before + 1, 'the email goes out (kind content.mention)')
    assert.equal((mails()[0] as any).tag, 'content.mention')
    const n = await updatesOf(h.call, h.pid, as(olive))
    assert.equal(n.status, 200, 'the notifications route is core')
    assert.deepEqual(n.json.notifications.map((x: any) => x.reason), ['text_mention'], 'only page mentions while comments are off')
    assert.equal(n.json.unread, 1)
    // The comment routes themselves stay off.
    assert.equal((await h.call('GET', `${P}/comments/production?documentId=memo1`)).status, 404)
  } finally {
    setInstanceModules(h.app, onlyModules(['workspace.comments']), { replace: true })
  }
})

test('agents: a project token writing a mention notifies; read_page and get_document show @Name', async () => {
  const r = await h.call('POST', `${P}/data/mutate/production`, { token: writeToken, body: { mutations: [{ create: { _id: 'drafts.p4', _type: 'page', title: 'From an agent', body: '@[Edith](user:' + editor.user.id + ') please review' } }] } })
  assert.equal(r.status, 200, r.text)
  const doc = h.app.store.load(h.app.admin.dataset(h.pid, 'production')!).get('drafts.p4') as any
  assert.deepEqual(doc.body[0].children[0].user, editor.user.id, 'Markdown @[Name](user:<id>) is a person mention')
  assert.equal(rows(editor.user.id).filter((x) => x.document_id === 'p4').length, 1)
  assert.equal(rows(editor.user.id).find((x) => x.document_id === 'p4').author_kind, 'token')

  const mcp = async (token: string, name: string, args: Record<string, unknown>) => {
    const res = (await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })).json.result
    const text = res.content[0].text as string
    try { return { error: !!res.isError, data: JSON.parse(text) } } catch { return { error: !!res.isError, data: text } }
  }
  // read_page: @[Name](user:<id>) with the name as a token sees it ("Member": tokens get no names), and `people`.
  const page = await mcp(writeToken, 'get_document', { format: 'text',  id: 'p4' })
  assert.equal(page.error, false, JSON.stringify(page.data))
  assert.match(page.data.text, new RegExp(`@\\[Member\\]\\(user:${editor.user.id}\\) please review`))
  assert.deepEqual(page.data.people[editor.user.id], { name: 'Member' })
  // A person's agent (here the owner's session through get_document) gets the name.
  const own = await mcp(adminToken, 'get_document', { id: 'p4', format: 'text' })
  assert.match(own.data.text, /@\[(Member|edith@mention\.test)\]\(user:/)
  // list_mentionable_people: for writers; a read-only token is refused.
  const list = await mcp(writeToken, 'list_mentionable_people', { documentId: 'p4' })
  assert.equal(list.error, false, JSON.stringify(list.data))
  assert.ok(list.data.people.some((p: any) => p.id === editor.user.id))
  // TES-715: page and pageSize, as every list.
  const first = await mcp(writeToken, 'list_mentionable_people', { documentId: 'p4', pageSize: 1 })
  assert.deepEqual([first.data.people.length, first.data.page, first.data.pageSize, first.data.total], [1, 1, 1, list.data.people.length])
  assert.deepEqual(first.data.people[0], list.data.people[0])
  const denied = await mcp(readToken, 'list_mentionable_people', { documentId: 'p4' })
  assert.equal(denied.error, true)
})

test('Markdown both ways', () => {
  const b = inlineBlock('Hi @[Jane](user:usr_1) and @[Post](doc:post-1)', 'normal')
  assert.deepEqual(b.children.filter((c: any) => c._type === 'mention').map((c: any) => c.user ?? c._ref), ['usr_1', 'post-1'])
  const md = blocksToMarkdown([b], () => 'Post', { person: (id) => (id === 'usr_1' ? 'Jane Doe' : id) })
  assert.equal(md, 'Hi @[Jane Doe](user:usr_1) and @[Post](doc:post-1)')
  assert.equal(blocksToMarkdown([{ _type: 'block', _key: 'k', children: [{ _type: 'mention', _key: 'm', user: null }] }]), '@Member', 'an anonymous reader\'s mention')
  assert.deepEqual(textMentions({ _id: 'x', _type: 'page', body: [b] } as any).map((m) => [m.user, m.field, m.block]), [['usr_1', 'body', b._key]])
})

test('the public projection: anonymous readers get no user id', async () => {
  await h.call('PATCH', `${V}/datasets/production`, { body: { visibility: 'public' } })
  const pub = await h.call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.publish', publishedId: 'p4' }] } })
  assert.equal(pub.status, 200, pub.text)
  const anon = await h.call('GET', `${P}/data/query/production?query=${encodeURIComponent('*[_id == "p4"][0].body')}`, { anonymous: true })
  assert.equal(anon.status, 200, anon.text)
  assert.deepEqual(anon.json.result[0].children[0], { _type: 'mention', _key: anon.json.result[0].children[0]._key, user: null })
  assert.ok(!anon.text.includes(editor.user.id), 'no user id anywhere')
  // A reader with content:read (a website's preview token) gets the id, as with user fields.
  const tok = await h.call('GET', `${P}/data/query/production?query=${encodeURIComponent('*[_id == "p4"][0].body')}`, { token: readToken })
  assert.equal(tok.json.result[0].children[0].user, editor.user.id)
})

test('the "@" picker: who may read the page, for editors only', async () => {
  const url = (q: string) => `${P}/mentions/production/people?${q}`
  const r = await h.call('GET', url('documentId=p1'), as(editor))
  assert.equal(r.status, 200, r.text)
  const ids = r.json.people.map((p: any) => p.id)
  assert.ok(ids.includes(editor.user.id) && ids.includes(viewer.user.id) && ids.includes(ownerId))
  assert.ok(!ids.includes(scoped.user.id), 'someone whose role cannot read pages is not offered')
  assert.ok(r.json.people.every((p: any) => typeof p.email === 'string'), 'Studio sessions get emails to tell people apart')
  // A search, and a document not saved yet (with its type).
  assert.deepEqual((await h.call('GET', url('documentId=p1&q=vera'), as(editor))).json.people.map((p: any) => p.id), [viewer.user.id])
  assert.equal((await h.call('GET', url('documentId=unsaved-1&type=page'), as(editor))).status, 200)
  assert.equal((await h.call('GET', url('documentId=unsaved-1'), as(editor))).status, 404)
  // Denied: a viewer (no content:write), a read-only token, anonymous; a writer of other types for this page.
  const denied = await h.call('GET', url('documentId=p1'), as(viewer))
  assert.equal(denied.status, 403, denied.text)
  assert.ok(denied.json.error.hint)
  assert.equal((await h.call('GET', url('documentId=p1'), { token: readToken })).status, 403)
  assert.equal((await h.call('GET', url('documentId=p1'), { anonymous: true })).status, 401)
  assert.equal((await h.call('GET', url('documentId=p1'), as(scoped))).status, 404, 'a page the caller cannot read does not exist for it')
  // A token with content:write gets names, no emails.
  const tok = await h.call('GET', url('documentId=p1'), { token: writeToken })
  assert.equal(tok.status, 200, tok.text)
  assert.ok(tok.json.people.every((p: any) => p.email === undefined))
})
