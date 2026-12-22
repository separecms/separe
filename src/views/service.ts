// 0.54 (N, TES-448): saved database views of a document type (Notion-style table and board views; C14 and TES-522:
// list and gallery views too, and the desk's document list of every type reads its rows here).
// A view is { id, type, name, kind: table | board | list | gallery | calendar | timeline | map | chart | record, columns, sort,
// filter, groupBy, cover, cardSize, date, endDate, geo, chart } (TES-522: the later layouts are described in
// src/views/layouts.ts; the database header belongs to the type, src/views/header.ts). Its rows are built here as
// GROQ-lite and run through the normal query path (ContentService.query → viewFor), so the caller's dataset scope, type
// scopes (C15 types) and the private-type rules apply exactly as to any query. The only post-processing is the
// publication status (`status` / `_status`, which needs both versions of a document) and paging.
// Fields: a schema field path ("status", "seo.title") or a built-in (_updatedAt, _createdAt, _id, status/_status).
// Stored in saved_views as kind `documents`
// (src/views/store.ts, saved.ts). Routes: src/server/routes/saved-views.ts (save, list, delete) and views.ts (rows); MCP:
// src/mcp/tools/views.ts; docs: docs/guides/notion-style-pages/database-views.md#database-views.
import { assertNotAiDestroy } from '../ai/runtime/scope.ts' // TES-551 (security review)
import { isTemplate } from '../content/templates.ts' // TES-482 (N1)
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/service.ts'
import type { FieldDef, MemberDef, TypeDef } from '../schema/types.ts'
import type { SchemaIndex } from '../schema/builtins.ts'
import { getFieldType } from '../schema/fields/index.ts'
import { setting } from '../schema/fields/registry.ts'
import { listValues } from '../schema/fields/types/text.ts'
import { SepareError } from '../lib/errors.ts'
import { can, personOf, principalKey, assertCan } from '../auth/permissions.ts'
import { isObj } from '../lib/json.ts'
import { inverseFilter } from '../schema/inverse.ts' // TES-482
import { isComputedType } from '../schema/computed.ts' // TES-482 (N2)
import { editorOptions } from '../editor/expand.ts'
import { isDocI18n, isSiteScoped } from '../schema/i18n.ts' // TES-863: the Language and Sites columns
import { SavedViewStore, datasetScope, type StoredView as SavedRow } from './store.ts'
import { nestRows } from './nest.ts'
import { treeOptions } from '../tree/expand.ts'
import { filterCondition, filterOpsFor, sortableKind, type FilterKind, type FilterOp } from '../query/filter-ops.ts'
import { featuredImageField } from '../schema/featured.ts' // C14: a row's preview image
import { CARD_SIZES, FILTER_MODES, NO_COVER, NO_VALUE_OPS, VIEW_ID, VIEW_LAYOUTS, VIEW_LIMITS, VIEW_OPS, isGroup, type CardSize, type DocumentView, type FilterMode, type LinkedConfig, type ViewCondition, type ViewConfig, type ViewFilter, type ViewGroup, type ViewKind, type ViewOp, type ViewRow, type ViewRows, type ViewSort } from './types.ts'
import { ME, PAGE, dayStart, isPeriod, isRelativeDay, localToday, periodRange, relativeDay } from './relative.ts'
import { CHART_TYPES, DATED_LAYOUTS, BULK_LAYOUTS, DAY, LAYOUT_KEYS, LAYOUT_LIMITS, chartBuckets, chartValues, dayCount, overlaps, pointOf, rangeSpan, rowSpan, timeZone,
  type ChartKind, type ChartType, type ViewChart, type ViewChartData, type ViewHeader } from './layouts.ts' // TES-522
import { DatabaseHeaders } from './header.ts' // TES-522 (0.77): the database header of a type
import { search, RANK_CAP, RANK_CAP_SORTED } from '../search/service.ts' // TES-432: the desk's search
import { isIndexedType } from '../search/extract.ts'
import { people, seesPeople } from '../content/people.ts' // TES-476
import { localizedText, titleField } from '../schema/title.ts'
import { offsetCursor, readOffsetCursor } from '../lib/cursor.ts' // TES-638
import { IDENT } from '../lib/names.ts'
import { bylineSubtitleExpr } from '../schema/byline.ts' // TES-569

/**
 * The Query builder's field kinds (src/query/filter-ops.ts), plus the publication status and,
 * TES-487, people (`user` fields: one person, or a list with `multiple`).
 */
type Kind = FilterKind | 'status' | 'person' | 'persons' | 'inverse'

/** A view field resolved against the type. */
interface Resolved {
  field: string
  kind: Kind
  /** GROQ-lite expression of the value (null for status, computed after the query). */
  expr: string | null
  /** Path for references (`path._ref`) and arrays of references (`path[]._ref`). */
  path?: string
  /** `options.list` values of a string field. */
  list?: { value: string | number; title: string }[]
  /** TES-482, inverse: the reference field this column is the other side of (computed; `expr` lists { _id, title }). */
  from?: { type: string; path: string; multiple?: boolean }
  /** TES-482 (N2): a rollup or a formula (computed; `expr` is its compiled expression). */
  computed?: 'rollup' | 'formula'
}

/**
 * Operators of a field: the Query builder's per kind; == and != for the status. TES-487: people take ==, != (one) or in (a list); dates also `within` a period.
 */
const opsOf = (r: Pick<Resolved, 'kind' | 'list'>): readonly ViewOp[] => {
  switch (r.kind) {
    case 'status': return ['==', '!=']
    case 'person': return ['==', '!=', 'defined', '!defined']
    case 'persons': return ['in', '!in', 'defined', '!defined']
    case 'inverse': return ['in', 'defined', '!defined'] // TES-482
    case 'date': case 'datetime': return [...filterOpsFor({ kind: r.kind }), 'within']
    default: return filterOpsFor({ kind: r.kind, list: r.list?.length ? r.list : undefined })
  }
}
/** TES-482: an inverse relation sorts by how many documents it lists. */
const sortable = (kind: Kind) => kind === 'inverse' || (kind !== 'status' && kind !== 'person' && kind !== 'persons' && sortableKind(kind))
/** The value of "@me" for a caller who is nobody (a project token): matches no stored person. */
const NOBODY = '@nobody'
const STATUSES = ['draft', 'changed', 'published'] as const
const DEFAULT_ID = /^default\.([a-z][a-zA-Z0-9]{0,63})\.(table|board)$/
const str = (s: string) => JSON.stringify(s)
/** C14: parameter names of the rows query that a request's `params` cannot set (TES-522: $page is "@page"). */
const RESERVED_PARAM = /^(type|lang|ids|page|v\d+)$/
/** TES-522: the field kinds "@page" (the page a linked view sits in) applies to. */
const PAGE_KINDS: readonly Kind[] = ['reference', 'references', 'inverse']
const PAGE_HINT = 'Pass page: the id of the page the linked view sits in (POST …/views/<id>/rows { "page": "<document id>" }; MCP query_view { id, page })'
/** TES-522: 400 for a view whose filters use "@page" when the rows are read without a page. */
const needsPage = (field: string) => new SepareError(400, 'view_needs_page', `This view filters ${field} by "@page" (this page), so it has rows only inside a page`, { details: { field }, hint: PAGE_HINT })
const LAYOUT_HINT = 'table: rows with columns; board: cards grouped by a field (groupBy); list: compact rows, the title plus a few properties (columns); gallery: cards with a cover image (cover, cardSize); ' +
  'calendar: documents on a date field (date); timeline: bars from date to endDate; map: pins of a geopoint field (geo); chart: a count or sum grouped by a field (chart: { by, sum?, type? }); record: a form of the fields in columns that creates one document'
const VIEW_KEYS = 'type, name, kind, columns, sort, filter, groupBy, groupOrder, nested, cover, cardSize, date, endDate, geo, chart, template, position, personal, dryRun'
const BODY_HINT = 'Body: { "type", "name", "kind": "table" | "board" | "list" | "gallery" | "calendar" | "timeline" | "map" | "chart" | "record", "columns"?, "sort"?, "filter"?, "groupBy"?, "cover"?, "cardSize"?, "date"?, "endDate"?, "geo"?, "chart"? }'
/** TES-522 (0.77): where the database header went (it was a key of each view). */
const HEADER_MOVED = 'The cover and description belong to the type: PATCH /v1/projects/<id>/datasets/<dataset>/types/<type>/header { "cover"?, "description"? } (MCP: call_api)'
/** TES-522: fields a form never fills in: the page tree's and the page editor's own (as the Studio's form fields). */
const RECORD_SKIP = ['parent', 'order', 'icon']
/** TES-522: the kinds a chart can group by, and how it reads them (numbers only with options.list). */
const CHART_BY: Partial<Record<Kind, ChartKind>> = { string: 'value', number: 'value', boolean: 'boolean', reference: 'reference', references: 'references', strings: 'values', date: 'month', datetime: 'month', status: 'status' }

/**
 * TES-482 (N2): the rows queries carry the compiled expressions of computed columns, filters and sorts (each at most
 * COMPILED_MAX characters, up to 50 columns), so they may be longer than a caller's query; the evaluation budget
 * still bounds them.
 */
const OWN_QUERY = { maxLength: 400_000 }

/** 422 view_invalid at a path of the view, with a hint. */
const invalid = (path: string, message: string, hint: string) => new SepareError(422, 'view_invalid', message, { details: { path }, hint })

export interface ViewInput {
  type?: unknown; name?: unknown; kind?: unknown; columns?: unknown; sort?: unknown; filter?: unknown; groupBy?: unknown; groupOrder?: unknown; nested?: unknown; position?: unknown
  /** TES-522, gallery views: the cover image field ("none": no images) and the card size. */
  cover?: unknown; cardSize?: unknown
  /** TES-522: calendar and timeline date fields, a map's geopoint field and a chart. */
  date?: unknown; endDate?: unknown; geo?: unknown; chart?: unknown
  /** TES-487: save as a personal view (only the caller sees it; content:read is enough). */
  personal?: unknown
  /** TES-482 (N1): the template the view's New starts from. */
  template?: unknown
}

export interface RowsOptions {
  cursor?: string | null
  limit?: number
  perspective?: 'drafts' | 'published'
  /** Board views: only the rows of this group (null = rows without a value). Leave out for every row. */
  group?: unknown
  /** Locale of localized fields in filters and sorting (default: the project's default locale). */
  lang?: string
  /** An unsaved definition to run instead of the stored one (same rules as save). */
  view?: ViewInput
  /** Nested table views: pages whose sub-pages show ("all": every page), and pages whose sub-pages stay hidden. */
  expand?: string[] | 'all'
  collapse?: string[]
  /**
   * C14: an extra GROQ-lite filter ANDed with the view's filters (the desk's search, structure filter, site, language,
   * visibility and date filters). It runs as the caller, like any query, so it cannot reach more than /query can.
   */
  where?: string
  /**
   * TES-432: full-text search (src/search/service.ts): only the rows that match the words, ranked by relevance when the
   * view has no sort of its own (at most the best 1000 matches), each with its highlights.
   */
  search?: string
  /** C14: parameters for `where` and `meta` ($name); `type`, `lang`, `ids` and `v<n>` are the view's own. */
  params?: Record<string, unknown>
  /** C14: extra values per row, `{ key: GROQ-lite expression }`, returned as `row.meta` (e.g. `{ "lang": "_lang" }`). */
  meta?: Record<string, string>
  /**
   * TES-522, calendar and timeline views: only documents on these days (YYYY-MM-DD, inclusive; at most 400 days) in the
   * time zone `tz` (default: the project's). Left out: every document with a date.
   */
  range?: { from?: unknown; to?: unknown; tz?: unknown }
  /**
   * TES-522: the page a linked view sits in (a document id): "@page" in the filters is this page. The caller must be
   * able to read the page (404 otherwise, as for a page that does not exist).
   */
  page?: unknown
  /**
   * TES-522, with `page`: the `_key` of the page's `databaseView` block whose own filters and sort apply, read from the
   * page as the caller reads it (the block must show this view).
   */
  block?: unknown
  /** TES-522: a linked view's own filters and sort ({ filter?, sort?, filterMode? }), when not read from `block`. */
  linked?: unknown
}

