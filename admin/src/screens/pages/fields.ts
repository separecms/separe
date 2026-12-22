// 0.54 (P, TES-448): the fields a database view of a type can show, sort, filter and group by, in the shapes the
// shared pieces take: the Query builder's fields and operators (screens/query/builder.ts, src/query/filter-ops.ts) for
// the filter rows, and the schema field for the property cells (fields/properties). A field id is what a saved view
// stores: a schema field path or a built-in (`status` or `_status`, `_updatedAt`, `_createdAt`).
import { CalendarPlus, CircleDot, Clock, Globe, Languages, ListTree, type LucideIcon } from 'lucide-react'
import type { BuilderContext, BuilderField, Filter as BuilderFilter, Op } from '@/screens/query/builder'
import { fieldsOf, opsFor, sortable as builderSortable } from '@/screens/query/builder'
import type { DocumentView, FieldDef, SchemaDef, TypeDef, ViewCondition } from '@/lib/types'
import { fieldTitle, kindOf } from '@/lib/schema'
import { opt } from '@/lib/fieldtypes'
import { isPrivateField } from '@separecms/groups' // TES-858
import { isDocI18n, isSiteScoped } from '@/lib/sites' // TES-863
// TES-527: the light modules, not the barrel: the desk's list needs these without the property editors
import { pageLayout, propertyKind } from '@/fields/properties/model'
import { propertyIcon } from '@/fields/properties/icons'
import { fromBuilderFilter as fromRow, toBuilderFilter } from './model'

// The Studio's resolved option allows null title and body (no such field); the layout reads them the same way.
export const layoutOf = (t: TypeDef) => pageLayout<FieldDef>(t as never)

export interface ViewField {
  id: string
  label: string
  icon: LucideIcon
  /** The Query builder's field (path = the view field id) for filter rows. */
  builder: BuilderField
  ops: Op[]
  /** A top-level schema field: its cells use the property inputs. */
  field?: FieldDef
  /** The publication status (draft, changed, published). */
  status?: true
  /** TES-487: a person (`user` field or person property): one, or a list. Filters offer "Me". */
  person?: 'one' | 'many'
  column: boolean
  sortable: boolean
  groupable: boolean
  /** TES-863: a built-in the rows carry in their `meta` too: the document's language, its sites. */
  meta?: 'lang' | 'sites'
  /** TES-858: a private field (readers without content:private-fields never get its values). */
  private?: true
  /** Its cells can be edited in place. */
  editable: boolean
}

const STATUS_LIST = [{ value: 'draft', title: 'Draft' }, { value: 'changed', title: 'Changed' }, { value: 'published', title: 'Published' }]

/** The status built-in's id: `status`, or `_status` when the type has its own `status` field. */
export const statusId = (t: TypeDef) => (t.fields.some((f) => f.name === 'status') ? '_status' : 'status')

/** TES-482 (N2): what a rollup or formula is to the filter rows, from its `returns` (the expanded schema sets it). */
export function computedKind(f: Pick<FieldDef, 'returns'>): BuilderField['kind'] {
  const r = f.returns
  return r === 'number' ? 'number' : r === 'boolean' ? 'boolean' : r === 'date' ? 'date' : r === 'string' ? 'string' : 'other'
}

/** TES-487: dates also take `within` a period (today, this week, last 30 days…). */
const withWithin = (ops: Op[], kind: string): Op[] => (kind === 'date' || kind === 'datetime' ? [...ops, 'within'] : ops)

