// TES-477: files follow the visibility of their documents. A document that becomes public takes its private files into
// the media library; one that becomes private takes the library files only private documents use into private storage,
// and their public URLs stop working. Files something public still uses stay public. The move is one operation for the
// caller, never breaks a reference, and a crash halfway is finished on the next start.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { securityHarness } from './security-helpers.ts'
import { fileFollow, rewriteRefs } from '../src/media/follow.ts'
import { privateBlobKey } from '../src/forms/signed.ts'
import { collectRefs } from '../src/content/service.ts'
import type { Doc } from '../src/query/index.ts'
import { releases } from '../src/releases/service.ts'
import { systemCtx, replaceDataset } from '../src/dataops/core.ts'
import { dataops } from '../src/dataops/service.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const get = (url: string, headers: Record<string, string> = {}) => h.http.request(url.startsWith('http') ? url : `http://cms.test${url}`, { headers })
const ds = () => h.app.admin.dataset(h.pid, 'production')!
const raw = () => h.app.store.load(ds())
const jobs = () => (h.app.admin.db.prepare('SELECT id, moved, attempts, error, next_attempt_at, failed_at FROM visibility_file_jobs ORDER BY created_at, id').all() as unknown as { id: string; moved: string | null; attempts: number; error: string | null; next_attempt_at: string | null; failed_at: string | null }[])
const img = (id: string) => ({ _type: 'image', asset: { _type: 'reference', _ref: id } })
const ref = (id: string) => ({ _type: 'reference', _ref: id })
type Auth = { token?: string; cookie?: string; csrf?: string; anonymous?: boolean }
const act = (actions: unknown[], auth: Auth = {}, dryRun = false) => h.call('POST', `${P}/data/actions/production`, { ...auth, body: { actions, ...(dryRun ? { dryRun } : {}) } })
const setVisibility = (id: string, visibility: unknown, auth: Auth = {}, dryRun = false) => act([{ actionType: 'separe.action.document.visibility', publishedId: id, visibility }], auth, dryRun)
const mutate = (mutations: unknown[], auth: Auth = {}) => h.call('POST', `${P}/data/mutate/production`, { ...auth, body: { mutations } })
let n = 0
/** A distinct picture each time (the colour makes the content hash). */
const picture = async () => { n++; return new Uint8Array(await sharp({ create: { width: 40 + n, height: 30, channels: 3, background: { r: (n * 37) % 255, g: (n * 91) % 255, b: 200 } } }).png().toBuffer()) }
const upload = async (priv: boolean, auth: Auth = {}) => {
  const r = await h.call('POST', `${P}/assets/images/production${priv ? '?private=1' : ''}`, { ...auth, raw: await picture() })
  assert.equal(r.status < 300, true, r.text)
  return r.json.document as Doc & { url: string | null }
}
const publicFile = (id: string) => `/images/${h.pid}/production/${id.replace(/^(private-)?image-/, '').replace(/-(\d+x\d+)-(\w+)$/, '-$1.$2')}`
const privateBlob = (id: string) => h.app.privateBlobs.exists(privateBlobKey(h.pid, id.replace(/^(private-)?image-/, '').replace(/-(\d+x\d+)-(\w+)$/, '-$1.$2')))
const refsOf = (id: string) => collectRefs(raw().get(id)).map((r) => r.id).filter((x) => /image-/.test(x))

test('setup: pages in a tree and posts, with per-document visibility', async () => {
  const d = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [
    { name: 'page', type: 'document', tree: {}, perDocumentVisibility: true, fields: [{ name: 'title', type: 'string' }, { name: 'cover', type: 'image' }, { name: 'gallery', type: 'array', of: [{ type: 'image' }] }] },
    { name: 'post', type: 'document', perDocumentVisibility: true, fields: [{ name: 'title', type: 'string' }, { name: 'cover', type: 'image' }] },
    { name: 'kb', type: 'document', visibility: 'private', perDocumentVisibility: true, fields: [{ name: 'title', type: 'string' }, { name: 'cover', type: 'image' }] },
  ] } } })
  assert.equal(d.status, 200, d.text)
})

