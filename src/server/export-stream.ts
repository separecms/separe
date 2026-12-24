// TES-767: the one streaming export of a list (Analytics, Security › Sign-ins and Live traffic): CSV, NDJSON or
// JSON written in chunks of 500 rows as the reader pulls, so an export of a long period never sits in memory.
//   csv     one header line (the first row's keys, or `header`), nested objects flattened to `a.b` columns
//   ndjson  one JSON object per line
//   json    { ...meta, items: [...] }
import { csvLine } from '../lib/csv.ts'
import { SepareError } from '../lib/errors.ts'

export const EXPORT_FORMATS: Record<string, { type: string; ext: string }> = { csv: { type: 'text/csv; charset=utf-8', ext: 'csv' }, ndjson: { type: 'application/x-ndjson', ext: 'ndjson' }, json: { type: 'application/json', ext: 'json' } }

/** The export format of a query (default csv), or a 400 naming the formats. */
export function exportFormat(v: string | undefined): string {
  const format = v || 'csv'
  if (!EXPORT_FORMATS[format]) throw new SepareError(400, 'bad_request', 'format must be csv, ndjson or json', { details: { format }, hint: 'csv opens in a spreadsheet; ndjson streams one JSON object per line; json is { filters, range, generatedAt, items }' })
  return format
}

/** A row for a CSV line: arrays joined, objects one level deep as `key.sub` columns. */
export function flattenRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(row)) {
    if (Array.isArray(v)) out[k] = v.every((x) => typeof x !== 'object' || x === null) ? v.join(', ') : JSON.stringify(v)
    else if (v && typeof v === 'object') for (const [k2, v2] of Object.entries(v)) out[`${k}.${k2}`] = Array.isArray(v2) ? v2.join(', ') : v2
    else out[k] = v
  }
  return out
}

export interface ExportOptions {
  format: string
  /** An async list is read as the reader pulls, too. */
  items: Iterable<Record<string, unknown>> | AsyncIterable<Record<string, unknown>>
  /** CSV columns; default the first row's keys after flattening. */
  header?: string[] | null
  /** The fields of the JSON envelope before `items`. */
  meta: Record<string, unknown>
  filename: string
  /** A row as CSV wants it (default flattenRow). */
  flatten?: (row: Record<string, unknown>) => Record<string, unknown>
  headers?: Record<string, string>
}

export function exportResponse(o: ExportOptions): Response {
  const f = EXPORT_FORMATS[o.format]
  const flat = o.flatten ?? flattenRow
  const enc = new TextEncoder()
  const it = Symbol.asyncIterator in o.items ? o.items[Symbol.asyncIterator]() : o.items[Symbol.iterator]()
  let header = o.header ?? null
  let first = true
  let done = false
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (done) return
      let chunk = ''
      if (first && o.format === 'json') chunk += `{${Object.entries(o.meta).map(([k, v]) => `${JSON.stringify(k)}:${JSON.stringify(v)},`).join('')}"items":[`
      for (let i = 0; i < 500; i++) {
        const next = it.next(), n = next instanceof Promise ? await next : next
        if (n.done) { done = true; break }
        if (o.format === 'csv') {
          const row = flat(n.value)
          if (!header) header = Object.keys(row)
          if (first) chunk += csvLine(header, Object.fromEntries(header.map((k) => [k, k])))
          chunk += csvLine(header, row, { formulaSafe: true })
        } else if (o.format === 'ndjson') chunk += JSON.stringify(n.value) + '\n'
        else chunk += (first ? '' : ',') + JSON.stringify(n.value)
        first = false
      }
      if (done) {
        if (o.format === 'csv' && first && header) chunk += csvLine(header, Object.fromEntries(header.map((k) => [k, k])))
        if (o.format === 'json') chunk += ']}'
      }
      if (chunk) controller.enqueue(enc.encode(chunk))
      if (done) controller.close()
    },
    async cancel() { done = true; try { await it.return?.() } catch { /* closed */ } },
  })
  return new Response(stream, { status: 200, headers: { 'content-type': f.type, 'content-disposition': `attachment; filename="${o.filename}"`, 'cache-control': 'no-store', ...o.headers } })
}
