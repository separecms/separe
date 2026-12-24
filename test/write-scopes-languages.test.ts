// TES-583: write scopes with languages: only the texts under them in types with localized fields, only the documents in
// them in types with one document per language. The rules of filters and fields are in test/write-scopes.test.ts.
import './all-modules.ts'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness, type Res } from './security-helpers.ts'
import { MODULES, setInstanceModules } from '../src/modules.ts'
import { agents } from '../src/agent/index.ts'
import type { LlmRequest } from '../src/ai/provider.ts'

const h = await securityHarness()
const { app, call, pid } = h
after(() => h.cleanup())
const P = `/v1/projects/${pid}`
const A = `/p/${pid}/v1`

const TYPES = [
  { name: 'article', type: 'document', title: 'Article', siteScoped: true, fields: [
    { name: 'title', type: 'string', title: 'Title', localized: true }, { name: 'slug', type: 'slug', localized: true }, { name: 'price', type: 'number', title: 'Price' },
    { name: 'body', type: 'array', localized: true, of: [{ type: 'block' }] },
    { name: 'intro', type: 'array', of: [{ type: 'block' }] },
    { name: 'seo', type: 'object', fields: [{ name: 'metaTitle', type: 'string', localized: true }, { name: 'noindex', type: 'boolean' }] },
    { name: 'facts', type: 'array', of: [{ type: 'object', name: 'fact', fields: [{ name: 'label', type: 'string', localized: true }, { name: 'value', type: 'number' }] }, { type: 'object', name: 'quote', fields: [{ name: 'text', type: 'string', localized: true }] }] },
    { name: 'photo', type: 'image', fields: [{ name: 'alt', type: 'string', localized: true }] },
    { name: 'card', type: 'object', localized: true, fields: [{ name: 'heading', type: 'string' }, { name: 'text', type: 'string' }] },
    { name: 'secret', type: 'string', localized: true, visibility: 'private' },
    { name: 'tags', type: 'array', localized: true, of: [{ type: 'string' }] },
  ] },
  { name: 'story', type: 'document', title: 'Story', i18n: 'document', translationSync: true, fields: [{ name: 'title', type: 'string' }, { name: 'price', type: 'number', options: { translate: 'copy' } }] },
  { name: 'office', type: 'document', title: 'Office', fields: [{ name: 'name', type: 'string' }] },
]
const EDITOR = ['content:read', 'content:write', 'content:publish', 'assets:write']
const lang = (id: string, title: string) => ({ id, tag: id, title, nativeName: title, enabled: true })

let n = 0
type Auth = { cookie?: string; csrf?: string; token?: string }
const person = async (writeScope: unknown, permissions = EDITOR): Promise<Auth & { role: string }> => {
  const r = await call('POST', `${P}/roles`, { body: { name: `Languages ${++n}`, permissions, writeScope } })
  assert.equal(r.status, 201, r.text)
  const m = await h.member(`lang${n}@ws.test`, r.json.role.id)
  return { cookie: m.cookie, csrf: m.csrf, role: r.json.role.id as string }
}
const auth = (a: Auth | null): Auth => (a?.token ? { token: a.token } : a ? { cookie: a.cookie, csrf: a.csrf } : {})
const send = (a: Auth | null, method: string, path: string, body?: unknown) => call(method, path, { ...auth(a), ...(body === undefined ? {} : { body }) })
const mutate = (a: Auth | null, mutations: unknown[]) => send(a, 'POST', `${A}/data/mutate/production`, { mutations })
const act = (a: Auth | null, ...actions: unknown[]) => send(a, 'POST', `${A}/data/actions/production`, { actions })
const doc = (verb: string, id: string, extra: Record<string, unknown> = {}) => ({ actionType: `${['restore', 'duplicate', 'translate'].includes(verb) ? 'separe' : 'sanity'}.action.document.${verb}`, publishedId: id, ...extra })
const set = (a: Auth | null, id: string, values: Record<string, unknown>) => act(a, doc('edit', id, { patch: { set: values } }))
const raw = (id: string) => app.store.load(app.admin.dataset(pid, 'production')!).get(id) as Record<string, any> | undefined
const ok = (r: Res, what = '') => { assert.ok(r.status < 300, `${what} ${r.status} ${r.text}`); return r.json }
const refused = (r: Res, code: string, what = '') => { assert.equal(r.status, 403, `${what} ${r.status} ${r.text}`); assert.equal(r.json.error.code, code, `${what} ${r.text}`); return r.json.error }
const block = (key: string, text: string) => ({ _type: 'block', _key: key, style: 'normal', markDefs: [], children: [{ _type: 'span', _key: `${key}s`, text, marks: [] }] })
const BODY = { title: { en: 'House', de: 'Haus' }, price: 1, body: { en: [block('a', 'Text')] }, seo: { noindex: false, metaTitle: { en: 'Meta' } },
  facts: [{ _type: 'fact', _key: 'f1', label: { en: 'One' }, value: 1 }, { _type: 'quote', _key: 'q1', text: { en: 'Said' } }], secret: { en: 'x' }, _sites: ['a'] }
