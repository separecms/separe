// TES-983: requests of the media library's files: what counts as one (304, ranges, HEAD, downloads), which file and
// dataset it goes to, the daily caps, the report, the findings, the library's sort and filter, and who may read a name.
import './all-modules.ts'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { securityHarness } from './security-helpers.ts'
import { PRIVATE_MEDIA } from '../src/auth/permissions.ts'
import { Steps, drain } from '../src/analytics/sqlite/steps.ts'
import { analytics } from '../src/analytics/index.ts'
import { DAY, dayOf, mediaByFile, mediaSeen, noCounts, type FileRow } from '../src/analytics/media-store.ts'
import { trimMediaDay } from '../src/analytics/sqlite/media.ts'
import { newBatch } from '../src/analytics/batch.ts'
import { OTHER } from '../src/analytics/filters.ts'

const h = await securityHarness()
after(() => h.cleanup())
const { app, call, http, pid } = h
const P = `/p/${pid}/v1`, V = `/v1/projects/${pid}/analytics`
const ok = (r: { status: number; text: string; json: any }, status = 200) => { assert.equal(r.status, status, r.text); return r.json }
let shade = 0
const png = async (w = 40, noise = false) => new Uint8Array(await sharp({ create: { width: w, height: w, channels: 3, background: { r: (shade += 17) % 256, g: (shade * 3) % 256, b: 33 }, ...(noise ? { noise: { type: 'gaussian', mean: 128, sigma: 60 } } : {}) } as never }).png().toBuffer())
const up = async (query = '', dataset = 'production', kind = 'images', raw?: Uint8Array) => {
  const d = ok(await call('POST', `${P}/assets/${kind}/${dataset}${query}`, { raw: (raw ?? await png()) as BodyInit }), 201).document as { _id: string; url: string; assetId: string; size: number }
  return { ...d, path: new URL(d.url).pathname }
}
const WEB = 'https://www.site.example'
/** A request of a website's visitor (or, without `origin`, a server). */
const get = async (path: string, headers: Record<string, string> = {}, o: { origin?: string | null; method?: string } = {}) => {
  const r = await http.request(`http://cms.test${path}`, { method: o.method ?? 'GET', headers: { 'user-agent': 'Mozilla/5.0 Chrome/140.0', ...(o.origin === null ? {} : { referer: `${o.origin ?? WEB}/page` }), ...headers } })
  await r.arrayBuffer()
  return r
}
const report = async (query = '', o: Record<string, unknown> = {}) => ok(await call('GET', `${V}/media?range=7d${query}`, o))
const lineOf = (r: any, id: string) => r.items.find((x: any) => x.asset?._id === id)
const traffic = async (id: string, dataset = 'production') => ok(await call('GET', `${P}/assets/${dataset}/${id}`)).traffic
ok(await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [{ name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'cover', type: 'image' }] }] } } }))

test('what counts as a request, data, a download, a video start and an error', async () => {
  const img = await up()
  const first = await get(img.path)
  assert.equal(first.status, 200)
  // 304: a request without data.
  assert.equal((await get(img.path, { 'if-none-match': first.headers.get('etag')! })).status, 304)
  // HEAD: a request without data. A download is one that got the file.
  await get(img.path, {}, { method: 'HEAD' })
  await get(`${img.path}?dl=cover.png`)
  let t = await traffic(img._id)
  assert.deepEqual(t.totals, { requests: 4, bytes: img.size * 2, downloads: 1, errors: 0, notModified: 1, plays: 0 })
  assert.equal(t.lastDay, new Date().toISOString().slice(0, 10))
  assert.deepEqual(t.origins, [{ origin: WEB, requests: 4 }])
  assert.equal(t.series.length, 90)
  assert.equal(t.series.at(-1).requests, 4)

  // An address with another size is an error of the file, not a file of its own.
  assert.equal((await get(img.path.replace('-40x40', '-41x41'))).status, 404)
  assert.equal((await traffic(img._id)).totals.errors, 1)

  const mp4 = new Uint8Array(5000); mp4.set(Buffer.from('\0\0\0\x18ftypmp42\0\0\0\0mp42isom', 'latin1'))
  const video = await up('?filename=clip.mp4', 'production', 'files', mp4)
  const range = async (v: string) => assert.equal((await get(video.path, { range: v })).status, 206, v)
  await range('bytes=0-1')       // the two bytes some players ask for first
  await range('bytes=0-')        // a start
  await range('bytes=1000-1999') // goes on
  await range('bytes=-500')      // the index at the end
  t = await traffic(video._id)
  assert.deepEqual(t.totals, { requests: 1, bytes: 2 + 5000 + 1000 + 500, downloads: 0, errors: 0, notModified: 0, plays: 1 })
  assert.equal((await get(video.path, { range: 'bytes=9000-' })).status, 416)
  assert.equal((await traffic(video._id)).totals.errors, 1)
})

