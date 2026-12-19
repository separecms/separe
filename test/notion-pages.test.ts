// 0.54 (N, TES-443, TES-449): Notion-style document types, schema side. Covers meta-validation of the `editor` option
// (every key and its error path, wrong field kinds, unknown keys, singleton/taxonomy/form/object rejections, collisions
// with the built-in names, tree + editor, i18n document vs field level), the expanded schema (built-in fields, the
// normalized option, idempotence), schema diff kinds, per-document properties validation (every kind, duplicates,
// the 50 limit, select options), the digest text and MCP descriptions, typegen and JSON Schema output, the SDK's
// defineType, and the write path over HTTP with the denial case.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { checkSchema } from '../src/schema/meta.ts'
import { expandSchema } from '../src/schema/fields/index.ts'
import { diffSchemas } from '../src/schema/diff.ts'
import { SchemaIndex } from '../src/schema/builtins.ts'
import { schemaDigest } from '../src/schema/digest.ts'
import { generateTypes } from '../src/schema/typegen.ts'
import { schemaJsonSchema } from '../src/schema/jsonschema.ts'
import { validateDocument, type ValidationContext } from '../src/schema/validate.ts'
import { editorOptions, expandEditor, PROPERTY_KINDS } from '../src/editor/expand.ts'
import { extraPropertyIssues, propertyValueError } from '../src/editor/properties.ts'
import { defineType } from '../sdk/schema.js'
import type { FieldDef, SchemaDefinition, TypeDef } from '../src/schema/types.ts'

const body: FieldDef = { name: 'body', type: 'array', of: [{ type: 'block' }, { type: 'image' }] }
const FIELDS: FieldDef[] = [
  { name: 'title', type: 'string', validation: { required: true } },
  { name: 'status', type: 'string', options: { list: [{ value: 'todo', title: 'To do' }, { value: 'doing', title: 'Doing' }, { value: 'done', title: 'Done' }] } },
  { name: 'owner', type: 'string' },
  { name: 'tags', type: 'array', of: [{ type: 'string' }], options: { layout: 'tags' } },
  { name: 'secret', type: 'string', hidden: true },
  body,
]
const note = (editor: unknown, extra: Partial<TypeDef> = {}): TypeDef => ({ name: 'note', type: 'document', fields: FIELDS, editor, ...extra } as TypeDef)
const issues = (t: unknown, more: unknown[] = []) => checkSchema({ types: [t, ...more] }).map((i) => `${i.path}: ${i.message}`)
const paths = (t: unknown) => checkSchema({ types: [t] }).map((i) => i.path)

// ------------------------------------------------------------------------------------------------ meta-validation

test('meta: the full option, the minimal option and form mode pass', () => {
  assert.deepEqual(issues(note({ mode: 'document', title: 'title', body: 'body', properties: ['status', 'owner', 'tags'], icon: true, cover: true })), [])
  assert.deepEqual(issues(note({ mode: 'document' })), [])
  assert.deepEqual(issues(note({})), [])
  assert.deepEqual(issues(note({ mode: 'form', icon: true })), [])
  assert.deepEqual(issues(note({ mode: 'document', icon: false, cover: false })), [])
  // With a tree, a featured image, document-level and field-level i18n.
  assert.deepEqual(issues(note({ mode: 'document', icon: true }, { tree: { maxDepth: 6 } })), [])
  assert.deepEqual(issues(note({ mode: 'document', cover: true }, { featuredImage: true })), [])
  assert.deepEqual(issues(note({ mode: 'document', icon: true, cover: true }, { i18n: 'document' })), [])
  assert.deepEqual(issues(note({ mode: 'document' }, { fields: [{ name: 'title', type: 'string', localized: true }, body] })), [])
})

test('meta: the option must be an object on a document type that is not a singleton, taxonomy or form', () => {
  assert.match(issues(note(true))[0], /^types\[0\]\.editor: editor must be an object/)
  assert.match(issues(note('document'))[0], /^types\[0\]\.editor: editor must be an object/)
  assert.match(issues({ name: 'card', type: 'object', fields: [{ name: 'title', type: 'string' }], editor: { mode: 'document' } })[0], /Only document types can use the editor option/)
  assert.ok(issues(note({ mode: 'document' }, { singleton: true })).some((m) => /^types\[0\]\.editor: .*cannot be a singleton/.test(m)))
  assert.ok(issues(note({ mode: 'document' }, { taxonomy: { hierarchical: true }, fields: [] })).some((m) => /^types\[0\]\.editor: A taxonomy has its own term editor/.test(m)))
  assert.ok(issues(note({ mode: 'document' }, { visibility: 'private', form: { enabled: true } } as never)).some((m) => /^types\[0\]\.editor: Form submission types cannot use the editor option/.test(m)))
})

