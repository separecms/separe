// TES-982: private and public files and folders of the media library, in a project whose only dataset is public. The
// rule (own state, or a private folder above), the write paths with their permission and their numbers, every way a file
// could open by accident, and the read paths: anonymous callers and tokens without the grant see nothing, members and
// tokens with the grant do.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { securityHarness } from './security-helpers.ts'
import { PRIVATE_MEDIA } from '../src/auth/permissions.ts'

const h = await securityHarness()
after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const A = `${P}/assets/production`
let shade = 0
const png = () => sharp({ create: { width: 40, height: 20, channels: 3, background: { r: (shade += 7) % 256, g: (shade * 3) % 256, b: (shade * 5) % 256 } } }).png().toBuffer()
const plain = (u: string) => String(u).split('?')[0]
const up = async (query = '', opts: { token?: string; raw?: Buffer; kind?: string; expect?: number } = {}) => {
  const r = await h.call('POST', `${P}/assets/${opts.kind ?? 'images'}/production${query}`, { raw: new Uint8Array(opts.raw ?? await png()), token: opts.token })
  if (opts.expect) assert.equal(r.status, opts.expect, r.text)
  else assert.ok(r.status < 300, r.text)
  return r.json as { document: { _id: string; url: string; assetId: string }; visibility: string; error?: any }
}
const mkdir = async (name: string, extra: Record<string, unknown> = {}) => {
  const r = await h.call('POST', `${A}/folders`, { body: { name, ...extra } })
  assert.equal(r.status, 201, r.text)
  return r.json.folder as { id: string; visibility: string; ownVisibility: string }
}
const bulk = (body: Record<string, unknown>, o: Record<string, unknown> = {}) => h.call('POST', `${A}/bulk`, { body: { action: 'update', ...body }, ...o })
const folder = (id: string, body: Record<string, unknown>, o: Record<string, unknown> = {}) => h.call('PATCH', `${A}/folders/${id}`, { body, ...o })
const anon = async (url: string) => (await h.http.request(plain(url))).status
const state = async (id: string) => { const a = (await h.call('GET', `${A}/${id}`)).json.asset; return [a.visibility, a.ownVisibility, a.privateBecauseOf?.name ?? null] }
const query = async (q: string, o: Record<string, unknown> = { anonymous: true }) => (await h.call('GET', `${P}/data/query/production?query=${encodeURIComponent(q)}`, o)).json.result

assert.equal((await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [
  { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'cover', type: 'image' }, { name: 'internal', type: 'image', visibility: 'private' }, { name: 'link', type: 'reference', to: [{ type: 'page' }] }] },
] } } })).status, 200)
const plainToken = await h.token(['content:read', 'content:publish', 'assets:write'])
const grant = await h.token(['content:read', 'content:publish', 'assets:write'], { types: { read: ['*', PRIVATE_MEDIA], write: null } })
const noPublish = await h.token(['content:read', 'assets:write'], { types: { read: ['*', PRIVATE_MEDIA], write: null } })
const member = await h.member('reader@sec.test', 'viewer')

test('a private file in a project whose only dataset is public: 403 for anonymous and a token without the grant', async () => {
  const f = await up('?visibility=private')
  assert.equal(f.visibility, 'private')
  const url = plain(f.document.url)
  assert.equal(h.app.admin.datasets(h.pid).length, 1)
  for (const u of [url, `${url}?w=10`, `${url}?original=1`, `${url}?dl=1`, `${url}?preset=x`]) {
    assert.equal((await h.http.request(u)).status, 403, u)
    assert.equal((await h.call('GET', u, { token: plainToken })).status, 403, u)
  }
  const refused = await h.call('GET', url, { anonymous: true })
  assert.equal(refused.json.error.code, 'invalid_signature')
  assert.match(refused.json.error.hint, /types\.read/)
  // A member (session) and a token with the grant open it, never with shared caching or CDN tags.
  for (const o of [{}, { cookie: member.cookie }, { token: grant }]) {
    const r = await h.call('GET', url, o)
    assert.equal(r.status, 200)
    assert.match(r.headers.get('cache-control') ?? '', /private/)
    assert.equal(r.headers.get('cache-tag'), null)
  }
  // API answers are signed for those who may open it, and the signed address works without credentials.
  for (const o of [{}, { token: grant }]) {
    const signed = await query(`*[_id == "${f.document._id}"][0].url`, o)
    assert.match(signed, /\?exp=\d+&sig=/)
    assert.equal((await h.http.request(signed)).status, 200)
  }
  assert.equal(await query(`*[_id == "${f.document._id}"][0].url`, { token: plainToken }), null)
})