const seed = async (id: string, extra: Record<string, unknown> = {}) => { ok(await mutate(null, [{ createOrReplace: { _id: id, _type: 'article', ...structuredClone(BODY), ...extra } }, { delete: { id: `drafts.${id}` } }])) }

let german: Auth & { role: string }
test('setup', async () => {
  setInstanceModules(app, Object.fromEntries(MODULES.map((m) => [m, true])))
  ok(await call('PATCH', `${P}/i18n`, { body: { languages: [lang('en', 'English'), lang('de', 'German'), lang('fr', 'French'), lang('it', 'Italian')], defaultLanguage: 'en' } }))
  ok(await call('PUT', `${P}/sites`, { body: { sites: [{ id: 'a', name: 'A', url: 'https://a.test' }, { id: 'b', name: 'B', url: 'https://b.test' }] } }))
  ok(await call('POST', `${P}/schema/deploy`, { body: { schema: { types: TYPES } } }))
  ok(await mutate(null, [{ create: { _id: 'o1', _type: 'office', name: 'North' } }, { create: { _id: 's-en', _type: 'story', _lang: 'en', title: 'Story', price: 1 } }, { create: { _id: 's-fr', _type: 'story', _lang: 'fr', _translationOf: 's-en', title: 'Histoire', price: 1 } }]))
  german = await person({ locales: ['de'] })
})

test('localized fields: the texts in an allowed language change, at every depth', async () => {
  await seed('a1')
  for (const values of [
    { 'title.de': 'Das Haus' }, { title: { en: 'House', de: 'Ein Haus' } }, { 'body.de': [block('b', 'Text')] }, { 'body.de': [block('c', 'Ganz'), block('d', 'neu')] }, { 'seo.metaTitle.de': 'Meta DE' },
    { 'facts[_key=="f1"].label.de': 'Eins' }, { 'facts[1].text.de': 'Gesagt' }, { 'photo.alt.de': 'Bild' }, { 'card.de': { heading: 'Kopf' } }, { 'slug.de': { _type: 'slug', current: 'haus' } }, { 'tags.de': ['neu'] },
  ]) ok(await set(german, 'a1', values), JSON.stringify(values))
  const d = raw('drafts.a1')!
  assert.deepEqual([d.title, d.facts[0].label, d.seo.metaTitle, d.price], [{ en: 'House', de: 'Ein Haus' }, { en: 'One', de: 'Eins' }, { en: 'Meta', de: 'Meta DE' }, 1])
  ok(await act(german, doc('edit', 'a1', { patch: { unset: ['title.de', 'facts[_key=="f1"].label.de'] } })), 'a text of theirs goes')
  assert.equal(raw('drafts.a1')!.title.de, undefined)
})

