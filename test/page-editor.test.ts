// 0.54 (TES-443, TES-449): the page editor's model (admin/src/fields/properties/model.ts): which fields a document-mode
// type shows as title, body and properties, the compact input of each field, "hidden when empty", and the per-document
// property helpers (names, retyping, order, new schema properties). The Studio e2e (notion-pages.spec.ts) checks the UI.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  convertExtraValue, choicesOf, extraNameError, fieldNameFrom, isDocumentMode, isEmptyValue, moveItem, newPropertyField,
  nextExtraName, optionTone, pageLayout, propertyKind, retypeExtra, withExtraValue, withNewProperty, type ExtraProperty,
} from '../admin/src/fields/properties/model.ts'

type FieldDef = Parameters<typeof propertyKind>[0] & { name: string }
type TypeDef = Parameters<typeof withNewProperty>[0]

const body: FieldDef = { name: 'body', type: 'array', of: [{ type: 'block' }] }
const fields: FieldDef[] = [
  { name: 'title', type: 'string' },
  { name: 'status', type: 'string', options: { list: ['Idea', 'Done'] } },
  { name: 'owner', type: 'reference', to: [{ type: 'person' }] },
  { name: 'secret', type: 'string', hidden: true },
  body,
  { name: 'notes', type: 'array', of: [{ type: 'block' }] },
  { name: 'icon', type: 'string' }, { name: 'cover', type: 'image' }, { name: 'extraProperties', type: 'array', of: [{ type: 'object' }] },
  { name: 'parent', type: 'reference', to: [{ type: 'note' }] }, { name: 'order', type: 'number' },
  { name: 'help', type: 'message' },
]
const note = (editor: TypeDef['editor']): TypeDef => ({ name: 'note', type: 'document', fields, editor })

test('isDocumentMode: document types with editor.mode "document" only', () => {
  assert.equal(isDocumentMode(note({ mode: 'document' })), true)
  assert.equal(isDocumentMode(note({ mode: 'form' })), false)
  assert.equal(isDocumentMode(note(undefined)), false)
  assert.equal(isDocumentMode({ type: 'object', editor: { mode: 'document' } }), false)
  assert.equal(isDocumentMode(null), false)
})

test('pageLayout: defaults pick the title, the first Portable Text field and every other visible field', () => {
  const l = pageLayout(note({ mode: 'document', icon: true, cover: true, noteProperties: true }))
  assert.equal(l.title?.name, 'title')
  assert.equal(l.body?.name, 'body')
  // Built-ins (icon, cover, a note's own extraProperties, parent, order), hidden fields and messages are never properties.
  assert.deepEqual(l.properties.map((f) => f.name), ['status', 'owner', 'notes'])
  assert.deepEqual(l.rest, [])
  assert.deepEqual([l.icon, l.cover, l.extra], [true, true, true])
})

test('pageLayout: explicit title, body and property order; unknown names are skipped; the rest is listed', () => {
  const l = pageLayout(note({ mode: 'document', title: 'status', body: 'notes', properties: ['owner', 'missing', 'owner', 'secret', 'title'] }))
  assert.equal(l.title?.name, 'status')
  assert.equal(l.body?.name, 'notes')
  assert.deepEqual(l.properties.map((f) => f.name), ['owner', 'title']) // order kept, duplicates and hidden dropped
  assert.deepEqual(l.rest.map((f) => f.name), ['body'])
  assert.deepEqual([l.icon, l.cover, l.extra], [false, false, false])
  // A title option that is not a string field, or a body that is not Portable Text, falls back to none.
  const bad = pageLayout(note({ mode: 'document', title: 'owner', body: 'status' }))
  assert.equal(bad.title, null)
  assert.equal(bad.body, null)
})

test('propertyKind: compact inputs per field shape', () => {
  const k = (f: Partial<FieldDef>, kind?: string) => propertyKind({ name: 'x', type: 'string', ...f } as FieldDef, kind)
  assert.equal(k({}), 'string')
  assert.equal(k({ options: { list: ['a'] } }), 'select')
  assert.equal(k({ type: 'number', options: { list: [1, 2] } }), 'select')
  assert.equal(k({ type: 'number' }), 'number')
  for (const t of ['text', 'url', 'email', 'boolean', 'date', 'datetime', 'slug', 'image', 'reference', 'user']) assert.equal(k({ type: t }), t)
  assert.equal(k({ type: 'array', of: [{ type: 'reference', to: [{ type: 'a' }] }] }), 'references')
  assert.equal(k({ type: 'array', of: [{ type: 'string' }] }), 'tags')
  assert.equal(k({ type: 'array', of: [{ type: 'string' }], options: { list: ['a'] } }), 'multiSelect')
  assert.equal(k({ type: 'array', of: [{ type: 'string', options: { list: ['a'] } }] }), 'multiSelect')
  assert.equal(k({ type: 'array', of: [{ type: 'block' }] }), 'other')
  assert.equal(k({ type: 'array', of: [{ type: 'image' }] }), 'other')
  assert.equal(k({ type: 'geopoint' }), 'other')
  assert.equal(k({ type: 'reference', taxonomy: 'topics' }), 'other') // terms pick from the taxonomy
  assert.equal(k({ type: 'seo' }, 'object'), 'other') // a named object type
})