test('queries: filters, counts, dereferences, projections and incoming references leave a private file out', async () => {
  const f = await up('?visibility=private&title=Secretplan')
  const id = f.document._id
  const w = await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: 'q-page', _type: 'page', title: 'Q', cover: { _type: 'image', asset: { _type: 'reference', _ref: id } } } }] } })
  assert.equal(w.status, 200, w.text)
  const queries: [string, (v: any) => boolean][] = [
    [`*[_id == "${id}"]`, (v) => v.length > 0],
    [`count(*[_type == "separe.imageAsset" && _id == "${id}"])`, (v) => v > 0],
    ['*[_id == "q-page"][0].cover.asset->url', (v) => !!v],
    ['*[_id == "q-page"][0]{ "a": cover.asset-> }.a', (v) => !!v],
    ['*[title match "Secretplan*"]._id', (v) => v.length > 0],
    [`*[_id == "q-page"][0]{ "x": *[_id == ^.cover.asset._ref][0]._id }.x`, (v) => !!v],
  ]
  for (const [q, sees] of queries) {
    assert.equal(sees(await query(q)), false, `anonymous: ${q}`)
    assert.equal(sees(await query(q, { token: plainToken })), false, `token: ${q}`)
    assert.equal(sees(await query(q, { cookie: member.cookie })), true, `member: ${q}`)
    assert.equal(sees(await query(q, { token: grant })), true, `grant: ${q}`)
  }
  const doc = async (o: Record<string, unknown>) => (await h.call('GET', `${P}/data/doc/production/${id}`, o)).json.documents?.length ?? 0
  assert.deepEqual([await doc({ anonymous: true }), await doc({ token: plainToken }), await doc({ token: grant })], [0, 0, 1])
})

test('the library: a token without the grant does not find the file anywhere', async () => {
  const dir = await mkdir('Hidden count', { visibility: 'private' })
  const f = await up(`?folder=${dir.id}`)
  const id = f.document._id
  const ids = async (o: Record<string, unknown>, q = '') => ((await h.call('GET', `${A}?pageSize=200${q}`, o)).json.assets as any[]).map((a) => a._id)
  assert.equal((await ids({ token: plainToken })).includes(id), false)
  assert.equal((await ids({ token: grant })).includes(id), true)
  assert.equal((await ids({}, '&visibility=private')).includes(id), true)
  assert.equal((await ids({}, '&visibility=public')).includes(id), false)
  assert.equal((await h.call('GET', `${A}?visibility=secret`)).json.error.code, 'invalid_visibility')
  const facets = (await h.call('GET', A)).json.facets.visibility
  assert.ok(facets.private >= 1)
  assert.equal((await h.call('GET', A, { token: plainToken })).json.facets.visibility.private, 0)
  for (const path of ['', '/similar', '/rendition']) assert.equal((await h.call('GET', `${A}/${id}${path}`, { token: plainToken })).status, 404, path)
  assert.equal((await h.call('POST', `${A}/zip`, { token: plainToken, body: { ids: [id] } })).status, 404)
  assert.equal((await h.call('POST', `${A}/zip`, { token: grant, body: { ids: [id] } })).status, 200)
  assert.equal((await h.call('DELETE', `${A}/${id}`, { token: plainToken })).status, 404)
  assert.equal((await bulk({ ids: [id], addTags: ['x'] }, { token: plainToken })).status, 404)
  const count = async (o: Record<string, unknown>) => (await h.call('GET', `${A}/folders/${dir.id}`, o)).json.folder?.assetCount
  assert.deepEqual([await count({ token: plainToken }), await count({ token: grant })], [undefined, 1])
  const total = async (o: Record<string, unknown>) => JSON.stringify((await h.call('GET', `${A}/stats`, o)).json).includes(id)
  assert.equal(await total({ token: plainToken }), false)
  // The Trash keeps it hidden too.
  assert.equal((await h.call('DELETE', `${A}/${id}`)).status, 200)
  const trashed = async (o: Record<string, unknown>) => (await h.call('GET', `${P}/trash/production`, o)).text.includes(id)
  assert.deepEqual([await trashed({ token: plainToken }), await trashed({ token: grant }), await trashed({})], [false, true, true])
  assert.equal(await anon(f.document.url), 404)
})

