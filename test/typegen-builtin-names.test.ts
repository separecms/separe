// TES-618: schema types named like a declaration of the generated file (`slug`, `reference`, `locale`, `documentType` …)
// are written as `Schema<Name>`, so the file never declares a name twice. The golden file
// test/fixtures/typegen/builtin-names.generated.ts is compiled by `npm run typecheck` (regenerate it with
// UPDATE_GOLDEN=1 node --test test/typegen-builtin-names.test.ts after an intended change, then review the diff).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { generateTypes, schemaTypeNames, BUILTIN_TS_NAMES } from '../src/schema/typegen.ts'
import { generateQueryTypes } from '../src/query/typegen.ts'
import { checkSchema } from '../src/schema/meta.ts'
import type { SchemaDefinition } from '../src/schema/types.ts'

const ROOT = resolve(import.meta.dirname, '..')
const GOLDEN = 'test/fixtures/typegen/builtin-names.generated.ts'

const SCHEMA = { types: [
  { name: 'slug', type: 'object', fields: [{ name: 'current', type: 'string' }, { name: 'note', type: 'string' }] },
  { name: 'reference', type: 'object', fields: [{ name: 'label', type: 'string' }] },
  { name: 'countryCode', type: 'object', fields: [{ name: 'code', type: 'string' }] },
  { name: 'schemaSlug', type: 'object', fields: [{ name: 'x', type: 'string' }] },
  { name: 'locale', type: 'document', fields: [{ name: 'title', type: 'string', localized: true }, { name: 'code', type: 'slug' }] },
  { name: 'documentType', type: 'document', fields: [{ name: 'label', type: 'string' }, { name: 'country', type: 'country' }, { name: 'ref', type: 'reference' }] },
  { name: 'allDocuments', type: 'document', fields: [{ name: 'about', type: 'reference', to: [{ type: 'locale' }] }] },
  { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'array', of: [{ type: 'block' }] }] },
] } as unknown as SchemaDefinition

const declarations = (ts: string) => {
  const n = new Map<string, number>()
  for (const m of ts.matchAll(/^export (?:interface|type) (\w+)/gm)) n.set(m[1], (n.get(m[1]) ?? 0) + 1)
  return n
}

test('the schema passes meta-validation (the names are allowed)', () => {
  assert.deepEqual(checkSchema(SCHEMA as never), [])
})

test('types named like built-ins get Schema<Name>; every name is declared once', () => {
  const names = schemaTypeNames(SCHEMA.types)
  assert.equal(names.get('slug'), 'SchemaSlug2', '"SchemaSlug" belongs to the schema type schemaSlug')
  assert.equal(names.get('schemaSlug'), 'SchemaSlug')
  assert.equal(names.get('reference'), 'SchemaReference')
  assert.equal(names.get('locale'), 'SchemaLocale')
  assert.equal(names.get('documentType'), 'SchemaDocumentType')
  assert.equal(names.get('post'), 'Post')
  const ts = generateTypes(SCHEMA, ['en', 'de'])
  for (const [name, count] of declarations(ts)) assert.equal(count, 1, `${name} is declared ${count} times`)
  assert.match(ts, /^export interface SchemaLocale extends DocumentBase \{\n {2}_type: "locale"\n {2}title\?: Localized<string>\n {2}code\?: SchemaSlug2\n\}/m)
  assert.match(ts, /^export interface Slug \{ _type: "slug"; current: string \}/m, 'the built-in keeps its name')
  assert.match(ts, /^export type AllDocuments = SchemaLocale \| SchemaDocumentType \| SchemaAllDocuments \| Post$/m)
  assert.match(ts, /^export type CountryCode =$/m, 'the country field still gets the built-in CountryCode')
  assert.match(ts, / {2}country\?: CountryCode\n/)
})

test('query result types name the schema types as the declarations do', () => {
  const out = generateQueryTypes(SCHEMA, ['en', 'de'], [
    { name: 'LOCALE_QUERY', query: '*[_type == "locale"][0]' },
    { name: 'KINDS_QUERY', query: '*[_type == "documentType"]{ label, ref }' },
  ])
  assert.match(out.typescript, /export type LocaleQueryResult = SchemaLocale \| null/)
  assert.match(out.typescript, /ref\?: SchemaReference/)
  const path = join(ROOT, GOLDEN)
  if (process.env.UPDATE_GOLDEN === '1') writeFileSync(path, out.typescript)
  assert.equal(out.typescript, readFileSync(path, 'utf8'), `${GOLDEN} is out of date: run UPDATE_GOLDEN=1 node --test test/typegen-builtin-names.test.ts and review the diff`)
})

test('BUILTIN_TS_NAMES lists every name the file declares itself', () => {
  const ts = generateTypes({ types: [{ name: 'post', type: 'document', fields: [{ name: 'c', type: 'country' }] }] } as never, ['en'])
  const own = [...declarations(ts).keys()].filter((n) => n !== 'Post' && !n.startsWith('Separe'))
  assert.deepEqual(own.filter((n) => !BUILTIN_TS_NAMES.has(n)), [])
})
