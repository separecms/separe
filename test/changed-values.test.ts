// A settings form sends only what a person changed (admin/src/lib/changed-values.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { changedValues } from '../admin/src/lib/changed-values.ts'

test('changedValues: only what differs, objects key by key, lists whole', () => {
  const before = { a: 1, group: { on: true, max: 10 }, list: [1, 2], limit: 5 }
  assert.deepEqual(changedValues(structuredClone(before), before), {})
  assert.deepEqual(changedValues({ a: 1, group: { on: true, max: 20 }, list: [1, 2], limit: 5 }, before), { group: { max: 20 } })
  assert.deepEqual(changedValues({ a: 1, group: { on: true, max: 10 }, list: [2], limit: null }, before), { list: [2], limit: null })
  assert.deepEqual(changedValues({ a: undefined, limit: 5 }, { a: undefined, limit: 5 }), {})
})
