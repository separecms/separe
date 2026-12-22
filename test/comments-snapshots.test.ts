// TES-538: comments travel with project snapshots and Copy to another server, and never with exports. A snapshot holds
// each dataset's comments next to its documents (only those of the captured documents); a restore replaces the comments
// of the restored documents (by id, type and creation time) and skips the rest; a restore of selected documents touches
// only theirs; restoring into another dataset gives new ids; authors stay user ids ("Former member" where the server
// does not know them); restored while the module is off, they stay hidden until it is on; the safety snapshot undoes a
// restore; snapshots without comments (older ones) leave comments alone. Runs on SQLite and on Postgres (npm run test:pg).
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { serve } from '@hono/node-server'
import { hostedApp, seedProject, tmp, SCHEMA, chunks } from './dataops-helpers.ts'
import { comments, FORMER_MEMBER, FORMER_ID } from '../src/comments/service.ts'
import { dataops } from '../src/dataops/service.ts'
import { setInstanceModules, onlyModules } from '../src/modules.ts'
import { createHttpApp } from '../src/server/http.ts'
import { readTarToMap } from '../src/dataops/tar.ts'
import type { App } from '../src/server/context.ts'
import type { Ctx } from '../src/content/types.ts'
import type { User } from '../src/store/types.ts'

// The remote Separe listens on localhost: private target addresses need the opt-in (TES-212); target secrets a key.
process.env.SEPARE_ALLOW_PRIVATE_NETWORK = '1'
process.env.SEPARE_SECRET_KEY ??= 'comments-snapshots-key-0123456789'

const dirs: string[] = []
const closers: (() => unknown)[] = []
const mk = (p: string) => { const d = tmp(p); dirs.push(d); return d }
after(async () => { for (const c of closers) await c(); for (const d of dirs) rmSync(d, { recursive: true, force: true }) })

/** The data-ops schema with comments on posts and authors. */
const WITH_COMMENTS = { types: SCHEMA.types.map((t) => (t.name === 'post' || t.name === 'author' ? { ...t, options: { comments: true } } : t)) }

async function commentedProject(app: App, id?: string) {
  const { project, ds } = await seedProject(app, { id })
  app.schemas.save(project.id, WITH_COMMENTS as never, { via: 'code', author: 'test', force: true })
  setInstanceModules(app, onlyModules(['workspace.comments']), { replace: true })
  return { project: app.project(project.id), ds }
}
function person(app: App, projectId: string, email: string, role: 'editor' | 'admin' = 'editor'): User {
  const u = app.admin.createUser({ email, name: email.split('@')[0], status: 'active' })
  app.admin.setMember(projectId, u.id, role)
  return app.admin.userById(u.id)!
}
const ctxOf = (app: App, projectId: string, dataset: string, user: User): Ctx => {
  const project = app.project(projectId)
  return { project, ds: app.dataset(project, dataset), access: app.identity.userAccess(projectId, user)! } as Ctx
}
type Row = Record<string, string | null>
const rowsOf = (app: App, datasetId: string): Row[] => app.admin.db.prepare('SELECT * FROM comments WHERE dataset_id = ? ORDER BY id').all(datasetId) as Row[]
const portable = (rows: Row[]) => rows.map(({ project_id: _p, dataset_id: _d, ...r }) => r)

