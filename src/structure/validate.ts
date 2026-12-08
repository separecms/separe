// Validates desk structures with precise paths (like the schema meta-validator in src/schema/meta.ts).
import { parse, QueryError } from '../query/index.ts'
import type { Node } from '../query/parser.ts'
import type { SchemaIndex } from '../schema/builtins.ts'
import type { TypeDef } from '../schema/types.ts'
import { isObj } from '../lib/json.ts'
import { slugBase } from '../lib/text.ts'
import { ITEM_KINDS, type Structure, type StructureIssue, type StructureItem } from './types.ts'
import { BASE_DOC_ID, DOTTED_NAME, IDENT } from '../lib/names.ts'

export const ID_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,95}$/
export const MAX_DEPTH = 10
export const MAX_ITEMS = 1000
const TONES = ['default', 'accent', 'success', 'warning', 'danger']
/** Parameters every filter may use without declaring them. */
const IMPLICIT_PARAMS = ['site']
/** Extra parameters available inside a dynamic item's child template. */
export const TEMPLATE_PARAMS = ['value', 'title']

const COMMON = ['kind', 'id', 'title', 'icon', 'badge', 'roles', 'hiddenFor', 'sites', 'description']
const KEYS: Record<string, string[]> = {
  group: [...COMMON, 'children'],
  type: [...COMMON, 'type', 'filter', 'params', 'ordering', 'initialValues'],
  list: [...COMMON, 'types', 'filter', 'params', 'ordering', 'initialValues'],
  document: [...COMMON, 'type', 'documentId'],
  dynamic: [...COMMON, 'source', 'child', 'display', 'limit'],
  divider: ['kind', 'title', 'roles', 'hiddenFor', 'sites'],
  link: [...COMMON, 'url'],
  tool: [...COMMON, 'plugin', 'tool'],
  documentTypes: ['kind', 'exclude', 'roles', 'hiddenFor', 'sites'],
}

/** URL-safe slug used for default ids ("Leads from forms" → "leads-from-forms"). */
export function slugify(s: string): string {
  return slugBase(String(s ?? '')).slice(0, 64)
}

/** The path segment of an item (explicit id, or a default derived from its kind). */
export function itemId(item: StructureItem): string {
  const it = item as any
  if (typeof it.id === 'string' && it.id) return it.id
  switch (item.kind) {
    case 'type': return item.type
    case 'document': return item.documentId ?? item.type
    case 'tool': return `${item.plugin}-${item.tool}`
    case 'divider': case 'documentTypes': return ''
    default: return slugify(it.title ?? '')
  }
}

/** Accept `{ items }` or a bare array. */
export function normalizeStructure(input: unknown): Structure | null {
  if (input === null || input === undefined) return null
  if (Array.isArray(input)) return { items: input as StructureItem[] }
  return input as Structure
}

export interface CheckOptions {
  /** Project site ids (WS-C); unknown site references become warnings. */
  sites?: string[]
}

interface Ctx {
  issues: StructureIssue[]
  schema: SchemaIndex
  docTypes: Map<string, TypeDef>
  sites?: Set<string>
  count: number
}

/** All problems in a structure. Errors block saving; warnings are advisory. */
export function checkStructure(input: unknown, schema: SchemaIndex, opts: CheckOptions = {}): StructureIssue[] {
  const issues: StructureIssue[] = []
  const s = normalizeStructure(input)
  if (!isObj(s) || !Array.isArray(s.items)) return [{ path: '', message: 'Structure must be { "items": [ ... ] } (or a bare array of items)' }]
  const docTypes = new Map<string, TypeDef>()
  for (const t of schema.documentTypes()) docTypes.set(t.name, t)
  const ctx: Ctx = { issues, schema, docTypes, sites: opts.sites ? new Set(opts.sites) : undefined, count: 0 }
  if (s.title !== undefined && typeof s.title !== 'string') issues.push({ path: 'title', message: 'title must be a string' })
  for (const k of Object.keys(s)) if (k !== 'title' && k !== 'items') warn(ctx, k, `Unknown property "${k}" (expected "title" and "items")`)
  checkItems(s.items, 'items', ctx, 1, false)
  if (ctx.count > MAX_ITEMS) issues.push({ path: 'items', message: `Too many items (${ctx.count}); the limit is ${MAX_ITEMS}` })
  return issues
}

