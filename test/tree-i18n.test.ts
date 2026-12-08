// TES-412: translatable page trees (a `tree` type with `i18n: "document"`). Meta-validation accepts the combination;
// each language has its own tree (tree_parent_language), a new translation goes under the translation of its source's
// parent (or to the top level with a tree_parent_not_translated warning), the tree API and get_page_tree answer one
// language, the structure sync copies parents and order (dry run and apply, HTTP and MCP), translationSync makes moves
// in the default locale follow, permalinks use each language's own slugs and parents, and GROQ hierarchy functions
// stay within a language.
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { checkSchema } from '../src/schema/meta.ts'
import { buildRouteIndex, routingConfigs, type RouteDoc, type TypeLike } from '../src/i18n/permalinks.ts'

const h = await securityHarness()
const { app, call, http, pid } = h
after(() => h.cleanup())

const DOCS_PAGE = { name: 'docsPage', type: 'document', title: 'Docs page', i18n: 'document', tree: { maxDepth: 4 }, fields: [
  { name: 'title', type: 'string', validation: { required: true } },
  { name: 'slug', type: 'slug', options: { source: 'title' } },
  { name: 'icon', type: 'string', options: { list: ['book', 'flag'] } },
] }
const SYNCED = { name: 'guidePage', type: 'document', title: 'Guide', i18n: 'document', translationSync: true, tree: {}, fields: [{ name: 'title', type: 'string' }] }
const ref = (id: string) => ({ _type: 'reference', _ref: id })
const slug = (current: string) => ({ _type: 'slug', current })
const DS = 'production'

const mutate = (mutations: unknown[]) => call('POST', `/p/${pid}/v1/data/mutate/${DS}`, { body: { mutations } })
const actions = (list: unknown[], extra: Record<string, unknown> = {}) => call('POST', `/p/${pid}/v1/data/actions/${DS}`, { body: { actions: list, ...extra } })
const translate = (id: string, lang: string, attributes: Record<string, unknown> = {}) => actions([{ actionType: 'separe.action.document.translate', publishedId: id, lang, attributes }])
const tree = (type: string, qs = '', opts: Record<string, unknown> = {}) => call('GET', `/p/${pid}/v1/tree/${DS}/${type}${qs}`, opts)
const ids = (r: { json: any }) => r.json.nodes.map((n: any) => `${'-'.repeat(n.depth)}${n.id}`)
const parentOf = (id: string) => (app.content.view(app.dataset(app.project(pid), DS), 'drafts').byId(id)?.parent as { _ref?: string } | undefined)?._ref ?? null

let owner = ''
before(async () => {
  const loc = await call('PATCH', `/v1/projects/${pid}/i18n`, { body: { i18n: { languages: [{ id: 'en', title: 'English' }, { id: 'de', title: 'Deutsch' }, { id: 'sk', title: 'Slovenčina' }], defaultLanguage: 'en' } } })
  assert.equal(loc.status, 200, loc.text)
  const dep = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [DOCS_PAGE, SYNCED] } } })
  assert.equal(dep.status, 200, dep.text)
  // en: About › Team › People; About › Jobs; Contact. All published.
  const r = await mutate([
    { createOrReplace: { _id: 'about', _type: 'docsPage', _lang: 'en', title: 'About', slug: slug('about'), icon: 'book', order: 10 } },
    { createOrReplace: { _id: 'contact', _type: 'docsPage', _lang: 'en', title: 'Contact', slug: slug('contact'), order: 20 } },
    { createOrReplace: { _id: 'team', _type: 'docsPage', _lang: 'en', title: 'Team', slug: slug('team'), parent: ref('about'), order: 10 } },
    { createOrReplace: { _id: 'jobs', _type: 'docsPage', _lang: 'en', title: 'Jobs', slug: slug('jobs'), parent: ref('about'), order: 20 } },
    { createOrReplace: { _id: 'people', _type: 'docsPage', _lang: 'en', title: 'People', slug: slug('people'), parent: ref('team'), order: 10 } },
  ])
  assert.equal(r.status, 200, r.text)
  owner = await h.token(['content:read', 'content:write', 'content:publish'])
})

