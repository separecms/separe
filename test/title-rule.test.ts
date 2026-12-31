// TES-1004: one rule for "which field is the title". The Studio (admin/src/lib/title-field.ts), the route engine
// (src/i18n/permalinks.ts), the editor's layouts (src/editor/layout.ts, admin/src/fields/properties/model.ts) and the
// feeds (src/feeds/config.ts) give the field the server names a document by (src/schema/title.ts).
import test from 'node:test'
import assert from 'node:assert/strict'
import { TITLE_FIELDS, documentTitle, titleField } from '../src/schema/title.ts'
import { SchemaIndex } from '../src/schema/builtins.ts'
import { typeRouteInfo } from '../src/i18n/permalinks.ts'
import { editorLayout } from '../src/editor/layout.ts'
import { feedDocTitle, resolveFields } from '../src/feeds/config.ts'
import type { FieldDef, TypeDef } from '../src/schema/types.ts'
import * as studio from '../admin/src/lib/title-field.ts'
import { pageLayout } from '../admin/src/fields/properties/model.ts'

const f = (name: string, extra: Partial<FieldDef> = {}): FieldDef => ({ name, type: 'string', ...extra })
const t = (fields: FieldDef[], extra: Record<string, unknown> = {}): TypeDef => ({ name: 't', type: 'document', fields, ...extra } as TypeDef)
const preview = (title: string) => ({ preview: { select: { title } } })
const body = f('body', { type: 'array', of: [{ type: 'block' }] } as Partial<FieldDef>)

/** Type → the field that names its documents. */
const CASES: [string, TypeDef, string | undefined][] = [
  ...TITLE_FIELDS.map((n): [string, TypeDef, string] => [`only ${n}`, t([f('code'), f(n), body]), n]),
  ['headline before siteName', t([f('siteName'), f('headline')]), 'headline'],
  ['a preview field', t([f('title'), f('question')], preview('question')), 'question'],
  ['a localized preview field', t([f('title'), f('question', { localized: true })], preview('separe::locale(question, $lang)')), 'question'],
  ['a preview field the type lacks', t([f('headline'), body], preview('missing')), 'headline'],
  ['a localized preview field the type lacks', t([f('label')], preview('separe::locale(missing)')), 'label'],
  ['the editor\'s title before the preview', t([f('title'), f('question')], { editor: { mode: 'document', title: 'question' }, ...preview('title') }), 'question'],
  ['an editor title the type lacks', t([f('headline')], { editor: { mode: 'form', title: 'missing' } }), 'headline'],
  ['the editor\'s default title', t([f('title'), f('name')], { editor: { mode: 'article' }, ...preview('name') }), 'title'],
  ['an expression', t([f('headline'), f('name')], preview('coalesce(headline, name)')), 'name'],
  ['no title', t([body, f('count', { type: 'number' })]), undefined],
]

test('the Studio and the server have one list of title-like fields', () => {
  assert.deepEqual([...studio.TITLE_FIELDS], [...TITLE_FIELDS])
})

test('the server, the Studio, the routes and the feeds agree on the title field of every type', () => {
  for (const [label, type, want] of CASES) {
    assert.equal(titleField(type), want, label)
    assert.equal(studio.titleFieldOf(type)?.name, want, `${label}: Studio`)
    assert.equal(typeRouteInfo(type).titleField, want, `${label}: routes`)
    assert.equal(resolveFields(type, new SchemaIndex({ types: [type] })).title, want, `${label}: feeds`)
  }
})

test('the layouts show that field as the heading', () => {
  for (const [label, type, want] of CASES) {
    if (label === 'an editor title the type lacks') continue // its own case below
    const layout = editorLayout(t(type.fields, { ...type, editor: { ...(type.editor as object), mode: 'article' } }))
    const page = pageLayout(type as never)
    // With the `editor` option a string field called title wins over the preview.
    const heading = !type.editor && type.fields.some((x) => x.name === 'title') ? 'title' : want
    assert.equal(layout.title?.name, heading, `${label}: article`)
    assert.equal(page.title?.name, want, `${label}: page`)
  }
  // The heading is typed into, so a hidden field or one that is not a string is passed over (on purpose).
  const typed = [f('title', { hidden: true }), f('name', { type: 'text' }), f('headline')]
  assert.equal(editorLayout(t(typed, { editor: { mode: 'article' } })).title?.name, 'headline')
  assert.equal(pageLayout(t(typed, { editor: { mode: 'document' } }) as never).title?.name, 'headline')
})

test('a list reads the title field; a preview expression stays as written', () => {
  const expr = (label: string) => studio.titleExprOf(CASES.find((c) => c[0] === label)![1])
  assert.equal(expr('only headline'), 'separe::locale(headline, $lang)')
  assert.equal(expr('a preview field'), 'question')
  assert.equal(expr('a localized preview field'), 'separe::locale(question, $lang)')
  assert.equal(expr('a preview field the type lacks'), 'separe::locale(headline, $lang)', 'not an empty title')
  assert.equal(expr('the editor\'s title before the preview'), 'separe::locale(question, $lang)')
  assert.equal(expr('an expression'), 'coalesce(headline, name)')
  assert.equal(studio.titleExprOf(t([f('title')], preview('_id'))), '_id')
  assert.equal(studio.titleExprOf(t([body, f('sku')])), 'separe::locale(sku, $lang)', 'no title-like field: the first text')
  assert.equal(studio.titleExprOf(t([body])), '_id')
  assert.equal(studio.titleExprOf(undefined), '_id')
})

test('a document is created with a typed title only when its title is a string field', () => {
  assert.equal(studio.textTitleFieldOf(t([f('headline')]))?.name, 'headline')
  assert.equal(studio.textTitleFieldOf(t([f('title', { type: 'text' })])), null)
  assert.equal(studio.textTitleFieldOf(t([body])), null)
})

test('feeds name terms and authors by their title field, in the feed\'s language, else the default one', () => {
  const schema = new SchemaIndex({ types: [t([f('label', { localized: true })], { name: 'topic' }), t([f('headline'), f('name')], { name: 'person', ...preview('headline') })] })
  assert.equal(feedDocTitle(schema, { _type: 'topic', label: { de: 'Neu', en: 'New', sk: ' Nové ' } }, 'sk', 'en'), 'Nové')
  assert.equal(feedDocTitle(schema, { _type: 'topic', label: { de: 'Neu', en: 'New', sk: '' } }, 'sk', 'en'), 'New')
  assert.equal(feedDocTitle(schema, { _type: 'person', headline: 'Ada Lovelace', name: 'ada' }, 'en', 'en'), 'Ada Lovelace')
  assert.equal(feedDocTitle(schema, undefined, 'en', 'en'), '')
  assert.equal(documentTitle(undefined, { headline: 'No type' }, ['sk', 'en']), 'No type')
})