test('the Studio is counted apart, and sources and origins filter', async () => {
  const img = await up()
  await get(img.path)
  await get(img.path, {}, { origin: null })
  const studio = await http.request(`http://cms.test${img.path}`, { headers: { 'x-separe-client': 'separe-studio/1.0', referer: 'http://cms.test/admin/', 'user-agent': 'Mozilla/5.0 Chrome/140.0' } })
  await studio.arrayBuffer()
  const all = await report()
  const mine = lineOf(all, img._id)
  assert.equal(mine.requests, 2)
  assert.deepEqual(mine.origins, [{ origin: WEB, requests: 1 }])
  assert.equal(all.studio.requests >= 1, true)
  assert.equal(lineOf(await report('&source=studio'), img._id).requests, 1)
  assert.equal(lineOf(await report('&source=website'), img._id).requests, 1)
  assert.equal(lineOf(await report(`&origin=${encodeURIComponent(WEB)}`), img._id).requests, 1)
  assert.equal((await report(`&origin=${encodeURIComponent('https://nobody.test')}`)).items.length, 0)
  // A filter that is not kept is said, never ignored silently.
  const f = await report('&status=4xx')
  assert.ok(f.approximate.some((a: any) => a.filter === 'status'), JSON.stringify(f.approximate))
  assert.equal(all.counts, 'requests_that_reached_separe')
  assert.equal(all.mediaHost, null)
})

test('the cap of a day keeps the busiest files; the last day of the others stays known', async () => {
  const store = analytics(app).store()
  const day = dayOf(Date.now()) - 3 * DAY
  const row = (i: number, by = 'website'): FileRow => ({ ...noCounts(), project: 'capped', bucket: day, dataset: 'production', file: `f${i}`, missing: false, by, n: i, bytes: i * 10 })
  const rows = Array.from({ length: 30 }, (_, i) => row(i + 1))
  store.write({ ...newBatch(), media: { days: [...rows, row(500, 'studio')].map((r) => (r.by === 'studio' ? { ...r, file: 'f1' } : r)), origins: rows.map((r) => ({ ...r, by: 'https://a.test' })), seen: rows.map((r) => ({ project: 'capped', dataset: 'production', file: r.file, last: day })) } })
  drain(trimMediaDay(new Steps(store.db), 'capped', day, { files: 10, missing: 5, pairs: 4 }))
  const got = await mediaByFile(store.q, { f: { project: 'capped', scope: null }, r: { from: day * 1000, to: (day + DAY) * 1000 } })
  assert.equal(got.length, 11)
  assert.equal(got.find((x) => x.file === OTHER)!.n, 210, 'f1 to f20: the Studio does not make f1 busy')
  assert.equal(got.reduce((n, x) => n + x.n, 0), 465)
  const o = store.db.prepare("SELECT count(*) AS n, sum(n) AS s FROM file_origin_day WHERE project = 'capped' AND origin <> ?").get(OTHER) as { n: number; s: number }
  assert.equal(o.n, 4)
  assert.equal((store.db.prepare("SELECT sum(n) AS s FROM file_origin_day WHERE project = 'capped'").get() as { s: number }).s, 465)
  assert.equal((await mediaSeen(store.q, 'capped', 'production')).size, 30)
})

