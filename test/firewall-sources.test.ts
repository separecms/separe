// WS-R (0.19): public sources for the curated user-agent lists (ai.robots.txt, crawler-user-agents). Normalization of
// fixture snapshots (test/fixtures/firewall-sources, never the network), the mapping table, the safety check, the regex
// conversion and its ReDoS guard, check / apply / reset over HTTP, MCP and the CLI, the activity log and the denials.
process.env.SEPARE_TRUSTED_PROXIES = 'loopback'
import '../src/cli/local-server.ts' // AA: commands without --url run the server in-process (sdk/cli/local-backend.ts)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { securityHarness } from './security-helpers.ts'
import { firewall } from '../src/firewall/index.ts'
import {
  normalizeAiRobots, normalizeCrawlerUserAgents, convertRegex, tokenEntry, aiCategory, mergeSources, httpsSourceFetcher, protectedMatch,
  LIST_SOURCES, AI_FUNCTION_MAP, CATEGORY_LIST, type SourceFetcher,
} from '../src/firewall/sources.ts'
import { UA_LISTS, compileText } from '../sdk/firewall.js'
import { firewallCli } from '../sdk/cli/firewall.ts'
import './all-modules.ts' // optional modules are off by default; this file runs with every module on

const FIX = join(import.meta.dirname, 'fixtures', 'firewall-sources')
const aiFixture = () => JSON.parse(readFileSync(join(FIX, 'ai-robots-txt.json'), 'utf8')) as Record<string, any>
const cuaFixture = () => JSON.parse(readFileSync(join(FIX, 'crawler-user-agents.json'), 'utf8')) as any[]
const h = await securityHarness()
test.after(() => { firewall(h.app).shared?.close(); h.cleanup() })
const fw = firewall(h.app)

/** Serves the fixtures (or overrides) instead of the network; counts downloads. */
const bodies: Record<string, unknown> = {}
let downloads = 0
const fakeFetcher: SourceFetcher = async (url, { maxBytes }) => {
  downloads++
  const id = Object.values(LIST_SOURCES).find((s) => s.url === url)?.id
  assert.ok(id, `unexpected URL ${url}`)
  const v = bodies[id!]
  if (v instanceof Error) throw v
  const body = typeof v === 'string' ? v : JSON.stringify(v ?? (id === 'ai-robots-txt' ? aiFixture() : cuaFixture()))
  assert.ok(body.length <= maxBytes)
  const sha256 = createHash('sha256').update(body).digest('hex')
  return { body, etag: `"${sha256.slice(0, 20)}"`, sha256, bytes: body.length, fetchedAt: new Date().toISOString() }
}
fw.sourceFetcher = fakeFetcher

// ---------------------------------------------------------------- normalization
test('ai.robots.txt: tokens map to ai-training / ai-search / ai-assistants with a category; policy tokens, protected agents and duplicates are skipped', () => {
  const n = normalizeAiRobots(aiFixture())
  assert.equal(n.total, 48)
  const by = (p: string) => n.entries.find((e) => e.pattern === p || e.name === p)
  assert.deepEqual(by('GPTBot'), { list: 'ai-training', pattern: 'GPTBot', source: 'ai-robots-txt', category: 'ai-training' })
  assert.equal(by('OAI-SearchBot')!.category, 'ai-search')
  assert.equal(by('MistralAI-Index')!.category, 'ai-search') // "… Per Mistral, not used for model training."
  assert.equal(by('ChatGPT-User')!.list, 'ai-assistants'); assert.equal(by('ChatGPT-User')!.category, 'ai-assistant')
  assert.equal(by('ChatGPT Agent')!.category, 'ai-agent'); assert.equal(by('Claude-Code')!.category, 'ai-coding-agent')
  assert.equal(by('Diffbot')!.category, 'ai-data-provider'); assert.equal(by('Claude-Web')!.category, 'ai-undocumented')
  assert.equal(by('QuillBot')!.category, 'ai-unclassified'); assert.equal(by('QuillBot')!.list, 'ai-training')
  // Plain words only match as a product token.
  assert.equal(by('Code')!.pattern, '/(?:^|[\\s;(])Code(?:[/;)\\s]|$)/')
  const skipped = Object.fromEntries(n.skipped.map((s) => [s.name, s.reason]))
  assert.equal(skipped['__usage_ai-training'], 'policy_token')
  assert.equal(skipped.Applebot, 'protected_agent') // Applebot is Apple's search crawler
  assert.equal(skipped.facebookexternalhit, 'protected_agent') // link previews
  assert.equal(skipped.Spider, 'protected_agent') // "Sogou web spider/4.0"
  assert.equal(skipped['meta-externalagent'], 'duplicate') // Meta-ExternalAgent came first
  assert.equal(n.entries.length + n.skipped.length, n.total)
  assert.throws(() => normalizeAiRobots([1, 2]), (e: any) => e.code === 'firewall_lists_fetch_failed')
})