/** A stored database view: the row of saved_views (kind documents) with its type and layout. */
type StoredView = Pick<SavedRow<ViewConfig>, 'id' | 'name' | 'config' | 'position' | 'owner' | 'createdBy' | 'createdAt' | 'updatedBy' | 'updatedAt'> & { type: string; layout: ViewKind }
const stored = (v: SavedRow<ViewConfig>): StoredView => ({ ...v, type: v.type ?? '', layout: (VIEW_LAYOUTS as readonly unknown[]).includes(v.layout) ? v.layout as ViewKind : 'table' })

export class ViewService {
  app: App
  store: SavedViewStore
  /** TES-522 (0.77): the database header of each type (src/views/header.ts). */
  headers: DatabaseHeaders
  constructor(app: App) {
    this.app = app
    this.store = new SavedViewStore(app.admin.db)
    this.headers = new DatabaseHeaders(this)
  }

  schema(ctx: Ctx): SchemaIndex { return this.app.schemas.get(ctx.project.id) }

  /**
   * The document type a view is for, when the caller may read it; 404 otherwise (whether it exists or not, so type
   * scopes and private types do not leak names).
   */
  type(ctx: Ctx, name: unknown, path = 'type'): TypeDef {
    const schema = this.schema(ctx)
    const types = () => schema.documentTypes().filter((t) => this.app.content.canReadType(ctx, t.name) && can(ctx.access, 'content:read', ctx.ds.name, t.name)).map((t) => t.name)
    if (typeof name !== 'string' || !name) throw invalid(path, 'type is required', `Name a document type: ${types().slice(0, 20).join(', ') || 'none you can read'}`)
    const t = schema.get(name)
    if (!t || t.type !== 'document' || name.startsWith('separe.') || !this.app.content.canReadType(ctx, name) || !can(ctx.access, 'content:read', ctx.ds.name, name)) {
      throw new SepareError(404, 'not_found', `Type ${name} not found`, { hint: `Document types you can read: ${types().slice(0, 20).join(', ') || 'none'}` })
    }
    return t
  }

  // ------------------------------------------------------------------------------------------------ fields

  /** Resolve a view field against the type, or an error message. */
  resolve(schema: SchemaIndex, t: TypeDef, field: unknown): Resolved | string {
    if (typeof field !== 'string' || !field) return 'A field is a schema field path or a built-in (_updatedAt, _createdAt, _id, status; _lang for types translated per document, _sites for site-scoped types)'
    const own = (t.fields ?? []).find((f) => f.name === field.split('.')[0])
    // TES-482 (N2): a rollup or a formula: its expression, compiled once per schema version, filtered and sorted like a
    // stored value of its `returns` (a list from show_original: has a value or not).
    if (own && isComputedType(own.type) && field === own.name) {
      if (typeof own.groq !== 'string') return `"${field}" is a ${own.type} that does not compile (the schema check names the problem)`
      const returns = (own as { returns?: unknown }).returns
      const kind: Kind = returns === 'number' ? 'number' : returns === 'boolean' ? 'boolean' : returns === 'date' ? 'date' : returns === 'string' ? 'string' : 'other'
      return { field, kind, expr: own.groq, path: own.groq, computed: own.type as 'rollup' | 'formula' }
    }
    // TES-482: a computed inverse relation: the documents of the other type that point here, as { _id, title }.
    if (own?.type === 'inverse' && own.from && typeof own.groq === 'string' && field === own.name) {
      const src = schema.get(own.from.type)
      const title = src ? this.titleField(src) ?? ['name', 'label', 'heading'].find((n) => (src.fields ?? []).some((f) => f.name === n)) ?? null : null
      return { field, kind: 'inverse', expr: `${own.groq}{_id${title ? `, "title": ${title}` : ''}}`, path: own.groq, from: own.from }
    }
    if ((field === 'status' && !own) || field === '_status') return { field, kind: 'status', expr: null }
    if (field === '_updatedAt' || field === '_createdAt') return { field, kind: 'datetime', expr: field }
    if (field === '_id') return { field, kind: 'string', expr: '_id' }
    // TES-863: a document's language (types translated per document) and its sites (site-scoped types), as columns.
    if (field === '_lang' && isDocI18n(t)) return { field, kind: 'string', expr: '_lang' }
    if (field === '_sites' && isSiteScoped(t)) return { field, kind: 'strings', expr: '_sites', path: '_sites' }
    const parts = field.split('.')
    if (parts.some((p) => !IDENT.test(p))) return `"${field}" is not a field path (names joined with dots, e.g. seo.title)`
    let fields: (FieldDef | MemberDef)[] | undefined = t.fields
    let def: FieldDef | MemberDef | undefined
    let localized = false
    for (const [i, p] of parts.entries()) {
      if (!fields) {
        if (def && ['slug', 'reference', 'image', 'file', 'link', 'geopoint'].includes(def.type)) { def = { type: 'string' } as MemberDef; continue } // slug.current, ref._ref, image.alt …
        return `"${parts.slice(0, i).join('.')}" has no field "${p}"`
      }
      def = fields.find((f) => 'name' in f && f.name === p)
      if (!def) return i === 0 ? `"${t.name}" has no field "${p}". Fields: ${(t.fields ?? []).map((f) => f.name).join(', ')}` : `"${parts.slice(0, i).join('.')}" has no field "${p}"`
      if (def.localized) localized = true
      fields = def.fields ?? (schema.get(def.type)?.type === 'object' ? schema.get(def.type)!.fields : undefined)
    }
    let path = field
    let kind = this.kindOf(def!)
    if (def!.type === 'slug' && parts.length === 1) { path = `${field}.current`; kind = 'string' }
    const expr = localized && kind !== 'other' ? `separe::locale(${path}, $lang)` : path
    if (localized && (kind === 'reference' || kind === 'references')) kind = 'other'
    const list = def!.type === 'string' || def!.type === 'number' ? listOf(def!) : undefined
    return { field, kind, expr, path, ...(list?.length ? { list } : {}) }
  }

  kindOf(f: FieldDef | MemberDef): Kind {
    if (f.type === 'reference') return 'reference'
    if (f.type === 'byline') return 'byline' // TES-569: people with roles; "includes" a person
    if (f.type === 'user') return setting(f, 'multiple') === true ? 'persons' : 'person' // TES-487
    if (f.type === 'date') return 'date'
    if (f.type === 'datetime') return 'datetime'
    if (f.type === 'image') return 'image'
    if (f.type === 'array') {
      const of = f.of ?? []
      if (of.length && of.every((m) => m.type === 'reference')) return 'references'
      if (of.length && of.every((m) => ['string', 'number'].includes(getFieldType(m.type)?.primitive ?? ''))) return 'strings'
      return 'other'
    }
    const prim = getFieldType(f.type)?.primitive
    if (prim === 'string') return 'string'
    if (prim === 'number') return 'number'
    if (prim === 'boolean') return 'boolean'
    return 'other'
  }

  // ------------------------------------------------------------------------------------------------ validation