test('localized fields: nothing else changes, however it is sent', async () => {
  await seed('a2')
  const paths: Record<string, string[] | undefined> = {}
  const cases: [Record<string, unknown>, string[]][] = [
    [{ 'title.en': 'x' }, ['title.en']], [{ 'title.fr': 'x' }, ['title.fr']], [{ title: 'plain' }, ['title.en']], [{ title: { de: 'only mine' } }, ['title.en']], [{ price: 2 }, ['price']], [{ _sites: ['b'] }, ['_sites']],
    [{ 'body.en': [] }, ['body.en']], [{ body: [block('a', 'x')] }, ['body.en']], [{ 'seo.noindex': true }, ['seo.noindex']], [{ seo: { metaTitle: { en: 'Meta', de: 'x' } } }, ['seo.noindex']],
    [{ 'facts[0].value': 2 }, ['facts[_key=="f1"].value']], [{ 'facts[0].label.en': 'x' }, ['facts[_key=="f1"].label.en']], [{ facts: [BODY.facts[0]] }, ['facts']], [{ facts: [BODY.facts[1], BODY.facts[0]] }, ['facts[0]', 'facts[1]']],
    [{ facts: [...BODY.facts, { _type: 'fact', _key: 'f2', label: { de: 'neu' } }] }, ['facts']], [{ 'photo.asset': { _type: 'reference', _ref: 'image-x' } }, ['photo.asset']], [{ unknownField: 1 }, ['unknownField']],
    [{ 'title.de': 'fine', price: 3 }, ['price']], [{ intro: [block('i', 'neu')] }, ['intro']],
  ]
  for (const [values, expected] of cases) {
    const e = refused(await set(german, 'a2', values), 'field_not_writable', JSON.stringify(values))
    paths[JSON.stringify(values)] = e.details.paths
    if (!expected[0].startsWith('facts[0]')) assert.deepEqual(e.details.paths, expected, JSON.stringify(values))
  }
  for (const patch of [{ unset: ['title'] }, { unset: ['title.en'] }, { unset: ['price'] }, { inc: { price: 1 } }, { insert: { after: 'facts[-1]', items: [{ _type: 'fact', label: { de: 'x' } }] } }, { unset: ['facts[0]'] }]) refused(await act(german, doc('edit', 'a2', { patch })), 'field_not_writable', JSON.stringify(patch))
  const { _sites, ...without } = BODY
  refused(await mutate(german, [{ createOrReplace: { _id: 'a2', _type: 'article', ...without } }]), 'field_not_writable', 'a replace that leaves the websites out')
  ok(await mutate(german, [{ createOrReplace: { _id: 'a2', _type: 'article', ...BODY, title: { ...BODY.title, de: 'Ersetzt' } } }]), 'a replace that sends the rest unchanged')
  assert.equal(raw('a2')!.title.de, 'Ersetzt')
})

test('localized fields: the error names the texts and the languages, without the names of private fields', async () => {
  await seed('a3')
  const e = refused(await set(german, 'a3', { 'title.en': 'x' }), 'field_not_writable')
  assert.deepEqual([e.details.fields, e.details.paths], [['title'], ['title.en']])
  assert.match(e.message, /only texts in German, not "title\.en"/); assert.match(e.hint, /title\.de/)
  ok(await set(null, 'a3', { 'title.en': 'x', 'secret.en': 'y' }))
  const p = refused(await act(german, doc('publish', 'a3')), 'publish_out_of_scope')
  assert.deepEqual([p.details.fields, p.details.hiddenFields, p.details.paths], [['title'], 1, ['title.en']])
  assert.ok(!JSON.stringify(p).includes('secret'))
})

