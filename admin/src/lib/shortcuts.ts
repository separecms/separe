// TES-786: the one registry of the Studio's keyboard shortcuts. Every shortcut is declared here once, and this list
// drives the hotkeys (useShortcut in lib/hooks.ts listens for the ones it handles), the `?` sheet (ShortcutsSheet), the
// key hints in tooltips, menus and the palette (ShortcutKeys), and the check that docs/guides/studio.md lists them all
// (test/shortcuts.test.ts). No imports: the test reads this file as it is.
//
// The grammar (internal research, § 5.2): ⌘K the palette, `?` this list, ⌘J the assistant, G then a letter to go to a
// screen, and single keys in lists: J / K next and previous, X select, / search, F filter. Single keys never fire while
// typing (inputs, text areas, selects, the Portable Text editor and other contenteditable), inside the editor's form, or
// under an open dialog or menu. Shortcuts with ⌥ (Alt) match the key, not the character it types, so they work on every
// layout; AltGr never triggers them.
//
// A combo is `mod+k` (⌘ on a Mac, Ctrl elsewhere), `mod+alt+i`, `?`, `j`, or `g c` (a sequence: G, then C within a
// second and a half). `custom` shortcuts are handled by the focused control or the screen's own listener (a table cell,
// a tag input, the palette's list); they are here so the sheet and the docs list them too.

export type ShortcutArea = 'General' | 'Go to' | 'Lists' | 'Command palette' | 'Editor' | 'Pages and databases' | 'Media' | 'Automations' | 'Settings'
export const SHORTCUT_AREAS: ShortcutArea[] = ['General', 'Go to', 'Lists', 'Command palette', 'Editor', 'Pages and databases', 'Media', 'Automations', 'Settings']

export interface ShortcutDef {
  /** The combos, each `mod+alt+shift+<key>` or a sequence `g c`; `1…9` reads as a range. */
  keys: string[]
  /** What it does, as the sheet and the docs' Action column say it. */
  label: string
  area: ShortcutArea
  /** Where it works, as the docs' Where column says it. */
  where: string
  /** Handled by a control or the screen's own listener, not by useShortcut. */
  custom?: true
}

const defs = <T extends Record<string, ShortcutDef>>(d: T): { [K in keyof T]: ShortcutDef } => d

