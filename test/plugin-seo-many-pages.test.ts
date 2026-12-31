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
  assert.deepEqual(app.plugins.plugins.get('seo')!.health.errors, [])
})