/** Every field a view of the type can use, in menu order: properties, other fields, built-ins. */
export function viewFields(t: TypeDef, schema: SchemaDef, ctx: BuilderContext): ViewField[] {
  const layout = layoutOf(t)
  const builders = new Map(fieldsOf(t.name, ctx).map((b) => [b.path, b]))
  const out: ViewField[] = []
  const skip = new Set([layout.title?.name, layout.body?.name, 'icon', 'parent', 'order'].filter(Boolean) as string[])
  const groupableField = (f: FieldDef) => !f.localized && ((f.type === 'string' && Array.isArray(f.options?.list) && f.options!.list.length > 0) || f.type === 'boolean')
  const ordered = [...layout.properties, ...t.fields.filter((f) => !layout.properties.includes(f))]
  // The title is always the first column; it can still be filtered and sorted on.
  const tf = layout.title
  const tb = tf && builders.get(tf.name)
  if (tf && tb) out.push({ id: tf.name, label: fieldTitle(tf), icon: propertyIcon(tf, 'string'), builder: { ...tb, path: tf.name }, ops: opsFor(tb), field: tf, column: false, sortable: builderSortable(tb), groupable: false, editable: false })
  for (const f of ordered) {
    if (f.hidden === true || skip.has(f.name) || f.type === 'message') continue
    const pk = propertyKind(f, kindOf(f, schema))
    // TES-487: people filter by user id ("Me" or a member): one person ==, !=; a list "includes".
    if (f.type === 'user') {
      const many = opt(f, 'multiple') === true
      const builder: BuilderField = { path: f.name, label: fieldTitle(f), kind: many ? 'strings' : 'string', top: true }
      out.push({ id: f.name, label: fieldTitle(f), icon: propertyIcon(f, pk), builder, ops: many ? ['in', '!in', 'defined', '!defined'] : ['==', '!=', 'defined', '!defined'], field: f, person: many ? 'many' : 'one',
        column: true, sortable: false, groupable: false, editable: f.readOnly !== true })
      continue
    }
    // TES-482: a computed inverse relation: the rows carry [{ _id, title }]; it filters on has any / has none and
    // sorts by how many documents it lists. It is edited on the page (+ Add, Remove), not in a cell.
    if (f.type === 'inverse') {
      out.push({ id: f.name, label: fieldTitle(f), icon: propertyIcon(f, pk), builder: { path: f.name, label: fieldTitle(f), kind: 'other', top: true }, ops: ['defined', '!defined'], field: f,
        column: true, sortable: true, groupable: false, editable: false })
      continue
    }
    // TES-482 (N2): a rollup or a formula: computed on the server for each row (filters and sorts run there too). Its
    // operators follow what it returns; a list (show_original) filters on has a value or not. Never edited in a cell.
    if (f.type === 'rollup' || f.type === 'formula') {
      const kind = computedKind(f)
      const builder: BuilderField = { path: f.name, label: fieldTitle(f), kind, top: true }
      out.push({ id: f.name, label: fieldTitle(f), icon: propertyIcon(f, pk), builder, ops: kind === 'other' ? ['defined', '!defined'] : withWithin(opsFor(builder), kind), field: f,
        column: true, sortable: builderSortable(builder), groupable: kind === 'boolean' || kind === 'string', editable: false })
      continue
    }
    const b = builders.get(f.type === 'slug' ? `${f.name}.current` : f.name)
    const builder: BuilderField = b ? { ...b, path: f.name } : { path: f.name, label: fieldTitle(f), kind: 'other', top: true }
    out.push({
      id: f.name, label: fieldTitle(f), icon: propertyIcon(f, pk), builder, ops: withWithin(opsFor(builder), builder.kind), field: f,
      column: true, sortable: builderSortable(builder), groupable: groupableField(f), editable: f.readOnly !== true,
    })
  }
  // TES-522: a tree type's pages filter by their parent ("Parent page is This page": the sub-pages of the page a linked
  // view sits in). Not a column: the page tree shows it.
  const parent = t.tree ? t.fields.find((f) => f.name === 'parent' && f.type === 'reference') : undefined
  const pb = parent && builders.get('parent')
  if (parent && pb) out.push({ id: 'parent', label: 'Parent page', icon: ListTree, builder: { ...pb, path: 'parent', label: 'Parent page' }, ops: opsFor(pb), field: parent, column: false, sortable: false, groupable: false, editable: false })
  // TES-863: a document's language (types translated per document) and its sites (site-scoped types): columns Display
  // shows or hides, filtered with the list's Language entry and the Sites entry.
  if (isDocI18n(t)) out.push({ id: '_lang', label: 'Language', icon: Languages, meta: 'lang', builder: { path: '_lang', label: 'Language', kind: 'string', list: ctx.locales.map((l) => ({ value: l.id, title: l.title || l.id.toUpperCase() })), top: true, system: true },
    ops: ['==', '!='], column: true, sortable: true, groupable: false, editable: false })
  if (isSiteScoped(t)) out.push({ id: '_sites', label: 'Sites', icon: Globe, meta: 'sites', builder: { path: '_sites', label: 'Sites', kind: 'strings', top: true, system: true },
    ops: ['in', '!in', 'defined', '!defined'], column: true, sortable: false, groupable: false, editable: false })
  const sid = statusId(t)
  // TES-883: a type with a field `status` of its own keeps the two apart by name.
  const statusLabel = sid === '_status' ? 'Document status' : 'Status'
  out.push({ id: sid, label: statusLabel, icon: CircleDot, builder: { path: sid, label: statusLabel, kind: 'string', list: STATUS_LIST, top: true, system: true }, ops: ['==', '!='], status: true, column: true, sortable: false, groupable: false, editable: false })
  out.push({ id: '_updatedAt', label: 'Last edited', icon: Clock, builder: { path: '_updatedAt', label: 'Last edited', kind: 'datetime', top: true, system: true }, ops: withWithin(opsFor({ kind: 'datetime' }), 'datetime'), column: true, sortable: true, groupable: false, editable: false })
  out.push({ id: '_createdAt', label: 'Created', icon: CalendarPlus, builder: { path: '_createdAt', label: 'Created', kind: 'datetime', top: true, system: true }, ops: withWithin(opsFor({ kind: 'datetime' }), 'datetime'), column: true, sortable: true, groupable: false, editable: false })
  // TES-858: private fields are marked; a reader without content:private-fields sees "Hidden" in their cells.
  if (t.type === 'document') for (const v of out) if (v.field && isPrivateField(t, v.field)) v.private = true
  return out
}

