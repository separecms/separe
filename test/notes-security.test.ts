// TES-586, security review of the notes part: each confirmed defect with its regression test.
//   1. the files of a personal note are their author's alone on every path: GROQ and documents by id (read-all callers
//      included), private-url, MCP get_asset, the media library list, detail and ZIP, and a note in the Trash;
//   2. a revision restore never brings back what a note held while it was personal (dry run and real);
//   3. a held agent call on a personal note (or one that writes a personal note) is seen and decided by its author only;
//   4. a snapshot download by a project admin leaves out other people's personal notes and their files; an archive
//      import never changes a note's author;
//   5. reminders of projects with the module off never starve the others;
//   6. personal notes leave no activity (a sent reminder, comments in their discussion);
//   GDPR: a deleted account takes its personal notes (history, files, comments); shared notes stay, by "Former member".
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { gunzipSync } from 'node:zlib'
import sharp from 'sharp'
import { securityHarness } from './security-helpers.ts'
import { onlyModules, setInstanceModules } from '../src/modules.ts'
import { notesNotify } from '../src/notes/notify.ts'
import { replaceDataset } from '../src/dataops/core.ts'
import { activityEvents } from './activity-helpers.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const V = `/v1/projects/${h.pid}`
const N = `${P}/notes/production`
type Member = Awaited<ReturnType<typeof h.member>>
const as = (m: Member) => ({ cookie: m.cookie, csrf: m.csrf })
const owner = () => ({ cookie: h.owner.cookie, csrf: h.owner.csrf })
let editor: Member, other: Member, viewer: Member, padmin: Member

const project = () => h.app.project(h.pid)
const ds = () => h.app.dataset(project(), 'production')
let uploads = 0
/** A private image of its own (distinct bytes: files are content-addressed). */
const upload = async (m: Member, name: string) => {
  const access = h.app.identity.userAccess(h.pid, m.user)!
  const bytes = await sharp({ create: { width: 2 + uploads++, height: 2, channels: 3, background: { r: 10 * uploads, g: 40, b: 90 } } }).png().toBuffer()
  return (await h.app.uploadAsset({ project: project(), ds: ds(), access }, new Uint8Array(bytes), { kind: 'image', private: true, filename: name })).document._id
}
const note = async (m: Member, body: Record<string, unknown>) => {
  const r = await h.call('POST', N, { ...as(m), body })
  assert.equal(r.status, 201, r.text)
  return r.json.note.id as string
}
const groq = async (who: Record<string, string>, q: string) => (await h.call('GET', `${P}/data/query/production?query=${encodeURIComponent(q)}&perspective=raw`, who)).json.result
const mcp = async (token: string, name: string, args: Record<string, unknown>) => (await h.call('POST', `/mcp?toolsets=core,media`, { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })).json.result

