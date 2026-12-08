// TES-311: the Studio's hashed scripts and styles are served compressed (brotli or gzip, as the browser accepts),
// cached forever, and identical to the file once decoded. Needs a built Studio (admin/dist); skipped without one.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { brotliDecompressSync, gunzipSync } from 'node:zlib'
import { securityHarness } from './security-helpers.ts'

const ASSETS = join(import.meta.dirname, '..', 'admin', 'dist', 'assets')
const js = existsSync(ASSETS) ? readdirSync(ASSETS).find((f) => f.endsWith('.js')) : undefined

test('Studio assets are compressed for browsers that accept it', { skip: !js && 'admin/dist is not built' }, async () => {
  const h = await securityHarness()
  const raw = readFileSync(join(ASSETS, js!))
  const get = (enc?: string) => h.http.request(`http://cms.test/admin/assets/${js}`, { headers: enc ? { 'accept-encoding': enc } : {} })

  const br = await get('gzip, deflate, br')
  assert.equal(br.status, 200)
  assert.equal(br.headers.get('content-encoding'), 'br')
  assert.equal(br.headers.get('vary'), 'Accept-Encoding')
  assert.match(br.headers.get('cache-control') ?? '', /immutable/)
  const brBody = Buffer.from(await br.arrayBuffer())
  assert.ok(brBody.length < raw.length)
  assert.deepEqual(brotliDecompressSync(brBody), raw)

  const gz = await get('gzip')
  assert.equal(gz.headers.get('content-encoding'), 'gzip')
  assert.deepEqual(gunzipSync(Buffer.from(await gz.arrayBuffer())), raw)

  const plain = await get()
  assert.equal(plain.headers.get('content-encoding'), null)
  assert.deepEqual(Buffer.from(await plain.arrayBuffer()), raw)

  // Pages are not: they carry a per-request CSP and the project meta element.
  const page = await h.http.request('http://cms.test/admin/projects', { headers: { 'accept-encoding': 'br' } })
  assert.equal(page.headers.get('content-encoding'), null)
})
