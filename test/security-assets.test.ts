// WS-S TES-210: assets are served from the CMS origin. Active content (SVG, text, unknown types) must never run
// script there, and uploaded SVGs are not parsed by librsvg.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { securityHarness } from './security-helpers.ts'
import { assetSecurityHeaders, svgMetadata } from '../src/media/media.ts'

const h = await securityHarness()
test.after(() => h.cleanup())

const evilSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>fetch("/v1/auth/me")</script></svg>'

test('an SVG uploaded as a file is served sandboxed (no script on the CMS origin)', async () => {
  const tok = await h.token(['content:read', 'content:write', 'assets:write'])
  const up = await h.call('POST', `/p/${h.pid}/v1/assets/files/production?filename=x.svg`, { token: tok, raw: evilSvg, headers: { 'content-type': 'image/svg+xml' } })
  assert.equal(up.status, 201, up.text)
  const path = new URL(up.json.document.url).pathname
  assert.match(path, /^\/files\/.+\.svg$/)
  const res = await h.call('GET', path, { anonymous: true })
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('content-type'), 'image/svg+xml')
  assert.match(res.headers.get('content-security-policy') ?? '', /default-src 'none'.*sandbox/)
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
})

test('an SVG uploaded as an image is sandboxed too, and its size comes from the root element', async () => {
  const tok = await h.token(['content:read', 'assets:write'])
  const up = await h.call('POST', `/p/${h.pid}/v1/assets/images/production`, { token: tok, raw: evilSvg.replace('<script>', '<script>/*2*/') })
  assert.equal(up.status, 201, up.text)
  assert.deepEqual(up.json.document.metadata.dimensions, { width: 10, height: 10, aspectRatio: 1 })
  const res = await h.call('GET', new URL(up.json.document.url).pathname, { anonymous: true })
  assert.match(res.headers.get('content-security-policy') ?? '', /sandbox/)
  const noSize = await h.call('POST', `/p/${h.pid}/v1/assets/images/production`, { token: tok, raw: '<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>' })
  assert.equal(noSize.status, 415)
})

test('raster images stay embeddable; text and unknown files are sandboxed; download names are sanitized', async () => {
  const tok = await h.token(['content:read', 'assets:write'])
  const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#f00' } }).png().toBuffer()
  const img = await h.call('POST', `/p/${h.pid}/v1/assets/images/production`, { token: tok, raw: png })
  const res = await h.call('GET', new URL(img.json.document.url).pathname, { anonymous: true })
  assert.equal(res.headers.get('content-security-policy'), null)
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
  const txt = await h.call('POST', `/p/${h.pid}/v1/assets/files/production?filename=a.txt`, { token: tok, raw: '<html><script>alert(1)</script>' })
  const t = await h.call('GET', new URL(txt.json.document.url).pathname + '?dl=a%22%0d%0aSet-Cookie:x.txt', { anonymous: true })
  assert.equal(t.status, 200)
  assert.match(t.headers.get('content-security-policy') ?? '', /sandbox/)
  assert.equal(t.headers.get('content-disposition'), 'attachment; filename="a_Set-Cookie_x.txt"')
  assert.deepEqual(Object.keys(assetSecurityHeaders('application/pdf')), ['x-content-type-options'])
  assert.ok(assetSecurityHeaders('application/octet-stream')['content-security-policy'])
})

test('svgMetadata reads width/height or the viewBox', () => {
  const e = new TextEncoder()
  assert.deepEqual(svgMetadata(e.encode('<svg width="120" height="40px">')), { width: 120, height: 40, hasAlpha: true })
  assert.deepEqual(svgMetadata(e.encode('<?xml version="1.0"?><svg viewBox="0 0 24 12">')), { width: 24, height: 12, hasAlpha: true })
})
