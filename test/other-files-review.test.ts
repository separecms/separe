// TES-587, the independent security review of Other files (D2–D5), each as a regression test:
//  D2  an orphan cleanup never deletes a file an upload is reusing at that moment (blobPut marks a stored file as
//      written now; the cleanup reads each file's holders and age again just before it deletes it), also for comments;
//  D3  usedIn, the uploader and the "files of this person" match only follow submissions the caller may read;
//  D4  a private file a release version, the history, the Trash, an AI run's undo, a waiting approval or proposal, or
//      the project settings still name is never "unused", never deleted from Other files and never an orphan;
//  D5  copying a private file into the public library is on the AI floor (every autonomy level), a private copy is not.
// Plus the hardening: at most two ZIP downloads per project at once.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, statSync, utimesSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { securityHarness } from './security-helpers.ts'
import { setInstanceModules, onlyModules } from '../src/modules.ts'
import { privateFileOfAssetId, privateBlobKey } from '../src/forms/signed.ts'
import { runQueuedScans, scanOrphans, ORPHAN_MIN_AGE_MS } from '../src/files/orphans.ts'
import { heldAnywhere } from '../src/files/holders.ts'
import { stmt } from '../src/store/sqlite/db.ts'
import { systemAccess } from '../src/dataops/core.ts'
import { commitPrivate } from '../src/forms/retention.ts'
import { otherFiles } from '../src/files/service.ts'
import { runInAiCall } from '../src/ai/runtime/scope.ts'
import { callEffects } from '../src/ai/runtime/classify.ts'
import { decideCall } from '../src/ai/autonomy.ts'
import { ANN } from '../src/mcp/registry.ts'
import { blobPut } from '../src/media/media.ts'
import { attachmentBlobKey } from '../src/workspace/attachments.ts'

const h = await securityHarness({})
test.after(() => h.cleanup())
const { app, call, pid } = h
const P = `/p/${pid}/v1`, V = `/v1/projects/${pid}`, F = `${V}/files`
const pdf = (t: string) => new TextEncoder().encode(`%PDF-1.4\n% ${t}\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n`)
const SCHEMA = { types: [
  { name: 'page', type: 'document', options: { comments: true }, fields: [{ name: 'title', type: 'string' }] },
  { name: 'memo', type: 'document', visibility: 'private', fields: [{ name: 'title', type: 'string' }, { name: 'scan', type: 'file' }] },
  // Private types never go to the Trash; a private document of a type with per-document visibility does.
  { name: 'brief', type: 'document', perDocumentVisibility: true, fields: [{ name: 'title', type: 'string' }, { name: 'scan', type: 'file' }] },
  { name: 'application', type: 'document', title: 'Job applications', visibility: 'private', fields: [
    { name: 'name', type: 'string' }, { name: 'email', type: 'email', validation: { required: true } }, { name: 'cv', type: 'file' },
  ], form: { enabled: true, maxFileMb: 1, accept: 'application/pdf', maxFiles: 1 } },
] }
let ip = 10
const submit = async (email: string, bytes: Uint8Array) => {
  const fd = new FormData(); fd.set('name', 'X'); fd.set('email', email)
  fd.set('cv', new File([bytes as BlobPart], 'cv.pdf', { type: 'application/pdf' }))
  const r = await call('POST', `${P}/forms/production/application`, { anonymous: true, raw: fd as never, headers: { 'x-forwarded-for': `203.0.113.${ip++}` } })
  assert.equal(r.status, 201, r.text); return r.json.id as string
}
const ds = () => app.dataset(app.project(pid), 'production')
const sys = () => ({ project: app.project(pid), ds: ds(), access: systemAccess(pid, 'system:test') }) as never
const fileOf = (assetId: string) => privateFileOfAssetId(assetId)!.file
const blobOf = (assetId: string) => join(h.dir, 'blobs', privateBlobKey(pid, fileOf(assetId)))
const shaOf = (assetId: string) => fileOf(assetId).slice(0, 40)
const old = () => (Date.now() - ORPHAN_MIN_AGE_MS - 3600_000) / 1000
const privateUpload = async (name: string) => {
  const up = await call('POST', `${P}/assets/files/production?filename=${name}&private=true`, { raw: pdf(name) as never, headers: { 'content-type': 'application/pdf' } })
  assert.equal(up.status, 201, up.text); return up.json.document._id as string
}
const mutate = async (mutations: unknown[]) => { const r = await call('POST', `${P}/data/mutate/production`, { body: { mutations } }); assert.equal(r.status, 200, r.text) }
const file = async (source: string, id: string) => (await call('GET', `${F}?source=${source}&pageSize=200`)).json.files.find((x: any) => x.id === `${source}:production:${id}`)
const del = async (source: string, id: string) => (await call('POST', `${F}/delete`, { body: { ids: [`${source}:production:${id}`] } })).json

