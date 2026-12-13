// TES-472, TES-820: the Studio's copies of `humanize` became one sentence-case helper (admin/src/lib/labels.ts). The
// fixture is a snapshot of the old copies' labels for every name in the demo schema, the built-in types and a few edge
// cases (system fields, acronyms, digits). The words stay those of the Schema screen's copy (it split after digits too); only their case changed: field labels
// without a title read in sentence case ("Published at", not "Published At"), and acronyms keep their capitals.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { sentenceCase } from '../admin/src/lib/labels.ts'

const snap = JSON.parse(readFileSync(new URL('./fixtures/humanize-labels.json', import.meta.url), 'utf8')) as { names: string[] } & Record<'schema' | 'insertItems' | 'builder' | 'schemaModel' | 'presentation', Record<string, string>>

test('sentenceCase: the words of the old labels, in sentence case', () => {
  assert.ok(snap.names.length > 200, 'the snapshot covers the demo schema')
  for (const n of snap.names) {
    const label = sentenceCase(n)
    assert.equal(label.toLowerCase(), snap.schemaModel[n].toLowerCase(), `schema/model.ts: ${n}`)
    const words = label.split(' ')
    for (const w of words.slice(1)) assert.ok(w === w.toLowerCase() || /^[A-Z0-9]{2,}$/.test(w), `${n}: "${label}" keeps only acronyms in capitals`)
  }
})

test('sentenceCase: examples', () => {
  assert.equal(sentenceCase('publishedAt'), 'Published at')
  assert.equal(sentenceCase('_createdAt'), 'Created at')
  assert.equal(sentenceCase('og_image'), 'Og image')
  assert.equal(sentenceCase('h1Title'), 'H1 title')
  assert.equal(sentenceCase('seoURL'), 'Seo URL')
  assert.equal(sentenceCase('inlineImage'), 'Inline image')
  assert.equal(sentenceCase('ai-usage'), 'Ai usage')
  assert.equal(sentenceCase('sanity.imageAsset'), 'Sanity image asset')
  assert.equal(sentenceCase(''), '')
})