  /**
   * A view definition checked against the schema: the normalized config, or 422 view_invalid naming the path.
   * TES-522 (review): `keep` is the stored view. Parts of it that come back unchanged (a column, a sort, a filter, the
   * group, the cover, a layout's field) are kept without a new check, so a view whose field the schema lost can still be
   * renamed or moved; the rows leave those parts out with a warning. New and changed parts are checked.
   */
  check(ctx: Ctx, input: ViewInput, keep?: Partial<ViewConfig>): { type: TypeDef; name: string; kind: ViewKind; config: ViewConfig } {
    const same = (a: unknown, b: unknown) => a !== undefined && JSON.stringify(a) === JSON.stringify(b)
    if (!isObj(input)) throw invalid('', 'A view is an object', BODY_HINT)
    const known = new Set(['type', 'name', 'kind', 'columns', 'sort', 'filter', 'groupBy', 'groupOrder', 'nested', 'cover', 'cardSize', 'date', 'endDate', 'geo', 'chart', 'template', 'position', 'dryRun', 'id', 'personal'])
    for (const k of Object.keys(input)) {
      if (k === 'header') throw invalid(k, 'A view has no header of its own: the database header belongs to the type, the same in every view', HEADER_MOVED)
      if (!known.has(k)) throw invalid(k, `Unknown view key "${k}"`, `Keys: ${VIEW_KEYS}`)
    }
    const t = this.type(ctx, input.type)
    const schema = this.schema(ctx)
    if (typeof input.name !== 'string' || !input.name.trim() || input.name.length > VIEW_LIMITS.name) throw invalid('name', `name must be 1–${VIEW_LIMITS.name} characters`, 'For example "All pages", "By status" or "My open tasks"')
    const kind = (input.kind ?? 'table') as ViewKind
    if (!(VIEW_LAYOUTS as readonly unknown[]).includes(kind)) throw invalid('kind', `kind must be one of ${VIEW_LAYOUTS.join(', ')}`, LAYOUT_HINT)
    const fieldErr = (path: string, err: string) => invalid(path, err, `Fields: ${this.fieldsHint(t)}`)

    const columns: string[] = []
    if (input.columns !== undefined && input.columns !== null) {
      if (!Array.isArray(input.columns) || input.columns.length > VIEW_LIMITS.columns) throw invalid('columns', `columns must be a list of at most ${VIEW_LIMITS.columns} fields`, `Fields: ${this.fieldsHint(t)}`)
      input.columns.forEach((c, i) => {
        if (typeof c === 'string' && keep?.columns?.includes(c) && !columns.includes(c)) { columns.push(c); return }
        const r = this.resolve(schema, t, c)
        if (typeof r === 'string') throw fieldErr(`columns[${i}]`, r)
        if (columns.includes(r.field)) throw invalid(`columns[${i}]`, `"${r.field}" is listed twice`, 'List each column once')
        columns.push(r.field)
      })
    }
    const sort: ViewSort[] = []
    if (input.sort !== undefined && input.sort !== null) {
      if (!Array.isArray(input.sort) || input.sort.length > VIEW_LIMITS.sort) throw invalid('sort', `sort must be a list of at most ${VIEW_LIMITS.sort} { field, dir }`, 'For example [{ "field": "_updatedAt", "dir": "desc" }]')
      input.sort.forEach((s, i) => {
        if (!isObj(s)) throw invalid(`sort[${i}]`, 'A sort is { field, dir: "asc" | "desc" }', 'For example { "field": "title", "dir": "asc" }')
        const kept = keep?.sort?.find((k) => k.field === s.field && k.dir === (s.dir ?? 'asc'))
        if (kept) { sort.push({ ...kept }); return }
        const r = this.resolve(schema, t, s.field)
        if (typeof r === 'string') throw fieldErr(`sort[${i}].field`, r)
        if (!sortable(r.kind)) throw invalid(`sort[${i}].field`, `"${r.field}" cannot be sorted (${r.kind === 'status' ? 'the publication status' : 'a list or an object'})`, 'Sort by a text, number, date or boolean field, _updatedAt or _createdAt')
        const dir = s.dir ?? 'asc'
        if (dir !== 'asc' && dir !== 'desc') throw invalid(`sort[${i}].dir`, 'dir must be "asc" or "desc"', 'asc: A→Z, oldest first; desc: Z→A, newest first')
        sort.push({ field: r.field, dir })
      })
    }
    const filter: ViewFilter[] = []
    if (input.filter !== undefined && input.filter !== null) {
      if (!Array.isArray(input.filter) || input.filter.length > VIEW_LIMITS.filter) throw invalid('filter', `filter must be a list of at most ${VIEW_LIMITS.filter} { field, op, value } or { any: [...] }`, 'For example [{ "field": "status", "op": "==", "value": "done" }]')
      const condition = (f: unknown, path: string, inGroup: boolean): ViewCondition => {
        if (!isObj(f)) throw invalid(path, 'A filter is { field, op, value? }', `Operators: ${VIEW_OPS.join(' ')}`)
        const r = this.resolve(schema, t, f.field)
        if (typeof r === 'string') throw fieldErr(`${path}.field`, r)
        if (inGroup && r.kind === 'status') throw invalid(`${path}.field`, 'The publication status cannot be inside an OR group', 'Filter the status in a row of its own')
        const op = f.op as ViewOp
        if (!(VIEW_OPS as readonly unknown[]).includes(op)) throw invalid(`${path}.op`, `Unknown operator ${JSON.stringify(f.op)}`, `Operators: ${VIEW_OPS.join(' ')}`)
        if (!opsOf(r).includes(op)) throw invalid(`${path}.op`, `"${op}" does not apply to ${r.field} (${r.kind})`, `Operators for ${r.field}: ${opsOf(r).join(' ')}`)
        if (NO_VALUE_OPS.includes(op)) return { field: r.field, op }
        return { field: r.field, op, value: this.filterValue(r, op, f.value, `${path}.value`) }
      }
      input.filter.forEach((f, i) => {
        if (keep?.filter?.some((k) => same(k, f))) { filter.push(f as ViewFilter); return }
        // TES-487: an OR group { any: [conditions] } (1 to 10, no groups inside, no publication status).
        if (isObj(f) && 'any' in f) {
          const any = f.any
          if (!Array.isArray(any) || any.length < 1 || any.length > VIEW_LIMITS.group) throw invalid(`filter[${i}].any`, `An OR group lists 1 to ${VIEW_LIMITS.group} conditions`, 'For example { "any": [{ "field": "priority", "op": "==", "value": "high" }, { "field": "owner", "op": "==", "value": "@me" }] }')
          if (Object.keys(f).length > 1) throw invalid(`filter[${i}]`, 'An OR group has only "any"', 'Put the conditions inside any')
          filter.push({ any: any.map((c, j) => {
            if (isObj(c) && 'any' in c) throw invalid(`filter[${i}].any[${j}]`, 'OR groups cannot nest', 'List conditions directly in any; the filter list itself is the AND')
            return condition(c, `filter[${i}].any[${j}]`, true)
          }) })
          return
        }
        filter.push(condition(f, `filter[${i}]`, false))
      })
    }
    let groupBy: string | null = null
    if (typeof input.groupBy === 'string' && input.groupBy && input.groupBy === keep?.groupBy) groupBy = input.groupBy
    else if (input.groupBy !== undefined && input.groupBy !== null && input.groupBy !== '') {
      const r = this.resolve(schema, t, input.groupBy)
      if (typeof r === 'string') throw fieldErr('groupBy', r)
      if (!this.groupable(r)) throw invalid('groupBy', `"${r.field}" cannot group a board`, `Group by a string field with options.list or a boolean field. Groupable here: ${this.groupableFields(t).join(', ') || 'none'}`)
      groupBy = r.field
    }
    if (kind === 'board' && !groupBy) throw invalid('groupBy', 'A board view needs groupBy', `Groupable fields of ${t.name}: ${this.groupableFields(t).join(', ') || 'none (add a string field with options.list or a boolean)'}`)
    if (input.nested !== undefined && input.nested !== null && typeof input.nested !== 'boolean') throw invalid('nested', 'nested must be true or false', 'true shows a table\'s rows as the page tree (sub-pages under their parent)')
    if (input.nested === true && !t.tree) throw invalid('nested', `"${t.name}" is not a tree type, so its pages have no sub-pages`, 'Leave nested out, or give the type tree: {} so its pages nest')
    const nested = input.nested === true
    if (input.personal !== undefined && input.personal !== null && typeof input.personal !== 'boolean') throw invalid('personal', 'personal must be true or false', 'true saves a view only you see; false (default) shares it with everyone who may read the type')
    // TES-522: a gallery's cover image field and card size (other layouts have no cards with images).
    let cover: string | undefined
    if (input.cover !== undefined && input.cover !== null && input.cover !== '') {
      if (kind !== 'gallery') throw invalid('cover', 'cover applies to gallery views', 'Leave cover out, or set kind: "gallery"')
      if (input.cover === NO_COVER) cover = NO_COVER
      else if (typeof input.cover === 'string' && input.cover === keep?.cover) cover = input.cover
      else {
        const r = this.resolve(schema, t, input.cover)
        if (typeof r === 'string') throw fieldErr('cover', r)
        if (r.kind !== 'image') throw invalid('cover', `"${r.field}" is not an image field`, `Image fields of ${t.name}: ${this.imageFields(t).join(', ') || 'none'}; or "none" for cards without images`)
        cover = r.field
      }
    }
    // The order of a board's columns: values of the group field (null: "No value"); other columns follow as usual.
    let groupOrder: (string | boolean | null)[] | undefined
    if (input.groupOrder !== undefined && input.groupOrder !== null && !(Array.isArray(input.groupOrder) && input.groupOrder.length === 0)) {
      if (kind !== 'board') throw invalid('groupOrder', 'groupOrder applies to board views', 'Leave groupOrder out, or set kind: "board"')
      if (!Array.isArray(input.groupOrder) || input.groupOrder.length > 200 || !input.groupOrder.every((v) => v === null || typeof v === 'boolean' || (typeof v === 'string' && v.length <= 200))) {
        throw invalid('groupOrder', 'groupOrder must be a list of up to 200 values of the group field', 'Example: "groupOrder": ["doing", "todo", "done", null] (null is the "No value" column)')
      }
      groupOrder = [...new Map(input.groupOrder.map((v) => [JSON.stringify(v), v as string | boolean | null])).values()]
    }
    let cardSize: CardSize | undefined
    if (input.cardSize !== undefined && input.cardSize !== null && input.cardSize !== '') {
      if (kind !== 'gallery') throw invalid('cardSize', 'cardSize applies to gallery views', 'Leave cardSize out, or set kind: "gallery"')
      if (!(CARD_SIZES as readonly unknown[]).includes(input.cardSize)) throw invalid('cardSize', `cardSize must be one of ${CARD_SIZES.join(', ')}`, 'medium is the default')
      cardSize = input.cardSize as CardSize
    }
    // TES-522: a record view fills in the fields in columns; the layouts' own keys.
    if (kind === 'record') columns.forEach((c, i) => { const why = this.recordField(t, c); if (why) throw invalid(`columns[${i}]`, why, `Fields a record view can fill in: ${this.recordFields(t).join(', ') || 'none'}`) })
    const more = this.layoutConfig(schema, t, kind, input, keep)
    // TES-482 (N1): the template the view's New starts from (a template of the type; kept as it is when unchanged).
    let template: string | undefined
    if (input.template !== undefined && input.template !== null && input.template !== '') {
      if (typeof input.template !== 'string') throw invalid('template', 'template must be the id of a template of the type', 'list_templates { type } lists them; null: the type\'s default template')
      const id = input.template.replace(/^drafts\./, '')
      if (id !== keep?.template) {
        const raw = this.app.store.load(ctx.ds)
        const d = raw.get(`drafts.${id}`) ?? raw.get(id)
        if (!d || !isTemplate(d) || d._type !== t.name || !this.app.content.canRead(ctx, d)) throw invalid('template', `"${id.slice(0, 80)}" is not a template of ${t.name}`, `list_templates { type: "${t.name}" } lists them; null: the type's default template`)
      }
      template = id
    }
    return { type: t, name: input.name.trim(), kind, config: { columns, sort, filter, ...(groupBy ? { groupBy } : {}), ...(groupOrder ? { groupOrder } : {}), ...(nested ? { nested } : {}), ...(cover ? { cover } : {}), ...(cardSize ? { cardSize } : {}), ...more, ...(template ? { template } : {}) } }
  }

  // ------------------------------------------------------------------------------------------------ TES-522 layouts

