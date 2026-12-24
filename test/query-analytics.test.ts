// TES-358: query analytics for technical people: the GROQ formatter, highlighter and preview (formatting never changes
// what a query means: checked with the parser on every query of the test suite), the recommendations, parameter
// redaction, the query list (sort, filters) and the query detail report over HTTP and MCP, with the denial paths.
import './all-modules.ts' // optional modules are off by default; this file runs with every module on
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { analytics } from '../src/analytics/index.ts'
import { parse } from '../src/query/parser.ts'
import { flatGroq, formatGroq, groqParamNames, highlightGroq, previewGroq } from '../src/query/format.ts'
import { normalize } from '../src/analytics/fingerprint.ts'
import { recommend, type RecommendInput } from '../src/analytics/recommend.ts'
import { queryParams, sortQueries } from '../src/analytics/report.ts'
import { generateDemoHistory } from '../src/analytics/demo.ts'
import { AnalyticsStore } from '../src/analytics/sqlite/store.ts'

// ------------------------------------------------------------------------------------------------ formatter
/** Every GROQ-looking string literal of the test suite and the demo that the parser accepts. */
function corpus(): string[] {
  const out = new Set<string>()
  const files = [...readdirSync('test').filter((f) => f.endsWith('.ts')).map((f) => join('test', f)), 'src/analytics/demo.ts']
  for (const f of files) {
    for (const m of readFileSync(f, 'utf8').matchAll(/'((?:\*|\{|count\(|\$)[^'\n]{3,})'|`((?:\*|\{|count\()[^`$\n]{3,})`/g)) {
      const q = m[1] ?? m[2]
      try { parse(q); out.add(q) } catch { /* not a query */ }
    }
  }
  return [...out]
}

test('formatGroq: formatting never changes what a query means', () => {
  const queries = corpus()
  assert.ok(queries.length > 150, `corpus of ${queries.length}`)
  for (const q of queries) {
    const want = JSON.stringify(parse(q))
    for (const width of [20, 48, 72, 200]) {
      const f = formatGroq(q, { width })
      assert.equal(JSON.stringify(parse(f)), want, `width ${width}:\n${q}\n→\n${f}`)
    }
    assert.equal(JSON.stringify(parse(flatGroq(q))), want, `flat: ${q}`)
  }
})

test('formatGroq: projections and long filters one entry per line, short groups stay inline', () => {
  const q = '*[_type == "post" && $site in _sites && _lang == $lang && count(categories[@._ref in $cats]) > 0] | order(publishedAt desc)[0...3]{_id, title, "author": author->{name, role}, "slug": slug.current}'
  assert.equal(formatGroq(q), [
    '*[',
    '  _type == "post"',
    '  && $site in _sites',
    '  && _lang == $lang',
    '  && count(categories[@._ref in $cats]) > 0',
    '] | order(publishedAt desc)[0...3]{',
    '  _id,',
    '  title,',
    '  "author": author->{name, role},',
    '  "slug": slug.current',
    '}',
  ].join('\n'))
  assert.equal(formatGroq('*[_type=="post"][0]{title}'), '*[_type == "post"][0]{title}')
  // Comments are dropped, spacing is normalized, unary minus and `!` stay attached, `- -` never becomes `--`.
  assert.equal(formatGroq('*[a == -1 // one\n && !defined(b)]{ "x" : a - -2 }'), '*[a == -1 && !defined(b)]{"x": a - -2}')
  // Fingerprint texts (with ? placeholders) and broken queries format without throwing.
  assert.equal(formatGroq('*[_type == "post" && slug.current == ?][?]{title}'), '*[_type == "post" && slug.current == ?][?]{title}')
  assert.equal(formatGroq('*[_type == "post"]{title'), '*[_type == "post"]{title')
})

