// TES-418 (0.44): the SEO insights plugin. Unit tests of the URL rules, the math, the Google client (JWT signing, the
// token swap, named errors, retries) and the content insights, with fixtures; then the plugin on a real server with
// the mock transport (the service account key "mock", NODE_ENV=test): sync, the stored data, the document and site
// views, opportunities, link suggestions, title suggestions, MCP tools and the permission-denied paths. No network.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createVerify, generateKeyPairSync } from 'node:crypto'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { agents } from '../src/agent/index.ts'
import { defaultAiSettings } from '../src/ai/settings.ts'
import { hashPassword } from '../src/auth/password.ts'
import { activityEvents } from './activity-helpers.ts'

process.env.NODE_ENV = 'test'
process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-for-automation-secrets-0123' // the service account key is a sealed instance secret
import './all-modules.ts' // optional modules are off by default; this file runs with every module on
const ROOT = resolve(import.meta.dirname, '..')
const lib = (f: string) => import(join(ROOT, 'plugins/seo-insights/lib', f) as string)
const urls = await lib('urls.js')
const insights = await lib('insights.js')
const google = await lib('google.js')
const content = await lib('content.js')
const syncLib = await lib('sync.js')
const data = await lib('data.js')

// ---------------------------------------------------------------- URLs and properties

test('urls: one normal form, property coverage and matching without double counting', () => {
  assert.equal(urls.normalizeUrl('https://Example.com:443/Blog/Post/#top'), 'https://example.com/Blog/Post')
  assert.equal(urls.normalizeUrl('https://example.com'), 'https://example.com/')
  assert.equal(urls.normalizeUrl('ftp://example.com/x'), null)
  assert.ok(urls.covers('sc-domain:example.com', 'https://www.example.com/a'))
  assert.ok(urls.covers('sc-domain:example.com', 'https://example.com/'))
  assert.ok(!urls.covers('sc-domain:example.com', 'https://notexample.com/'))
  assert.ok(urls.covers('https://example.com/', 'https://example.com/blog/x'))
  assert.ok(urls.covers('https://example.com/blog/', 'https://example.com/blog'))
  assert.ok(!urls.covers('https://example.com/blog/', 'https://example.com/blogger'))
  assert.ok(!urls.covers('https://example.com/', 'http://example.com/'))
  const props = [
    { siteUrl: 'https://www.example.com/', permissionLevel: 'siteFullUser' },
    { siteUrl: 'sc-domain:example.com', permissionLevel: 'siteRestrictedUser' },
    { siteUrl: 'https://shop.test/', permissionLevel: 'siteUnverifiedUser' },
    { siteUrl: 'https://de.example.org/', permissionLevel: 'siteOwner' },
  ]
  assert.deepEqual(urls.matchProperties(['https://www.example.com', 'https://de.example.com'], props), ['sc-domain:example.com'])
  assert.deepEqual(urls.matchProperties(['https://www.example.com', 'https://de.example.org'], props.slice(0, 1).concat(props.slice(3))), ['https://www.example.com/', 'https://de.example.org/'])
  assert.deepEqual(urls.matchProperties(['https://shop.test'], props), []) // unverified access does not count
  assert.equal(urls.validProperty(' sc-domain:Example.com '), 'sc-domain:example.com')
  assert.equal(urls.validProperty('https://example.com/blog'), 'https://example.com/blog/')
  assert.equal(urls.validProperty('example.com'), null)
})

// ---------------------------------------------------------------- the math

const week = (clicks: number, impressions: number, position: number) => [clicks, impressions, position * impressions]

test('insights: expected CTR, windows, changes and the opportunities with their next steps', () => {
  assert.equal(insights.expectedCtr(1), 0.276)
  assert.ok(Math.abs(insights.expectedCtr(1.5) - 0.217) < 0.001)
  assert.equal(insights.expectedCtr(14), 0.015)
  assert.equal(insights.expectedCtr(0), 0)
  // 13 weeks: steady 100 clicks a week, then the last four at 40.
  const weeks = [...Array(9).fill(week(100, 1000, 3)), ...Array(4).fill(week(40, 1000, 3))]
  const s = insights.summarize(weeks)
  assert.deepEqual(s.current, { clicks: 160, impressions: 4000, ctr: 0.04, position: 3 })
  assert.equal(s.previous.clicks, 400)
  assert.equal(s.change.clicks, -60)
  assert.equal(s.trend.length, 13)
  const ops = insights.opportunities(s, { topQuery: 'coffee beans' })
  assert.deepEqual(ops.map((o: any) => o.kind), ['low-ctr', 'decaying']) // 4% at position 3 (expected 11%), and clicks down 60%
  assert.match(ops[0].action, /"coffee beans"/)
  assert.equal(ops[1].potential, 240)
  // Almost page one: position 12 with enough impressions; nothing below the impression threshold.
  const p2 = insights.summarize(Array(13).fill(week(5, 300, 12)))
  assert.deepEqual(insights.opportunities(p2).map((o: any) => o.kind), ['almost-page-one'])
  assert.deepEqual(insights.opportunities(p2, { settings: { minImpressions: 5000 } }), [])
  assert.deepEqual(insights.opportunities(insights.summarize(Array(13).fill(week(50, 500, 2)))), []) // healthy
  assert.ok(insights.queryInTitle('Best Coffee beans', 'The best coffee beans of 2026'))
  assert.ok(insights.queryInTitle('kávové zrná', 'Kavove zrna z Kene')) // accents ignored
  assert.ok(!insights.queryInTitle('espresso machine', 'Coffee beans'))
})

