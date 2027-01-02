// A website with more pages than one query parameter holds (64 KB of ids, about 1,600 pages with the usual ids): the SEO rules
// still apply to its sitemap, and the analysis, the audit and the sitemap check still answer.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'

const dir = mkdtempSync(join(tmpdir(), 'separe-seo-many-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-1'
await app.plugins.register(['builtin:seo'])
const http = createHttpApp(app)
after(async () => { await app.plugins.dispose(); rmSync(dir, { recursive: true, force: true }) })

let cookie = '', csrf = ''
async function call(method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { cookie, 'x-csrf-token': csrf, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined })
  const set = res.headers.get('set-cookie')
  if (set?.startsWith('separe_session=')) cookie = set.split(';')[0]
  const text = await res.text()
  let json: any = text
  try { json = JSON.parse(text) } catch { /* text */ }
  assert.ok(res.status < 300, `${method} ${path}: ${res.status} ${text.slice(0, 400)}`)
  return json
}

test('2,000 pages: the sitemap leaves out the hidden page, and the check, the audit and the analysis answer', async () => {
  const s = await call('POST', '/v1/auth/setup', { setupToken: 'setup-1', email: 'o@test.dev', password: 'password1234', projectName: 'Many' })
  csrf = s.csrfToken
  const pid = s.project.id
  await call('POST', `/v1/projects/${pid}/schema/deploy`, { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'seo', type: 'seo' }] }] } })
  await call('PATCH', `/v1/projects/${pid}/i18n`, { i18n: { permalinks: { post: { pattern: '/blog/{slug}' } } } })
  await call('PUT', `/v1/projects/${pid}/sites`, { sites: [{ id: 'main', name: 'Many', url: 'https://many.test' }] })
  const N = 2000
  const ids = Array.from({ length: N }, () => randomUUID())
  assert.ok(Buffer.byteLength(JSON.stringify(ids)) > 65_536, 'more ids than one parameter holds')
  for (let i = 0; i < N; i += 1000) await call('POST', `/p/${pid}/v1/data/mutate/production`, { mutations: ids.slice(i, i + 1000).map((_id, j) => ({ create: { _id, _type: 'post', title: `Post ${i + j}`, slug: { _type: 'slug', current: `post-${i + j}` }, ...(i + j === N - 1 ? { seo: { noIndex: true } } : {}) } })) })
  const urls = (await call('GET', `/p/${pid}/v1/routes/production/sitemap?site=main`)).map((e: any) => e.url)
  assert.ok(urls.includes('https://many.test/blog/post-0'))
  assert.ok(!urls.includes(`https://many.test/blog/post-${N - 1}`), 'the hidden page is not in the sitemap')
  const check = await call('GET', `/plugins/seo/${pid}/sitemap/check?site=main`)
  assert.deepEqual(check.excluded.map((x: any) => [x.id, x.reason]), [[ids[N - 1], 'noindex']])
  assert.equal(check.total, urls.length)
  assert.equal((await call('GET', `/plugins/seo/${pid}/audit?limit=10`)).truncated, true)
  assert.equal((await call('GET', `/plugins/seo/${pid}/analyze?id=${ids[0]}`)).url, 'https://many.test/blog/post-0')

  // TES-1020: after a publish only the changed documents are read again, and the answer follows every kind of change.
  const listed = async () => new Map((await call('GET', `/p/${pid}/v1/routes/production/sitemap?site=main`)).map((e: any) => [e.url, e]))
  const mutate = (mutations: unknown[]) => call('POST', `/p/${pid}/v1/data/mutate/production`, { mutations })
  const url = (i: number) => `https://many.test/blog/post-${i}`
  await mutate([{ patch: { id: ids[0], set: { seo: { _type: 'seo', noIndex: true } } } }, { patch: { id: ids[N - 1], set: { seo: { _type: 'seo', noIndex: false } } } }, { patch: { id: ids[1], set: { seo: { _type: 'seo', canonical: 'https://elsewhere.test/x' } } } }, { delete: { id: ids[2] } }])
  let now = await listed()
  assert.deepEqual([now.has(url(0)), now.has(url(N - 1)), now.has(url(1)), now.has(url(2)), now.has(url(3))], [false, true, false, false, true])
  await mutate([{ patch: { id: ids[0], unset: ['seo'] } }, { patch: { id: ids[1], unset: ['seo'] } }])
  now = await listed()
  assert.deepEqual([now.has(url(0)), now.has(url(1)), now.size], [true, true, N], 'every page but the deleted one, and the homepage')

  // The keyphrases stay on the server: the panel gets the documents that compete with this one, or asks for a phrase.
  const kp = (i: number, focusKeyphrase: string) => ({ patch: { id: ids[i], set: { seo: { _type: 'seo', focusKeyphrase } } } })
  await mutate([kp(10, 'flat white'), kp(11, ' Flat White '), kp(12, 'cortado')])
  const context = await call('GET', `/plugins/seo/${pid}/context?id=${ids[10]}&locale=en`)
  assert.deepEqual([context.keyphrase, context.otherKeyphrases.map((k: any) => k.id)], ['flat white', [ids[11]]])
  assert.deepEqual((await call('GET', `/plugins/seo/${pid}/context?id=${ids[13]}&locale=en`)).otherKeyphrases, [])
  const asked = async (q: string) => (await call('GET', `/plugins/seo/${pid}/keyphrases${q}`)).keyphrases.map((k: any) => k.id)
  assert.deepEqual(await asked(`?keyphrase=CORTADO&id=${ids[10]}`), [ids[12]])
  assert.deepEqual(await asked(`?keyphrase=cortado&id=${ids[12]}`), [])
  assert.deepEqual(await asked('?keyphrase='), [])
  assert.equal((await asked('')).length, 3)
  assert.deepEqual(app.plugins.plugins.get('seo')!.health.errors, [])
})

test('what the sitemap rules keep of a document: read again with another _rev, and always when an item shows at a time', async () => {
  const { keptExtract } = await import('../plugins/seo/studio/lib/sitemap.js' as string)
  const kept = new Map()
  const image = { _type: 'image', asset: { _ref: 'image-a-1x1-png' } }
  const doc = { _id: 'a', _rev: '1', _type: 'post', hero: image }
  const read = (d: any, opts = {}) => keptExtract(kept)(d, { seoField: 'seo', ...opts })
  const first = read(doc)
  assert.deepEqual([first.images, first.robots.noIndex, first.canonical], [[{ ref: 'image-a-1x1-png' }], false, ''])
  assert.equal(read({ ...doc, hero: null }), first, 'the same _rev is the same document')
  assert.deepEqual(read({ ...doc, _rev: '2', hero: null, seo: { noIndex: true } }).robots, { noIndex: true, excludeFromSitemap: false, noImageIndex: false })
  const at = (ms: number) => new Date(Date.now() + ms).toISOString()
  const timed = (from: string) => ({ _id: 'b', _rev: '1', _type: 'post', sections: [{ _type: 'hero', _visibleFrom: from, picture: image }] })
  assert.equal(read(timed(at(60_000))).images.length, 0)
  assert.equal(read(timed(at(-60_000))).images.length, 1, 'nothing is kept of a document whose section appears at a time')
  assert.deepEqual([...kept.keys()], ['a'])
})