test('setup', async () => {
  setInstanceModules(h.app, onlyModules(['workspace.notes']), { replace: true })
  const d = await h.call('POST', `${V}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } } })
  assert.equal(d.status, 200, d.text)
  editor = await h.member('edith@sec.notes', 'editor')
  other = await h.member('otto@sec.notes', 'editor')
  viewer = await h.member('vic@sec.notes', 'viewer')
  padmin = await h.member('pam@sec.notes', 'admin')
})

test('1. a personal note\'s files are its author\'s alone: GROQ, documents by id, private-url, get_asset, the library, a note in the Trash', async () => {
  const aid = await upload(editor, 'medical-scan.png')
  const id = await note(editor, { title: 'Health', body: [{ _type: 'image', _key: 'i1', asset: { _type: 'reference', _ref: aid } }] })
  const q = `*[_type == "separe.imageAsset" && private == true]{_id, originalFilename}`
  for (const who of [owner(), as(padmin), as(other), as(viewer)]) {
    assert.ok(!JSON.stringify(await groq(who, q)).includes('medical-scan'), 'GROQ')
    assert.ok(!JSON.stringify((await h.call('GET', `${P}/data/doc/production/${aid}`, who)).json).includes('medical-scan'), '/data/doc')
    assert.equal((await h.call('GET', `${P}/assets/private-url/production/${aid}`, who)).status, 404, 'private-url')
    assert.equal((await h.call('GET', `${P}/assets/production/${aid}`, who)).status, 404, 'asset detail')
    assert.ok(!JSON.stringify((await h.call('GET', `${P}/assets/production?private=true`, who)).json).includes('medical-scan'), 'the library')
  }
  // MCP get_asset with an instance admin's own agent credential.
  const pat = await h.call('POST', '/v1/auth/agent-tokens', { ...owner(), body: { currentPassword: 'owner-password-1', label: 'admin agent' } })
  const g = await mcp(pat.json.secret, 'get_asset', { project: h.pid, id: aid })
  assert.equal(g.isError, true, JSON.stringify(g).slice(0, 200))
  // The author reads it, and the signed URL serves the bytes (delivery and transforms need that signature).
  const mine = await h.call('GET', `${P}/assets/private-url/production/${aid}`, as(editor))
  assert.equal(mine.status, 200, mine.text)
  const f = await h.http.request(`${mine.json.url}&w=1`)
  assert.equal(f.status, 200)
  assert.ok(JSON.stringify(await groq(as(editor), q)).includes('medical-scan'))
  // A forged signature is refused.
  assert.equal((await h.http.request(mine.json.url.replace(/sig=[^&]+/, 'sig=AAAA'))).status, 403)
  // Shared: readers of the note read the file; in the Trash it stays the note's.
  await h.call('PATCH', `${N}/${id}`, { ...as(editor), body: { visibility: 'shared' } })
  assert.equal((await h.call('GET', `${P}/assets/private-url/production/${aid}`, as(viewer))).status, 200)
  await h.call('PATCH', `${N}/${id}`, { ...as(editor), body: { visibility: 'personal' } })
  assert.equal((await h.call('DELETE', `${N}/${id}`, as(editor))).status, 200)
  for (const who of [owner(), as(other)]) {
    assert.equal((await h.call('GET', `${P}/assets/private-url/production/${aid}`, who)).status, 404, 'in the Trash')
    assert.ok(!JSON.stringify(await groq(who, q)).includes('medical-scan'))
  }
  assert.equal((await h.call('GET', `${P}/assets/private-url/production/${aid}`, as(editor))).status, 200, 'the author still')
})

test('2. a revision restore never brings back the note\'s personal period (dry run and real)', async () => {
  const id = await note(editor, { title: 'Secret title', body: 'SALARY 9000' })
  const db = (h.app.store as unknown as { db: { prepare(s: string): { run(...a: unknown[]): unknown } } }).db
  db.prepare("UPDATE revisions SET created_at = '2020-01-01T00:00:00.000Z' WHERE document_id = ?").run(id)
  await h.call('PATCH', `${N}/${id}`, { ...as(editor), body: { title: 'Public title', body: 'Nothing here' } })
  db.prepare("UPDATE revisions SET created_at = '2020-01-02T00:00:00.000Z' WHERE document_id = ? AND created_at > '2021'").run(id)
  await h.call('PATCH', `${N}/${id}`, { ...as(editor), body: { visibility: 'shared' } })
  const revs = (await h.call('GET', `${P}/data/history/production/documents/${id}`, as(other))).json.revisions.map((r: { rev: string }) => r.rev)
  assert.ok(revs.length >= 2)
  for (const rev of revs) {
    for (const dryRun of [true, false]) {
      const r = await h.call('POST', `${N}/${id}/revisions/restore`, { ...as(other), body: { revision: rev, dryRun } })
      assert.ok(!JSON.stringify(r.json).includes('SALARY'), `revision ${rev} dryRun ${dryRun}`)
    }
  }
  const back = await h.call('GET', `${N}/${id}`, as(editor))
  assert.ok(!JSON.stringify(back.json).includes('SALARY'))
})

test('3. a held call that writes a personal note: only its author sees and decides it', async () => {
  const pat = await h.call('POST', '/v1/auth/agent-tokens', { ...as(editor), body: { label: 'careful', policy: { requireApproval: ['writes'] } } })
  assert.equal(pat.status, 201, pat.text)
  const r = await mcp(pat.json.secret, 'write_note', { project: h.pid, title: 'Lawyer', body: 'APPOINTMENT-THURSDAY' })
  assert.equal(r.structuredContent?.status ?? JSON.parse(r.content[0].text).status, 'approval_required')
  for (const who of [as(other), owner(), as(padmin)]) {
    const t = await h.call('GET', `${V}/tasks?status=open`, who)
    assert.ok(!JSON.stringify(t.json).includes('APPOINTMENT') && !JSON.stringify(t.json).includes('Lawyer'), 'hidden from others')
  }
  const mine = await h.call('GET', `${V}/tasks?status=open`, as(editor))
  const task = (mine.json.tasks as { id: string; canDecide: boolean; summary: string }[]).find((x) => x.summary.includes('Lawyer'))
  assert.ok(task, JSON.stringify(mine.json).slice(0, 300))
  assert.equal(task!.canDecide, true)
  const denied = await h.call('POST', `${V}/tasks/decide`, { ...owner(), body: { ids: [task!.id], decision: 'approve' } })
  assert.equal(denied.json.results[0].ok, false)
  const ok = await h.call('POST', `${V}/tasks/decide`, { ...as(editor), body: { ids: [task!.id], decision: 'approve' } })
  assert.equal(ok.json.results[0].ok, true, JSON.stringify(ok.json))
})

test('4. a project admin\'s snapshot download leaves out other people\'s personal notes and their files; an import keeps a note\'s author', async () => {
  const aid = await upload(editor, 'snap-file.png')
  await note(editor, { title: 'Snap secret', body: [{ _type: 'block', _key: 'b', style: 'normal', markDefs: [], children: [{ _type: 'span', _key: 's', text: 'SNAPSHOT-SECRET', marks: [] }] }, { _type: 'image', _key: 'i', asset: { _type: 'reference', _ref: aid } }] })
  await note(padmin, { title: 'Admin own', body: 'ADMIN-OWN-NOTE' })
  const s = await h.call('POST', `${V}/snapshots`, { ...as(padmin), body: { label: 'x' } })
  assert.ok(s.status < 300, s.text)
  const sid = s.json.snapshot?.id ?? s.json.id
  const tar = async (who: Member | null) => {
    const res = await h.http.request(`http://cms.test${V}/snapshots/${sid}/download`, { headers: { cookie: who ? who.cookie : h.owner.cookie } })
    assert.equal(res.status, 200)
    return gunzipSync(Buffer.from(await res.arrayBuffer())).toString('latin1')
  }
  const projectAdmin = await tar(padmin)
  assert.ok(!projectAdmin.includes('SNAPSHOT-SECRET'), 'not another person\'s personal note')
  assert.ok(!projectAdmin.includes(aid), 'nor its file')
  assert.ok(projectAdmin.includes('ADMIN-OWN-NOTE'), 'the admin\'s own note stays')
  assert.ok((await tar(null)).includes('SNAPSHOT-SECRET'), 'the instance admin gets everything (as server backups do)')
  // An import replaces a note but never its author.
  const victim = await note(other, { title: 'Otto private', body: 'OTTO' })
  const raw = h.app.store.load(ds())
  const next = [...raw.values()].map((d) => (d._id === victim ? { ...d, author: padmin.user.id, title: 'Hijacked' } : d))
  replaceDataset(h.app, project(), ds(), next as never, { author: padmin.user.id, kind: 'import' })
  const after = h.app.store.load(ds()).get(victim)!
  assert.equal(after.author, other.user.id)
  assert.equal((await h.call('GET', `${N}/${victim}`, as(padmin))).status, 404)
})

