// TES-522 (0.77, TES-482 milestone 2): a linked view of another database inside rich text, as in Notion. A block member
// of a Portable Text field (`of: [{ type: 'block' }, { type: 'databaseView' }]`): { _type: "databaseView", _key, view },
// where `view` is the id of a saved view of any document type in the same dataset (list_views), or a default view
// ("default.<type>.table"). The block stores nothing else: no type, title, rows or counts. Who reads the page reads the
// view's rows with their own access (the rows route, MCP query_view), so a reader who cannot read the view's type sees
// a placeholder, and private documents stay out of the rows (src/views/service.ts). Websites do not render it: a view is
// a Studio and agent concept (the view's "How to get" panel gives the GROQ for a website that wants the same list).
// TES-522: the block may carry its own filters and sort, as Notion's linked database: { view, filter?, sort?,
// filterMode? }. Its filters add to the view's (filterMode "and", the default) or replace them ("replace"); its sort
// replaces the view's. "@page" in a filter is the page the block sits in. Checked here for their shape; the fields are
// checked against the view's type when the rows are read (a part that does not fit is left out with a warning).
import { defineFieldType, type FieldIssue } from '../registry.ts'
import { isObj } from '../../../lib/json.ts'
import { FILTER_MODES, VIEW_ID, VIEW_LIMITS, VIEW_OPS } from '../../../views/types.ts'

/** A saved view id, or a default view id ("default.<type>.table" / ".board"). */
export const LINKED_VIEW_ID = new RegExp(`${VIEW_ID.source}|^default\\.[a-z][a-zA-Z0-9]{0,63}\\.(table|board)$`)
const DEFAULT_VIEW = /^default\.([a-z][a-zA-Z0-9]{0,63})\.(table|board)$/
const KEYS = new Set(['view', 'filter', 'sort', 'filterMode'])
const FILTER_HINT = 'filter is a list of { "field", "op", "value"? } or { "any": [conditions] }, e.g. [{ "field": "project", "op": "==", "value": "@page" }]'
/** The longest field name and text value of the block's own filters (a filter compares, it does not store). */
const MAX_FIELD = 200
const MAX_VALUE = 1000
const CONDITION_KEYS = new Set(['field', 'op', 'value'])

