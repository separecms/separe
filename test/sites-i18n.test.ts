// WS-C: multisite (sites, siteScoped, per-site singletons) and multilanguage (document-level i18n, fallbacks).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { checkSchema } from '../src/schema/meta.ts'
import { diffSchemas } from '../src/schema/diff.ts'
import { runQuery, viewFromDocs } from '../src/query/index.ts'

const dir = mkdtempSync(join(tmpdir(), 'separe-i18n-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-i18n'
const http = createHttpApp(app)
let cookie = ''
let csrf = ''
let pid = ''

async function call(method: string, path: string, opts: { body?: unknown; token?: string; noAuth?: boolean } = {}) {
  const headers: Record<string, string> = {}
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  else if (!opts.noAuth && cookie) { headers.cookie = cookie; headers['x-csrf-token'] = csrf }
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined })
  const set = res.headers.get('set-cookie')
  if (set?.startsWith('separe_session=')) cookie = set.split(';')[0]
  const text = await res.text()
  let json: any
  try { json = JSON.parse(text) } catch { json = text }
  return { status: res.status, json }
}
const actions = (list: unknown[], extra: Record<string, unknown> = {}) => call('POST', `/p/${pid}/v1/data/actions/production`, { body: { actions: list, ...extra } })
const query = async (q: string, params: Record<string, unknown> = {}, perspective = 'drafts') =>
  (await call('POST', `/p/${pid}/v1/data/query/production`, { body: { query: q, params, perspective } })).json.result
const doc = (id: string) => app.content.getDocuments(app.dataset(app.project(pid), 'production'), [id])[0]

const SCHEMA = { types: [
  { name: 'post', type: 'document', siteScoped: true, i18n: 'document', fields: [
    { name: 'title', type: 'string', validation: { required: true } },
    { name: 'slug', type: 'slug', options: { source: 'title' } },
    { name: 'publishedAt', type: 'datetime' },
    { name: 'tone', type: 'string', options: { list: ['friendly', 'formal'] } },
    { name: 'body', type: 'array', of: [{ type: 'block' }] },
    { name: 'tags', type: 'array', of: [{ type: 'string' }], options: { translate: 'copy' } },
  ] },
  { name: 'page', type: 'document', siteScoped: true, fields: [
    { name: 'title', type: 'string', localized: true }, { name: 'slug', type: 'slug', validation: { required: true } },
  ] },
  { name: 'siteSettings', type: 'document', singleton: 'perSite', fields: [{ name: 'siteName', type: 'string', localized: true }] },
  { name: 'author', type: 'document', fields: [{ name: 'name', type: 'string' }] },
] }

test.after(() => rmSync(dir, { recursive: true, force: true }))