test('a snapshot holds the comments of its documents; a restore brings them back and replaces newer ones', async () => {
  const app = hostedApp(mk('cs-snap'))
  const { project, ds } = await commentedProject(app)
  const ada = person(app, project.id, 'ada@snap.test', 'admin')
  const bob = person(app, project.id, 'bob@snap.test')
  const svc = comments(app)
  const as = (u: User) => ctxOf(app, project.id, 'production', u)

  // A resolved thread with a reply and a mention, a trashed comment, a thread on a draft-only document, and a first
  // comment purged by an admin while its reply lives (the placeholder).
  const t1 = svc.add(as(ada), { documentId: 'post-1', body: `Check the intro, <@${bob.id}>`, anchor: { field: 'title' } }, { emails: false })
  svc.add(as(bob), { threadId: t1.comment.id, body: 'Done' }, { emails: false })
  svc.resolve(as(ada), t1.comment.id, true)
  const gone = svc.add(as(bob), { documentId: 'post-2', body: 'A typo here' }, { emails: false })
  svc.trash(as(bob), gone.comment.id)
  svc.add(as(bob), { documentId: 'post-3', body: 'Draft only' }, { emails: false })
  const root = svc.add(as(bob), { documentId: 'post-2', body: 'Secret first comment' }, { emails: false })
  svc.add(as(ada), { threadId: root.comment.id, body: 'A reply that stays' }, { emails: false })
  svc.trash(as(ada), root.comment.id)
  svc.purge(as(ada), root.comment.id)
  // The staging dataset has none.
  const before = portable(rowsOf(app, ds.id))
  assert.equal(before.length, 6)
  const notifications = Number((app.admin.db.prepare('SELECT COUNT(*) AS n FROM comment_notifications').get() as { n: number }).n)

  const ops = dataops(app)
  const snap = await ops.snapshots.create(project.id, { label: 'with comments' })
  const m = await ops.snapshots.manifest(project.id, snap.id)
  const prod = m.datasets.find((d) => d.name === 'production')!
  assert.equal(prod.comments?.count, 6)
  assert.match(prod.comments!.key!, new RegExp(`^snapshots/${snap.id}/production\\.comments\\.ndjson`))
  assert.deepEqual(m.datasets.find((d) => d.name === 'staging')!.comments, { count: 0 }, 'no file without comments')
  const files = readdirSync(join(ops.snapshots.localRoot(project.id), 'snapshots', snap.id))
  assert.ok(files.some((f) => f.startsWith('production.comments.ndjson')), files.join(', '))
  const stored = await ops.snapshots.datasetComments(ops.snapshots.open(project.id).target, m, 'production')
  assert.equal(stored!.length, 6)
  assert.ok(stored!.every((r) => !('project_id' in (r as object)) && !('dataset_id' in (r as object))), 'portable: no project or dataset ids')
  assert.equal((stored as Row[]).find((r) => r.id === root.comment.id)!.body, '', 'a purged text stays purged')

  // After the snapshot: a new comment on a restored document, an edit, a restore from the Trash.
  const later = svc.add(as(ada), { documentId: 'post-1', body: 'Written after the snapshot' }, { emails: false })
  svc.edit(as(ada), t1.comment.id, { body: 'Edited after the snapshot' })
  svc.restore(as(bob), gone.comment.id)

  const dry = await ops.restore(project.id, snap.id, { author: 'test', dryRun: true })
  assert.deepEqual(dry.datasets.find((d) => d.dataset === 'production')!.comments, { restored: 6, skipped: 0, removed: 1 })
  assert.deepEqual(dry.datasets.find((d) => d.dataset === 'staging')!.comments, { restored: 0, skipped: 0, removed: 0 })
  assert.equal(rowsOf(app, ds.id).length, 7, 'a dry run writes nothing')

  const real = await ops.restore(project.id, snap.id, { author: 'test' })
  assert.deepEqual(real.datasets.find((d) => d.dataset === 'production')!.comments, { restored: 6, skipped: 0, removed: 1 })
  assert.deepEqual(portable(rowsOf(app, ds.id)), before, 'the comments are as they were, ids and all')
  assert.equal(Number((app.admin.db.prepare('SELECT COUNT(*) AS n FROM comment_notifications').get() as { n: number }).n), notifications, 'kept comments keep their notifications; nothing new is notified')
  const listed = svc.list(as(ada), { documentId: 'post-1', status: 'all' }) as { threads: any[] }
  assert.equal(listed.threads[0].status, 'resolved')
  assert.equal(listed.threads[0].comments[0].body, `Check the intro, <@${bob.id}>`)
  assert.deepEqual(listed.threads[0].anchor, { field: 'title' })
  const trash = svc.list(as(ada), { trashed: true }) as { trashed: any[] }
  assert.deepEqual(trash.trashed.map((c) => c.id), [gone.comment.id], 'the purged placeholder is not in the Trash')
  const post2 = svc.list(as(ada), { documentId: 'post-2' }) as { threads: any[] }
  assert.equal(post2.threads[0].comments[0].body, '', 'the placeholder')
  assert.equal(post2.threads[0].comments[1].body, 'A reply that stays')

  // The safety snapshot taken before the restore undoes it: the later comment comes back.
  await ops.restore(project.id, real.safetySnapshot!, { author: 'test' })
  assert.ok(rowsOf(app, ds.id).some((r) => r.id === later.comment.id))
  assert.equal(rowsOf(app, ds.id).find((r) => r.id === t1.comment.id)!.body, 'Edited after the snapshot')

  // Selected documents: only their comments are replaced.
  await ops.restore(project.id, snap.id, { author: 'test', ids: ['post-2'] })
  const now = rowsOf(app, ds.id)
  assert.ok(now.some((r) => r.id === later.comment.id), 'post-1 is not restored: its comments stay')
  assert.equal(now.find((r) => r.id === t1.comment.id)!.body, 'Edited after the snapshot')
  assert.equal(now.find((r) => r.id === gone.comment.id)!.deleted_at !== null, true, 'post-2 is: the comment is back in the Trash')
})