test('the mapping table: exact function values, free-text rules, the fallback, and every category maps to an existing list', () => {
  assert.equal(aiCategory('AI Data Scrapers'), 'ai-training')
  assert.equal(aiCategory('AI data scraper'), 'ai-training')
  assert.equal(aiCategory('LLM training.'), 'ai-training')
  assert.equal(aiCategory('Scrapes data.'), 'ai-training')
  assert.equal(aiCategory('AI Search Crawlers'), 'ai-search')
  assert.equal(aiCategory('AI Assistants'), 'ai-assistant')
  assert.equal(aiCategory('AI Agents'), 'ai-agent')
  assert.equal(aiCategory('AI Coding Agents'), 'ai-coding-agent')
  assert.equal(aiCategory('Undocumented AI Agents'), 'ai-undocumented')
  assert.equal(aiCategory('AI Data Providers'), 'ai-data-provider')
  assert.equal(aiCategory('Retrieves data to provide responses to user-initiated prompts.'), 'ai-assistant')
  assert.equal(aiCategory('Hunyuan is a training crawler operated by Tencent.'), 'ai-training')
  assert.equal(aiCategory('Used to provide recommendations in Hauwei assistant and AI search services.'), 'ai-search')
  assert.equal(aiCategory('Validates and targets ads on ChatGPT.'), 'ai-unclassified')
  assert.equal(aiCategory(undefined), 'ai-unclassified')
  for (const c of Object.values(AI_FUNCTION_MAP)) assert.ok(CATEGORY_LIST[c])
  for (const list of Object.values(CATEGORY_LIST)) assert.ok(list in UA_LISTS)
})

test('crawler-user-agents: only tools and scrapers; search engines, previews, feeds, monitors and AI crawlers are excluded; regexes converted', () => {
  const n = normalizeCrawlerUserAgents(cuaFixture())
  const by = (name: string) => n.entries.find((e) => (e.name ?? e.pattern) === name)
  assert.deepEqual(by('[wW]get'), { list: 'tools', pattern: 'wget', source: 'crawler-user-agents', category: 'http-library', name: '[wW]get', samples: by('[wW]get')!.samples })
  assert.equal(by('^curl')!.pattern, '/^curl/')
  assert.equal(by('S[eE][mM]rushBot')!.pattern, 'SemrushBot') // case pairs fold into a substring
  assert.equal(by('BLEXBot\\/')!.pattern, 'BLEXBot/')
  assert.equal(by('Ahrefs(Bot|SiteAudit)')!.list, 'scrapers'); assert.equal(by('Ahrefs(Bot|SiteAudit)')!.category, 'seo')
  assert.equal(by('HeadlessChrome')!.category, 'browser-automation'); assert.equal(by('[aA]cunetix')!.category, 'scanner')
  const skipped = Object.fromEntries(n.skipped.map((s) => [s.name, `${s.reason}:${s.detail ?? ''}`]))
  assert.match(skipped['Googlebot\\/'], /^excluded_category:search-engine/)
  assert.match(skipped.facebookexternalhit, /^excluded_category:social-preview/)
  assert.match(skipped.Feedly, /^excluded_category:feed-reader/)
  assert.match(skipped.UptimeRobot, /^excluded_category:monitoring/)
  assert.match(skipped.GPTBot, /^excluded_category:ai-crawler/) // AI crawlers come from ai.robots.txt
  assert.match(skipped['ICBot\\/'], /^protected_agent:DominicBot/) // would match a monitor the source lists
  assert.match(skipped['BW\\/'], /^too_generic/)
  for (const e of n.entries) assert.ok(['tools', 'scrapers'].includes(e.list))
  assert.equal(n.entries.length + n.skipped.length, n.total)
  assert.throws(() => normalizeCrawlerUserAgents({}), (e: any) => e.code === 'firewall_lists_fetch_failed')
})

test('the safety check rejects a browser, Googlebot or link-preview pattern injected into either source', () => {
  const ai = { ...aiFixture(), Googlebot: { function: 'AI Search Crawlers' }, Mozilla: { function: 'AI Data Scrapers' }, 'Safari/': { function: 'AI Data Scrapers' }, Twitterbot: { function: 'AI Agents' } }
  const n = normalizeAiRobots(ai)
  for (const t of ['Googlebot', 'Mozilla', 'Safari/', 'Twitterbot']) assert.equal(n.skipped.find((s) => s.name === t)?.reason, 'protected_agent', t)
  const cua = [...cuaFixture(),
    { pattern: 'Chrome\\/', instances: ['Mozilla/5.0 Chrome/131.0'], tags: ['seo'] },
    { pattern: '[gG]oogle[bB]ot', instances: ['Googlebot/2.1'], tags: ['scanner'] },
    { pattern: 'bingbot|EvilBot', instances: ['EvilBot/1.0'], tags: ['seo'] },
    { pattern: 'Slackbot', instances: ['Slackbot 1.0'], tags: ['http-library'] }]
  const m = normalizeCrawlerUserAgents(cua)
  for (const p of ['Chrome\\/', '[gG]oogle[bB]ot', 'bingbot|EvilBot', 'Slackbot']) assert.equal(m.skipped.find((s) => s.name === p)?.reason, 'protected_agent', p)
  assert.ok(protectedMatch('DuckDuckBot')); assert.equal(protectedMatch('GPTBot'), null)
  // No entry from either fixture matches a protected agent once merged.
  const all = [...normalizeAiRobots(aiFixture()).entries, ...normalizeCrawlerUserAgents(cuaFixture()).entries].map((e) => e.pattern)
  for (const p of all) assert.equal(protectedMatch(p), null, p)
})

