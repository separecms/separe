// TES-548: near-duplicate images. The perceptual hash, the warning in the upload result (HTTP and upload_asset), the
// asset detail's similar list, GET …/similar and list_similar_assets, the list filters, the background job, and the
// rules: a warning never blocks, other datasets and private files never show, callers without library access see nothing.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { securityHarness } from './security-helpers.ts'
import { randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { imageHash, hashDistance, backfillImageHashes, forgetHashes, nearDuplicateIds, projectHashes, ensureHash } from '../src/media/similar.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`

/** A picture of coloured circles: different seeds look different, re-encodings of one seed look alike. */
function picture(seed: number, w = 1200, ht = 800) {
  let x = seed * 9301 + 49297
  const rnd = () => ((x = (x * 9301 + 49297) % 233280) / 233280)
  let shapes = ''
  for (let i = 0; i < 25; i++) shapes += `<circle cx="${rnd() * w}" cy="${rnd() * ht}" r="${20 + rnd() * 200}" fill="rgb(${(rnd() * 255) | 0},${(rnd() * 255) | 0},${(rnd() * 255) | 0})" opacity="0.8"/>`
  return sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${ht}"><rect width="${w}" height="${ht}" fill="#888"/>${shapes}</svg>`))
}
const upload = (bytes: Buffer, name: string, opts: { dataset?: string; token?: string; query?: string } = {}) =>
  h.call('POST', `${P}/assets/images/${opts.dataset ?? 'production'}?filename=${name}${opts.query ?? ''}`, { raw: new Uint8Array(bytes), token: opts.token })
const mcp = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  return r.json.result ? { error: r.json.result.isError ? r.json.result.content[0].text : null, data: r.json.result.isError ? null : JSON.parse(r.json.result.content[0].text) } : { error: JSON.stringify(r.json.error), data: null }
}

const original = await picture(1).jpeg({ quality: 92 }).toBuffer()
const copy = await sharp(original).resize(600).jpeg({ quality: 50 }).toBuffer() // a smaller, recompressed copy
const other = await picture(2).png().toBuffer()
const first = await upload(original, 'hero.jpg')
assert.equal(first.status, 201, first.text)
const heroId = first.json.document._id

test('the hash: copies are close, different pictures far, flat images have none', async () => {
  const a = (await imageHash(original))!, b = (await imageHash(copy))!, c = (await imageHash(other))!
  assert.match(a, /^[0-9a-f]{32}$/)
  assert.ok(hashDistance(a, b) <= 6, `copy distance ${hashDistance(a, b)}`)
  assert.ok(hashDistance(a, c) > 30, `other distance ${hashDistance(a, c)}`)
  assert.equal(await imageHash(await sharp({ create: { width: 50, height: 50, channels: 3, background: '#123456' } }).png().toBuffer()), '')
  assert.equal(await imageHash(new Uint8Array([1, 2, 3])), null, 'unreadable: nothing to store, tried again later')
})

test('upload: a near-duplicate is stored and named in the result as a warning (HTTP and upload_asset)', async () => {
  assert.equal(first.json.similar, undefined, 'the first upload has nothing like it')
  const r = await upload(copy, 'hero-small.jpg')
  assert.equal(r.status, 201, r.text) // never a block
  assert.equal(r.json.deduplicated, false)
  assert.equal(r.json.similar.length, 1)
  const s = r.json.similar[0]
  assert.equal(s._id, heroId)
  assert.equal(s.filename, 'hero.jpg')
  assert.ok(s.distance <= 6 && s.similarity >= 95, JSON.stringify(s))
  assert.deepEqual(s.dimensions, { width: 1200, height: 800 })
  const unrelated = await upload(other, 'other.png')
  assert.equal(unrelated.status, 201)
  assert.equal(unrelated.json.similar, undefined)
  // upload_asset names them too, with a hint for the next step.
  const tok = await h.token(['content:read', 'assets:write'])
  const third = await sharp(original).webp({ quality: 40 }).toBuffer()
  const m = await mcp(tok, 'upload_asset', { base64: third.toString('base64'), filename: 'hero.webp' })
  assert.equal(m.error, null)
  assert.ok(m.data.similar.some((x: { _id: string }) => x._id === heroId))
  assert.match(m.data.similarHint, /list_similar_assets/)
})