test('highlightGroq: keeps every character and names the token kinds', () => {
  for (const s of ['*[_type == "post"]{title}', '*[x == "unterminated', '*[_id == ?][?...?]', '$ € … // c\n*', '']) {
    assert.equal(highlightGroq(s).map((x) => x.text).join(''), s)
  }
  const kinds = Object.fromEntries(highlightGroq('*[_type in ["a", "b"] && title match $q] | order(x desc){"n": count(y), z}').filter((x) => x.kind !== 'space').map((x) => [x.text, x.kind]))
  assert.equal(kinds['*'], 'everything')
  assert.equal(kinds['"a"'], 'type')
  assert.equal(kinds.match, 'keyword')
  assert.equal(kinds.$q, 'param')
  assert.equal(kinds.order, 'function')
  assert.equal(kinds.count, 'function')
  assert.equal(kinds['"n"'], 'string')
  assert.equal(kinds.z, 'field')
  assert.equal(kinds['|'], 'operator')
  assert.equal(highlightGroq('a * b').find((x) => x.text === '*')!.kind, 'operator')
  assert.deepEqual(groqParamNames('*[a == $x && b == "$y" && c in $x]{"z": $z}'), ['x', 'z'])
})

test('previewGroq: one line that keeps the type filter and the start of the projection', () => {
  const long = normalize('*[_type == "post" && $site in _sites && _lang == $lang && !(_id in path("drafts.**")) && count(topics[@._ref in $topics]) > 0] | order(publishedAt desc)[0...12]{_id, title, excerpt, "slug": slug.current, "author": author->{name, avatar}, "topics": topics[]->{title, color}, body}')
  const p = previewGroq(long, 96)
  assert.ok(p.truncated)
  assert.ok(p.text.length <= 104, p.text)
  assert.ok(p.text.startsWith('*[_type == "post" && …]'), p.text)
  assert.match(p.text, /\{_id, title/)
  assert.ok(!p.text.includes('\n'))
  assert.deepEqual(previewGroq('*[_type == "a"]{x}'), { text: '*[_type == "a"]{x}', truncated: false })
  const noFilter = previewGroq('count(' + 'x + '.repeat(60) + 'y)', 40)
  assert.ok(noFilter.text.endsWith('…') && noFilter.text.length <= 40)
})

// ------------------------------------------------------------------------------------------------ recommendations
const base: RecommendInput = { sample: '*[_type == "post"][0...10]{title}', count: 1000, errors: 0, p50: 2, p95: 6, avgBytes: 2000, cacheHits: 800, cacheMisses: 200, uncached: 0, anonymousShare: 0.9, slowQueryMs: 200 }
const codes = (x: Partial<RecommendInput>) => recommend({ ...base, ...x }).map((r) => r.code)

test('recommend: a healthy query gets none', () => {
  assert.deepEqual(codes({}), [])
})

test('recommend: findings from the query shape, each with a fix', () => {
  assert.deepEqual(codes({ sample: '*[_type == "post"]' }), ['no_projection', 'unbounded_list'])
  const whole = recommend({ ...base, sample: '*[_type == "page" && defined(slug.current)]', avgBytes: 52_000 })
  assert.equal(whole[0].level, 'warning')
  assert.equal(whole.find((r) => r.code === 'no_projection')!.example, '*[_type == "page" && defined(slug.current)]{_id, title, "slug": slug.current}')
  assert.equal(whole.find((r) => r.code === 'unbounded_list')!.example, '*[_type == "page" && defined(slug.current)][0...20]')
  assert.ok(codes({ sample: '*[title == $t][0]{title}' }).includes('no_type_filter'))
  assert.ok(!codes({ sample: '*[_id == $id][0]' }).includes('no_type_filter'))
  assert.ok(codes({ sample: '*[_id == $id][0]' }).includes('no_projection'))
  assert.ok(codes({ sample: '*[_type == "post"]{title, "author": author->name}' }).includes('deref_in_list'))
  assert.ok(!codes({ sample: '*[_type == "post"][0...10]{title, "author": author->name}' }).includes('deref_in_list'))
  assert.ok(codes({ sample: '*[_type == "post"][0...10]{title, "n": count(*[_type == "comment" && post._ref == ^._id])}' }).includes('subquery_per_item'))
  const lit = recommend({ ...base, sample: '*[_type == "post" && slug.current == "hello"][0]{title}' }).find((r) => r.code === 'literal_values')!
  assert.equal(lit.example, '*[_type == "post" && slug.current == $slug][0]{title}')
  // Counts and objects are values, not document lists.
  assert.deepEqual(codes({ sample: 'count(*[_type == "post"])' }), [])
  assert.deepEqual(codes({ sample: '{"n": count(*[_type == "post"])}' }), [])
  for (const r of recommend({ ...base, sample: '*[title == "x"]{..., "a": a->, "r": *[_type == "p"]}' })) assert.ok(r.title && r.detail && r.fix, r.code)
})

test('recommend: findings from the numbers', () => {
  assert.deepEqual(codes({ p50: 40, p95: 400 }), ['slow', 'latency_spread'])
  assert.equal(recommend({ ...base, p95: 1200 })[0].level, 'critical')
  assert.ok(codes({ avgBytes: 200 * 1024 }).includes('large_response'))
  assert.ok(codes({ cacheHits: 50, cacheMisses: 450 }).includes('low_cache_hit_ratio'))
  assert.ok(!codes({ cacheHits: 50, cacheMisses: 450, anonymousShare: 0.1 }).includes('low_cache_hit_ratio'), 'Studio and token reads are not public reads')
  assert.ok(codes({ uncached: 1000, cacheHits: 0, cacheMisses: 0 }).includes('cache_bypassed'))
  const failing = recommend({ ...base, errors: 80, topError: { code: 'query_too_expensive', hint: 'SEPARE_QUERY_BUDGET sets the limit' } })[0]
  assert.equal(failing.code, 'failing_runs')
  assert.equal(failing.level, 'warning')
  assert.match(failing.fix, /SEPARE_QUERY_BUDGET/)
  assert.ok(!codes({ errors: 2 }).includes('failing_runs'), 'two failures in a thousand runs are noise')
  const broken = recommend({ ...base, sample: '*[_type == "post"]{title', errors: 1000 })
  assert.deepEqual(broken.map((r) => r.code), ['parse_error'])
  assert.equal(broken[0].level, 'critical')
  assert.match(broken[0].detail, /Expected "}"/)
})

test('queryParams: names from the query, logged values, secrets redacted', () => {
  const p = queryParams('*[slug.current == $slug && $token != null && $site in _sites && $q != ""]', { slug: 'hello', token: 'abc', apiKey: 'x', q: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig', extra: { password: 'p' } })
  const by = Object.fromEntries(p.map((x) => [x.name, x]))
  assert.deepEqual(p.map((x) => x.name), ['slug', 'token', 'site', 'q', 'apiKey', 'extra'])
  assert.deepEqual(by.slug, { name: 'slug', value: 'hello', logged: true, redacted: false })
  assert.equal(by.token.value, '[redacted]')
  assert.equal(by.apiKey.value, '[redacted]')
  assert.equal(by.q.value, '[redacted]', 'a JWT is a secret whatever its name')
  assert.deepEqual(by.extra, { name: 'extra', value: { password: '[redacted]' }, logged: true, redacted: true }, 'nested secret keys')
  assert.deepEqual(by.site, { name: 'site', value: null, logged: false, redacted: false })
})

test('TES-687: queryParams hides what the logs hide (src/lib/redact.ts), and ordinary values stay readable', () => {
  const R = '[redacted]'
  const opaque = 'Q2xpZW50U2VjcmV0VmFsdWUxMjM0NTY3ODkwYWJjZA'
  const secrets: Record<string, unknown> = {
    // Named like secrets, whatever the value.
    token: 'abc', apiKey: 'x', key: 'k', secretKey: 'plain', passwordConfirm: 'plain', auth: 'plain', session: 's', credentials: 'c', cookies: 'c',
    // Values that look like credentials, whatever the name.
    a: 'tsk_abcdefghijklmnop', b: 'eyJhbGciOiJub25lIn0.eyJzdWIiOiIxMjM0NSJ9.', c: 'Bearer abcdefghijklmnop', d: 'Basic dXNlcjpwYXNzd29yZA==',
    e: 'sk_live_51HabcdefGHIJKL', f: 'ghp_abcdefghijklmnopqrstuvwxyz0123', g: opaque,
  }
  for (const p of queryParams('*[_type == "post"]', secrets)) assert.deepEqual([p.name, p.value, p.redacted], [p.name, R, true], p.name)
  // A secret inside an object or a sentence: only that part is hidden.
  const [nested, sentence] = queryParams('*', { nested: { title: 'Hi', apiToken: 'x' }, sentence: 'sent tsk_abcdefghijklmnop to them' })
  assert.deepEqual(nested.value, { title: 'Hi', apiToken: R })
  assert.equal(sentence.value, `sent ${R} to them`)
  assert.ok(nested.redacted && sentence.redacted)
  // Ordinary values stay readable: a long slug, an author, a private flag, hex digests, UUIDs, ids, numbers and lists.
  const plain: Record<string, unknown> = {
    slug: 'how-to-choose-a-headless-cms-for-your-agency-in-2026', author: 'person-jane', private: true, passage: 'John 3:16', compass: 'north',
    sha: 'a94a8fe5ccb19ba61c4c0873d391e987982fbbd3', id: '9b2f3c1e-8d4a-4e1b-9c3d-2f6a7b8c9d0e', rev: 'Xy7AbCdEfGhIjKlMnOpQrS', n: 3, tags: ['news', 'Tech'],
  }
  for (const p of queryParams('*', plain)) assert.deepEqual([p.name, p.value, p.redacted], [p.name, plain[p.name], false], p.name)
})

test('sortQueries: every column, both directions, nulls last', () => {
  const rows = [
    { count: 10, errors: 0, p50: 1, p95: 5, maxMs: 9, avgMs: 2, totalMs: 20, avgBytes: 100, cacheHitRatio: null, lastSeen: '2026-01-02' },
    { count: 5, errors: 5, p50: 3, p95: null, maxMs: 30, avgMs: 4, totalMs: 20, avgBytes: 900, cacheHitRatio: 0.5, lastSeen: '2026-01-03' },
    { count: 1, errors: 0, p50: 2, p95: 9, maxMs: 2, avgMs: 1, totalMs: 1, avgBytes: 10, cacheHitRatio: 0.9, lastSeen: '2026-01-01' },
  ]
  assert.deepEqual(sortQueries(rows, 'count').map((r) => r.count), [10, 5, 1])
  assert.deepEqual(sortQueries(rows, 'count', 'asc').map((r) => r.count), [1, 5, 10])
  assert.deepEqual(sortQueries(rows, 'p95').map((r) => r.count), [1, 10, 5])
  assert.deepEqual(sortQueries(rows, 'p95', 'asc').map((r) => r.count), [10, 1, 5])
  assert.deepEqual(sortQueries(rows, 'cache').map((r) => r.count), [1, 5, 10])
  assert.deepEqual(sortQueries(rows, 'errorRate').map((r) => r.count), [5, 10, 1])
  assert.deepEqual(sortQueries(rows, 'size').map((r) => r.count), [5, 10, 1])
  assert.deepEqual(sortQueries(rows, 'recent').map((r) => r.count), [5, 10, 1])
  assert.throws(() => sortQueries(rows, 'nope' as any), /sort must be one of/)
})

test('demo history: every query parses except the one meant to fail, and errors belong to failing queries', async () => {
  const s = new AnalyticsStore(':memory:')
  const now = Date.UTC(2026, 10, 7, 12)
  await generateDemoHistory(s, { projectId: 'demo', now, days: 3, tokens: { read: { id: 'tok_r', label: 'Website' }, agent: { id: 'tok_a', label: 'Agent' } } })
  const f = { project: 'demo', scope: null }
  const r = { from: now - 3 * 86400_000, to: now }
  const qs = await s.queries(f, r)
  const broken = qs.filter((q) => { try { parse(q.sample); return false } catch { return true } })
  assert.equal(broken.length, 1)
  assert.match(broken[0].sample, /publishedAt > \$since/)
  assert.ok(qs.every((q) => !/tessera::/.test(q.sample)))
  const parseErrors = await s.queryErrors(f, r, broken[0].fingerprint)
  assert.equal(parseErrors[0].code, 'query_parse_error')
  assert.equal(parseErrors[0].status, 400)
  assert.ok(parseErrors[0].hint)
  // 4xx query errors only on the two queries that are meant to fail.
  const with4xx = []
  for (const q of qs) if ((await s.queryErrors(f, r, q.fingerprint)).some((e) => e.status! < 500)) with4xx.push(q)
  assert.equal(with4xx.length, 2)
  // Actors per hour exist for every query.
  for (const q of qs) assert.ok((await s.queryActorsIn(f, r, q.fingerprint)).length >= 1, q.text)
  // The demo has material for the recommendations.
  const all = qs.flatMap((q) => recommend({ sample: q.sample, count: q.count, errors: q.errors, p50: q.p50, p95: q.p95, avgBytes: q.avgBytes, cacheHits: q.cacheHits, cacheMisses: q.cacheMisses, uncached: q.uncached, anonymousShare: 0.8, slowQueryMs: 200 }).map((x) => x.code))
  for (const c of ['parse_error', 'no_projection', 'unbounded_list', 'deref_in_list', 'subquery_per_item', 'literal_values', 'slow', 'large_response', 'low_cache_hit_ratio', 'latency_spread']) assert.ok(all.includes(c), c)
  s.close()
})

// ------------------------------------------------------------------------------------------------ HTTP and MCP
process.env.SEPARE_TRUSTED_PROXIES = 'loopback'
const dir = mkdtempSync(join(tmpdir(), 'separe-query-analytics-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-q'
const http = createHttpApp(app)
test.after(() => { analytics(app).close(); rmSync(dir, { recursive: true, force: true }) })

async function call(method: string, path: string, opts: { body?: unknown; token?: string; session?: { cookie: string; csrf: string } } = {}) {
  const headers: Record<string, string> = { 'x-forwarded-for': '203.0.113.9', 'user-agent': 'query-analytics-test/1.0' }
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  if (opts.session) { headers.cookie = opts.session.cookie; headers['x-csrf-token'] = opts.session.csrf }
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined })
  const text = await res.text()
  let json: any
  try { json = JSON.parse(text) } catch { json = text }
  return { status: res.status, json }
}
let pid = ''
let owner: { cookie: string; csrf: string }
const tokens: Record<string, string> = {}
const flush = () => analytics(app).flush()
const qs = (query: string, params: Record<string, unknown> = {}) => `/p/${pid}/v1/data/query/production?query=${encodeURIComponent(query)}${Object.entries(params).map(([k, v]) => `&%24${k}=${encodeURIComponent(JSON.stringify(v))}`).join('')}`
const SLUG = '*[_type == "post" && slug.current == $slug][0]{title}'
const ALL = '*[_type == "post"]'
const BROKEN = '*[_type == "post"]{title'
let fpSlug = '', fpAll = '', fpBroken = ''

test('setup: a project with posts, tokens and query traffic', async () => {
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-q', email: 'owner@q.test', password: 'password1234', projectName: 'Queries' } })
  assert.equal(s.status, 201)
  pid = s.json.project.id
  const login = await http.request('http://cms.test/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'owner@q.test', password: 'password1234' }) })
  owner = { cookie: login.headers.get('set-cookie')!.split(';')[0], csrf: ((await login.json()) as any).csrfToken }
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { session: owner, body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }] }] } } })).status, 200)
  const r = await call('POST', `/p/${pid}/v1/data/actions/production`, { session: owner, body: { actions: [{ actionType: 'sanity.action.document.create', publishedId: 'p1', attributes: { _type: 'post', title: 'One', slug: { current: 'one' } } }, { actionType: 'sanity.action.document.publish', publishedId: 'p1' }] } })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.equal((await call('POST', `/v1/projects/${pid}/datasets`, { session: owner, body: { name: 'staging', visibility: 'public' } })).status, 201)
  for (const [label, permissions, extra] of [['reader', ['content:read'], {}], ['analyst', ['analytics:read'], {}], ['scoped', ['analytics:read'], { datasets: ['staging'] }], ['admin', ['admin'], {}]] as const) {
    const t = await call('POST', `/v1/projects/${pid}/tokens`, { session: owner, body: { currentPassword: 'password1234', label, permissions, ...extra } })
    assert.equal(t.status, 201, JSON.stringify(t.json))
    tokens[label] = t.json.secret
  }
  await call('PATCH', `/v1/projects/${pid}/analytics/settings`, { session: owner, body: { logParams: true } })
  flush()
  for (const slug of ['one', 'two', 'one']) assert.equal((await call('GET', qs(SLUG, { slug }))).status, 200)
  assert.equal((await call('GET', qs(SLUG, { slug: 'one' }), { token: tokens.reader })).status, 200)
  assert.equal((await call('GET', qs(ALL), { token: tokens.reader })).status, 200)
  assert.equal((await call('GET', qs(BROKEN))).status, 400)
  assert.equal((await call('GET', qs(BROKEN))).status, 400)
  flush()
  const list = await call('GET', `/v1/projects/${pid}/analytics/queries?range=1h`, { session: owner })
  assert.equal(list.status, 200)
  const by = (s: string) => list.json.items.find((q: any) => q.sample === s)?.fingerprint
  fpSlug = by(SLUG); fpAll = by(ALL); fpBroken = by(BROKEN)
  assert.ok(fpSlug && fpAll && fpBroken, JSON.stringify(list.json.items.map((q: any) => q.sample)))
  assert.ok(list.json.totalMs > 0)
})

