// SPDX-License-Identifier: MIT

// TES-811: the text layout of the CLI output kit, shared by `separe` and `separe-server`: the output width, word wrap
// with a hanging indent, label rows, tables and plurals. Pure functions on strings (no colour decisions, no I/O), so
// they are easy to test; ./tty.ts adds colour and the printers.

/** ANSI SGR sequences (colour, bold, underline): they take no columns. */
export const ANSI_RE = /\x1b\[[0-9;]*m/g
/** Visible width of a string without ANSI codes. */
export const visible = (s: string): number => s.replace(ANSI_RE, '').length

/** The width the output is laid out for when it is not a terminal (piped, a file, a test). */
export const PIPED_WIDTH = 80

/**
 * The width to lay output out for: the terminal's columns (at least 40), or 80 when the stream is not a terminal or
 * its width is unknown.
 */
export function outputWidth(columns: number | undefined = process.stdout.columns, isTTY: boolean | undefined = process.stdout.isTTY): number {
  if (!isTTY || !columns) return PIPED_WIDTH
  return Math.max(40, columns)
}

/**
 * Word-wraps `text` to `width` columns: the first line starts after `first` spaces, every further line after `rest`
 * spaces, so wrapped text never falls back to column 0. A word is never broken: one longer than the room (a URL, a
 * token, a path) gets a line of its own: moved a few columns left so it ends at the edge, or at the hanging indent
 * running past the edge; one wider than the whole line stays on the line it is on. Either way it can still be copied
 * whole. ANSI colour codes take no columns.
 */
/** How far a long word may move left of its hanging indent to end at the edge. */
const MAX_OUTDENT = 8

export function wrap(text: string, width: number, first = 0, rest = first): string {
  const lines: string[] = []
  let line = ' '.repeat(first), used = first, empty = true
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const w = visible(word)
    // A word wider than the whole line (a long path) stays where it is and runs past the edge: a line break before it
    // would leave its label alone on a line and gain nothing.
    if (!empty && used + 1 + w > width && w <= width) {
      lines.push(line)
      // A few columns to the left keep it inside the edge; further left it would leave its column, so it runs past.
      const at = rest + w > width && rest - (width - w) <= MAX_OUTDENT ? width - w : rest
      line = ' '.repeat(at); used = at; empty = true
    }
    line += (empty ? '' : ' ') + word
    used += w + (empty ? 0 : 1)
    empty = false
  }
  lines.push(line)
  return lines.map((l) => l.trimEnd()).join('\n')
}

/** Status glyphs that start a line; wrapped text continues under the text after the glyph. */
const GLYPH_START = /^(\s*)([✓✔!✖–·›→+~-]|\d+\.)\s+(?=\S)/
/** A status line (`✓ Created …`): one statement; the indented lines under it are its details, lines of their own. */
const STATUS_START = /^\s*[✓✔!✖–] /
/** A usage line of a help page: wrapped options continue four columns further in. */
const USAGE_START = /^(\s*)(?:npx )?separe(?:-server)? [a-z]/
/** Two columns: text, then a gap of two or more spaces, then the text the gap aligns (help tables, doctor, seed). */
const COLUMN_GAP = /^(\s*\S(?:.*?\S)?)( {2,})(?=\S)/
/** A short label of at most three words that ends in ": " (`hint: `, `Team (password "demo"): `, `Sign in: `). */
const LABEL = /^(\s*[^\s:][^:]{0,30}?:) (?=\S)/
const isLabel = (head: string): boolean => head.trim().split(/\s+/).length <= 3

