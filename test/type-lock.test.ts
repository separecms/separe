// TES-684: locking a document type (the type_locks module, on by default). The schema locks a type with
// options.locked; a project admin overrides it (HTTP, MCP), also for a while. Every write path refuses a locked type's
// documents with 409 document_type_locked and a hint (dry runs too); reads, comments and other types keep working; a
// snapshot restore passes; editors, content tokens and anonymous callers cannot unlock. With the module off nothing
// is locked, the routes answer 404 module_disabled and the tools are hidden.
import './all-modules.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { releases } from '../src/releases/service.ts'
import { systemCtx } from '../src/dataops/core.ts'
import { renameField } from '../src/dataops/migrate.ts'
import { dataops } from '../src/dataops/service.ts'
import { checkSchema } from '../src/schema/meta.ts'
import { diffSchemas } from '../src/schema/diff.ts'
import { typeLockOf } from '../src/content/type-lock.ts'
import { setInstanceModules } from '../src/modules.ts'
import { categoryOf } from '../src/activity/types.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const A = `/v1/projects/${h.pid}`

const SCHEMA = { types: [
  { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'subtitle', type: 'string' }] },
  { name: 'policy', type: 'document', options: { locked: true }, fields: [{ name: 'title', type: 'string' }, { name: 'summary', type: 'string' }] },
  { name: 'page', type: 'document', tree: { maxDepth: 3 }, fields: [{ name: 'title', type: 'string' }] },
  { name: 'lead', type: 'document', visibility: 'private', form: { enabled: true }, fields: [{ name: 'email', type: 'string' }] },
] }
// The seed's order: the documents first, then the schema that locks the type.
const unlocked = { types: SCHEMA.types.map((t) => (t.name === 'policy' ? { ...t, options: {} } : t)) }
assert.equal((await h.call('POST', `${A}/schema/deploy`, { body: { schema: unlocked } })).status, 200)
const seeded = await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [
  { createOrReplace: { _id: 'p1', _type: 'post', title: 'One' } },
  { createOrReplace: { _id: 'pol1', _type: 'policy', title: 'Privacy policy', summary: 'v1' } }, { createOrReplace: { _id: 'drafts.pol2', _type: 'policy', title: 'Terms' } },
  { createOrReplace: { _id: 'pol-gone', _type: 'policy', title: 'Old cookie policy' } },
  { createOrReplace: { _id: 'pg1', _type: 'page', title: 'Home', order: 10 } }, { createOrReplace: { _id: 'pg2', _type: 'page', title: 'About', order: 20 } },
] } })
assert.equal(seeded.status, 200, seeded.text)
const snap = await h.call('POST', `${A}/snapshots`, { body: { datasets: ['production'], label: 'before the lock' } })
assert.equal(snap.status, 201, snap.text)
const snapshotId = snap.json.snapshot?.id ?? snap.json.id
assert.equal((await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ delete: { id: 'pol-gone' } }] } })).status, 200, 'in the Trash before the lock')
const deployed = await h.call('POST', `${A}/schema/deploy`, { body: { schema: SCHEMA } })
assert.equal(deployed.status, 200, deployed.text)
assert.ok(deployed.json.changes.some((c: any) => c.kind === 'type_locked' && c.path === 'policy'), JSON.stringify(deployed.json.changes))

const writer = await h.token(['content:read', 'content:write', 'content:publish', 'assets:write'])
const adminToken = await h.token(['admin'])
const editor = await h.member('editor@lock.test', 'editor')
const project = () => h.app.project(h.pid)
const ctx = () => systemCtx(h.app, project(), h.app.dataset(project(), 'production'), 'test')
const docs = () => h.app.store.load(h.app.dataset(project(), 'production'))
const locked = (r: { status: number; json: any; text: string }, label: string) => {
  assert.equal(r.status, 409, `${label}: ${r.text}`)
  assert.equal(r.json.error.code, 'document_type_locked', label)
  assert.equal(r.json.error.details.type, 'policy', label)
  assert.match(r.json.error.hint, /type-locks\/policy|set_type_locked/, label)
}
const isLocked = (e: any) => e?.code === 'document_type_locked'
const rpc = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  const text = r.json.result?.content?.[0]?.text ?? JSON.stringify(r.json)
  return { error: !!r.json.result?.isError, json: (() => { try { return JSON.parse(text) } catch { return text } })() }
}
const toolNames = async (token: string) => (await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).json.result.tools.map((t: any) => t.name) as string[]
const mut = (mutations: unknown[], q = '') => h.call('POST', `${P}/data/mutate/production${q}`, { token: writer, body: { mutations } })
const actions = (list: unknown[], token = writer) => h.call('POST', `${P}/data/actions/production`, { token, body: { actions: list } })

