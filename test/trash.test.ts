// 0.40 (T, TES-387): the Trash. Deleted documents and media assets of a dataset: list (filters, scope, private types),
// preview, restore (published again, as a draft, references and slug conflicts, bulk), delete permanently (admins,
// revisions purged), expiry with revision retention, the asset file lifecycle, activity events and the MCP tools.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { securityHarness, type Res } from './security-helpers.ts'
import { runRevisionRetention } from '../src/content/retention.ts'

const h = await securityHarness()
after(() => h.cleanup())
const { app, call, pid } = h
const A = `/p/${pid}/v1`
const T = `${A}/trash/production`
const ok = (r: Res, status = 200) => { assert.equal(r.status, status, r.text.slice(0, 500)); return r.json }
const act = (actions: unknown[], opts: { token?: string; cookie?: string; csrf?: string } = {}) => call('POST', `${A}/data/actions/production`, { body: { actions }, ...opts })
const create = async (id: string, type: string, attributes: Record<string, unknown>, publish = true) => {
  ok(await act([{ actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: type, ...attributes } }]))
  if (publish) ok(await act([{ actionType: 'sanity.action.document.publish', publishedId: id }]))
}
const del = async (id: string, opts = {}) => ok(await act([{ actionType: 'sanity.action.document.delete', publishedId: id }], opts))
const ds = () => app.dataset(app.project(pid))
const flush = () => (app.admin.db as unknown as { flush?: () => void }).flush?.()
let rpcId = 1
const mcp = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: rpcId++, method: 'tools/call', params: { name, arguments: args } } })
  assert.equal(r.status, 200, r.text)
  return r.json.result as { isError?: boolean; structuredContent?: any; content: { text: string }[] }
}

let viewer: Awaited<ReturnType<typeof h.member>>
let editor: Awaited<ReturnType<typeof h.member>>

test('setup: schema with slugs, references and a private form type; members', async () => {
  ok(await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug', options: { source: 'title' } },
      { name: 'author', type: 'reference', to: [{ type: 'author' }] }] },
    { name: 'author', type: 'document', fields: [{ name: 'name', type: 'string' }] },
    { name: 'lead', type: 'document', visibility: 'private', fields: [{ name: 'email', type: 'string' }] },
  ] } } }))
  viewer = await h.member('viewer@trash.test', 'viewer')
  editor = await h.member('editor@trash.test', 'editor')
})

test('a deleted document goes to the Trash with its last versions; the list filters and pages', async () => {
  await create('ada', 'author', { name: 'Ada Lovelace' })
  await create('p1', 'post', { title: 'First post', slug: { _type: 'slug', current: 'first' }, author: { _type: 'reference', _ref: 'ada' } })
  ok(await act([{ actionType: 'sanity.action.document.edit', publishedId: 'p1', patch: { set: { title: 'First post (edited draft)' } } }]))
  await create('p2', 'post', { title: 'Draft only' }, false)
  await del('p1')
  await new Promise((r) => setTimeout(r, 5)) // distinct deletion times: the list is newest first
  await del('p2', editor)
  const list = ok(await call('GET', T))
  assert.equal('supported' in list, false, 'every store keeps a Trash')
  assert.equal(list.total, 2)
  assert.equal(list.keptDays, 90)
  const [p2, p1] = list.items
  assert.equal(p2.id, 'p2', 'newest first')
  assert.equal(p2.deletedBy.label, 'editor@trash.test')
  assert.deepEqual([p2.published, p2.draft, p2.restoreAs], [false, true, 'draft'])
  assert.deepEqual([p1.published, p1.draft, p1.restoreAs, p1.kind], [true, true, 'published', 'document'])
  assert.equal(p1.title, 'First post (edited draft)', 'the title of the newest version')
  assert.equal(Date.parse(p1.expiresAt) - Date.parse(p1.deletedAt), 90 * 864e5)
  assert.deepEqual(list.facets.types, [{ type: 'post', count: 2 }])
  assert.equal(list.facets.deletedBy.length, 2)
  // Filters: text, type, who, time, paging.
  assert.deepEqual(ok(await call('GET', `${T}?q=draft%20only`)).items.map((x: any) => x.id), ['p2'])
  assert.deepEqual(ok(await call('GET', `${T}?q=P1`)).items.map((x: any) => x.id), ['p1'], 'ids match too, case-insensitive')
  assert.equal(ok(await call('GET', `${T}?type=author`)).total, 0)
  assert.deepEqual(ok(await call('GET', `${T}?deletedBy=${editor.json.user.id}`)).items.map((x: any) => x.id), ['p2'])
  assert.equal(ok(await call('GET', `${T}?from=${encodeURIComponent(new Date(Date.now() + 60_000).toISOString())}`)).total, 0)
  const page = ok(await call('GET', `${T}?pageSize=1&page=2&sort=title&order=asc`))
  assert.deepEqual([page.items.map((x: any) => x.id), page.pages, page.total], [['p1'], 2, 2], '“Draft only” sorts before “First post …”')
  assert.equal((await call('GET', `${T}?sort=nope`)).json.error.code, 'bad_request')
  // The preview: the last versions, read-only.
  const item = ok(await call('GET', `${T}/p1`))
  assert.equal(item.document.title, 'First post (edited draft)')
  assert.equal(item.versions.published.title, 'First post')
  assert.equal(item.versions.published.author._ref, 'ada')
})

