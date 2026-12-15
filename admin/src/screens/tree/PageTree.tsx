// 0.37 (K1, TES-375): the desk pane of a tree type (knowledge bases, docs, handbooks): nested pages with expand/collapse,
// drag to reorder and nest (dnd-kit), "Add child page", "Move to…", child page counts and delete with the children
// moved up. Keyboard: ↑↓ focus · →← expand/collapse · Enter open · Alt+↑↓ reorder · Alt+→← indent/outdent · M move to… ·
// Del delete. Every change is a server move (src/tree/service.ts), so validation (cycles, maxDepth) has the last word.
// TES-411: trees over LAZY_ABOVE pages load one level at a time (expanding a page loads its level) and the filter
// searches on the server. TES-412: a translatable tree type shows one language at a time (?lang= in the URL), each
// page's translations, and "Sync structure…" (copy parents and order from one language onto the translations).
// 0.54 (TES-447): the Notion-style sidebar of a document-mode type (screens/pages) is this tree with `variant="notion"`:
// page icons instead of thumbnails, "New page", Rename and Duplicate in the row menu, a slot above the rows. Its rows are
// tight so deep titles keep their room (TES-447): 12 px a level, the publication status only for drafts and unpublished
// changes (after the title), the row actions and drag handle over the row's end on hover, the full title as a tooltip.
import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent, type DragMoveEvent, type DragStartEvent } from '@dnd-kit/core'
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { ArrowDown, ArrowLeft, ArrowRightLeft, ArrowUp, ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, Copy, CornerDownRight, ExternalLink, GripVertical, IndentDecrease, IndentIncrease, Languages, Layers, Loader2, MoreHorizontal, Network, PencilLine, Plus, Trash2, Workflow, X } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { storage } from '@/lib/hooks'
import { typeIcon } from '@/lib/icons'
import type { TypeDef } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { PaneCollapseButton } from '@/components/structure/paneControls' // TES-415
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { EmptyState, NoMatches, ErrorState, Thumb, statusDot } from '@/components/app/common'
import { cn } from '@/lib/utils'
import { createDocument } from '@/screens/desk/actions'
import { optimistic } from '@/lib/optimistic' // TES-787

import { movedToTrash } from '@/lib/trash'
import { invalidateDesk } from '@/components/structure/api'
import { structureIcon } from '@/components/structure/icons'
import { INDENT, dropNeighbours, projectDrop } from '@/components/tree/dnd'
import { LAZY_ABOVE, LEVEL_LIMIT, indexPages, usePageMedia, type PageMedia, invalidatePageTree, newPageAttributes, titleFieldOf, treeApi, treeSite, usePageNodes, type PageNode } from '@/components/tree/api'
import { MoveToDialog, subtreeHeight } from '@/components/tree/MoveToDialog'
import { deletePage } from '@/components/tree/actions'
import { SyncStructureDialog } from '@/components/tree/SyncStructureDialog'
import { duplicatePage, renamePage, usePageIcons } from '@/screens/pages/api'
import { NOTION_INDENT } from '@/screens/pages/layout'
import { PageStatus } from '@/screens/pages/PageStatus'
import { PageIcon } from '@/screens/pages/PageIcon'
import { TypeElsewhere } from '@/components/app/TypeElsewhere'
import { PrivateIcon, isPrivate } from '@/components/app/Private'
import { useRestrictedIds, type ListedDocument } from '@/lib/sharing' // TES-556, TES-852: the Restricted and Locked marks
import { LockBadge, RestrictedBadge } from '@/components/sharing/Share'
import { toastError } from '@/lib/toast'
import { SearchField } from '@/components/app/SearchField'
import { NewButton } from '@/components/templates/NewButton' // TES-482 (N1): New ▾ with templates

/** TES-787: a page's place as the tree's move route takes it. */
type MoveBody = { id: string; parent?: string | null; before?: string; after?: string }

export interface PageTreePane { title: string; icon?: string; hrefFor: (id: string) => string; listHref: string; backHref?: string }

/**
 * `variant="notion"` (0.54): the sidebar of a document-mode type. `top` renders above the rows (the database link);
 * `onCreated` runs after "New page" or "Add child page" created a page (the sidebar sheet closes on phones).
 */
