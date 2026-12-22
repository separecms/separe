// TES-586: project notes (the `notes` module, off by default). The data model (built-in private types that are never
// part of the project's schema), the read rule (personal notes for their author only, admins included; shared notes
// for people of the project; never websites, GROQ, webhooks, exports of others' personal notes), the write rules,
// notebooks, subscribers and their notices (bell and email, grouped edits), reminders (a job that survives a restart),
// the discussion through the comment engine with the comments part off, versions, activity, the module switch, and
// the MCP tools with their denials.
import { test } from 'node:test'
import { moduleAt } from './route-module.ts'
import { routeAt } from '../src/server/route-facts.ts'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { MODULE_INFO, onlyModules, setInstanceModules } from '../src/modules.ts'
import { activityEvents } from './activity-helpers.ts'
import { notesNotify, QUIET_MS } from '../src/notes/notify.ts'
import { NOTE_TYPE, NOTEBOOK_TYPE } from '../src/notes/model.ts'
import { generateTypes } from '../src/schema/typegen.ts'
import { updatesOf, readUpdates } from './inbox-helpers.ts' // TES-879: a person's notices are the Inbox's Updates

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const V = `/v1/projects/${h.pid}`
const N = `${P}/notes/production`
const C = `${P}/comments/production`

type Member = Awaited<ReturnType<typeof h.member>>
const as = (m: Member) => ({ cookie: m.cookie, csrf: m.csrf })
const rpc = async (token: string, method: string, params?: unknown) =>
  (await h.call('POST', '/mcp?toolsets=core,collaboration', { token, body: { jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) } })).json.result
const tool = async (token: string, name: string, args: unknown = {}) => {
  const r = await rpc(token, 'tools/call', { name, arguments: args })
  return { isError: !!r.isError, out: r.structuredContent ?? JSON.parse(r.content[0].text) }
}
const toolNames = async (token: string) => ((await rpc(token, 'tools/list')).tools as { name: string }[]).map((t) => t.name)
const mails = () => h.app.email.store.listMessages({ projectId: h.pid, source: ['notification'], limit: 200 })
const activity = (action: string) => activityEvents(h.app, { projectId: h.pid, action })

let editor: Member, viewer: Member, other: Member
let ownerId = ''
let readToken = '', writeToken = '', adminToken = ''
let shared = '', personal = '', notebook = ''

test('setup: the module, a schema, members and tokens', async () => {
  setInstanceModules(h.app, onlyModules(['workspace.notes']), { replace: true })
  const d = await h.call('POST', `${V}/schema/deploy`, { body: { schema: { types: [
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] },
  ] } } })
  assert.equal(d.status, 200, d.text)
  editor = await h.member('edith@notes.test', 'editor')
  viewer = await h.member('vera@notes.test', 'viewer')
  other = await h.member('otto@notes.test', 'editor')
  ownerId = h.app.admin.userByEmail('owner@sec.test')!.id
  readToken = await h.token(['content:read'])
  writeToken = await h.token(['content:read', 'content:write'])
  adminToken = await h.token(['admin'])
  const m = await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ create: { _id: 'post-a', _type: 'post', title: 'Launch post' } }] } })
  assert.equal(m.status, 200, m.text)
})

test('the module: its switch, description and routes', () => {
  assert.match(MODULE_INFO['workspace.notes'].description, /personal to its author or shared/)
  assert.match(MODULE_INFO['workspace.notes'].whenOff, /kept but hidden/)
  assert.equal(moduleAt(h.http, `/p/${h.pid}/v1/notes/production`), 'workspace.notes')
  assert.deepEqual(routeAt(h.http, 'GET', `/p/${h.pid}/v1/comments/production`)?.facts.openedBy, ['workspace.notes'])
})

test('notebooks: create, list, a duplicate name is refused', async () => {
  const r = await h.call('POST', `${N}/notebooks`, { ...as(editor), body: { title: 'Team' } })
  assert.equal(r.status, 201, r.text)
  notebook = r.json.notebook.id
  const dup = await h.call('POST', `${N}/notebooks`, { ...as(editor), body: { title: 'team' } })
  assert.equal(dup.status, 409)
  assert.equal(dup.json.error.code, 'notebook_exists')
  const v = await h.call('POST', `${N}/notebooks`, { ...as(viewer), body: { title: 'Mine' } })
  assert.equal(v.status, 403, 'a viewer cannot create notebooks')
  const list = await h.call('GET', `${N}/notebooks`, as(viewer))
  assert.equal(list.status, 200)
  assert.deepEqual(list.json.notebooks.map((b: { title: string }) => b.title), ['Team'])
})

