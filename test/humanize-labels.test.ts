// TES-472: the Studio's five copies of `humanize` became two functions (admin/src/lib/labels.ts). The fixture is a
// snapshot of the old copies' labels for every name in the demo schema, the built-in types and a few edge cases
// (system fields, acronyms, digits). Labels stay what they were, with one exception: `_`-prefixed names (system
// fields), where the copies in lib/schema.ts, pt/insert-items.ts and lib/presentation.ts made " created At" (a leading
// space and a lowercase first word). They now read like the query builder's and the Schema screen's: "Created At".
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { humanize, sentenceCase } from '../admin/src/lib/labels.ts'

const system = (n: string) => n.startsWith('_')

const snap = JSON.parse(readFileSync(new URL('./fixtures/humanize-labels.json', import.meta.url), 'utf8')) as { names: string[] } & Record<'schema' | 'insertItems' | 'builder' | 'schemaModel' | 'presentation', Record<string, string>>

test('humanize: the labels of lib/schema.ts, the Portable Text insert menu and the query builder are unchanged', () => {
  assert.ok(snap.names.length > 200, 'the snapshot covers the demo schema')
  for (const n of snap.names) {
    assert.equal(humanize(n), snap.builder[n], `query/builder.ts: ${n}`)
    if (system(n)) continue
    assert.equal(humanize(n), snap.schema[n], `lib/schema.ts: ${n}`)
    assert.equal(humanize(n), snap.insertItems[n], `pt/insert-items.ts: ${n}`)
  }
})

test('sentenceCase: the labels of the Schema screen and the Presentation panel are unchanged', () => {
  for (const n of snap.names) {
    assert.equal(sentenceCase(n), snap.schemaModel[n], `schema/model.ts: ${n}`)
    if (!system(n)) assert.equal(sentenceCase(n), snap.presentation[n], `lib/presentation.ts: ${n}`)
  }
  assert.equal(sentenceCase('publishedAt'), 'Published at')
  assert.equal(humanize('publishedAt'), 'Published At')
  assert.equal(humanize('_createdAt'), 'Created At')
  assert.equal(snap.schema._createdAt, ' created At', 'the old copy, for the record')
})
