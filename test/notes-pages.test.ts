// TES-586: notes as Notion-style pages: an emoji icon, a cover image and per-note properties (the editor option's
// built-in fields icon, cover and extraProperties on separe.note), written through the notes API and the MCP tools.
// Covered: the note type carries the three fields (and the Studio's editor type), create/update/clear with validation
// and stable property keys, history and notices as for title and body, the icon in lists, notebooks and the bell, the
// denials (a viewer, another person's personal note, someone else's file), and the cover's privacy: a personal note's
// cover is its author's alone on every path (private-url, asset detail, GROQ, Media › Attachments), a shared note's
// cover is read by the project's people, and erasing a deleted account removes it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { securityHarness } from './security-helpers.ts'
import { onlyModules, setInstanceModules } from '../src/modules.ts'
import { activityEvents } from './activity-helpers.ts'
import { NOTE_TYPE, NOTEBOOK_TYPE, isIcon } from '../src/notes/model.ts'
import { updatesOf } from './inbox-helpers.ts' // TES-879: a person's notices are the Inbox's Updates

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const N = `${P}/notes/production`
type Member = Awaited<ReturnType<typeof h.member>>
const as = (m: Member) => ({ cookie: m.cookie, csrf: m.csrf })
const owner = () => ({ cookie: h.owner.cookie, csrf: h.owner.csrf })
const project = () => h.app.project(h.pid)
const ds = () => h.app.dataset(project(), 'production')
const rpc = async (token: string, name: string, args: unknown = {}) => {
  const r = (await h.call('POST', '/mcp?toolsets=core,media', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })).json.result
  return { isError: !!r.isError, out: r.structuredContent ?? JSON.parse(r.content[0].text) }
}

let editor: Member, other: Member, viewer: Member, padmin: Member
let uploads = 0
/** A private image of a member's own (distinct bytes: files are content-addressed). */
const upload = async (m: Member, name: string, o: { private?: boolean } = { private: true }) => {
  const access = h.app.identity.userAccess(h.pid, m.user)!
  const bytes = await sharp({ create: { width: 3 + uploads++, height: 2, channels: 3, background: { r: 7 * uploads, g: 90, b: 40 } } }).png().toBuffer()
  return (await h.app.uploadAsset({ project: project(), ds: ds(), access }, new Uint8Array(bytes), { kind: 'image', private: o.private !== false, filename: name })).document._id as string
}
const groq = async (who: Record<string, string>, q: string) => (await h.call('GET', `${P}/data/query/production?query=${encodeURIComponent(q)}&perspective=raw`, who)).json.result

test('setup', async () => {
  setInstanceModules(h.app, onlyModules(['workspace.notes']), { replace: true })
  const d = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } } })
  assert.equal(d.status, 200, d.text)
  assert.equal((await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ create: { _id: 'post-a', _type: 'post', title: 'Launch post' } }] } })).status, 200)
  editor = await h.member('edith@pages.notes', 'editor')
  other = await h.member('otto@pages.notes', 'editor')
  viewer = await h.member('vic@pages.notes', 'viewer')
  padmin = await h.member('pam@pages.notes', 'admin')
})

test('the note type is a page with an icon, a cover and per-note properties; the notebook has an icon', async () => {
  const schema = h.app.schemas.get(h.pid)
  const note = schema.get(NOTE_TYPE)!
  assert.deepEqual([note.editor?.icon, note.editor?.cover, note.editor?.noteProperties], [true, true, true])
  for (const f of ['icon', 'cover', 'extraProperties']) assert.ok(note.fields.some((x) => x.name === f), f)
  assert.ok(schema.get(NOTEBOOK_TYPE)!.fields.some((x) => x.name === 'icon'))
  const t = await h.call('GET', `${N}/type`, as(editor))
  assert.deepEqual(t.json.type.fields.map((f: { name: string }) => f.name).sort(), ['body', 'cover', 'extraProperties', 'icon', 'title'])
  assert.equal(isIcon('📝'), true)
  assert.equal(isIcon('🇸🇰'), true)
  assert.equal(isIcon('1️⃣'), true)
  for (const bad of ['abc', '<b>', '📝 note', '', 42]) assert.equal(isIcon(bad), false, String(bad))
})