  /** The keys of the calendar, timeline, map and chart layouts, checked against the schema. */
  layoutConfig(schema: SchemaIndex, t: TypeDef, kind: ViewKind, input: ViewInput, keep?: Partial<ViewConfig>): Pick<ViewConfig, 'date' | 'endDate' | 'geo' | 'chart'> {
    const out: Pick<ViewConfig, 'date' | 'endDate' | 'geo' | 'chart'> = {}
    const given = (v: unknown) => v !== undefined && v !== null && v !== ''
    for (const k of Object.keys(LAYOUT_KEYS) as (keyof typeof LAYOUT_KEYS)[]) {
      if (given(input[k]) && !LAYOUT_KEYS[k].includes(kind)) throw invalid(k, `${k} applies to ${LAYOUT_KEYS[k].join(' and ')} views`, `Leave ${k} out, or set kind: "${LAYOUT_KEYS[k][0]}"`)
    }
    const own = (name: string) => (t.fields ?? []).find((f) => f.name === name && f.hidden !== true)
    const dateHint = () => `Date fields of ${t.name}: ${this.dateFields(t).join(', ') || 'none (add a date or datetime field)'}${kind === 'calendar' ? ', _createdAt, _updatedAt' : ''}`
    const dateField = (key: 'date' | 'endDate', v: unknown, builtins: boolean): string => {
      if (typeof v !== 'string' || !v) throw invalid(key, `${key} must name a date or datetime field`, dateHint())
      if (v === keep?.[key]) return v // unchanged: kept even when the schema lost it (the rows warn)
      if (builtins && (v === '_createdAt' || v === '_updatedAt')) return v
      const f = own(v)
      if (!f) throw invalid(key, `"${t.name}" has no top-level field "${v.slice(0, 80)}"`, dateHint())
      if (f.type !== 'date' && f.type !== 'datetime') throw invalid(key, `"${v}" is not a date or datetime field`, dateHint())
      if (f.localized) throw invalid(key, `"${v}" is translated per language, so a document has no single date`, dateHint())
      return v
    }
    if (kind === 'calendar' || kind === 'timeline') {
      if (!given(input.date)) throw invalid('date', `A ${kind} view needs date: the field documents sit on`, dateHint())
      out.date = dateField('date', input.date, kind === 'calendar')
      if (kind === 'timeline' && given(input.endDate)) {
        out.endDate = dateField('endDate', input.endDate, false)
        if (out.endDate === out.date) throw invalid('endDate', 'endDate must be another field than date', 'Leave endDate out for one-day bars')
      }
    }
    if (kind === 'map') {
      const hint = `Geopoint fields of ${t.name}: ${this.geoFields(t).join(', ') || 'none (add a geopoint field)'}`
      if (!given(input.geo)) throw invalid('geo', 'A map view needs geo: the geopoint field the pins show', hint)
      const f = typeof input.geo === 'string' ? own(input.geo) : undefined
      if (typeof input.geo === 'string' && input.geo === keep?.geo) out.geo = input.geo
      else {
        if (!f || f.type !== 'geopoint' || f.localized) throw invalid('geo', `"${String(input.geo).slice(0, 80)}" is not a geopoint field of ${t.name}`, hint)
        out.geo = f.name
      }
    }
    if (kind === 'chart') {
      const c = input.chart
      const hint = `chart: { "by": <field>, "sum"?: <number field>, "type"?: "bar" | "line" }. Group by: ${[...this.chartFields(t), '_createdAt', '_updatedAt', this.statusField(t)].join(', ')}`
      if (!isObj(c)) throw invalid('chart', 'A chart view needs chart: { by, sum?, type? }', hint)
      const k = keep?.chart
      const unchanged = !!k && c.by === k.by && (c.sum || undefined) === k.sum && (c.type || 'bar') === (k.type ?? 'bar') && Object.keys(c).every((x) => ['by', 'sum', 'type'].includes(x))
      if (unchanged) out.chart = { ...k }
      else {
      for (const k of Object.keys(c)) if (!['by', 'sum', 'type'].includes(k)) throw invalid(`chart.${k}`, `Unknown chart key "${k}"`, hint)
      const r = this.resolve(schema, t, c.by)
      if (typeof r === 'string') throw invalid('chart.by', r, hint)
      if (!CHART_BY[r.kind] || (r.kind === 'number' && !r.list?.length)) throw invalid('chart.by', `A chart cannot group by "${r.field}" (${r.kind})`, hint)
      if ((t.fields ?? []).find((f) => f.name === r.field.split('.')[0])?.localized) throw invalid('chart.by', `"${r.field}" is translated per language, so a chart cannot group by it`, hint)
      const chart: ViewChart = { by: r.field }
      if (given(c.sum)) {
        const f = typeof c.sum === 'string' ? own(c.sum) : undefined
        if (!f || getFieldType(f.type)?.primitive !== 'number' || f.localized) throw invalid('chart.sum', `"${String(c.sum).slice(0, 80)}" is not a number field of ${t.name}`, `Number fields: ${this.numberFields(t).join(', ') || 'none'}; leave sum out to count documents`)
        chart.sum = f.name
      }
      if (given(c.type)) {
        if (!(CHART_TYPES as readonly unknown[]).includes(c.type)) throw invalid('chart.type', `chart.type must be one of ${CHART_TYPES.join(', ')}`, 'bar (default) or line')
        if (c.type !== 'bar') chart.type = c.type as ChartType
      }
      out.chart = chart
      }
    }
    return out
  }

  /** The publication status built-in's name: `status`, or `_status` when the type has its own status field. */
  statusField(t: TypeDef): string { return (t.fields ?? []).some((f) => f.name === 'status') ? '_status' : 'status' }
  /** TES-522: top-level date and datetime fields (calendar, timeline). */
  dateFields(t: TypeDef): string[] {
    return (t.fields ?? []).filter((f) => f.hidden !== true && !f.localized && (f.type === 'date' || f.type === 'datetime')).map((f) => f.name)
  }
  /** TES-522: top-level geopoint fields (map). */
  geoFields(t: TypeDef): string[] {
    return (t.fields ?? []).filter((f) => f.hidden !== true && !f.localized && f.type === 'geopoint').map((f) => f.name)
  }
  /** TES-522: top-level number fields (a chart's sum). */
  numberFields(t: TypeDef): string[] {
    return (t.fields ?? []).filter((f) => f.hidden !== true && !f.localized && getFieldType(f.type)?.primitive === 'number').map((f) => f.name)
  }
  /** TES-522: top-level fields a chart can group by. */
  chartFields(t: TypeDef): string[] {
    return (t.fields ?? []).filter((f) => {
      if (f.hidden === true || f.localized) return false
      const k = this.kindOf(f)
      return !!CHART_BY[k] && (k !== 'number' || listOf(f).length > 0)
    }).map((f) => f.name)
  }
  /** TES-522: why a field cannot be in a record view (null: it can). */
  recordField(t: TypeDef, name: string): string | null {
    const f = (t.fields ?? []).find((x) => x.name === name)
    if (!f) return `"${name}" is not a field of ${t.name}: a record view fills in the type's own fields`
    if (f.hidden === true || f.readOnly === true || ['inverse', 'message', 'rollup', 'formula'].includes(f.type) || RECORD_SKIP.includes(f.name)) {
      return `"${name}" cannot be filled in a record view (${RECORD_SKIP.includes(f.name) ? 'it is set by the page tree or the page editor' : ['inverse', 'rollup', 'formula'].includes(f.type) ? 'it is computed' : f.type === 'message' ? 'it is a message' : f.hidden === true ? 'it is hidden' : 'it is read-only'})`
    }
    return null
  }
  recordFields(t: TypeDef): string[] { return (t.fields ?? []).filter((f) => !this.recordField(t, f.name)).map((f) => f.name) }

  filterValue(r: Resolved, op: ViewOp, value: unknown, path: string): string | number | boolean {
    const hint = (what: string) => invalid(path, `${r.field} ${op} needs ${what}`, 'Set value, or use defined / !defined')
    if (value === undefined || value === null || value === '') throw hint('a value')
    // TES-522: "@page", the page a linked view sits in (resolved from the rows request's page).
    if (value === PAGE) {
      if (!PAGE_KINDS.includes(r.kind) || op === 'within') throw invalid(path, `"@page" (this page) does not apply to ${r.field} (${r.kind})`, 'Use "@page" with a reference field (== or !=; a list of references: in) or an inverse relation (in)')
      return value
    }
    // TES-487: `within` a period; "@me" for people; "@today±Nd" for dates (resolved when the rows are read).
    if (op === 'within') {
      if (!isPeriod(value)) throw invalid(path, `${r.field} within needs a period`, 'today, yesterday, tomorrow, this_week, last_week, next_week, this_month, last_month, next_month, this_year, last_<N>_days or next_<N>_days')
      return value
    }
    if (r.kind === 'person' || r.kind === 'persons') {
      if (typeof value !== 'string' || value.length > 200) throw invalid(path, `${r.field} ${op} needs a user id or "@me"`, '"@me" is whoever reads the view; or a member\'s user id')
      return value
    }
    if ((r.kind === 'date' || r.kind === 'datetime') && isRelativeDay(value)) return value
    if (r.kind === 'status') {
      if (!(STATUSES as readonly unknown[]).includes(value)) throw invalid(path, 'The status is draft, changed or published', 'draft: never published; changed: published with a newer draft; published: no draft')
      return value as string
    }
    if (r.kind === 'number') {
      const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value
      if (typeof n !== 'number' || !Number.isFinite(n)) throw hint('a number')
      return n
    }
    if ((r.kind === 'date' || r.kind === 'datetime') && (typeof value !== 'string' || Number.isNaN(Date.parse(value)))) throw hint('a date ("2026-11-16") or an ISO date-time')
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') throw hint('a string, number or boolean')
    if (op === 'match' && typeof value !== 'string') throw hint('text')
    return value
  }

  groupable(r: Resolved): boolean {
    return r.kind === 'boolean' || (r.kind === 'string' && !!r.list?.length) || (r.kind === 'number' && !!r.list?.length)
  }

  /** Top-level fields a board can group by. */
  groupableFields(t: TypeDef): string[] {
    return (t.fields ?? []).filter((f) => f.hidden !== true && !f.localized && ((f.type === 'string' && listValues(f).length > 0) || f.type === 'boolean')).map((f) => f.name)
  }

  /** TES-522: top-level image fields (a gallery's cover). */
  imageFields(t: TypeDef): string[] {
    return (t.fields ?? []).filter((f) => f.hidden !== true && f.type === 'image').map((f) => f.name)
  }

  fieldsHint(t: TypeDef): string {
    const own = (t.fields ?? []).filter((f) => f.hidden !== true).map((f) => f.name)
    return [...own, '_updatedAt', '_createdAt', (t.fields ?? []).some((f) => f.name === 'status') ? '_status' : 'status', ...(isDocI18n(t) ? ['_lang'] : []), ...(isSiteScoped(t) ? ['_sites'] : [])].join(', ')
  }

  // ------------------------------------------------------------------------------------------------ views

  /** Default views of a type: "Table" and, when the type has a groupable property, "Board". Not stored. */
  defaults(t: TypeDef, ctx?: Ctx): DocumentView[] {
    const columns = this.defaultColumns(t)
    const base = { type: t.name, sort: [{ field: '_updatedAt', dir: 'desc' as const }], filter: [], createdBy: null, updatedAt: null, default: true as const }
    // TES-883: the publication status is the first column, in words. TES-863: the table also shows the language of a type translated per document, and the sites of a site-scoped type
    // in a project with more than one site.
    const extra = [...(isDocI18n(t) ? ['_lang'] : []), ...(isSiteScoped(t) && (ctx?.project.settings.sites?.length ?? 0) > 1 ? ['_sites'] : [])]
    const out: DocumentView[] = [{ ...base, id: `default.${t.name}.table`, name: 'Table', kind: 'table', columns: [this.statusField(t), ...columns, ...extra], position: 0 }]
    const props = editorOptions(t)?.properties ?? columns
    const groupable = this.groupableFields(t)
    const groupBy = props.find((p) => groupable.includes(p) && (t.fields ?? []).find((f) => f.name === p)?.type === 'string') ?? props.find((p) => groupable.includes(p))
    if (groupBy) out.push({ ...base, id: `default.${t.name}.board`, name: 'Board', kind: 'board', columns: columns.filter((c) => c !== groupBy), groupBy, position: 1 })
    return out
  }

  /**
   * The type's properties (editor option), else its visible top-level fields after the title; at most 8. Long texts (a
   * summary, a meta description) are left out: they are read in the document, and Display adds them. With nothing left,
   * when a document was edited.
   */
  defaultColumns(t: TypeDef): string[] {
    const r = editorOptions(t)
    const title = r?.title ?? this.titleField(t) ?? 'title' // C14: the title shows as the row's title, not as a column too
    const list = r ? r.properties : (t.fields ?? []).filter((f) => f.hidden !== true && f.name !== title && !['parent', 'order'].includes(f.name) && f.type !== 'text' && this.kindOf(f) !== 'other').map((f) => f.name)
    return !r && !list.length ? ['_updatedAt'] : list.slice(0, 8)
  }