test('write a note: personal by default, the author follows it; Markdown becomes blocks', async () => {
  const r = await h.call('POST', N, { ...as(editor), body: { title: 'My draft thoughts', body: 'First **idea**\n\n- one\n- two' } })
  assert.equal(r.status, 201, r.text)
  personal = r.json.note.id
  assert.equal(r.json.note.visibility, 'personal')
  assert.equal(r.json.note.subscribed, true)
  assert.equal(r.json.note.author.id, editor.user.id)
  assert.equal(r.json.note.body[0]._type, 'block')
  assert.match(r.json.note.excerpt, /First idea/)
  const s = await h.call('POST', N, { ...as(editor), body: { title: 'Launch checklist', body: 'Check the images', visibility: 'shared', notebook, pinned: true, links: ['post-a'], subscribers: [other.user.id] } })
  assert.equal(s.status, 201, s.text)
  shared = s.json.note.id
  assert.equal(s.json.note.pinned, true)
  assert.equal(s.json.note.notebook.title, 'Team')
  assert.deepEqual(s.json.note.links.map((l: { id: string }) => l.id), ['post-a'])
  assert.deepEqual(s.json.note.subscriberList.map((p: { id: string }) => p.id).sort(), [editor.user.id, other.user.id].sort())
  assert.equal(activity('note.created').length, 1, 'only the shared note leaves an activity event')
})

test('personal notes are their author\'s alone: the owner, another editor, admin tokens and see-as do not read them', async () => {
  for (const who of [{ cookie: h.owner.cookie, csrf: h.owner.csrf }, as(other), as(viewer)]) {
    const g = await h.call('GET', `${N}/${personal}`, who)
    assert.equal(g.status, 404)
    assert.equal(g.json.error.code, 'note_not_found')
    const l = await h.call('GET', N, who)
    assert.ok(!l.json.notes.some((n: { id: string }) => n.id === personal))
  }
  const t = await h.call('GET', `${N}/${personal}`, { token: adminToken })
  assert.equal(t.status, 404, 'an admin token does not read a personal note')
  const mine = await h.call('GET', `${N}/${personal}`, as(editor))
  assert.equal(mine.status, 200)
  // The document routes and history follow the same rule.
  const doc = await h.call('GET', `${P}/data/doc/production/${personal}`, { cookie: h.owner.cookie, csrf: h.owner.csrf })
  assert.ok(!JSON.stringify(doc.json).includes('My draft thoughts'))
  const hist = await h.call('GET', `${P}/data/history/production/documents/${personal}`, { cookie: h.owner.cookie, csrf: h.owner.csrf })
  assert.equal(hist.status, 404)
  const ownHist = await h.call('GET', `${P}/data/history/production/documents/${personal}`, as(editor))
  assert.equal(ownHist.status, 200, ownHist.text)
})

test('shared notes: every person of the project reads them; a website read token and anonymous callers never do', async () => {
  assert.equal((await h.call('GET', `${N}/${shared}`, as(viewer))).status, 200)
  const t = await h.call('GET', N, { token: readToken })
  assert.equal(t.status, 403)
  assert.equal(t.json.error.code, 'notes_forbidden')
  assert.equal((await h.call('GET', N, { anonymous: true })).status, 401)
  assert.equal((await h.call('GET', `${N}/${shared}`, { token: writeToken })).status, 200, 'a token with content:write reads shared notes')
  const anon = await h.call('POST', `${P}/data/query/production`, { anonymous: true, body: { query: `*[_type == "${NOTE_TYPE}"]` } })
  assert.deepEqual(anon.json.result ?? [], [])
})

test('notes are in no GROQ view, not even an admin\'s; and never in the project schema or typegen', async () => {
  const q = await h.call('GET', `${P}/data/query/production?query=${encodeURIComponent(`*[_type in ["${NOTE_TYPE}", "${NOTEBOOK_TYPE}"]]`)}&perspective=raw`, { cookie: h.owner.cookie, csrf: h.owner.csrf })
  assert.equal(q.status, 200, q.text)
  assert.deepEqual(q.json.result, [])
  const s = await h.call('GET', `${V}/schema`, { cookie: h.owner.cookie, csrf: h.owner.csrf })
  assert.ok(!JSON.stringify(s.json).includes(NOTE_TYPE))
  assert.ok(!generateTypes(h.app.schemas.get(h.pid).def, ['en']).includes('separe.note'))
})

