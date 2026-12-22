// TES-792, TES-793, TES-794: how the Content screens behave, decided in one place (TES-822: one behaviour in both
// looks; Classic and Calm differ only in CSS). This file is pure (no imports), so test/content-screens.test.ts runs it
// under node.
//
//   deskPlan(…)           the desk: the content root's Recently edited, a type list wide until a document opens, the
//                         structure folded into the breadcrumb, the list's crumb that opens it wide (TES-803)
//   readContentList(…)    the Content list's view in the URL: the search, the language, the visibility, the sort and
//                         the view's own filters (with `view` and `date`)
//   editorPanels(…)       the editor header: what stays a button, what goes into the Document panels menu

// ------------------------------------------------------------------------------------------------ the desk (TES-793)
export interface DeskPlanInput {
  /** A desktop desk (the panes sit side by side). */
  wide: boolean
  /** The deepest pane lists one document type as its views (not a page tree, a taxonomy or a pages home). */
  viewsList: boolean
  /** The deepest pane is a document list of any kind the desk shows as a pane: rows, a page tree, a taxonomy (not a pages home). */
  docList: boolean
  /** A document is open (or opening). */
  docOpen: boolean
}

export interface DeskPlan {
  /** TES-883: with no document open, the flexible column shows the recent edits of the open folder or list. */
  recent: boolean
  /** The type list shows full width (the type's database view) in the flexible column. */
  wideList: boolean
  /** The structure panes left of the list fold into the breadcrumb: no pane, no strip, until a crumb opens one. */
  fold: boolean
  /** TES-803: the list's own crumb in the editor's breadcrumb opens the list wide (the palette offers `place.openWide` while this is true). */
  wideCrumb: boolean
}

/**
 * One rule for every list (TES-883): its document opens to the right of it, and the structure folds into the breadcrumb.
 * While no document is open the desk never stays empty: a list of one type takes the room itself, any other place shows
 * its recent edits. Phones keep one pane at a time: nothing folds, nothing opens wide.
 */
export function deskPlan(i: DeskPlanInput): DeskPlan {
  return { recent: i.wide && !i.docOpen && !i.viewsList, wideList: i.viewsList && !i.docOpen && i.wide, fold: i.wide && (i.docList || i.viewsList), wideCrumb: i.wide && i.viewsList && i.docOpen }
}

/**
 * TES-883: the row J (`d` 1) or K (-1) goes to. `at` is where the open document was in the list: when it left the list
 * (a draft published under the Draft filter), J opens the one that took its place and K the one before.
 */
export function stepTo(ids: readonly string[], current: string | null, d: 1 | -1, at = -1): string | undefined {
  if (!ids.length) return undefined
  const i = current ? ids.indexOf(current) : -1
  const next = i >= 0 ? i + d : at >= 0 ? (d > 0 ? at : at - 1) : d > 0 ? 0 : ids.length - 1
  return ids[Math.max(0, Math.min(ids.length - 1, next))]
}

// ------------------------------------------------------------------------------------------------ the list's URL (TES-794)
/** The URL parameters of a Content list's view; row links, the wide list and the pane keep all of them. */
export const CONTENT_LIST_PARAMS = ['view', 'q', 'language', 'visibility', 'date', 'sort', 'filter'] as const
export type ContentListParam = (typeof CONTENT_LIST_PARAMS)[number]

export interface SortTerm { field: string; dir: 'asc' | 'desc' }
/** A view's filter as the view definition stores it: a condition or an OR group (screens/pages/model.ts). */
export type ListFilterTerm = { field: string; op: string; value?: unknown } | { any: { field: string; op: string; value?: unknown }[] }

export interface ContentListUrl {
  /** The search (`q`). */
  q: string
  /** A language (`language=de`); null: every language. */
  language: string | null
  /** `visibility=public|private`; null: both. */
  visibility: 'public' | 'private' | null
  /** The sort when it is not the view's own (`sort=_updatedAt:desc,title:asc`); null: the view's. */
  sort: SortTerm[] | null
  /** The view's filters when they are not the view's own (`filter=` the view definition's `filter`, as JSON); null: the view's. */
  filter: ListFilterTerm[] | null
}

const FIELD = /^[A-Za-z_@][\w.@-]*$/

/** `_updatedAt:desc,title` → the sort terms (the order defaults to ascending); null when any term is not a field. */
export function parseSort(v: string | null | undefined): SortTerm[] | null {
  if (!v) return null
  const out: SortTerm[] = []
  for (const part of v.split(',')) {
    const [field, dir = 'asc', ...rest] = part.trim().split(':')
    if (rest.length || !FIELD.test(field) || (dir !== 'asc' && dir !== 'desc')) return null
    out.push({ field, dir })
  }
  return out.length ? out : null
}
export const formatSort = (sort: SortTerm[]) => sort.map((s) => `${s.field}:${s.dir}`).join(',')