test('restore rules: another dataset gets new ids, a document not restored loses nothing, older snapshots leave comments alone', async () => {
  const app = hostedApp(mk('cs-rules'))
  const { project, ds } = await commentedProject(app)
  const ada = person(app, project.id, 'ada@rules.test', 'admin')
  const svc = comments(app)
  const as = ctxOf(app, project.id, 'production', ada)
  const first = svc.add(as, { documentId: 'post-1', body: 'Root' }, { emails: false })
  svc.add(as, { threadId: first.comment.id, body: 'Reply' }, { emails: false })
  svc.add(as, { documentId: 'post-1-sk', body: 'On the translation' }, { emails: false })
  const ops = dataops(app)
  const snap = await ops.snapshots.create(project.id, { datasets: ['production'] })

  // Into another dataset: the ids are taken in production, so the copies get new ones and keep their threads.
  const into = await ops.restore(project.id, snap.id, { author: 'test', mapDatasets: { production: 'restore-check' } })
  assert.deepEqual(into.datasets[0].comments, { restored: 3, skipped: 0, removed: 0 })
  const check = app.admin.dataset(project.id, 'restore-check')!
  const copies = rowsOf(app, check.id)
  assert.equal(copies.length, 3)
  assert.ok(copies.every((r) => r.project_id === project.id && !rowsOf(app, ds.id).some((o) => o.id === r.id)), 'new ids')
  const root = copies.find((r) => r.body === 'Root')!
  assert.equal(root.thread_id, root.id)
  assert.equal(copies.find((r) => r.body === 'Reply')!.thread_id, root.id, 'the reply follows its thread')
  assert.equal(rowsOf(app, ds.id).length, 3, 'production keeps its own')
  const checkCtx = ctxOf(app, project.id, 'restore-check', ada)
  assert.equal((svc.list(checkCtx, { documentId: 'post-1' }) as { threads: any[] }).threads[0].comments.length, 2)

  // A document in the Trash at snapshot time is not in it; its comments are (so nothing is lost), and a restore leaves
  // the ones in the dataset with the document in the Trash.
  app.content.mutate({ ...as, access: as.access }, [{ delete: { id: 'post-1-sk' } }])
  assert.equal(rowsOf(app, ds.id).filter((r) => r.document_id === 'post-1-sk').length, 1, 'the Trash keeps them')
  const without = await ops.snapshots.create(project.id, { datasets: ['production'] })
  assert.equal((await ops.snapshots.manifest(project.id, without.id)).datasets[0].comments?.count, 3, 'those of a document in the Trash too: a safety snapshot keeps everything')
  await ops.restore(project.id, without.id, { author: 'test' })
  assert.equal(rowsOf(app, ds.id).filter((r) => r.document_id === 'post-1-sk').length, 1, 'a restore leaves the comments of a document in the Trash alone')

  // The service skips comments whose document is not among the restored ones, or is another document now.
  const records = portable(rowsOf(app, ds.id))
  const docs = [...app.store.load(ds).values()]
  const noPost1 = docs.filter((d) => d._id !== 'post-1')
  assert.deepEqual(svc.restoreSnapshot(project.id, ds, docs, records, { before: docs, trusted: true, dryRun: true }), { restored: 2, skipped: 1, removed: 0 }, 'the translation is in the Trash, not among the documents')
  assert.deepEqual(svc.restoreSnapshot(project.id, ds, noPost1, records, { before: docs, trusted: true, dryRun: true }), { restored: 0, skipped: 3, removed: 0 })
  assert.deepEqual(svc.restoreSnapshot(project.id, ds, docs, records, { before: docs, trusted: true, only: new Set(['post-1']), dryRun: true }), { restored: 2, skipped: 0, removed: 0 }, 'selected documents: the others are neither skipped nor touched')
  const reborn = docs.map((d) => (d._id === 'post-1' ? { ...d, _createdAt: '2020-01-01T00:00:00.000Z' } : d))
  assert.equal(svc.restoreSnapshot(project.id, ds, reborn, records, { before: docs, trusted: true, dryRun: true }).skipped, 3, 'the same id with another creation time is another document')
  assert.equal(svc.restoreSnapshot(project.id, ds, docs, [...records, { id: '../x' }, null, 'junk'], { before: docs, trusted: true, dryRun: true }).skipped, 4, 'records that are not comments are skipped')
  const orphan = records.filter((r) => r.body === 'Reply')
  assert.deepEqual(svc.restoreSnapshot(project.id, ds, docs, orphan, { before: docs, trusted: true, dryRun: true }), { restored: 0, skipped: 1, removed: 2 }, 'a reply without its first comment is skipped')

  // A snapshot without comments (made before 0.77) leaves the comments as they are.
  const target = ops.snapshots.open(project.id).target
  const m = await ops.snapshots.manifest(project.id, without.id)
  const old = { ...m, datasets: m.datasets.map(({ comments: _c, ...d }) => d) }
  await target.put(`snapshots/${without.id}/manifest.json`, Buffer.from(JSON.stringify(old)))
  svc.add(as, { documentId: 'post-1', body: 'Kept by an old snapshot' }, { emails: false })
  const legacy = await ops.restore(project.id, without.id, { author: 'test' })
  assert.equal(legacy.datasets[0].comments, undefined)
  assert.ok(rowsOf(app, ds.id).some((r) => r.body === 'Kept by an old snapshot'))
})

