// TES-633, TES-623, TES-649 (0.101): Comments, Discussions and Notes without settings of their own, one comments
// surface and one Trash. The fixed defaults (attachments 25 MB and 10 files, reactions always on, anyone with
// discussions:write starts a discussion, a new note is personal, a reminder for a day alone at 09:00 in the project's
// time zone, email delivery as each person chose), the settings routes and tools gone, comments on every type except
// forms unless `options.comments: false`, the team's deleted things in the Trash routes with their denials, one follow
// argument, and the migrations that drop the stored settings and the object form of `options.comments`.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { onlyModules, setInstanceModules } from '../src/modules.ts'
import { deliveryOf } from '../src/email/notifications.ts'
import { ATTACHMENT_LIMITS } from '../src/workspace/attachments.ts'
import { reminderInstant } from '../src/notes/service.ts'
import { migrationSql } from './engines.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const PG = process.env.SEPARE_TEST_DB === 'postgres'
const P = `/p/${h.pid}/v1`
const V = `/v1/projects/${h.pid}`
const C = `${P}/comments/production`
const N = `${P}/notes/production`
const T = `${P}/trash/production`

type Member = Awaited<ReturnType<typeof h.member>>
const as = (m: Member) => ({ cookie: m.cookie, csrf: m.csrf })
const rpc = async (token: string, method: string, params?: unknown) =>
  (await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) } })).json.result
const tool = async (token: string, name: string, args: unknown = {}) => {
  const r = await rpc(token, 'tools/call', { name, arguments: args })
  return { isError: !!r.isError, out: r.structuredContent ?? JSON.parse(r.content[0].text) }
}

let editor: Member, viewer: Member
let readToken = '', writeToken = ''

test('setup: the three modules, a schema without the comments option, members and tokens', async () => {
  setInstanceModules(h.app, onlyModules(['workspace.comments', 'workspace.discussions', 'workspace.notes']), { replace: true })
  const s = await h.call('PUT', `${V}/schema`, { body: { schema: { types: [
    { name: 'page', type: 'document', title: 'Page', fields: [{ name: 'title', type: 'string' }] },
    { name: 'lookup', type: 'document', title: 'Lookup', options: { comments: false }, fields: [{ name: 'title', type: 'string' }] },
    { name: 'contact', type: 'document', title: 'Contact', visibility: 'private', form: { enabled: true }, fields: [{ name: 'email', type: 'string' }] },
  ] } } })
  assert.equal(s.status, 200, s.text)
  editor = await h.member('edith@defaults.test', 'editor')
  viewer = await h.member('vera@defaults.test', 'viewer')
  readToken = await h.token(['content:read'])
  writeToken = await h.token(['content:read', 'content:write', 'discussions:read', 'discussions:write'])
  const m = await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [
    { create: { _id: 'drafts.p1', _type: 'page', title: 'Onboarding' } }, { create: { _id: 'drafts.l1', _type: 'lookup', title: 'Colours' } },
  ] } })
  assert.equal(m.status, 200, m.text)
})

test('TES-633: the settings pages\' routes and tools are gone', async () => {
  for (const [method, path] of [['GET', '/v1/instance/collaboration'], ['PATCH', '/v1/instance/collaboration'], ['GET', `${V}/collaboration`], ['PATCH', `${V}/collaboration`], ['PUT', `${V}/schema/types/page/comments`]] as const) {
    assert.equal((await h.call(method, path, { body: method === 'GET' ? undefined : {} })).status, 404, `${method} ${path}`)
  }
  const admin = await h.token(['admin'])
  const names = ((await rpc(admin, 'tools/list')).tools as { name: string }[]).map((t) => t.name)
  for (const n of ['set_type_comments', 'restore_comment', 'purge_comment', 'subscribe_note']) assert.ok(!names.includes(n), n)
  for (const n of ['set_note_reminder', 'list_deleted_documents', 'restore_deleted_document']) assert.ok(names.includes(n), n)
  const about = await tool(admin, 'get_settings', { section: 'collaboration' })
  assert.equal(about.isError, true, 'no collaboration section')
})