test('sync: the date windows end three days ago and split into 13 weeks', () => {
  const w = syncLib.windows(Date.UTC(2026, 10, 15, 12))
  assert.equal(w.end, '2026-11-12')
  assert.equal(w.weeks.length, 13)
  assert.equal(w.weeks[12].endDate, '2026-11-12')
  assert.equal(w.weeks[12].startDate, '2026-11-06')
  assert.equal(w.currentStart, '2026-10-16')
  assert.equal(w.previousStart, '2026-09-18')
  assert.equal(w.previousEnd, '2026-10-15')
  assert.equal(w.start, '2026-08-14')
  const pages = Array.from({ length: 900 }, (_, i) => ({ u: `https://example.com/p/${i}`, w: Array(13).fill([1, 2, 3]), q: [['a long query '.repeat(5), 1, 2, 3]] }))
  const chunks = syncLib.chunk(pages)
  assert.ok(chunks.length > 1)
  assert.ok(chunks.every((c: unknown[]) => JSON.stringify(c).length < 256 * 1024))
  assert.equal(chunks.flat().length, 900)
  assert.equal(syncLib.stale(null), true)
  const now = Date.parse('2026-11-15T12:00:00Z')
  assert.equal(syncLib.stale({ attemptAt: '2026-11-15T11:59:30Z', syncedAt: null }, now), false) // just tried
  assert.equal(syncLib.stale({ attemptAt: '2026-11-14T10:00:00Z', syncedAt: '2026-11-14T10:00:00Z' }, now), true)
  assert.equal(syncLib.stale({ attemptAt: '2026-11-15T08:00:00Z', syncedAt: '2026-11-14T08:00:00Z', error: { code: 'x' } }, now), false) // back off after an error
  // TES-531: when the data turns stale, the first run of the daily job.
  assert.equal(syncLib.staleAt(null), 0)
  assert.equal(syncLib.staleAt({ attemptAt: '2026-11-15T08:00:00Z', syncedAt: '2026-11-15T08:00:00Z' }), Date.parse('2026-11-16T08:00:00Z'))
  assert.equal(syncLib.staleAt({ attemptAt: '2026-11-15T08:00:00Z', syncedAt: '2026-11-14T08:00:00Z', error: { code: 'x' } }), Date.parse('2026-11-15T14:00:00Z'))
})

test('TES-531 scheduleDailySync: one daily series, first run when the data turns stale, never throws', () => {
  const calls: unknown[][] = []
  let pending: unknown = null
  const ctx = (status: unknown, o: { key?: string; jobs?: boolean; throws?: boolean } = {}) => ({
    options: { serviceAccountKey: o.key ?? 'mock' }, routes: {}, store: { get: () => status },
    jobs: o.jobs === false ? undefined : {
      get: () => pending,
      every: (...a: unknown[]) => { if (o.throws) throw new Error('cannot schedule'); calls.push(a); return { status: 'pending' } },
    },
  })
  const now = Date.parse('2026-11-15T12:00:00Z')
  assert.ok(syncLib.scheduleDailySync(ctx(null), now))
  assert.deepEqual(calls.pop(), ['sync', 24 * 3600_000, { firstDelayMs: 0 }], 'never synced: due now')
  syncLib.scheduleDailySync(ctx({ attemptAt: '2026-11-15T08:00:00Z', syncedAt: '2026-11-15T08:00:00Z' }), now)
  assert.deepEqual(calls.pop(), ['sync', 24 * 3600_000, { firstDelayMs: 20 * 3600_000 }], 'synced four hours ago: due in twenty')
  pending = { status: 'pending' }
  syncLib.scheduleDailySync(ctx(null), now)
  assert.equal(calls.length, 0, 'a pending series stays as it is')
  pending = null
  assert.equal(syncLib.scheduleDailySync(ctx(null, { key: '' }), now), null, 'no key: no job')
  assert.equal(syncLib.scheduleDailySync(ctx(null, { jobs: false }), now), null, 'an older server without ctx.jobs')
  assert.equal(syncLib.scheduleDailySync(ctx(null, { throws: true }), now), null, 'a caller that cannot schedule')
  assert.equal(typeof syncLib.refreshIfStale, 'undefined', 'the in-memory refresh is gone')
})

test('TES-531 review: the daily job does not retry a key it cannot parse, nor a missing one', async () => {
  const kv = new Map()
  const ctx = (key: string) => ({ project: { id: 'p-badkey', settings: {} }, options: { serviceAccountKey: key }, routes: {}, log: { warn() {} },
    store: { get: (k: string) => kv.get(k), set: (k: string, v: unknown) => kv.set(k, v), list: () => [], delete: () => {} } })
  for (const [key, code] of [['{"type":"nope"}', 'seo_insights_invalid_key'], ['', 'seo_insights_not_connected']]) {
    const e = await syncLib.runSyncJob({ ctx: ctx(key) }).then(() => null, (x: any) => x)
    assert.equal(e?.code, code)
    assert.equal(e?.retry, false, `${code} is not retried`)
  }
})

// ---------------------------------------------------------------- the Google client

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } })
const keyJson = JSON.stringify({ type: 'service_account', project_id: 'acme-seo', private_key_id: 'kid1', private_key: privateKey, client_email: 'insights@acme-seo.iam.gserviceaccount.com' })
const jsonRes = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })

