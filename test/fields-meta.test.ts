// WS-L: the registry API, the pure conditions module and schema meta-validation of the new types and keys.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkSchema } from '../src/schema/meta.ts'
import { SchemaIndex } from '../src/schema/builtins.ts'
import { validateDocument } from '../src/schema/validate.ts'
import { generateTypes } from '../src/schema/typegen.ts'
import { defineFieldType, describeFieldTypeDef, getFieldType, listFieldTypes, registerFieldType, unregisterPluginFieldTypes } from '../src/schema/fields/index.ts'
import { checkCondition, checkFlag, evaluateCondition, conditionFields, flagOn, negateCondition, resolveConditionPath } from '../src/schema/fields/shared/conditions.ts'
import { linkFromString, linkHref } from '../src/schema/fields/shared/link.ts'
import { normalizeTime, normalizeGeopoint } from '../src/schema/fields/shared/values.ts'
import type { FieldDef, SchemaDefinition } from '../src/schema/types.ts'

const doc = (fields: FieldDef[], extra: SchemaDefinition['types'] = []): SchemaDefinition => ({ types: [{ name: 'page', type: 'document', fields }, ...extra] })
const paths = (def: SchemaDefinition) => checkSchema(def).map((i) => `${i.path}: ${i.message}`)

// ------------------------------------------------------------------------------------------------ registry

test('registry: every catalogue type is registered with a hint, a category and an options schema', () => {
  const names = listFieldTypes().map((t) => t.name)
  for (const n of ['string', 'text', 'number', 'range', 'email', 'url', 'slug', 'color', 'boolean', 'image', 'file', 'embed',
    'reference', 'link', 'user', 'date', 'datetime', 'time', 'geopoint', 'object', 'message', 'json', 'array', 'block']) {
    assert.ok(names.includes(n), n)
    const d = describeFieldTypeDef(getFieldType(n)!)
    assert.ok(d.agentHint.length > 5, `${n} hint`)
    assert.equal(typeof d.optionsSchema, 'object')
  }
  // 0.17: Sanity's types only; the ACF-style sugar types are gone.
  for (const n of ['select', 'richText', 'relationship', 'terms', 'repeater', 'flexible', 'clone']) assert.ok(!names.includes(n), n)
  assert.equal(describeFieldTypeDef(getFieldType('message')!).stores, 'nothing')
  assert.equal(describeFieldTypeDef(getFieldType('range')!).stores, 'number')
})

test('registry: defineFieldType checks definitions; plugins cannot replace core types but can add and remove their own', () => {
  assert.throws(() => defineFieldType({ name: 'Bad', title: 'x', description: 'x', category: 'basic', tsType: () => 'string', agentHint: () => '' }), /must match/)
  assert.throws(() => defineFieldType({ name: 'ok', title: 'x', description: 'x', category: 'nope' as never, tsType: () => 'string', agentHint: () => '' }), /category/)
  const rating = defineFieldType({
    name: 'starRating', title: 'Stars', description: '1–5 stars', category: 'choice', primitive: 'number',
    validate: (v) => (typeof v === 'number' && v >= 1 && v <= 5 ? [] : [{ code: 'invalid_rating', message: 'Pick 1–5 stars', stop: true }]),
    normalize: (v) => (typeof v === 'string' ? v.length : v), tsType: () => '1 | 2 | 3 | 4 | 5', agentHint: () => 'a number 1–5',
  })
  assert.throws(() => registerFieldType({ ...rating, name: 'string' }, { plugin: 'p1' }), /already registered/)
  registerFieldType(rating, { plugin: 'p1' })
  registerFieldType(rating, { plugin: 'p1' }) // the same plugin may re-register (a second App in the process)
  assert.throws(() => registerFieldType(rating, { plugin: 'p2' }), /by plugin "p1"/)
  try {
    const def = doc([{ name: 'stars', type: 'starRating' }])
    assert.deepEqual(checkSchema(def), [])
    const idx = new SchemaIndex(def)
    const ctx = { locales: ['en'], defaultLocale: 'en', lookup: () => undefined, isUnique: () => true }
    assert.equal(validateDocument({ _id: 'p', _type: 'page', stars: 9 }, idx, ctx).errors[0].code, 'invalid_rating')
    assert.equal(validateDocument({ _id: 'p', _type: 'page', stars: 4 }, idx, ctx).valid, true)
    assert.equal(describeFieldTypeDef(getFieldType('starRating')!).plugin, 'p1')
  } finally { unregisterPluginFieldTypes('p1') }
  assert.equal(getFieldType('starRating'), undefined)
})