test('TES-633: the fixed defaults: 25 MB and 10 files, reactions on, discussions for every writer, personal notes, 09:00', async () => {
  assert.deepEqual([ATTACHMENT_LIMITS.bytes, ATTACHMENT_LIMITS.perComment], [25 * 1024 * 1024, 10])
  const big = await h.call('POST', `${C}/attachments?documentId=p1&filename=big.txt`, { ...as(editor), raw: new Uint8Array(ATTACHMENT_LIMITS.bytes + 1).fill(65) as never, headers: { 'content-type': 'application/octet-stream' } })
  assert.deepEqual([big.status, big.json.error.code, big.json.error.details.maxBytes], [413, 'comment_attachment_too_large', ATTACHMENT_LIMITS.bytes])
  const c = await h.call('POST', C, { ...as(editor), body: { documentId: 'p1', body: 'React to me' } })
  assert.equal(c.status, 201, c.text)
  assert.equal(c.json.comment.can.react, true)
  assert.equal((await h.call('POST', `${C}/${c.json.comment.id}/reactions`, { ...as(viewer), body: { emoji: '👍' } })).status, 200, 'reactions are always on')
  const d = await h.call('POST', `${V}/discussions`, { token: writeToken, body: { title: 'From a token', body: 'Hello' } })
  assert.equal(d.status, 201, 'anyone with discussions:write starts one')
  assert.equal((await h.call('POST', `${V}/discussions`, as(viewer))).json.error?.code, 'discussions_forbidden', 'a viewer does not')
  assert.equal((await h.call('GET', `${V}/discussions`, as(editor))).json.can.start, true)
  const n = await h.call('POST', N, { ...as(editor), body: { title: 'Mine' } })
  assert.deepEqual([n.status, n.json.note.visibility], [201, 'personal'], 'a new note is personal')
  assert.equal((await h.call('PATCH', V, { body: { settings: { timeZone: 'Europe/Bratislava' } } })).status, 200)
  const project = h.app.project(h.pid)
  assert.equal(new Date(reminderInstant(project, '2031-01-15')).toISOString(), '2031-01-15T08:00:00.000Z', 'a day alone: 09:00 in the project\'s time zone')
  assert.equal(deliveryOf(h.app, viewer.user.id, 'comments.mention'), 'now', 'at once unless the person chose the digest')
})

test('TES-623: comments on every document type except forms; options.comments: false opts out', async () => {
  assert.equal((await h.call('POST', C, { ...as(editor), body: { documentId: 'p1', body: 'On by default' } })).status, 201)
  const off = await h.call('POST', C, { ...as(editor), body: { documentId: 'l1', body: 'x' } })
  assert.deepEqual([off.status, off.json.error.code], [422, 'comments_not_enabled'])
  const bad = await h.call('PUT', `${V}/schema/types/page`, { body: { name: 'page', type: 'document', options: { comments: { discussion: true } }, fields: [{ name: 'title', type: 'string' }] } })
  assert.equal(bad.json.error?.code, 'invalid_schema', 'the object form is gone')
  assert.match(bad.text, /comments must be true or false/)
})