test('write and change a note\'s icon, cover and properties; values are checked; keys stay; null clears', async () => {
  const cover = await upload(editor, 'cover.png')
  const r = await h.call('POST', N, { ...as(editor), body: { title: 'Brief', icon: '📝', cover,
    properties: [{ name: 'Status', kind: 'select', value: 'Draft', options: ['Draft', 'Final'] }, { name: 'Due', kind: 'date', value: '2026-12-01' }, { name: 'About', kind: 'relation', value: ['post-a'] }] } })
  assert.equal(r.status, 201, r.text)
  const n = r.json.note
  assert.equal(n.icon, '📝')
  assert.equal(n.cover.asset._ref, cover)
  assert.deepEqual(n.properties.map((p: { name: string }) => p.name), ['Status', 'Due', 'About'])
  assert.deepEqual(n.properties[2].value.map((x: { _ref: string; _weak: boolean }) => [x._ref, x._weak]), [['post-a', true]])
  const stored = h.app.store.load(ds()).get(n.id)!
  assert.equal((stored.extraProperties as { _type: string }[])[0]._type, 'property')
  const statusKey = n.properties[0]._key
  // The full list replaces the old one; a property keeps its key by name.
  const u = await h.call('PATCH', `${N}/${n.id}`, { ...as(editor), body: { icon: '🚀', cover: { asset: { _ref: cover }, hotspot: { x: 0.5, y: 0.2, width: 1, height: 1 } }, properties: [{ name: 'status', kind: 'select', value: 'Final', options: ['Draft', 'Final'] }] } })
  assert.equal(u.status, 200, u.text)
  assert.equal(u.json.note.icon, '🚀')
  assert.equal(u.json.note.cover.hotspot.y, 0.2)
  assert.equal(u.json.note.properties.length, 1)
  assert.equal(u.json.note.properties[0]._key, statusKey, 'the key follows the name (ignoring case)')
  // Validation: one emoji, an image, a known kind, a value of the kind, unique names, readable relations.
  const bad = async (body: Record<string, unknown>, code: string) => {
    const x = await h.call('PATCH', `${N}/${n.id}`, { ...as(editor), body })
    assert.equal(x.json.error?.code, code, `${JSON.stringify(body)} → ${x.text}`)
    assert.ok(x.json.error.hint, 'a hint')
  }
  await bad({ icon: 'not an emoji' }, 'note_icon_invalid')
  await bad({ cover: 'image-nope' }, 'note_cover_invalid')
  await bad({ cover: { hotspot: {} } }, 'note_cover_invalid')
  await bad({ properties: { name: 'x' } }, 'note_properties_invalid')
  await bad({ properties: [{ name: 'A', kind: 'colour' }] }, 'note_properties_invalid')
  await bad({ properties: [{ name: 'A', kind: 'text' }, { name: 'a', kind: 'text' }] }, 'note_properties_invalid')
  await bad({ properties: [{ name: 'Rel', kind: 'relation', value: ['nothing-here'] }] }, 'note_link_invalid')
  const wrongValue = await h.call('PATCH', `${N}/${n.id}`, { ...as(editor), body: { properties: [{ name: 'Count', kind: 'number', value: 'many' }] } })
  assert.equal(wrongValue.status, 422, wrongValue.text)
  // Clear them.
  const c = await h.call('PATCH', `${N}/${n.id}`, { ...as(editor), body: { icon: null, cover: null, properties: null } })
  assert.equal(c.status, 200, c.text)
  assert.deepEqual([c.json.note.icon, c.json.note.cover, c.json.note.properties], [null, null, []])
  const after = h.app.store.load(ds()).get(n.id)!
  assert.ok(!('icon' in after) && !('cover' in after) && !('extraProperties' in after))
})

test('history and notices: an icon, cover or property change is a version, a notice and activity, like a title change', async () => {
  const r = await h.call('POST', N, { ...as(editor), body: { title: 'Followed', visibility: 'shared' } })
  const id = r.json.note.id as string
  assert.equal((await h.call('POST', `${N}/${id}/follow`, { ...as(other), body: {} })).status, 200)
  // Revisions group per author and minute: the first one is from earlier.
  const db = (h.app.store as unknown as { db: { prepare(s: string): { run(...a: unknown[]): unknown } } }).db
  db.prepare("UPDATE revisions SET created_at = '2020-01-01T00:00:00.000Z' WHERE document_id = ?").run(id)
  const before = h.app.store.history(ds(), id, 50).length
  assert.equal((await h.call('PATCH', `${N}/${id}`, { ...as(editor), body: { icon: '📌', properties: [{ name: 'Owner', kind: 'text', value: 'Edith' }] } })).status, 200)
  assert.ok(h.app.store.history(ds(), id, 50).length > before, 'a revision')
  const bell = await updatesOf(h.call, h.pid, as(other))
  const notice = (bell.json.notifications as { reason: string; document?: { id: string; icon?: string } }[]).find((x) => x.reason === 'note' && x.document?.id === id)
  assert.ok(notice, JSON.stringify(bell.json).slice(0, 400))
  assert.equal(notice!.document!.icon, '📌', 'the bell shows the icon')
  assert.ok(activityEvents(h.app, { projectId: h.pid, action: 'note.updated' }).some((e) => e.target?.id === id))
  // Restore an earlier version's properties (the API name "properties").
  const revs = (await h.call('GET', `${P}/data/history/production/documents/${id}`, as(editor))).json.revisions as { rev: string }[]
  const old = revs[revs.length - 1].rev
  const back = await h.call('POST', `${N}/${id}/revisions/restore`, { ...as(editor), body: { revision: old, fields: ['icon', 'properties'] } })
  assert.equal(back.status, 200, back.text)
  assert.deepEqual([back.json.note.icon, back.json.note.properties], [null, []])
})