  toView(v: StoredView): DocumentView {
    return { id: v.id, type: v.type, name: v.name, kind: v.layout, columns: v.config.columns ?? [], sort: v.config.sort ?? [], filter: v.config.filter ?? [],
      ...(v.config.groupBy ? { groupBy: v.config.groupBy } : {}), ...(v.config.groupOrder?.length ? { groupOrder: v.config.groupOrder } : {}), ...(v.config.nested ? { nested: true } : {}),
      ...(v.config.cover ? { cover: v.config.cover } : {}), ...(v.config.cardSize ? { cardSize: v.config.cardSize } : {}),
      ...(v.config.date ? { date: v.config.date } : {}), ...(v.config.endDate ? { endDate: v.config.endDate } : {}), ...(v.config.geo ? { geo: v.config.geo } : {}),
      ...(v.config.chart ? { chart: v.config.chart } : {}), ...(v.config.template ? { template: v.config.template } : {}), // TES-482
      position: v.position, createdBy: v.createdBy, updatedAt: v.updatedAt,
      ...(v.owner ? { personal: true as const } : {}) }
  }

  /** A saved view of the dataset by id, whoever may see it (null: none). */
  stored(ctx: Ctx, id: string): StoredView | null {
    const v = this.store.get<ViewConfig>('documents', datasetScope(ctx.ds.id), id)
    return v ? stored(v) : null
  }

  /** TES-487: the key personal views are stored under (null: the caller cannot own views). */
  owner(ctx: Ctx): string | null { return principalKey(ctx.access.principal) }

  /** A stored view the caller may see: shared, or their own personal view. */
  visible(ctx: Ctx, v: StoredView | null): v is StoredView {
    return !!v && (!v.owner || v.owner === this.owner(ctx)) && this.readableType(ctx, v.type)
  }

  /**
   * Saved views of a type (or of every type the caller can read): the shared ones, then the caller's personal views. A
   * type without shared views also gets its default views. TES-522 (0.77): with a type, also its database header.
   */
  list(ctx: Ctx, type?: string): { views: DocumentView[]; header?: ViewHeader } {
    if (type) {
      const t = this.type(ctx, type)
      const saved = this.store.list<ViewConfig>('documents', datasetScope(ctx.ds.id), this.owner(ctx), t.name).map(stored).map((v) => this.toView(v))
      return { views: saved.some((v) => !v.personal) ? saved : [...this.defaults(t, ctx), ...saved], header: this.headers.read(ctx, t.name).header }
    }
    const readable = new Set(this.schema(ctx).documentTypes().filter((t) => this.app.content.canReadType(ctx, t.name) && can(ctx.access, 'content:read', ctx.ds.name, t.name)).map((t) => t.name))
    return { views: this.store.list<ViewConfig>('documents', datasetScope(ctx.ds.id), this.owner(ctx)).map(stored).filter((v) => readable.has(v.type)).map((v) => this.toView(v)) }
  }

  /**
   * The field a type's rows show as their title (null: none): the editor's title, else (C14) the field
   * preview.select.title names, else the first of title, name, label, heading, … the type has.
   */
  titleField(t: TypeDef): string | null {
    return editorOptions(t)?.title ?? titleField(t) ?? null // TES-631: the shared title field
  }

  /**
   * C14: how a row's title, subtitle and image are read, as the Studio's previews read them (admin/src/lib/preview.ts):
   * the editor's title field or preview.select.title (any GROQ-lite expression), a title-like field, the first string
   * field; preview.select.subtitle; preview.select.media, the featured image or the first image field.
   */
  preview(t: TypeDef): { title: string | null; subtitle: string | null; media: string | null } {
    const sel: { title?: string; subtitle?: string; media?: string } = t.preview?.select ?? {}
    const fields = t.fields ?? []
    const r = editorOptions(t)
    const title = r?.title ?? (typeof sel.title === 'string' && sel.title ? sel.title : null) ?? this.titleField(t) ?? fields.find((f) => f.type === 'string' && f.hidden !== true)?.name ?? null
    const media = (typeof sel.media === 'string' && sel.media ? sel.media : null) ?? featuredImageField(t) ?? fields.find((f) => f.type === 'image')?.name ?? null
    // TES-569: a second line that names a byline field reads "Ada Lovelace and 2 others" (as in the Studio's lists).
    const subtitle = typeof sel.subtitle === 'string' && sel.subtitle ? (fields.some((f) => f.name === sel.subtitle && f.type === 'byline') ? bylineSubtitleExpr(sel.subtitle) : sel.subtitle) : null
    return { title, subtitle, media }
  }

  /** A view by id: a saved one, or a default view ("default.<type>.<kind>"). */
  get(ctx: Ctx, id: string): DocumentView {
    const d = DEFAULT_ID.exec(id)
    if (d) {
      const t = this.type(ctx, d[1])
      const v = this.defaults(t, ctx).find((x) => x.id === id)
      if (!v) throw new SepareError(404, 'view_not_found', `View ${id} not found`, { hint: `${t.name} has no groupable property, so it has no default board. Views: GET /v1/views/documents?scope=project:${ctx.project.id}&type=${t.name}` })
      return v
    }
    const v = this.stored(ctx, id)
    if (!this.visible(ctx, v)) throw new SepareError(404, 'view_not_found', `View ${id} not found`, { hint: 'List the views of a type with GET /v1/views/documents?scope=project:<id>&type=<type> (MCP: list_views)' })
    return this.toView(v)
  }

  readableType(ctx: Ctx, type: string): boolean {
    const t = this.schema(ctx).get(type)
    return !!t && t.type === 'document' && this.app.content.canReadType(ctx, type) && can(ctx.access, 'content:read', ctx.ds.name, type)
  }

  /** content:write on the view's type (the type scope's write list). */
  assertWritable(ctx: Ctx, type: string) {
    assertCan(ctx.access, 'content:write', ctx.ds.name, type)
  }

  /**
   * Create or replace a saved view; dryRun checks it and returns what would be stored. Shared views need content:write
   * on the type; TES-487: a personal view (personal: true) only content:read, and only its owner sees or changes it.
   */
  put(ctx: Ctx, id: string, input: ViewInput, opts: { dryRun?: boolean } = {}): { view: DocumentView; created: boolean; dryRun?: true } {
    if (DEFAULT_ID.test(id)) throw invalid('id', `"${id}" is a default view and cannot be saved`, 'Save it under a new id (letters, digits, _ and -), e.g. PUT /v1/views/documents/board-by-status')
    if (!VIEW_ID.test(id)) throw invalid('id', 'A view id is 1–64 letters, digits, _ or - (starting with a letter or digit)', 'For example "by-status" or a random id')
    const existing = this.stored(ctx, id)
    if (existing && !this.visible(ctx, existing)) throw new SepareError(404, 'view_not_found', `View ${id} not found`, { hint: 'Pick another id' })
    const c = this.check(ctx, input, existing?.config)
    const personal = input.personal === undefined || input.personal === null ? !!existing?.owner : input.personal === true
    const owner = personal ? this.owner(ctx) : null
    if (personal && !owner) throw invalid('personal', 'Only a person or a token can keep personal views', 'Save a shared view (personal: false)')
    // Shared views (and turning one personal or shared) are everyone's: content:write on the type.
    if (!personal || (existing && !existing.owner)) this.assertWritable(ctx, c.type.name)
    if (existing && existing.type !== c.type.name) throw invalid('type', `View ${id} belongs to ${existing.type}; a view cannot move to another type`, 'Save a new view (another id) for the other type')
    if (!existing || (existing.owner ?? null) !== owner) {
      const limit = personal ? VIEW_LIMITS.personal : VIEW_LIMITS.views
      if (this.store.count('documents', datasetScope(ctx.ds.id), owner, c.type.name) >= limit) throw invalid('', `${c.type.name} already has ${limit} ${personal ? 'personal views of yours' : 'shared views'}`, 'Delete views you no longer use, then save again')
    }
    let position: number
    if (input.position !== undefined && input.position !== null) {
      if (typeof input.position !== 'number' || !Number.isInteger(input.position) || input.position < 0 || input.position > 10_000) throw invalid('position', 'position must be an integer from 0 to 10000', 'Lower positions come first in the view tabs')
      position = input.position
    } else position = existing ? existing.position : this.store.nextPosition('documents', datasetScope(ctx.ds.id), c.type.name)
    const row = { id, type: c.type.name, name: c.name, layout: c.kind, config: c.config, position, owner }
    if (opts.dryRun) {
      const now = new Date().toISOString()
      return { view: this.toView({ ...row, createdBy: existing?.createdBy ?? ctx.access.author, createdAt: existing?.createdAt ?? now, updatedBy: ctx.access.author, updatedAt: now }), created: !existing, dryRun: true }
    }
    return { view: this.toView(stored(this.store.put({ kind: 'documents', scope: datasetScope(ctx.ds.id), datasetId: ctx.ds.id, ...row }, ctx.access.author))), created: !existing }
  }

  delete(ctx: Ctx, id: string, opts: { dryRun?: boolean } = {}): { deleted: boolean; view: DocumentView; dryRun?: true } {
    assertNotAiDestroy('delete a view', { id }) // TES-551 (security review): outside the content write pipeline, so the floor is checked here
    if (DEFAULT_ID.test(id)) throw invalid('id', `"${id}" is a default view; it is not stored and cannot be deleted`, 'Default views disappear once the type has a saved view')
    const v = this.stored(ctx, id)
    if (!this.visible(ctx, v)) throw new SepareError(404, 'view_not_found', `View ${id} not found`, { hint: 'List the views of a type with GET /v1/views/documents?scope=project:<id>&type=<type> (MCP: list_views)' })
    if (!v.owner) this.assertWritable(ctx, v.type) // TES-487: the owner deletes a personal view with content:read
    if (opts.dryRun) return { deleted: false, view: this.toView(v), dryRun: true }
    this.store.delete('documents', datasetScope(ctx.ds.id), id)
    return { deleted: true, view: this.toView(v) }
  }

  // ------------------------------------------------------------------------------------------------ rows