test('google: the key is checked with named errors; the JWT is RS256-signed for the read-only scope', () => {
  for (const [text, why] of [['{', /not valid JSON/], ['{"type":"authorized_user"}', /not "service_account"/], [JSON.stringify({ type: 'service_account', private_key: privateKey }), /client_email/], [JSON.stringify({ type: 'service_account', client_email: 'a@b.c', private_key: '-----BEGIN PRIVATE KEY-----\nnope\n-----END PRIVATE KEY-----' }), /not a valid PEM/]] as const) {
    assert.throws(() => google.parseKey(text), (e: any) => e.code === 'seo_insights_invalid_key' && why.test(e.message) && /service account/.test(e.hint))
  }
  const key = google.parseKey(keyJson)
  assert.equal(key.clientEmail, 'insights@acme-seo.iam.gserviceaccount.com')
  const jwt = google.signJwt(key, Date.UTC(2026, 10, 15))
  const [h, c, sig] = jwt.split('.')
  assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url').toString()), { alg: 'RS256', typ: 'JWT', kid: 'kid1' })
  const claims = JSON.parse(Buffer.from(c, 'base64url').toString())
  assert.deepEqual(claims, { iss: key.clientEmail, scope: 'https://www.googleapis.com/auth/webmasters.readonly', aud: 'https://oauth2.googleapis.com/token', iat: 1794700800, exp: 1794704400 })
  assert.ok(createVerify('RSA-SHA256').update(`${h}.${c}`).verify(publicKey, Buffer.from(sig, 'base64url')))
})

test('google: token swap and caching, paging, one retry on 429 and 5xx, and named errors', async () => {
  google.clearTokens()
  const key = google.parseKey(keyJson)
  const calls: { url: string; body?: string }[] = []
  let queryCalls = 0
  const fetch = async (url: string, init: any) => {
    calls.push({ url, body: init.body })
    if (url === google.TOKEN_URL) return jsonRes(200, { access_token: 'tok-1', expires_in: 3600 })
    if (url.endsWith('/sites')) return jsonRes(200, { siteEntry: [{ siteUrl: 'sc-domain:acme.test', permissionLevel: 'siteOwner' }] })
    queryCalls++
    if (queryCalls === 1) return jsonRes(429, { error: { code: 429, message: 'Quota', status: 'RESOURCE_EXHAUSTED' } }, { 'retry-after': '0' })
    const req = JSON.parse(init.body)
    const rows = Array.from({ length: req.startRow === 0 ? req.rowLimit : 3 }, (_, i) => ({ keys: [`q${req.startRow + i}`], clicks: 1, impressions: 2, position: 3 }))
    return jsonRes(200, { rows })
  }
  const client = google.createClient({ key, fetch, retryDelayMs: 0 })
  assert.deepEqual(await client.listSites(), [{ siteUrl: 'sc-domain:acme.test', permissionLevel: 'siteOwner' }])
  const rows = await client.query('sc-domain:acme.test', { startDate: '2026-10-01', endDate: '2026-10-28', dimensions: ['query'], rowLimit: 5 }, { maxRows: 100 })
  assert.equal(rows.length, 8) // a full page of 5, then 3
  assert.equal(calls.filter((x) => x.url === google.TOKEN_URL).length, 1) // the token is cached
  assert.match(calls.find((x) => x.url === google.TOKEN_URL)!.body!, /grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=/)
  const q = calls.filter((x) => x.url.includes('searchAnalytics'))
  assert.match(q[0].url, /\/sites\/sc-domain%3Aacme\.test\/searchAnalytics\/query$/)
  assert.deepEqual(JSON.parse(q[1].body!), { type: 'web', dataState: 'final', startDate: '2026-10-01', endDate: '2026-10-28', dimensions: ['query'], rowLimit: 5, startRow: 0 })

  const failing = (status: number, body: unknown) => google.createClient({ key, retryDelayMs: 0, fetch: async (url: string) => (url === google.TOKEN_URL ? jsonRes(200, { access_token: 't', expires_in: 3600 }) : jsonRes(status, body)) })
  const code = async (client: any) => { try { await client.query('sc-domain:acme.test', {}); return null } catch (e: any) { return e } }
  const disabled = await code(failing(403, { error: { code: 403, message: 'Google Search Console API has not been used in project 1 before or it is disabled.', details: [{ reason: 'SERVICE_DISABLED', metadata: { activationUrl: 'https://console.developers.google.com/apis/api/searchconsole.googleapis.com/overview?project=1' } }] } }))
  assert.equal(disabled.code, 'seo_insights_api_disabled')
  assert.match(disabled.hint, /activationUrl|console\.developers\.google\.com/)
  const noAccess = await code(failing(403, { error: { code: 403, message: "User does not have sufficient permission for site 'sc-domain:acme.test'." } }))
  assert.equal(noAccess.code, 'seo_insights_no_access')
  assert.match(noAccess.hint, /insights@acme-seo\.iam\.gserviceaccount\.com/)
  assert.equal((await code(failing(429, { error: { code: 429, message: 'Quota exceeded' } }))).code, 'rate_limited')
  assert.equal((await code(failing(503, { error: { code: 503, message: 'Backend Error' } }))).code, 'seo_insights_google_unavailable')
  google.clearTokens()
  const badGrant = google.createClient({ key, fetch: async () => jsonRes(400, { error: 'invalid_grant', error_description: 'Invalid JWT Signature.' }) })
  await assert.rejects(badGrant.listSites(), (e: any) => e.code === 'seo_insights_auth_failed' && /Invalid JWT Signature/.test(e.message) && /new JSON key/.test(e.hint))
  google.clearTokens()
})

// ---------------------------------------------------------------- content insights

const block = (key: string, text: string, markDefs: unknown[] = [], marks: string[] = []) => ({ _type: 'block', _key: key, style: 'normal', markDefs, children: [{ _type: 'span', _key: `${key}s`, marks, text }] })

