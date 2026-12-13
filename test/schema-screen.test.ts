// Schema screen (admin/src/screens/schema/model.ts): document types are grouped like Content by the shared type tree
// (test/type-tree.test.ts covers its walk), taxonomies and object types have their own sections, search keeps the folders, and
// the field rows describe a field in words, mark built-in fields and lay out groups and fieldsets.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  builtinSources, childNodes, count, describeField, fieldFlags, fieldLayout, filterSections, groupsOf, sentenceCase, orderedNames, schemaSections, typeTraits, usedBy,
} from '../admin/src/screens/schema/model.ts'
import type { FieldDef, SchemaDef, TypeDef, TypeTreeNode } from '../admin/src/screens/schema/model.ts'

const doc = (name: string, extra: Partial<TypeDef> = {}): TypeDef => ({ name, type: 'document', title: sentenceCase(name), fields: [], ...extra })
const TYPES: TypeDef[] = [
  doc('siteSettings', { singleton: 'perSite' }), doc('page', { tree: { maxDepth: 4 } }), doc('post'), doc('author'), doc('category'),
  doc('topic', { taxonomy: { hierarchical: true } }), doc('handbook', { visibility: 'private', editor: { mode: 'document' } }),
  doc('contact', { visibility: 'private', form: { enabled: true } as never }), doc('orphan'), doc('legacy'),
  { name: 'cta', type: 'object', title: 'Call to action', fields: [{ name: 'label', type: 'string' }] },
  { name: 'seo', type: 'object', title: 'SEO', plugin: 'seo', fields: [{ name: 'title', type: 'string' }] },
  { name: 'separe.imageAsset', type: 'document', fields: [] },
]
const STRUCTURE = {
  items: [
    { kind: 'document' as const, type: 'siteSettings', title: 'Site settings' },
    { kind: 'type' as const, type: 'page' },
    { kind: 'group' as const, id: 'collections', title: 'Content collections', icon: 'library', children: [
      { kind: 'type' as const, type: 'post' }, { kind: 'type' as const, type: 'author' }, { kind: 'type' as const, type: 'category' },
      { kind: 'divider' as const, title: 'Taxonomies' }, { kind: 'type' as const, type: 'topic' },
      { kind: 'divider' as const }, { kind: 'type' as const, type: 'nope' },
    ] },
    { kind: 'type' as const, type: 'handbook' },
    { kind: 'group' as const, id: 'forms', title: 'Form submissions', children: [{ kind: 'type' as const, type: 'contact' }] },
    { kind: 'group' as const, id: 'empty', title: 'Empty', children: [{ kind: 'link' as const, url: 'https://example.com' }] },
    { kind: 'type' as const, type: 'post' }, // a second item for the same type: listed once
  ],
}

/** The tree as short strings: a type name, or "Title[children]" for folders and sub-headings. */
const shape = (nodes: TypeTreeNode[]): string[] => nodes.map((n) => (n.kind === 'type' ? n.type : `${n.title}[${shape(n.children).join(',')}]`))

test('document types are grouped like Content (the shared type tree); taxonomies and object types have their own sections', () => {
  const s = schemaSections(STRUCTURE, TYPES)
  // The taxonomy sub-heading lost its type (topic is listed under Taxonomies) and the empty folder goes; unreached types last.
  assert.deepEqual(shape(s.content), ['siteSettings', 'page', 'Content collections[post,author,category]', 'handbook', 'Form submissions[contact]', 'Other types[legacy,orphan]'])
  assert.deepEqual(s.taxonomies, ['topic'])
  assert.deepEqual(s.objects, ['cta'])
  assert.deepEqual(s.plugins, [{ plugin: 'seo', types: ['seo'] }])
  assert.deepEqual(orderedNames(s), ['siteSettings', 'page', 'post', 'author', 'category', 'handbook', 'contact', 'legacy', 'orphan', 'topic', 'cta', 'seo'])
  assert.equal(count(s.content), 9)
  assert.deepEqual(groupsOf(s.content, 'author'), ['g:collections'])
  assert.deepEqual(groupsOf(s.content, 'page'), [])
  // Without a Structure the document types are listed by title.
  assert.deepEqual(shape(schemaSections(null, TYPES).content), ['author', 'category', 'contact', 'handbook', 'legacy', 'orphan', 'page', 'post', 'siteSettings'])
})