test('retention, a purge and the project sizes include the media tables', async () => {
  const c = analytics(app), store = c.store(), now = Date.now()
  const old = dayOf(now) - 800 * DAY
  store.write({ ...newBatch(), media: { days: [{ ...noCounts(), project: pid, bucket: old, dataset: 'production', file: 'a'.repeat(40), missing: false, by: 'website', n: 1 }], origins: [], seen: [{ project: pid, dataset: 'production', file: 'a'.repeat(40), last: old }] } })
  store.setMeta('media_trimmed', '0')
  await c.compact()
  const n = (t: string, p: string) => (store.db.prepare(`SELECT count(*) AS n FROM ${t} WHERE project = ? AND ${t === 'file_seen' ? 'last' : 'bucket'} <= ?`).get(p, old) as { n: number }).n
  assert.equal(n('file_day', pid), 0)
  assert.equal(n('file_seen', pid), 0)
  assert.equal(store.getMeta('media_trimmed'), String(dayOf(now)))
  store.purge('capped')
  for (const t of ['file_day', 'file_origin_day', 'file_seen']) assert.equal((store.db.prepare(`SELECT count(*) AS n FROM ${t} WHERE project = 'capped'`).get() as { n: number }).n, 0, t)
})

test('an earlier version counts with the file in use', async () => {
  const a = await up()
  await get(a.path)
  const next = ok(await call('POST', `${P}/assets/production/${a._id}/replace`, { raw: await png() as BodyInit }), 201).asset
  await get(new URL(next.url).pathname)
  await get(a.path)
  assert.equal((await traffic(next._id)).totals.requests, 3)
  const r = await report('&pageSize=100')
  assert.equal(lineOf(r, next._id).requests, 3)
  assert.equal(lineOf(r, a._id), undefined)
  const l = ok(await call('GET', `${P}/assets/production?sort=requests&pageSize=100`))
  assert.equal(l.assets.find((x: any) => x._id === next._id).requests, 3)
})

test('findings: large originals, missing files and unknown websites', async () => {
  const big = await up('', 'production', 'images', await png(900, true))
  assert.ok(big.size > 1_000_000, String(big.size))
  await get(`${big.path}?w=100`)
  assert.equal((await traffic(big._id)).large, null)
  const times = Math.ceil(21 * 1024 * 1024 / big.size)
  for (let i = 0; i < times; i++) await get(big.path)
  await get(`${big.path}?dl`)
  assert.equal((await traffic(big._id)).large.requests, times, 'neither a size nor a download is one')
  for (let i = 0; i < 6; i++) await get(`/files/${pid}/production/${'c'.repeat(40)}.pdf`)
  const small = await up()
  for (let i = 0; i < 101; i++) await get(small.path, {}, { origin: 'https://stranger.example' })
  let r = await report('&list=large')
  assert.deepEqual(r.findings.map((f: any) => f.code), ['large_images', 'missing_files'], 'no website is known yet: nothing to say about one')
  assert.equal(r.items[0].asset._id, big._id)
  for (const f of r.findings) { assert.ok(f.hint); assert.equal(f.link.tab, 'media') }
  ok(await call('POST', `/v1/projects/${pid}/cors`, { body: { origin: 'https://site.example', allowCredentials: false } }), 201)
  r = await report('&list=origins')
  assert.ok(r.findings.some((f: any) => f.code === 'unknown_websites' && f.message.includes('stranger.example')), JSON.stringify(r.findings))
  assert.equal(r.items.find((x: any) => x.origin === WEB).known, true, 'www. is the same website')
  assert.equal(r.items.find((x: any) => x.origin === 'https://stranger.example').known, false)
  const o = ok(await call('GET', `${V}/overview?range=7d`))
  assert.ok(o.insights.some((i: any) => i.code === 'large_images'))
})

