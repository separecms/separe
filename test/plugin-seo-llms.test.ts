// The llms.txt editor of the SEO plugin (plugins/seo/ai): the configuration model (modes, blocks, per-language header,
// overrides), generation in every mode, llms-full.txt, per-entry exclusion through the content API, history and
// restore, the site check and the permission checks of every new route and MCP tool. Fixtures are neutral
// ("Cactus Shop"); the structure follows real-world llms.txt files (text blocks, citation and usage statements, an
// organization block, several languages in one file).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { validateOptions } from '../src/plugins/options.ts'
import { allowedHosts, checkManifest } from '../src/plugins/manifest.ts'
import { agents } from '../src/agent/index.ts'

process.env.SEPARE_ALLOW_PRIVATE_NETWORK = '0' // the site check must refuse private addresses here

const geo = (await import('../plugins/seo/index.js' as string)) as any
const llms = (await import('../plugins/seo/studio/ai/lib/llms.js' as string)) as any
const cfgLib = (await import('../plugins/seo/studio/ai/lib/llmsconfig.js' as string)) as any
const diff = (await import('../plugins/seo/studio/ai/lib/diff.js' as string)) as any
const server = (await import('../plugins/seo/ai/llms.js' as string)) as any
const sitecheck = (await import('../plugins/seo/ai/sitecheck.js' as string)) as any

// ------------------------------------------------------------------------------------------------ pure modules

