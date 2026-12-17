// TES-686: the agent guide's "Kinds of document type" (get_schema { format: "guide" }) is generated from the wizard's
// source (src/schema/builder.ts): every kind has an entry with the wizard's title and description, the keys that make
// it, and an example that is buildType's output and passes the server's meta-validation.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { KIND_INFO, KIND_KEYS, TYPE_KINDS, buildType, kindOfType } from '../src/schema/builder.ts'
import { kindsGuide, kindsGuideEntries, minimalDraft } from '../src/schema/kinds-guide.ts'
import { checkSchema } from '../src/schema/meta.ts'
import { typeGuide } from '../src/mcp/tools/core.ts'

test('every kind of the wizard has a guide entry; no entry without a kind', () => {
  const kinds = kindsGuideEntries().flatMap((e) => (e.kind ? [e.kind] : []))
  assert.deepEqual([...kinds].sort(), [...TYPE_KINDS].sort(), 'a kind in TYPE_KINDS needs an entry in src/schema/kinds-guide.ts')
})

test('each entry says what the wizard says, the keys, and buildType\'s output for a minimal draft', () => {
  for (const e of kindsGuideEntries()) {
    if (!e.kind) continue
    const example = buildType(minimalDraft(e.kind))
    assert.ok(e.text.startsWith(`${KIND_INFO[e.kind].title} (${KIND_INFO[e.kind].description.replace(/\.$/, '')})`), e.kind)
    assert.ok(e.text.includes(KIND_KEYS[e.kind]), e.kind)
    assert.ok(e.text.includes(`e.g. ${JSON.stringify(example)}`), e.kind)
    assert.equal(kindOfType(example), e.kind, `${e.kind}: the example is of its kind`)
    assert.deepEqual(checkSchema({ types: [example] }), [], `${e.kind}: the example is a valid type`)
  }
})

test('the options are the keys buildType writes for them, and the block opens the guide', () => {
  const block = kindsGuide().join('\n')
  for (const keys of ['visibility: "private"', '"localized":true', 'i18n: "document"', 'options: {"dates":{"published":"publishedAt","updated":"updatedAt"}}', 'featuredImage: true', 'singleton: true', 'create_form']) assert.ok(block.includes(keys), keys)
  const guide = typeGuide()
  assert.match(guide, /^How to write a type definition[^\n]*\n- Kinds of document type/)
  assert.match(guide, /\n {2}- One per site \(/)
  assert.match(guide, /Notion-style pages: editor: \{mode: "document"/)
  // Compact: the whole manual is read on every schema task.
  // TES-858, TES-859: 7,700 since a field's group lists and private fields joined the field line.
  assert.ok(guide.length < 7700, `the guide has ${guide.length} characters`)
})