test('query list: sort by any column, actorKind, actor and failing filters, bad values are 400 with a hint', async () => {
  const base = `/v1/projects/${pid}/analytics/queries?range=1h`
  const get = async (qs: string) => (await call('GET', base + qs, { session: owner })).json
  assert.deepEqual((await get('&failing=1')).items.map((q: any) => q.fingerprint), [fpBroken])
  const tokenRuns = (await get('&actorKind=token')).items.map((q: any) => q.fingerprint).sort()
  assert.deepEqual(tokenRuns, [fpSlug, fpAll].sort())
  assert.ok(!(await get('&actorKind=agent')).items.length)
  const asc = (await get('&sort=count&order=asc')).items.map((q: any) => q.count)
  assert.deepEqual(asc, [...asc].sort((a, b) => a - b))
  for (const sort of ['p50', 'p95', 'max', 'avg', 'size', 'cache', 'errorRate', 'expensive', 'recent']) assert.equal((await call('GET', `${base}&sort=${sort}`, { session: owner })).status, 200, sort)
  // actor is an actor id; queries are matched through the request log. TES-517 (B17): the old caller and principal are gone.
  const byId = (await get('&actor=robot'))
  assert.deepEqual(byId.items, [])
  assert.ok(byId.approximate.some((a: any) => a.filter === 'actor'))
  assert.deepEqual((await get('&caller=agent')).items.length, (await get('')).items.length, 'caller is no dimension: it filters nothing')
  const bad = await call('GET', `${base}&actorKind=robot`, { session: owner })
  assert.equal(bad.status, 400)
  assert.ok(bad.json.error.hint)
  assert.ok((await call('GET', `${base}&sort=nope`, { session: owner })).json.error.hint)
  assert.equal((await call('GET', `${base}&order=sideways`, { session: owner })).status, 400)
})