test('registry: a throwing plugin validator is reported as a warning, never a crash', () => {
  registerFieldType(defineFieldType({ name: 'boom', title: 'Boom', description: 'x', category: 'advanced', validate: () => { throw new Error('kaput') }, tsType: () => 'unknown', agentHint: () => 'x' }), { plugin: 'p3' })
  try {
    const r = validateDocument({ _id: 'p', _type: 'page', b: 1 }, new SchemaIndex(doc([{ name: 'b', type: 'boom' }])), { locales: ['en'], defaultLocale: 'en', lookup: () => undefined, isUnique: () => true })
    assert.equal(r.warnings[0].code, 'field_type_error')
    assert.match(r.warnings[0].message, /plugin p3.*kaput/)
  } finally { unregisterPluginFieldTypes('p3') }
})

// ------------------------------------------------------------------------------------------------ pure shared modules

test('conditions: operators, groups and paths (sibling, ^.parent, /root)', () => {
  const root = { kind: 'promo', meta: { level: 3 }, list: [{ a: 1 }] }
  const item = { on: true, tags: ['x', 'y'], name: 'Hello', ref: { _ref: 'author-ada' }, n: 5, empty: '' }
  const scope = { parents: [item, root], root }
  const t = (c: unknown) => evaluateCondition(c as never, scope)
  assert.equal(t({ field: 'on', op: '==', value: true }), true)
  assert.equal(t({ field: 'on', op: '!=', value: true }), false)
  assert.equal(t({ field: 'tags', op: '==', value: 'x' }), true) // arrays: contains
  assert.equal(t({ field: 'tags', op: 'in', value: ['z', 'y'] }), true)
  assert.equal(t({ field: 'name', op: 'notIn', value: ['Hello'] }), false)
  assert.equal(t({ field: 'name', op: 'contains', value: 'ell' }), true)
  assert.equal(t({ field: 'name', op: 'matches', value: '^H' }), true)
  assert.equal(t({ field: 'ref', op: '==', value: 'author-ada' }), true) // references compare by id
  assert.equal(t({ field: 'n', op: '>=', value: 5 }), true)
  assert.equal(t({ field: 'n', op: '<', value: '6' }), false) // no cross-type comparison
  assert.equal(t({ field: 'empty', op: 'empty' }), true)
  assert.equal(t({ field: 'missing', op: 'notEmpty' }), false)
  assert.equal(t({ field: '^.kind', op: '==', value: 'promo' }), true)
  assert.equal(t({ field: '/meta.level', op: '>', value: 2 }), true)
  assert.equal(t({ any: [{ field: 'on', op: '==', value: false }, { all: [{ field: 'n', op: '==', value: 5 }, { field: '^.kind', op: 'in', value: ['promo'] }] }] }), true)
  assert.equal(t({ not: { field: 'on', op: '==', value: true } }), false)
  assert.equal(t(undefined), true) // no condition = visible
  assert.equal(resolveConditionPath('/list', scope), root.list)
  assert.deepEqual(conditionFields({ any: [{ field: 'a', op: 'empty' }, { all: [{ field: '^.b', op: '==', value: 1 }] }, { not: { field: 'c', op: 'empty' } }] }), ['a', '^.b', 'c'])
})

test('TES-517 C8: hidden / readOnly / required flags are true or a condition; negation reads plainly', () => {
  const scope = { parents: [{ on: true }], root: {} }
  assert.equal(flagOn(true, scope), true)
  assert.equal(flagOn(false, scope), false)
  assert.equal(flagOn(undefined, scope), false)
  assert.equal(flagOn({ field: 'on', op: '==', value: true }, scope), true)
  assert.equal(flagOn({ field: 'on', op: '!=', value: true }, scope), false)
  assert.equal(flagOn('yes', scope), false) // not a condition: off
  assert.deepEqual(checkFlag(true, 'h'), [])
  assert.match(checkFlag('yes', 'h')[0].message, /true, false or a condition/)
  assert.match(checkFlag({ not: { field: 'a', op: 'like' } }, 'h')[0].path, /h\.not\.op/)
  assert.deepEqual(negateCondition({ field: 'a', op: '==', value: 1 }), { field: 'a', op: '!=', value: 1 })
  assert.deepEqual(negateCondition({ all: [{ field: 'a', op: 'empty' }, { field: 'b', op: 'in', value: [1] }] }), { any: [{ field: 'a', op: 'notEmpty' }, { field: 'b', op: 'notIn', value: [1] }] })
  assert.deepEqual(negateCondition({ field: 'a', op: 'contains', value: 'x' }), { not: { field: 'a', op: 'contains', value: 'x' } })
  assert.deepEqual(negateCondition({ not: { field: 'a', op: '>', value: 1 } }), { field: 'a', op: '>', value: 1 })
})