test('setup', async () => {
  assert.equal((await call('POST', `${V}/schema/deploy`, { body: { schema: SCHEMA } })).status, 200)
  setInstanceModules(app, onlyModules(['forms', 'workspace.comments']), { replace: true })
})

test('D2: an upload that reuses an orphan\'s bytes during a cleanup keeps the file (touch + re-check before delete)', async () => {
  const bytes = pdf('retry cv')
  const s = await submit('c@example.com', bytes)
  const asset = (app.store.load(ds()).get(s)!.cv as any).asset._ref
  const blob = blobOf(asset)
  commitPrivate(app, sys(), [], 'file-removed', [s, asset]) // the failed write that left the blob: nothing names it any more
  app.store.purgeHistory(ds(), [s, asset])
  stmt(app.admin.db, 'DELETE FROM trash WHERE document_id IN (?, ?)').run(s, asset)
  assert.equal(heldAnywhere(app, pid, shaOf(asset)), null)
  utimesSync(blob, old(), old())
  await call('POST', `${F}/orphans/scan`); await runQueuedScans(app)
  const key = privateBlobKey(pid, fileOf(asset))
  assert.ok((await call('GET', `${F}/orphans`)).json.report.orphans.some((o: any) => o.key === key))
  // The visitor sends the same file again while the cleanup lists the storage.
  const list = app.privateBlobs.list!.bind(app.privateBlobs)
  let once = false
  ;(app.privateBlobs as any).list = async (prefix: string) => { if (!once) { once = true; await submit('c@example.com', bytes) } return list(prefix) }
  const r = await call('POST', `${F}/orphans/cleanup`, { body: {} })
  ;(app.privateBlobs as any).list = list
  assert.equal(r.status, 200, r.text)
  assert.ok(app.store.load(ds()).has(asset) && existsSync(blob), 'the new submission\'s file is still there')
  assert.ok(r.json.kept.some((k: any) => k.key === key && /named in|written recently/.test(k.reason)), JSON.stringify(r.json.kept))
})

test('D2 (a): blobPut marks an already stored private file as written now; comment attachments go through it too', async () => {
  // A form upload's blob.
  const key = privateBlobKey(pid, `${'e'.repeat(40)}.pdf`)
  await blobPut(app.privateBlobs, key, new Uint8Array([1, 2, 3]))
  const p = app.privateBlobs.path(key)
  utimesSync(p, old(), old())
  await blobPut(app.privateBlobs, key, new Uint8Array([1, 2, 3]))
  assert.ok(Date.now() - statSync(p).mtimeMs < 60_000, 'touched')
  // A comment attachment whose bytes an old orphaned comment file already has.
  const png = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64'))
  await mutate([{ create: { _id: 'p1', _type: 'page', title: 'Home' } }])
  const first = await call('POST', `${P}/comments/production/attachments?documentId=p1&filename=a.png`, { raw: png as never, headers: { 'content-type': 'application/octet-stream' } })
  assert.equal(first.status, 201, first.text)
  const row = stmt(app.admin.db, 'SELECT file FROM comment_attachments WHERE id = ?').get(first.json.attachment.id) as { file: string }
  const cp = app.privateBlobs.path(attachmentBlobKey(pid, row.file))
  utimesSync(cp, old(), old())
  const again = await call('POST', `${P}/comments/production/attachments?documentId=p1&filename=b.png`, { raw: png as never, headers: { 'content-type': 'application/octet-stream' } })
  assert.equal(again.status, 201)
  assert.ok(Date.now() - statSync(cp).mtimeMs < 60_000, 'the comment upload touched the stored file')
  // Library blobs are left alone (their age is not guarded and S3 would upload them again).
  const lib = `${pid}/files/${'f'.repeat(40)}.pdf`
  await blobPut(app.blobs, lib, new Uint8Array([1]))
  utimesSync(app.blobs.path(lib), old(), old())
  await blobPut(app.blobs, lib, new Uint8Array([1]))
  assert.ok(Date.now() - statSync(app.blobs.path(lib)).mtimeMs > ORPHAN_MIN_AGE_MS)
})

