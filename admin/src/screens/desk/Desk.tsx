// Content desk (WS-J): cascading panes (Miller columns) driven by the desk structure, of any depth:
// structure lists → document list → editor. The path lives in the URL (/content/leads/contact/<docId>).
// Desktop: older panes collapse to slim strips so the editor keeps its room (TES-415, paneLayout.ts); mobile: one pane
// at a time with back links.
// 0.54 (TES-447): the plain, unfiltered list of a document-mode type (`editor.mode: "document"`) is its Notion-style home
// instead (screens/pages/PagesHome.tsx): a page sidebar plus the open page or the type's database, in one column. Its
// column asks for focus: the structure panes collapse to strips while it is open (TES-447; expanding one keeps it open
// until the path changes), and they come back as they were when the type is left.
// C14 (TES-517): every other one-type list is the type's views (DocumentList.tsx).
// TES-793 (lib/content-screens.ts deskPlan decides): the content root shows Recently edited instead of an empty pane, a
// type list opens wide (the database view, screens/pages/Database.tsx, with focus like a pages home) until a document
// opens, then it is the pane next to the editor; the structure panes left of a list fold into the breadcrumb (no pane,
// no strip) until a crumb shows one. TES-803: the list's own crumb opens it wide again.
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { FileStack, MoreHorizontal, SearchX, FileArchive } from 'lucide-react'
import { useProject } from '@/lib/project'
import { useMediaQuery } from '@/lib/hooks'
import { namedType } from '@/lib/schema'
import { typeIcon } from '@/lib/icons'
import { isSiteScoped } from '@/lib/sites'
import type { TypeDef } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState, ErrorState, ScreenTitle } from '@/components/app/common'
import { DocumentList } from './DocumentList'
import { structureKeys, useDocType, useStructureResolve, type ResolvedPane, type ResolveResult } from '@/components/structure/api'
import { StructurePane, onPaneKeyDown } from '@/components/structure/StructurePane'
import { DeskNavCtx, type DeskCrumb, type DeskNav } from '@/components/structure/nav'
import { FolderIcon, structureIcon } from '@/components/structure/icons'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { openItemsImport } from '@/components/items/store' // TT
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { DeskEditorCtx, DeskStructureCtx, type DeskEditorControl, type DeskStructureControl } from '@/components/structure/paneControls'
import { PANE_STRIP, planPanes } from './paneLayout'
import { useScreenActions } from '@/lib/actions'
import { usePinAction } from '@/lib/pins' // TES-779
import { pinTarget } from '@/lib/nav-rules'
import { PANE_WIDTH_LIMITS, PaneFrame, PaneStrip, usePaneWidths } from '@/components/structure/PaneFrame' // TES-701: shared with Media's pane
import { deskPlan, keepListParams } from '@/lib/content-screens' // TES-793
import { ContentRecent } from './ContentRecent'
import { LAST_OPENED, ListMemoryProvider, type ListMemory } from './listMemory'
import { StatePanel } from '@/components/app/StateScreen' // TES-808

// TES-015: the editor (field inputs, history, agent assist) and the taxonomy tree load on demand, so a list pane
// renders without them; the skeletons below are the Suspense fallbacks.
const Editor = lazy(() => import('@/screens/editor/Editor').then((m) => ({ default: m.Editor })))
const TaxonomyManager = lazy(() => import('@/screens/taxonomy/TaxonomyManager').then((m) => ({ default: m.TaxonomyManager })))
const PageTree = lazy(() => import('@/screens/tree/PageTree').then((m) => ({ default: m.PageTree }))) // 0.37 (K1)
const PagesHome = lazy(() => import('@/screens/pages/PagesHome').then((m) => ({ default: m.PagesHome }))) // 0.54 (P)
const Database = lazy(() => import('@/screens/pages/Database').then((m) => ({ default: m.Database }))) // C14: a list full width; TES-527: on demand

const segsOf = (path: string) => path.split('/').filter(Boolean)
const safeDecode = (s: string) => { try { return decodeURIComponent(s) } catch { return s } }
const isPrefix = (path: string, segs: string[]) => { const ps = segsOf(path); return ps.length <= segs.length && ps.every((x, i) => x === segs[i]) }