test('setup: project with locales, sites, fallbacks (settings are validated)', async () => {
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-i18n', email: 'owner@i18n.dev', password: 'password1234', projectName: 'Multi' } })
  assert.equal(s.status, 201)
  csrf = s.json.csrfToken
  pid = s.json.project.id
  const locales = [{ id: 'en', title: 'English' }, { id: 'sk', title: 'Slovenčina' }, { id: 'cs', title: 'Čeština' }]
  const badLangs = await call('PATCH', `/v1/projects/${pid}/i18n`, { body: { i18n: { languages: locales, fallbacks: { sk: ['sk', 'xx'] } } } })
  assert.equal(badLangs.status, 422)
  assert.equal(badLangs.json.error.code, 'invalid_settings')
  for (const p of ['i18n.fallbacks.sk[0]', 'i18n.fallbacks.sk[1]']) assert.ok(badLangs.json.error.details.some((d: any) => d.path === p), p)
  assert.equal((await call('PATCH', `/v1/projects/${pid}/i18n`, { body: { i18n: { languages: locales, defaultLanguage: 'en', fallbacks: { sk: ['cs'] } } } })).status, 200)
  // A site's languages are sites[i].i18n; the keys they replaced are refused with the new place.
  const bad = await call('PUT', `/v1/projects/${pid}/sites`, { body: { sites: [{ id: 'Main Site', name: '', url: 'nope', locales: ['en'], i18n: { languages: ['de'], defaultLanguage: 'xx' } }] } })
  assert.equal(bad.status, 422)
  assert.equal(bad.json.error.code, 'invalid_settings')
  const paths = bad.json.error.details.map((d: any) => d.path)
  for (const p of ['sites[0].id', 'sites[0].name', 'sites[0].url', 'sites[0].locales', 'sites[0].i18n.languages[0]', 'sites[0].i18n.defaultLanguage']) assert.ok(paths.includes(p), p)
  const ok = await call('PUT', `/v1/projects/${pid}/sites`, { body: {
    sites: [{ id: 'main', name: 'Main', url: 'https://example.com', previewUrl: 'https://example.com/api/draft?path={path}' }, { id: 'blog', name: 'Blog', url: 'https://blog.example.com', i18n: { languages: ['en', 'sk'] } }],
  } })
  assert.equal(ok.status, 200, JSON.stringify(ok.json))
  assert.deepEqual(ok.json.sites.map((x: any) => x.id), ['main', 'blog'])
  const sites = await call('GET', `/v1/projects/${pid}/sites`)
  assert.deepEqual(sites.json.fallbacks, { sk: ['cs'] })
  // Public site list for the website (default dataset is public)
  const pub = await call('GET', `/p/${pid}/v1/sites`, { noAuth: true })
  assert.equal(pub.status, 200)
  assert.deepEqual(pub.json.sites.find((x: any) => x.id === 'blog').locales, ['en', 'sk'])
  assert.deepEqual(pub.json.sites.find((x: any) => x.id === 'main').locales, ['en', 'sk', 'cs'])
  assert.equal(pub.json.sites[0].previewUrl, undefined)
})

test('meta-validation and diff of the type options', async () => {
  const issues = checkSchema({ types: [
    { name: 'x', type: 'object', siteScoped: true, i18n: 'document', fields: [{ name: 'a', type: 'string' }] },
    { name: 'y', type: 'document', singleton: 'perSite', i18n: 'document', fields: [{ name: 'a', type: 'string', translatable: false },
      { name: 'b', type: 'array', of: [{ type: 'object', name: 'item', fields: [{ name: 'c', type: 'string', translatable: true }] }] }] },
    { name: 'z', type: 'document', singleton: 'sometimes', i18n: 'both', fields: [] },
  ] })
  const paths = issues.map((i) => i.path)
  for (const p of ['types[0].siteScoped', 'types[0].i18n', 'types[1].i18n', 'types[1].fields[0].translatable', 'types[2].singleton', 'types[2].i18n']) assert.ok(paths.includes(p), p)
  // TES-532: the older field option `translatable` is gone, on fields and members; the error names the current way.
  const removed = issues.filter((i) => i.path.endsWith('.translatable'))
  assert.deepEqual(removed.map((i) => i.path), ['types[1].fields[0].translatable', 'types[1].fields[1].of[0].fields[0].translatable'])
  assert.match(removed[0].message, /options\.translate: "copy"/)
  assert.match(removed[1].message, /options\.translate: "translate"/)
  const before = { types: [{ name: 'post', type: 'document' as const, fields: [] }] }
  const kinds = diffSchemas(before, { types: [{ name: 'post', type: 'document', siteScoped: true, i18n: 'document', fields: [] }] })
  assert.deepEqual(kinds.map((c) => [c.kind, c.breaking]), [['site_scoped_enabled', true], ['document_i18n_enabled', true]])
  const r = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: SCHEMA } })
  assert.equal(r.status, 200, JSON.stringify(r.json))
})

