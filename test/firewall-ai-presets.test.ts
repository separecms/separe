// TES-331: the AI presets ai-training and ai-search, the shared AI bot catalogue (sdk/ai-bots.js) and the categories
// of the built-in lists. The removed name `ai-crawlers` is refused like any unknown preset or list.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { compileFirewall, evaluateFirewall, UA_LISTS, PRESETS, LISTS_VERSION, CATEGORY_LIST, entryCategory, validateRule } from '../sdk/firewall.js'
import { AI_BOTS, AI_BOTS_VERSION, AI_CATEGORIES, AI_GROUPS, classifyAiBot, tokensOf, userAgentsOf, listOf } from '../sdk/ai-bots.js'
import './all-modules.ts' // optional modules are off by default; this file runs with every module on
process.env.SEPARE_TRUSTED_PROXIES = 'loopback'

const h = await securityHarness()
test.after(() => h.cleanup())
const BROWSER = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15'
const ua = (token: string) => `Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ${token}/1.0; +https://example.com/bot)`
const req = (userAgent: string, principal: 'anonymous' | 'token' = 'anonymous') => ({ ip: '203.0.113.1', ua: userAgent, path: '/', method: 'GET', principal, header: () => undefined })
const decide = (presets: string[], userAgent: string) => evaluateFirewall(compileFirewall({ mode: 'enforce', presets, rules: [] }, { layer: 'site', scope: 'project' }), req(userAgent))

