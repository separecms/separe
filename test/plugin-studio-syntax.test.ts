// Every first-party plugin's Studio code parses. The Studio loads it in the browser at runtime, so a syntax error
// would otherwise only show up as "Tool not available" in the Studio (it slipped through once, in the SEO plugin).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..', 'plugins')
const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n)
  return statSync(p).isDirectory() ? files(p) : /\.(m?js)$/.test(n) ? [p] : []
})

test('every plugin in plugins/ parses (Studio and server code)', () => {
  const plugins = readdirSync(root).filter((n) => statSync(join(root, n)).isDirectory())
  assert.ok(plugins.length >= 4)
  for (const p of plugins) {
    for (const f of files(join(root, p)).filter((f) => !f.includes('node_modules'))) {
      try { execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' }) } catch (e) {
        assert.fail(`${f.slice(root.length + 1)} does not parse:\n${String((e as { stderr?: Buffer }).stderr ?? e)}`)
      }
    }
  }
})