test('localized fields: an object of texts moves as one, and a text block is not opened', async () => {
  await seed('a4', { intro: [{ ...block('i', 'Hi'), markDefs: [{ _type: 'link', _key: 'm', href: 'https://a.test' }] }] })
  refused(await set(german, 'a4', { 'intro[0].markDefs[0].href': 'https://b.test' }), 'field_not_writable', 'inside a shared text')
  refused(await set(german, 'a4', { 'intro[0].children[0].text': 'y' }), 'field_not_writable')
  ok(await set(german, 'a4', { 'card.de': { heading: 'Kopf', text: 'x' } }))
  refused(await set(german, 'a4', { 'card.en': { heading: 'Head' } }), 'field_not_writable')
})

test('localized fields: the document as a whole is not theirs', async () => {
  await seed('a5')
  for (const [what, r] of Object.entries({
    create: await mutate(german, [{ create: { _type: 'article', title: { de: 'Neu' } } }]), delete: await act(german, doc('delete', 'a5')), unpublish: await act(german, doc('unpublish', 'a5')), duplicate: await act(german, doc('duplicate', 'a5')),
    recreate: await mutate(german, [{ delete: { id: 'a5' } }, { create: { _id: 'a5', _type: 'article', ...BODY } }]),
  })) refused(r, 'field_not_writable', what)
  refused(await set(german, 'o1', { name: 'x' }), 'field_not_writable', 'a type without texts per language')
})

test('publishing: their texts go live, nobody else\'s changes do', async () => {
  await seed('a6')
  ok(await set(german, 'a6', { 'title.de': 'Live' })); ok(await act(german, doc('publish', 'a6')))
  assert.equal(raw('a6')!.title.de, 'Live')
  ok(await set(null, 'a6', { 'title.en': 'Draft of somebody' })); ok(await set(german, 'a6', { 'title.de': 'Noch einmal' }))
  const e = refused(await act(german, doc('publish', 'a6')), 'publish_out_of_scope')
  assert.deepEqual(e.details.paths, ['title.en'])
  refused(await act(german, { actionType: 'sanity.action.document.discard', draftId: 'drafts.a6' }), 'field_not_writable', 'throws away the change of somebody else')
  const info = ok(await send(german, 'GET', `${A}/data/info/production/a6`)).writeScope
  assert.deepEqual([info.canEdit, info.canPublish, info.fieldsOnly, info.locales, info.publishBlockedBy], [true, false, true, ['de'], { fields: ['title'], paths: ['title.en'] }])
  assert.deepEqual(info.readOnlyFields, ['price', 'intro', '_sites']); assert.match(info.limit, /only content in German/)
  ok(await act(null, doc('publish', 'a6')))
})

test('a value stored under a removed language does not open the default language\'s neighbours', async () => {
  // A field of objects or lists with a language the project no longer has is read as one value of the default language.
  const english = await person({ locales: ['en'] })
  await seed('a7', { card: { en: { heading: 'Head' }, de: { heading: 'Kopf' } } })
  for (const l of ['es', 'xx']) refused(await set(english, 'a7', { card: { en: { heading: 'Head' }, de: { heading: 'changed' }, [l]: { heading: 'x' } } }), 'field_not_writable', l)
  refused(await set(english, 'a7', { tags: { en: ['a'], de: ['mine'], xx: ['x'] } }), 'field_not_writable')
  ok(await set(english, 'a7', { 'card.en': { heading: 'New' } })); ok(await set(english, 'a7', { title: { en: 'x', de: 'Haus' } }))
  assert.equal(raw('drafts.a7')!.card.de.heading, 'Kopf')
})

test('a stored plain value is the default language\'s text', async () => {
  // Stored before the field had languages: the schema gets them later.
  const schema = (localized: boolean) => call('POST', `${P}/schema/deploy`, { body: { schema: { types: [...TYPES, { name: 'old', type: 'document', fields: [{ name: 'title', type: 'string', localized }] }] } } })
  ok(await schema(false)); ok(await mutate(null, [{ create: { _id: 'old1', _type: 'old', title: 'Plain' } }])); ok(await schema(true))
  assert.equal(raw('old1')!.title, 'Plain')
  refused(await set(german, 'old1', { title: { en: 'Other', de: 'Neu' } }), 'field_not_writable'); refused(await set(german, 'old1', { title: 'Neu' }), 'field_not_writable')
  ok(await set(german, 'old1', { title: { en: 'Plain', de: 'Neu' } }))
})