test('D3: a caller who may not read the submission learns nothing of it (usedIn, uploader, person filter)', async () => {
  const s = await submit('secret.applicant@example.com', pdf('cv reused in memo'))
  const asset = (app.store.load(ds()).get(s)!.cv as any).asset._ref
  await mutate([{ create: { _id: 'memo-x', _type: 'memo', title: 'Hiring memo', scan: { _type: 'file', asset: { _type: 'reference', _ref: asset } } } }])
  const memoOnly = await h.token(['content:read', 'files:manage'], { types: { read: ['memo'], write: [] } })
  const r = await call('GET', `${F}?source=forms`, { token: memoOnly })
  const f = r.json.files.find((x: any) => x.id === `forms:production:${asset}`)
  assert.ok(f, 'the file itself is visible through the memo')
  assert.ok(!f.usedIn.some((u: any) => u.kind === 'submission' || u.id === s), JSON.stringify(f.usedIn))
  assert.deepEqual([f.usedIn.map((u: any) => u.label), f.uploadedBy], [['Hiring memo'], null])
  assert.equal((await call('GET', `${F}?person=secret.applicant@example.com`, { token: memoOnly })).json.total, 0)
  // A reader of applications sees both.
  const both = await h.token(['content:read', 'content:private-fields', 'files:manage'], { types: { read: ['memo', 'application'], write: [] } }) // TES-865
  const g = (await call('GET', `${F}?person=secret.applicant@example.com`, { token: both })).json
  assert.equal(g.total, 1)
  assert.ok(g.files[0].usedIn.some((u: any) => u.kind === 'submission' && u.id === s))
})

test('D4: a release version (waiting, then published), history, the Trash: never "unused", never deleted, never an orphan', async () => {
  // A release version only.
  const asset = await privateUpload('release-scan.pdf')
  await mutate([{ create: { _id: 'drafts.memo-r', _type: 'memo', title: 'Memo in release' } }])
  const act = (actions: unknown[]) => call('POST', `${P}/data/actions/production`, { body: { actions } })
  assert.equal((await act([{ actionType: 'sanity.action.release.create', releaseId: 'q1', metadata: { title: 'Q1' } }])).status, 200)
  const v = await act([{ actionType: 'sanity.action.document.version.create', publishedId: 'memo-r', versionId: 'versions.q1.memo-r' },
    { actionType: 'sanity.action.document.edit', publishedId: 'memo-r', versionId: 'versions.q1.memo-r', patch: { set: { scan: { _type: 'file', asset: { _type: 'reference', _ref: asset } } } } }])
  assert.equal(v.status, 200, v.text)
  let f = await file('private', asset)
  assert.equal(f.state, 'live')
  assert.ok(f.usedIn.some((u: any) => u.kind === 'release' && /Q1/.test(u.label)), JSON.stringify(f.usedIn))
  assert.equal((await del('private', asset)).skipped[0].code, 'file_in_use')
  assert.ok(existsSync(blobOf(asset)))
  // The release is archived: its version is history now.
  stmt(app.admin.db, "UPDATE releases SET state = 'archived' WHERE id = 'q1'").run()
  f = await file('private', asset)
  assert.equal(f.state, 'history')
  assert.equal((await del('private', asset)).skipped[0].code, 'file_in_history')

  // Revision history only: the memo used it, then the field was emptied.
  const hist = await privateUpload('history-scan.pdf')
  await mutate([{ createOrReplace: { _id: 'memo-h', _type: 'memo', title: 'History', scan: { _type: 'file', asset: { _type: 'reference', _ref: hist } } } }])
  // Another author empties the field (edits of one author in a row are coalesced into one revision).
  const editor = await h.token(['content:read', 'content:write', 'content:publish'], { types: { read: null, write: null } })
  const un = await call('POST', `${P}/data/mutate/production`, { token: editor, body: { mutations: [{ patch: { id: 'memo-h', unset: ['scan'] } }] } })
  assert.equal(un.status, 200, un.text)
  f = await file('private', hist)
  assert.equal(f.state, 'history', JSON.stringify(f))
  assert.equal((await del('private', hist)).skipped[0].code, 'file_in_history')

  // The Trash only.
  const tr = await privateUpload('trash-scan.pdf')
  await mutate([{ createOrReplace: { _id: 'brief-t', _type: 'brief', _visibility: 'private', title: 'Trash', scan: { _type: 'file', asset: { _type: 'reference', _ref: tr } } } }])
  const gone = await call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.delete', publishedId: 'brief-t' }] } })
  assert.equal(gone.status, 200, gone.text)
  f = await file('private', tr)
  assert.equal(f.state, 'trashed')
  assert.equal((await del('private', tr)).skipped[0].code, 'file_in_trash')

  // As orphans (their asset documents gone, the blobs old): each kept, named by its holder.
  for (const id of [asset, hist, tr]) {
    commitPrivate(app, sys(), [], 'file-removed', [id])
    utimesSync(blobOf(id), old(), old())
  }
  const rep = await scanOrphans(app, pid)
  for (const id of [asset, hist, tr]) assert.ok(!rep!.orphans.some((o) => o.key.includes(shaOf(id))), id)
  assert.equal(heldAnywhere(app, pid, shaOf(asset)), 'a release version')
  assert.ok(heldAnywhere(app, pid, shaOf(hist)))
  assert.ok(heldAnywhere(app, pid, shaOf(tr)))
})