test('lists show the icon: notes, the note\'s notebook, notebooks, the notes linked to a document', async () => {
  const nb = await h.call('POST', `${N}/notebooks`, { ...as(editor), body: { title: 'Clients', icon: '💼' } })
  assert.equal(nb.status, 201, nb.text)
  assert.equal(nb.json.notebook.icon, '💼')
  assert.equal((await h.call('POST', `${N}/notebooks`, { ...as(editor), body: { title: 'Odd', icon: 'abc' } })).json.error.code, 'note_icon_invalid')
  const r = await h.call('POST', N, { ...as(editor), body: { title: 'Acme call', icon: '📞', notebook: nb.json.notebook.id, links: ['post-a'], visibility: 'shared' } })
  assert.equal(r.status, 201, r.text)
  const list = await h.call('GET', `${N}?notebook=${nb.json.notebook.id}`, as(other))
  assert.equal(list.json.notes[0].icon, '📞')
  assert.deepEqual(list.json.notes[0].notebook, { id: nb.json.notebook.id, title: 'Clients', icon: '💼' })
  assert.equal(list.json.notebooks.find((b: { id: string }) => b.id === nb.json.notebook.id).icon, '💼')
  assert.equal((await h.call('GET', `${N}?linkedTo=post-a`, as(other))).json.notes[0].icon, '📞')
  const renamed = await h.call('PATCH', `${N}/notebooks/${nb.json.notebook.id}`, { ...as(editor), body: { icon: null } })
  assert.equal(renamed.json.notebook.icon, null)
})

test('denials: a viewer, another person\'s personal note, someone else\'s file', async () => {
  const mine = (await h.call('POST', N, { ...as(editor), body: { title: 'Private page', icon: '🔒' } })).json.note.id as string
  assert.equal((await h.call('PATCH', `${N}/${mine}`, { ...as(other), body: { icon: '😈' } })).status, 404, 'another editor: the note does not exist')
  assert.equal((await h.call('PATCH', `${N}/${mine}`, { ...owner(), body: { properties: [] } })).status, 404, 'the owner neither')
  const shared = (await h.call('POST', N, { ...as(editor), body: { title: 'Shared page', visibility: 'shared' } })).json.note.id as string
  const v = await h.call('PATCH', `${N}/${shared}`, { ...as(viewer), body: { icon: '👀' } })
  assert.equal(v.status, 403, v.text)
  // Otto may not point his own note at Edith's file (the cover of her personal note): it would become readable to him.
  const hers = await upload(editor, 'hers.png')
  assert.equal((await h.call('PATCH', `${N}/${mine}`, { ...as(editor), body: { cover: hers } })).status, 200)
  const his = (await h.call('POST', N, { ...as(other), body: { title: 'Mine' } })).json.note.id as string
  const steal = await h.call('PATCH', `${N}/${his}`, { ...as(other), body: { cover: hers } })
  assert.equal(steal.json.error?.code, 'note_cover_invalid', steal.text)
  const stealBody = await h.call('PATCH', `${N}/${his}`, { ...as(other), body: { body: [{ _type: 'image', _key: 'i', asset: { _type: 'reference', _ref: hers } }] } })
  assert.equal(stealBody.json.error?.code, 'note_file_invalid', stealBody.text)
  const stealNew = await h.call('POST', N, { ...as(other), body: { title: 'x', cover: hers } })
  assert.equal(stealNew.json.error?.code, 'note_cover_invalid')
  assert.equal((await h.call('GET', `${P}/assets/private-url/production/${hers}`, as(other))).status, 404)
  // MCP: the same rules.
  const pat = await h.call('POST', '/v1/auth/agent-tokens', { ...as(other), body: { label: 'otto agent' } })
  const m = await rpc(pat.json.secret, 'update_note', { id: his, cover: hers })
  assert.equal(m.isError, true)
  const m2 = await rpc(pat.json.secret, 'update_note', { id: mine, icon: '😈' })
  assert.equal(m2.isError, true, 'Edith\'s personal note does not exist for Otto\'s agent')
})

