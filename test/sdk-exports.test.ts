// TES-517 (B16): every runtime export of the `separe` package has one home. A helper importable from two entry points
// (say `separe` and `separe/next`) makes docs and agents guess; framework entries re-export nothing from the core ones.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')
const manifest = JSON.parse(readFileSync(join(ROOT, 'packages/separe/package.json'), 'utf8')) as { exports: Record<string, string | { default?: string; 'react-server'?: string }> }

/** The JSX transform imports these names from both runtime entries: one file, two addresses, by contract. */
const JSX_RUNTIMES = new Set(['./og/jsx-runtime', './og/jsx-dev-runtime'])
/** `Fragment` is `separe/og`'s own symbol; the JSX runtime must export it under that name too. */
const SHARED_BY_CONTRACT = new Set(['Fragment'])

/** Names a JS module exports at runtime (declarations, export lists, `export *`), read statically. */
function exportedNames(file: string, seen = new Set<string>()): Set<string> {
  const out = new Set<string>()
  if (seen.has(file)) return out
  seen.add(file)
  const src = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  for (const m of src.matchAll(/^export\s+(?:async\s+)?(?:function\*?|const|let|class)\s+([A-Za-z_$][\w$]*)/gm)) out.add(m[1])
  for (const m of src.matchAll(/^export\s*\{([^}]*)\}/gm)) {
    for (const part of m[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop()!.trim()
      if (name) out.add(name)
    }
  }
  for (const m of src.matchAll(/^export\s*\*\s*from\s*['"]([^'"]+)['"]/gm)) for (const n of exportedNames(resolve(dirname(file), m[1]), seen)) out.add(n)
  out.delete('default')
  return out
}

test('exportedNames reads declarations, lists, renames and export *', () => {
  const names = exportedNames(join(ROOT, 'sdk/index.js'))
  for (const n of ['createClient', 'SepareClientError', 'Patch', 'stegaClean', 'createTranslator']) assert.ok(names.has(n), n)
})

test('no runtime export of the separe package has two homes', () => {
  const homes = new Map<string, string[]>()
  let entries = 0
  for (const [entry, target] of Object.entries(manifest.exports)) {
    const file = typeof target === 'string' ? target : target['react-server'] ?? target.default // TES-496: the real module, not the stub
    if (!file?.endsWith('.js') || JSX_RUNTIMES.has(entry)) continue
    entries++
    for (const n of exportedNames(join(ROOT, file))) homes.set(n, [...(homes.get(n) ?? []), entry.replace(/^\./, 'separe')])
  }
  assert.ok(entries > 25 && homes.size > 250, 'the entry points were read')
  const twice = [...homes].filter(([n, at]) => at.length > 1 && !SHARED_BY_CONTRACT.has(n)).map(([n, at]) => `${n}: ${at.join(', ')}`)
  assert.deepEqual(twice, [], 'Export each helper from one entry point; import it there in the others')
})