test('meta: unknown keys, a wrong mode and non-boolean flags are refused with their paths', () => {
  assert.deepEqual(issues(note({ mode: 'document', layout: 'wide' })), ['types[0].editor.layout: Unknown editor option "layout" (mode, title, body, properties, icon, cover, mentions, lead, image, panels)'])
  // TES-650: a page has no properties of its own (every property is a field), and the note type's own flag is not a schema key.
  assert.deepEqual(paths(note({ mode: 'document', extraProperties: true })), ['types[0].editor.extraProperties'])
  assert.deepEqual(paths(note({ mode: 'document', noteProperties: true })), ['types[0].editor.noteProperties'])
  assert.deepEqual(paths(note({ mode: 'page' })), ['types[0].editor.mode'])
  assert.match(issues(note({ mode: 'page' }))[0], /mode must be "form" \(the default editor\), "article" \(a writing canvas with a sidebar\) or "document" \(Notion-style page\)/)
  assert.deepEqual(paths(note({ icon: 'yes', cover: 1 })).sort(), ['types[0].editor.cover', 'types[0].editor.icon'])
})

test('meta: title must be a top-level string field; document mode needs one', () => {
  assert.match(issues(note({ title: 'missing' }))[0], /^types\[0\]\.editor\.title: title names "missing", which is not a top-level field of this type\. String fields: title, status, owner, secret$/)
  assert.match(issues(note({ title: 'tags' }))[0], /^types\[0\]\.editor\.title: title must be a string field; "tags" is a array field/)
  assert.match(issues(note({ title: '' }))[0], /title must name a top-level string field/)
  assert.match(issues(note({ title: 5 }))[0], /title must name a top-level string field/)
  // No field named title: document mode needs editor.title; form mode does not.
  const noTitle = { fields: [{ name: 'name', type: 'string' }, body] as FieldDef[] }
  assert.match(issues(note({ mode: 'document' }, noTitle))[0], /^types\[0\]\.editor\.title: A document-mode type needs a title: .*\(string fields: name\)$/)
  assert.deepEqual(issues(note({ mode: 'document', title: 'name' }, noTitle)), [])
  assert.deepEqual(issues(note({ mode: 'form' }, noTitle)), [])
  // A title field that is not a string does not count as the default.
  assert.match(issues(note({ mode: 'document' }, { fields: [{ name: 'title', type: 'text' }] }))[0], /needs a title/)
})

test('meta: body must be a Portable Text array', () => {
  assert.match(issues(note({ body: 'owner' }))[0], /^types\[0\]\.editor\.body: body must be a Portable Text field \(an array with a block member\); "owner" is a string field\. Portable Text fields: body$/)
  assert.match(issues(note({ body: 'tags' }))[0], /"tags" is a array field/, 'an array of strings is not Portable Text')
  assert.match(issues(note({ body: 'nope' }))[0], /body names "nope", which is not a top-level field/)
  assert.match(issues(note({ body: 'x' }, { fields: [{ name: 'title', type: 'string' }] }))[0], /Add \{ "name": "body", "type": "array", "of": \[\{ "type": "block" \}\] \}/)
  assert.match(issues(note({ body: 3 }))[0], /body must name a top-level Portable Text field/)
  // No body at all is fine (a database of properties only).
  assert.deepEqual(issues(note({ mode: 'document' }, { fields: [{ name: 'title', type: 'string' }] })), [])
})

test('meta: properties name existing, visible fields other than the title and body, once', () => {
  assert.match(issues(note({ properties: 'status' }))[0], /properties must be an array of field names/)
  const all = issues(note({ properties: ['status', 'nope', 'title', 'body', 'secret', 'status', 3, 'icon'] }))
  assert.deepEqual(all, [
    'types[0].editor.properties[1]: Unknown field "nope". Fields: title, status, owner, tags, secret, body',
    'types[0].editor.properties[2]: "title" is the title; it is shown as the large heading, not as a property',
    'types[0].editor.properties[3]: "body" is the body; it is shown below the properties, not as a property',
    'types[0].editor.properties[4]: "secret" is a hidden field and cannot be a property',
    'types[0].editor.properties[5]: "status" is listed twice',
    'types[0].editor.properties[6]: Each property is the name of a top-level field',
    'types[0].editor.properties[7]: "icon" is a built-in field of the editor option, shown in its own place; leave it out of properties',
  ])
  // A custom title moves the restriction to that field.
  assert.deepEqual(issues(note({ title: 'owner', properties: ['title'] })), [])
  assert.deepEqual(issues(note({ properties: [] })), [], 'no properties is allowed')
})

