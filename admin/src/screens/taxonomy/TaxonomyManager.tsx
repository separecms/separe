// Taxonomy tree manager (desk middle pane for taxonomy types): drag to reorder and nest (dnd-kit), inline add and
// rename, usage counts with the documents behind them, merge, delete, CSV/JSON import and export. The rows are the
// shared SortableTree (TES-727). Keyboard: ↑↓ focus · →← expand/collapse · Enter open · F2 rename · Alt+↑↓ reorder ·
// Alt+→← indent/outdent · Del delete.
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Link, useNavigate } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronsDownUp, ChevronsUpDown, Code2, CornerDownRight, Download, FileUp, GitMerge, IndentDecrease, IndentIncrease, Layers, Loader2, MoreHorizontal, Pencil, Plus, Tags, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import { ApiError } from '@/lib/api'
import { useProject } from '@/lib/project'
import { storage } from '@/lib/hooks'
import { slugify } from '@/lib/slug'
import { typeIcon } from '@/lib/icons'
import type { TypeDef } from '@/lib/types'
import { deletedVersions } from '@/lib/content-screens'
import { Button } from '@/components/ui/button'
import { StatusDot } from '@/components/app/common'
import { BackButton } from '@/components/app/BackButton'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { PaneCollapseButton } from '@/components/structure/paneControls' // TES-415
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { EmptyState, NoMatches, ErrorState } from '@/components/app/common'
import { takeDown } from '@/components/reviews/Takedown'
import { confirmDialog } from '@/components/app/confirm'
import { cn } from '@/lib/utils'
import { HoverActions } from '@/components/app/HoverActions'
import { LAZY_ABOVE, downloadExport, indexTree, invalidateTerms, taxonomyApi, termLabel, termsKey, useTermTree, type TermNode, type TermTree } from '@/components/taxonomy/api'
import { MergeDialog } from './MergeDialog'
import { ImportDialog } from './ImportDialog'
import { INDENT } from '@/components/tree/dnd'
import { SortableTree, type SortableTreeHandle, type SortableTreeMove, type SortableTreeRowState } from '@/components/tree/SortableTree' // TES-727: shared with the page tree and the Menus plugin
import { applyFlatMove, childrenMap, moveBody } from '@/components/tree/flat'
import { toastError } from '@/lib/toast'
import { SearchField } from '@/components/app/SearchField'
import { ListAccessSheet } from '@/components/access/ContentAccessPanel' // TES-484

