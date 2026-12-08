// Pure diff helpers for the Studio's comparison views (2026-11-16, detail pages): the line diff and its side-by-side
// rows (automation versions), and the field-by-field comparison of a document revision with the current document
// (document history). No imports: test/studio-diff.test.ts runs this file under Node.

export type DiffOp = ' ' | '+' | '-'
export interface DiffLine { op: DiffOp; text: string }

/** Line diff (LCS). Inputs are small (an automation definition), so the quadratic table is fine. */
export function diffLines(a: string, b: string): DiffLine[] {
  const x = a.split('\n'), y = b.split('\n')
  const n = x.length, m = y.length
  const t: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) t[i][j] = x[i] === y[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1])
  const out: DiffLine[] = []
  let i = 0, j = 0
  while (i < n && j < m) {
    if (x[i] === y[j]) { out.push({ op: ' ', text: x[i] }); i++; j++ }
    else if (t[i + 1][j] >= t[i][j + 1]) out.push({ op: '-', text: x[i++] })
    else out.push({ op: '+', text: y[j++] })
  }
  while (i < n) out.push({ op: '-', text: x[i++] })
  while (j < m) out.push({ op: '+', text: y[j++] })
  return out
}

/** One side of a side-by-side row: the line number in that text and the line. */
export interface Side { n: number; text: string }
/** A row of a side-by-side diff: `same` (both sides), `change` (a removed line next to an added one), or one side only. */
export interface SideRow { kind: 'same' | 'change' | 'removed' | 'added'; left?: Side; right?: Side }

/**
 * Side-by-side rows from a line diff: unchanged lines on both sides; a run of removed lines next to the run of added
 * lines that follows it, paired row by row, the longer run continuing on its own side.
 */
export function sideBySide(lines: DiffLine[]): SideRow[] {
  const rows: SideRow[] = []
  let l = 0, r = 0, k = 0
  while (k < lines.length) {
    const line = lines[k]
    if (line.op === ' ') { rows.push({ kind: 'same', left: { n: ++l, text: line.text }, right: { n: ++r, text: line.text } }); k++; continue }
    const removed: string[] = [], added: string[] = []
    while (k < lines.length && lines[k].op === '-') removed.push(lines[k++].text)
    while (k < lines.length && lines[k].op === '+') added.push(lines[k++].text)
    for (let i = 0; i < Math.max(removed.length, added.length); i++) {
      const left = i < removed.length ? { n: ++l, text: removed[i] } : undefined
      const right = i < added.length ? { n: ++r, text: added[i] } : undefined
      rows.push({ kind: left && right ? 'change' : left ? 'removed' : 'added', left, right })
    }
  }
  return rows
}

/** Changed lines of a diff (a removed and an added line count once each). */
export const changedLines = (lines: DiffLine[]) => lines.filter((l) => l.op !== ' ').length

/** Stable comparison of two JSON values (key order matters, as it does in the stored document). */
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

export interface FieldChange { key: string; before: unknown; after: unknown; changed: boolean }

/**
 * The fields of a revision next to the current document: every non-system key of either, in the schema's field order
 * (`order`; unknown keys after them, alphabetically), each marked changed or not.
 */
export function fieldDiff(revision: Record<string, unknown>, current: Record<string, unknown>, order: string[] = []): FieldChange[] {
  const keys = [...new Set([...Object.keys(revision), ...Object.keys(current)])].filter((k) => !k.startsWith('_'))
  const rank = (k: string) => { const i = order.indexOf(k); return i === -1 ? Number.MAX_SAFE_INTEGER : i }
  keys.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
  return keys.map((key) => ({ key, before: revision[key], after: current[key], changed: !same(revision[key], current[key]) }))
}