test('the schema option: meta-validation, form types, diff, typegen and JSON Schema know it', async () => {
  const errors = (options: unknown, extra: Record<string, unknown> = {}) => checkSchema({ types: [{ name: 't', type: 'document', options, fields: [{ name: 'title', type: 'string' }], ...extra }] } as never).map((i) => i.message)
  assert.deepEqual(errors({ locked: true }), [])
  assert.match(errors({ locked: 'yes' }).join(' '), /locked must be true or false/)
  assert.match(errors({ locked: true }, { visibility: 'private', form: { enabled: true } }).join(' '), /Form types cannot be locked/)
  assert.deepEqual(diffSchemas(unlocked as never, SCHEMA as never).filter((c) => c.kind.startsWith('type_')).map((c) => c.kind).sort(), ['type_locked', 'type_options_changed'])
  const ts = await h.call('GET', `${A}/schema/typescript`)
  assert.match(ts.text, /Locked \(options\.locked\)/)
  const js = await rpc(adminToken, 'get_schema', { format: 'json-schema', type: 'policy' })
  assert.equal(JSON.stringify(js.json).includes('"x-separe-locked":true'), true, JSON.stringify(js.json).slice(0, 300))
  // get_schema marks locked types for agents.
  const digest = await rpc(writer, 'get_schema', {})
  assert.match(String(digest.json), /Locked types .*policy \(in the schema\)/)
  const one = await rpc(writer, 'get_schema', { type: 'policy' })
  assert.equal(one.json.locked.source, 'schema')
})

test('the lock state: GET for readers, the effective state and its source', async () => {
  const r = await h.call('GET', `${A}/type-locks`, { token: writer })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.types.map((t: any) => [t.type, t.locked, t.source]), [['policy', true, 'schema']])
  assert.equal((await h.call('GET', `${A}/type-locks/post`, { token: writer })).json.lock.locked, false)
  assert.equal((await h.call('GET', `${A}/type-locks/nope`, { token: writer })).status, 404)
  assert.equal((await h.call('GET', `${A}/type-locks`, { anonymous: true })).status, 401)
  // The effective state, without the clock: a temporary unlock ends by itself.
  const by = { kind: 'user', id: 'u', label: 'U' }
  const def = h.app.schemas.get(h.pid).get('post')
  assert.equal(typeLockOf('post', def, { locked: false, until: new Date(Date.now() + 60_000).toISOString(), by, at: '' }).locked, false)
  const expired = typeLockOf('post', def, { locked: false, until: new Date(Date.now() - 1).toISOString(), by, at: '' })
  assert.deepEqual([expired.locked, expired.source], [true, 'studio'], 'after until the type is locked again')
})