export const SHORTCUTS = defs({
  // ---------------------------------------------------------------- General
  'palette': { keys: ['mod+k'], label: 'Open the command palette', area: 'General', where: 'anywhere' },
  'shortcuts': { keys: ['?'], label: 'Show the keyboard shortcuts', area: 'General', where: 'anywhere' },
  'assistant': { keys: ['mod+j'], label: 'Open or close the AI assistant', area: 'General', where: 'anywhere' },
  'assistant.search': { keys: ['/', 'mod+f'], label: 'Search the conversations', area: 'General', where: 'the assistant\'s conversation list', custom: true },
  'undo': { keys: ['mod+z'], label: 'Undo the last action while its Undo toast shows', area: 'General', where: 'anywhere but a text field, the editor\'s form or a dialog' },
  // ---------------------------------------------------------------- Go to (inside a project)
  'go.dashboard': { keys: ['g d'], label: 'Go to the Dashboard', area: 'Go to', where: 'in a project' },
  'go.content': { keys: ['g c'], label: 'Go to Content', area: 'Go to', where: 'in a project' },
  'go.media': { keys: ['g m'], label: 'Go to Media', area: 'Go to', where: 'in a project' },
  'go.releases': { keys: ['g r'], label: 'Go to Releases', area: 'Go to', where: 'in a project' },
  'go.inbox': { keys: ['g i'], label: 'Go to the Inbox', area: 'Go to', where: 'in a project' },
  'go.tasks': { keys: ['g t'], label: 'Go to All tasks (in the Inbox)', area: 'Go to', where: 'in a project' }, // TES-879
  'go.settings': { keys: ['g s'], label: 'Go to Settings', area: 'Go to', where: 'in a project' },
  // ---------------------------------------------------------------- Lists
  'search': { keys: ['/'], label: 'Focus the search field', area: 'Lists', where: 'lists, Submissions, Help' },
  'list.next': { keys: ['j'], label: 'Next item', area: 'Lists', where: 'lists, database table, Submissions, an analytics request, All tasks › AI proposals' },
  'list.prev': { keys: ['k'], label: 'Previous item', area: 'Lists', where: 'lists, database table, Submissions, an analytics request, All tasks › AI proposals' },
  'list.select': { keys: ['x'], label: 'Select or unselect the item', area: 'Lists', where: 'document list, database table, lists with a selection, Submissions' },
  'list.filter': { keys: ['f'], label: 'Open the filter', area: 'Lists', where: 'document list, the other lists, Submissions' },
  'list.peek': { keys: ['space'], label: 'Peek at the focused document; again to close it', area: 'Lists', where: 'All tasks, a release, Calendar' },
  'peek.close': { keys: ['escape'], label: 'Close the peek', area: 'Lists', where: 'an open peek' },
  'list.back': { keys: ['u', 'escape'], label: 'Back to the list', area: 'Lists', where: 'an analytics request' },
  'list.rows': { keys: ['arrowup', 'arrowdown', 'home', 'end'], label: 'Move between rows', area: 'Lists', where: 'a focused list or table', custom: true },
  // TES-771: triage in the review inbox.
  'review.approve': { keys: ['a'], label: 'Approve the focused item (a proposal: its ticked fields, with your edits)', area: 'Lists', where: 'All tasks › AI proposals' },
  'review.reject': { keys: ['r'], label: 'Reject the focused item, with a reason', area: 'Lists', where: 'All tasks › AI proposals' },
  'review.edit': { keys: ['e'], label: 'Edit the focused proposal or instruction before you approve it', area: 'Lists', where: 'All tasks › AI proposals' },
  'submissions.status': { keys: ['1…9'], label: 'Set the status of the open submission', area: 'Lists', where: 'Submissions', custom: true },
  // ---------------------------------------------------------------- Command palette
  'palette.move': { keys: ['arrowup', 'arrowdown'], label: 'Move between rows', area: 'Command palette', where: 'command palette', custom: true },
  'palette.run': { keys: ['enter'], label: 'Open the row or run the action', area: 'Command palette', where: 'command palette', custom: true },
  'palette.peek': { keys: ['arrowright', 'arrowleft'], label: 'Preview the selected document; close the preview (from 1024 px wide)', area: 'Command palette', where: 'command palette', custom: true },
  'palette.close': { keys: ['escape'], label: 'Close the palette', area: 'Command palette', where: 'command palette', custom: true },
  // ---------------------------------------------------------------- Editor
  'editor.save': { keys: ['mod+s'], label: 'Save now (flush autosave)', area: 'Editor', where: 'editor' },
  'editor.publish': { keys: ['mod+enter'], label: 'Publish (in a Portable Text field: open writing mode)', area: 'Editor', where: 'editor' },
  'editor.inspect': { keys: ['mod+alt+i'], label: 'Open or close Inspect', area: 'Editor', where: 'editor' },
  'inspect.tree': { keys: ['arrowup', 'arrowdown', 'arrowright', 'arrowleft', 'enter'], label: 'Move, open and close, fold', area: 'Editor', where: 'Inspect › JSON tree', custom: true },
  'writing.insert': { keys: ['/'], label: 'Insert a heading, list or block', area: 'Editor', where: 'writing mode, empty line', custom: true },
  'writing.close': { keys: ['escape'], label: 'Close the open menu, then writing mode', area: 'Editor', where: 'writing mode', custom: true },
  'section.copy': { keys: ['mod+c', 'mod+v'], label: 'Copy and paste the section as JSON', area: 'Editor', where: 'page-builder section card', custom: true },
  'section.duplicate': { keys: ['mod+d'], label: 'Duplicate the section', area: 'Editor', where: 'page-builder section card', custom: true },
  'tags.add': { keys: ['enter', ','], label: 'Add a tag', area: 'Editor', where: 'tag inputs', custom: true },
  'tags.remove': { keys: ['backspace'], label: 'Remove the last tag', area: 'Editor', where: 'empty tag input', custom: true },
  // ---------------------------------------------------------------- Pages and databases
  'pane.expand': { keys: ['enter'], label: 'Expand the pane', area: 'Pages and databases', where: 'collapsed desk pane', custom: true },
  'pane.resize': { keys: ['arrowleft', 'arrowright'], label: 'Resize the pane', area: 'Pages and databases', where: 'focused pane edge', custom: true },
  'pages.sidebar': { keys: ['mod+\\'], label: 'Hide or show the page sidebar', area: 'Pages and databases', where: 'Notion-style type' },
  'pages.rename': { keys: ['f2'], label: 'Rename the page', area: 'Pages and databases', where: 'page sidebar row', custom: true },
  'subpages.toggle': { keys: ['arrowright', 'arrowleft'], label: 'Expand or collapse the row', area: 'Pages and databases', where: 'title cell of a table with Sub-pages', custom: true },
  'database.move': { keys: ['arrowup', 'arrowdown', 'arrowleft', 'arrowright'], label: 'Move between cells', area: 'Pages and databases', where: 'database table', custom: true },
  'database.edit': { keys: ['enter', 'f2'], label: 'Edit the cell; Enter on the title or a read-only cell opens the document', area: 'Pages and databases', where: 'database table', custom: true },
  'database.toggle': { keys: ['space'], label: 'Tick a checkbox cell; pick up or drop a card (arrow keys move it)', area: 'Pages and databases', where: 'checkbox cell of a database table, board card', custom: true },
  // ---------------------------------------------------------------- Media
  'media.step': { keys: ['arrowleft', 'arrowright'], label: 'Previous and next file', area: 'Media', where: 'file details', custom: true },
  // ---------------------------------------------------------------- Automations
  'automation.save': { keys: ['mod+s'], label: 'Save the draft', area: 'Automations', where: 'automation builder' },
  'expression.complete': { keys: ['$', 'ctrl+space'], label: 'Complete $trigger, $steps, $vars, $item', area: 'Automations', where: 'expression field', custom: true },
  'automation.steps': { keys: ['arrowup', 'arrowdown', 'alt+arrowup', 'alt+arrowdown'], label: 'Move between steps; reorder a step', area: 'Automations', where: 'automation steps view', custom: true },
  // ---------------------------------------------------------------- Settings
  'form.save': { keys: ['mod+s'], label: 'Save the changes', area: 'Settings', where: 'a page with a Save bar' },
  'schema.closeField': { keys: ['escape'], label: 'Close the field panel', area: 'Settings', where: 'type builder' },
})