test('the cover of a personal note is its author\'s alone; shared, the project reads it; Attachments follows', async () => {
  const cover = await upload(editor, 'secret-cover.png')
  const id = (await h.call('POST', N, { ...as(editor), body: { title: 'Diary', cover } })).json.note.id as string
  const q = '*[_type == "separe.imageAsset" && private == true]{_id, originalFilename}'
  for (const who of [owner(), as(padmin), as(other), as(viewer)]) {
    assert.equal((await h.call('GET', `${P}/assets/private-url/production/${cover}`, who)).status, 404, 'private-url')
    assert.equal((await h.call('GET', `${P}/assets/production/${cover}`, who)).status, 404, 'asset detail')
    assert.ok(!JSON.stringify(await groq(who, q)).includes('secret-cover'), 'GROQ')
  }
  const { otherFiles } = await import('../src/files/service.ts')
  const access = (m: Member | null) => h.app.identity.userAccess(h.pid, m ? m.user : h.app.admin.userByEmail('owner@sec.test')!)!
  const named = async (m: Member | null) => ((await otherFiles(h.app).list(project(), access(m), { dataset: 'production', pageSize: 200 })) as { files: { name: string }[] }).files.some((f) => f.name === 'secret-cover.png')
  assert.equal(await named(null), false, 'not in an admin\'s Attachments')
  assert.equal(await named(padmin), false, 'nor a project admin\'s')
  const mine = await h.call('GET', `${P}/assets/private-url/production/${cover}`, as(editor))
  assert.equal(mine.status, 200, mine.text)
  assert.equal((await h.http.request(`${mine.json.url}&w=1`)).status, 200, 'the signed URL serves it')
  // MCP get_asset with the owner's agent credential: no.
  const pat = await h.call('POST', '/v1/auth/agent-tokens', { ...owner(), body: { currentPassword: 'owner-password-1', label: 'owner agent' } })
  assert.equal((await rpc(pat.json.secret, 'get_asset', { id: cover })).isError, true)
  // Shared: the project's people read the cover.
  assert.equal((await h.call('PATCH', `${N}/${id}`, { ...as(editor), body: { visibility: 'shared' } })).status, 200)
  for (const who of [as(other), as(viewer)]) assert.equal((await h.call('GET', `${P}/assets/private-url/production/${cover}`, who)).status, 200)
  assert.equal(await named(null), true, 'in Attachments for who reads the note')
  // Personal again, then deleted: in the Trash it stays the author's.
  await h.call('PATCH', `${N}/${id}`, { ...as(editor), body: { visibility: 'personal' } })
  assert.equal((await h.call('DELETE', `${N}/${id}`, as(editor))).status, 200)
  assert.equal((await h.call('GET', `${P}/assets/private-url/production/${cover}`, as(other))).status, 404, 'in the Trash')
  assert.equal((await h.call('GET', `${P}/assets/private-url/production/${cover}`, as(editor))).status, 200, 'the author still')
})

test('MCP: write_note and update_note set the icon, a private cover upload and properties; get_note and list_notes read them', async () => {
  const pat = await h.call('POST', '/v1/auth/agent-tokens', { ...as(editor), body: { label: 'edith agent' } })
  const token = pat.json.secret as string
  const png = await sharp({ create: { width: 9, height: 5, channels: 3, background: { r: 1, g: 2, b: 3 } } }).png().toBuffer()
  const up = await rpc(token, 'upload_asset', { base64: png.toString('base64'), filename: 'agent-cover.png', private: true })
  assert.equal(up.isError, false, JSON.stringify(up.out))
  assert.ok(String(up.out.asset._id).startsWith('private-image-'), 'private: true stores it privately')
  const w = await rpc(token, 'write_note', { title: 'Agent page', icon: '🤖', cover: up.out.asset._id, properties: [{ name: 'Status', kind: 'select', value: 'Draft', options: ['Draft', 'Done'] }] })
  assert.equal(w.isError, false, JSON.stringify(w.out))
  const id = w.out.note.id
  const u = await rpc(token, 'update_note', { id, properties: [{ name: 'Status', kind: 'select', value: 'Done', options: ['Draft', 'Done'] }, { name: 'Done', kind: 'checkbox', value: true }] })
  assert.equal(u.isError, false, JSON.stringify(u.out))
  const g = await rpc(token, 'get_note', { id })
  assert.equal(g.out.note.icon, '🤖')
  assert.equal(g.out.note.cover.asset._ref, up.out.asset._id)
  assert.deepEqual(g.out.note.properties.map((p: { name: string; value: unknown }) => [p.name, p.value]), [['Status', 'Done'], ['Done', true]])
  const l = await rpc(token, 'list_notes', { q: 'Agent page' })
  assert.equal(l.out.notes[0].icon, '🤖')
  const nb = await rpc(token, 'call_api', { method: 'POST', path: `${P}/notes/production/notebooks`, body: { title: 'Agents', icon: '🧠' } }) // TES-712
  assert.equal(nb.out.notebook.icon, '🧠')
  // The agent's cover is the personal note's: nobody else reads it.
  assert.equal((await h.call('GET', `${P}/assets/private-url/production/${up.out.asset._id}`, owner())).status, 404)
})

test('GDPR: erasing a deleted account removes its personal notes\' covers; a shared note\'s cover stays', async () => {
  const gone = await h.member('gone@pages.notes', 'editor')
  const a = await upload(gone, 'gone-cover.png')
  const b = await upload(gone, 'gone-shared-cover.png')
  const mine = (await h.call('POST', N, { ...as(gone), body: { title: 'Gone', cover: a } })).json.note.id as string
  const shared = (await h.call('POST', N, { ...as(gone), body: { title: 'Gone shared', cover: b, visibility: 'shared' } })).json.note.id as string
  const del = await h.call('DELETE', `/v1/instance/users/${gone.user.id}`, owner())
  assert.ok(del.status < 300, del.text)
  const raw = h.app.store.load(ds())
  assert.equal(raw.has(mine), false)
  assert.equal(raw.has(a), false, 'the personal note\'s cover')
  assert.equal(raw.has(shared), true)
  assert.equal(raw.has(b), true, 'the shared note\'s cover stays')
  assert.equal((await h.call('GET', `${P}/assets/private-url/production/${b}`, as(other))).status, 200)
})

// ---------------------------------------------------------------- the security review of notes-pages, one test each
const purl = (id: string, who: Record<string, string>) => h.call('GET', `${P}/assets/private-url/production/${id}`, who)
const revs = () => (h.app.store as unknown as { db: { prepare(s: string): { run(...a: unknown[]): unknown } } }).db

