// TES-351 (0.30): the article block types gallery, code and table, as fields and as Portable Text members: loose
// agent input is normalized, bad values get stable codes, typegen, JSON Schema, the agent digest, translation policy,
// and a schema object type with the same name still wins over the built-in type.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setup } from './fields-helpers.ts'
import { checkSchema } from '../src/schema/meta.ts'
import { generateTypes } from '../src/schema/typegen.ts'
import { schemaJsonSchema } from '../src/schema/jsonschema.ts'
import { schemaDigest } from '../src/schema/digest.ts'
import { SchemaIndex } from '../src/schema/builtins.ts'
import { isTranslatableField } from '../src/schema/i18n.ts'
import { getFieldType, describeFieldTypeDef } from '../src/schema/fields/index.ts'
import { parseLineList, parseTableText, normalizeLanguage } from '../src/schema/fields/types/article.ts'
import type { SchemaDefinition } from '../src/schema/types.ts'

const SCHEMA: SchemaDefinition = { types: [{
  name: 'article', type: 'document', fields: [
    { name: 'title', type: 'string' },
    { name: 'photos', type: 'gallery', validation: { max: 3 }, fields: [{ name: 'credit', type: 'string' }] },
    { name: 'snippet', type: 'code', options: { languageAlternatives: [{ title: 'TypeScript', value: 'typescript' }, { title: 'Shell', value: 'sh' }] } },
    { name: 'prices', type: 'table' },
    { name: 'body', type: 'array', of: [{ type: 'block' }, { type: 'gallery' }, { type: 'code' }, { type: 'table' }, { type: 'embed' }] },
  ],
}] }

const img = (ref: string) => ({ _type: 'image', asset: { _type: 'reference', _ref: ref } })

test('the article block types are registered and the schema using them is valid', () => {
  assert.deepEqual(checkSchema(SCHEMA), [])
  for (const n of ['gallery', 'code', 'table']) {
    const d = describeFieldTypeDef(getFieldType(n)!)
    assert.equal(d.stores, 'json', n)
    assert.ok(d.agentHint.includes(`"_type":"${n}"`), `${n} hint`)
    assert.ok(d.groq, `${n} groq`)
  }
  const bad = checkSchema({ types: [{ name: 'x', type: 'document', fields: [
    { name: 'g', type: 'gallery', options: { hotspot: 'yes' } }, { name: 'c', type: 'code', options: { languageAlternatives: 'ts' } },
  ] }] } as never)
  assert.ok(bad.some((i) => i.path === 'types[0].fields[0].options.hotspot'), JSON.stringify(bad))
  assert.ok(bad.some((i) => i.path === 'types[0].fields[1].options.languageAlternatives'), JSON.stringify(bad))
})

test('gallery: asset ids and image lists become a gallery, images are validated, counts and display are checked', () => {
  const { write } = setup(SCHEMA)
  const r = write('article', { title: 'G', photos: ['image-a', { asset: 'image-b', alt: 'B', caption: 'Bee', credit: 'Ann' }] })
  assert.equal(r.doc.photos._type, 'gallery')
  assert.deepEqual(r.doc.photos.images.map((i: any) => [i._type, i.asset._ref, typeof i._key]), [['image', 'image-a', 'string'], ['image', 'image-b', 'string']])
  assert.equal(r.doc.photos.images[1].caption, 'Bee')
  assert.ok(r.codes.includes('photos.images[0].asset:asset_missing'), r.codes.join())
  assert.equal(r.warn.some((w) => w.startsWith('photos.images[1].credit')), false, 'the gallery\'s extra fields are known')

  const slider = write('article', { title: 'G2', photos: { images: [], display: 'Slider' } })
  assert.equal(slider.doc.photos.display, 'carousel')
  const bad = write('article', { title: 'G3', photos: { images: [img('image-a'), img('image-b'), img('image-c'), img('image-d')], display: 'mosaic', layout: 'x' } })
  assert.ok(bad.codes.includes('photos.images:max'), bad.codes.join())
  assert.ok(bad.codes.includes('photos.display:not_in_list'), bad.codes.join())
  assert.ok(bad.warn.includes('photos.layout:unknown_field'), bad.warn.join())
  assert.ok(write('article', { title: 'G4', photos: { images: 'nope-not-an-array' } }).doc.photos.images.length === 1, 'one asset id string')
  assert.ok(write('article', { title: 'G5', photos: { images: 5 } }).codes.includes('photos.images:type_mismatch'))
  assert.ok(write('article', { title: 'G6', photos: 'x' }).doc.photos.images[0].asset._ref === 'x')
})

test('gallery: required counts an empty gallery as empty', () => {
  const schema: SchemaDefinition = { types: [{ name: 'p', type: 'document', fields: [{ name: 'g', type: 'gallery', validation: { required: true, min: 2 } }] }] }
  const { write } = setup(schema)
  assert.ok(write('p', { g: { images: [] } }).codes.includes('g:required'))
  assert.ok(write('p', { g: [img('image-a')] }).codes.includes('g.images:min'))
})