test('query list search: everywhere (text, fingerprint, the requests) or the query text only (searchIn=text)', async () => {
  const base = `/v1/projects/${pid}/analytics/queries?range=1h`
  const fps = async (qs: string) => {
    const r = await call('GET', base + qs, { session: owner })
    assert.equal(r.status, 200, JSON.stringify(r.json))
    return { fps: r.json.items.map((q: any) => q.fingerprint).sort(), json: r.json }
  }
  // The GROQ text: both scopes find it.
  assert.deepEqual((await fps('&q=slug.current')).fps, [fpSlug])
  assert.deepEqual((await fps('&q=slug.current&searchIn=text')).fps, [fpSlug])
  // The actor's label ("reader" token) is in the request log, not in the query text.
  const all = await fps('&q=reader')
  assert.deepEqual(all.fps, [fpSlug, fpAll].sort())
  assert.ok(all.json.items.every((q: any) => q.textMatch === false))
  assert.ok(all.json.approximate.some((a: any) => a.filter === 'q'), 'matches through the sampled log are marked approximate')
  assert.deepEqual((await fps('&q=reader&searchIn=text')).fps, [])
  // A fingerprint prefix (the list shows the first eight characters).
  assert.deepEqual((await fps(`&q=${fpBroken.slice(0, 8)}`)).fps, [fpBroken])
  assert.deepEqual((await fps(`&q=${fpBroken.slice(0, 8)}&searchIn=text`)).fps, [])
  const bad = await call('GET', `${base}&q=x&searchIn=body`, { session: owner })
  assert.equal(bad.status, 400)
  assert.ok(bad.json.error.hint)
})