test('search keeps the folders of the matches; a matching folder keeps its types', () => {
  const s = schemaSections(STRUCTURE, TYPES)
  const byName = new Map(TYPES.map((t) => [t.name, t]))
  const f = filterSections(s, 'auth', byName)
  assert.deepEqual(shape(f.content), ['Content collections[author]'])
  assert.deepEqual([f.taxonomies, f.objects, f.plugins], [[], [], []])
  assert.equal(count(filterSections(s, 'collections', byName).content), 3)
  assert.deepEqual(filterSections(s, 'call to', byName).objects, ['cta'])
  assert.deepEqual(shape(filterSections(s, 'orph', byName).content), ['Other types[orphan]'])
  assert.equal(filterSections(s, '', byName), s)
})

const SCHEMA: SchemaDef = { types: [
  ...TYPES,
  { name: 'hero', type: 'object', title: 'Hero', fields: [{ name: 'heading', type: 'string' }, { name: 'cta', type: 'cta' }] },
] }

test('field types in words', () => {
  const d = (f: Partial<FieldDef>) => describeField({ name: 'x', type: 'string', ...f } as FieldDef, SCHEMA)
  assert.deepEqual(d({ type: 'reference', to: [{ type: 'page' }, { type: 'post' }] }), { kind: 'reference', label: 'Reference', targets: ['page', 'post'] })
  assert.deepEqual(d({ options: { list: ['instagram', 'linkedin', { title: 'X', value: 'x' }] } }), { kind: 'select', label: 'Select', options: ['instagram', 'linkedin', 'X'] })
  assert.deepEqual(d({ type: 'array', of: [{ type: 'block' }, { type: 'image' }, { type: 'cta' }] }), { kind: 'portableText', label: 'Rich text', members: ['Image', 'Call to action'] })
  assert.deepEqual(d({ type: 'array', of: [{ type: 'string' }], options: { layout: 'tags' } }), { kind: 'tags', label: 'Tags' })
  assert.deepEqual(d({ type: 'array', of: [{ type: 'string' }], options: { list: ['a', 'b'] } }), { kind: 'selectMany', label: 'Select (several)', options: ['a', 'b'] })
  assert.deepEqual(d({ type: 'array', of: [{ type: 'reference', to: [{ type: 'author' }] }] }), { kind: 'references', label: 'References', targets: ['author'] })
  assert.deepEqual(d({ type: 'array', of: [{ type: 'hero' }, { type: 'cta', name: 'button', title: 'Button' }] }), { kind: 'array', label: 'List', members: ['Hero', 'Button'] })
  assert.deepEqual(d({ type: 'cta' }), { kind: 'object', label: 'Call to action', objectType: 'cta' })
  assert.deepEqual(d({ type: 'datetime' }), { kind: 'datetime', label: 'Date and time' })
  assert.equal(sentenceCase('publishedAt'), 'Published at')
})

test('rules and flags, compact', () => {
  const f = fieldFlags({ name: 'title', type: 'string', localized: true, readOnly: true, hidden: { field: 'kind', op: '!=', value: 'a' },
    validation: [{ required: true }, { max: 70, level: 'warning' }, { min: 3, max: 120 }, { regex: '^a', regexName: 'a slug' }, { unique: true }] } as FieldDef)
  assert.deepEqual(f, { required: 'error', rules: ['max 70 (warning)', '3–120', 'format: a slug', 'unique'], localized: true, hidden: false, readOnly: true, conditional: true, deprecated: false })
  assert.equal(fieldFlags({ name: 'x', type: 'string', validation: { required: true, level: 'warning' } }).required, 'warning')
})