test('one document per language: only documents in their languages, and a translation into one of them', async () => {
  const e = refused(await set(german, 's-en', { title: 'x' }), 'document_out_of_scope')
  assert.deepEqual([e.details.language, e.details.writeScope], ['en', { filter: null, fields: null, locales: ['de'] }]); assert.match(e.message, /English/)
  refused(await act(german, doc('delete', 's-fr')), 'document_out_of_scope')
  const own = refused(await mutate(german, [{ create: { _id: 's-new', _type: 'story', title: 'No language' } }]), 'document_out_of_scope')
  assert.deepEqual(own.details.initial, { _lang: 'de' })
  refused(await act(german, doc('translate', 's-en', { lang: 'it', translationId: 's-it' })), 'document_out_of_scope')
  ok(await act(german, doc('translate', 's-en', { lang: 'de', translationId: 's-de', attributes: { title: 'Geschichte' } })))
  ok(await set(german, 's-de', { title: 'Eine Geschichte' }))
  refused(await set(german, 's-de', { _lang: 'fr' }), 'document_out_of_scope', 'the change takes it out')
  ok(await act(german, doc('publish', 's-de'))); ok(await act(german, doc('unpublish', 's-de')))
  ok(await mutate(german, [{ create: { _id: 's-own', _type: 'story', _lang: 'de', title: 'Neu' } }])); ok(await act(german, doc('delete', 's-own', { includeDrafts: ['drafts.s-own'] })))
})

test('translation sync changes the other languages for the person who changes the source', async () => {
  const english = await person({ locales: ['en'] })
  ok(await act(null, doc('publish', 's-de')))
  ok(await mutate(english, [{ patch: { id: 's-en', set: { price: 7 } } }]))
  assert.equal(raw('s-fr')!.price, 7)
  refused(await set(english, 's-fr', { price: 8 }), 'document_out_of_scope')
})

test('all three together: every one must allow the change', async () => {
  const p = await person({ filter: 'price == 1', fields: ['title'], locales: ['de'] })
  await seed('b1'); await seed('b2', { price: 2 })
  ok(await set(p, 'b1', { 'title.de': 'x' }))
  refused(await set(p, 'b1', { 'title.en': 'x' }), 'field_not_writable'); refused(await set(p, 'b1', { 'seo.metaTitle.de': 'x' }), 'field_not_writable'); refused(await set(p, 'b2', { 'title.de': 'x' }), 'document_out_of_scope')
  const none = await person({ locales: [] })
  refused(await set(none, 'b1', { 'title.de': 'y' }), 'field_not_writable'); refused(await set(none, 's-de', { title: 'y' }), 'document_out_of_scope')
})

test('an old revision comes back only when it differs in their texts', async () => {
  const admin = await person(null) // three people, so the history keeps every step
  await seed('b3')
  const first = raw('b3')!._rev
  ok(await mutate(german, [{ patch: { id: 'b3', set: { 'title.de': 'Zwei' } } }]))
  const second = raw('b3')!._rev
  ok(await act(german, doc('restore', 'b3', { revision: first })), 'only German differs'); ok(await act(german, { actionType: 'sanity.action.document.discard', draftId: 'drafts.b3' }))
  ok(await mutate(admin, [{ patch: { id: 'b3', set: { 'title.en': 'Two' } } }]))
  for (const revision of [first, second]) refused(await act(german, doc('restore', 'b3', { revision })), 'field_not_writable')
})