test('query detail: numbers, formatted query, parameters, actors, errors, sizes, recent runs and recommendations', async () => {
  const d = await call('GET', `/v1/projects/${pid}/analytics/queries/${fpSlug}?range=1h`, { session: owner })
  assert.equal(d.status, 200, JSON.stringify(d.json))
  const x = d.json
  assert.equal(x.query.count, 4)
  assert.equal(x.query.formatted, '*[_type == "post" && slug.current == $slug][0]{title}')
  assert.deepEqual(x.params.map((p: any) => p.name), ['slug'])
  assert.equal(x.params[0].logged, true)
  assert.ok(x.query.share > 0 && x.query.share <= 1)
  assert.deepEqual(x.actorKinds.map((k: any) => k.actorKind).sort(), ['anonymous', 'token'])
  assert.equal(x.actorsInRange, true)
  assert.ok(x.actors.some((a: any) => a.actorKind === 'anonymous' && a.actor === null) && x.actors.some((a: any) => a.actorKind === 'token' && a.actor))
  assert.equal(x.datasets[0].dataset, 'production')
  assert.equal(x.series.reduce((a: number, p: any) => a + p.count, 0), 4)
  assert.ok('p50' in x.series[0] && 'ok' in x.series[0])
  assert.equal(x.cache.hits + x.cache.misses, 4)
  assert.equal(x.recent.length, 4)
  assert.ok(x.recent.every((r: any) => r.fingerprint === fpSlug && typeof r.id === 'number'))
  assert.ok(x.sizes.sampled >= 1 && x.sizes.buckets.length === 7)
  assert.ok(Array.isArray(x.recommendations))
  assert.ok('change' in x && 'previous' in x)
  assert.equal(x.projects, undefined, 'project breakdown only on the instance view')
  // A query returning whole documents gets recommendations with fixes.
  const all = (await call('GET', `/v1/projects/${pid}/analytics/queries/${fpAll}?range=1h`, { session: owner })).json
  assert.deepEqual(all.recommendations.map((r: any) => r.code), ['no_projection', 'unbounded_list'])
  // A failing query: errors with code, status, message and hint; a parse_error recommendation.
  const broken = (await call('GET', `/v1/projects/${pid}/analytics/queries/${fpBroken}?range=1h`, { session: owner })).json
  assert.equal(broken.query.errors, 2)
  assert.equal(broken.errors[0].code, 'query_parse_error')
  assert.equal(broken.errors[0].status, 400)
  assert.equal(broken.errors[0].count, 2)
  assert.match(broken.errors[0].message, /Expected "}"/)
  assert.match(broken.errors[0].hint, /GROQ-lite example/)
  assert.equal(broken.recommendations[0].code, 'parse_error')
  // Unknown and malformed fingerprints are 404 with a hint.
  const none = await call('GET', `/v1/projects/${pid}/analytics/queries/0000000000000000?range=1h`, { session: owner })
  assert.equal(none.status, 404)
  assert.ok(none.json.error.hint)
  assert.equal((await call('GET', `/v1/projects/${pid}/analytics/queries/nope?range=1h`, { session: owner })).status, 404)
  // Instance view: across projects, with a project breakdown.
  const inst = await call('GET', `/v1/instance/analytics/queries/${fpSlug}?range=1h`, { session: owner })
  assert.equal(inst.status, 200)
  assert.deepEqual(inst.json.projects.map((p: any) => [p.project, p.name, p.count]), [[pid, 'Queries', 4]])
})