export const errorsOf = (issues: StructureIssue[]) => issues.filter((i) => i.level !== 'warning')

const err = (ctx: Ctx, path: string, message: string) => { ctx.issues.push({ path, message }) }
const warn = (ctx: Ctx, path: string, message: string) => { ctx.issues.push({ path, message, level: 'warning' }) }

function checkItems(items: unknown, path: string, ctx: Ctx, depth: number, inTemplate: boolean) {
  if (!Array.isArray(items)) return err(ctx, path, 'Expected an array of items')
  if (depth > MAX_DEPTH) return err(ctx, path, `Structure is nested too deeply (more than ${MAX_DEPTH} levels)`)
  const seen = new Map<string, number>()
  items.forEach((item, i) => {
    const p = `${path}[${i}]`
    ctx.count++
    if (!isObj(item)) return err(ctx, p, 'Item must be an object with a "kind"')
    checkItem(item as unknown as StructureItem, p, ctx, depth, inTemplate)
    if (!ITEM_KINDS.includes((item as any).kind)) return
    const id = itemId(item as unknown as StructureItem)
    if (!id) return
    const prev = seen.get(id)
    if (prev !== undefined) {
      const where = typeof (item as any).id === 'string' ? `${p}.id` : p
      err(ctx, where, `Duplicate id "${id}" among siblings (also used by ${path}[${prev}]); ids are URL segments and must be unique within a list`)
    } else seen.set(id, i)
  })
}

