// TES-488: create or update documents matched by a unique field (an email, a code, a slug). The base for CSV imports
// (src/dataops/csv.ts), the HTTP route `POST /p/:pid/:ver/data/upsert/:dataset`, the MCP tool `upsert_documents` and
// the automation step `content.upsert`. Every write goes through ContentService actions with the caller's access:
// a match is edited (its draft, then published when asked), no match is created. The match field must declare
// `validation: { unique: true }` (slugs are unique by default), so the schema, not this module, keeps it unique.
// TES-669: "the same document" is what the unique rule calls a duplicate (ContentValidation.uniqueMatches): the value as
// the write stores it (normalized by its field type, nothing else: no trimming here), among the documents of the same
// language (`_lang`), a shared site (`_sites`) and never a template. A document of another language or site with the
// same slug is another document, so the input is created next to it.
//   1. Plan: find each document's match among the documents of the type the caller may read (drafts and published).
//   2. Check: one dry run of every action collects the validation of each document (no write).
//   3. Write: one transaction for the documents without errors (all of them, or none unless skipErrors).
import type { App } from '../server/context.ts'
import type { Action, Ctx } from './service.ts'
import type { FieldDef, TypeDef } from '../schema/types.ts'
import { SepareError, forbidden } from '../lib/errors.ts'
import { can, assertCan } from '../auth/permissions.ts'
import { clone, isObj, type Obj } from '../lib/json.ts'
import { BASE_DOC_ID, baseOf } from '../lib/names.ts'
import { normalizeDocument } from './normalize.ts'
import { sameUniqueScope } from './validation.ts'
import { isDocI18n, isSiteScoped, normalizeSystemFields } from '../schema/i18n.ts'
import { siteIds } from './i18n.ts'
import { refusesUnknownFields } from './write.ts' // TES-709
import type { AgentTag } from '../store/types.ts'

export const UPSERT_LIMIT = 1000

/** One document of an upsert batch: its fields (no _type; `_id` only used when it creates). */
export type UpsertInput = Obj

export interface UpsertRowError { index: number; code: string; message: string; path?: string; hint?: string }
export interface UpsertRow {
  index: number
  /** The document id: the match, or the new document's id. */
  id: string | null
  action: 'create' | 'update' | 'error'
  /** The match value. */
  key: string | number | null
  errors?: UpsertRowError[]
  /** TES-744: Markdown the write stored as text (`markdown_flattened`: a table, an image, raw HTML …); TES-750: datetimes read in the server's zone (`datetime_without_zone`). */
  warnings?: UpsertRowError[]
}
export interface UpsertReport {
  dryRun: boolean
  type: string
  matchBy: string | null
  created: number
  updated: number
  failed: number
  published: boolean
  transactionId: string | null
  rows: UpsertRow[]
}

export interface UpsertOptions {
  type: string
  /** The unique field documents are matched by; null or undefined creates every document. */
  matchBy?: string | null
  documents: UpsertInput[]
  publish?: boolean
  dryRun?: boolean
  /** Write the documents without errors and report the others (default: any error writes nothing). */
  skipErrors?: boolean
  /** Ids of new documents (index → id); default: the input's `_id`, else a generated id. */
  newId?: (index: number) => string | undefined
  /** Content transaction id (automation steps: idempotent retries). */
  transactionId?: string
  /** Agent tag of automation writes. */
  agent?: AgentTag
}

const rulesOf = (f: FieldDef): Obj[] => {
  const v = f.validation as unknown
  return (v == null ? [] : Array.isArray(v) ? v : [v]).filter(isObj)
}

/** The unique field a batch is matched by, or 422 naming what is missing. */
export function uniqueField(t: TypeDef, name: unknown): FieldDef {
  const fields = (t.fields ?? []).filter((f) => f.hidden !== true)
  const candidates = fields.filter((f) => isUniqueField(f)).map((f) => f.name)
  const hint = candidates.length ? `Unique fields of ${t.name}: ${candidates.join(', ')}` : `${t.name} has no unique field: add "validation": { "unique": true } to a text, email or number field (slugs are unique by default)`
  if (typeof name !== 'string' || !name) throw new SepareError(422, 'upsert_field_not_unique', 'matchBy must name a unique field of the type', { hint })
  const f = (t.fields ?? []).find((x) => x.name === name)
  if (!f) throw new SepareError(422, 'upsert_field_not_unique', `"${t.name}" has no field "${name}"`, { hint })
  if (!isUniqueField(f)) throw new SepareError(422, 'upsert_field_not_unique', `"${name}" is not a unique field of ${t.name}, so it cannot identify one document`, { details: { field: name }, hint: `Add "validation": { "unique": true } to the field (schema), or match by another field. ${hint}` })
  return f
}