test('D4: an AI run\'s undo, a waiting approval, an AI proposal and the project settings hold a file too', async () => {
  const now = new Date().toISOString(), later = new Date(Date.now() + 86_400_000).toISOString()
  const make = async (name: string) => { const id = await privateUpload(name); return { id, ref: { _type: 'file', asset: { _type: 'reference', _ref: id } } } }
  const run = await make('run-undo.pdf')
  stmt(app.admin.db, "INSERT INTO ai_runs (id, project_id, trigger, starter, autonomy, status, created_at, updated_at) VALUES ('run_t', ?, 'studio', 'user:x', 'approve', 'succeeded', ?, ?)").run(pid, now, now)
  stmt(app.admin.db, "INSERT INTO ai_run_writes (run_id, project_id, dataset, document_id, doc_type, before, first_tx, last_tx, created_at, updated_at) VALUES ('run_t', ?, 'production', 'memo-u', 'memo', ?, 't1', 't1', ?, ?)")
    .run(pid, JSON.stringify({ _id: 'memo-u', _type: 'memo', scan: run.ref }), now, now)
  const appr = await make('approval.pdf')
  stmt(app.admin.db, "INSERT INTO agent_approvals (id, project_id, credential_kind, credential_id, tool, args, status, created_at, expires_at) VALUES ('apr_t', ?, 'token', 'tok_x', 'edit_document', ?, 'pending', ?, ?)")
    .run(pid, JSON.stringify({ id: 'memo-a', set: { scan: appr.ref } }), now, later)
  const prop = await make('proposal.pdf')
  stmt(app.admin.db, "INSERT INTO ai_proposals (id, project_id, dataset, source, owner, document_id, actions, tag, status, created_at, expires_at) VALUES ('prp_t', ?, 'production', 'conversation', 'user:x', 'memo-p', ?, 'edit', 'pending', ?, ?)")
    .run(pid, JSON.stringify([{ set: { scan: prop.ref } }]), now, later)
  const set = await make('settings.pdf')
  const row = stmt(app.admin.db, 'SELECT settings FROM projects WHERE id = ?').get(pid) as { settings: string }
  stmt(app.admin.db, 'UPDATE projects SET settings = ? WHERE id = ?').run(JSON.stringify({ ...JSON.parse(row.settings), seoDefaults: { file: set.ref } }), pid)
  try {
    const states = Object.fromEntries(await Promise.all([run, appr, prop, set].map(async (x) => [x.id, (await file('private', x.id)).state])))
    assert.deepEqual([states[run.id], states[appr.id], states[prop.id], states[set.id]], ['history', 'live', 'live', 'live'])
    for (const x of [run, appr, prop, set]) {
      assert.notEqual((await del('private', x.id)).deleted.length, 1, x.id)
      assert.ok(existsSync(blobOf(x.id)))
      assert.ok(heldAnywhere(app, pid, shaOf(x.id)), x.id)
    }
  } finally {
    stmt(app.admin.db, 'UPDATE projects SET settings = ? WHERE id = ?').run(row.settings, pid)
  }
})