test('permissions: anonymous callers are refused; viewers list but cannot restore; only admins purge', async () => {
  assert.equal((await call('GET', T, { anonymous: true })).status, 401)
  assert.equal((await call('POST', `${T}/restore`, { anonymous: true, body: { id: 'p1' } })).status, 401)
  const v = ok(await call('GET', T, viewer))
  assert.equal(v.total, 2)
  const r = await call('POST', `${T}/restore`, { ...viewer, body: { id: 'p1' } })
  assert.equal(r.status, 403)
  assert.equal(r.json.error.code, 'forbidden')
  const e = await call('POST', `${T}/purge`, { ...editor, body: { id: 'p1' } })
  assert.equal(e.status, 403, 'only admins delete permanently')
  const tok = await h.token(['content:read', 'content:write'], { types: { read: ['*'], write: ['author'] } })
  // A token scoped to other types cannot restore a post (its type scope), and an unknown id is a 404 with a hint.
  const scoped = await call('POST', `${T}/restore`, { token: tok, body: { id: 'p2' } })
  assert.equal(scoped.status, 403)
  const missing = await call('POST', `${T}/restore`, { body: { id: 'nope' } })
  assert.equal(missing.status, 404)
  assert.ok(missing.json.error.hint)
})

test('custom roles see only the types they may read', async () => {
  const role = ok(await call('POST', `/v1/projects/${pid}/roles`, { body: { name: 'Author desk', permissions: ['content:read', 'content:write'], types: { read: ['author'], write: ['author'] } } }), 201)
  const m = await h.member('scoped@trash.test', role.role?.id ?? role.id)
  const l = ok(await call('GET', T, m))
  assert.equal(l.total, 0, 'posts are outside the role')
  assert.deepEqual(l.facets.types, [])
  assert.equal((await call('GET', `${T}/p1`, m)).status, 404)
})

test('private types never go to the Trash', async () => {
  ok(await act([{ actionType: 'sanity.action.document.create', publishedId: 'lead1', attributes: { _type: 'lead', email: 'a@b.c' } }]))
  await del('lead1')
  assert.equal(ok(await call('GET', `${T}?type=lead`)).total, 0)
})

