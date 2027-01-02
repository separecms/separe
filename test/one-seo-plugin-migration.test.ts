// TES-892: 117_one_seo_plugin, run as the migration runner runs it (as written on SQLite, its twin on Postgres), on what
// a server of the released version stored for the plugins seo, geo and og: switches at the three levels, options, stored
// data, agents, policies, dashboards, pins. Nothing off turns on, nothing on turns off, nothing is lost; and an imported
// project of an older server (src/plugins/former.ts) ends up with the same settings.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { ENGINE, migrationSql } from './engines.ts'
import { foldFormerEntries, foldFormerSettings, keptAddress } from '../src/plugins/former.ts'
import { validateOptions } from '../src/plugins/options.ts'
import type { PluginEntry } from '../sdk/schema.js'

type Any = any // eslint-disable-line @typescript-eslint/no-explicit-any
const h = await securityHarness({}, { plugins: ['builtin:seo'] })
const { app, call, pid } = h
after(() => h.cleanup())
const db = app.admin.db as unknown as { exec(s: string): void; prepare(s: string): { run(...a: unknown[]): unknown; get(...a: unknown[]): Any; all(...a: unknown[]): Any[] }; worker?: { call(m: string, a: unknown[]): unknown }; changed?(): void }
function migrate() {
  const sql = migrationSql(ENGINE, '117_one_seo_plugin.sql')
  if (ENGINE === 'postgres') { db.worker!.call('exec', [sql]); db.changed?.() } else db.exec(sql)
}
const oid = app.admin.project(pid)!.organizationId!
const now = new Date().toISOString()
const settingsOf = (id = pid) => JSON.parse(db.prepare('SELECT settings FROM projects WHERE id = ?').get(id).settings)
const store = (plugins: unknown, id = pid) => db.prepare('UPDATE projects SET settings = ? WHERE id = ?').run(JSON.stringify({ ...settingsOf(id), plugins }), id)
/** The project's plugin settings after the migration. */
function moved(plugins: unknown) { store(plugins); migrate(); return settingsOf().plugins }

test('project switches: every combination keeps what was on and what was off', () => {
  const states = [undefined, true, false]
  for (const seo of states) for (const geo of states) for (const og of states) {
    const entry = (on: boolean | undefined) => (on === undefined ? {} : { enabled: on })
    const before = { seo: entry(seo), ...(geo === undefined ? {} : { geo: entry(geo) }), ...(og === undefined ? {} : { og: entry(og) }), other: { enabled: true } }
    const got = moved(before)
    const label = JSON.stringify({ seo, geo, og })
    assert.ok(!('geo' in got) && !('og' in got), label)
    assert.deepEqual(got.other, { enabled: true })
    const project = { ...app.admin.project(pid)!, settings: { ...settingsOf(), plugins: got } } as Any
    const on = (part: string) => app.plugins.isEnabled(project, `seo.${part}`)
    assert.deepEqual([on('search'), on('ai'), on('images')], [seo !== false, geo !== false, og === true], `${label} → ${JSON.stringify(got)}`)
    if (geo !== undefined || og !== undefined) assert.deepEqual(foldFormerSettings(before as Any), got, `${label}: an import does the same`)
  }
})

const SEO = { titleWidthPx: 580, sitemap: { pageSize: 500 }, sites: [{ site: 'blog', robots: { disallow: ['/x'] } }, { site: 'main', sitemap: { exclude: ['page'] } }] }
const GEO = {
  siteName: 'Cactus', training: 'disallow', search: 'allow', llmsFull: true, blocks: [{ _type: 'geoSection', _key: 'a', title: 'Posts', types: ['post'] }],
  variants: [{ lang: 'de', siteName: 'Kaktus', summary: 'Zäh "siteName": x' }, { lang: 'fr' }], sites: [{ site: 'main', siteName: 'Main', training: 'allow', search: 'disallow' }, { site: 'shop', summary: 'Shop' }],
}
const OG = { siteName: 'Cards', appliesTo: { post: true, tag: false }, template: 'photo', accent: '#ff0000', sites: [{ site: 'shop', siteName: 'Shop cards', background: '#000000' }] }