/**
 * TES-522: the fields the later layouts use, as the server checks them (src/views/service.ts): top-level date and
 * datetime fields (calendar, timeline; a calendar also takes Created and Last edited), geopoint fields (map), number
 * fields (a chart's sum), fields a chart groups by, and the fields a record view can fill in (the type's own, not hidden,
 * not read-only, not computed; the title field leads every record view, so it is not in the list).
 */
export function fieldsForLayouts(t: TypeDef, fields: ViewField[]) {
  const top = (f: ViewField) => !!f.field && !f.field.localized && !f.id.includes('.')
  const dates = fields.filter((f) => top(f) && (f.field!.type === 'date' || f.field!.type === 'datetime'))
  const calendarDates = [...dates, ...fields.filter((f) => f.id === '_createdAt' || f.id === '_updatedAt')]
  const geos = fields.filter((f) => top(f) && f.field!.type === 'geopoint')
  const numbers = fields.filter((f) => top(f) && f.builder.kind === 'number')
  const chartable = fields.filter((f) => {
    if (f.status) return true
    if (!top(f) || f.person || f.field!.type === 'inverse' || (f.builder.kind === 'other' && (f.field!.type === 'rollup' || f.field!.type === 'formula'))) return false
    const k = f.builder.kind
    return (k === 'string' && f.field!.type !== 'image') || k === 'boolean' || k === 'reference' || k === 'references' || k === 'strings' || k === 'date' || k === 'datetime' || (k === 'number' && !!f.builder.list?.length)
  })
  const title = layoutOf(t).title?.name
  const recordFields = t.fields.filter((f) => f.name !== title && f.hidden !== true && f.readOnly !== true && !['inverse', 'message', 'rollup', 'formula'].includes(f.type) && !['parent', 'order', 'icon'].includes(f.name)).map((f) => f.name)
  return { dates, calendarDates, geos, numbers, chartable, recordFields }
}

/**
 * A view field by id. Unknown ids (a removed field) give a stub. TES-742: with the type, a field the menus leave out
 * (a hidden one, such as the built-in primary item `primaryCategory`) keeps its schema field, so its cells show the value
 * as the property does (a reference's title), not its JSON.
 */
export function fieldById(fields: ViewField[], id: string, t?: TypeDef): ViewField {
  const f = fields.find((x) => x.id === id)
  if (f) return f
  const field = t?.fields.find((x) => x.name === id)
  return { id, label: field ? fieldTitle(field) : id, icon: CircleDot, builder: { path: id, label: id, kind: 'other', top: true }, ops: ['defined', '!defined'], ...(field ? { field } : {}), column: true, sortable: false, groupable: false, editable: false }
}

/** The columns a view shows (an empty list means the type's properties, as on the server). */
export function columnsOf(view: Pick<DocumentView, 'columns' | 'kind' | 'groupBy'>, t: TypeDef): string[] {
  if (view.columns.length) return view.columns
  const props = layoutOf(t).properties.map((f) => f.name)
  const sel = t.preview?.select?.title
  const title = layoutOf(t).title?.name ?? (sel && t.fields.some((f) => f.name === sel) ? sel : ['title', 'name', 'label', 'heading', 'siteName', 'headline'].find((n) => t.fields.some((f) => f.name === n)))
  return (props.length ? props : t.fields.filter((f) => f.hidden !== true && f.name !== title && !['title', 'parent', 'order', 'icon', 'cover'].includes(f.name)).map((f) => f.name)).slice(0, 8)
}

// ---------------------------------------------------------------- filters in the builder's shape

export { toBuilderFilter }

/** A filter row as a view stores it; null while the row is incomplete (no field, or a value still missing). */
export function fromBuilderFilter(r: BuilderFilter, fields: ViewField[]): ViewCondition | null {
  if (!r.field) return null
  const f = fieldById(fields, r.field)
  return fromRow(r, { kind: f.builder.kind, ops: f.ops })
}
