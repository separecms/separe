// TES-792, TES-793, TES-794: the Content screens in the Calm look, decided in one place. Everything here is Calm only:
// with Classic every function answers what the Content screens did before (the desk's `?full=1` wide list, the header's
// buttons, the list's own state), so a screen asks this file instead of checking the look itself. The look comes from
// `useCalm()` (components/app/theme.tsx); this file is pure (no imports), so test/content-calm.test.ts runs it under node.
//
//   deskPlan(…)           the desk: the content root's Recently edited, a type list wide until a document opens, the
//                         structure folded into the breadcrumb, the list's crumb that opens it wide (TES-803)
//   readContentList(…)    the Content list's view in the URL: the search, the language, the visibility, the sort and
//                         the view's own filters (with `view` and `date`, which both looks keep in the URL)
//   editorPanels(…)       the editor header: what stays a button, what goes into the Document panels menu

// ------------------------------------------------------------------------------------------------ the desk (TES-793)
export interface DeskPlanInput {
  calm: boolean
  /** A desktop desk (the panes sit side by side). */
  wide: boolean
  /** The URL is the content root: the root structure list, nothing chosen in it. */
  atRoot: boolean
  /** The deepest pane lists one document type as its views (not a page tree, a taxonomy or a pages home). */
  viewsList: boolean
  /** The deepest pane is a document list of any kind the desk shows as a pane (not a pages home). */
  docList: boolean
  /** A document is open (or opening). */
  docOpen: boolean
  /** The `full` URL parameter (Classic: "1" opens the list full width). */
  full: string | null
}

export interface DeskPlan {
  /** The flexible column of the content root shows Recently edited instead of "Select an item". */
  recent: boolean
  /** The type list shows full width (the type's database view) in the flexible column. */
  wideList: boolean
  /** The structure panes left of the list fold into the breadcrumb: no pane, no strip, until a crumb opens one. */
  fold: boolean
  /**
   * TES-803: the list's own crumb in the editor's breadcrumb opens the list wide, and the list pane has no "Open full
   * width" button (Classic keeps the button; the palette offers `place.openWide` while this is true).
   */
  wideCrumb: boolean
}

export function deskPlan(i: DeskPlanInput): DeskPlan {
  if (!i.calm) return { recent: false, wideList: i.viewsList && !i.docOpen && i.wide && i.full === '1', fold: false, wideCrumb: false }
  return { recent: i.atRoot && i.wide, wideList: i.viewsList && !i.docOpen && i.wide, fold: i.wide && (i.docList || i.viewsList), wideCrumb: i.wide && i.viewsList && i.docOpen }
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
  calm: boolean
  /** Classic: the phone header (or an editor column under 35rem) keeps these panels in the footer menu. */
  phone: boolean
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
  /** Calm: the Document panels menu in the header, in its order (empty in Classic: the header has no such menu). */
  menu: PanelId[]
  /** Panels the footer's ⋯ lists (Classic: Inspect, and on a phone the header's panels; Calm: none, publishing only). */
  footer: PanelId[]
}

/**
 * Calm keeps three to five controls in the header (language, AI, comments, presence; release and validation only while
 * they have something to say) and puts every other panel into one labelled menu. Classic is the header as it was.
 */
export function editorPanels(i: EditorPanelsInput): EditorPanels {
  if (!i.calm) {
    const panels: PanelId[] = ['release', 'validation', 'history', 'references']
    return i.phone
      ? { header: [...(i.sites ? ['sites' as const] : []), 'plugins'], menu: [], footer: [...panels, 'inspect'] }
      : { header: [...(i.sites ? ['sites' as const] : []), ...panels, 'plugins'], menu: [], footer: ['inspect'] }
  }
  const header: PanelId[] = [...(i.inRelease ? ['release' as const] : []), ...(i.issues > 0 ? ['validation' as const] : [])]
  const all: PanelId[] = ['history', 'references', 'validation', 'release', 'plugins', ...(i.sites ? ['sites' as const] : []), 'inspect']
  return { header, menu: all.filter((x) => !header.includes(x)), footer: [] }
}