test('restored while the module is off: kept and hidden; authors the server does not know are "Former member"', async () => {
  const app = hostedApp(mk('cs-off'))
  const { project, ds } = await commentedProject(app)
  const ada = person(app, project.id, 'ada@off.test', 'admin')
  const svc = comments(app)
  const as = ctxOf(app, project.id, 'production', ada)
  svc.add(as, { documentId: 'post-1', body: 'Hello' }, { emails: false })
  const ops = dataops(app)
  const snap = await ops.snapshots.create(project.id, { datasets: ['production'] })
  app.admin.db.prepare('DELETE FROM comments').run()
  setInstanceModules(app, onlyModules([]), { replace: true })
  assert.equal(svc.enabled(project.id), false)
  const r = await ops.restore(project.id, snap.id, { author: 'test' })
  assert.equal(r.datasets[0].comments?.restored, 1)
  assert.equal(rowsOf(app, ds.id).length, 1, 'restored with the module off')
  setInstanceModules(app, onlyModules(['workspace.comments']), { replace: true })
  const bob = person(app, project.id, 'bob@off.test', 'admin')
  app.admin.deleteUser(ada.id)
  const t = (svc.list(ctxOf(app, project.id, 'production', bob), { documentId: 'post-1' }) as { threads: any[] }).threads[0]
  assert.deepEqual([t.comments[0].body, t.comments[0].author.name, t.comments[0].author.former], ['Hello', FORMER_MEMBER, true])
})

