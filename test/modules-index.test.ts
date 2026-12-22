// TES-753: the module and plugin indexes (scripts/modules-index.mjs) on this repository: every module and every
// plugin in plugins/, in the documented shape (docs/reference/module-and-plugin-indexes.md).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { buildIndexes, modulesIndex, docsLink, INDEX_FORMAT, type ModulesIndex, type PluginsIndex } from '../scripts/modules-index.mjs'
import { MODULES, MODULE_INFO, MODULE_CATEGORIES, DEFAULT_ON } from '../src/modules.ts'
import { BUILTIN_PLUGINS } from '../src/plugins/builtin.ts'
import { parseChangelog } from '../src/plugins/changelog.ts'

const root = join(import.meta.dirname, '..')
const read = (p: string) => (existsSync(join(root, p)) ? readFileSync(join(root, p), 'utf8') : null)
const files = buildIndexes(root, { version: '9.9.9', date: '2026-12-16', read })
const modules = JSON.parse(files[0].text) as ModulesIndex
const plugins = JSON.parse(files[1].text) as PluginsIndex

test('the files: docs/releases/modules.json and plugins.json, formatted JSON with the release they describe', () => {
  assert.deepEqual(files.map((f) => f.path), ['docs/releases/modules.json', 'docs/releases/plugins.json'])
  for (const f of files) assert.equal(f.text, JSON.stringify(JSON.parse(f.text), null, 2) + '\n')
  assert.deepEqual([modules.format, modules.kind, modules.version, modules.date], [INDEX_FORMAT, 'modules', '9.9.9', '2026-12-16'])
  assert.deepEqual([plugins.format, plugins.kind, plugins.version, plugins.date], [INDEX_FORMAT, 'plugins', '9.9.9', '2026-12-16'])
})

test('every module, with its listing fields and a docs page that exists', () => {
  assert.deepEqual(modules.modules.map((m) => m.name), MODULES.filter((m) => !MODULE_INFO[m].partOf))
  for (const m of modules.modules) assert.deepEqual((m.parts ?? []).map((p) => [p.name, p.title, p.defaultOn]), MODULES.filter((n) => MODULE_INFO[n].partOf === m.name).map((n) => [n, MODULE_INFO[n].title, DEFAULT_ON.includes(n)]), `${m.name}: its parts`)
  assert.deepEqual(modules.categories.map((c) => c.id), MODULE_CATEGORIES.map((c) => c.id))
  const categories = new Set(modules.categories.map((c) => c.id))
  for (const m of modules.modules) {
    const info = MODULE_INFO[m.name as keyof typeof MODULE_INFO]
    for (const k of ['title', 'summary', 'description', 'whenOff', 'offSummary'] as const) assert.ok(m[k] && m[k] === info[k], `${m.name}.${k}`)
    assert.ok(categories.has(m.category), `${m.name}: category ${m.category}`)
    assert.deepEqual(m.requires, info.requires ?? [])
    for (const r of m.requires) assert.ok((MODULES as readonly string[]).includes(r), `${m.name} requires ${r}`)
    assert.equal(m.defaultOn, DEFAULT_ON.includes(m.name as never), m.name)
    assert.equal(m.instanceOnly, false, m.name)
    assert.equal(m.manage, null, m.name)
    assert.ok(m.docs?.path && existsSync(join(root, m.docs.path)), `${m.name}: docs ${info.docs}`)
    assert.equal(m.docs!.url, `https://separe.dev/docs/${info.docs}`)
    assert.ok(Array.isArray(m.changelog))
  }
})

test('every plugin in plugins/, built-ins marked, with its manifest version and released changelog', () => {
  const folders = readdirSync(join(root, 'plugins')).filter((d) => existsSync(join(root, 'plugins', d, 'manifest.json'))).sort()
  assert.deepEqual(plugins.plugins.map((p) => p.name), folders)
  for (const b of BUILTIN_PLUGINS) assert.equal(plugins.plugins.find((p) => p.name === b.name)?.origin, 'builtin', b.name)
  for (const p of plugins.plugins) {
    const manifest = JSON.parse(read(`plugins/${p.name}/manifest.json`)!)
    assert.equal(p.version, manifest.version, p.name)
    assert.ok(p.title && p.description, p.name)
    assert.equal(p.source, `plugins/${p.name}`)
    assert.ok(p.firstParty, `${p.name}: first-party`)
    assert.match(p.iconUrl ?? '', /^data:image\/svg\+xml;base64,/, `${p.name}: icon`)
    assert.ok(p.guide?.path && existsSync(join(root, p.guide.path)), `${p.name}: about.guide`)
    assert.ok(p.kinds.length, p.name)
    const changelog = read(`plugins/${p.name}/CHANGELOG.md`)
    const released = changelog ? parseChangelog(changelog).entries.filter((e) => e.version !== 'Unreleased') : []
    assert.deepEqual(p.changelog.map((e) => e.version), released.map((e) => e.version), p.name)
    if (released.length) assert.equal(p.changelog[0].version, manifest.version, `${p.name}: the newest entry is the manifest version`)
  }
})

test('the module history is kept from the previous index, and this release comes first', () => {
  const previous = { modules: [{ name: 'forms', changelog: [{ version: '1.0.0', date: '2026-01-01', notes: 'docs/releases/1.0.0.md', entries: [{ kind: 'Added', text: 'Old.' }] }] }, { name: 'gone', changelog: [{ version: '1.0.0' }] }] }
  const next = modulesIndex({ version: '1.1.0', date: '2026-02-01', read, previous, release: { version: '1.1.0', date: '2026-02-01', notes: 'docs/releases/1.1.0.md', modules: { forms: [{ kind: 'Fixed', text: 'New.' }] } } })
  const forms = next.modules.find((m) => m.name === 'forms')!
  assert.deepEqual(forms.changelog.map((e) => [e.version, e.entries[0].text]), [['1.1.0', 'New.'], ['1.0.0', 'Old.']])
  assert.ok(!next.modules.some((m) => m.name === 'gone'), 'only the modules of this release')
  // Writing the same release again replaces its entry instead of adding a second one.
  const again = modulesIndex({ version: '1.1.0', date: '2026-02-01', read, previous: next, release: { version: '1.1.0', date: '2026-02-01', notes: 'docs/releases/1.1.0.md', modules: { forms: [{ kind: 'Fixed', text: 'New.' }] } } })
  assert.equal(again.modules.find((m) => m.name === 'forms')!.changelog.length, 2)
  assert.deepEqual(docsLink(read, 'guides/forms#intake'), { page: 'guides/forms', path: 'docs/guides/forms.md', url: 'https://separe.dev/docs/guides/forms#intake' })
  assert.equal(docsLink(read, 'guides/no-such-page')!.path, null)
})

test('the CLI writes both files to --out', () => {
  const out = mkdtempSync(join(tmpdir(), 'separe-indexes-'))
  try {
    const log = execFileSync(process.execPath, [join(root, 'scripts/modules-index.mjs'), '--out', out], { encoding: 'utf8' })
    assert.match(log, new RegExp(`modules\\.json: ${modules.modules.length} entries`))
    const m = JSON.parse(readFileSync(join(out, 'modules.json'), 'utf8')) as ModulesIndex
    const p = JSON.parse(readFileSync(join(out, 'plugins.json'), 'utf8')) as PluginsIndex
    assert.equal(m.version, JSON.parse(read('package.json')!).version)
    assert.deepEqual([m.modules.length, p.plugins.length], [modules.modules.length, plugins.plugins.length])
  } finally { rmSync(out, { recursive: true, force: true }) }
})