test('every write path refuses a locked type with 409 document_type_locked; dry runs say so too', async () => {
  locked(await mut([{ createOrReplace: { _id: 'pol3', _type: 'policy', title: 'New' } }]), 'create')
  locked(await mut([{ patch: { id: 'pol1', set: { summary: 'v2' } } }], '?dryRun=true'), 'patch dry run')
  locked(await mut([{ patch: { id: 'drafts.pol2', set: { title: 'Draft save' } } }]), 'draft save')
  locked(await mut([{ delete: { id: 'pol1' } }]), 'delete')
  locked(await actions([{ actionType: 'sanity.action.document.publish', publishedId: 'pol2', draftId: 'drafts.pol2' }]), 'publish')
  locked(await actions([{ actionType: 'sanity.action.document.unpublish', publishedId: 'pol1', draftId: 'drafts.pol1' }]), 'unpublish')
  // Bulk actions skip the locked type's documents with the code (the others go ahead).
  const bulk = await h.call('POST', `${P}/data/bulk/production`, { token: writer, body: { ids: ['pol1', 'p1'], action: 'unpublish', dryRun: true } })
  assert.equal(bulk.json.results.find((r: any) => r.id === 'pol1').code, 'document_type_locked', bulk.text)
  // The in-process actions: duplicate, history restore, create, edit (the Studio, the CLI, plugins and automations use them).
  const rev = docs().get('pol1')!._rev as string
  for (const [label, a] of [
    ['duplicate', { actionType: 'duplicate', id: 'pol1', newId: 'pol1-copy' }], ['history restore', { actionType: 'restore', id: 'pol1', revision: rev }],
    ['create', { actionType: 'create', type: 'policy', attributes: { title: 'x' } }], ['edit', { actionType: 'edit', id: 'pol1', patch: { set: { title: 'x' } } }],
    ['delete', { actionType: 'delete', id: 'pol1' }], ['publish', { actionType: 'publish', id: 'pol2' }],
  ] as const) {
    assert.throws(() => h.app.content.actions(ctx(), [a as never]), isLocked, label)
    assert.throws(() => h.app.content.actions(ctx(), [a as never], { dryRun: true }), isLocked, `${label} dry run`)
  }
  // Trash restore (dry run too).
  locked(await h.call('POST', `${P}/trash/production/restore`, { token: writer, body: { id: 'pol-gone', dryRun: true } }), 'trash restore dry run')
  locked(await h.call('POST', `${P}/trash/production/restore`, { token: writer, body: { id: 'pol-gone' } }), 'trash restore')
  // Releases: a version of a locked type's document, and a document schedule.
  assert.equal((await actions([{ actionType: 'sanity.action.release.create', releaseId: 'rel1', metadata: { title: 'R1' } }])).status, 200)
  locked(await actions([{ actionType: 'sanity.action.document.version.create', versionId: 'versions.rel1.pol1', publishedId: 'pol1', document: { _id: 'versions.rel1.pol1', _type: 'policy', title: 'v' } }]), 'release version')
  locked(await h.call('POST', `${P}/schedules/production`, { token: writer, body: { documentId: 'pol1', action: 'unpublish', at: new Date(Date.now() + 60_000).toISOString() } }), 'document schedule')
  // Imports: an archive with the type's documents, and the import's dry run.
  const exported = await h.http.request(`http://cms.test${A}/export?dataset=production`, { headers: { authorization: `Bearer ${adminToken}` } })
  const archive = new Uint8Array(await exported.arrayBuffer())
  locked(await h.call('POST', `${P}/import/production?dryRun=1&conflict=overwrite`, { token: adminToken, raw: archive, headers: { 'content-type': 'application/gzip' } }), 'import dry run')
  // A field rename moves the values of the type's documents: refused before the schema changes (dry runs too).
  await assert.rejects(renameField(h.app, h.pid, { type: 'policy', from: 'summary', to: 'abstract', datasets: ['production'], schema: false, author: 'test', dryRun: true }), isLocked)
  // The backstop: a write that does not pass through the write pipeline (a system write) is refused at the commit.
  assert.throws(() => h.app.store.commit(h.app.dataset(project(), 'production'), { transactionId: 'tx-x', author: 'x', upserts: [{ _id: 'pol9', _type: 'policy', _rev: 'tx-x' } as never], deletes: [], validation: new Map(), mutations: [], kinds: new Map(), schemaVersion: 0 }), isLocked)
  // MCP: the content tools return the machine-readable error.
  const m = await rpc(writer, 'create_document', { type: 'policy', attributes: { title: 'Via MCP' } })
  assert.ok(m.error, JSON.stringify(m.json))
  assert.equal(m.json.error?.code ?? m.json.code, 'document_type_locked')
  // Nothing changed; other types, reads and comments keep working.
  assert.equal(docs().get('pol1')!.summary, 'v1')
  assert.equal(docs().has('drafts.pol1'), false)
  assert.equal((await mut([{ patch: { id: 'p1', set: { subtitle: 'still writable' } } }])).status, 200)
  const q = await h.call('POST', `${P}/data/query/production`, { token: writer, body: { query: 'count(*[_type == "policy"])' } })
  assert.equal(q.json.result, 1, "the published policy reads")
  const c = await h.call('POST', `${P}/comments/production`, { body: { documentId: 'pol1', body: 'Please check the wording' } })
  assert.ok(c.status < 300, `comments on a locked type's document: ${c.text}`)
})