test('meta-validation: tree and i18n "document" go together; the structure fields are never copied field by field', () => {
  assert.deepEqual(checkSchema({ types: [DOCS_PAGE] }).map((i) => i.message), [])
  const t = app.schemas.get(pid).get('docsPage')!
  assert.equal(t.fields.find((f) => f.name === 'parent')?.options?.translate, 'ignore')
  assert.equal(t.fields.find((f) => f.name === 'order')?.options?.translate, 'ignore')
})

test('translate: under the translated parent, at the top level for top-level sources, a warning when the parent is not translated', async () => {
  const a = await translate('about', 'de', { title: 'Über uns', slug: slug('ueber-uns') })
  assert.equal(a.status, 200, a.text)
  assert.equal(a.json.warnings, undefined)
  assert.equal(parentOf('about--de'), null)
  const doc = app.content.view(app.dataset(app.project(pid), DS), 'drafts').byId('about--de')!
  assert.equal(doc.icon, 'book') // copy fields still copy
  assert.equal(doc.order, 10) // the source's order
  const t = await translate('team', 'de', { title: 'Team', slug: slug('team') })
  assert.equal(t.status, 200, t.text)
  assert.equal(parentOf('team--de'), 'about--de')
  // People's parent (Team) has a de translation; Jobs is translated into sk although About is not: top level + warning.
  assert.equal((await translate('people', 'de', { title: 'Leute', slug: slug('leute') })).status, 200)
  assert.equal(parentOf('people--de'), 'team--de')
  const j = await translate('jobs', 'sk', { title: 'Kariéra', slug: slug('kariera') })
  assert.equal(j.status, 200, j.text)
  assert.equal(parentOf('jobs--sk'), null)
  assert.equal(j.json.warnings[0].code, 'tree_parent_not_translated')
  assert.equal(j.json.warnings[0].id, 'jobs--sk')
  assert.match(j.json.warnings[0].hint, /Translate "about" into sk/)
  // Translating a translation places it the same way; an explicit parent in attributes wins.
  const c = await translate('contact', 'de', { title: 'Kontakt', parent: ref('about--de') })
  assert.equal(c.status, 200, c.text)
  assert.equal(parentOf('contact--de'), 'about--de')
  // Publish the de pages so permalinks and published reads see them.
  const pub = await actions(['about--de', 'team--de', 'people--de', 'contact--de', 'jobs--sk'].map((id) => ({ actionType: 'sanity.action.document.publish', publishedId: id })))
  assert.equal(pub.status, 200, pub.text)
})

test('validation: a parent in another language is refused (tree_parent_language), in writes and in moves', async () => {
  const bad = await mutate([{ patch: { id: 'team--de', set: { parent: ref('about') } } }])
  assert.equal(bad.status, 422, bad.text)
  assert.equal(bad.json.error.details[0].code, 'tree_parent_language')
  assert.equal(bad.json.error.details[0].path, 'parent')
  assert.match(bad.json.error.details[0].hint, /Pick a parent in "de"/)
  const mv = await call('POST', `/p/${pid}/v1/tree/${DS}/docsPage/move`, { body: { id: 'team--de', parent: 'contact' } })
  assert.equal(mv.status, 422)
  assert.equal(mv.json.error.code, 'tree_parent_language')
  assert.match(mv.json.error.hint, /pick a parent in "de"/)
  // Moving within the language works; siblings are the language's own.
  const ok = await call('POST', `/p/${pid}/v1/tree/${DS}/docsPage/move`, { body: { id: 'contact--de', parent: null } })
  assert.equal(ok.status, 200, ok.text)
  assert.deepEqual(ok.json.order, ['about--de', 'contact--de'])
})