test('content: text, prominent words, links, related pages both ways and orphans', () => {
  const doc = { _id: 'a', _type: 'post', title: { en: 'Espresso brewing guide', sk: 'Príprava espressa' }, slug: { current: 'espresso' }, color: 'dark roast', body: [block('b1', 'Espresso needs fine grinding. Brewing espresso takes pressure and fresh beans.', [{ _key: 'l1', _type: 'link', href: '/blog/beans' }], ['l1'])] }
  const t = content.documentText(doc, { lang: 'en', locales: ['en', 'sk'] })
  assert.equal(t.title, 'Espresso brewing guide')
  assert.ok(!t.body.includes('dark roast')) // style-like keys are skipped
  const words = content.prominentWords(content.termCounts(doc, { lang: 'en', locales: ['en', 'sk'] }), 3)
  assert.deepEqual(words.map((w: any) => w.word), ['espresso', 'brewing', 'guide'])
  assert.deepEqual([...content.outgoingLinks({ ...doc, author: { _ref: 'jane' }, image: { asset: { _ref: 'image-abc-10x10-png' } } }, (h: string) => (h === '/blog/beans' ? 'b' : null))].sort(), ['b', 'jane'])
  assert.ok(content.words('The and of espresso', 'en').length === 1)
  assert.deepEqual(content.words('Toto je káva a espresso', 'sk'), ['káva', 'espresso'])

  const entries = [
    { id: 'a', type: 'post', lang: 'en', url: 'https://c.test/blog/espresso', title: 'Espresso', doc },
    { id: 'b', type: 'post', lang: 'en', url: 'https://c.test/blog/beans', title: 'Beans', doc: { _id: 'b', title: 'Choosing espresso beans', body: [block('x', 'Fresh beans make better espresso. Grinding beans right before brewing matters.')] } },
    { id: 'c', type: 'post', lang: 'en', url: 'https://c.test/blog/grinders', title: 'Grinders', doc: { _id: 'c', title: 'Coffee grinders for espresso', body: [block('y', 'A burr grinder gives an even grinding for espresso brewing.', [{ _key: 'r', _type: 'internalLink', reference: { _ref: 'a' } }], ['r'])] } },
    { id: 'd', type: 'post', lang: 'en', url: 'https://c.test/blog/tea', title: 'Tea', doc: { _id: 'd', title: 'Green tea at home', body: [block('z', 'Green tea leaves steep in hot water for three minutes.')] } },
    { id: 'h', type: 'page', lang: 'en', url: 'https://c.test/', title: 'Home', doc: { _id: 'h', title: 'Welcome home', body: [block('w', 'Coffee and tea for everyone.')] } },
  ]
  const corpus = content.buildCorpus(entries, { locales: ['en', 'sk'], hrefToId: (h: string) => (h === '/blog/beans' ? 'b' : null) })
  assert.equal(corpus.inbound.get('a'), 1) // c links to a
  assert.equal(corpus.inbound.get('b'), 1) // a links to b
  const r = content.linkSuggestions(corpus, doc, { id: 'a', lang: 'en', locales: ['en', 'sk'], hrefToId: (h: string) => (h === '/blog/beans' ? 'b' : null) })
  assert.deepEqual(r.linkTo.map((x: any) => x.id), ['c']) // related and not linked yet (b is linked already)
  assert.ok(r.linkTo[0].shared.includes('espresso'))
  assert.deepEqual(r.linkFrom.map((x: any) => x.id), ['b']) // b is related and does not link to a; c already does
  assert.equal(r.linked, 1)
  assert.equal(r.inbound, 1)
  assert.ok(!r.linkTo.some((x: any) => x.id === 'd')) // unrelated
  assert.deepEqual(content.orphans(corpus).map((d: any) => d.id).sort(), ['c', 'd']) // the homepage is never an orphan
  // TES-471: a cached corpus keeps each document's 25-term vector, not its full term counts.
  for (const d of corpus.docs.values()) { assert.equal(d.counts, undefined); assert.ok(d.vector.size <= 25) }
  // TES-1021: words are compared for the first pages only, links are read from all of them.
  const large = content.buildCorpus(entries, { locales: ['en', 'sk'], hrefToId: (h: string) => (h === '/blog/beans' ? 'b' : null), compare: 2 })
  assert.deepEqual([large.size, large.compared, [...large.docs.values()].filter((d: any) => d.vector).length], [5, 2, 2])
  assert.deepEqual([large.inbound.get('a'), content.orphans(large).map((d: any) => d.id).sort()], [1, ['c', 'd']], 'c is past the limit and its link to a counts')
  assert.equal(content.linkSuggestions(large, doc, { id: 'a', lang: 'en', locales: ['en', 'sk'] }).inbound, 1)
})

// ---------------------------------------------------------------- the plugin on a server (mock transport)

const dir = mkdtempSync(join(tmpdir(), 'separe-seo-insights-'))
writeFileSync(join(dir, 'separe.config.mjs'), `export default { plugins: [${JSON.stringify(join(ROOT, 'plugins/seo-insights/index.js'))}] }\n`)
const app = new App(loadConfig({ dataDir: join(dir, 'data'), publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-1'
await app.plugins.loadFromConfig(join(dir, 'separe.config.mjs'))
const http = createHttpApp(app)
test.after(async () => { await app.plugins.dispose(); rmSync(dir, { recursive: true, force: true }) })

let cookie = ''
let csrf = ''
let pid = ''
/** 0.121 (DUP-9): plugin options in-process; over HTTP the settings pages are the one write path (test/plugin-settings.test.ts). */
const putOptions = (name: string, options: Record<string, unknown>): { status: number; json: any; text: string } => {
  let r: { status: number; json: any }
  try { r = { status: 200, json: { plugin: app.plugins.configure(pid, name, { options }) } } } catch (e: any) { r = { status: e.status ?? 500, json: e.toJSON?.() ?? { error: { message: String(e) } } } }
  return { ...r, text: JSON.stringify(r.json) }
}
let reader = ''
let writer = ''
let scoped = ''
async function call(method: string, path: string, opts: { body?: unknown; token?: string | null; cookie?: string } = {}) {
  const headers: Record<string, string> = {}
  if (opts.cookie) headers.cookie = opts.cookie
  else if (opts.token) headers.authorization = `Bearer ${opts.token}`
  else if (opts.token !== null) Object.assign(headers, { cookie, 'x-csrf-token': csrf })
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined })
  const set = res.headers.get('set-cookie')
  if (set?.startsWith('separe_session=')) cookie = set.split(';')[0]
  const text = await res.text()
  let json: any = text
  try { json = JSON.parse(text) } catch { /* text */ }
  return { status: res.status, json }
}
const P = (path: string) => `/plugins/seo-insights/${pid}${path}`
const mcp = async (token: string, name: string, args: Record<string, unknown> = {}) =>
  (await call('POST', '/mcp?toolsets=core,seo-insights', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })).json.result
