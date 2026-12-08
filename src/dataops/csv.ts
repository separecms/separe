// TES-489: CSV export of a database view (or a whole type) and CSV import into a document type.
//   Export: the rows of a view exactly as the view shows them (its filters, sort and columns) through the view service,
//   so the caller's dataset and type scopes, private types and private documents apply as to any query. One column per
//   view column plus `_id` and the title; values as the import reads them back (references and people as ids, lists
//   joined with "; ", localized fields in one language). Text cells that a spreadsheet would run as a formula get a
//   leading apostrophe, which the import removes again.
//   Import: header row → field mapping (automatic by field name or title, or given), cells converted by field type,
//   references found by id or by a unique field of the referenced type, then src/content/upsert.ts: one dry run for
//   every row's validation and one ContentService transaction (create, or update matched by a unique field).
// Routes: POST /v1/projects/:pid/datasets/:dataset/views/:id/export, POST /p/:pid/:ver/data/upsert/:dataset { csv }. MCP:
// export_csv, upsert_documents { csv }. Docs: docs/guides/csv.md.
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/service.ts'
import type { FieldDef, MemberDef, TypeDef } from '../schema/types.ts'
import { SepareError } from '../lib/errors.ts'
import { isObj, type Obj } from '../lib/json.ts'
import { parseCsv, toCsv } from '../lib/csv.ts'
import { getFieldType } from '../schema/fields/index.ts'
import { ViewService, type RowsOptions } from '../views/service.ts'
import type { ViewInput } from '../views/service.ts'
import { upsertDocuments, upsertType, lookupByField, UPSERT_LIMIT, type UpsertReport } from '../content/upsert.ts'

/** Rows of one export (a larger view is cut off and says so). */
export const EXPORT_LIMIT = 50_000
/** Data rows of one import (one transaction). */
export const IMPORT_LIMIT = UPSERT_LIMIT
/** Rows of the converted documents the import answer previews. */
const PREVIEW_ROWS = 20

const FORMULA = /^[=+\-@\t\r]/

// ------------------------------------------------------------------------------------------------ export

/** A stored value as one CSV cell (see the header comment). */
export function exportCell(v: unknown, lang: string | null): string | number | boolean {
  if (v === null || v === undefined) return ''
  if (typeof v === 'number' || typeof v === 'boolean') return v
  if (typeof v === 'string') return FORMULA.test(v) ? `'${v}` : v
  if (Array.isArray(v)) {
    const parts = v.map((x) => exportCell(x, lang))
    return parts.some((x) => typeof x === 'string' && x.includes(';')) && v.some(isObj) ? JSON.stringify(v) : parts.map(String).join('; ')
  }
  if (isObj(v)) {
    if (typeof v._ref === 'string') return v._ref
    // TES-482: a document of an inverse relation column ({ _id, title }) is written by its title.
    if (typeof v._id === 'string' && Object.keys(v).every((k) => k === '_id' || k === 'title')) return exportCell(typeof v.title === 'string' && v.title ? v.title : v._id, null)
    if (v._type === 'slug' && typeof v.current === 'string') return v.current
    if (v._type === 'userRef' && typeof v.id === 'string') return v.id
    if (lang && Object.keys(v).every((k) => /^[a-z]{2,3}([-_][A-Za-z0-9]{2,8})*$/.test(k))) return exportCell(v[lang] ?? null, null)
    return JSON.stringify(v)
  }
  return String(v)
}

export interface ExportResult { csv: string; rows: number; truncated: boolean; filename: string; columns: string[] }

/**
 * A view's rows as CSV. `view` runs an unsaved definition (the Studio's current filters); `allFields` exports every
 * top-level field of the type instead of the view's columns (a whole type: id "default.<type>.table").
 */