/** A top-level scalar field whose values are unique per type: `unique: true`, or a slug (unique unless `unique: false`). */
export function isUniqueField(f: FieldDef): boolean {
  if (f.localized) return false
  const rules = rulesOf(f)
  if (f.type === 'slug') return !rules.some((r) => r.unique === false)
  return ['string', 'text', 'email', 'url', 'number', 'phone'].includes(f.type) && rules.some((r) => r.unique === true)
}

/** The comparable value of the match field in a stored (normalized) document (slugs: `current`); blank is no value. */
export function matchValue(f: FieldDef, v: unknown): string | number | null {
  if (f.type === 'slug') v = isObj(v) ? v.current : v
  if (typeof v === 'string') return v.trim() ? v : null
  if (typeof v === 'number' && Number.isFinite(v)) return v
  return null
}

/** Where the unique rule finds the match value in a document (validation's path). */
const matchPath = (f: FieldDef) => (f.type === 'slug' ? `${f.name}.current` : f.name)

/** The system fields of an input that say which document it is: its language and its sites (set when it is created). */
const SCOPE_KEYS = ['_lang', '_sites'] as const

/**
 * An input as the unique rule would see the document it becomes: its match value normalized like a write (an email
 * loses surrounding spaces, "5" in a number field is 5, a slug string is `{ current }`), with its language and sites.
 */
function scopeOf(app: App, ctx: Ctx, t: TypeDef, f: FieldDef, input: Obj): { key: string | number | null; self: Obj } {
  const self: Obj = { _type: t.name, [f.name]: clone(input[f.name]) }
  for (const k of SCOPE_KEYS) if (input[k] !== undefined && input[k] !== null) self[k] = clone(input[k])
  normalizeSystemFields(self, t, { defaultLocale: ctx.project.settings.i18n.defaultLanguage, sites: siteIds(ctx.project.settings) })
  normalizeDocument(self, app.content.normalizeCtx(ctx.project))
  return { key: matchValue(f, self[f.name]), self }
}

/** The base ids of the documents the caller may read that the unique rule calls a duplicate of `self` (TES-669). */
function matchesOf(app: App, ctx: Ctx, t: TypeDef, f: FieldDef, key: string | number, self: Obj): string[] {
  const ids = new Set<string>()
  for (const d of app.content.uniqueMatches(ctx.project, ctx.ds, t.name, matchPath(f), key, self)) {
    if (!d._id.startsWith('versions.') && app.content.canRead(ctx, d)) ids.add(baseOf(d._id))
  }
  return [...ids]
}

/**
 * Documents of `type` the caller may read, by the value of a field → base ids (drafts and published versions together),
 * for the reference lookups of the CSV import. Not the upsert match: a reference names a document of any language or
 * site, and a cell is compared without surrounding spaces.
 */
function referenceIndex(app: App, ctx: Ctx, type: string, f: FieldDef): Map<string, Set<string>> {
  const idx = new Map<string, Set<string>>()
  for (const d of app.content.view(ctx.ds, 'raw').byType(type)) {
    if (d._type !== type || d._id.startsWith('versions.') || !app.content.canRead(ctx, d)) continue
    const stored = matchValue(f, d[f.name])
    const v = typeof stored === 'string' ? stored.trim() : stored
    if (v === null) continue
    const k = JSON.stringify(v)
    let s = idx.get(k)
    if (!s) idx.set(k, (s = new Set()))
    s.add(baseOf(d._id))
  }
  return idx
}

/** The document type of an upsert, when the caller may read and write it (404 otherwise, like other routes). */
export function upsertType(app: App, ctx: Ctx, name: unknown): TypeDef {
  const t = typeof name === 'string' ? app.schemas.get(ctx.project.id).get(name) : undefined
  if (!t || t.type !== 'document' || t.name.startsWith('separe.') || !app.content.canReadType(ctx, t.name) || !can(ctx.access, 'content:read', ctx.ds.name, t.name)) {
    throw new SepareError(404, 'not_found', `Type ${String(name)} not found`, { hint: 'Name a document type you may read and write (GET /v1/projects/<project>/schema or MCP get_schema lists them)' })
  }
  if (t.form) throw new SepareError(422, 'upsert_not_supported', `${t.name} is a form type; submissions arrive through its form`, { hint: 'Send submissions to the form endpoint (get_form shows it)' })
  assertCan(ctx.access, 'content:write', ctx.ds.name, t.name)
  if (t.singleton) throw new SepareError(422, 'upsert_not_supported', `${t.name} is a singleton`, { hint: 'Edit the singleton document itself (content.patch, edit_document)' })
  return t
}