test('TES-649: the team\'s Trash: kinds, who sees what, and the denials', async () => {
  const c = await h.call('POST', C, { ...as(editor), body: { documentId: 'p1', body: 'Trash me' } })
  assert.equal((await h.call('DELETE', `${C}/${c.json.comment.id}`, as(editor))).status, 200)
  const n = await h.call('POST', N, { ...as(editor), body: { title: 'Gone soon', visibility: 'shared' } })
  assert.equal((await h.call('DELETE', `${N}/${n.json.note.id}`, as(editor))).status, 200)
  const d = await h.call('POST', `${V}/discussions`, { ...as(editor), body: { title: 'Old thread', body: 'Bye' } })
  assert.equal((await h.call('DELETE', `${V}/discussions/${d.json.discussion.id}`, as(editor))).status, 200)
  const ids = async (kind: string, who: object = {}) => ((await h.call('GET', `${T}?kind=${kind}`, who)).json.items as { id: string }[]).map((i) => i.id)
  assert.deepEqual(await ids('comments', as(editor)), [c.json.comment.id])
  assert.deepEqual(await ids('notes', as(editor)), [n.json.note.id])
  assert.deepEqual(await ids('discussions', as(editor)), [d.json.discussion.id])
  assert.deepEqual(await ids('notes'), [n.json.note.id], 'an admin sees the shared note')
  assert.deepEqual([await ids('comments', as(viewer)), await ids('notes', as(viewer))], [[], []], 'not someone else\'s')
  // Denials: anonymous, a website's read token, an unknown kind, a module that is off.
  assert.equal((await h.call('GET', `${T}?kind=comments`, { anonymous: true })).status, 401)
  assert.equal((await h.call('GET', `${T}?kind=notes`, { token: readToken })).json.error.code, 'notes_forbidden')
  assert.equal((await h.call('POST', `${T}/restore`, { token: readToken, body: { kind: 'comments', id: c.json.comment.id } })).json.error.code, 'comments_forbidden')
  assert.equal((await h.call('GET', `${T}?kind=forms`)).status, 400)
  assert.equal((await h.call('POST', `${T}/restore`, { ...as(viewer), body: { kind: 'notes', id: n.json.note.id } })).status, 403, 'a viewer restores no note')
  setInstanceModules(h.app, onlyModules(['workspace.comments', 'workspace.notes']), { replace: true })
  const gated = await h.call('GET', `${T}?kind=discussions`)
  assert.deepEqual([gated.status, gated.json.error.code], [404, 'module_disabled'])
  setInstanceModules(h.app, onlyModules(['workspace.comments', 'workspace.discussions', 'workspace.notes']), { replace: true })
  // The bulk form answers one result per id.
  const bulk = await h.call('POST', `${T}/restore`, { ...as(editor), body: { kind: 'comments', ids: [c.json.comment.id, 'cmt_nope'] } })
  assert.deepEqual(bulk.json.results.map((r: { ok: boolean }) => r.ok), [true, false])
  // MCP: the same tools as documents, with kind (an admin token: the shared note is restorable by a project admin).
  const admin = await h.token(['admin'])
  const listed = await tool(admin, 'list_deleted_documents', { kind: 'notes' })
  assert.deepEqual(listed.out.items.map((i: { id: string }) => i.id), [n.json.note.id])
  const back = await tool(admin, 'restore_deleted_document', { kind: 'notes', id: n.json.note.id })
  assert.equal(back.isError, false, JSON.stringify(back.out))
  assert.equal((await h.call('GET', `${N}/${n.json.note.id}`, as(editor))).status, 200)
})

let other: Member
test('TES-660: delete forever for notes: the author, a project admin for a shared note, never someone else\'s personal note', async () => {
  other = await h.member('edna@defaults.test', 'editor')
  const mk = async (title: string, visibility: string) => {
    const n = await h.call('POST', N, { ...as(editor), body: { title, visibility } })
    assert.equal(n.status, 201, n.text)
    assert.equal((await h.call('DELETE', `${N}/${n.json.note.id}`, as(editor))).status, 200)
    return n.json.note.id as string
  }
  const mine = await mk('Private thoughts', 'personal')
  const shared = await mk('Team checklist', 'shared')
  const purge = (id: string, who: object = {}, extra: object = {}) => h.call('POST', `${T}/purge`, { ...who, body: { kind: 'notes', id, ...extra } })
  const listed = (await h.call('GET', `${T}?kind=notes`, as(editor))).json.items as { id: string; can: { purge: boolean } }[]
  assert.ok(listed.filter((i) => [mine, shared].includes(i.id)).every((i) => i.can.purge), 'what the author may restore, they may delete forever')
  // Denials: anonymous, a website's read token, a viewer, another editor, and the admin for someone else's personal note.
  assert.equal((await purge(shared, { anonymous: true })).status, 401)
  assert.equal((await purge(shared, { token: readToken })).json.error.code, 'studio_only', 'a token never deletes from the Trash for good (TES-856)')
  assert.equal((await purge(shared, as(viewer))).status, 403, 'a viewer deletes no note')
  const notYours = await purge(shared, as(other))
  assert.deepEqual([notYours.status, notYours.json.error.code], [403, 'note_not_yours'], 'another editor does not delete a shared note for good')
  assert.deepEqual([(await purge(mine, as(other))).status, (await purge(mine)).status], [404, 404], 'someone else\'s personal note does not exist for them, not even for an admin')
  assert.ok(h.app.store.trashItem(h.app.dataset(h.app.project(h.pid), 'production'), mine), 'still in the Trash')
  // A dry run deletes nothing; the admin deletes the shared note, the author their own one.
  const dry = await purge(shared, {}, { dryRun: true })
  assert.deepEqual([dry.status, dry.json.dryRun, dry.json.kind], [200, true, 'note'], dry.text)
  assert.ok((await h.call('GET', `${T}?kind=notes`)).json.items.some((i: { id: string }) => i.id === shared))
  const done = await purge(shared)
  assert.deepEqual([done.status, done.json.ok, done.json.purged], [200, true, shared], done.text)
  assert.equal((await h.call('POST', `${T}/restore`, { ...as(editor), body: { kind: 'notes', id: shared } })).status, 404, 'gone for good')
  assert.equal((await purge(mine, as(editor))).status, 200)
  assert.deepEqual((await h.call('GET', `${T}?kind=notes`, as(editor))).json.items.filter((i: { id: string }) => [mine, shared].includes(i.id)), [])
  const events = (await h.call('GET', `${V}/activity?action=note.purged`)).json.events as { target: { id: string } }[]
  assert.deepEqual(events.map((e) => e.target.id), [shared], 'a shared note leaves a trace, a personal one does not')
  // MCP (TES-856): deleting for good is Studio only. The person's agent has no purge_deleted_document tool, and call_api
  // is refused with the Studio address; the author deletes it in the Studio.
  const third = await mk('Agent cleanup', 'shared')
  const pat = await h.call('POST', '/v1/auth/agent-tokens', { ...as(editor), body: { label: 'Edith agent' } })
  assert.equal(pat.status, 201, pat.text)
  const gone = (await h.call('POST', '/mcp?toolsets=all', { token: pat.json.secret, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'purge_deleted_document', arguments: { kind: 'notes', id: third, confirm: true } } } })).json
  assert.equal(gone.error?.data?.code, 'unknown_tool', JSON.stringify(gone))
  const viaApi = await tool(pat.json.secret, 'call_api', { project: h.pid, method: 'POST', path: `${T}/purge`, body: { kind: 'notes', id: third }, confirm: true })
  assert.equal(viaApi.isError, true)
  assert.equal(viaApi.out.error.code, 'studio_only', JSON.stringify(viaApi.out))
  assert.match(viaApi.out.error.details.url, /\/trash$/)
  assert.equal((await purge(third, as(editor))).status, 200)
  assert.equal(h.app.store.trashItem(h.app.dataset(h.app.project(h.pid), 'production'), third), null)
})

