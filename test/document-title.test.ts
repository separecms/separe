// TES-631: the one document title helper (src/schema/title.ts).
import test from 'node:test'
import assert from 'node:assert/strict'
import { documentTitle, localizedText, titleField } from '../src/schema/title.ts'
import type { TypeDef } from '../src/schema/types.ts'

const type = (extra: Partial<TypeDef>): TypeDef => ({ name: 't', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'heading', type: 'string' }, { name: 'label', type: 'string' }], ...extra } as TypeDef)

test('the title field: the editor title, then preview.select.title, then the first title-like field', () => {
  assert.equal(titleField(type({})), 'title')
  assert.equal(titleField(type({ preview: { select: { title: 'heading' } } })), 'heading')
  assert.equal(titleField(type({ preview: { select: { title: 'separe::locale(label)' } } })), 'label')
  assert.equal(titleField(type({ preview: { select: { title: 'missing' } } })), 'title', 'a field the type lacks is ignored')
  assert.equal(titleField(type({ editor: { mode: 'document', title: 'label' } } as Partial<TypeDef>)), 'label')
  assert.equal(titleField({ fields: [{ name: 'body', type: 'text' }] }), undefined)
})

test('documentTitle: a custom preview title, localized values, no type, truncation', () => {
  const doc = { _id: 'a', _type: 't', title: 'Plain', heading: { en: 'Hello', sk: 'Ahoj' } }
  assert.equal(documentTitle(type({}), doc, 'en'), 'Plain')
  assert.equal(documentTitle(type({ preview: { select: { title: 'heading' } } }), doc, 'sk'), 'Ahoj')
  assert.equal(documentTitle(type({ preview: { select: { title: 'heading' } } }), doc, 'de'), 'Hello', 'another locale: the first text')
  assert.equal(documentTitle(undefined, { name: '  Named  ' }, 'en'), 'Named', 'without a type: the first title-like field with text')
  assert.equal(documentTitle(undefined, { title: '', name: 'Second' }, 'en'), 'Second')
  assert.equal(documentTitle(type({}), { title: 'x'.repeat(300) }, 'en', { max: 200 }).length, 200)
  assert.equal(documentTitle(type({}), undefined, 'en'), '')
  assert.equal(localizedText({ en: '', sk: 'Ahoj' }, 'en'), 'Ahoj')
  assert.equal(localizedText(42, 'en'), '')
})