test('query detail: secrets in logged parameters are redacted', async () => {
  const q = '*[_type == "post" && slug.current == $slug && $apiKey != null][0]{title}'
  assert.equal((await call('GET', qs(q, { slug: 'one', apiKey: 'live-key' }))).status, 200)
  flush()
  const list = (await call('GET', `/v1/projects/${pid}/analytics/queries?range=1h&q=apiKey`, { session: owner })).json.items
  const d = (await call('GET', `/v1/projects/${pid}/analytics/queries/${list[0].fingerprint}?range=1h`, { session: owner })).json
  assert.deepEqual(d.params.find((p: any) => p.name === 'apiKey'), { name: 'apiKey', value: '[redacted]', logged: true, redacted: true })
  assert.equal(d.params.find((p: any) => p.name === 'slug').value, 'one')
})

test('query analytics: denied without analytics:read, outside the dataset scope and on the instance for non-admins', async () => {
  const p = `/v1/projects/${pid}/analytics/queries`
  assert.equal((await call('GET', `${p}/${fpSlug}`)).status, 401)
  const denied = await call('GET', `${p}/${fpSlug}`, { token: tokens.reader })
  assert.equal(denied.status, 403)
  assert.equal(denied.json.error.details.required, 'analytics:read')
  assert.equal((await call('GET', `${p}?actorKind=token`, { token: tokens.reader })).status, 403)
  assert.equal((await call('GET', `${p}/${fpSlug}?range=1h`, { token: tokens.analyst })).status, 200)
  // A reader scoped to staging sees no production runs and cannot ask for production.
  assert.equal((await call('GET', `${p}/${fpSlug}?range=1h`, { token: tokens.scoped })).status, 404)
  assert.equal((await call('GET', `${p}/${fpSlug}?range=1h&dataset=production`, { token: tokens.scoped })).status, 403)
  assert.equal((await call('GET', `${p}?range=1h`, { token: tokens.scoped })).json.items.length, 0)
  assert.equal((await call('GET', `/v1/instance/analytics/queries/${fpSlug}?range=1h`, { token: tokens.admin })).status, 403) // TES-749
})