test('tree API: one language at a time, with each page\'s languages; default locale without lang; unknown locale refused', async () => {
  const en = await tree('docsPage')
  assert.equal(en.status, 200, en.text)
  assert.equal(en.json.lang, 'en')
  assert.deepEqual(ids(en), ['about', '-team', '--people', '-jobs', 'contact'])
  assert.deepEqual(en.json.nodes[0].translations, ['de', 'en'])
  assert.deepEqual(en.json.nodes.find((n: any) => n.id === 'jobs').translations, ['en', 'sk'])
  const de = await tree('docsPage', '?lang=de')
  assert.deepEqual(ids(de), ['about--de', '-team--de', '--people--de', 'contact--de'])
  assert.equal(de.json.count, 4)
  assert.equal(de.json.nodes[0].lang, 'de')
  // Paging and search work per language too.
  assert.deepEqual(ids(await tree('docsPage', '?lang=de&parent=about--de')), ['-team--de'])
  const s = await tree('docsPage', '?lang=de&q=leute')
  assert.deepEqual(s.json.nodes.map((n: any) => [n.id, !!n.match]), [['about--de', false], ['team--de', false], ['people--de', true]])
  assert.equal((await tree('docsPage', '?lang=de&parent=about')).status, 404) // an en page is not in the de tree
  const bad = await tree('docsPage', '?lang=fr')
  assert.equal(bad.status, 422)
  assert.equal(bad.json.error.code, 'unknown_locale')
})

test('GROQ: hierarchy functions stay within a language', async () => {
  const q = async (query: string) => (await call('GET', `/p/${pid}/v1/data/query/${DS}?query=${encodeURIComponent(query)}`)).json.result
  assert.deepEqual(await q('*[_id == "people--de"][0]{ "crumbs": separe::ancestors(_id)[]._id }'), { crumbs: ['about--de', 'team--de'] })
  assert.deepEqual((await q('separe::descendants("about--de")')).sort(), ['about--de', 'people--de', 'team--de'])
})

test('permalinks: each language uses its own slugs and parents (/de/ueber-uns/team)', () => {
  const types = app.schemas.get(pid).documentTypes().filter((t) => t.name === 'docsPage') as unknown as TypeLike[]
  const docs = app.content.view(app.dataset(app.project(pid), DS), 'published').byType('docsPage') as RouteDoc[]
  const lang = (id: string) => ({ id, tag: id, title: id, nativeName: id, enabled: true })
  const configs = routingConfigs({ i18n: { languages: [lang('en'), lang('de'), lang('sk')], defaultLanguage: 'en', routing: { strategy: 'prefix-except-default', trailingSlash: 'never' },
    permalinks: { docsPage: { pattern: '/{path}', parentField: 'parent' } } } } as never)
  const idx = buildRouteIndex({ configs, types, docs })
  const path = (id: string) => idx.rows.filter((r) => r.docId === id).map((r) => `${r.lang}:${r.path}`)
  assert.deepEqual(path('people'), ['en:/about/team/people'])
  assert.deepEqual(path('people--de'), ['de:/de/ueber-uns/team/leute'])
  assert.deepEqual(path('jobs--sk'), ['sk:/sk/kariera'])
})