test('regex conversion: literal subset to substrings, a linear subset as /regex/, everything else refused (ReDoS guard)', () => {
  const ok = (src: string) => { const r = convertRegex(src); assert.ok(!('skip' in r), `${src}: ${JSON.stringify(r)}`); return r as { kind: string; entry: string } }
  const no = (src: string) => { const r = convertRegex(src); assert.ok('skip' in r, `${src} should be refused`); return (r as { skip: string }).skip }
  assert.deepEqual(ok('Googlebot\\/'), { kind: 'substring', entry: 'Googlebot/' })
  assert.deepEqual(ok('[wW]get'), { kind: 'substring', entry: 'wget' })
  assert.deepEqual(ok('Screaming Frog SEO Spider'), { kind: 'substring', entry: 'Screaming Frog SEO Spider' })
  assert.deepEqual(ok('^curl'), { kind: 'regex', entry: '/^curl/' })
  assert.deepEqual(ok('AdsBot-Google([^-]|$)'), { kind: 'regex', entry: '/AdsBot-Google([^-]|$)/' })
  assert.equal(ok('BlogTraffic\\/\\d\\.\\d+ Feed-Fetcher').kind, 'regex')
  assert.equal(ok('Spider[\\s\\S]*spider\\.com').kind, 'regex')
  assert.equal(no('(a+)+$'), 'unsafe_regex') // nested quantifier
  assert.equal(no('(ab)*c'), 'unsafe_regex') // repeated group
  assert.equal(no('(a|aa)+'), 'unsafe_regex')
  assert.equal(no('a.*b.*c'), 'unsafe_regex') // two unbounded repetitions
  assert.equal(no('a{1,500}'), 'unsafe_regex')
  assert.equal(no('(x)\\1'), 'unsafe_regex') // backreference
  assert.equal(no('foo(?=bar)'), 'unsupported_regex') // lookahead
  assert.equal(no('(?<name>x)'), 'unsupported_regex')
  assert.equal(no('\\p{L}'), 'unsupported_regex')
  assert.equal(no('a('), 'invalid'); assert.equal(no('*a'), 'invalid'); assert.equal(no(''), 'invalid'); assert.equal(no('x'.repeat(200)), 'unsupported_regex')
  // Every regex the converter accepts from the fixture runs in linear time on a hostile 512-character user agent.
  const regexes = normalizeCrawlerUserAgents(cuaFixture()).entries.filter((e) => e.pattern.startsWith('/')).map((e) => e.pattern)
  const re = compileText([...regexes, '/Spider[\\s\\S]*spider\\.com/', '/BlogTraffic\\/\\d\\.\\d+ Feed-Fetcher/'])!
  const hostile = 'Spider ' + 'spider spider.co '.repeat(30)
  const t0 = performance.now()
  for (let i = 0; i < 200; i++) re.test(hostile.slice(0, 512))
  assert.ok(performance.now() - t0 < 500, `took ${performance.now() - t0} ms`)
  // Product-token entries do not match URLs or words inside other tokens.
  const openai = compileText([tokenEntry('OpenAI')])!
  assert.ok(openai.test('OpenAI/1.0')); assert.ok(openai.test('Mozilla/5.0 (compatible; OpenAI)'))
  assert.ok(!openai.test('Mozilla/5.0 AppleWebKit/537.36; compatible; ChatGPT-User/1.0; +https://openai.com/bot'))
  assert.equal(tokenEntry('GPTBot'), 'GPTBot'); assert.equal(tokenEntry('Claude-User'), 'Claude-User')
})

test('merge: built-in entries win, tokens and samples the lists already match are duplicates, nothing is removed from the base', () => {
  const ai = normalizeAiRobots(aiFixture()), cua = normalizeCrawlerUserAgents(cuaFixture())
  const base = structuredClone(UA_LISTS) as Record<keyof typeof UA_LISTS, string[]>
  const { additions, skipped } = mergeSources(base, [ai, cua])
  const added = (list: keyof typeof UA_LISTS) => additions[list].map((e) => e.name ?? e.pattern)
  assert.ok(!added('ai-training').includes('GPTBot')) // built in
  assert.ok(!added('ai-training').includes('iaskspider/2.0')) // the built-in "iaskspider" matches it
  assert.ok(!added('ai-assistants').includes('Devin')) // "Devin/" is built in
  assert.ok(added('ai-training').includes('TavilyBot'))
  assert.ok(!added('tools').includes('python-requests')) // built in
  assert.ok(!added('tools').includes('okhttp')) // the built-in "okhttp/" matches every example
  assert.ok(added('tools').includes('^curl')) // "curl" alone is an example the built-in "curl/" misses
  assert.ok(added('scrapers').includes('Ahrefs(Bot|SiteAudit)'))
  assert.ok(skipped.some((s) => s.name === 'GPTBot' && s.reason === 'duplicate'))
  for (const list of Object.values(additions)) for (const e of list) assert.equal((e as any).samples, undefined)
  assert.deepEqual(base, UA_LISTS)
})