test('a promotion that would change a locked type is refused; a snapshot restore of the dataset is not', async () => {
  assert.equal((await h.call('POST', `${A}/datasets`, { body: { name: 'staging', visibility: 'private' } })).status, 201)
  const staging = h.app.dataset(project(), 'staging')
  h.app.store.copyDataset(h.app.dataset(project(), 'production'), staging)
  // Staging gets another version of the policy (written as the store would, outside the lock, for the test).
  const raw = h.app.store.load(staging)
  raw.set('pol1', { ...raw.get('pol1')!, summary: 'staging edit' })
  await assert.rejects(dataops(h.app).promote(h.pid, 'staging', 'production', { author: 'test', dryRun: true }), isLocked, 'dry run')
  await assert.rejects(dataops(h.app).promote(h.pid, 'staging', 'production', { author: 'test' }), isLocked)
  assert.equal(docs().get('pol1')!.summary, 'v1')
  // The snapshot from before the lock holds pol-gone. A restore of selected documents edits them: refused.
  const one = await h.call('POST', `${A}/snapshots/${snapshotId}/restore`, { body: { datasets: ['production'], ids: ['pol-gone'], schema: false } })
  assert.equal(one.json.error?.code, 'document_type_locked', one.text)
  assert.ok(!docs().has('pol-gone'))
  // A restore brings the dataset back as it was, lock or not.
  const rs = await h.call('POST', `${A}/snapshots/${snapshotId}/restore`, { body: { datasets: ['production'], schema: false } })
  assert.equal(rs.status, 200, rs.text)
  assert.ok(docs().has('pol-gone'), 'restored')
})

test('lock and unlock: admins only (editor, content token, anonymous are refused); dry runs change nothing; the activity log records it', async () => {
  const put = (body: unknown, o: Record<string, unknown> = {}) => h.call('PUT', `${A}/type-locks/post`, { body, ...o })
  assert.equal((await put({ locked: true }, { token: writer })).status, 403, 'a content token')
  assert.equal((await put({ locked: true }, { cookie: editor.cookie, csrf: editor.csrf })).status, 403, 'an editor')
  assert.equal((await put({ locked: true }, { anonymous: true })).status, 401, 'anonymous')
  assert.equal((await h.call('DELETE', `${A}/type-locks/policy`, { token: writer })).status, 403)
  assert.equal((await put({ locked: 'yes' })).status, 400)
  assert.equal((await put({ locked: true, until: new Date(Date.now() + 60_000).toISOString() })).status, 400, 'until goes with an unlock')
  assert.equal((await put({ locked: false, until: new Date(Date.now() + 60_000).toISOString() })).status, 409, 'post is not locked: nothing to unlock for a while')
  assert.equal((await h.call('PUT', `${A}/type-locks/lead`, { body: { locked: true } })).json.error.code, 'type_not_lockable')
  const dry = await put({ locked: true, note: 'Frozen archive', dryRun: true })
  assert.equal(dry.status, 200, dry.text)
  assert.deepEqual([dry.json.dryRun, dry.json.changed, dry.json.lock.locked], [true, true, true])
  assert.equal((await mut([{ patch: { id: 'p1', set: { subtitle: 'dry run left it writable' } } }])).status, 200)
  const on = await put({ locked: true, note: 'Frozen archive' })
  assert.equal(on.status, 200, on.text)
  assert.deepEqual([on.json.lock.locked, on.json.lock.source, on.json.lock.override.note, on.json.lock.override.by.kind], [true, 'studio', 'Frozen archive', 'user'])
  const blocked = await mut([{ patch: { id: 'p1', set: { subtitle: 'x' } } }])
  assert.equal(blocked.json.error.code, 'document_type_locked')
  assert.doesNotMatch(blocked.text, /Frozen archive|owner@sec/, 'the error names no person and no note')
  // A content token reads the state without who and why.
  const seen = (await h.call('GET', `${A}/type-locks/post`, { token: writer })).json.lock
  assert.equal(seen.locked, true)
  assert.equal(seen.override.by, undefined)
  // Removing the override returns to the schema: post is writable again, policy stays locked by its schema.
  assert.equal((await h.call('DELETE', `${A}/type-locks/post`)).json.lock.locked, false)
  assert.equal((await mut([{ patch: { id: 'p1', set: { subtitle: 'writable again' } } }])).status, 200)
  const list = (await h.call('GET', `${A}/activity?pageSize=50`)).json.events as { action: string; details: any }[]
  assert.ok(list.some((e) => e.action === 'type.locked'), 'type.locked recorded')
  assert.ok(list.some((e) => e.action === 'type.unlocked'), 'type.unlocked recorded')
  assert.equal(categoryOf('type.locked'), 'schema')
})