test('_sites: defaults to all sites, validated, queryable, survives the draft lifecycle', async () => {
  const c = await actions([{ actionType: 'sanity.action.document.create', publishedId: 'about', attributes: { _type: 'page', title: { en: 'About' }, slug: 'about' } }])
  assert.equal(c.status, 200)
  assert.deepEqual(doc('drafts.about')!._sites, ['main', 'blog'])
  // unknown site: strict rejects with the exact path + hint
  const bad = await actions([{ actionType: 'sanity.action.document.edit', publishedId: 'about', patch: { set: { _sites: ['main', 'shop'] } } }], { strict: true })
  assert.equal(bad.status, 422)
  assert.equal(bad.json.error.details[0].path, '_sites[1]')
  assert.equal(bad.json.error.details[0].code, 'unknown_site')
  // empty list: a warning on drafts, an error when publishing
  await actions([{ actionType: 'sanity.action.document.edit', publishedId: 'about', patch: { set: { _sites: [] } } }])
  const blocked = await actions([{ actionType: 'sanity.action.document.publish', publishedId: 'about' }])
  assert.equal(blocked.status, 422)
  assert.equal(blocked.json.error.details[0].code, 'sites_required')
  await actions([{ actionType: 'sanity.action.document.edit', publishedId: 'about', patch: { set: { _sites: ['main', 'main'] } } }])
  assert.deepEqual(doc('drafts.about')!._sites, ['main'], 'duplicates are removed on write')
  assert.equal((await actions([{ actionType: 'sanity.action.document.publish', publishedId: 'about' }])).status, 200)
  assert.deepEqual(doc('about')!._sites, ['main'])
  // A draft change of _sites is visible in drafts, not in published
  await actions([{ actionType: 'sanity.action.document.edit', publishedId: 'about', patch: { set: { _sites: ['blog'] } } }])
  const onBlog = '*[_type == "page" && $site in _sites]._id'
  assert.deepEqual(await query(onBlog, { site: 'blog' }, 'drafts'), ['about'])
  assert.deepEqual(await query(onBlog, { site: 'blog' }, 'published'), [])
  assert.deepEqual(await query(onBlog, { site: 'main' }, 'published'), ['about'])
  // publish → unpublish → restore keeps the field
  await actions([{ actionType: 'sanity.action.document.publish', publishedId: 'about' }])
  const rev = doc('about')!._rev
  await actions([{ actionType: 'sanity.action.document.unpublish', publishedId: 'about' }])
  assert.deepEqual(doc('drafts.about')!._sites, ['blog'])
  await actions([{ actionType: 'sanity.action.document.edit', publishedId: 'about', patch: { set: { _sites: ['main'] } } }])
  await actions([{ actionType: 'separe.action.document.restore', publishedId: 'about', revision: rev }])
  assert.deepEqual(doc('drafts.about')!._sites, ['blog'])
  // Same slug on disjoint sites is fine; on an overlapping site it is not
  await actions([{ actionType: 'sanity.action.document.create', publishedId: 'about-main', attributes: { _type: 'page', title: { en: 'About' }, slug: 'about', _sites: ['main'] } }])
  assert.equal((await actions([{ actionType: 'sanity.action.document.publish', publishedId: 'about-main' }])).status, 200)
  const clash = await actions([{ actionType: 'sanity.action.document.create', attributes: { _type: 'page', slug: 'about', _sites: ['blog', 'main'] } }], { strict: true })
  assert.equal(clash.status, 422)
  assert.equal(clash.json.error.details[0].code, 'unique')
  // Non site-scoped types never keep _sites
  await actions([{ actionType: 'sanity.action.document.create', publishedId: 'ada', attributes: { _type: 'author', name: 'Ada', _sites: ['main'], _lang: 'sk' } }])
  assert.equal(doc('drafts.ada')!._sites, undefined)
  assert.equal(doc('drafts.ada')!._lang, undefined)
})

test('per-site singletons: id <type>--<site>, _sites pinned', async () => {
  const noSite = await actions([{ actionType: 'sanity.action.document.create', attributes: { _type: 'siteSettings' } }])
  assert.equal(noSite.status, 422)
  assert.equal(noSite.json.error.code, 'singleton_id')
  const r = await actions([
    { actionType: 'sanity.action.document.create', site: 'main', attributes: { _type: 'siteSettings', siteName: { en: 'Main' }, _sites: ['blog'] } },
    { actionType: 'sanity.action.document.create', publishedId: 'siteSettings--blog', attributes: { _type: 'siteSettings', siteName: { en: 'Blog' } } },
    { actionType: 'sanity.action.document.publish', publishedId: 'siteSettings--main' }, { actionType: 'sanity.action.document.publish', publishedId: 'siteSettings--blog' },
  ])
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.deepEqual(doc('siteSettings--main')!._sites, ['main'])
  assert.equal((await actions([{ actionType: 'sanity.action.document.create', site: 'main', attributes: { _type: 'siteSettings' } }])).status, 409)
  const wrong = await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: 'drafts.siteSettings--shop', _type: 'siteSettings' } }] } })
  assert.equal(wrong.status, 422)
  assert.deepEqual(await query('*[_type == "siteSettings" && $site in _sites][0].siteName.en', { site: 'blog' }, 'published'), 'Blog')
})