test('detail, GET …/similar and list_similar_assets list them nearest first; maxDistance narrows', async () => {
  const d = await h.call('GET', `${P}/assets/production/${heroId}`)
  assert.equal(d.status, 200)
  assert.ok(d.json.similar.length >= 2, JSON.stringify(d.json.similar))
  assert.ok(!d.json.similar.some((x: { _id: string }) => x._id === heroId), 'never the asset itself')
  const r = await h.call('GET', `${P}/assets/production/${heroId}/similar`)
  assert.equal(r.status, 200)
  assert.equal(r.json.hashed, true)
  assert.equal(r.json.maxDistance, 12)
  const ds = r.json.similar.map((x: { distance: number }) => x.distance)
  assert.deepEqual(ds, [...ds].sort((a: number, b: number) => a - b))
  assert.equal((await h.call('GET', `${P}/assets/production/${heroId}/similar?maxDistance=0&limit=1`)).json.similar.length <= 1, true)
  assert.equal((await h.call('GET', `${P}/assets/production/${heroId}/similar?maxDistance=99`)).status, 400)
  const tok = await h.token(['content:read'])
  const m = await mcp(tok, 'list_similar_assets', { id: heroId })
  assert.equal(m.error, null)
  assert.deepEqual(m.data.similar.map((x: { _id: string }) => x._id), r.json.similar.map((x: { _id: string }) => x._id))
  // TES-638: with id, pageSize is how many of the nearest (no limit next to page).
  assert.deepEqual((await mcp(tok, 'list_similar_assets', { id: heroId, pageSize: 1 })).data.similar.map((x: { _id: string }) => x._id), r.json.similar.slice(0, 1).map((x: { _id: string }) => x._id))
  // A file asset is not an image.
  const pdf = await h.call('POST', `${P}/assets/files/production?filename=a.pdf`, { raw: new TextEncoder().encode('%PDF-1.4\n%%EOF') })
  assert.equal((await h.call('GET', `${P}/assets/production/${pdf.json.document._id}/similar`)).json.error.code, 'not_an_image')
})

test('list filters: duplicates=1 (with facets.nearDuplicates) and similarTo', async () => {
  const all = await h.call('GET', `${P}/assets/production?kind=image`)
  const dups = await h.call('GET', `${P}/assets/production?duplicates=1`)
  assert.equal(dups.status, 200)
  const ids = dups.json.assets.map((a: { _id: string }) => a._id)
  assert.ok(ids.includes(heroId))
  assert.ok(!ids.some((id: string) => all.json.assets.find((a: { _id: string; originalFilename: string }) => a._id === id)?.originalFilename === 'other.png'))
  assert.equal(dups.json.facets.nearDuplicates, ids.length)
  assert.equal(all.json.facets.nearDuplicates, undefined, 'the default list does not pay for the near-duplicate pass')
  const like = await h.call('GET', `${P}/assets/production?similarTo=${heroId}`)
  assert.ok(like.json.assets.length >= 2 && !like.json.assets.some((a: { _id: string }) => a._id === heroId))
  const tok = await h.token(['content:read'])
  const m = await mcp(tok, 'list_similar_assets', {}) // without id: every image with a near-duplicate
  assert.deepEqual(m.data.assets.map((a: { _id: string }) => a._id).sort(), [...ids].sort())
})