test('a temporary unlock of a schema lock: writes pass until then, the type is locked again afterwards', async () => {
  assert.equal((await h.call('PUT', `${A}/type-locks/policy`, { body: { locked: false, until: new Date(Date.now() - 1000).toISOString() } })).json.error.code, 'until_in_past')
  assert.equal((await h.call('PUT', `${A}/type-locks/policy`, { body: { locked: false, until: new Date(Date.now() + 40 * 86_400_000).toISOString() } })).json.error.code, 'until_too_far')
  const until = new Date(Date.now() + 3_600_000).toISOString()
  const r = await h.call('PUT', `${A}/type-locks/policy`, { body: { locked: false, until, note: 'Fix a typo' } })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual([r.json.lock.locked, r.json.lock.unlockedUntil], [false, until])
  assert.equal((await mut([{ patch: { id: 'pol1', set: { summary: 'typo fixed' } } }])).status, 200)
  // The hour has passed (the stored until moves into the past): locked again, without anyone acting.
  const s = h.app.project(h.pid).settings as any
  h.app.admin.updateProject(h.pid, { settings: { typeLocks: { ...s.typeLocks, policy: { ...s.typeLocks.policy, until: new Date(Date.now() - 1000).toISOString() } } } as never })
  locked(await mut([{ patch: { id: 'pol1', set: { summary: 'too late' } } }]), 'after the temporary unlock')
  assert.equal((await h.call('GET', `${A}/type-locks/policy`)).json.lock.source, 'schema')
  assert.equal((await h.call('DELETE', `${A}/type-locks/policy`)).status, 200)
})

test('scheduled publishes and releases of a locked type fail visibly in their own status', async () => {
  // Made while the type was unlocked, due after it is locked again.
  assert.equal((await h.call('PUT', `${A}/type-locks/policy`, { body: { locked: false } })).status, 200)
  assert.equal((await mut([{ createOrReplace: { _id: 'drafts.pol1', _type: 'policy', title: 'Privacy policy', summary: 'next version' } }])).status, 200)
  const s = await h.call('POST', `${P}/schedules/production`, { token: writer, body: { documentId: 'pol1', action: 'publish', at: new Date(Date.now() + 60_000).toISOString() } })
  assert.equal(s.status, 201, s.text)
  assert.equal((await actions([{ actionType: 'sanity.action.release.create', releaseId: 'rel2', metadata: { title: 'R2' } }])).status, 200)
  assert.equal((await actions([{ actionType: 'sanity.action.document.version.create', versionId: 'versions.rel2.pol1', publishedId: 'pol1', document: { _id: 'versions.rel2.pol1', _type: 'policy', title: 'From the release' } },
    { actionType: 'sanity.action.release.schedule', releaseId: 'rel2', publishAt: new Date(Date.now() + 60_000).toISOString() }])).status, 200)
  assert.equal((await h.call('DELETE', `${A}/type-locks/policy`)).json.lock.locked, true)
  const out = releases(h.app).runDue(new Date(Date.now() + 600_000))
  assert.deepEqual(out.releases.map((r) => [r.ok, r.error]), [[false, 'document_type_locked']])
  assert.deepEqual(out.schedules.map((r) => [r.ok, r.error]), [[false, 'document_type_locked']])
  const dsId = h.app.admin.dataset(h.pid, 'production')!.id
  const rel = releases(h.app).store.release(dsId, 'rel2')!
  assert.deepEqual([rel.state, rel.error?.code], ['active', 'document_type_locked'], 'the release is back to active with the error')
  assert.equal(releases(h.app).store.schedule(s.json.id ?? s.json.schedule?.id)!.state, 'failed')
})