test('choicesOf: plain and titled options, on the field or its member', () => {
  assert.deepEqual(choicesOf({ name: 's', type: 'string', options: { list: ['a', { value: 'b', title: 'Bee' }] } }), [{ value: 'a', title: 'a' }, { value: 'b', title: 'Bee' }])
  assert.deepEqual(choicesOf({ name: 's', type: 'array', of: [{ type: 'string', options: { list: ['x'] } }] }), [{ value: 'x', title: 'x' }])
  assert.deepEqual(choicesOf({ name: 's', type: 'string' }), [])
})

test('isEmptyValue: the hidden-when-empty rule', () => {
  for (const v of [undefined, null, '', [], {}, { _type: 'image' }, { _type: 'slug', current: '' }, { en: '' }]) assert.equal(isEmptyValue(v), true, JSON.stringify(v))
  for (const v of [0, false, 'a', ['a'], { _ref: 'x' }, { asset: { _ref: 'i' } }, { _type: 'slug', current: 'a' }, { en: 'Hi' }]) assert.equal(isEmptyValue(v), false, JSON.stringify(v))
})

test('optionTone: stable per value, within the palette', () => {
  assert.equal(optionTone('Draft'), optionTone('Draft'))
  for (const v of ['a', 'Review', 42, '']) assert.ok(optionTone(v) >= 0 && optionTone(v) < 8)
})

const prop = (p: Partial<ExtraProperty>): ExtraProperty => ({ _key: 'k1', name: 'Text', kind: 'text', ...p })

test('extraNameError: required, length and unique names ignoring case', () => {
  const list = [prop({ _key: 'a', name: 'Owner' }), prop({ _key: 'b', name: 'Budget' })]
  assert.match(extraNameError('  ', list)!, /name/)
  assert.match(extraNameError('x'.repeat(61), list)!, /60/)
  assert.match(extraNameError('owner', list)!, /already has a property called “owner”/)
  assert.equal(extraNameError('Owner', list, 'a'), null) // renaming itself
  assert.equal(extraNameError('Deadline', list), null)
})

test('nextExtraName: the kind title, then numbered', () => {
  assert.equal(nextExtraName('Text', []), 'Text')
  assert.equal(nextExtraName('Text', [prop({ name: 'text' }), prop({ _key: 'b', name: 'Text 2' })]), 'Text 3')
})

test('convertExtraValue: retyping keeps what makes sense', () => {
  assert.equal(convertExtraValue('42', 'number'), 42)
  assert.equal(convertExtraValue('4,5', 'number'), 4.5)
  assert.equal(convertExtraValue('abc', 'number'), undefined)
  assert.equal(convertExtraValue(true, 'number'), 1)
  assert.equal(convertExtraValue(3, 'text'), '3')
  assert.equal(convertExtraValue(true, 'text'), 'Yes')
  assert.equal(convertExtraValue(['a', 'b'], 'text'), 'a, b')
  assert.equal(convertExtraValue('yes', 'checkbox'), true)
  assert.equal(convertExtraValue('nope', 'checkbox'), false)
  assert.equal(convertExtraValue(0, 'checkbox'), false)
  assert.equal(convertExtraValue('2026-11-16T10:00:00Z', 'date'), '2026-11-16')
  assert.equal(convertExtraValue('soon', 'date'), undefined)
  assert.equal(convertExtraValue(['a', 'b'], 'select'), 'a')
  assert.deepEqual(convertExtraValue('a, b, a', 'multiSelect'), ['a', 'b'])
  assert.deepEqual(convertExtraValue('x', 'multiSelect'), ['x'])
  assert.equal(convertExtraValue(42, 'url'), undefined)
  assert.equal(convertExtraValue('usr_1', 'person'), 'usr_1')
  assert.equal(convertExtraValue('not a user id!', 'person'), undefined)
  assert.equal(convertExtraValue('', 'number'), undefined)
  assert.equal(convertExtraValue(undefined, 'text'), undefined)
})