// ---------------------------------------------------------------- check, apply, reset over HTTP
const BROWSER = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15'
const from = (ip: string, ua = BROWSER) => ({ 'x-forwarded-for': ip, 'user-agent': ua })
const query = () => `/p/${h.pid}/v1/data/query/production?query=${encodeURIComponent('count(*)')}`
const L = '/v1/instance/firewall/lists'

test('sources: none by default (built-in lists exactly as before); choose; check is a dry run with a per-list diff; apply; up to date; reset', async () => {
  const s0 = await h.call('GET', `${L}/sources`)
  assert.equal(s0.status, 200, s0.text)
  assert.deepEqual(s0.json.selected, [])
  assert.deepEqual(s0.json.sources.map((s: any) => [s.id, s.licence, s.enabled]), [['ai-robots-txt', 'MIT', false], ['crawler-user-agents', 'MIT', false]])
  assert.match(s0.json.sources[0].url, /^https:\/\/raw\.githubusercontent\.com\//)
  assert.deepEqual((await h.call('GET', `${L}?entries=1`)).json.lists.lists, UA_LISTS)
  // Nothing selected: a check downloads nothing and is up to date.
  downloads = 0
  const none = await h.call('POST', `${L}/check`, { body: {} })
  assert.equal(none.status, 200, none.text); assert.equal(none.json.upToDate, true); assert.equal(downloads, 0)

  assert.equal((await h.call('PUT', `${L}/sources`, { body: { sources: ['nope'] } })).json.error.code, 'invalid_firewall_list_sources')
  assert.equal((await h.call('PUT', `${L}/sources`, { body: { sources: 'ai-robots-txt' } })).json.error.code, 'invalid_firewall_list_sources')
  assert.equal((await h.call('PUT', `${L}/sources`, { body: { sources: [], extra: 1 } })).json.error.code, 'invalid_firewall_list_sources')
  const set = await h.call('PUT', `${L}/sources`, { body: { sources: ['crawler-user-agents', 'ai-robots-txt'] } })
  assert.equal(set.status, 200, set.text); assert.deepEqual(set.json.selected, ['ai-robots-txt', 'crawler-user-agents'])

  // The project blocks AI crawlers; TavilyBot (ai.robots.txt only) passes until the sources are applied.
  assert.equal((await h.call('PATCH', `/v1/projects/${h.pid}/firewall`, { headers: from('198.51.100.1'), body: { mode: 'enforce', presets: ['ai-training'] } })).status, 200)
  assert.equal((await h.call('GET', query(), { anonymous: true, headers: from('203.0.113.50', 'TavilyBot/1.0') })).status, 200)

  const check = await h.call('POST', `${L}/check`, { body: {} })
  assert.equal(check.status, 200, check.text)
  const c = check.json
  assert.equal(c.upToDate, false); assert.match(c.id, /^[0-9a-f]{16}$/)
  assert.deepEqual(c.sources.map((s: any) => [s.id, s.status]), [['ai-robots-txt', 'ok'], ['crawler-user-agents', 'ok']])
  assert.match(c.sources[0].version.etag, /^"/); assert.equal(c.sources[0].version.sha256.length, 64); assert.ok(c.sources[0].version.fetchedAt)
  assert.equal(c.sources[0].total, 48); assert.ok(c.sources[0].skipped.policy_token === 1 && c.sources[0].skipped.protected_agent === 3)
  const tavily = c.diff['ai-training'].added.find((e: any) => e.pattern === 'TavilyBot')
  assert.deepEqual(tavily, { pattern: 'TavilyBot', source: 'ai-robots-txt', category: 'ai-data-provider' })
  assert.ok(c.diff.scrapers.added.some((e: any) => e.pattern === 'SemrushBot' && e.source === 'crawler-user-agents' && e.category === 'seo'))
  assert.ok(c.diff.tools.added.some((e: any) => e.pattern === 'wget'))
  for (const d of Object.values(c.diff) as any[]) assert.deepEqual(d.removed, []) // built-ins are kept
  assert.equal(c.counts['ai-training'].added, c.diff['ai-training'].added.length)
  assert.ok(c.skipped.some((s: any) => s.name === 'Applebot' && s.reason === 'protected_agent'))
  assert.ok(c.skipReasons.protected_agent)
  // A dry run: nothing changed.
  assert.deepEqual((await h.call('GET', `${L}?entries=1`)).json.lists.lists, UA_LISTS)
  assert.equal((await h.call('GET', query(), { anonymous: true, headers: from('203.0.113.50', 'TavilyBot/1.0') })).status, 200)
  assert.equal((await h.call('GET', `${L}/sources`)).json.pending.checkId, c.id)

  const bad = await h.call('POST', `${L}/apply`, { body: { checkId: 'ffffffffffffffff' } })
  assert.equal(bad.status, 409); assert.equal(bad.json.error.code, 'firewall_lists_check_expired'); assert.ok(bad.json.error.hint)
  assert.equal((await h.call('POST', `${L}/apply`, { body: { checkId: 'x' } })).json.error.code, 'invalid_firewall_list_sources')
  const ap = await h.call('POST', `${L}/apply`, { body: { checkId: c.id } })
  assert.equal(ap.status, 200, ap.text)
  assert.equal(ap.json.changed, true); assert.equal(ap.json.lists.added['ai-training'], c.counts['ai-training'].added)
  assert.equal(ap.json.lists.source, 'builtin'); assert.equal(ap.json.lists.sources.selected.length, 2); assert.ok(ap.json.lists.sources.appliedAt)
  // Enforcement follows; ordinary browsers and Googlebot still pass.
  assert.equal((await h.call('GET', query(), { anonymous: true, headers: from('203.0.113.51', 'TavilyBot/1.0') })).status, 403)
  assert.equal((await h.call('GET', query(), { anonymous: true, headers: from('203.0.113.52', 'Mozilla/5.0 (compatible; SemrushBot/7~bl)') })).status, 403)
  assert.equal((await h.call('GET', query(), { anonymous: true, headers: from('203.0.113.53') })).status, 200)
  assert.equal((await h.call('GET', query(), { anonymous: true, headers: from('203.0.113.54', 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)') })).status, 200)
  // Entries keep their source and category; the website snapshot carries them.
  const entries = (await h.call('GET', `${L}?entries=1`)).json.lists
  assert.ok(entries.lists['ai-training'].includes('GPTBot') && entries.lists['ai-training'].includes('TavilyBot'))
  assert.deepEqual(entries.sourceEntries['ai-training'].find((e: any) => e.pattern === 'TavilyBot'), { list: 'ai-training', pattern: 'TavilyBot', source: 'ai-robots-txt', category: 'ai-data-provider' })
  const snap = await h.call('GET', `/v1/projects/${h.pid}/firewall/snapshot`, { token: await h.token(['content:read']) })
  assert.ok(snap.json.rules.find((r: any) => r.id === 'ai-training/ai-training').match.userAgent.includes('TavilyBot'))
  // The same check cannot be applied twice.
  assert.equal((await h.call('POST', `${L}/apply`, { body: { checkId: c.id } })).json.error.code, 'firewall_lists_check_expired')

  // No change upstream: up to date (and apply of that check is a no-op).
  const again = await h.call('POST', `${L}/check`, { body: {} })
  assert.equal(again.json.upToDate, true, JSON.stringify(again.json.counts)); assert.deepEqual(again.json.diff, {})
  assert.equal(again.json.sources[0].version.sha256, c.sources[0].version.sha256)
  const noop = await h.call('POST', `${L}/apply`, { body: { checkId: again.json.id } })
  assert.equal(noop.status, 200); assert.equal(noop.json.changed, false); assert.equal(noop.json.upToDate, true)

  // Upstream adds a bot and drops one; a source that fails keeps what it contributed.
  bodies['ai-robots-txt'] = { ...Object.fromEntries(Object.entries(aiFixture()).filter(([k]) => k !== 'TavilyBot')), NewAIBot: { function: 'AI Search Crawlers' } }
  bodies['crawler-user-agents'] = new Error('connect ETIMEDOUT')
  const changed = await h.call('POST', `${L}/check`, { body: {} })
  // TES-331: a search crawler goes to ai-search, a data provider sits in ai-training.
  assert.deepEqual(changed.json.diff['ai-search'], { added: [{ pattern: 'NewAIBot', source: 'ai-robots-txt', category: 'ai-search' }], removed: [] })
  assert.deepEqual(changed.json.diff['ai-training'], { added: [], removed: [{ pattern: 'TavilyBot', source: 'ai-robots-txt', category: 'ai-data-provider' }] })
  const failed = changed.json.sources.find((s: any) => s.id === 'crawler-user-agents')
  assert.equal(failed.status, 'error'); assert.match(failed.error.message, /ETIMEDOUT/); assert.ok(failed.kept > 0)
  assert.equal(changed.json.diff.scrapers, undefined)
  // The lists changed since this check (another admin applied something): applying it is refused.
  const stale = changed.json.id
  const doc = { format: 'separe-firewall-lists/1', version: '2099.1.1', lists: { tools: [...UA_LISTS.tools, 'StaleTool/'] } }
  assert.equal((await h.call('POST', L, { body: { document: doc } })).status, 200)
  const st = await h.call('POST', `${L}/apply`, { body: { checkId: stale } })
  assert.equal(st.status, 409); assert.match(st.json.error.message, /changed since/)
  // A lists document keeps the source entries on top.
  assert.ok((await h.call('GET', `${L}?entries=1`)).json.lists.lists['ai-training'].includes('TavilyBot'))
  // Apply without a check id: check and apply in one go.
  const direct = await h.call('POST', `${L}/apply`, { body: {} })
  assert.equal(direct.status, 200, direct.text); assert.equal(direct.json.changed, true)
  assert.ok((await h.call('GET', `${L}?entries=1`)).json.lists.lists['ai-search'].includes('NewAIBot'))
  delete bodies['ai-robots-txt']; delete bodies['crawler-user-agents']

  // Turning a source off shows its entries as removed at the next check.
  await h.call('PUT', `${L}/sources`, { body: { sources: ['ai-robots-txt'] } })
  const off = await h.call('POST', `${L}/check`, { body: {} })
  assert.ok(off.json.diff.scrapers.removed.every((e: any) => e.source === 'crawler-user-agents'))
  assert.equal(off.json.diff.scrapers.added.length, 0)

  // Reset: back to the built-in lists only (the selection stays).
  const reset = await h.call('POST', L, { body: { reset: true } })
  assert.equal(reset.status, 200); assert.equal(reset.json.changed, true)
  assert.deepEqual((await h.call('GET', `${L}?entries=1`)).json.lists.lists, UA_LISTS)
  const after = await h.call('GET', `${L}/sources`)
  assert.deepEqual(after.json.selected, ['ai-robots-txt']); assert.equal(after.json.applied, null); assert.equal(after.json.pending, null)
  assert.equal((await h.call('GET', query(), { anonymous: true, headers: from('203.0.113.55', 'TavilyBot/1.0') })).status, 200)
  assert.equal((await h.call('POST', L, { body: { reset: true } })).json.changed, false)
  await h.call('PATCH', `/v1/projects/${h.pid}/firewall`, { headers: from('198.51.100.1'), body: { mode: 'off', presets: [] } })
})

test('activity log: every check, apply, reset and source change with who, sources, versions, counts and errors', async () => {
  const r = await h.call('GET', `${L}/history?limit=100`)
  assert.equal(r.status, 200, r.text)
  const e = r.json.entries as any[]
  const actions = e.map((x) => x.action)
  for (const a of ['firewall.lists.sources', 'firewall.lists.check', 'firewall.lists.apply', 'firewall.lists.reset', 'firewall.lists.update']) assert.ok(actions.includes(a), a)
  assert.ok(e[0].at >= e[e.length - 1].at) // newest first
  const sources = e.find((x) => x.action === 'firewall.lists.sources' && x.details.sources.length === 2)
  assert.deepEqual(sources.details, { sources: ['ai-robots-txt', 'crawler-user-agents'], previous: [] })
  assert.equal(sources.actor.label, 'owner@sec.test')
  const check = e.find((x) => x.action === 'firewall.lists.check' && x.details.errors)
  assert.equal(check.details.errors[0].source, 'crawler-user-agents'); assert.match(check.details.errors[0].message, /ETIMEDOUT/)
  assert.ok(check.details.versions['ai-robots-txt'].sha256); assert.ok(check.details.skipped['ai-robots-txt'].policy_token)
  const apply = e.find((x) => x.action === 'firewall.lists.apply' && x.details.changed)
  assert.ok((Object.values(apply.details.counts) as any[]).reduce((n, c) => n + c.added, 0) > 0); assert.deepEqual(apply.details.sources, ['ai-robots-txt', 'crawler-user-agents'])
  const reset = e.find((x) => x.action === 'firewall.lists.reset')
  assert.ok(reset.details.counts['ai-training'].removed > 0)
  // The instance audit log has the same entries.
  const audit = await h.call('GET', '/v1/instance/activity?project=(none)&action=firewall.lists.*')
  assert.ok(audit.json.events.length >= e.length)
})

// ---------------------------------------------------------------- permissions
test('denied: anonymous, project and organization admins, project and organization tokens', async () => {
  const projectAdmin = await h.member('sources-admin@sec.test', 'admin')
  const org = h.app.admin.project(h.pid)!.organizationId
  const { hashPassword } = await import('../src/auth/password.ts')
  h.app.admin.createUser({ email: 'org-admin@sec.test', name: 'org', passwordHash: await hashPassword('member-password-1'), status: 'active' })
  assert.ok((await h.call('POST', `/v1/organizations/${org}/members`, { body: { currentPassword: 'owner-password-1', email: 'org-admin@sec.test', role: 'administrator' } })).status < 300)
  const orgAdmin = await h.login('org-admin@sec.test', 'member-password-1')
  const orgToken = (await h.call('POST', `/v1/organizations/${org}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'org robot', role: 'administrator' } })).json.secret as string
  assert.ok(orgToken)
  const projectToken = await h.token(['admin'])
  const routes: [string, string, unknown?][] = [['GET', `${L}/sources`], ['PUT', `${L}/sources`, { sources: ['ai-robots-txt'] }], ['POST', `${L}/check`, {}], ['POST', `${L}/apply`, {}], ['GET', `${L}/history`]]
  downloads = 0
  for (const [method, path, body] of routes) {
    assert.equal((await h.call(method, path, { anonymous: true, body })).status, 401, `${method} ${path} anonymous`)
    for (const who of [projectAdmin, orgAdmin]) assert.equal((await h.call(method, path, { cookie: who.cookie, csrf: who.csrf, body })).status, 403, `${method} ${path} admin`)
    for (const token of [projectToken, orgToken]) assert.ok([401, 403].includes((await h.call(method, path, { token, body })).status), `${method} ${path} token`)
  }
  assert.equal(downloads, 0)
  assert.deepEqual((await h.call('GET', `${L}/sources`)).json.selected, ['ai-robots-txt']) // unchanged
})

test('MCP (TES-677): get_firewall reads the sources and history; update_firewall_lists chooses, checks (dryRun → checkId) and applies; instance admins only', async () => {
  const pat = (await h.call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'lists agent' } })).json.secret as string
  const rpc = async (token: string, method: string, params?: unknown) => (await h.call('POST', '/mcp?toolsets=all', { token, headers: from('192.0.2.211', 'claude-code/2.0'), body: { jsonrpc: '2.0', id: 1, method, params } })).json
  const call = async (token: string, name: string, args: Record<string, unknown> = {}) => {
    const r = await rpc(token, 'tools/call', { name, arguments: args })
    if (r.error) return { error: { code: `jsonrpc_${r.error.code}` }, data: null as any }
    const parsed = JSON.parse(r.result.content[0].text)
    return r.result.isError ? { error: parsed.error ?? parsed, data: null as any } : { error: null, data: parsed }
  }
  const tools = (await rpc(pat, 'tools/list')).result.tools as any[]
  const names = tools.map((t) => t.name)
  for (const gone of ['get_firewall_list_sources', 'set_firewall_list_sources', 'check_firewall_lists', 'apply_firewall_lists']) assert.ok(!names.includes(gone), gone)
  const lists = tools.find((t) => t.name === 'update_firewall_lists')
  assert.equal(lists.title, 'Update the curated firewall lists')
  assert.deepEqual([lists.annotations.readOnlyHint, lists.annotations.destructiveHint, lists.annotations.openWorldHint], [false, true, true])
  assert.match(lists.description, /dryRun: true makes network requests/)
  for (const k of ['sources', 'checkId', 'document', 'reset', 'force', 'dryRun', 'full', 'confirm']) assert.ok(lists.inputSchema.properties[k], k)
  for (const k of ['listSources', 'listHistory', 'historyLimit']) assert.ok(tools.find((t) => t.name === 'get_firewall').inputSchema.properties[k], k)

  // Choosing sources is a write: confirm, never with dryRun.
  assert.equal((await call(pat, 'update_firewall_lists', { sources: ['ai-robots-txt', 'crawler-user-agents'] })).error.code, 'confirmation_required')
  assert.equal((await call(pat, 'update_firewall_lists', { sources: ['ai-robots-txt'], dryRun: true })).error.code, 'bad_request')
  const chosen = await call(pat, 'update_firewall_lists', { sources: ['ai-robots-txt', 'crawler-user-agents'], confirm: true })
  assert.equal(chosen.error, null, JSON.stringify(chosen.error))
  assert.equal(chosen.data.sources.selected.length, 2)
  assert.match(chosen.data.note, /dryRun/)
  const got = await call(pat, 'get_firewall', { scope: 'instance', listSources: true, listHistory: true, historyLimit: 5 })
  assert.equal(got.error, null, JSON.stringify(got.error))
  assert.equal(got.data.listSources.sources.length, 2)
  assert.ok(got.data.listHistory.some((x: any) => x.action === 'firewall.lists.sources' && x.actor.kind === 'agent'))
  assert.ok(got.data.listHistory.length <= 5)
  // The check is the dry run: no confirm, a checkId, the diff cut to 50 entries per list; nothing applied.
  const before = fw.listsInfo()
  const check = await call(pat, 'update_firewall_lists', { dryRun: true })
  assert.equal(check.error, null, JSON.stringify(check.error))
  assert.equal(check.data.upToDate, false)
  assert.match(check.data.checkId, /^[0-9a-f]{16}$/)
  assert.ok(check.data.diff.scrapers.added.length <= 50); assert.ok(check.data.counts.scrapers.added > 0)
  assert.deepEqual(fw.listsInfo(), before, 'a check applies nothing')
  assert.equal((await call(pat, 'update_firewall_lists', { checkId: check.data.checkId, dryRun: true })).error.code, 'bad_request')
  assert.equal((await call(pat, 'update_firewall_lists', { checkId: check.data.checkId, reset: true, confirm: true })).error.code, 'bad_request')
  assert.equal((await call(pat, 'update_firewall_lists', { checkId: check.data.checkId })).error.code, 'confirmation_required')
  const ap = await call(pat, 'update_firewall_lists', { checkId: check.data.checkId, confirm: true })
  assert.equal(ap.error, null, JSON.stringify(ap.error)); assert.equal(ap.data.changed, true)
  assert.equal((await call(pat, 'update_firewall_lists', { dryRun: true })).data.upToDate, true)
  // confirm alone checks and applies in one go; reset goes back to the built-in lists.
  assert.equal((await call(pat, 'update_firewall_lists', { confirm: true })).data.upToDate, true)
  const resetDry = await call(pat, 'update_firewall_lists', { reset: true, dryRun: true })
  assert.deepEqual([resetDry.data.dryRun, resetDry.data.changed], [true, true])
  assert.equal((await call(pat, 'update_firewall_lists', { reset: true, confirm: true })).data.changed, true)

  // Denied: project tokens (even admin) and the personal tokens of people who are not instance admins.
  const projectAdmin = await h.token(['admin'])
  assert.ok(!(await rpc(projectAdmin, 'tools/list')).result.tools.some((x: any) => x.name === 'update_firewall_lists'))
  assert.equal((await call(projectAdmin, 'update_firewall_lists', { dryRun: true })).error.code, 'jsonrpc_-32602')
  assert.equal((await call(projectAdmin, 'get_firewall', { scope: 'instance', listSources: true })).error.code, 'forbidden')
  const member = await h.member('sources-mcp@sec.test', 'admin')
  const memberPat = (await h.call('POST', '/v1/auth/agent-tokens', { cookie: member.cookie, csrf: member.csrf, body: { currentPassword: 'member-password-1', label: 'member agent' } })).json.secret as string
  assert.ok(!(await rpc(memberPat, 'tools/list')).result.tools.some((x: any) => x.name === 'update_firewall_lists'))
  assert.equal((await call(memberPat, 'get_firewall', { scope: 'instance', listHistory: true })).error.code, 'forbidden')
  fw.resetLists()
})

// ---------------------------------------------------------------- the CLI
test('separe firewall and firewall update-lists --sources [--dry-run]', async () => {
  const prev = process.env.SEPARE_DATA_DIR
  process.env.SEPARE_DATA_DIR = h.dir
  const log = console.log, err = console.error
  const out: string[] = []
  console.log = (...a: unknown[]) => { out.push(a.join(' ')) }
  console.error = (...a: unknown[]) => { out.push(a.join(' ')) }
  try {
    assert.equal(await firewallCli(['update-lists', '--sources', 'nope']), 1)
    assert.equal(await firewallCli(['update-lists', '--sources', 'ai-robots-txt', '--dry-run']), 0)
    assert.match(out.join('\n'), /Dry run: the sources would be ai-robots-txt/)
    assert.equal(await firewallCli(['update-lists', '--sources', 'none']), 0)
    assert.match(out.join('\n'), /Sources: none/)
    assert.equal(await firewallCli([]), 0)
    assert.match(out.join('\n'), /off\s+ai-robots-txt\s+MIT/)
    // Nothing selected and no lists URL: no download, nothing to update.
    assert.equal(await firewallCli(['update-lists', '--dry-run']), 0)
    assert.match(out.join('\n'), /nothing to update/)
    assert.equal(await firewallCli(['update-lists', '--sources', 'ai-robots-txt', '--reset']), 1)
  } finally { console.log = log; console.error = err; if (prev === undefined) delete process.env.SEPARE_DATA_DIR; else process.env.SEPARE_DATA_DIR = prev }
  assert.deepEqual(fw.listSources().selected, [])
  assert.ok(fw.listsHistory(5).some((e) => e.action === 'firewall.lists.sources' && e.actor.label === 'cli'))
})

// ---------------------------------------------------------------- the outbound guard
test('the source fetcher: HTTPS only, no private addresses, the size limit, JSON only', async () => {
  const fetchSource = httpsSourceFetcher('http://cms.test')
  await assert.rejects(fetchSource('http://example.com/robots.json', { maxBytes: 1000 }), (e: any) => e.code === 'firewall_lists_fetch_failed' && /https/.test(e.message))
  await assert.rejects(fetchSource('https://127.0.0.1/robots.json', { maxBytes: 1000 }), (e: any) => e.code === 'firewall_lists_fetch_failed' && /127\.0\.0\.1/.test(e.message))
  await assert.rejects(fetchSource('https://[::ffff:169.254.169.254]/x.json', { maxBytes: 1000 }), (e: any) => e.code === 'firewall_lists_fetch_failed')
  await assert.rejects(fetchSource('https://10.0.0.1/x.json', { maxBytes: 1000 }), (e: any) => e.code === 'firewall_lists_fetch_failed')
  for (const s of Object.values(LIST_SOURCES)) { assert.match(s.url, /^https:\/\//); assert.ok(s.maxBytes <= 2 * 1024 * 1024) }
  // A local server (private network allowed explicitly): the size limit and the ETag.
  const server = createServer((req, res) => {
    if (req.url === '/big.json') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('['.padEnd(5000, ' ') + ']'); return }
    res.writeHead(200, { 'content-type': 'application/json', etag: '"abc"' }); res.end('{"GPTBot":{}}')
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const port = (server.address() as { port: number }).port
  const prev = process.env.SEPARE_ALLOW_PRIVATE_NETWORK
  process.env.SEPARE_ALLOW_PRIVATE_NETWORK = '1'
  try {
    const local = httpsSourceFetcher('http://cms.test')
    await assert.rejects(local(`http://127.0.0.1:${port}/big.json`, { maxBytes: 1000 }), (e: any) => e.code === 'firewall_lists_fetch_failed' && /too large|limit/i.test(e.message))
    const ok = await local(`http://127.0.0.1:${port}/small.json`, { maxBytes: 1000 })
    assert.equal(ok.etag, '"abc"'); assert.equal(ok.body, '{"GPTBot":{}}'); assert.equal(ok.sha256.length, 64)
  } finally { server.close(); if (prev === undefined) delete process.env.SEPARE_ALLOW_PRIVATE_NETWORK; else process.env.SEPARE_ALLOW_PRIVATE_NETWORK = prev }
  // A source that returns something else than JSON fails the check for that source only.
  bodies['ai-robots-txt'] = '<html>rate limited</html>'
  fw.setListSources(['ai-robots-txt'])
  const c = await fw.checkLists()
  assert.equal(c.sources[0].status, 'error'); assert.match(c.sources[0].error!.message, /did not return JSON/)
  delete bodies['ai-robots-txt']
})
