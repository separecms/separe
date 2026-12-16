// 0.17 (WS-G): the built-in GEO / AI SEO plugin (plugins/geo): the site llms.txt and llms-full.txt, Markdown pages,
// robots rules for AI crawlers, answer-engine JSON-LD, citation readiness, crawler hits, MCP tools and the privacy rule
// (private types never reach llms.txt or Markdown). Also the built-in plugin registry (src/plugins/builtin.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { BUILTIN_PLUGINS, builtinEntries, expandBuiltin } from '../src/plugins/builtin.ts'
import { validateOptions } from '../src/plugins/options.ts'
import { validateRule } from '../sdk/firewall.js'
import { sendsOut } from '../src/ai/runtime/taint.ts'
import { decideCall } from '../src/ai/autonomy.ts'

const ROOT = resolve(import.meta.dirname, '..')
// The plugin is plain JS (no .d.ts); import its modules untyped.
const geo = (await import('../plugins/geo/index.js' as string)) as any
const bots = (await import('../plugins/geo/lib/bots.js' as string)) as any
const llms = (await import('../plugins/geo/studio/lib/llms.js' as string)) as any
const md = (await import('../plugins/geo/server/markdown.js' as string)) as any
const jsonld = (await import('../plugins/geo/studio/lib/jsonld.js' as string)) as any
const readiness = (await import('../plugins/geo/studio/lib/readiness.js' as string)) as any
const next = (await import('../plugins/geo/next.js' as string)) as any

