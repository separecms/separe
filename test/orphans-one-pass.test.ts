// The orphans scan reads the stored content once for all its candidates and lets other requests run between the pages.
// Its answer is the one the check of each single file gives, and a file that is used again after the scan stays.
import './all-modules.ts'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { securityHarness } from './security-helpers.ts'
import { stmt } from '../src/store/sqlite/db.ts'
import { heldAnywhere, holdersOfHashes } from '../src/files/holders.ts'
import { ORPHAN_MIN_AGE_MS, runQueuedScans, scanOrphans } from '../src/files/orphans.ts'
import { privateBlobKey } from '../src/forms/signed.ts'
import { sha256 } from '../src/lib/ids.ts'

const h = await securityHarness()
after(() => h.cleanup())
const { app, call, pid } = h
const V = `/v1/projects/${pid}`
const hash = (name: string) => sha256(name).slice(0, 40)
const old = (Date.now() - ORPHAN_MIN_AGE_MS - 3600_000) / 1000
const blob = (name: string) => {
  const p = join(h.dir, 'blobs', privateBlobKey(pid, `${hash(name)}.pdf`))
  mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, name); utimesSync(p, old, old)
  return p
}
const names = (r: { orphans: { key: string }[] }) => r.orphans.map((o) => o.key.split('/').at(-1)!.slice(0, 40)).sort()
const mutate = async (mutations: unknown[], token?: string) => { const r = await call('POST', `/p/${pid}/v1/data/mutate/production`, { token, body: { mutations } }); assert.equal(r.status, 200, r.text) }

test('one pass finds what the check of each hash finds, in every place, and names the same place', async () => {
  const deployed = await call('POST', `${V}/schema/deploy`, { body: { schema: { types: [{ name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } } })
  assert.equal(deployed.status, 200, deployed.text)
  const editor = await h.token(['content:read', 'content:write', 'content:publish'])
  // Many documents, so a table takes several pages.
  await mutate(Array.from({ length: 180 }, (_, i) => ({ create: { _id: `p${i}`, _type: 'page', title: `Page ${i}` } })))
  await mutate([
    { create: { _id: 'live', _type: 'page', title: `file ${hash('document')}.pdf` } },
    { create: { _id: 'upper', _type: 'page', title: hash('upper case').toUpperCase() } },
    { create: { _id: 'longer', _type: 'page', title: `abc${hash('inside a longer run')}def0123456789` } },
    { create: { _id: 'two', _type: 'page', title: `${hash('first of two')}${hash('second of two')}` } },
    { create: { _id: 'was', _type: 'page', title: hash('history') } },
    { create: { _id: 'gone', _type: 'page', title: hash('trash') } },
  ])
  await mutate([{ patch: { id: 'was', set: { title: 'empty' } } }], editor)
  assert.equal((await call('POST', `/p/${pid}/v1/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.delete', publishedId: 'gone' }] } })).status, 200)
  stmt(app.admin.db, 'DELETE FROM revisions WHERE document_id = ?').run('gone') // only the Trash has it
  const settings = { ...app.admin.project(pid)!.settings, note: hash('settings') }
  app.admin.updateProject(pid, { settings: settings as never })
  const now = new Date().toISOString(), later = new Date(Date.now() + 86_400_000).toISOString()
  stmt(app.admin.db, "INSERT INTO ai_runs (id, project_id, trigger, starter, autonomy, status, created_at, updated_at) VALUES ('run_o', ?, 'studio', 'user:x', 'approve', 'succeeded', ?, ?)").run(pid, now, now)
  stmt(app.admin.db, "INSERT INTO ai_run_writes (run_id, project_id, dataset, document_id, doc_type, before, first_tx, last_tx, created_at, updated_at) VALUES ('run_o', ?, 'production', 'x', 'page', ?, 't1', 't1', ?, ?)")
    .run(pid, JSON.stringify({ title: hash('ai run') }), now, now)
  stmt(app.admin.db, "INSERT INTO agent_approvals (id, project_id, credential_kind, credential_id, tool, args, status, created_at, expires_at) VALUES ('apr_o', ?, 'token', 'tok_x', 'edit_document', ?, 'pending', ?, ?)")
    .run(pid, JSON.stringify({ title: hash('approval') }), now, later)

  const all = ['document', 'upper case', 'inside a longer run', 'first of two', 'second of two', 'history', 'trash', 'ai run', 'approval', 'settings', 'nowhere', 'nowhere either']
  const one = Object.fromEntries(all.map((n) => [n, heldAnywhere(app, pid, hash(n))]))
  const many = await holdersOfHashes(app, pid, all.map(hash))
  assert.deepEqual(Object.fromEntries(all.map((n) => [n, many.get(hash(n)) ?? null])), one)
  assert.deepEqual(one, { document: 'a document', 'upper case': 'a document', 'inside a longer run': 'a document', 'first of two': 'a document', 'second of two': 'a document',
    history: 'the history', trash: 'the Trash', 'ai run': 'an AI run', approval: 'an approval', settings: 'the project settings', nowhere: null, 'nowhere either': null })

  for (const n of all) blob(n)
  let turns = 0, open = true
  const count = () => { turns++; if (open) setImmediate(count) }
  setImmediate(count)
  const report = (await scanOrphans(app, pid))!
  open = false
  assert.ok(turns >= 6, `other work runs during the scan (${turns} turns)`)
  assert.deepEqual(names(report), [hash('nowhere'), hash('nowhere either')].sort())
  assert.deepEqual([report.kept.inTrash, report.kept.elsewhere], [1, 9])
})

test('a file a document starts to use after the scan, or while the cleanup runs, survives it', async () => {
  const [later, during, orphan] = [blob('used after the scan'), blob('used during the cleanup'), blob('a real orphan')]
  assert.ok((await call('POST', `${V}/files/orphans/scan`)).status < 300)
  await runQueuedScans(app)
  const listed = names((await call('GET', `${V}/files/orphans`)).json.report)
  for (const n of ['used after the scan', 'used during the cleanup', 'a real orphan']) assert.ok(listed.includes(hash(n)), n)
  await mutate([{ create: { _id: 'again', _type: 'page', title: hash('used after the scan') } }])
  const dry = await call('POST', `${V}/files/orphans/cleanup`, { body: { dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.ok(dry.json.kept.some((k: any) => k.key.includes(hash('used after the scan')) && k.reason === 'named in a document'), JSON.stringify(dry.json.kept))
  assert.ok(existsSync(orphan), 'a dry run deletes nothing')
  // The write lands when the cleanup already runs: at its first look into the storage.
  const list = app.privateBlobs.list!.bind(app.privateBlobs)
  let once = false
  ;(app.privateBlobs as any).list = async (prefix: string) => {
    if (!once) { once = true; await mutate([{ create: { _id: 'meanwhile', _type: 'page', title: hash('used during the cleanup') } }]) }
    return list(prefix)
  }
  let r
  try { r = await call('POST', `${V}/files/orphans/cleanup`, { body: {} }) } finally { (app.privateBlobs as any).list = list }
  assert.equal(r.status, 200, r.text)
  assert.deepEqual([existsSync(later), existsSync(during), existsSync(orphan)], [true, true, false])
})
