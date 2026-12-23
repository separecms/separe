// TES-891: notes and pages side by side. The list with the pages a person works with (`withPages`), and the copy of a
// note into a page. Covered: who may copy (the author alone; another member, admins, a viewer, a token and "see as" are
// refused, and a personal note does not exist for any of them), the target's own rules (type scopes, a locked type, a
// private type, a type that is not a page), the warnings (a personal note, what does not fit, private files), and that
// nothing about a personal note reaches anyone else.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { securityHarness } from './security-helpers.ts'
import { onlyModules, setInstanceModules } from '../src/modules.ts'
import { PAGE_BODY_MEMBERS } from '../src/schema/builder.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const V = `/v1/projects/${h.pid}`
const N = `${P}/notes/production`
type Member = Awaited<ReturnType<typeof h.member>>
type Who = Record<string, string>
const as = (m: Member) => ({ cookie: m.cookie, csrf: m.csrf })
const owner = () => ({ cookie: h.owner.cookie, csrf: h.owner.csrf })
const project = () => h.app.project(h.pid)
const ds = () => h.app.dataset(project(), 'production')
const copy = (who: Who, id: string, body: Record<string, unknown>) => h.call('POST', `${N}/${id}/copy`, { ...who, body })
const list = async (who: Who, q = '') => (await h.call('GET', `${N}?withPages=true${q}`, who)).json
const note = async (m: Member, body: Record<string, unknown>) => {
  const r = await h.call('POST', N, { ...as(m), body })
  assert.equal(r.status, 201, r.text)
  return r.json.note.id as string
}
const text = (t: string, more: Record<string, unknown> = {}, key = 'b1') => ({ _type: 'block', _key: key, style: 'normal', markDefs: [], children: [{ _type: 'span', _key: 's', text: t, marks: [] }], ...more })
const rpc = async (token: string, name: string, args: unknown = {}) => {
  const r = (await h.call('POST', '/mcp?toolsets=core,collaboration', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })).json.result
  return { isError: !!r.isError, out: r.structuredContent ?? JSON.parse(r.content[0].text) }
}
const stored = (id: string) => h.app.store.load(ds()).get(id)

let editor: Member, other: Member, viewer: Member, padmin: Member, scoped: Member
const title = { name: 'title', type: 'string' }

test('setup', async () => {
  setInstanceModules(h.app, onlyModules(['workspace.notes']), { replace: true })
  const d = await h.call('POST', `${V}/schema/deploy`, { body: { schema: { types: [
    { name: 'post', type: 'document', fields: [title, { name: 'body', type: 'array', of: [{ type: 'block' }] }] },
    // A private knowledge base that takes everything a note holds.
    { name: 'handbook', title: 'Handbook page', type: 'document', visibility: 'private', tree: {}, editor: { mode: 'document', icon: true, cover: true, mentions: true }, fields: [title, { name: 'body', type: 'array', of: PAGE_BODY_MEMBERS }] },
    // A public page tree with a narrow body, a slug and no icon or cover.
    { name: 'page', title: 'Page', type: 'document', tree: {}, fields: [title, { name: 'slug', type: 'slug', options: { source: 'title' } }, { name: 'text', type: 'array', localized: true, of: [{ type: 'block', options: { styles: ['normal', 'h2'], lists: ['bullet'] } }, { type: 'image' }] }] },
    { name: 'frozen', type: 'document', tree: {}, options: { locked: true }, fields: [title, { name: 'body', type: 'array', of: [{ type: 'block' }] }] },
    { name: 'plain', type: 'document', tree: {}, fields: [title] },
  ] } } })
  assert.equal(d.status, 200, d.text)
  editor = await h.member('edith@copy.notes', 'editor')
  other = await h.member('otto@copy.notes', 'editor')
  viewer = await h.member('vic@copy.notes', 'viewer')
  padmin = await h.member('pam@copy.notes', 'admin')
  const role = await h.call('POST', `${V}/roles`, { body: { name: 'Posts only', permissions: ['content:read', 'content:write'], types: { write: ['post'] } } })
  assert.equal(role.status, 201, role.text)
  scoped = await h.member('sam@copy.notes', role.json.role?.id ?? role.json.id)
})