export function PageTree({ typeDef, selected, pane, variant, top, actions, back, onCreated }: { typeDef: TypeDef; selected?: string; pane: PageTreePane; variant?: 'notion'; top?: ReactNode; /** extra header buttons */ actions?: ReactNode; /** replaces the type icon at the start of the header (the pages sidebar's "‹ Content") */ back?: ReactNode; onCreated?: (id: string) => void }) {
  const notion = variant === 'notion'
  const indent = notion ? NOTION_INDENT : INDENT
  const p = useProject()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const marks = useRestrictedIds(p.pid, p.ds) // TES-556, TES-852
  const type = typeDef.name
  const tapi = useMemo(() => treeApi(p.papi, p.ds, type), [p.papi, p.ds, type])
  // TES-412: one language at a time in a translatable tree type (URL state, so links and reloads keep it).
  const i18n = typeDef.i18n === 'document'
  const [params, setParams] = useSearchParams()
  const wanted = params.get('lang')
  // Without ?lang=, the open page's own language (a translation opened from elsewhere shows in its tree).
  const selLang = useQuery({ queryKey: ['doc-lang', p.pid, p.ds, selected], enabled: i18n && !!selected && !wanted, staleTime: 60_000,
    queryFn: () => p.papi.query<string | null>(p.ds, '*[_id == $id][0]._lang', { id: selected }, 'drafts', 'studio.tree.lang') })
  const known = (l: string | null | undefined) => (l && p.locales.some((x) => x.id === l) ? l : undefined)
  const lang = i18n ? known(wanted) ?? known(selLang.data) ?? p.defaultLocale : undefined
  const setLang = (l: string) => setParams((cur) => { const n = new URLSearchParams(cur); n.set('lang', l); return n }, { replace: true })
  const [syncOpen, setSyncOpen] = useState(false)
  // TES-411: levels of large trees load on demand; `opened` are the pages whose child pages are loaded.
  const [opened, setOpened] = useState<Set<string>>(() => new Set())
  const [search, setSearch] = useState('')
  const [debounced, setDebounced] = useState('')
  useEffect(() => { const h = setTimeout(() => setDebounced(search), 200); return () => clearTimeout(h) }, [search])
  const site = treeSite(typeDef, p.site) // 0.43: a site-scoped tree shows the selected site's pages
  const treeQ = usePageNodes(p, type, { lang, site, opened, search: debounced, ids: selected ? [selected] : [] })
  const partial = treeQ.partial
  const maxDepth = typeDef.tree?.maxDepth ?? null
  const orderable = typeDef.tree?.orderable !== false
  const canWrite = p.can('content:write') && p.canWriteType(type)
  const canPublish = p.can('content:publish')
  const titled = !!titleFieldOf(typeDef)
  const Icon = pane.icon ? structureIcon(pane.icon, typeIcon(typeDef)) : typeIcon(typeDef)
  const listTitle = pane.title || typeDef.title || type

  // TES-787: the tree as a write leaves it, shown until the tree is read again (moves and renames are optimistic).
  const [preview, setPreview] = useState<PageNode[] | null>(null)
  useEffect(() => setPreview(null), [treeQ.data])
  const nodes = preview ?? treeQ.data?.nodes ?? []
  const nodesRef = useRef(nodes)
  nodesRef.current = nodes
  const idx = useMemo(() => indexPages(nodes), [nodes])
  const storeKey = `tree.collapsed.${p.pid}.${p.ds}.${type}${lang ? `.${lang}` : ''}${site ? `.${site}` : ''}`
  const [collapsedStored, setCollapsedState] = useState<Set<string>>(() => new Set(storage.get<string[]>(storeKey, [])))
  useEffect(() => { setCollapsedState(new Set(storage.get<string[]>(storeKey, []))); setOpened(new Set()) }, [storeKey])
  // Large trees: a page whose child pages are not loaded yet shows collapsed; expanding it loads the level.
  const collapsed = useMemo(() => (partial ? new Set([...collapsedStored, ...nodes.filter((n) => n.children > 0 && !opened.has(n.id)).map((n) => n.id)]) : collapsedStored), [partial, collapsedStored, nodes, opened])
  const setCollapsed = (s: Set<string>) => {
    if (partial) { const open = [...collapsed].filter((id) => !s.has(id) && !opened.has(id)); if (open.length) setOpened(new Set([...opened, ...open])) }
    setCollapsedState(s); storage.set(storeKey, [...s])
  }
  const expand = (id: string) => { if (collapsed.has(id)) { const n = new Set(collapsed); n.delete(id); setCollapsed(n) } }
  // The open page's ancestors are always expanded, so the selection is visible (large trees: their levels load).
  const selectedPath = selected ? (idx.byId.get(selected) ?? treeQ.byId.get(selected))?.path : undefined
  useEffect(() => {
    if (!selectedPath?.length) return
    if (partial && selectedPath.some((a) => !opened.has(a))) setOpened(new Set([...opened, ...selectedPath]))
    if (selectedPath.some((a) => collapsedStored.has(a))) setCollapsed(new Set([...collapsedStored].filter((c) => !selectedPath.includes(c))))
  }, [selected, selectedPath?.join('/'), partial]) // eslint-disable-line react-hooks/exhaustive-deps

  const [adding, setAdding] = useState<{ parent: string | null; value: string } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [moving, setMoving] = useState<PageNode | null>(null)
  const [renaming, setRenamingState] = useState<{ id: string; value: string } | null>(null)
  // Enter and the blur that follows both end a rename: only the first one counts.
  const renamingRef = useRef(false)
  const setRenaming = (r: { id: string; value: string } | null) => { renamingRef.current = !!r; setRenamingState(r) }
  const [focusId, setFocusId] = useState<string | null>(selected ?? null)
  const rowRefs = useRef(new Map<string, HTMLElement>())

  // ---------------------------------------------------------------- visible rows
  const q = search.trim().toLowerCase()
  const matches = useMemo(() => {
    if (!q) return null
    if (partial) { // the server searched: hits carry match, their ancestors come along
      const found = treeQ.searchResult ?? []
      return { hits: new Set(found.filter((n) => n.match).map((n) => n.id)), rows: found }
    }
    const hits = nodes.filter((n) => n.title.toLowerCase().includes(q))
    const keep = new Set<string>()
    for (const n of hits) { keep.add(n.id); n.path.forEach((a) => keep.add(a)) }
    return { hits: new Set(hits.map((n) => n.id)), rows: nodes.filter((n) => keep.has(n.id)) }
  }, [q, nodes, partial, treeQ.searchResult])
  const visible = matches ? matches.rows : nodes.filter((n) => !n.path.some((a) => collapsed.has(a)))
  // 0.43 (TES-413): each row's thumbnail (featured image or preview media), read for the rows on screen.
  const pageMedia = usePageMedia(p, notion ? undefined : typeDef, visible.map((n) => n.id), { lang, stamp: treeQ.stamp })
  const pageIcons = usePageIcons(p, notion ? typeDef : undefined, visible.map((n) => n.id), treeQ.stamp)
  const TypeIcon = typeIcon(typeDef)

  // ---------------------------------------------------------------- writes
  const refresh = async () => { await invalidatePageTree(qc, p.pid, p.ds, type); invalidateDesk(qc, p.pid, p.ds) }
  const fail = (e: unknown) => { toastError(e); setPreview(null) }
  const open = (id: string) => navigate(pane.hrefFor(id))
  /** Where a page is now, as a move (Undo of a move puts it back there). */
  const placeOf = (id: string): MoveBody | null => {
    const n = idx.byId.get(id)
    if (!n) return null
    const sib = siblingsOf(n)
    const i = sib.findIndex((x) => x.id === id)
    return { id, parent: n.depth === 0 ? null : n.parent, ...(sib[i + 1] ? { before: sib[i + 1].id } : sib[i - 1] ? { after: sib[i - 1].id } : {}) }
  }
  // TES-787: a move shows at once (`shown`: the tree after it); a refusal puts the tree back and says why; Undo moves the
  // page back where it was.
  const move = (body: MoveBody, shown?: PageNode[], undoing = false): Promise<unknown> => {
    const back = undoing ? null : placeOf(body.id)
    const title = idx.byId.get(body.id)?.title || 'Untitled'
    return optimistic(null, {
      apply: () => { if (shown) setPreview(shown) },
      rollback: () => setPreview(null),
      write: async () => { await tapi.move(body); await refresh() },
      failed: `Could not move “${title}”`, rethrow: undoing,
      done: back ? 'Page moved' : undefined, description: title,
      undo: back ? () => move(back, undefined, true) : undefined, undone: 'Page moved back',
    })
  }
  const create = async (parent: string | null, title: string) => {
    if (titled && !title.trim()) return
    setBusy('__add__')
    try {
      const id = await createDocument(p, type, newPageAttributes(typeDef, idx.children.get(parent) ?? [], parent, title, lang ?? p.defaultLocale, lang, p.site))
      if (parent) { expand(parent); if (partial && !opened.has(parent)) setOpened(new Set([...opened, parent])) }
      setAdding(null)
      await refresh()
      open(id)
      onCreated?.(id)
    } catch (e) { fail(e) } finally { setBusy(null) }
  }
  /** TES-482: a page made from a template (New ▾): it may sit under a parent, so the tree is read again. */
  const createdFromTemplate = async (id: string) => { await refresh(); open(id); onCreated?.(id) }
  const rename = async (n: PageNode, title: string) => {
    if (!renamingRef.current) return
    setRenaming(null)
    if (title.trim() === n.title.trim() || (!title.trim() && titled)) return
    await renameTo(n.id, n.title, title)
  }
  // TES-787: the new title shows at once; a refusal puts the old one back and says why; Undo renames it back.
  const renameTo = (id: string, from: string, to: string, undoing = false): Promise<unknown> => optimistic(null, {
    apply: () => setPreview(nodesRef.current.map((x) => (x.id === id ? { ...x, title: to } : x))),
    rollback: () => setPreview(null),
    write: async () => { await renamePage(p, typeDef, id, to, lang); await refresh() },
    failed: 'Could not rename the page', rethrow: undoing,
    done: undoing ? undefined : 'Page renamed', description: `${from || 'Untitled'} → ${to || 'Untitled'}`,
    undo: undoing ? undefined : () => renameTo(id, to, from, true), undone: 'Name restored',
  })
  const duplicate = async (n: PageNode) => {
    setBusy(n.id)
    try { const id = await duplicatePage(p, n.id); toast.success('Duplicated as a new draft'); await refresh(); open(id) } catch (e) { fail(e) } finally { setBusy(null) }
  }
  const startAdd = (parent: string | null) => {
    if (parent) expand(parent)
    if (titled) setAdding({ parent, value: '' })
    else create(parent, '')
  }
  const remove = async (n: PageNode) => {
    try {
      if (!(await deletePage(p, type, n))) return
      setBusy(n.id)
      // TES-787: Undo restores it from the Trash (its child pages move back under it).
      movedToTrash({ pid: p.pid, ds: p.ds, id: n.id, title: n.children ? `${n.title || 'Untitled'} · ${n.children} page${n.children === 1 ? '' : 's'} moved up` : n.title || 'Untitled', what: 'Page', qc, onRestored: () => void refresh() })
      if (selected === n.id) navigate(pane.listHref)
      await refresh()
    } catch (e) { fail(e) } finally { setBusy(null) }
  }

  // Structural keyboard and menu operations, expressed as moves.
  const siblingsOf = (n: PageNode) => idx.children.get(n.depth === 0 ? null : n.parent) ?? []
  // Large trees: unloaded levels count as one more level (the server checks maxDepth exactly).
  const heightOf = (n: PageNode) => Math.max(subtreeHeight(nodes, n.id, n.depth), n.children > 0 && !idx.children.has(n.id) ? 2 : 1)
  const fitsUnder = (n: PageNode, parentDepth: number) => !maxDepth || parentDepth + 1 + heightOf(n) <= maxDepth
  const ops = {
    up: (n: PageNode) => { const s = siblingsOf(n); const i = s.findIndex((x) => x.id === n.id); if (i > 0) move({ id: n.id, before: s[i - 1].id }) },
    down: (n: PageNode) => { const s = siblingsOf(n); const i = s.findIndex((x) => x.id === n.id); if (i >= 0 && i < s.length - 1) move({ id: n.id, after: s[i + 1].id }) },
    indent: (n: PageNode) => {
      const s = siblingsOf(n); const i = s.findIndex((x) => x.id === n.id)
      if (i <= 0 || !fitsUnder(n, s[i - 1].depth)) return
      expand(s[i - 1].id)
      if (partial && !opened.has(s[i - 1].id)) setOpened(new Set([...opened, s[i - 1].id]))
      move({ id: n.id, parent: s[i - 1].id })
    },
    outdent: (n: PageNode) => { if (n.depth === 0 || !n.parent) return; const par = idx.byId.get(n.parent); move({ id: n.id, parent: par && par.depth > 0 ? par.parent : null, after: n.parent }) },
  }
  const canIndent = (n: PageNode) => { const s = siblingsOf(n); const i = s.findIndex((x) => x.id === n.id); return i > 0 && fitsUnder(n, s[i - 1].depth) }

  // ---------------------------------------------------------------- drag and drop
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }))
  const [drag, setDrag] = useState<{ id: string; over: string; offset: number } | null>(null)
  // While dragging, the dragged page's subtree travels with it (hidden from the list).
  const dragItems = drag ? visible.filter((n) => !n.path.includes(drag.id)) : visible
  const dragMax = (id: string) => { const n = idx.byId.get(id); return (maxDepth ?? 20) - (n ? heightOf(n) : 1) }
  const projection = drag ? projectDrop(dragItems, drag.id, drag.over, drag.offset, dragMax(drag.id), indent) : null
  const onDragStart = (e: DragStartEvent) => setDrag({ id: String(e.active.id), over: String(e.active.id), offset: 0 })
  const onDragMove = (e: DragMoveEvent) => setDrag((d) => d && { ...d, offset: e.delta.x, over: e.over ? String(e.over.id) : d.over })
  const onDragEnd = (e: DragEndEvent) => {
    const d = drag
    setDrag(null)
    if (!d || !e.over) return
    const pr = projectDrop(dragItems, d.id, String(e.over.id), e.delta.x, dragMax(d.id), indent)
    const where = dropNeighbours(dragItems, d.id, pr)
    if (where.unchanged) return
    const n = idx.byId.get(d.id)!
    const delta = pr.depth - n.depth
    // Optimistic: the row (and its subtree) at the new place until the server's tree arrives.
    const sub = nodes.filter((x) => x.path.includes(d.id)).map((x) => ({ ...x, depth: x.depth + delta }))
    const rest = dragItems.filter((x) => x.id !== d.id)
    const at = Math.min(pr.index, rest.length)
    const preview = [...rest.slice(0, at), { ...n, depth: pr.depth, parent: pr.parent }, ...sub, ...rest.slice(at)]
    if (pr.parent) { expand(pr.parent); if (partial && !opened.has(pr.parent)) setOpened(new Set([...opened, pr.parent])) }
    move({ id: d.id, parent: pr.parent, before: where.before, after: where.after }, [...preview, ...nodes.filter((x) => !preview.some((y) => y.id === x.id))])
  }

  // ---------------------------------------------------------------- keyboard
  const focusRow = (id: string | undefined) => { if (!id) return; setFocusId(id); requestAnimationFrame(() => rowRefs.current.get(id)?.focus()) }
  const onRowKey = (e: KeyboardEvent, n: PageNode) => {
    if ((e.target as HTMLElement).closest('input')) return
    const i = visible.findIndex((x) => x.id === n.id)
    const kids = n.children > 0
    const isCollapsed = collapsed.has(n.id)
    if (e.altKey && canWrite && !q) {
      const op = { ArrowUp: ops.up, ArrowDown: ops.down, ArrowRight: ops.indent, ArrowLeft: ops.outdent }[e.key as 'ArrowUp']
      if (op) { e.preventDefault(); op(n); return }
    }
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); focusRow(visible[i + 1]?.id); break
      case 'ArrowUp': e.preventDefault(); focusRow(visible[i - 1]?.id); break
      case 'ArrowRight': e.preventDefault(); if (kids && isCollapsed) expand(n.id); else if (kids) focusRow(visible[i + 1]?.id); break
      case 'ArrowLeft': e.preventDefault(); if (kids && !isCollapsed && !q) setCollapsed(new Set([...collapsed, n.id])); else focusRow(n.depth > 0 ? n.parent ?? undefined : undefined); break
      case 'Enter': e.preventDefault(); open(n.id); break
      case 'F2': if (notion && canWrite && titled) { e.preventDefault(); setRenaming({ id: n.id, value: n.title }) } break
      case 'm': case 'M': if (canWrite && !e.metaKey && !e.ctrlKey) { e.preventDefault(); setMoving(n) } break
      case 'Delete': case 'Backspace': if (canPublish) { e.preventDefault(); remove(n) } break
      case 'Home': e.preventDefault(); focusRow(visible[0]?.id); break
      case 'End': e.preventDefault(); focusRow(visible[visible.length - 1]?.id); break
    }
  }

  // ---------------------------------------------------------------- render
  const addRowIndex = (() => {
    if (!adding) return -1
    if (!adding.parent) return dragItems.length
    const start = dragItems.findIndex((x) => x.id === adding.parent)
    let end = start
    while (end + 1 < dragItems.length && dragItems[end + 1].path.includes(adding.parent)) end++
    return end + 1
  })()
  const addDepth = adding?.parent ? (idx.byId.get(adding.parent)?.depth ?? 0) + 1 : 0
  const addRow = adding && (
    <div key="__add__" className="flex h-9 items-center gap-1.5 pr-2" style={{ paddingLeft: (notion ? 22 : 30) + addDepth * indent }}>
      {adding.parent ? <CornerDownRight className="size-3.5 shrink-0 text-muted-foreground" /> : <Plus className="size-3.5 shrink-0 text-muted-foreground" />}
      <Input autoFocus value={adding.value} disabled={busy === '__add__'} placeholder={adding.parent ? `New page in ${idx.byId.get(adding.parent)?.title ?? '…'}` : 'New page title…'}
        aria-label="New page title" className="h-7" data-testid="page-tree-new-title"
        onChange={(e) => setAdding({ ...adding, value: e.target.value })}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); create(adding.parent, adding.value) } if (e.key === 'Escape') setAdding(null) }}
        onBlur={() => { if (!adding.value.trim()) setAdding(null) }} />
      {busy === '__add__' ? <Loader2 className="size-4 animate-spin text-muted-foreground" /> : <Button variant="ghost" size="icon-xs" className="pointer-coarse:size-8" aria-label="Cancel" onClick={() => setAdding(null)}><X /></Button>}
    </div>
  )
  // Long levels (more than LEVEL_LIMIT pages) load in parts: a "Load more" row ends the loaded part of each one.
  const moreAfter = new Map<number, string[]>()
  if (!q) for (const level of treeQ.more.keys()) {
    let at = -1
    if (level === '') at = dragItems.length - 1
    else if (!collapsed.has(level)) dragItems.forEach((n, i) => { if (n.path.includes(level)) at = i })
    if (at >= 0) moreAfter.set(at, [...(moreAfter.get(at) ?? []), level])
  }
  const moreRow = (level: string) => {
    const info = treeQ.more.get(level)!
    const depth = level ? (idx.byId.get(level)?.depth ?? 0) + 1 : 0
    const where = level ? `in “${idx.byId.get(level)?.title || 'Untitled'}”` : 'at the top level'
    const next = Math.min(LEVEL_LIMIT, info.total - info.loaded)
    return (
      <div key={`more:${level}`} className="flex min-h-9 flex-wrap items-center gap-x-2 gap-y-1 py-1 pr-2 text-xs text-muted-foreground" style={{ paddingLeft: (notion ? 22 : 30) + depth * indent }} data-testid="page-tree-more">
        <span>{info.loaded.toLocaleString()} of {info.total.toLocaleString()} pages {where}</span>
        <Button variant="outline" size="xs" disabled={treeQ.loadingLevels.has(level)} onClick={() => treeQ.loadMore(level)} data-testid="page-tree-load-more">
          {treeQ.loadingLevels.has(level) && <Loader2 className="animate-spin" />}Load {next.toLocaleString()} more
        </Button>
      </div>
    )
  }
  const rows: ReactNode[] = []
  const tabbable = [focusId, selected].find((x) => x && visible.some((v) => v.id === x)) ?? visible[0]?.id
  dragItems.forEach((n, i) => {
    if (i === addRowIndex) rows.push(addRow)
    rows.push(
      <PageRow key={n.id} n={n} access={marks.get(n.id)} indent={indent} depth={drag?.id === n.id && projection ? projection.depth : n.depth} href={pane.hrefFor(n.id)}
        selected={selected === n.id} focused={tabbable === n.id} hit={!!matches?.hits.has(n.id)} busy={busy === n.id}
        collapsed={collapsed.has(n.id) && !q} loading={treeQ.loadingLevels.has(n.id)} media={pageMedia.enabled ? { value: pageMedia.media.get(n.id), icon: TypeIcon, pid: p.pid, ds: p.ds } : undefined}
        notion={notion ? { icon: <PageIcon typeDef={typeDef} id={n.id} title={n.title} icon={pageIcons.get(n.id)} canWrite={canWrite} />, renaming: renaming?.id === n.id ? renaming.value : undefined, canRename: titled,
          onRenameStart: () => setRenaming({ id: n.id, value: n.title }), onRenameChange: (value) => setRenamingState({ id: n.id, value }), onRename: (v) => (v === null ? setRenaming(null) : rename(n, v)), onDuplicate: () => duplicate(n) } : undefined} locales={i18n ? p.locales.map((l) => l.id) : undefined} dragDisabled={!canWrite || !!q} canWrite={canWrite} canPublish={canPublish} orderable={orderable}
        canAddChild={!maxDepth || n.depth + 1 < maxDepth} canIndent={canIndent(n)} siblings={siblingsOf(n)}
        rowRef={(el) => { if (el) rowRefs.current.set(n.id, el); else rowRefs.current.delete(n.id) }}
        onToggle={() => { const s = new Set(collapsed); if (s.has(n.id)) s.delete(n.id); else s.add(n.id); setCollapsed(s) }}
        onOpen={() => { setFocusId(n.id); open(n.id) }} onKeyDown={(e) => onRowKey(e, n)}
        onAddChild={() => startAdd(n.id)} onMoveTo={() => setMoving(n)} onDelete={() => remove(n)} ops={ops} />,
    )
    for (const level of (moreAfter.get(i) ?? []).sort((a, b) => (idx.byId.get(b)?.depth ?? -1) - (idx.byId.get(a)?.depth ?? -1))) rows.push(moreRow(level))
  })
  if (addRowIndex === dragItems.length) rows.push(addRow)
  const total = treeQ.data?.count ?? 0
  const parents = nodes.filter((n) => n.children > 0)

  return (
    <div className="flex h-full flex-col" data-testid="page-tree" data-variant={variant}>
      <div className="flex h-12 shrink-0 items-center gap-2 border-b px-3">
        <Button variant="ghost" size="icon-sm" asChild className="lg:hidden" aria-label="Back"><Link to={pane.backHref ?? p.to('content')}><ArrowLeft /></Link></Button>
        {back ?? <Icon className="size-4 shrink-0 text-muted-foreground" />}
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          {back && <Icon className="size-4 shrink-0 text-muted-foreground" />}
          <h2 className="min-w-0 truncate text-sm font-semibold">{listTitle}{treeQ.data && <span className="ml-1.5 font-normal text-muted-foreground tabular-nums" data-testid="doc-count">{total.toLocaleString()}</span>}</h2>
          {isPrivate(typeDef) && <PrivateIcon />}
        </div>
        {i18n && p.locales.length > 1 && (
          <Select value={lang} onValueChange={setLang}>
            <SelectTrigger size="sm" className="h-8 w-auto gap-1.5 px-2 font-mono text-xs uppercase" aria-label="Language of the page tree" data-testid="page-tree-lang">
              <Languages className="size-3.5" /><SelectValue>{lang}</SelectValue>
            </SelectTrigger>
            <SelectContent align="end">
              {p.locales.map((l) => <SelectItem key={l.id} value={l.id}><span className="w-7 font-mono text-xs font-semibold uppercase">{l.id}</span><span className="text-muted-foreground">{l.title}</span></SelectItem>)}
            </SelectContent>
          </Select>
        )}
        {canWrite && !notion && <NewButton typeDef={typeDef} onBlank={() => startAdd(null)} onCreated={createdFromTemplate} hrefFor={pane.hrefFor} busy={busy === '__add__'} testId="page-tree-new" />}
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label="More page tree actions"><MoreHorizontal /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            <DropdownMenuLabel className="text-xs text-muted-foreground">Page tree{maxDepth ? ` · max ${maxDepth} levels` : ''}</DropdownMenuLabel>
            {!partial && <DropdownMenuItem disabled={!parents.length} onSelect={() => setCollapsed(new Set())}><ChevronsUpDown />Expand all</DropdownMenuItem>}
            <DropdownMenuItem disabled={!parents.length} onSelect={() => setCollapsed(new Set(parents.map((n) => n.id)))}><ChevronsDownUp />Collapse all</DropdownMenuItem>
            {i18n && canWrite && p.locales.length > 1 && <><DropdownMenuSeparator /><DropdownMenuItem onSelect={() => setSyncOpen(true)} data-testid="page-tree-sync"><Workflow />Sync structure…</DropdownMenuItem></>}
            {p.can('schema:write') && <><DropdownMenuSeparator /><DropdownMenuItem onSelect={() => navigate(p.to('schema', type))}><Layers />Edit page schema</DropdownMenuItem></>}
          </DropdownMenuContent>
        </DropdownMenu>
        {actions}
        <PaneCollapseButton />
      </div>
      {notion && canWrite && (
        <div className="shrink-0 px-2 pt-2">
          <NewButton typeDef={typeDef} variant="sidebar" label="New page" onBlank={() => startAdd(null)} onCreated={createdFromTemplate} hrefFor={pane.hrefFor} busy={busy === '__add__'} testId="page-tree-new" />
        </div>
      )}
      <div className={cn('flex shrink-0 items-center gap-2 p-2', !notion && 'border-b')}>
        <SearchField className="flex-1" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={partial ? 'Search all pages…' : 'Filter pages…'} aria-label="Filter pages" inputClassName={cn('h-8', search && 'pr-8')}
            onKeyDown={(e) => { if (e.key === 'Escape') setSearch(''); if (e.key === 'ArrowDown') { e.preventDefault(); focusRow(visible[0]?.id) } }}>
          {search && <Button variant="ghost" size="icon-sm" className="absolute top-1/2 right-0.5 size-7 -translate-y-1/2 text-muted-foreground" aria-label="Clear filter" onClick={() => setSearch('')}><X /></Button>}
        </SearchField>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {top}
        {treeQ.error ? <ErrorState className="m-3" error={treeQ.error} onRetry={() => treeQ.refetch()} />
          : treeQ.isLoading ? <div className="space-y-1 p-2" aria-busy="true">{Array.from({ length: 8 }, (_, i) => <div key={i} className="flex h-8 items-center gap-2 px-2" style={{ paddingLeft: 8 + (i % 3) * indent }}><Skeleton className="size-4" /><Skeleton className="h-3.5" style={{ width: `${40 + ((i * 17) % 40)}%` }} /></div>)}</div>
          : nodes.length === 0 && !adding ? (
            <EmptyState icon={Network} title={`No ${listTitle.toLowerCase()} yet`}
              action={<div className="flex flex-col items-center gap-3">{canWrite && <Button size="sm" onClick={() => startAdd(null)}><Plus />Create the first page</Button>}<TypeElsewhere type={typeDef.name} /></div>}>
              {typeDef.description ?? 'Pages nest like a notebook: add child pages, drag them to reorder or nest, or use Move to… from the keyboard.'}
            </EmptyState>
          ) : q && visible.length === 0 ? (treeQ.searching || (partial && q !== debounced.trim().toLowerCase())
            ? <div className="flex justify-center p-6" aria-busy="true"><Loader2 className="size-4 animate-spin text-muted-foreground" /><span className="sr-only">Searching…</span></div>
            : <NoMatches query={search} onClear={() => setSearch('')} />) : (
            <DndContext sensors={sensors} collisionDetection={closestCenter} onDragStart={onDragStart} onDragMove={onDragMove} onDragEnd={onDragEnd} onDragCancel={() => setDrag(null)}>
              <SortableContext items={dragItems.map((n) => n.id)} strategy={verticalListSortingStrategy}>
                <div role="tree" aria-label={`${listTitle} pages`} className="p-1.5" data-testid="page-tree-rows">{rows}</div>
              </SortableContext>
            </DndContext>
          )}
      </div>
      {canWrite && nodes.length > 0 && (
        <div className="hidden shrink-0 flex-wrap items-center gap-x-3 gap-y-0.5 border-t px-3 py-1.5 text-[11px] text-muted-foreground lg:flex [&>span]:whitespace-nowrap">
          <span>Drag to reorder or nest</span><span>Alt+↑↓ move</span><span>Alt+←→ indent</span><span>M move to…</span>
          {partial && <span className="ml-auto" title={`Over ${LAZY_ABOVE.toLocaleString()} pages: each level loads when you open it, and the filter searches on the server`} data-testid="page-tree-lazy-note">Levels load on demand</span>}
        </div>
      )}
      {i18n && lang && <SyncStructureDialog open={syncOpen} onOpenChange={setSyncOpen} type={type} tapi={tapi} lang={lang} onDone={refresh} />}
      <MoveToDialog page={moving} nodes={nodes} idx={idx} maxDepth={maxDepth} remote={partial ? { tapi, lang, site, known: treeQ.byId } : undefined} onOpenChange={(o) => !o && setMoving(null)}
        onMove={(parent) => { const n = moving!; setMoving(null); if (parent) { expand(parent); if (partial && !opened.has(parent)) setOpened(new Set([...opened, parent])) } move({ id: n.id, parent }).then(() => focusRow(n.id)) }} />
    </div>
  )
}