const act = (actions: unknown[]) => call('POST', `/p/${pid}/v1/data/actions/production`, { body: { actions } })
const create = (id: string, type: string, attributes: Record<string, unknown>) => [
  { actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: type, ...attributes } },
  { actionType: 'sanity.action.document.publish', publishedId: id },
]

test('TES-426 titles follow the SEO plugin\'s language rule: own language, configured fallbacks, never another language', () => {
  const { textIn, seoTitleIn } = data
  const o = { defaultLocale: 'en', fallbacks: { cs: ['sk'] } }
  assert.equal(textIn({ en: 'Espresso at home' }, 'de', o), null, 'German never borrows the English meta title')
  assert.equal(textIn({ en: 'Espresso', sk: 'Espresso doma' }, 'cs', o), 'Espresso doma', 'a configured fallback')
  assert.equal(textIn('Espresso at home', 'en', o), 'Espresso at home', 'one value: the default language\'s')
  assert.equal(textIn('Espresso at home', 'de', o), null)
  assert.equal(textIn('Espresso doma', 'sk', { ...o, oneLanguage: true }), 'Espresso doma', 'a one-language document')
  assert.equal(textIn('Espresso', 'de', { ...o, kind: 'title' }), 'Espresso', 'a document title with one value serves every language')
  const ctx = { project: { defaultLocale: 'en', settings: { i18n: { fallbacks: { cs: ['sk'] } } } } }
  const doc = { _id: 'p', _type: 'page', title: { en: 'Espresso', de: 'Espresso zu Hause' }, seo: { metaTitle: { en: 'Espresso at home: a brewing guide' } } }
  assert.equal(seoTitleIn(ctx, doc, 'en'), 'Espresso at home: a brewing guide')
  assert.equal(seoTitleIn(ctx, doc, 'de'), 'Espresso zu Hause', 'no German SEO title: the German page title, not the English SEO title')
  assert.equal(seoTitleIn(ctx, { ...doc, title: { en: 'Espresso' } }, 'de'), '', 'nothing in German')
  assert.equal(seoTitleIn(ctx, { _id: 'q', _type: 'post', _lang: 'sk', title: 'Káva', seo: { metaTitle: 'Káva doma' } }, 'en'), 'Káva doma', 'a document-level translation reads its own language')
})

test('server: the plugin loads from its manifest; before a key, everything says how to connect', async () => {
  assert.deepEqual(app.plugins.loadErrors, [])
  const lp = app.plugins.plugins.get('seo-insights')!
  assert.equal(lp.version, JSON.parse(readFileSync(join(ROOT, 'plugins/seo-insights/manifest.json'), 'utf8')).version) // the manifest is the one version source
  assert.deepEqual(lp.warnings, [])
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-1', email: 'o@test.dev', password: 'password1234', projectName: 'Coffee' } })
  csrf = s.json.csrfToken
  pid = s.json.project.id
  // Off in new projects (it needs a Search Console connection): a project admin turns it on.
  assert.equal(lp.manifest?.defaultEnabled, false)
  assert.equal((await call('GET', `/v1/projects/${pid}/plugins/seo-insights`)).json.plugin.enabled, false)
  assert.equal((await call('PATCH', `/v1/projects/${pid}/plugins`, { body: { plugins: { 'seo-insights': true } } })).status, 200)
  assert.equal((await call('GET', `/v1/projects/${pid}/plugins/seo-insights`)).json.plugin.enabled, true)
  const schema = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'body', type: 'array', of: [{ type: 'block' }] }, { name: 'seo', type: 'object', fields: [{ name: 'metaTitle', type: 'string' }] }] },
    { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'body', type: 'array', of: [{ type: 'block' }] }] },
  ] } } })
  assert.equal(schema.status, 200, JSON.stringify(schema.json))
  const i18n = await call('PATCH', `/v1/projects/${pid}/i18n`, { body: { i18n: { permalinks: { post: { pattern: '/blog/{slug}' }, page: { pattern: '/{slug}' } } } } })
  assert.equal(i18n.status, 200, JSON.stringify(i18n.json))
  assert.equal((await call('PUT', `/v1/projects/${pid}/sites`, { body: { sites: [{ id: 'main', name: 'Coffee', url: 'https://coffee.test' }] } })).status, 200)
  const w = await act([
    ...create('espresso', 'post', { title: 'Espresso brewing guide', slug: { current: 'espresso' }, seo: { metaTitle: 'Espresso at home' }, body: [block('b1', 'Espresso needs fine grinding. Brewing espresso takes pressure and fresh beans.', [{ _key: 'l1', _type: 'link', href: '/blog/beans' }], ['l1'])] }),
    ...create('beans', 'post', { title: 'Choosing espresso beans', slug: { current: 'beans' }, body: [block('b2', 'Fresh beans make better espresso. Grinding beans right before brewing matters.')] }),
    ...create('grinders', 'post', { title: 'Coffee grinders for espresso', slug: { current: 'grinders' }, body: [block('b3', 'A burr grinder gives an even grinding for espresso brewing.')] }),
    ...create('tea', 'post', { title: 'Green tea at home', slug: { current: 'tea' }, body: [block('b4', 'Green tea leaves steep in hot water for three minutes.')] }),
    ...create('about', 'page', { title: 'About us', slug: { current: 'about' }, body: [block('b5', 'We roast coffee beans in small batches.')] }),
  ])
  assert.equal(w.status, 200, JSON.stringify(w.json))
  reader = app.admin.createToken({ projectId: pid, label: 'reader', permissions: ['content:read'] }).secret
  writer = app.admin.createToken({ projectId: pid, label: 'writer', permissions: ['content:read', 'content:write'] }).secret
  // A member whose custom role reads pages only (C15 types.read).
  const role = app.identity.store.createRole(pid, { name: 'Pages only', permissions: ['content:read'], types: { read: ['page'], write: ['page'] } })
  const user = app.admin.createUser({ email: 'pages@test.dev', name: 'Pages', passwordHash: await hashPassword('password1234') })
  app.identity.store.setMember(pid, user.id, 'viewer', role.id)
  const login = await http.request('http://cms.test/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'pages@test.dev', password: 'password1234' }) })
  scoped = login.headers.get('set-cookie')!.split(';')[0]

  const st = await call('GET', P('/status'), { token: reader })
  assert.equal(st.status, 200)
  assert.equal(st.json.connected, false)
  assert.equal(st.json.syncedAt, null)
  const doc = await call('GET', P('/documents/espresso'), { token: reader })
  assert.equal(doc.json.published, true)
  assert.deepEqual(doc.json.pages.map((p: any) => [p.url, p.data, p.synced]), [['https://coffee.test/blog/espresso', false, false]])
  const sync = await call('POST', P('/sync'), { token: writer })
  assert.equal(sync.status, 409)
  assert.equal(sync.json.error.code, 'seo_insights_not_connected')
  assert.match(sync.json.error.hint, /service account key/)
  const t = await call('GET', P('/connection'))
  assert.equal(t.json.error.code, 'seo_insights_not_connected')
})