export type ShortcutId = keyof typeof SHORTCUTS
export const shortcutIds = Object.keys(SHORTCUTS) as ShortcutId[]

/** A parsed combo. `sequence` holds the first key of a two-key sequence (`g` of `g c`). */
export interface Combo { key: string; mod: boolean; ctrl: boolean; alt: boolean; shift: boolean; sequence: string | null }

export function parseCombo(combo: string): Combo {
  const [first, second] = combo.trim().toLowerCase().split(/\s+/)
  if (second) return { ...parseCombo(second), sequence: first }
  const parts = first === '+' ? ['+'] : first.split('+')
  const key = parts.pop() ?? ''
  return { key, mod: parts.includes('mod'), ctrl: parts.includes('ctrl'), alt: parts.includes('alt'), shift: parts.includes('shift'), sequence: null }
}

/** A key with no modifier (and not a named key such as Escape or F2): fires only where single keys may. */
export const isSingleKey = (c: Combo) => !c.mod && !c.ctrl && !c.alt && (c.key.length === 1 || c.sequence !== null || c.key === 'space')

/** Named keys and their `KeyboardEvent.key`. */
const NAMED: Record<string, string> = { enter: 'enter', escape: 'escape', esc: 'escape', space: ' ', backspace: 'backspace', arrowup: 'arrowup', arrowdown: 'arrowdown', arrowleft: 'arrowleft', arrowright: 'arrowright', home: 'home', end: 'end', f2: 'f2' }