test('a shared note becomes a draft page; the note stays as it is', async () => {
  const id = await note(editor, { title: 'How we ship', visibility: 'shared', icon: '🚢', body: [text('Ship on Tuesday.'), { _type: 'callout', _key: 'c1', tone: 'info', text: 'Not on Friday' }] })
  const before = JSON.stringify(stored(id))
  const dry = await copy(as(editor), id, { type: 'handbook', dryRun: true })
  assert.equal(dry.status, 200, dry.text)
  assert.deepEqual([dry.json.needs, dry.json.page.readers, dry.json.page.leftOut, dry.json.page.typeTitle], [[], 'project', [], 'Handbook page'])
  assert.equal(h.app.content.view(ds(), 'raw').byType('handbook').length, 0, 'a dry run writes nothing')
  const r = await copy(as(editor), id, { type: 'handbook' })
  assert.equal(r.status, 201, r.text)
  const page = stored(`drafts.${r.json.page.id}`)!
  assert.equal(stored(r.json.page.id), undefined, 'a draft')
  assert.deepEqual([page._type, page.title, page.icon, (page.body as unknown[]).length], ['handbook', 'How we ship', '🚢', 2])
  assert.equal(JSON.stringify(stored(id)), before)
  // Under a page, after its last child.
  const child = await copy(as(editor), id, { type: 'handbook', parent: r.json.page.id })
  assert.equal(child.status, 201, child.text)
  assert.equal((stored(`drafts.${child.json.page.id}`)!.parent as { _ref: string })._ref, r.json.page.id)
  assert.equal(child.json.page.parent.title, 'How we ship')
})

test('only the author copies, and a personal note does not exist for anyone else', async () => {
  const shared = await note(editor, { title: 'Shared words', visibility: 'shared', body: [text('Everyone reads this.')] })
  const personal = await note(editor, { title: 'SECRET-PLAN', body: [text('SECRET-BODY')] })
  const token = await h.token(['content:read', 'content:write'])
  const reader = await h.token(['content:read'])
  const count = () => h.app.content.view(ds(), 'raw').byType('handbook').length
  const n = count()
  for (const dryRun of [true, false]) {
    for (const [who, name] of [[as(other), 'a member'], [as(padmin), 'a project admin'], [owner(), 'the instance admin']] as const) {
      const s = await copy(who, shared, { type: 'handbook', dryRun })
      assert.deepEqual([s.status, s.json.error.code], [403, 'note_not_yours'], name)
      const p = await copy(who, personal, { type: 'handbook', personal: true, dryRun })
      assert.deepEqual([p.status, p.json.error.code], [404, 'note_not_found'], name)
      assert.ok(!p.text.includes('SECRET'))
    }
    assert.equal((await copy(as(viewer), shared, { type: 'handbook', dryRun })).status, 403, 'a viewer')
    assert.equal((await copy(as(viewer), personal, { type: 'handbook', personal: true, dryRun })).status, 403, 'a viewer, before any note is looked at')
    const t = await h.call('POST', `${N}/${shared}/copy`, { token, body: { type: 'handbook', dryRun } })
    assert.deepEqual([t.status, t.json.error.code], [403, 'note_not_yours'], 'a token without a person')
    assert.equal((await h.call('POST', `${N}/${personal}/copy`, { token, body: { type: 'handbook', dryRun } })).status, 404)
    assert.equal((await h.call('POST', `${N}/${shared}/copy`, { token: reader, body: { type: 'handbook', dryRun } })).status, 403, 'a website token')
    assert.equal((await h.call('POST', `${N}/${shared}/copy`, { anonymous: true, body: { type: 'handbook', dryRun } })).status, 401)
  }
  // "See as another user" writes nothing, and the seen person's personal note does not exist for the admin.
  const access = h.app.identity.userAccess(h.pid, editor.user)!
  const seeAs = { ...access, principal: { ...access.principal, seeAs: { by: 'usr_admin' } } } as never
  const { notes } = await import('../src/notes/service.ts')
  assert.throws(() => notes(h.app).copy({ project: project(), ds: ds(), access: seeAs }, personal, { type: 'handbook', personal: true }), { code: 'notes_see_as' })
  const seen = notes(h.app).list({ project: project(), ds: ds(), access: seeAs }, { withPages: true })
  assert.deepEqual(seen.workedOn, [])
  assert.ok(!JSON.stringify(seen).includes('SECRET'))
  assert.equal(count(), n)
})