test('server: denials: no caller, a reader refreshing or testing, a writer deleting data', async () => {
  assert.equal((await call('GET', P('/status'), { token: null })).status, 401)
  assert.equal((await call('GET', P('/site'), { token: null })).status, 401)
  assert.equal((await call('POST', P('/sync'), { token: reader })).status, 403)
  assert.equal((await call('GET', P('/connection'), { token: writer })).status, 403)
  assert.equal((await call('DELETE', P('/data'), { token: writer })).status, 403)
  assert.equal((await call('POST', P('/documents/espresso/title-suggestions'), { token: reader, body: {} })).status, 403)
  const denied = await mcp(reader, 'seo_insights_sync')
  assert.equal(denied.isError, true)
  const tools = (await call('POST', '/mcp?toolsets=core,seo-insights', { token: reader, body: { jsonrpc: '2.0', id: 2, method: 'tools/list' } })).json.result.tools.map((x: any) => x.name)
  assert.ok(tools.includes('seo_insights_document') && !tools.includes('seo_insights_test_connection')) // admin tools are not listed for readers
  assert.ok(!tools.includes('seo_insights_status'), '0.121: the status is part of seo_insights_site')
})

test('server: a bad key is refused with a named error; the secret is never returned', async () => {
  // TES-517 (C12): the service account key is the server's (Server admin › Plugin settings, instanceOnlyOptions); a project names its property.
  const own = await putOptions('seo-insights', { serviceAccountKey: '{"type":"authorized_user"}' })
  assert.equal(own.status, 422)
  assert.equal(own.json.error.code, 'plugin_option_instance_only')
  const put = await call('PUT', '/v1/instance/plugins/seo-insights/settings/connection', { body: { values: { serviceAccountKey: '{"type":"authorized_user"}' } } })
  assert.equal(put.status, 200, JSON.stringify(put.json))
  assert.equal(put.json.secrets.serviceAccountKey.set, true)
  assert.ok(!JSON.stringify(put.json).includes('authorized_user'))
  assert.ok(!JSON.stringify((await call('GET', `/v1/projects/${pid}/plugins`, { token: reader })).json).includes('authorized_user'))
  const st = (await call('GET', P('/status'), { token: reader })).json
  assert.equal(st.connected, false)
  assert.equal(st.keyError.code, 'seo_insights_invalid_key')
  assert.equal((await call('GET', P('/connection'))).json.error.code, 'seo_insights_invalid_key')
  const badProperty = await putOptions('seo-insights', { property: 'example.com' })
  assert.equal(badProperty.status, 422)
})

test('server: connect (mock), test the connection, sync, and read the document view', async () => {
  const key = await call('PUT', '/v1/instance/plugins/seo-insights/settings/connection', { body: { values: { serviceAccountKey: 'mock' } } })
  assert.equal(key.status, 200, JSON.stringify(key.json))
  const put = await putOptions('seo-insights', { property: '' })
  assert.equal(put.status, 200, JSON.stringify(put.json))
  const test1 = await call('GET', P('/connection'))
  assert.equal(test1.status, 200, JSON.stringify(test1.json))
  assert.equal(test1.json.ok, true)
  assert.deepEqual(test1.json.sites.map((s: any) => [s.site, s.properties, s.source]), [['main', ['sc-domain:coffee.test'], 'auto']])
  const sync = await call('POST', P('/sync'), { token: writer })
  assert.equal(sync.status, 200, JSON.stringify(sync.json))
  assert.equal(sync.json.running, false)
  assert.equal(sync.json.connected, true)
  assert.ok(sync.json.syncedAt)
  assert.equal(sync.json.error, null)
  assert.equal(sync.json.sites[0].pages, 5)
  assert.equal(sync.json.email, undefined) // only admins see the service account
  assert.equal((await call('GET', P('/status'))).json.email, 'separe-demo@example.iam.gserviceaccount.com')
  assert.equal((await call('POST', P('/sync'), { token: writer })).json.error.code, 'rate_limited') // once a minute
  const audit = activityEvents(app, { projectId: pid, action: 'plugin.seo-insights.sync' })
  assert.equal(audit.length, 1)

  const d = (await call('GET', P('/documents/espresso'), { token: reader })).json
  assert.equal(d.pages.length, 1)
  const p = d.pages[0]
  assert.equal(p.data, true)
  assert.equal(p.trend.length, 13)
  assert.ok(p.current.impressions > 0 && p.current.position > 0)
  assert.deepEqual(Object.keys(p.change).sort(), ['clicks', 'ctr', 'impressions', 'position'])
  assert.ok(p.queries.length >= 1 && p.queries[0].query.includes('espresso'))
  assert.ok(Array.isArray(p.opportunities))
  const viaMcp = await mcp(reader, 'seo_insights_document', { id: 'drafts.espresso' })
  assert.deepEqual(viaMcp.structuredContent.pages[0].current, p.current)
  assert.equal((await call('GET', P('/documents/nope'), { token: reader })).status, 404)
})