test('project options: one list with the new names, sites merged site by site; valid for the plugin; an import does the same', () => {
  const before = { seo: { options: SEO }, geo: { enabled: true, options: GEO }, og: { enabled: true, options: OG } }
  const got = moved(before).seo
  assert.deepEqual(got.parts, { ai: true, images: true })
  assert.equal(got.enabled, undefined)
  assert.deepEqual(got.options, {
    titleWidthPx: 580, sitemap: { pageSize: 500 }, llmsSiteName: 'Cactus', aiTraining: 'disallow', aiSearch: 'allow', llmsFull: true, blocks: GEO.blocks,
    variants: [{ lang: 'de', summary: 'Zäh "siteName": x', llmsSiteName: 'Kaktus' }, { lang: 'fr' }],
    cardSiteName: 'Cards', cardTypes: { post: true, tag: false }, template: 'photo', accent: '#ff0000',
    sites: [
      { site: 'blog', robots: { disallow: ['/x'] } },
      { site: 'main', sitemap: { exclude: ['page'] }, llmsSiteName: 'Main', aiTraining: 'allow', aiSearch: 'disallow' },
      { site: 'shop', summary: 'Shop', cardSiteName: 'Shop cards', background: '#000000' },
    ],
  })
  assert.deepEqual(validateOptions(app.plugins.plugins.get('seo')!.def.options as Any, got.options).errors, [])
  assert.deepEqual(foldFormerSettings(before as Any).seo, got)
  for (const p of [{ geo: { options: GEO } }, { og: { options: OG } }, { seo: { enabled: false, options: SEO }, og: { enabled: false, options: OG } }, { seo: { options: { sites: [] } }, geo: { options: { sites: [] } } }, { geo: { options: {} } }]) {
    assert.deepEqual(foldFormerSettings(p as Any), moved(p), JSON.stringify(p))
  }
  store({ seo: { options: SEO } })
  migrate()
  assert.deepEqual(settingsOf().plugins, { seo: { options: SEO } }, 'a project without the two is left alone')
})

test('server and organization switches: the same map, with the parts', () => {
  for (const [before, want] of [
    [{ geo: false }, { 'seo.ai': false }], [{ og: false, menus: false }, { menus: false, 'seo.images': false }], [{ seo: false }, { 'seo.search': false }],
    [{ seo: false, geo: false }, { 'seo.search': false, 'seo.ai': false }], [{ seo: false, geo: false, og: false }, { seo: false, 'seo.ai': false, 'seo.images': false }],
    [{ seo: true, geo: true, og: true }, { seo: true, 'seo.ai': true, 'seo.images': true }], [{ menus: false }, { menus: false }],
  ] as [Any, Any][]) {
    app.admin.settings.set('instance.plugins', before)
    db.prepare('UPDATE organizations SET settings = ? WHERE id = ?').run(JSON.stringify({ plugins: before, modules: { feeds: null } }), oid)
    migrate()
    assert.deepEqual(app.admin.settings.get('instance.plugins'), want, JSON.stringify(before))
    assert.deepEqual(JSON.parse(db.prepare('SELECT settings FROM organizations WHERE id = ?').get(oid).settings), { plugins: want, modules: { feeds: null } }, JSON.stringify(before))
  }
  app.admin.settings.set('instance.plugins', {})
  db.prepare("UPDATE organizations SET settings = '{}' WHERE id = ?").run(oid)
})

