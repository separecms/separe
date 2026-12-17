// TES-859: a field on several tabs (groups), as in Sanity. `group` is one group name or a list of them, on fields and on
// `include` entries: meta-validation (every name declared, no repeats), the expanded schema, typegen and JSON Schema,
// schema diffs, the public schema, and the type builder's model (tabs, moves, removing a tab). TES-858: a private group
// makes the field private, and a field cannot be public while any of its groups is private.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkSchema } from '../src/schema/meta.ts'
import { expandSchema } from '../src/schema/fields/index.ts'
import { generateTypes } from '../src/schema/typegen.ts'
import { schemaJsonSchema } from '../src/schema/jsonschema.ts'
import { diffSchemas } from '../src/schema/diff.ts'
import { fieldGroups, inGroup, isPrivateField } from '../src/schema/groups.ts'
import { contextOf, draftIssues, groupValue, includePatch, includesOf, movedGroups, openDraft, primaryTab, privateReason, removeSection, toTypeDef, type Json } from '../src/schema/type-editor.ts'
import type { SchemaDefinition } from '../src/schema/types.ts'

const SEO: Json = { name: 'seoFields', type: 'object', fields: [{ name: 'metaTitle', type: 'string' }] }
const ARTICLE: Json = {
  name: 'article', type: 'document',
  groups: [{ name: 'content', title: 'Content', default: true }, { name: 'seo', title: 'SEO' }, { name: 'internal', title: 'Internal', visibility: 'private' }],
  include: [{ type: 'seoFields', group: ['seo', 'content'] }],
  fields: [
    { name: 'title', type: 'string', group: ['content', 'seo'], validation: { required: true } },
    { name: 'body', type: 'text', group: 'content' },
    { name: 'note', type: 'text', group: ['content', 'internal'] },
  ],
}
const schema = (types: Json[]) => ({ types }) as unknown as SchemaDefinition
const issues = (types: Json[]) => checkSchema({ types }).map((i) => `${i.path}: ${i.message}`).join('\n')

test('fieldGroups and inGroup read one name or a list', () => {
  assert.deepEqual(fieldGroups({}), [])
  assert.deepEqual(fieldGroups({ group: 'a' }), ['a'])
  assert.deepEqual(fieldGroups({ group: ['a', 'b', 'a'] }), ['a', 'b'])
  assert.ok(inGroup({ group: ['a', 'b'] }, 'b'))
  assert.ok(!inGroup({ group: 'a' }, 'b'))
})

test('meta-validation: group lists name declared groups, once each', () => {
  assert.equal(issues([SEO, ARTICLE]), '')
  const t = (group: unknown, include?: unknown) => [SEO, { ...ARTICLE, include, fields: [{ name: 'x', type: 'string', group }] }]
  assert.match(issues(t(['content', 'nope'])), /fields\[0\]\.group.*Unknown group "nope"/)
  assert.match(issues(t(['content', 'content'])), /listed twice/)
  assert.match(issues(t([])), /group/)
  assert.match(issues(t(['content', 3])), /group/)
  assert.match(issues(t('content', [{ type: 'seoFields', group: ['seo', 'missing'] }])), /include\[0\]\.group.*Unknown group "missing"/)
  // TES-858: a field cannot be public while one of its groups is private.
  assert.match(issues([{ ...ARTICLE, include: undefined, fields: [{ name: 'x', type: 'string', group: ['content', 'internal'], visibility: 'public' }] }]), /private group "internal"/)
})

test('the expanded schema: included fields take every group of the entry; private follows any private group', () => {
  const ex = expandSchema(schema([SEO, ARTICLE]))
  const article = ex.types.find((t) => t.name === 'article')!
  assert.deepEqual(article.fields.find((f) => f.name === 'metaTitle')!.group, ['seo', 'content'])
  assert.ok(isPrivateField(article, article.fields.find((f) => f.name === 'note')!))
  assert.ok(!isPrivateField(article, article.fields.find((f) => f.name === 'title')!))
})

