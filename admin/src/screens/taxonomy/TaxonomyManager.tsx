// Taxonomy tree manager (desk middle pane for taxonomy types): drag to reorder and nest (dnd-kit), inline add and
// rename, usage counts with the documents behind them, merge, delete, CSV/JSON import and export. Keyboard:
// ↑↓ focus · →← expand/collapse · Enter open · F2 rename · Alt+↑↓ reorder · Alt+→← indent/outdent · Del delete.
import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent, type DragMoveEvent, type DragStartEvent } from '@dnd-kit/core'
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { ArrowLeft, ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, Code2, CornerDownRight, Download, FileUp, GitMerge, GripVertical, IndentDecrease, IndentIncrease, Layers, Loader2, MoreHorizontal, Pencil, Plus, Search, Tags, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { storage } from '@/lib/hooks'
import { slugify } from '@/lib/slug'
import { typeIcon } from '@/lib/icons'
import type { TypeDef } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { PaneCollapseButton } from '@/components/structure/paneControls' // TES-415
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { EmptyState, ErrorState, statusDot } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { cn } from '@/lib/utils'
import { LAZY_ABOVE, downloadExport, indexTree, invalidateTerms, taxonomyApi, termLabel, termsKey, useTermTree, type TermNode, type TermTree } from '@/components/taxonomy/api'
import { MergeDialog } from './MergeDialog'
import { ImportDialog } from './ImportDialog'
import { INDENT, projectDrop } from '@/components/tree/dnd' // shared with the page tree view (0.37)
import { toastError } from '@/lib/toast'
import { SearchField } from '@/components/app/SearchField'
import { ListAccessSheet } from '@/components/access/ContentAccessPanel' // TES-484

/** `title` and `backHref`: the pane's own (the structure's title, the previous pane), like the Desk's other lists. */
export function TaxonomyManager({ typeDef, selected, title, backHref }: { typeDef: TypeDef; selected?: string; title?: string; backHref?: string }) {
  const p = useProject()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const tax = typeDef.name
  const tapi = useMemo(() => taxonomyApi(p.papi, p.ds, tax), [p.papi, p.ds, tax])
  // Large taxonomies (over LAZY_ABOVE terms) load one level at a time: `opened` are the terms whose children are loaded.
  const [opened, setOpened] = useState<Set<string>>(() => new Set())
  const [accessOpen, setAccessOpen] = useState(false) // TES-484: How to get these terms
  const [search, setSearch] = useState('')
  const [debounced, setDebounced] = useState('')
  useEffect(() => { const h = setTimeout(() => setDebounced(search), 200); return () => clearTimeout(h) }, [search])
  const treeQ = useTermTree(p.papi, p.pid, p.ds, tax, { opened, search: debounced })
  const partial = treeQ.partial
  const storedLocale = storage.get('locale.' + p.pid, p.defaultLocale)
  const locale = p.locales.some((l) => l.id === storedLocale) ? storedLocale : p.defaultLocale
  const hierarchical = !!typeDef.taxonomy?.hierarchical
  const maxDepth = hierarchical ? (typeDef.taxonomy?.maxDepth ?? 20) - 1 : 0
  const canWrite = p.can('content:write')
  const canPublish = p.can('content:publish')
  const titleLocalized = !!typeDef.fields.find((f) => f.name === 'title')?.localized
  const Icon = typeIcon(typeDef)

  const [optimistic, setOptimistic] = useState<TermNode[] | null>(null)
  useEffect(() => setOptimistic(null), [treeQ.data])
  const terms = (optimistic ?? treeQ.data?.terms ?? []).filter((t) => !t.mergedInto)
  const aliases = treeQ.data?.aliases ?? (treeQ.data?.terms ?? []).filter((t) => t.mergedInto).length
  const idx = useMemo(() => indexTree(terms, { partial, known: treeQ.byId }), [terms, partial, treeQ.byId])

  const [collapsedStored, setCollapsedState] = useState<Set<string>>(() => new Set(storage.get<string[]>(`tax.collapsed.${p.pid}.${tax}`, [])))
  // Partial trees: a term whose children are not loaded yet shows collapsed; expanding it loads the level.
  const collapsed = useMemo(() => (partial ? new Set([...collapsedStored, ...terms.filter((t) => t.children > 0 && !opened.has(t.id)).map((t) => t.id)]) : collapsedStored), [partial, collapsedStored, terms, opened])
  const setCollapsed = (s: Set<string>) => {
    if (partial) { const open = [...collapsed].filter((id) => !s.has(id) && !opened.has(id)); if (open.length) setOpened(new Set([...opened, ...open])) }
    setCollapsedState(s); storage.set(`tax.collapsed.${p.pid}.${tax}`, [...s])
  }
  const [editing, setEditing] = useState<{ id: string; value: string } | null>(null)
  const [adding, setAdding] = useState<{ parent: string | null; value: string } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [merge, setMerge] = useState<{ source: TermNode; reason?: string } | null>(null)
  const [importOpen, setImportOpen] = useState(false)
  const [focusId, setFocusId] = useState<string | null>(selected ?? null)
  const rowRefs = useRef(new Map<string, HTMLElement>())

  // ---------------------------------------------------------------- visible rows
  const q = search.trim().toLowerCase()
  const matchIds = useMemo(() => {
    if (!q) return null
    if (partial) { // the server searched: hits carry match, their ancestors come along
      const found = (treeQ.searchResult ?? []).filter((t) => !t.mergedInto)
      return { hits: new Set(found.filter((t) => t.match).map((t) => t.id)), keep: new Set(found.map((t) => t.id)), rows: found }
    }
    const hits = terms.filter((t) => `${termLabel(t, locale)} ${t.code ?? ''} ${t.slug ?? ''}`.toLowerCase().includes(q))
    const keep = new Set<string>()
    for (const t of hits) { keep.add(t.id); t.path.forEach((a) => keep.add(a)) }
    return { hits: new Set(hits.map((t) => t.id)), keep, rows: terms.filter((t) => keep.has(t.id)) }
  }, [q, terms, locale, partial, treeQ.searchResult])
  const visible = matchIds ? matchIds.rows : terms.filter((t) => !t.path.some((a) => collapsed.has(a)))

  // ---------------------------------------------------------------- mutations
  const refresh = async () => { invalidateTerms(qc, p.pid, p.ds, tax); await treeQ.refetch() }
  // A term that just got its first child must load that level (partial trees).
  const openLevel = (id: string) => { if (partial && !opened.has(id)) setOpened(new Set([...opened, id])) }
  const fail = (e: unknown) => { toastError(e); setOptimistic(null) }
  const open = (id: string) => navigate(p.to('content', tax, id))

  const move = async (body: { id: string; parent?: string | null; before?: string; after?: string }, preview?: TermNode[]) => {
    if (preview) setOptimistic(preview)
    setBusy(body.id)
    try { await tapi.move(body); await refresh() } catch (e) { fail(e) } finally { setBusy(null) }
  }
  const create = async (parent: string | null, title: string) => {
    const t = title.trim()
    if (!t) return
    let id = `${tax}-${slugify(t, 60) || 'term'}`
    for (let n = 2; idx.byId.has(id) || (treeQ.data?.terms ?? []).some((x) => x.id === id); n++) id = `${tax}-${slugify(t, 60)}-${n}`
    const attributes: Record<string, unknown> = { title: titleLocalized ? { [locale]: t } : t, ...(parent ? { parent } : {}) }
    setBusy('__add__')
    try {
      await p.papi.actions(p.ds, [{ actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: tax, ...attributes } }, ...(canPublish ? [{ actionType: 'sanity.action.document.publish', publishedId: id }] : [])])
      if (parent && collapsed.has(parent)) { const n = new Set(collapsed); n.delete(parent); setCollapsed(n) }
      if (parent) openLevel(parent)
      await refresh()
      setAdding({ parent, value: '' }) // keep the row open for rapid entry
    } catch (e) { fail(e) } finally { setBusy(null) }
  }
  const rename = async (t: TermNode, title: string) => {
    setEditing(null)
    const v = title.trim()
    if (!v || v === termLabel(t, locale)) return
    const path = titleLocalized ? `title.${locale}` : 'title'
    setBusy(t.id)
    try {
      if (canPublish) {
        const ids = [...(t.status !== 'draft' ? [t.id] : []), ...(t.status !== 'published' ? [`drafts.${t.id}`] : [])]
        await p.papi.mutate(p.ds, ids.map((id) => ({ patch: { id, set: { [path]: v } } })))
      } else await p.papi.actions(p.ds, [{ actionType: 'sanity.action.document.edit', publishedId: t.id, patch: { set: { [path]: v } } }])
      await refresh()
    } catch (e) { fail(e) } finally { setBusy(null) }
  }
  const remove = async (t: TermNode) => {
    if (t.usage > 0 || t.children > 0) {
      const parts = [t.usage > 0 && `${t.usage} document${t.usage === 1 ? ' uses' : 's use'} it`, t.children > 0 && `it has ${t.children} child term${t.children === 1 ? '' : 's'}`].filter(Boolean)
      setMerge({ source: t, reason: `“${termLabel(t, locale)}” can't simply be deleted: ${parts.join(' and ')}. Merge it into another term to keep everything tagged.` })
      return
    }
    if (!(await confirmDialog({ title: `Delete “${termLabel(t, locale)}”?`, description: 'No documents use this term. Both the draft and the published version are deleted.', confirmLabel: 'Delete term', destructive: true }))) return
    setBusy(t.id)
    try {
      await p.papi.actions(p.ds, [{ actionType: 'sanity.action.document.delete', publishedId: t.id }])
      toast.success('Term deleted')
      if (selected === t.id) navigate(p.to('content', tax))
      await refresh()
    } catch (e) { fail(e) } finally { setBusy(null) }
  }

  // Structural keyboard/menu operations, expressed as moves.
  const siblingsOf = (t: TermNode) => idx.children.get(t.depth === 0 ? null : t.parent) ?? []
  const ops = {
    up: (t: TermNode) => { const s = siblingsOf(t); const i = s.findIndex((x) => x.id === t.id); if (i > 0) move({ id: t.id, parent: t.parent, before: s[i - 1].id }) },
    down: (t: TermNode) => { const s = siblingsOf(t); const i = s.findIndex((x) => x.id === t.id); if (i >= 0 && i < s.length - 1) move({ id: t.id, parent: t.parent, after: s[i + 1].id }) },
    indent: (t: TermNode) => {
      if (!hierarchical || t.depth >= maxDepth) return
      const s = siblingsOf(t); const i = s.findIndex((x) => x.id === t.id)
      if (i > 0) { const np = s[i - 1]; if (collapsed.has(np.id)) { const n = new Set(collapsed); n.delete(np.id); setCollapsed(n) } openLevel(np.id); move({ id: t.id, parent: np.id }) }
    },
    outdent: (t: TermNode) => { if (!t.parent) return; const par = idx.byId.get(t.parent); move({ id: t.id, parent: par?.parent ?? null, after: t.parent }) },
  }

  // ---------------------------------------------------------------- drag and drop
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }))
  const [drag, setDrag] = useState<{ id: string; over: string; offset: number } | null>(null)
  // While dragging, the dragged term's subtree travels with it (hidden from the list).
  const dragItems = drag ? visible.filter((t) => !t.path.includes(drag.id)) : visible
  const projection = drag ? projectDrop(dragItems, drag.id, drag.over, drag.offset, maxDepth) : null
  const onDragStart = (e: DragStartEvent) => setDrag({ id: String(e.active.id), over: String(e.active.id), offset: 0 })
  const onDragMove = (e: DragMoveEvent) => setDrag((d) => d && { ...d, offset: e.delta.x, over: e.over ? String(e.over.id) : d.over })
  const onDragEnd = (e: DragEndEvent) => {
    const d = drag
    setDrag(null)
    if (!d || !e.over) return
    const pr = projectDrop(dragItems, d.id, String(e.over.id), e.delta.x, maxDepth)
    const t = idx.byId.get(d.id)!
    const moved = arrayMove(dragItems, dragItems.findIndex((x) => x.id === d.id), pr.index)
    const at = moved.findIndex((x) => x.id === d.id)
    const sib = (dir: 1 | -1) => { for (let i = at + dir; i >= 0 && i < moved.length; i += dir) { const x = moved[i]; if (x.depth < pr.depth) return undefined; if (x.depth === pr.depth && x.id !== d.id) return x } }
    const next = sib(1), prev = sib(-1)
    if (pr.parent === (t.depth === 0 ? null : t.parent) && at === dragItems.findIndex((x) => x.id === d.id)) return
    // Optimistic: show the row at its new depth until the server's tree arrives.
    const sub = terms.filter((x) => x.path.includes(d.id))
    const delta = pr.depth - t.depth
    const preview = moved.flatMap((x) => (x.id === d.id ? [{ ...x, depth: pr.depth, parent: pr.parent }, ...sub.map((s) => ({ ...s, depth: s.depth + delta }))] : [x]))
    if (pr.parent) openLevel(pr.parent)
    move({ id: d.id, parent: pr.parent, ...(next ? { before: next.id } : prev ? { after: prev.id } : {}) }, [...preview, ...terms.filter((x) => !preview.some((y) => y.id === x.id))])
  }

  // ---------------------------------------------------------------- keyboard
  const focusRow = (id: string | undefined) => { if (!id) return; setFocusId(id); requestAnimationFrame(() => rowRefs.current.get(id)?.focus()) }
  const onRowKey = (e: KeyboardEvent, t: TermNode) => {
    if (editing) return
    const i = visible.findIndex((x) => x.id === t.id)
    const kids = !idx.isLeaf(t.id)
    const isCollapsed = collapsed.has(t.id)
    if (e.altKey && canWrite && !q) {
      const op = { ArrowUp: ops.up, ArrowDown: ops.down, ArrowRight: ops.indent, ArrowLeft: ops.outdent }[e.key as 'ArrowUp']
      if (op) { e.preventDefault(); op(t); return }
    }
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); focusRow(visible[i + 1]?.id); break
      case 'ArrowUp': e.preventDefault(); focusRow(visible[i - 1]?.id); break
      case 'ArrowRight': e.preventDefault(); if (kids && isCollapsed) { const n = new Set(collapsed); n.delete(t.id); setCollapsed(n) } else if (kids) focusRow(visible[i + 1]?.id); break
      case 'ArrowLeft': e.preventDefault(); if (kids && !isCollapsed && !q) setCollapsed(new Set([...collapsed, t.id])); else focusRow(t.parent ?? undefined); break
      case 'Enter': e.preventDefault(); open(t.id); break
      case 'F2': if (canWrite) { e.preventDefault(); setEditing({ id: t.id, value: termLabel(t, locale) }) } break
      case 'Delete': case 'Backspace': if (canPublish) { e.preventDefault(); remove(t) } break
      case 'Home': e.preventDefault(); focusRow(visible[0]?.id); break
      case 'End': e.preventDefault(); focusRow(visible[visible.length - 1]?.id); break
    }
  }

  // ---------------------------------------------------------------- render
  const addRowIndex = (() => {
    if (!adding) return -1
    if (!adding.parent) return visible.length
    const start = visible.findIndex((x) => x.id === adding.parent)
    let end = start
    while (end + 1 < visible.length && visible[end + 1].path.includes(adding.parent)) end++
    return end + 1
  })()
  const addDepth = adding?.parent ? (idx.byId.get(adding.parent)?.depth ?? 0) + 1 : 0
  const addRow = adding && (
    <div key="__add__" className="flex h-9 items-center gap-1.5 pr-2" style={{ paddingLeft: 30 + addDepth * INDENT }}>
      {adding.parent ? <CornerDownRight className="size-3.5 shrink-0 text-muted-foreground" /> : <Plus className="size-3.5 shrink-0 text-muted-foreground" />}
      <Input autoFocus value={adding.value} disabled={busy === '__add__'} placeholder={adding.parent ? `New term in ${termLabel(idx.byId.get(adding.parent), locale)}…` : 'New term title…'}
        aria-label="New term title" className="h-7"
        onChange={(e) => setAdding({ ...adding, value: e.target.value })}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); create(adding.parent, adding.value) } if (e.key === 'Escape') setAdding(null) }}
        onBlur={() => { if (!adding.value.trim()) setAdding(null) }} />
      {busy === '__add__' ? <Loader2 className="size-4 animate-spin text-muted-foreground" /> : <Button variant="ghost" size="icon-xs" className="pointer-coarse:size-8" aria-label="Cancel" onClick={() => setAdding(null)}><X /></Button>}
    </div>
  )

  const total = treeQ.data?.count ?? 0
  const rows: ReactNode[] = []
  const tabbable = [focusId, selected].find((x) => x && visible.some((v) => v.id === x)) ?? visible[0]?.id
  dragItems.forEach((t, i) => {
    if (i === addRowIndex) rows.push(addRow)
    rows.push(
      <TermRow key={t.id} t={t} locale={locale} depth={drag?.id === t.id && projection ? projection.depth : t.depth}
        selected={selected === t.id} focused={tabbable === t.id} hit={!!matchIds?.hits.has(t.id)} busy={busy === t.id || treeQ.loadingLevels.has(t.id)}
        collapsed={collapsed.has(t.id) && !q} leaf={idx.isLeaf(t.id)} dragDisabled={!canWrite || !!q}
        hierarchical={hierarchical} canWrite={canWrite} canPublish={canPublish} canIndent={hierarchical && t.depth < maxDepth} tapi={tapi} pid={p.pid}
        editing={editing?.id === t.id ? editing.value : null} onEditChange={(v) => setEditing({ id: t.id, value: v })} onEditDone={(v) => (v === null ? setEditing(null) : rename(t, v))}
        rowRef={(el) => { if (el) rowRefs.current.set(t.id, el); else rowRefs.current.delete(t.id) }}
        onToggle={() => { const n = new Set(collapsed); if (n.has(t.id)) n.delete(t.id); else n.add(t.id); setCollapsed(n) }}
        onOpen={() => { setFocusId(t.id); open(t.id) }} onKeyDown={(e) => onRowKey(e, t)}
        onRename={() => setEditing({ id: t.id, value: termLabel(t, locale) })} onAddChild={() => setAdding({ parent: t.id, value: '' })}
        onMerge={() => setMerge({ source: t })} onDelete={() => remove(t)} ops={ops} />,
    )
  })
  if (addRowIndex === dragItems.length) rows.push(addRow)

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b px-3">
        <Button variant="ghost" size="icon-sm" asChild className="lg:hidden" aria-label="Back"><Link to={backHref ?? p.to('content')}><ArrowLeft /></Link></Button>
        <Icon className="size-4 text-muted-foreground" />
        <h2 className="flex-1 truncate text-sm font-semibold">{title ?? typeDef.title ?? tax}{treeQ.data && <span className="ml-2 font-normal text-muted-foreground tabular-nums">{total - aliases}</span>}</h2>
        {canWrite && <Button size="sm" onClick={() => setAdding({ parent: null, value: '' })}><Plus />New</Button>}
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label="More taxonomy actions"><MoreHorizontal /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            <DropdownMenuLabel className="text-xs text-muted-foreground">{hierarchical ? `Hierarchical${typeDef.taxonomy?.maxDepth ? ` · max ${typeDef.taxonomy.maxDepth} levels` : ''}` : 'Flat code list'}</DropdownMenuLabel>
            {canWrite && <DropdownMenuItem onSelect={() => setImportOpen(true)}><FileUp />Import CSV / JSON…</DropdownMenuItem>}
            <DropdownMenuItem onSelect={() => downloadExport(tapi.exportUrl('csv'), `${tax}.csv`).catch(fail)}><Download />Export CSV</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => downloadExport(tapi.exportUrl('json'), `${tax}.json`).catch(fail)}><Download />Export JSON</DropdownMenuItem>
            {hierarchical && <><DropdownMenuSeparator />
              {!partial && <DropdownMenuItem onSelect={() => setCollapsed(new Set())}><ChevronsUpDown />Expand all</DropdownMenuItem>}
              <DropdownMenuItem onSelect={() => setCollapsed(new Set(terms.filter((t) => !idx.isLeaf(t.id)).map((t) => t.id)))}><ChevronsDownUp />Collapse all</DropdownMenuItem></>}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => setAccessOpen(true)} data-testid="taxonomy-access"><Code2 />How to get these terms…</DropdownMenuItem>
            {p.can('schema:write') && <><DropdownMenuSeparator /><DropdownMenuItem onSelect={() => navigate(p.to('schema', tax))}><Layers />Edit taxonomy schema</DropdownMenuItem></>}
          </DropdownMenuContent>
        </DropdownMenu>
        <PaneCollapseButton />
      </div>
      <ListAccessSheet open={accessOpen} onOpenChange={setAccessOpen} typeDef={typeDef} target={{ kind: 'taxonomy', hierarchical }} />
      <div className="flex shrink-0 items-center gap-2 border-b p-2">
        <SearchField className="flex-1" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Filter terms…" aria-label="Filter terms" inputClassName="h-8"
            onKeyDown={(e) => { if (e.key === 'Escape') setSearch(''); if (e.key === 'ArrowDown') { e.preventDefault(); focusRow(visible[0]?.id) } }} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {treeQ.error ? <ErrorState className="m-3" error={treeQ.error} onRetry={() => treeQ.refetch()} />
          : treeQ.isLoading ? <div className="space-y-1 p-2">{Array.from({ length: 8 }, (_, i) => <div key={i} className="flex h-8 items-center gap-2 px-2" style={{ paddingLeft: 8 + (i % 3) * INDENT }}><Skeleton className="size-4" /><Skeleton className="h-3.5" style={{ width: `${40 + ((i * 17) % 40)}%` }} /></div>)}</div>
          : terms.length === 0 && !adding ? (
            <EmptyState icon={Tags} title={`No ${(typeDef.title ?? tax).toLowerCase()} terms yet`}
              action={canWrite && <div className="flex gap-2"><Button size="sm" onClick={() => setAdding({ parent: null, value: '' })}><Plus />Add the first term</Button><Button size="sm" variant="outline" onClick={() => setImportOpen(true)}><FileUp />Import CSV</Button></div>}>
              {typeDef.description ?? (hierarchical ? 'Terms can be nested: drag a term onto another or press Alt+→ to indent it.' : 'A flat list of values, such as countries or statuses. Give terms a code for stable references.')}
            </EmptyState>
          ) : q && visible.length === 0 ? (treeQ.searching ? <div className="flex items-center gap-2 p-4 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />Searching…</div> : <EmptyState icon={Search} title="No matches">Nothing matches “{search}”.</EmptyState>) : (
            <DndContext sensors={sensors} collisionDetection={closestCenter} onDragStart={onDragStart} onDragMove={onDragMove} onDragEnd={onDragEnd} onDragCancel={() => setDrag(null)}>
              <SortableContext items={dragItems.map((t) => t.id)} strategy={verticalListSortingStrategy}>
                <div role="tree" aria-label={`${typeDef.title ?? tax} terms`} className="p-1.5">{rows}</div>
              </SortableContext>
            </DndContext>
          )}
      </div>
      {canWrite && terms.length > 0 && (
        <div className="hidden shrink-0 flex-wrap items-center gap-x-3 gap-y-0.5 border-t px-3 py-1.5 text-[11px] text-muted-foreground lg:flex [&>span]:whitespace-nowrap">
          <span>Drag to {hierarchical ? 'reorder or nest' : 'reorder'}</span><span>F2 rename</span>{hierarchical && <span>Alt+←→ indent</span>}<span>Alt+↑↓ move</span>
          {partial && <span title={`Over ${LAZY_ABOVE} terms: each level loads when you open it, and the filter searches on the server`} data-testid="taxonomy-lazy-note">Levels load on demand</span>}
          {aliases > 0 && <span className="ml-auto">{aliases} redirect alias{aliases === 1 ? '' : 'es'} hidden</span>}
        </div>
      )}
      <MergeDialog source={merge?.source ?? null} reason={merge?.reason} onOpenChange={(o) => !o && setMerge(null)} idx={idx} terms={terms} tapi={tapi} locale={locale} remoteSearch={partial}
        onMerged={async (target, mode) => {
          toast.success(mode === 'redirect' ? 'Merged · old term kept as a redirect' : 'Merged and removed the old term')
          if (selected === merge?.source.id) navigate(p.to('content', tax, target))
          await refresh()
        }} />
      <ImportDialog open={importOpen} onOpenChange={setImportOpen} tapi={tapi} tree={treeQ.data as TermTree | undefined} locales={p.locales.map((l) => l.id)} canPublish={canPublish}
        onImported={async (r) => { toast.success(`Imported: ${r.created} new, ${r.updated} updated`, { description: r.unchanged ? `${r.unchanged} unchanged` : undefined }); qc.removeQueries({ queryKey: termsKey(p.pid, p.ds, tax) }); await refresh() }} />
    </div>
  )
}