test('a file is private when a folder above it is; it keeps its own state', async () => {
  const top = await mkdir('Documents')
  const sub = await mkdir('Contracts', { parent: top.id })
  const a = await up(`?folder=${sub.id}`), own = await up(`?folder=${sub.id}&visibility=private`)
  assert.equal(await anon(a.document.url), 200)
  const dry = await folder(top.id, { visibility: 'private', dryRun: true })
  assert.deepEqual([dry.json.effect.toPrivate, dry.json.effect.already, dry.json.dryRun], [1, 1, true])
  assert.equal(await anon(a.document.url), 200, 'a dry run changes nothing')
  assert.equal((await folder(top.id, { visibility: 'private' })).status, 200)
  assert.equal(await anon(a.document.url), 403)
  assert.deepEqual(await state(a.document._id), ['private', 'public', 'Documents'])
  const seen = (await h.call('GET', `${A}/folders/${sub.id}`)).json.folder
  assert.deepEqual([seen.visibility, seen.ownVisibility, seen.privateBecauseOf.name], ['private', 'public', 'Documents'])
  // No public exception inside: asking for public clears the file's own state only.
  const r = await bulk({ ids: [own.document._id], visibility: 'public' })
  assert.deepEqual([r.json.effect.toPublic.length, r.json.effect.stayPrivate.byFolder], [0, 1])
  assert.equal(await anon(own.document.url), 403)
  await bulk({ ids: [own.document._id], visibility: 'private' })
  // An upload into the folder is private from its first commit.
  const fresh = await up(`?folder=${sub.id}&visibility=public`)
  assert.equal(fresh.visibility, 'private')
  assert.equal(h.app.store.history(h.app.admin.dataset(h.pid, 'production')!, fresh.document._id, 10).length, 1)
  assert.equal(await anon(fresh.document.url), 403)
  // Opening the folder: the file with its own state stays private.
  const open = await folder(top.id, { visibility: 'public' })
  assert.deepEqual([open.json.effect.toPublic, open.json.effect.stayPrivate.own], [2, 1])
  assert.deepEqual([await anon(a.document.url), await anon(own.document.url)], [200, 403])
})

test('whatever opens a file needs content:publish; making it private does not', async () => {
  const dir = await mkdir('Gate', { visibility: 'private' })
  const inner = await mkdir('Inner', { parent: dir.id })
  const f = await up(`?folder=${dir.id}`), g = await up('?visibility=private'), deep = await up(`?folder=${inner.id}`), pub = await up()
  const ways: [string, () => Promise<any>][] = [
    ['file', () => bulk({ ids: [g.document._id], visibility: 'public' }, { token: noPublish })],
    ['move', () => bulk({ ids: [f.document._id], folder: 'root' }, { token: noPublish })],
    ['folder', () => folder(dir.id, { visibility: 'public' }, { token: noPublish })],
    ['folder move', () => folder(inner.id, { parent: 'root' }, { token: noPublish })],
    ['folder delete', () => h.call('DELETE', `${A}/folders/${dir.id}?moveTo=root`, { token: noPublish })],
  ]
  for (const [name, run] of ways) {
    const r = await run()
    assert.equal(r.status, 403, `${name}: ${r.text}`)
    assert.equal(r.json.error.code, 'media_publish_required', name)
  }
  // A token that cannot see private files cannot open them either, whatever it may publish: their folder is unknown to it.
  assert.equal((await folder(dir.id, { visibility: 'public' }, { token: plainToken })).json.error.code, 'asset_folder_not_found')
  assert.equal((await h.call('DELETE', `${A}/folders/${dir.id}?moveTo=root`, { token: plainToken })).json.error.code, 'asset_folder_not_found')
  // A dry run says it, with the numbers.
  const dry = await bulk({ ids: [g.document._id, pub.document._id], visibility: 'public', dryRun: true }, { token: noPublish })
  assert.equal(dry.status, 200, dry.text)
  assert.deepEqual([dry.json.effect.toPublic, dry.json.effect.already, dry.json.effect.required, dry.json.effect.allowed], [[g.document._id], 1, 'content:publish', false])
  for (const x of [f, g, deep]) assert.equal(await anon(x.document.url), 403)
  assert.equal((await bulk({ ids: [pub.document._id], visibility: 'private' }, { token: noPublish })).status, 200)
  assert.equal(await anon(pub.document.url), 403)
  // The same with the permission.
  assert.equal((await bulk({ ids: [f.document._id], folder: 'root' }, { token: grant })).status, 200)
  assert.equal(await anon(f.document.url), 200)
  assert.equal((await folder(inner.id, { parent: 'root' }, { token: grant })).status, 200)
  assert.equal(await anon(deep.document.url), 200)
})