function checkItem(item: StructureItem, p: string, ctx: Ctx, depth: number, inTemplate: boolean) {
  const it = item as any
  if (typeof it.kind !== 'string' || !ITEM_KINDS.includes(it.kind)) {
    return err(ctx, `${p}.kind`, `Unknown item kind ${JSON.stringify(it.kind)}. Use one of: ${ITEM_KINDS.join(', ')}`)
  }
  for (const k of Object.keys(it)) if (!KEYS[it.kind].includes(k)) warn(ctx, `${p}.${k}`, `Unknown property "${k}" for a ${it.kind} item`)
  // common
  if (it.id !== undefined) {
    if (typeof it.id !== 'string') err(ctx, `${p}.id`, 'id must be a string')
    else if (!ID_RE.test(it.id) && !(inTemplate && /\$(value|title)/.test(it.id))) err(ctx, `${p}.id`, `id "${it.id}" must match ${ID_RE} (it is used as a URL segment)`)
  }
  if (it.title !== undefined && typeof it.title !== 'string') err(ctx, `${p}.title`, 'title must be a string')
  if (it.icon !== undefined && (typeof it.icon !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(it.icon))) err(ctx, `${p}.icon`, 'icon must be a lucide icon name in kebab-case, e.g. "inbox" or "file-text"')
  if (it.description !== undefined && typeof it.description !== 'string') err(ctx, `${p}.description`, 'description must be a string')
  for (const k of ['roles', 'hiddenFor', 'sites'] as const) {
    if (it[k] === undefined) continue
    if (!Array.isArray(it[k]) || it[k].some((x: unknown) => typeof x !== 'string' || !x)) { err(ctx, `${p}.${k}`, `${k} must be an array of non-empty strings`); continue }
    if (k === 'sites' && ctx.sites) it.sites.forEach((s: string, i: number) => { if (!ctx.sites!.has(s)) warn(ctx, `${p}.sites[${i}]`, `Unknown site "${s}"`) })
  }
  const params = inTemplate ? [...IMPLICIT_PARAMS, ...TEMPLATE_PARAMS] : IMPLICIT_PARAMS
  if (it.badge !== undefined) checkBadge(it, p, ctx, params)

  switch (item.kind) {
    case 'group': {
      if (typeof it.title !== 'string' || !it.title) err(ctx, `${p}.title`, 'Groups need a title')
      if (!Array.isArray(it.children)) err(ctx, `${p}.children`, 'Groups need "children": [ items ]')
      else {
        if (!it.children.length) warn(ctx, `${p}.children`, 'This group is empty')
        checkItems(it.children, `${p}.children`, ctx, depth + 1, inTemplate)
      }
      break
    }
    case 'type': {
      const t = checkTypeName(it.type, `${p}.type`, ctx)
      if (t?.singleton === true) warn(ctx, `${p}.type`, `"${t.name}" is a singleton; use { "kind": "document", "type": "${t.name}" } to open it directly`)
      checkListOptions(it, p, ctx, t ? [t] : [], params)
      break
    }
    case 'list': {
      if (typeof it.title !== 'string' || !it.title) err(ctx, `${p}.title`, 'Lists need a title')
      let types: TypeDef[] = []
      if (it.types !== undefined) {
        if (!Array.isArray(it.types) || !it.types.length) err(ctx, `${p}.types`, 'types must be a non-empty array of document type names')
        else types = it.types.map((n: unknown, i: number) => checkTypeName(n, `${p}.types[${i}]`, ctx)).filter(Boolean) as TypeDef[]
      }
      if (typeof it.filter !== 'string' || !it.filter.trim()) err(ctx, `${p}.filter`, 'Lists need a GROQ filter, e.g. "status == \\"new\\"" (use a type item for an unfiltered list)')
      checkListOptions(it, p, ctx, types, params)
      break
    }
    case 'document': {
      const t = checkTypeName(it.type, `${p}.type`, ctx)
      if (it.documentId !== undefined && (typeof it.documentId !== 'string' || !BASE_DOC_ID.test(it.documentId)) && !(inTemplate && /\$(value|title)/.test(String(it.documentId)))) {
        err(ctx, `${p}.documentId`, 'documentId must be a valid document id (letters, digits, "_" and "-"; no "drafts." prefix)')
      }
      if (t?.singleton === true && it.documentId !== undefined && it.documentId !== t.name) err(ctx, `${p}.documentId`, `Singleton "${t.name}" always has the id "${t.name}"; remove documentId`)
      // WS-C per-site singletons: without documentId the item opens the current site's document (or one row per site).
      if (t?.singleton === 'perSite' && typeof it.documentId === 'string' && !it.documentId.startsWith(`${t.name}--`) && !inTemplate) err(ctx, `${p}.documentId`, `Per-site singleton ids look like "${t.name}--<site>"; omit documentId to follow the site switcher`)
      if (t && !t.singleton && it.documentId === undefined) err(ctx, `${p}.documentId`, `"${t.name}" is not a singleton, so a document item needs a documentId`)
      break
    }
    case 'dynamic': {
      if (typeof it.id !== 'string') err(ctx, `${p}.id`, 'Dynamic items need an id')
      checkSource(it.source, `${p}.source`, ctx, params)
      if (it.display !== undefined && it.display !== 'inline' && it.display !== 'folder') err(ctx, `${p}.display`, 'display must be "inline" or "folder"')
      if (it.display === 'folder' && !it.title) err(ctx, `${p}.title`, 'Folder-style dynamic items need a title')
      if (it.limit !== undefined && (!Number.isInteger(it.limit) || it.limit < 1 || it.limit > 200)) err(ctx, `${p}.limit`, 'limit must be an integer between 1 and 200')
      if (!isObj(it.child)) err(ctx, `${p}.child`, 'Dynamic items need a "child" template item (type, list, group or document)')
      else if (!['type', 'list', 'group', 'document'].includes(it.child.kind)) err(ctx, `${p}.child.kind`, 'The child template must be a type, list, group or document item')
      else {
        ctx.count++
        checkItem(it.child, `${p}.child`, ctx, depth + 1, true)
      }
      break
    }
    case 'link': {
      if (typeof it.title !== 'string' || !it.title) err(ctx, `${p}.title`, 'Links need a title')
      if (typeof it.url !== 'string' || !/^(https?:\/\/|mailto:|\/)/.test(it.url)) err(ctx, `${p}.url`, 'url must start with https://, http://, mailto: or /')
      break
    }
    case 'tool': {
      if (typeof it.plugin !== 'string' || !it.plugin) err(ctx, `${p}.plugin`, 'Tool items need the plugin name')
      if (typeof it.tool !== 'string' || !it.tool) err(ctx, `${p}.tool`, 'Tool items need the tool name')
      break
    }
    case 'documentTypes': {
      if (it.exclude !== undefined) {
        if (!Array.isArray(it.exclude)) err(ctx, `${p}.exclude`, 'exclude must be an array of type names')
        else it.exclude.forEach((n: unknown, i: number) => { if (typeof n !== 'string' || !ctx.docTypes.has(n)) warn(ctx, `${p}.exclude[${i}]`, `"${String(n)}" is not a document type`) })
      }
      break
    }
    case 'divider': break
  }
}