test('meta: own fields named icon or cover collide only when the flag is on', () => {
  const own: FieldDef[] = [...FIELDS, { name: 'icon', type: 'string' }, { name: 'cover', type: 'image' }]
  assert.deepEqual(issues(note({ mode: 'document' }, { fields: own })), [])
  assert.deepEqual(issues(note({ mode: 'document', icon: true, cover: true }, { fields: own })), [
    'types[0].fields[6].name: editor.icon: true adds a built-in field named "icon"; rename your field or turn editor.icon off',
    'types[0].fields[7].name: editor.cover: true adds a built-in field named "cover"; rename your field or turn editor.cover off',
  ])
  // Tree fields stay reserved as before.
  assert.ok(issues(note({ mode: 'document' }, { tree: {}, fields: [...FIELDS, { name: 'parent', type: 'string' }] })).some((m) => /"parent" is built into every tree page/.test(m)))
})

// ------------------------------------------------------------------------------------------------ expansion

test('expand: built-in fields, the option normalized with defaults, idempotent', () => {
  const x = expandSchema({ types: [note({ mode: 'document', icon: true, cover: true }, { tree: { maxDepth: 6 } })] }).types[0]
  assert.deepEqual(x.editor, { mode: 'document', title: 'title', body: 'body', properties: ['status', 'owner', 'tags'], icon: true, cover: true, noteProperties: false, mentions: false, people: true })
  assert.deepEqual(x.fields.map((f) => f.name), ['title', 'status', 'owner', 'tags', 'secret', 'body', 'parent', 'order', 'icon', 'cover'])
  const by = Object.fromEntries(x.fields.map((f) => [f.name, f]))
  assert.equal(by.icon.type, 'string')
  assert.equal(by.icon.options?.emoji, true)
  assert.equal(by.cover.type, 'image')
  assert.equal(by.cover.options?.hotspot, true)
  // The note type's own properties (TES-650: only the built-in note type sets noteProperties).
  const notes = Object.fromEntries(expandEditor(note({ mode: 'document', noteProperties: true })).fields.map((f) => [f.name, f]))
  assert.equal(notes.extraProperties.type, 'array')
  assert.equal(notes.extraProperties.of?.[0].name, 'property')
  assert.deepEqual(notes.extraProperties.of?.[0].fields?.map((f) => f.name), ['name', 'kind', 'value', 'options', 'to'])
  assert.deepEqual(notes.extraProperties.of?.[0].fields?.[1].options?.list, [...PROPERTY_KINDS])
  // Field-level i18n: shared and never translated; document-level: copied into new translations.
  assert.equal(by.icon.options?.translate, 'ignore')
  const doc = expandSchema({ types: [note({ icon: true, cover: true }, { i18n: 'document' })] }).types[0]
  assert.deepEqual(doc.fields.filter((f) => ['icon', 'cover'].includes(f.name)).map((f) => f.options?.translate), ['copy', 'copy'])
  // Expanding twice changes nothing (diff and typegen may expand an expanded schema).
  assert.deepEqual(expandSchema({ types: [x] }).types[0], x)
  assert.deepEqual(expandEditor(x), x)
})