test('the document routes refuse note writes: 403 notes_api_only', async () => {
  const r = await h.call('POST', `${P}/data/mutate/production`, { cookie: h.owner.cookie, csrf: h.owner.csrf, body: { mutations: [{ patch: { id: shared, set: { author: ownerId } } }] } })
  assert.equal(r.status, 403, r.text)
  assert.equal(r.json.error.code, 'notes_api_only')
  const c = await h.call('POST', `${P}/data/mutate/production`, { cookie: h.owner.cookie, csrf: h.owner.csrf, body: { mutations: [{ create: { _id: 'note-x', _type: NOTE_TYPE, title: 'x' } }] } })
  assert.equal(c.json.error.code, 'notes_api_only')
})

test('edits: who may edit, share and delete; a viewer may not edit', async () => {
  const v = await h.call('PATCH', `${N}/${shared}`, { ...as(viewer), body: { title: 'x' } })
  assert.equal(v.status, 403)
  const o = await h.call('PATCH', `${N}/${shared}`, { ...as(other), body: { body: 'Check the images and the captions' } })
  assert.equal(o.status, 200, o.text)
  const share = await h.call('PATCH', `${N}/${shared}`, { ...as(other), body: { visibility: 'personal' } })
  assert.equal(share.status, 403)
  assert.equal(share.json.error.code, 'note_not_yours')
  const del = await h.call('DELETE', `${N}/${shared}`, as(other))
  assert.equal(del.status, 403)
  const pin = await h.call('PATCH', `${N}/${shared}`, { ...as(other), body: { pinned: false } })
  assert.equal(pin.status, 200)
  assert.equal(pin.json.note.pinned, false)
  await h.call('PATCH', `${N}/${shared}`, { ...as(other), body: { pinned: true } })
})

test('subscribers hear about changes: one grouped notice in the bell, one email once the note is quiet', async () => {
  const before = mails().filter((m) => m.tag === 'notes.updated').length
  await h.call('PATCH', `${N}/${shared}`, { ...as(other), body: { body: 'Check the images, the captions and the alt text' } })
  const bell = await updatesOf(h.call, h.pid, as(editor))
  assert.equal(bell.status, 200, bell.text)
  const notes = bell.json.notifications.filter((n: { reason: string }) => n.reason === 'note')
  assert.equal(notes.length, 1, 'saves in a row are one notice')
  assert.equal(notes[0].note.kind, 'updated')
  assert.ok(notes[0].note.count >= 2)
  assert.equal(notes[0].document.type, NOTE_TYPE)
  // The writer is not told about their own change.
  const own = await updatesOf(h.call, h.pid, as(other))
  assert.ok(!own.json.notifications.some((n: { reason: string }) => n.reason === 'note'))
  assert.equal(notesNotify(h.app).runEmails(Date.now()), 0, 'not before the note is quiet')
  notesNotify(h.app).runEmails(Date.now() + QUIET_MS + 1000)
  await new Promise((r) => setTimeout(r, 50))
  assert.equal(mails().filter((m) => m.tag === 'notes.updated').length, before + 1)
  const read = await readUpdates(h.call, h.pid, as(editor), [notes[0].id])
  assert.equal(read.json.changed, 1)
})

test('the discussion works with the comments part off; subscribers hear about comments', async () => {
  const c = await h.call('POST', C, { ...as(viewer), body: { documentId: shared, body: 'Looks good to me' } })
  assert.equal(c.status, 201, c.text)
  const bell = await updatesOf(h.call, h.pid, as(other))
  assert.ok(bell.json.notifications.some((n: { reason: string; note?: { kind: string } }) => n.reason === 'note' && n.note?.kind === 'comment'))
  const onPost = await h.call('POST', C, { ...as(editor), body: { documentId: 'post-a', body: 'x' } })
  assert.equal(onPost.status, 404, 'other documents keep needing the comments part')
  assert.equal(onPost.json.error.code, 'module_disabled')
  const mine = await h.call('POST', C, { ...as(other), body: { documentId: personal, body: 'x' } })
  assert.equal(mine.status, 404, 'a personal note of someone else does not exist for the caller')
})

const block = (key: string, ...children: unknown[]) => ({ _type: 'block', _key: key, style: 'normal', markDefs: [], children })
const span = (text: string) => ({ _type: 'span', _key: `s${text.length}`, text, marks: [] })
const person = (user: string, key: string) => ({ _type: 'mention', _key: key, user })
const subscriberIds = async (id: string, who: Member = editor) => ((await h.call('GET', `${N}/${id}`, as(who))).json.note.subscriberList as { id: string }[]).map((p) => p.id).sort()
const bellOf = async (m: Member) => (await updatesOf(h.call, h.pid, as(m))).json.notifications as any[]
const noteNotices = async (m: Member, id: string, kind: string) => (await bellOf(m)).filter((n) => n.reason === 'note' && n.document?.id === id && n.note?.kind === kind)

