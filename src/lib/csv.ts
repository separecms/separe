// Minimal RFC 4180 CSV: quoted fields, escaped quotes, CRLF/LF, BOM. The delimiter is auto-detected between
// "," ";" and tab, because spreadsheet apps in many locales (sk, cs, de, …) export with ";".

function detectDelimiter(text: string): string {
  const firstLine = text.replace(/^﻿/, '').split(/\r?\n/, 1)[0] ?? ''
  let best = ',', bestCount = -1
  for (const d of [',', ';', '\t']) {
    let n = 0, quoted = false
    for (const ch of firstLine) { if (ch === '"') quoted = !quoted; else if (ch === d && !quoted) n++ }
    if (n > bestCount) { best = d; bestCount = n }
  }
  return best
}

/** Parses CSV text into rows of cells. */
export function parseCsv(text: string, delimiter = detectDelimiter(text)): string[][] {
  const src = text.replace(/^﻿/, '')
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { cell += '"'; i++ } else quoted = false
      } else cell += ch
      continue
    }
    if (ch === '"' && cell === '') quoted = true
    else if (ch === delimiter) { row.push(cell); cell = '' }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++
      row.push(cell); cell = ''
      rows.push(row); row = []
    } else cell += ch
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row) }
  return rows.filter((r) => r.some((c) => c.trim() !== ''))
}

/** Header row + records keyed by header (trimmed). Missing cells are "". */
export function csvRecords(text: string): { header: string[]; records: Record<string, string>[] } {
  const rows = parseCsv(text)
  const header = (rows[0] ?? []).map((h) => h.trim())
  const records = rows.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, (r[i] ?? '').trim()])))
  return { header, records }
}

const needsQuotes = /[",;\t\r\n]|^\s|\s$/
/** One CSV cell: nested values as JSON, quoted when needed. `formulaSafe` prefixes = + - @ so spreadsheets keep it as text. */
const csvCell = (v: unknown, formulaSafe = false): string => {
  let s = v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v)
  if (formulaSafe && /^[=+\-@\t\r]/.test(s)) s = `'${s}`
  return needsQuotes.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/**
 * The CSV writer (TES-316): header row, CRLF, RFC 4180 quoting. Exports that round-trip through an import (taxonomies,
 * redirects) keep values as they are; exports of data that outsiders control (analytics: paths, user agents) pass
 * `formulaSafe` so a spreadsheet never runs a cell as a formula.
 */
/** One CSV line (with CRLF) of `row` in `header` order: streamed exports write the header line, then one line per row. */
export function csvLine(header: string[], row: Record<string, unknown>, opts: { formulaSafe?: boolean } = {}): string {
  return header.map((h) => csvCell(row[h], opts.formulaSafe === true)).join(',') + '\r\n'
}

export function toCsv(header: string[], rows: Record<string, unknown>[], opts: { formulaSafe?: boolean } = {}): string {
  const safe = opts.formulaSafe === true
  return [header.map((h) => csvCell(h)).join(','), ...rows.map((r) => header.map((h) => csvCell(r[h], safe)).join(','))].join('\r\n') + '\r\n'
}