test('restore: published again with its draft, references resolve; activity says restored', async () => {
  const dry = ok(await call('POST', `${T}/restore`, { body: { id: 'p1', dryRun: true } }))
  assert.deepEqual([dry.ok, dry.restoredAs, dry.dryRun], [true, 'published', true])
  assert.equal(ok(await call('GET', T)).total, 2, 'a dry run changes nothing')
  const r = ok(await call('POST', `${T}/restore`, { body: { id: 'p1' } }))
  assert.equal(r.restoredAs, 'published')
  const raw = app.store.load(ds())
  assert.equal(raw.get('p1')?.title, 'First post')
  assert.equal(raw.get('drafts.p1')?.title, 'First post (edited draft)')
  const q = ok(await call('GET', `${A}/data/query/production?query=${encodeURIComponent('*[_id == "p1"][0]{title, "author": author->name}')}`))
  assert.deepEqual(q.result, { title: 'First post', author: 'Ada Lovelace' })
  assert.equal(ok(await call('GET', T)).total, 1)
  flush()
  const ev = ok(await call('GET', `/v1/projects/${pid}/activity?target=p1&action=document.restored`)).events
  assert.equal(ev.length, 1)
})

test('restore: a slug taken meanwhile is a clear 409; as a draft works', async () => {
  await create('s1', 'post', { title: 'Slugged', slug: { _type: 'slug', current: 'taken' } })
  await del('s1')
  await create('s2', 'post', { title: 'Newcomer', slug: { _type: 'slug', current: 'taken' } })
  const r = await call('POST', `${T}/restore`, { body: { id: 's1' } })
  assert.equal(r.status, 409, r.text)
  assert.equal(r.json.error.code, 'restore_conflict')
  assert.match(r.json.error.message, /slug/)
  assert.match(r.json.error.hint, /draft/)
  assert.equal(r.json.error.details.cause, 'validation_failed')
  const d = ok(await call('POST', `${T}/restore`, { body: { id: 's1', as: 'draft' } }))
  assert.equal(d.restoredAs, 'draft')
  assert.equal(d.warnings, undefined, 'the published version is the draft now: nothing is left behind')
  assert.ok(app.store.load(ds()).get('drafts.s1'))
  assert.ok(!app.store.load(ds()).get('s1'))
})

test('TES-620: a draft restore of a document with both versions warns that the published version stays in History', async () => {
  await create('both', 'post', { title: 'Live title' })
  ok(await act([{ actionType: 'sanity.action.document.edit', publishedId: 'both', patch: { set: { title: 'Draft title' } } }]))
  const publishedRev = String(app.store.load(ds()).get('both')!._rev)
  await del('both')
  const dry = ok(await call('POST', `${T}/restore`, { body: { id: 'both', as: 'draft', dryRun: true } }))
  assert.equal(dry.warnings?.[0]?.code, 'published_version_not_restored', 'the dry run says so too')
  const r = ok(await call('POST', `${T}/restore`, { body: { id: 'both', as: 'draft' } }))
  assert.equal(r.restoredAs, 'draft')
  assert.equal(r.warnings.length, 1)
  const [w] = r.warnings
  assert.equal(w.code, 'published_version_not_restored')
  assert.deepEqual(w.details, { id: 'both', revision: publishedRev })
  assert.match(w.hint, new RegExp(`History \\(revision ${publishedRev}\\)`))
  assert.equal(app.store.load(ds()).get('drafts.both')?.title, 'Draft title')
  assert.ok(!app.store.load(ds()).get('both'))
  assert.equal((await call('GET', `${T}/both`)).status, 404, 'the Trash entry is gone')
  // The named revision is still in the document's history and restores like any other.
  ok(await act([{ actionType: 'separe.action.document.restore', publishedId: 'both', revision: publishedRev }]))
  assert.equal(app.store.load(ds()).get('drafts.both')?.title, 'Live title')
  // A restore as it was brings both versions back: no warning.
  ok(await act([{ actionType: 'sanity.action.document.publish', publishedId: 'both' }]))
  ok(await act([{ actionType: 'sanity.action.document.edit', publishedId: 'both', patch: { set: { title: 'Draft again' } } }]))
  await del('both')
  const again = ok(await call('POST', `${T}/restore`, { body: { id: 'both' } }))
  assert.equal(again.restoredAs, 'published')
  assert.equal(again.warnings, undefined)
})