test('TES-660: delete forever for discussions and replies: the author or a project admin', async () => {
  const D = `${V}/discussions`
  const start = async (title: string) => (await h.call('POST', D, { ...as(editor), body: { title, body: 'First post' } })).json.discussion.id as string
  const purge = (id: string, who: object = {}, extra: object = {}) => h.call('POST', `${T}/purge`, { ...who, body: { kind: 'discussions', id, ...extra } })
  const d1 = await start('Launch plan')
  const reply = await h.call('POST', `${D}/${d1}/replies`, { ...as(other), body: { body: 'My reply' } })
  assert.equal(reply.status, 201, reply.text)
  const postId = reply.json.post.id as string
  // A live discussion and a live reply are not in the Trash.
  assert.equal((await purge(d1, as(editor))).json.error.code, 'discussion_not_trashed')
  assert.equal((await purge(postId, as(other))).json.error.code, 'comment_not_trashed')
  assert.equal((await h.call('DELETE', `${D}/posts/${postId}`, as(other))).status, 200)
  const notYours = await purge(postId, as(editor))
  assert.deepEqual([notYours.status, notYours.json.error.code], [403, 'comment_not_yours'], 'the discussion\'s author does not delete another person\'s reply for good')
  assert.equal((await purge(postId, as(viewer))).status, 403, 'a viewer deletes nothing')
  assert.equal((await purge(postId, as(other))).status, 200, 'its author does')
  assert.equal((await h.call('POST', `${T}/restore`, { ...as(other), body: { kind: 'discussions', id: postId } })).status, 404, 'gone for good')
  // The discussion: not another editor, not a website token; an admin after a dry run that counts its posts.
  assert.equal((await h.call('DELETE', `${D}/${d1}`, as(editor))).status, 200)
  assert.equal((await purge(d1, as(other))).status, 404, 'another editor does not see it in the Trash')
  assert.equal((await purge(d1, { token: readToken })).status, 403) // studio_only: a token never deletes from the Trash for good
  const dry = await purge(d1, {}, { dryRun: true })
  assert.deepEqual([dry.status, dry.json.dryRun, dry.json.posts, dry.json.kind], [200, true, 1, 'discussion'], dry.text)
  assert.equal((await purge(d1)).status, 200)
  assert.equal((await h.call('POST', `${T}/restore`, { ...as(editor), body: { kind: 'discussions', id: d1 } })).status, 404)
  assert.equal((await h.call('GET', `${D}/${d1}`)).status, 404)
  // Its author deletes their own discussion for good, also in bulk (one result per id).
  const d2 = await start('Old idea')
  assert.equal((await h.call('DELETE', `${D}/${d2}`, as(editor))).status, 200)
  const bulk = await h.call('POST', `${T}/purge`, { ...as(editor), body: { kind: 'discussions', ids: [d2, 'dsc_nope'] } })
  assert.deepEqual(bulk.json.results.map((r: { ok: boolean }) => r.ok), [true, false], bulk.text)
  const events = ((await h.call('GET', `${V}/activity?action=discussion.purged`)).json.events as { target: { id: string } }[]).map((e) => e.target.id)
  assert.deepEqual(events.sort(), [d1, d2].sort())
  assert.equal(((await h.call('GET', `${V}/activity?action=discussion.post_purged`)).json.events as unknown[]).length, 1)
})

