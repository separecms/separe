// The screens people work in all day load without the chart library (recharts and its d3 parts, about 450 kB): what draws a
// chart is behind a lazy() import. One static import in a shared component is enough to bring it back into every
// editor and list, so this follows the static imports of those screens through the Studio's source.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

const SRC = resolve(import.meta.dirname, '..', 'admin', 'src')
const SCREENS = ['App.tsx', 'screens/desk/Desk.tsx', 'screens/editor/Editor.tsx', 'screens/pages/Database.tsx', 'screens/notes/NotesPage.tsx', 'screens/notes/NotePage.tsx', 'screens/inbox/InboxPage.tsx']
/** `import … from`, `export … from` and `import '…'`, without type-only ones and without import(). */
const STATIC = /^\s*(?:import|export)\s+(?!type\b)(?:[^'";]*?\sfrom\s*)?['"]([^'"]+)['"]/gm

function fileOf(from: string, spec: string): string | null {
  const base = spec.startsWith('@/') ? join(SRC, spec.slice(2)) : spec.startsWith('.') ? resolve(dirname(from), spec) : null
  if (!base) return null
  return ['', '.ts', '.tsx', '/index.ts', '/index.tsx'].map((x) => base + x).find((f) => existsSync(f) && statSync(f).isFile()) ?? null
}
/** The way from a file to the first static import of recharts, or null. */
function wayToCharts(entry: string): string[] | null {
  const from = new Map<string, string | null>([[entry, null]])
  for (const file of from.keys()) {
    if (!/\.tsx?$/.test(file)) continue
    for (const [, spec] of readFileSync(file, 'utf8').matchAll(STATIC)) {
      if (/^recharts(\/|$)/.test(spec)) {
        const way = [spec]
        for (let f: string | null | undefined = file; f; f = from.get(f)) way.unshift(relative(SRC, f))
        return way
      }
      const next = fileOf(file, spec)
      if (next && !from.has(next)) from.set(next, file)
    }
  }
  assert.ok(from.size > 20, `${relative(SRC, entry)}: only ${from.size} files followed`)
  return null
}

test('the content list, the editor, notes and the Inbox load no charts', () => {
  for (const s of SCREENS) assert.equal(wayToCharts(join(SRC, s))?.join(' → ') ?? null, null, `${s} loads the chart library: put the import that draws the chart behind lazy()`)
})

test('the check finds a chart where there is one', () => {
  assert.match(wayToCharts(join(SRC, 'components/media/AssetTraffic.tsx'))?.at(-1) ?? '', /^recharts/)
})