test('review 1: a file reference hidden in the cover\'s hotspot or crop never passes (create, update, MCP)', async () => {
  const hers = await upload(editor, 'hers-r1.png')
  assert.equal((await h.call('POST', N, { ...as(editor), body: { title: 'Diary r1', cover: hers } })).status, 201)
  const decoy = await upload(other, 'decoy-r1.png')
  const smuggle = [
    { asset: { _ref: decoy }, hotspot: { x: 0.5, y: 0.5, width: 1, height: 1, steal: { _ref: hers } } },
    { asset: { _ref: decoy }, crop: { top: 0, steal: { _type: 'reference', _ref: hers } } },
  ]
  for (const cover of smuggle) {
    const r = await h.call('POST', N, { ...as(other), body: { title: 'r1', cover } })
    assert.equal(r.status, 201, r.text) // the decoy is his own; the smuggled reference is dropped
    assert.ok(!JSON.stringify(h.app.store.load(ds()).get(r.json.note.id)).includes(hers), 'nothing of hers is stored')
    const u = await h.call('PATCH', `${N}/${r.json.note.id}`, { ...as(other), body: { cover } })
    assert.equal(u.status, 200, u.text)
  }
  // Anywhere else in the note: refused.
  const elsewhere = await h.call('POST', N, { ...as(other), body: { title: 'r1b', body: [{ _type: 'block', _key: 'b', style: 'normal', markDefs: [], children: [{ _type: 'span', _key: 's', text: 'x', marks: [] }], steal: { _ref: hers } }] } })
  assert.equal(elsewhere.json.error?.code, 'note_file_invalid', elsewhere.text)
  const pat = await h.call('POST', '/v1/auth/agent-tokens', { ...as(other), body: { label: 'r1 agent' } })
  assert.equal((await rpc(pat.json.secret, 'write_note', { title: 'r1c', cover: smuggle[0] })).isError, false)
  for (const who of [as(other), as(viewer)]) assert.equal((await purl(hers, who)).status, 404, 'her file stays hers')
  const kept = (await h.call('POST', N, { ...as(other), body: { title: 'r1d', cover: { asset: { _ref: decoy }, hotspot: { x: 0.3, y: 0.4, width: 0.5, height: 0.5, extra: 'x' } } } })).json.note
  assert.deepEqual(kept.cover.hotspot, { x: 0.3, y: 0.4, width: 0.5, height: 0.5 }, 'numbers only')
})

test('review 2: a replaced cover or removed picture of a personal note stays its author\'s; erase takes it', async () => {
  const c1 = await upload(editor, 'old-cover-r2.png')
  const c2 = await upload(editor, 'new-cover-r2.png')
  const id = (await h.call('POST', N, { ...as(editor), body: { title: 'Mine r2', cover: c1 } })).json.note.id as string
  revs().prepare("UPDATE revisions SET created_at = '2020-01-01T00:00:00.000Z' WHERE document_id = ?").run(id) // an earlier version holds c1
  assert.equal((await h.call('PATCH', `${N}/${id}`, { ...as(editor), body: { cover: c2 } })).status, 200)
  for (const who of [as(other), as(padmin), as(viewer), owner()]) assert.equal((await purl(c1, who)).status, 404, 'the old cover')
  assert.equal((await purl(c1, as(editor))).status, 200, 'the author still reads it (a restore brings it back)')
  // Replaced within the same minute (one revision): no earlier version holds it, so it is deleted.
  const c3 = await upload(editor, 'short-lived-r2.png')
  const c4 = await upload(editor, 'final-r2.png')
  assert.equal((await h.call('PATCH', `${N}/${id}`, { ...as(editor), body: { cover: c3 } })).status, 200)
  assert.equal((await h.call('PATCH', `${N}/${id}`, { ...as(editor), body: { cover: c4 } })).status, 200)
  await new Promise((r) => setTimeout(r, 50))
  assert.equal(h.app.store.load(ds()).has(c3), false, 'deleted: nothing holds it')
  for (const who of [as(other), as(padmin), owner()]) assert.equal((await purl(c3, who)).status, 404)
  const { otherFiles } = await import('../src/files/service.ts')
  const files = ((await otherFiles(h.app).list(project(), h.app.identity.userAccess(h.pid, padmin.user)!, { dataset: 'production', pageSize: 200 })) as { files: { name: string }[] }).files
  assert.ok(!files.some((f) => f.name === 'old-cover-r2.png'), 'not in an admin\'s Attachments')
  const img = await upload(editor, 'body-r2.png')
  const id2 = (await h.call('POST', N, { ...as(editor), body: { title: 'Mine r2b', body: [{ _type: 'image', _key: 'i', asset: { _type: 'reference', _ref: img } }] } })).json.note.id as string
  await h.call('PATCH', `${N}/${id2}`, { ...as(editor), body: { body: 'gone' } })
  assert.equal((await purl(img, as(other))).status, 404, 'a removed picture')
  const claim = await h.call('POST', N, { ...as(other), body: { title: 'claim r2', cover: c1, visibility: 'shared' } })
  assert.equal(claim.json.error?.code, 'note_cover_invalid', claim.text)
  // A shared note's replaced cover is read by the note's readers.
  const s1 = await upload(editor, 'shared-old-r2.png')
  const sid = (await h.call('POST', N, { ...as(editor), body: { title: 'Shared r2', cover: s1, visibility: 'shared' } })).json.note.id as string
  revs().prepare("UPDATE revisions SET created_at = '2020-01-01T00:00:00.000Z' WHERE document_id = ?").run(sid)
  await h.call('PATCH', `${N}/${sid}`, { ...as(editor), body: { cover: null } })
  assert.equal((await purl(s1, as(viewer))).status, 200)
  // Erasing an account takes the files of its personal notes' earlier versions.
  const gone = await h.member('gone-r2@pages.notes', 'editor')
  const g1 = await upload(gone, 'gone-old-r2.png')
  const gid = (await h.call('POST', N, { ...as(gone), body: { title: 'Gone r2', cover: g1 } })).json.note.id as string
  revs().prepare("UPDATE revisions SET created_at = '2020-01-01T00:00:00.000Z' WHERE document_id = ?").run(gid)
  await h.call('PATCH', `${N}/${gid}`, { ...as(gone), body: { cover: null } })
  assert.ok((await h.call('DELETE', `/v1/instance/users/${gone.user.id}`, owner())).status < 300)
  assert.equal(h.app.store.load(ds()).has(g1), false, 'the replaced cover is erased too')
})