// ---------------------------------------------------------------- row
interface RowProps {
  n: PageNode; depth: number; indent: number; href: string; selected: boolean; focused: boolean; hit: boolean; busy: boolean; collapsed: boolean
  /** TES-411: its level is loading. */ loading?: boolean
  /** TES-412: the project's languages (translatable tree types), for the row's translation status. */ locales?: string[]
  /** TES-413: the page's thumbnail (undefined while it loads, null without one); left out for types without media. */
  media?: { value: PageMedia | undefined; icon: ReturnType<typeof typeIcon>; pid: string; ds: string }
  /** TES-556, TES-852: the page is restricted or locked (its own list or the one it inherits). */
  access?: ListedDocument
  /** 0.54: the Notion-style sidebar: the page's emoji icon, inline rename and duplicate. */
  notion?: { icon: ReactNode; renaming?: string; canRename: boolean; onRenameStart: () => void; onRenameChange: (v: string) => void; onRename: (v: string | null) => void; onDuplicate: () => void }
  dragDisabled: boolean; canWrite: boolean; canPublish: boolean; orderable: boolean; canAddChild: boolean; canIndent: boolean; siblings: PageNode[]
  rowRef: (el: HTMLElement | null) => void; onToggle: () => void; onOpen: () => void; onKeyDown: (e: KeyboardEvent) => void
  onAddChild: () => void; onMoveTo: () => void; onDelete: () => void
  ops: Record<'up' | 'down' | 'indent' | 'outdent', (n: PageNode) => void>
}