test('releases: a version is a change like any other', async () => {
  await seed('c1'); await seed('c2')
  const create = async (id: string) => { ok(await act(null, { actionType: 'sanity.action.release.create', releaseId: id, metadata: { title: id, releaseType: 'asap' } })); return id }
  const version = (a: Auth | null, rel: string, id: string, values: Record<string, unknown>) => act(a, { actionType: 'sanity.action.document.edit', publishedId: id, versionId: `versions.${rel}.${id}`, patch: { set: values } })
  const publish = (a: Auth | null, rel: string) => act(a, { actionType: 'sanity.action.release.publish', releaseId: rel })
  const rel = await create('langs')
  ok(await version(german, rel, 'c1', { 'title.de': 'Version' }))
  refused(await version(german, rel, 'c1', { 'title.en': 'Version' }), 'field_not_writable'); refused(await version(german, rel, 's-fr', { title: 'x' }), 'document_out_of_scope')
  refused(await act(german, { actionType: 'sanity.action.document.version.unpublish', publishedId: 'c2', versionId: `versions.${rel}.c2` }), 'field_not_writable')
  ok(await version(null, rel, 'c1', { price: 9 }))
  refused(await publish(german, rel), 'publish_out_of_scope')
  const mine = await create('langs2')
  ok(await version(german, mine, 'c2', { 'title.de': 'Aus dem Release' })); ok(await publish(german, mine))
  assert.equal(raw('c2')!.title.de, 'Aus dem Release')
})

test('schedules, bulk changes, imports and the Trash follow the languages', async () => {
  await seed('c3'); await seed('c4')
  const plan = (a: Auth | null, documentId: string, action = 'publish') => send(a, 'POST', `${A}/schedules/production`, { documentId, action, at: new Date(Date.now() + 3600e3).toISOString() })
  refused(await plan(german, 'c3', 'unpublish'), 'field_not_writable'); refused(await plan(german, 's-fr', 'unpublish'), 'document_out_of_scope')
  ok(await set(null, 'c3', { 'title.en': 'x' })); refused(await plan(german, 'c3'), 'publish_out_of_scope')
  const bulk = async (params: Record<string, unknown>, action = 'setField') => ok(await send(german, 'POST', `${A}/data/bulk/production`, { ids: ['c4', 's-fr'], action, params }))
  assert.equal((await bulk({ field: 'price', value: 5 })).ok, 0); assert.equal((await bulk({}, 'trash')).ok, 0)
  const lines = [{ _id: 'c4', _type: 'article', ...BODY, price: 99 }, { _id: 's-fr', _type: 'story', _lang: 'fr', title: 'Importé' }].map((d) => JSON.stringify(d)).join('\n')
  for (const as of ['draft', 'published']) await call('POST', `${A}/import/production?conflict=overwrite&as=${as}`, { ...auth(german), raw: lines, headers: { 'content-type': 'application/x-ndjson' } })
  assert.deepEqual([raw('c4')!.price, raw('drafts.c4'), raw('s-fr')!.title, raw('drafts.s-fr')], [1, undefined, 'Histoire', undefined])
  ok(await mutate(null, [{ delete: { id: 'c4' } }]))
  await send(german, 'POST', `${A}/trash/production/restore`, { ids: ['c4'] })
  assert.equal(raw('c4') ?? raw('drafts.c4'), undefined)
})