test('stored data: crawler hits, installed fonts and the llms.txt history move to the plugin', () => {
  const kv = (plugin: string, key: string, value: unknown) => db.prepare('INSERT INTO plugin_kv (project_id, plugin, key, value, updated_at) VALUES (?, ?, ?, ?, ?)').run(pid, plugin, key, JSON.stringify(value), now)
  kv('geo', 'hits:2026-12-01', { total: 3 })
  kv('geo', 'llms-history', [{ id: 'h1', at: now, actor: null, config: { siteName: 'Cactus', summary: 'x', variants: [{ lang: 'de', siteName: 'K' }] } }])
  kv('og', 'googleFonts', { Lora: { family: 'Lora' } })
  kv('menus', 'k', 1)
  migrate()
  const rows = Object.fromEntries(db.prepare('SELECT plugin, key, value FROM plugin_kv WHERE project_id = ?').all(pid).map((r) => [`${r.plugin}:${r.key}`, JSON.parse(r.value)]))
  assert.deepEqual(rows, {
    'seo:hits:2026-12-01': { total: 3 }, 'seo:googleFonts': { Lora: { family: 'Lora' } }, 'menus:k': 1,
    'seo:llms-history': [{ id: 'h1', at: now, actor: null, config: { llmsSiteName: 'Cactus', summary: 'x', variants: [{ lang: 'de', llmsSiteName: 'K' }] } }],
  })
})

test('policies, waiting approvals and AI agents: the new tool names, and no agent gets a tool it did not have', () => {
  const token = app.admin.createToken({ projectId: pid, label: 'p', permissions: ['content:read'] }).token.id
  db.prepare('UPDATE api_tokens SET agent_policy = ? WHERE id = ?').run(JSON.stringify({ requireApproval: ['geo_llms_txt_update', 'publish', 'og_configure'] }), token)
  const approval = (id: string, status: string, tool: string, args: unknown) => db.prepare("INSERT INTO agent_approvals (id, project_id, credential_kind, credential_id, tool, args, status, created_at, expires_at) VALUES (?, ?, 'token', ?, ?, ?, ?, ?, ?)").run(id, pid, token, tool, JSON.stringify(args), status, now, now)
  approval('apr_1', 'pending', 'geo_llms_txt_update', { options: { siteName: 'New' } })
  approval('apr_2', 'approved', 'og_configure', { types: {} })
  const agent = (id: string, tools: Any, more: Record<string, unknown> = {}) => db.prepare("INSERT INTO ai_agents (id, project_id, slug, name, kind, tools, require_approval, trust, template, created_at, updated_at) VALUES (?, ?, ?, ?, 'custom', ?, ?, ?, ?, ?, ?)")
    .run(id, pid, id, id, JSON.stringify(tools), JSON.stringify(more.require ?? []), more.trust ? JSON.stringify(more.trust) : null, more.template ? JSON.stringify(more.template) : null, now, now)
  agent('all-three', { toolsets: ['core', 'geo', 'seo', 'og'], deny: ['og_regenerate'] }, { require: ['og_configure'], trust: { geo_llms_txt_update: 'auto' }, template: { templateId: 't', base: { name: 'x', tools: { toolsets: ['geo'] } } } })
  agent('only-seo', { toolsets: ['seo'], allow: ['geo_audit'] })
  agent('only-og', { toolsets: ['og', 'media'] })
  agent('everything', { toolsets: ['all', 'seo'] })
  agent('others', { toolsets: ['core'] })
  migrate()
  assert.deepEqual(JSON.parse(db.prepare('SELECT agent_policy FROM api_tokens WHERE id = ?').get(token).agent_policy), { requireApproval: ['seo_llms_txt_update', 'publish', 'seo_card_types'] })
  assert.deepEqual(db.prepare('SELECT tool, args FROM agent_approvals ORDER BY id').all().map((r) => [r.tool, JSON.parse(r.args)]), [['seo_llms_txt_update', { options: { llmsSiteName: 'New' } }], ['og_configure', { types: {} }]])
  const row = (id: string) => { const r = db.prepare('SELECT tools, require_approval, trust, template FROM ai_agents WHERE id = ?').get(id); return Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v === null ? null : JSON.parse(v as string)])) as Any }
  const SEARCH = ['seo_audit', 'seo_meta', 'seo_sitemap_check', 'seo_settings_check', 'seo_configure']
  const AI = ['seo_ai_audit', 'seo_llms_txt', 'seo_llms_txt_update', 'seo_llms_txt_check', 'seo_ai_page', 'seo_robots', 'seo_crawler_hits']
  const CARDS = ['seo_card_templates', 'seo_card_preview', 'seo_card_regenerate', 'seo_card_types', 'seo_card_font']
  const three = row('all-three')
  assert.deepEqual(three.tools, { toolsets: ['core', 'seo'], deny: ['seo_card_regenerate'] })
  assert.deepEqual([three.require_approval, three.trust], [['seo_card_types'], { seo_llms_txt_update: 'auto' }])
  assert.deepEqual(three.template, { templateId: 't', base: { name: 'x', tools: { toolsets: ['seo'], deny: [...SEARCH, ...CARDS] } } })
  assert.deepEqual(row('only-seo').tools, { toolsets: ['seo'], allow: ['seo_ai_audit'], deny: [...AI.slice(1), ...CARDS] })
  assert.deepEqual(row('only-og').tools, { toolsets: ['seo', 'media'], deny: [...SEARCH, ...AI] })
  assert.deepEqual(row('everything').tools, { toolsets: ['all', 'seo'] })
  assert.deepEqual(row('others').tools, { toolsets: ['core'] })
  // The names are real tools of the plugin. The migration is a released file, so tools that came after it are not in it;
  // seo_card_template always waits for a person's approval (src/auth/agent-boundaries.ts).
  const later = ['seo_card_template', 'seo_links']
  assert.deepEqual([...SEARCH, ...AI, ...CARDS, ...later].sort(), [...(app.plugins.plugins.get('seo')!.manifest!.provides as Any).mcpTools].sort())
})

