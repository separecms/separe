// TES-638: the one cursor codec (src/lib/cursor.ts) of the integrity report, backlinks and view rows.
import test from 'node:test'
import assert from 'node:assert/strict'
import { afterCursor, offsetCursor, readAfterCursor, readOffsetCursor } from '../src/lib/cursor.ts'
import { SepareError } from '../src/lib/errors.ts'

test('offset and after cursors round-trip; none reads as the first page', () => {
  assert.equal(readOffsetCursor(offsetCursor(150)), 150)
  assert.equal(readAfterCursor(afterCursor('post-1\u0000drafts')), 'post-1\u0000drafts')
  for (const none of [undefined, null, '']) { assert.equal(readOffsetCursor(none), 0); assert.equal(readAfterCursor(none), null) }
})

test('a cursor of the other kind, garbage or a non-string is 400 bad_request with a hint', () => {
  for (const [read, bad] of [[readOffsetCursor, afterCursor('x')], [readAfterCursor, offsetCursor(3)], [readOffsetCursor, 'nope'], [readAfterCursor, 42]] as const) {
    assert.throws(() => (read as (c: unknown) => unknown)(bad), (e: unknown) => e instanceof SepareError && e.status === 400 && e.code === 'bad_request' && /previous answer/.test(e.hint ?? ''))
  }
})
