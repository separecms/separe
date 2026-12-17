// Review of 0.79 (TES-528, TES-539), TES-677: `PATCH /v1/projects/:pid` refuses the sections with their own route
// (firewall, plugins, languages, sites) and checks every key before it writes any, so a refused patch changes nothing;
// `dryRun` comes from the body or the query. PUT …/sites, the one write of sites, previews the Trash moves in a dry run
// and refuses a frozen dataset and a role that may not move the singletons. A page far out is a 400.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import './all-modules.ts'
import { securityHarness } from './security-helpers.ts'
import { definePlugin } from '../sdk/schema.js'
import { firewall } from '../src/firewall/index.ts'
import { planSiteChange } from '../src/content/site-changes.ts'

const plain = definePlugin({ name: 'plain-review', version: '1.0.0', options: [{ name: 'speed', type: 'number', title: 'Speed', initialValue: 200, validation: { min: 50, max: 1000 } }] } as never)
const h = await securityHarness({}, { plugins: [plain] })
after(() => h.cleanup())
const P = `/p/${h.pid}/v1`, V = `/v1/projects/${h.pid}`
const ok = async (p: Promise<{ status: number; text: string; json: any }>) => { const r = await p; assert.ok(r.status < 300, `${r.status} ${r.text}`); return r.json }
const act = (actions: unknown[]) => h.call('POST', `${P}/data/actions/production`, { body: { actions } })
const raw = (id: string) => h.app.store.load(h.app.admin.dataset(h.pid, 'production')!).get(id) as Record<string, unknown> | undefined
const both = [{ id: 'main', name: 'Main', url: 'https://main.example.test' }, { id: 'shop', name: 'Shop', url: 'https://shop.example.test' }]
const keep = both.slice(0, 1)
const state = () => JSON.stringify({ fw: firewall(h.app).projectSettings(h.pid), project: h.app.project(h.pid) })
const sites = () => (h.app.project(h.pid).settings.sites ?? []).map((s) => s.id)

test('setup: two sites, a site-scoped article on shop, shop\'s per-site singleton, two languages', async () => {
  await ok(h.call('PATCH', `${V}/i18n`, { body: { i18n: { languages: [{ id: 'en', title: 'English' }, { id: 'sk', title: 'Slovak' }], defaultLanguage: 'en' } } }))
  await ok(h.call('PUT', `${V}/sites`, { body: { sites: both } }))
  await ok(h.call('POST', `${V}/schema/deploy`, { body: { schema: { types: [
    { name: 'article', type: 'document', siteScoped: true, i18n: 'document', fields: [{ name: 'title', type: 'string' }] },
    { name: 'siteSettings', type: 'document', singleton: 'perSite', fields: [{ name: 'siteName', type: 'string' }] },
  ] } } }))
  await ok(act([{ actionType: 'sanity.action.document.create', publishedId: 'a1', attributes: { _type: 'article', title: 'A', _lang: 'sk', _sites: ['shop'] } }]))
  await ok(act([{ actionType: 'sanity.action.document.create', publishedId: 'siteSettings--shop', attributes: { _type: 'siteSettings', siteName: 'S' } }, { actionType: 'sanity.action.document.publish', publishedId: 'siteSettings--shop' }]))
})

test('TES-677: PATCH refuses the sections with their own route (firewall, plugins, languages, sites) and writes nothing', async () => {
  const before = state()
  const own: [string, unknown, RegExp][] = [
    ['firewall', { mode: 'monitor', presets: ['ai-training'] }, /PATCH \/v1\/projects\/<project>\/firewall.*Studio only for agents/],
    ['plugins', { 'plain-review': { enabled: true, options: { speed: 400 } } }, /\/v1\/projects\/<project>\/plugins.*update_plugin_settings/],
    ['i18n', { languages: [{ id: 'en', title: 'English' }], defaultLanguage: 'en' }, /PATCH \/v1\/projects\/<project>\/i18n.*section: "i18n"/],
    ['sites', keep, /PUT \/v1\/projects\/<project>\/sites.*section: "sites"/],
  ]
  for (const [section, value, hint] of own) {
    for (const path of [V, `${V}?dryRun=true`]) {
      const r = await h.call('PATCH', path, { body: { name: 'Renamed', settings: { exposeSchema: true, [section]: value } } })
      assert.deepEqual([r.status, r.json.error?.code], [400, 'bad_request'], `${section}: ${r.text}`)
      assert.match(r.json.error.message, new RegExp(`settings\\.${section} cannot be changed here`))
      assert.match(r.json.error.hint, hint, section)
      assert.equal(state(), before, `${section}: nothing changed`)
    }
  }
  // A refused value of a section PATCH still writes is refused before anything is saved too.
  const bad = await h.call('PATCH', V, { body: { settings: { exposeSchema: true, cache: { maxAge: 'x' } } } })
  assert.deepEqual([bad.status, bad.json.error?.code], [400, 'invalid_cache_settings'])
  assert.equal(state(), before)
  // The same patch without the refused part saves.
  const saved = await ok(h.call('PATCH', V, { body: { settings: { exposeSchema: true } } }))
  assert.equal(saved.project.settings.exposeSchema, true)
  assert.notEqual(firewall(h.app).projectSettings(h.pid).mode, 'monitor', 'the firewall was not changed')
  assert.equal(h.app.project(h.pid).settings.plugins?.['plain-review'], undefined, 'the plugins were not changed')
})