/** TES-522: the shape of the block's own filters and sort (the fields are checked when the rows are read). */
function linkedIssues(value: Record<string, unknown>): FieldIssue[] {
  const out: FieldIssue[] = []
  const cond = (c: unknown, at: string, inGroup: boolean) => {
    if (!isObj(c)) return out.push({ code: 'type_mismatch', level: 'error', at, message: 'A filter is { field, op, value? }', hint: FILTER_HINT })
    if (!inGroup && 'any' in c) {
      if (!Array.isArray(c.any) || c.any.length < 1 || c.any.length > VIEW_LIMITS.group) return out.push({ code: 'type_mismatch', level: 'error', at: `${at}.any`, message: `An OR group lists 1 to ${VIEW_LIMITS.group} conditions`, hint: FILTER_HINT })
      c.any.forEach((x, j) => cond(x, `${at}.any[${j}]`, true))
      for (const k of Object.keys(c)) if (!k.startsWith('_') && k !== 'any') out.push({ code: 'unknown_field', level: 'warning', at: `${at}.${k}`, message: 'An OR group has only "any": this key is ignored' })
      return
    }
    if (typeof c.field !== 'string' || !c.field || c.field.length > MAX_FIELD) out.push({ code: 'type_mismatch', level: 'error', at: `${at}.field`, message: `field names a field of the view's type (at most ${MAX_FIELD} characters)`, hint: FILTER_HINT })
    if (!(VIEW_OPS as readonly unknown[]).includes(c.op)) out.push({ code: 'type_mismatch', level: 'error', at: `${at}.op`, received: c.op, message: 'op is not a view operator', hint: `Operators: ${VIEW_OPS.join(' ')}` })
    const v = c.value
    if (v !== undefined && v !== null && typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') out.push({ code: 'type_mismatch', level: 'error', at: `${at}.value`, message: 'value is a string, number or boolean', hint: FILTER_HINT })
    else if (typeof v === 'string' && v.length > MAX_VALUE) out.push({ code: 'type_mismatch', level: 'error', at: `${at}.value`, message: `value is at most ${MAX_VALUE} characters`, hint: 'A filter compares a short value: a document id, "@page", a choice, a date or a few words' })
    for (const k of Object.keys(c)) if (!k.startsWith('_') && !CONDITION_KEYS.has(k)) out.push({ code: 'unknown_field', level: 'warning', at: `${at}.${k}`, message: 'A filter has field, op and value: this key is ignored' })
  }
  if (value.filter !== undefined && value.filter !== null) {
    if (!Array.isArray(value.filter) || value.filter.length > VIEW_LIMITS.filter) out.push({ code: 'type_mismatch', level: 'error', at: 'filter', message: `filter must be a list of at most ${VIEW_LIMITS.filter} conditions`, hint: FILTER_HINT })
    else value.filter.forEach((c, i) => cond(c, `filter[${i}]`, false))
  }
  if (value.sort !== undefined && value.sort !== null) {
    const hint = 'sort is a list of { "field", "dir": "asc" | "desc" }, e.g. [{ "field": "due", "dir": "asc" }]'
    if (!Array.isArray(value.sort) || value.sort.length > VIEW_LIMITS.sort) out.push({ code: 'type_mismatch', level: 'error', at: 'sort', message: `sort must be a list of at most ${VIEW_LIMITS.sort}`, hint })
    else value.sort.forEach((s, i) => {
      if (!isObj(s) || typeof s.field !== 'string' || !s.field || (s.dir !== undefined && s.dir !== 'asc' && s.dir !== 'desc')) out.push({ code: 'type_mismatch', level: 'error', at: `sort[${i}]`, message: 'A sort is { field, dir: "asc" | "desc" }', hint })
    })
  }
  if (value.filterMode !== undefined && value.filterMode !== null && !(FILTER_MODES as readonly unknown[]).includes(value.filterMode)) {
    out.push({ code: 'type_mismatch', level: 'error', at: 'filterMode', received: value.filterMode, message: 'filterMode is "and" or "replace"', hint: '"and" (default): the block\'s filters add to the view\'s; "replace": only the block\'s filters apply' })
  }
  return out
}

export const databaseViewType = defineFieldType({
  name: 'databaseView', title: 'Linked view', category: 'content', memberOnly: true,
  description: 'A view of another database inside rich text (a Notion-style linked view): { _type: "databaseView", _key, view: "<view id>", filter?, sort?, filterMode? }. Only valid as a Portable Text member: of: [{ type: "block" }, { type: "databaseView" }]. The Studio shows the view\'s rows in its layout, read with the reader\'s own access. filter and sort are the block\'s own (added to the view\'s filters, or instead of them with filterMode "replace"; the sort replaces the view\'s); "@page" in a filter is the page the block sits in.',
  checkDef(f, ctx) {
    if (!ctx.member) return [{ path: `${ctx.path}.type`, message: '"databaseView" is a block of rich text: add { "type": "databaseView" } to a Portable Text field\'s "of", next to { "type": "block" }' }]
    // One shape everywhere: the Markdown line, the Studio block and typegen know the block as `databaseView`.
    if (f.name !== undefined) return [{ path: `${ctx.path}.name`, message: '"databaseView" takes no name: its blocks are always { "_type": "databaseView" }. Remove "name"' }]
    return []
  },
  isEmpty: (v) => isObj(v) && (typeof v.view !== 'string' || !v.view),
  validate(value, _f, ctx) {
    if (!isObj(value)) return [ctx.mismatch('{"_type":"databaseView","view":"<view id>"}', value)]
    const out: FieldIssue[] = []
    if (value.view === undefined || value.view === null || value.view === '') {
      out.push({ code: 'required', level: 'error', at: 'view', message: 'Pick the view this block shows', hint: 'Set view to the id of a saved view (list_views { type }), e.g. "tasks-by-status", or "default.<type>.table"' })
    } else if (typeof value.view !== 'string' || !LINKED_VIEW_ID.test(value.view)) {
      out.push({ code: 'type_mismatch', level: 'error', at: 'view', received: value.view, message: 'view must be a view id', hint: 'A saved view id (1–64 letters, digits, _ or -) from list_views, or "default.<type>.table"' })
    } else {
      // The page names its view to everyone who reads it: never a private type's default view (its name is in the
      // id), a type that does not exist, or someone's personal view (other readers cannot see it).
      const hint = 'Use a shared view of a type the page\'s readers may know (list_views { type }), e.g. "default.<type>.table" of a public type'
      const d = DEFAULT_VIEW.exec(value.view)
      if (d) {
        const t = ctx.schema.get(d[1])
        if (!t || t.type !== 'document' || d[1].startsWith('separe.')) out.push({ code: 'view_unavailable', level: 'error', at: 'view', received: value.view, message: `"${d[1]}" is not a document type of this schema`, hint })
        else if (t.visibility === 'private' && t.perDocumentVisibility !== true) out.push({ code: 'view_unavailable', level: 'error', at: 'view', received: value.view, message: 'A default view of a private type would show the type\'s name on the page', hint: 'Save a shared view of the type under a neutral id and link that one' })
      } else if (ctx.savedView) {
        const v = ctx.savedView(value.view)
        if (v === undefined) out.push({ code: 'view_missing', level: 'warning', at: 'view', received: value.view, message: `View "${value.view}" does not exist in this dataset: the page shows a placeholder`, hint })
        else if (v.personal) out.push({ code: 'view_unavailable', level: 'error', at: 'view', received: value.view, message: 'A personal view: other readers of the page cannot see it', hint: 'Link a shared view (save the view for everyone first)' })
      }
    }
    out.push(...linkedIssues(value)) // TES-522
    for (const k of Object.keys(value)) if (!k.startsWith('_') && !KEYS.has(k)) out.push({ code: 'unknown_field', level: 'warning', at: k, expected: [...KEYS] })
    return out
  },
  normalize(v) {
    if (!isObj(v)) return v
    v._type ??= 'databaseView'
    if (v.view === undefined && typeof v.id === 'string') { v.view = v.id; delete v.id }
    if (typeof v.view === 'string') v.view = v.view.trim()
    // TES-522: no empty own filters or sort, and "and" is the default mode.
    if (Array.isArray(v.filter) && !v.filter.length) delete v.filter
    if (Array.isArray(v.sort) && !v.sort.length) delete v.sort
    if (v.filterMode === 'and' || v.filterMode === null) delete v.filterMode
    return v
  },
  tsType: () => 'SepareDatabaseView',
  agentHint: () => '{"_type":"databaseView","view":"<view id>","filter"?:[{"field":"project","op":"==","value":"@page"}],"sort"?:[{"field":"due","dir":"asc"}],"filterMode"?:"and"|"replace"} between blocks of rich text; the view id comes from list_views { type } (a shared view, or "default.<type>.table"); filter and sort are the block\'s own ("@page" = the page it sits in); read its rows as the page shows them with query_view { id: view, pageId: <page id>, block: <_key> }',
  describe: () => 'databaseView',
  translatable: () => false,
  groq: 'Not rendered on websites: a linked view is a Studio and agent concept. Read the view\'s rows with POST /v1/projects/<id>/datasets/<dataset>/views/<view>/rows (MCP query_view), or its GROQ from the view\'s "How to get" panel.',
})