test('expand: explicit title, body and properties; flags off add nothing; other types untouched', () => {
  const fields: FieldDef[] = [{ name: 'name', type: 'string' }, { name: 'notes', type: 'array', of: [{ type: 'block' }] }, body, { name: 'done', type: 'boolean' }, { name: 'help', type: 'message' } as FieldDef]
  const x = expandEditor(note({ mode: 'document', title: 'name', body: 'body', properties: ['done'] }, { fields }))
  assert.deepEqual(x.editor, { mode: 'document', title: 'name', body: 'body', properties: ['done'], icon: false, cover: false, noteProperties: false, mentions: false, people: true })
  assert.deepEqual(x.fields.map((f) => f.name), fields.map((f) => f.name))
  // Defaults: the first Portable Text field is the body, every other visible field with a value is a property.
  const d = editorOptions(note({}, { fields }))!
  assert.deepEqual([d.mode, d.title, d.body, d.properties], ['form', null, 'notes', ['name', 'body', 'done']])
  // An own field with a built-in name is replaced by the built-in in the expanded schema (meta-validation refuses it).
  const clash = expandEditor(note({ icon: true }, { fields: [...FIELDS, { name: 'icon', type: 'number' }] }))
  assert.equal(clash.fields.filter((f) => f.name === 'icon').length, 1)
  assert.equal(clash.fields.find((f) => f.name === 'icon')!.type, 'string')
  // Singletons, taxonomies and object types are left as they are.
  for (const t of [note({ icon: true }, { singleton: true }), note({ icon: true }, { taxonomy: {} }), { ...note({ icon: true }), type: 'object' } as TypeDef]) {
    assert.equal(editorOptions(t), null)
    assert.ok(!expandEditor(t).fields.some((f) => f.name === 'icon'))
  }
})

test('diff: enabling, changing and disabling the option; built-in fields are field_added / field_removed', () => {
  const base: SchemaDefinition = { types: [{ name: 'note', type: 'document', fields: FIELDS }] }
  const on: SchemaDefinition = { types: [note({ mode: 'document', icon: true })] }
  const kinds = (a: SchemaDefinition, b: SchemaDefinition) => diffSchemas(a, b).map((c) => `${c.kind}${c.breaking ? '!' : ''} ${c.path}`)
  assert.deepEqual(kinds(base, on), ['editor_enabled note', 'member_type_added note.body[block][mention]', 'field_added note.icon'] /* TES-482 (N3): people in the body by default */)
  assert.deepEqual(kinds(on, base), ['editor_disabled note', 'field_removed note.icon', 'member_type_removed! note.body[block][mention]'])
  assert.deepEqual(kinds(on, { types: [note({ mode: 'document', icon: true, properties: ['owner'] })] }), ['editor_changed note'])
  assert.deepEqual(kinds(on, on), [])
})

// ------------------------------------------------------------------------------------------------ per-document properties

const pageType = expandEditor(note({ mode: 'document', noteProperties: true })) // the note type's own properties
const prop = (kind: string, value: unknown, extra: Record<string, unknown> = {}) => ({ _key: `k${kind}`, _type: 'property', name: `P ${kind}`, kind, value, ...extra })

test('properties: a value of every kind is accepted, null and missing values are empty', () => {
  const ok = [prop('text', 'Ana'), prop('number', 4.5), prop('checkbox', false), prop('date', '2026-11-16'), prop('url', 'https://separe.dev'),
    prop('select', 'High', { options: ['Low', 'High'] }), prop('multiSelect', ['a', 'b'], { options: ['a', 'b', 'c'] }), prop('person', 'usr_1')]
  assert.deepEqual(extraPropertyIssues(pageType, { _id: 'n', _type: 'note', extraProperties: ok }), [])
  assert.deepEqual(extraPropertyIssues(pageType, { _id: 'n', _type: 'note', extraProperties: PROPERTY_KINDS.map((k) => prop(k, null)) }), [])
  assert.deepEqual(extraPropertyIssues(pageType, { _id: 'n', _type: 'note', extraProperties: [{ _key: 'a', name: 'A', kind: 'text' }] }), [])
  // Dates may carry a time; select without options takes any string; a datetime with an offset.
  for (const v of ['2026-11-16T10:00', '2026-11-16T10:00:00Z', '2026-11-16T10:00:00.5+01:00']) assert.equal(propertyValueError('date', v), null)
  assert.equal(propertyValueError('select', 'anything'), null)
  assert.equal(propertyValueError('url', 'mailto:hi@separe.dev'), null)
  // Not this type's business: types without extraProperties, or a value that is not a list.
  assert.deepEqual(extraPropertyIssues(expandEditor(note({ mode: 'document' })), { _id: 'n', _type: 'note', extraProperties: [prop('number', 'x')] }), [])
  assert.deepEqual(extraPropertyIssues(pageType, { _id: 'n', _type: 'note', extraProperties: 'x' }), [])
})