test('review 3: nobody claims another person\'s fresh upload; identical bytes never hand over her file', async () => {
  const fresh = await upload(editor, 'fresh-r3.png')
  const his = await h.call('POST', N, { ...as(other), body: { title: 'claim r3', cover: fresh } })
  assert.equal(his.json.error?.code, 'note_cover_invalid', his.text)
  const hisBody = await h.call('POST', N, { ...as(other), body: { title: 'claim r3b', body: [{ _type: 'image', _key: 'i', asset: { _type: 'reference', _ref: fresh } }] } })
  assert.equal(hisBody.json.error?.code, 'note_file_invalid', hisBody.text)
  const hers = await h.call('POST', N, { ...as(editor), body: { title: 'hers r3', cover: fresh } })
  assert.equal(hers.status, 201, 'the uploader uses her upload')
  // The same bytes uploaded privately by someone else: an explicit error, and nothing of hers (no name, title or alt).
  const bytes = await sharp({ create: { width: 77, height: 2, channels: 3, background: { r: 1, g: 1, b: 1 } } }).png().toBuffer()
  const a = await h.app.uploadAsset({ project: project(), ds: ds(), access: h.app.identity.userAccess(h.pid, editor.user)! }, new Uint8Array(bytes), { kind: 'image', private: true, filename: 'edith-secret-name.png', title: 'Edith title', altText: 'Edith alt' })
  await h.call('POST', N, { ...as(editor), body: { title: 'd r3', cover: a.document._id } })
  const dup = await h.call('POST', `${P}/assets/images/production?private=true&filename=x.png`, { ...as(other), raw: bytes, headers: { 'content-type': 'image/png' } })
  assert.equal(dup.status, 409, dup.text)
  assert.equal(dup.json.error.code, 'private_file_exists')
  assert.ok(!/edith-secret-name|Edith title|Edith alt/.test(dup.text), 'nothing of hers')
  const again = await h.call('POST', `${P}/assets/images/production?private=true&filename=y.png`, { ...as(editor), raw: bytes, headers: { 'content-type': 'image/png' } })
  assert.ok(again.status < 300 && again.json.deduplicated === true, `her own re-upload deduplicates: ${again.text.slice(0, 200)}`)
  assert.equal((await h.call('POST', N, { ...as(other), body: { title: 'o r3', cover: a.document._id } })).json.error?.code, 'note_cover_invalid')
})

test('review 4: a revision restore checks the files it brings back', async () => {
  const f = await upload(other, 'f-r4.png')
  const sh = (await h.call('POST', N, { ...as(other), body: { title: 'S r4', cover: f } })).json.note.id as string // personal
  revs().prepare("UPDATE revisions SET created_at = '2020-01-01T00:00:00.000Z' WHERE document_id = ?").run(sh)
  await h.call('PATCH', `${N}/${sh}`, { ...as(other), body: { cover: null } })
  assert.equal((await h.call('POST', N, { ...as(editor), body: { title: 'E r4', cover: f } })).json.error?.code, 'note_cover_invalid', 'the note\'s history still holds it')
  const list = (await h.call('GET', `${P}/data/history/production/documents/${sh}`, as(other))).json.revisions as { rev: string }[]
  const back = await h.call('POST', `${N}/${sh}/revisions/restore`, { ...as(other), body: { revision: list[list.length - 1].rev, fields: ['cover'] } })
  assert.equal(back.status, 200, back.text)
  assert.equal(back.json.note.cover.asset._ref, f)
  // Someone else's file planted into an old version (a hand-edited revision) is refused on restore.
  const hers = await upload(editor, 'hers-r4.png')
  assert.equal((await h.call('POST', N, { ...as(editor), body: { title: 'hers r4', cover: hers } })).status, 201)
  await h.call('PATCH', `${N}/${sh}`, { ...as(other), body: { cover: null } })
  revs().prepare('UPDATE revisions SET snapshot = replace(snapshot, ?, ?) WHERE document_id = ?').run(f, hers, sh)
  const planted = await h.call('POST', `${N}/${sh}/revisions/restore`, { ...as(other), body: { revision: list[list.length - 1].rev, fields: ['cover'] } })
  assert.equal(planted.json.error?.code, 'note_file_invalid', planted.text)
})