test('translate action: linked draft, copied fields, dryRun, atomic with publish, conflicts', async () => {
  const c = await actions([
    { actionType: 'sanity.action.document.create', publishedId: 'hello', attributes: { _type: 'post', title: 'Hello world', publishedAt: '2026-11-01T09:00:00Z', tone: 'friendly', tags: ['intro'], body: 'Some **text**', _sites: ['blog'] } },
    { actionType: 'sanity.action.document.publish', publishedId: 'hello' },
  ])
  assert.equal(c.status, 200, JSON.stringify(c.json))
  assert.equal(doc('hello')!._lang, 'en', '_lang defaults to the default locale')
  assert.equal(doc('hello')!._translationOf, undefined)
  // dryRun: nothing is written
  const dry = await actions([{ actionType: 'separe.action.document.translate', publishedId: 'hello', lang: 'sk' }], { dryRun: true, returnDocuments: true })
  assert.equal(dry.status, 200)
  assert.equal(dry.json.documents[0]._id, 'drafts.hello--sk')
  assert.equal(doc('drafts.hello--sk'), null)
  // translate + publish in one atomic request; text left empty unless given
  const t = await actions([
    { actionType: 'separe.action.document.translate', publishedId: 'hello', lang: 'sk', attributes: { title: 'Ahoj svet', body: 'Nejaký **text**' } },
    { actionType: 'sanity.action.document.publish', publishedId: 'hello--sk' },
  ])
  assert.equal(t.status, 200, JSON.stringify(t.json))
  const sk = doc('hello--sk')!
  assert.equal(sk._lang, 'sk')
  assert.equal(sk._translationOf, 'hello')
  assert.deepEqual(sk._sites, ['blog'], '_sites copied from the source')
  assert.equal(sk.publishedAt, '2026-11-01T09:00:00.000Z')
  assert.equal(sk.tone, 'friendly', 'enum strings are not translatable')
  assert.deepEqual(sk.tags, ['intro'], 'options.translate: "copy" fields are copied')
  assert.deepEqual(sk.slug, { _type: 'slug', current: 'ahoj-svet' }, 'slug generated from the translated title')
  // Same slug in another language is allowed (uniqueness is per _lang)
  const cs = await actions([{ actionType: 'separe.action.document.translate', publishedId: 'hello--sk', lang: 'cs', copyTranslatable: true }])
  assert.equal(cs.status, 200)
  assert.equal(doc('drafts.hello--cs')!._translationOf, 'hello', 'translating a translation links to the group root')
  assert.equal(doc('drafts.hello--cs')!.title, 'Hello world', 'copyTranslatable copies the source text')
  // conflicts
  const dup = await actions([{ actionType: 'separe.action.document.translate', publishedId: 'hello', lang: 'sk' }])
  assert.equal(dup.status, 409)
  assert.equal(dup.json.error.code, 'translation_exists')
  assert.equal((await actions([{ actionType: 'separe.action.document.translate', publishedId: 'hello', lang: 'en' }])).json.error.code, 'translation_exists')
  assert.equal((await actions([{ actionType: 'separe.action.document.translate', publishedId: 'about', lang: 'sk' }])).json.error.code, 'not_translatable')
  assert.equal((await actions([{ actionType: 'separe.action.document.translate', publishedId: 'hello', lang: 'de' }])).json.error.code, 'unknown_locale')
  // A hand-made second sk translation is rejected by validation
  const second = await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { strict: true, mutations: [{ create: { _id: 'drafts.hello-sk2', _type: 'post', title: 'Iný', _lang: 'sk', _translationOf: 'hello' } }] } })
  assert.equal(second.status, 422)
  assert.equal(second.json.error.details[0].code, 'translation_exists')
  const chain = await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { strict: true, mutations: [{ create: { _id: 'drafts.hello-x', _type: 'post', title: 'X', _lang: 'cs', _translationOf: 'hello--sk' } }] } })
  assert.equal(chain.json.error.details[0].code, 'translation_chain')
})