test('properties: wrong value types for every kind, with path, keyed path and hint', () => {
  const bad: [string, unknown, Record<string, unknown>?][] = [
    ['text', 3], ['number', '3'], ['number', Infinity], ['checkbox', 'yes'], ['date', '16.11.2026'], ['date', '2026-13-45'], ['url', 'not a url'],
    ['select', ['a']], ['select', 'Mid', { options: ['Low', 'High'] }], ['multiSelect', 'a'], ['multiSelect', ['a', 2]], ['multiSelect', ['a', 'z'], { options: ['a', 'b'] }], ['person', { _ref: 'u' }],
  ]
  for (const [kind, value, extra] of bad) {
    const out = extraPropertyIssues(pageType, { _id: 'n', _type: 'note', extraProperties: [prop(kind, value, extra)] })
    assert.equal(out.length, 1, `${kind} ${JSON.stringify(value)}`)
    assert.equal(out[0].code, 'property_value')
    assert.equal(out[0].path, 'extraProperties[0].value')
    assert.equal(out[0].keyedPath, `extraProperties[_key=="k${kind}"].value`)
    assert.match(out[0].message, new RegExp(`^A ${kind} property holds`))
    assert.ok(out[0].hint?.startsWith('Set value to '), String(out[0].hint))
  }
  assert.match(extraPropertyIssues(pageType, { _id: 'n', _type: 'note', extraProperties: [prop('select', 'Mid', { options: ['Low', 'High'] })] })[0].hint!, /one of options \(Low, High\)/)
  assert.match(extraPropertyIssues(pageType, { _id: 'n', _type: 'note', extraProperties: [prop('multiSelect', ['a', 'z'], { options: ['a', 'b'] })] })[0].hint!, /not: z/)
  // options on a kind that has none: a warning.
  const w = extraPropertyIssues(pageType, { _id: 'n', _type: 'note', extraProperties: [prop('text', 'x', { options: ['a'] })] })
  assert.deepEqual(w.map((i) => [i.level, i.path]), [['warning', 'extraProperties[0].options']])
})

test('properties: names are unique ignoring case; at most 50', () => {
  const dup = extraPropertyIssues(pageType, { _id: 'n', _type: 'note', extraProperties: [
    { _key: 'a', name: 'Owner', kind: 'text', value: 'x' }, { _key: 'b', name: ' owner ', kind: 'person', value: 'u' }, { _key: 'c', name: 'OWNER', kind: 'text' }] })
  assert.deepEqual(dup.map((i) => [i.code, i.path, i.keyedPath]), [['duplicate_property', 'extraProperties[1].name', 'extraProperties[_key=="b"].name'], ['duplicate_property', 'extraProperties[2].name', 'extraProperties[_key=="c"].name']])
  assert.match(dup[0].message, /Another property is named "Owner" \(names are unique, ignoring case\)/)
  const fifty = Array.from({ length: 50 }, (_, i) => ({ _key: `k${i}`, name: `P${i}`, kind: 'number', value: i }))
  assert.deepEqual(extraPropertyIssues(pageType, { _id: 'n', _type: 'note', extraProperties: fifty }), [])
  const many = extraPropertyIssues(pageType, { _id: 'n', _type: 'note', extraProperties: [...fifty, { _key: 'x', name: 'One more', kind: 'text' }] })
  assert.deepEqual(many.map((i) => [i.code, i.path, i.received]), [['max', 'extraProperties', 51]])
  assert.match(many[0].message, /At most 50 page properties \(this document has 51\)/)
})

test('properties: validateDocument reports them with the field structure (unknown kind, missing name)', () => {
  const schema = new SchemaIndex({ types: [note({ mode: 'document', noteProperties: true, icon: true, cover: true })] })
  const ctx: ValidationContext = { locales: ['en'], defaultLocale: 'en', lookup: () => undefined, isUnique: () => true }
  const v = (extraProperties: unknown, extra: Record<string, unknown> = {}) => validateDocument({ _id: 'drafts.n', _type: 'note', title: 'N', extraProperties, ...extra }, schema, ctx)
  assert.equal(v([{ _key: 'a', _type: 'property', name: 'Score', kind: 'number', value: 3 }]).valid, true)
  const kind = v([{ _key: 'a', _type: 'property', name: 'Score', kind: 'rating', value: 3 }])
  assert.equal(kind.valid, false)
  assert.ok(kind.errors.some((e) => e.path === 'extraProperties[0].kind' && e.code === 'not_in_list'), JSON.stringify(kind.errors))
  const name = v([{ _key: 'a', _type: 'property', kind: 'text', value: 'x' }])
  assert.ok(name.errors.some((e) => e.path === 'extraProperties[0].name' && e.code === 'required'), JSON.stringify(name.errors))
  const value = v([{ _key: 'a', _type: 'property', name: 'Done', kind: 'checkbox', value: 'yes' }])
  assert.deepEqual(value.errors.map((e) => [e.code, e.path]), [['property_value', 'extraProperties[0].value']])
  // The icon is a short string; the cover an image.
  assert.ok(v([], { icon: 'x'.repeat(40) }).errors.some((e) => e.path === 'icon'))
  assert.equal(v([], { icon: '📘' }).valid, true)
  assert.ok(v([], { cover: 'https://x.test/a.jpg' }).errors.some((e) => e.path === 'cover'))
})