function PageRow(props: RowProps) {
  const { n, depth, indent, selected, focused, hit, busy, collapsed, dragDisabled, canWrite, canPublish, orderable, siblings, locales, notion } = props
  const missing = locales && n.translations ? locales.filter((l) => !n.translations!.includes(l)) : []
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: n.id, disabled: dragDisabled })
  const style: CSSProperties = { transform: CSS.Translate.toString(transform), transition }
  const leaf = n.children === 0
  const renamePicked = useRef(false)
  const at = siblings.findIndex((x) => x.id === n.id)
  const childLabel = `${n.children} child page${n.children === 1 ? '' : 's'}`
  const grip = !dragDisabled ? (
    <button type="button" ref={setActivatorNodeRef} {...attributes} {...listeners} aria-label={`Drag ${n.title}`} tabIndex={-1}
      className={cn('flex shrink-0 cursor-grab touch-none items-center justify-center rounded hover:text-foreground active:cursor-grabbing',
        notion ? 'h-6 w-4 text-muted-foreground/70 pointer-coarse:hidden' : 'h-7 w-5 text-muted-foreground/40 opacity-0 group-hover/row:opacity-100 pointer-coarse:h-8 pointer-coarse:w-7 pointer-coarse:opacity-100')}>
      <GripVertical className="size-3.5" />
    </button>
  ) : notion ? null : <span className="w-5 shrink-0 pointer-coarse:w-7" />
  const toggle = leaf
    ? <span className={cn('shrink-0', notion ? 'w-4 pointer-coarse:w-8' : 'w-5 pointer-coarse:w-8')} />
    : (
      <button type="button" tabIndex={-1} onClick={props.onToggle} aria-label={collapsed ? `Expand ${n.title}` : `Collapse ${n.title}`}
        className={cn('flex shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground pointer-coarse:size-8', notion ? 'size-4' : 'size-5')}>
        {collapsed ? <ChevronRight className="size-3.5" /> : <ChevronDown className="size-3.5" />}
      </button>
    )
  const actions = canWrite && (
    // Notion-style: over the row's end while it is hovered or focused, so the title keeps the room; in place on touch.
    <div className={cn('flex shrink-0 items-center opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100 pointer-coarse:opacity-100 [&_[data-slot=button]]:pointer-coarse:size-8',
      notion && 'absolute inset-y-0.5 right-0.5 rounded-md bg-accent pl-1 shadow-[-10px_0_8px_-4px_var(--color-accent)] pointer-coarse:static pointer-coarse:bg-transparent pointer-coarse:shadow-none')}>
      {props.canAddChild && <Tooltip><TooltipTrigger asChild><Button variant="ghost" size="icon-xs" aria-label={`Add a page inside ${n.title}`} onClick={props.onAddChild}><Plus /></Button></TooltipTrigger><TooltipContent>Add child page</TooltipContent></Tooltip>}
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-xs" aria-label={`Actions for ${n.title}`}><MoreHorizontal /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56" onCloseAutoFocus={(e) => { if (renamePicked.current) { e.preventDefault(); renamePicked.current = false } }}>
          <DropdownMenuItem onSelect={props.onOpen}><ExternalLink />Open</DropdownMenuItem>
          {props.canAddChild && <DropdownMenuItem onSelect={props.onAddChild}><CornerDownRight />Add child page</DropdownMenuItem>}
          {notion?.canRename && <DropdownMenuItem onSelect={() => { renamePicked.current = true; setTimeout(notion.onRenameStart, 0) }}><PencilLine />Rename<DropdownMenuShortcut>F2</DropdownMenuShortcut></DropdownMenuItem>}
          {notion && <DropdownMenuItem onSelect={notion.onDuplicate}><Copy />Duplicate</DropdownMenuItem>}
          <DropdownMenuItem onSelect={props.onMoveTo}><ArrowRightLeft />Move to…<DropdownMenuShortcut>M</DropdownMenuShortcut></DropdownMenuItem>
          <DropdownMenuSeparator />
          {orderable && <>
            <DropdownMenuItem disabled={at <= 0} onSelect={() => props.ops.up(n)}><ArrowUp />Move up<DropdownMenuShortcut>⌥↑</DropdownMenuShortcut></DropdownMenuItem>
            <DropdownMenuItem disabled={at < 0 || at >= siblings.length - 1} onSelect={() => props.ops.down(n)}><ArrowDown />Move down<DropdownMenuShortcut>⌥↓</DropdownMenuShortcut></DropdownMenuItem>
          </>}
          <DropdownMenuItem disabled={!props.canIndent} onSelect={() => props.ops.indent(n)}><IndentIncrease />Indent<DropdownMenuShortcut>⌥→</DropdownMenuShortcut></DropdownMenuItem>
          <DropdownMenuItem disabled={depth === 0} onSelect={() => props.ops.outdent(n)}><IndentDecrease />Outdent<DropdownMenuShortcut>⌥←</DropdownMenuShortcut></DropdownMenuItem>
          {canPublish && <><DropdownMenuSeparator /><DropdownMenuItem variant="destructive" onSelect={props.onDelete}><Trash2 />Delete…</DropdownMenuItem></>}
        </DropdownMenuContent>
      </DropdownMenu>
      {notion && grip}
    </div>
  )
  return (
    <div ref={setNodeRef} style={style} className={cn(isDragging && 'relative z-20')}>
      <div ref={props.rowRef} role="treeitem" aria-level={depth + 1} aria-selected={selected} aria-expanded={leaf ? undefined : !collapsed} aria-label={n.title}
        tabIndex={focused ? 0 : -1} onKeyDown={props.onKeyDown} data-testid="page-tree-row" data-page-id={n.id}
        onClick={(e) => { if (!(e.target as HTMLElement).closest('button,input,a,[role=menuitem]')) props.onOpen() }}
        className={cn('group/row relative flex cursor-pointer items-center gap-1 rounded-md pr-1 text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/60',
          notion ? 'h-8 pointer-coarse:h-10' : 'h-9',
          selected ? 'bg-accent' : notion ? 'hover:bg-accent/60' : 'hover:bg-accent/50', isDragging && 'bg-background shadow-lg ring-1 ring-foreground/10')}
        style={{ paddingLeft: (notion ? 4 : 2) + depth * indent }}>
        {!notion && grip}
        {toggle}
        {!notion && n.status && <Tooltip><TooltipTrigger asChild><span className={cn('mx-1 size-1.5 shrink-0 rounded-full', statusDot(n.status))} aria-label={n.status} /></TooltipTrigger><TooltipContent side="left">{n.status === 'changed' ? 'Published, with unpublished changes' : n.status === 'draft' ? 'Draft: not published yet' : 'Published'}</TooltipContent></Tooltip>}
        {props.media && <Thumb media={props.media.value} icon={props.media.icon} pid={props.media.pid} ds={props.media.ds} size={20} className="mr-0.5 rounded-sm" />}
        {notion?.icon}
        {notion?.renaming !== undefined ? (
          <Input autoFocus value={notion.renaming} aria-label={`Rename ${n.title || 'page'}`} className="h-7 min-w-0 flex-1" data-testid="page-tree-rename"
            onFocus={(e) => e.currentTarget.select()} onChange={(e) => notion.onRenameChange(e.target.value)}
            onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); notion.onRename(notion.renaming!) } if (e.key === 'Escape') { e.preventDefault(); notion.onRename(null) } }}
            onBlur={() => notion.onRename(notion.renaming!)} />
        ) : (
          <Link to={props.href} tabIndex={-1} title={notion ? n.title || 'Untitled' : undefined} data-testid="page-tree-title"
            className={cn('min-w-0 truncate', !notion && 'flex-1', selected && 'font-medium', hit && 'rounded-sm bg-amber-500/15 px-0.5')}>
            {n.title || <span className="text-muted-foreground italic">Untitled</span>}
          </Link>
        )}
        {notion && notion.renaming === undefined && <PageStatus status={n.status} className="mx-0.5" />}
        {props.access?.restricted && <span data-testid="tree-restricted"><RestrictedBadge inline /></span>}
        {props.access?.locked && <span data-testid="tree-locked"><LockBadge inline /></span>}
        {notion && n.children > 0 && collapsed && <span className="shrink-0 text-[10px] text-muted-foreground/70 tabular-nums" aria-label={childLabel} title={childLabel} data-testid="page-child-count">{n.children}</span>}
        {notion && <span className="flex-1" />}
        {(busy || props.loading) && <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />}
        {locales && locales.length > 1 && n.translations && (
          <Tooltip><TooltipTrigger asChild>
            <span className={cn('flex shrink-0 items-center gap-0.5 rounded px-1 text-[11px] tabular-nums', missing.length ? 'text-muted-foreground' : 'text-emerald-600 dark:text-emerald-400')} data-testid="page-translations">
              <Languages className="size-3" aria-hidden />{n.translations.length}/{locales.length}
              <span className="sr-only">{missing.length ? `, missing ${missing.join(', ')}` : ', translated into every language'}</span>
            </span>
          </TooltipTrigger><TooltipContent>{`In ${n.translations.join(', ').toUpperCase()}`}{missing.length ? ` · Missing ${missing.join(', ').toUpperCase()}` : ''}</TooltipContent></Tooltip>
        )}
        {n.children > 0 && !notion && <Tooltip><TooltipTrigger asChild><span className="shrink-0 rounded px-1 text-[11px] text-muted-foreground tabular-nums" data-testid="page-child-count">{n.children}</span></TooltipTrigger><TooltipContent>{childLabel}</TooltipContent></Tooltip>}
        {actions}
      </div>
    </div>
  )
}