test('GROQ: separe::translation / translations and locale fallbacks', async () => {
  const r = await query('*[_id == "hello"][0]{ "sk": separe::translation(_id, "sk").title, "cs": separe::translation(_id, "cs")._id, "langs": separe::translations(_id)._lang }', {}, 'published')
  // cs is only a draft → in published, cs falls back to cs → (none) → default "en"
  assert.deepEqual(r, { sk: 'Ahoj svet', cs: 'hello', langs: ['en', 'sk'] })
  const d = await query('separe::translation("hello--sk", "cs")._id', {}, 'drafts')
  assert.equal(d, 'hello--cs')
  // field-level fallback chain: sk → cs → en
  const view = viewFromDocs([{ _id: 'a', _type: 'x', t: { en: 'Hi', cs: 'Ahoj' } }, { _id: 'b', _type: 'x', t: { en: 'Hi' } }])
  const opts = { defaultLocale: 'en', fallbacks: { sk: ['cs'] } }
  assert.deepEqual(runQuery('*[]{ "v": separe::locale(t, $l) }.v', view, { l: 'sk' }, opts), ['Ahoj', 'Hi'])
  assert.deepEqual(runQuery('*[]{ "v": separe::locale(t, $l) }.v', view, { l: 'sk' }, { defaultLocale: 'en' }), ['Hi', 'Hi'])
  // the server applies settings.fallbacks
  await actions([{ actionType: 'sanity.action.document.edit', publishedId: 'about', patch: { set: { title: { en: 'About', cs: 'O nás' } } } }])
  assert.equal(await query('*[_id == "about"][0]{"t": separe::locale(title, "sk")}.t'), 'O nás')
})

test('translation matrix: source, up-to-date, outdated, missing', async () => {
  await sleep(5)
  const m1 = await call('GET', `/p/${pid}/v1/data/translations/production?type=post`)
  assert.equal(m1.status, 200)
  const g = m1.json.types[0].groups.find((x: any) => x.id === 'hello')
  assert.equal(g.translations.en.state, 'source')
  assert.equal(g.translations.sk.state, 'up-to-date')
  assert.equal(g.translations.cs.state, 'up-to-date')
  // blog serves en + sk only, so cs is not expected for a blog-only post
  assert.deepEqual(g.expected, ['en', 'sk'])
  assert.deepEqual(g.missing, [])
  await actions([{ actionType: 'sanity.action.document.edit', publishedId: 'hello', patch: { set: { title: 'Hello, world' } } }])
  const g2 = (await call('GET', `/p/${pid}/v1/data/translations/production/hello--sk`)).json
  assert.equal(g2.root, 'hello')
  assert.equal(g2.group.translations.sk.state, 'outdated')
  assert.deepEqual(g2.group.outdated.sort(), ['cs', 'sk'])
  await sleep(5)
  await actions([{ actionType: 'sanity.action.document.edit', publishedId: 'hello--sk', patch: { set: { title: 'Ahoj, svet' } } }])
  const g3 = (await call('GET', `/p/${pid}/v1/data/translations/production/hello`)).json.group
  assert.equal(g3.translations.sk.state, 'up-to-date')
  assert.equal(g3.translations.sk.status, 'changed')
  // a main-only post expects every project locale
  await actions([{ actionType: 'sanity.action.document.create', publishedId: 'solo', attributes: { _type: 'post', title: 'Solo', _sites: ['main'] } }])
  const solo = (await call('GET', `/p/${pid}/v1/data/translations/production?type=post`)).json.types[0].groups.find((x: any) => x.id === 'solo')
  assert.deepEqual(solo.missing, ['sk', 'cs'])
  assert.equal((await call('GET', `/p/${pid}/v1/data/translations/production?type=page`)).status, 422)
})

