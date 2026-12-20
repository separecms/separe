// TES-391 (0.41): the demo seed shows the 0.40 fields with values: the showcase's external video, polygon area, code
// field and social posts (stored snapshots, no provider contact), a video block in an article body, and one deleted
// post in the Trash. The seed stays offline and deterministic; the website's tokens see the Trash only as readers.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { seed } from '../src/cli/seed.ts'

const dir = mkdtempSync(join(tmpdir(), 'separe-seed-fields-'))
after(() => rmSync(dir, { recursive: true, force: true }))

const realFetch = globalThis.fetch
let fetched: string[] = []
globalThis.fetch = (async (input: RequestInfo | URL) => { fetched.push(String(input instanceof Request ? input.url : input)); throw new Error('no network in the seed') }) as typeof fetch
after(() => { globalThis.fetch = realFetch })

const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
const seeded = await seed(app, { quiet: true, secondOrganization: false })
fetched = fetched.filter((u) => !u.startsWith('http://cms.test') && !u.startsWith('data:')) // a data: URL is in memory (the share card renderer's WebAssembly)
const http = createHttpApp(app)
const pid = seeded.project.id
const get = async (path: string, token?: string) => {
  const res = await http.request(`http://cms.test${path}`, { headers: token ? { authorization: `Bearer ${token}` } : {} })
  return { status: res.status, json: await res.json() as any }
}
const query = async (q: string, token?: string) => (await get(`/p/${pid}/v1/data/query/production?${new URLSearchParams({ query: q })}`, token)).json.result

test('the seed does not touch the network', () => {
  assert.deepEqual(fetched, [])
})

test('the showcase fills the 0.40 fields: an external clip, a polygon area, code and social posts', async () => {
  const doc = await query('*[_id == "field-showcase"][0]{ clip, area, snippet, posts, "src": separe::videoSrc(clip) }', seeded.readToken)
  assert.equal(doc.clip.provider, 'url')
  assert.equal(doc.src, doc.clip.url)
  assert.match(doc.clip.alt, /flower/)
  assert.equal(doc.area.type, 'Polygon')
  const ring = doc.area.coordinates[0]
  assert.deepEqual(ring[0], ring[ring.length - 1], 'a closed ring')
  assert.ok(ring.every(([lng, lat]: number[]) => lng > 17.09 && lng < 17.13 && lat > 48.13 && lat < 48.16), 'around the Old Town of Bratislava')
  assert.deepEqual([doc.snippet.language, doc.snippet.filename, doc.snippet.highlightedLines], ['typescript', 'summit.ts', [3, 4]])
  assert.deepEqual(doc.posts.map((p: any) => p.provider), ['bluesky', 'mastodon', 'x'])
  for (const p of doc.posts) {
    assert.ok(p.text && p.authorName && p.authorHandle && p.publishedAt && p.postId, `${p.provider} has its snapshot`)
    assert.equal(p.html, undefined, 'no provider HTML')
  }
})

test('TES-445: the showcase has a country and an array of country, and GROQ filters by the code', async () => {
  const doc = await query('*[_type == "fieldShowcase" && hostCountry == "SK" && "CZ" in audience][0]{ hostCountry, audience }', seeded.readToken)
  assert.deepEqual(doc, { hostCountry: 'SK', audience: ['SK', 'CZ', 'AT', 'HU'] })
})

test('the article body has a video block and a code block; the schema allows external video blocks', async () => {
  const body = await query('*[_id == "type-for-long-articles"][0].body[_type in ["video", "code"]]{ _type, provider, language, "src": separe::videoSrc(@) }')
  assert.deepEqual(body.map((b: any) => b._type), ['code', 'video'])
  assert.equal(body[1].provider, 'url')
  assert.match(body[1].src, /^https:\/\/.+\.mp4$/)
})

test('one deleted post waits in the Trash: readers list it, anonymous visitors cannot, and it is gone from queries', async () => {
  const list = await get(`/p/${pid}/v1/trash/production`, seeded.readToken)
  assert.equal(list.status, 200, JSON.stringify(list.json))
  assert.deepEqual(list.json.items.map((i: any) => [i.id, i.type, i.title]), [['launch-checklist-2025', 'post', 'Launch checklist (2025)']])
  const anon = await get(`/p/${pid}/v1/trash/production`)
  assert.ok(anon.status === 401 || anon.status === 403, `anonymous: ${anon.status}`)
  assert.equal(await query('count(*[_id in ["launch-checklist-2025", "drafts.launch-checklist-2025"]])', seeded.readToken), 0)
})

test('TES-455: the private post is in the seed and invisible to anonymous readers and the website token', async () => {
  assert.equal(await query('count(*[_id == "internal-roadmap"])'), 0)
  assert.equal(await query('count(*[_id == "internal-roadmap"])', seeded.readToken), 0)
  assert.equal(app.store.load(app.dataset(seeded.project)).get('internal-roadmap')?._visibility, 'private')
})