test('PATCH settings and the settings file never carry type locks', async () => {
  const r = await h.call('PATCH', A, { body: { settings: { typeLocks: { post: { locked: true } } } } })
  assert.equal(r.status, 400, r.text)
  assert.match(r.json.error.hint, /type-locks/)
  const file = await h.call('GET', `${A}/settings-file`)
  assert.equal(file.status, 200, file.text)
  assert.equal('typeLocks' in (file.json.settings ?? {}), false)
  const push = await h.call('PUT', `${A}/settings-file?dryRun=true`, { body: { ...file.json, settings: { ...file.json.settings, typeLocks: { post: { locked: true } } } } })
  assert.ok(JSON.stringify(push.json).includes('typeLocks'), push.text)
})

test('MCP: set_type_locked needs admin and confirm to unlock; call_api reads the state', async () => {
  const read = await rpc(writer, 'call_api', { method: 'GET', path: `/v1/projects/${h.pid}/type-locks` })
  assert.ok(!read.error, JSON.stringify(read.json))
  assert.ok(JSON.stringify(read.json).includes('"type":"policy"'), JSON.stringify(read.json))
  assert.ok((await rpc(writer, 'set_type_locked', { type: 'post', locked: true })).error, 'a content token cannot lock')
  const lock = await rpc(adminToken, 'set_type_locked', { type: 'post', locked: true, note: 'archive' })
  assert.ok(!lock.error, JSON.stringify(lock.json))
  assert.equal(lock.json.lock.locked, true)
  const noConfirm = await rpc(adminToken, 'set_type_locked', { type: 'post', locked: false })
  assert.ok(noConfirm.error, 'unlocking needs confirm')
  assert.equal(h.app.project(h.pid).settings.typeLocks?.post?.locked, true)
  const dry = await rpc(adminToken, 'set_type_locked', { type: 'post', reset: true, dryRun: true })
  assert.ok(!dry.error, JSON.stringify(dry.json))
  const un = await rpc(adminToken, 'set_type_locked', { type: 'post', reset: true, confirm: true })
  assert.ok(!un.error, JSON.stringify(un.json))
  assert.equal(un.json.lock.locked, false)
})

test('the module: off, nothing is locked and the routes and tools are hidden; the switch warns; the three levels', async () => {
  const put = (modules: Record<string, unknown>) => h.call('PATCH', `${A}/modules`, { body: { modules } })
  const off = await put({ type_locks: false })
  assert.equal(off.status, 200, off.text)
  assert.equal(off.json.warnings?.[0]?.code, 'type_locks_off')
  assert.deepEqual(off.json.warnings[0].projects[0].types, ['policy'])
  assert.equal((await mut([{ patch: { id: 'pol1', set: { summary: 'module off' } } }])).status, 200, 'writes pass')
  const gone = await h.call('GET', `${A}/type-locks`)
  assert.deepEqual([gone.status, gone.json.error.code], [404, 'module_disabled'])
  assert.ok(!(await toolNames(adminToken)).includes('set_type_locked'), 'the tools are hidden')
  const dep = await h.call('POST', `${A}/schema/deploy`, { body: { schema: SCHEMA, dryRun: true } })
  assert.ok(dep.json.warnings.some((w: any) => w.code === 'type_locks_off'), JSON.stringify(dep.json.warnings))
  assert.match(String((await rpc(writer, 'get_schema', {})).json), /no effect while the Type locks module is off/)
  assert.equal((await put({ type_locks: null })).status, 200)
  locked(await mut([{ patch: { id: 'pol1', set: { summary: 'on again' } } }]), 'on again')
  assert.ok((await toolNames(adminToken)).includes('set_type_locked'))
  // The instance level wins over the project: off for the server is off here.
  const inst = await h.call('PATCH', '/v1/instance/modules', { body: { modules: { type_locks: false } } })
  assert.equal(inst.status, 200, inst.text)
  assert.ok(inst.json.warnings?.[0]?.projects.some((p: any) => p.projectId === h.pid))
  assert.equal((await mut([{ patch: { id: 'pol1', set: { summary: 'instance off' } } }])).status, 200)
  setInstanceModules(h.app, { type_locks: null })
  locked(await mut([{ patch: { id: 'pol1', set: { summary: 'x' } } }]), 'instance default')
})
