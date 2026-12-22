// TES-538 review: what the first version of comments in snapshots got wrong, each case once.
//   1. A restore never touches the comments of a document in the Trash (full restore, a restore of some documents;
//      Copy to another server is in comments-snapshots.test.ts), and a snapshot holds them, so the safety snapshot
//      keeps everything a restore removes.
//   2. Comment writes answer 409 dataset_frozen while a dataset is frozen: by hand, and while a restore runs.
//   3. A comments file is checked record by record: mentions, anchor, agent tag, times, text length; bad ones are
//      skipped and never stored.
//   4. Only a file this server signed for this project keeps author ids: a forged author or mention, and future times
//      that would lock a person out of commenting, do not get through.
//   5. "Delete forever" holds against a later restore.
//   6. One unreadable comments file leaves that dataset's comments as they are, with a warning; the restore goes on.
//   And: snapshot sizes count the comments file; a restore of some documents counts only their records as skipped;
//   counts take a POST body, 500 ids at most, and the Studio asks in chunks that fail on their own; a non-admin token
//   cannot purge over MCP.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { rmSync } from 'node:fs'
import { hostedApp, seedProject, tmp, SCHEMA } from './dataops-helpers.ts'
import { securityHarness } from './security-helpers.ts'
import { comments, COMMENT_LIMITS, FORMER_ID, FORMER_MEMBER } from '../src/comments/service.ts'
import { dataops } from '../src/dataops/service.ts'
import { rowFromManifest } from '../src/dataops/snapshots.ts'
import { setInstanceModules, onlyModules } from '../src/modules.ts'
import { setFrozen } from '../src/content/freeze.ts'
import { compressBuffer } from '../src/backups/codec.ts'
import { countChunks, countsInChunks } from '../admin/src/lib/comment-counts.ts'
import type { App } from '../src/server/context.ts'
import type { Ctx } from '../src/content/types.ts'
import type { User } from '../src/store/types.ts'

process.env.SEPARE_SECRET_KEY ??= 'comments-snapshots-key-0123456789'
const dirs: string[] = []
const mk = (p: string) => { const d = tmp(p); dirs.push(d); return d }
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }) })
const WITH_COMMENTS = { types: SCHEMA.types.map((t) => (t.name === 'post' || t.name === 'author' ? { ...t, options: { comments: true } } : t)) }
type Row = Record<string, any>

async function setup(name: string) {
  const app = hostedApp(mk(name))
  const { project, ds } = await seedProject(app)
  app.schemas.save(project.id, WITH_COMMENTS as never, { via: 'code', author: 'test', force: true })
  setInstanceModules(app, onlyModules(['workspace.comments']), { replace: true })
  const person = (email: string, role: 'editor' | 'admin' = 'editor'): User => {
    const u = app.admin.createUser({ email, name: email.split('@')[0], status: 'active' })
    app.admin.setMember(project.id, u.id, role)
    return app.admin.userById(u.id)!
  }
  const ctx = (u: User, dataset = 'production'): Ctx => { const p = app.project(project.id); return { project: p, ds: app.dataset(p, dataset), access: app.identity.userAccess(project.id, u)! } as Ctx }
  const rows = (): Row[] => app.admin.db.prepare('SELECT * FROM comments WHERE dataset_id = ? ORDER BY id').all(ds.id) as Row[]
  return { app, project, ds, person, ctx, rows, svc: comments(app), ops: dataops(app) }
}
/** Rewrites a snapshot's comments file as someone with a target's credentials could (the checksum fits, the signature does not). */
async function plant(app: App, projectId: string, snapId: string, change: (records: Row[]) => Row[]) {
  const ops = dataops(app)
  const target = ops.snapshots.open(projectId).target
  const m = await ops.snapshots.manifest(projectId, snapId)
  const d = m.datasets.find((x) => x.name === 'production')!
  const next = change((await ops.snapshots.datasetComments(target, m, 'production')) as Row[])
  const nd = Buffer.from(next.map((x) => JSON.stringify(x)).join('\n') + '\n')
  await target.put(d.comments!.key!, await compressBuffer(d.compression ?? 'gzip', nd))
  d.comments!.sha256 = createHash('sha256').update(nd).digest('hex')
  d.comments!.count = next.length
  await target.put(`snapshots/${snapId}/manifest.json`, Buffer.from(JSON.stringify(m)))
}