test('bulk restore answers per id; creating an id again takes it out of the Trash', async () => {
  await create('b1', 'post', { title: 'Bulk one' })
  await create('b2', 'post', { title: 'Bulk two' })
  await del('b1'); await del('b2')
  const r = ok(await call('POST', `${T}/restore`, { body: { ids: ['b1', 'b2', 'zzz'] } }))
  assert.deepEqual([r.restored, r.failed], [2, 1])
  assert.equal(r.results.find((x: any) => x.id === 'zzz').error.code, 'not_found')
  assert.equal((await call('POST', `${T}/restore`, { body: { ids: Array.from({ length: 101 }, (_, i) => `x${i}`) } })).status, 413)
  await create('c1', 'post', { title: 'Comes back' })
  await del('c1')
  await create('c1', 'post', { title: 'Comes back by itself' })
  assert.equal((await call('GET', `${T}/c1`)).status, 404)
})

test('delete permanently: admins only, purges the revisions, records document.purged', async () => {
  assert.ok(app.store.history(ds(), 'p2', 10).length > 0)
  const dry = ok(await call('POST', `${T}/purge`, { body: { id: 'p2', dryRun: true } }))
  assert.equal(dry.dryRun, true)
  assert.ok(app.store.trashItem(ds(), 'p2'))
  ok(await call('POST', `${T}/purge`, { body: { id: 'p2' } }))
  assert.equal(app.store.trashItem(ds(), 'p2'), null)
  assert.equal(app.store.history(ds(), 'p2', 10).length, 0)
  assert.equal((await call('POST', `${T}/purge`, { body: { id: 'p2' } })).status, 404)
  flush()
  const ev = ok(await call('GET', `/v1/projects/${pid}/activity?action=document.purged`)).events
  assert.equal(ev.length, 1)
  assert.match(ev[0].summary, /Permanently deleted “Draft only”/)
})

