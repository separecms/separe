// The storage quota adds up the files without reading the history: the split between the forms' files and private
// documents' files matters to the sum only for a file that several datasets have. The split itself (the usage page) looks
// up what is not settled by the live documents. Both must equal what the full scan of every holder answers.
import './all-modules.ts'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { stmt } from '../src/store/sqlite/db.ts'
import { storageBytes, storageRows, sumStorage, LIBRARY_SOURCE, type StorageRow } from '../src/organizations/usage.ts'
import { scanPrivateAssets } from '../src/files/sources/private-assets.ts'
import { builtinFileSources } from '../src/files/registry.ts'
import { privateFileOfAssetId } from '../src/forms/signed.ts'
import { commitPrivate } from '../src/forms/retention.ts'
import { systemAccess } from '../src/dataops/core.ts'
import { sha256 } from '../src/lib/ids.ts'

const h = await securityHarness()
after(() => h.cleanup())
const { app, call, pid } = h
const org = app.admin.project(pid)!.organizationId as string
const SCHEMA = { types: [
  { name: 'memo', type: 'document', visibility: 'private', fields: [{ name: 'title', type: 'string' }, { name: 'scan', type: 'file' }] },
  { name: 'brief', type: 'document', perDocumentVisibility: true, fields: [{ name: 'title', type: 'string' }, { name: 'scan', type: 'file' }] },
  { name: 'application', type: 'document', visibility: 'private', form: { enabled: true, maxFileMb: 1 }, fields: [{ name: 'email', type: 'email' }, { name: 'scan', type: 'file' }] },
] }

/** The rows as the full scan of every dataset tags them: each private file's owner from all its holders. */
function scannedRows(): StorageRow[] {
  const out: StorageRow[] = []
  const all = app.identity.orgs.assetRows(org)
  for (const r of all) if (!r.private) out.push({ source: LIBRARY_SOURCE, projectId: r.projectId, key: r.assetId ?? r.id, size: r.size })
  for (const src of builtinFileSources()) {
    if (src.id !== 'forms') { for (const r of src.storage?.(app, org) ?? []) out.push({ source: src.id, projectId: r.projectId, key: r.key, size: r.size }); continue }
    for (const r of all) {
      if (!r.private) continue
      const project = app.admin.project(r.projectId)!, ds = app.admin.datasets(r.projectId).find((d) => d.id === r.datasetId)!
      out.push({ source: scanPrivateAssets(app, project, ds, { fresh: true }).get(r.id)?.owner ?? 'private', projectId: r.projectId, key: privateFileOfAssetId(r.id)?.file ?? r.assetId ?? r.id, size: r.size })
    }
  }
  return out
}
const plain = (s: ReturnType<typeof sumStorage>) => ({ total: s.total, bySource: s.bySource, byProject: [...s.byProject].sort(), byProjectSource: [...s.byProjectSource].sort() })
function same(label: string) {
  const old = plain(sumStorage(scannedRows()))
  assert.deepEqual(plain(sumStorage(storageRows(app, org))), old, `${label}: the split`)
  assert.equal(storageBytes(app, org, { fresh: true } as never), old.total, `${label}: the total`)
  assert.equal(sumStorage(storageRows(app, org, { totalOnly: true })).total, old.total, `${label}: the total of the quota`)
  return old
}

const sys = (dataset: string) => ({ project: app.project(pid), ds: app.dataset(app.project(pid), dataset), access: systemAccess(pid, 'system:test') }) as never
/** One size per file, whatever dataset has it: the first row found counts, and the database gives them in any order. */
const sizes = new Map<string, number>()
const sizeOf = (name: string) => { if (!sizes.has(name)) sizes.set(name, 1000 + 7 * sizes.size); return sizes.get(name)! }
/** A private file's asset document in a dataset; the size tells the files apart in the sums. */
const asset = (dataset: string, name: string) => {
  const id = `private-file-${sha256(name).slice(0, 40)}-pdf`
  const doc = { _id: id, _type: 'separe.fileAsset', private: true, size: sizeOf(name), assetId: sha256(name).slice(0, 40), extension: 'pdf', originalFilename: `${name}.pdf` }
  commitPrivate(app, sys(dataset), [doc as never], 'edit')
  return id
}
const scan = (id: string) => ({ _type: 'file', asset: { _type: 'reference', _ref: id } })
/** A submission as the form's own write stores it. `fieldsFirst`: the file field, with a `_type` of its own, before the document's. */
const submission = (id: string, file: string, fieldsFirst = false) => {
  const fields = { email: `${id}@x.test`, scan: scan(file) }
  commitPrivate(app, sys('production'), [(fieldsFirst ? { _id: id, ...fields, _type: 'application' } : { _id: id, _type: 'application', ...fields }) as never], 'edit')
}
const mutate = async (dataset: string, mutations: unknown[], token?: string) => { const r = await call('POST', `/p/${pid}/v1/data/mutate/${dataset}`, { token, body: { mutations } }); assert.equal(r.status, 200, r.text) }

