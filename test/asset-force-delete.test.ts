// TES-532: a forced asset delete breaks the references of every document that uses the asset, so
// it needs write access to each of their types. Otherwise 403 with a hint, on the single delete, in bulk and in dry runs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { securityHarness } from './security-helpers.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`

let shared = '' // used by a post and a page
let postsOnly = '' // used by a post only
let postWriter = '' // writes posts, not pages
let mediaOnly = '' // assets:write without content:write

test('setup: an image a post and a page use, and one only a post uses', async () => {
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'cover', type: 'image' }] },
    { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'cover', type: 'image' }] },
  ] } } })).status, 200)
  const upload = async (color: string) => {
    const raw = await sharp({ create: { width: 8, height: 8, channels: 3, background: color } }).png().toBuffer()
    const r = await h.call('POST', `${P}/assets/images/production`, { raw: new Uint8Array(raw) })
    assert.ok(r.status < 300, r.text)
    return r.json.document._id as string
  }
  shared = await upload('#123456')
  postsOnly = await upload('#654321')
  const img = (ref: string) => ({ _type: 'image', asset: { _type: 'reference', _ref: ref } })
  const m = await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [
    { create: { _id: 'p1', _type: 'post', title: 'Post', cover: img(shared) } },
    { create: { _id: 'pg1', _type: 'page', title: 'Page', cover: img(shared) } },
    { create: { _id: 'p2', _type: 'post', title: 'Second post', cover: img(postsOnly) } },
  ] } })
  assert.equal(m.status, 200, m.text)
  postWriter = await h.token(['content:read', 'content:write', 'assets:write'], { types: { read: ['*'], write: ['post'] } })
  mediaOnly = await h.token(['content:read', 'assets:write'])
})

test('single delete with force: 403 with a hint when a using type is not writable; the asset stays', async () => {
  for (const token of [postWriter, mediaOnly]) {
    const r = await h.call('DELETE', `${P}/assets/production/${shared}?force=true`, { token })
    assert.equal(r.status, 403, r.text)
    assert.equal(r.json.error.code, 'forbidden')
    assert.ok(r.json.error.hint, r.text)
    assert.ok(r.json.error.details.types.includes('page'), r.text)
  }
  assert.equal((await h.call('DELETE', `${P}/assets/production/${postsOnly}?force=true`, { token: mediaOnly })).status, 403, 'no content:write at all')
  // Without force the usual 409 names the documents (nothing would break).
  assert.equal((await h.call('DELETE', `${P}/assets/production/${shared}`, { token: postWriter })).status, 409)
  const ds = () => h.app.store.load(h.app.dataset(h.app.project(h.pid), 'production'))
  assert.ok(ds().get(shared), 'the asset is still there')
})

test('bulk delete with force: blocked with the types it cannot write, also in a dry run; writable ones are deleted', async () => {
  for (const dryRun of [true, false]) {
    const r = await h.call('POST', `${P}/assets/production/bulk`, { token: postWriter, body: { action: 'delete', ids: [shared, postsOnly], force: true, dryRun } })
    assert.equal(r.status, 200, r.text)
    assert.deepEqual(r.json.blocked, [{ id: shared, referencedBy: ['p1', 'pg1'], notWritable: ['page'] }], r.text)
    assert.deepEqual(r.json.deleted, [postsOnly])
  }
  const ds = () => h.app.store.load(h.app.dataset(h.app.project(h.pid), 'production'))
  assert.ok(ds().get(shared))
  assert.equal(ds().get(postsOnly), undefined)
  // The owner writes every type: the forced delete goes through.
  const owner = await h.call('DELETE', `${P}/assets/production/${shared}?force=true`)
  assert.equal(owner.status, 200, owner.text)
})
