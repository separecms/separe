// 0.54 (P, TES-447): the sidebar of a document-mode type without `tree`: its pages A–Z, each with its icon, "New page",
// a filter and the row menu of the page tree (open, rename, duplicate, delete). Keyboard: ↑↓ move, Enter opens,
// F2 renames, Delete deletes.
// TES-527: the rows are the document list's (ListView, compact) and come from the desk's paginated list query
// (lib/doclist.ts), the same data path as the desk list of several types; the end of the list loads more by itself.
import { HoverActions } from '@/components/app/HoverActions'
import { NewButton } from '@/components/templates/NewButton' // TES-482 (N1): New ▾ with templates
import { useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { useNavigate } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { Copy, ExternalLink, FileText, Loader2, MoreHorizontal, PencilLine, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { useDebounced } from '@/lib/hooks'
import { useDocPages, type ListSpec } from '@/lib/doclist'
import type { TypeDef } from '@/lib/types'
import { deletedVersions } from '@/lib/content-screens'
import type { DocStatus } from '@/lib/links'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { EmptyState, NoMatches, ErrorState } from '@/components/app/common'
import { PrivateIcon, isPrivate } from '@/components/app/Private'
import { takeDown } from '@/components/reviews/Takedown'
import { confirmDialog } from '@/components/app/confirm'
import { invalidateDesk } from '@/components/structure/api'
import { textTitleFieldOf } from '@/lib/preview'
import { newDocAttributes } from '@/components/sites/DeskExtras'
import { isSiteScoped } from '@/lib/sites'
import { createDocument } from '@/screens/desk/actions'
import { duplicatePage, invalidateRows, renamePage, usePageIcons } from './api'
import type { PagesPane } from './PagesHome'
import { PageIcon } from './PageIcon'
import { ListView, LoadMore, itemOfDocRow, type ListItem } from './ListView'
import { TypeElsewhere } from '@/components/app/TypeElsewhere'
import { toastError } from '@/lib/toast'
import { optimistic } from '@/lib/optimistic' // TES-787
import { mapCachedRows } from '@/lib/instant-core'
import { movedToTrash } from '@/lib/trash'
import { SearchField } from '@/components/app/SearchField'

export function FlatPages({ typeDef, selected, pane, title, Icon, top, after, back, onCreated }: {
  typeDef: TypeDef; selected?: string; pane: PagesPane; title: string; Icon: React.ComponentType<{ className?: string }>; top: ReactNode; after?: ReactNode; back?: ReactNode; onCreated: () => void
}) {
  const p = useProject()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const type = typeDef.name
  const canWrite = p.can('content:write') && p.canWriteType(type)
  const canPublish = p.can('content:publish')
  const titled = !!textTitleFieldOf(typeDef)
  const [search, setSearch] = useState('')
  const debounced = useDebounced(search, 250)
  const spec = useMemo<ListSpec>(() => ({ types: [typeDef], filter: null, params: { site: p.site ?? null }, siteTypes: p.site && isSiteScoped(typeDef) ? [type] : [] }), [typeDef, p.site])
  const q = useDocPages(p, spec, { lang: p.defaultLocale, defaultLocale: p.defaultLocale, sort: 'title', search: debounced }, qc)
  const rows = useMemo(() => q.data?.pages.flatMap((pg) => pg.rows) ?? [], [q.data])
  const icons = usePageIcons(p, typeDef, rows.map((r) => r.id), q.dataUpdatedAt)
  const items = useMemo<ListItem[]>(() => rows.map((r) => itemOfDocRow(r, icons.get(r.id))), [rows, icons])
  const [adding, setAdding] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null)
  const renamingRef = useRef(false)
  const [busy, setBusy] = useState<string | null>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const refresh = async () => { await qc.invalidateQueries({ queryKey: ['docs', p.pid, p.ds, type] }); invalidateRows(qc, p.pid, p.ds, type); invalidateDesk(qc, p.pid, p.ds) }
  const fail = (e: unknown) => { toastError(e) }
  const create = async (t: string) => {
    if (titled && !t.trim()) return
    setBusy('__add__')
    try {
      const tf = textTitleFieldOf(typeDef)
      const id = await createDocument(p, type, { ...newDocAttributes(p, typeDef), ...(tf && t.trim() ? { [tf.name]: tf.localized ? { [p.defaultLocale]: t.trim() } : t.trim() } : {}) })
      setAdding(null)
      await refresh()
      navigate(pane.hrefFor(id))
      onCreated()
    } catch (e) { fail(e) } finally { setBusy(null) }
  }
  const startRename = (id: string, value: string) => { renamingRef.current = true; setRenaming({ id, value }) }
  const rename = async (id: string, old: string, value: string | null) => {
    if (!renamingRef.current) return
    renamingRef.current = false
    setRenaming(null)
    focusRow(id)
    if (value === null || value.trim() === old.trim() || (titled && !value.trim())) return
    await renameTo(id, old, value)
  }
  // TES-787: the new title shows at once; a refusal puts the old one back and says why; Undo renames it back.
  const renameTo = (id: string, from: string, to: string, undoing = false): Promise<unknown> => optimistic(qc, {
    patches: [{ key: ['docs', p.pid, p.ds, type], update: (old) => mapCachedRows(old, id, (r) => ({ ...r, title: to })) }],
    settle: [['structure', p.pid, p.ds]],
    write: () => renamePage(p, typeDef, id, to),
    failed: 'Could not rename the page', rethrow: undoing,
    done: undoing ? undefined : 'Page renamed', description: `${from || 'Untitled'} → ${to || 'Untitled'}`,
    undo: undoing ? undefined : () => renameTo(id, to, from, true), undone: 'Name restored',
  })
  const duplicate = async (id: string) => {
    setBusy(id)
    try { const n = await duplicatePage(p, id); toast.success('Duplicated as a new draft'); await refresh(); navigate(pane.hrefFor(n)) } catch (e) { fail(e) } finally { setBusy(null) }
  }
  const remove = async (id: string, t: string, status?: DocStatus) => {
    if (!(await confirmDialog({ title: `Delete “${t || 'Untitled'}”?`, destructive: true, confirmLabel: 'Delete page', description: `${deletedVersions(status)} You can restore it from the Trash.` }))) return
    setBusy(id)
    try {
      if (!(await takeDown(p, { title: t || 'Untitled', run: (reviewException) => p.papi.actions(p.ds, [{ actionType: 'sanity.action.document.delete', publishedId: id }], reviewException ? { reviewException } : {}) }))) return
      movedToTrash({ pid: p.pid, ds: p.ds, id, title: t || 'Untitled', what: 'Page', qc, onRestored: () => void refresh() }) // TES-787: with Undo
      if (selected === id) navigate(pane.listHref)
      await refresh()
    } catch (e) { fail(e) } finally { setBusy(null) }
  }
  /** The row links (`data-desk-item`, the list's own focus targets). */
  const links = () => [...(listRef.current?.querySelectorAll<HTMLElement>('[data-desk-item]') ?? [])]
  function focusRow(id?: string) { if (id) requestAnimationFrame(() => listRef.current?.querySelector<HTMLElement>(`li[data-id="${CSS.escape(id)}"] [data-desk-item]`)?.focus()) }
  // ↑↓ Home End move between rows, F2 renames, Delete deletes (Enter opens: the row is a link).
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const el = e.target as HTMLElement
    if (!el.matches('[data-desk-item]')) return
    const all = links()
    const i = all.indexOf(el)
    const r = items.find((x) => x.id === el.closest('li')?.dataset.id)
    if (e.key === 'ArrowDown') { e.preventDefault(); all[Math.min(i + 1, all.length - 1)]?.focus() }
    else if (e.key === 'ArrowUp') { e.preventDefault(); all[Math.max(i - 1, 0)]?.focus() }
    else if (e.key === 'Home') { e.preventDefault(); all[0]?.focus() }
    else if (e.key === 'End') { e.preventDefault(); all[all.length - 1]?.focus() }
    else if (r && e.key === 'F2' && canWrite && titled) { e.preventDefault(); startRename(r.id, r.title) }
    else if (r && (e.key === 'Delete' || e.key === 'Backspace') && canPublish) { e.preventDefault(); remove(r.id, r.title, r.status) }
  }

  return (
    <div className="flex h-full flex-col" data-testid="page-list">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b px-3">
        {back ?? <Icon className="size-4 shrink-0 text-muted-foreground" />}
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          {back && <Icon className="size-4 shrink-0 text-muted-foreground" />}
          <h2 className="min-w-0 truncate text-sm font-semibold">{title}{q.data && <span className="ml-1.5 font-normal text-muted-foreground tabular-nums">{(q.data.pages[0]?.total ?? rows.length).toLocaleString()}</span>}</h2>
          {isPrivate(typeDef) && <PrivateIcon />}
        </div>
        {after}
      </div>
      {canWrite && (
        <div className="shrink-0 px-2 pt-2">
          {adding === null ? (
            <NewButton typeDef={typeDef} variant="sidebar" label="New page" onBlank={() => (titled ? setAdding('') : create(''))} hrefFor={pane.hrefFor} busy={busy === '__add__'} testId="page-tree-new"
              onCreated={async (id) => { await refresh(); navigate(pane.hrefFor(id)); onCreated() }} />
          ) : (
            <div className="flex h-8 items-center gap-1.5 px-1">
              <Input autoFocus value={adding} disabled={busy === '__add__'} placeholder="New page title…" aria-label="New page title" className="h-7" data-testid="page-tree-new-title"
                onChange={(e) => setAdding(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); create(adding) } if (e.key === 'Escape') setAdding(null) }}
                onBlur={() => { if (!adding.trim()) setAdding(null) }} />
              {busy === '__add__' ? <Loader2 className="size-4 animate-spin text-muted-foreground" /> : <Button variant="ghost" size="icon-xs" aria-label="Cancel" onClick={() => setAdding(null)}><X /></Button>}
            </div>
          )}
        </div>
      )}
      <div className="shrink-0 p-2">
        <SearchField value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Filter pages…" aria-label="Filter pages" inputClassName="h-8"
            onKeyDown={(e) => { if (e.key === 'Escape') setSearch(''); if (e.key === 'ArrowDown') { e.preventDefault(); links()[0]?.focus() } }} />
      </div>
      <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto" onKeyDown={onKeyDown}>
        {top}
        {q.error && !q.data ? <ErrorState className="m-3" error={q.error} onRetry={() => q.refetch()} />
          : q.isLoading ? <div className="space-y-1 p-2" aria-busy="true">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-7" />)}</div>
          : items.length === 0 ? debounced.trim() ? <NoMatches query={debounced} onClear={() => setSearch('')} />
          : <EmptyState icon={FileText} title={`No ${title.toLowerCase()} yet`} action={<TypeElsewhere type={type} />}>Create the first page with New page.</EmptyState>
          : (
            <ListView compact items={items} label={`${title} pages`} selected={selected} hrefFor={pane.hrefFor} typeOf={() => typeDef} iconOf={() => FileText} busy={q.isPlaceholderData}
              lead={canWrite && typeDef.editor?.icon ? (r) => <PageIcon typeDef={typeDef} id={r.id} title={r.title} icon={r.icon ?? undefined} canWrite /> : undefined}
              editing={(r) => renaming?.id === r.id
                ? <Input autoFocus value={renaming.value} aria-label={`Rename ${r.title || 'page'}`} className="h-7 min-w-0 flex-1" data-testid="page-tree-rename"
                    onFocus={(e) => e.currentTarget.select()} onChange={(e) => setRenaming({ id: r.id, value: e.target.value })}
                    onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); rename(r.id, r.title, renaming.value) } if (e.key === 'Escape') { e.preventDefault(); rename(r.id, r.title, null) } }}
                    onBlur={() => rename(r.id, r.title, renaming.value)} />
                : null}
              actions={(r) => <>
                {busy === r.id && <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />}
                {canWrite && <RowMenu title={r.title} titled={titled} canPublish={canPublish} onOpen={() => navigate(pane.hrefFor(r.id))} onRename={() => startRename(r.id, r.title)} onDuplicate={() => duplicate(r.id)} onDelete={() => remove(r.id, r.title, r.status)} />}
              </>}
              footer={<LoadMore loaded={rows.length} total={q.data?.pages[0]?.total} hasMore={!!q.hasNextPage} loading={q.isFetchingNextPage} error={q.isFetchNextPageError ? q.error : null} onLoad={() => q.fetchNextPage()} />} />
          )}
      </div>
    </div>
  )
}