  /**
   * The rows of a view, built as GROQ-lite and run as the caller. `internal.matchesOnly` (TES-522): every document the
   * view's filters match, whatever its layout (no date range, no documents left out for a missing date or location, no
   * chart): the Calendar screen's and other features' "documents of this view". TES-522: `outsidePage` (the calendar and
   * its feeds, which read a view outside any page): "@page" without a page matches nothing instead of answering 400.
   */
  rows(ctx: Ctx, id: string, opts: RowsOptions = {}, internal: { unbounded?: boolean; matchesOnly?: boolean; outsidePage?: boolean } = {}): ViewRows {
    let view = this.get(ctx, id)
    const warnings: string[] = []
    if (opts.view !== undefined) {
      const c = this.check(ctx, { ...opts.view, type: opts.view.type ?? view.type }, view)
      if (c.type.name !== view.type) throw invalid('view.type', `View ${id} is a view of ${view.type}`, 'Leave view.type out or use the same type')
      view = { ...view, name: c.name, kind: c.kind, ...c.config, groupBy: c.config.groupBy ?? undefined, groupOrder: c.config.groupOrder, nested: c.config.nested || undefined, cover: c.config.cover, cardSize: c.config.cardSize,
        date: c.config.date, endDate: c.config.endDate, geo: c.config.geo, chart: c.config.chart, template: c.config.template }
      for (const k of ['cover', 'cardSize', 'date', 'endDate', 'geo', 'chart', 'groupOrder'] as const) if (!view[k]) delete view[k]
    }
    const extra = listOptions(opts)
    // TES-522: calendars and timelines read a range of days; they, and maps, read their rows in bulk (up to 1000).
    const layout = internal.matchesOnly ? 'table' : view.kind
    const dated = (DATED_LAYOUTS as readonly string[]).includes(layout)
    const bulk = (BULK_LAYOUTS as readonly string[]).includes(layout)
    const range = rangeOption(opts.range, dated, ctx.project.settings.timeZone || 'UTC')
    const t = this.type(ctx, view.type)
    const schema = this.schema(ctx)
    const perspective = opts.perspective ?? 'drafts'
    if (perspective !== 'drafts' && perspective !== 'published') throw new SepareError(400, 'bad_request', 'perspective must be drafts or published', { hint: 'drafts (default) shows the latest edits; published only what is live' })
    // TES-522: the page a linked view sits in ("@page"), and the linked view's own filters and sort (a block's). The
    // answer's `view` stays the saved view; `linked` says what was added.
    const shown = view
    const host = this.page(ctx, opts, perspective)
    const own = opts.block !== undefined && opts.block !== null && opts.block !== '' ? this.blockOf(host, opts.block, id) : opts.linked
    let linked: LinkedConfig | undefined
    if (own !== undefined && own !== null) {
      const l = this.linked(ctx, view, own, warnings)
      linked = l.linked
      view = { ...view, filter: l.filter, sort: l.sort }
    }
    const limit = opts.limit ?? 50
    const maxRows = bulk ? LAYOUT_LIMITS.rows : VIEW_LIMITS.rows
    if (!Number.isInteger(limit) || limit < 1 || (limit > maxRows && !internal.unbounded)) throw new SepareError(400, 'bad_request', `limit must be an integer from 1 to ${maxRows}`, { hint: `Page with the cursor the answer returns as next${bulk ? '' : ' (calendar, timeline and map views take up to 1000 rows)'}` })
    const offset = readOffsetCursor(opts.cursor)
    const lang = opts.lang || ctx.project.settings.i18n.defaultLanguage
    // A saved view may name fields the schema no longer has: those parts are left out with a warning.
    const resolve = (f: string, what: string): Resolved | null => {
      const r = this.resolve(schema, t, f)
      if (typeof r === 'string') { warnings.push(`${what} ${f}: ${r}`); return null }
      return r
    }
    const params: Record<string, unknown> = { ...extra.params, type: t.name, lang }
    let n = 0
    const param = (v: unknown) => { const k = `v${n++}`; params[k] = v; return `$${k}` }
    const conds = ['_type == $type']
    if (extra.where) conds.push(`(${extra.where})`) // C14: the desk list's own filters (structure filter, site, language, …)
    // TES-432: the desk's search goes through the search engine: the matching ids, best first (a view with its own
    // sort orders more of them). Types the index does not hold (form submissions) match every word as a prefix of a
    // text field or the id, as the desk did before.
    const searchText = typeof opts.search === 'string' ? opts.search.trim() : ''
    const searched = searchText && isIndexedType(t) ? search(this.app).rank(ctx, { q: searchText, types: [t.name], perspective, cap: view.sort.length ? RANK_CAP_SORTED : RANK_CAP }) : null
    if (searched) conds.push(`_id in ${param(searched.ids)}`)
    else if (searchText) {
      const words = searchText.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).slice(0, 8)
      const fields = t.fields.filter((f) => f.type === 'string' || f.type === 'text' || f.type === 'email').map((f) => (f.localized ? `separe::locale(${f.name}, $lang)` : f.name))
      if (words.length) conds.push(`[${[...fields, '_id'].join(', ')}] match ${param(words.map((w) => `${w}*`).join(' '))}`)
    }
    const statusFilters: ViewCondition[] = []
    // TES-487: "@me" and relative dates resolve for this caller, today, in the project's time zone.
    let dynamic = false
    const tz = ctx.project.settings.timeZone || 'UTC'
    const today = localToday(Date.now(), tz)
    const me = personOf(ctx.access) ?? NOBODY
    const one = (f: ViewCondition, resolved?: Resolved | null): string | null => {
      const r = resolved === undefined ? resolve(f.field, 'filter') : resolved
      if (!r) return null
      if (!opsOf(r).includes(f.op)) { warnings.push(`filter ${f.field}: "${f.op}" no longer applies (${r.kind})`); return null }
      if (f.op === 'within') {
        dynamic = true
        const { from, to } = periodRange(String(f.value), today)
        const [a, b] = r.kind === 'datetime' ? [dayStart(from, tz), dayStart(to, tz)] : [from, to]
        return `(${r.expr} >= ${param(a)} && ${r.expr} < ${param(b)})`
      }
      let value = f.value
      // TES-522: "@page" is the page the linked view sits in, as the parameter $page.
      if (value === PAGE && PAGE_KINDS.includes(r.kind)) {
        if (!host) { if (internal.outsidePage) return 'false'; throw needsPage(f.field) }
        dynamic = true
        params.page = host.id
        return condition(r, { ...f, value: host.id }, (v) => (v === host.id ? '$page' : param(v)))
      }
      if (value === ME && (r.kind === 'person' || r.kind === 'persons')) { dynamic = true; value = me }
      else if (isRelativeDay(value) && (r.kind === 'date' || r.kind === 'datetime')) {
        dynamic = true
        const day = relativeDay(value, today)
        value = r.kind === 'datetime' ? dayStart(day, tz) : day
      }
      return condition(r, { ...f, value }, param)
    }
    for (const f of view.filter) {
      if (isGroup(f)) {
        const parts = f.any.map((c) => one(c)).filter((x): x is string => !!x)
        if (parts.length) conds.push(parts.length === 1 ? parts[0] : `(${parts.join(' || ')})`)
        continue
      }
      const r = resolve(f.field, 'filter')
      if (r?.kind === 'status' && opsOf(r).includes(f.op)) { statusFilters.push(f); continue }
      const c = one(f, r)
      if (c) conds.push(c)
    }
    const orders: string[] = []
    for (const s of view.sort) {
      const r = resolve(s.field, 'sort')
      if (!r || !sortable(r.kind)) continue
      orders.push(`${r.kind === 'inverse' ? `count(${r.path})` : r.expr} ${s.dir === 'desc' ? 'desc' : 'asc'}`)
    }
    // Sub-pages: rows follow the page tree; siblings sort by the view's sort, else in the tree's order (as in the sidebar).
    const nested = view.kind === 'table' && !!view.nested && !!t.tree
    if (!view.sort.length) orders.push(nested && treeOptions(t).orderable ? 'order asc' : '_updatedAt desc')
    orders.push('_id asc') // stable pages
    const group = view.kind === 'board' && view.groupBy ? resolve(view.groupBy, 'groupBy') : null
    const groupExpr = group ? group.expr : null
    const where = `*[${conds.join(' && ')}] | order(${orders.join(', ')})`

    // 1. Every match in order (ids, versions, group): status filter, group counts, total and the page.
    // TES-522: the layout's own fields (a field the schema no longer has is left out with a warning).
    const dateOf = (f: string | undefined, what: string) => {
      const r = f ? resolve(f, what) : null
      if (r && r.kind !== 'date' && r.kind !== 'datetime') { warnings.push(`${what} ${f}: not a date field any more`); return null }
      return r
    }
    const startR = dated ? dateOf(view.date, 'date') : null
    const endR = layout === 'timeline' ? dateOf(view.endDate, 'endDate') : null
    const geoR = layout === 'map' && view.geo ? resolve(view.geo, 'geo') : null
    const chartBy = layout === 'chart' && view.chart ? resolve(view.chart.by, 'chart.by') : null
    const chartKind = chartBy ? CHART_BY[chartBy.kind] ?? null : null
    if (chartBy && !chartKind) warnings.push(`chart.by ${chartBy.field}: a chart cannot group by it any more (${chartBy.kind})`)
    const chartSum = layout === 'chart' && view.chart?.sum ? resolve(view.chart.sum, 'chart.sum') : null
    const layoutProj = [startR && `"la": ${startR.expr}`, endR && `"lb": ${endR.expr}`, geoR && `"lp": ${geoR.path ?? geoR.expr}`,
      chartKind && chartBy?.expr && `"cb": ${chartBy.expr}`, chartSum?.expr && `"cv": ${chartSum.expr}`].filter(Boolean)
    type Light = { _id: string; g?: unknown; o?: unknown; la?: unknown; lb?: unknown; lp?: unknown; cb?: unknown; cv?: unknown }
    const light = this.app.content.query(ctx, `${where}{_id${groupExpr ? `, "g": ${groupExpr}` : ''}${layoutProj.map((x) => `, ${x}`).join('')}}`, params, perspective, OWN_QUERY).result as Light[]
    const raw = this.app.store.load(ctx.ds)
    const status = (id: string): ViewRow['status'] => (perspective === 'published' ? 'published' : raw.has(`drafts.${id}`) ? (raw.has(id) ? 'changed' : 'draft') : 'published')
    let matches = light.filter((d) => statusFilters.every((f) => (f.op === '==') === (status(d._id) === f.value)))
    if (searched && !view.sort.length && !nested) { const rank = new Map(searched.ids.map((id, i) => [id, i])); matches.sort((a, b) => (rank.get(a._id) ?? 0) - (rank.get(b._id) ?? 0)) }
    // TES-522: calendars and timelines place documents with a date (in the range, when one is asked), maps documents
    // with a location; `missing` counts the matches that cannot be placed.
    let missing: number | undefined
    const points = new Map<string, { lat: number; lng: number }>()
    if (dated) {
      const cache = new Map<string, number>()
      const kinds = { start: (startR?.kind ?? 'date') as 'date' | 'datetime', end: endR?.kind as 'date' | 'datetime' | undefined }
      const zone = range?.tz ?? tz
      const want = range ? rangeSpan(range.from, range.to, zone) : null
      const placed = startR ? matches.map((d) => [d, rowSpan(d.la, d.lb, kinds, zone, cache)] as const) : []
      missing = startR ? placed.filter(([, s]) => !s).length : matches.length
      matches = placed.filter(([, s]) => s && (!want || overlaps(s, want))).map(([d]) => d)
    } else if (layout === 'map') {
      for (const d of matches) { const pt = geoR ? pointOf(d.lp) : null; if (pt) points.set(d._id, pt) }
      missing = matches.length - points.size
      matches = matches.filter((d) => points.has(d._id))
    }
    // TES-522: a chart's numbers over every match (not only this page).
    let chart: ViewChartData | undefined
    if (layout === 'chart' && view.chart && chartBy && chartKind) {
      const docs = matches.map((d) => ({ values: chartValues(chartBy.kind === 'status' ? status(d._id) : d.cb, chartKind, tz), n: d.cv }))
      const labels = chartKind === 'reference' || chartKind === 'references' ? this.titlesOf(ctx, [...new Set(docs.flatMap((d) => d.values as string[]))], perspective, lang) : undefined
      const order = chartBy.list?.length ? chartBy.list : chartKind === 'boolean' ? [{ value: true, title: 'Yes' }, { value: false, title: 'No' }]
        : chartKind === 'status' ? STATUSES.map((v) => ({ value: v, title: v[0].toUpperCase() + v.slice(1) })) : undefined
      chart = { by: chartBy.field, measure: chartSum ? 'sum' : 'count', ...(chartSum ? { sum: chartSum.field } : {}), type: view.chart.type ?? 'bar',
        ...chartBuckets(docs, { kind: chartKind, sum: !!chartSum, order, labels }), total: matches.length }
    }
    let groups: ViewGroup[] | undefined
    if (group) {
      groups = this.groups(group, matches.map((d) => d.g ?? null), view.groupOrder)
      if (opts.group !== undefined) {
        const want = opts.group ?? null
        matches = matches.filter((d) => groupKey(d.g ?? null) === groupKey(want))
      }
    }
    // Sub-pages: every page of the type in the same order (ancestors of matches come along), nested (src/views/nest.ts).
    let tree: Map<string, ReturnType<typeof nestRows>[number]> | null = null
    let visible: Light[] = matches
    if (nested) {
      const all = this.app.content.query(ctx, `*[_type == $type] | order(${orders.join(', ')}){_id, "p": parent._ref}`, params, perspective, OWN_QUERY).result as { _id: string; p?: unknown }[]
      const nestedRows = nestRows({
        all: all.map((d) => ({ id: d._id, parent: typeof d.p === 'string' ? d.p.replace(/^drafts\./, '') : null })), matches: new Set(matches.map((d) => d._id)),
        filtered: view.filter.length > 0, expand: opts.expand, collapse: opts.collapse,
      })
      tree = new Map(nestedRows.map((x) => [x.id, x]))
      visible = nestedRows.map((x) => ({ _id: x.id }))
    }
    const page = visible.slice(offset, offset + limit)