function checkTypeName(name: unknown, path: string, ctx: Ctx): TypeDef | undefined {
  if (typeof name !== 'string' || !name) { err(ctx, path, 'A document type name is required'); return }
  const t = ctx.docTypes.get(name)
  if (!t) {
    const other = ctx.schema.get(name)
    const known = [...ctx.docTypes.keys()]
    if (other) err(ctx, path, `"${name}" is ${name.startsWith('separe.') ? 'a built-in asset type' : 'an object type'}, not a document type`)
    else {
      const list = known.length > 8 ? `${known.slice(0, 8).join(', ')} and ${known.length - 8} more` : known.join(', ')
      ctx.issues.push({ path, code: 'unknown_type', type: name, message: `Unknown document type "${name}"`,
        hint: `Point the item at an existing document type${list ? ` (${list})` : ''} or remove it; the type may have been renamed or removed, e.g. by forms split. Then redeploy the Structure` })
    }
  }
  return t
}

function checkListOptions(it: any, p: string, ctx: Ctx, types: TypeDef[], params: string[]) {
  const declared = checkParams(it.params, `${p}.params`, ctx)
  if (it.filter !== undefined) {
    if (typeof it.filter !== 'string') err(ctx, `${p}.filter`, 'filter must be a GROQ-lite expression string')
    else if (it.filter.trim()) checkFilter(it.filter, `${p}.filter`, ctx, [...params, ...declared], types)
  }
  if (it.ordering !== undefined) {
    if (!Array.isArray(it.ordering)) err(ctx, `${p}.ordering`, 'ordering must be an array like [{ "field": "_createdAt", "direction": "desc" }]')
    else it.ordering.forEach((o: any, i: number) => {
      if (!isObj(o) || typeof o.field !== 'string' || !DOTTED_NAME.test(o.field)) return err(ctx, `${p}.ordering[${i}].field`, 'field must be a field path like "publishedAt" or "seo.title"')
      if (o.direction !== undefined && o.direction !== 'asc' && o.direction !== 'desc') err(ctx, `${p}.ordering[${i}].direction`, 'direction must be "asc" or "desc"')
      checkFieldName(o.field.split('.')[0], `${p}.ordering[${i}].field`, ctx, types)
    })
  }
  if (it.initialValues !== undefined) {
    if (!isObj(it.initialValues)) err(ctx, `${p}.initialValues`, 'initialValues must be an object of field values, e.g. { "status": "new" }')
    else for (const k of Object.keys(it.initialValues)) {
      if (k.startsWith('_')) err(ctx, `${p}.initialValues.${k}`, 'System fields (starting with "_") cannot be set as initial values')
      else checkFieldName(k, `${p}.initialValues.${k}`, ctx, types)
    }
  }
}

function checkParams(params: unknown, path: string, ctx: Ctx): string[] {
  if (params === undefined) return []
  if (!isObj(params)) { err(ctx, path, 'params must be an object, e.g. { "status": "new" }'); return [] }
  for (const [k, v] of Object.entries(params)) {
    if (!IDENT.test(k)) err(ctx, `${path}.${k}`, 'Parameter names must be identifiers (letters, digits, "_")')
    if (k.startsWith('_')) err(ctx, `${path}.${k}`, 'Parameter names starting with "_" are reserved')
    if (v !== null && typeof v === 'object' && !Array.isArray(v) && !isObj(v)) err(ctx, `${path}.${k}`, 'Parameter values must be JSON')
  }
  return Object.keys(params)
}

function checkFieldName(name: string, path: string, ctx: Ctx, types: TypeDef[]) {
  if (!types.length || name.startsWith('_')) return
  if (types.some((t) => t.fields?.some((f) => f.name === name))) return
  warn(ctx, path, `No field "${name}" on ${types.map((t) => t.name).join(' / ')}`)
}