// ------------------------------------------------------------------------------------------------ digest, typegen, JSON Schema, SDK

test('digest: the [document-mode] flag and the rule line per type', () => {
  const schema = new SchemaIndex({ types: [
    note({ mode: 'document', properties: ['status', 'owner'], icon: true, cover: true }, { tree: { maxDepth: 6 } }),
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }], editor: { mode: 'form', icon: true } } as TypeDef,
  ] })
  const d = schemaDigest(schema, { dataset: 'production', locales: ['en'], defaultLocale: 'en' })
  assert.match(d, /^- note \[tree ≤6 levels\] \[document-mode\]: \| .*icon:string.*cover:image/m)
  assert.match(d, /^- post: \| title:string · icon:string/m, 'form mode has no flag')
  assert.match(d, /\[document-mode\] types are Notion-style pages: .* note \(title=title, body=body, properties: status, owner, icon, cover\)\. Saved table and board views of a type: list_views \/ query_view/)
  assert.doesNotMatch(d, /extraProperties/, 'pages have no properties of their own')
  const plain = schemaDigest(new SchemaIndex({ types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] }), { dataset: 'production', locales: ['en'], defaultLocale: 'en' })
  assert.doesNotMatch(plain, /document-mode|extraProperties/)
})

test('typegen and JSON Schema: the built-in fields', () => {
  const def: SchemaDefinition = { types: [note({ mode: 'document', icon: true, cover: true })] }
  const ts = generateTypes(def, ['en'])
  assert.match(ts, /icon\?: string/)
  assert.match(ts, /cover\?: /)
  assert.doesNotMatch(ts, /extraProperties/)
  const js = schemaJsonSchema(def, { locales: ['en'], type: 'note' }) as any
  const json = JSON.stringify(js)
  assert.ok(json.includes('"icon"') && json.includes('"cover"'), json.slice(0, 400))
})

test('SDK: defineType accepts the option and rejects wrong shapes', () => {
  assert.equal(defineType({ name: 'note', type: 'document', editor: { mode: 'document', icon: true }, fields: [] }).editor?.mode, 'document')
  assert.throws(() => defineType({ name: 'x', type: 'object', editor: { mode: 'document' } } as never), /"editor" needs a document type and an object/)
  assert.throws(() => defineType({ name: 'x', type: 'document', editor: true } as never), /"editor" needs a document type and an object/)
  assert.throws(() => defineType({ name: 'x', type: 'document', editor: { mode: 'page' } } as never), /editor\.mode must be 'form', 'article' or 'document'/)
})

// ------------------------------------------------------------------------------------------------ HTTP and MCP

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
let rpc = 0
async function mcp(token: string, method: string, params: unknown) {
  return (await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++rpc, method, params } })).json
}
const deployTypes = [note({ mode: 'document', properties: ['status', 'owner', 'tags'], icon: true, cover: true }, { tree: { maxDepth: 6 } })]