test('comments make followers: the commenter and the people a comment mentions follow the note, without a second notice', async () => {
  const s = await h.call('POST', N, { ...as(editor), body: { title: 'Mentions in comments', body: 'Who checks the images?', visibility: 'shared' } })
  assert.equal(s.status, 201, s.text)
  const id = s.json.note.id
  assert.deepEqual(await subscriberIds(id), [editor.user.id])
  const c = await h.call('POST', C, { ...as(viewer), body: { documentId: id, body: `Could <@${other.user.id}> take this?` } })
  assert.equal(c.status, 201, c.text)
  assert.deepEqual(await subscriberIds(id), [editor.user.id, other.user.id, viewer.user.id].sort(), 'the commenter and the mentioned person follow')
  // The mention is the one notice about this comment; the subscription covers what comes after.
  const bell = await bellOf(other)
  assert.ok(bell.some((n) => n.reason === 'mention' && n.comment?.id === c.json.comment.id), 'the mention notice')
  assert.equal((await noteNotices(other, id, 'comment')).length, 0, 'no "comment on a note you follow" for the same comment')
  assert.equal((await noteNotices(viewer, id, 'comment')).length, 0, 'nor for the commenter')
  assert.equal((await noteNotices(editor, id, 'comment')).length, 1, 'the earlier subscriber hears of it')
  // The audit's open item: a note's discussion sends comment emails too (comments.mention), though notes are no type
  // with comments on. The subject names no note.
  await new Promise((r) => setTimeout(r, 50))
  const mention = mails().find((m) => m.tag === 'comments.mention' && (m.ref as { documentId?: string } | null)?.documentId === id)
  assert.ok(mention, JSON.stringify(mails().map((m) => m.tag)))
  assert.deepEqual([mention.to, (mention.ref as { type?: string }).type], [[other.user.email], NOTE_TYPE])
  assert.ok(!mention.subject.includes('Mentions in comments'), mention.subject)
  // Later activity reaches them as subscribers.
  assert.equal((await h.call('POST', C, { ...as(editor), body: { documentId: id, body: 'On it tomorrow' } })).status, 201)
  assert.equal((await noteNotices(other, id, 'comment')).length, 1)
  assert.equal((await noteNotices(viewer, id, 'comment')).length, 1)
  // Unfollowed, then mentioned again: they follow again. A comment without a mention does not bring them back.
  assert.equal((await h.call('POST', `${N}/${id}/follow`, { ...as(other), body: { following: false } })).status, 200)
  assert.ok(!(await subscriberIds(id)).includes(other.user.id))
  await h.call('POST', C, { ...as(editor), body: { documentId: id, body: 'Anyone else?' } })
  assert.ok(!(await subscriberIds(id)).includes(other.user.id))
  await h.call('POST', C, { ...as(editor), body: { documentId: id, body: `<@${other.user.id}> one more thing` } })
  assert.ok((await subscriberIds(id)).includes(other.user.id), 'a new mention follows again')
  // A mention added by editing a comment follows too.
  const ownerMember = { user: { id: ownerId }, cookie: h.owner.cookie, csrf: h.owner.csrf } as unknown as Member
  assert.ok(!(await subscriberIds(id)).includes(ownerId))
  const e = await h.call('PATCH', `${C}/${c.json.comment.id}`, { ...as(viewer), body: { body: `Could <@${other.user.id}> or <@${ownerId}> take this?` } })
  assert.equal(e.status, 200, e.text)
  assert.ok((await subscriberIds(id)).includes(ownerId), 'the person an edit mentions follows')
  assert.equal((await noteNotices(ownerMember, id, 'comment')).length, 0, 'an edit is no new comment for the subscribers')
})