test('1: a restore leaves the comments of a document in the Trash alone, and the safety snapshot holds them', async () => {
  const { app, project, person, ctx, rows, svc, ops } = await setup('rv1')
  const ada = person('ada@rv1.test', 'admin')
  const old = svc.add(ctx(ada), { documentId: 'post-1-sk', body: 'Before the snapshot' }, { emails: false })
  const snap = await ops.snapshots.create(project.id, { datasets: ['production'] })
  const newer = svc.add(ctx(ada), { documentId: 'post-1-sk', body: 'Written after the snapshot' }, { emails: false })
  app.content.mutate(ctx(ada), [{ delete: { id: 'post-1-sk' } }]) // into the Trash, with its comments
  const res = await ops.restore(project.id, snap.id, { author: 'test' })
  assert.ok(rows().some((r) => r.id === newer.comment.id), 'the newer comment is kept')
  assert.ok(rows().some((r) => r.id === old.comment.id))
  assert.equal(res.datasets[0].comments!.removed, 0)
  // The restored document shows both: it is the same document (id, type, creation time).
  assert.deepEqual((svc.list(ctx(ada), { documentId: 'post-1-sk' }) as any).threads.map((t: any) => t.comments[0].body), ['Before the snapshot', 'Written after the snapshot'])
  // The safety snapshot held them while the document was in the Trash.
  const sm = await ops.snapshots.manifest(project.id, res.safetySnapshot!)
  const held = await ops.snapshots.datasetComments(ops.snapshots.open(project.id).target, sm, 'production') as Row[]
  assert.ok(held.some((r) => r.id === newer.comment.id))

  // A restore of some documents: the same.
  const later = svc.add(ctx(ada), { documentId: 'post-1-sk', body: 'Third' }, { emails: false })
  app.content.mutate(ctx(ada), [{ delete: { id: 'post-1-sk' } }])
  const some = await ops.restore(project.id, snap.id, { author: 'test', ids: ['post-1-sk'] })
  assert.equal(some.datasets[0].comments!.removed, 0)
  assert.ok(rows().some((r) => r.id === later.comment.id))
  // A comment of a live document restored by ids is replaced (it was live before).
  const live = svc.add(ctx(ada), { documentId: 'post-1-sk', body: 'Live, newer than the snapshot' }, { emails: false })
  const again = await ops.restore(project.id, snap.id, { author: 'test', ids: ['post-1-sk'] })
  assert.equal(again.datasets[0].comments!.removed, 3, 'the three newer comments of the live document')
  assert.ok(!rows().some((r) => r.id === live.comment.id))
  const undo = await ops.restore(project.id, again.safetySnapshot!, { author: 'test', ids: ['post-1-sk'] })
  assert.equal(undo.datasets[0].comments!.restored, 4, 'the safety snapshot brings them back')
})

test('2: comment writes answer 409 dataset_frozen while the dataset is frozen, by hand and during a restore', async () => {
  const { app, project, person, ctx, rows, svc, ops } = await setup('rv2')
  const ada = person('ada@rv2.test', 'admin')
  const c = svc.add(ctx(ada), { documentId: 'post-1', body: 'Before the freeze' }, { emails: false })
  const gone = svc.add(ctx(ada), { documentId: 'post-1', body: 'Trashed before the freeze' }, { emails: false })
  svc.trash(ctx(ada), gone.comment.id)
  setFrozen(app.admin, project.id, 'production', { by: { kind: 'system', id: 'system', label: 'System' } })
  const frozen = (fn: () => unknown) => assert.throws(fn, (e: any) => e.status === 409 && e.code === 'dataset_frozen')
  frozen(() => svc.add(ctx(ada), { documentId: 'post-1', body: 'While frozen' }, { emails: false }))
  frozen(() => svc.add(ctx(ada), { documentId: 'post-1', body: 'A dry run too' }, { dryRun: true }))
  frozen(() => svc.edit(ctx(ada), c.comment.id, { body: 'Edited while frozen' }))
  frozen(() => svc.resolve(ctx(ada), c.comment.id, true))
  frozen(() => svc.trash(ctx(ada), c.comment.id))
  frozen(() => svc.restore(ctx(ada), gone.comment.id))
  frozen(() => svc.purge(ctx(ada), gone.comment.id))
  assert.ok(svc.list(ctx(ada), { documentId: 'post-1' }), 'reading goes on')
  setFrozen(app.admin, project.id, 'production', null)
  assert.ok(svc.add(ctx(ada), { documentId: 'post-1', body: 'After' }, { emails: false }).comment.id)

  // While a restore runs (between its safety snapshot and its comments step), a comment from elsewhere is refused, not lost.
  const snap = await ops.snapshots.create(project.id, { datasets: ['production'] })
  let settled = false
  const running = ops.restore(project.id, snap.id, { author: 'test' }).finally(() => { settled = true })
  while (!settled && !app.admin.dataset(project.id, 'production')!.frozen) await new Promise((r) => setImmediate(r))
  assert.ok(!settled, 'the restore froze the dataset while it ran')
  let refused: any
  try { svc.add(ctx(ada), { documentId: 'post-1', body: 'During the restore' }, { emails: false }) } catch (e) { refused = e }
  await running
  assert.equal(refused?.code, 'dataset_frozen')
  assert.ok(!rows().some((r) => r.body === 'During the restore'))
})