function checkBadge(it: any, p: string, ctx: Ctx, params: string[]) {
  const b = it.badge
  const path = `${p}.badge`
  if (b === 'count') {
    if (!['type', 'list'].includes(it.kind)) err(ctx, path, `"count" badges count a document list; on a ${it.kind} item use { "query": "count(*[...])" }`)
    return
  }
  if (!isObj(b)) return err(ctx, path, 'badge must be "count" or { "query"?, "filter"?, "from"?, "params"?, "tone"? }')
  for (const k of Object.keys(b)) if (!['query', 'filter', 'from', 'params', 'tone'].includes(k)) warn(ctx, `${path}.${k}`, `Unknown badge property "${k}"`)
  if (b.tone !== undefined && !TONES.includes(b.tone as string)) err(ctx, `${path}.tone`, `tone must be one of ${TONES.join(', ')}`)
  const declared = checkParams(b.params, `${path}.params`, ctx)
  if ([b.query, b.filter, b.from].filter((x) => x !== undefined).length > 1) return err(ctx, path, 'Use one of "query", "filter" or "from" in a badge')
  if (b.from !== undefined) {
    if (it.kind !== 'group') return err(ctx, `${path}.from`, `"from" sums child badges and only works on group items; on a ${it.kind} item use "filter"`)
    const ids = Array.isArray(b.from) ? b.from : [b.from]
    if (!ids.length || ids.some((x: unknown) => typeof x !== 'string' || !x)) return err(ctx, `${path}.from`, 'from must be a child item id or an array of child ids')
    // Generated children have ids only at resolve time; static ones can be checked now.
    const children: any[] = Array.isArray(it.children) ? it.children.filter(isObj) : []
    if (children.some((c) => c.kind === 'dynamic' || c.kind === 'documentTypes')) return
    ids.forEach((id: string, i: number) => {
      const at = Array.isArray(b.from) ? `${path}.from[${i}]` : `${path}.from`
      const c = children.find((x) => itemId(x) === id)
      if (!c) warn(ctx, at, `No child with id "${id}" (children: ${children.map(itemId).filter(Boolean).join(', ')})`)
      else if (c.badge === undefined) warn(ctx, at, `Child "${id}" has no badge to sum`)
    })
    return
  }
  if (b.filter !== undefined) {
    if (!['type', 'list'].includes(it.kind)) return err(ctx, `${path}.filter`, `"filter" narrows the item's own list and only works on type and list items; on a ${it.kind} item use "from" or "query"`)
    if (typeof b.filter !== 'string' || !b.filter.trim()) return err(ctx, `${path}.filter`, 'filter must be a GROQ-lite condition, e.g. "_submission.status == \\"new\\""')
    const types = (it.kind === 'type' ? [it.type] : Array.isArray(it.types) ? it.types : []).map((n: unknown) => ctx.docTypes.get(String(n))).filter(Boolean) as TypeDef[]
    checkFilter(b.filter, `${path}.filter`, ctx, [...params, ...declared, ...(isObj(it.params) ? Object.keys(it.params) : [])], types)
    return
  }
  if (b.query === undefined) {
    if (!['type', 'list'].includes(it.kind)) err(ctx, `${path}.query`, `A ${it.kind} item needs a badge query or "from", e.g. { "from": "new" } or "count(*[_type == \\"lead\\" && status == \\"new\\"])"`)
    return
  }
  if (typeof b.query !== 'string' || !b.query.trim()) return err(ctx, `${path}.query`, 'query must be a GROQ-lite expression returning a number (e.g. count(*[...]))')
  checkQuery(b.query, `${path}.query`, ctx, [...params, ...declared, ...(isObj(it.params) ? Object.keys(it.params) : [])])
}

function checkSource(src: unknown, path: string, ctx: Ctx, params: string[]) {
  if (!isObj(src)) return err(ctx, path, 'source must be { "query" } | { "taxonomy" } | { "sites": true } | { "distinct": { "type", "field" } }')
  const keys = Object.keys(src).filter((k) => k !== 'params')
  if (keys.length !== 1 || !['query', 'taxonomy', 'sites', 'distinct'].includes(keys[0])) {
    return err(ctx, path, 'source must have exactly one of "query", "taxonomy", "sites" or "distinct"')
  }
  const s = src as any
  if ('query' in s) {
    const declared = checkParams(s.params, `${path}.params`, ctx)
    if (typeof s.query !== 'string' || !s.query.trim()) return err(ctx, `${path}.query`, 'query must be a GROQ-lite query returning an array of values or { value, title } objects')
    checkQuery(s.query, `${path}.query`, ctx, [...params, ...declared])
  } else if ('taxonomy' in s) {
    checkTypeName(s.taxonomy, `${path}.taxonomy`, ctx)
  } else if ('sites' in s) {
    if (s.sites !== true) err(ctx, `${path}.sites`, 'Use { "sites": true }')
    else if (ctx.sites && !ctx.sites.size) warn(ctx, `${path}.sites`, 'The project has no sites configured yet')
  } else if ('distinct' in s) {
    const d = s.distinct
    if (!isObj(d)) return err(ctx, `${path}.distinct`, 'distinct must be { "type": "<document type>", "field": "<field>" }')
    const t = checkTypeName(d.type, `${path}.distinct.type`, ctx)
    for (const k of ['field', 'titleField'] as const) {
      if (d[k] === undefined && k === 'titleField') continue
      if (typeof d[k] !== 'string' || !DOTTED_NAME.test(d[k] as string)) { err(ctx, `${path}.distinct.${k}`, `${k} must be a field path like "formKey"`); continue }
      if (t) checkFieldName(String(d[k]).split('.')[0], `${path}.distinct.${k}`, ctx, [t])
    }
  }
}

