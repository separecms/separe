// 0.54 (N, TES-448): saved database views of a document type. Contract: internal/PLAN-0.54.md § 3 and
// docs/guides/notion-style-pages/database-views.md#database-views. The Studio mirror is admin/src/lib/types.ts (DocumentView, ViewRows).
import { FILTER_OPS, type FilterOp } from '../query/filter-ops.ts'
import type { ViewChart, ViewChartData } from './layouts.ts'
import type { PersonLabel } from '../content/people.ts'

/**
 * The layout of a view. C14/TES-522: `list` (compact rows: the title plus a few properties) and `gallery` (cards with a
 * cover image) next to the table and the board; then (TES-522, src/views/layouts.ts) `calendar` (by a date field),
 * `timeline` (bars from a start to an end date), `map` (pins of a geopoint field), `chart` (a count or sum grouped by a
 * field) and `record` (a form of the view's fields that creates one document, TES-636). Every layout reaches every document type (the desk's document list).
 */
export const VIEW_LAYOUTS = ['table', 'board', 'list', 'gallery', 'calendar', 'timeline', 'map', 'chart', 'record'] as const
export type ViewKind = (typeof VIEW_LAYOUTS)[number]
/** TES-522: the card size of a gallery. */
export const CARD_SIZES = ['small', 'medium', 'large'] as const
export type CardSize = (typeof CARD_SIZES)[number]
/** TES-522: a gallery without card images. */
export const NO_COVER = 'none'
/**
 * The Query builder's operators (src/query/filter-ops.ts, shared with admin/src/screens/query/builder.ts), plus TES-487
 * `within` (a date in a period: this_week, last_30_days; src/views/relative.ts).
 */
export const VIEW_OPS = [...FILTER_OPS, 'within'] as const
export type ViewOp = FilterOp | 'within'
/** Operators without a value. */
export const NO_VALUE_OPS: readonly ViewOp[] = ['defined', '!defined', 'true', 'false']

export interface ViewSort { field: string; dir: 'asc' | 'desc' }
/**
 * One condition. TES-487: values may be dynamic: "@me" (person fields), "@today", "@today-7d" (dates) and the periods of
 * `within` (src/views/relative.ts), resolved for the caller when the rows are read. TES-522: "@page" (references,
 * relation properties, inverse relations) is the page a linked view sits in (the rows request's `page`).
 */
export interface ViewCondition { field: string; op: ViewOp; value?: string | number | boolean | null }
/** TES-487: an OR group inside the filter list: at least one of its conditions holds. */
export interface ViewFilterGroup { any: ViewCondition[] }
export type ViewFilter = ViewCondition | ViewFilterGroup
export const isGroup = (f: ViewFilter): f is ViewFilterGroup => Array.isArray((f as ViewFilterGroup).any)

/**
 * TES-522: how a linked view's own filters combine with its saved view's: `and` (default) adds them, `replace` uses
 * only the block's.
 */
export const FILTER_MODES = ['and', 'replace'] as const
export type FilterMode = (typeof FILTER_MODES)[number]
/**
 * TES-522: a linked view's own filters and sort (the `databaseView` block of rich text: { view, filter?, sort?,
 * filterMode? }), applied when the rows are read. Its sort, when it has one, replaces the view's.
 */
export interface LinkedConfig { filter?: ViewFilter[]; sort?: ViewSort[]; filterMode?: FilterMode }

/** What a view stores besides its identity. */
export interface ViewConfig {
  /** Fields shown as columns (the title is always shown). Empty = the type's properties. */
  columns: string[]
  sort: ViewSort[]
  /** All filters must hold (AND); a group `{ any: [...] }` holds when one of its conditions does (OR). */
  filter: ViewFilter[]
  /** Board views: the field whose values are the columns. */
  groupBy?: string | null
  /**
   * Board views: the order of the columns, as values of the group field (`null` is "No value"). Columns not listed
   * follow in their usual order: the field's list, then other values found, then "No value".
   */
  groupOrder?: (string | boolean | null)[]
  /** Table views of a tree type: rows follow the page tree ("Sub-pages"; src/views/nest.ts). Boards ignore it. */
  nested?: boolean
  /**
   * TES-522, gallery views: the image field the cards show ("none": no images). Left out: the type's preview image
   * (preview.select.media, its featured image or its first image field).
   */
  cover?: string
  /** TES-522, gallery views: small, medium (default) or large cards. */
  cardSize?: CardSize
  /** TES-522, calendar and timeline views: the date or datetime field documents sit on (a timeline's start). */
  date?: string
  /** TES-522, timeline views: the date or datetime field a bar ends on (left out: one-day bars). */
  endDate?: string
  /** TES-522, map views: the geopoint field the pins show. */
  geo?: string
  /** TES-522, chart views: group by a field, count or sum a number field, bar or line. */
  chart?: ViewChart
  // TES-522 (0.77): the database header (cover, description) belongs to the type, not the view: src/views/header.ts.
  /** TES-482 (N1): the template the view's New starts from (left out: the type's default template, if any). */
  template?: string
}