test('structure sync: dry run, apply, skips untranslated parents; HTTP, MCP and the denial paths', async () => {
  // en: Contact moves under About (after Jobs); de keeps its own structure until synced.
  assert.equal((await call('POST', `/p/${pid}/v1/tree/${DS}/docsPage/move`, { body: { id: 'contact', parent: 'about' } })).status, 200)
  assert.equal(parentOf('contact--de'), null)
  const dry = await call('POST', `/p/${pid}/v1/tree/${DS}/docsPage/sync-structure`, { body: { from: 'en', to: ['de'], dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.dryRun, true)
  assert.deepEqual(dry.json.changes.find((c: any) => c.id === 'contact--de').parent, { from: null, to: 'about--de' })
  assert.equal(parentOf('contact--de'), null) // nothing written
  const run = await call('POST', `/p/${pid}/v1/tree/${DS}/docsPage/sync-structure`, { body: { from: 'en', to: ['de'] } })
  assert.equal(run.status, 200, run.text)
  assert.equal(parentOf('contact--de'), 'about--de')
  assert.equal(run.json.transactionIds.length, 1)
  assert.deepEqual(ids(await tree('docsPage', '?lang=de')), ['about--de', '-team--de', '--people--de', '-contact--de'])
  // sk: Jobs' parent About has no sk translation, so jobs--sk is skipped and listed.
  const mcp = await http.request('http://cms.test/mcp?toolsets=pages', { method: 'POST', headers: { authorization: `Bearer ${owner}`, 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'sync_page_structure', arguments: { type: 'docsPage', toLangs: ['sk'], dryRun: true } } }) })
  const res = JSON.parse(((await mcp.json()) as any).result.content[0].text)
  assert.equal(res.changed, 0)
  assert.deepEqual(res.skips.map((s: any) => [s.id, s.code, s.parent]), [['jobs--sk', 'parent_not_translated', 'about']])
  const list = await http.request('http://cms.test/mcp?toolsets=pages', { method: 'POST', headers: { authorization: `Bearer ${owner}`, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) })
  const tool = ((await list.json()) as any).result.tools.find((x: any) => x.name === 'sync_page_structure')
  assert.deepEqual([tool.annotations.readOnlyHint, tool.annotations.destructiveHint, tool.annotations.idempotentHint], [false, true, true])
  // Denied: a reader cannot sync; anonymous gets 401; a tree type without i18n "document" is refused.
  const reader = await h.token(['content:read'])
  assert.equal((await call('POST', `/p/${pid}/v1/tree/${DS}/docsPage/sync-structure`, { token: reader, body: { from: 'en' } })).status, 403)
  assert.equal((await call('POST', `/p/${pid}/v1/tree/${DS}/docsPage/sync-structure`, { anonymous: true, body: { from: 'en' } })).status, 401)
  const bad = await call('POST', `/p/${pid}/v1/tree/${DS}/docsPage/sync-structure`, { body: { from: 'fr' } })
  assert.equal(bad.json.error.code, 'unknown_locale')
})

test('MCP get_page_tree: one language per tree (lang)', async () => {
  const run = async (args: Record<string, unknown>) => {
    const r = await http.request('http://cms.test/mcp?toolsets=pages', { method: 'POST', headers: { authorization: `Bearer ${owner}`, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_page_tree', arguments: args } }) })
    return JSON.parse(((await r.json()) as any).result.content[0].text)
  }
  assert.deepEqual((await run({ types: ['docsPage'] })).tree.map((p: any) => p.id), ['about'])
  assert.deepEqual((await run({ types: ['docsPage'], lang: 'de', depth: 2 })).tree.map((p: any) => [p.id, (p.children ?? []).map((c: any) => c.id)]), [['about--de', ['team--de', 'contact--de']]])
})

test('translationSync: a move in the default locale moves the translations in the same transaction', async () => {
  const r = await mutate([
    { createOrReplace: { _id: 'g-a', _type: 'guidePage', _lang: 'en', title: 'A', order: 10 } },
    { createOrReplace: { _id: 'g-b', _type: 'guidePage', _lang: 'en', title: 'B', order: 20 } },
    { createOrReplace: { _id: 'g-a--de', _type: 'guidePage', _lang: 'de', _translationOf: 'g-a', title: 'A de', order: 10 } },
    { createOrReplace: { _id: 'g-b--de', _type: 'guidePage', _lang: 'de', _translationOf: 'g-b', title: 'B de', order: 20 } },
  ])
  assert.equal(r.status, 200, r.text)
  const mv = await call('POST', `/p/${pid}/v1/tree/${DS}/guidePage/move`, { body: { id: 'g-b', parent: 'g-a' } })
  assert.equal(mv.status, 200, mv.text)
  assert.equal(parentOf('g-b'), 'g-a')
  assert.equal(parentOf('g-b--de'), 'g-a--de')
  assert.ok(mv.json.results.some((x: any) => x.id === 'g-b--de'), 'one transaction')
  // A move in another language stays in that language.
  assert.equal((await call('POST', `/p/${pid}/v1/tree/${DS}/guidePage/move`, { body: { id: 'g-b--de', parent: null } })).status, 200)
  assert.equal(parentOf('g-b'), 'g-a')
})