test('conditions: shape errors are precise', () => {
  assert.deepEqual(checkCondition({ field: 'a', op: '==', value: 1 }, 'c'), [])
  assert.match(checkCondition({ field: 'a', op: 'like', value: 1 }, 'c')[0].path, /c\.op/)
  assert.match(checkCondition({ field: 'a', op: 'in', value: 1 }, 'c')[0].message, /array/)
  assert.match(checkCondition({ field: 'a', op: '==' }, 'c')[0].message, /needs a value/)
  assert.match(checkCondition({ field: 'a b', op: 'empty' }, 'c')[0].path, /c\.field/)
  assert.match(checkCondition({ all: [] }, 'c')[0].message, /non-empty/)
  assert.match(checkCondition({ not: { field: 'a', op: 'empty' }, field: 'b' }, 'c')[0].message, /"not" group has no other keys/)
  assert.match(checkCondition({ any: [{ field: 'a', op: 'matches', value: '(' }] }, 'c')[0].path, /c\.any\[0\]\.value/)
})

test('links, times and geopoints: pure helpers', () => {
  assert.deepEqual(linkFromString('hi@example.com'), { kind: 'email', href: 'hi@example.com' })
  assert.deepEqual(linkFromString('/about'), { kind: 'external', href: '/about' })
  assert.equal(linkHref({ kind: 'internal', reference: { _ref: 'p1' }, anchor: 'team' }, 'en', { documentUrl: (id, l) => `/${l}/${id}` }), '/en/p1#team')
  assert.equal(linkHref({ kind: 'phone', href: '+421 900 123 456' }, 'en'), 'tel:+421900123456')
  assert.equal(linkHref({ kind: 'internal', reference: { _ref: 'p1' } }, 'en', { documentUrl: () => null }), null)
  assert.equal(normalizeTime('7:05'), '07:05')
  assert.equal(normalizeTime('12:00 am'), '00:00')
  assert.equal(normalizeTime('nope'), 'nope')
  assert.deepEqual(normalizeGeopoint({ latitude: '1.5', longitude: 2 }), { _type: 'geopoint', lat: 1.5, lng: 2 })
})

test('TES-727: a weak link stores a weak reference; the key is checked', () => {
  const link = getFieldType('link')!
  assert.deepEqual(link.normalize!({ kind: 'internal', reference: 'about' }, { name: 'l', type: 'link', weak: true } as any, {} as any), { _type: 'link', kind: 'internal', reference: { _type: 'reference', _ref: 'about', _weak: true } })
  assert.deepEqual(link.normalize!('about', { name: 'l', type: 'link', weak: true, options: { kinds: ['internal'] } } as any, {} as any), { _type: 'link', kind: 'internal', reference: { _type: 'reference', _ref: 'about', _weak: true } })
  assert.equal((link.normalize!({ kind: 'internal', reference: 'about' }, { name: 'l', type: 'link' } as any, {} as any) as any).reference._weak, undefined, 'strong by default')
  assert.ok(paths(doc([{ name: 'l', type: 'link', weak: 'yes' } as any])).some((i) => /fields\[0\]\.weak: weak must be/.test(i)))
  assert.deepEqual(paths(doc([{ name: 'l', type: 'link', weak: true } as any])), [])
})

// ------------------------------------------------------------------------------------------------ meta-validation