/** A view as the API returns it. */
export interface DocumentView extends ViewConfig {
  id: string
  type: string
  name: string
  kind: ViewKind
  position: number
  createdBy: string | null
  updatedAt: string | null
  /** TES-487: a personal view, seen only by the person (or token) who saved it; shared views have none. */
  personal?: true
  /** true for a default view (served while the type has no saved views; not stored). */
  default?: true
}

/** One row of a view. */
export interface ViewRow {
  _id: string
  title: string
  icon: string | null
  /** Column → value as stored (references as references, localized fields as locale maps). */
  values: Record<string, unknown>
  /** C14: the type's preview subtitle (preview.select.subtitle), when it has one and the row a value. */
  subtitle?: string
  /**
   * C14, TES-522: the row's image as stored (an image value { asset: { _ref } }, or an asset id or URL a preview
   * expression returns): a gallery's cover field, else the type's preview image. Left out when there is none.
   */
  media?: unknown
  /** C14: the values of the request's `meta` expressions (the Studio's list badges: language, sites, visibility). */
  meta?: Record<string, unknown>
  /** Board views: the row's group value (null = no value). */
  group?: unknown
  /** drafts perspective: draft (never published), changed (published with a newer draft) or published. */
  status?: 'draft' | 'changed' | 'published'
  /** TES-432: with `search`, the matched words of the row in context (HTML escaped, matches in <mark>). */
  highlights?: { path: string; snippet: string }[]
  _updatedAt?: string
  /** Nested table views: the row's parent among the rows (null at the top), depth, sub-page count, whether its
   * sub-pages are shown, and `context` for an ancestor shown only because a sub-page matches the filters. */
  parent?: string | null
  depth?: number
  children?: number
  expanded?: boolean
  context?: true
  /** TES-522, calendar and timeline views: the stored values of the view's date field and (timeline) end field. */
  start?: unknown
  end?: unknown
  /** TES-522, map views: the pin of the view's geopoint field. */
  point?: { lat: number; lng: number }
}

/** A board column. */
export interface ViewGroup { value: unknown; title: string; count: number }

export interface ViewRows {
  view: DocumentView
  /** TES-522: a linked view's own filters and sort that were applied (as checked; parts that did not fit are in warnings). */
  linked?: LinkedConfig
  rows: ViewRow[]
  /** Cursor of the next page, null on the last page. */
  next: string | null
  /** Rows matching the view (in the requested group, when one is given). */
  total: number
  /** TES-432, with `search`: the search index is being built, so the matches may be incomplete (how far it is; `true` for callers who do not read everything). */
  indexing?: { done: number; total: number } | true
  /**
   * TES-432, with `search`: there were more matches than the search hands a view (the best 1000, or 5000 for a view
   * with its own sort); `total` counts those. More words narrow the search.
   */
  truncated?: boolean
  /** Board views: every group in column order with its row count (over the whole view, not only this page). */
  groups?: ViewGroup[]
  /** Parts of a saved view that no longer fit the schema (a removed field) and were left out. */
  warnings?: string[]
  /**
   * TES-522, calendar, timeline and map views: documents that match the view but have no date (or no location), so
   * they are not placed; `total` counts the placed ones (in the requested range).
   */
  missing?: number
  /** TES-522, chart views: the grouped numbers over every matching document (not only this page). */
  chart?: ViewChartData
  /**
   * TES-476: the people the rows name (user fields such as `owner`, person properties), by user id: `{ name, avatar?,
   * former? }`. Never an email; "Former member" for an account that is gone or a person who left the project.
   */
  people?: Record<string, PersonLabel>
  /**
   * TES-484: this page as one GROQ-lite query with its parameters (run it on the published or drafts perspective).
   * `exact` is false when the view filters by status, returns one board column or nests sub-pages (applied after it).
   */
  groq: { query: string; params: Record<string, unknown>; exact: boolean
    /** TES-487: the view uses "@me" or relative dates (TES-522: or "@page", as $page); params hold their values for this caller, today. */
    dynamic?: true }
}

/** Limits. */
export const VIEW_LIMITS = { name: 100, views: 50, columns: 50, sort: 5, filter: 20, rows: 200, group: 10, personal: 50, where: 4000, params: 40, meta: 20, metaExpr: 500 } as const
/** Ids of saved views; default views use "default.<type>.<kind>" (never stored). */
export const VIEW_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