test('deleting a source with translations is blocked unless they go too', async () => {
  const blocked = await actions([{ actionType: 'sanity.action.document.delete', publishedId: 'hello' }])
  assert.equal(blocked.status, 409)
  assert.equal(blocked.json.error.code, 'translation_integrity')
  assert.deepEqual(blocked.json.error.details.translations[0].translations.sort(), ['hello--cs', 'hello--sk'])
  const dry = await actions([{ actionType: 'sanity.action.document.delete', publishedId: 'hello' }, { actionType: 'sanity.action.document.delete', publishedId: 'hello--sk' }, { actionType: 'sanity.action.document.delete', publishedId: 'hello--cs' }], { dryRun: true })
  assert.equal(dry.status, 200)
  assert.ok(doc('hello'))
})

test('coverage report and locale management (in-use protection, pruning)', async () => {
  const cov = (await call('GET', `/p/${pid}/v1/i18n/coverage/production`)).json
  const cs = cov.locales.find((l: any) => l.id === 'cs')
  assert.equal(cs.fallbacks.length, 0)
  assert.equal(cov.locales.find((l: any) => l.id === 'sk').fallbacks[0], 'cs')
  assert.ok(cs.fields.total > 0 && cs.fields.filled >= 1)
  assert.ok(cs.usage.documents >= 2, 'about (field value) + hello--cs (_lang)')
  assert.ok(cov.locales[0].documents.post.expected >= 2)
  // removing cs: blocked while content exists
  const locales = [{ id: 'en', title: 'English' }, { id: 'sk', title: 'Slovenčina' }]
  const blocked = await call('PATCH', `/v1/projects/${pid}/i18n`, { body: { i18n: { languages: locales, defaultLanguage: 'en' } } })
  assert.equal(blocked.status, 409)
  assert.equal(blocked.json.error.code, 'locale_in_use')
  const forced = await call('PATCH', `/v1/projects/${pid}/i18n`, { body: { i18n: { languages: locales, defaultLanguage: 'en' }, force: true } })
  assert.equal(forced.status, 200, JSON.stringify(forced.json))
  assert.deepEqual(forced.json.i18n.fallbacks ?? {}, {}, 'fallback chains drop removed locales')
  // and back again with a fallback
  const back = await call('PATCH', `/v1/projects/${pid}/i18n`, { body: { i18n: { languages: [...locales, { id: 'cs', title: 'Čeština' }], defaultLanguage: 'en', fallbacks: { sk: ['cs'] } } } })
  assert.equal(back.status, 200)
  // removing a site still in use
  const sites = (await call('GET', `/v1/projects/${pid}/sites`)).json.sites
  const rm = await call('PUT', `/v1/projects/${pid}/sites`, { body: { sites: sites.filter((s: any) => s.id !== 'blog') } })
  assert.equal(rm.status, 409)
  assert.equal(rm.json.error.code, 'site_in_use')
  assert.equal((await call('PUT', `/v1/projects/${pid}/sites`, { body: { sites: [...sites, { id: 'bad id', name: 'x', url: 'https://x.y' }] } })).status, 422)
})

