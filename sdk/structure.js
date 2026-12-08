// separe/structure: define the Studio desk structure in code, with a builder close to Sanity's Structure Builder (`S`).
// The builder compiles to the JSON tree the server stores in settings.structure (docs/guides/structure.md). Zero dependencies.

export class StructureBuilderError extends Error {
  constructor(message, path) {
    super(path ? `${message} (at ${path})` : message)
    this.name = 'StructureBuilderError'
    this.path = path
  }
}

const isPlain = (v) => typeof v === 'object' && v !== null && !Array.isArray(v) && !(v instanceof Builder)
const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined))

/** Base class: every builder is immutable (each call returns a copy), like Sanity's. */
class Builder {
  constructor(spec = {}) { this.spec = spec }
  _set(patch) { return new this.constructor({ ...this.spec, ...patch }) }
  id(id) { return this._set({ id }) }
  title(title) { return this._set({ title }) }
  /** A lucide icon name, e.g. "inbox". */
  icon(icon) { return this._set({ icon }) }
  description(description) { return this._set({ description }) }
  /** "count" or { query, params?, tone? } */
  badge(badge) { return this._set({ badge }) }
  roles(roles) { return this._set({ roles }) }
  hiddenFor(roles) { return this._set({ hiddenFor: roles }) }
  sites(sites) { return this._set({ sites }) }
  getId() { return this.spec.id }
  getTitle() { return this.spec.title }
  toJSON() { return this.serialize('') }
}

const COMMON = (s) => ({ id: s.id, title: s.title, icon: s.icon, description: s.description, badge: s.badge, roles: s.roles, hiddenFor: s.hiddenFor, sites: s.sites })

class ListBuilder extends Builder {
  items(items) { return this._set({ items }) }
  getItems() { return this.spec.items ?? [] }
  serialize(path = '') {
    const s = this.spec
    if (!s.title && path) throw new StructureBuilderError('S.list() needs a title', path)
    return clean({ kind: 'group', ...COMMON(s), id: s.id ?? slug(s.title), children: serializeItems(s.items ?? [], `${path}.children`) })
  }
}

class ListItemBuilder extends Builder {
  /** The pane this item opens: S.list(), S.documentTypeList(), S.documentList(), S.document() or S.dynamic(). */
  child(child) {
    if (typeof child === 'function') throw new StructureBuilderError('child must be a builder, not a function: Separe resolves dynamic children on the server, use S.dynamic() instead')
    return this._set({ child })
  }
  /** Shorthand: a list item for one document type (when no child is set). */
  schemaType(type) { return this._set({ schemaType: type }) }
  serialize(path = '') {
    const s = this.spec
    let child = s.child ?? (s.schemaType ? new DocumentTypeListBuilder({ type: s.schemaType }) : undefined)
    if (!child) throw new StructureBuilderError('S.listItem() needs .child(...) or .schemaType(...)', path)
    let inner
    if (child instanceof Builder) {
      // The child inherits the item's title, and its id (the URL segment) comes from the item's title.
      const patch = {}
      if (child.spec.title === undefined && s.title !== undefined) patch.title = s.title
      if (child.spec.id === undefined && !s.id && s.title && (child instanceof ListBuilder || child instanceof DocumentListBuilder || child instanceof DynamicBuilder)) patch.id = slug(s.title)
      inner = child._set(patch).serialize(path)
    } else inner = child
    if (!isPlain(inner) || typeof inner.kind !== 'string') throw new StructureBuilderError('Unsupported child', path)
    // Values set on the list item win over the child's.
    const merged = { ...inner, ...clean(COMMON(s)) }
    if (merged.kind === 'dynamic' && !merged.display) merged.display = 'folder'
    return merged
  }
}

class DocumentTypeListBuilder extends Builder {
  schemaType(type) { return this._set({ type }) }
  filter(filter) { return this._set({ filter }) }
  params(params) { return this._set({ params }) }
  /** [{ field, direction }] (Sanity's `by` array or an ordering object with `by` are accepted too). */
  defaultOrdering(ordering) { return this._set({ ordering: orderingOf(ordering) }) }
  initialValues(initialValues) { return this._set({ initialValues }) }
  apiVersion() { return this }
  serialize(path = '') {
    const s = this.spec
    if (!s.type) throw new StructureBuilderError('S.documentTypeList() needs a type', path)
    return clean({ kind: 'type', ...COMMON(s), type: s.type, filter: s.filter ? stripTypeFilter(s.filter, [s.type]) : undefined, params: s.params, ordering: s.ordering, initialValues: s.initialValues })
  }
}

class DocumentListBuilder extends Builder {
  /** One type (Sanity compatible). */
  schemaType(type) { return this._set({ types: [type] }) }
  types(types) { return this._set({ types }) }
  filter(filter) { return this._set({ filter }) }
  params(params) { return this._set({ params }) }
  defaultOrdering(ordering) { return this._set({ ordering: orderingOf(ordering) }) }
  initialValues(initialValues) { return this._set({ initialValues }) }
  apiVersion() { return this }
  serialize(path = '') {
    const s = this.spec
    if (!s.filter) throw new StructureBuilderError('S.documentList() needs .filter(...); use S.documentTypeList(type) for an unfiltered list', path)
    if (!s.title) throw new StructureBuilderError('S.documentList() needs a title', path)
    return clean({ kind: 'list', ...COMMON(s), id: s.id ?? slug(s.title), types: s.types, filter: stripTypeFilter(s.filter, s.types), params: s.params, ordering: s.ordering, initialValues: s.initialValues })
  }
}

