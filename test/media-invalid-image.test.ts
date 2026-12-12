// TES-812: a damaged image (a PNG cut short) is refused with 422 invalid_image and a hint on every upload path, not a
// 500 internal_error. The same bytes uploaded as a file are stored as they are (nothing decodes them).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { securityHarness } from './security-helpers.ts'

const h = await securityHarness()
const { app, call, pid } = h
test.after(() => h.cleanup())
const P = `/p/${pid}/v1`

const writer = await h.token(['content:read', 'content:write', 'assets:write'])
const reader = await h.token(['content:read'])
const full = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#336699' } }).png().toBuffer()
// The header and the start of the pixel data: sniffs as a PNG, does not decode.
const truncated = new Uint8Array(full.subarray(0, Math.floor(full.length / 2)))
const assets = () => [...app.store.load(app.dataset(app.project(pid), 'production')).values()].filter((d) => String(d._type).startsWith('separe.'))
const tool = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  const res = r.json.result
  return { isError: !!res.isError, data: JSON.parse(res.content[0].text) }
}
const assertInvalidImage = (err: { code: string; hint?: string; message: string }) => {
  assert.equal(err.code, 'invalid_image')
  assert.match(err.message, /not a readable image/)
  assert.match(err.hint ?? '', /export it again/i)
}

test('HTTP: a truncated PNG upload is 422 invalid_image with a hint, and stores nothing', async () => {
  const before = assets().length
  const r = await call('POST', `${P}/assets/images/production?filename=broken.png`, { token: writer, raw: truncated as BodyInit, headers: { 'content-type': 'image/png' } })
  assert.equal(r.status, 422, r.text)
  assertInvalidImage(r.json.error)
  assert.equal(assets().length, before)
  // A cut header fails in the first read, also 422.
  const header = await call('POST', `${P}/assets/images/production?filename=head.png`, { token: writer, raw: new Uint8Array(full.subarray(0, 40)) as BodyInit })
  assert.equal(header.status, 422, header.text)
  assert.equal(header.json.error.code, 'invalid_image')
})

test('HTTP: the same bytes as a file are stored as they are', async () => {
  const r = await call('POST', `${P}/assets/files/production?filename=broken.png`, { token: writer, raw: truncated as BodyInit })
  assert.equal(r.status, 201, r.text)
  assert.match(r.json.document._id, /^file-/)
})

test('HTTP: a credential without assets:write is refused before the bytes are read', async () => {
  const r = await call('POST', `${P}/assets/images/production?filename=broken.png`, { token: reader, raw: truncated as BodyInit })
  assert.equal(r.status, 403, r.text)
  assert.equal(r.json.error.code, 'forbidden')
})

test('HTTP: a damaged thumbnail is 422 invalid_image', async () => {
  const file = await call('POST', `${P}/assets/files/production?filename=notes.txt`, { token: writer, raw: new TextEncoder().encode('notes') as BodyInit })
  assert.equal(file.status, 201, file.text)
  const r = await call('PUT', `${P}/assets/production/${file.json.document._id}/thumbnail`, { token: writer, raw: truncated as BodyInit })
  assert.equal(r.status, 422, r.text)
  assertInvalidImage(r.json.error)
})

test('MCP upload_asset: a truncated PNG is invalid_image with a hint', async () => {
  const before = assets().length
  const r = await tool(writer, 'upload_asset', { base64: Buffer.from(truncated).toString('base64'), filename: 'broken.png' })
  assert.equal(r.isError, true)
  assertInvalidImage(r.data.error)
  assert.equal(assets().length, before)
  // A read-only credential is refused for its permission, not for the bytes.
  const denied = await tool(reader, 'upload_asset', { base64: Buffer.from(truncated).toString('base64'), filename: 'broken.png' })
  assert.equal(denied.isError, true)
  assert.notEqual(denied.data.error?.code, 'invalid_image')
})