test('the library sorts by requests and finds used files nobody asks for', async () => {
  const quiet = await up(), asked = await up(), young = await up(), unused = await up()
  await get(asked.path)
  const doc = (id: string, asset: string) => ({ create: { _id: id, _type: 'page', title: id, cover: { _type: 'image', asset: { _type: 'reference', _ref: asset } } } })
  ok(await call('POST', `${P}/data/mutate/production`, { body: { mutations: [doc('q', quiet._id), doc('a', asked._id), doc('y', young._id)] } }))
  const list = async (q: string) => ok(await call('GET', `${P}/assets/production?pageSize=100&${q}`))
  assert.equal((await list('usage=unrequested')).assets.length, 0, 'none of them is 90 days old')
  const docs = app.store.load(app.admin.dataset(pid, 'production')!)
  for (const x of [quiet, asked, unused]) (docs.get(x._id) as any)._createdAt = new Date(Date.now() - 120 * DAY * 1000).toISOString()
  const l = await list('usage=unrequested')
  assert.deepEqual(l.assets.map((x: any) => x._id), [quiet._id])
  assert.deepEqual([l.traffic.days, l.traffic.coveredDays, l.traffic.complete], [90, 1, false], 'it says that the data covers one day')
  const sorted = (await list('sort=requests&order=desc')).assets.map((x: any) => x.requests)
  assert.deepEqual(sorted, [...sorted].sort((a, b) => b - a))
  assert.equal((await list('sort=name')).assets[0].requests, undefined)
})

test('a search narrows the list by file name, address or website, and says so', async () => {
  const all = await report(), one = all.items[0]
  const r = await report(`&q=${encodeURIComponent(one.asset._id.slice(6, 30).toUpperCase())}`)
  assert.deepEqual(r.items.map((x: any) => x.asset._id), [one.asset._id])
  assert.equal(r.totals.requests, all.totals.requests)
  assert.match(r.approximate.find((a: any) => a.filter === 'q').reason, /narrows the list/)
  assert.deepEqual((await report('&list=origins&q=stranger')).items.map((x: any) => x.origin), ['https://stranger.example'])
  assert.equal((await report('&q=nothing-is-called-this')).total, 0)
})

test('explore groups by file, alone and only for a project; the export has the lists', async () => {
  const r = ok(await call('GET', `${V}/explore?range=7d&groupBy=file&metrics=requests,p95&pageSize=5`))
  assert.deepEqual(r.metrics, ['requests', 'downloads', 'plays'])
  assert.ok(r.approximate.some((a: any) => a.filter === 'metrics'))
  assert.equal(r.table.items.length, 5)
  assert.ok(r.table.items[0].labels.file)
  assert.equal((await call('GET', `${V}/explore?groupBy=file,dataset`)).status, 400)
  assert.equal((await call('GET', '/v1/instance/analytics/explore?groupBy=file')).status, 400)
  assert.equal((await call('GET', '/v1/instance/analytics/media')).status, 404)
  assert.equal((await call('GET', '/v1/instance/analytics/export?view=media')).status, 400)
  assert.equal((await call('GET', `${V}/media?list=nope`)).status, 400)
  const csv = await call('GET', `${V}/export?view=media&range=7d&format=csv`)
  assert.equal(csv.status, 200, csv.text)
  assert.match(csv.text.split('\n')[0], /name/)
})

