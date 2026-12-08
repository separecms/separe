// 0.44 (TES-421): a document-level i18n type is in one language, so `localized` has no effect inside it: its fields and
// object types that are localized elsewhere (the SEO plugin's `seo`: texts per language, flags shared) hold one value.
// Validation, normalization, typegen (schema and queries) and the JSON schema follow it; field-level types are unchanged.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SchemaIndex } from '../src/schema/builtins.ts'
import { validateDocument } from '../src/schema/validate.ts'
import { normalizeDocument } from '../src/content/normalize.ts'
import { generateTypes } from '../src/schema/typegen.ts'
import { inferQueryType } from '../src/query/typegen.ts'
import { schemaJsonSchema } from '../src/schema/jsonschema.ts'
import type { SchemaDefinition } from '../src/schema/types.ts'

const DEF: SchemaDefinition = { types: [
  { name: 'meta', type: 'object', fields: [
    { name: 'title', type: 'string', localized: true },
    { name: 'tags', type: 'array', localized: true, of: [{ type: 'string' }] },
    { name: 'hidden', type: 'boolean' },
  ] },
  { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string', localized: true }, { name: 'meta', type: 'meta' }] },
  { name: 'post', type: 'document', i18n: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'meta', type: 'meta' }] },
] }
const LOCALES = ['en', 'sk']
const idx = new SchemaIndex(DEF, 1, { multiLocale: true })
const ctx = { locales: LOCALES, defaultLocale: 'en', lookup: () => undefined, isUnique: () => true } as never
const codes = (doc: Record<string, unknown>) => { const r = validateDocument(doc, idx, ctx); return [...r.errors, ...r.warnings].map((i) => `${i.path} ${i.code}`) }

test('validation: per language in a field-level type, one value in a document-level one', () => {
  assert.deepEqual(codes({ _id: 'p', _type: 'page', title: { en: 'Hi', sk: 'Ahoj' }, meta: { title: { en: 'Meta' }, hidden: true } }), ['meta.title.sk missing_translation'])
  assert.deepEqual(codes({ _id: 'p', _type: 'page', title: { en: 'Hi', sk: 'Ahoj' }, meta: { title: 'Meta' } }), ['meta.title localization_shape', 'meta.title.sk missing_translation']) // one value: the default language's
  assert.deepEqual(codes({ _id: 'x', _type: 'post', _lang: 'sk', title: 'Ahoj', meta: { title: 'Meta', tags: ['a'], hidden: true } }), [])
})

test('normalization: a field-level type stores a map (one value is the default language), a document-level one keeps one value', () => {
  const nctx = { schema: idx, locales: LOCALES, defaultLocale: 'en' }
  const page = normalizeDocument({ _id: 'p', _type: 'page', title: 'Hi', meta: { title: 'Meta', tags: ['a'] } }, nctx)
  assert.deepEqual(page.title, { en: 'Hi' })
  assert.deepEqual((page.meta as any).title, { en: 'Meta' })
  assert.deepEqual((page.meta as any).tags, { en: ['a'] })
  const post = normalizeDocument({ _id: 'x', _type: 'post', _lang: 'sk', title: 'Ahoj', meta: { title: 'Meta', tags: ['a'] } }, nctx)
  assert.equal((post.meta as any).title, 'Meta')
  assert.deepEqual((post.meta as any).tags, ['a'])
  // A map left from before collapses to the document's own language.
  const old = normalizeDocument({ _id: 'y', _type: 'post', _lang: 'sk', title: 'Ahoj', meta: { title: { en: 'Hello', sk: 'Ahoj' } } }, nctx)
  assert.equal((old.meta as any).title, 'Ahoj')
})

test('typegen: the object type is Localized in field-level types and written inline with one value in document-level ones', () => {
  const ts = generateTypes(DEF, LOCALES)
  assert.match(ts, /export interface Meta \{\n {2}_type\?: "meta"\n {2}title\?: Localized<string>/)
  assert.match(ts, /export interface Page extends DocumentBase \{[^}]*meta\?: Meta\n/)
  assert.match(ts, /export interface Post extends DocumentBase \{[\s\S]*?meta\?: \{\n {4}_type\?: "meta"\n {4}title\?: string\n {4}tags\?: Array<string>\n {4}hidden\?: boolean\n {2}\}/)
  assert.equal(inferQueryType(DEF, LOCALES, '*[_type == "page"][0].meta.title'), 'Localized<string> | null')
  assert.equal(inferQueryType(DEF, LOCALES, '*[_type == "post"][0].meta.title'), 'string | null')
})

test('JSON schema: a localized field of an object type accepts both shapes; a document-level type takes one value', () => {
  const js = schemaJsonSchema(DEF, { locales: LOCALES }) as any
  const title = js.$defs.meta.properties.title
  assert.equal(title.anyOf.length, 2)
  assert.equal(title.anyOf[1].type, 'string')
  assert.equal(js.$defs.post.properties.title.type, 'string')
  assert.equal(js.$defs.page.properties.title.type, 'object')
})

test('TES-439 missing translations: only the languages the document\'s sites serve', () => {
  const three = { locales: ['en', 'de', 'sk'], defaultLocale: 'en', lookup: () => undefined, isUnique: () => true,
    siteLocales: { main: ['en', 'de'], shop: ['en', 'de'] } } as never
  const missing = (doc: Record<string, unknown>) => validateDocument({ _id: 'p', _type: 'page', ...doc }, new SchemaIndex(DEF, 1, { multiLocale: true }), three).warnings
    .filter((i) => i.code === 'missing_translation').map((i) => i.path)
  // A product on sites that serve en and de: no "Missing sk translation".
  assert.deepEqual(missing({ _sites: ['main'], title: { en: 'Hi' } }), ['title.de'])
  assert.deepEqual(missing({ _sites: ['main', 'shop'], title: { en: 'Hi' } }), ['title.de'])
  // A site without its own list serves every language, and so does a document without sites.
  assert.deepEqual(missing({ _sites: ['main', 'blog'], title: { en: 'Hi' } }), ['title.de', 'title.sk'])
  assert.deepEqual(missing({ title: { en: 'Hi' } }), ['title.de', 'title.sk'])
})