test('TES-649: one follow argument: following true or false, for notes as for discussions', async () => {
  const n = await h.call('POST', N, { ...as(editor), body: { title: 'Followed', visibility: 'shared' } })
  const id = n.json.note.id
  const on = await h.call('POST', `${N}/${id}/follow`, { ...as(viewer), body: {} })
  assert.deepEqual([on.status, on.json.note.subscribed], [200, true])
  const off = await h.call('POST', `${N}/${id}/follow`, { ...as(viewer), body: { following: false } })
  assert.equal(off.json.note.subscribed, false)
  assert.equal((await h.call('POST', `${N}/${id}/follow`, { ...as(viewer), body: { following: 'yes' } })).status, 400)
  assert.equal((await h.call('POST', `${N}/${id}/follow`, { ...as(viewer), body: { userIds: [editor.user.id], following: false } })).status, 403, 'removing someone else needs edit access')
  for (const old of [['POST', `${N}/${id}/subscribers`], ['DELETE', `${N}/${id}/subscribers`], ['POST', `${N}/${id}/restore`], ['POST', `${C}/cmt_x/restore`], ['POST', `${C}/cmt_x/purge`], ['POST', `${V}/discussions/dsc_x/restore`]] as const) {
    assert.equal((await h.call(old[0], old[1], { ...as(editor), body: {} })).status, 404, `${old[0]} ${old[1]} is gone`)
  }
})

test('migrations 018 and 019: the stored settings go, and every object form of options.comments becomes true', () => {
  const db = h.app.admin.db
  const sql = (name: string) => migrationSql(PG ? 'postgres' : 'sqlite', name) // in the squash record since 0.140
  db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run('instance.collaboration', JSON.stringify({ reactions: false }))
  const before = JSON.parse((db.prepare('SELECT settings FROM projects WHERE id = ?').get(h.pid) as { settings: string }).settings)
  db.prepare('UPDATE projects SET settings = ? WHERE id = ?').run(JSON.stringify({ ...before, collaboration: { notes: { personal: false } } }), h.pid)
  const def = { types: [
    { name: 'a', type: 'document', options: { comments: { discussion: true } }, fields: [] },
    { name: 'b', type: 'document', options: { comments: { tab: false } }, fields: [] },
    { name: 'c', type: 'document', options: { comments: { discussion: true, tab: false } }, fields: [] },
    { name: 'd', type: 'document', options: { comments: false, schedule: false }, fields: [] },
  ] }
  db.prepare('INSERT INTO schema_versions (project_id, version, definition, changes, author, created_at) VALUES (?,?,?,?,?,?)').run(h.pid, 9999, JSON.stringify(def), '[]', 'test', new Date().toISOString())
  db.exec(sql('018_collaboration_settings.sql'))
  db.exec(sql('019_comments_option.sql'))
  assert.equal(db.prepare('SELECT value FROM meta WHERE key = ?').get('instance.collaboration'), undefined)
  const after = JSON.parse((db.prepare('SELECT settings FROM projects WHERE id = ?').get(h.pid) as { settings: string }).settings)
  assert.equal(after.collaboration, undefined)
  assert.equal(after.timeZone, before.timeZone, 'the other settings stay')
  const out = JSON.parse((db.prepare('SELECT definition FROM schema_versions WHERE project_id = ? AND version = ?').get(h.pid, 9999) as { definition: string }).definition)
  assert.deepEqual(out.types.map((t: { options: unknown }) => t.options), [{ comments: true }, { comments: true }, { comments: true }, { comments: false, schedule: false }])
  db.prepare('DELETE FROM schema_versions WHERE project_id = ? AND version = ?').run(h.pid, 9999)
})