test('MCP list_analytics_queries { fingerprint }: read-only, the detail report, denied without analytics:read', async () => {
  const rpc = async (token: string, method: string, params: unknown) => (await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method, params } })).json
  const tools = (await rpc(tokens.analyst, 'tools/list', {})).result.tools as any[]
  const t = tools.find((x) => x.name === 'list_analytics_queries')
  assert.ok(t, 'listed for analytics:read')
  assert.ok(!tools.some((x) => x.name === 'get_analytics_query'), 'one query is list_analytics_queries { fingerprint } (0.121)')
  assert.equal(t.annotations.readOnlyHint, true)
  assert.equal(t.annotations.destructiveHint, false)
  const r = await rpc(tokens.analyst, 'tools/call', { name: 'list_analytics_queries', arguments: { fingerprint: fpAll, range: '1h' } })
  assert.equal(r.result.isError, false, JSON.stringify(r.result))
  assert.equal(r.result.structuredContent.query.fingerprint, fpAll)
  assert.ok(r.result.structuredContent.recommendations.some((x: any) => x.code === 'no_projection' && x.fix && x.example))
  // SIZE-8: a summary by default (no series, five short recent runs); detail: true is the whole report.
  assert.equal(r.result.structuredContent.series, undefined)
  assert.ok(r.result.structuredContent.recent.length <= 5)
  const full = await rpc(tokens.analyst, 'tools/call', { name: 'list_analytics_queries', arguments: { fingerprint: fpAll, range: '1h', detail: true } })
  assert.ok(Array.isArray(full.result.structuredContent.series))
  const list = await rpc(tokens.analyst, 'tools/call', { name: 'list_analytics_queries', arguments: { range: '1h', failing: true } })
  assert.deepEqual(list.result.structuredContent.items.map((q: any) => q.fingerprint), [fpBroken])
  assert.ok(!((await rpc(tokens.reader, 'tools/list', {})).result.tools as any[]).some((x) => x.name === 'list_analytics_queries'), 'hidden without analytics:read')
  const denied = await rpc(tokens.reader, 'tools/call', { name: 'list_analytics_queries', arguments: { fingerprint: fpAll } })
  assert.equal(denied.result?.isError ?? !!denied.error, true)
})