test('a personal note is copied only when its author says so, and leaves no trace of itself', async () => {
  const id = await note(editor, { title: 'My draft', body: [text('Only mine so far.')] })
  const dry = await copy(as(editor), id, { type: 'handbook', dryRun: true })
  assert.deepEqual([dry.status, dry.json.needs], [200, ['personal']])
  const no = await copy(as(editor), id, { type: 'handbook' })
  assert.deepEqual([no.status, no.json.error.code], [409, 'note_copy_personal'])
  assert.match(no.json.error.message, /everyone in the project/)
  const yes = await copy(as(editor), id, { type: 'handbook', personal: true })
  assert.equal(yes.status, 201, yes.text)
  assert.equal((await h.call('GET', `${N}/${id}`, as(editor))).json.note.visibility, 'personal')
  // The page, its history and the activity never name the note.
  const base = yes.json.page.id
  const traces = [stored(`drafts.${base}`), (await h.call('GET', `${P}/data/history/production/documents/${base}`, as(padmin))).json, (await h.call('GET', `${V}/activity?limit=100`, as(padmin))).json]
  for (const t of traces) assert.ok(!JSON.stringify(t).includes(id))
  assert.equal((await h.call('GET', `${N}/${id}`, as(padmin))).status, 404)
})

test('the target: a page type the caller may write, not locked', async () => {
  const id = await note(editor, { title: 'T', visibility: 'shared', body: [text('x')] })
  for (const type of ['post', 'nope', 'separe.note', 'plain']) {
    const r = await copy(as(editor), id, { type, dryRun: true })
    assert.deepEqual([r.status, r.json.error.code], [422, 'note_copy_target'], type)
    assert.ok(r.json.error.hint)
  }
  for (const dryRun of [true, false]) {
    const locked = await copy(as(editor), id, { type: 'frozen', dryRun })
    assert.deepEqual([locked.status, locked.json.error.code], [409, 'document_type_locked'])
    const mine = await note(scoped, { title: 'Mine', visibility: 'shared' })
    const s = await copy(as(scoped), mine, { type: 'page', dryRun })
    assert.equal(s.status, 403, s.text)
  }
  assert.equal((await copy(as(editor), id, { type: 'handbook', parent: 'missing' })).json.error.code, 'note_copy_target')
  assert.equal((await copy(as(editor), id, {})).status, 400)
})