/** The edit patch of an update: `set` of the given fields (CSV's "field.locale" paths get their parent first). */
function patchOf(input: Obj): { set: Obj; setIfMissing?: Obj } {
  const set: Obj = {}
  const missing: Obj = {}
  for (const [k, v] of Object.entries(input)) {
    if (k.startsWith('_')) continue
    set[k] = v
    if (k.includes('.')) missing[k.split('.')[0]] = {}
  }
  return Object.keys(missing).length ? { set, setIfMissing: missing } : { set }
}

/** A new document's attributes: dotted paths ("title.en") become nested objects. */
function attributesOf(input: Obj): Obj {
  const out: Obj = {}
  for (const k of SCOPE_KEYS) if (input[k] !== undefined && input[k] !== null) out[k] = input[k] // TES-669: the document's language and sites
  for (const [k, v] of Object.entries(input)) {
    if (k.startsWith('_')) continue
    if (!k.includes('.')) { out[k] = v; continue }
    const [head, ...rest] = k.split('.')
    let cur = (out[head] = isObj(out[head]) ? out[head] : {}) as Obj
    for (const p of rest.slice(0, -1)) cur = (cur[p] = isObj(cur[p]) ? cur[p] : {}) as Obj
    cur[rest[rest.length - 1]] = v
  }
  return out
}