test('dashboards, pins, the Structure, personas and the schema validator', async () => {
  store({})
  const s = settingsOf()
  db.prepare('UPDATE projects SET settings = ? WHERE id = ?').run(JSON.stringify({ ...s, dashboard: { sections: [{ key: 'a', widgets: [{ key: 'w', widget: 'geo.ai-visibility', width: 6 }] }] },
    personas: { list: [{ id: 'a', name: 'A', description: 'geo', toolsets: ['geo', 'og', 'schema'] }, { id: 'b', name: 'B', description: 'B' }] } }), pid)
  const pin = (id: string, target: string) => db.prepare("INSERT INTO saved_views (kind, scope, id, owner, name, config, created_at, updated_at) VALUES ('pin', ?, ?, 'user:x', ?, ?, ?, ?)").run(`project:${pid}`, id, target, JSON.stringify({ target, label: 'L' }), now, now)
  pin('pin_1', 'tool:geo/geo'); pin('pin_2', 'tool:og/share-images'); pin('pin_3', 'tool:schema')
  db.prepare('INSERT INTO structure_versions (project_id, version, structure, author, created_at) VALUES (?, 99, ?, ?, ?)').run(pid, JSON.stringify({ items: [{ kind: 'tool', plugin: 'geo', tool: 'geo' }, { kind: 'tool', plugin: 'og', tool: 'share-images' }] }), 'x', now)
  const def = { types: [{ name: 'post', type: 'document', validation: [{ rule: 'custom', validator: 'geo.citationReady' }] }] }
  db.prepare("INSERT INTO schema_versions (project_id, version, definition, changes, author, created_at) VALUES (?, 99, ?, '[]', 'x', ?)").run(pid, JSON.stringify(def), now)
  migrate()
  const after = settingsOf()
  assert.equal(after.dashboard.sections[0].widgets[0].widget, 'seo.ai-visibility')
  assert.deepEqual(after.personas.list, [{ id: 'a', name: 'A', description: 'geo', toolsets: ['seo', 'schema'] }, { id: 'b', name: 'B', description: 'B' }])
  assert.deepEqual(db.prepare("SELECT name, config FROM saved_views WHERE kind = 'pin' ORDER BY id").all().map((r) => [r.name, JSON.parse(r.config).target]), [['tool:seo/ai', 'tool:seo/ai'], ['tool:seo/share-images', 'tool:seo/share-images'], ['tool:schema', 'tool:schema']])
  assert.deepEqual(JSON.parse(db.prepare('SELECT structure FROM structure_versions WHERE version = 99').get().structure).items, [{ kind: 'tool', plugin: 'seo', tool: 'ai' }, { kind: 'tool', plugin: 'seo', tool: 'share-images' }])
  assert.equal(JSON.parse(db.prepare('SELECT definition FROM schema_versions WHERE project_id = ? AND version = 99').get(pid).definition).types[0].validation[0].validator, 'seo.citationReady')
})

