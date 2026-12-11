// TES-803: the keyboard of a database table (TableView), as the document list's: arrows (and J / K, from the screen)
// move the focus, Enter opens the document, Space peeks at it, X selects it. Space and X are the registry's shortcuts
// (lib/shortcuts.ts): the peek host and the screen handle them, so this file leaves them alone (`none`), except on an
// editable checkbox cell, where Space ticks the box. Pure (no imports), so test/pages-database.test.ts runs it under Node.

export type GridAction =
  | { kind: 'move'; r: number; c: number }
  | { kind: 'open' }
  | { kind: 'edit' }
  | { kind: 'toggle' }
  | { kind: 'expand' }
  | { kind: 'collapse' }
  | { kind: 'parent' }
  | { kind: 'selectAll' }
  /** Not a key of the grid: the registry's shortcuts (Space peeks, X selects, J / K move) or the browser have it. */
  | { kind: 'none' }

export interface GridKeyInput {
  /** `KeyboardEvent.key`. */
  key: string
  /** ⌘ or Ctrl is held. */
  mod: boolean
  /** The focused cell: its row, and its column (0 the title, 1… the properties). */
  r: number
  c: number
  rows: number
  /** The property columns (the title column not counted). */
  cols: number
  /** The focused property cell edits in place (a popover editor). */
  editable: boolean
  /** The focused property cell is a checkbox this person may tick. */
  toggle: boolean
  /** Rows can be selected (the full-width database). */
  selectable: boolean
  /** Sub-pages: the focused row's place in the tree. */
  nested?: { children: boolean; expanded: boolean; parent: boolean }
}

const clamp = (v: number, max: number) => Math.max(0, Math.min(max, v))

/** What a key does on a focused cell of the table. */
export function gridKey(i: GridKeyInput): GridAction {
  const move = (r: number, c: number): GridAction => ({ kind: 'move', r: clamp(r, i.rows - 1), c: clamp(c, i.cols) })
  if (i.mod) return i.selectable && i.key.toLowerCase() === 'a' ? { kind: 'selectAll' } : { kind: 'none' }
  // Sub-pages: → expands and ← collapses on the title cell; ← on a closed or leaf row goes to its parent.
  if (i.nested && i.c === 0) {
    if (i.key === 'ArrowRight' && i.nested.children && !i.nested.expanded) return { kind: 'expand' }
    if (i.key === 'ArrowLeft' && i.nested.children && i.nested.expanded) return { kind: 'collapse' }
    if (i.key === 'ArrowLeft' && i.nested.parent) return { kind: 'parent' }
  }
  switch (i.key) {
    case 'ArrowDown': return move(i.r + 1, i.c)
    case 'ArrowUp': return move(i.r - 1, i.c)
    case 'ArrowRight': return move(i.r, i.c + 1)
    case 'ArrowLeft': return move(i.r, i.c - 1)
    case 'Home': return move(i.r, 0)
    case 'End': return move(i.r, i.cols)
    // Enter opens the document from its title and from a cell that does not edit in place; F2 edits only.
    case 'Enter': return i.c > 0 && i.editable && !i.toggle ? { kind: 'edit' } : i.c > 0 && i.toggle ? { kind: 'none' } : { kind: 'open' }
    case 'F2': return i.c > 0 && i.editable && !i.toggle ? { kind: 'edit' } : i.c === 0 ? { kind: 'open' } : { kind: 'none' }
    case ' ': return i.c > 0 && i.toggle ? { kind: 'toggle' } : { kind: 'none' }
    default: return { kind: 'none' }
  }
}

/**
 * J and K in the table: the row the focus moves to from row `r` (null: the focus is not in the table, so J starts at
 * the first row and K at the last). Null when the table has no rows.
 */
export function stepRow(r: number | null, rows: number, d: 1 | -1): number | null {
  if (rows <= 0) return null
  if (r === null || r < 0) return d > 0 ? 0 : rows - 1
  return clamp(r + d, rows - 1)
}

/** `data-cell="3:1"` → { r: 3, c: 1 }; null for anything else. */
export function cellOf(v: string | null | undefined): { r: number; c: number } | null {
  const m = /^(\d+):(\d+)$/.exec(v ?? '')
  return m ? { r: Number(m[1]), c: Number(m[2]) } : null
}
