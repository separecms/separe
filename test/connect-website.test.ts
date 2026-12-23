// TES-746: the values of the Studio's "Connect your website" dialog: the preview URL carries the page in `redirect`
// ({path}, the document's URL from the project's URL patterns), and the env file names the server's public URL when
// the browser reached it under another loopback name.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { connectCase, connectedPreview, draftPreviewUrl, isLocalOrigin, originOf, separeUrlFor, suggestWebsite, urlPatterns, websiteOrigin, websiteProblems } from '../admin/src/lib/connect-website.ts'
import { fillPreviewUrl } from '../src/preview/preview.ts'

test('the preview URL opens the document at its path', () => {
  const url = draftPreviewUrl('http://localhost:3000')
  assert.equal(url, 'http://localhost:3000/api/draft-mode/enable?redirect={path}')
  assert.equal(fillPreviewUrl(url, { path: '/blog/hello' }), 'http://localhost:3000/api/draft-mode/enable?redirect=%2Fblog%2Fhello')
})

test('TES-980: connecting again keeps the stored preview secret; only a project without one gets a new one', () => {
  const make = () => 'new-secret'
  assert.deepEqual(connectedPreview('https://www.example.com', undefined, make), { url: draftPreviewUrl('https://www.example.com'), secret: 'new-secret' })
  assert.deepEqual(connectedPreview('https://www.example.com', { secret: '' }, make).secret, 'new-secret')
  assert.deepEqual(connectedPreview('https://www.example.com', { secret: 'in-use' }, () => assert.fail('a stored secret is kept')), { url: draftPreviewUrl('https://www.example.com'), secret: 'in-use' })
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

test('TES-960: a new address keeps what was set up in the preview URL', () => {
  const at = (stored: string, origin: string) => connectedPreview(origin, { url: stored, secret: 's' }, () => assert.fail()).url
  assert.equal(at('http://localhost:3000/preview?site=main&to={path}', 'https://www.example.com'), 'https://www.example.com/preview?site=main&to={path}')
  assert.equal(at('https://www.example.com/x/{path}', 'https://www.example.com'), 'https://www.example.com/x/{path}')
  assert.equal(at('not an address', 'https://www.example.com'), draftPreviewUrl('https://www.example.com'))
})

test('TES-960: an address as people type it', () => {
  for (const [typed, origin] of [['www.example.com', 'https://www.example.com'], [' https://Blog.Example.com/about?x=1 ', 'https://blog.example.com'], ['localhost:3000', 'http://localhost:3000'], ['http://blog.localhost:3000/', 'http://blog.localhost:3000'],
    ['http://intranet', 'http://intranet'], ['example.com:8443', 'https://example.com:8443'], ['', null], ['blog', null], ['my site.com', null], ['ftp://example.com', null], ['mailto:a@example.com', null], ['https://', null], ['javascript:alert(1)', null]] as const) {
    assert.equal(websiteOrigin(typed), origin, typed)
  }
  assert.deepEqual(['http://localhost:3000', 'http://blog.localhost:3000', 'http://127.0.0.1', 'https://www.example.com', 'nonsense'].map(isLocalOrigin), [true, true, true, false, false])
  assert.equal(originOf('https://{site}.example.com/draft?to={path}'), 'https://{site}.example.com')
})

test('TES-960: what connecting an address means for the project as it is', () => {
  const site = (id: string, url: string, previewUrl?: string) => ({ id, name: id, url, previewUrl })
  const preview = { url: 'https://www.example.com/api/draft?to={path}' }
  const kind = (origin: string, s: Parameters<typeof connectCase>[1]) => connectCase(origin, s).kind
  assert.equal(kind('https://www.example.com', {}), 'first')
  assert.equal(kind('https://www.example.com', { sites: [], preview: { url: '' } }), 'first')
  assert.equal(kind('https://www.example.com', { preview }), 'same')
  assert.deepEqual(connectCase('https://blog.example.com', { preview }), { kind: 'choose', current: 'https://www.example.com' })
  const sites = [site('main', 'https://www.example.com'), site('blog', 'https://blog.example.com', 'http://localhost:3001/api/draft?to={path}')]
  assert.deepEqual(connectCase('http://localhost:3001', { sites, preview }), { kind: 'known', site: sites[1] })
  assert.equal(kind('https://www.example.com', { sites, preview }), 'known')
  assert.equal(kind('https://shop.example.com', { sites, preview }), 'more')
})

test('TES-960: names, ids and problems of the websites', () => {
  assert.deepEqual(suggestWebsite('https://blog.example.com', ['main']), { id: 'blog', name: 'Blog' })
  assert.deepEqual(suggestWebsite('https://www.spring-sale.com', ['main']), { id: 'spring-sale', name: 'Spring Sale' })
  assert.deepEqual(suggestWebsite('https://main.example.com', ['main']), { id: 'main-2', name: 'Main' })
  assert.deepEqual(suggestWebsite('http://localhost:3001', ['main']), { id: 'site-2', name: '' })
  const main = { id: 'main', name: 'Main', url: 'https://www.example.com' }
  assert.deepEqual(websiteProblems([main, { id: 'blog', name: 'Blog', url: 'blog.example.com' }]), [{}, {}])
  assert.deepEqual(Object.keys(websiteProblems([main, { id: 'Blog!', name: ' ', url: 'nope' }])[1]).sort(), ['id', 'name', 'url'])
  const twin = websiteProblems([main, { id: 'main', name: 'Blog', url: 'www.example.com/blog' }])[1]
  assert.match(twin.id!, /this ID/); assert.match(twin.url!, /this address/)
})