test('exports never hold comments: a dataset export, a project export, a snapshot download and a CSV export', async () => {
  const app = hostedApp(mk('cs-export'))
  const { project } = await commentedProject(app)
  const ada = person(app, project.id, 'ada@export.test', 'admin')
  comments(app).add(ctxOf(app, project.id, 'production', ada), { documentId: 'post-1', body: 'NEVER-EXPORTED-COMMENT' }, { emails: false })
  const token = app.admin.createToken({ projectId: project.id, label: 'admin', permissions: ['admin'] }).secret
  const http = createHttpApp(app)
  const call = (method: string, path: string, body?: unknown) => http.request(`http://cms.test${path}`, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined })
  const tarText = async (res: Response) => {
    assert.equal(res.status, 200, await res.clone().text())
    const files = await readTarToMap(chunks(new Uint8Array(await res.arrayBuffer())))
    assert.ok(files.size > 0)
    return [...files.entries()].map(([name, b]) => `${name}\n${Buffer.from(b).toString('utf8')}`).join('\n')
  }
  for (const text of [
    await tarText(await call('GET', `/v1/projects/${project.id}/export?dataset=production`)),
    await tarText(await call('GET', `/v1/projects/${project.id}/export`)),
  ]) {
    assert.ok(text.includes('post-1'), 'the documents are there')
    assert.ok(!text.includes('NEVER-EXPORTED-COMMENT') && !text.includes('cmt_'), 'the comments are not')
  }
  const snap = await dataops(app).snapshots.create(project.id, {})
  const download = await tarText(await call('GET', `/v1/projects/${project.id}/snapshots/${snap.id}/download`))
  assert.ok(download.includes('post-1') && !download.includes('NEVER-EXPORTED-COMMENT') && !download.includes('comments.ndjson'), 'a snapshot downloaded as an export has no comments')
  const view = await call('PUT', `/v1/views/documents/cs-posts?scope=project:${project.id}&dataset=production`, { type: 'post', name: 'Posts', kind: 'table' })
  assert.ok(view.status < 300, await view.text())
  const csv = await call('POST', `/v1/projects/${project.id}/datasets/production/views/cs-posts/export`, { allFields: true })
  const out = await csv.text()
  assert.equal(csv.status, 200, out)
  assert.ok(out.includes('First') && !out.includes('NEVER-EXPORTED-COMMENT'))
})

