// TES-950: the parts of a value that changed (admin/src/lib/value-diff.ts), as the History screen and the reviews show
// them: down to the leaves, named by the field titles, without the parts that are the same.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { changedParts, idsIn, readerOf, sameValue, type DiffField, type DiffSchema } from '../admin/src/lib/value-diff.ts'
import { valueText } from '../admin/src/lib/value-text.ts'

const schema: DiffSchema = {
  locales: [{ id: 'en', title: 'English' }, { id: 'de', title: 'German' }], defaultLocale: 'en',
  types: [{ name: 'seo', type: 'object', fields: [
    { name: 'siteName', type: 'string' }, { name: 'tagline', type: 'string', title: 'Tagline', localized: true },
    { name: 'kind', type: 'string', options: { list: [{ value: 'organization', title: 'Organization' }, { value: 'person', title: 'A person' }] } }, { name: 'image', type: 'image' },
  ] }, { name: 'card', title: 'Card', type: 'object', fields: [{ name: 'title', type: 'string' }, { name: 'on', type: 'boolean', title: 'Shown' }] }],
}
const seo: DiffField = { name: 'seo', type: 'seo' }
const said = (a: unknown, b: unknown, f?: DiffField) => changedParts(a, b, f, schema).map((p) => [p.titles.join(' › '), p.before, p.after])
const image = (id: string, more = {}) => ({ _type: 'image', asset: { _type: 'reference', _ref: id }, ...more })

test('objects go down to the leaves; the same parts and the order of keys are left out', () => {
  const a = { _type: 'seo', siteName: 'Acme', tagline: { en: 'Old line', de: 'Zeile' }, kind: 'organization', image: image('image-1') }
  const b = { image: image('image-1'), kind: 'organization', tagline: { de: 'Zeile', en: 'New line' }, siteName: 'Acme', _type: 'seo' }
  assert.deepEqual(said(a, b, seo), [['Tagline › English', 'Old line', 'New line']])
  assert.deepEqual(said(a, { ...b, tagline: a.tagline }, seo), [])
  assert.ok(sameValue({ x: null }, {}))
  // A whole object that is new shows its parts; empty ones do not count.
  assert.deepEqual(said(undefined, { _type: 'seo', siteName: 'Acme', tagline: { en: '' } }, seo), [['Site name', undefined, 'Acme']])
})

test('without a field the keys are labels, and an object of languages is still read as one', () => {
  assert.deepEqual(said({ metaTitle: { en: 'A' }, n: 1 }, { metaTitle: { en: 'B' }, n: 1 }), [['Meta title › English', 'A', 'B']])
  // A plain value of a localized field is the default language's.
  assert.deepEqual(said('Hi', { en: 'Hi', de: 'Hallo' }, { type: 'string', localized: true }), [['German', undefined, 'Hallo']])
})

test('lists: changed, new and removed items by name, a new order, words as one text', () => {
  const list: DiffField = { name: 'cards', type: 'array', of: [{ type: 'card' }] }
  const card = (k: string, title: string, on = true) => ({ _key: k, _type: 'card', title, on })
  assert.deepEqual(said([card('a', 'One'), card('b', 'Two'), card('c', 'Three')], [card('c', 'Three'), card('a', 'One', false), card('n', 'New')], list), [
    ['Card 2 (One) › Shown', true, false],
    ['Card 3 (New)', undefined, card('n', 'New')],
    ['Card 2 (Two)', card('b', 'Two'), undefined],
    ['Order', 'Card 2 (One), Card 1 (Three)', 'Card 1 (Three), Card 2 (One)'],
  ])
  assert.deepEqual(said(['a', 'b'], ['a', 'c']), [['', ['a', 'b'], ['a', 'c']]])
})

test('references, pictures, rich text and json stay whole; the texts of a picture are parts', () => {
  const ref = (id: string) => ({ _type: 'reference', _ref: id })
  assert.deepEqual(said(ref('a'), ref('b')), [['', ref('a'), ref('b')]])
  assert.deepEqual(changedParts(image('image-1', { alt: 'Old' }), image('image-1', { alt: 'New' })).map((p) => p.titles), [['Alt']])
  assert.deepEqual(changedParts(image('image-1'), image('image-2')).map((p) => [p.titles.length, (p.after as { asset: { _ref: string } }).asset._ref]), [[0, 'image-2']])
  assert.equal(changedParts([{ ...ref('a'), _key: 'k' }], [{ ...ref('a'), _key: 'k' }, { ...ref('b'), _key: 'l' }]).length, 1)
  const block = (t: string) => [{ _type: 'block', _key: 'x', children: [{ _type: 'span', text: t }] }]
  assert.equal(changedParts({ body: block('a') }, { body: block('b') })[0].titles[0], 'Body')
  assert.equal(changedParts({ a: { b: 1 } }, { a: { b: 2 } }, { type: 'json' })[0].path.length, 0)
  assert.deepEqual([...idsIn({ x: [ref('drafts.a')], y: image('image-1') })].sort(), ['a', 'image-1'])
})

test('a value in the words of the editor: titles, options, Yes and No', () => {
  assert.equal(valueText({ _type: 'seo', kind: 'person', tagline: { de: 'Hallo' } }, '', readerOf(seo, schema)), 'Kind: A person\nTagline: German: Hallo')
  assert.equal(valueText({ _type: 'card', on: false }, '', readerOf({ type: 'card' }, schema)), 'Shown: No')
})

test('a byline: the credits by position, the titles of the people the reader may see, the id of the others', () => {
  const byline: DiffField = { name: 'author', type: 'byline' }
  const credit = (k: string, id: string, role = 'author') => ({ _key: k, _type: 'bylineCredit', person: { _type: 'reference', _ref: id }, role })
  assert.deepEqual(said([credit('a', 'amara')], [credit('a', 'kenji')], byline), [['Credit 1 › Person', { _type: 'reference', _ref: 'amara' }, { _type: 'reference', _ref: 'kenji' }]])
  const reader = readerOf(byline, schema, (id) => ({ amara: 'Amara Mensah' })[id])
  assert.equal(valueText([credit('a', 'drafts.amara'), credit('b', 'hidden', 'photos')], '', reader), '- Person: Amara Mensah\n  Role: Author\n- Person: hidden\n  Role: Photos')
})