function parseOrIssue(expr: string, path: string, ctx: Ctx): Node | undefined {
  if (expr.length > 10_000) { err(ctx, path, 'Expression is longer than 10 KB'); return }
  try { return parse(expr) } catch (e) {
    err(ctx, path, `Invalid GROQ-lite: ${e instanceof QueryError ? e.message : String((e as Error)?.message ?? e)}`)
  }
}

/** A filter is a boolean condition evaluated per document, e.g. `status == "new" && defined(formKey)`. */
function checkFilter(expr: string, path: string, ctx: Ctx, params: string[], types: TypeDef[]) {
  const ast = parseOrIssue(expr, path, ctx)
  if (!ast) return
  if (ast.t === 'everything' || ast.t === 'filter' || ast.t === 'project' || ast.t === 'order' || ast.t === 'slice' || ast.t === 'element') {
    return err(ctx, path, 'A filter is the condition inside *[...], e.g. status == "new"; not a whole query')
  }
  if (ast.t === 'lit' && typeof ast.v !== 'boolean') err(ctx, path, 'A filter must be a condition')
  const found = walk(ast)
  for (const name of found.params) if (!params.includes(name)) err(ctx, path, `Unknown parameter $${name}; declare it in "params"${params.length ? ` (available: ${params.map((x) => '$' + x).join(', ')})` : ''}`)
  for (const a of found.attrs) checkFieldName(a, path, ctx, types)
}

function checkQuery(expr: string, path: string, ctx: Ctx, params: string[]) {
  const ast = parseOrIssue(expr, path, ctx)
  if (!ast) return
  for (const name of walk(ast).params) if (!params.includes(name)) err(ctx, path, `Unknown parameter $${name}; declare it in "params"`)
}

/** Parameters used anywhere, and attribute names read from the document at the top scope. */
function walk(n: Node): { params: Set<string>; attrs: Set<string> } {
  const params = new Set<string>()
  const attrs = new Set<string>()
  const visit = (x: Node | null | undefined, top: boolean) => {
    if (!x) return
    switch (x.t) {
      case 'param': params.add(x.name); break
      case 'attr': if (x.base === null) { if (top) attrs.add(x.name) } else visit(x.base, top); break
      case 'array': x.items.forEach((i) => visit(i.e, top)); break
      case 'object': x.entries.forEach((e) => { if ('spread' in e) visit(e.spread, false); else if ('cond' in e) { visit(e.cond, false); visit(e.then, false) } else visit(e.e, false) }); break
      case 'filter': visit(x.base, top); visit(x.cond, false); break
      case 'element': visit(x.base, top); visit(x.index, top); break
      case 'slice': visit(x.base, top); visit(x.from, top); visit(x.to, top); break
      case 'deref': case 'flat': visit(x.base, top); break
      case 'project': visit(x.base, top); visit(x.obj, false); break
      case 'bin': case 'pair': visit(x.l, top); visit(x.r, top); break
      case 'not': case 'neg': visit(x.e, top); break
      case 'call': x.args.forEach((a) => visit(a, top)); break
      case 'order': visit(x.base, top); x.terms.forEach((t) => visit(t.e, false)); break
      case 'score': visit(x.base, top); x.args.forEach((a) => visit(a, false)); break // TES-021
      case 'tuple': x.items.forEach((a) => visit(a, top)); break
    }
  }
  visit(n, true)
  return { params, attrs }
}