test('missing files: a scan is capped, only possible addresses are named, nothing is kept for a file the server has', async () => {
  const at = await report('&list=missing')
  const sha = (i: number) => i.toString(16).padStart(40, '0')
  for (let i = 0; i < 520; i++) await get(`/images/${pid}/production/${sha(i)}-10x10.png`)
  await get(`/images/${pid}/production/not-an-address.png`)
  await get(`/images/${pid}/nowhere/${sha(1)}-10x10.png`)
  await get(`/images/unknown-project/production/${sha(1)}-10x10.png`)
  analytics(app).flush()
  const db = analytics(app).store().db
  const named = db.prepare('SELECT count(DISTINCT file) AS n FROM file_day WHERE project = ? AND missing = 1 AND file <> ?').get(pid, OTHER) as { n: number }
  assert.equal(named.n, 500)
  assert.equal((db.prepare("SELECT count(*) AS n FROM file_day WHERE project NOT IN (?)").get(pid) as { n: number }).n, 0)
  const r = await report('&list=missing')
  assert.equal(r.missing.requests - at.missing.requests, 522)
  assert.equal(r.missing.unnamed - at.missing.unnamed, 22 + at.missing.addresses)
  assert.match(r.items.at(-1).address, new RegExp(`^/images/${pid}/production/[0-9a-f]{40}-10x10\\.png$`))
  assert.equal(db.prepare("SELECT count(*) AS n FROM file_day WHERE file LIKE '%not-an-address%'").get()!.n, 0)
  // Once the day is over the busiest stay and the rest is summed, without losing a request.
  const day = dayOf(Date.now())
  const sum = () => (db.prepare('SELECT sum(n) AS n, sum(errors) AS e FROM file_day WHERE project = ?').get(pid) as { n: number; e: number })
  const before = sum()
  drain(trimMediaDay(new Steps(db), pid, day))
  assert.deepEqual(sum(), before)
  assert.equal((db.prepare('SELECT count(DISTINCT file) AS n FROM file_day WHERE project = ? AND missing = 1 AND file <> ?').get(pid, OTHER) as { n: number }).n, 100)
})

test('agents: get_asset, list_assets and query_analytics', async () => {
  const token = await h.token(['analytics:read', 'content:read'], { types: { read: ['*', PRIVATE_MEDIA], write: null } }), reader = await h.token(['content:read'])
  const tool = async (t: string, name: string, args: Record<string, unknown> = {}) => (await call('POST', '/mcp?toolsets=all', { token: t, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })).json.result
  const data = (r: any) => r.structuredContent ?? JSON.parse(r.content[0].text)
  const img = await up('?filename=agent.png')
  await get(img.path)
  const one = data(await tool(token, 'get_asset', { id: img._id }))
  assert.equal(one.traffic.totals.requests, 1)
  assert.equal(one.traffic.series, undefined)
  assert.equal(data(await tool(reader, 'get_asset', { id: img._id })).traffic, undefined)
  const list = data(await tool(token, 'list_assets', { sort: 'requests', order: 'desc' }))
  assert.ok(list.assets[0].requests >= list.assets[1].requests)
  assert.equal(list.traffic.days, 90)
  const no = await tool(reader, 'list_assets', { usage: 'unrequested' })
  assert.equal(no.isError, true)
  assert.match(JSON.stringify(no), /analytics:read/)
  const q = data(await tool(token, 'query_analytics', { groupBy: ['file'], range: '7d', pageSize: 200 }))
  assert.equal(q.table.items.find((x: any) => x.labels.file === 'agent.png').requests, 1)
  assert.equal(q.counts, 'requests_that_reached_separe')
  assert.ok(Array.isArray(q.findings))
  assert.equal(q.series, undefined)
})

