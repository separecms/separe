// Desk structure (Sanity Structure Builder equivalent): a JSON tree that defines the Studio navigation.
// Stored in project settings (`settings.structure`), validated like the schema, resolved server-side.
import type { StructureCoverage } from './coverage.ts'

/**
 * A live counter next to an item. "count" counts the documents the item lists.
 * Object form: `query` (any GROQ-lite count), or, derived from the list so site and read scope always apply,
 * `filter` (type/list items: the item's own documents that also match) or `from` (groups: the sum of these
 * children's badges, so a folder never disagrees with what it contains).
 */
export type BadgeDef = 'count' | { query?: string; filter?: string; from?: string | string[]; params?: Record<string, unknown>; tone?: BadgeTone }
export type BadgeTone = 'default' | 'accent' | 'success' | 'warning' | 'danger'

/** Optional on every item. */
export interface ItemCommon {
  /** URL path segment. Unique among siblings. Defaults: type → type name, document → document id, others → slug of the title. */
  id?: string
  title?: string
  /** lucide icon name, e.g. "inbox", "file-text". */
  icon?: string
  badge?: BadgeDef
  /** Only members with one of these roles see the item (WS-B custom roles use their names). */
  roles?: string[]
  /** Members with one of these roles do not see the item. */
  hiddenFor?: string[]
  /** Only shown when one of these sites is selected (WS-C). */
  sites?: string[]
  /** Free text shown as a tooltip / secondary line. */
  description?: string
}

export interface OrderingTerm { field: string; direction?: 'asc' | 'desc' }

export interface GroupItem extends ItemCommon { kind: 'group'; id: string; title: string; children: StructureItem[] }
export interface TypeItem extends ItemCommon {
  kind: 'type'
  type: string
  filter?: string
  params?: Record<string, unknown>
  ordering?: OrderingTerm[]
  initialValues?: Record<string, unknown>
}
export interface ListItem extends ItemCommon {
  kind: 'list'
  id: string
  title: string
  /** Document types the list may contain (also the "+ New" choices). Default: all document types. */
  types?: string[]
  filter: string
  params?: Record<string, unknown>
  ordering?: OrderingTerm[]
  initialValues?: Record<string, unknown>
}
export interface DocumentItem extends ItemCommon { kind: 'document'; type: string; documentId?: string }
export type DynamicSource =
  | { query: string; params?: Record<string, unknown> }
  | { taxonomy: string }
  | { sites: true }
  | { distinct: { type: string; field: string; titleField?: string } }
export interface DynamicItem extends ItemCommon {
  kind: 'dynamic'
  id: string
  title?: string
  source: DynamicSource
  /** Template for each generated item. `$value` / `$title` in strings are replaced; filters get `$value` and `$title` params. */
  child: StructureItem
  /** "inline" (default): generated items appear in place, after an optional section label. "folder": one folder holding them. */
  display?: 'inline' | 'folder'
  /** Cap on generated items (default 50, max 200). */
  limit?: number
}
export interface DividerItem { kind: 'divider'; title?: string; roles?: string[]; hiddenFor?: string[]; sites?: string[] }
export interface LinkItem extends ItemCommon { kind: 'link'; title: string; url: string }
export interface ToolItem extends ItemCommon { kind: 'tool'; plugin: string; tool: string }
/** Expands to one item per document type (like Sanity's S.documentTypeListItems()). */
export interface DocumentTypesItem { kind: 'documentTypes'; exclude?: string[]; roles?: string[]; hiddenFor?: string[]; sites?: string[] }

export type StructureItem = GroupItem | TypeItem | ListItem | DocumentItem | DynamicItem | DividerItem | LinkItem | ToolItem | DocumentTypesItem
export type ItemKind = StructureItem['kind']
export const ITEM_KINDS: ItemKind[] = ['group', 'type', 'list', 'document', 'dynamic', 'divider', 'link', 'tool', 'documentTypes']

export interface Structure {
  title?: string
  items: StructureItem[]
}

export interface StructureIssue {
  path: string
  message: string
  level?: 'error' | 'warning'
  /** TES-343: a stable code for problems with a known fix ("unknown_type": the item names a document type the schema lacks). */
  code?: string
  /** TES-343: the missing type name (code "unknown_type"). */
  type?: string
  /** TES-343: the next step. */
  hint?: string
}

// ------------------------------------------------------------------ resolved (wire format for the Studio)

export interface ResolvedBadge { count: number; tone: BadgeTone }

/** One row in a structure pane. */
export interface ResolvedItem {
  /** Path segment */
  id: string
  kind: Exclude<ItemKind, 'documentTypes'>
  title: string
  icon?: string
  description?: string
  badge?: ResolvedBadge
  /** What opening the item shows: a nested list, a document list, an editor, or nothing (link/tool/divider). */
  opens: 'list' | 'documents' | 'document' | 'link' | 'tool' | null
  /** document */
  type?: string
  documentId?: string
  /** link */
  url?: string
  /** tool */
  plugin?: string
  tool?: string
  /** Generated by a dynamic item (id of that item). */
  dynamic?: string
  /** Section label shown above the row: a dynamic item's title, or "Pinned" for the pinned types of the root. */
  section?: string
  /** 0.54: the item shows only private documents (a private type, or a list or group of private types only). */
  private?: true
  /**
   * Inspect mode only: the validator path of the item in the Structure JSON that produced this row (`items[2].children[0]`;
   * `….child` for rows a dynamic item generates, the `documentTypes` item's path for the types it expands to).
   */
  source?: string
}

/** Spec for a document list pane: the Studio runs `*[_type in $types && (filter)]` itself. */
export interface DocumentListSpec {
  types: string[]
  filter: string | null
  params: Record<string, unknown>
  ordering: OrderingTerm[]
  initialValues: Record<string, unknown>
  /** Site-scoped types (WS-C) to narrow to `$site` with `!(_type in $_siteTypes) || $site in _sites` (empty when no site is selected). */
  siteTypes: string[]
}

export type ResolvedPane =
  /** `types`: the document types this list reaches at any depth (what the person may read). */
  | { kind: 'list'; path: string; id: string; title: string; icon?: string; items: ResolvedItem[]; types: string[] }
  | { kind: 'documents'; path: string; id: string; title: string; icon?: string; list: DocumentListSpec; badge?: ResolvedBadge }
  | { kind: 'document'; path: string; id: string; title: string; icon?: string; type: string; documentId: string }

export interface ResolveResult {
  source: 'custom' | 'default'
  version: number
  panes: ResolvedPane[]
  /** Segments after the last structure pane (the open document id in a documents pane). */
  rest: string[]
  /** Path segments that did not resolve (shown as "not found" in the Studio). */
  notFound?: string
  /** Canonical path when the requested path used the legacy /content/<type>/<id> form. */
  redirect?: string
  warnings?: StructureIssue[]
  /** Inspect mode only: the document types the resolved Structure reaches and the ones it does not. */
  coverage?: StructureCoverage
}