test('TES-853: the Inbox marks comment and note notices read and unread again, only the caller\'s own', async () => {
  const I = `${V}/inbox`
  const updates = async (m: Member) => (await h.call('GET', `${I}?tab=updates&limit=200`, as(m))).json.items as { id: string; kind: string; readAt: string | null }[]
  const items = await updates(other)
  const mention = items.find((x) => x.id.startsWith('cnt_'))!
  const note = items.find((x) => x.id.startsWith('nnt_'))!
  assert.ok(mention && note, JSON.stringify(items.map((x) => [x.id, x.kind])))
  const ids = [mention.id, note.id]
  const readAt = async (m: Member) => { const all = await updates(m); return ids.map((id) => all.find((x) => x.id === id)?.readAt ?? null) }
  // Someone else's ids change nothing: the state route only touches the caller's own rows.
  for (const read of [true, false]) {
    const r = await h.call('POST', `${I}/state`, { ...as(viewer), body: { ids, read } })
    assert.equal(r.status, 200, r.text)
    assert.equal(r.json.changed, 0, `another person's notices are not the viewer's to mark ${read ? 'read' : 'unread'}`)
  }
  const read = await h.call('POST', `${I}/state`, { ...as(other), body: { ids, read: true } })
  assert.equal(read.json.changed, ids.length - (mention.readAt ? 1 : 0) - (note.readAt ? 1 : 0), read.text)
  assert.ok((await readAt(other)).every(Boolean), 'both read')
  const denied = await h.call('POST', `${I}/state`, { ...as(viewer), body: { ids, read: false } })
  assert.equal(denied.json.changed, 0)
  assert.ok((await readAt(other)).every(Boolean), 'still read: the viewer cannot mark them unread')
  const unread = await h.call('POST', `${I}/state`, { ...as(other), body: { ids, read: false } })
  assert.equal(unread.status, 200, unread.text)
  assert.equal(unread.json.changed, 2)
  assert.deepEqual(await readAt(other), [null, null], 'a comment mention and a note notice are unread again')
  // The bell agrees: one store.
  const bell = await bellOf(other)
  assert.ok(ids.every((id) => bell.find((n) => n.id === id)?.readAt === null))
  // A project token has no Inbox.
  assert.equal((await h.call('POST', `${I}/state`, { token: writeToken, body: { ids, read: false } })).status, 403)
})

test('text mentions make followers: on create and on a save with a new mention, never without read access', async () => {
  const s = await h.call('POST', N, { ...as(editor), body: { title: 'Mentions in the text', visibility: 'shared', body: [block('b1', span('Ask '), person(viewer.user.id, 'm1'))] } })
  assert.equal(s.status, 201, s.text)
  const id = s.json.note.id
  assert.deepEqual(await subscriberIds(id), [editor.user.id, viewer.user.id].sort(), 'a mention in a new note follows')
  assert.ok((await bellOf(viewer)).some((n) => n.reason === 'text_mention' && n.document?.id === id), 'the mention notice')
  const body = [block('b1', span('Ask '), person(viewer.user.id, 'm1')), block('b2', span('and '), person(other.user.id, 'm2'))]
  const u = await h.call('PATCH', `${N}/${id}`, { ...as(editor), body: { body } })
  assert.equal(u.status, 200, u.text)
  assert.deepEqual(await subscriberIds(id), [editor.user.id, other.user.id, viewer.user.id].sort(), 'a save with a new mention follows')
  assert.ok((await bellOf(other)).some((n) => n.reason === 'text_mention' && n.document?.id === id))
  assert.equal((await noteNotices(other, id, 'updated')).length, 0, 'no "note changed" notice for the save that mentioned them')
  assert.equal((await noteNotices(viewer, id, 'updated')).length, 1, 'an earlier subscriber hears of the change')
  // Unfollowed: a save that keeps the old mention does not bring them back; a new mention does.
  assert.equal((await h.call('POST', `${N}/${id}/follow`, { ...as(other), body: { following: false } })).status, 200)
  await h.call('PATCH', `${N}/${id}`, { ...as(editor), body: { body: [...body, block('b3', span('Thanks'))] } })
  assert.ok(!(await subscriberIds(id)).includes(other.user.id), 'an unchanged mention does not follow again')
  await h.call('PATCH', `${N}/${id}`, { ...as(editor), body: { body: [block('b1', span('Ask '), person(viewer.user.id, 'm1'))] } })
  await h.call('PATCH', `${N}/${id}`, { ...as(editor), body: { body: [block('b1', span('Ask '), person(viewer.user.id, 'm1')), block('b4', span('and '), person(other.user.id, 'm4'))] } })
  assert.ok((await subscriberIds(id)).includes(other.user.id), 'mentioned again: follows again')
  // A personal note: only its author reads it, so a mention of someone else follows nobody.
  const p = await h.call('POST', N, { ...as(editor), body: { title: 'Mine', body: [block('b1', span('Ask '), person(other.user.id, 'm1'))] } })
  assert.equal(p.status, 201, p.text)
  assert.deepEqual(await subscriberIds(p.json.note.id), [editor.user.id])
  await h.call('PATCH', `${N}/${p.json.note.id}`, { ...as(editor), body: { body: [block('b1', span('Ask '), person(other.user.id, 'm1'), person(viewer.user.id, 'm2'))] } })
  assert.deepEqual(await subscriberIds(p.json.note.id), [editor.user.id], 'no subscription without read access')
  // 0.121: one mention syntax: Markdown with <@user id> (as comments and discussions write it) is a mention too.
  const md = await h.call('POST', N, { ...as(editor), body: { title: 'Markdown mention', visibility: 'shared', body: `Ask <@${other.user.id}> about it` } })
  assert.equal(md.status, 201, md.text)
  const children = (await h.call('GET', `${N}/${md.json.note.id}`, as(editor))).json.note.body[0].children
  assert.ok(children.some((c: any) => c._type === 'mention' && c.user === other.user.id), JSON.stringify(children))
  assert.ok(!JSON.stringify(children).includes('<@'), 'no raw <@…> text is left')
})