test('review 5, 6, 8: one emoji only; bounded property sizes; web and mail links only', async () => {
  for (const icon of ['javascript:alert(1)//😀', '😀‮evil.com/login', '😀<img', '😀😀', '😀 ']) {
    const x = await h.call('POST', N, { ...as(other), body: { title: 'i', icon } })
    if (icon === '😀 ') assert.equal(x.json.note.icon, '😀', 'trimmed')
    else assert.equal(x.json.error?.code, 'note_icon_invalid', `${JSON.stringify(icon)} → ${x.text}`)
  }
  for (const ok of ['👩🏽‍💻', '🇸🇰', '❤️', '❤', '1️⃣', '🏳️‍🌈']) assert.equal(isIcon(ok), true, ok)
  assert.equal((await h.call('POST', `${N}/notebooks`, { ...as(other), body: { title: 'Bad icon', icon: 'x😀' } })).json.error?.code, 'note_icon_invalid')
  const bad = async (properties: unknown[]) => (await h.call('POST', N, { ...as(other), body: { title: 'p', properties } })).json.error?.code
  assert.equal(await bad([{ name: 'S', kind: 'select', options: Array.from({ length: 20_000 }, (_, i) => `o${i}`) }]), 'note_properties_invalid')
  assert.equal(await bad([{ name: 'S', kind: 'select', options: ['x'.repeat(5000)] }]), 'note_properties_invalid')
  assert.equal(await bad([{ name: 'T', kind: 'text', value: 'x'.repeat(5_000_000) }]), 'note_properties_invalid')
  assert.equal(await bad([{ name: 'R', kind: 'relation', to: Array.from({ length: 500 }, (_, i) => `t${i}`), value: [] }]), 'note_properties_invalid')
  assert.equal(await bad([{ name: 'M', kind: 'multiSelect', value: Array.from({ length: 500 }, (_, i) => `v${i}`) }]), 'note_properties_invalid')
  for (const value of ['javascript:alert(1)', 'data:text/html,<b>x</b>', 'ftp://example.com/x']) {
    const r = await h.call('POST', N, { ...as(other), body: { title: 'u', properties: [{ name: 'U', kind: 'url', value }] } })
    assert.equal(r.status, 422, `${value} → ${r.text}`)
  }
  for (const value of ['https://example.com/a', 'http://example.com', 'mailto:a@example.com']) {
    assert.equal((await h.call('POST', N, { ...as(other), body: { title: 'u', properties: [{ name: 'U', kind: 'url', value }] } })).status, 201, value)
  }
})

// ---------------------------------------------------------------- the re-review of notes-pages
const settle = () => new Promise((r) => setTimeout(r, 50))

test('re-review HIGH: a file id typed as text in a note is no reference: the history-held file stays its note\'s', async () => {
  const c1 = await upload(editor, 'rr-old.png')
  const c2 = await upload(editor, 'rr-new.png')
  const id = (await h.call('POST', N, { ...as(editor), body: { title: 'RR', cover: c1 } })).json.note.id as string
  revs().prepare("UPDATE revisions SET created_at = '2020-01-01T00:00:00.000Z' WHERE document_id = ?").run(id)
  assert.equal((await h.call('PATCH', `${N}/${id}`, { ...as(editor), body: { cover: c2 } })).status, 200)
  assert.equal((await purl(c1, as(other))).status, 404)
  const m = await h.call('POST', N, { ...as(other), body: { title: 'ids', body: `see ${c1}` } })
  assert.equal(m.status, 201, m.text)
  assert.equal((await purl(c1, as(other))).status, 404, 'the text names it; it holds nothing')
  const claim = await h.call('PATCH', `${N}/${m.json.note.id}`, { ...as(other), body: { cover: c1, visibility: 'shared' } })
  assert.equal(claim.json.error?.code, 'note_cover_invalid', claim.text)
  assert.equal((await purl(c1, as(viewer))).status, 404)
  assert.equal((await purl(c1, as(editor))).status, 200, 'still its author\'s')
  // A note whose text names a file never keeps it from an erase either.
  const gone = await h.member('gone-rr@pages.notes', 'editor')
  const g = await upload(gone, 'rr-gone.png')
  const gid = (await h.call('POST', N, { ...as(gone), body: { title: 'g', cover: g } })).json.note.id as string
  revs().prepare("UPDATE revisions SET created_at = '2020-01-01T00:00:00.000Z' WHERE document_id = ?").run(gid)
  await h.call('PATCH', `${N}/${gid}`, { ...as(gone), body: { cover: null } })
  assert.equal((await h.call('POST', N, { ...as(other), body: { title: 'names it', body: `look at ${g}`, visibility: 'shared' } })).status, 201)
  assert.ok((await h.call('DELETE', `/v1/instance/users/${gone.user.id}`, owner())).status < 300)
  assert.equal(h.app.store.load(ds()).has(g), false, 'erased')
})