test('what the page type does not take is named, and left out only when asked', async () => {
  const id = await note(editor, { title: 'Mixed', visibility: 'shared', icon: '📌', properties: [{ name: 'Status', kind: 'text', value: 'New' }], body: [
    text('Heading', { style: 'h3' }, 'k1'), text('To do', { listItem: 'todo', level: 1, checked: true }, 'k2'), text('Stays', {}, 'k3'),
    { ...text('', {}, 'k4'), children: [{ _type: 'span', _key: 'a', text: 'Ask ', marks: [] }, { _type: 'mention', _key: 'm', user: other.user.id }] },
    { _type: 'equation', _key: 'k5', latex: 'x^2' }, { _type: 'divider', _key: 'k6' }, { _type: 'divider', _key: 'k7' },
  ] })
  const dry = await copy(as(editor), id, { type: 'page', dryRun: true })
  assert.equal(dry.status, 200, dry.text)
  assert.deepEqual([dry.json.needs, dry.json.page.readers], [['leaveOut'], 'website'])
  const out = Object.fromEntries(dry.json.page.leftOut.map((x: { what: string; count: number; how: string }) => [x.what, `${x.count} ${x.how}`]))
  assert.deepEqual(out, { text: '3 plain_text', equation: '1 left_out', divider: '2 left_out', icon: '1 left_out', property: '1 left_out' })
  const no = await copy(as(editor), id, { type: 'page' })
  assert.deepEqual([no.status, no.json.error.code], [409, 'note_copy_does_not_fit'])
  assert.match(no.json.error.message, /equation/)
  const yes = await copy(as(editor), id, { type: 'page', leaveOut: true })
  assert.equal(yes.status, 201, yes.text)
  const doc = stored(`drafts.${yes.json.page.id}`)!
  const blocks = (doc.text as Record<string, { children: { text: string }[]; style: string }[]>)[project().settings.i18n.defaultLanguage]
  assert.deepEqual(blocks.map((b) => b.children.map((c) => c.text).join('')), ['Heading', 'To do', 'Stays', 'Ask @Member'])
  assert.equal((doc.slug as { current: string }).current, 'mixed')
  // More blocks that do not fit than one validation reports.
  const many = await note(editor, { title: 'Many', visibility: 'shared', body: Array.from({ length: 250 }, (_, i) => ({ _type: 'divider', _key: `d${i}` })) })
  assert.deepEqual((await copy(as(editor), many, { type: 'page', dryRun: true })).json.page.leftOut, [{ what: 'divider', count: 250, how: 'left_out' }])
})

test('a private picture goes to a private page only', async () => {
  const access = h.app.identity.userAccess(h.pid, editor.user)!
  const bytes = await sharp({ create: { width: 5, height: 4, channels: 3, background: { r: 9, g: 90, b: 40 } } }).png().toBuffer()
  const aid = (await h.app.uploadAsset({ project: project(), ds: ds(), access }, new Uint8Array(bytes), { kind: 'image', private: true, filename: 'whiteboard.png' })).document._id
  const id = await note(editor, { title: 'Board', visibility: 'shared', body: [text('See'), { _type: 'image', _key: 'i1', asset: { _type: 'reference', _ref: aid } }] })
  const pub = await copy(as(editor), id, { type: 'page', leaveOut: true })
  assert.equal(pub.status, 201, pub.text)
  assert.deepEqual(pub.json.page.leftOut, [{ what: 'private image', count: 1, how: 'left_out' }])
  assert.ok(!JSON.stringify(stored(`drafts.${pub.json.page.id}`)).includes(aid))
  const priv = await copy(as(editor), id, { type: 'handbook' })
  assert.equal(priv.status, 201, priv.text)
  assert.ok(JSON.stringify(stored(`drafts.${priv.json.page.id}`)).includes(aid))
})