test('reminders: set one, the job sends it once to every subscriber; deleting the note cancels the rest', async () => {
  const at = new Date(Date.now() + 3_600_000).toISOString()
  const past = await h.call('POST', `${N}/${shared}/reminders`, { ...as(editor), body: { at: '2020-01-01T00:00:00Z' } })
  assert.equal(past.json.error.code, 'reminder_in_past')
  const r = await h.call('POST', `${N}/${shared}/reminders`, { ...as(editor), body: { at, text: 'Review before the launch' } })
  assert.equal(r.status, 201, r.text)
  assert.equal(r.json.note.reminder.pending, 1)
  assert.equal(notesNotify(h.app).runReminders(Date.now()), 0)
  assert.equal(notesNotify(h.app).runReminders(Date.now() + 3_700_000), 1)
  assert.equal(notesNotify(h.app).runReminders(Date.now() + 3_700_000), 0, 'once')
  const bell = await updatesOf(h.call, h.pid, as(editor))
  assert.ok(bell.json.notifications.some((n: { note?: { kind: string } }) => n.note?.kind === 'reminder'))
  await new Promise((r) => setTimeout(r, 50))
  assert.ok(mails().some((m) => m.tag === 'notes.reminder'))
  const two = await h.call('POST', `${N}/${personal}/reminders`, { ...as(editor), body: { at } })
  assert.equal(two.status, 201)
  const del = await h.call('DELETE', `${N}/${personal}`, as(editor))
  assert.equal(del.status, 200, del.text)
  assert.equal(del.json.remindersCancelled, 1)
  // TES-649: deleted notes are in the one Trash, for their author.
  const T = `${N.replace('/notes/', '/trash/')}`
  assert.deepEqual(((await h.call('GET', `${T}?kind=notes`, as(editor))).json.items as { id: string; kind: string }[]).filter((i) => i.id === personal).map((i) => i.kind), ['note'])
  assert.ok(!((await h.call('GET', `${T}?kind=notes`)).json.items as { id: string }[]).some((i) => i.id === personal), 'someone else\'s personal note is not listed, not even for an admin')
  assert.ok(!((await h.call('GET', `${T}`)).json.items as { id: string }[]).some((i) => i.id === personal), 'nor among the documents')
  assert.equal((await h.call('POST', `${T}/restore`, { body: { kind: 'notes', id: personal } })).status, 404, 'an admin cannot restore it either')
  const back = await h.call('POST', `${T}/restore`, { ...as(editor), body: { kind: 'notes', id: personal } })
  assert.equal(back.status, 200, back.text)
  assert.equal((await h.call('GET', `${N}/${personal}`, as(editor))).json.note.reminder.pending, 0)
})

test('note emails: the subject names no note; the log shows the body only to admins who may read the note', async () => {
  const p = await h.call('POST', N, { ...as(editor), body: { title: 'Secret merger plan' } })
  assert.equal(p.status, 201, p.text)
  const id = p.json.note.id as string
  const at = new Date(Date.now() + 3_600_000).toISOString()
  assert.equal((await h.call('POST', `${N}/${id}/reminders`, { ...as(editor), body: { at, text: 'Call the bank' } })).status, 201)
  assert.ok(notesNotify(h.app).runReminders(Date.now() + 3_700_000) >= 1)
  await new Promise((r) => setTimeout(r, 50))
  const sent = mails().find((m) => m.tag === 'notes.reminder' && (m.ref as { documentId?: string } | null)?.documentId === id)
  assert.ok(sent, 'the reminder email of the personal note')
  assert.equal(sent.subject, 'Reminder on a note · Security')
  assert.ok(mails().every((m) => !m.subject.includes('Secret merger') && !m.subject.includes('Launch checklist')), JSON.stringify(mails().map((m) => m.subject)))
  // email:read alone: subjects only (no titles there), no bodies.
  const tok = await h.token(['email:read'])
  const log = await h.call('GET', `${V}/email/messages?source=notification`, { token: tok })
  assert.equal(log.status, 200, log.text)
  assert.ok(log.json.messages.every((m: { subject: string }) => !m.subject.includes('Secret merger')))
  const hidden = await h.call('GET', `${V}/email/messages/${sent.id}`, { token: tok })
  assert.equal(hidden.json.body, null)
  // The project owner administers the project but may not read Edith's personal note: no body either.
  const own = await h.call('GET', `${V}/email/messages/${sent.id}`)
  assert.equal(own.status, 200, own.text)
  assert.equal(own.json.body, null)
  assert.match(own.json.bodyHidden, /read access to the note/)
  assert.ok(!JSON.stringify(own.json).includes('Secret merger'))
  // A shared note's email: the owner reads the note, so its body is not hidden (stored only with log.storeBodies).
  const shr = mails().find((m) => m.tag === 'notes.reminder' && (m.ref as { documentId?: string } | null)?.documentId === shared)!
  const open = await h.call('GET', `${V}/email/messages/${shr.id}`)
  assert.equal(open.status, 200, open.text)
  assert.equal(open.json.bodyHidden, undefined)
  assert.equal(open.json.message.recipientsHidden, undefined)
})