test('nested rows: inline fields, list items with fields, named objects (no cycles)', () => {
  const sections: FieldDef = { name: 'sections', type: 'array', of: [{ type: 'hero' }, { type: 'cta' }, { type: 'block' }, { type: 'image' }] }
  const rows = childNodes(sections, SCHEMA, 'sections')
  assert.deepEqual(rows.map((r) => [r.field.type, r.member]), [['hero', true], ['cta', true]])
  const hero = rows[0].children()
  assert.deepEqual(hero.map((r) => r.field.name), ['heading', 'cta'])
  assert.deepEqual(hero[1].children().map((r) => r.field.name), ['label'])
  // Plain lists have no rows; a recursive object stops at itself.
  assert.deepEqual(childNodes({ name: 'tags', type: 'array', of: [{ type: 'string' }] }, SCHEMA, 'tags'), [])
  const loop: SchemaDef = { types: [{ name: 'node', type: 'object', fields: [{ name: 'child', type: 'node' }] }] }
  const top = childNodes({ name: 'root', type: 'node' }, loop, 'root')
  assert.equal(top.length, 1)
  assert.deepEqual(top[0].children(), [])
})

test('groups become sections and fieldsets hold their fields', () => {
  const t = {
    groups: [{ name: 'content', title: 'Content', default: true }, { name: 'seo', title: 'SEO' }], fieldsets: [{ name: 'social', title: 'Social' }],
    fields: [{ name: 'title', type: 'string', group: 'content' }, { name: 'x', type: 'string', group: 'seo', fieldset: 'social' }, { name: 'y', type: 'string', group: 'seo', fieldset: 'social' }, { name: 'parent', type: 'reference' }],
  } as Pick<TypeDef, 'fields' | 'fieldsets' | 'groups'>
  const l = fieldLayout(t)
  assert.deepEqual(l.map((s) => s.group?.name ?? null), [null, 'content', 'seo'])
  assert.deepEqual(l[2].items.map((i) => (i.kind === 'fieldset' ? `${i.fieldset.name}:${i.fields.map((f) => f.name)}` : i.field.name)), ['social:x,y'])
  assert.deepEqual(fieldLayout({ fields: [{ name: 'a', type: 'string' }] }).map((s) => s.items.length), [1])
})

test('built-in fields name the option that adds them; traits read like the type', () => {
  const stored = doc('note', { tree: {}, editor: { mode: 'document', icon: true, cover: true }, featuredImage: true,
    fields: [{ name: 'title', type: 'string' }, { name: 'categories', type: 'array', of: [{ type: 'reference', to: [{ type: 'category' }] }], options: { primary: true } }] })
  const resolved = { ...stored, fields: [...stored.fields, { name: 'primaryCategory', type: 'reference' }, { name: 'parent', type: 'reference' }, { name: 'order', type: 'number' }, { name: 'icon', type: 'string' }, { name: 'cover', type: 'image' }, { name: 'featuredImage', type: 'image' }] } as TypeDef
  const b = builtinSources(resolved, stored)
  assert.deepEqual(Object.fromEntries([...b].map(([k, v]) => [k, v.source])), { primaryCategory: 'primary', parent: 'tree', order: 'tree', icon: 'notion', cover: 'notion', featuredImage: 'featured' })
  const traits = typeTraits({ ...resolved, i18n: 'document', options: { dates: { published: 'publishedAt' }, schedule: false } }).map((t) => t.label)
  assert.deepEqual(traits, ['Notion-style page', 'Page tree', 'One document per language', 'Featured image', 'Publishing dates', 'No scheduling'])
  assert.deepEqual(typeTraits(doc('settings', { singleton: 'perSite', fields: [{ name: 'title', type: 'string', localized: true }] })).map((t) => t.label), ['One per site', 'Translated per field'])
  assert.deepEqual(typeTraits(TYPES.find((t) => t.name === 'contact')!).map((t) => t.label), ['Website form'])
  assert.deepEqual(usedBy('cta', SCHEMA), ['hero'])
})
