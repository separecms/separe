// TES-746: the values of the Studio's "Connect your website" dialog: the preview URL carries the page in `redirect`
// ({path}, the document's URL from the project's URL patterns), and the env file names the server's public URL when
// the browser reached it under another loopback name.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { connectedPreview, draftPreviewUrl, separeUrlFor, urlPatterns } from '../admin/src/lib/connect-website.ts'
import { fillPreviewUrl } from '../src/preview/preview.ts'

test('the preview URL opens the document at its path', () => {
  const url = draftPreviewUrl('http://localhost:3000')
  assert.equal(url, 'http://localhost:3000/api/draft-mode/enable?redirect={path}')
  assert.equal(fillPreviewUrl(url, { path: '/blog/hello' }), 'http://localhost:3000/api/draft-mode/enable?redirect=%2Fblog%2Fhello')
})

test('TES-980: connecting again keeps the stored preview secret; only a project without one gets a new one', () => {
  const make = () => 'new-secret'
  assert.deepEqual(connectedPreview('https://www.example.com', undefined, make), { url: draftPreviewUrl('https://www.example.com'), secret: 'new-secret' })
  assert.deepEqual(connectedPreview('https://www.example.com', '', make).secret, 'new-secret')
  assert.deepEqual(connectedPreview('https://www.example.com', 'in-use', () => assert.fail('a stored secret is kept')), { url: draftPreviewUrl('https://www.example.com'), secret: 'in-use' })
})

test('SEPARE_URL: the public URL when only the loopback name differs, else the browser address', () => {
  assert.equal(separeUrlFor('http://127.0.0.1:4501', 'http://localhost:4501/p/abc/v1'), 'http://localhost:4501')
  assert.equal(separeUrlFor('http://localhost:4501', 'http://127.0.0.1:4501/p/abc/v1'), 'http://127.0.0.1:4501')
  assert.equal(separeUrlFor('http://localhost:4501', 'http://localhost:4501/p/abc/v1'), 'http://localhost:4501')
  // Another port, another scheme or a real host: the address the browser reached.
  assert.equal(separeUrlFor('http://127.0.0.1:4502', 'http://localhost:4501/p/abc/v1'), 'http://127.0.0.1:4502')
  assert.equal(separeUrlFor('https://cms.example.com', 'http://localhost:4400/p/abc/v1'), 'https://cms.example.com')
  assert.equal(separeUrlFor('http://127.0.0.1:4400', undefined), 'http://127.0.0.1:4400')
})

test('the URL patterns the dialog names', () => {
  assert.deepEqual(urlPatterns({ post: { pattern: '/blog/{slug}' }, page: { pattern: '/{path}', parentField: 'parent' }, x: {} }), [['post', '/blog/{slug}'], ['page', '/{path}']])
  assert.deepEqual(urlPatterns(undefined), [])
})
