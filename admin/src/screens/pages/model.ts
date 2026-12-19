// 0.54 (P, TES-447, TES-448): the pure parts of the pages home and its database views: view definitions, the ids saved
// default views get, and filter rows as a view stores them. No imports beyond relative dependency-free ones, so
// test/pages-database.test.ts runs this file under plain Node; the shapes below are the parts of lib/types.ts read.
import { slugify } from '../../lib/slug.ts'

type Op = '==' | '!=' | '<' | '<=' | '>' | '>=' | 'match' | 'in' | '!in' | 'defined' | '!defined' | 'true' | 'false' | 'within'
/** One condition. TES-487: values may be "@me" (people), "@today", "@today-7d" (dates) and `within` periods. */
export interface ViewCondition { field: string; op: Op; value?: string | number | boolean | null }
/** TES-487: an OR group: at least one of its conditions holds. */
export interface ViewFilterGroup { any: ViewCondition[] }
export type ViewFilter = ViewCondition | ViewFilterGroup
export const isFilterGroup = (f: ViewFilter): f is ViewFilterGroup => Array.isArray((f as ViewFilterGroup).any)
/** TES-522: "@page", the page a linked view sits in (references; src/views/relative.ts). */
export const PAGE = '@page'
/** TES-522: do these filters use "@page" (in a condition or an OR group)? */
export const usesPage = (filter: ViewFilter[] | undefined) => (filter ?? []).some((f) => (isFilterGroup(f) ? f.any.some((c) => c.value === PAGE) : f.value === PAGE))
/**
 * TES-522: a linked view's own filters and sort, as its `databaseView` block stores them: the filters add to the view's
 * (`and`, the default) or replace them; the sort, when given, replaces the view's.
 */
export interface LinkedDef { filter?: ViewFilter[]; sort?: { field: string; dir: 'asc' | 'desc' }[]; filterMode?: 'and' | 'replace' }

/** TES-487: the periods `within` takes (src/views/relative.ts), in menu order. */
export const PERIODS: { value: string; label: string }[] = [
  { value: 'today', label: 'Today' }, { value: 'yesterday', label: 'Yesterday' }, { value: 'tomorrow', label: 'Tomorrow' },
  { value: 'this_week', label: 'This week' }, { value: 'last_week', label: 'Last week' }, { value: 'next_week', label: 'Next week' },
  { value: 'last_7_days', label: 'Last 7 days' }, { value: 'next_7_days', label: 'Next 7 days' }, { value: 'last_30_days', label: 'Last 30 days' }, { value: 'next_30_days', label: 'Next 30 days' },
  { value: 'this_month', label: 'This month' }, { value: 'last_month', label: 'Last month' }, { value: 'next_month', label: 'Next month' }, { value: 'last_90_days', label: 'Last 90 days' }, { value: 'this_year', label: 'This year' },
]
/** A period's label ("Last 14 days" for one outside the menu). */
export function periodLabel(v: string): string {
  const known = PERIODS.find((p) => p.value === v)
  if (known) return known.label
  const m = /^(last|next)_(\d+)_days$/.exec(v)
  return m ? `${m[1] === 'last' ? 'Last' : 'Next'} ${m[2]} days` : v
}
/** TES-487: a relative day ("@today", "@today-30d", "@today+7d") in words. */
export function relativeDayLabel(v: string): string | null {
  const m = /^@today(?:([+-])(\d+)d)?$/.exec(v)
  if (!m) return null
  if (!m[1]) return 'Today'
  return `${m[2]} day${m[2] === '1' ? '' : 's'} ${m[1] === '-' ? 'ago' : 'from now'}`
}
/** C14, TES-522: the layouts of a view (src/views/types.ts VIEW_LAYOUTS), in the "Add view" menu's order. */
export type ViewLayout = 'table' | 'board' | 'list' | 'gallery' | 'calendar' | 'timeline' | 'map' | 'chart' | 'record'
export const LAYOUTS: { id: ViewLayout; label: string; hint: string }[] = [
  { id: 'table', label: 'Table', hint: 'Rows with columns' },
  { id: 'board', label: 'Board', hint: 'Cards grouped by a field' },
  { id: 'list', label: 'List', hint: 'Compact rows: the title and a few properties' },
  { id: 'gallery', label: 'Gallery', hint: 'Cards with a cover image' },
  { id: 'calendar', label: 'Calendar', hint: 'Documents on their date, by month or week' },
  { id: 'timeline', label: 'Timeline', hint: 'Bars from a start to an end date' },
  { id: 'map', label: 'Map', hint: 'Pins of a location field' },
  { id: 'chart', label: 'Chart', hint: 'Counts or sums grouped by a field' },
  { id: 'record', label: 'Record', hint: 'A form of the view\'s fields that creates one document' },
]
/** TES-522: layouts whose rows are read in bulk (up to 1000), and the ones that place documents on dates. */
export const BULK_LAYOUTS: ViewLayout[] = ['calendar', 'timeline', 'map']
export const DATED_LAYOUTS: ViewLayout[] = ['calendar', 'timeline']
export interface ViewChartDef { by: string; sum?: string; type?: 'bar' | 'line' }
export type CardSize = 'small' | 'medium' | 'large'
export const CARD_SIZES: { id: CardSize; label: string; min: number }[] = [{ id: 'small', label: 'Small', min: 160 }, { id: 'medium', label: 'Medium', min: 220 }, { id: 'large', label: 'Large', min: 300 }]
/** TES-522: a gallery without card images. */
export const NO_COVER = 'none'
export interface ViewDef { name: string; kind: ViewLayout; columns: string[]; sort: { field: string; dir: 'asc' | 'desc' }[]; filter: ViewFilter[]; groupBy?: string | null; nested?: boolean
  /** Boards: the order of the columns, as values of the group field (null: "No value"). */
  groupOrder?: (string | boolean | null)[] | null
  /** TES-522, galleries: the cover image field ("none": no images; left out: the type's preview image) and card size. */
  cover?: string | null
  cardSize?: CardSize | null
  /** TES-522: a calendar's or timeline's date field, a timeline's end field, a map's geopoint field, a chart. */
  date?: string | null
  endDate?: string | null
  geo?: string | null
  chart?: ViewChartDef | null
  /** TES-482 (N1): the template the view's New starts from (left out: the type's default). */
  template?: string | null
  /** TES-487: a personal view (only its owner sees it). */
  personal?: boolean }