function RowMenu({ title, titled, canPublish, onOpen, onRename, onDuplicate, onDelete }: { title: string; titled: boolean; canPublish: boolean; onOpen: () => void; onRename: () => void; onDuplicate: () => void; onDelete: () => void }) {
  const picked = useRef(false)
  return (
    <HoverActions>
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-xs" className="pointer-coarse:size-8" aria-label={`Actions for ${title || 'Untitled'}`}><MoreHorizontal /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52" onCloseAutoFocus={(e) => { if (picked.current) { e.preventDefault(); picked.current = false } }}>
          <DropdownMenuItem onSelect={onOpen}><ExternalLink />Open</DropdownMenuItem>
          {titled && <DropdownMenuItem onSelect={() => { picked.current = true; setTimeout(onRename, 0) }}><PencilLine />Rename<DropdownMenuShortcut>F2</DropdownMenuShortcut></DropdownMenuItem>}
          <DropdownMenuItem onSelect={onDuplicate}><Copy />Duplicate</DropdownMenuItem>
          {canPublish && <><DropdownMenuSeparator /><DropdownMenuItem variant="destructive" onSelect={onDelete}><Trash2 />Delete…</DropdownMenuItem></>}
        </DropdownMenuContent>
      </DropdownMenu>
    </HoverActions>
  )
}