test('server: site overview, page list, opportunities and the scoped token', async () => {
  const s = (await call('GET', P('/site'), { token: reader })).json
  assert.equal(s.synced, true)
  assert.equal(s.site, 'main')
  assert.deepEqual(s.properties, ['sc-domain:coffee.test'])
  assert.ok(s.daily.length > 80)
  assert.ok(s.current.impressions > 0)
  assert.ok(s.queries.length > 0)
  assert.equal(s.topPages.length, 5)
  assert.ok(s.topPages.every((r: any) => r.document?.id))
  const list = (await call('GET', P('/pages?sort=impressions&order=asc&pageSize=2'), { token: reader })).json
  assert.equal(list.total, 5)
  assert.equal(list.items.length, 2)
  assert.ok(list.items[0].current.impressions <= list.items[1].current.impressions)
  assert.equal((await call('GET', P('/pages?q=tea'), { token: reader })).json.items[0].document.id, 'tea')
  assert.equal((await call('GET', P('/pages?sort=nope'), { token: reader })).status, 400)
  const ops = (await call('GET', P('/opportunities'), { token: reader })).json
  assert.equal(typeof ops.counts['low-ctr'], 'number')
  assert.equal((await call('GET', P('/opportunities?kind=nope'), { token: reader })).status, 400)
  const viaMcp = await mcp(reader, 'seo_insights_opportunities', { pageSize: 3 })
  assert.ok(!viaMcp.isError)
  // 0.121 (CON-3): one page with the paging fields.
  assert.deepEqual([viaMcp.structuredContent.page, viaMcp.structuredContent.pageSize, typeof viaMcp.structuredContent.total], [1, 3, 'number'])
  // 0.121 (DUP-11): the site overview carries the connection status (seo_insights_status is gone).
  const site = (await mcp(reader, 'seo_insights_site', { sort: 'clicks', pageSize: 2 })).structuredContent
  assert.deepEqual([site.status.connected, site.pageList.pageSize, site.pageList.items.length <= 2], [true, 2, true])
  // A member whose role reads pages only. TES-532: published URLs of a public dataset are public, so the route index
  // maps them for this member as for anyone (it was pages only); titles stay within the member's read scope.
  const sc = (await call('GET', P('/site'), { cookie: scoped })).json
  assert.deepEqual(sc.topPages.map((r: any) => r.document?.id ?? null), s.topPages.map((r: any) => r.document?.id ?? null))
  // Multisite: an unknown site is a 404 with the list.
  const unknown = await call('GET', P('/site?site=nope'), { token: reader })
  assert.equal(unknown.status, 404)
  assert.match(unknown.json.error.hint, /main/)
})

test('server: a sync removes the stored data of a site the project no longer has', async () => {
  const ctx = app.plugins.context(app.plugins.plugins.get('seo-insights')!, app.project(pid), app.dataset(app.project(pid)), app.identity.access({ kind: 'user', user: app.admin.userByEmail('o@test.dev')! } as never, pid))
  const kept = ctx.store.list('').map((e: any) => e.key).sort()
  ctx.store.set('site:gone', { site: 'gone', gen: 'g', chunks: 1 })
  ctx.store.set('pages:gone:g:0', [])
  const { sync } = await import('../plugins/seo-insights/lib/sync.js' as string)
  await sync(ctx, { reason: 'manual' })
  const after = ctx.store.list('').map((e: any) => e.key)
  assert.ok(!after.some((k: string) => k.includes('gone')), after.join())
  assert.deepEqual(after.filter((k: string) => k.startsWith('site:')), kept.filter((k: string) => k.startsWith('site:')))
})