class DocumentBuilder extends Builder {
  schemaType(type) { return this._set({ type }) }
  documentId(documentId) { return this._set({ documentId }) }
  /** Sanity's S.document().views([...]) has no equivalent yet; accepted and ignored. */
  views() { return this }
  serialize(path = '') {
    const s = this.spec
    if (!s.type) throw new StructureBuilderError('S.document() needs .schemaType(...)', path)
    return clean({ kind: 'document', ...COMMON(s), type: s.type, documentId: s.documentId })
  }
}

class DynamicBuilder extends Builder {
  source(source) { return this._set({ source }) }
  /** One generated item per distinct value of `field` in documents of `type`. */
  distinct(type, field, opts = {}) { return this._set({ source: { distinct: clean({ type, field, titleField: opts.titleField }) } }) }
  /** A GROQ query returning values or { value, title, icon? } objects. */
  fromQuery(query, params) { return this._set({ source: clean({ query, params }) }) }
  fromTaxonomy(taxonomy) { return this._set({ source: { taxonomy } }) }
  fromSites() { return this._set({ source: { sites: true } }) }
  /** Template for each generated item; `$value` and `$title` are replaced (and passed to filters as parameters). */
  child(child) { return this._set({ child }) }
  display(display) { return this._set({ display }) }
  limit(limit) { return this._set({ limit }) }
  serialize(path = '') {
    const s = this.spec
    if (!s.source) throw new StructureBuilderError('S.dynamic() needs a source: .distinct(), .fromQuery(), .fromTaxonomy() or .fromSites()', path)
    if (!s.child) throw new StructureBuilderError('S.dynamic() needs a .child(...) template', path)
    const child = s.child instanceof Builder ? s.child.serialize(`${path}.child`) : s.child
    return clean({ kind: 'dynamic', ...COMMON(s), id: s.id ?? (s.title ? slug(s.title) : undefined), source: s.source, child, display: s.display, limit: s.limit })
  }
}

class DividerBuilder extends Builder {
  serialize() { return clean({ kind: 'divider', title: this.spec.title, roles: this.spec.roles, hiddenFor: this.spec.hiddenFor, sites: this.spec.sites }) }
}
class LinkBuilder extends Builder {
  url(url) { return this._set({ url }) }
  serialize(path = '') {
    if (!this.spec.url) throw new StructureBuilderError('S.link() needs .url(...)', path)
    return clean({ kind: 'link', ...COMMON(this.spec), url: this.spec.url })
  }
}
class ToolBuilder extends Builder {
  serialize() { return clean({ kind: 'tool', ...COMMON(this.spec), plugin: this.spec.plugin, tool: this.spec.tool }) }
}
class DocumentTypesBuilder extends Builder {
  serialize() { return clean({ kind: 'documentTypes', exclude: this.spec.exclude, roles: this.spec.roles, hiddenFor: this.spec.hiddenFor, sites: this.spec.sites }) }
}

function serializeItems(items, path) {
  if (!Array.isArray(items)) throw new StructureBuilderError('items(...) takes an array', path)
  return items.flat().filter((x) => x !== null && x !== undefined && x !== false).map((it, i) => {
    const p = `${path}[${i}]`
    if (it instanceof Builder) return it.serialize(p)
    if (isPlain(it) && typeof it.kind === 'string') return it
    throw new StructureBuilderError('Expected a structure builder (S.listItem(), S.divider(), …) or a JSON item with a "kind"', p)
  })
}
function orderingOf(o) {
  if (!o) return undefined
  if (Array.isArray(o)) return o.map((x) => ({ field: x.field, direction: x.direction === 'desc' ? 'desc' : 'asc' }))
  if (Array.isArray(o.by)) return orderingOf(o.by)
  throw new StructureBuilderError('defaultOrdering takes [{ field, direction }]')
}
/** Sanity filters often repeat `_type == "x" &&`; Separe adds the type condition itself. */
function stripTypeFilter(filter, types) {
  if (!types || types.length !== 1) return filter
  const re = new RegExp(`^\\s*_type\\s*==\\s*["']${types[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["']\\s*(&&\\s*)?`)
  const out = filter.replace(re, '').trim()
  return out || 'true'
}
function slug(s) {
  return String(s ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || undefined
}

/** The structure builder, passed to defineStructure((S) => …). */
export const S = {
  list: () => new ListBuilder(),
  listItem: () => new ListItemBuilder(),
  documentTypeList: (type) => new DocumentTypeListBuilder({ type }),
  documentTypeListItem: (type) => new DocumentTypeListBuilder({ type }),
  /** Every document type not listed elsewhere, as Sanity's `...S.documentTypeListItems()`. Pass `exclude` to drop some. */
  documentTypeListItems: (opts = {}) => [new DocumentTypesBuilder({ exclude: opts.exclude })],
  documentList: () => new DocumentListBuilder(),
  document: () => new DocumentBuilder(),
  editor: () => new DocumentBuilder(),
  divider: () => new DividerBuilder(),
  link: () => new LinkBuilder(),
  tool: (plugin, tool) => new ToolBuilder({ plugin, tool }),
  dynamic: () => new DynamicBuilder(),
}

/**
 * Define the desk structure. Accepts a builder function, a root S.list(), an array of items, or the JSON tree.
 * Returns the JSON tree: `{ title?, items: [...] }`.
 */
export function defineStructure(input) {
  const v = typeof input === 'function' ? input(S) : input
  if (v instanceof ListBuilder) return clean({ title: v.spec.title, items: serializeItems(v.spec.items ?? [], 'items') })
  if (Array.isArray(v)) return { items: serializeItems(v, 'items') }
  if (isPlain(v) && Array.isArray(v.items)) return { ...v, items: serializeItems(v.items, 'items') }
  throw new StructureBuilderError('defineStructure expects (S) => S.list().items([...]), an array of items, or { items: [...] }')
}