const dir = mkdtempSync(join(tmpdir(), 'separe-geo-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-geo'
await app.plugins.register(['builtin:geo', 'builtin:seo']) // TES-354: SEO provides the site identity (Article publisher)
const http = createHttpApp(app)

let cookie = ''
let csrf = ''
let pid = ''
/** 0.121 (DUP-9): plugin options in-process; over HTTP the settings pages are the one write path (test/plugin-settings.test.ts). */
const putOptions = (name: string, options: Record<string, unknown>): { status: number; json: any; text: string } => {
  let r: { status: number; json: any }
  try { r = { status: 200, json: { plugin: app.plugins.configure(pid, name, { options }) } } } catch (e: any) { r = { status: e.status ?? 500, json: e.toJSON?.() ?? { error: { message: String(e) } } } }
  return { ...r, text: JSON.stringify(r.json) }
}
let readToken = ''
let writeOnlyToken = ''

async function call(method: string, path: string, opts: { body?: unknown; token?: string; noAuth?: boolean; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...opts.headers }
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  else if (!opts.noAuth && cookie) { headers.cookie = cookie; headers['x-csrf-token'] = csrf }
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined })
  const set = res.headers.get('set-cookie')
  if (set?.startsWith('separe_session=')) cookie = set.split(';')[0]
  const text = await res.text()
  let json: any
  try { json = JSON.parse(text) } catch { json = text }
  return { status: res.status, json, text, headers: res.headers }
}
const act = (actions: unknown[]) => call('POST', `/p/${pid}/v1/data/actions/production`, { body: { actions } })
const rpc = (token: string, name: string, args: Record<string, unknown> = {}) =>
  call('POST', '/mcp', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
const block = (text: string, extra: Record<string, unknown> = {}) => ({ _type: 'block', _key: Math.random().toString(36).slice(2, 10), style: 'normal', markDefs: [], children: [{ _type: 'span', _key: 's', text, marks: [] }], ...extra })
const slug = (current: string) => ({ _type: 'slug', current })

test.after(async () => { await app.plugins.dispose(); rmSync(dir, { recursive: true, force: true }) })

// ------------------------------------------------------------------------------------------------ registry and manifest

test('built-in registry: geo loads without a config entry, can be turned off or replaced', async () => {
  assert.deepEqual(BUILTIN_PLUGINS.map((b) => b.name), ['seo', 'geo', 'og', 'menus'])
  assert.deepEqual(builtinEntries(new Set()), ['builtin:seo', 'builtin:geo', 'builtin:og', 'builtin:menus'])
  assert.deepEqual(builtinEntries(new Set(['geo'])), ['builtin:seo', 'builtin:og', 'builtin:menus']) // a config entry of that name wins
  assert.throws(() => expandBuiltin('builtin:nope'), /Unknown built-in plugin "nope"/)
  assert.deepEqual(app.plugins.loadErrors, [])
  const lp = app.plugins.plugins.get('geo')!
  assert.equal(lp.source, 'builtin:geo')
  assert.equal(lp.enabledByDefault, true)

  // loadFromEnv: a config entry { use: 'builtin:geo', options, enabled } sets instance options and the project default.
  const d2 = mkdtempSync(join(tmpdir(), 'separe-geo-env-'))
  const cfg = join(d2, 'separe.config.mjs')
  writeFileSync(cfg, `export default { plugins: [{ use: 'builtin:geo', options: { training: 'disallow' }, enabled: false }] }\n`)
  const prev = process.env.SEPARE_CONFIG
  process.env.SEPARE_CONFIG = cfg
  const other = new App(loadConfig({ dataDir: join(d2, 'data'), publicUrl: 'http://other.test' }))
  try {
    await other.plugins.loadFromEnv()
    assert.deepEqual(other.plugins.loadErrors, [])
    assert.deepEqual([...other.plugins.plugins.keys()], ['geo', 'seo', 'og', 'menus']) // geo once (from the config), then the other built-ins
    const g = other.plugins.plugins.get('geo')!
    assert.equal(g.source, 'builtin:geo')
    assert.equal(g.enabledByDefault, false)
    assert.equal(g.instanceOptions.training, 'disallow')
  } finally {
    if (prev === undefined) delete process.env.SEPARE_CONFIG; else process.env.SEPARE_CONFIG = prev
    await other.plugins.dispose()
    rmSync(d2, { recursive: true, force: true })
  }
})

test('manifest: marketplace listing matches the plugin and its package', () => {
  const m = geo.manifest
  const pkg = JSON.parse(readFileSync(join(ROOT, 'plugins/geo/package.json'), 'utf8'))
  for (const k of ['name', 'title', 'description', 'version', 'license', 'keywords', 'icon', 'compatibility', 'extensionPoints', 'options']) assert.ok(m[k] !== undefined, `manifest.${k}`)
  assert.equal(pkg.version, m.version)
  assert.equal(pkg.license, m.license)
  assert.deepEqual(pkg.keywords, m.keywords)
  assert.equal(pkg.separe.manifest, './manifest.json')
  // TES-532 (owner): the Studio calls it "AI visibility" everywhere (catalog, Settings card, tools); GEO stays the
  // technical term in descriptions and docs.
  assert.equal(m.title, 'AI visibility')
  assert.match(m.description, /AI visibility \(GEO\)/)
  const shown = [m.title, ...geo.default.mcpTools().map((t: any) => t.title)].join('\n')
  assert.doesNotMatch(shown, /\bGEO\b/, 'no Studio-facing title says GEO')
  const def = geo.default
  assert.equal(def.name, m.name)
  assert.equal(def.version, m.version)
  assert.deepEqual(def.schemaTypes.map((t: any) => t.name), m.provides.schemaTypes)
  assert.deepEqual(Object.keys(def.validators).map((v) => `geo.${v}`), m.provides.validators)
  assert.deepEqual(def.mcpTools().map((t: any) => t.name), m.provides.mcpTools)
  const routes: string[] = []
  def.routes({ get: (p: string) => routes.push(`GET /plugins/geo${p}`), post: (p: string) => routes.push(`POST /plugins/geo${p}`), put: (p: string) => routes.push(`PUT /plugins/geo${p}`) }, {})
  assert.deepEqual(routes, m.provides.routes)
})

test('options: defaults validate, bad values are refused with paths', () => {
  const fields = geo.manifest.options
  assert.deepEqual(validateOptions(fields, { training: 'allow', search: 'allow', llmsTxt: true }).errors, [])
  const bad = validateOptions(fields, { fullMaxKb: 1, training: 'sometimes', blocks: [{ _type: 'geoSection', limit: 5 }] }).errors.map((e) => e.path)
  assert.ok(bad.includes('fullMaxKb'), JSON.stringify(bad))
  assert.ok(bad.includes('training'), JSON.stringify(bad))
  assert.ok(bad.some((p) => p.startsWith('blocks[0]')), JSON.stringify(bad))
  const defaults = Object.fromEntries(fields.filter((f: any) => f.initialValue !== undefined).map((f: any) => [f.name, f.initialValue]))
  assert.equal(defaults.llmsTxt, true) // owner decision: llms.txt on
  assert.equal(defaults.search, 'allow') // search and citation crawlers allowed
  assert.equal(defaults.training, 'allow') // training follows the option, default allow
  assert.equal(defaults.llmsFull, false)
})

// ------------------------------------------------------------------------------------------------ pure libraries

test('llms.txt follows llmstxt.org: H1, summary, notes without headings, H2 file lists, Optional last', () => {
  const text = llms.buildLlmsTxt({
    title: 'Cactus Shop', summary: 'Hardy cacti, delivered.', notes: '# not a heading\nShipping only in the EU.',
    sections: [
      { title: 'Guides', items: [{ title: 'Repotting [101]', url: 'https://x.test/guides/repot.md', description: 'How and when.' }] },
      { title: 'Archive', optional: true, items: [{ title: 'Old news', url: 'https://x.test/news/old (1).md' }] },
      { title: 'Empty', items: [] },
    ],
  })
  assert.equal(text, [
    '# Cactus Shop', '', '> Hardy cacti, delivered.', '', '\\# not a heading\nShipping only in the EU.', '',
    '## Guides', '', '- [Repotting \\[101\\]](https://x.test/guides/repot.md): How and when.', '',
    '## Optional', '', '- [Old news](https://x.test/news/old%20%281%29.md)', '',
  ].join('\n'))
  assert.deepEqual(llms.lintLlmsTxt(text), [])
  assert.ok(llms.lintLlmsTxt('no heading').length)
  const full = llms.buildLlmsFull({ title: 'S', pages: ['# A\n\nx'.padEnd(600, 'x'), '# B\n\ny'.padEnd(600, 'y')] }, 1000)
  assert.equal(full.included, 1)
  assert.equal(full.omitted, 1)
  assert.match(full.text, /1 more page left out/)
})

test('Portable Text to Markdown (the SDK converter): headings, lists, marks, links; unsafe links dropped; block objects by their text', () => {
  const blocks = [
    block('Intro', { style: 'h2' }),
    { ...block('x'), children: [{ _type: 'span', text: 'Bold', marks: ['strong'] }, { _type: 'span', text: ' and ', marks: [] }, { _type: 'span', text: 'link', marks: ['l1'] }, { _type: 'span', text: ' bad', marks: ['l2'] }], markDefs: [{ _key: 'l1', _type: 'link', href: 'https://example.com/a' }, { _key: 'l2', _type: 'link', href: 'javascript:alert(1)' }] },
    block('One', { listItem: 'number', level: 1 }), block('Two', { listItem: 'number', level: 1 }), block('Nested', { listItem: 'bullet', level: 2 }),
    block('Quote', { style: 'blockquote' }),
    { _type: 'pullQuote', text: 'A note' }, { _type: 'chart', data: [1, 2] },
    block('*not emphasis* # 1. x'),
  ]
  assert.equal(md.portableTextToMarkdown(blocks), [
    '## Intro', '', '**Bold** and [link](https://example.com/a) bad', '', '1. One', '2. Two', '   - Nested', '', '> Quote', '', 'A note', '', '\\*not emphasis\\* # 1. x',
  ].join('\n'))
  // 0.30: the article blocks use the SDK's serializers (separe/portable-text-blocks).
  assert.equal(md.portableTextToMarkdown([{ _type: 'code', language: 'ts', code: 'const x = 1' }, { _type: 'table', headerRow: true, rows: [{ _type: 'tableRow', cells: ['A', 'B'] }, { _type: 'tableRow', cells: ['1', '2'] }] }]),
    ['```ts', 'const x = 1', '```', '', '| A | B |', '| --- | --- |', '| 1 | 2 |'].join('\n'))
  // TES-722: a callout is a GitHub alert, a to-do a task list item, a divider a rule.
  assert.equal(md.portableTextToMarkdown([{ _type: 'callout', tone: 'warning', text: 'A note' }, block('Done', { listItem: 'todo', level: 1, checked: true }), { _type: 'divider' }]),
    ['> [!WARNING]', '> A note', '', '- [x] Done', '', '---'].join('\n'))
  const doc = { _id: 'p', _type: 'post', title: { en: 'Hello', sk: 'Ahoj' }, body: { en: [block('English')], sk: [block('Slovensky')] }, color: 'red', faq: { _type: 'geoFaq', items: [{ question: 'Why?', answer: [block('Because.')] }] } }
  const out = md.documentToMarkdown(doc, { lang: 'sk', locales: ['en', 'sk'], meta: { url: 'https://x.test/a', lang: 'sk' }, summary: 'Krátko.' })
  assert.match(out, /^---\ntitle: "Ahoj"\nurl: "https:\/\/x.test\/a"\nlang: "sk"\nsummary: "Krátko."\n---\n\n# Ahoj\n\n> Krátko.\n\nSlovensky\n\n## Frequently asked questions\n\n### Why\?\n\nBecause.\n$/)
  assert.ok(!out.includes('red'))
})

test('robots: training and search crawlers are split; user fetches always allowed; firewall conflicts', () => {
  const tokens = (c: string) => bots.tokensOf(c)
  for (const t of ['GPTBot', 'ClaudeBot', 'Google-Extended', 'Applebot-Extended', 'CCBot', 'meta-externalagent']) assert.ok(tokens('training').includes(t), t)
  for (const t of ['OAI-SearchBot', 'Claude-SearchBot', 'PerplexityBot', 'meta-webindexer']) assert.ok(tokens('search').includes(t), t)
  for (const t of ['ChatGPT-User', 'Claude-User', 'Perplexity-User']) assert.ok(tokens('user').includes(t), t)
  const tokenSets = ['training', 'search', 'user'].map(tokens)
  assert.equal(new Set(tokenSets.flat()).size, tokenSets.flat().length, 'each token in one category')

  const rules = bots.robotsRules({ training: 'disallow' })
  assert.deepEqual(rules.map((r: any) => [r.allow ?? null, r.disallow ?? null]), [[null, '/'], ['/', null], ['/', null]])
  const txt = bots.robotsTxt({ rules })
  assert.equal(next.robotsTxt({ rules, sitemap: 'https://x.test/sitemap.xml' }), bots.robotsTxt({ rules, sitemap: 'https://x.test/sitemap.xml' }), 'separe/next/geo has its own copy (MIT, no plugin imports): the same text')
  assert.match(txt, /User-agent: GPTBot\n[\s\S]*Disallow: \/\n\nUser-agent: OAI-SearchBot\n[\s\S]*Allow: \//)
  assert.deepEqual(bots.robotsRules().map((r: any) => r.allow), ['/', '/', '/'])

  const gpt = bots.classifyUserAgent('Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; GPTBot/1.4; +https://openai.com/gptbot')
  assert.equal(gpt.category, 'ai-training'); assert.equal(gpt.group, 'training')
  assert.equal(bots.classifyUserAgent('Mozilla/5.0 (compatible; Claude-SearchBot/1.0)').token, 'Claude-SearchBot')
  assert.equal(bots.classifyUserAgent('Mozilla/5.0 (compatible; Googlebot/2.1)'), null)

  // TES-331: the firewall's ai-search preset blocks search crawlers: a warning while robots allows search.
  const c = bots.firewallConflicts({ search: 'allow' }, { mode: 'enforce', presets: ['ai-training', 'ai-search'], rules: [] })
  const w = c.find((x: any) => x.code === 'firewall_blocks_search')
  assert.equal(w.level, 'warning'); assert.match(w.hint, /Turn off the "ai-search" firewall preset/)
  assert.deepEqual(bots.firewallConflicts({}, { mode: 'off', presets: ['ai-search'] }), [])
  // Blocking training only is the recommended combination: no warning, and no note once robots says the same.
  assert.ok(!bots.firewallConflicts({ search: 'allow' }, { mode: 'enforce', presets: ['ai-training'], rules: [] }).some((x: any) => x.level === 'warning'))
  assert.deepEqual(bots.firewallConflicts({ training: 'disallow' }, { mode: 'enforce', presets: ['ai-training', 'protect-forms'], rules: [] }), [])
  assert.deepEqual(bots.firewallConflicts({ training: 'disallow' }, { mode: 'enforce', presets: bots.firewallPresets({ training: 'disallow' }), rules: bots.firewallRules({ training: 'disallow' }) }), [])
  // Custom rules count too: the ai-search list, or a search crawler's user agent.
  assert.ok(bots.firewallConflicts({}, { mode: 'enforce', presets: [], rules: [{ id: 'x', action: 'block', match: { userAgentList: ['ai-search'] } }] }).some((x: any) => x.code === 'firewall_blocks_search'))
  assert.ok(bots.firewallConflicts({}, { mode: 'enforce', presets: [], rules: [{ id: 'x', action: 'block', match: { userAgent: ['perplexitybot'] } }] }).some((x: any) => x.code === 'firewall_blocks_search'))
  assert.deepEqual(bots.firewallConflicts({}, { mode: 'enforce', presets: [], rules: [{ id: 'x', action: 'log', match: { userAgentList: ['ai-search'] } }] }), [])
  // The presets that enforce a policy, and the log rules that count the allowed groups through the curated lists.
  assert.deepEqual(bots.firewallPresets({ training: 'disallow' }), ['ai-training'])
  assert.deepEqual(bots.firewallPresets({ training: 'disallow', search: 'disallow' }), ['ai-training', 'ai-search'])
  assert.deepEqual(bots.firewallPresets({}), [])
  const fr = bots.firewallRules({ training: 'disallow' })
  assert.deepEqual(fr.map((r: any) => [r.id, r.action, r.layer, r.match.userAgentList.join()]), [['geo-ai-search', 'log', 'site', 'ai-search'], ['geo-ai-user', 'log', 'site', 'ai-assistants']])
  for (const r of bots.firewallRules({})) assert.deepEqual(validateRule(r), [], r.id)
})

test('GEO and firewall share one AI bot catalogue: no copy in the plugin; robots groups and firewall lists hold the same bots', async () => {
  // TES-327: the plugin imports sdk/ai-bots.js (separe/ai-bots); its Studio module gets the bot lists from the routes.
  const aiBots = await import('../sdk/ai-bots.js')
  assert.equal(bots.AI_BOTS, aiBots.AI_BOTS)
  for (const f of ['studio/index.js', ...['policy', 'jsonld', 'llms', 'readiness', 'text'].map((x) => `studio/lib/${x}.js`)]) assert.doesNotMatch(readFileSync(join(ROOT, 'plugins/geo', f), 'utf8'), /from '[^']*(ai-bots|lib\/bots)\.js'/, f)
  assert.deepEqual(bots.botGroups().search.tokens, aiBots.tokensOf('search'))
  const { UA_LISTS, PRESETS } = await import('../sdk/firewall.js')
  const same = (a: string[], b: string[]) => assert.deepEqual([...a].sort(), [...b].sort())
  same(bots.userAgentsOf('training'), UA_LISTS['ai-training'])
  same(bots.userAgentsOf('search'), UA_LISTS['ai-search'])
  same(bots.userAgentsOf('user'), UA_LISTS['ai-assistants'])
  for (const [group, preset] of Object.entries(bots.FIREWALL_PRESET) as [string, keyof typeof PRESETS][]) assert.ok(PRESETS[preset].rules.some((r) => r.match.userAgentList?.includes(preset as never)), `${group} → ${preset}`)
  // Robots tokens of each group are the bots of the matching firewall list (robots-only tokens aside).
  for (const g of ['training', 'search', 'user']) {
    const list = g === 'user' ? 'ai-assistants' : `ai-${g}`
    for (const b of bots.AI_BOTS.filter((x: any) => !x.robotsOnly && bots.groupOf(x.category) === g)) assert.ok((UA_LISTS as any)[list].includes((b.ua ?? [b.token])[0]), `${b.token} in ${list}`)
  }
})

test('JSON-LD: FAQPage, HowTo, Person with sameAs; script-safe serialization', () => {
  const faq = { _type: 'geoFaq', items: [{ question: 'Q1?', answer: [block('A1.')] }, { question: 'No answer' }] }
  assert.deepEqual(jsonld.faqJsonLd(faq), { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: [{ '@type': 'Question', name: 'Q1?', acceptedAnswer: { '@type': 'Answer', text: 'A1.' } }] })
  const how = jsonld.howToJsonLd({ name: 'Repot', totalTime: 'PT20M', steps: [{ name: 'Lift', text: 'Lift it.' }, { text: 'Plant it.' }] })
  assert.equal(how.step.length, 2)
  assert.equal(how.step[1].position, 2)
  const p = jsonld.entityJsonLd({ name: 'Ada', entity: { jobTitle: 'Botanist', sameAs: ['https://orcid.org/1', 'javascript:x'] } })
  assert.deepEqual(p, { '@type': 'Person', name: 'Ada', jobTitle: 'Botanist', sameAs: ['https://orcid.org/1'] })
  assert.equal(jsonld.jsonLdScript({ a: '</script><b>' }), '{"a":"\\u003c/script\\u003e\\u003cb\\u003e"}')
  for (const v of [{ a: '</script><b>&\u2028\u2029' }, [1, 'x']]) assert.equal(next.jsonLdScript(v), jsonld.jsonLdScript(v), 'separe/next/geo has its own copy: the same text')
})

test('citation readiness: summary, dates, author, sources, statistics; suggested patch', () => {
  const now = '2026-11-10T00:00:00Z'
  const body = [block('Cacti need little water. ' + 'Words '.repeat(60)), block('Sales grew 40% last year.')]
  const r = readiness.citationReadiness({ _id: 'p', _type: 'post', body, _updatedAt: '2024-01-01T00:00:00Z', publishedAt: '2023-12-01' }, { lang: 'en' }, { now })
  const by = Object.fromEntries(r.checks.map((c: any) => [c.id, c]))
  assert.equal(by.summary.status, 'fail')
  assert.match(r.suggestedPatch.set.summary, /^Cacti need little water\./)
  assert.equal(by.dates.status, 'warn') // older than 12 months
  assert.equal(by.author.status, 'warn')
  assert.equal(by.sources.status, 'warn')
  assert.equal(by.statistics.status, 'warn')
  assert.equal(r.ready, false)
  const good = readiness.citationReadiness({
    _id: 'p', _type: 'post', summary: 'Water cacti every three weeks in summer and monthly in winter.', publishedAt: '2026-10-01', _updatedAt: '2026-11-01T00:00:00Z', author: { _ref: 'a' },
    body: [{ ...block('Sales grew 40% (source).'), markDefs: [{ _key: 'm', _type: 'link', href: 'https://stats.test' }], children: [{ _type: 'span', text: 'Sales grew 40%', marks: ['m'] }] }, block('Why water less?', { style: 'h2' }), ...Array.from({ length: 3 }, () => block('Text '.repeat(40)))],
  }, { lang: 'en' }, { now, url: 'https://x.test/p', markdownUrl: 'https://x.test/p.md', author: { name: 'Ada', sameAs: ['https://orcid.org/1'] }, authorRef: true, searchAllowed: true })
  assert.deepEqual(good.checks.filter((c: any) => c.status === 'fail' || c.status === 'warn').map((c: any) => c.id), [])
  assert.ok(good.score >= 80)
})

// ------------------------------------------------------------------------------------------------ HTTP and MCP

const SCHEMA = { types: [
  { name: 'post', type: 'document', fields: [
    { name: 'title', type: 'string' }, { name: 'slug', type: 'slug' },
    { name: 'summary', type: 'text', validation: [{ plugin: 'geo.citationReady', level: 'warning' }] },
    { name: 'publishedAt', type: 'datetime' },
    { name: 'author', type: 'reference', to: [{ type: 'author' }] },
    { name: 'related', type: 'reference', weak: true, to: [{ type: 'lead' }, { type: 'post' }] },
    // TES-482: the text may mention authors and leads (a private type) and link them.
    { name: 'body', type: 'array', of: [{ type: 'block', of: [{ type: 'mention', to: [{ type: 'author' }, { type: 'lead' }] }], options: { links: { internal: { to: [{ type: 'lead' }, { type: 'author' }] } } } }] },
    { name: 'faq', type: 'geoFaq' }, { name: 'howTo', type: 'geoHowTo' },
  ] },
  { name: 'author', type: 'document', fields: [{ name: 'name', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'entity', type: 'geoEntity' }] },
  { name: 'lead', type: 'document', visibility: 'private', fields: [{ name: 'title', type: 'string' }, { name: 'email', type: 'string' }, { name: 'slug', type: 'slug' }] },
  // TES-354: the publisher of every Article is the SEO plugin's site identity (a singleton with a seoSite field).
  { name: 'settings', type: 'document', singleton: true, fields: [{ name: 'seo', type: 'seoSite' }] },
] }

test('setup: project with a site, routed posts and authors, and a private lead type', async () => {
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-geo', email: 'owner@geo.test', password: 'password1234', projectName: 'Cactus' } })
  assert.equal(s.status, 201, JSON.stringify(s.json))
  csrf = s.json.csrfToken
  pid = s.json.project.id
  // Enabled by default in every project, with the plugin's types merged in.
  const list = await call('GET', `/v1/projects/${pid}/plugins`)
  const p = list.json.plugins.find((x: any) => x.name === 'geo')
  assert.equal(p.enabled, true)
  assert.deepEqual(p.provides.schemaTypes, ['geoFaq', 'geoHowTo', 'geoEntity', 'geoSettings'])
  assert.equal(p.studio.entry, '/admin/plugins/geo/index.js')
  const sch = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: SCHEMA } }) // the schema is owned by code by default
  assert.equal(sch.status, 200, JSON.stringify(sch.json))
  // The project schema is owned by code; the plugin's object types still merge in, marked and never stored.
  assert.equal((await call('GET', `/v1/projects/${pid}/schema/owner`)).json.owner, 'code')
  const merged = (await call('GET', `/v1/projects/${pid}/schema`)).json.schema.types
  for (const t of ['geoFaq', 'geoHowTo', 'geoEntity', 'geoSettings']) assert.equal(merged.find((x: any) => x.name === t)?.plugin, 'geo', t)
  assert.deepEqual(app.admin.schema(pid).definition.types.map((t: any) => t.name), ['post', 'author', 'lead', 'settings'])
  assert.equal((await call('PUT', `/v1/projects/${pid}/sites`, { body: { sites: [{ id: 'main', name: 'Cactus Shop', url: 'https://cactus.test' }] } })).status, 200)
  const i18n = { languages: [{ id: 'en', tag: 'en-US', title: 'English', nativeName: 'English', enabled: true }], defaultLanguage: 'en',
    routing: { strategy: 'prefix-except-default', trailingSlash: 'never' }, permalinks: { post: { pattern: '/blog/{slug}' }, author: { pattern: '/authors/{slug}' } } }
  const r = await call('PATCH', `/v1/projects/${pid}/i18n`, { body: { i18n } })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  await putOptions('geo', { sites: [{ site: 'main', summary: 'Hardy cacti and how to keep them alive.', notes: 'Prices in EUR.' }] })

  const w = await act([
    { actionType: 'sanity.action.document.create', publishedId: 'ada', attributes: { _type: 'author', name: 'Ada Thorn', slug: slug('ada'), entity: { kind: 'person', jobTitle: 'Botanist', sameAs: ['https://orcid.org/0000-0001'] } } },
    { actionType: 'sanity.action.document.publish', publishedId: 'ada' },
    { actionType: 'sanity.action.document.create', publishedId: 'settings', attributes: { _type: 'settings', seo: { siteName: 'Cactus Shop Ltd', sameAs: ['https://cactus.example'] } } },
    { actionType: 'sanity.action.document.publish', publishedId: 'settings' },
    { actionType: 'sanity.action.document.create', publishedId: 'lead-1', attributes: { _type: 'lead', title: 'SECRET LEAD', email: 'secret@lead.test', slug: slug('secret-lead') } },
    { actionType: 'sanity.action.document.create', publishedId: 'water', attributes: { _type: 'post',
      title: 'How often to water a cactus', slug: slug('water'), summary: 'Water a cactus every three weeks in summer and monthly in winter.', publishedAt: '2026-10-01T00:00:00Z',
      author: { _type: 'reference', _ref: 'ada' }, related: { _type: 'reference', _ref: 'lead-1' },
      body: [block('Why water less?', { style: 'h2' }), { ...block('x'), markDefs: [{ _key: 'm1', _type: 'link', href: 'https://stats.test/cacti' }, { _key: 'm2', _type: 'link', reference: { _ref: 'lead-1' } }], children: [{ _type: 'span', _key: 'a', text: '70% of cacti die from overwatering', marks: ['m1'] }, { _type: 'span', _key: 'b', text: ' (see lead)', marks: ['m2'] }] },
        // TES-482: a mention of a page with a public URL, and one of a private document.
        { ...block('x'), children: [{ _type: 'span', _key: 'a', text: 'Ask ', marks: [] }, { _type: 'mention', _key: 'm', _ref: 'ada' }, { _type: 'span', _key: 'b', text: ' or ', marks: [] }, { _type: 'mention', _key: 'n', _ref: 'lead-1' }, { _type: 'span', _key: 'c', text: 'nobody.', marks: [] }] }],
      faq: { items: [{ question: 'Can I water from above?', answer: [block('Yes, but avoid the crown.')] }] },
      howTo: { name: 'Water a cactus', steps: [{ name: 'Check the soil', text: 'It must be dry.' }, { name: 'Soak', text: 'Water until it drains.' }] },
    } },
    { actionType: 'sanity.action.document.publish', publishedId: 'water' },
    { actionType: 'sanity.action.document.create', publishedId: 'hidden', attributes: { _type: 'post', title: 'Hidden post', slug: slug('hidden'), seo: { noindex: true } } },
    { actionType: 'sanity.action.document.publish', publishedId: 'hidden' },
    { actionType: 'sanity.action.document.create', publishedId: 'draft-only', attributes: { _type: 'post', title: 'Draft only', slug: slug('draft-only') } },
  ])
  assert.equal(w.status, 200, JSON.stringify(w.json))
  readToken = app.admin.createToken({ projectId: pid, label: 'site', permissions: ['content:read'] }).secret
  writeOnlyToken = app.admin.createToken({ projectId: pid, label: 'forms', permissions: ['content:create'] }).secret
})