test('typegen and JSON Schema: one property per field, wherever it shows; private fields optional and marked', () => {
  const ts = generateTypes(schema([SEO, ARTICLE]), ['en'])
  assert.equal(ts.match(/^\s+title: string$/gm)?.length, 1, ts)
  assert.match(ts, /Private: only readers with content:private-fields get it[^\n]*\n\s+note\?: string/)
  const js = schemaJsonSchema(schema([SEO, ARTICLE]), { locales: ['en'] }) as { $defs: Record<string, { properties: Record<string, Json>; required?: string[] }> }
  const art = js.$defs.article
  assert.ok(art.required?.includes('title'))
  assert.equal(art.properties.note['x-separe-private'], true)
})

test('schema diffs list a field made private or public', () => {
  const before = schema([SEO, ARTICLE])
  const after = schema([SEO, { ...ARTICLE, fields: [{ name: 'title', type: 'string', group: ['content', 'seo'], validation: { required: true } }, { name: 'body', type: 'text', group: ['content', 'internal'] }, { name: 'note', type: 'text', group: 'content' }] }])
  const kinds = diffSchemas(before, after).map((c) => `${c.kind} ${c.path}`)
  assert.ok(kinds.includes('field_made_private article.body'), kinds.join('\n'))
  assert.ok(kinds.includes('field_made_public article.note'), kinds.join('\n'))
  assert.ok(diffSchemas(before, after).every((c) => !c.kind.startsWith('field_made') || !c.breaking))
})

test('type builder: tabs of a field, moves keep its other tabs, removing a tab keeps the rest', () => {
  assert.equal(groupValue([]), undefined)
  assert.equal(groupValue(['a']), 'a')
  assert.deepEqual(groupValue(['a', 'b', 'a']), ['a', 'b'])
  // Moved from Content to Internal: SEO stays.
  assert.deepEqual(movedGroups({ group: ['content', 'seo'] }, 'content', 'internal'), ['internal', 'seo'])
  assert.deepEqual(movedGroups({ group: ['content', 'seo'] }, 'content', 'seo'), 'seo')
  assert.equal(movedGroups({ group: ['content', 'seo'] }, 'content', undefined), undefined)
  assert.equal(movedGroups({}, undefined, 'seo'), 'seo')
  const d = openDraft(ARTICLE)
  assert.equal(primaryTab(d.def, d.def.fields[0]), 'content')
  const without = removeSection(d, 'groups', 'content')
  const out = toTypeDef(without) as { fields: Json[] }
  assert.equal(out.fields[0].group, 'seo')
  assert.equal(out.fields[1].group, undefined)
  assert.equal(out.fields[2].group, 'internal')
  // Include entries keep their list.
  assert.deepEqual(includesOf(ARTICLE), [{ type: 'seoFields', group: ['seo', 'content'] }])
  assert.deepEqual(includePatch(ARTICLE, 'seoFields', { group: 'seo' }).include, [{ type: 'seoFields', group: 'seo' }])
})

test('type builder: privacy reasons and the problems it reports before saving', () => {
  const d = openDraft(ARTICLE)
  assert.equal(privateReason(d.def, d.def.fields[2]), 'Its tab "Internal" is private')
  assert.equal(privateReason(d.def, d.def.fields[0]), null)
  const ctx = contextOf([SEO, ARTICLE], 'article')
  const bad = openDraft({ ...ARTICLE, include: undefined, fields: [{ name: 'x', type: 'string', group: ['content', 'nope'] }, { name: 'y', type: 'string', group: 'internal', visibility: 'public' }, { name: 's', type: 'slug', visibility: 'private' }] })
  const said = draftIssues(bad, ctx).map((i) => i.message).join('\n')
  assert.match(said, /tab "nope", which does not exist/)
  assert.match(said, /is public, but its tab "internal" is private/i)
  assert.match(said, /slug cannot be private/)
})