    // 2. The page's values. TES-522: a page of more than 200 rows (calendars, timelines and maps) carries the title,
    // subtitle, icon, status and the layout's own values only: no columns, image or meta, so the larger page stays light.
    const lean = bulk && limit > VIEW_LIMITS.rows
    const extraMeta = lean ? {} : extra.meta
    const columns = lean ? [] : (view.columns.length ? view.columns : this.defaultColumns(t))
    const cols = columns.map((c) => [c, resolve(c, 'column')] as const).filter((x): x is readonly [string, Resolved] => !!x[1])
    const r = editorOptions(t)
    const pv = this.preview(t)
    // TES-522: a gallery's cards show its cover field ("none": no image), else the type's preview image.
    const coverField = view.kind === 'gallery' && view.cover ? (view.cover === NO_COVER ? null : resolve(view.cover, 'cover')?.path ?? null) : undefined
    const mediaExpr = lean ? null : coverField === undefined ? pv.media : coverField
    const hasIcon = !!r?.icon
    const proj = ['_id', '_updatedAt', ...(pv.title ? [`"t": ${pv.title}`] : []), ...(hasIcon ? ['"i": icon'] : []),
      ...(pv.subtitle ? [`"s": ${pv.subtitle}`] : []), ...(mediaExpr ? [`"m": ${mediaExpr}`] : []),
      ...Object.entries(extraMeta).map(([k, e]) => `"x_${k}": ${e}`),
      ...cols.map(([, c], i) => (c.kind === 'status' ? null : `"c${i}": ${c.expr === `separe::locale(${c.path}, $lang)` ? c.path : c.expr}`)).filter(Boolean)]
    const docs = page.length ? this.app.content.query(ctx, `*[_type == $type && _id in $ids]{${proj.join(', ')}}`, { ...extra.params, type: t.name, lang, ids: page.map((d) => d._id) }, perspective, OWN_QUERY).result as Record<string, unknown>[] : []
    const byId = new Map(docs.map((d) => [d._id as string, d]))
    const highlights = searched && page.length ? searched.highlights(page.map((m) => m._id)) : null
    // TES-476: the people the rows name (user fields, person properties), by user id: display name, avatar, former.
    const ppl = seesPeople(ctx.access.principal) ? people(this.app, ctx.project, ctx.access) : null
    const rows: ViewRow[] = page.map((m) => {
      const d = byId.get(m._id) ?? { _id: m._id }
      const values: Record<string, unknown> = {}
      cols.forEach(([name, c], i) => {
        values[name] = c.kind === 'status' ? status(m._id) : d[`c${i}`] ?? null
        if (ppl) ppl.collect(values[name])
      })
      const subtitle = pv.subtitle ? localizedText(d.s, lang) : ''
      const metaKeys = Object.keys(extraMeta)
      return {
        _id: m._id, title: localizedText(d.t, lang), icon: typeof d.i === 'string' && d.i ? d.i : null, values,
        ...(subtitle ? { subtitle } : {}), ...(d.m !== undefined && d.m !== null ? { media: d.m } : {}),
        ...(metaKeys.length ? { meta: Object.fromEntries(metaKeys.map((k) => [k, d[`x_${k}`] ?? null])) } : {}),
        ...(group ? { group: m.g ?? null } : {}), status: status(m._id), ...(typeof d._updatedAt === 'string' ? { _updatedAt: d._updatedAt } : {}),
        ...(highlights?.get(m._id)?.length ? { highlights: highlights.get(m._id) } : {}),
        ...nestInfo(tree?.get(m._id)),
        // TES-522: the values a calendar, timeline or map places the row by.
        ...(startR ? { start: m.la ?? null } : {}), ...(endR ? { end: m.lb ?? null } : {}), ...(points.has(m._id) ? { point: points.get(m._id)! } : {}),
      }
    })
    const next = offset + limit < visible.length ? offsetCursor(offset + limit) : null
    // TES-484: the same page as one GROQ-lite query a website or an agent can run (the Studio's "How to get" panel).
    // Not exact when the view filters by status, picks one board column or nests sub-pages: those run after the query.
    // TES-522: calendars, timelines and maps list only documents with a date or a location (a range of days is applied
    // after the query, so it is not exact then).
    const placedBy = startR?.expr ?? (geoR ? geoR.path ?? geoR.expr : null)
    const groqWhere = placedBy ? `*[${[...conds, `defined(${placedBy})`].join(' && ')}] | order(${orders.join(', ')})` : where
    const titleDef = pv.title ? (t.fields ?? []).find((f) => f.name === pv.title) : undefined
    const groqProj = ['_id', ...(pv.title ? [`"title": ${titleDef?.localized ? `separe::locale(${pv.title}, $lang)` : pv.title}`] : []), ...(hasIcon ? ['icon'] : []),
      ...(pv.subtitle ? [`"subtitle": ${pv.subtitle}`] : []), ...(mediaExpr ? [`"media": ${mediaExpr}`] : []),
      ...cols.filter(([, c]) => c.kind !== 'status' && c.expr).map(([name, c]) => `${str(name)}: ${c.expr}`), ...(groupExpr ? [`"group": ${groupExpr}`] : []),
      ...(startR ? [`"start": ${startR.expr}`] : []), ...(endR ? [`"end": ${endR.expr}`] : []), ...(geoR ? [`"point": ${geoR.path ?? geoR.expr}`] : [])]
    const groq = {
      query: `${groqWhere}[${offset}...${offset + limit}]{${groqProj.join(', ')}}`, params: { ...params },
      exact: !statusFilters.length && !nested && opts.group === undefined && !bulk, ...(dynamic ? { dynamic: true as const } : {}),
    }
    if (ppl && groups) ppl.collect(groups.map((g) => g.value))
    const named = ppl?.map()
    return { view: shown, ...(linked ? { linked } : {}), rows, next, total: matches.length, ...(searched?.indexing ? { indexing: searched.indexing } : {}), ...(searched?.truncated ? { truncated: true } : {}), ...(groups ? { groups } : {}), ...(missing !== undefined ? { missing } : {}), ...(chart ? { chart } : {}), ...(warnings.length ? { warnings } : {}), ...(named ? { people: named } : {}), groq }
  }

  /**
   * TES-522: the page a linked view sits in, read as the caller (null without `page`). A page the caller cannot read
   * answers 404 like one that does not exist, so "@page" never reads rows for a page out of reach.
   */
  page(ctx: Ctx, opts: Pick<RowsOptions, 'page' | 'block'>, perspective: 'drafts' | 'published'): { id: string; doc: Record<string, unknown> } | null {
    const given = (v: unknown) => v !== undefined && v !== null && v !== ''
    if (!given(opts.page)) {
      if (given(opts.block)) throw new SepareError(400, 'bad_request', 'block needs page: the page whose linked view block it is', { hint: 'Pass page (the document id) with block (the block\'s _key)' })
      return null
    }
    if (typeof opts.page !== 'string' || opts.page.length > 200) throw new SepareError(400, 'bad_request', 'page must be a document id', { hint: PAGE_HINT })
    // A page's draft id is the page; a release version (versions.<release>.<id>) is read in that release, over the drafts,
    // so a page that exists only in a release still resolves for whoever may read the release.
    const version = /^versions\.([A-Za-z0-9][A-Za-z0-9_-]{0,63})\.(.+)$/.exec(opts.page)
    const id = version ? version[2] : opts.page.replace(/^drafts\./, '')
    const query = given(opts.block) ? '*[_id == $id][0]' : '*[_id == $id][0]{_id, _type}'
    const notFound = () => new SepareError(404, 'page_not_found', `Page ${id.slice(0, 80)} not found`, { hint: 'page is the id of a document you can read: the page the linked view sits in (saved, or a version in a release you can read)' })
    let doc: Record<string, unknown> | null
    try { doc = this.app.content.query(ctx, query, { id }, version ? `release:${version[1]},drafts` : perspective).result as Record<string, unknown> | null } catch (e) {
      if (version && e instanceof SepareError && e.status < 500) throw notFound() // a release the caller cannot read, or none
      throw e
    }
    if (!doc || typeof doc !== 'object') throw notFound()
    return { id, doc }
  }

  /** TES-522: the own filters and sort of a page's `databaseView` block (by `_key`), which must show view `id`. */
  blockOf(page: { id: string; doc: Record<string, unknown> } | null, key: unknown, id: string): LinkedConfig {
    if (!page) throw new SepareError(400, 'bad_request', 'block needs page', { hint: 'Pass page (the document id) with block (the block\'s _key)' })
    if (typeof key !== 'string' || key.length > 100) throw new SepareError(400, 'bad_request', 'block must be the _key of a databaseView block', { hint: 'get_document { format: "text" } (or the document) lists the blocks with their _key' })
    let found: Record<string, unknown> | null = null
    const walk = (v: unknown, depth: number) => {
      if (found || depth > 12 || !v || typeof v !== 'object') return
      if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); return }
      const o = v as Record<string, unknown>
      if (o._type === 'databaseView' && o._key === key) { found = o; return }
      for (const [k, x] of Object.entries(o)) if (!k.startsWith('_')) walk(x, depth + 1)
    }
    walk(page.doc, 0)
    const b = found as Record<string, unknown> | null
    if (!b) throw new SepareError(404, 'not_found', `The page has no linked view block ${key.slice(0, 40)}`, { hint: 'block is the _key of a { "_type": "databaseView" } block of the page' })
    if (b.view !== id) throw new SepareError(400, 'bad_request', `Block ${key.slice(0, 40)} shows view ${String(b.view).slice(0, 80)}, not ${id}`, { hint: `Read the rows of view ${String(b.view).slice(0, 80)}` })
    return { ...(b.filter !== undefined ? { filter: b.filter as LinkedConfig['filter'] } : {}), ...(b.sort !== undefined ? { sort: b.sort as LinkedConfig['sort'] } : {}), ...(b.filterMode !== undefined ? { filterMode: b.filterMode as FilterMode } : {}) }
  }

  /**
   * TES-522: a linked view's own filters and sort, checked one by one against the view's type. A part that does not fit
   * (a field the schema lost) is left out with a warning, as a saved view's would be; a wrong shape is a 400. The own
   * filters add to the view's (filterMode "and") or replace them ("replace"); an own sort replaces the view's.
   */
  linked(ctx: Ctx, view: DocumentView, input: unknown, warnings: string[]): { filter: ViewFilter[]; sort: ViewSort[]; linked: LinkedConfig } {
    const hint = 'linked: { "filter"?: [{ field, op, value? } | { any: [...] }], "sort"?: [{ field, dir }], "filterMode"?: "and" | "replace" } (the databaseView block\'s own filters and sort)'
    const bad = (message: string) => new SepareError(400, 'bad_request', message, { hint })
    if (!isObj(input)) throw bad('linked must be an object')
    for (const k of Object.keys(input)) if (!['filter', 'sort', 'filterMode'].includes(k)) throw bad(`Unknown key linked.${k.slice(0, 40)}`)
    // A block's lists come back from the Portable Text editor with `_key`s on their items: not part of a filter.
    const clean = (v: unknown): unknown => (Array.isArray(v) ? v.map(clean) : isObj(v) ? Object.fromEntries(Object.entries(v).filter(([k]) => !k.startsWith('_')).map(([k, x]) => [k, clean(x)])) : v)
    const list = (v: unknown, max: number, what: string): unknown[] => {
      if (v === undefined || v === null) return []
      if (!Array.isArray(v) || v.length > max) throw bad(`linked.${what} must be a list of at most ${max}`)
      return v.map(clean)
    }
    const filters = list(input.filter, VIEW_LIMITS.filter, 'filter')
    const sorts = list(input.sort, VIEW_LIMITS.sort, 'sort')
    const mode = input.filterMode === undefined || input.filterMode === null || input.filterMode === '' ? 'and' : input.filterMode
    if (!(FILTER_MODES as readonly unknown[]).includes(mode)) throw bad(`linked.filterMode must be ${FILTER_MODES.join(' or ')}`)
    const one = <T>(what: string, i: number, body: ViewInput, pick: (c: ViewConfig) => T): T | null => {
      try { return pick(this.check(ctx, { type: view.type, name: view.name, kind: 'table', ...body }).config) } catch (e) {
        if (e instanceof SepareError && e.code === 'view_invalid') { warnings.push(`linked ${what}[${i}]: ${e.message}`); return null }
        throw e
      }
    }
    const filter = filters.map((f, i) => one('filter', i, { filter: [f] }, (c) => c.filter[0])).filter((x): x is ViewFilter => !!x)
    const sort = sorts.map((s, i) => one('sort', i, { sort: [s] }, (c) => c.sort[0])).filter((x): x is ViewSort => !!x)
    const all = mode === 'replace' ? filter : [...view.filter, ...filter]
    if (all.length > VIEW_LIMITS.filter * 2) throw bad(`At most ${VIEW_LIMITS.filter * 2} filters with the view's`)
    return { filter: all, sort: sort.length ? sort : view.sort, linked: { filter, sort, filterMode: mode as FilterMode } }
  }

  /**
   * TES-522: the titles of referenced documents (a chart grouped by a reference), read as the caller: documents the
   * caller cannot read keep their id as the label.
   */
  titlesOf(ctx: Ctx, ids: string[], perspective: 'drafts' | 'published', lang: string): Map<string, string> {
    const out = new Map<string, string>()
    if (!ids.length) return out
    const docs = this.app.content.query(ctx, '*[_id in $ids]{_id, _type}', { ids }, perspective).result as { _id: string; _type: string }[]
    const byType = new Map<string, string[]>()
    for (const d of docs) byType.set(d._type, [...(byType.get(d._type) ?? []), d._id])
    for (const [type, list] of byType) {
      const td = this.schema(ctx).get(type)
      const title = td ? this.preview(td).title : null
      if (!title) continue
      // A preview title may read $lang (a taxonomy's default preview: separe::locale(title, $lang)).
      const rows = this.app.content.query(ctx, `*[_id in $ids]{_id, "t": ${title}}`, { ids: list, lang }, perspective).result as { _id: string; t?: unknown }[]
      for (const r of rows) { const s = localizedText(r.t, lang); if (s) out.set(r._id, s) }
    }
    return out
  }

  /** Board columns: the list values (string field) or true/false, then values found in the rows, then "No value". */
  groups(g: Resolved, values: unknown[], order?: (string | boolean | null)[]): ViewGroup[] {
    const counts = new Map<string, number>()
    for (const v of values) counts.set(groupKey(v), (counts.get(groupKey(v)) ?? 0) + 1)
    const out: ViewGroup[] = []
    const seen = new Set<string>()
    const add = (value: unknown, title: string) => {
      const k = groupKey(value)
      if (seen.has(k)) return
      seen.add(k)
      out.push({ value, title, count: counts.get(k) ?? 0 })
    }
    if (g.list) for (const o of g.list) add(o.value, o.title)
    else if (g.kind === 'boolean') { add(true, 'Yes'); add(false, 'No') }
    for (const v of values) if (v !== null && v !== undefined && !(g.kind === 'boolean' && v === false)) add(v, String(v))
    add(null, 'No value')
    // The view's own order first (values that are not columns any more are skipped), the rest as above.
    if (order?.length) {
      const rank = new Map(order.map((v, i) => [groupKey(v), i]))
      return out.map((x, i) => ({ x, i })).sort((a, b) => (rank.get(groupKey(a.x.value)) ?? order.length + a.i) - (rank.get(groupKey(b.x.value)) ?? order.length + b.i)).map(({ x }) => x)
    }
    return out
  }
}

