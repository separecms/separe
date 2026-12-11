// TES-786: the Studio's one shortcut registry (admin/src/lib/shortcuts.ts). The Keyboard shortcuts section of the
// Studio guide lists every registered shortcut and nothing else; the registry's combos parse and match the way the
// hotkeys expect; every shortcut the Studio handles itself is registered (and used); the action registry (TES-785,
// admin/src/lib/actions.ts) names real shortcuts and real MCP tools.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { SHORTCUTS, SHORTCUT_AREAS, docsCombo, docsKeys, isSingleKey, isTypingTarget, matchesCombo, parseCombo, comboCaps, shortcutIds, shortcutsIn } from '../admin/src/lib/shortcuts.ts'

const ROOT = resolve(import.meta.dirname, '..')
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8')

/** The rows of every table in the guide's `## Keyboard shortcuts` section, as `keys | where | action` (links and code marks dropped from the action). */
function docsRows(): string[] {
  const md = read('docs/guides/studio.md')
  const start = md.indexOf('\n## Keyboard shortcuts\n')
  assert.ok(start >= 0, 'docs/guides/studio.md has a "## Keyboard shortcuts" section')
  const end = md.indexOf('\n## ', start + 5)
  const section = md.slice(start, end < 0 ? undefined : end)
  return section.split('\n').filter((l) => l.startsWith('| ') && !l.startsWith('| Shortcut |') && !l.startsWith('|---'))
    .map((l) => {
      const cells = l.slice(2, -2).split(' | ')
      assert.equal(cells.length, 3, `a shortcuts row has three cells: ${l}`)
      const plain = (s: string) => s.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/`/g, '').trim()
      return `${cells[0].trim()} | ${cells[1].trim()} | ${plain(cells[2])}`
    })
}
const registryRows = () => shortcutIds.map((id) => { const s = SHORTCUTS[id]; return `${docsKeys(s)} | ${s.where} | ${s.label.replace(/`/g, '')}` })

test('the Studio guide lists every registered shortcut, with its keys, place and action', () => {
  const docs = new Set(docsRows())
  const missing = registryRows().filter((r) => !docs.has(r))
  assert.deepEqual(missing, [], 'add these rows to docs/guides/studio.md § Keyboard shortcuts (or fix the registry)')
})

test('the Studio guide lists no shortcut that the registry does not have', () => {
  const reg = new Set(registryRows())
  const extra = docsRows().filter((r) => !reg.has(r))
  assert.deepEqual(extra, [], 'register these in admin/src/lib/shortcuts.ts, or remove them from the guide')
})

test('every shortcut belongs to a listed area, and every area has shortcuts', () => {
  for (const id of shortcutIds) assert.ok(SHORTCUT_AREAS.includes(SHORTCUTS[id].area), id)
  for (const a of SHORTCUT_AREAS) assert.ok(shortcutsIn(a).length > 0, a)
  assert.equal(SHORTCUT_AREAS.reduce((n, a) => n + shortcutsIn(a).length, 0), shortcutIds.length)
})

test('combos parse: modifiers, sequences and named keys', () => {
  assert.deepEqual(parseCombo('mod+k'), { key: 'k', mod: true, ctrl: false, alt: false, shift: false, sequence: null })
  assert.deepEqual(parseCombo('mod+alt+i'), { key: 'i', mod: true, ctrl: false, alt: true, shift: false, sequence: null })
  assert.deepEqual(parseCombo('g c'), { key: 'c', mod: false, ctrl: false, alt: false, shift: false, sequence: 'g' })
  assert.equal(parseCombo('mod+\\').key, '\\')
  assert.equal(isSingleKey(parseCombo('j')), true)
  assert.equal(isSingleKey(parseCombo('g c')), true)
  assert.equal(isSingleKey(parseCombo('?')), true)
  assert.equal(isSingleKey(parseCombo('mod+k')), false)
  assert.equal(isSingleKey(parseCombo('escape')), false, 'Escape works in a field too')
})

const ev = (x: Partial<{ key: string; code: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; altGraph: boolean }>) => ({
  key: 'x', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...x, getModifierState: (k: string) => k === 'AltGraph' && !!x.altGraph,
})

test('⌘K and Ctrl+K match the palette; Shift, Alt or no modifier do not', () => {
  const c = parseCombo(SHORTCUTS.palette.keys[0])
  assert.equal(matchesCombo(ev({ key: 'k', metaKey: true }), c), true)
  assert.equal(matchesCombo(ev({ key: 'K', ctrlKey: true }), c), true, 'Caps Lock')
  assert.equal(matchesCombo(ev({ key: 'k' }), c), false)
  assert.equal(matchesCombo(ev({ key: 'k', metaKey: true, shiftKey: true }), c), false)
  assert.equal(matchesCombo(ev({ key: 'k', metaKey: true, altKey: true }), c), false)
})

test('⌘\\ and Ctrl+\\ toggle the page sidebar, by key or by the physical key; with Shift or Alt they do not', () => {
  const c = parseCombo(SHORTCUTS['pages.sidebar'].keys[0])
  assert.equal(matchesCombo(ev({ key: '\\', metaKey: true }), c), true)
  assert.equal(matchesCombo(ev({ key: '\\', ctrlKey: true }), c), true)
  assert.equal(matchesCombo(ev({ key: '#', code: 'Backslash', ctrlKey: true }), c), true, 'a layout where the key types another character')
  assert.equal(matchesCombo(ev({ key: '\\' }), c), false)
  assert.equal(matchesCombo(ev({ key: '\\', metaKey: true, shiftKey: true }), c), false)
  assert.equal(matchesCombo(ev({ key: '\\', ctrlKey: true, altKey: true }), c), false)
  assert.equal(matchesCombo(ev({ key: 'b', metaKey: true }), c), false)
})

test('⌘⌥I matches by the key code (⌥I types another character); AltGr never matches', () => {
  const c = parseCombo(SHORTCUTS['editor.inspect'].keys[0])
  assert.equal(matchesCombo(ev({ key: 'ˆ', code: 'KeyI', metaKey: true, altKey: true }), c), true)
  assert.equal(matchesCombo(ev({ key: 'i', code: 'KeyI', ctrlKey: true, altKey: true, altGraph: true }), c), false)
  assert.equal(matchesCombo(ev({ key: 'i', code: 'KeyI', metaKey: true }), c), false)
})

test('single keys: J matches only without modifiers or Shift; ? matches with the Shift it needs', () => {
  const j = parseCombo('j')
  assert.equal(matchesCombo(ev({ key: 'j' }), j), true)
  assert.equal(matchesCombo(ev({ key: 'J', shiftKey: true }), j), false)
  assert.equal(matchesCombo(ev({ key: 'j', metaKey: true }), j), false)
  const q = parseCombo('?')
  assert.equal(matchesCombo(ev({ key: '?', shiftKey: true }), q), true)
  assert.equal(matchesCombo(ev({ key: '?' }), q), true)
  assert.equal(matchesCombo(ev({ key: '/' }), q), false)
  assert.equal(matchesCombo(ev({ key: 'Escape' }), parseCombo('escape')), true)
})

test('typing targets: fields, contenteditable and text roles; buttons and links are not', () => {
  const el = (tagName: string, attrs: Record<string, string> = {}, isContentEditable = false) => ({ tagName, isContentEditable, getAttribute: (n: string) => attrs[n] ?? null })
  for (const t of [el('INPUT'), el('TEXTAREA'), el('SELECT'), el('DIV', {}, true), el('DIV', { role: 'textbox' }), el('DIV', { role: 'combobox' })]) assert.equal(isTypingTarget(t), true)
  for (const t of [el('BUTTON'), el('A'), el('DIV'), null, undefined, {}]) assert.equal(isTypingTarget(t), false)
})

test('key caps and the docs spelling', () => {
  assert.deepEqual(comboCaps('mod+k', true), ['⌘', 'K'])
  assert.deepEqual(comboCaps('mod+k', false), ['Ctrl', 'K'])
  assert.deepEqual(comboCaps('mod+alt+i', false), ['Ctrl', 'Alt', 'I'])
  assert.deepEqual(comboCaps('g c', true), ['G', 'C'])
  assert.equal(docsCombo('mod+enter'), '`⌘↵`')
  assert.equal(docsCombo('g s'), '`G` then `S`')
  assert.equal(docsCombo('1…9'), '`1`–`9`')
})

/** Every .ts and .tsx file of the Studio. */
function studioFiles(dir = join(ROOT, 'admin/src')): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n)
    return statSync(p).isDirectory() ? studioFiles(p) : /\.tsx?$/.test(n) ? [p] : []
  })
}