test('denials: anonymous, callers without content:read, other datasets and private files never see similar assets', async () => {
  assert.equal((await h.call('GET', `${P}/assets/production/${heroId}/similar`, { anonymous: true })).status, 401)
  // Write-only access: the upload is stored, without a list of library images.
  const writeOnly = await h.token(['dictionary:register'])
  assert.equal((await h.call('GET', `${P}/assets/production/${heroId}/similar`, { token: writeOnly })).status, 403)
  const m = await mcp(writeOnly, 'list_similar_assets', { id: heroId })
  assert.ok(m.error, 'list_similar_assets needs content:read')
  // A token of another dataset cannot ask about production at all, and staging's own copy never lists production's.
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/datasets`, { body: { name: 'staging' } })).status, 201)
  const staging = await h.token(['content:read', 'assets:write'], { datasets: ['staging'] })
  assert.equal((await h.call('GET', `${P}/assets/production/${heroId}/similar`, { token: staging })).status, 403)
  const inStaging = await upload(await sharp(original).resize(800).jpeg({ quality: 70 }).toBuffer(), 'staging-hero.jpg', { dataset: 'staging', token: staging })
  assert.equal(inStaging.status, 201, inStaging.text)
  assert.equal(inStaging.json.similar, undefined, 'production images are not candidates in staging')
  // A private file (a form upload or a file of a private document) is never a candidate, and gets no warning.
  const priv = await upload(await sharp(original).resize(700).jpeg({ quality: 60 }).toBuffer(), 'private.jpg', { query: '&private=1' })
  assert.equal(priv.status, 201, priv.text)
  assert.equal(priv.json.similar, undefined)
  const after = await h.call('GET', `${P}/assets/production/${heroId}/similar`)
  assert.ok(!after.json.similar.some((x: { _id: string }) => x._id.startsWith('private-') || x._id === priv.json.document._id))
  assert.ok(!after.json.similar.some((x: { _id: string }) => x._id === inStaging.json.document._id))
})

test('the background job hashes images stored without a hash, a bounded number per run', async () => {
  h.app.admin.db.prepare('DELETE FROM asset_phashes WHERE project_id = ?').run(h.pid)
  forgetHashes(h.app.admin.db)
  const r1 = await backfillImageHashes(h.app, { limit: 2 })
  assert.equal(r1.hashed, 2)
  assert.ok(r1.remaining >= 1)
  const r2 = await backfillImageHashes(h.app)
  assert.equal(r2.remaining, 0)
  const r3 = await backfillImageHashes(h.app)
  assert.deepEqual(r3, { hashed: 0, remaining: 0, dropped: 0 })
  const rows = h.app.admin.db.prepare('SELECT COUNT(*) AS n FROM asset_phashes WHERE project_id = ?').get(h.pid) as { n: number }
  assert.ok(rows.n >= 4)
  assert.ok((await h.call('GET', `${P}/assets/production/${heroId}/similar`)).json.similar.length >= 2)
  assert.ok(h.app.jobs !== undefined)
})

test('review: the banded index finds exactly the pairs a full comparison finds, and is cached on the hashed set', () => {
  const db = new DatabaseSync(':memory:')
  db.exec('CREATE TABLE asset_phashes (project_id TEXT NOT NULL, sha1 TEXT NOT NULL, phash TEXT NOT NULL, PRIMARY KEY (project_id, sha1))')
  let gen = 0
  const app = { admin: { db }, store: { generation: () => gen } } as any
  const ctx = { project: { id: 'p' }, ds: { id: 'ds1', name: 'production' } } as any
  const flip = (hex: string, bits: number[]) => { const b = [...Buffer.from(hex, 'hex')]; for (const i of bits) b[i >> 3] ^= 0x80 >> (i & 7); return Buffer.from(b).toString('hex') }
  const assets: any[] = [], hashes: string[] = []
  const add = (hash: string) => {
    const sha1 = randomBytes(20).toString('hex')
    db.prepare('INSERT INTO asset_phashes VALUES (?, ?, ?)').run('p', sha1, hash)
    assets.push({ _id: `image-${sha1}-10x10-jpg`, _type: 'separe.imageAsset', assetId: sha1, extension: 'jpg' })
    hashes.push(hash)
  }
  for (let i = 0; i < 3000; i++) add(randomBytes(16).toString('hex'))
  // Planted look-alikes 1, 6, 12 and 13 bits away (13 is past the default 12), with the flips spread over every band.
  for (const [i, n] of [[10, 1], [20, 6], [30, 12], [40, 13]] as const) add(flip(hashes[i], Array.from({ length: n }, (_, k) => Math.floor((k * 128) / n) + 3)))
  forgetHashes(db)
  projectHashes(db, 'p')
  const got = nearDuplicateIds(app, ctx, assets)
  const want = new Set<string>()
  for (let i = 0; i < hashes.length; i++) for (let j = i + 1; j < hashes.length; j++) if (hashDistance(hashes[i], hashes[j]) <= 12) { want.add(assets[i]._id); want.add(assets[j]._id) }
  assert.deepEqual([...got].sort(), [...want].sort())
  for (const i of [10, 20, 30]) assert.ok(got.has(assets[i]._id), `pair ${i} found`)
  assert.ok(!got.has(assets[40]._id), '13 bits apart is not similar')
  gen++ // a document write elsewhere in the dataset: the answer is reused
  assert.equal(nearDuplicateIds(app, ctx, assets), got)
})

test('review: deleting an image drops its hash unless another dataset keeps the file; the job sweeps orphans', async () => {
  const pic = await picture(42).jpeg().toBuffer()
  const a = await upload(pic, 'gdpr.jpg')
  const sha = a.json.document.assetId as string
  const has = () => !!h.app.admin.db.prepare('SELECT 1 FROM asset_phashes WHERE project_id = ? AND sha1 = ?').get(h.pid, sha)
  assert.ok(has())
  // The same file in staging keeps the hash while production deletes it.
  const st = await upload(pic, 'gdpr.jpg', { dataset: 'staging' })
  assert.equal(st.status, 201, st.text)
  assert.equal((await h.call('DELETE', `${P}/assets/production/${a.json.document._id}`)).status, 200)
  assert.ok(has(), 'staging still uses the file')
  assert.equal((await h.call('DELETE', `${P}/assets/staging/${st.json.document._id}`)).status, 200)
  assert.ok(!has(), 'no asset uses the file: its hash is gone')
  // An orphan row (deleted by another process, say) is swept by the job.
  h.app.admin.db.prepare('INSERT INTO asset_phashes (project_id, sha1, phash) VALUES (?, ?, ?)').run(h.pid, 'f'.repeat(40), '0'.repeat(32))
  forgetHashes(h.app.admin.db)
  const r = await backfillImageHashes(h.app)
  assert.ok(r.dropped >= 1)
  assert.equal(h.app.admin.db.prepare('SELECT 1 FROM asset_phashes WHERE sha1 = ?').get('f'.repeat(40)), undefined)
})

test('review: a hash that fails is not stored (tried again later); only a flat image is stored as no-hash', async () => {
  const doc = { _id: 'image-' + 'e'.repeat(40) + '-10x10-jpg', _type: 'separe.imageAsset', assetId: 'e'.repeat(40), extension: 'jpg', path: 'images/missing-file.jpg' }
  assert.equal(await ensureHash(h.app, h.pid, doc), '')
  assert.equal(h.app.admin.db.prepare('SELECT 1 FROM asset_phashes WHERE sha1 = ?').get('e'.repeat(40)), undefined, 'a missing file stores nothing')
  const flat = await upload(await sharp({ create: { width: 64, height: 64, channels: 3, background: '#224466' } }).png().toBuffer(), 'flat.png')
  const row = h.app.admin.db.prepare('SELECT phash FROM asset_phashes WHERE sha1 = ?').get(flat.json.document.assetId) as { phash: string }
  assert.equal(row.phash, '', 'a confirmed flat image is marked, so the job does not retry it')
})