/** The event's key matches the combo's key and modifiers (the sequence's first key is checked by the caller). */
export function matchesCombo(e: { key: string; code?: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; getModifierState?: (k: string) => boolean }, c: Combo): boolean {
  const k = e.key.toLowerCase()
  const want = NAMED[c.key] ?? c.key
  const letter = /^[a-z]$/.test(c.key)
  // With Alt, letters match by their key code (⌥I types "ˆ" on a Mac); ⌘\ matches the physical key too.
  const byCode = (c.alt && letter && e.code === `Key${c.key.toUpperCase()}`) || (c.key === '\\' && e.code === 'Backslash')
  if (k !== want && !byCode) return false
  if (c.alt !== e.altKey || (c.alt && e.getModifierState?.('AltGraph'))) return false // AltGr (Ctrl+Alt on Windows) types characters
  if (c.mod ? !(e.metaKey || e.ctrlKey) : c.ctrl ? !e.ctrlKey || e.metaKey : e.metaKey || e.ctrlKey) return false
  // Shift: required when the combo names it, refused otherwise, except for a symbol on its own (`?` is Shift+/ on many
  // layouts, `/` on others).
  const symbol = !c.mod && !c.ctrl && !c.alt && !letter && !(c.key in NAMED)
  if (c.shift ? !e.shiftKey : e.shiftKey && !symbol) return false
  return true
}

/** The element takes typed text: an input, a text area, a select, a combobox or anything contenteditable. */
export function isTypingTarget(el: unknown): boolean {
  const t = el as { tagName?: string; isContentEditable?: boolean; getAttribute?: (n: string) => string | null } | null
  if (!t || typeof t.tagName !== 'string') return false
  if (t.isContentEditable) return true
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return true
  const role = t.getAttribute?.('role')
  return role === 'textbox' || role === 'combobox' || role === 'searchbox' || role === 'spinbutton' || role === 'slider'
}

// ---------------------------------------------------------------- display

const MAC_SYMBOL: Record<string, string> = { mod: '⌘', ctrl: '⌃', alt: '⌥', shift: '⇧' }
const PC_WORD: Record<string, string> = { mod: 'Ctrl', ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift' }
const KEY_LABEL: Record<string, string> = { enter: '↵', escape: 'Esc', space: 'Space', backspace: 'Backspace', arrowup: '↑', arrowdown: '↓', arrowleft: '←', arrowright: '→', home: 'Home', end: 'End', f2: 'F2' }
const keyLabel = (k: string) => KEY_LABEL[k] ?? (k.length === 1 ? k.toUpperCase() : k)

/**
 * The key caps of one combo, as the Studio shows them: `['⌘', 'K']` on a Mac, `['Ctrl', 'K']` elsewhere; a sequence
 * is its two keys (`['G', 'C']`, read "G then C").
 */
export function comboCaps(combo: string, mac: boolean): string[] {
  const c = parseCombo(combo)
  if (c.sequence) return [keyLabel(c.sequence), keyLabel(c.key)]
  const mods = (['mod', 'ctrl', 'alt', 'shift'] as const).filter((m) => c[m]).map((m) => (mac ? MAC_SYMBOL[m] : PC_WORD[m]))
  return [...mods, keyLabel(c.key)]
}

/** One combo in the docs (Mac style; the page says ⌘ is Ctrl elsewhere): `⌘K`, `⌘⌥I`, `G` then `C`, `1`–`9`. */
export function docsCombo(combo: string): string {
  if (combo === '1…9') return '`1`–`9`'
  const c = parseCombo(combo)
  if (c.sequence) return `\`${keyLabel(c.sequence)}\` then \`${keyLabel(c.key)}\``
  return '`' + comboCaps(combo, true).join('') + '`'
}

/** The docs' Shortcut column of a shortcut: its combos, comma separated. */
export const docsKeys = (s: ShortcutDef) => s.keys.map(docsCombo).join(', ')

/** The shortcuts of an area, in registry order. */
export const shortcutsIn = (area: ShortcutArea) => shortcutIds.filter((id) => SHORTCUTS[id].area === area)