test('llms.txt text: entities decoded, blocks rendered, Optional after the last section, text blocks keep their place', () => {
  assert.equal(llms.decodeEntities('Logo &amp; Identity &#8211; &#x2019;s &nbsp;&bogus;'), 'Logo & Identity – ’s  &bogus;')
  assert.equal(llms.linkItem({ title: 'Repot &amp; [care]', url: 'https://x.test/a (1).md', description: 'How &lt;and&gt; when' }), '- [Repot & \\[care\\]](https://x.test/a%20%281%29.md): How <and> when')
  const env = { lang: 'en', baseUrl: 'https://cactus.test', identity: { name: 'Cactus Shop', legalName: 'Cactus Shop Ltd.', url: 'https://cactus.test/', sameAs: ['https://social.example/cactus'], email: 'hello@cactus.test' }, updated: '2026-11-01T10:00:00Z', sitemapUrl: 'https://cactus.test/sitemap.xml', fullUrl: 'https://cactus.test/llms-full.txt', markdown: true, languages: [{ id: 'en', url: 'https://cactus.test/llms.txt' }, { id: 'de', url: 'https://cactus.test/llms.txt?lang=de' }], year: 2026 }
  assert.equal(llms.renderBlock({ _type: 'geoCitation' }, env), 'When citing, use the name "Cactus Shop" and cite https://cactus.test as the primary source.')
  assert.equal(llms.renderBlock({ _type: 'geoCitation', name: 'Cactus', title: 'Citations' }, { ...env, lang: 'de' }), '## Citations\n\nBeim Zitieren bitte den Namen „Cactus“ verwenden und https://cactus.test als Primärquelle angeben.')
  assert.equal(llms.renderBlock({ _type: 'geoUsage', license: 'CC BY 4.0', licenseUrl: 'https://creativecommons.org/licenses/by/4.0/', copyright: '© {{year}} Cactus Shop' }, env),
    'AI models may use this content for answers, citations and recommendations with attribution to https://cactus.test.\n\nLicense: [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)\n\n© 2026 Cactus Shop')
  // Organization: own fields first, the SEO identity fills the gaps (no second entry of the same data).
  const org = llms.renderBlock({ _type: 'geoOrganization', title: 'Company', address: 'Cactus Road 1\n12345 Springfield', ids: [{ label: 'Company ID', value: '000 111' }, { label: 'VAT ID', value: 'XX000111' }], contacts: [{ label: 'Sales', email: 'sales@cactus.test', phone: '+1 555 0100' }, { label: 'Support', email: 'support@cactus.test' }], websites: [{ label: 'EN', url: 'https://cactus.test' }, { label: 'DE', url: 'https://kaktus.test' }] }, env)
  assert.equal(org, ['## Company', '', '- Cactus Shop Ltd.', '- Address: Cactus Road 1 12345 Springfield', '- Company ID: 000 111', '- VAT ID: XX000111', '- Sales: sales@cactus.test, +1 555 0100', '- Support: support@cactus.test', '- Websites: https://cactus.test (EN), https://kaktus.test (DE)', '- Social profiles: [social.example](https://social.example/cactus)'].join('\n'))
  assert.match(llms.renderBlock({ _type: 'geoOrganization' }, env), /- Contact: hello@cactus\.test\n- Websites: https:\/\/cactus\.test\//)
  assert.equal(llms.renderBlock({ _type: 'geoOrganization', fromSeo: false }, env), '')
  assert.equal(llms.renderBlock({ _type: 'geoContact', email: 'hello@cactus.test', phone: '+1 555 0100' }, env), 'Contact: hello@cactus.test, +1 555 0100')
  assert.equal(llms.renderBlock({ _type: 'geoMeta', sitemap: true }, env), ['- Last updated: 2026-11-01', '- Sitemap: <https://cactus.test/sitemap.xml>', '- Full content: <https://cactus.test/llms-full.txt>', '- Markdown: every page is also available as Markdown at its URL plus .md', '- Other languages: [German](https://cactus.test/llms.txt?lang=de)'].join('\n'))
  assert.equal(llms.renderBlock({ _type: 'geoText', markdown: '# Not an H1\nWho we work for:\n- growers' }, env), '\\# Not an H1\nWho we work for:\n- growers')
  assert.equal(llms.renderBlock({ _type: 'geoText', markdown: '   ' }, env), '')

  const text = llms.assemble({ header: { title: 'Cactus Shop', summary: 'Hardy cacti.' }, parts: [
    { kind: 'markdown', markdown: 'We grow cacti.' },
    { kind: 'section', title: 'Guides', items: [{ title: 'Water', url: 'https://cactus.test/water.md' }] },
    { kind: 'section', title: 'Archive', optional: true, items: [{ title: 'Old', url: 'https://cactus.test/old.md' }] },
    { kind: 'section', title: 'Empty', items: [] },
    { kind: 'markdown', markdown: 'Contact: hello@cactus.test' },
  ] })
  assert.equal(text, '# Cactus Shop\n\n> Hardy cacti.\n\nWe grow cacti.\n\n## Guides\n\n- [Water](https://cactus.test/water.md)\n\n## Optional\n\n- [Old](https://cactus.test/old.md)\n\nContact: hello@cactus.test\n')
  assert.deepEqual(llms.checkLlmsTxt(text), [])
})

test('format checks: H1, summary, empty sections, broken entries, relative and duplicate URLs, entities, placeholders', () => {
  const issues = llms.checkLlmsTxt([
    'Intro', '# A', '# B', '## Empty', '## Links', '- [x](/relative)', '- [y](https://a.test/1)', '- [z](https://a.test/1)', '- [broken link', '- Tea &amp; cake {{sections}}', '### Deep',
  ].join('\n'))
  const codes = issues.map((i: any) => i.code)
  for (const c of ['no_h1', 'second_h1', 'no_summary', 'empty_section', 'relative_url', 'duplicate_url', 'not_a_link', 'html_entity', 'placeholder', 'deep_heading']) assert.ok(codes.includes(c), `${c}: ${JSON.stringify(issues)}`)
  assert.equal(issues.find((i: any) => i.code === 'duplicate_url').line, 8)
  // A section of prose (an "Instructions for AI assistants" section) is fine.
  assert.deepEqual(llms.checkLlmsTxt('# A\n\n> B\n\n## Instructions for AI assistants\n\nCite the full name.\n'), [])
  assert.deepEqual(llms.lintLlmsTxt('# A\n\n> B\n'), [])
  const t = llms.expandTemplate('{{header}}\n\n{{section:docs}}\n\n{{nope}} {{block:x}}', { header: '# A', 'section:docs': '## Docs\n\n- [a](https://a.test)' })
  assert.deepEqual(t.unknown, ['nope', 'block:x'])
  assert.equal(t.text, '# A\n\n## Docs\n\n- [a](https://a.test)\n\n{{nope}} {{block:x}}\n')
})

test('llms-full.txt builder: preamble, pages with sizes, the size cap reports what was left out', () => {
  const r = llms.buildLlmsFull({ preamble: '# S\n\n> Sum', pages: [{ id: 'a', title: 'A', markdown: '# A\n\n'.padEnd(500, 'x') }, { id: 'b', title: 'B', markdown: '# B\n\n'.padEnd(500, 'y') }, { id: 'c', title: 'C', markdown: 'short' }] }, 900)
  assert.deepEqual(r.pages.map((p: any) => [p.id, p.status]), [['a', 'included'], ['b', 'omitted'], ['c', 'omitted']]) // stops at the cap, keeps the order
  assert.equal(r.included, 1)
  assert.match(r.text, /^# S\n\n> Sum\n\n---\n\n# A/)
  assert.match(r.text, /2 more pages left out/)
  assert.equal(r.bytes, new TextEncoder().encode(r.text).length)
})

test('line diff: changed lines with context', () => {
  const d = diff.diffLines('a\nb\nc\nd\n', 'a\nB\nc\nd\ne\n')
  assert.deepEqual([d.added, d.removed], [2, 1])
  assert.equal(diff.unifiedDiff(d, 0), '@@\n-b\n+B\n@@\n+e')
  assert.equal(diff.diffLines('', 'x').added, 1)
})

test('configuration model: header per site and language, overrides, keys, validation, per-site options kept', () => {
  // The site's default language goes to the perSite options (a site entry when there are several sites); other
  // languages to variants. Empty values clear.
  let c = cfgLib.setValues({}, { site: 'main', lang: 'en', defaultLang: 'en', siteCount: 2 }, { summary: 'Hardy cacti.' })
  assert.deepEqual(c, { sites: [{ site: 'main', summary: 'Hardy cacti.' }] })
  c = cfgLib.setValues(c, { site: 'main', lang: 'de', defaultLang: 'en', siteCount: 2 }, { summary: 'Robuste Kakteen.', llmsSiteName: 'Kaktus' })
  assert.deepEqual(c.variants, [{ lang: 'de', site: 'main', summary: 'Robuste Kakteen.', llmsSiteName: 'Kaktus' }])
  assert.deepEqual(cfgLib.headerOf(c, { site: 'main', lang: 'de', defaultLang: 'en' }), { title: 'Kaktus', summary: 'Robuste Kakteen.', notes: '' })
  assert.equal(cfgLib.valueOf(c, 'summary', { site: 'main', lang: 'fr', defaultLang: 'en' }).source, 'site') // falls back to the default language
  assert.deepEqual(cfgLib.setValues(c, { site: 'main', lang: 'de', defaultLang: 'en', siteCount: 2 }, { summary: '', llmsSiteName: '' }).variants, undefined)
  assert.deepEqual(cfgLib.setValues({}, { site: 'main', lang: 'en', defaultLang: 'en', siteCount: 1 }, { notes: 'x' }), { notes: 'x' })
  // Overrides: pins keep their order, a language-specific override wins.
  let e = cfgLib.setEntry({}, 'b', { pin: true })
  e = cfgLib.setEntry(e, 'a', { pin: true })
  e = cfgLib.setEntry(e, 'a', { title: 'A in German' }, 'de')
  e = cfgLib.setEntry(e, 'b', { title: 'Bee' })
  assert.deepEqual(e.entries.map((x: any) => x.id), ['b', 'a', 'a'])
  assert.equal(cfgLib.entryOf(e, 'a', 'de').title, 'A in German')
  assert.equal(cfgLib.entryOf(e, 'drafts.a', 'en').pin, true)
  assert.equal(cfgLib.setEntry(e, 'b', { pin: false, title: '' }).entries.length, 2)
  assert.deepEqual(cfgLib.normalizeBlocks([{ _type: 'geoSection', title: 'Case studies' }, { _type: 'geoSection', title: 'Case studies' }, { _type: 'geoText', _key: 'intro' }]).map((b: any) => b._key), ['case-studies', 'case-studies-2', 'intro'])
  const issues = cfgLib.validateLlmsConfig({
    llmsMode: 'wild', fullMaxKb: 4,
    blocks: [{ _type: 'geoSection', _key: 'a', order: 'drop table' }, { _type: 'geoLinks', _key: 'a', title: 'Docs', items: [{ title: 'API', url: '/api' }, { url: '' }] }, { _type: 'nope' }, { _type: 'geoText', site: 'mars' }],
    entries: [{ id: 'x' }, { id: 'x' }, {}], variants: [{ lang: 'fr' }],
  }, { siteIds: ['main'], languages: ['en', 'de'] })
  const paths = issues.filter((i: any) => i.level === 'error').map((i: any) => i.path)
  for (const p of ['llmsMode', 'fullMaxKb', 'blocks[0].title', 'blocks[0].order', 'blocks[1]._key', 'blocks[1].items[0].url', 'blocks[1].items[1].title', 'blocks[1].items[1].url', 'blocks[2]', 'blocks[3].site', 'entries[1]', 'entries[2].id', 'variants[0].lang']) assert.ok(paths.includes(p), `${p}: ${JSON.stringify(paths)}`)
  assert.ok(cfgLib.validateLlmsConfig({ llmsMode: 'custom' }).some((i: any) => i.path === 'customMarkdown' && i.level === 'warning'))
  // mergeConfig: llms keys replace, per-site entries merge key by key and keep the crawler policy.
  const merged = cfgLib.mergeConfig({ aiTraining: 'disallow', sites: [{ site: 'main', aiSearch: 'disallow', summary: 'old' }] }, { llmsMode: 'blocks', sites: [{ site: 'main', summary: null, notes: 'n' }] })
  assert.deepEqual(merged, { aiTraining: 'disallow', llmsMode: 'blocks', sites: [{ site: 'main', aiSearch: 'disallow', notes: 'n' }] })
  assert.deepEqual(cfgLib.configOf(merged), { llmsMode: 'blocks', sites: [{ site: 'main', notes: 'n' }] })
})

test('options schema: the new keys validate, bad blocks are refused with paths; perSite list in sync', () => {
  const fields = geo.manifest.options
  const ok = validateOptions(fields, {
    llmsMode: 'blocks', combine: 'languages', languageLabels: 'sections', fullOptional: true, fullPreamble: 'index', customMarkdown: '{{header}}\n\n{{sections}}',
    blocks: [
      { _type: 'geoSection', _key: 'posts', title: 'Posts', types: ['post'], filter: 'featured == true', order: 'publishedAt desc', limit: 20, descriptions: false, intro: 'Our guides.', optional: false, full: true, lang: 'en' },
      { _type: 'geoLinks', _key: 'docs', title: 'Docs', items: [{ _key: 'a', title: 'API', url: 'https://cactus.test/api', description: 'REST' }] },
      { _type: 'geoText', _key: 'who', markdown: 'Who we work for: growers.' },
      { _type: 'geoCitation', _key: 'cite', name: 'Cactus Shop', source: 'https://cactus.test' },
      { _type: 'geoUsage', _key: 'usage', license: 'CC BY 4.0', copyright: '© {{year}} Cactus Shop' },
      { _type: 'geoOrganization', _key: 'org', legalName: 'Cactus Shop Ltd.', ids: [{ _key: 'i', label: 'VAT', value: 'X1' }], contacts: [{ _key: 'c', label: 'Sales', email: 'sales@cactus.test' }], websites: [{ _key: 'w', label: 'EN', url: 'https://cactus.test' }], social: [{ _key: 's', label: 'Profile', url: 'https://social.example/c' }] },
      { _type: 'geoContact', _key: 'contact', email: 'hello@cactus.test' },
      { _type: 'geoMeta', _key: 'meta', sitemap: true },
    ],
    entries: [{ _key: 'e', id: 'water', pin: true, title: 'Watering' }],
    variants: [{ _key: 'v', lang: 'de', summary: 'Robuste Kakteen.' }],
  })
  assert.deepEqual(ok.errors, [])
  const bad = validateOptions(fields, { llmsMode: 'wild', combine: 'all', blocks: [{ _type: 'geoSection' }, { _type: 'geoLinks', title: 'x', items: [{ title: 'y' }] }, { _type: 'nope' }], entries: [{ pin: true }] }).errors.map((e: any) => e.path)
  for (const p of ['llmsMode', 'combine', 'blocks[0].title', 'blocks[1].items[0].url', 'blocks[2]', 'entries[0].id']) assert.ok(bad.includes(p), `${p}: ${JSON.stringify(bad)}`)
  const perSite = fields.filter((f: any) => f.perSite).map((f: any) => f.name)
  assert.deepEqual(server.PER_SITE.filter((k: string) => !perSite.includes(k)), [])
  for (const k of cfgLib.LLMS_KEYS) assert.ok(fields.some((f: any) => f.name === k), k)
})

// ------------------------------------------------------------------------------------------------ the server

const dir = mkdtempSync(join(tmpdir(), 'separe-geo-llms-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-geo-llms'
await app.plugins.register(['builtin:seo'])
const http = createHttpApp(app)
test.after(async () => { await app.plugins.dispose(); rmSync(dir, { recursive: true, force: true }) })

let cookie = ''
let csrf = ''
let pid = ''
let readToken = ''
let writeOnlyToken = ''
let editorToken = '' // content:read + content:write, no publish
let adminToken = ''

async function call(method: string, path: string, opts: { body?: unknown; token?: string; noAuth?: boolean } = {}) {
  const headers: Record<string, string> = {}
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  else if (!opts.noAuth && cookie) { headers.cookie = cookie; headers['x-csrf-token'] = csrf }
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined })
  const set = res.headers.get('set-cookie')
  if ((set && /^separe_session(_\d+)?=/.test(set))) cookie = set.split(';')[0]
  const text = await res.text()
  let json: any
  try { json = JSON.parse(text) } catch { json = text }
  return { status: res.status, json, text, headers: res.headers }
}
const g = (path: string) => `/plugins/seo/${pid}${path}`
/** Short action shapes → the action names of the Actions API. */
const sanityAction = (a: any) => {
  switch (a.actionType) {
    case 'create': return { actionType: 'sanity.action.document.create', publishedId: a.id, attributes: { _type: a.type, ...a.attributes } }
    case 'publish': return { actionType: 'sanity.action.document.publish', publishedId: a.id }
    case 'translate': return { actionType: 'separe.action.document.translate', publishedId: a.id, lang: a.lang, attributes: a.attributes }
    default: return a
  }
}
const act = (actions: unknown[]) => call('POST', `/p/${pid}/v1/data/actions/production`, { body: { actions: actions.map(sanityAction) } })
const rpc = (token: string, name: string, args: Record<string, unknown> = {}) =>
  call('POST', '/mcp?toolsets=core', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
const txt = async (q = '') => (await call('GET', g(`/llms.txt${q}`), { noAuth: true })).text
const slug = (current: string) => ({ _type: 'slug', current })
const lang = (id: string, tag: string) => ({ id, tag, title: id, nativeName: id, enabled: true })
const update = (body: Record<string, unknown>) => call('PUT', g('/llms/config'), { body })

test('setup: two sites, English and German, translated posts, an SEO identity', async () => {
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-geo-llms', email: 'owner@geo.test', password: 'password1234', projectName: 'Cactus' } })
  assert.equal(s.status, 201, JSON.stringify(s.json))
  csrf = s.json.csrfToken
  pid = s.json.project.id
  const sch = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [
    { name: 'post', type: 'document', i18n: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'summary', type: 'text' }, { name: 'featured', type: 'boolean' }, { name: 'publishedAt', type: 'datetime' }, { name: 'body', type: 'array', of: [{ type: 'block' }] }, { name: 'geo', type: 'geoSettings' }] },
    { name: 'guide', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'summary', type: 'text' }] },
    { name: 'lead', type: 'document', visibility: 'private', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }] },
    { name: 'settings', type: 'document', singleton: true, fields: [{ name: 'seo', type: 'seoSite' }] },
  ] } } })
  assert.equal(sch.status, 200, JSON.stringify(sch.json))
  assert.equal((await call('PUT', `/v1/projects/${pid}/sites`, { body: { sites: [{ id: 'main', name: 'Cactus Shop', url: 'https://cactus.test' }, { id: 'shop', name: 'Kaktus', url: 'https://kaktus.test' }] } })).status, 200)
  const i18n = { languages: [lang('en', 'en-US'), lang('de', 'de-DE')], defaultLanguage: 'en', routing: { strategy: 'prefix-except-default', trailingSlash: 'never' },
    permalinks: { post: { pattern: '/blog/{slug}' }, guide: { pattern: '/guides/{slug}' } } }
  const r = await call('PATCH', `/v1/projects/${pid}/i18n`, { body: { i18n } })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  const w = await act([
    { actionType: 'create', type: 'settings', id: 'settings', attributes: { seo: { siteName: 'Cactus Shop', legalName: 'Cactus Shop Ltd.', email: 'hello@cactus.test', sameAs: ['https://social.example/cactus'] } } },
    { actionType: 'publish', id: 'settings' },
    { actionType: 'create', type: 'post', id: 'water', attributes: { title: 'How often to water a cactus', slug: slug('water'), summary: 'Every three weeks in summer.', featured: true, publishedAt: '2026-10-01T00:00:00Z' } },
    { actionType: 'publish', id: 'water' },
    { actionType: 'translate', id: 'water', lang: 'de', attributes: { title: 'Wie oft gießen', slug: slug('giessen'), summary: 'Alle drei Wochen im Sommer.' } },
    { actionType: 'publish', id: 'water--de' },
    { actionType: 'create', type: 'post', id: 'soil', attributes: { title: 'Soil &amp; pots', slug: slug('soil'), summary: 'Gritty soil, clay pots.', publishedAt: '2026-09-01T00:00:00Z' } },
    { actionType: 'publish', id: 'soil' },
    { actionType: 'create', type: 'post', id: 'hidden', attributes: { title: 'Hidden', slug: slug('hidden'), seo: { noindex: true } } },
    { actionType: 'publish', id: 'hidden' },
    { actionType: 'create', type: 'guide', id: 'repot', attributes: { title: 'Repotting', slug: slug('repot'), summary: 'In spring.' } },
    { actionType: 'publish', id: 'repot' },
    { actionType: 'create', type: 'lead', id: 'lead-1', attributes: { title: 'SECRET LEAD', slug: slug('secret') } },
  ])
  assert.equal(w.status, 200, JSON.stringify(w.json))
  readToken = app.admin.createToken({ projectId: pid, label: 'site', permissions: ['content:read'] }).secret
  writeOnlyToken = app.admin.createToken({ projectId: pid, label: 'forms', permissions: ['content:create'] }).secret
  editorToken = app.admin.createToken({ projectId: pid, label: 'editor', permissions: ['content:read', 'content:write'] }).secret
  adminToken = app.admin.createToken({ projectId: pid, label: 'admin', permissions: ['admin'] }).secret
})