test('code: strings and Markdown fences become code values, languages and line lists are normalized and checked', () => {
  const { write } = setup(SCHEMA)
  const fence = write('article', { title: 'C', snippet: '```ts\nconst a = 1\n```' })
  assert.deepEqual(fence.doc.snippet, { _type: 'code', code: 'const a = 1', language: 'typescript' })
  assert.equal(fence.codes.length, 0, fence.codes.join())
  const plain = write('article', { title: 'C2', snippet: { code: 'ls -la', language: 'Bash', highlightedLines: '1, 3-4', filename: 'run.sh' } })
  assert.deepEqual(plain.doc.snippet, { _type: 'code', code: 'ls -la', language: 'sh', highlightedLines: [1, 3, 4], filename: 'run.sh' })
  const bad = write('article', { title: 'C3', snippet: { code: 12, language: 'cobol', highlightedLines: [0, 'x'], theme: 'dark' } })
  assert.ok(bad.codes.includes('snippet.code:type_mismatch'), bad.codes.join())
  assert.ok(bad.codes.includes('snippet.language:not_in_list'), bad.codes.join())
  assert.ok(bad.codes.includes('snippet.highlightedLines:type_mismatch'), bad.codes.join())
  assert.ok(bad.warn.includes('snippet.theme:unknown_field'), bad.warn.join())
  assert.deepEqual(parseLineList('5, 2-3'), [2, 3, 5])
  assert.equal(parseLineList('a-b'), 'a-b')
  assert.equal(normalizeLanguage(' JS '), 'javascript')
})

test('table: arrays, Markdown and TSV become rows, uneven rows warn, cells must be strings', () => {
  const { write } = setup(SCHEMA)
  const arr = write('article', { title: 'T', prices: [['Plan', 'Price'], ['Basic', 9]] })
  assert.equal(arr.doc.prices._type, 'table')
  assert.deepEqual(arr.doc.prices.rows.map((r: any) => [r._type, r.cells, typeof r._key]), [['tableRow', ['Plan', 'Price'], 'string'], ['tableRow', ['Basic', '9'], 'string']])
  assert.equal(arr.codes.length + arr.warn.length, 0, [...arr.codes, ...arr.warn].join())
  const md = write('article', { title: 'T2', prices: '| Plan | Price |\n|---|---|\n| Pro | 19 € |' })
  assert.equal(md.doc.prices.headerRow, true)
  assert.deepEqual(md.doc.prices.rows.map((r: any) => r.cells), [['Plan', 'Price'], ['Pro', '19 €']])
  assert.deepEqual(parseTableText('a\tb\nc\td'), { rows: [['a', 'b'], ['c', 'd']], header: false })
  assert.equal(parseTableText('just text'), null)
  const uneven = write('article', { title: 'T3', prices: { rows: [{ cells: ['a', 'b'] }, { cells: ['c'] }], caption: 1, headerRow: 'yes' } })
  assert.ok(uneven.warn.includes('prices.rows[1]:table_uneven_rows'), uneven.warn.join())
  assert.ok(uneven.codes.includes('prices.caption:type_mismatch'), uneven.codes.join())
  assert.ok(uneven.codes.includes('prices.headerRow:type_mismatch'), uneven.codes.join())
  const cells = write('article', { title: 'T4', prices: { rows: [{ _type: 'tableRow', cells: [{ x: 1 }] }] } })
  assert.ok(cells.codes.some((c) => c.startsWith('prices.rows[0].cells[0]')), cells.codes.join())
  assert.ok(write('article', { title: 'T5', prices: { rows: 'x' } }).codes.includes('prices.rows:type_mismatch'))
})

test('as Portable Text members: blocks keep their _type, are normalized and validated in place', () => {
  const { write } = setup(SCHEMA)
  const r = write('article', { title: 'B', body: [
    { _type: 'block', children: [{ _type: 'span', text: 'Intro' }] },
    { _type: 'gallery', images: ['image-a'], display: 'carousel' },
    { _type: 'code', code: 'echo hi', language: 'shell' },
    { _type: 'table', rows: [['a', 'b'], ['c']] },
    { _type: 'embed', url: 'https://youtu.be/abc' },
  ] })
  assert.deepEqual(r.doc.body.map((b: any) => b._type), ['block', 'gallery', 'code', 'table', 'embed'])
  assert.equal(r.doc.body[1].images[0]._type, 'image')
  assert.equal(r.doc.body[2].language, 'sh')
  assert.equal(r.doc.body[4].provider, 'youtube')
  assert.ok(r.warn.includes('body[3].rows[1]:table_uneven_rows'), r.warn.join())
  assert.ok(r.codes.includes('body[1].images[0].asset:asset_missing'), r.codes.join())
})