test('server: link suggestions and orphans from the published content', async () => {
  const l = (await call('GET', P('/documents/espresso/links'), { token: reader })).json
  assert.ok(l.words.some((w: any) => w.word === 'espresso'))
  assert.ok(l.linkTo.some((x: any) => x.id === 'grinders'))
  assert.ok(!l.linkTo.some((x: any) => x.id === 'beans')) // already linked through /blog/beans
  assert.ok(l.linkFrom.some((x: any) => x.id === 'beans' || x.id === 'grinders'))
  assert.equal(l.inbound, 0)
  assert.equal(l.corpus.documents, 5)
  const viaMcp = await mcp(reader, 'seo_insights_links', { id: 'espresso', limit: 2 })
  assert.ok(viaMcp.structuredContent.linkTo.length <= 2)
  const o = (await call('GET', P('/orphans'), { token: reader })).json
  assert.ok(o.items.some((x: any) => x.id === 'espresso') && !o.items.some((x: any) => x.id === 'beans'))
  // A publish refreshes the corpus: grinders now links to espresso.
  await act([{ actionType: 'sanity.action.document.edit', publishedId: 'grinders', patch: { set: { body: [block('b3', 'A burr grinder gives an even grinding for espresso brewing.', [{ _key: 'r', _type: 'link', href: 'https://coffee.test/blog/espresso' }], ['r'])] } } }, { actionType: 'sanity.action.document.publish', publishedId: 'grinders' }])
  assert.equal((await call('GET', P('/documents/espresso/links'), { token: reader })).json.inbound, 1)
  // The page-only member: suggestions come from the public URLs of the site (TES-532), as for everyone.
  const sl = await call('GET', P('/documents/about/links'), { cookie: scoped })
  assert.equal(sl.status, 200)
  const all = (await call('GET', P('/documents/about/links'), { token: reader })).json
  assert.deepEqual([...sl.json.linkTo, ...sl.json.linkFrom].map((x: any) => x.id).sort(), [...all.linkTo, ...all.linkFrom].map((x: any) => x.id).sort())
  // TES-471: the corpus cache is bounded by documents (least recently used out), not by an entry count alone.
  const stats = data.corpusCacheStats()
  assert.ok(stats.corpora >= 1 && stats.documents <= data.MAX_CACHED_DOCUMENTS, JSON.stringify(stats))
})

test('server: title suggestions with the server LLM, the automation step, and deleting the data', async () => {
  const noAi = await call('POST', P('/documents/espresso/title-suggestions'), { token: writer, body: {} })
  assert.equal(noAi.status, 409)
  assert.equal(noAi.json.error.code, 'llm_not_configured')
  agents(app).setProvider({ name: 'fake', model: 'fake-1', complete: async () => ({ output: { titles: ['Espresso at home: a brewing guide', 'How to brew espresso'] }, usage: { inputTokens: 10, outputTokens: 5 } }) })
  app.admin.updateProject(pid, { settings: { ai: { ...defaultAiSettings(), enabled: true } } })
  const ai = app.admin.createToken({ projectId: pid, label: 'ai', permissions: ['content:read', 'content:write', 'ai:use'] }).secret
  try {
    const r = await call('POST', P('/documents/espresso/title-suggestions'), { token: ai, body: {} })
    assert.equal(r.status, 200, JSON.stringify(r.json))
    assert.deepEqual(r.json.titles.map((t: any) => t.title), ['Espresso at home: a brewing guide', 'How to brew espresso'])
    assert.equal(r.json.titles[1].length, 20)
  } finally { agents(app).setProvider(null); app.admin.updateProject(pid, { settings: { ai: defaultAiSettings() } }) }

  const types = (await call('GET', `/v1/projects/${pid}/automations/step-types`)).json.stepTypes.map((t: any) => t.type)
  assert.ok(types.includes('plugin:seo-insights/sync'))

  const del = await call('DELETE', P('/data'))
  assert.equal(del.status, 200)
  assert.equal((await call('GET', P('/site'), { token: reader })).json.synced, false)
  assert.equal(app.plugins.plugins.get('seo-insights') !== undefined, true)
})

test('TES-531 the daily refresh is a background job: reads keep one series, the worker runs it, a removed key ends it', async () => {
  const jobs = async () => (await call('GET', `/v1/projects/${pid}/plugins/seo-insights/jobs`)).json.jobs
  await call('GET', P('/status'), { token: reader })
  await call('GET', P('/documents/espresso'), { token: reader })
  const series = (await jobs()).filter((j: any) => j.name === 'sync' && j.status === 'pending')
  assert.equal(series.length, 1, 'one series per project, however often people read')
  assert.equal(series[0].recurring, true)
  assert.equal(series[0].intervalMs, 24 * 3600_000)
  assert.equal(series[0].maxAttempts, 4) // three retries with backoff
  // A day later the worker runs it, as the reader who started it (content:read).
  const ran = await app.plugins.runDueJobs(Date.now() + 25 * 3600_000)
  assert.equal(ran.ran, 1, JSON.stringify(await jobs()))
  const st = (await call('GET', P('/status'), { token: reader })).json
  assert.ok(st.syncedAt)
  assert.equal(st.error, null)
  assert.equal((app.plugins.context(app.plugins.plugins.get('seo-insights')!, app.project(pid), null, null).store.get('status') as { reason: string }).reason, 'scheduled')
  const after = (await jobs()).find((j: any) => j.id === series[0].id)
  assert.equal(after.status, 'pending')
  assert.equal(after.runs, 1)
  assert.ok(Date.parse(after.nextRunAt) > Date.now() + 48 * 3600_000, 'the next run is a day after this one')
  // The key is removed: the next run ends the series without retries, and reads do not start a new one.
  assert.equal((await call('PUT', '/v1/instance/plugins/seo-insights/settings/connection', { body: { values: { serviceAccountKey: null } } })).status, 200)
  try {
    const gone = await app.plugins.runDueJobs(Date.now() + 50 * 3600_000)
    assert.equal(gone.failed, 1)
    const failed = (await jobs()).find((j: any) => j.id === series[0].id)
    assert.equal(failed.status, 'failed')
    assert.equal(failed.lastError.code, 'seo_insights_not_connected')
    await call('GET', P('/status'), { token: reader })
    assert.equal((await jobs()).filter((j: any) => j.status === 'pending').length, 0)
  } finally {
    assert.equal((await call('PUT', '/v1/instance/plugins/seo-insights/settings/connection', { body: { values: { serviceAccountKey: 'mock' } } })).status, 200)
  }
  await call('GET', P('/status'), { token: reader })
  assert.equal((await jobs()).filter((j: any) => j.status === 'pending').length, 1, 'connected again: the next read starts a new series')
})