test('re-review MEDIUM: a personal note leaving the Trash for good (expiry) takes its files; files still held stay', async () => {
  const { expireTrash } = await import('../src/content/trash.ts')
  const f = await upload(editor, 'rr-expired.png')
  const old = await upload(editor, 'rr-expired-old.png')
  const id = (await h.call('POST', N, { ...as(editor), body: { title: 'expires', cover: old } })).json.note.id as string
  revs().prepare("UPDATE revisions SET created_at = '2020-01-01T00:00:00.000Z' WHERE document_id = ?").run(id)
  await h.call('PATCH', `${N}/${id}`, { ...as(editor), body: { cover: f } })
  const keep = await upload(editor, 'rr-kept.png') // also in a live note: stays
  await h.call('PATCH', `${N}/${id}`, { ...as(editor), body: { body: [{ _type: 'image', _key: 'k', asset: { _type: 'reference', _ref: keep } }] } })
  assert.equal((await h.call('POST', N, { ...as(editor), body: { title: 'keeps it', body: [{ _type: 'image', _key: 'k', asset: { _type: 'reference', _ref: keep } }] } })).status, 201)
  assert.equal((await h.call('DELETE', `${N}/${id}`, as(editor))).status, 200)
  assert.equal((await purl(f, as(other))).status, 404, 'in the Trash')
  assert.ok(expireTrash(h.app, h.pid, ds(), '2999-01-01T00:00:00.000Z', false) >= 1)
  await settle()
  for (const a of [f, old]) {
    assert.equal(h.app.store.load(ds()).has(a), false, `${a} deleted with the note`)
    for (const who of [as(other), as(viewer)]) assert.equal((await purl(a, who)).status, 404)
  }
  assert.equal(h.app.store.load(ds()).has(keep), true, 'a file another note uses stays')
  // The Trash screen's purge never reaches a note (the notes' Trash is their own): nothing to take there.
  const p = await upload(editor, 'rr-purged.png')
  const pid2 = (await h.call('POST', N, { ...as(editor), body: { title: 'purged', cover: p } })).json.note.id as string
  assert.equal((await h.call('DELETE', `${N}/${pid2}`, as(editor))).status, 200)
  const purge = await h.call('POST', `${P}/trash/production/purge`, { ...owner(), body: { ids: [pid2] } })
  assert.equal(purge.json.results?.[0]?.ok ?? false, false, purge.text)
  assert.equal(h.app.store.load(ds()).has(p), true, 'the note is still in its Trash, with its file')
  assert.equal((await purl(p, as(other))).status, 404)
})

test('re-review: history retention takes the files only the notes\' expired versions held', async () => {
  const { runRevisionRetention } = await import('../src/content/retention.ts')
  const a = await upload(editor, 'rr-retained.png')
  const id = (await h.call('POST', N, { ...as(editor), body: { title: 'retained', cover: a } })).json.note.id as string
  revs().prepare("UPDATE revisions SET created_at = '2000-01-01T00:00:00.000Z' WHERE document_id = ?").run(id)
  await h.call('PATCH', `${N}/${id}`, { ...as(editor), body: { cover: null } })
  assert.equal(h.app.store.load(ds()).has(a), true, 'an earlier version holds it')
  await runRevisionRetention(h.app, h.pid, { days: 1, keepLast: 1, datasets: ['production'] })
  await settle()
  assert.equal(h.app.store.load(ds()).has(a), false, 'gone with the version that held it')
  assert.equal((await purl(a, as(other))).status, 404)
})

test('third review: a file id typed as text in another document holds nothing: the note\'s file still leaves with it', async () => {
  const { expireTrash } = await import('../src/content/trash.ts')
  const { privateAssetHolders } = await import('../src/files/holders.ts')
  const f = await upload(editor, 'rr3-text.png')
  const id = (await h.call('POST', N, { ...as(editor), body: { title: 'P3', cover: f } })).json.note.id as string
  // Someone writes the id as text in a post (its revision holds the text, not a reference).
  const mu = await h.call('POST', `${P}/data/mutate/production`, { ...as(other), body: { mutations: [{ create: { _id: 'post-rr3', _type: 'post', title: `ref ${f}` } }] } })
  assert.equal(mu.status, 200, mu.text)
  assert.ok(!(privateAssetHolders(h.app, h.pid, ds().id).get(f) ?? []).some((x) => x.documentId === 'post-rr3'), 'text is no holder')
  assert.equal((await h.call('DELETE', `${N}/${id}`, as(editor))).status, 200)
  expireTrash(h.app, h.pid, ds(), '2999-01-01T00:00:00.000Z', false)
  await settle()
  assert.equal(h.app.store.load(ds()).has(f), false, 'deleted with the note')
  for (const who of [as(other), as(viewer)]) assert.equal((await purl(f, who)).status, 404)
})