test('D4: an unused private file is still deleted, and a plain orphan still cleaned up', async () => {
  const id = await privateUpload('really-unused.pdf')
  assert.equal((await file('private', id)).state, 'unused')
  assert.equal((await del('private', id)).deleted.length, 1)
  const key = privateBlobKey(pid, `${'9'.repeat(40)}.pdf`)
  const p = join(h.dir, 'blobs', key)
  mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, 'x'); utimesSync(p, old(), old())
  const rep = await scanOrphans(app, pid)
  assert.ok(rep!.orphans.some((o) => o.key === key))
})

test('D5: a copy that makes a private file public waits for a person at every autonomy level; a private copy does not', async () => {
  const facts = (args: Record<string, unknown>) => { const e = callEffects(() => true, 'copy_file_to_library', args); return { name: 'copy_file_to_library', group: 'media.files', annotations: ANN.write, egress: e.egress, exposes: e.exposes } }
  for (const level of ['suggest', 'approve', 'auto'] as const) {
    assert.deepEqual(decideCall(level, facts({ id: 'x', visibility: 'library' }), { tainted: false }), { kind: 'approval', floor: 'exposes_private' }, level)
  }
  assert.deepEqual(decideCall('auto', facts({ id: 'x', visibility: 'private' }), { tainted: false }), { kind: 'run' })
  assert.deepEqual(decideCall('auto', facts({ id: 'x' }), { tainted: true }), { kind: 'run' }, 'a private copy is not egress')
  assert.equal(callEffects(() => true, 'copy_file_to_library', { visibility: 'library' }).egress, true)
  // The service holds it too, inside a run without a person's approval.
  const s = await submit('d@example.com', pdf('cv to publish'))
  const asset = (app.store.load(ds()).get(s)!.cv as any).asset._ref
  const scope = { runId: 'run_x', projectId: pid, agentId: 'agt_x', floorApproved: false, writes: 0 }
  await assert.rejects(runInAiCall(scope, () => otherFiles(app).copyToLibrary(app.project(pid), systemAccess(pid), { id: `forms:production:${asset}`, visibility: 'library' })), (e: any) => e.code === 'ai_floor' && e.details.floor === 'exposes_private')
  const priv: any = await runInAiCall(scope, () => otherFiles(app).copyToLibrary(app.project(pid), systemAccess(pid), { id: `forms:production:${asset}`, visibility: 'private' }))
  assert.equal(priv.visibility, 'private')
  const approved: any = await runInAiCall({ ...scope, floorApproved: true }, () => otherFiles(app).copyToLibrary(app.project(pid), systemAccess(pid), { id: `forms:production:${asset}`, visibility: 'library' }))
  assert.equal(approved.visibility, 'library')
})

test('hardening: at most two ZIP downloads per project at once', async () => {
  const id = (await call('GET', `${F}?source=forms`)).json.files[0].id
  const svc = otherFiles(app)
  const a = await svc.zip(app.project(pid), systemAccess(pid), [id])
  const b = await svc.zip(app.project(pid), systemAccess(pid), [id])
  await assert.rejects(svc.zip(app.project(pid), systemAccess(pid), [id]), (e: any) => e.code === 'zip_busy' && e.status === 429)
  for await (const _ of a.stream) { /* drain */ }
  const c = await svc.zip(app.project(pid), systemAccess(pid), [id])
  await b.stream.return(undefined)
  for await (const _ of c.stream) { /* drain */ }
  const d = await svc.zip(app.project(pid), systemAccess(pid), [id])
  for await (const _ of d.stream) { /* drain */ }
})