test('a schema object type named gallery, code or table wins over the built-in type', () => {
  const schema: SchemaDefinition = { types: [
    { name: 'page', type: 'document', fields: [{ name: 'g', type: 'gallery' }, { name: 'c', type: 'array', of: [{ type: 'code' }] }] },
    { name: 'gallery', type: 'object', fields: [{ name: 'heading', type: 'string' }] },
    { name: 'code', type: 'object', fields: [{ name: 'snippet', type: 'text' }] },
  ] }
  assert.deepEqual(checkSchema(schema), [])
  const { write } = setup(schema)
  const r = write('page', { g: { heading: 'Hi' }, c: [{ _type: 'code', snippet: 'x' }] })
  assert.deepEqual([...r.codes, ...r.warn], [])
  assert.deepEqual(r.doc.g, { _type: 'gallery', heading: 'Hi' })
  const ts = generateTypes(schema, ['en'])
  assert.match(ts, /g\?: Gallery\n/)
  assert.match(ts, /export interface Gallery \{/)
})

test('typegen, JSON Schema, the agent digest and the translation policy', () => {
  const ts = generateTypes(SCHEMA, ['en'])
  for (const want of [
    'export interface SepareGallery<TImage = {}>', 'export interface SepareCode', 'export interface SepareTable', 'export interface SepareTableRow',
    'photos?: SepareGallery<{\n', 'snippet?: SepareCode', 'prices?: SepareTable',
    '(SepareGallery & { _type: "gallery"; _key: string })', '(SepareCode & { _type: "code"; _key: string })', '(SepareTable & { _type: "table"; _key: string })',
  ]) assert.ok(ts.includes(want), `missing ${want}\n${ts}`)
  const js = schemaJsonSchema(SCHEMA, { locales: ['en'] }) as any
  for (const d of ['separe.gallery', 'separe.code', 'separe.table', 'separe.image']) assert.ok(js.$defs[d], d)
  assert.equal(js.$defs.article.properties.snippet.$ref, '#/$defs/separe.code')
  const digest = schemaDigest(new SchemaIndex(SCHEMA), { dataset: 'production', locales: ['en'], defaultLocale: 'en' })
  assert.match(digest, /photos:gallery\{credit\}/)
  assert.match(digest, /snippet:code\(typescript\|sh\)/)
  assert.match(digest, /portableText\(block\|gallery\|code\|table\|embed\)/)
  assert.match(digest, /- gallery: \{"_type":"gallery"/)
  const idx = new SchemaIndex(SCHEMA)
  const field = (n: string) => idx.get('article')!.fields.find((f) => f.name === n)!
  assert.equal(isTranslatableField(field('photos'), idx), false)
  assert.equal(isTranslatableField(field('snippet'), idx), false)
  assert.equal(isTranslatableField(field('prices'), idx), true)
})

// TES-391: the video field type as a Portable Text block, written by agents like any value.
test('video as a Portable Text member: links and uploads are normalized and checked in place; typegen and the digest know it', () => {
  const schema: SchemaDefinition = { types: [{ name: 'article', type: 'document', fields: [
    { name: 'body', type: 'array', of: [{ type: 'block' }, { type: 'code', options: { languages: ['typescript', 'sh'] } }, { type: 'video', options: { external: ['youtube', 'url'] } }] },
    { name: 'notes', type: 'array', of: [{ type: 'block' }, { type: 'video' }] },
  ] }] }
  assert.deepEqual(checkSchema(schema), [])
  const { write } = setup(schema)
  const r = write('article', { body: [
    'Intro',
    { _type: 'video', url: 'https://youtu.be/abcdefghijk', alt: 'Launch' },
    { _type: 'video', url: 'https://example.com/a.mp4' },
    { _type: 'video', url: 'https://vimeo.com/123' },
    { _type: 'video', asset: 'file-abc-mp4', url: 'https://example.com/b.mp4' },
    { _type: 'code', code: 'const a = 1', language: 'ts' },
  ], notes: [{ _type: 'video', url: 'https://example.com/c.mp4' }] })
  const body = r.doc.body
  assert.deepEqual(body.map((b: any) => b._type), ['block', 'video', 'video', 'video', 'video', 'code'])
  assert.deepEqual([body[1].provider, body[2].provider, typeof body[1]._key], ['youtube', 'url', 'string'])
  assert.equal(body[5].language, 'typescript')
  assert.ok(r.codes.includes('body[3].url:video_source_not_allowed'), r.codes.join())
  assert.ok(r.codes.includes('body[4].url:video_source_conflict'), r.codes.join())
  assert.ok(r.codes.some((c) => c.startsWith('notes[0]') && c.endsWith(':video_source_not_allowed')), `uploads only without options.external: ${r.codes.join()}`)
  const ts = generateTypes(schema, ['en'])
  assert.ok(ts.includes('(SepareVideo & { _type: "video"; _key: string })'), ts)
  const digest = schemaDigest(new SchemaIndex(schema), { dataset: 'production', locales: ['en'], defaultLocale: 'en' })
  assert.match(digest, /body:portableText\(block\|code\(typescript\|sh\)\|video\(\+youtube\|url\)\)/)
  assert.match(digest, /notes:portableText\(block\|video\)/)
  assert.match(digest, /- video: \{"_type":"video".*a link works too/)
})