test('3: records are checked like writes; bad ones are skipped and never stored', async () => {
  const { app, project, person, ctx, rows, svc, ops } = await setup('rv3')
  const ada = person('ada@rv3.test', 'admin')
  for (let i = 0; i < 9; i++) svc.add(ctx(ada), { documentId: 'post-1', body: `Comment ${i}` }, { emails: false })
  const snap = await ops.snapshots.create(project.id, { datasets: ['production'] })
  const future = new Date(Date.now() + 864e5).toISOString()
  const bad: ((r: Row) => Row)[] = [
    (r) => ({ ...r, mentions: '{}' }),
    (r) => ({ ...r, mentions: JSON.stringify(Array.from({ length: 21 }, (_, i) => `usr_${i}`)) }),
    (r) => ({ ...r, anchor: JSON.stringify({ field: '../x' }) }),
    (r) => ({ ...r, anchor: JSON.stringify({ block: 'k1' }) }), // a block needs its field
    (r) => ({ ...r, agent: JSON.stringify({ via: 'mcp' }) }), // no label
    (r) => ({ ...r, deleted_at: 'yesterday', deleted_by: ada.id }),
    (r) => ({ ...r, created_at: future }),
    (r) => ({ ...r, body: 'x'.repeat(COMMENT_LIMITS.body + 1) }),
  ]
  await plant(app, project.id, snap.id, (recs) => recs.map((r, i) => (i < bad.length ? bad[i](r) : r)))
  const res = await ops.restore(project.id, snap.id, { author: 'test' })
  assert.deepEqual(res.datasets[0].comments, { restored: 1, skipped: 8, removed: 8 })
  assert.equal(rows().length, 1)
  assert.ok(svc.list(ctx(ada), {}), 'the dataset list still works')
  assert.ok(svc.list(ctx(ada), { trashed: true }), 'so does the Trash')
})