/** A filter as a GROQ-lite condition (values as parameters), written like the Query builder writes it. */
function condition(r: Resolved, f: ViewCondition, param: (v: unknown) => string): string {
  // TES-487: people compare their user id ({ _type: "userRef", id }).
  if (r.kind === 'person' && !NO_VALUE_OPS.includes(f.op)) return `${r.expr}.id ${f.op} ${param(f.value)}`
  if (r.kind === 'persons' && f.op === '!in') return `!(${param(f.value)} in coalesce(${r.expr}[].id, []))` // TES-863
  if (r.kind === 'persons' && !NO_VALUE_OPS.includes(f.op)) return `${param(f.value)} in ${r.expr}[].id`
  if (r.kind === 'person' || r.kind === 'persons') return filterCondition('other', r.expr!, r.expr!, f.op as FilterOp)
  // TES-482: inverse relations are computed: has any / has none / is linked from the document `value`.
  if (r.kind === 'inverse') {
    if (f.op === 'in') return `count(*[${inverseFilter(r.from!, '^._id')} && _id == ${param(f.value)}]) > 0`
    return `count(${r.path}) ${f.op === 'defined' ? '>' : '=='} 0`
  }
  const kind = r.kind as FilterKind
  return filterCondition(kind, r.path ?? r.expr!, r.expr!, f.op as FilterOp, NO_VALUE_OPS.includes(f.op) ? '' : param(f.value))
}

const groupKey = (v: unknown) => JSON.stringify(v ?? null)

/**
 * C14: the rows request's `where`, `params` and `meta`, checked (400 with a hint). They run through the caller's query
 * path like the view's own filters, so they reach nothing a query of the caller could not.
 */
function listOptions(o: RowsOptions): { where: string | null; params: Record<string, unknown>; meta: Record<string, string> } {
  const bad = (message: string, hint: string) => new SepareError(400, 'bad_request', message, { hint })
  let where: string | null = null
  if (o.where !== undefined && o.where !== null && o.where !== '') {
    if (typeof o.where !== 'string' || o.where.length > VIEW_LIMITS.where) throw bad(`where must be a GROQ-lite filter of at most ${VIEW_LIMITS.where} characters`, 'For example "title match $q" with params { "q": "hello*" }')
    where = o.where
  }
  const params: Record<string, unknown> = {}
  if (o.params !== undefined && o.params !== null) {
    if (!isObj(o.params) || Object.keys(o.params).length > VIEW_LIMITS.params) throw bad(`params must be an object of at most ${VIEW_LIMITS.params} parameters`, 'For example { "q": "hello*" }, read as $q in where')
    for (const [k, v] of Object.entries(o.params)) {
      if (!IDENT.test(k)) throw bad(`Parameter name "${k.slice(0, 40)}" is not valid`, 'Names are letters, numbers and _, starting with a letter or _')
      if (RESERVED_PARAM.test(k)) throw bad(`Parameter $${k} is the view's own`, 'Rename it: $type, $lang, $ids, $page and $v<n> are set by the view')
      params[k] = v
    }
  }
  const meta: Record<string, string> = {}
  if (o.meta !== undefined && o.meta !== null) {
    if (!isObj(o.meta) || Object.keys(o.meta).length > VIEW_LIMITS.meta) throw bad(`meta must be an object of at most ${VIEW_LIMITS.meta} expressions`, 'For example { "lang": "_lang", "sites": "_sites" }')
    for (const [k, e] of Object.entries(o.meta)) {
      if (!IDENT.test(k) || k.length > 40) throw bad(`meta key "${k.slice(0, 40)}" is not valid`, 'Keys are letters, numbers and _ (at most 40)')
      if (typeof e !== 'string' || !e.trim() || e.length > VIEW_LIMITS.metaExpr) throw bad(`meta.${k} must be a GROQ-lite expression of at most ${VIEW_LIMITS.metaExpr} characters`, 'For example "_lang" or "coalesce(_visibility, _inheritedVisibility)"')
      meta[k] = e
    }
  }
  return { where, params, meta }
}

/** TES-522: a calendar's or timeline's range of days, checked (400 with a hint); null when none is asked. */
function rangeOption(v: RowsOptions['range'], dated: boolean, projectTz: string): { from: string; to: string; tz: string } | null {
  if (v === undefined || v === null) return null
  const hint = 'range: { "from": "2026-11-01", "to": "2026-11-30", "tz"?: "Europe/Bratislava" } (days inclusive, at most 400; tz defaults to the project\'s time zone)'
  const bad = (message: string) => new SepareError(400, 'bad_request', message, { hint })
  if (!dated) throw bad('range applies to calendar and timeline views')
  if (!isObj(v)) throw bad('range must be { from, to, tz? }')
  const ok = (d: unknown): d is string => typeof d === 'string' && DAY.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`))
  if (!ok(v.from) || !ok(v.to)) throw bad('range.from and range.to must be days (YYYY-MM-DD)')
  const days = dayCount(v.from, v.to)
  if (days < 1) throw bad('range.to is before range.from')
  if (days > LAYOUT_LIMITS.rangeDays) throw bad(`range spans ${days} days; at most ${LAYOUT_LIMITS.rangeDays}`)
  const tz = v.tz === undefined || v.tz === null || v.tz === '' ? projectTz : timeZone(v.tz)
  if (!tz) throw bad('range.tz must be an IANA time zone, e.g. "Europe/Bratislava"')
  return { from: v.from, to: v.to, tz }
}

/** A nested row's place in the page tree, as the rows answer carries it. */
function nestInfo(n: ReturnType<typeof nestRows>[number] | undefined): Partial<ViewRow> {
  if (!n) return {}
  return { parent: n.parent, depth: n.depth, children: n.children, expanded: n.expanded, ...(n.context ? { context: true as const } : {}) }
}

function listOf(f: FieldDef | MemberDef): { value: string | number; title: string }[] {
  const list = (f.options?.list as unknown[] | undefined) ?? []
  return list.map((o) => (isObj(o) ? { value: o.value as string | number, title: typeof o.title === 'string' ? o.title : String(o.value) } : { value: o as string | number, title: String(o) }))
}