test('the list: the pages a person works with, each with who reads it, checked against what they may read', async () => {
  const mine = await list(as(editor))
  assert.ok(mine.workedOn.length >= 3)
  assert.deepEqual([...new Set(mine.workedOn.map((p: { type: string }) => p.type))].sort(), ['handbook', 'page'])
  assert.ok(mine.workedOn.every((p: { readers: string; status: string }) => p.readers === 'project' && p.status === 'draft'))
  assert.equal((await h.call('GET', N, as(editor))).json.workedOn, undefined, 'only when asked')
  assert.deepEqual((await list(as(editor), '&visibility=shared')).workedOn, [])
  assert.ok((await list(as(editor), '&q=mixed')).workedOn.every((p: { title: string }) => p.title === 'Mixed'))
  // Nobody sees another person's pages here, and a personal note is in nobody else's list.
  for (const who of [as(other), as(padmin), as(viewer), owner()]) {
    const l = await list(who)
    assert.deepEqual(l.workedOn, [])
    assert.ok(!JSON.stringify(l).includes('SECRET'))
  }
  const token = await h.token(['content:read', 'content:write'])
  const t = await h.call('GET', `${N}?withPages=true`, { token })
  assert.deepEqual(t.json.workedOn, [])
  assert.ok(!t.text.includes('SECRET'))
  // Published and public: the website reads it.
  const page = mine.workedOn.find((p: { type: string; title: string }) => p.type === 'page' && p.title === 'Mixed')
  const pub = await h.call('POST', `${P}/data/actions/production`, { ...as(editor), body: { actions: [{ actionType: 'sanity.action.document.publish', draftId: `drafts.${page.id}`, publishedId: page.id }] } })
  assert.equal(pub.status, 200, pub.text)
  const now = (await list(as(editor))).workedOn.find((p: { id: string }) => p.id === page.id)
  assert.deepEqual([now.readers, now.status], ['website', 'published'])
  // A page restricted to someone else leaves the list.
  const hb = mine.workedOn.find((p: { type: string }) => p.type === 'handbook')
  const lock = await h.call('PATCH', `${P}/access/production/${hb.id}`, { ...as(padmin), body: { restricted: true } })
  assert.equal(lock.status, 200, lock.text)
  assert.ok(!(await list(as(editor))).workedOn.some((p: { id: string }) => p.id === hb.id))
  // The module off: neither the list nor the copy.
  setInstanceModules(h.app, onlyModules([]), { replace: true })
  assert.equal((await h.call('GET', `${N}?withPages=true`, as(editor))).status, 404)
  assert.equal((await copy(as(editor), 'note-x', { type: 'handbook' })).json.error.code, 'module_disabled')
  setInstanceModules(h.app, onlyModules(['workspace.notes']), { replace: true })
})

test('agents: update_note { copyTo } and list_notes { withPages }', async () => {
  const id = await note(editor, { title: 'From an agent', body: [text('Agent words')] })
  const pat = await h.call('POST', '/v1/auth/agent-tokens', { ...as(editor), body: { label: 'my agent', currentPassword: 'member-password-1', types: { read: ['*', 'handbook'] } } })
  assert.equal(pat.status, 201, pat.text)
  const args = { project: h.pid, id }
  const dry = await rpc(pat.json.secret, 'update_note', { ...args, copyTo: { type: 'handbook' }, dryRun: true })
  assert.deepEqual([dry.isError, dry.out.needs], [false, ['personal']], JSON.stringify(dry.out))
  const no = await rpc(pat.json.secret, 'update_note', { ...args, copyTo: { type: 'handbook' } })
  assert.equal(no.isError, true)
  assert.match(JSON.stringify(no.out), /note_copy_personal/)
  assert.equal((await rpc(pat.json.secret, 'update_note', { ...args, title: 'x', copyTo: { type: 'handbook' } })).isError, true)
  const yes = await rpc(pat.json.secret, 'update_note', { ...args, copyTo: { type: 'handbook', personal: true } })
  assert.equal(yes.isError, false, JSON.stringify(yes.out))
  const l = await rpc(pat.json.secret, 'list_notes', { project: h.pid, withPages: true })
  assert.ok(l.out.workedOn.some((p: { id: string }) => p.id === yes.out.page.id))
  // A credential without the private type: the type does not exist for it.
  const plain = await h.call('POST', '/v1/auth/agent-tokens', { ...as(editor), body: { label: 'plain agent' } })
  assert.match(JSON.stringify((await rpc(plain.json.secret, 'update_note', { ...args, copyTo: { type: 'handbook' }, dryRun: true })).out), /note_copy_target/)
  // Another person's agent: the note does not exist.
  const theirs = await h.call('POST', '/v1/auth/agent-tokens', { ...as(padmin), body: { label: 'admin agent', currentPassword: 'member-password-1' } })
  assert.match(JSON.stringify((await rpc(theirs.json.secret, 'update_note', { ...args, copyTo: { type: 'handbook', personal: true }, dryRun: true })).out), /note_not_found/)
})