// ------------------------------------------------------------------------------------------------ what comes from outside

test('config entries of the two become parts of one entry, with a warning each', () => {
  const fold = (e: unknown[]) => foldFormerEntries(e as PluginEntry[])
  assert.deepEqual(fold(['builtin:menus']), { entries: ['builtin:menus'], warnings: [] })
  const r = fold(['builtin:menus', { use: 'builtin:geo', options: { training: 'disallow' }, enabled: false }, { use: 'builtin:og', enabled: true, options: { siteName: 'C' } }])
  assert.deepEqual(r.entries, ['builtin:menus', { use: 'builtin:seo', options: { aiTraining: 'disallow', cardSiteName: 'C' }, parts: { ai: false, images: true } }])
  assert.equal(r.warnings.length, 2)
  assert.deepEqual(fold([{ use: 'builtin:seo', enabled: false, options: { minWords: 5 } }, 'builtin:geo']).entries, [{ use: 'builtin:seo', options: { minWords: 5 }, parts: { search: false } }])
})

test('the addresses websites hold keep answering; an off part answers 404 on them too', async () => {
  const at = (p: string) => { const u = keptAddress(`http://cms.test${p}`); return u && u.replace('http://cms.test', '') }
  assert.equal(at('/plugins/og/p1/card/production/hello.jpg?v=abc&lang=de'), '/plugins/seo/p1/card/production/hello.jpg?v=abc&lang=de')
  assert.equal(at('/plugins/og/p1/info?id=x'), '/plugins/seo/p1/cards/info?id=x')
  assert.equal(at('/plugins/geo/p1/robots?format=txt'), '/plugins/seo/p1/robots?only=ai&format=txt')
  for (const p of ['llms.txt', 'llms-full.txt', 'md', 'jsonld', 'hits']) assert.equal(at(`/plugins/geo/p1/${p}`), `/plugins/seo/p1/${p}`)
  for (const p of ['/plugins/geo/p1/audit', '/plugins/og/p1/templates', '/plugins/og/p1/card/production', '/plugins/seo/p1/llms.txt', '/plugins/geo/p1/llms.txt/x']) assert.equal(at(p), null, p)

  store({})
  const old = await call('GET', `/plugins/geo/${pid}/llms.txt`, { anonymous: true })
  assert.equal(old.status, 200, old.text)
  assert.equal(old.text, (await call('GET', `/plugins/seo/${pid}/llms.txt`, { anonymous: true })).text)
  const off = await call('PATCH', `/v1/projects/${pid}/plugins`, { body: { plugins: { 'seo.ai': false } } })
  assert.equal(off.status, 200, off.text)
  for (const p of ['geo', 'seo']) {
    const r = await call('GET', `/plugins/${p}/${pid}/llms.txt`, { anonymous: true })
    assert.deepEqual([r.status, r.json.error.code], [404, 'plugin_disabled'], p)
  }
  const card = await call('GET', `/plugins/og/${pid}/card/production/x.jpg`, { anonymous: true })
  assert.deepEqual([card.status, card.json.error.code], [404, 'plugin_disabled'], 'share images are off until somebody turns them on')
  assert.equal((await call('GET', `/plugins/geo/${pid}/audit`, {})).status, 404)
})