test('Copy to another server: the comments go with the documents, replace those of the copied documents there, and survive a module that is off', async () => {
  const prod = hostedApp(mk('cs-prod'), 'http://prod.test')
  const prodProject = prod.admin.createProject({ id: 'liveprod', name: 'Production site' })
  const prodToken = prod.admin.createToken({ projectId: prodProject.id, label: 'deploy', permissions: ['admin'] }).secret
  const server = serve({ fetch: createHttpApp(prod).fetch, port: 0, hostname: '127.0.0.1' })
  await new Promise((r) => server.once('listening', r))
  closers.push(() => new Promise((r) => server.close(() => r(undefined))))
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`

  const local = hostedApp(mk('cs-local'))
  const { project } = await commentedProject(local)
  const ada = person(local, project.id, 'ada@local.test', 'admin')
  const svc = comments(local)
  const as = ctxOf(local, project.id, 'production', ada)
  const t = svc.add(as, { documentId: 'post-1', body: 'Ship it?' }, { emails: false })
  svc.add(as, { threadId: t.comment.id, body: 'Yes' }, { emails: false })
  svc.resolve(as, t.comment.id, true)
  const ops = dataops(local)
  ops.createTarget(project.id, { name: 'prod', kind: 'separe', config: { url, projectId: 'liveprod', token: prodToken } })

  // The module is off on the target (the default): the comments are copied anyway, and hidden.
  const dry = await ops.copyToServer(project.id, 'prod', { dryRun: true })
  assert.deepEqual(dry.remote.datasets.find((d: any) => d.dataset === 'production').comments, { restored: 2, skipped: 0, removed: 0 })
  const first = await ops.copyToServer(project.id, 'prod', {})
  assert.equal(first.remote.datasets.find((d: any) => d.dataset === 'production').comments.restored, 2)
  const pds = prod.admin.dataset('liveprod', 'production')!
  const there = rowsOf(prod, pds.id)
  assert.equal(there.length, 2)
  // The other server did not sign the file: authors who are not members there are "Former member" (FORMER_ID), not ids.
  assert.ok(there.every((r) => r.project_id === 'liveprod' && r.author_id === FORMER_ID && r.author_kind === 'user'), 'no author is taken on the file\'s word')
  assert.equal(there.find((r) => r.id === t.comment.id)!.resolved_by, FORMER_ID)
  const sent = rowsOf(local, local.admin.dataset(project.id, 'production')!.id)
  assert.deepEqual(there.map((r) => [r.id, r.thread_id, r.body]).sort(), sent.map((r) => [r.id, r.thread_id, r.body]).sort(), 'the same comments and threads')

  // With the module on there, they show; the author is not a user of that server: "Former member", no email.
  setInstanceModules(prod, onlyModules(['workspace.comments']), { replace: true })
  const get = async (path: string) => { const r = await fetch(`${url}${path}`, { headers: { authorization: `Bearer ${prodToken}` } }); return { status: r.status, json: await r.json() as any } }
  const listed = await get('/p/liveprod/v1/comments/production?documentId=post-1&status=all')
  assert.equal(listed.status, 200, JSON.stringify(listed.json))
  const c0 = listed.json.threads[0].comments[0]
  assert.deepEqual([c0.body, c0.author.name, c0.author.former, listed.json.threads[0].status, listed.json.threads[0].resolved.by.name], ['Ship it?', FORMER_MEMBER, true, 'resolved', FORMER_MEMBER])
  assert.ok(!('email' in c0.author))

  // A comment written there, on a copied document, is replaced by the next copy (as the document is); comments of
  // documents the copy does not send stay. Copy follows what it does with documents: the copied ones are replaced.
  const post = await fetch(`${url}/p/liveprod/v1/comments/production`, { method: 'POST', headers: { authorization: `Bearer ${prodToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ documentId: 'post-1', body: 'Written on production' }) })
  assert.equal(post.status, 201, await post.text())
  svc.add(as, { documentId: 'post-2', body: 'New locally' }, { emails: false })
  const second = await ops.copyToServer(project.id, 'prod', { datasets: ['production'] })
  assert.deepEqual(second.remote.datasets[0].comments, { restored: 3, skipped: 0, removed: 1 })
  const after2 = rowsOf(prod, pds.id)
  assert.deepEqual(after2.map((r) => r.body).sort(), ['New locally', 'Ship it?', 'Yes'])
  // The remote's safety snapshot holds the comment the copy replaced.
  const safety = second.remote.safetySnapshot as string
  const sm = await dataops(prod).snapshots.manifest('liveprod', safety)
  assert.equal(sm.datasets.find((d) => d.name === 'production')!.comments?.count, 3)

  // A document in the Trash on the other server keeps its newer comments through a copy that brings it back.
  const note = await fetch(`${url}/p/liveprod/v1/comments/production`, { method: 'POST', headers: { authorization: `Bearer ${prodToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ documentId: 'post-2', body: 'Prod note on post-2' }) })
  assert.equal(note.status, 201, await note.text())
  const del = await fetch(`${url}/p/liveprod/v1/data/mutate/production`, { method: 'POST', headers: { authorization: `Bearer ${prodToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ mutations: [{ delete: { id: 'post-2' } }, { delete: { id: 'drafts.post-2' } }] }) })
  assert.equal(del.status, 200, await del.text())
  const third = await ops.copyToServer(project.id, 'prod', { datasets: ['production'] })
  assert.equal(third.remote.datasets[0].comments.removed, 0)
  assert.deepEqual(rowsOf(prod, pds.id).filter((r) => r.document_id === 'post-2').map((r) => r.body).sort(), ['New locally', 'Prod note on post-2'])
})