test('HTTP: deploy (with the denial and invalid paths), the resolved schema; a page keeps only its type\'s fields', async () => {
  const reader = await h.token(['content:read'])
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { token: reader, body: { schema: { types: deployTypes } } })).status, 403)
  const bad = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [note({ mode: 'document', body: 'owner' })] } } })
  assert.equal(bad.status, 422)
  assert.equal(bad.json.error.code, 'invalid_schema')
  assert.equal(bad.json.error.details[0].path, 'types[0].editor.body')
  // TES-650: no properties of a page's own.
  const own = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [note({ mode: 'document', extraProperties: true })] } } })
  assert.equal(own.status, 422, own.text)
  assert.equal(own.json.error.details[0].path, 'types[0].editor.extraProperties')
  const r = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: deployTypes } } })
  assert.equal(r.status, 200, r.text)
  const s = (await h.call('GET', `/v1/projects/${h.pid}/schema`)).json
  assert.deepEqual(s.schema.types[0].editor, deployTypes[0].editor, 'stored as written')
  const resolved = s.resolved.types.find((t: TypeDef) => t.name === 'note')
  assert.deepEqual(resolved.editor, { mode: 'document', title: 'title', body: 'body', properties: ['status', 'owner', 'tags'], icon: true, cover: true, noteProperties: false, mentions: false, people: true })
  assert.ok(['icon', 'cover', 'parent'].every((n) => resolved.fields.some((f: FieldDef) => f.name === n)))
  assert.ok(!resolved.fields.some((f: FieldDef) => f.name === 'extraProperties'))

  // A page with an icon and properties; a value the type has no field for is kept as an unknown field (a warning).
  const ok = await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ create: { _id: 'drafts.roadmap', _type: 'note', title: 'Roadmap', icon: '🗺️', status: 'doing',
    extraProperties: [{ name: 'Effort', kind: 'number', value: 5 }] } }] } })
  assert.equal(ok.status, 200, ok.text)
  const issues = ok.json.validation?.[0]?.warnings ?? []
  assert.ok(issues.some((w: { code: string; path: string }) => w.code === 'unknown_field' && w.path === 'extraProperties'), JSON.stringify(ok.json.validation))
  const q = await h.call('POST', `${P}/data/query/production`, { body: { query: '*[_type == "note"]{title, icon, status}', perspective: 'drafts' } })
  assert.deepEqual(q.json.result.map((x: any) => [x.title, x.icon, x.status]), [['Roadmap', '🗺️', 'doing']])
})

test('MCP: get_schema shows the flag and the resolved option; upsert_type describes the option; schema:write is needed', async () => {
  const admin = await h.token(['admin'])
  const init = await mcp(admin, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } })
  // 0.121 (SIZE-1): the instructions name the type and its flags; get_schema has the rules.
  assert.match(init.result.instructions, /note \[tree\] \[document-mode\]/)
  const compact = (await mcp(admin, 'tools/call', { name: 'get_schema', arguments: {} })).result.content[0].text
  assert.match(compact, /note \[tree ≤6 levels\] \[document-mode\]/)
  assert.match(compact, /\[document-mode\] types are Notion-style pages/)
  const list = await mcp(admin, 'tools/list', {})
  const desc = (n: string) => list.result.tools.find((t: { name: string }) => t.name === n).description
  assert.match(list.result.tools.find((t: { name: string }) => t.name === 'upsert_type').inputSchema.properties.definition.description, /format: "guide"/)
  assert.match((await mcp(admin, 'tools/call', { name: 'get_schema', arguments: { format: 'guide' } })).result.content[0].text, /Notion-style pages: editor: \{mode: "document"/)
  assert.match(desc('get_schema'), /\[document-mode\] are Notion-style pages/)
  const got = await mcp(admin, 'tools/call', { name: 'get_schema', arguments: { type: 'note', format: 'full' } })
  assert.deepEqual(JSON.parse(got.result.content[0].text).editor.properties, ['status', 'owner', 'tags'])
  assert.equal((await h.call('PUT', `/v1/projects/${h.pid}/schema/owner`, { body: { owner: 'live' } })).status, 200)
  const call = await mcp(admin, 'tools/call', { name: 'upsert_type', arguments: { definition: { name: 'wiki', type: 'document', editor: { mode: 'document', icon: true }, fields: [{ name: 'title', type: 'string' }, body] } } })
  assert.ok(!call.result.isError, call.result.content[0].text)
  assert.match(call.result.content[0].text, /type_added/)
  const invalid = await mcp(admin, 'tools/call', { name: 'upsert_type', arguments: { definition: { name: 'wiki2', type: 'document', editor: { mode: 'document', sidebar: true }, fields: [{ name: 'title', type: 'string' }] } } })
  assert.ok(invalid.result.isError)
  assert.match(invalid.result.content[0].text, /editor\.sidebar/)
  const writer = await h.token(['content:read', 'content:write'])
  const denied = await mcp(writer, 'tools/call', { name: 'upsert_type', arguments: { definition: { name: 'wiki3', type: 'document', editor: { mode: 'document' }, fields: [{ name: 'title', type: 'string' }] } } })
  assert.ok(denied.error || denied.result.isError, 'a content writer cannot change the schema')
})