interface ViewLike extends ViewDef { id: string; type: string; default?: true }

/**
 * The definition the routes take: only a board has groupBy, only a gallery cover and cardSize, only a calendar or
 * timeline a date (a timeline its end), only a map geo, only a chart its chart.
 */
export const defOf = (v: ViewDef): ViewDef => {
  return { name: v.name, kind: v.kind, columns: v.columns, sort: v.sort, filter: v.filter, groupBy: v.kind === 'board' ? v.groupBy ?? null : null, nested: !!v.nested,
    ...(v.kind === 'board' && v.groupOrder?.length ? { groupOrder: v.groupOrder } : {}),
    ...(v.kind === 'gallery' ? { cover: v.cover || null, cardSize: v.cardSize && v.cardSize !== 'medium' ? v.cardSize : null } : {}),
    ...(v.kind === 'calendar' || v.kind === 'timeline' ? { date: v.date || null } : {}),
    ...(v.kind === 'timeline' ? { endDate: v.endDate || null } : {}),
    ...(v.kind === 'map' ? { geo: v.geo || null } : {}),
    ...(v.kind === 'chart' ? { chart: v.chart ? { by: v.chart.by, ...(v.chart.sum ? { sum: v.chart.sum } : {}), ...(v.chart.type === 'line' ? { type: 'line' as const } : {}) } : null } : {}),
    ...(v.template ? { template: v.template } : {}) } // TES-482
}
/** The definition plus whether it is personal (what PUT …/views/:id takes). */
export const saveBody = (v: ViewDef, personal: boolean): ViewDef => ({ ...defOf(v), personal })
export const sameDef = (a: ViewDef, b: ViewDef) => JSON.stringify(defOf(a)) === JSON.stringify(defOf(b))

/** A new view id: the name as a slug plus a short random suffix (ids are 1–64 letters, digits, _ or -). */
export function newViewId(name: string, rand = Math.random().toString(36).slice(2, 7)): string {
  const slug = slugify(name, 40) || 'view'
  return `${slug}-${rand}`
}

/**
 * C14: a document list's sort choices (the list's Filter panel) as view sorts. `custom` is a sort the view holds that is
 * none of them (set in the Sort menu of a full-width view).
 */
