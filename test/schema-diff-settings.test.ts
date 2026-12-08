// 0.17 (WS-E): field settings that no specific change kind covers (options, initialValue, hidden, group …) still count
// as a change, so `separe schema deploy` applies them instead of answering "No changes".
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { diffSchemas } from '../src/schema/diff.ts'
import type { SchemaDefinition } from '../src/schema/types.ts'

const base = (field: Record<string, unknown>): SchemaDefinition => ({
  types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'publishedAt', type: 'datetime', ...field } as never] }],
} as SchemaDefinition)

test('field settings changes are reported as field_settings_changed (not breaking)', () => {
  for (const [from, to] of [
    [{}, { initialValue: '2026-01-01T00:00:00Z' }],
    [{ initialValue: 'a' }, {}],
    [{}, { options: { timeStep: 15 } }],
    [{}, { hidden: true }],
    [{}, { readOnly: true }],
  ] as [Record<string, unknown>, Record<string, unknown>][]) {
    const changes = diffSchemas(base(from), base(to))
    assert.deepEqual(changes, [{ kind: 'field_settings_changed', path: 'post.publishedAt', breaking: false }], JSON.stringify([from, to]))
  }
})

test('no catch-all when the field is unchanged or a specific kind already covers it', () => {
  assert.deepEqual(diffSchemas(base({ initialValue: 'a', hidden: true }), base({ hidden: true, initialValue: 'a' })), [])
  const req = diffSchemas(base({}), base({ validation: { required: true } }))
  assert.deepEqual(req.map((c) => c.kind), ['field_required_added'])
  const meta = diffSchemas(base({}), base({ description: 'When it went live' }))
  assert.deepEqual(meta.map((c) => c.kind), ['metadata_changed'])
})

test('nested fields are compared one by one, not as the parent', () => {
  const obj = (sub: Record<string, unknown>): SchemaDefinition => ({ types: [{ name: 'page', type: 'document', fields: [{ name: 'cta', type: 'object', fields: [{ name: 'label', type: 'string', ...sub }] }] }] } as SchemaDefinition)
  assert.deepEqual(diffSchemas(obj({}), obj({ initialValue: 'Read more' })), [{ kind: 'field_settings_changed', path: 'page.cta.label', breaking: false }])
})

test('defineField refuses functions the server could not store (Sanity rule builder, computed initial values)', async () => {
  const { defineField } = await import('../sdk/schema.js')
  assert.throws(() => defineField({ name: 'title', type: 'string', validation: (r: any) => r.required() } as never), /rule object .* not a function/)
  assert.throws(() => defineField({ name: 'at', type: 'datetime', initialValue: () => new Date().toISOString() } as never), /plain value/)
  assert.equal(defineField({ name: 'title', type: 'string', validation: { required: true } }).name, 'title')
})