export function exportView(app: App, ctx: Ctx, id: string, o: { view?: ViewInput; perspective?: 'drafts' | 'published'; lang?: string; allFields?: boolean; page?: unknown; linked?: unknown; block?: unknown } = {}): ExportResult {
  const svc = new ViewService(app)
  const base = svc.get(ctx, id)
  const t = svc.type(ctx, base.type)
  const lang = o.lang || ctx.project.settings.i18n.defaultLanguage
  let view = o.view
  if (o.allFields) {
    const schema = svc.schema(ctx)
    const columns = (t.fields ?? []).filter((f) => f.hidden !== true && f.type !== 'message' && f.type !== 'inverse' && f.type !== 'rollup' && f.type !== 'formula' && typeof svc.resolve(schema, t, f.name) !== 'string').map((f) => f.name)
    view = { ...(o.view ?? { name: base.name, kind: 'table', sort: base.sort, filter: base.filter }), type: t.name, columns: columns.slice(0, 50), kind: 'table', groupBy: null, nested: false }
  }
  const opts: RowsOptions = { perspective: o.perspective, lang, ...(view ? { view } : {}), page: o.page, linked: o.linked, block: o.block } // TES-522: a linked view's page and own filters
  const r = svc.rows(ctx, id, { ...opts, limit: EXPORT_LIMIT + 1 }, { unbounded: true, matchesOnly: true }) // TES-522: every document the view matches, whatever its layout
  const truncated = r.rows.length > EXPORT_LIMIT
  const rows = truncated ? r.rows.slice(0, EXPORT_LIMIT) : r.rows
  const schema = svc.schema(ctx)
  const columns = r.view.columns.length ? r.view.columns : svc.defaultColumns(t)
  const localized = new Map(columns.map((c) => { const x = svc.resolve(schema, t, c); return [c, typeof x !== 'string' && !!x.expr?.startsWith('separe::locale(')] as const }))
  const titleField = svc.titleField(t)
  const header = ['_id', ...(titleField && !columns.includes(titleField) ? [titleField] : []), ...columns]
  const out = rows.map((row) => {
    const o: Record<string, unknown> = { _id: row._id }
    if (titleField && !columns.includes(titleField)) o[titleField] = exportCell(row.title, null)
    for (const c of columns) o[c] = exportCell(row.values[c], localized.get(c) ? lang : (c === titleField ? lang : null))
    return o
  })
  const stamp = new Date().toISOString().slice(0, 10)
  const name = `${t.name}-${(r.view.default ? 'all' : r.view.name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'view'}-${stamp}.csv`
  return { csv: '﻿' + toCsv(header, out), rows: rows.length, truncated, filename: name, columns: header }
}

// ------------------------------------------------------------------------------------------------ import

export interface CsvImportInput {
  type?: unknown
  csv?: unknown
  /** CSV column → target: a field name, "<field>.<locale>" for a localized field, "_id", or null to skip it. */
  mapping?: unknown
  /** The unique field rows are matched by (create or update); none: every row creates a document. */
  matchBy?: unknown
  /** Reference field → the field of the referenced type its cells name (e.g. { "author": "email" }); default: ids. */
  references?: unknown
  /** Locale of localized fields mapped without one (default: the project's default locale). */
  lang?: unknown
  publish?: unknown
  dryRun?: boolean
  skipErrors?: unknown
}

export interface CsvColumn { column: string; field: string | null; auto: boolean }
export interface CsvImportReport extends Omit<UpsertReport, 'rows'> {
  columns: CsvColumn[]
  total: number
  rows: { row: number; id: string | null; action: 'create' | 'update' | 'error'; key: string | number | null; errors?: { column?: string; field?: string; code: string; message: string; hint?: string }[] }[]
  /** The first rows as documents (dry runs). */
  preview?: Obj[]
}

const bad = (message: string, hint: string, details?: Obj) => new SepareError(400, 'csv_invalid', message, { hint, ...(details ? { details } : {}) })

/** The automatic target of a header: a field name or title (any case), "<field>.<locale>", "_id". */
export function autoTarget(t: TypeDef, header: string, locales: string[]): string | null {
  const h = header.trim()
  if (!h) return null
  if (h === '_id') return '_id'
  const lower = h.toLowerCase()
  const fields = (t.fields ?? []).filter((f) => f.hidden !== true && f.readOnly !== true && f.type !== 'message' && f.type !== 'inverse' && f.type !== 'rollup' && f.type !== 'formula')
  const loc = /^(.+?)(?:\.|\s*\()([a-z]{2,3}(?:[-_][A-Za-z0-9]{2,8})?)\)?$/.exec(h)
  if (loc) {
    const f = fields.find((x) => x.localized && (x.name.toLowerCase() === loc[1].toLowerCase() || String(x.title ?? '').toLowerCase() === loc[1].toLowerCase()))
    if (f && locales.includes(loc[2])) return `${f.name}.${loc[2]}`
  }
  const f = fields.find((x) => x.name.toLowerCase() === lower) ?? fields.find((x) => typeof x.title === 'string' && x.title.toLowerCase() === lower)
  return f ? f.name : null
}