export interface SortPreset { id: string; label: string; sort: { field: string; dir: 'asc' | 'desc' }[] }
export function sortPresets(opts: { titleField?: string | null; dates: { field: string; label: string }[]; orderings: { name: string; title?: string; by: { field: string; direction?: 'asc' | 'desc' }[] }[]; structure?: { field: string; direction?: 'asc' | 'desc' }[] | null }): SortPreset[] {
  const out: SortPreset[] = []
  const by = (terms: { field: string; direction?: 'asc' | 'desc' }[]) => terms.map((t) => ({ field: t.field, dir: t.direction === 'desc' ? 'desc' as const : 'asc' as const }))
  if (opts.structure?.length) out.push({ id: 'structure', label: 'Default', sort: by(opts.structure) })
  out.push({ id: 'updated', label: 'Last edited', sort: [{ field: '_updatedAt', dir: 'desc' }] })
  if (opts.titleField) out.push({ id: 'title', label: 'Title', sort: [{ field: opts.titleField, dir: 'asc' }] })
  for (const d of opts.dates) {
    if (d.field === '_updatedAt') continue
    const s = [{ field: d.field, dir: 'desc' as const }]
    if (out.some((x) => sameSort(x.sort, s)) || opts.orderings.some((o) => sameSort(by(o.by), s))) continue
    out.push({ id: `date:${d.field}`, label: d.field === '_createdAt' ? 'Recently created' : `${d.label} (newest)`, sort: s })
  }
  for (const o of opts.orderings) if (o.by.length) out.push({ id: o.name, label: o.title || o.name, sort: by(o.by) })
  return out
}
export const sameSort = (a: { field: string; dir: string }[], b: { field: string; dir: string }[]) => a.length === b.length && a.every((x, i) => x.field === b[i].field && x.dir === b[i].dir)
/** The preset a view's sort is, or `custom`. A view without a sort lists the last edited first. */
export function presetOf(sort: { field: string; dir: 'asc' | 'desc' }[], presets: SortPreset[]): string {
  const s = sort.length ? sort : [{ field: '_updatedAt', dir: 'desc' as const }]
  return presets.find((p) => sameSort(p.sort, s))?.id ?? 'custom'
}

/** The id a default view gets when it is saved ("default.note.table" → "note-table"): view ids are unique per dataset. */
export const savedIdOf = (v: Pick<ViewLike, 'id' | 'type' | 'kind' | 'default'>) => (v.default ? `${v.type}-${v.kind}`.slice(0, 64) : v.id)

/** A filter row as the Query builder edits it (the value as text). */
export const toBuilderFilter = (f: ViewCondition): { field: string; op: Op; value: string } => ({ field: f.field, op: f.op, value: f.value === undefined || f.value === null ? '' : String(f.value) })

/**
 * A builder filter row as a view stores it, given its field's kind and operators; null while the row is incomplete
 * (no field, an operator the field lacks, or a value still missing). Numbers are stored as numbers.
 */
export function fromBuilderFilter(r: { field: string; op: Op; value: string }, field: { kind: string; ops: Op[] } | undefined): ViewCondition | null {
  if (!r.field || !field || !field.ops.includes(r.op)) return null
  if (r.op === 'defined' || r.op === '!defined' || r.op === 'true' || r.op === 'false') return { field: r.field, op: r.op }
  const v = r.value.trim()
  if (!v) return null
  // TES-487: periods and relative days are stored as they are; the server resolves them when the rows are read.
  if (r.op === 'within') return /^[a-z0-9_]+$/.test(v) ? { field: r.field, op: r.op, value: v } : null
  if ((field.kind === 'date' || field.kind === 'datetime') && relativeDayLabel(v)) return { field: r.field, op: r.op, value: v }
  if (field.kind === 'number') { const n = Number(v.replace(',', '.')); return Number.isFinite(n) ? { field: r.field, op: r.op, value: n } : null }
  if (field.kind === 'date' && !/^\d{4}-\d{2}-\d{2}/.test(v)) return null
  if (field.kind === 'datetime' && Number.isNaN(Date.parse(v))) return null
  return { field: r.field, op: r.op, value: r.value }
}

/**
 * Values a new page starts with so it shows in the view: each filter "is" on a text or number field, "is true"/"is
 * false" on a boolean, and the board column it was added to. `localized` fields and the title are left out.
 */
export function newPageValues(filter: ViewFilter[], fields: { id: string; kind: string; field?: { name: string; localized?: boolean } }[], titleField: string | undefined, group?: { field: string; value: unknown }) {
  const set: Record<string, unknown> = {}
  const byId = (id: string) => fields.find((f) => f.id === id)
  const put = (id: string, value: unknown) => {
    const f = byId(id)
    if (f?.field && !f.field.localized && f.field.name !== titleField) set[f.field.name] = value
  }
  for (const flt of filter) {
    if (isFilterGroup(flt)) continue // an OR group does not say which of its values a new page needs
    if (typeof flt.value === 'string' && flt.value.startsWith('@')) continue // TES-487: "@me", "@today" are resolved per reader
    const f = byId(flt.field)
    if (!f) continue
    if (flt.op === '==' && flt.value !== undefined && flt.value !== null && (f.kind === 'string' || f.kind === 'number')) put(flt.field, flt.value)
    if ((flt.op === 'true' || flt.op === 'false') && f.kind === 'boolean') put(flt.field, flt.op === 'true')
  }
  if (group && group.value !== null && group.value !== undefined) put(group.field, group.value)
  return { set }
}