// ---------------------------------------------------------------- row
interface RowProps {
  t: TermNode; locale: string; depth: number; selected: boolean; focused: boolean; hit: boolean; busy: boolean; collapsed: boolean; leaf: boolean
  dragDisabled: boolean; hierarchical: boolean; canWrite: boolean; canPublish: boolean; canIndent: boolean; tapi: ReturnType<typeof taxonomyApi>; pid: string
  editing: string | null; onEditChange: (v: string) => void; onEditDone: (v: string | null) => void
  rowRef: (el: HTMLElement | null) => void; onToggle: () => void; onOpen: () => void; onKeyDown: (e: KeyboardEvent) => void
  onRename: () => void; onAddChild: () => void; onMerge: () => void; onDelete: () => void
  ops: Record<'up' | 'down' | 'indent' | 'outdent', (t: TermNode) => void>
}

function TermRow(props: RowProps) {
  const { t, locale, depth, selected, focused, hit, busy, collapsed, leaf, dragDisabled, hierarchical, canWrite, canPublish, canIndent, editing } = props
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: t.id, disabled: dragDisabled })
  const style: CSSProperties = { transform: CSS.Translate.toString(transform), transition }
  const title = termLabel(t, locale)
  return (
    <div ref={setNodeRef} style={style} className={cn(isDragging && 'relative z-20')}>
      <div ref={props.rowRef} role="treeitem" aria-level={depth + 1} aria-selected={selected} aria-expanded={leaf ? undefined : !collapsed}
        tabIndex={focused ? 0 : -1} onKeyDown={props.onKeyDown}
        onClick={(e) => { if (!(e.target as HTMLElement).closest('button,input,[role=menuitem]')) props.onOpen() }}
        className={cn('group/row flex h-9 cursor-pointer items-center gap-1 rounded-md pr-1 text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/60',
          selected ? 'bg-accent' : 'hover:bg-accent/50', isDragging && 'bg-background shadow-lg ring-1 ring-foreground/10')}
        style={{ paddingLeft: 2 + depth * INDENT }}>
        {!dragDisabled ? (
          <button type="button" ref={setActivatorNodeRef} {...attributes} {...listeners} aria-label={`Drag ${title}`} tabIndex={-1}
            className="flex h-7 w-5 shrink-0 cursor-grab touch-none items-center justify-center rounded text-muted-foreground/40 opacity-0 group-hover/row:opacity-100 hover:text-foreground active:cursor-grabbing pointer-coarse:h-8 pointer-coarse:w-7 pointer-coarse:opacity-100">
            <GripVertical className="size-3.5" />
          </button>
        ) : <span className="w-5 shrink-0 pointer-coarse:w-7" />}
        {hierarchical && (leaf ? <span className="w-5 shrink-0 pointer-coarse:w-8" /> : (
          <button type="button" tabIndex={-1} onClick={props.onToggle} aria-label={collapsed ? `Expand ${title}` : `Collapse ${title}`}
            className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground pointer-coarse:size-8">
            {collapsed ? <ChevronRight className="size-3.5" /> : <ChevronDown className="size-3.5" />}
          </button>
        ))}
        <Tooltip><TooltipTrigger asChild><span className={cn('mx-1 size-1.5 shrink-0 rounded-full', statusDot(t.status))} aria-label={t.status} /></TooltipTrigger><TooltipContent side="left">{t.status === 'changed' ? 'Published, with unpublished changes' : t.status === 'draft' ? 'Draft: not published yet' : 'Published'}</TooltipContent></Tooltip>
        {editing !== null ? (
          <Input autoFocus value={editing} aria-label="Term title" className="h-7 flex-1" onChange={(e) => props.onEditChange(e.target.value)} onFocus={(e) => e.target.select()}
            onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') props.onEditDone(editing); if (e.key === 'Escape') props.onEditDone(null) }} onBlur={() => props.onEditDone(editing)} />
        ) : (
          <span className={cn('min-w-0 flex-1 truncate', selected && 'font-medium', hit && 'rounded-sm bg-amber-500/15 px-0.5')} onDoubleClick={canWrite ? props.onRename : undefined}>
            {title || <span className="text-muted-foreground italic">Untitled</span>}
          </span>
        )}
        {busy && <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />}
        {t.code && editing === null && <span className="shrink-0 rounded border bg-muted/40 px-1 font-mono text-[10px] leading-4 text-muted-foreground">{t.code}</span>}
        {editing === null && <UsageBadge t={t} tapi={props.tapi} pid={props.pid} />}
        {canWrite && editing === null && (
          <div className="flex shrink-0 items-center opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100 pointer-coarse:opacity-100 [&_[data-slot=button]]:pointer-coarse:size-8">
            {hierarchical && canIndent && <Tooltip><TooltipTrigger asChild><Button variant="ghost" size="icon-xs" aria-label={`Add a term inside ${title}`} onClick={props.onAddChild}><Plus /></Button></TooltipTrigger><TooltipContent>Add child term</TooltipContent></Tooltip>}
            {hierarchical && !canIndent && <span className="size-6 pointer-coarse:size-8" aria-hidden />}{/* keeps the usage counts in one column at the deepest level */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-xs" aria-label={`Actions for ${title}`}><MoreHorizontal /></Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52">
                <DropdownMenuItem onSelect={props.onRename}><Pencil />Rename<DropdownMenuShortcut>F2</DropdownMenuShortcut></DropdownMenuItem>
                {hierarchical && canIndent && <DropdownMenuItem onSelect={props.onAddChild}><CornerDownRight />Add child term</DropdownMenuItem>}
                {hierarchical && <>
                  <DropdownMenuItem disabled={!canIndent} onSelect={() => props.ops.indent(t)}><IndentIncrease />Indent<DropdownMenuShortcut>⌥→</DropdownMenuShortcut></DropdownMenuItem>
                  <DropdownMenuItem disabled={!t.parent} onSelect={() => props.ops.outdent(t)}><IndentDecrease />Outdent<DropdownMenuShortcut>⌥←</DropdownMenuShortcut></DropdownMenuItem>
                </>}
                {canPublish && <><DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={props.onMerge}><GitMerge />Merge into…</DropdownMenuItem>
                  <DropdownMenuItem variant="destructive" onSelect={props.onDelete}><Trash2 />Delete…</DropdownMenuItem></>}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}
      </div>
    </div>
  )
}

function UsageBadge({ t, tapi, pid }: { t: TermNode; tapi: ReturnType<typeof taxonomyApi>; pid: string }) {
  const p = useProject()
  const [open, setOpen] = useState(false)
  const q = useQuery({ queryKey: ['term-usage', pid, t.id, t.usage], enabled: open && t.usage > 0, queryFn: () => tapi.usage(t.id) })
  if (!t.usage) return <span className="w-7 shrink-0 px-1 text-right text-[11px] text-muted-foreground/40 tabular-nums pointer-coarse:w-8" aria-label="Not used">0</span>
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip><TooltipTrigger asChild>
        <PopoverTrigger asChild>
          <button type="button" aria-label={`Used by ${t.usage} documents`} className="min-w-7 shrink-0 rounded px-1 text-right text-[11px] text-muted-foreground tabular-nums pointer-coarse:h-7 pointer-coarse:min-w-8 hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none">{t.usage}</button>
        </PopoverTrigger>
      </TooltipTrigger><TooltipContent>Used by {t.usage} document{t.usage === 1 ? '' : 's'}</TooltipContent></Tooltip>
      <PopoverContent align="end" className="w-72 p-1">
        <div className="px-2 py-1.5 text-xs font-medium text-muted-foreground">Used by {t.usage} document{t.usage === 1 ? '' : 's'}</div>
        {q.isLoading ? <div className="space-y-1 p-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-4 w-full" />)}</div> : (
          <ul className="max-h-64 overflow-y-auto">
            {(q.data?.documents ?? []).map((d) => {
              const DocIcon = typeIcon(p.schema.types.find((x) => x.name === d.type))
              return (
                <li key={d.id}>
                  <Link to={p.to('content', d.type, d.id)} onClick={() => setOpen(false)} className="flex items-center gap-2 rounded-sm px-2 py-1.5 text-sm hover:bg-accent">
                    <DocIcon className="size-3.5 shrink-0 text-muted-foreground" /><span className="min-w-0 flex-1 truncate">{d.title}</span>
                    <span className={cn('size-1.5 shrink-0 rounded-full', statusDot(d.status))} />
                  </Link>
                </li>
              )
            })}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  )
}