/** One cell as a field value, or an error message. Empty cells are left out (an update keeps the stored value). */
function convert(f: FieldDef | MemberDef, raw: string, refs: (f: FieldDef | MemberDef, v: string) => unknown | { error: string }): unknown | { error: string } {
  let s = raw
  if (s.startsWith("'") && FORMULA.test(s.slice(1))) s = s.slice(1) // our own formula guard
  const prim = getFieldType(f.type)?.primitive
  if (f.type === 'reference') return refs(f, s)
  if (f.type === 'slug') return { _type: 'slug', current: s }
  if (f.type === 'user') return { _type: 'userRef', id: s }
  if (f.type === 'date') return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : { error: `"${s}" is not a date (YYYY-MM-DD)` }
  if (f.type === 'datetime') { const t = Date.parse(s); return Number.isNaN(t) ? { error: `"${s}" is not a date and time (ISO 8601)` } : new Date(t).toISOString() }
  if (prim === 'number') { const n = Number(s.replace(/\s/g, '').replace(/,(\d+)$/, '.$1')); return Number.isFinite(n) ? n : { error: `"${s}" is not a number` } }
  if (prim === 'boolean') {
    const v = s.toLowerCase()
    if (['true', 'yes', 'y', '1', 'x'].includes(v)) return true
    if (['false', 'no', 'n', '0'].includes(v)) return false
    return { error: `"${s}" is not yes or no (true, false, yes, no, 1, 0)` }
  }
  if (f.type === 'array') {
    if (/^\s*\[/.test(s)) { try { return JSON.parse(s) } catch { return { error: 'Invalid JSON list' } } }
    const of = f.of ?? []
    const parts = s.split(';').map((x) => x.trim()).filter(Boolean)
    if (of.length && of.every((m) => m.type === 'reference')) {
      const out: unknown[] = []
      for (const p of parts) { const r = refs(of[0], p); if (isObj(r) && 'error' in r) return r; out.push(r) }
      return out
    }
    if (of.length && of.every((m) => getFieldType(m.type)?.primitive)) {
      const out: unknown[] = []
      for (const p of parts) { const r = convert(of[0], p, refs); if (isObj(r) && 'error' in r) return r; out.push(r) }
      return out
    }
    return s // Portable Text and other lists: the write pipeline reads Markdown and plain text
  }
  if (prim) return s
  if (/^\s*[{[]/.test(s)) { try { return JSON.parse(s) } catch { return { error: 'Invalid JSON' } } }
  return s
}

/** Import CSV text into a document type. */
export function importCsv(app: App, ctx: Ctx, input: CsvImportInput): CsvImportReport {
  const t = upsertType(app, ctx, input.type)
  if (typeof input.csv !== 'string' || !input.csv.trim()) throw bad('csv is empty', 'Send { "csv": "<the file\'s text>" } with a header row first')
  const table = parseCsv(input.csv)
  const header = (table[0] ?? []).map((h) => h.trim())
  const data = table.slice(1)
  if (!header.length || !data.length) throw bad('The CSV needs a header row and at least one data row', 'The first row names the columns, e.g. email,name,company')
  if (data.length > IMPORT_LIMIT) throw new SepareError(413, 'too_large', `At most ${IMPORT_LIMIT} rows per import, got ${data.length}`, { hint: `Split the file into parts of ${IMPORT_LIMIT} rows` })
  const locales = (ctx.project.settings.i18n.languages ?? []).map((l) => l.id)
  const lang = typeof input.lang === 'string' && input.lang ? input.lang : ctx.project.settings.i18n.defaultLanguage
  if (locales.length && !locales.includes(lang)) throw bad(`Unknown locale "${lang}"`, `Locales of this project: ${locales.join(', ')}`)
  const byName = new Map((t.fields ?? []).map((f) => [f.name, f]))
  const fieldHint = `Fields: ${(t.fields ?? []).filter((f) => f.hidden !== true && f.readOnly !== true).map((f) => f.name).join(', ')}`

  // 1. Columns → targets.
  if (input.mapping !== undefined && input.mapping !== null && !isObj(input.mapping)) throw bad('mapping must be an object of column → field', `For example { "E-mail": "email", "Notes": null }. ${fieldHint}`)
  const given = (input.mapping ?? {}) as Obj
  for (const k of Object.keys(given)) if (!header.includes(k)) throw bad(`mapping names a column the CSV does not have: "${k}"`, `Columns: ${header.join(', ')}`, { column: k })
  const columns: CsvColumn[] = header.map((h) => {
    if (h in given) return { column: h, field: given[h] === null || given[h] === '' ? null : String(given[h]), auto: false }
    return { column: h, field: autoTarget(t, h, locales), auto: true }
  })
  const targets = new Set<string>()
  for (const c of columns) {
    if (!c.field) continue
    if (targets.has(c.field)) throw bad(`Two columns go to ${c.field}`, 'Map each field from one column; set the other to null', { field: c.field })
    targets.add(c.field)
    if (c.field === '_id') continue
    const [name, locale] = c.field.split('.')
    const f = byName.get(name)
    if (!f || f.hidden === true || f.type === 'message' || f.type === 'inverse' || f.type === 'rollup' || f.type === 'formula') throw bad(`Column "${c.column}" goes to "${c.field}", which is not a field of ${t.name}`, fieldHint, { column: c.column })
    if (f.readOnly === true) throw bad(`${f.name} is read-only`, 'Skip the column (null in mapping)', { column: c.column })
    if (locale !== undefined && (!f.localized || (locales.length && !locales.includes(locale)))) throw bad(`"${c.field}": ${f.localized ? `unknown locale ${locale}` : `${f.name} is not localized`}`, f.localized ? `Locales: ${locales.join(', ')}` : `Map the column to ${f.name}`, { column: c.column })
  }
  if (![...targets].some((x) => x !== '_id')) throw bad('No column maps to a field', `Name the columns after fields, or send mapping. ${fieldHint}`, { columns: header })
  const matchBy = input.matchBy === undefined || input.matchBy === null || input.matchBy === '' ? null : String(input.matchBy)
  if (matchBy && !targets.has(matchBy)) throw bad(`No column maps to the match field ${matchBy}`, 'Map a column to it, or leave matchBy out to create every row', { matchBy })

  // 2. References: by id, or by a field of the referenced type.
  if (input.references !== undefined && input.references !== null && !isObj(input.references)) throw bad('references must be an object of field → match field', 'For example { "author": "email" }')
  const refBy = (input.references ?? {}) as Obj
  const lookups = new Map<string, Map<string, string[]>>()
  const raw = app.store.load(ctx.ds)
  const refsFor = (fieldName: string) => (m: FieldDef | MemberDef, v: string): unknown | { error: string } => {
    const types = (m.to ?? []).map((x) => x.type)
    const by = refBy[fieldName]
    if (typeof by === 'string' && by && by !== '_id') {
      const key = `${fieldName}\0${by}`
      let idx = lookups.get(key)
      if (!idx) lookups.set(key, (idx = lookupByField(app, ctx, types, by)))
      const n = Number(v)
      const ids = idx.get(JSON.stringify(v)) ?? (v.trim() !== '' && Number.isFinite(n) ? idx.get(JSON.stringify(n)) : undefined) ?? []
      if (!ids.length) return { error: `No ${types.join(' or ')} has ${by} "${v}"` }
      if (ids.length > 1) return { error: `${ids.length} documents have ${by} "${v}"` }
      return { _type: 'reference', _ref: ids[0] }
    }
    const id = v.replace(/^drafts\./, '')
    const d = raw.get(id) ?? raw.get(`drafts.${id}`)
    if (!d || !types.includes(d._type) || !app.content.canRead(ctx, d)) return { error: `No ${types.join(' or ')} with id "${v}"`, hint: `Name the referenced documents by a field instead: references: { "${fieldName}": "<field>" }` } as { error: string }
    return { _type: 'reference', _ref: id }
  }

  // 3. Rows → documents.
  const docs: Obj[] = []
  const rowErrors = new Map<number, NonNullable<CsvImportReport['rows'][number]['errors']>>()
  data.forEach((cells, i) => {
    const doc: Obj = {}
    for (const [j, c] of columns.entries()) {
      if (!c.field) continue
      const cell = (cells[j] ?? '').trim()
      if (!cell) continue
      if (c.field === '_id') { doc._id = cell; continue }
      const [name, locale] = c.field.split('.')
      const f = byName.get(name)!
      const v = convert(f, cell, refsFor(name))
      if (isObj(v) && 'error' in v) {
        const list = rowErrors.get(i) ?? []
        list.push({ column: c.column, field: name, code: 'csv_cell_invalid', message: `${c.column}: ${v.error}`, ...(typeof (v as Obj).hint === 'string' ? { hint: String((v as Obj).hint) } : {}) })
        rowErrors.set(i, list)
        continue
      }
      doc[f.localized ? `${name}.${locale ?? lang}` : name] = v
    }
    docs.push(doc)
  })

  // 4. Rows with conversion errors are not written; the others go through upsert (validation per document).
  const okIdx = docs.map((_, i) => i).filter((i) => !rowErrors.has(i))
  const publish = input.publish === true
  const skipErrors = input.skipErrors === true
  let up: UpsertReport | null = null
  if (okIdx.length) {
    try {
      up = upsertDocuments(app, ctx, { type: t.name, matchBy, documents: okIdx.map((i) => docs[i]), publish, dryRun: input.dryRun || (rowErrors.size > 0 && !skipErrors), skipErrors })
    } catch (e) {
      if (!(e instanceof SepareError) || e.code !== 'upsert_failed') throw e
      // Every row's errors in one answer (same shape as a dry run), as a 422.
      const r = upsertDocuments(app, ctx, { type: t.name, matchBy, documents: okIdx.map((i) => docs[i]), publish, dryRun: true })
      throw new SepareError(422, 'csv_import_failed', e.message.replace('documents have', 'rows have'), { details: report(r, true).rows.filter((x) => x.action === 'error'), hint: 'Fix the listed rows, or send skipErrors: true to import the others. dryRun: true checks a file without writing' })
    }
  }
  if (rowErrors.size && !skipErrors && !input.dryRun) {
    const first = [...rowErrors.entries()][0]
    throw new SepareError(422, 'csv_import_failed', `${rowErrors.size} of ${data.length} rows have errors; nothing was imported (first: row ${first[0] + 2}: ${first[1][0].message})`, {
      details: report(up, true).rows.filter((x) => x.action === 'error'), hint: 'Fix the listed rows, or send skipErrors: true to import the others. dryRun: true checks a file without writing',
    })
  }
  return report(up, !!input.dryRun)

  function report(u: UpsertReport | null, dryRun: boolean): CsvImportReport {
    const rows: CsvImportReport['rows'] = data.map((_, i) => {
      const own = rowErrors.get(i)
      if (own) return { row: i + 2, id: null, action: 'error' as const, key: null, errors: own }
      const r = u?.rows[okIdx.indexOf(i)]
      return { row: i + 2, id: r?.id ?? null, action: r?.action ?? 'error', key: r?.key ?? null, ...(r?.errors ? { errors: r.errors.map(({ index: _i, ...e }) => ({ ...e, ...(e.path ? { field: e.path } : {}) })) } : {}) }
    })
    const failed = rows.filter((r) => r.action === 'error').length
    return {
      dryRun, type: t.name, matchBy, columns, total: data.length, created: dryRun || !u ? rows.filter((r) => r.action === 'create').length : u.created,
      updated: dryRun || !u ? rows.filter((r) => r.action === 'update').length : u.updated, failed, published: publish, transactionId: dryRun ? null : u?.transactionId ?? null, rows,
      ...(dryRun ? { preview: docs.slice(0, PREVIEW_ROWS) } : {}),
    }
  }
}
