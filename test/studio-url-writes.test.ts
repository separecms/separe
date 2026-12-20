// TES-907: one URL write per event is not a rule a screen has to remember. React Router's setSearchParams hands its
// updater the parameters of the last render, so two writes in one event (Clear all, then the period) undo each other.
// The Studio's own useSearchParams (admin/src/lib/search-params.ts) hands it the URL as it is now; every screen and
// helper of the Studio, and the plugin SDK, uses that one.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const ROOT = join(import.meta.dirname, '..')
const SRC = join(ROOT, 'admin/src')

function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) files(p, out)
    else if (/\.tsx?$/.test(name)) out.push(p)
  }
  return out
}

test('the Studio reads and writes query parameters through lib/search-params.ts, not React Router\'s hook', () => {
  const offenders: string[] = []
  let users = 0
  for (const f of files(SRC)) {
    const rel = relative(SRC, f)
    if (rel === 'lib/search-params.ts') continue
    const src = readFileSync(f, 'utf8')
    for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*'react-router(?:-dom)?'/g)) {
      if (/\buseSearchParams\b/.test(m[1])) offenders.push(rel)
    }
    if (/from '@\/lib\/search-params'/.test(src)) users++
  }
  assert.deepEqual(offenders, [], 'import { useSearchParams } from \'@/lib/search-params\' instead (its updater gets the URL now, so two writes in one event both count)')
  assert.ok(users > 30, `the Studio's screens use the hook (${users} files)`)
})

test('the hook hands an updater the address bar, not the render\'s parameters', () => {
  const src = readFileSync(join(SRC, 'lib/search-params.ts'), 'utf8')
  assert.match(src, /window\.location\.search/)
  assert.match(src, /typeof next === 'function' \? \(\) => next\(currentSearchParams\(\)\)/)
})