test('a document that becomes private takes the library files only it uses; shared files stay public', async () => {
  const own = await upload(false), shared = await upload(false)
  assert.equal((await mutate([
    { create: { _id: 'plan', _type: 'post', title: 'Plan', cover: img(own._id) } },
    { create: { _id: 'drafts.plan', _type: 'post', title: 'Plan (draft)', cover: img(shared._id) } },
    { create: { _id: 'news', _type: 'post', title: 'News', cover: img(shared._id) } },
  ])).status, 200)
  assert.equal((await get(publicFile(own._id))).status, 200)
  // The confirmation dialog's numbers.
  const dry = await setVisibility('plan', 'private', {}, true)
  assert.deepEqual(dry.json.visibilityChanges.files, { toPublic: 0, toPrivate: 1, stayPublic: 1 })
  assert.equal(jobs().length, 0, 'a dry run leaves no job')
  assert.equal((await get(publicFile(own._id))).status, 200)
  const r = await setVisibility('plan', 'private')
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.visibilityChanges.files, { toPublic: 0, toPrivate: 1, stayPublic: 1 })
  // The answer comes when the files are in place: the reference points at the private twin, the public URL is gone.
  assert.equal(jobs().length, 0)
  assert.deepEqual(refsOf('plan'), [`private-${own._id}`])
  assert.deepEqual(refsOf('drafts.plan'), [shared._id])
  assert.equal(raw().has(own._id), false)
  const priv = raw().get(`private-${own._id}`)!
  assert.deepEqual({ private: priv.private, url: priv.url, path: priv.path }, { private: true, url: null, path: `private/${publicFile(own._id).split('/').pop()}` })
  assert.equal((await get(publicFile(own._id))).status, 404, 'the old public URL stops working')
  assert.ok(privateBlob(own._id))
  assert.equal((await get(publicFile(shared._id))).status, 200, 'a file a public document uses stays public')
  assert.ok(raw().has(shared._id))
  // Not in the library any more, not in the Trash; readers get a signed URL.
  const lib = await h.call('GET', `${P}/assets/production?pageSize=200`)
  assert.doesNotMatch(lib.text, new RegExp(own._id))
  const signed = await h.call('GET', `${P}/assets/private-url/production/private-${own._id}`)
  assert.equal(signed.status, 200, signed.text)
  assert.equal((await get(signed.json.url)).status, 200)
  assert.equal((await h.call('GET', `${P}/assets/private-url/production/private-${own._id}`, { anonymous: true })).status, 401)
  // History and validation: the document is valid, the change is not an edit.
  const info = await h.call('GET', `${P}/data/info/production/plan`)
  assert.equal(info.json.validation.valid, true, JSON.stringify(info.json.validation))
})