test('agents: MCP i18n tools, digest, llms.txt and typegen know sites and translations', async () => {
  const t = await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'password1234', label: 'agent', permissions: ['content:read', 'content:write'] } })
  const token = t.json.secret
  const mcp = async (method: string, params?: unknown) => (await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method, params } })).json.result
  const list = await mcp('tools/list')
  const names = list.tools.map((x: any) => x.name)
  assert.ok(names.includes('get_translation_status'))
  for (const n of ['list_sites', 'create_translation', 'get_translation_overview']) assert.ok(!names.includes(n), `0.121: ${n} is gone`)
  const create = list.tools.find((x: any) => x.name === 'create_document')
  // 0.17: the content model is in the server instructions once, not in every tool description.
  const instructions = (await mcp('initialize', { protocolVersion: '2025-11-25' })).instructions
  assert.match(instructions, /\[doc-i18n\]/)
  // 0.121 (SIZE-1): the site rules are in get_schema; the instructions point there.
  assert.match(instructions, /get_schema \(compact\) has every type/)
  assert.match((await mcp('tools/call', { name: 'get_schema', arguments: {} })).content[0].text, /\$site in _sites/)
  assert.doesNotMatch(create.description, /\[doc-i18n\]/)
  assert.ok(create.inputSchema.properties.site)
  // 0.121 (DUP-2): the sites are in get_project_context; the overview of get_translation_status names the i18n types.
  const ctx = await mcp('tools/call', { name: 'get_project_context', arguments: {} })
  assert.deepEqual(ctx.structuredContent.sites.map((s: any) => s.id), ['main', 'blog'])
  const overview = await mcp('tools/call', { name: 'get_translation_status', arguments: {} })
  assert.deepEqual(overview.structuredContent.documentI18nTypes, ['post'])
  // 0.121 (DUP-5): a translation draft is the translate action of run_document_actions.
  const tr = await mcp('tools/call', { name: 'run_document_actions', arguments: { actions: [{ actionType: 'separe.action.document.translate', publishedId: 'solo', lang: 'sk', attributes: { title: 'Sólo' } }] } })
  assert.equal(tr.isError, false, tr.content[0].text)
  assert.equal(doc('drafts.solo--sk')!._translationOf, 'solo')
  const status = await mcp('tools/call', { name: 'get_translation_status', arguments: { id: 'solo', coverage: true } })
  assert.equal(status.structuredContent.group.translations.sk.state, 'up-to-date')
  const llms = (await call('GET', `/p/${pid}/v1/llms.txt`)).json
  assert.match(llms, /## Sites/)
  assert.match(llms, /separe::translation\(id, \$lang\)/)
  assert.match(llms, /translate \{publishedId, lang/)
  // 0.30 (TES-314 R3): the MCP llms.txt resource and the prompts' digest carry the same sites and URL rules.
  const resource = (await mcp('resources/read', { uri: 'separe://llms.txt' })).contents[0].text
  assert.match(resource, /## Sites/)
  assert.match(resource, /\$site in _sites/)
  const prompt = (await mcp('prompts/get', { name: 'translate_document', arguments: { id: 'solo', to: 'sk' } })).messages[0].content.text
  assert.match(prompt, /Sites: main/)
  const ts = (await call('GET', `/v1/projects/${pid}/schema/typescript`)).json
  assert.match(ts, /export type SiteId = "main" \| "blog"/)
  assert.match(ts, /_lang: Locale/)
  assert.match(ts, /_sites: SiteId\[\]/)
})

test('removing a language through PATCH …/i18n drops its fallback chains; null clears them', async () => {
  const before = (await call('GET', `/v1/projects/${pid}/i18n`)).json.i18n
  assert.deepEqual(before.fallbacks, { sk: ['cs'] })
  const fallbacks = async () => (await call('GET', `/v1/projects/${pid}`)).json.project.settings as { i18n: { fallbacks?: unknown }; fallbacks?: unknown }
  const removed = await call('PATCH', `/v1/projects/${pid}/i18n`, { body: { i18n: { languages: before.languages.filter((l: any) => l.id !== 'cs') }, force: true } })
  assert.equal(removed.status, 200, JSON.stringify(removed.json))
  let s = await fallbacks()
  assert.deepEqual([s.i18n.fallbacks, s.fallbacks], [undefined, undefined], 'sk → cs went with cs, not merged back from the old settings')
  // Back with the chain, then cleared with null (TES-016: null clears a key at any depth).
  assert.equal((await call('PATCH', `/v1/projects/${pid}/i18n`, { body: { i18n: { languages: before.languages, fallbacks: { sk: ['cs'] } } } })).status, 200)
  assert.deepEqual((await fallbacks()).i18n.fallbacks, { sk: ['cs'] })
  assert.equal((await call('PATCH', `/v1/projects/${pid}/i18n`, { body: { i18n: { fallbacks: null } } })).status, 200)
  s = await fallbacks()
  assert.deepEqual([s.i18n.fallbacks, s.fallbacks], [undefined, undefined])
})