test('dryRun from the body or the query; a dry run of the sites route previews the Trash moves and saves nothing', async () => {
  const dry = await ok(h.call('PATCH', `${V}?dryRun=true`, { body: { settings: { exposeSchema: false } } }))
  assert.equal(dry.dryRun, true)
  assert.equal(dry.project.settings.exposeSchema, false)
  assert.equal(h.app.project(h.pid).settings.exposeSchema, true, 'a dry run saves nothing')
  const before = state()
  for (const [path, body] of [[`${V}/sites?dryRun=true&force=true`, { sites: keep }], [`${V}/sites`, { sites: keep, dryRun: true, force: true }]] as const) {
    const r = await ok(h.call('PUT', path, { body }))
    assert.equal(r.dryRun, true)
    assert.deepEqual(r.sites.map((s: any) => s.id), ['main'])
    assert.deepEqual(r.trashed, [{ dataset: 'production', id: 'siteSettings--shop' }])
  }
  assert.equal(state(), before, 'a dry run saves nothing')
  assert.ok(raw('siteSettings--shop'))
  // A dry run without force reports the refusal a save would get.
  assert.equal((await h.call('PUT', `${V}/sites?dryRun=true`, { body: { sites: keep } })).json.error.code, 'site_in_use')
  // MCP: update_settings section sites takes dryRun and force.
  const token = await h.token(['admin'])
  const r = await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'update_settings', arguments: { section: 'sites', value: { sites: keep }, mode: 'replace', force: true, dryRun: true } } } })
  const out = JSON.parse(r.json.result.content[0].text)
  assert.equal(r.json.result.isError, false, JSON.stringify(out))
  assert.deepEqual(out.trashed, [{ dataset: 'production', id: 'siteSettings--shop' }])
  assert.deepEqual(sites(), ['main', 'shop'])
})

test('a frozen dataset refuses the site change (save and dry run); the sites and the singleton stay', async () => {
  await ok(h.call('PATCH', `${V}/datasets/production`, { body: { frozen: true } }))
  try {
    for (const [method, path, body] of [
      ['PUT', `${V}/sites`, { sites: keep, force: true }],
      ['PUT', `${V}/sites`, { sites: keep, force: true, dryRun: true }],
    ] as const) {
      const r = await h.call(method, path, { body })
      assert.deepEqual([r.status, r.json.error?.code], [409, 'dataset_frozen'], `${method} ${path}: ${r.text}`)
    }
    assert.deepEqual(sites(), ['main', 'shop'])
    assert.ok(raw('siteSettings--shop'))
  } finally { await ok(h.call('PATCH', `${V}/datasets/production`, { body: { frozen: false } })) }
})

test('a caller that may not move the singletons in their dataset is refused before anything changes', async () => {
  // Admin is project-wide (a token or role cannot limit it to datasets), so the plan is checked with such an access.
  await ok(h.call('POST', `${V}/datasets`, { body: { name: 'staging' } }))
  assert.equal((await h.call('POST', `${V}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'x', permissions: ['admin'], datasets: ['staging'] } })).status, 400)
  const admin = h.app.identity.userAccess(h.pid, h.app.admin.userByEmail('owner@sec.test')!)!
  const limited = { ...admin, datasets: ['staging'] }
  assert.throws(() => planSiteChange(h.app, limited as never, h.pid, { sites: keep }, { force: true }), (e: any) => e.status === 403 && e.code === 'forbidden' && /siteSettings--shop/.test(e.message) && !!e.hint)
  assert.equal(planSiteChange(h.app, admin, h.pid, { sites: keep }, { force: true }).trashed.length, 1)
  assert.deepEqual(sites(), ['main', 'shop'])
  assert.ok(raw('siteSettings--shop'))
})

test('paging: a page far out is 400, never a database error; the removed limit and offset are 400 too', async () => {
  const far = '100000000000000000000'
  for (const path of [`/v1/instance/backups/history?page=${far}`, `/v1/instance/ai/conversations?page=${far}`, `${P}/assets/production?page=${far}`, `${V}/members?page=${far}`]) {
    const r = await h.call('GET', path)
    assert.deepEqual([r.status, r.json.error?.code], [400, 'bad_request'], `${path}: ${r.text.slice(0, 200)}`)
    assert.ok(r.json.error.hint)
  }
  // A big page that still fits is an empty page, on both engines.
  const big = await h.call('GET', `/v1/instance/backups/history?page=1000000000&pageSize=200`)
  assert.equal(big.status, 200, big.text)
  assert.deepEqual(big.json.items, [])
  for (const path of [`/v1/instance/backups/history?limit=5`, `/v1/instance/ai/conversations?offset=5`, `${P}/assets/production?limit=10`, `${P}/ai/assistant/conversations?all=1&offset=1`]) {
    const r = await h.call('GET', path)
    assert.deepEqual([r.status, r.json.error?.code], [400, 'bad_request'], `${path}: ${r.text.slice(0, 200)}`)
    assert.match(r.json.error.hint, /page/)
  }
})