test('the Studio handles every non-custom shortcut through useShortcut, and only registered ones', () => {
  const src = studioFiles().map((f) => readFileSync(f, 'utf8')).join('\n')
  const used = new Set([...src.matchAll(/useShortcut\('([a-zA-Z.]+)'/g)].map((m) => m[1]))
  // G then a letter: GoToShortcuts registers its ids from a list.
  for (const m of read('admin/src/components/app/GoToShortcuts.tsx').matchAll(/['"](go\.[a-z]+)['"]/g)) used.add(m[1])
  for (const id of used) assert.ok(id in SHORTCUTS, `useShortcut('${id}') is not in the registry`)
  const unused = shortcutIds.filter((id) => !SHORTCUTS[id].custom && !used.has(id))
  assert.deepEqual(unused, [], 'registered shortcuts that nothing handles (mark them custom when a control handles them)')
  assert.doesNotMatch(src, /\buseHotkey\(/, 'the registry replaced useHotkey')
})

test('the action registry names registered shortcuts and real MCP tools', () => {
  const actions = read('admin/src/lib/actions.ts')
  const shortcuts = [...actions.matchAll(/shortcut: '([a-zA-Z.]+)'/g)].map((m) => m[1])
  assert.ok(shortcuts.length > 0)
  for (const s of shortcuts) assert.ok(s in SHORTCUTS, `actions.ts: shortcut ${s}`)
  const tools = readdirSync(join(ROOT, 'src/mcp/tools')).filter((f) => f.endsWith('.ts')).map((f) => read(`src/mcp/tools/${f}`)).join('\n')
  const mcp = [...new Set([...actions.matchAll(/mcp: '([a-z_]+)'/g)].map((m) => m[1]))]
  assert.ok(mcp.length > 5)
  for (const name of mcp) assert.match(tools, new RegExp(`'${name}'`), `actions.ts: MCP tool ${name}`)
})