test('4: an unsigned file keeps no author: forged authors and mentions, and future times, do not get through', async () => {
  const { app, project, person, ctx, rows, svc, ops } = await setup('rv4')
  const ada = person('ada@rv4.test', 'admin')
  const boss = person('boss@rv4.test', 'admin')
  const eve = person('eve@rv4.test')
  svc.add(ctx(ada), { documentId: 'post-1', body: 'Seed' }, { emails: false })
  svc.add(ctx(ada), { documentId: 'post-2', body: 'Seed 2' }, { emails: false })
  const snap = await ops.snapshots.create(project.id, { datasets: ['production'] })
  const m = await ops.snapshots.manifest(project.id, snap.id)
  assert.match(m.datasets[0].comments!.hmac!, /^[a-f0-9]{64}$/, 'this server signs its files')

  // A forged author (a member: the boss), a mention that is not in the text, one of a non-member, and one in the text.
  const stranger = 'usr_notamember000000'
  await plant(app, project.id, snap.id, (recs) => recs.map((r) => (r.document_id === 'post-1'
    ? { ...r, author_id: boss.id, resolved_by: boss.id, resolved_at: r.created_at, body: `I approve, <@${eve.id}> <@${stranger}>`, mentions: JSON.stringify([eve.id, stranger, ada.id]) } : r)))
  await ops.restore(project.id, snap.id, { author: 'test' })
  const forged = rows().find((r) => r.document_id === 'post-1')!
  assert.deepEqual([forged.author_id, forged.resolved_by], [FORMER_ID, FORMER_ID])
  assert.deepEqual(JSON.parse(forged.mentions), [eve.id], 'only the member named in the text')
  const shown = (svc.list(ctx(boss), { documentId: 'post-1', status: 'all' }) as any).threads[0]
  assert.deepEqual([shown.comments[0].author.name, shown.comments[0].author.former, shown.comments[0].can.edit, shown.resolved.by.name], [FORMER_MEMBER, true, false, FORMER_MEMBER])
  assert.equal(rows().find((r) => r.document_id === 'post-2')!.author_id, FORMER_ID, 'an unsigned file keeps no author at all')

  // Future-dated comments by eve would lock her out of commenting: refused, and the rate limit ignores the future anyway.
  await plant(app, project.id, snap.id, (recs) => {
    const base = recs.find((r) => r.document_id === 'post-2')!
    return [...recs, ...Array.from({ length: 30 }, (_, i) => ({ ...base, id: `cmt_forged${i}`, thread_id: `cmt_forged${i}`, author_id: eve.id, created_at: '9999-01-01T00:00:00.000Z' }))]
  })
  const r2 = await ops.restore(project.id, snap.id, { author: 'test' })
  assert.equal(r2.datasets[0].comments!.skipped, 30)
  assert.ok(!rows().some((r) => r.id.startsWith('cmt_forged')))
  const ds = app.admin.dataset(project.id, 'production')!
  for (let i = 0; i < 30; i++) app.admin.db.prepare(`INSERT INTO comments (id, project_id, dataset_id, document_id, document_type, document_created_at, thread_id, body, mentions, author_kind, author_id, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(`cmt_ahead${i}`, project.id, ds.id, 'post-2', 'post', 'x', `cmt_ahead${i}`, 'ahead', '[]', 'user', eve.id, '9999-01-01T00:00:00.000Z')
  assert.ok(svc.add(ctx(eve), { documentId: 'post-2', body: 'I can still comment' }, { emails: false }).comment.id)

  // A file this server signed keeps the ids.
  const fresh = await ops.snapshots.create(project.id, { datasets: ['production'] })
  app.admin.db.prepare("DELETE FROM comments WHERE body = 'I can still comment'").run()
  await ops.restore(project.id, fresh.id, { author: 'test' })
  assert.equal(rows().find((r) => r.body === 'I can still comment')!.author_id, eve.id)
})

test('5: Delete forever holds against a later restore', async () => {
  const { project, person, ctx, rows, svc, ops } = await setup('rv5')
  const ada = person('ada@rv5.test', 'admin')
  const leaf = svc.add(ctx(ada), { documentId: 'post-1', body: 'PERSONAL DATA' }, { emails: false })
  const root = svc.add(ctx(ada), { documentId: 'post-2', body: 'PERSONAL ROOT' }, { emails: false })
  svc.add(ctx(ada), { threadId: root.comment.id, body: 'A reply' }, { emails: false })
  const snap = await ops.snapshots.create(project.id, { datasets: ['production'] })
  for (const c of [leaf, root]) { svc.trash(ctx(ada), c.comment.id); svc.purge(ctx(ada), c.comment.id) }
  const res = await ops.restore(project.id, snap.id, { author: 'test' })
  assert.ok(!rows().some((r) => r.body.includes('PERSONAL')), 'the purged text never comes back')
  assert.ok(!rows().some((r) => r.id === leaf.comment.id))
  const placeholder = rows().find((r) => r.id === root.comment.id)!
  assert.deepEqual([placeholder.body, placeholder.purged_at !== null, placeholder.deleted_at !== null], ['', true, true], 'a first comment stays its thread\'s placeholder')
  assert.equal(res.datasets[0].comments!.skipped, 1)
  assert.equal((svc.list(ctx(ada), { documentId: 'post-2' }) as any).threads[0].comments[1].body, 'A reply')
})

test('6: an unreadable comments file leaves that dataset\'s comments alone, with a warning; the documents are restored', async () => {
  const { app, project, person, ctx, rows, svc, ops } = await setup('rv6')
  const ada = person('ada@rv6.test', 'admin')
  svc.add(ctx(ada), { documentId: 'post-1', body: 'Kept' }, { emails: false })
  const snap = await ops.snapshots.create(project.id, { datasets: ['production'] })
  const m = await ops.snapshots.manifest(project.id, snap.id)
  await ops.snapshots.open(project.id).target.put(m.datasets[0].comments!.key!, Buffer.from('garbage'))
  svc.add(ctx(ada), { documentId: 'post-1', body: 'Newer' }, { emails: false })
  app.content.mutate(ctx(ada), [{ patch: { id: 'post-1', set: { title: 'Changed' } } }])
  const dry = await ops.restore(project.id, snap.id, { author: 'test', dryRun: true })
  assert.equal(dry.datasets[0].comments, undefined)
  assert.match(dry.warnings!.join(' '), /comments of production .* could not be read/)
  assert.ok(!/zstd|gzip|incorrect header|unexpected end/i.test(dry.warnings!.join(' ').replace(/\((gzip|zstd|none)\)/, '')), 'no raw codec error')
  const res = await ops.restore(project.id, snap.id, { author: 'test' })
  assert.equal(app.store.load(app.admin.dataset(project.id, 'production')!).get('post-1')!.title, 'First', 'the documents are restored')
  assert.ok(res.warnings!.length >= 1)
  assert.deepEqual(rows().map((r) => r.body).sort(), ['Kept', 'Newer'], 'the comments are as they were')
})

test('minor: snapshot sizes count the comments file; a restore of some documents counts only their skipped records', async () => {
  const { project, person, ctx, svc, ops } = await setup('rv7')
  const ada = person('ada@rv7.test', 'admin')
  svc.add(ctx(ada), { documentId: 'post-1', body: 'One' }, { emails: false })
  svc.add(ctx(ada), { documentId: 'post-2', body: 'Two' }, { emails: false })
  const snap = await ops.snapshots.create(project.id, { datasets: ['production'] })
  const m = await ops.snapshots.manifest(project.id, snap.id)
  const without = rowFromManifest({ ...m, datasets: m.datasets.map(({ comments: _c, ...d }) => d) }, 'local', project.id).summary.bytes
  assert.equal(rowFromManifest(m, 'local', project.id).summary.bytes - without, m.datasets[0].comments!.bytes)
  const some = await ops.restore(project.id, snap.id, { author: 'test', ids: ['post-1'], dryRun: true })
  assert.deepEqual(some.datasets[0].comments, { restored: 1, skipped: 0, removed: 0 }, 'post-2\'s record is neither restored nor skipped')
})

test('counts: 500 ids per request, POST bodies for long lists; the Studio asks in chunks that fail on their own', async () => {
  const h = await securityHarness()
  try {
    const schema = { types: [{ name: 'page', type: 'document', options: { comments: true }, fields: [{ name: 'title', type: 'string' }] }] }
    assert.equal((await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema } })).status, 200)
    setInstanceModules(h.app, onlyModules(['workspace.comments']), { replace: true })
    const C = `/p/${h.pid}/v1/comments/production`
    assert.equal((await h.call('POST', `/p/${h.pid}/v1/data/mutate/production`, { body: { mutations: [{ create: { _id: 'drafts.c1', _type: 'page', title: 'C' } }] } })).status, 200)
    assert.equal((await h.call('POST', C, { body: { documentId: 'c1', body: 'Counted' } })).status, 201)
    const ids = (n: number) => ['c1', ...Array.from({ length: n - 1 }, (_, i) => `doc-with-a-long-identifier-${String(i).padStart(4, '0')}`)]
    const at500 = await h.call('POST', `${C}/counts`, { body: { ids: ids(500) } })
    assert.deepEqual([at500.status, at500.json.counts.c1?.open], [200, 1], 'a body far beyond 8 KB of URL')
    assert.equal((await h.call('POST', `${C}/counts`, { body: { ids: ids(501) } })).json.error.code, 'too_large')
    assert.equal((await h.call('POST', `${C}/counts`, { body: { ids: 'c1' } })).status, 400)
    const reader = await h.token(['content:read'])
    assert.equal((await h.call('POST', `${C}/counts`, { token: reader, body: { ids: ['c1'] } })).json.error.code, 'comments_forbidden', 'a website token reads no counts')
    // The Studio's chunks: 500 → 1, 501 → 2, 1000 → 2; each chunk to the server, merged.
    assert.deepEqual([countChunks(ids(500)).length, countChunks(ids(501)).length, countChunks(ids(1000)).length], [1, 2, 2])
    assert.deepEqual(countChunks(ids(1000)).map((c) => c.length), [500, 500])
    const asked: number[] = []
    const viaServer = (chunk: string[]): Promise<Record<string, { open: number }>> => { asked.push(chunk.length); return h.call('POST', `${C}/counts`, { body: { ids: chunk } }).then((r) => { if (r.status !== 200) throw new Error(r.text); return r.json.counts }) }
    assert.equal((await countsInChunks(ids(1000), viaServer)).c1?.open, 1)
    assert.deepEqual(asked, [500, 500])
    // One chunk failing hides only its own documents.
    const half = await countsInChunks(['a', 'b', 'c'], async (chunk) => { if (chunk[0] === 'a') throw new Error('down'); return Object.fromEntries(chunk.map((x) => [x, 1])) }, 1)
    assert.deepEqual(half, { b: 1, c: 1 })
    await assert.rejects(countsInChunks(['a'], async () => { throw new Error('all down') }), /all down/)
  } finally { h.cleanup() }
})

test('MCP: no token deletes a trashed comment for good (TES-856: Studio only, no purge_deleted_document tool); an admin in the Studio does', async () => {
  const h = await securityHarness()
  try {
    const schema = { types: [{ name: 'page', type: 'document', options: { comments: true }, fields: [{ name: 'title', type: 'string' }] }] }
    assert.equal((await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema } })).status, 200)
    setInstanceModules(h.app, onlyModules(['workspace.comments']), { replace: true })
    assert.equal((await h.call('POST', `/p/${h.pid}/v1/data/mutate/production`, { body: { mutations: [{ create: { _id: 'drafts.m1', _type: 'page', title: 'M' } }] } })).status, 200)
    const writer = await h.token(['content:read', 'content:write'])
    const rpc = async (token: string, method: string, params?: unknown) => (await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) } })).json
    const call = (token: string, name: string, args: unknown) => rpc(token, 'tools/call', { name, arguments: args })
    const added = await call(writer, 'add_comment', { documentId: 'm1', body: 'Mine' })
    const id = (added.result.structuredContent ?? JSON.parse(added.result.content[0].text)).comment.id
    assert.equal((await call(writer, 'delete_comment', { id })).result.isError ?? false, false)
    assert.ok(!((await rpc(writer, 'tools/list')).result.tools as { name: string }[]).some((t) => t.name === 'purge_deleted_document'), 'deleting for good is Studio only: no tool')
    const listed = await call(writer, 'list_deleted_documents', { kind: 'comments' })
    assert.deepEqual((listed.result.structuredContent ?? JSON.parse(listed.result.content[0].text)).items.map((i: { id: string }) => i.id), [id], 'TES-649: in the one Trash')
    const tried = await call(writer, 'purge_deleted_document', { kind: 'comments', id, confirm: true })
    assert.equal(tried.error?.data?.code, 'unknown_tool', JSON.stringify(tried).slice(0, 300))
    const purgePath = `/p/${h.pid}/v1/trash/production/purge`
    const count = () => Number((h.app.admin.db.prepare('SELECT COUNT(*) AS n FROM comments WHERE id = ?').get(id) as { n: number }).n)
    // An admin agent through call_api, or its token over HTTP: refused with the Studio address.
    const admin = await h.token(['admin'])
    const viaApi = await call(admin, 'call_api', { method: 'POST', path: purgePath, body: { kind: 'comments', id }, confirm: true })
    assert.equal(JSON.parse(viaApi.result.content[0].text).error.code, 'studio_only', JSON.stringify(viaApi).slice(0, 300))
    const viaHttp = await h.call('POST', purgePath, { token: writer, body: { kind: 'comments', id } })
    assert.equal(viaHttp.status, 403, viaHttp.text)
    assert.equal(count(), 1, 'still there, in the Trash')
    // The owner in the Studio deletes it for good.
    assert.equal((await h.call('POST', purgePath, { body: { kind: 'comments', id } })).status, 200)
    assert.equal(count(), 0)
  } finally { h.cleanup() }
})
