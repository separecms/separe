// scripts/mcp-smoke.mjs (the end-to-end MCP walk, run by hand) stays true to the product without running it: every tool
// it calls is in the tool catalog, the tools it expects on the default URL are core tools of the seeded demo, its
// ?toolsets= names are toolsets and list the tools it expects there, and the demo documents it reads exist in the seed.
// The walk itself needs its own server (about 20 seconds); this check reads the script's text.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { resolveAccess } from '../src/auth/permissions.ts'
import { catalogFor, coreToolsFor, inToolsets, parseToolsets } from '../src/mcp/server.ts'
import { unknownToolsets } from '../src/mcp/toolsets.ts'
import { seededDemo } from './demo-seed.ts' // one seed per test run, a copy per file

const SCRIPT = readFileSync(resolve(import.meta.dirname, '..', 'scripts', 'mcp-smoke.mjs'), 'utf8')
const dir = mkdtempSync(join(tmpdir(), 'separe-mcp-smoke-tools-'))
const { app, seeded } = await seededDemo({ dataDir: dir })
test.after(() => rmSync(dir, { recursive: true, force: true }))

const pid = seeded.project.id
const admin = app.admin.listUsers().find((u) => u.isInstanceAdmin)!
const catalog = new Map(catalogFor(app, app.project(pid), resolveAccess({ kind: 'user', user: admin }, pid, () => undefined)).map((t) => [t.name, t]))

/** A `const NAME = [...]` or `const NAME = '...'` of the script. */
function scriptConst(name: string): unknown {
  const m = new RegExp(`^const ${name} = (.+)$`, 'm').exec(SCRIPT)
  assert.ok(m, `scripts/mcp-smoke.mjs: const ${name} not found`)
  return JSON.parse(m[1].replace(/'/g, '"'))
}
const all = (re: RegExp) => [...new Set([...SCRIPT.matchAll(re)].map((m) => m[1]))]

test('mcp-smoke: every tool the script calls or looks up is in the tool catalog', () => {
  const called = all(/\.call\('([a-z][a-z0-9_]*)'/g)
  const looked = all(/\.name === '([a-z][a-z0-9_]*)'/g)
  assert.ok(called.length >= 10, `only ${called.length} tool calls found: did the script change how it calls tools?`)
  const missing = [...called, ...looked].filter((n) => !catalog.has(n))
  assert.deepEqual(missing, [], `scripts/mcp-smoke.mjs uses tools that do not exist: ${missing.join(', ')} (src/mcp/tools/, docs/reference/mcp-tools/)`)
})

test('mcp-smoke: the default URL lists CORE_LISTED; MORE_TOOLSETS are toolsets that list TOOLSETS_LISTED', () => {
  const core = coreToolsFor(app, pid)
  const coreListed = scriptConst('CORE_LISTED') as string[]
  assert.deepEqual(coreListed.filter((n) => !core.has(n) || !catalog.has(n)), [], 'CORE_LISTED names tools outside the core set of the seeded demo')
  const sets = parseToolsets(scriptConst('MORE_TOOLSETS') as string)
  assert.deepEqual(unknownToolsets(app, sets), [], 'MORE_TOOLSETS names a toolset that does not exist (400 unknown_toolset)')
  const listed = scriptConst('TOOLSETS_LISTED') as string[]
  assert.deepEqual(listed.filter((n) => { const t = catalog.get(n); return !t || !inToolsets(sets, t, core) }), [], 'TOOLSETS_LISTED names tools those toolsets do not list')
  // The script's check of an unknown toolset uses a name that really is unknown.
  const bad = /\/mcp\?toolsets=([a-z,]+)`/.exec(SCRIPT)?.[1]
  assert.ok(bad && unknownToolsets(app, parseToolsets(bad)).length === 1, `the unknown-toolset check should name exactly one unknown toolset: ${bad}`)
})

test('mcp-smoke: the demo documents the script reads are in the seed', () => {
  const ds = app.store.load(app.dataset(app.project(pid), 'production'))
  const ids = [...all(/'(handbook-[a-z0-9-]+)'/g), ...all(/author: '([a-z0-9-]+)'/g)]
  assert.ok(ids.length >= 5, ids.join(', '))
  assert.deepEqual(ids.filter((id) => !ds.get(id)), [], 'scripts/mcp-smoke.mjs names demo documents that the seed does not have (src/cli/seed/)')
})