/** Create or update a batch of documents of one type, matched by a unique field. */
export function upsertDocuments(app: App, ctx: Ctx, o: UpsertOptions): UpsertReport {
  const t = upsertType(app, ctx, o.type)
  if (!Array.isArray(o.documents) || !o.documents.length) throw new SepareError(400, 'bad_request', 'documents must be a non-empty list', { hint: 'Body: { "type", "matchBy", "documents": [{ "email": "ada@example.com", "name": "Ada" }] }' })
  if (o.documents.length > UPSERT_LIMIT) throw new SepareError(413, 'too_large', `At most ${UPSERT_LIMIT} documents per upsert, got ${o.documents.length}`, { hint: `Split the batch into requests of ${UPSERT_LIMIT}` })
  if (o.publish && !can(ctx.access, 'content:publish', ctx.ds.name, t.name)) throw forbidden('content:publish')
  const f = o.matchBy === undefined || o.matchBy === null || o.matchBy === '' ? null : uniqueField(t, o.matchBy)
  const raw = app.store.load(ctx.ds)
  const rows: UpsertRow[] = []
  const seen = new Map<string, { index: number; self: Obj }[]>()
  const defaultLocale = ctx.project.settings.i18n.defaultLanguage
  const scoped = [isDocI18n(t) ? '_lang' : '', isSiteScoped(t) ? '_sites' : ''].filter(Boolean)
  const planned: { row: UpsertRow; actions: Action[] }[] = []
  o.documents.forEach((input, index) => {
    const err = (code: string, message: string, extra: Partial<UpsertRowError> = {}) => rows.push({ index, id: null, action: 'error', key: null, errors: [{ index, code, message, ...extra }] })
    if (!isObj(input)) return err('bad_request', 'A document is an object of field values')
    if (input._type !== undefined && input._type !== t.name) return err('type_mismatch', `_type is ${JSON.stringify(input._type)}, not ${t.name}`, { path: '_type' })
    let key: string | number | null = null
    let match: string | null = null
    if (f) {
      const scope = scopeOf(app, ctx, t, f, input)
      key = scope.key
      if (key === null) return err('upsert_value_missing', `${f.name} is empty, so the document cannot be matched`, { path: f.name, hint: `Give each document a ${f.name}` })
      const k = JSON.stringify(key)
      const twin = seen.get(k)?.find((x) => sameUniqueScope(t, scope.self, x.self, defaultLocale))
      if (twin) return err('upsert_duplicate_in_batch', `${f.name} ${JSON.stringify(key)} is also in document ${twin.index + 1} of this batch`, { path: f.name, hint: `Each match value may appear once per batch${scoped.length ? ` (once per ${scoped.join(' and ')})` : ''}` })
      seen.set(k, [...(seen.get(k) ?? []), { index, self: scope.self }])
      const ids = matchesOf(app, ctx, t, f, key, scope.self)
      if (ids.length > 1) return err('upsert_ambiguous', `${ids.length} documents have ${f.name} ${JSON.stringify(key)}: ${ids.slice(0, 5).join(', ')}`, { path: f.name,
        hint: `${scoped.length ? `Name the document's ${scoped.join(' and ')} in the input when the documents differ by it; otherwise remove` : 'Remove'} the duplicates first (they predate the unique rule), then upsert again` })
      match = ids[0] ?? null
    }
    if (match) {
      const actions: Action[] = [{ actionType: 'edit', id: match, patch: patchOf(input) }]
      const row: UpsertRow = { index, id: match, action: 'update', key }
      rows.push(row); planned.push({ row, actions })
      return
    }
    const given = o.newId?.(index) ?? (typeof input._id === 'string' && input._id ? baseOf(input._id) : undefined)
    if (given !== undefined && !BASE_DOC_ID.test(given)) return err('invalid_id', `"${given}" is not a valid document id`, { path: '_id' })
    if (given && (raw.has(given) || raw.has(`drafts.${given}`)) && !(f && match)) return err('document_exists', `A document with id ${given} exists${f ? ` but its ${f.name} is not ${JSON.stringify(key)}` : ''}`, { path: '_id', hint: f ? `Leave _id out, or set ${f.name} to the document's value` : 'Leave _id out to create a new document' })
    const id = given ?? crypto.randomUUID()
    const row: UpsertRow = { index, id, action: 'create', key }
    rows.push(row); planned.push({ row, actions: [{ actionType: 'create', type: t.name, id, attributes: attributesOf(input) }] })
  })
  rows.sort((a, b) => a.index - b.index)

  // 2. Validation of every planned document in one dry run (no write; drafts report errors instead of failing).
  if (planned.length) {
    // TES-709: the commit below is strict, so an agent's fields the schema lacks are refused there: report them per row here.
    const check = app.content.actions(ctx, planned.flatMap((p) => p.actions), { dryRun: true, strict: false, agent: o.agent, refuseUnknownFields: refusesUnknownFields({ strict: true }) })
    const byId = new Map<string, { errors: unknown[] }>()
    for (const v of check.validation) if (!v.valid) byId.set(baseOf(v.id), v)
    // TES-744: Markdown that stayed text is reported per row (the write is valid, but the caller should know).
    const flat = new Map<string, UpsertRowError[]>()
    for (const v of check.validation) {
      for (const w of v.warnings as { path?: string; message?: string; code?: string; hint?: string }[]) {
        if (w.code !== 'markdown_flattened' && w.code !== 'datetime_without_zone') continue // TES-750
        flat.set(baseOf(v.id), [...(flat.get(baseOf(v.id)) ?? []), { index: -1, code: w.code, message: w.message ?? '', ...(w.path ? { path: w.path } : {}), ...(w.hint ? { hint: w.hint } : {}) }])
      }
    }
    for (const p of planned) {
      const fw = flat.get(p.row.id!)
      if (fw) p.row.warnings = fw.slice(0, 20).map((w) => ({ ...w, index: p.row.index }))
      const v = byId.get(p.row.id!)
      if (!v) continue
      p.row.action = 'error'
      p.row.errors = (v.errors as { path?: string; message?: string; code?: string; hint?: string }[]).slice(0, 20).map((e) => ({ index: p.row.index, code: e.code ?? 'validation_failed', message: e.message ?? 'Invalid value', ...(e.path ? { path: e.path } : {}), ...(e.code === 'field_not_in_schema' && e.hint ? { hint: e.hint } : {}) }))
    }
  }
  const ok = planned.filter((p) => p.row.action !== 'error')
  const failed = rows.filter((r) => r.action === 'error').length
  const report = (txId: string | null, dryRun: boolean): UpsertReport => ({
    dryRun, type: t.name, matchBy: f?.name ?? null, created: ok.filter((p) => p.row.action === 'create').length, updated: ok.filter((p) => p.row.action === 'update').length,
    failed, published: !!o.publish, transactionId: txId, rows,
  })
  if (o.dryRun) return report(null, true)
  if (failed && !o.skipErrors) {
    const first = rows.find((r) => r.action === 'error')!.errors![0]
    throw new SepareError(422, 'upsert_failed', `${failed} of ${rows.length} documents have errors; nothing was written (first: document ${first.index + 1}: ${first.message})`, {
      details: rows.filter((r) => r.action === 'error').flatMap((r) => r.errors!).slice(0, 200),
      hint: 'Fix the listed documents, or send skipErrors: true to write the others. dryRun: true checks a batch without writing',
    })
  }
  if (!ok.length) return report(null, false)
  const actions = ok.flatMap((p) => p.actions)
  if (o.publish) for (const p of ok) actions.push({ actionType: 'publish', id: p.row.id! })
  const r = app.content.actions(ctx, actions, { strict: true, transactionId: o.transactionId, agent: o.agent })
  return report(r.transactionId, false)
}

/** Documents of the types by the value of a field (for reference lookups of the CSV import). */
export function lookupByField(app: App, ctx: Ctx, typeNames: string[], field: string): Map<string, string[]> {
  const out = new Map<string, string[]>()
  const schema = app.schemas.get(ctx.project.id)
  for (const name of typeNames) {
    const t = schema.get(name)
    const f = t?.fields?.find((x) => x.name === field)
    if (!t || !f || !app.content.canReadType(ctx, t.name) || !can(ctx.access, 'content:read', ctx.ds.name, t.name)) continue
    for (const [k, ids] of referenceIndex(app, ctx, t.name, f)) out.set(k, [...(out.get(k) ?? []), ...ids])
  }
  return out
}