test('names only for readers of the file: no analytics right, no content right, private files, other datasets', async () => {
  ok(await call('POST', `/v1/projects/${pid}/datasets`, { body: { name: 'vault', visibility: 'private' } }), 201)
  const hidden = await up('?visibility=private&filename=secret-plan.png'), vault = await up('?filename=vault-plan.png', 'vault'), open = await up('?filename=open-plan.png')
  await get(hidden.path)                                            // 403, counted as an error of the file
  await get(vault.path)
  await get(vault.path.replace('/vault/', '/production/'))          // 404: closed to this address
  await get(open.path)
  for (const u of [hidden.path, vault.path]) assert.equal((await http.request(`http://cms.test${u}`, { headers: { cookie: h.owner.cookie, 'user-agent': 'x' } })).status, 200)

  const urls = [`${V}/media?range=7d&pageSize=100`, `${V}/media?range=7d&list=missing&pageSize=100`, `${V}/media?range=7d&list=origins`, `${V}/explore?range=7d&groupBy=file&pageSize=100`, `${V}/export?range=7d&view=media&format=json`, `${V}/overview?range=7d`]
  const secrets = (x: { _id: string; assetId: string }, name: string) => [x._id, x.assetId, name]
  const never = async (token: string, words: string[]) => {
    for (const u of urls) { const r = await call('GET', u, { token }); assert.equal(r.status, 200, r.text)
      // The overview also shows the request log's newest errors with their paths; the findings are what this is about.
      const text = u.includes('/overview') ? JSON.stringify(r.json.insights) : r.text
      for (const w of words) assert.ok(!text.includes(w), `${u} shows ${w}`) }
  }
  // Nobody without analytics:read.
  const editor = await h.member('editor@traffic.test', 'editor')
  for (const u of urls) assert.equal((await call('GET', u, { cookie: editor.cookie })).status, 403, u)
  assert.equal((await call('GET', urls[0], { anonymous: true })).status, 401)
  assert.equal((await call('GET', `${P}/assets/production?sort=requests`, { cookie: editor.cookie })).status, 403)
  assert.equal((await call('GET', `${P}/assets/production?usage=unrequested`, { cookie: editor.cookie })).status, 403)
  const seen = await call('GET', `${P}/assets/production/${open._id}`, { cookie: editor.cookie })
  assert.equal(seen.status, 200)
  assert.equal(seen.json.traffic, undefined)

  // Numbers without the right to read content: no name at all.
  const counts = await h.token(['analytics:read'])
  await never(counts, [...secrets(hidden, 'secret-plan'), ...secrets(vault, 'vault-plan'), ...secrets(open, 'open-plan')])
  const blind = ok(await call('GET', urls[0], { token: counts }))
  assert.equal(blind.items.length, 0)
  assert.equal(blind.totals.files, 0)
  assert.ok(blind.unnamed.requests > 0 && blind.totals.requests > 0)

  // A token without the grant for private files; a write scope is not a read limit and gives no right either.
  const plain = await h.token(['analytics:read', 'content:read'])
  await never(plain, secrets(hidden, 'secret-plan'))
  assert.ok(lineOf(ok(await call('GET', urls[0], { token: plain })), open._id))
  assert.equal(ok(await call('GET', urls[1], { token: plain })).items.length, 0, 'an address can be that of a private file')
  const granted = await h.token(['analytics:read', 'content:read'], { types: { read: ['*', PRIVATE_MEDIA], write: null } })
  assert.equal(lineOf(ok(await call('GET', urls[0], { token: granted })), hidden._id).errors, 1)
  assert.ok(ok(await call('GET', urls[1], { token: granted })).items.length > 0)

  // A token of one dataset: neither the other dataset's files nor their numbers, and no sign that one is closed there.
  const scoped = await h.token(['analytics:read', 'content:read'], { datasets: ['production'], types: { read: ['*', PRIVATE_MEDIA], write: null } })
  await never(scoped, secrets(vault, 'vault-plan'))
  const s = ok(await call('GET', urls[0], { token: scoped }))
  assert.ok(lineOf(s, hidden._id))
  assert.equal((await call('GET', `${V}/media?dataset=vault`, { token: scoped })).status >= 400, true)
  assert.equal(ok(await call('GET', urls[1], { token: scoped })).items.length, 0)
  // The owner sees the closed address only as a count.
  const mine = ok(await call('GET', urls[1]))
  assert.ok(!JSON.stringify(mine.items).includes(vault.assetId))
})

test('with the module off there is no route, no sort and no block', async () => {
  const id = (await up())._id
  ok(await call('PATCH', `/v1/projects/${pid}/modules`, { body: { modules: { analytics: false } } }))
  const r = await call('GET', `${V}/media`)
  assert.equal(r.status, 404)
  assert.equal(r.json.error.code, 'module_disabled')
  assert.equal((await call('GET', `${P}/assets/production?sort=requests`)).json.error.code, 'module_disabled')
  assert.equal(ok(await call('GET', `${P}/assets/production/${id}`)).traffic, undefined)
  assert.equal((await call('GET', `${P}/assets/production`)).status, 200)
  ok(await call('PATCH', `/v1/projects/${pid}/modules`, { body: { modules: { analytics: null } } }))
})