test('meta: options of the field types are checked with exact paths', () => {
  const issues = paths(doc([
    { name: 'a', type: 'string', options: { list: 'x' } },
    { name: 'c', type: 'range', options: { min: 5, max: 1 } },
    { name: 'd', type: 'time', options: { step: 0 } },
    { name: 'e', type: 'link', options: { kinds: ['internal', 'ftp'] }, to: [{ type: 'nope' }] },
    { name: 'f', type: 'array', of: [{ type: 'reference', to: [{ type: 'page' }] }, { type: 'reference', to: [{ type: 'page' }] }] },
    { name: 'g', type: 'array', of: [{ type: 'object', fields: [{ name: 'x', type: 'string' }] }] },
    { name: 'j', type: 'message' },
    { name: 'k', type: 'color', options: { palette: ['red'], paletteOnly: true } },
    { name: 'm', type: 'geopoint', options: { defaultCenter: { lat: 1 } } },
    { name: 'n', type: 'embed', options: { providers: 'youtube' } },
    { name: 'o', type: 'array', of: [{ type: 'array', of: [{ type: 'string' }] }, { type: 'user' }] },
    { name: 'p', type: 'block' },
    { name: 'q', type: 'array', of: [{ type: 'string' }, { type: 'object', name: 'x', fields: [{ name: 'y', type: 'string' }] }] },
  ]))
  const has = (re: RegExp) => assert.ok(issues.some((i) => re.test(i)), `${re}\n${issues.join('\n')}`)
  has(/fields\[0\]\.options\.list: list must be an array/)
  has(/fields\[1\]\.options\.min: min must be lower than max/)
  has(/fields\[2\]\.options\.step/)
  has(/fields\[3\]\.options\.kinds\[1\]: Unknown link kind "ftp"/)
  has(/fields\[3\]\.to\[0\]\.type: "nope" is not a document type/)
  has(/fields\[4\]\.of\[1\]: Duplicate member type "reference"/)
  has(/fields\[5\]\.of\[0\]\.name: Inline object members need a "name"/)
  has(/fields\[6\]\.description: A message field needs a description/)
  has(/fields\[7\]\.options\.palette\[0\]/)
  has(/fields\[8\]\.options\.defaultCenter/)
  has(/fields\[9\]\.options\.providers: providers must be an array of strings/)
  has(/fields\[10\]\.of\[0\]: Arrays of arrays are not supported/)
  has(/fields\[10\]\.of\[1\]\.type: use \{ "type": "user", "multiple": true \}/)
  has(/fields\[11\]\.type: "block" is only valid as an array member/)
  has(/fields\[12\]\.of: Arrays cannot mix primitive and object members/)
})