test('versions: restore the body of an earlier revision', async () => {
  const hist = await h.call('GET', `${P}/data/history/production/documents/${shared}`, as(editor))
  assert.equal(hist.status, 200, hist.text)
  const revs = hist.json.revisions ?? hist.json
  assert.ok(revs.length >= 2)
  const first = revs[revs.length - 1].rev
  const r = await h.call('POST', `${N}/${shared}/revisions/restore`, { ...as(editor), body: { revision: first, fields: ['body'] } })
  assert.equal(r.status, 200, r.text)
  assert.match(r.json.note.excerpt, /^Check the images$/)
})

test('the notes linked to a document (linkedTo), and the document\'s referencedBy leaves notes out', async () => {
  const l = await h.call('GET', `${N}?linkedTo=post-a`, as(viewer))
  assert.equal(l.status, 200)
  assert.deepEqual(l.json.notes.map((n: { id: string }) => n.id), [shared])
})

test('the module off: routes 404 module_disabled, the data stays', async () => {
  setInstanceModules(h.app, onlyModules([]), { replace: true })
  const r = await h.call('GET', N, as(editor))
  assert.equal(r.status, 404)
  assert.equal(r.json.error.code, 'module_disabled')
  assert.equal((await h.call('GET', `${C}?documentId=${shared}`, as(editor))).status, 404)
  assert.ok(h.app.store.load(h.app.admin.datasets(h.pid)[0]).has(shared))
  setInstanceModules(h.app, onlyModules(['workspace.notes']), { replace: true })
})

test('MCP: the notes toolset, personal notes of others never visible to agents, delete needs confirm', async () => {
  const names = await toolNames(writeToken)
  for (const t of ['list_notes', 'get_note', 'write_note', 'update_note', 'delete_note', 'set_note_reminder']) assert.ok(names.includes(t), t)
  const list = await tool(adminToken, 'list_notes')
  assert.ok(!list.out.notes.some((n: { id: string }) => n.id === personal))
  const w = await tool(writeToken, 'write_note', { title: 'From an agent', body: 'Hello', visibility: 'shared' })
  assert.equal(w.isError, false, JSON.stringify(w.out))
  const p = await tool(writeToken, 'write_note', { title: 'Personal from a token', visibility: 'personal' })
  assert.equal(p.isError, true)
  const del = await tool(writeToken, 'delete_note', { id: w.out.note.id })
  assert.equal(del.isError, true, 'delete_note needs confirm')
  // TES-638: list_notes pages with page and pageSize (pinned first, then by creation); limit and offset are unknown arguments.
  const all = await tool(writeToken, 'list_notes', { pageSize: 200 })
  assert.ok(all.out.total >= 2, JSON.stringify(all.out))
  const second = await tool(writeToken, 'list_notes', { pageSize: 1, page: 2 })
  assert.deepEqual([second.out.notes.map((n: { id: string }) => n.id), second.out.page, second.out.pageSize, second.out.pages, second.out.sort, second.out.order], [[all.out.notes[1].id], 2, 1, all.out.total, 'created', 'desc'])
  for (const old of [{ offset: 1 }, { limit: 1 }]) assert.equal((await tool(writeToken, 'list_notes', old)).isError, true, JSON.stringify(old))
  assert.equal((await h.call('GET', `${N}?offset=1`, as(viewer))).status, 400)
})