test('a plain mutation neither sets the state nor opens a file', async () => {
  const dir = await mkdir('Mutate', { visibility: 'private' })
  const f = await up(`?folder=${dir.id}`), g = await up('?visibility=private')
  const mutate = (patch: Record<string, unknown>) => h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ patch }] } })
  const out = await mutate({ id: f.document._id, unset: ['folder'] })
  assert.equal(out.status, 409, out.text)
  assert.equal(out.json.error.code, 'media_visibility_api_only')
  await mutate({ id: g.document._id, unset: ['_visibility'] })
  await mutate({ id: g.document._id, set: { _visibility: 'public', _inheritedVisibility: 'public' } })
  await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: g.document._id, _type: 'separe.imageAsset', title: 'x' } }] } })
  assert.equal(await anon(g.document.url), 403)
  assert.equal(await anon(f.document.url), 403)
})

test('the documents that lose a file are named, and a public copy elsewhere is shown', async () => {
  const f = await up()
  const id = f.document._id
  await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: 'uses-it', _type: 'page', title: 'Uses it', cover: { _type: 'image', asset: { _type: 'reference', _ref: id } } } }] } })
  const dry = (await bulk({ ids: [id], visibility: 'private', dryRun: true })).json.effect
  assert.deepEqual([dry.documentCount, dry.documents[0].id, dry.documents[0].title], [1, 'uses-it', 'Uses it'])
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/datasets`, { body: { name: 'copy', visibility: 'public' } })).status, 201)
  const raw = await png()
  const here = await up('?visibility=private', { raw })
  assert.equal(await anon(here.document.url), 403)
  const there = await h.call('POST', `${P}/assets/images/copy`, { raw: new Uint8Array(raw) })
  assert.equal(there.status, 201, there.text)
  assert.equal(await anon(here.document.url), 200, 'the same bytes, public in another dataset')
  assert.deepEqual((await h.call('GET', `${A}/${here.document._id}`)).json.asset.publicCopies, ['copy'])
})

test('uploads of bytes that are here as a private file', async () => {
  const raw = await png()
  const f = await up('?visibility=private', { raw })
  const refused = await up('', { raw, token: plainToken, expect: 409 })
  assert.equal(refused.error.code, 'private_asset_exists')
  assert.equal((await up('?visibility=public', { raw })).visibility, 'private', 'an upload opens nothing')
  // The same bytes stored as the other kind would open the address of the private one.
  await up('', { raw, kind: 'files', token: plainToken, expect: 409 })
  assert.equal((await up('', { raw, kind: 'files' })).visibility, 'private')
  assert.equal(await anon(f.document.url), 403)
})

test('versions follow the file: a replacement is private at once, a restore opens nothing', async () => {
  const f = await up('?visibility=private')
  const r = await h.call('POST', `${A}/${f.document._id}/replace?filename=b.png`, { raw: new Uint8Array(await png()) })
  assert.equal(r.status, 201, r.text)
  const next = r.json.asset
  assert.deepEqual([next.visibility, await anon(next.url), await anon(f.document.url)], ['private', 403, 403])
  assert.equal((await bulk({ ids: [f.document._id], visibility: 'public' })).json.error.code, 'not_current_version')
  assert.equal((await bulk({ ids: [next._id], visibility: 'public' })).status, 200)
  assert.deepEqual([await anon(next.url), await anon(f.document.url)], [200, 200])
  assert.equal((await bulk({ ids: [next._id], visibility: 'private' })).status, 200)
  assert.deepEqual([await anon(next.url), await anon(f.document.url)], [403, 403])
  const back = await h.call('POST', `${A}/${next._id}/restore`, { body: { versionId: f.document._id } })
  assert.equal(back.status, 201, back.text)
  assert.deepEqual([await anon(next.url), await anon(f.document.url)], [403, 403])
})

test('the Trash: a file restored after its private folder was opened or deleted stays private', async () => {
  const dir = await mkdir('Gone', { visibility: 'private' })
  const f = await up(`?folder=${dir.id}`)
  assert.equal((await h.call('DELETE', `${A}/${f.document._id}`)).status, 200)
  assert.equal((await h.call('DELETE', `${A}/folders/${dir.id}`)).status, 200)
  const r = await h.call('POST', `${P}/trash/production/restore`, { body: { ids: [f.document._id] } })
  assert.ok(r.status < 300, r.text)
  assert.deepEqual(await state(f.document._id), ['private', 'private', null])
  assert.equal(await anon(f.document.url), 403)
})

test('the project setting for new files', async () => {
  assert.equal((await h.call('PATCH', `/v1/projects/${h.pid}`, { body: { settings: { media: { newFiles: 'hidden' } } } })).json.error.code, 'invalid_media_settings')
  assert.equal((await h.call('PATCH', `/v1/projects/${h.pid}`, { body: { settings: { media: { newFiles: 'private' } } } })).status, 200)
  assert.equal((await up()).visibility, 'private')
  assert.equal((await up('?visibility=public', { token: grant })).visibility, 'public')
  await h.call('PATCH', `/v1/projects/${h.pid}`, { body: { settings: { media: { newFiles: 'public' } } } })
  assert.equal((await up()).visibility, 'public')
})

test('a website document with a private file: a warning that names the file, never an error', async () => {
  const f = await up('?visibility=private'), g = await up()
  const check = async (attributes: Record<string, unknown>) => (await h.call('POST', `${P}/data/validate/production`, { body: { documents: [{ _id: 'warned', _type: 'page', title: 'A page', ...attributes }] } })).json.results[0]
  const image = (id: string) => ({ _type: 'image', asset: { _type: 'reference', _ref: id } })
  const r = await check({ cover: image(f.document._id) })
  const w = (r.warnings as { code: string; received: string; hint: string }[]).filter((x) => x.code === 'asset_private')
  assert.equal(r.valid, true, JSON.stringify(r))
  assert.equal(w.length, 1)
  assert.equal(w[0].received, f.document._id)
  assert.match(w[0].hint, /update_assets/)
  // In a private field (the team's part of a public document) it is where it belongs: no warning, and no lost image.
  const inside = await check({ internal: image(f.document._id) })
  assert.equal(inside.valid, true, JSON.stringify(inside))
  assert.equal((inside.warnings as { code: string }[]).some((x) => x.code === 'asset_private'), false)
  assert.equal((await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ create: { _id: 'internal-use', _type: 'page', title: 'Internal use', internal: image(g.document._id) } }] } })).status, 200)
  const plan = (await h.call('POST', `${P}/assets/production/bulk`, { body: { action: 'update', ids: [g.document._id], visibility: 'private', dryRun: true } })).json.effect
  assert.equal(plan.toPrivate.length, 1)
  assert.equal((plan.documents as { id: string }[]).some((d) => d.id === 'internal-use'), false)
  assert.equal(((await check({ cover: image(g.document._id) })).warnings as { code: string }[]).some((x) => x.code === 'asset_private'), false)
})