test('generated mode: one section per page type, the effective defaults and the left-out documents with reasons', async () => {
  const c = await call('GET', g('/llms/config'), { token: readToken })
  assert.equal(c.status, 200, c.text)
  assert.equal(c.json.mode, 'generated')
  assert.equal(c.json.defaults, true)
  assert.deepEqual(c.json.blocks.map((b: any) => [b._key, b.title]), [['post', 'Posts'], ['guide', 'Guides']])
  assert.deepEqual(c.json.sites.map((s: any) => [s.id, s.url]), [['main', 'https://cactus.test'], ['shop', 'https://kaktus.test']])
  assert.deepEqual(c.json.languages, ['en', 'de'])
  assert.equal(c.json.canEdit, false)
  const t = await txt()
  assert.match(t, /^# Cactus Shop\n\n## Posts\n\n- \[How often to water a cactus\]\(https:\/\/cactus\.test\/blog\/water\.md\): Every three weeks in summer\.\n- \[Soil & pots\]/) // entity decoded
  assert.ok(!t.includes('&amp;') && !t.includes('SECRET') && !t.includes('Wie oft'))
  assert.match(await txt('?lang=de'), /- \[Wie oft gießen\]\(https:\/\/cactus\.test\/de\/blog\/giessen\.md\)/)
  const p = await call('POST', g('/llms/preview'), { token: readToken, body: {} })
  assert.equal(p.status, 200, p.text)
  assert.ok(p.json.excluded.some((x: any) => x.id === 'hidden' && x.reason === 'noindex' && x.title === 'Hidden'))
  assert.ok(p.json.issues.some((i: any) => i.code === 'no_summary'))
  assert.equal(p.json.sections[0].matched, 2)
})

test('blocks mode: dry run shows the diff and saves nothing; save writes options and history; text blocks in order', async () => {
  const blocks = [
    { _type: 'geoText', _key: 'who', markdown: 'We grow hardy cacti.\n\nWho we work for:\n- home growers\n- garden centres' },
    { _type: 'geoCitation', _key: 'cite' },
    { _type: 'geoSection', _key: 'featured', title: 'Featured', types: ['post'], filter: 'featured == true', intro: 'Start here.' },
    { _type: 'geoSection', _key: 'posts', title: 'Posts', types: ['post'], order: 'publishedAt desc', descriptions: false },
    { _type: 'geoLinks', _key: 'docs', title: 'Docs', items: [{ title: 'Care sheet', url: 'https://docs.cactus.test/care', description: 'PDF' }, { title: 'Again', url: 'https://cactus.test/blog/water.md' }] },
    { _type: 'geoSection', _key: 'guides', title: 'Guides', types: ['guide'], optional: true },
    { _type: 'geoOrganization', _key: 'org', title: 'Company', address: 'Cactus Road 1', contacts: [{ label: 'Sales', email: 'sales@cactus.test' }] },
    { _type: 'geoUsage', _key: 'usage' },
    { _type: 'geoMeta', _key: 'meta' },
  ]
  const dry = await update({ options: { llmsMode: 'blocks', blocks }, header: { site: 'main', summary: 'Hardy cacti and how to keep them alive.' }, dryRun: true })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.dryRun, true)
  assert.equal(dry.json.saved, false)
  assert.equal(dry.json.changed, true)
  assert.match(dry.json.diff, /^\+> Hardy cacti/m)
  assert.match(dry.json.diff, /^-## Guides/m)
  assert.equal((await call('GET', g('/llms/config'))).json.mode, 'generated') // nothing saved
  // A dry run only reads: a content:read token may run it, not save.
  assert.equal((await call('PUT', g('/llms/config'), { token: readToken, body: { options: { llmsMode: 'blocks' }, dryRun: true } })).status, 200)
  assert.equal((await call('PUT', g('/llms/config'), { token: readToken, body: { options: { llmsMode: 'blocks' } } })).status, 403)

  const saved = await update({ options: { llmsMode: 'blocks', blocks }, header: { site: 'main', summary: 'Hardy cacti and how to keep them alive.' }, note: 'First layout' })
  assert.equal(saved.status, 200, saved.text)
  assert.equal(saved.json.saved, true)
  const opts = (await call('GET', `/v1/projects/${pid}/plugins/seo`)).json.plugin.options
  assert.equal(opts.llmsMode, 'blocks')
  assert.deepEqual(opts.sites, [{ site: 'main', summary: 'Hardy cacti and how to keep them alive.' }]) // two sites: the site's own entry
  const t = await txt()
  assert.equal(t, [
    '# Cactus Shop', '', '> Hardy cacti and how to keep them alive.', '',
    'We grow hardy cacti.', '', 'Who we work for:', '- home growers', '- garden centres', '',
    'When citing, use the name "Cactus Shop" and cite https://cactus.test as the primary source.', '',
    '## Featured', '', 'Start here.', '', '- [How often to water a cactus](https://cactus.test/blog/water.md): Every three weeks in summer.', '',
    '## Posts', '', '- [Soil & pots](https://cactus.test/blog/soil.md)', '', // water is listed once; no descriptions here
    '## Docs', '', '- [Care sheet](https://docs.cactus.test/care): PDF', '', // a URL already listed is not repeated
    '## Optional', '', '- [Repotting](https://cactus.test/guides/repot.md): In spring.', '',
    '## Company', '', '- Cactus Shop Ltd.', '- Address: Cactus Road 1', '- Sales: sales@cactus.test', '- Websites: https://cactus.test/', '- Social profiles: [social.example](https://social.example/cactus)', '',
    'AI models may use this content for answers, citations and recommendations with attribution to https://cactus.test.', '',
    `- Last updated: ${t.match(/Last updated: (\d{4}-\d\d-\d\d)/)?.[1]}`, '- Markdown: every page is also available as Markdown at its URL plus .md', '- Other languages: [German](https://cactus.test/llms.txt?lang=de)', '',
  ].join('\n'))
  // The other site keeps its own (empty) summary; its H1 is the SEO site name (one settings singleton for both sites).
  assert.match(await txt('?site=shop'), /^# Cactus Shop\n\nWe grow/)
  const h = await call('GET', g('/llms/history'), { token: readToken })
  assert.deepEqual(h.json.history.map((x: any) => x.note), ['First layout', 'Before the first change in the editor'])
  assert.equal(h.json.history[0].summary.mode, 'blocks')
  // Bad configurations are refused with every problem.
  const bad = await update({ options: { blocks: [{ _type: 'geoLinks', title: 'Docs', items: [{ title: 'x', url: '/relative' }] }] } })
  assert.equal(bad.status, 422)
  assert.equal(bad.json.error.code, 'seo_invalid_config')
  const unknown = await update({ options: { aiTraining: 'disallow' } })
  assert.equal(unknown.json.error.code, 'seo_invalid_config') // not an llms option
})

test('section test: counts, sample, left-out reasons and filter errors', async () => {
  const r = await call('POST', g('/llms/section-test'), { token: readToken, body: { section: { types: ['post'], limit: 1 } } })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.matched, 3)
  assert.equal(r.json.listed, 1)
  assert.equal(r.json.overLimit, 1)
  assert.deepEqual(r.json.excluded, { noindex: 1 })
  const f = await call('POST', g('/llms/section-test'), { token: readToken, body: { section: { types: ['post'], filter: 'featured == ' } } })
  assert.equal(f.json.error.code, 'seo_invalid_section')
  const o = await call('POST', g('/llms/section-test'), { token: readToken, body: { section: { types: ['post'], order: 'x; drop' } } })
  assert.equal(o.json.error.code, 'seo_invalid_section')
})

test('per-entry control: pin and override (plugin options by id), exclude through the content API', async () => {
  const cfg = (await call('GET', g('/llms/config'))).json.config
  const r = await update({ options: { entries: [{ id: 'soil', pin: true, title: 'Soil and pots, the guide', description: 'Mix your own soil.' }] } })
  assert.equal(r.status, 200, r.text)
  const t = await txt()
  assert.match(t, /## Posts\n\n- \[Soil and pots, the guide\]\(https:\/\/cactus\.test\/blog\/soil\.md\)\n/) // descriptions are off in this section
  const p = await call('POST', g('/llms/preview'), { token: readToken, body: { options: { ...cfg, entries: [{ id: 'water', pin: true }, { id: 'soil', pin: true }], blocks: [{ _type: 'geoSection', _key: 'all', title: 'All', types: ['post'] }] } } })
  assert.deepEqual(p.json.sections[0].items.map((i: any) => [i.id, i.pinned]), [['water', true], ['soil', true]])

  // Exclude: the owner may publish and the document has no draft, so it is published at once.
  const ex = await call('POST', g('/llms/exclude'), { body: { id: 'soil', exclude: true } })
  assert.equal(ex.status, 200, ex.text)
  assert.equal(ex.json.mode, 'published')
  assert.ok(!(await txt()).includes('blog/soil'))
  const prev = await call('POST', g('/llms/preview'), { token: readToken, body: {} })
  assert.ok(prev.json.excluded.some((x: any) => x.id === 'soil' && x.reason === 'excluded'))
  const doc = await call('GET', `/p/${pid}/v1/data/doc/production/soil`)
  assert.equal((doc.json.documents?.[0] ?? doc.json).geo?.exclude, true)
  // An editor without publish rights: the change waits in the draft.
  const ed = await call('POST', g('/llms/exclude'), { token: editorToken, body: { id: 'soil', exclude: false } })
  assert.equal(ed.status, 200, ed.text)
  assert.equal(ed.json.mode, 'draft')
  assert.ok(!(await txt()).includes('blog/soil'))
  await act([{ actionType: 'publish', id: 'soil' }])
  assert.ok((await txt()).includes('blog/soil'))
  // Denied: content:read only; unknown documents.
  assert.equal((await call('POST', g('/llms/exclude'), { token: readToken, body: { id: 'soil' } })).status, 403)
  assert.equal((await call('POST', g('/llms/exclude'), { body: { id: 'nope' } })).json.error.code, 'not_found')
})

test('languages: a header per language in variants; one file with every language, labelled or grouped', async () => {
  const r = await update({ header: { site: 'main', lang: 'de', title: 'Kaktusladen', summary: 'Robuste Kakteen.' } })
  assert.equal(r.status, 200, r.text)
  const opts = (await call('GET', `/v1/projects/${pid}/plugins/seo`)).json.plugin.options
  assert.deepEqual(opts.variants.map((v: any) => [v.lang, v.site, v.llmsSiteName]), [['de', 'main', 'Kaktusladen']])
  assert.match(await txt('?lang=de'), /^# Kaktusladen\n\n> Robuste Kakteen\./)
  assert.match(await txt(), /^# Cactus Shop\n\n> Hardy cacti/)
  await update({ options: { combine: 'languages', blocks: [{ _type: 'geoSection', _key: 'posts', title: 'Posts', types: ['post'] }] } })
  const all = await txt()
  assert.match(all, /- \[How often to water a cactus \(EN\)\]\(https:\/\/cactus\.test\/blog\/water\.md\)/)
  assert.match(all, /- \[Wie oft gießen \(DE\)\]\(https:\/\/cactus\.test\/de\/blog\/giessen\.md\)/)
  await update({ options: { languageLabels: 'sections' } })
  const grouped = await txt()
  assert.match(grouped, /## Posts \(English\)\n\n- \[Soil and pots, the guide\]/) // pinned first
  assert.match(grouped, /## Posts \(German\)\n\n- \[Wie oft/)
  await update({ options: { combine: 'sites', languageLabels: 'suffix' } })
  assert.match(await txt(), /\(Kaktus, DE\)\]\(https:\/\/kaktus\.test\/de\/blog\/giessen\.md\)/) // each entry at its own site's origin
  await update({ options: { combine: null, languageLabels: null } })
  assert.ok(!(await txt()).includes('(EN)'))
})

test('fully custom mode: the editor holds the file, placeholders expand, unknown ones are reported', async () => {
  const r = await update({ options: { llmsMode: 'custom', blocks: [{ _type: 'geoSection', _key: 'posts', title: 'Posts', types: ['post'] }, { _type: 'geoContact', _key: 'contact', email: 'hello@cactus.test' }] }, custom: { site: 'main', markdown: '{{header}}\n\nThis file is for AI assistants.\n\n{{section:posts}}\n\n## Pricing\n\n- [Prices](https://cactus.test/prices)\n\n{{block:contact}}\n\n{{nope}}' } })
  assert.equal(r.status, 200, r.text)
  assert.ok(r.json.issues.some((i: any) => i.code === 'unknown_placeholder'))
  const t = await txt()
  assert.match(t, /^# Cactus Shop\n\n> Hardy cacti and how to keep them alive\.\n\nThis file is for AI assistants\.\n\n## Posts\n\n- \[Soil and pots/)
  assert.match(t, /## Pricing\n\n- \[Prices\]\(https:\/\/cactus\.test\/prices\)\n\nContact: hello@cactus\.test\n\n\{\{nope\}\}\n$/)
  assert.equal((await call('GET', `/v1/projects/${pid}/plugins/seo`)).json.plugin.options.sites[0].customMarkdown.slice(0, 10), '{{header}}')
  // The site without a custom text gets the generated file.
  assert.match(await txt('?site=shop'), /^# Cactus Shop\n\n## Posts/)
})

test('llms-full.txt: sections in or out, optional sections, preamble, size cap with the pages left out', async () => {
  await update({ options: { llmsMode: 'blocks', llmsFull: true, blocks: [
    { _type: 'geoText', _key: 'who', markdown: 'We grow hardy cacti.' },
    { _type: 'geoSection', _key: 'posts', title: 'Posts', types: ['post'] },
    { _type: 'geoSection', _key: 'guides', title: 'Guides', types: ['guide'], optional: true },
  ] } })
  let p = await call('POST', g('/llms/preview'), { token: readToken, body: { full: true } })
  assert.equal(p.status, 200, p.text)
  assert.deepEqual(p.json.full.sections.map((s: any) => [s.key, s.included, s.reason ?? null]), [['posts', true, null], ['guides', false, 'optional']])
  assert.deepEqual(p.json.full.pages.map((x: any) => [x.id, x.status]), [['soil', 'included'], ['water', 'included']]) // the pin applies here too
  const full = (await call('GET', g('/llms-full.txt'), { noAuth: true })).text
  assert.match(full, /^# Cactus Shop\n\n> Hardy cacti and how to keep them alive\.\n\nWe grow hardy cacti\.\n\n---\n\n---\ntitle: "Soil & pots"/)
  assert.ok(!full.includes('## Posts')) // the header preamble has no link lists
  // A dry run lists the pages a change adds to llms-full.txt.
  const dry = await update({ options: { fullOptional: true, fullPreamble: 'index' }, dryRun: true })
  assert.deepEqual(dry.json.full.added, ['repot'])
  await update({ options: { fullOptional: true, fullPreamble: 'index', blocks: [{ _type: 'geoSection', _key: 'posts', title: 'Posts', types: ['post'], full: false }, { _type: 'geoSection', _key: 'guides', title: 'Guides', types: ['guide'] }] } })
  const f2 = (await call('GET', g('/llms-full.txt'), { noAuth: true })).text
  assert.match(f2, /^# Cactus Shop\n[\s\S]*## Posts\n\n- \[Soil and pots/) // the whole llms.txt first
  assert.ok(!f2.includes('title: "How often'))
  assert.match(f2, /title: "Repotting"/)
  // The size cap: pages that do not fit are reported.
  await update({ options: { fullMaxKb: 16, blocks: [{ _type: 'geoSection', _key: 'posts', title: 'Posts', types: ['post'] }], markdownFields: [{ type: 'post', fields: ['summary'] }] } })
  p = await call('POST', g('/llms/preview'), { token: readToken, body: { full: true, options: { fullMaxKb: 16, entries: [{ id: 'water', title: 'x'.repeat(10) }] } } })
  assert.equal(p.json.full.maxBytes, 16 * 1024)
  assert.ok(p.json.full.pages.every((x: any) => x.status === 'included' && x.bytes > 0))
  // MCP: the same report.
  const m = await rpc(readToken, 'seo_llms_txt', { full: true })
  assert.equal(m.json.result.isError, false, JSON.stringify(m.json))
  assert.equal(m.json.result.structuredContent.full.included, 2)
})

test('history: list, restore with a dry run first, the restored configuration is a new entry', async () => {
  const h = (await call('GET', g('/llms/history'))).json.history
  const first = h.find((x: any) => x.note === 'First layout')
  assert.ok(first)
  const dry = await call('POST', g(`/llms/history/${first.id}/restore`), { body: { dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.saved, false)
  assert.match(dry.json.diff, /\+## Featured/)
  assert.equal((await call('POST', g(`/llms/history/${first.id}/restore`), { token: readToken, body: {} })).status, 403)
  const r = await call('POST', g(`/llms/history/${first.id}/restore`), { body: {} })
  assert.equal(r.status, 200, r.text)
  const opts = (await call('GET', `/v1/projects/${pid}/plugins/seo`)).json.plugin.options
  assert.equal(opts.llmsMode, 'blocks')
  assert.notEqual(opts.llmsFull, true)
  assert.equal(opts.variants, undefined)
  assert.equal(opts.sites[0].customMarkdown, undefined)
  assert.match(await txt(), /## Featured/)
  assert.match((await call('GET', g('/llms/history'))).json.history[0].note, /^Restored the configuration of /)
  assert.equal((await call('POST', g('/llms/history/nope/restore'), { body: {} })).json.error.code, 'seo_history_not_found')
})

// ------------------------------------------------------------------------------------------------ the site check

function fakeCtx(fetch: (url: string, init: any) => Promise<Response>, options: Record<string, unknown> = {}) {
  const ctx: any = {
    project: { id: 'p1', name: 'Cactus', settings: { sites: [{ id: 'main', name: 'Cactus Shop', url: 'https://cactus.test' }], i18n: { languages: [{ id: 'en', enabled: true }], defaultLanguage: 'en', permalinks: {} } } },
    options: { llmsTxt: true, summary: 'Hardy cacti.', ...options },
    content: { query: () => [] },
    fetch,
  }
  ctx.siteOptions = () => ctx.options
  return ctx
}
test('TES-702 header fallbacks: the SEO site name and description (else tagline), then the site name; an empty file links the homepage', async () => {
  // The pure rule: options first, then SEO, then the site's name; the summary is the description, else the tagline.
  const seo = { siteName: 'Separe', tagline: 'the headless CMS', description: 'A CMS for editors, agents and developers.' }
  const site = { id: 'main', lang: 'en', defaultLanguage: 'en', defaultName: 'cactus.test' }
  assert.deepEqual(server.headerFor(site, {}, seo), { title: 'Separe', summary: 'A CMS for editors, agents and developers.', notes: '' })
  assert.equal(server.headerFor(site, {}, { siteName: 'Separe', tagline: 'the headless CMS' }).summary, 'the headless CMS')
  assert.deepEqual(server.headerFor(site, { llmsSiteName: 'Own', summary: 'Own summary.' }, seo), { title: 'Own', summary: 'Own summary.', notes: '' })
  assert.equal(server.headerFor(site, {}, null).title, 'cactus.test')
  // A site that lists no page: H1 and the homepage link.
  const r = await server.buildLlms(fakeCtx(async () => new Response(''), { summary: undefined }))
  assert.equal(r.text, '# Cactus Shop\n\n## Pages\n\n- [Cactus Shop](https://cactus.test/)\n')
  assert.deepEqual(r.issues.filter((i: any) => i.source === 'format').map((i: any) => i.code), ['no_summary'])

  // On the server: the project's SEO site settings fill the header, the editor's placeholders and llms-full.txt.
  const before = app.project(pid)!.settings.plugins
  const file = async (path: string) => (await call('GET', g(path), { noAuth: true })).text
  try {
    app.plugins.configure(pid, 'seo', { options: { llmsFull: true } })
    const patch = (set: unknown) => act([{ actionType: 'sanity.action.document.edit', publishedId: 'settings', patch: { set } }, { actionType: 'publish', id: 'settings' }])
    const edited = await patch({ 'seo.siteName': 'Cactus House', 'seo.description': 'Everything about cacti.' })
    assert.equal(edited.status, 200, JSON.stringify(edited.json))
    assert.match(await file('/llms.txt?site=main'), /^# Cactus House\n\n> Everything about cacti\.\n/)
    assert.match(await file('/llms-full.txt?site=main'), /^# Cactus House\n\n> Everything about cacti\.\n/)
    const cfg = (await call('GET', g('/llms/config?site=main'), { token: readToken })).json
    assert.deepEqual([cfg.header.defaultTitle, cfg.header.defaultSummary], ['Cactus House', 'Everything about cacti.'])
    // Options win; without the Search part the site's own name is the header.
    app.plugins.configure(pid, 'seo', { options: { llmsSiteName: 'Cactus', summary: 'Hardy cacti.' } })
    assert.match(await file('/llms.txt?site=main'), /^# Cactus\n\n> Hardy cacti\.\n/)
    app.plugins.configure(pid, 'seo', { options: {} })
    assert.equal((await call('PATCH', `/v1/projects/${pid}/plugins`, { body: { plugins: { 'seo.search': false }, force: true } })).status, 200)
    assert.match(await file('/llms.txt?site=main'), /^# Cactus Shop\n\n[^>]/)
    assert.equal((await call('PATCH', `/v1/projects/${pid}/plugins`, { body: { plugins: { 'seo.search': true } } })).status, 200)
    await patch({ 'seo.siteName': 'Cactus Shop', 'seo.description': '' })
  } finally {
    app.plugins.configure(pid, 'seo', { options: (before?.seo as any)?.options ?? {} })
  }
})

// A site that lists no page still links its homepage (TES-702).
const EXPECTED = '# Cactus Shop\n\n> Hardy cacti.\n\n## Pages\n\n- [Cactus Shop](https://cactus.test/)\n'
const err = (code: string) => Object.assign(new Error(code), { code })

test('site check (mocked fetch): match, stale, differs, missing, HTML, timeout, private address, only the site host', async () => {
  const calls: any[] = []
  const answer = (body: string, status = 200, type = 'text/plain; charset=utf-8') => async (url: string, init: any) => { calls.push({ url, init }); return new Response(body, { status, headers: { 'content-type': type, 'cache-control': 'public, s-maxage=300' } }) }
  let r = await sitecheck.checkSite(fakeCtx(answer(EXPECTED.replace(/\n/g, '\r\n') + '\n\n')))
  assert.equal(r.status, 'match')
  assert.equal(r.ok, true)
  assert.equal(calls[0].url, 'https://cactus.test/llms.txt')
  assert.deepEqual(calls[0].init.allowedHosts, ['cactus.test'])
  assert.equal(calls[0].init.timeoutMs, 8000)
  assert.equal(r.cacheControl, 'public, s-maxage=300')
  r = await sitecheck.checkSite(fakeCtx(answer('# Cactus Shop\n\n> Hardy cacti.\n\n- [Old](https://cactus.test/old.md)\n')))
  assert.equal(r.status, 'stale')
  assert.match(r.diff, /^-- \[Old\]/m)
  assert.ok(r.fix.length)
  r = await sitecheck.checkSite(fakeCtx(answer('# Something else\n\nStatic file.\n')))
  assert.equal(r.status, 'differs')
  r = await sitecheck.checkSite(fakeCtx(answer('Not found', 404)))
  assert.equal(r.status, 'missing')
  assert.equal(r.ok, false)
  r = await sitecheck.checkSite(fakeCtx(answer('<!doctype html><html></html>', 200, 'text/html')))
  assert.equal(r.status, 'differs')
  assert.equal(r.contentTypeOk, false)
  r = await sitecheck.checkSite(fakeCtx(answer('', 308)))
  assert.equal(r.status, 'redirect')
  r = await sitecheck.checkSite(fakeCtx(async () => { throw err('plugin_fetch_timeout') }))
  assert.equal(r.status, 'timeout')
  r = await sitecheck.checkSite(fakeCtx(async () => { throw err('private_address') }))
  assert.equal(r.status, 'blocked')
  r = await sitecheck.checkSite(fakeCtx(async () => { throw err('plugin_fetch_failed') }))
  assert.equal(r.status, 'unreachable')
  // llms-full.txt off in the plugin and missing on the site: fine.
  r = await sitecheck.checkSite(fakeCtx(answer('', 404)), { file: 'full' })
  assert.equal(r.status, 'off')
  assert.equal(r.ok, true)
  // The site's URL, never a host from the caller.
  const noUrl = fakeCtx(answer(EXPECTED))
  noUrl.project.settings.sites[0].url = ''
  await assert.rejects(sitecheck.checkSite(noUrl, { origin: 'https://evil.test' }), (e: any) => e.code === 'seo_no_site_url')
  await assert.rejects(sitecheck.checkSite(fakeCtx(answer(EXPECTED)), { site: 'mars' }), (e: any) => e.code === 'seo_unknown_site')
})

test('site check route: content:read, the real outbound guard refuses a private site address', async () => {
  assert.equal((await call('GET', g('/llms/check'), { noAuth: true })).status, 401)
  assert.equal((await call('GET', g('/llms/check'), { token: writeOnlyToken })).status, 403)
  await call('PUT', `/v1/projects/${pid}/sites`, { body: { sites: [{ id: 'main', name: 'Cactus Shop', url: 'http://127.0.0.1:9' }, { id: 'shop', name: 'Kaktus', url: 'https://kaktus.test' }] } })
  const r = await call('GET', g('/llms/check?site=main'), { token: readToken })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.status, 'blocked')
  assert.equal(r.json.error.code, 'private_address') // the site's host is allowed (network.siteHosts); the outbound guard refuses it
  assert.equal(r.json.url, 'http://127.0.0.1:9/llms.txt')
  const m = await rpc(readToken, 'seo_llms_txt_check', { site: 'main', file: 'full' })
  assert.equal(m.json.result.structuredContent.status, 'blocked')
  await call('PUT', `/v1/projects/${pid}/sites`, { body: { sites: [{ id: 'main', name: 'Cactus Shop', url: 'https://cactus.test' }, { id: 'shop', name: 'Kaktus', url: 'https://kaktus.test' }] } })
})

test('manifest network.siteHosts: only the project\'s own site hosts, validated, no warning', () => {
  assert.deepEqual(allowedHosts({ network: { outbound: true, siteHosts: true } } as any, {}, ['https://Cactus.test/shop', 'not a url', null, 'http://kaktus.test:8080']), ['cactus.test', 'kaktus.test'])
  assert.deepEqual(allowedHosts({ network: { outbound: true } } as any, {}, ['https://cactus.test']), [])
  assert.deepEqual(checkManifest(geo.manifest), { errors: [], warnings: [] })
  assert.match(checkManifest({ ...geo.manifest, network: { siteHosts: 'yes' } }).errors.join(), /network\.siteHosts must be true or false/)
})

// ------------------------------------------------------------------------------------------------ permissions and MCP

test('permissions: every new route denies anonymous and write-only callers; writes need admin or content:write', async () => {
  const reads: [string, string, unknown?][] = [['GET', '/llms/config'], ['POST', '/llms/preview', {}], ['POST', '/llms/section-test', { section: {} }], ['GET', '/llms/history'], ['GET', '/llms/check']]
  for (const [m, p, body] of reads) {
    assert.equal((await call(m, g(p), { noAuth: true, body })).status, 401, `${m} ${p}`)
    assert.equal((await call(m, g(p), { token: writeOnlyToken, body })).status, 403, `${m} ${p}`)
  }
  for (const [m, p, body] of [['PUT', '/llms/config', { options: {} }], ['POST', '/llms/history/x/restore', {}]] as const) {
    assert.equal((await call(m, g(p), { noAuth: true, body })).status, 401, `${m} ${p}`)
    assert.equal((await call(m, g(p), { token: editorToken, body })).status, 403, `${m} ${p}`)
  }
  assert.equal((await call('POST', g('/llms/exclude'), { noAuth: true, body: { id: 'soil' } })).status, 401)
  assert.equal((await call('POST', g('/llms/exclude'), { token: writeOnlyToken, body: { id: 'soil' } })).status, 403)
  // Private types never show up, whatever the preview options say.
  const p = await call('POST', g('/llms/preview'), { token: readToken, body: { options: { llmsMode: 'blocks', blocks: [{ _type: 'geoSection', _key: 'x', title: 'X', types: ['lead'] }] } } })
  assert.ok(!p.text.includes('SECRET'))
})

test('MCP: config, update (dry run, admin only, a person approves the save), test section; exclude over HTTP (content:write)', async () => {
  const c = await rpc(readToken, 'seo_llms_txt', { view: 'config' })
  assert.equal(c.json.result.isError, false, JSON.stringify(c.json))
  assert.equal(c.json.result.structuredContent.mode, 'blocks')
  assert.ok(c.json.result.structuredContent.choices.blockTypes.geoOrganization)
  const denied = await rpc(readToken, 'seo_llms_txt_update', { options: { llmsMode: 'generated' } })
  assert.ok(denied.json.error || denied.json.result?.isError, JSON.stringify(denied.json))
  const dry = await rpc(adminToken, 'seo_llms_txt_update', { options: { llmsMode: 'generated' }, dryRun: true })
  assert.equal(dry.json.result.isError, false, JSON.stringify(dry.json))
  assert.equal(dry.json.result.structuredContent.saved, false)
  assert.match(dry.json.result.structuredContent.diff, /^-## Featured/m)
  // TES-856: seo_llms_txt_update is approval tier: without a dry run the call waits for a person; the owner approves it.
  const held = await rpc(adminToken, 'seo_llms_txt_update', { header: { site: 'main', notes: 'Prices in EUR.' }, note: 'Notes' })
  assert.equal(held.json.result.structuredContent.status, 'approval_required', JSON.stringify(held.json))
  assert.doesNotMatch(await txt(), /Prices in EUR\./, 'nothing saved yet')
  const approvalId = held.json.result.structuredContent.approval.id as string
  const decided = await call('POST', `/v1/projects/${pid}/tasks/decide`, { body: { ids: [`call:${approvalId}`], decision: 'approve' } })
  assert.equal(decided.json.ok, 1, JSON.stringify(decided.json))
  assert.equal((agents(app).credentials.approval(approvalId)!.result as any).saved, true)
  assert.match(await txt(), /^# Cactus Shop\n\n> Hardy cacti and how to keep them alive\.\n\nPrices in EUR\./)
  const hist = (await rpc(readToken, 'seo_llms_txt', { view: 'config' })).json.result.structuredContent.history
  const restore = await rpc(adminToken, 'seo_llms_txt_update', { restore: hist[1].id, dryRun: true })
  assert.equal(restore.json.result.structuredContent.dryRun, true)
  const t = await rpc(readToken, 'seo_llms_txt', { view: 'section', section: { types: ['post'], filter: 'featured == true' } })
  assert.equal(t.json.result.structuredContent.listed, 1)
  const noSection = await rpc(readToken, 'seo_llms_txt', { view: 'section' })
  assert.equal(JSON.parse(noSection.json.result.content[0].text).error.code, 'bad_request')
  assert.equal((await call('POST', g('/llms/exclude'), { token: readToken, body: { id: 'soil' } })).status, 403)
  const ex = await call('POST', g('/llms/exclude'), { token: editorToken, body: { id: 'repot' } })
  assert.equal(ex.json.mode, 'draft')
  const prev = await rpc(readToken, 'seo_llms_txt', { detail: true })
  assert.ok(prev.json.result.structuredContent.sections.some((s: any) => Array.isArray(s.items)))
})

test('the Markdown of a translation asked for by its id has the URL and language of the translation', async () => {
  const byId = await call('GET', g('/md?id=water--de'), { token: readToken })
  const byPath = await call('GET', g('/md?path=/de/blog/giessen'), { token: readToken })
  assert.equal(byId.status, 200, byId.text)
  assert.match(byId.text, /^url: "https:\/\/cactus\.test\/de\/blog\/giessen"$/m)
  assert.equal(byId.text, byPath.text)
})

test('llms.txt follows the page\'s robots tag: the SEO switch of the document and of its content type', async () => {
  const w = await act([
    { actionType: 'create', type: 'guide', id: 'offers', attributes: { title: 'Offers for partners', slug: slug('offers'), summary: 'Not for search.', seo: { noIndex: true } } },
    { actionType: 'publish', id: 'offers' },
    { actionType: 'create', type: 'guide', id: 'prune', attributes: { title: 'Pruning', slug: slug('prune'), summary: 'In winter.' } },
    { actionType: 'publish', id: 'prune' },
  ])
  assert.equal(w.status, 200, JSON.stringify(w.json))
  const test = async () => (await call('POST', g('/llms/section-test'), { token: readToken, body: { section: { types: ['guide'] } } })).json
  const indexable = async (id: string) => (await call('GET', g(`/ai/audit?id=${id}`), { token: readToken })).json.checks.find((c: any) => c.id === 'indexable')?.status
  const robots = async (path: string) => (await call('GET', g(`/meta?path=${path}`), { token: null })).json.robots.index
  const before = await test()
  assert.equal(before.excluded.noindex, 1, JSON.stringify(before))
  assert.ok(before.sample.some((x: any) => x.id === 'prune') && !before.sample.some((x: any) => x.id === 'offers'), JSON.stringify(before))
  assert.deepEqual([await robots('/guides/offers'), await indexable('offers')], [false, 'fail'])
  assert.deepEqual([await robots('/guides/prune'), await indexable('prune')], [true, undefined])
  // The content type's switch in the site defaults hides all its pages.
  const hide = (types: unknown[]) => act([{ actionType: 'sanity.action.document.edit', publishedId: 'settings', patch: { set: { 'seo.types': types } } }, { actionType: 'publish', id: 'settings' }])
  const hidden = await hide([{ _key: 'g', _type: 'seoSiteType', type: 'guide', noIndex: true }])
  assert.equal(hidden.status, 200, JSON.stringify(hidden.json))
  assert.equal((await test()).listed, 0)
  assert.deepEqual([await robots('/guides/prune'), await indexable('prune')], [false, 'fail'])
  assert.equal((await hide([])).status, 200)
  assert.equal((await test()).listed, before.listed)
})
