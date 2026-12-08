// The Trash item page's model (admin/src/screens/trash/model.ts): the read-only layout of a deleted document (groups as
// sections, fieldsets, empty and hidden fields), the "Other data" keys, localized values per language, who deleted it
// and what it was. The Studio e2e (e2e/tests/trash-detail.spec.ts) checks the page.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { deleter, isEmptyValue, localeEntries, otherKeys, readLayout, wasLabel } from '../admin/src/screens/trash/model.ts'

const post = {
  groups: [{ name: 'content', title: 'Content' }, { name: 'seo', title: 'SEO' }],
  fieldsets: [{ name: 'dates', title: 'Dates' }],
  fields: [
    { name: 'note', type: 'message' },
    { name: 'title', type: 'string', group: 'content' },
    { name: 'publishedAt', type: 'datetime', group: 'content', fieldset: 'dates' },
    { name: 'author', type: 'reference', group: 'content' },
    { name: 'updatedAt', type: 'datetime', group: 'content', fieldset: 'dates' },
    { name: 'seo', type: 'seo', group: 'seo' },
    { name: 'internal', type: 'string', hidden: true },
    { name: 'loose', type: 'string' },
    { name: 'multi', type: 'string', group: ['seo', 'content'] },
    { name: 'stray', type: 'string', group: 'nope' },
  ],
}

test('readLayout: groups become sections in their order, ungrouped fields last; fieldsets sit where their first field is', () => {
  const doc = { title: 'Hi', publishedAt: '2026-11-16T10:00:00Z', author: { _ref: 'a' }, updatedAt: '2026-11-16T11:00:00Z', seo: { title: 'S' }, loose: 'x', multi: 'm', stray: 's', note: 'n' }
  const l = readLayout(post, doc)
  assert.deepEqual(l.sections.map((s) => [s.name, s.title]), [['content', 'Content'], ['seo', 'SEO'], ['', null]])
  const content = l.sections[0].blocks.map((b) => b.kind === 'field' ? b.field.name : `set:${b.set.name}=${b.fields.map((f) => f.name).join('+')}`)
  assert.deepEqual(content, ['title', 'set:dates=publishedAt+updatedAt', 'author'])
  assert.deepEqual(l.sections[1].blocks.map((b) => b.kind === 'field' && b.field.name), ['seo', 'multi'], 'a field in several groups shows in the first')
  assert.deepEqual(l.sections[2].blocks.map((b) => b.kind === 'field' ? b.field.name : `set:${b.set.name}`), ['loose', 'stray'], 'unknown groups count as none')
})

test('readLayout: empty fields are left out (and counted), hidden fields with a value go to the other data, message fields never show', () => {
  const l = readLayout(post, { title: 'Hi', internal: 'secret', seo: { title: '' }, author: null })
  assert.deepEqual(l.sections.map((s) => s.name), ['content'])
  assert.deepEqual(l.hidden.map((f) => f.name), ['internal'])
  assert.ok(l.empty.some((f) => f.name === 'seo'), 'an object without values is empty')
  assert.ok(!l.empty.some((f) => f.name === 'note'))
  assert.deepEqual(readLayout(undefined, { a: 1 }), { sections: [], empty: [], hidden: [] })
  const flat = readLayout({ fields: [{ name: 'a', type: 'string' }] }, { a: 'x' })
  assert.deepEqual(flat.sections.map((s) => s.title), [null], 'no groups: one section')
})

test('isEmptyValue: images and references count even without other values', () => {
  assert.equal(isEmptyValue({ _type: 'image', asset: { _ref: 'image-x' } }), false)
  assert.equal(isEmptyValue({ _type: 'reference', _ref: 'x' }), false)
  assert.equal(isEmptyValue({ _type: 'image' }), true)
  assert.equal(isEmptyValue(false), false)
  assert.equal(isEmptyValue(0), false)
  assert.equal(isEmptyValue([]), true)
})

test('otherKeys: what the type does not define, without system keys or empty values', () => {
  const doc = { _id: 'p', _type: 'post', _rev: 'r', _createdAt: 't', _updatedAt: 't', _lang: 'en', _sites: ['main'], _translationOf: 'q', title: 'Hi', legacy: 'old', blank: '' }
  assert.deepEqual(otherKeys(doc, ['title']), ['_translationOf', 'legacy'])
  assert.deepEqual(otherKeys(null, []), [])
})

test('localeEntries: languages with a value in the project order, then others; a plain value is the default language', () => {
  assert.deepEqual(localeEntries({ de: 'Hallo', en: 'Hello', fr: '', xx: 'X' }, ['en', 'fr', 'de'], 'en'), [['en', 'Hello'], ['de', 'Hallo'], ['xx', 'X']])
  assert.deepEqual(localeEntries('Hello', ['en', 'de'], 'en'), [['en', 'Hello']])
  assert.deepEqual(localeEntries({ _type: 'slug', current: 'x' }, ['en'], 'en'), [['en', { _type: 'slug', current: 'x' }]], 'a typed object is a value, not a language map')
  assert.deepEqual(localeEntries(undefined, ['en'], 'en'), [])
})

test('deleter: a person in the Studio, or the agent, automation, plugin or token that deleted it', () => {
  assert.deepEqual(deleter(null), { kind: 'person', note: null })
  assert.equal(deleter('mcp').kind, 'agent')
  assert.equal(deleter('automation').kind, 'automation')
  assert.equal(deleter('plugin').kind, 'plugin')
  assert.equal(deleter('api').note, 'API token')
  assert.deepEqual(deleter('webhook'), { kind: 'token', note: 'Webhook' })
})

test('wasLabel: published, published with a draft, draft only, media file', () => {
  assert.equal(wasLabel({ kind: 'document', published: true, draft: false }), 'Published')
  assert.equal(wasLabel({ kind: 'document', published: true, draft: true }), 'Published, with unpublished changes')
  assert.equal(wasLabel({ kind: 'document', published: false, draft: true }), 'Draft only')
  assert.equal(wasLabel({ kind: 'asset', published: true, draft: false }), 'Media file')
})