test('AI and translation jobs: refused or left out before a model is paid for', async () => {
  let calls = 0
  agents(app).setProvider({ name: 'fake', model: 'fake-1', complete: async (req: LlmRequest) => { calls++; return { output: Object.fromEntries(Object.keys((req.jsonSchema as { properties?: object }).properties ?? {}).map((k) => [k, 'KI'])), usage: { inputTokens: 1, outputTokens: 1 }, model: 'fake-1' } } } as never)
  app.admin.updateProject(pid, { settings: { ai: { enabled: true, roles: ['owner', 'admin', 'editor'] } } } as never)
  const p = await person({ locales: ['de'] }, [...EDITOR, 'ai:use'])
  await seed('ai1', { title: { en: 'House' } })
  const ai = (body: Record<string, unknown>) => send(p, 'POST', `${A}/agent/action/production`, body)
  refused(await ai({ action: 'translate', documentId: 'ai1', to: ['fr'] }), 'field_not_writable'); refused(await ai({ action: 'translate', documentId: 'ai1', to: ['de', 'fr'], dryRun: true }), 'field_not_writable')
  refused(await ai({ action: 'transform', documentId: 'ai1', paths: ['title'], locale: 'en', instruction: 'x' }), 'field_not_writable'); refused(await ai({ action: 'translate', documentId: 's-en', to: ['it'] }), 'document_out_of_scope')
  refused(await ai({ action: 'generate', type: 'story', instruction: 'x', locale: 'fr' }), 'document_out_of_scope')
  assert.equal(calls, 0, 'no model call was paid for')
  ok(await ai({ action: 'translate', documentId: 'ai1', to: ['de'], paths: ['title'] })); assert.deepEqual(raw('drafts.ai1')!.title, { en: 'House', de: 'KI' })
  const made = JSON.stringify(ok(await ai({ action: 'generate', type: 'story', instruction: 'x' }))).match(/drafts\.([\w-]+)/)![1]
  assert.equal(raw(`drafts.${made}`)!._lang, 'de', 'a new document starts in their first language')
  agents(app).resetProvider()
  await seed('ai2')
  const job = (body: Record<string, unknown>) => send(p, 'POST', `${P}/translation/jobs`, { ids: ['ai2', 's-en'], provider: 'agent', ...body })
  const plan = ok(await job({ dryRun: true, scope: 'all' }))
  assert.deepEqual([...new Set(plan.preview.map((i: { targetLocale: string }) => i.targetLocale))], ['de'], JSON.stringify(plan))
  assert.ok(plan.skipped.some((x: { reason: string; locale: string }) => x.reason === 'out_of_scope' && x.locale === 'fr'))
  const none = await job({ targetLocales: ['fr'], scope: 'all' }); assert.equal(none.json.error.code, 'nothing_to_translate'); assert.match(none.json.error.hint, /out_of_scope/)
})

test('MCP: copying values between languages, and what an agent with a limited token reads about it', async () => {
  await seed('m1', { title: { en: 'House' } })
  const token = await h.token(EDITOR, { writeScope: { locales: ['de'] } })
  const tool = async (name: string, args: Record<string, unknown>) => {
    const r = (await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })).json.result
    return { isError: !!r.isError, data: JSON.parse(r.content[0].text) }
  }
  const no = await tool('copy_locale_values', { id: 'm1', fromLang: 'en', toLang: 'fr', fields: ['title'] }); assert.equal(no.data.error.code, 'field_not_writable')
  assert.equal((await tool('copy_locale_values', { id: 'm1', fromLang: 'en', toLang: 'de', fields: ['title'] })).isError, false)
  assert.deepEqual((await tool('get_project_context', {})).data.scope.writeScopes, [{ filter: null, fields: null, locales: ['de'] }])
  assert.match(JSON.stringify((await tool('whoami', {})).data), /"locales":\["de"\]/)
})

test('who sees what: whoami, the editor and the check before saving name the languages', async () => {
  await seed('d1')
  const me = ok(await send(german, 'GET', P))
  assert.deepEqual(me.access?.scope?.writeScopes ?? me.scope?.writeScopes ?? me.project?.scope?.writeScopes, [{ filter: null, fields: null, locales: ['de'] }], JSON.stringify(me).slice(0, 600))
  const check = ok(await call('POST', `${P}/roles/check`, { body: { writeScope: { locales: ['de', 'xx'] }, dataset: 'production' } }))
  assert.match(check.limit, /only content in German/); assert.ok(check.warnings.some((w: string) => /language xx/.test(w)), JSON.stringify(check.warnings))
  const by = Object.fromEntries(check.matches.byType.map((t: { type: string; matches: number }) => [t.type, t.matches]))
  assert.equal(by.office, 0); assert.ok(by.article > 0)
  assert.deepEqual(check.create, { story: { _lang: 'de' } })
})