const termId = (t: TermNode) => t.id
const NO_IDS: ReadonlySet<string> = new Set()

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
      const add = { actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: tax, ...attributes } }
      await p.papi.actions(p.ds, [add, ...(canPublish ? [{ actionType: 'sanity.action.document.publish', publishedId: id }] : [])]).catch(async (e) => {
        if (!(e instanceof ApiError) || e.code !== 'review_required') throw e
        await p.papi.actions(p.ds, [add]) // TES-584: a rule wants a review before it is published
        toast.success('Created as a draft', { description: 'It is published after a review: open the term and request it.' })
      })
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
    if (!(await confirmDialog({ title: `Delete “${termLabel(t, locale)}”?`, description: `No documents use this term. ${deletedVersions(t.status)}`, confirmLabel: 'Delete term', destructive: true }))) return
    setBusy(t.id)
    try {
      if (!(await takeDown(p, { title: termLabel(t, locale), run: (reviewException) => p.papi.actions(p.ds, [{ actionType: 'sanity.action.document.delete', publishedId: t.id }], reviewException ? { reviewException } : {}) }))) return
      toast.success('Term deleted')
      if (selected === t.id) navigate(p.to('content', tax))
      await refresh()
    } catch (e) { fail(e) } finally { setBusy(null) }
  }

  // ---------------------------------------------------------------- the tree (components/tree/SortableTree.tsx)
  const treeRef = useRef<SortableTreeHandle>(null)
  // The rows on screen: every term, or the matches of the filter with their ancestors.
  const shown = useMemo(() => childrenMap(matchIds ? matchIds.rows : terms), [matchIds, terms])
  const kidsOf = useCallback((t: TermNode) => shown.get(t.id), [shown])
  const hasKids = useCallback((t: TermNode) => !idx.isLeaf(t.id), [idx])
  // A move shows at once; the server's tree replaces it (or a refusal puts the old one back).
  const onMove = (m: SortableTreeMove) => {
    if (m.parent) openLevel(m.parent)
    move(moveBody(terms, m), applyFlatMove(terms, m))
  }
  const onRowKey = (t: TermNode, e: KeyboardEvent) => {
    switch (e.key) {
      case 'Enter': e.preventDefault(); open(t.id); break
      case 'F2': if (canWrite) { e.preventDefault(); setEditing({ id: t.id, value: termLabel(t, locale) }) } break
      case 'Delete': case 'Backspace': if (canPublish) { e.preventDefault(); remove(t) } break
    }
  }

  // ---------------------------------------------------------------- render
  const addRow = (parent: string | null) => adding && adding.parent === parent && (
    <div className="flex h-9 items-center gap-1.5 pr-2" style={{ paddingLeft: 30 + (parent ? (idx.byId.get(parent)?.depth ?? 0) + 1 : 0) * INDENT }}>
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

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b px-3">
        <BackButton to={backHref ?? p.to('content')} className="lg:hidden" />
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
            onKeyDown={(e) => { if (e.key === 'Escape') setSearch(''); if (e.key === 'ArrowDown') { e.preventDefault(); treeRef.current?.focus() } }} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {treeQ.error ? <ErrorState className="m-3" error={treeQ.error} onRetry={() => treeQ.refetch()} />
          : treeQ.isLoading ? <div className="space-y-1 p-2">{Array.from({ length: 8 }, (_, i) => <div key={i} className="flex h-8 items-center gap-2 px-2" style={{ paddingLeft: 8 + (i % 3) * INDENT }}><Skeleton className="size-4" /><Skeleton className="h-3.5" style={{ width: `${40 + ((i * 17) % 40)}%` }} /></div>)}</div>
          : terms.length === 0 && !adding ? (
            <EmptyState icon={Tags} title={`No ${(typeDef.title ?? tax).toLowerCase()} terms yet`}
              action={canWrite && <div className="flex gap-2"><Button size="sm" onClick={() => setAdding({ parent: null, value: '' })}><Plus />Add the first term</Button><Button size="sm" variant="outline" onClick={() => setImportOpen(true)}><FileUp />Import CSV</Button></div>}>
              {typeDef.description ?? (hierarchical ? 'Terms can be nested: drag a term onto another or press Alt+→ to indent it.' : 'A flat list of values, such as countries or statuses. Give terms a code for stable references.')}
            </EmptyState>
          ) : q && !matchIds?.rows.length ? (treeQ.searching ? <div className="flex items-center gap-2 p-4 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />Searching…</div> : <NoMatches query={search} onClear={() => setSearch('')} />) : (
            <SortableTree ref={treeRef} variant="list" className="p-1.5" label={`${typeDef.title ?? tax} terms`}
              items={shown.get(null) ?? []} getId={termId} getChildren={kidsOf} hasChildren={hasKids} getLabel={(t) => termLabel(t, locale) || 'Untitled'}
              maxDepth={hierarchical ? maxDepth + 1 : 1} readOnly={!canWrite || !!q} selectedId={selected ?? null}
              collapsed={q ? NO_IDS : collapsed} onCollapsedChange={q ? undefined : setCollapsed} onMove={onMove}
              onRowClick={(t) => open(t.id)} onRowKeyDown={onRowKey} renderAfter={(t) => addRow(t ? t.id : null)}
              renderRow={(t, st) => (
                <TermRow t={t} locale={locale} st={st} hit={!!matchIds?.hits.has(t.id)} busy={busy === t.id || treeQ.loadingLevels.has(t.id)}
                  hierarchical={hierarchical} canWrite={canWrite} canPublish={canPublish} canIndent={hierarchical && st.depth < maxDepth} tapi={tapi} pid={p.pid}
                  editing={editing?.id === t.id ? editing.value : null} onEditChange={(v) => setEditing({ id: t.id, value: v })} onEditDone={(v) => (v === null ? setEditing(null) : rename(t, v))}
                  onRename={() => setEditing({ id: t.id, value: termLabel(t, locale) })} onAddChild={() => setAdding({ parent: t.id, value: '' })}
                  onMerge={() => setMerge({ source: t })} onDelete={() => remove(t)} />
              )} />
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
  t: TermNode; locale: string; st: SortableTreeRowState; hit: boolean; busy: boolean
  hierarchical: boolean; canWrite: boolean; canPublish: boolean; canIndent: boolean; tapi: ReturnType<typeof taxonomyApi>; pid: string
  editing: string | null; onEditChange: (v: string) => void; onEditDone: (v: string | null) => void
  onRename: () => void; onAddChild: () => void; onMerge: () => void; onDelete: () => void
}

/** A term's content in its tree row (the grip, the expand button and the keyboard are the tree's). */
function TermRow(props: RowProps) {
  const { t, locale, st, hit, busy, hierarchical, canWrite, canPublish, canIndent, editing } = props
  const title = termLabel(t, locale)
  return (
    <>
      <Tooltip><TooltipTrigger asChild><StatusDot status={t.status} label={t.status} className="mx-1" /></TooltipTrigger><TooltipContent side="left">{t.status === 'changed' ? 'Published, with unpublished changes' : t.status === 'draft' ? 'Draft: not published yet' : 'Published'}</TooltipContent></Tooltip>
      {editing !== null ? (
        <Input autoFocus value={editing} aria-label="Term title" className="h-7 flex-1" onChange={(e) => props.onEditChange(e.target.value)} onFocus={(e) => e.target.select()}
          onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') props.onEditDone(editing); if (e.key === 'Escape') props.onEditDone(null) }} onBlur={() => props.onEditDone(editing)} />
      ) : (
        <span className={cn('min-w-0 flex-1 truncate', st.selected && 'font-medium', hit && 'rounded-sm bg-amber-500/15 px-0.5')} onDoubleClick={canWrite ? props.onRename : undefined}>
          {title || <span className="text-muted-foreground italic">Untitled</span>}
        </span>
      )}
      {busy && <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />}
      {t.code && editing === null && <span className="shrink-0 rounded border bg-muted/40 px-1 font-mono text-[10px] leading-4 text-muted-foreground">{t.code}</span>}
      {editing === null && <UsageBadge t={t} tapi={props.tapi} pid={props.pid} />}
      {canWrite && editing === null && (
        <HoverActions className="gap-0 [&_[data-slot=button]]:pointer-coarse:size-8">
          {hierarchical && canIndent && <Tooltip><TooltipTrigger asChild><Button variant="ghost" size="icon-xs" aria-label={`Add a term inside ${title}`} onClick={props.onAddChild}><Plus /></Button></TooltipTrigger><TooltipContent>Add child term</TooltipContent></Tooltip>}
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-xs" aria-label={`Actions for ${title}`}><MoreHorizontal /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              <DropdownMenuItem onSelect={props.onRename}><Pencil />Rename<DropdownMenuShortcut>F2</DropdownMenuShortcut></DropdownMenuItem>
              {hierarchical && canIndent && <DropdownMenuItem onSelect={props.onAddChild}><CornerDownRight />Add child term</DropdownMenuItem>}
              {hierarchical && <>
                <DropdownMenuItem disabled={!st.moves.indent} onSelect={() => st.moves.indent?.()}><IndentIncrease />Indent<DropdownMenuShortcut>⌥→</DropdownMenuShortcut></DropdownMenuItem>
                <DropdownMenuItem disabled={!st.moves.outdent} onSelect={() => st.moves.outdent?.()}><IndentDecrease />Outdent<DropdownMenuShortcut>⌥←</DropdownMenuShortcut></DropdownMenuItem>
              </>}
              {canPublish && <><DropdownMenuSeparator />
                <DropdownMenuItem onSelect={props.onMerge}><GitMerge />Merge into…</DropdownMenuItem>
                <DropdownMenuItem variant="destructive" onSelect={props.onDelete}><Trash2 />Delete…</DropdownMenuItem></>}
            </DropdownMenuContent>
          </DropdownMenu>
        </HoverActions>
      )}
    </>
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
                    <StatusDot status={d.status} />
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