const isCondition = (x: unknown): x is { field: string; op: string } =>
  !!x && typeof x === 'object' && !Array.isArray(x) && typeof (x as { field?: unknown }).field === 'string' && typeof (x as { op?: unknown }).op === 'string'
const isTerm = (x: unknown): x is ListFilterTerm =>
  isCondition(x) || (!!x && typeof x === 'object' && Array.isArray((x as { any?: unknown }).any) && (x as { any: unknown[] }).any.length > 0 && (x as { any: unknown[] }).any.every(isCondition))

/** The `filter` parameter: a JSON array of the view's conditions and OR groups; null when it is anything else. */
export function parseFilter(v: string | null | undefined): ListFilterTerm[] | null {
  if (!v) return null
  try {
    const x: unknown = JSON.parse(v)
    return Array.isArray(x) && x.every(isTerm) ? x : null
  } catch { return null }
}

export function readContentList(params: URLSearchParams): ContentListUrl {
  const vis = params.get('visibility')
  return {
    q: (params.get('q') ?? '').trim(),
    language: params.get('language')?.trim() || null,
    visibility: vis === 'public' || vis === 'private' ? vis : null,
    sort: parseSort(params.get('sort')),
    filter: parseFilter(params.get('filter')),
  }
}

/** The URL with the patch applied (null, '' and "all" remove a parameter); every other parameter stays. */
export function writeContentList(params: URLSearchParams, patch: Partial<{ q: string | null; language: string | null; visibility: string | null; date: string | null; sort: SortTerm[] | null; filter: ListFilterTerm[] | null }>): URLSearchParams {
  const n = new URLSearchParams(params)
  const put = (k: string, v: string | null | undefined) => { if (v && v !== 'all') n.set(k, v); else n.delete(k) }
  if ('q' in patch) put('q', patch.q?.trim())
  if ('language' in patch) put('language', patch.language)
  if ('date' in patch) put('date', patch.date)
  if ('visibility' in patch) put('visibility', patch.visibility === 'public' || patch.visibility === 'private' ? patch.visibility : null)
  if ('sort' in patch) put('sort', patch.sort?.length ? formatSort(patch.sort) : null)
  if ('filter' in patch) put('filter', patch.filter ? JSON.stringify(patch.filter) : null)
  return n
}

/**
 * `href` with the list's view parameters of `params` (the ones `keep` names; default all), so opening a document, the
 * wide list or the pane shows the same list. Parameters already in `href` win.
 */
export function keepListParams(href: string, params: URLSearchParams, keep: readonly string[] = CONTENT_LIST_PARAMS): string {
  const [path, query = ''] = href.split('?')
  const q = new URLSearchParams(query)
  for (const k of keep) { const v = params.get(k); if (v && !q.has(k)) q.set(k, v) }
  const s = q.toString()
  return s ? `${path}?${s}` : path
}

// ------------------------------------------------------------------------------------------------ the editor header (TES-792)
/** The editor's panels: each opens a popover or a panel; Inspect is the JSON and How to get tabs. */
export type PanelId = 'history' | 'references' | 'validation' | 'release' | 'plugins' | 'sites' | 'inspect'

export interface EditorPanelsInput {
  /** The document is in a release, or a release's version is open: the release picker has something to say. */
  inRelease: boolean
  /** Validation errors and warnings. */
  issues: number
  /** The document's type has the sites picker. */
  sites: boolean
}

export interface EditorPanels {
  /** Panels with their own button in the header. */
  header: PanelId[]
  /** The Document panels menu in the header, in its order. */
  menu: PanelId[]
}

/**
 * The header keeps three to five controls (language, AI, comments, presence; release and validation only while they
 * have something to say) and puts every other panel into one labelled menu, at every width. The footer's ⋯ holds the
 * publishing actions only.
 */
export function editorPanels(i: EditorPanelsInput): EditorPanels {
  const header: PanelId[] = [...(i.inRelease ? ['release' as const] : []), ...(i.issues > 0 ? ['validation' as const] : [])]
  const all: PanelId[] = ['history', 'references', 'validation', 'release', 'plugins', ...(i.sites ? ['sites' as const] : []), 'inspect']
  return { header, menu: all.filter((x) => !header.includes(x)) }
}

// ------------------------------------------------------------------------------------------------ deleting (TES-872)
/**
 * What deleting a document removes, for its confirm dialog: the versions it has, by its status. A draft that was never
 * published has no published version to delete; unknown (undefined) says both.
 */
export function deletedVersions(status: 'draft' | 'changed' | 'published' | undefined): string {
  if (status === 'draft') return 'The draft is deleted (it was never published).'
  if (status === 'published') return 'The published version is deleted.'
  return 'Both the draft and the published version are deleted.'
}