/** A shell command to copy (`claude mcp add …`, `npx …`). */
const SHELL_LINE = /^\s*(?:\$ )?(?:claude|npx|npm|pnpm|yarn|node|curl|docker|export|cd|git|sudo|systemctl) \S/
/** A `separe` command line. */
const SEPARE_LINE = /^\s*(?:\$ )?(?:npx )?separe(?:-server)? \S/
/** What makes a `separe` line a usage synopsis: [--options], [<args>], a|b choices, or a description column. */
const SYNOPSIS = /\[(?:-|<)|[\w>]\|[\w<-]|\S {2,}\S/

/**
 * Whether a line is a command to copy: reflow() never wraps one, so it copies whole (a terminal wraps a long one
 * softly and copies it as one line). Usage synopses (`separe x [--flag]`, `a|b`, a description column) do wrap.
 */
export function isCommandLine(line: string): boolean {
  const plain = line.replace(ANSI_RE, '')
  return SHELL_LINE.test(plain) || (SEPARE_LINE.test(plain) && !SYNOPSIS.test(plain.trim()))
}

/**
 * Where a long line is wrapped, read from the line itself: `at` is the column where the wrapped text starts (what is
 * before it stays as it is: a label, a status glyph, aligned columns), `hang` the column every further line starts at:
 * under the value of a label row or a two-column row, under the text after a status glyph, four columns in for a usage
 * line of a help page, else at the line's own indentation.
 */
export function hangingIndent(line: string, width = PIPED_WIDTH): { at: number; hang: number } {
  const plain = line.replace(ANSI_RE, '')
  const indent = /^\s*/.exec(plain)![0].length
  const limit = Math.max(indent, Math.floor(width / 2))
  if (USAGE_START.test(plain)) return { at: indent, hang: indent + 4 }
  // The last column gap within the left half: a row of three columns ("Admin   me@x.test   password …") wraps its last
  // column, so the columns before it keep their spacing.
  let col = 0
  for (const m of plain.matchAll(/(\S)( {2,})(?=\S)/g)) {
    const end = m.index + m[0].length
    if (end > limit) break
    if (!/[.,;]/.test(m[1])) col = end
  }
  if (col && COLUMN_GAP.test(plain)) return { at: col, hang: col }
  const glyph = GLYPH_START.exec(plain)
  if (glyph) return { at: glyph[0].length, hang: glyph[0].length }
  const label = LABEL.exec(plain)
  if (label && label[0].length <= limit && isLabel(label[1])) return { at: label[0].length, hang: label[0].length }
  return { at: indent, hang: indent }
}

/**
 * Lays a block of text out for `width` columns: every line that is too long is wrapped on word boundaries and continues
 * at its hanging indent (hangingIndent), so label rows, help tables and report lines stay readable at any width. Lines
 * that fit, blank lines and JSON (text that starts with { or [) are left exactly as they are. Words are never broken.
 */
export function reflow(text: string, width = PIPED_WIDTH): string {
  if (/^\s*[[{]/.test(text)) return text
  return joinContinuations(text.split('\n'), width).map((line) => {
    if (visible(line) <= width || isCommandLine(line)) return line
    const plain = line.replace(ANSI_RE, '')
    const indent = /^\s*/.exec(plain)![0].length
    let { at, hang } = hangingIndent(line, width)
    if (hang > width - 20) { at = indent; hang = Math.min(indent + 2, Math.max(0, width - 20)) }
    const head = takeColumns(line, at)
    return head + wrap(line.slice(head.length), width, at, hang).slice(at)
  }).join('\n')
}

/**
 * Text written for a wide terminal continues a label row or a two-column row on the next line, at the column of its
 * value (a help table's description, a seed summary value). Those continuation lines are joined to their row first,
 * so the row is wrapped again as one paragraph at any width. A usage line, a command to copy, the details under a
 * status line (`✓ …`) and a line at any other indentation stay lines of their own.
 */
function joinContinuations(lines: string[], width: number): string[] {
  const out: string[] = []
  let hang = -1
  for (const line of lines) {
    const plain = line.replace(ANSI_RE, '')
    const indent = /^\s*/.exec(plain)![0].length
    if (hang > 0 && plain.trim() && indent === hang && !isCommandLine(line) && !GLYPH_START.test(plain)) {
      out[out.length - 1] += ` ${line.trimStart()}`
      continue
    }
    out.push(line)
    hang = -1
    if (!plain.trim() || USAGE_START.test(plain) || isCommandLine(line)) continue
    const h = hangingIndent(line, width).hang
    if (h > indent && !(STATUS_START.test(plain) && h === GLYPH_START.exec(plain)?.[0].length)) hang = h
  }
  return out
}

/** The leading part of `s` that fills `n` visible columns, with the ANSI codes in it. */
function takeColumns(s: string, n: number): string {
  let i = 0, cols = 0
  while (i < s.length && cols < n) {
    const m = /^\x1b\[[0-9;]*m/.exec(s.slice(i))
    if (m) { i += m[0].length; continue }
    i++; cols++
  }
  return s.slice(0, i)
}

/**
 * Label rows: `  Label:   value` with the values in one column and wrapped under it. Labels are padded to the
 * longest one; `indent` spaces before each row.
 */
export function labelRows(rows: [string, string][], opts: { width?: number; indent?: number; gap?: number } = {}): string {
  const width = opts.width ?? PIPED_WIDTH, indent = opts.indent ?? 2, gap = opts.gap ?? 2
  const col = indent + Math.max(0, ...rows.map(([l]) => visible(l))) + gap
  return rows.map(([label, value]) => {
    const head = ' '.repeat(indent) + label + ' '.repeat(col - indent - visible(label))
    return head + wrap(value, width, col, col).slice(col)
  }).join('\n')
}

/** TES-814: a section of a report: a heading and its label rows (`[label, value]`; an empty label continues the row before). */
export interface ReportSection { heading: string; rows: [string, string][] }

/** The value column of a report sits at most this far in; a longer label pushes its own value further right. */
const REPORT_MAX_COL = 20

/**
 * TES-814: a report in sections, the same layout in every command (the seed summary, …): each heading at column 0,
 * its rows two columns in as label rows, one value column for the whole report. A row with an empty label is a line
 * of its own at the value column: wrapped there, or whole when it is a command to copy (isCommandLine), so a long
 * command copies as one line. `heading` styles a heading (bold on a colour terminal). Sections without rows are left
 * out; one blank line separates the sections.
 */
export function report(sections: ReportSection[], opts: { width?: number; heading?: (s: string) => string } = {}): string {
  const width = opts.width ?? PIPED_WIDTH, indent = 2
  const shown = sections.filter((s) => s.rows.length)
  const labels = shown.flatMap((s) => s.rows.map(([l]) => visible(l))).filter((n) => n && indent + n + 2 <= REPORT_MAX_COL)
  const col = Math.max(indent + 4, ...labels.map((n) => indent + n + 2))
  const heading = opts.heading ?? ((h: string) => h)
  return shown.map((s) => [heading(s.heading), ...s.rows.map(([label, value]) => {
    if (!label) return isCommandLine(value) ? ' '.repeat(col) + value : wrap(value, width, col, col)
    const start = Math.max(col, indent + visible(label) + 2)
    const head = ' '.repeat(indent) + label + ' '.repeat(start - indent - visible(label))
    return head + wrap(value, width, start, col).slice(start)
  })].join('\n')).join('\n\n')
}

/** The room a column of text keeps in a table that is too wide. */
const MIN_TEXT_COLUMN = 10

/**
 * A table: one row per line, column widths from the content, a header row when given, `indent` spaces before each
 * row and two between the columns. A row too wide for `width` is cut with … (never wrapped), so every row stays one
 * line: the columns of text (names, labels) give up room first, the widest one first, so an id, an address or a date
 * next to them stays whole; what still does not fit is cut at the edge. `style(cell, column, row)` colours a cell after
 * the layout (the header row is -1).
 */
export function table(rows: string[][], opts: { header?: string[]; width?: number; indent?: number; style?: (cell: string, col: number, row: number) => string } = {}): string {
  const width = opts.width ?? PIPED_WIDTH, indent = opts.indent ?? 2
  const all = opts.header ? [opts.header, ...rows] : rows
  const cols = Math.max(0, ...all.map((r) => r.length))
  const widths = Array.from({ length: cols }, (_, i) => Math.max(0, ...all.map((r) => visible(r[i] ?? ''))))
  // TES-977: a column of text has a cell with a space in it that is not a date.
  const text = widths.map((_, i) => rows.some((r) => /^(?!\d{4}-\d\d-\d\d).* /.test((r[i] ?? '').replace(ANSI_RE, ''))))
  const least = widths.map((w, i) => Math.min(w, Math.max(MIN_TEXT_COLUMN, visible(opts.header?.[i] ?? ''))))
  if (Number.isFinite(width)) {
    for (let over = indent + widths.reduce((a, w) => a + w, 0) + 2 * (cols - 1) - width; over > 0; over--) {
      let widest = -1
      for (let i = 0; i < cols; i++) if (text[i] && widths[i] > least[i] && (widest < 0 || widths[i] >= widths[widest])) widest = i
      if (widest < 0) break
      widths[widest]--
    }
  }
  const style = opts.style ?? ((cell: string) => cell)
  return all.map((r, n) => {
    const row = opts.header ? n - 1 : n
    let out = ' '.repeat(indent), used = indent
    for (let i = 0; i < r.length; i++) {
      const last = i === r.length - 1 || r.slice(i + 1).every((x) => !x)
      const cell = cutTo(r[i].replace(ANSI_RE, ''), widths[i])
      const room = width - used
      if (cell.length > room) { out += style(cutTo(cell, room), i, row); break } // cut at the edge, never wrapped
      out += style(cell, i, row)
      used += cell.length
      if (last) break
      const padTo = widths[i] + 2 - cell.length
      if (used + padTo >= width) break
      out += ' '.repeat(padTo); used += padTo
    }
    return out.trimEnd()
  }).join('\n')
}

/** `s` cut to `width` visible columns with … at the end (plain text only). */
export function cutTo(s: string, width: number): string {
  return visible(s) <= width ? s : `${s.replace(ANSI_RE, '').slice(0, Math.max(1, width - 1))}…`
}

/** An ISO time as a table shows it, to the minute in UTC: "2026-12-01 09:30"; empty without one. */
export const minute = (iso: unknown): string => (iso ? String(iso).slice(0, 16).replace('T', ' ') : '')

/** "1 project", "2 projects"; `many` for irregular plurals ("1 entry", plural(2, 'entry', 'entries')). */
export function plural(n: number | undefined, word: string, many = `${word}s`): string {
  return `${(n ?? 0).toLocaleString('en')} ${n === 1 ? word : many}`
}

/**
 * Counts written as "2 error(s)" in a message of the server, spelled out: "2 errors", "1 error". Only a word after a
 * number changes. One of something whose verb follows ("1 row(s) are invalid") is left, or the sentence would not agree.
 */
export function spellCounts(text: string): string {
  return text.replace(/\b(\d[\d,]*)((?: [a-z-]+){0,3}?) (?!http\()([a-z-]+)\(s\)/gi, (all, n: string, between: string, word: string, at: number) => {
    const one = n === '1'
    if (one && /^ (?!(?:in|on|of|outside|from|per|to|with)\b|\()/.test(text.slice(at + all.length))) return all
    return `${n}${between} ${one ? word : /[^aeiou]y$/i.test(word) ? `${word.slice(0, -1)}ies` : `${word}s`}`
  })
}

/**
 * The line of `text` that holds character `pos`, and a caret under it: two lines for a query error. A long line is
 * cut around the position (… on the cut sides) so it fits `width` after `indent` spaces.
 */
export function caretLines(text: string, pos: number, opts: { width?: number; indent?: number } = {}): [string, string] {
  const width = opts.width ?? PIPED_WIDTH, indent = opts.indent ?? 4
  const at = Math.max(0, Math.min(pos, text.length))
  const start = text.lastIndexOf('\n', at - 1) + 1
  const endNl = text.indexOf('\n', at)
  let line = text.slice(start, endNl < 0 ? undefined : endNl).replace(/\t/g, ' ')
  let col = at - start
  const room = Math.max(10, width - indent)
  if (line.length > room) {
    const from = Math.max(0, Math.min(col - Math.floor(room / 2), line.length - room))
    const head = from > 0 ? '…' : ''
    let part = line.slice(from + head.length, from + room)
    const tail = from + room < line.length ? '…' : ''
    if (tail) part = part.slice(0, -1)
    col = col - from
    line = head + part + tail
  }
  return [' '.repeat(indent) + line, ' '.repeat(indent + col) + '^']
}