test('meta: field-level keys (width, fieldset, hidden / readOnly / required conditions) and type fieldsets; defaultValue is refused', () => {
  const issues = paths({ types: [{
    name: 'page', type: 'document', fieldsets: [{ name: 'cta', title: 'CTA' }, { name: 'cta', title: 'Again' }, { name: 'x', title: 'X', columns: 9 } as never],
    fields: [
      { name: 'a', type: 'string', width: '1/5' },
      { name: 'b', type: 'string', fieldset: 'nope' },
      { name: 'c', type: 'string', hidden: { field: 'ghost', op: '==', value: 1 } },
      { name: 'd', type: 'string', validation: { required: { field: 'd', op: 'notEmpty' } } },
      { name: 'e', type: 'string', readOnly: { field: 'a', op: 'between', value: 1 } as never },
      { name: 'f', type: 'string', defaultValue: 'x' } as never,
      { name: 'g', type: 'object', fieldsets: [{ name: 'inner', title: 'Inner' }], fields: [{ name: 'h', type: 'string', fieldset: 'inner', hidden: { not: { field: '^.a', op: 'notEmpty' } } }, { name: 'i', type: 'string', fieldset: 'cta' }] },
      { name: 'ok', type: 'string', fieldset: 'cta', hidden: { any: [{ field: 'a', op: 'empty' }, { field: '/g.h', op: '==', value: 'x' }] }, readOnly: true, validation: [{ required: true }, { required: { field: 'a', op: 'notEmpty' }, level: 'warning' }] },
      { name: 'old1', type: 'string', conditions: { field: 'a', op: 'notEmpty' } } as never,
      { name: 'old2', type: 'string', requiredIf: { field: 'a', op: 'notEmpty' }, readOnlyIf: { field: 'a', op: 'empty' } } as never,
      { name: 'j', type: 'string', hidden: 'yes' } as never,
    ],
  }] })
  const has = (re: RegExp) => assert.ok(issues.some((i) => re.test(i)), `${re}\n${issues.join('\n')}`)
  has(/fieldsets\[1\]\.name: Duplicate fieldset "cta"/)
  has(/fieldsets\[2\]\.columns/)
  has(/fields\[0\]\.width: width must be one of/)
  has(/fields\[1\]\.fieldset: Unknown fieldset "nope"/)
  has(/fields\[2\]\.hidden: Unknown field "ghost" in the hidden condition/)
  has(/fields\[3\]\.validation\.required: A field's validation\.required condition cannot depend on the field itself/)
  has(/fields\[4\]\.readOnly\.op/)
  // TES-517 C8: the removed keys are refused with the replacement.
  has(/fields\[8\]\.conditions: "conditions" was removed: use "hidden" with the opposite condition/)
  has(/fields\[9\]\.requiredIf: "requiredIf" was removed: put the condition on the rule/)
  has(/fields\[9\]\.readOnlyIf: "readOnlyIf" was removed: use readOnly/)
  has(/fields\[10\]\.hidden: Use true, false or a condition/)
  has(/fields\[5\]\.defaultValue: defaultValue is not a field key/)
  has(/fields\[6\]\.fields\[1\]\.fieldset: Unknown fieldset "cta"/) // objects have their own fieldsets
  assert.equal(issues.some((i) => /fields\[6\]\.fields\[0\]|fields\[7\]/.test(i)), false)
})

test('meta: arrays of references from public types to private types are caught', () => {
  const issues = paths({ types: [
    { name: 'page', type: 'document', fields: [{ name: 'leads', type: 'array', of: [{ type: 'reference', to: [{ type: 'lead' }] }] }] },
    { name: 'lead', type: 'document', visibility: 'private', fields: [{ name: 'email', type: 'email' }] },
  ] })
  assert.ok(issues.some((i) => /strong reference to private type "lead"/.test(i)), issues.join('\n'))
})

test('Sanity shapes are stored and validated as written', () => {
  const legacy: SchemaDefinition = doc([
    { name: 'tone', type: 'string', options: { list: ['info', { value: 'warning', title: 'Warning' }], layout: 'radio' } },
    { name: 'items', type: 'array', of: [{ type: 'object', name: 'row', fields: [{ name: 'x', type: 'string' }] }] },
    { name: 'sections', type: 'array', of: [{ type: 'object', name: 'hero', fields: [{ name: 'h', type: 'string' }] }] },
    { name: 'body', type: 'array', of: [{ type: 'block' }, { type: 'image' }] },
    { name: 'loc', type: 'geopoint' },
    { name: 'c', type: 'color', options: { palette: [{ title: 'Gold', value: '#d4af37' }] } },
  ])
  assert.deepEqual(checkSchema(legacy), [])
  const idx = new SchemaIndex(legacy)
  assert.deepEqual(idx.get('page')!.fields, legacy.types[0].fields) // nothing to expand
  const ctx = { locales: ['en'], defaultLocale: 'en', lookup: () => undefined, isUnique: () => true }
  const r = validateDocument({ _id: 'p', _type: 'page', tone: 'nope', loc: { lat: 1, lng: 2, alt: 3 } }, idx, ctx)
  assert.deepEqual(r.errors.map((e) => e.code), ['not_in_list'])
})

test('a schema object type named like a field type keeps working (link, gallery, embed …)', () => {
  const def: SchemaDefinition = { types: [
    { name: 'page', type: 'document', fields: [{ name: 'cta', type: 'link' }, { name: 'shots', type: 'array', of: [{ type: 'gallery' }] }] },
    { name: 'link', type: 'object', fields: [{ name: 'label', type: 'string' }, { name: 'url', type: 'url' }] },
    { name: 'gallery', type: 'object', fields: [{ name: 'caption', type: 'string' }] },
  ] }
  assert.deepEqual(checkSchema(def), [])
  const idx = new SchemaIndex(def)
  assert.equal(idx.get('page')!.fields[1].of![0].type, 'gallery')
  const ctx = { locales: ['en'], defaultLocale: 'en', lookup: () => undefined, isUnique: () => true }
  const r = validateDocument({ _id: 'p', _type: 'page', cta: { label: 'Go', url: 'https://x.dev' }, shots: [{ _type: 'gallery', _key: 'a', caption: 'c' }] }, idx, ctx)
  assert.deepEqual(r.errors, [])
  assert.ok(generateTypes(def, ['en']).includes('cta?: Link\n'))
})