test('llms.txt: per site, published pages with a URL only, linking the Markdown twins', async () => {
  const r = await call('GET', `/plugins/geo/${pid}/llms.txt`, { noAuth: true })
  assert.equal(r.status, 200, r.text)
  assert.match(r.headers.get('content-type')!, /text\/plain/)
  assert.match(r.headers.get('cache-control')!, /public/)
  assert.deepEqual(llms.lintLlmsTxt(r.text), [])
  // TES-702: the H1 is the SEO site name (seoSite.siteName), before the site's own name.
  assert.match(r.text, /^# Cactus Shop Ltd\n\n> Hardy cacti and how to keep them alive\.\n\nPrices in EUR\.\n\n## Posts\n\n- \[How often to water a cactus\]\(https:\/\/cactus\.test\/blog\/water\.md\): Water a cactus every three weeks/)
  assert.match(r.text, /## Authors\n\n- \[Ada Thorn\]\(https:\/\/cactus\.test\/authors\/ada\.md\)/)
  for (const leak of ['SECRET', 'secret@lead.test', 'lead-1', 'Hidden post', 'Draft only']) assert.ok(!r.text.includes(leak), `llms.txt leaks ${leak}`)
  // ETag round trip.
  assert.equal((await call('GET', `/plugins/geo/${pid}/llms.txt`, { noAuth: true, headers: { 'if-none-match': r.headers.get('etag')! } })).status, 304)
  // A section filter that names the private type still lists nothing private (no URL, ever).
  await putOptions('geo', { ...(await call('GET', `/v1/projects/${pid}/plugins/geo`)).json.plugin.options, llmsMode: 'blocks', blocks: [{ _type: 'geoSection', title: 'Everything', types: ['lead', 'post'] }, { _type: 'geoSection', title: 'People', types: ['author'], optional: true }] })
  const s = await call('GET', `/plugins/geo/${pid}/llms.txt`, { token: readToken })
  assert.match(s.headers.get('cache-control')!, /private/)
  assert.match(s.text, /## Everything\n\n- \[How often/)
  assert.match(s.text, /## Optional\n\n- \[Ada Thorn\]/)
  assert.ok(!s.text.includes('SECRET'))
  const preview = await call('GET', `/plugins/geo/${pid}/llms-preview`, { token: readToken })
  assert.ok(preview.json.excluded.some((x: any) => x.id === 'hidden' && x.reason === 'noindex'))
  assert.ok(!JSON.stringify(preview.json).includes('SECRET'))
  // Off by option: 404 with a hint; llms-full.txt is off by default.
  const full = await call('GET', `/plugins/geo/${pid}/llms-full.txt`, { noAuth: true })
  assert.equal(full.status, 404)
  assert.equal(full.json.error.code, 'geo_llms_full_off')
  assert.ok(full.json.error.hint)
})

test('llms-full.txt: every listed page as Markdown when turned on', async () => {
  const cur = (await call('GET', `/v1/projects/${pid}/plugins/geo`)).json.plugin.options
  await putOptions('geo', { ...cur, llmsFull: true })
  const r = await call('GET', `/plugins/geo/${pid}/llms-full.txt`, { noAuth: true })
  assert.equal(r.status, 200, r.text)
  assert.match(r.text, /^# Cactus Shop Ltd\n/)
  assert.match(r.text, /\n---\n\n---\ntitle: "How often to water a cactus"/)
  assert.ok(!r.text.includes('SECRET'))
})

test('Markdown pages: by path (with or without .md) and by id; front matter; private references stay out', async () => {
  const r = await call('GET', `/plugins/geo/${pid}/md?path=${encodeURIComponent('/blog/water.md')}`, { noAuth: true })
  assert.equal(r.status, 200, r.text)
  assert.match(r.headers.get('content-type')!, /text\/markdown/)
  assert.equal(r.headers.get('link'), '<https://cactus.test/blog/water>; rel="canonical"')
  assert.match(r.text, /^---\ntitle: "How often to water a cactus"\nurl: "https:\/\/cactus\.test\/blog\/water"\nlang: "en"\ntype: "post"\ndatePublished: "2026-10-01T00:00:00(\.000)?Z"\ndateModified: "[^"]+"\nauthor: "Ada Thorn"\nsummary: "Water a cactus/)
  assert.match(r.text, /\n# How often to water a cactus\n\n> Water a cactus every three weeks/)
  assert.match(r.text, /## Why water less\?/)
  assert.match(r.text, /\[70% of cacti die from overwatering\]\(https:\/\/stats\.test\/cacti\) \(see lead\)/) // the private link keeps its text only
  // TES-482: a mention is a link to the page's public URL with its live title; a private document's mention leaves nothing.
  assert.match(r.text, /Ask \[Ada Thorn\]\(https:\/\/cactus\.test\/[^)]*\) or nobody\./)
  assert.match(r.text, /## Frequently asked questions\n\n### Can I water from above\?\n\nYes, but avoid the crown\./)
  assert.match(r.text, /## Water a cactus\n\n1\. \*\*Check the soil\*\*: It must be dry\.\n2\. \*\*Soak\*\*: Water until it drains\./)
  for (const leak of ['SECRET', 'secret@lead.test', 'lead-1']) assert.ok(!r.text.includes(leak), `Markdown leaks ${leak}`)
  assert.equal((await call('GET', `/plugins/geo/${pid}/md?path=/blog/water`, { noAuth: true })).text, r.text)
  assert.equal((await call('GET', `/plugins/geo/${pid}/md?id=water`, { token: readToken })).text, r.text)
  // Private, unpublished, noindex-free but unrouted: never.
  const priv = await call('GET', `/plugins/geo/${pid}/md?id=lead-1`, { token: readToken })
  assert.equal(priv.status, 404)
  assert.ok(['geo_not_found', 'geo_not_routable'].includes(priv.json.error.code), JSON.stringify(priv.json))
  assert.ok(!priv.text.includes('SECRET'))
  assert.equal((await call('GET', `/plugins/geo/${pid}/md?path=/blog/draft-only`, { noAuth: true })).status, 404)
  // TES-739: a path the route index does not resolve to a document is a 404 without reading every routed document.
  const seen: string[] = []
  const q = app.content.query.bind(app.content)
  app.content.query = ((...a: Parameters<typeof q>) => { seen.push(String(a[1])); return q(...a) }) as typeof q
  try {
    assert.equal((await call('GET', `/plugins/geo/${pid}/md?path=/nope`, { noAuth: true })).json.error.code, 'geo_not_found')
    assert.equal((await call('GET', `/plugins/geo/${pid}/md?path=/`, { noAuth: true })).status, 404) // the home page: no document
  } finally { app.content.query = q }
  assert.ok(!seen.some((x) => x.includes('_type in $types')), seen.join('\n'))
  assert.equal((await call('GET', `/plugins/geo/${pid}/md`, { noAuth: true })).json.error.code, 'geo_bad_request')
})

test('JSON-LD and robots routes', async () => {
  const j = await call('GET', `/plugins/geo/${pid}/jsonld?path=/blog/water`, { noAuth: true })
  assert.equal(j.status, 200, j.text)
  const types = j.json.jsonLd.map((x: any) => x['@type'])
  assert.deepEqual(types, ['Article', 'FAQPage', 'HowTo'])
  assert.deepEqual(j.json.jsonLd[0].author, { '@type': 'Person', name: 'Ada Thorn', jobTitle: 'Botanist', url: 'https://cactus.test/authors/ada', sameAs: ['https://orcid.org/0000-0001'] })
  assert.deepEqual(j.json.jsonLd[0].publisher, { '@type': 'Organization', '@id': 'https://cactus.test/#organization', name: 'Cactus Shop Ltd', url: 'https://cactus.test/' }, 'the SEO site identity (ctx.plugins.call)')
  // SEO's /meta asks GEO for no publisher and adds the identity itself (no plugin call loop).
  const none = await call('GET', `/plugins/geo/${pid}/jsonld?path=/blog/water&publisher=none`, { noAuth: true })
  assert.equal(none.json.jsonLd[0].publisher, undefined)
  const meta = await call('GET', `/plugins/seo/${pid}/meta?path=/blog/water`, { noAuth: true })
  assert.equal(meta.status, 200, meta.text)
  assert.equal(meta.json.jsonLd.find((x: any) => x['@type'] === 'Article').publisher['@id'], 'https://cactus.test/#organization')
  const rb = await call('GET', `/plugins/geo/${pid}/robots`, { noAuth: true })
  assert.deepEqual(rb.json.rules.map((r: any) => r.allow), ['/', '/', '/']) // defaults: everything allowed
  const cur = (await call('GET', `/v1/projects/${pid}/plugins/geo`)).json.plugin.options
  await putOptions('geo', { ...cur, training: 'disallow' })
  const txt = await call('GET', `/plugins/geo/${pid}/robots?format=txt`, { noAuth: true })
  assert.match(txt.text, /^User-agent: GPTBot\n[\s\S]*?Disallow: \/\n\nUser-agent: OAI-SearchBot/)
  // A per-site override wins over the project option.
  await putOptions('geo', { ...cur, training: 'disallow', sites: [{ site: 'main', training: 'allow' }] })
  assert.equal((await call('GET', `/plugins/geo/${pid}/robots?site=main`, { noAuth: true })).json.rules[0].allow, '/')
  assert.equal((await call('GET', `/plugins/geo/${pid}/robots?site=nope`, { noAuth: true })).json.error.code, 'geo_unknown_site')
  await putOptions('geo', cur)
})

test('TES-677: the project PATCH refuses settings.plugins and names the plugin settings route', async () => {
  const bad = await call('PATCH', `/v1/projects/${pid}`, { body: { settings: { plugins: { geo: { options: { training: 'sometimes' } } } } } })
  assert.deepEqual([bad.status, bad.json.error.code], [400, 'bad_request'], JSON.stringify(bad.json))
  assert.match(bad.json.error.hint, /update_plugin_settings/)
  assert.notEqual(app.project(pid).settings.plugins?.geo?.options?.training, 'sometimes')
})

test('permissions: private datasets need a token; content:read routes deny anonymous and write-only tokens', async () => {
  app.admin.createDataset(pid, 'staging', 'private')
  const anon = await call('GET', `/plugins/geo/${pid}/llms.txt?dataset=staging`, { noAuth: true })
  assert.equal(anon.status, 401)
  assert.equal((await call('GET', `/plugins/geo/${pid}/llms.txt?dataset=staging`, { token: readToken })).status, 200)
  assert.equal((await call('GET', `/plugins/geo/${pid}/llms.txt`, { token: writeOnlyToken })).status, 403)
  for (const path of ['llms-preview', 'audit', 'hits']) {
    assert.equal((await call('GET', `/plugins/geo/${pid}/${path}`, { noAuth: true })).status, 401, path)
    assert.equal((await call('GET', `/plugins/geo/${pid}/${path}`, { token: writeOnlyToken })).status, 403, path)
  }
  assert.equal((await call('POST', `/plugins/geo/${pid}/hits`, { noAuth: true, body: { hits: [] } })).status, 401)
  // Disabled in a project: routes answer plugin_disabled.
  await call('PATCH', `/v1/projects/${pid}/plugins`, { body: { plugins: { geo: false }, force: true } })
  assert.equal((await call('GET', `/plugins/geo/${pid}/llms.txt`, { noAuth: true })).json.error.code, 'plugin_disabled')
  await call('PATCH', `/v1/projects/${pid}/plugins`, { body: { plugins: { geo: true } } })
})

test('citation readiness: the validator warns, the audit route adds server facts', async () => {
  const w = await act([{ actionType: 'sanity.action.document.create', publishedId: 'thin', attributes: { _type: 'post', title: 'Thin', slug: slug('thin'), body: [block('Short.')] } }])
  const warnings = w.json.validation[0].warnings.map((i: any) => i.message).join('\n')
  assert.match(warnings, /Citation readiness: No summary/)
  assert.equal(w.json.validation[0].valid, true) // warnings never block
  const a = await call('GET', `/plugins/geo/${pid}/audit?id=water`, { token: readToken })
  assert.equal(a.status, 200, a.text)
  const by = Object.fromEntries(a.json.checks.map((c: any) => [c.id, c.status]))
  assert.equal(by.url, 'pass')
  assert.equal(by.markdown, 'pass')
  assert.equal(by.author, 'pass')
  assert.equal(by.summary, 'pass')
  assert.equal(by.sources, 'skip') // short body
  const t = await call('GET', `/plugins/geo/${pid}/audit?id=thin`, { token: readToken })
  const tb = Object.fromEntries(t.json.checks.map((c: any) => [c.id, c.status]))
  assert.equal(tb.summary, 'fail')
  assert.equal(tb.url, 'pass') // the URL the draft will have
  assert.equal((await call('GET', `/plugins/geo/${pid}/audit?id=thin&perspective=published`, { token: readToken })).json.error.code, 'geo_not_found')
  const site = await call('GET', `/plugins/geo/${pid}/audit`, { token: readToken })
  assert.equal(site.json.documents.length, 2) // water, ada (published, routed, indexable)
})

test('AI crawler hits: forwarded user agents and reported page hits are counted per bot and category', async () => {
  await call('GET', `/plugins/geo/${pid}/llms.txt`, { noAuth: true, headers: { 'x-geo-user-agent': 'Mozilla/5.0 (compatible; GPTBot/1.4; +https://openai.com/gptbot)' } })
  await call('GET', `/plugins/geo/${pid}/md?path=/blog/water`, { noAuth: true, headers: { 'user-agent': 'Mozilla/5.0 (compatible; Claude-SearchBot/1.0)' } })
  await call('GET', `/plugins/geo/${pid}/md?path=/blog/water`, { noAuth: true, headers: { 'user-agent': 'Mozilla/5.0 Firefox/140' } })
  const post = await call('POST', `/plugins/geo/${pid}/hits`, { token: readToken, body: { hits: [{ userAgent: 'ChatGPT-User/1.0', kind: 'html', count: 3 }, { userAgent: 'Mozilla/5.0 Safari' }, { token: 'NotABot' }] } })
  assert.deepEqual(post.json, { added: 3 })
  const r = await call('GET', `/plugins/geo/${pid}/hits?days=7`, { token: readToken })
  assert.equal(r.json.total, 5)
  assert.deepEqual(r.json.byGroup, { training: 1, search: 1, user: 3 })
  assert.deepEqual(r.json.bots.map((b: any) => [b.token, b.category, b.group]).sort(), [['ChatGPT-User', 'ai-assistant', 'user'], ['Claude-SearchBot', 'ai-search', 'search'], ['GPTBot', 'ai-training', 'training']])
  assert.deepEqual(r.json.byKind, { llms: 1, md: 1, html: 3, other: 0 })
  assert.equal(r.json.bots[0].token, 'ChatGPT-User')
  assert.equal(r.json.daily.length, 7)
})

test('TES-471: forged crawler hits: anonymous callers are rate-limited per address, a token is trusted', async () => {
  const hits = (await import('../plugins/geo/server/hits.js' as string)) as any
  hits.resetHitLimits()
  const total = async () => (await call('GET', `/plugins/geo/${pid}/hits?days=7`, { token: readToken })).json.total
  const before = await total()
  const ua = 'Mozilla/5.0 (compatible; GPTBot/1.4; +https://openai.com/gptbot)'
  // A script that sends a crawler user agent in a loop: only the first ANON_PER_WINDOW count.
  for (let i = 0; i < hits.ANON_PER_WINDOW + 20; i++) await call('GET', `/plugins/geo/${pid}/llms.txt`, { noAuth: true, headers: { 'x-geo-user-agent': ua } })
  const anon = await total()
  assert.equal(anon - before, hits.ANON_PER_WINDOW)
  // The website's read token forwards what it saw; it is not limited.
  for (let i = 0; i < 5; i++) await call('GET', `/plugins/geo/${pid}/llms.txt`, { token: readToken, headers: { 'x-geo-user-agent': ua } })
  assert.equal((await total()) - anon, 5)
  // Per address and window: another address, or the next window, counts again.
  assert.equal(hits.anonymousHitAllowed(pid, '203.0.113.9'), true)
  assert.equal(hits.anonymousHitAllowed(pid, 'local', Date.now() + hits.ANON_WINDOW_MS + 1), true)
  // Put the counts back as the test above left them, for the later tests.
  for (const { key } of app.plugins.data.list(pid, 'geo', 'hits:')) app.plugins.data.delete(pid, 'geo', key)
  hits.resetHitLimits()
  await call('GET', `/plugins/geo/${pid}/llms.txt`, { noAuth: true, headers: { 'x-geo-user-agent': ua } })
  await call('GET', `/plugins/geo/${pid}/md?path=/blog/water`, { noAuth: true, headers: { 'user-agent': 'Mozilla/5.0 (compatible; Claude-SearchBot/1.0)' } })
  assert.equal((await call('POST', `/plugins/geo/${pid}/hits`, { token: readToken, body: { hits: [{ userAgent: 'ChatGPT-User/1.0', kind: 'html', count: 3 }] } })).json.added, 3)
  assert.equal(await total(), 5)
})

test('TES-471: Markdown, JSON-LD and robots answer 304 when the ETag matches', async () => {
  for (const path of ['md?path=/blog/water', 'jsonld?path=/blog/water', 'robots']) {
    const first = await call('GET', `/plugins/geo/${pid}/${path}`, { noAuth: true })
    assert.equal(first.status, 200, `${path}: ${first.text}`)
    const etag = first.headers.get('etag')!
    assert.ok(etag, path)
    assert.equal((await call('GET', `/plugins/geo/${pid}/${path}`, { noAuth: true, headers: { 'if-none-match': etag } })).status, 304, path)
  }
})

test('MCP: GEO tools are listed with annotations, work, and are denied without content:read', async () => {
  // Lean MCP: plugin tools are in the "plugins" tool set, not in the default ("core") list, and callable by name anyway.
  const core = await call('POST', '/mcp', { token: readToken, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })
  assert.ok(!core.json.result.tools.some((t: any) => t.name.startsWith('geo_')))
  const writes = ['geo_llms_txt_update']
  const list = await call('POST', '/mcp?toolsets=core,geo', { token: readToken, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })
  // A content:read token sees the read tools only; an admin token every tool.
  assert.deepEqual(list.json.result.tools.filter((t: any) => t.name.startsWith('geo_')).map((t: any) => t.name).sort(), geo.manifest.provides.mcpTools.filter((n: string) => !writes.includes(n)).sort())
  const adminToken = app.admin.createToken({ projectId: pid, label: 'geo-admin', permissions: ['admin'] }).secret
  const all = await call('POST', '/mcp?toolsets=core,geo', { token: adminToken, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })
  const tools = all.json.result.tools.filter((t: any) => t.name.startsWith('geo_'))
  assert.deepEqual(tools.map((t: any) => t.name).sort(), [...geo.manifest.provides.mcpTools].sort())
  for (const t of tools) {
    assert.ok(t.title && t.description.includes('(plugin: geo)'), t.name)
    if (writes.includes(t.name)) assert.deepEqual(t.annotations, { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }, t.name)
    else assert.deepEqual(t.annotations, { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: t.name === 'geo_llms_txt_check_site' }, t.name)
  }
  const prev = await rpc(readToken, 'geo_llms_txt', {})
  assert.equal(prev.json.result.isError, false, JSON.stringify(prev.json))
  assert.match(prev.json.result.structuredContent.text, /^# Cactus Shop/)
  assert.ok(!JSON.stringify(prev.json).includes('SECRET'))
  // 0.121 (CON-3): the site audit answers one page.
  const siteAudit = (await rpc(readToken, 'geo_audit', { pageSize: 1 })).json.result.structuredContent
  assert.deepEqual([siteAudit.page, siteAudit.pageSize, siteAudit.documents.length, siteAudit.pages], [1, 1, 1, siteAudit.total])
  assert.ok(siteAudit.routed >= siteAudit.total)
  const audit = await rpc(readToken, 'geo_audit', { id: 'thin' })
  assert.ok(audit.json.result.structuredContent.suggestedPatch === undefined || audit.json.result.structuredContent.suggestedPatch.set.summary)
  assert.ok(audit.json.result.structuredContent.checks.some((c: any) => c.id === 'summary' && c.status === 'fail'))
  const mdr = await rpc(readToken, 'geo_page', { path: '/blog/water' })
  assert.match(mdr.json.result.structuredContent.markdown, /# How often to water a cactus/)
  const priv = await rpc(readToken, 'geo_page', { id: 'lead-1' })
  // Plugin API 2: a GeoError (PluginError) is an isError result with the core error envelope.
  assert.equal(priv.json.result.isError, true)
  assert.ok(['geo_not_found', 'geo_not_routable'].includes(JSON.parse(priv.json.result.content[0].text).error.code))
  assert.ok(!JSON.stringify(priv.json).includes('SECRET'))
  const robots = await rpc(readToken, 'geo_robots', { firewall: { mode: 'enforce', presets: ['ai-training', 'ai-search'], rules: [] } })
  assert.ok(robots.json.result.structuredContent.conflicts.some((c: any) => c.code === 'firewall_blocks_search'))
  assert.ok(Array.isArray(robots.json.result.structuredContent.firewallPresets))
  const trainingOnly = await rpc(readToken, 'geo_robots', { firewall: { mode: 'enforce', presets: ['ai-training'], rules: [] } })
  assert.ok(!trainingOnly.json.result.structuredContent.conflicts.some((c: any) => c.level === 'warning'))
  assert.equal((await rpc(readToken, 'geo_crawler_hits', { days: 7 })).json.result.structuredContent.total, 5)
  assert.equal((await rpc(readToken, 'geo_page', { id: 'water', format: 'jsonld' })).json.result.structuredContent.jsonLd.length, 3)
  // Denied: a token without content:read neither sees nor calls the tools.
  const denied = await call('POST', '/mcp?toolsets=all', { token: writeOnlyToken, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })
  assert.ok(!(denied.json.result?.tools ?? []).some((t: any) => t.name.startsWith('geo_')))
  const call2 = await rpc(writeOnlyToken, 'geo_llms_txt', {})
  assert.ok(call2.json.error || call2.json.result?.isError, JSON.stringify(call2.json))
  assert.ok(!JSON.stringify(call2.json).includes('Cactus Shop'))
})

test('TES-551: the tools that read stored data only are egress: false; the site check and the llms.txt change wait in a tainted run', () => {
  const token = app.admin.createToken({ projectId: pid, label: 'geo-egress', permissions: ['admin'] }).token
  const tools = app.plugins.tools(app.project(pid)!, app.identity.access({ kind: 'token', token }, pid), '').filter((t) => t.plugin === 'geo')
  assert.deepEqual(tools.map((t) => t.name).sort(), [...geo.manifest.provides.mcpTools].sort())
  const out = ['geo_llms_txt_check_site', 'geo_llms_txt_update']
  for (const t of tools) {
    assert.equal(sendsOut(t, {}), out.includes(t.name), t.name)
    if (!out.includes(t.name)) assert.ok(!(t as { untrustedOutput?: boolean }).untrustedOutput, `${t.name} returns stored data`)
    const held = decideCall('auto', { name: t.name, group: 'plugins.tools', annotations: t.annotations, egress: sendsOut(t, {}) }, { tainted: true })
    assert.equal(held.kind === 'approval', out.includes(t.name), t.name)
  }
})

test('2026-12-02: createGeo takes a cache mode for static exports; bot visits still go uncached', async () => {
  const inits: any[] = []
  const fetch = async (_url: string, init: any) => { inits.push(init); return new Response('# x', { status: 200 }) }
  const client = { config: () => ({ apiHost: 'http://cms.test', projectId: 'p1', dataset: 'production', fetch, maxRetries: 0 }) }
  await next.createGeo({ client, cache: 'force-cache' }).llmsTxt(new Request('https://site.test/llms.txt'))
  assert.deepEqual([inits[0].cache, inits[0].next], ['force-cache', { tags: ['separe:p1', 'separe:p1:geo'] }])
  await next.createGeo({ client, cache: 'force-cache' }).llmsTxt(new Request('https://site.test/llms.txt', { headers: { 'user-agent': 'GPTBot/1.4' } }))
  assert.equal(inits[1].cache, 'no-store')
  await next.createGeo({ client }).llmsTxt(new Request('https://site.test/llms.txt'))
  assert.deepEqual(inits[2].next, { revalidate: 300, tags: ['separe:p1', 'separe:p1:geo'] })
})

test('Next.js helper: proxies llms.txt and Markdown, forwards bot user agents, rewrites .md requests', async () => {
  const seen: { url: string; headers: Record<string, string> }[] = []
  const fetchViaApp = async (url: string, init: any = {}) => {
    seen.push({ url, headers: init.headers ?? {} })
    return http.request(url, { method: init.method ?? 'GET', headers: init.headers, body: init.body })
  }
  const client = { config: () => ({ apiHost: 'http://cms.test', projectId: pid, dataset: 'production', fetch: fetchViaApp }) }
  const g = next.createGeo({ client, token: readToken })
  const res = await g.llmsTxt(new Request('https://cactus.test/llms.txt', { headers: { 'user-agent': 'Mozilla/5.0 Safari' } }))
  assert.equal(res.status, 200)
  assert.match(await res.text(), /^# Cactus Shop/)
  assert.match(res.headers.get('cache-control')!, /s-maxage=300/)
  assert.equal(seen[0].headers['x-geo-user-agent'], undefined)
  assert.match(seen[0].url, /origin=https%3A%2F%2Fcactus\.test/)
  const m = await g.markdown(new Request('https://cactus.test/geo-md?path=/blog/water.md', { headers: { 'user-agent': 'PerplexityBot/1.0' } }))
  assert.equal(m.status, 200)
  assert.match(m.headers.get('content-type')!, /markdown/)
  assert.equal(seen[1].headers['x-geo-user-agent'], 'PerplexityBot/1.0')
  assert.equal((await g.markdown(new Request('https://cactus.test/geo-md?path=/nope.md'))).status, 404)
  assert.deepEqual((await g.robotsRules()).map((r: any) => r.allow), ['/', '/', '/'])
  assert.equal((await g.jsonLd({ path: '/blog/water' })).length, 3)
  assert.equal(g.reportHit(new Request('https://cactus.test/blog/water', { headers: { 'user-agent': 'GPTBot/1.4' } }))?.token, 'GPTBot')
  await g.flushHits()
  assert.ok(seen.some((s) => s.url.endsWith('/hits')))
  assert.equal(next.geoMarkdownRewrite(new Request('https://cactus.test/blog/water.md'))?.toString(), 'https://cactus.test/geo-md?path=%2Fblog%2Fwater.md')
  assert.ok(next.geoMarkdownRewrite(new Request('https://cactus.test/blog/water', { headers: { accept: 'text/markdown' } })))
  assert.equal(next.geoMarkdownRewrite(new Request('https://cactus.test/blog/water', { headers: { accept: 'text/html,text/markdown' } })), null)
  assert.equal(next.geoMarkdownRewrite(new Request('https://cactus.test/llms.txt')), null)
  // Multisite websites pick the site per request (one deployment, a site per host); the function also gets undefined.
  const asked: (string | undefined)[] = []
  const perHost = next.createGeo({ client, token: readToken, site: (request?: Request) => { asked.push(request && new URL(request.url).host); return request ? ({ 'cactus.test': 'main' } as Record<string, string>)[new URL(request.url).host] ?? 'elsewhere' : undefined } })
  const main = await perHost.llmsTxt(new Request('https://cactus.test/llms.txt'))
  assert.equal(main.status, 200)
  assert.match(seen.at(-1)!.url, /[?&]site=main(&|$)/)
  assert.equal((await perHost.llmsTxt(new Request('https://other.test/llms.txt'))).status, 404, 'an unknown site is a 404 on the website')
  assert.match(seen.at(-1)!.url, /[?&]site=elsewhere(&|$)/)
  assert.equal((await perHost.markdown(new Request('https://cactus.test/geo-md?path=/blog/water.md'))).status, 200)
  assert.equal((await perHost.jsonLd({ path: '/blog/water', site: 'main' })).length, 3)
  assert.ok(!/[?&]site=/.test(seen.find((x) => x.url.includes('/robots'))?.url ?? ''))
  await perHost.robotsRules()
  assert.deepEqual(asked, ['cactus.test', 'other.test', 'cactus.test', undefined])
})

test('Studio module: only shared modules or relative files, only names the Studio exports; assets served', async () => {
  const shim = readFileSync(join(ROOT, 'admin/public/plugin-shims/studio.js'), 'utf8')
  const exported = new Set(shim.slice(shim.indexOf('export const {') + 14, shim.indexOf('} = M')).split(',').map((s) => s.trim()).filter(Boolean))
  const studioFiles = [...readdirSync(join(ROOT, 'plugins/geo/studio')).filter((f) => f.endsWith('.js')).map((f) => `studio/${f}`), ...readdirSync(join(ROOT, 'plugins/geo/studio/lib')).map((f) => `studio/lib/${f}`)]
  assert.ok(studioFiles.includes('studio/llms-editor.js') && studioFiles.includes('studio/lib/llmsconfig.js'))
  for (const f of studioFiles) {
    const src = readFileSync(join(ROOT, 'plugins/geo', f), 'utf8')
    for (const m of src.matchAll(/^import\s+(?:\{([^}]*)\}|[\w*\s,{}]+?)\s+from\s+'([^']+)'/gm)) {
      const spec = m[2]
      assert.ok(['react', '@separecms/studio'].includes(spec) || spec.startsWith('./'), `${f} imports ${spec}`)
      if (spec === '@separecms/studio') for (const n of m[1].split(',').map((s) => s.trim()).filter(Boolean)) assert.ok(exported.has(n), `${f}: @separecms/studio has no export "${n}"`)
    }
  }
  for (const f of ['index.js', 'llms-editor.js', 'llms-state.js', 'lib/readiness.js', 'lib/policy.js', 'lib/llmsconfig.js', 'lib/diff.js']) assert.equal((await call('GET', `/admin/plugins/geo/${f}`, { noAuth: true })).status, 200, f)
  assert.equal((await call('GET', '/admin/plugins/geo/..%2fserver%2fengine.js', { noAuth: true })).status, 404) // server code is not served
  assert.equal((await call('GET', '/admin/plugins/geo/%E0%A4%A.js', { noAuth: true })).status, 404) // a malformed escape names no file (not a 500)
})

test('0.121: plugin routes answer wrong calls with a next step', async () => {
  const hint = async (path: string, opts: { noAuth?: boolean; method?: string } = {}) => {
    const r = await call(opts.method ?? 'GET', path, { noAuth: opts.noAuth })
    return { status: r.status, code: r.json?.error?.code, hint: r.json?.error?.hint ?? '' }
  }
  // Anonymous on a route that needs a token: which permission to send.
  let r = await hint(`/plugins/geo/${pid}/audit`, { noAuth: true })
  assert.equal(r.status, 401)
  assert.match(r.hint, /content:read/)
  // A wrong project id, an unknown plugin, an unknown plugin route, an unknown job: where to look.
  r = await hint('/plugins/geo/nope/llms.txt', { noAuth: true })
  assert.equal(r.status, 404)
  assert.match(r.hint, /\/plugins\/geo\/<project>\//)
  r = await hint(`/plugins/nope/${pid}/x`)
  assert.match(r.hint, /\/v1\/plugins\/catalog/)
  r = await hint(`/plugins/geo/${pid}/nope`)
  assert.match(r.hint, /provides\.routes/)
  r = await hint(`/v1/projects/${pid}/plugins/geo/jobs/job_none`, { method: 'DELETE' })
  assert.equal(r.status, 404)
  assert.match(r.hint, /\/plugins\/geo\/jobs lists the jobs/)
  // A plugin that is off in the project: how to turn it on.
  assert.equal((await call('PATCH', `/v1/projects/${pid}/plugins`, { body: { plugins: { geo: false }, force: true } })).status, 200)
  try {
    r = await hint(`/plugins/geo/${pid}/llms.txt`, { noAuth: true })
    assert.equal(r.code, 'plugin_disabled')
    assert.match(r.hint, /update_settings/)
  } finally {
    await call('PATCH', `/v1/projects/${pid}/plugins`, { body: { plugins: { geo: true } } })
  }
})