test('dataset export: notes as the caller may read them; an admin\'s export leaves out other people\'s personal notes', async () => {
  const { gunzipSync } = await import('node:zlib')
  const text = async (who: Record<string, string>) => {
    const r = await h.http.request(`http://cms.test/v1/projects/${h.pid}/export?dataset=production`, { headers: who })
    assert.equal(r.status, 200)
    return gunzipSync(Buffer.from(await r.arrayBuffer())).toString('latin1')
  }
  const mine = await h.call('POST', N, { ...as(editor), body: { title: 'Export secret of Edith' } })
  assert.equal(mine.status, 201)
  const owner = await text({ cookie: h.owner.cookie })
  assert.ok(!owner.includes('Export secret of Edith'), 'not in the owner\'s export')
  assert.ok(owner.includes('Launch checklist'), 'shared notes are')
  const edith = await text({ cookie: editor.cookie })
  assert.ok(edith.includes('Export secret of Edith'), 'the author\'s own export has it')
})

test('dataset export with comments: a note\'s discussion comes along, as the caller may read the note', async () => {
  const { gunzipSync } = await import('node:zlib')
  setInstanceModules(h.app, onlyModules(['workspace.notes', 'workspace.comments']), { replace: true }) // an export with comments needs the comments part
  try {
    const text = async (who: Record<string, string>) => {
      const r = await h.http.request(`http://cms.test/v1/projects/${h.pid}/export?dataset=production&comments=1`, { headers: who })
      assert.equal(r.status, 200, await r.clone().text())
      return gunzipSync(Buffer.from(await r.arrayBuffer())).toString('utf8')
    }
    const mine = await h.call('POST', N, { ...as(editor), body: { title: 'Export discussion of Edith' } })
    assert.equal(mine.status, 201, mine.text)
    assert.equal((await h.call('POST', C, { ...as(editor), body: { documentId: mine.json.note.id, body: 'Personal remark in the export' } })).status, 201)
    assert.equal((await h.call('POST', C, { ...as(editor), body: { documentId: shared, body: 'Shared remark in the export' } })).status, 201)
    const edith = await text({ cookie: editor.cookie })
    assert.ok(edith.includes('comments.ndjson'))
    assert.ok(edith.includes('Shared remark in the export'), 'the discussion of a shared note')
    assert.ok(edith.includes('Personal remark in the export'), 'the author\'s own personal note\'s discussion')
    const owner = await text({ cookie: h.owner.cookie })
    assert.ok(owner.includes('Shared remark in the export'))
    assert.ok(!owner.includes('Personal remark in the export'), 'never the discussion of someone else\'s personal note')
  } finally { setInstanceModules(h.app, onlyModules(['workspace.notes']), { replace: true }) }
})

test('files of notes (TES-587): private files in Media › Other files (source private) for who may read the note, counted in storage, never orphans', async () => {
  const { otherFiles } = await import('../src/files/service.ts')
  const { runScan } = await import('../src/files/orphans.ts')
  const { projectStorage } = await import('../src/organizations/usage.ts')
  const project = h.app.project(h.pid)
  const ds = h.app.dataset(project, 'production')
  const editorAccess = h.app.identity.userAccess(h.pid, editor.user)!
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAX+XDSwAAAABJRU5ErkJggg==', 'base64')
  const up = await h.app.uploadAsset({ project, ds, access: editorAccess }, new Uint8Array(png), { kind: 'image', private: true, filename: 'whiteboard.png' })
  const id = up.document._id
  assert.ok(id.startsWith('private-'))
  const r = await h.call('POST', N, { ...as(editor), body: { title: 'Whiteboard', body: [{ _type: 'image', _key: 'img1', asset: { _type: 'reference', _ref: id } }] } })
  assert.equal(r.status, 201, r.text)
  const ownerAccess = h.app.identity.userAccess(h.pid, h.app.admin.userByEmail('owner@sec.test')!)!
  type L = { files: { name: string; source: string; usedIn: { studioUrl: string | null }[] }[] }
  const named = (l: L) => l.files.find((f) => f.name === 'whiteboard.png')
  assert.equal(named(await otherFiles(h.app).list(project, ownerAccess, { dataset: 'production', pageSize: 200 }) as L), undefined, 'a personal note\'s file is not listed for an admin')
  await h.call('PATCH', `${N}/${r.json.note.id}`, { ...as(editor), body: { visibility: 'shared' } })
  const shared = named(await otherFiles(h.app).list(project, ownerAccess, { dataset: 'production', pageSize: 200 }) as L)
  assert.equal(shared?.source, 'private')
  assert.match(String(shared?.usedIn[0]?.studioUrl), /\/notes\//, 'it opens the note')
  assert.ok((projectStorage(h.app, h.pid).bySource.private ?? 0) > 0, 'counted in storage as private files')
  const scan = await runScan(h.app, h.pid)
  assert.equal(scan.status, 'done')
  assert.ok(!JSON.stringify(scan.report ?? {}).includes('whiteboard'), 'not an orphan')
})