test('a document that becomes public takes its private files into the library', async () => {
  const before = raw().get('plan')!
  const r = await setVisibility('plan', 'public', {}, true)
  assert.deepEqual(r.json.visibilityChanges.files, { toPublic: 1, toPrivate: 0, stayPublic: 0 })
  assert.equal((await setVisibility('plan', 'public')).status, 200)
  const id = String(refsOf('plan')[0])
  assert.match(id, /^image-/)
  const asset = raw().get(id)!
  assert.equal(asset.private, undefined)
  assert.match(String(asset.url), /^http:\/\/cms\.test\/images\//)
  assert.equal((await get(String(asset.url))).status, 200, 'the website can show it')
  assert.equal(raw().has(`private-${id}`), false)
  assert.equal(privateBlob(id), false, 'the private copy is gone')
  assert.equal(jobs().length, 0)
  // Anonymous readers get the image through the document.
  const q = await h.call('POST', `${P}/data/query/production`, { anonymous: true, body: { query: '*[_id == "plan"][0]{"url": cover.asset->url}' } })
  assert.equal(q.json.result.url, asset.url)
  assert.notEqual(raw().get('plan')!._rev, before._rev)
  // Idempotent: the same switch again moves nothing and leaves no job.
  const again = await setVisibility('plan', 'public')
  assert.equal(again.status, 200)
  assert.equal(again.json.visibilityChanges, undefined)
  assert.equal(jobs().length, 0)
})

test('files uploaded into a private document: public with it, also when another private document shares them', async () => {
  const a = await upload(true), b = await upload(true)
  assert.match(a._id, /^private-image-/)
  assert.equal((await mutate([
    { create: { _id: 'k1', _type: 'kb', title: 'K1', cover: img(a._id) } },
    { create: { _id: 'k2', _type: 'kb', title: 'K2', cover: img(a._id) } },
    { create: { _id: 'k3', _type: 'kb', title: 'K3', cover: img(b._id) } },
  ])).status, 200)
  assert.equal((await setVisibility('k1', 'public')).status, 200)
  const pub = a._id.slice('private-'.length)
  // Every reference moved in the same transaction: the private document that shares the file points at the public one.
  assert.deepEqual([refsOf('k1'), refsOf('k2'), refsOf('k3')], [[pub], [pub], [b._id]])
  assert.equal(raw().get('k1')!._rev, raw().get('k2')!._rev)
  assert.equal(raw().has(a._id), false)
  // Back to private: k2 (private) also uses it, nothing public does, so it goes private again.
  assert.equal((await setVisibility('k1', null)).status, 200)
  assert.deepEqual([refsOf('k1'), refsOf('k2')], [[a._id], [a._id]])
  assert.equal((await get(publicFile(pub))).status, 404)
})

test('the same file already in the library: references move over, nothing is duplicated', async () => {
  const bytes = await picture()
  const lib = (await h.call('POST', `${P}/assets/images/production`, { raw: bytes })).json.document as Doc
  const priv = (await h.call('POST', `${P}/assets/images/production?private=1`, { raw: bytes })).json.document as Doc
  assert.equal(priv._id, `private-${lib._id}`)
  assert.equal((await mutate([{ create: { _id: 'k4', _type: 'kb', title: 'K4', cover: img(priv._id) } }, { create: { _id: 'other', _type: 'post', title: 'Other', cover: img(lib._id) } }])).status, 200)
  assert.equal((await setVisibility('k4', 'public')).status, 200)
  assert.deepEqual(refsOf('k4'), [lib._id])
  assert.equal(raw().has(priv._id), false)
  // And back: the public post still uses the library file, so it stays public and k4 keeps pointing at it.
  const back = await setVisibility('k4', 'private')
  assert.deepEqual(back.json.visibilityChanges.files, { toPublic: 0, toPrivate: 0, stayPublic: 1 })
  assert.deepEqual(refsOf('k4'), [lib._id])
  assert.equal((await get(String(lib.url))).status, 200)
})

test('inheritance: a section that becomes private takes the files of its pages; moving a page out brings them back', async () => {
  const cover = await upload(false), inner = await upload(false), both = await upload(false)
  assert.equal((await mutate([
    { create: { _id: 'section', _type: 'page', title: 'Section' } },
    { create: { _id: 'child', _type: 'page', title: 'Child', parent: ref('section'), cover: img(cover._id), gallery: [{ _key: 'a', ...img(inner._id) }, { _key: 'b', ...img(both._id) }] } },
    { create: { _id: 'sibling', _type: 'page', title: 'Sibling', parent: ref('section'), cover: img(both._id) } },
    { create: { _id: 'outside', _type: 'page', title: 'Outside' } },
  ])).status, 200)
  const dry = await setVisibility('section', 'private', {}, true)
  assert.deepEqual(dry.json.visibilityChanges.files, { toPublic: 0, toPrivate: 3, stayPublic: 0 }, 'a file two pages of the section share moves with them')
  const r = await setVisibility('section', 'private')
  assert.equal(r.json.visibilityChanges.toPrivate, 3)
  assert.deepEqual(refsOf('child'), [`private-${cover._id}`, `private-${inner._id}`, `private-${both._id}`])
  assert.deepEqual(refsOf('sibling'), [`private-${both._id}`])
  for (const a of [cover, inner, both]) assert.equal((await get(publicFile(a._id))).status, 404)
  // The page moves out of the section: public again, with its files. The one the sibling shares becomes public too
  // (a public page shows it), and the private sibling points at the same public file.
  const out = await h.call('POST', `${P}/tree/production/page/move`, { body: { id: 'child', parent: 'outside' } })
  assert.equal(out.status, 200, out.text)
  assert.deepEqual(out.json.visibilityChanges.files, { toPublic: 3, toPrivate: 0, stayPublic: 0 })
  assert.deepEqual(refsOf('child'), [cover._id, inner._id, both._id])
  assert.deepEqual(refsOf('sibling'), [both._id])
  for (const a of [cover, inner, both]) assert.equal((await get(publicFile(a._id))).status, 200)
  // And back in: what only private pages use goes private; `both` too (child and sibling are both private now).
  assert.equal((await h.call('POST', `${P}/tree/production/page/move`, { body: { id: 'child', parent: 'section' } })).status, 200)
  assert.deepEqual(refsOf('sibling'), [`private-${both._id}`])
  assert.equal(jobs().length, 0)
})

test('permissions: only who may change visibility moves files; assets:write is not needed; private files stay closed', async () => {
  const lib = await upload(false)
  assert.equal((await mutate([{ create: { _id: 'perm', _type: 'post', title: 'Perm', cover: img(lib._id) } }])).status, 200)
  const writer = await h.token(['content:read', 'content:write'])
  assert.equal((await setVisibility('perm', 'private', { token: writer })).status, 403)
  assert.deepEqual(refsOf('perm'), [lib._id])
  assert.equal((await get(publicFile(lib._id))).status, 200)
  // A publisher without assets:write: the files follow the document (it is a consequence of the switch, not an upload).
  const publisher = await h.token(['content:read', 'content:write', 'content:publish'], { types: { read: ['*', 'post'] } })
  const r = await setVisibility('perm', 'private', { token: publisher })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(refsOf('perm'), [`private-${lib._id}`])
  // The private file: no signed URL for a token without the grant, none for anonymous; the swap is system-only.
  const site = await h.token(['content:read'])
  assert.equal((await h.call('GET', `${P}/assets/private-url/production/private-${lib._id}`, { token: site })).status, 404)
  assert.equal((await h.call('GET', `${P}/assets/private-url/production/private-${lib._id}`, { anonymous: true })).status, 401)
  const ctx = { project: h.app.admin.project(h.pid)!, ds: ds(), access: h.app.identity.access({ kind: 'token', token: h.app.admin.tokenBySecret(publisher)! } as never, h.pid) }
  assert.throws(() => h.app.content.swapAssets(ctx, { assets: [], remove: [], documents: [] }), /admin/)
  // Activity: the move is recorded.
  const log = await h.call('GET', `/v1/projects/${h.pid}/activity?limit=20`)
  assert.equal(log.status, 200, log.text)
  assert.match(log.text, /asset\./)
})

test('a crash halfway is finished later: after the copy, and after the documents were swapped', async () => {
  const follow = fileFollow(h.app)
  const one = await upload(false)
  assert.equal((await mutate([{ create: { _id: 'crash1', _type: 'post', title: 'Crash 1', cover: img(one._id) } }])).status, 200)
  // 1. The process dies after the blob was copied: the document still points at the public file, which still works.
  follow.onStep = (step) => { if (step === 'copied') throw new Error('crash after copy') }
  assert.equal((await setVisibility('crash1', 'private')).status, 200)
  assert.equal(jobs().length, 1)
  assert.equal(jobs()[0].moved, null)
  assert.deepEqual(refsOf('crash1'), [one._id], 'no broken reference')
  assert.ok(raw().has(one._id))
  assert.equal((await h.call('POST', `${P}/data/query/production`, { body: { query: 'count(*[_id == "crash1"])' }, anonymous: true })).json.result, 0, 'the document itself is private at once')
  follow.onStep = undefined
  await follow.resume()
  assert.equal(jobs().length, 0)
  assert.deepEqual(refsOf('crash1'), [`private-${one._id}`])
  assert.equal((await get(publicFile(one._id))).status, 404)
  // 2. It dies after the documents were swapped, before the old blob was deleted: the row remembers what to delete.
  const two = await upload(false)
  assert.equal((await mutate([{ create: { _id: 'crash2', _type: 'post', title: 'Crash 2', cover: img(two._id) } }])).status, 200)
  follow.onStep = (step) => { if (step === 'swapped') throw new Error('crash after swap') }
  assert.equal((await setVisibility('crash2', 'private')).status, 200)
  assert.deepEqual(refsOf('crash2'), [`private-${two._id}`])
  assert.equal(jobs().length, 1)
  assert.match(String(jobs()[0].moved), new RegExp(two._id))
  assert.ok(h.app.blobs.exists(h.app.blobKey(h.pid, String(two.path))), 'the old blob is still there')
  assert.equal((await get(publicFile(two._id))).status, 404, 'and no longer served: no asset names it')
  follow.onStep = undefined
  await follow.resume()
  assert.equal(jobs().length, 0)
  assert.equal((await get(publicFile(two._id))).status, 404)
  // 3. The other direction, and the document switched back before the job ran: the job follows the document as it is.
  follow.onStep = (step) => { if (step === 'copied') throw new Error('crash after copy') }
  assert.equal((await setVisibility('crash2', 'public')).status, 200)
  assert.deepEqual(refsOf('crash2'), [`private-${two._id}`])
  assert.equal((await setVisibility('crash2', 'private')).status, 200)
  follow.onStep = undefined
  await follow.resume()
  assert.equal(jobs().length, 0)
  assert.deepEqual(refsOf('crash2'), [`private-${two._id}`])
  assert.ok(privateBlob(two._id))
  assert.equal((await get(publicFile(two._id))).status, 404, 'the copy made for the cancelled move is not served: no asset names it')
})

test('a missing file, a file used by project settings and a waiting release never break the document', async () => {
  const gone = await upload(false), logo = await upload(false)
  assert.equal((await mutate([{ create: { _id: 'm1', _type: 'post', title: 'M1', cover: img(gone._id) } }, { create: { _id: 'm2', _type: 'post', title: 'M2', cover: img(logo._id) } }])).status, 200)
  h.app.blobs.delete(h.app.blobKey(h.pid, String(gone.path)))
  assert.equal((await setVisibility('m1', 'private')).status, 200)
  assert.deepEqual(refsOf('m1'), [gone._id], 'nothing to move: the asset stays as it is')
  assert.equal(jobs().length, 0)
  // A release holds a version of another document with the file: it stays public (the version would lose its image).
  const sys = systemCtx(h.app, h.app.admin.project(h.pid)!, ds())
  const rel = releases(h.app).create(sys, { title: 'Spring' })
  releases(h.app).putVersion(sys, rel.id, 'm2', { document: { title: 'M2 in spring', cover: img(logo._id) } })
  const r = await setVisibility('m2', 'private')
  assert.deepEqual(r.json.visibilityChanges.files, { toPublic: 0, toPrivate: 0, stayPublic: 1 })
  assert.deepEqual(refsOf('m2'), [logo._id])
})

test('versions waiting in releases follow a moved file: the release still publishes (0.63 review)', async () => {
  const sys = systemCtx(h.app, h.app.admin.project(h.pid)!, ds())
  const svc = releases(h.app)
  // To public: a private document with a private file, and a release that holds its next version with the same file.
  const secret = await upload(true)
  assert.equal((await mutate([{ create: { _id: 'rv1', _type: 'post', title: 'RV1', _visibility: 'private', cover: img(secret._id) } }])).status, 200)
  const rel = svc.create(sys, { title: 'Next' })
  svc.putVersion(sys, rel.id, 'rv1', { document: { title: 'RV1 next', cover: img(secret._id) } })
  const rev = svc.store.version(ds().id, rel.id, 'rv1')!.rev
  const lib = secret._id.replace(/^private-/, '')
  assert.equal((await setVisibility('rv1', 'public')).status, 200)
  assert.deepEqual(refsOf('rv1'), [lib])
  assert.equal(raw().has(secret._id), false)
  const version = svc.store.version(ds().id, rel.id, 'rv1')!
  assert.deepEqual(collectRefs(version.document as Doc).map((x) => x.id), [lib], 'the version names the library file')
  assert.equal(version.rev, rev, 'not an edit of the version')
  assert.deepEqual((await h.call('POST', `${P}/data/query/production`, { body: { query: '*[_id == "rv1"][0].cover.asset->_id', perspective: `release:${rel.id}` } })).json.result, lib)
  assert.equal(svc.publish(sys, rel.id).release.state, 'published')
  assert.equal(raw().get('rv1')!.title, 'RV1 next')
  assert.deepEqual(refsOf('rv1'), [lib])
  // To private: an archived release does not keep a file public, and its version follows too (it can come back).
  const own = await upload(false)
  assert.equal((await mutate([{ create: { _id: 'rv2', _type: 'post', title: 'RV2', cover: img(own._id) } }])).status, 200)
  const old = svc.create(sys, { title: 'Shelved' })
  svc.putVersion(sys, old.id, 'rv2', { document: { title: 'RV2 shelved', cover: img(own._id) } })
  svc.archive(sys, old.id)
  const r = await setVisibility('rv2', 'private')
  assert.deepEqual(r.json.visibilityChanges.files, { toPublic: 0, toPrivate: 1, stayPublic: 0 })
  assert.deepEqual(refsOf('rv2'), [`private-${own._id}`])
  assert.deepEqual(collectRefs(svc.store.version(ds().id, old.id, 'rv2')!.document as Doc).map((x) => x.id), [`private-${own._id}`])
  svc.unarchive(sys, old.id)
  assert.equal(svc.publish(sys, old.id).release.state, 'published')
  assert.equal(jobs().length, 0)
})

test('a library file a member profile shows stays public (0.63 review)', async () => {
  const portrait = await upload(false)
  assert.equal((await mutate([{ create: { _id: 'bio', _type: 'post', title: 'Bio', cover: img(portrait._id) } }])).status, 200)
  const user = (h.app.admin.db.prepare('SELECT id FROM users LIMIT 1').get() as { id: string }).id
  h.app.admin.db.prepare('INSERT INTO project_profiles (project_id, user_id, is_public, slug, fields, updated_at) VALUES (?, ?, 1, NULL, ?, ?)')
    .run(h.pid, user, JSON.stringify({ portrait: img(portrait._id) }), new Date().toISOString())
  const r = await setVisibility('bio', 'private')
  assert.deepEqual(r.json.visibilityChanges.files, { toPublic: 0, toPrivate: 0, stayPublic: 1 })
  assert.deepEqual(refsOf('bio'), [portrait._id])
  assert.equal((await get(publicFile(portrait._id))).status, 200)
  h.app.admin.db.prepare('DELETE FROM project_profiles WHERE project_id = ? AND user_id = ?').run(h.pid, user)
})

test('a request waits for the files of its own writes only (0.63 review)', async () => {
  const slow = await upload(false)
  assert.equal((await mutate([{ create: { _id: 'slow', _type: 'post', title: 'Slow', cover: img(slow._id) } }])).status, 200)
  // A slow private storage (S3): the copy of the job takes as long as the test wants.
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  const store = h.app.privateBlobs as unknown as { existsAsync?: (key: string) => Promise<boolean>; putAsync?: (key: string, body: Uint8Array) => Promise<void>; put(key: string, body: Uint8Array): void; exists(key: string): boolean }
  store.existsAsync = async (key) => store.exists(key)
  store.putAsync = async (key, body) => { await gate; store.put(key, body) }
  try {
    let answered = false
    const switching = setVisibility('slow', 'private').then((r) => { answered = true; return r })
    await new Promise((resolve) => setTimeout(resolve, 30))
    // Other requests answer while the job runs: a query, a write to another document, a second project's request.
    const others = Promise.all([
      h.call('POST', `${P}/data/query/production`, { anonymous: true, body: { query: 'count(*)' } }),
      mutate([{ create: { _id: 'meanwhile', _type: 'post', title: 'Meanwhile' } }]),
    ])
    let timer: NodeJS.Timeout | undefined
    const first = await Promise.race([others.then(() => 'others'), new Promise((resolve) => { timer = setTimeout(() => resolve('timeout'), 5000) })])
    clearTimeout(timer)
    assert.equal(first, 'others', 'requests that started no job do not wait for one')
    assert.equal(answered, false, 'the switch itself answers when its files are in place')
    assert.deepEqual(refsOf('slow'), [slow._id])
    release()
    const r = await switching
    assert.equal(r.status, 200, r.text)
    assert.deepEqual(refsOf('slow'), [`private-${slow._id}`])
    assert.equal(jobs().length, 0)
  } finally { release(); delete store.existsAsync; delete store.putAsync }
})

test('pages that become private on the upgrade take their files too (0.63 review)', async () => {
  const pic = await upload(false)
  assert.equal((await mutate([
    { create: { _id: 'up-sec', _type: 'page', title: 'Old section', _visibility: 'private' } },
    { create: { _id: 'up-kid', _type: 'page', title: 'Old child', parent: ref('up-sec'), cover: img(pic._id) } },
  ])).status, 200)
  // As 0.62 stored it: the child of a private page had nothing inherited and was public, with a library file.
  const legacy: Doc = { ...raw().get('up-kid')!, _rev: 'legacy-up' }
  delete legacy._inheritedVisibility
  h.app.store.commit(ds(), { transactionId: 'legacy-up', author: 'test', upserts: [legacy], deletes: [], validation: new Map(), mutations: [], kinds: new Map(), schemaVersion: 0 })
  assert.deepEqual(refsOf('up-kid'), [pic._id])
  assert.equal((await get(publicFile(pic._id))).status, 200)
  // The first read after the upgrade.
  h.app.content.recheckInherited(h.pid)
  assert.equal((await h.call('POST', `${P}/data/query/production`, { anonymous: true, body: { query: 'count(*[_id == "up-kid"])' } })).json.result, 0)
  await fileFollow(h.app).idle()
  assert.equal(jobs().length, 0)
  assert.deepEqual(refsOf('up-kid'), [`private-${pic._id}`])
  assert.equal((await get(publicFile(pic._id))).status, 404)
})

test('TES-509: imports, restores and promotions move the files of the documents whose visibility they change', async () => {
  const pic = await upload(false), other = await upload(false)
  assert.equal((await mutate([
    { create: { _id: 'imp-sec', _type: 'page', title: 'Imported section' } },
    { create: { _id: 'imp-kid', _type: 'page', title: 'Imported child', parent: ref('imp-sec'), cover: img(pic._id) } },
    { create: { _id: 'imp-post', _type: 'post', title: 'Imported post', cover: img(other._id) } },
  ])).status, 200)
  const project = h.app.project(h.pid)
  const withVisibility = (d: Doc, v: 'private' | undefined): Doc => { const c = { ...d }; if (v) c._visibility = v; else delete c._visibility; return c }
  const replace = (kind: string, change: (d: Doc) => Doc) => replaceDataset(h.app, project, ds(), [...raw().values()].map(change), { author: 'test', kind })
  // An import makes the section private: its child inherits that, and the library file only the child uses goes private.
  replace('import', (d) => (d._id === 'imp-sec' ? withVisibility(d, 'private') : d))
  await fileFollow(h.app).idle()
  assert.equal(raw().get('imp-kid')!._inheritedVisibility, 'private')
  assert.deepEqual(refsOf('imp-kid'), [`private-${pic._id}`])
  assert.equal((await get(publicFile(pic._id))).status, 404)
  // A restore that makes it public again brings the file back to the library; a document's own switch counts too.
  replace('restore', (d) => (d._id === 'imp-sec' ? withVisibility(d, undefined) : d._id === 'imp-post' ? withVisibility(d, 'private') : d))
  await fileFollow(h.app).idle()
  assert.equal(raw().get('imp-kid')!._inheritedVisibility, undefined)
  assert.deepEqual(refsOf('imp-kid'), [pic._id])
  assert.equal((await get(publicFile(pic._id))).status, 200)
  assert.deepEqual(refsOf('imp-post'), [`private-${other._id}`])
  // A promotion from another dataset does the same in its target.
  const st = h.app.admin.createDataset(h.pid, 'stage509', 'private')
  replaceDataset(h.app, project, st, [...raw().values()].map((d) => (d._id === 'imp-post' ? withVisibility(d, undefined) : d)), { author: 'test', kind: 'import' })
  const r = await dataops(h.app).promote(h.pid, 'stage509', 'production', { mode: 'all', author: 'test' })
  assert.equal(r.dryRun, false)
  await fileFollow(h.app).idle()
  assert.deepEqual(refsOf('imp-post'), [other._id])
  assert.equal((await get(publicFile(other._id))).status, 200)
  assert.equal(jobs().length, 0)
})

test('rewriteRefs changes only references, at any depth, and copies only what changes', () => {
  const doc = { _id: 'd', _type: 'x', title: 'image-a', cover: img('image-a'), body: [{ _key: 'k', children: [{ asset: ref('image-a') }, { asset: ref('image-b') }] }], untouched: { deep: [1, 2] } }
  const out = rewriteRefs(doc, new Map([['image-a', 'private-image-a']])) as typeof doc
  assert.equal(out.title, 'image-a')
  assert.equal(out.cover.asset._ref, 'private-image-a')
  assert.deepEqual(out.body[0].children.map((c) => c.asset._ref), ['private-image-a', 'image-b'])
  assert.equal(out.untouched, doc.untouched)
  assert.equal(doc.cover.asset._ref, 'image-a')
  assert.equal(rewriteRefs(doc, new Map([['zzz', 'y']])), doc)
})