interface Column {
  key: string
  kind: 'list' | 'documents' | 'editor' | 'empty' | 'loading' | 'pages'
  title: string
  icon?: string
  badge?: number
  /** Taxonomy tree manager needs more room. */
  wide?: boolean
  /** Where the pane's own path is (the editor's back link when only the editor fits). */
  href: string
  /** The flexible column wants the room: older panes collapse (a Notion-style pages home). */
  focus?: boolean
  node: ReactNode
}

export function Desk() {
  const p = useProject()
  const params = useParams()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const wide = useMediaQuery('(min-width: 1024px)')
  const splat = params['*'] ?? ''
  const segs = useMemo(() => splat.split('/').filter(Boolean).map(safeDecode), [splat])

  // Once a document list is resolved, opening documents inside it only changes the trailing id: no re-resolve.
  const lastRef = useRef<ResolveResult | null>(null)
  const resolvePath = useMemo(() => {
    const term = lastRef.current?.panes.at(-1)
    if (term && term.kind !== 'list' && term.path && isPrefix(term.path, segs)) return segsOf(term.path)
    return segs
  }, [segs])
  const q = useStructureResolve(p, resolvePath, { site: p.site ?? undefined })
  const data = q.data
  useEffect(() => { if (data && !q.isPlaceholderData && data.redirect === undefined) lastRef.current = data }, [data, q.isPlaceholderData])
  // Legacy /content/<type>/<id> links (palette, references, dashboard): replace with the canonical structure path, keeping
  // the query (?write=, ?date= and other list or editor state).
  const memory = useRef<{ key: string; map: ListMemory }>({ key: '', map: new Map() })
  const { search } = useLocation()
  const query = new URLSearchParams(search)
  const historyOpen = query.has('history') // the editor's History view (screens/editor/HistoryView.tsx)
  useEffect(() => {
    if (data?.redirect === undefined || q.isPlaceholderData) return // '' is the content root (TES-883)
    const target = segsOf(data.redirect)
    const term = data.panes.at(-1)
    if (term) qc.setQueryData(structureKeys.resolve(p.pid, p.ds, segsOf(term.path).map(encodeURIComponent).join('/'), p.site ?? undefined), { ...data, redirect: undefined, rest: [] })
    navigate(p.to('content', ...target) + search, { replace: true })
  }, [data?.redirect, q.isPlaceholderData])

  const href = (path: string, ...more: string[]) => p.to('content', ...segsOf(path), ...more)
  const typeOf = (name?: string) => (name ? namedType(p.schema, name) : undefined)

  // ---------------------------------------------------------------- panes for the current URL
  const panes = useMemo(() => (data?.panes ?? []).filter((x) => isPrefix(x.path, segs)), [data, segs])
  const last = panes.at(-1)
  const rest = last ? segs.slice(segsOf(last.path).length) : []
  if (last?.kind === 'document' && rest[0] === last.documentId) rest.shift()
  const pending = q.isFetching && (q.isPlaceholderData || !data)
  // TES-779: pin the open Structure place (the deepest list below the root) to the sidebar: ⌘K's "Pin this place"
  // (lib/actions.ts `place.pin`); each Structure item's ⋯ pins that item (StructurePane's pinFor).
  const placePane = [...panes].reverse().find((x) => x.kind !== 'document' && segsOf(x.path).length > 0)
  const placePin = usePinAction(p, 'place.pin', placePane && !pending ? pinTarget.place(segsOf(placePane.path)) : null, placePane?.title ?? '')
  useScreenActions('place', placePin && placePane ? { kind: 'place', key: `place:${placePane.path}`, title: placePane.title, actions: [placePin] } : null)
  const docsPane = last?.kind === 'documents' ? last : undefined
  const openDocId = docsPane ? rest[0] : last?.kind === 'document' ? last.documentId : undefined
  const singleType = docsPane?.list.types.length === 1 ? docsPane.list.types[0] : undefined
  const docTypeQ = useDocType(p, openDocId, !!docsPane && !singleType)
  const editorType = last?.kind === 'document' ? typeOf(last.type) : typeOf(singleType ?? docTypeQ.data ?? undefined)

  const crumbs = (upto: ResolvedPane[]): DeskCrumb[] => upto.map((x, i) => ({ title: i === 0 ? x.title || 'Content' : x.title, href: href(x.path), icon: i === 0 ? undefined : x.icon }))
  const nav = useMemo<DeskNav | null>(() => {
    if (!last || last.kind === 'list') return null
    const listPane = last.kind === 'documents' ? last : panes[panes.length - 2]
    return {
      // TES-883: back to the list, and to another of its documents, with the list's view, search, filters and sort.
      listHref: last.kind === 'documents' ? keepListParams(href(last.path), query) : href(listPane?.path ?? ''),
      docHref: (id, type) => (last.kind === 'documents' ? keepListParams(href(last.path, id), query) : p.to('content', type ?? last.type, id)),
      crumbs: crumbs(panes),
    }
  }, [panes, last, p.ds, search]) // eslint-disable-line react-hooks/exhaustive-deps

  // 0.54: the deepest pane is the plain list of a document-mode type: its home takes the list and editor columns.
  const pagesType = docsPane && singleType && !docsPane.list.filter ? typeOf(singleType) : undefined
  const pagesHome = pagesType?.type === 'document' && pagesType.editor?.mode === 'document' && !pagesType.taxonomy ? pagesType : undefined
  // C14, TES-793: a one-type list (not a tree, a taxonomy or a pages home) opens full width while no document is open.
  const viewsType = docsPane && singleType ? typeOf(singleType) : undefined
  const viewsList = viewsType?.type === 'document' && !viewsType.taxonomy && !(viewsType.tree && !docsPane?.list.filter) && !pagesHome
  const docTypes = (docsPane?.list.types ?? []).map(typeOf).filter((t): t is TypeDef => !!t && t.type === 'document')
  const docList = !!docsPane && !pagesHome && docTypes.length > 0
  const plan = deskPlan({ wide, viewsList, docList, docOpen: !!openDocId })
  const fullList = plan.wideList ? viewsType : undefined
  const withView = (to: string) => keepListParams(to, query)
  // TES-803: with a document open, the list's crumb opens the list wide (keeping its view, search, filters and sort).
  // ⌘K offers the same while the list is beside the editor.
  const wideHref = plan.wideCrumb && docsPane ? withView(href(docsPane.path)) : null
  // One palette group with the place's pin (the same source key merges them).
  useScreenActions('list-wide', wideHref && docsPane ? { kind: 'place', key: `place:${docsPane.path}`, title: docsPane.title, actions: [{ id: 'place.openWide', run: () => navigate(wideHref) }] } : null)

  const columns: Column[] = []
  panes.forEach((pane, i) => {
    if ((pagesHome || fullList) && pane === docsPane) return
    const next = panes[i + 1]
    const selectedId = next ? segsOf(next.path).at(-1) : segs[segsOf(pane.path).length]
    if (pane.kind === 'list') {
      columns.push({
        key: 'l:' + pane.path, kind: 'list', href: href(pane.path), title: i === 0 ? pane.title || 'Content' : pane.title, icon: pane.icon ?? (i === 0 ? 'layers' : undefined),
        badge: undefined,
        node: <div data-pane-index={columns.length} className="h-full"><StructurePane title={i === 0 ? pane.title || 'Content' : pane.title} icon={i === 0 ? undefined : pane.icon} items={pane.items} selectedId={selectedId}
          focused={!next && !pending} hrefFor={(it) => (it.opens === 'tool' ? p.to('plugins', it.plugin, it.tool) : href(pane.path, it.id))} typeIcon={(t) => typeIcon(typeOf(t))}
          pinFor={(it) => (it.opens === 'tool' && it.plugin && it.tool ? pinTarget.tool(`${it.plugin}/${it.tool}`) : it.opens && it.opens !== 'link' && it.opens !== 'tool' ? pinTarget.place([...segsOf(pane.path), it.id]) : null)}
          // TES-883: a row that is at the root of a custom Structure already has its place there: a pin would change nothing.
          topTypeOf={(it) => (it.kind === 'type' && it.type && (i > 0 || data?.source === 'default' || p.project.settings.content?.pinned?.includes(it.type)) ? it.type : undefined)}
          backHref={i > 0 ? href(panes[i - 1].path) : undefined} editHref={i === 0 && p.can('admin') ? p.to('settings', 'structure') : undefined}
          problems={i === 0 && p.can('admin') ? data?.warnings?.filter((w) => !!w.code).length ?? 0 : 0}
          actions={i === 0 && p.can('content:write') ? <Tooltip><TooltipTrigger asChild><Button variant="ghost" size="icon-sm" aria-label="Import documents" onClick={openItemsImport} data-testid="content-import-archive"><FileArchive /></Button></TooltipTrigger><TooltipContent>Import documents and media (an export archive)</TooltipContent></Tooltip> : undefined} /></div>,
      })
    } else if (pane.kind === 'documents') {
      const types = pane.list.types.map(typeOf).filter((t): t is TypeDef => !!t && t.type === 'document')
      columns.push({
        key: 'd:' + pane.path + ':' + JSON.stringify(pane.list.params), kind: 'documents', href: href(pane.path), title: pane.title, icon: pane.icon, wide: !!(types.length === 1 && (types[0].taxonomy || types[0].tree)),
        node: <div data-pane-index={columns.length} className="h-full" onKeyDown={onPaneKeyDown}>{types.length === 1 && types[0].taxonomy && !pane.list.filter
          // WS-H: an unfiltered taxonomy list is its tree manager.
          ? <Suspense fallback={<PaneSkeleton rows={8} />}><TaxonomyManager key={pane.path} typeDef={types[0]} selected={rest[0]} title={pane.title} backHref={href(panes[i - 1]?.path ?? '')} /></Suspense>
          : types.length === 1 && types[0].tree && !pane.list.filter
          // 0.37 (K1): an unfiltered list of a tree type is its page tree.
          ? <Suspense fallback={<PaneSkeleton rows={8} />}><PageTree key={pane.path} typeDef={types[0]} selected={rest[0]} pane={{ title: pane.title, icon: pane.icon, hrefFor: (id) => href(pane.path, id), listHref: href(pane.path), backHref: href(panes[i - 1]?.path ?? '') }} /></Suspense>
          : types.length
          ? <DocumentList key={pane.path} typeDef={types[0]} selected={rest[0]} pane={{ title: pane.title, icon: pane.icon, spec: pane.list, types, hrefFor: (id) => href(pane.path, id), backHref: href(panes[i - 1]?.path ?? '') }} />
          : <EmptyState className="h-full" icon={FileStack} title="No document types to show">This list's types are not in the schema or not readable for you.</EmptyState>}</div>,
      })
    }
  })

  // TES-883: one memory per open list, shared by its wide view and its pane; another list, dataset or site starts empty.
  const listKey = docsPane ? `${p.pid}:${p.ds}:${p.site ?? ''}:${docsPane.path}` : ''
  if (listKey && memory.current.key !== listKey) memory.current = { key: listKey, map: new Map() }
  if (docsPane && openDocId) memory.current.map.set(LAST_OPENED, openDocId)
  // The rightmost (flexible) column: editor, placeholder, not found or loading.
  if (!data && q.error) {
    columns.push({ key: 'error', kind: 'empty', href: '', title: 'Error', node: <div className="p-6"><ErrorState error={q.error} onRetry={() => q.refetch()} /></div> })
  } else if (!data || (pending && last?.kind === 'list' && rest.length)) {
    if (!data) columns.push({ key: 'loading-root', kind: 'list', href: '', title: 'Content', node: <PaneSkeleton rows={8} /> })
    columns.push({ key: 'loading', kind: 'loading', href: '', title: 'Loading', node: <PaneSkeleton rows={6} /> })
  } else if (pagesHome && docsPane && nav) {
    const i = panes.indexOf(docsPane)
    columns.push({
      key: 'pages:' + docsPane.path, kind: openDocId ? 'editor' : 'pages', href: href(docsPane.path), title: docsPane.title, icon: docsPane.icon, focus: true,
      node: (
        <Suspense fallback={<EditorSkeleton />}>
          <PagesHome typeDef={pagesHome} selected={openDocId}
            pane={{ title: docsPane.title, icon: docsPane.icon, hrefFor: (id) => href(docsPane.path, id), listHref: href(docsPane.path), backHref: href(panes[i - 1]?.path ?? ''), crumbs: nav.crumbs ?? [] }}
            nav={nav} page={openDocId && <Suspense fallback={<EditorSkeleton />}><Editor key={`${p.ds}:${openDocId}`} typeDef={pagesHome} id={openDocId} /></Suspense>} />
        </Suspense>
      ),
    })
  } else if (fullList && docsPane && nav) {
    columns.push({
      key: 'full:' + docsPane.path, kind: 'pages', href: href(docsPane.path), title: docsPane.title, icon: docsPane.icon, focus: true,
      node: (
        <Suspense fallback={<EditorSkeleton />}>
          <Database typeDef={fullList} title={docsPane.title || fullList.title || fullList.name} icon={docsPane.icon} crumbs={nav.crumbs ?? []} hrefFor={(id) => withView(href(docsPane.path, id))}
            pane={{ filter: docsPane.list.filter, params: docsPane.list.params, siteTypes: docsPane.list.siteTypes ?? [], initialValues: docsPane.list.initialValues, ordering: docsPane.list.ordering }} />
        </Suspense>
      ),
    })
  } else if (openDocId && editorType && nav) {
    columns.push({
      key: 'e:' + openDocId, kind: 'editor', href: '', title: 'Editor', focus: historyOpen, // 2026-11-16: the History view takes the desk's width
      node: <DeskNavCtx.Provider value={nav}><Suspense fallback={<EditorSkeleton />}><Editor key={`${p.ds}:${openDocId}`} typeDef={editorType} id={openDocId} /></Suspense></DeskNavCtx.Provider>,
    })
  } else if (openDocId && docsPane && !singleType && docTypeQ.data === null) {
    columns.push({ key: 'nf', kind: 'empty', href: '', title: 'Not found', node: <StatePanel framed={false} className="h-full justify-center" data-state="not_found" icon={SearchX} title="Document not found" description="It may have been deleted, or the link is outdated." actions={<Button variant="outline" size="sm" asChild><Link to={href(docsPane.path)}>Back to {docsPane.title}</Link></Button>} /> })
  } else if (openDocId) {
    columns.push({ key: 'loading-doc', kind: 'loading', href: '', title: 'Loading', node: <EditorSkeleton /> })
  } else if (last?.kind === 'list' && (data.notFound || rest.length)) {
    columns.push({ key: 'nf', kind: 'empty', href: '', title: 'Not found', node: <StatePanel framed={false} className="h-full justify-center" data-state="not_found" icon={SearchX} title={`“${data.notFound ?? rest[0]}” is not in the desk`} description="The link may be outdated, or the item is hidden for your role or site." actions={<Button variant="outline" size="sm" asChild><Link to={href(last.path)}>Back to {last.title || 'Content'}</Link></Button>} /> })
  } else {
    // TES-793, TES-883: no document is open: what was edited last in this place, and New.
    const list = last?.kind === 'documents' ? last : undefined
    const inFolder = last?.kind === 'list' && segsOf(last.path).length > 0 ? last : undefined
    columns.push({
      key: 'recent', kind: 'empty', href: '', title: 'Recently edited',
      node: plan.recent && <ContentRecent key={last?.path ?? ''} order={last?.kind === 'list' ? last.types : undefined} title={list?.title ?? inFolder?.title} listed={!!list} initialValues={list?.list.initialValues}
        scope={list ? { types: list.list.types, filter: list.list.filter, params: list.list.params, siteTypes: list.list.siteTypes ?? [] }
          : { types: inFolder?.types ?? null, siteTypes: p.site ? p.schema.types.filter(isSiteScoped).map((t) => t.name) : [] }}
        hrefFor={(id, type) => (list ? withView(href(list.path, id)) : p.to('content', type, id))} />,
    })
  }

  // A new project has nothing to list: say what comes first instead of an empty desk ("Nothing here", a dead end).
  if (!p.schema.types.some((t) => t.type === 'document' && !t.name.startsWith('separe.'))) {
    return (
      <div className="h-full overflow-y-auto" data-testid="content-no-types"><ScreenTitle>Content</ScreenTitle>
        <EmptyState className="h-full" icon={FileStack} title="No content types yet"
          action={p.can('schema:write') ? <Button asChild><Link to={p.to('schema')}>Open the schema</Link></Button> : undefined}>
          Content is written in document types, such as Page or Blog post. {p.can('schema:write')
            ? 'Add the first one on the Schema screen, then come back here to write.'
            : 'An admin or developer of this project adds them first; then your lists appear here.'}
        </EmptyState>
      </div>
    )
  }

  if (!wide) {
    // Mobile: only the deepest meaningful pane (an empty placeholder never wins over a list).
    const visible = [...columns].reverse().find((c) => c.kind !== 'empty' || columns.length === 1) ?? columns[columns.length - 1]
    return <div className="h-full overflow-hidden"><ScreenTitle>Content</ScreenTitle><ListMemoryProvider value={memory.current.map}>{visible.node}</ListMemoryProvider></div>
  }
  // TES-793: the structure panes left of the list fold into the breadcrumb.
  const fold = plan.fold ? new Set(columns.filter((c) => c.kind === 'list').map((c) => c.key)) : NO_FOLD
  return <ListMemoryProvider value={memory.current.map}><PaneColumns columns={columns} settled={!!data && !pending} fold={fold} wideHref={wideHref} list={docsPane && !pagesHome ? { href: href(docsPane.path), to: withView(href(docsPane.path)) } : null} /></ListMemoryProvider>
}
const NO_FOLD: ReadonlySet<string> = new Set()

// ------------------------------------------------------------------ layout

const SESSION_COLLAPSED = 'separe.desk.collapsed'
const readCollapsed = (): string[] => { try { const v = JSON.parse(sessionStorage.getItem(SESSION_COLLAPSED) ?? '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [] } catch { return [] } }
const writeCollapsed = (keys: Set<string>) => { try { sessionStorage.setItem(SESSION_COLLAPSED, JSON.stringify([...keys])) } catch { /* private mode */ } }

/**
 * TES-415: the desktop desk. paneLayout.ts decides which panes are strips; this renders them, keeps a pane's content
 * mounted while it is a strip (its search and scroll survive), animates the widths and wires the collapse controls.
 */
function PaneColumns({ columns, settled, fold, wideHref, list }: { columns: Column[]; settled: boolean; fold: ReadonlySet<string>
  /** The open list and its address with its view (null: none). */
  list: { href: string; to: string } | null
  /** TES-803: the wide list's link, for the crumb of the list beside the open document. */
  wideHref: string | null }) {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [widths, setWidths] = usePaneWidths()
  const [resizing, setResizing] = useState(false)
  // Width changes animate once the desk has been measured and laid out (not on the first paint, not while dragging).
  const [animate, setAnimate] = useState(false)
  // Collapsed by hand: kept for the tab session while the pane stays on the path. Expanded by hand: kept until the
  // panes left of the editor change (opening another document in the same list keeps it).
  const [userCollapsed, setUserCollapsed] = useState(() => new Set(readCollapsed()))
  const [expanded, setExpanded] = useState<string | null>(null)
  const [extra, setExtra] = useState(0)
  const focusNext = useRef<{ key: string; target: 'strip' | 'pane' } | null>(null)
  // TES-350: panes collapsed for lack of room stay collapsed (with the desk width they collapsed at) while the editor is
  // open, so narrowing a list hands the room to the editor instead of re-expanding an older pane. A wider desk, an
  // expand click or closing the editor lets them open again.
  const sticky = useRef(new Map<string, number>())
  const measure = useCallback((el: HTMLDivElement | null) => {
    ref.current = el
    if (!el) return
    setWidth(el.clientWidth)
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const measured = width > 0
  useEffect(() => {
    if (!measured) return
    const id = requestAnimationFrame(() => setAnimate(true))
    return () => cancelAnimationFrame(id)
  }, [measured])

  const fixed = columns.slice(0, -1)
  const flex = columns[columns.length - 1]
  const fixedKeys = fixed.map((c) => c.key).join('\n')
  // A pane shown by hand stays shown while the path keeps its panes; another focused column (a pages home, a wide list of
  // another type) starts over, so leaving the type restores the panes (TES-822: a wide list keeps the panes left of it).
  const focusKey = flex?.focus ? flex.key : ''
  useEffect(() => setExpanded(null), [fixedKeys, focusKey])
  // Forget manual collapses of panes that left the path (only once the path has resolved, not while it loads).
  useEffect(() => {
    if (!settled) return
    const present = new Set(fixed.map((c) => c.key))
    setUserCollapsed((cur) => { const next = new Set([...cur].filter((k) => present.has(k))); return next.size === cur.size ? cur : next })
  }, [fixedKeys, settled])
  useEffect(() => writeCollapsed(userCollapsed), [userCollapsed])

  const w = (c: Column) => (c.kind === 'documents' ? (c.wide ? Math.max(widths.documents, 400) : widths.documents) : c.kind === 'loading' ? 300 : widths.list)
  const holds = flex?.kind === 'editor' || flex?.kind === 'loading' // a document is open (or opening)
  const editorExtra = flex?.kind === 'editor' ? extra : 0
  // Closing a docked plugin panel gives the room back: panes it pushed out may open again.
  const lastExtra = useRef(0)
  if (editorExtra < lastExtra.current) sticky.current.clear()
  lastExtra.current = editorExtra
  const plan = planPanes({ width, panes: fixed.map((c) => ({ key: c.key, width: w(c) })), doc: holds, extra: editorExtra, userCollapsed, expanded, sticky: sticky.current, focus: !!flex?.focus, fold })
  useLayoutEffect(() => {
    const m = sticky.current
    if (!holds) { m.clear(); return }
    for (const [k, at] of m) if (!plan.auto.has(k) || width > at) m.delete(k)
    for (const k of plan.auto) if (!m.has(k)) m.set(k, width)
  })
  // Keyboard: collapsing moves the focus to the strip, expanding to the pane's collapse button.
  useLayoutEffect(() => {
    const f = focusNext.current
    if (!f || !ref.current) return
    focusNext.current = null
    const pane = [...ref.current.querySelectorAll<HTMLElement>('[data-desk-pane]')].find((el) => el.dataset.deskPane === f.key)
    const el = f.target === 'strip' ? pane?.querySelector<HTMLElement>('[data-pane-strip]') : pane?.querySelector<HTMLElement>('[data-pane-collapse]')
    el?.focus()
  })

  const collapse = (key: string) => {
    focusNext.current = { key, target: 'strip' }
    // Next to a focused column the pane collapses anyway: not remembered, so leaving it restores the panes as they were.
    if (!flex?.focus) setUserCollapsed((cur) => new Set(cur).add(key))
    setExpanded((x) => (x === key ? null : x))
  }
  const expand = (key: string) => {
    focusNext.current = { key, target: 'pane' }
    setUserCollapsed((cur) => { if (!cur.has(key)) return cur; const next = new Set(cur); next.delete(key); return next })
    setExpanded(key)
  }
  /** TES-793: a pane a crumb showed folds back into the breadcrumb; the focus returns to that crumb. */
  const refold = (c: Column) => {
    setExpanded((x) => (x === c.key ? null : x))
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-structure-crumb="${CSS.escape(c.href)}"]`)?.focus())
  }
  const neighbour = fixed.at(-1)
  const single = plan.mode === 'single'
  const neighbourCollapsed = !!neighbour && plan.collapsed.has(neighbour.key)
  const editorCtx = useMemo<DeskEditorControl>(() => ({
    setExtra,
    previous: neighbour && single ? { title: neighbour.title, href: list?.href === neighbour.href ? list.to : neighbour.href }
      : neighbour && neighbourCollapsed ? { title: neighbour.title, href: neighbour.href, show: () => expand(neighbour.key) }
      : undefined,
  }), [neighbour?.key, neighbour?.title, neighbour?.href, single, neighbourCollapsed, list?.to])
  // TES-793: a crumb of a folded pane shows it (the focus moves into it) and hides it again (the focus stays on the crumb).
  const foldedKey = plan.folded.join('\n')
  const structureCtx = useMemo<DeskStructureControl>(() => ({
    crumb: (href) => {
      const c = fixed.find((x) => x.href === href && fold.has(x.key))
      if (!c) return null
      const open = !plan.folded.includes(c.key)
      return { open, toggle: () => (open ? setExpanded((x) => (x === c.key ? null : x)) : expand(c.key)) }
    },
    wide: (href) => (wideHref && fixed.at(-1)?.kind === 'documents' && fixed.at(-1)?.href === href ? wideHref : null),
    to: (href) => (list?.href === href ? list.to : href),
  }), [fixedKeys, foldedKey, fold, wideHref, list?.to]) // eslint-disable-line react-hooks/exhaustive-deps
  const flexNode = flex && <DeskStructureCtx.Provider value={structureCtx}><DeskEditorCtx.Provider value={editorCtx}>{flex.node}</DeskEditorCtx.Provider></DeskStructureCtx.Provider>

  if (single) {
    return <div ref={measure} className="h-full min-w-0 overflow-hidden" data-testid="desk" data-desk-mode="single"><ScreenTitle>Content</ScreenTitle>{flexNode}</div>
  }
  const hidden = fixed.filter((c) => plan.hidden.includes(c.key))
  return (
    <div ref={measure} data-testid="desk" data-desk-mode="columns" className="flex h-full min-w-0 overflow-hidden">
      <ScreenTitle>Content</ScreenTitle>{/* WS-D 0.12: one h1 per screen; the panes have their own headings */}
      {/* TES-793: the folded structure keeps one strip at the left edge: it shows the nearest folded pane (none while one is open). */}
      {(() => {
        const near = plan.foldStrip ? fixed.find((c) => c.key === plan.foldStrip) : undefined
        return near && (
          <div className="relative h-full shrink-0 border-r" style={{ width: PANE_STRIP }} data-testid="desk-fold-strip">
            <PaneStrip title={near.title} icon={structureIcon(near.icon, FolderIcon)} onExpand={() => expand(near.key)} />
          </div>
        )
      })()}
      {hidden.length > 0 && <MorePanes columns={hidden} onExpand={expand} />}
      {fixed.map((c) => {
        if (plan.hidden.includes(c.key)) return <div key={c.key} hidden data-desk-pane={c.key}>{c.node}</div>
        if (plan.folded.includes(c.key)) return <div key={c.key} hidden data-desk-pane={c.key} data-folded="">{c.node}</div>
        const isCollapsed = plan.collapsed.has(c.key)
        const cw = plan.widths[c.key] ?? w(c)
        return (
          <PaneFrame key={c.key} data-desk-pane={c.key} title={c.title} icon={structureIcon(c.icon, c.kind === 'documents' ? FileStack : FolderIcon)} badge={c.badge}
            collapsed={isCollapsed} width={cw} animate={animate && !resizing} onExpand={() => expand(c.key)} onCollapse={() => (fold.has(c.key) ? refold(c) : collapse(c.key))}
            resize={c.kind === 'list' || c.kind === 'documents' ? { limits: PANE_WIDTH_LIMITS[c.kind], onResizing: setResizing, onChange: (v) => setWidths((x) => ({ ...x, [c.kind]: v })) } : undefined}>
            {c.node}
          </PaneFrame>
        )
      })}
      {/* TES-748: clip, not hidden: a pane that never scrolls is no scroll container, so a scrollIntoView cannot move it. */}
      {flex && <div key={flex.key} className="h-full min-w-0 flex-1 overflow-clip" data-desk-pane="flex" data-kind={flex.kind}>{flexNode}</div>}
    </div>
  )
}

/** The oldest panes of a very deep path, folded into one strip when even their strips do not fit. */
function MorePanes({ columns, onExpand }: { columns: Column[]; onExpand: (key: string) => void }) {
  const label = `${columns.length} more pane${columns.length === 1 ? '' : 's'}`
  const picked = useRef(false)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" aria-label={`Show ${label}`} title={label} data-testid="desk-more-panes"
          className="flex h-full shrink-0 flex-col items-center border-r bg-muted/50 text-muted-foreground transition-colors outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
          style={{ width: PANE_STRIP }}>
          <span className="flex h-12 w-full shrink-0 items-center justify-center border-b"><MoreHorizontal className="size-4" /></span>
          <span className="pt-3 text-sm font-medium [writing-mode:vertical-rl]">{label}</span>
        </button>
      </DropdownMenuTrigger>
      {/* A picked pane takes the focus (its collapse button); Escape returns it to the strip. */}
      <DropdownMenuContent align="start" side="right" className="w-56" onCloseAutoFocus={(e) => { if (picked.current) e.preventDefault(); picked.current = false }}>
        <DropdownMenuLabel className="text-xs text-muted-foreground">Open a pane</DropdownMenuLabel>
        {columns.map((c) => { const Icon = structureIcon(c.icon, c.kind === 'documents' ? FileStack : FolderIcon); return <DropdownMenuItem key={c.key} onSelect={() => { picked.current = true; onExpand(c.key) }}><Icon />{c.title}</DropdownMenuItem> })}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function PaneSkeleton({ rows }: { rows: number }) {
  return (
    <div className="flex h-full flex-col" aria-busy="true">
      <div className="flex h-12 items-center border-b px-3"><Skeleton className="h-4 w-28" /></div>
      <div className="space-y-1.5 p-2">{Array.from({ length: rows }, (_, i) => <div key={i} className="flex h-8 items-center gap-2.5 px-2"><Skeleton className="size-4 rounded" /><Skeleton className="h-3.5" style={{ width: `${45 + ((i * 37) % 40)}%` }} /></div>)}</div>
    </div>
  )
}
function EditorSkeleton() {
  return (
    <div className="flex h-full flex-col" aria-busy="true">
      <div className="flex h-12 items-center gap-3 border-b px-4"><Skeleton className="h-4 w-48" /></div>
      <div className="mx-auto w-full max-w-3xl space-y-8 p-8">{[0, 1, 2, 3].map((i) => <div key={i} className="space-y-2"><Skeleton className="h-4 w-28" /><Skeleton className="h-9 w-full" /></div>)}</div>
    </div>
  )
}