test('the total and the split equal the full scan, with files held live, by the history, the Trash and an AI run', async () => {
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: SCHEMA } })).status, 200)
  assert.ok((await call('POST', `/v1/projects/${pid}/datasets`, { body: { name: 'staging', visibility: 'private' } })).status < 300)
  const other = await h.token(['content:read', 'content:write', 'content:publish', 'content:private-fields'], { types: { read: null, write: null } })
  assert.equal(same('nothing').total, 0)
  // Live.
  const live = asset('production', 'live-form'), memo = asset('production', 'live-memo')
  await mutate('production', [{ create: { _id: 'a1', _type: 'application', email: 'a@x.test', scan: scan(live) } }, { create: { _id: 'm1', _type: 'memo', title: 'M', scan: scan(memo) } }])
  asset('production', 'unused')
  // Only the history of a living submission, and of a living memo.
  const oldForm = asset('production', 'history-form'), oldMemo = asset('production', 'history-memo')
  submission('a2', oldForm)
  await mutate('production', [{ create: { _id: 'm2', _type: 'memo', title: 'M', scan: scan(oldMemo) } }])
  await mutate('production', [{ patch: { id: 'a2', unset: ['scan'] } }, { patch: { id: 'm2', unset: ['scan'] } }], other)
  // The same with the file field first in the stored text: the document's type counts, not the field's (TES-1009).
  const lateType = asset('production', 'history-late-type')
  submission('a6', lateType, true)
  await mutate('production', [{ patch: { id: 'a6', unset: ['scan'] } }], other)
  assert.match((stmt(app.admin.db, "SELECT snapshot FROM revisions WHERE document_id = 'a6' AND snapshot LIKE '%private-%'").get() as { snapshot: string }).snapshot, /"_type":"file".*"_type":"application"/)
  // Only the history of a deleted submission; one whose id is another type's document now.
  const goneForm = asset('production', 'deleted-form'), reused = asset('production', 'reused-id')
  submission('a3', goneForm)
  submission('a4', reused)
  await mutate('production', [{ delete: { id: 'a3' } }, { delete: { id: 'a4' } }], other)
  await mutate('production', [{ create: { _id: 'a4', _type: 'memo', title: 'Not a submission' } }])
  // A living memo that a promotion put in the place of a submission.
  const swapped = asset('production', 'swapped-type')
  submission('a5', swapped)
  commitPrivate(app, sys('production'), [{ _id: 'a5', _type: 'memo', title: 'From another dataset' } as never], 'promote')
  // The Trash.
  const trashed = asset('production', 'trash-brief')
  await mutate('production', [{ create: { _id: 'b1', _type: 'brief', _visibility: 'private', title: 'B', scan: scan(trashed) } }])
  assert.equal((await call('POST', `/p/${pid}/v1/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.delete', publishedId: 'b1' }] } })).status, 200)
  // An AI run's undo of a submission.
  const undone = asset('production', 'ai-run'), now = new Date().toISOString()
  stmt(app.admin.db, "INSERT INTO ai_runs (id, project_id, trigger, starter, autonomy, status, created_at, updated_at) VALUES ('run_s', ?, 'studio', 'user:x', 'approve', 'succeeded', ?, ?)").run(pid, now, now)
  stmt(app.admin.db, "INSERT INTO ai_run_writes (run_id, project_id, dataset, document_id, doc_type, before, first_tx, last_tx, created_at, updated_at) VALUES ('run_s', ?, 'production', 'a9', 'application', ?, 't1', 't1', ?, ?)")
    .run(pid, JSON.stringify({ _id: 'a9', _type: 'application', scan: scan(undone) }), now, now)
  // A public file of the library and a comment's file.
  const pdf = new TextEncoder().encode('%PDF-1.4\n% library\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n')
  assert.equal((await call('POST', `/p/${pid}/v1/assets/files/production?filename=l.pdf`, { raw: pdf as never, headers: { 'content-type': 'application/pdf' } })).status, 201)

  const one = same('one dataset')
  assert.ok(one.bySource.forms > 0 && one.bySource.private > 0 && one.bySource[LIBRARY_SOURCE] > 0, JSON.stringify(one.bySource))
  const owners = scanPrivateAssets(app, app.project(pid), app.dataset(app.project(pid), 'production'), { fresh: true })
  assert.deepEqual([live, oldForm, lateType, goneForm, reused, swapped, undone, memo, oldMemo, trashed].map((id) => owners.get(id)!.owner), ['forms', 'forms', 'forms', 'forms', 'forms', 'forms', 'forms', 'private', 'private', 'private'])

  // The same files in a second dataset: once in the total where the owner is the same, twice where it differs.
  asset('staging', 'live-form'); asset('staging', 'live-memo'); asset('staging', 'history-form'); asset('staging', 'deleted-form')
  await mutate('staging', [{ create: { _id: 'a1', _type: 'application', email: 'a@x.test', scan: scan(live) } }])
  const two = same('two datasets')
  assert.ok(two.total > one.total, 'a submission\'s file that a private document has in the other dataset counts under both')
  assert.equal(two.bySource.forms, one.bySource.forms, 'the one that is a submission\'s in both counts once')

  // Without form types nothing is the forms'.
  const noForms = structuredClone(SCHEMA) as any; delete noForms.types[2].form
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: noForms, force: true } })).status, 200)
  assert.equal(same('no forms').bySource.forms, 0)
})