test('5. reminders of projects with notes off never starve the others', async () => {
  const np = await h.call('POST', '/v1/projects', { body: { name: 'Off project' } })
  const pid2 = np.json.project?.id ?? np.json.id
  assert.equal((await h.call('PATCH', `/v1/projects/${pid2}/modules`, { body: { modules: { 'workspace.notes': false } } })).status, 200)
  const ds2 = h.app.admin.datasets(pid2)[0]
  const db = h.app.admin.db
  for (let i = 0; i < 120; i++) db.prepare('INSERT INTO note_reminders (id, project_id, dataset_id, note_id, at, text, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)').run(`nrm_off${i}`, pid2, ds2.id, 'note-x', '2026-01-01T00:00:00.000Z', null, 'usr_x', '2026-01-01T00:00:00.000Z')
  const id = await note(editor, { title: 'Remind me', visibility: 'shared' })
  assert.equal((await h.call('POST', `${N}/${id}/reminders`, { ...as(editor), body: { at: new Date(Date.now() + 5 * 60_000).toISOString() } })).status, 201)
  assert.equal(notesNotify(h.app).runReminders(Date.now() + 10 * 60_000), 1)
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM note_reminders WHERE project_id = ? AND sent_at IS NULL').get(pid2) as { n: number }).n, 120, 'the off project\'s reminders wait')
})