test('retypeExtra: options for selects come from the value; an empty value drops the key', () => {
  assert.deepEqual(retypeExtra(prop({ value: 'High' }), 'select'), { _key: 'k1', name: 'Text', kind: 'select', value: 'High', options: ['High'] })
  assert.deepEqual(retypeExtra(prop({ kind: 'multiSelect', value: ['a', 'b'], options: ['a', 'b', 'c'] }), 'select'), { _key: 'k1', name: 'Text', kind: 'select', value: 'a', options: ['a', 'b', 'c'] })
  assert.deepEqual(retypeExtra(prop({ kind: 'select', value: 'x', options: ['x'] }), 'number'), { _key: 'k1', name: 'Text', kind: 'number' })
  const same = prop({ value: 'a' })
  assert.equal(retypeExtra(same, 'text'), same)
})

test('withExtraValue: false stays (a checkbox), empty values drop the key', () => {
  assert.deepEqual(withExtraValue(prop({ kind: 'checkbox' }), false), { _key: 'k1', name: 'Text', kind: 'checkbox', value: false })
  assert.deepEqual(withExtraValue(prop({ value: 'a' }), ''), { _key: 'k1', name: 'Text', kind: 'text' })
  assert.deepEqual(withExtraValue(prop({}), []), { _key: 'k1', name: 'Text', kind: 'text' })
})

test('moveItem: reorders; out-of-range moves change nothing', () => {
  assert.deepEqual(moveItem(['a', 'b', 'c'], 0, 2), ['b', 'c', 'a'])
  assert.deepEqual(moveItem(['a', 'b', 'c'], 2, 1), ['a', 'c', 'b'])
  const l = ['a', 'b']
  assert.equal(moveItem(l, 0, 5), l)
  assert.equal(moveItem(l, -1, 0), l)
})

test('fieldNameFrom: camelCase, ASCII, unique, never a built-in', () => {
  assert.equal(fieldNameFrom('Due date', []), 'dueDate')
  assert.equal(fieldNameFrom('Počet hostí', []), 'pocetHosti')
  assert.equal(fieldNameFrom('2nd owner', []), 'p2ndOwner')
  assert.equal(fieldNameFrom('!!!', []), 'property')
  assert.equal(fieldNameFrom('Due date', ['dueDate', 'dueDate2']), 'dueDate3')
  assert.equal(fieldNameFrom('Icon', []), 'icon2')
  assert.equal(fieldNameFrom('Order', []), 'order2')
})

test('newPropertyField and withNewProperty: the schema change behind "+ New property"', () => {
  assert.deepEqual(newPropertyField({ title: 'Stage ', type: 'select', name: 'stage', choices: ['A', ' B', 'A', ''] }), { name: 'stage', title: 'Stage', type: 'string', options: { list: ['A', 'B'] } })
  assert.deepEqual(newPropertyField({ title: 'Labels', type: 'tags', name: 'labels' }), { name: 'labels', title: 'Labels', type: 'array', of: [{ type: 'string' }], options: { layout: 'tags' } })
  assert.deepEqual(newPropertyField({ title: 'Areas', type: 'multiSelect', name: 'areas', choices: ['x'] }), { name: 'areas', title: 'Areas', type: 'array', of: [{ type: 'string' }], options: { list: ['x'] } })
  assert.deepEqual(newPropertyField({ title: 'Owner', type: 'reference', name: 'owner', to: 'person' }), { name: 'owner', title: 'Owner', type: 'reference', to: [{ type: 'person' }] })
  assert.deepEqual(newPropertyField({ title: 'Due', type: 'date', name: 'due' }), { name: 'due', title: 'Due', type: 'date' })
  const stored: TypeDef = { name: 'note', type: 'document', fields: [{ name: 'title', type: 'string' }], editor: { mode: 'document', properties: ['title'] } }
  const next = withNewProperty(stored, { name: 'due', type: 'date' })
  assert.deepEqual(next.fields.map((f) => f.name), ['title', 'due'])
  assert.deepEqual(next.editor?.properties, ['title', 'due'])
  assert.deepEqual(stored.fields.length, 1) // not mutated
  // Without an explicit list every field is a property already: the option stays as it is.
  const implicit = withNewProperty({ ...stored, editor: { mode: 'document' } }, { name: 'due', type: 'date' })
  assert.deepEqual(implicit.editor, { mode: 'document' })
})