test('media: a deleted asset keeps its file in the Trash; its URL stops working; restore and purge', async () => {
  const png = await sharp({ create: { width: 10, height: 7, channels: 3, background: '#2b3fd8' } }).png().toBuffer()
  const up = ok(await call('POST', `${A}/assets/images/production?filename=blue.png`, { raw: png, headers: { 'content-type': 'image/png' } }), 201)
  const asset = up.document
  const url = new URL(asset.url).pathname
  assert.equal((await call('GET', url, { anonymous: true })).status, 200)
  ok(await call('DELETE', `${A}/assets/production/${asset._id}`))
  assert.equal((await call('GET', url, { anonymous: true })).status, 404, 'the file is not served while in the Trash')
  const item = ok(await call('GET', `${T}?type=separe.imageAsset`)).items[0]
  assert.deepEqual([item.id, item.kind, item.title, item.restoreAs], [asset._id, 'asset', 'blue.png', 'published'])
  // The Trash item page's preview: readers of the Trash get the image (never cached outside the browser); anonymous
  // callers do not; a document has no preview.
  const preview = await call('GET', `${T}/${asset._id}/preview`, { headers: { accept: 'image/webp' } })
  assert.equal(preview.status, 200, preview.text.slice(0, 300))
  assert.match(preview.headers.get('content-type') ?? '', /^image\//)
  assert.equal(preview.headers.get('cache-control'), 'private, no-store')
  assert.equal((await call('GET', `${T}/${asset._id}/preview`, viewer)).status, 200)
  assert.equal((await call('GET', `${T}/${asset._id}/preview`, { anonymous: true })).status, 401)
  const none = await call('GET', `${T}/p1/preview`)
  assert.equal(none.status, 404)
  assert.ok(none.json.error.hint)
  ok(await call('POST', `${T}/restore`, { body: { id: asset._id } }))
  assert.equal((await call('GET', url, { anonymous: true })).status, 200)
  assert.equal(app.store.load(ds()).get(asset._id)?._createdAt, asset._createdAt, 'keeps its creation time')
  ok(await call('DELETE', `${A}/assets/production/${asset._id}`))
  ok(await call('POST', `${T}/purge`, { body: { id: asset._id } }))
  assert.equal(app.blobs.exists(app.blobKey(pid, asset.path)), false)
  assert.equal(app.blobs.exists(app.blobKey(pid, `trash/${asset.path}`)), false)
})

test('items expire with revision history (settings.history.days)', async () => {
  await create('old', 'post', { title: 'Old one' })
  await del('old')
  app.admin.db.prepare("UPDATE trash SET deleted_at = '2000-01-01T00:00:00.000Z' WHERE document_id = 'old'").run()
  const dry = await runRevisionRetention(app, pid, { dryRun: true })
  assert.equal(dry.trashExpired, 1)
  assert.ok(app.store.trashItem(ds(), 'old'))
  const r = await runRevisionRetention(app, pid, {})
  assert.equal(r.trashExpired, 1)
  assert.equal(app.store.trashItem(ds(), 'old'), null)
  await create('kept', 'post', { title: 'Kept' })
  await del('kept')
  ok(await call('PATCH', `/v1/projects/${pid}/retention`, { body: { history: null } })) // TES-527: the one write path
  assert.equal(ok(await call('GET', `${T}?q=kept`)).items[0].expiresAt, null, 'kept while retention is off')
  ok(await call('PATCH', `/v1/projects/${pid}/retention`, { body: { history: 90 } }))
})

test('MCP: list, restore with a dry run; deleting permanently is Studio only (no tool, call_api refused), a person does it', async () => {
  await create('m1', 'post', { title: 'Agent made' })
  await del('m1')
  const tok = await h.token(['content:read', 'content:write', 'content:publish'], { label: 'Agent' })
  const l = await mcp(tok, 'list_deleted_documents', { q: 'agent made' })
  assert.ok(!l.isError, l.content[0].text)
  assert.deepEqual(l.structuredContent.items.map((x: any) => x.id), ['m1'])
  const one = await mcp(tok, 'list_deleted_documents', { id: 'm1' })
  assert.equal(one.structuredContent.document.title, 'Agent made')
  const dry = await mcp(tok, 'restore_deleted_document', { id: 'm1', dryRun: true })
  assert.equal(dry.structuredContent.dryRun, true)
  assert.ok(app.store.trashItem(ds(), 'm1'))
  const r = await mcp(tok, 'restore_deleted_document', { id: 'm1' })
  assert.equal(r.structuredContent.restoredAs, 'published')
  await del('m1')
  // TES-856: purge_deleted_document is not a tool, for an admin agent either; call_api refuses the route with the Studio address.
  const admin = await h.token(['admin'], { label: 'Admin agent' })
  for (const t of [tok, admin]) {
    const listed = (await call('POST', '/mcp?toolsets=all', { token: t, body: { jsonrpc: '2.0', id: rpcId++, method: 'tools/list' } })).json.result.tools.map((x: any) => x.name)
    assert.ok(!listed.includes('purge_deleted_document'))
    const gone = await call('POST', '/mcp?toolsets=all', { token: t, body: { jsonrpc: '2.0', id: rpcId++, method: 'tools/call', params: { name: 'purge_deleted_document', arguments: { id: 'm1', confirm: true } } } })
    assert.equal(gone.json.error?.data?.code, 'unknown_tool', gone.text)
  }
  const viaApi = await mcp(admin, 'call_api', { method: 'POST', path: `${T}/purge`, body: { id: 'm1' }, confirm: true })
  assert.equal(viaApi.isError, true)
  assert.equal(JSON.parse(viaApi.content[0].text).error.code, 'studio_only', viaApi.content[0].text)
  assert.match(JSON.parse(viaApi.content[0].text).error.details.url, /\/trash$/)
  assert.ok(app.store.trashItem(ds(), 'm1'), 'still in the Trash')
  // The owner in the Studio deletes it permanently.
  ok(await call('POST', `${T}/purge`, { body: { id: 'm1' } }))
  assert.equal(app.store.trashItem(ds(), 'm1'), null)
})
