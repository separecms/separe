// TES-863: what a Content list's first-level field filters and its Language and Sites columns need from saved views:
// "does not include" (`!in`) keeps documents without the list, an empty list is "not set", `_lang` and `_sites` are
// columns (and `_sites` a filter) of the types that have them and nothing else, and a translated type's default table
// shows the language. The Studio side is test/content-filter-fields.test.ts.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness, documentViewsUrl } from './security-helpers.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const call: typeof h.call = (method, path, opts) => h.call(method, documentViewsUrl(path), opts)
const V = `/v1/projects/${h.pid}/datasets/production/views`
const P = `/p/${h.pid}/v1`

const TYPES = [
  { name: 'cat', type: 'document', fields: [{ name: 'title', type: 'string' }] },
  { name: 'article', type: 'document', i18n: 'document', siteScoped: true, fields: [
    { name: 'title', type: 'string' },
    { name: 'cats', type: 'array', of: [{ type: 'reference', to: [{ type: 'cat' }] }] },
    { name: 'tags', type: 'array', of: [{ type: 'string' }] },
  ] },
  { name: 'note', type: 'document', fields: [{ name: 'title', type: 'string' }] },
]
const ref = (id: string) => ({ _type: 'reference', _ref: id, _key: id })

test('setup: categories and articles with and without categories, tags, languages and sites', async () => {
  assert.equal((await call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: TYPES } } })).status, 200)
  const mutations = [
    { createOrReplace: { _id: 'news', _type: 'cat', title: 'News' } }, { createOrReplace: { _id: 'guides', _type: 'cat', title: 'Guides' } },
    { createOrReplace: { _id: 'a1', _type: 'article', title: 'One', cats: [ref('news')], tags: ['x', 'y'], _lang: 'en', _sites: ['blog'] } },
    { createOrReplace: { _id: 'a2', _type: 'article', title: 'Two', cats: [ref('guides'), ref('news')], tags: ['y'], _lang: 'en', _sites: ['blog', 'shop'] } },
    { createOrReplace: { _id: 'a3', _type: 'article', title: 'Three', cats: [], _lang: 'en', _sites: ['shop'] } },
    { createOrReplace: { _id: 'a4', _type: 'article', title: 'Four', _lang: 'en' } },
  ]
  const m = await call('POST', `${P}/data/mutate/production`, { body: { mutations } })
  assert.equal(m.status, 200, m.text)
})

async function ids(filter: unknown[], extra: Record<string, unknown> = {}) {
  const r = await call('POST', `${V}/default.article.table/rows`, { body: { limit: 50, view: { name: 'Q', kind: 'table', filter, sort: [{ field: '_id', dir: 'asc' }], ...extra } } })
  assert.equal(r.status, 200, r.text)
  return r.json.rows.map((x: { _id: string }) => x._id)
}

test('is any of / is none of: an OR group of "in", and "!in" keeps documents without the list', async () => {
  assert.deepEqual(await ids([{ any: [{ field: 'cats', op: 'in', value: 'guides' }, { field: 'cats', op: '!defined' }] }]), ['a2', 'a3', 'a4'])
  assert.deepEqual(await ids([{ field: 'cats', op: '!in', value: 'news' }]), ['a3', 'a4'])
  assert.deepEqual(await ids([{ field: 'tags', op: '!in', value: 'x' }]), ['a2', 'a3', 'a4'])
  assert.deepEqual(await ids([{ field: 'cats', op: 'defined' }]), ['a1', 'a2'], 'an empty list is not set')
  assert.deepEqual(await ids([{ field: 'cats', op: '!defined' }]), ['a3', 'a4'])
})

test('the language and the sites: columns with values, and the sites a filter', async () => {
  const r = await call('POST', `${V}/default.article.table/rows`, { body: { limit: 50, view: { name: 'Q', kind: 'table', columns: ['_lang', '_sites'], sort: [{ field: '_id', dir: 'asc' }] } } })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.rows.map((x: { values: Record<string, unknown> }) => [x.values._lang, x.values._sites ?? null]), [['en', ['blog']], ['en', ['blog', 'shop']], ['en', ['shop']], ['en', null]])
  assert.deepEqual(await ids([{ field: '_sites', op: 'in', value: 'shop' }]), ['a2', 'a3'])
  assert.deepEqual(await ids([{ field: '_sites', op: '!in', value: 'blog' }]), ['a3', 'a4'])
  // A saved view keeps them; a type without languages or sites has no such columns.
  const saved = await call('PUT', `${V}/articles`, { body: { type: 'article', name: 'Articles', kind: 'table', columns: ['cats', '_lang', '_sites'], filter: [{ field: '_sites', op: 'in', value: 'blog' }] } })
  assert.equal(saved.status, 201, saved.text)
  assert.deepEqual(saved.json.view.columns, ['cats', '_lang', '_sites'])
  const bad = await call('PUT', `${V}/notes`, { body: { type: 'note', name: 'Notes', kind: 'table', columns: ['_lang'] } })
  assert.equal(bad.status, 422)
  assert.equal(bad.json.error.code, 'view_invalid')
  await call('DELETE', `${V}/articles`)
})

test('a translated type\'s default table shows the language (the sites only with more than one site)', async () => {
  const r = await call('GET', `${V}?type=article`)
  assert.equal(r.status, 200, r.text)
  const table = r.json.views.find((v: { id: string }) => v.id === 'default.article.table')
  assert.deepEqual(table.columns, ['status', 'cats', 'tags', '_lang'])
  assert.ok(!(await call('GET', `${V}?type=note`)).json.views[0].columns.includes('_lang'))
})
