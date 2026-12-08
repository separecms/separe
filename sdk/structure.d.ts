// separe/structure: desk structure builder (Sanity Structure Builder equivalent). See docs/guides/structure.md.

export type BadgeTone = 'default' | 'accent' | 'success' | 'warning' | 'danger'
export type BadgeDef = 'count' | { query?: string; filter?: string; from?: string | string[]; params?: Record<string, unknown>; tone?: BadgeTone }
export interface OrderingTerm { field: string; direction?: 'asc' | 'desc' }

interface ItemCommon {
  id?: string
  title?: string
  /** lucide icon name in kebab-case, e.g. "inbox", "file-text". */
  icon?: string
  description?: string
  badge?: BadgeDef
  roles?: string[]
  hiddenFor?: string[]
  sites?: string[]
}
export interface GroupItem extends ItemCommon { kind: 'group'; id: string; title: string; children: StructureItem[] }
export interface TypeItem extends ItemCommon { kind: 'type'; type: string; filter?: string; params?: Record<string, unknown>; ordering?: OrderingTerm[]; initialValues?: Record<string, unknown> }
export interface ListItem extends ItemCommon { kind: 'list'; id: string; title: string; types?: string[]; filter: string; params?: Record<string, unknown>; ordering?: OrderingTerm[]; initialValues?: Record<string, unknown> }
export interface DocumentItem extends ItemCommon { kind: 'document'; type: string; documentId?: string }
export type DynamicSource =
  | { query: string; params?: Record<string, unknown> }
  | { taxonomy: string }
  | { sites: true }
  | { distinct: { type: string; field: string; titleField?: string } }
export interface DynamicItem extends ItemCommon { kind: 'dynamic'; id: string; source: DynamicSource; child: StructureItem; display?: 'inline' | 'folder'; limit?: number }
export interface DividerItem { kind: 'divider'; title?: string; roles?: string[]; hiddenFor?: string[]; sites?: string[] }
export interface LinkItem extends ItemCommon { kind: 'link'; title: string; url: string }
export interface ToolItem extends ItemCommon { kind: 'tool'; plugin: string; tool: string }
export interface DocumentTypesItem { kind: 'documentTypes'; exclude?: string[]; roles?: string[]; hiddenFor?: string[]; sites?: string[] }
export type StructureItem = GroupItem | TypeItem | ListItem | DocumentItem | DynamicItem | DividerItem | LinkItem | ToolItem | DocumentTypesItem

/** The JSON tree stored in `settings.structure`. */
export interface Structure { title?: string; items: StructureItem[] }

export class StructureBuilderError extends Error { path?: string }

declare abstract class Builder<Self> {
  id(id: string): Self
  title(title: string): Self
  icon(icon: string): Self
  description(text: string): Self
  /** Live counter: "count" (documents in this list) or { query, params?, tone? }. */
  badge(badge: BadgeDef): Self
  /** Only these roles see the item. */
  roles(roles: string[]): Self
  /** These roles do not see the item. */
  hiddenFor(roles: string[]): Self
  /** Only shown when one of these sites is selected. */
  sites(sites: string[]): Self
  getId(): string | undefined
  getTitle(): string | undefined
  toJSON(): StructureItem
}

export interface ListBuilder extends Builder<ListBuilder> { items(items: Child[]): ListBuilder; getItems(): Child[] }
export interface ListItemBuilder extends Builder<ListItemBuilder> {
  child(child: PaneBuilder | StructureItem): ListItemBuilder
  schemaType(type: string): ListItemBuilder
}
export interface DocumentTypeListBuilder extends Builder<DocumentTypeListBuilder> {
  schemaType(type: string): DocumentTypeListBuilder
  /** GROQ-lite condition, e.g. `status == "new"` (the type condition is added for you). */
  filter(filter: string): DocumentTypeListBuilder
  params(params: Record<string, unknown>): DocumentTypeListBuilder
  defaultOrdering(ordering: OrderingTerm[] | { by: OrderingTerm[] }): DocumentTypeListBuilder
  /** Field values for documents created from this list ("+ New"). */
  initialValues(values: Record<string, unknown>): DocumentTypeListBuilder
  /** Accepted for Sanity compatibility; ignored. */
  apiVersion(v: string): DocumentTypeListBuilder
}
export interface DocumentListBuilder extends Builder<DocumentListBuilder> {
  schemaType(type: string): DocumentListBuilder
  types(types: string[]): DocumentListBuilder
  filter(filter: string): DocumentListBuilder
  params(params: Record<string, unknown>): DocumentListBuilder
  defaultOrdering(ordering: OrderingTerm[] | { by: OrderingTerm[] }): DocumentListBuilder
  initialValues(values: Record<string, unknown>): DocumentListBuilder
  apiVersion(v: string): DocumentListBuilder
}
export interface DocumentBuilder extends Builder<DocumentBuilder> {
  schemaType(type: string): DocumentBuilder
  documentId(id: string): DocumentBuilder
  /** Accepted for Sanity compatibility; ignored. */
  views(views: unknown[]): DocumentBuilder
}
export interface DynamicBuilder extends Builder<DynamicBuilder> {
  source(source: DynamicSource): DynamicBuilder
  distinct(type: string, field: string, opts?: { titleField?: string }): DynamicBuilder
  fromQuery(query: string, params?: Record<string, unknown>): DynamicBuilder
  fromTaxonomy(taxonomy: string): DynamicBuilder
  fromSites(): DynamicBuilder
  /** Template for each generated item. `$value`/`$title` are replaced in strings and passed to filters as `$value`/`$title`. */
  child(template: PaneBuilder | StructureItem): DynamicBuilder
  display(display: 'inline' | 'folder'): DynamicBuilder
  limit(n: number): DynamicBuilder
}
export interface DividerBuilder extends Builder<DividerBuilder> {}
export interface LinkBuilder extends Builder<LinkBuilder> { url(url: string): LinkBuilder }
export interface ToolBuilder extends Builder<ToolBuilder> {}
export interface DocumentTypesBuilder extends Builder<DocumentTypesBuilder> {}

export type PaneBuilder = ListBuilder | DocumentTypeListBuilder | DocumentListBuilder | DocumentBuilder | DynamicBuilder
export type Child = ListItemBuilder | PaneBuilder | DividerBuilder | LinkBuilder | ToolBuilder | DocumentTypesBuilder | StructureItem | Child[] | null | undefined | false

export interface StructureBuilder {
  list(): ListBuilder
  listItem(): ListItemBuilder
  documentTypeList(type: string): DocumentTypeListBuilder
  documentTypeListItem(type: string): DocumentTypeListBuilder
  /** Placeholder that expands to one item per document type (spread it: `...S.documentTypeListItems()`). */
  documentTypeListItems(opts?: { exclude?: string[] }): DocumentTypesBuilder[]
  documentList(): DocumentListBuilder
  document(): DocumentBuilder
  editor(): DocumentBuilder
  divider(): DividerBuilder
  link(): LinkBuilder
  tool(plugin: string, tool: string): ToolBuilder
  dynamic(): DynamicBuilder
}
export const S: StructureBuilder

/** Compile a structure: `defineStructure((S) => S.list().title('Content').items([...]))` → `{ title, items }`. */
export function defineStructure(input: ((S: StructureBuilder) => ListBuilder | Child[] | Structure) | ListBuilder | Child[] | Structure): Structure