test('6. a personal note leaves no activity: a sent reminder, its comments', async () => {
  const id = await note(editor, { title: 'Quiet note' })
  assert.equal((await h.call('POST', `${N}/${id}/reminders`, { ...as(editor), body: { at: new Date(Date.now() + 60_000).toISOString() } })).status, 201)
  const before = activityEvents(h.app, { projectId: h.pid }).length
  notesNotify(h.app).runReminders(Date.now() + 5 * 60_000)
  assert.equal((await h.call('POST', `${P}/comments/production`, { ...as(editor), body: { documentId: id, body: 'note to self' } })).status, 201)
  const events = activityEvents(h.app, { projectId: h.pid }).slice(0, activityEvents(h.app, { projectId: h.pid }).length - before)
  assert.ok(!events.some((e) => e.action === 'note.reminder_sent' || e.action === 'comment.created'), JSON.stringify(events.map((e) => e.action)))
})

test('GDPR: a deleted account takes its personal notes (history, files, comments); shared notes stay by "Former member"', async () => {
  const gone = await h.member('gone@sec.notes', 'editor')
  const aid = await upload(gone, 'gone-file.png')
  const mine = await note(gone, { title: 'Gone private', body: [{ _type: 'image', _key: 'g', asset: { _type: 'reference', _ref: aid } }] })
  await h.call('PATCH', `${N}/${mine}`, { ...as(gone), body: { title: 'Gone private 2' } })
  assert.equal((await h.call('POST', `${P}/comments/production`, { ...as(gone), body: { documentId: mine, body: 'mine' } })).status, 201)
  const trashed = await note(gone, { title: 'Gone trashed' })
  await h.call('DELETE', `${N}/${trashed}`, as(gone))
  const shared = await note(gone, { title: 'Gone shared', visibility: 'shared' })
  const del = await h.call('DELETE', `/v1/instance/users/${gone.user.id}`, owner())
  assert.ok(del.status < 300, del.text)
  const raw = h.app.store.load(ds())
  assert.equal(raw.has(mine), false)
  assert.equal(raw.has(aid), false, 'its file')
  assert.equal(h.app.store.history(ds(), mine, 10).length, 0, 'its history')
  assert.equal(h.app.store.trashItem(ds(), trashed), null, 'the Trash')
  assert.equal((h.app.admin.db.prepare('SELECT COUNT(*) AS n FROM comments WHERE document_id = ?').get(mine) as { n: number }).n, 0, 'its comments')
  const s = await h.call('GET', `${N}/${shared}`, as(other))
  assert.equal(s.status, 200)
  assert.equal(s.json.note.author.name, 'Former member')
})