// ---------------------------------------------------------------- presets
test('presets: ai-training blocks training crawlers, data providers, undocumented AI crawlers and scrapers; ai-search blocks search crawlers; neither blocks assistants', () => {
  assert.equal((PRESETS as Record<string, unknown>)['ai-crawlers'], undefined) // the old name is gone
  for (const id of ['ai-training', 'ai-search'] as const) {
    assert.deepEqual(PRESETS[id].scopes, ['instance', 'project'])
    assert.ok(PRESETS[id].rules.every((r) => r.layer === 'both' && r.action === 'block' && r.match.principal?.join() === 'anonymous'))
    assert.ok(PRESETS[id].tradeoff && PRESETS[id].tradeoff!.length < 140, 'one line')
  }
  assert.match(PRESETS['ai-search'].tradeoff!, /removes your site from ChatGPT.*Perplexity/)
  for (const t of ['GPTBot', 'ClaudeBot', 'CCBot', 'Bytespider', 'meta-externalagent', 'Diffbot', 'Amazonbot', 'cohere-ai', 'Claude-Web', 'Scrapy/2.11', 'HeadlessChrome/120']) {
    assert.equal(decide(['ai-training'], ua(t))?.action, 'block', `ai-training blocks ${t}`)
    assert.equal(decide(['ai-search'], ua(t))?.action, undefined, `ai-search lets ${t} through`)
  }
  for (const t of ['OAI-SearchBot', 'Claude-SearchBot', 'PerplexityBot', 'meta-webindexer', 'Amzn-SearchBot', 'MistralAI-Index', 'DuckAssistBot', 'YouBot']) {
    assert.equal(decide(['ai-search'], ua(t))?.ruleId, 'ai-search/ai-search', `ai-search blocks ${t}`)
    assert.equal(decide(['ai-training'], ua(t))?.action, undefined, `ai-training lets ${t} through`)
  }
  for (const t of ['ChatGPT-User', 'Claude-User', 'Perplexity-User', 'Google-Agent', 'Claude-Agent']) assert.equal(decide(['ai-training', 'ai-search'], ua(t))?.action, undefined, t)
  assert.equal(decide(['ai-training', 'ai-search'], BROWSER), null)
  assert.equal(decide(['ai-training', 'ai-search'], 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)'), null)
  assert.equal(decide(['ai-training'], ua('GPTBot'))?.ruleId, 'ai-training/ai-training')
  assert.equal(decide(['ai-training'], 'Scrapy/2.11 (+https://scrapy.org)')?.ruleId, 'ai-training/scrapers')
  // Tokens (your own website server) are never "anonymous".
  assert.equal(evaluateFirewall(compileFirewall({ mode: 'enforce', presets: ['ai-training'], rules: [] }), req(ua('GPTBot'), 'token'))?.action, undefined)
  // The removed name is refused in custom rules like any unknown list, with the current lists in the message.
  assert.match(validateRule({ id: 'x', action: 'block', match: { userAgentList: ['ai-crawlers'] } })[0].message, /is not a list \(ai-training, ai-search, ai-assistants, scrapers, tools\)/)
})

test('presets: ai-crawlers is refused (400 invalid_firewall_settings) with the current presets in the message and an example in the hint', async () => {
  const r = await h.call('PATCH', '/v1/instance/firewall', { body: { presets: ['ai-crawlers'] } })
  assert.equal(r.status, 400, r.text)
  assert.equal(r.json.error.code, 'invalid_firewall_settings')
  assert.equal(r.json.error.details.errors[0].path, 'presets[0]')
  assert.match(r.json.error.details.errors[0].message, /is not a preset \(ai-training, ai-search,/)
  assert.match(r.json.error.hint, /"presets": \["ai-training"\]/)
})

// ---------------------------------------------------------------- catalogue and categories
test('catalogue: one entry per token, known categories, vendors and sources; the lists derive from it; the big vendors are split as documented', () => {
  assert.equal(AI_BOTS_VERSION, LISTS_VERSION)
  const tokens = AI_BOTS.map((b) => b.token.toLowerCase())
  assert.equal(new Set(tokens).size, tokens.length, 'each token once')
  for (const b of AI_BOTS) {
    assert.ok(AI_CATEGORIES[b.category], `${b.token}: ${b.category}`)
    assert.notEqual(b.category, 'ai-unclassified', `${b.token}: the catalogue classifies everything`)
    assert.ok(b.vendor, b.token)
    if (b.docs) assert.match(b.docs, /^https:\/\//)
  }
  const cat = (t: string) => AI_BOTS.find((b) => b.token === t)?.category
  const expected: Record<string, string> = {
    GPTBot: 'ai-training', 'OAI-SearchBot': 'ai-search', 'ChatGPT-User': 'ai-assistant',
    ClaudeBot: 'ai-training', 'Claude-SearchBot': 'ai-search', 'Claude-User': 'ai-assistant', 'Claude-Agent': 'ai-agent',
    'Google-Extended': 'ai-training', 'Google-CloudVertexBot': 'ai-search', 'Google-GeminiNotebook': 'ai-assistant', 'Google-Agent': 'ai-agent',
    PerplexityBot: 'ai-search', 'Perplexity-User': 'ai-assistant', 'Applebot-Extended': 'ai-training',
    'meta-externalagent': 'ai-training', 'meta-webindexer': 'ai-search', 'meta-externalfetcher': 'ai-assistant',
    Amazonbot: 'ai-training', 'Amzn-SearchBot': 'ai-search', 'Amzn-User': 'ai-assistant',
    'MistralAI-Training': 'ai-training', 'MistralAI-Index': 'ai-search', 'MistralAI-User': 'ai-assistant',
    CCBot: 'ai-data-provider', Bytespider: 'ai-training', DuckAssistBot: 'ai-search', YouBot: 'ai-search',
  }
  for (const [t, c] of Object.entries(expected)) assert.equal(cat(t), c, t)
  // Robots-only tokens never reach a user-agent list.
  assert.ok(AI_BOTS.find((b) => b.token === 'Google-Extended')?.robotsOnly && AI_BOTS.find((b) => b.token === 'Applebot-Extended')?.robotsOnly)
  for (const l of Object.values(UA_LISTS)) assert.ok(!l.includes('Google-Extended') && !l.includes('Applebot-Extended'))
  // The AI lists are exactly the catalogue's user agents, each in the list of its category.
  assert.deepEqual([...UA_LISTS['ai-training']].sort(), userAgentsOf('ai-training').sort())
  assert.deepEqual([...UA_LISTS['ai-search']].sort(), userAgentsOf('ai-search').sort())
  assert.deepEqual([...UA_LISTS['ai-assistants']].sort(), userAgentsOf('ai-assistants').sort())
  assert.deepEqual(AI_GROUPS.map((g) => tokensOf(g).length > 0), [true, true, true])
  assert.equal(classifyAiBot(ua('Claude-SearchBot'))?.token, 'Claude-SearchBot') // not taken for a shorter token
  assert.equal(classifyAiBot('Mozilla/5.0 (compatible; Googlebot/2.1)'), null)
})

test('categories: every built-in entry has one, in the list its category feeds; sources use the same table', () => {
  for (const [list, entries] of Object.entries(UA_LISTS) as [keyof typeof UA_LISTS, string[]][]) {
    for (const p of entries) {
      const c = entryCategory(list, p)
      assert.ok(c in CATEGORY_LIST, `${list}/${p}: ${c}`)
      assert.equal(CATEGORY_LIST[c], list, `${list}/${p} is ${c}, which feeds ${CATEGORY_LIST[c]}`)
      assert.notEqual(c, 'ai-unclassified', `${list}/${p} has no catalogue entry`)
    }
  }
  assert.equal(entryCategory('ai-training', 'GPTBot'), 'ai-training')
  assert.equal(entryCategory('ai-training', 'omgili/'), 'ai-data-provider')
  assert.equal(entryCategory('ai-training', 'Novellum'), 'ai-undocumented')
  assert.equal(entryCategory('ai-search', 'PerplexityBot'), 'ai-search')
  assert.equal(entryCategory('ai-assistants', 'Devin/'), 'ai-coding-agent')
  assert.equal(entryCategory('scrapers', 'MJ12bot'), 'seo')
  assert.equal(entryCategory('scrapers', 'HeadlessChrome'), 'browser-automation')
  assert.equal(entryCategory('tools', 'curl/'), 'http-library')
  assert.equal(entryCategory('ai-training', 'SomeNewBot'), 'ai-unclassified') // a lists-document entry the catalogue does not know
  for (const [c, info] of Object.entries(AI_CATEGORIES)) { assert.equal(CATEGORY_LIST[c as keyof typeof CATEGORY_LIST], info.list); assert.equal(listOf(c), info.list) }
})

test('lists API: ?entries=1 returns the category of every active entry; built-in entries in a diff carry theirs', async () => {
  const r = await h.call('GET', '/v1/instance/firewall/lists?entries=1')
  assert.equal(r.status, 200, r.text)
  const c = r.json.lists.categories
  assert.equal(c['ai-training'].GPTBot, 'ai-training'); assert.equal(c['ai-training'].CCBot, 'ai-data-provider')
  assert.equal(c['ai-search']['OAI-SearchBot'], 'ai-search'); assert.equal(c.scrapers.DotBot, 'seo'); assert.equal(c.tools['curl/'], 'http-library')
  assert.deepEqual(Object.keys(r.json.lists.names), ['ai-training', 'ai-search', 'ai-assistants', 'scrapers', 'tools'])
  assert.equal((await h.call('GET', '/v1/instance/firewall/lists?entries=1', { anonymous: true })).status, 401)
})
