// 0.55 review: malformed literals are parse errors with a position, not silent values (an exponent without digits
// became NaN and showed as null; a broken \u escape became a NUL character).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runQuery, viewFromDocs, QueryError } from '../src/query/index.ts'

const v = viewFromDocs([{ _id: 'a', _type: 'post', n: 100 }])

test('numbers: exponents need digits and the value must be finite', () => {
  assert.deepEqual(runQuery('[1e2, 1.5e-1, 2E+3, 10, 0.25]', v), [100, 0.15, 2000, 10, 0.25])
  for (const q of ['1e', '1e+', '*[n == 1e]', '1e999']) {
    assert.throws(() => runQuery(q, v), (e: unknown) => e instanceof QueryError && /Invalid number/.test(e.message) && e.pos >= 0, q)
  }
  // A number before an attribute or a slice is unchanged.
  assert.deepEqual(runQuery('*[n == 100][0...1].n', v), [100])
})

test('strings: \\u takes four hex digits', () => {
  assert.equal(runQuery('"caf\\u00e9 \\u0041\\n"', v), 'café A\n')
  for (const q of ['"\\uZZZZ"', '"\\u12"', '"abc\\u"']) {
    assert.throws(() => runQuery(q, v), (e: unknown) => e instanceof QueryError && /Invalid \\u escape|Unterminated/.test(e.message), q)
  }
})
