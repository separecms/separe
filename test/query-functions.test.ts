// TES-021: every GROQ-lite function the evaluator knows is listed in the Studio's query playground picker
// (admin/src/lib/groq-functions.ts) and documented in docs/reference/groq-lite.md.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8')

function evaluatorFunctions(): string[] {
  const src = read('src/query/evaluate.ts')
  const body = src.slice(src.indexOf('function call('))
  const names = new Set<string>()
  for (const m of body.matchAll(/case '([A-Za-z_:]+)'/g)) names.add(m[1])
  for (const m of body.matchAll(/name === '([A-Za-z_:]+)'/g)) names.add(m[1])
  names.add('order'); names.add('score') // pipe functions (parser)
  return [...names].sort()
}

test('the evaluator knows the TES-021 functions', () => {
  const fns = evaluatorFunctions()
  for (const f of ['boost', 'identity', 'geo', 'geo::latLng', 'geo::distance', 'geo::contains', 'geo::intersects', 'before', 'after', 'delta::operation', 'delta::changedAny', 'delta::changedOnly', 'score'])
    assert.ok(fns.includes(f), f)
})

test('the query playground lists every function the evaluator knows', () => {
  const list = read('admin/src/lib/groq-functions.ts')
  const listed = new Set([...list.matchAll(/snippet: '(?:\|\s*)?([A-Za-z_:]+)\(/g)].map((m) => m[1]))
  const missing = evaluatorFunctions().filter((f) => !listed.has(f))
  assert.deepEqual(missing, [], 'add these to admin/src/lib/groq-functions.ts')
})

test('the GROQ-lite reference documents every function', () => {
  const doc = read('docs/reference/groq-lite.md')
  const missing = evaluatorFunctions().filter((f) => !doc.includes(`${f}(`))
  assert.deepEqual(missing, [], 'document these in docs/reference/groq-lite.md')
})
