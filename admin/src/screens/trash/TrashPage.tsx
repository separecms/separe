// 0.40 (TES-387): the Trash, like Sanity's trash plugin. Deleted documents and media files of the dataset: filter by
// type, who deleted them and when, search by title; Restore (published again when it was published, or as a draft),
// bulk restore, and Delete permanently for admins. Items are kept as long as revision history (Settings › General ›
// Revision history). Filters live in the URL; an item opens on its own page, /trash/<id> (TrashDetailPage).
// TES-649: the one Trash: tabs for the team's deleted comments, notes and discussions (?kind=, TeamTrash.tsx) while
// their modules are on; the panels and screens of those have no Trash of their own.
import { useMemo, useState, type ReactNode } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { Bot, FileStack, Image as ImageIcon, Loader2, MoreHorizontal, RotateCcw, Trash2, X } from 'lucide-react'
import { useProject } from '@/lib/project'
import { ago, fullDate } from '@/lib/time'
import { humanize, namedType } from '@/lib/schema'
import { trashApi, trashKey, type TrashItem } from '@/lib/trash'
import { Page, PageHeader, EmptyState, Toolbar } from '@/components/app/common'
import { DataTable, useTableState, type Column } from '@/components/app/data-table'
import { SearchInput } from '@/components/app/filter-bar'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { ASSET_LABEL, useTrashActions } from './actions'
import { TEAM_TABS, TeamTrash } from './TeamTrash'
import { TimeAgo } from '@/components/app/TimeAgo'
import { useAssistantLocation } from '@/lib/assistant-location' // TES-776
const WHEN: { value: string; label: string; ms: number }[] = [
  { value: 'any', label: 'Any time', ms: 0 }, { value: '24h', label: 'Last 24 hours', ms: 864e5 }, { value: '7d', label: 'Last 7 days', ms: 7 * 864e5 }, { value: '30d', label: 'Last 30 days', ms: 30 * 864e5 },
]
const ALL = '__all'

export function TrashPage() {
  const p = useProject()
  const [params, setParams] = useSearchParams()
  const team = TEAM_TABS.filter((k) => k.shows(p))
  const kind = team.find((k) => k.id === params.get('kind'))?.id ?? null
  // Another kind starts with no search, filters or page of the one before.
  const setKind = (v: string) => setParams(() => (v === 'documents' ? new URLSearchParams() : new URLSearchParams({ kind: v })))
  const tabs = team.length > 0 && (
    <Tabs value={kind ?? 'documents'} onValueChange={setKind}>
      <TabsList variant="line" aria-label="What was deleted" className="max-w-full overflow-x-auto" data-testid="trash-kinds">
        <TabsTrigger value="documents" className="gap-1.5" data-testid="trash-kind-documents"><FileStack aria-hidden />Documents and media</TabsTrigger>
        {team.map((k) => <TabsTrigger key={k.id} value={k.id} className="gap-1.5" data-testid={`trash-kind-${k.id}`}><k.icon aria-hidden />{k.label}</TabsTrigger>)}
      </TabsList>
    </Tabs>
  )
  const header = (intro: ReactNode) => <PageHeader title="Trash" description={intro} />
  return (
    <Page data-testid="trash-page" data-kind={kind ?? 'documents'}>
      {kind ? <TeamTrash kind={kind} tabs={tabs} header={header} /> : <DocumentsTrash tabs={tabs} header={header} />}
    </Page>
  )
}

function DocumentsTrash({ tabs, header }: { tabs: ReactNode; header: (intro: ReactNode) => ReactNode }) {
  const p = useProject()
  const navigate = useNavigate()
  const location = useLocation()
  const [params, setParams] = useSearchParams()
  const f = { q: params.get('q') ?? '', type: params.get('type') ?? '', deletedBy: params.get('by') ?? '', when: params.get('when') ?? 'any' }
  const setF = (patch: Partial<Record<'q' | 'type' | 'by' | 'when', string | null>>) => setParams((cur) => {
    const n = new URLSearchParams(cur)
    for (const [k, v] of Object.entries(patch)) { if (!v || v === ALL || (k === 'when' && v === 'any')) n.delete(k); else n.set(k, v) }
    n.delete('page')
    return n
  }, { replace: true })
  const t = useTableState({ defaultSort: 'deletedAt', resetOn: f })
  const tapi = useMemo(() => trashApi(p.pid, p.ds), [p.pid, p.ds])
  const from = useMemo(() => { const w = WHEN.find((x) => x.value === f.when); return w?.ms ? new Date(Date.now() - w.ms).toISOString() : undefined }, [f.when])
  const list = useQuery({
    queryKey: [...trashKey(p.pid, p.ds), 'list', f.q, f.type, f.deletedBy, f.when, t.query], placeholderData: (prev) => prev,
    queryFn: () => tapi.list({ q: f.q, type: f.type, deletedBy: f.deletedBy, from, ...t.query }),
  })
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const toggle = (id: string, on: boolean) => setSelected((s) => { const n = new Set(s); if (on) n.add(id); else n.delete(id); return n })
  const a = useTrashActions({ onRestored: (id) => toggle(id, false), onPurged: () => setSelected(new Set()) })
  const { busy, isAdmin, canRestore, restore, purge } = a
  const items = list.data?.items
  const typeLabel = (type: string) => ASSET_LABEL[type] ?? namedType(p.schema, type)?.title ?? humanize(type)
  const keptDays = list.data?.keptDays
  /** The item's page; the list's search, filters and page go along so its back link returns here. */
  const itemHref = (it: TrashItem) => ({ pathname: p.to('trash', it.id), search: params.toString() })
  /** The row of the item you came back from stays highlighted. */
  const cameFrom = (location.state as { from?: string } | null)?.from
  const selectedItems = (items ?? []).filter((x) => selected.has(x.id))
  // TES-776: the assistant knows this list (its filters are in the URL), how many items it has and which are selected.
  useAssistantLocation({ screen: 'trash', label: 'Trash', selection: selected, params: { kind: 'documents', items: list.data?.total, keptDays } })
  const restoreSelected = async () => {
    const failedIds = await a.restoreMany(selectedItems)
    if (failedIds) setSelected(new Set(failedIds))
  }

  const columns: Column<TrashItem>[] = [
    {
      id: 'title', header: 'Title', primary: true, sortable: true, firstOrder: 'asc',
      cell: (it) => (
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-2">
            {it.kind === 'asset' ? <ImageIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden /> : <FileStack className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
            <span className={cn('truncate font-medium', !it.title && 'text-muted-foreground italic')}>{it.title || 'Untitled'}</span>
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            <span className="@md:hidden">{typeLabel(it.type)} ·</span>
            <span className="font-mono">{it.id}</span>
            {it.kind === 'document' && <span>{it.published ? (it.draft ? 'Published, with a draft' : 'Published') : 'Draft'}</span>}
          </div>
        </div>
      ),
    },
    { id: 'type', header: 'Type', sortable: true, firstOrder: 'asc', showFrom: 'md', cell: (it) => <Badge variant="outline">{typeLabel(it.type)}</Badge> },
    {
      id: 'deletedAt', header: 'Deleted', sortable: true, showFrom: 'sm',
      cell: (it) => (
        <div className="text-sm">
          <TimeAgo date={it.deletedAt} />
          <div className="flex items-center gap-1 text-xs text-muted-foreground">{it.via && <Bot className="size-3" aria-label={`via ${it.via}`} />}<span className="truncate">{it.deletedBy.label}</span></div>
        </div>
      ),
    },
    {
      id: 'expires', header: 'Kept until', showFrom: 'lg', title: 'Items leave the Trash with the revision history (Settings › Data retention)',
      cell: (it) => <span className="text-sm text-muted-foreground" title={it.expiresAt ? fullDate(it.expiresAt) : undefined}>{it.expiresAt ? ago(it.expiresAt) : 'No limit'}</span>,
    },
    {
      id: 'actions', header: <span className="sr-only">Actions</span>, align: 'right', width: '8.5rem',
      cell: (it) => (
        <div className="flex items-center justify-end gap-1">
          {canRestore(it) && (
            <Button size="sm" variant="outline" onClick={() => restore(it)} disabled={!!busy} aria-label={`Restore ${it.title || it.id}`} data-testid="trash-restore">
              {busy === `restore:${it.id}` ? <Loader2 className="animate-spin" /> : <RotateCcw />}<span className="hidden @sm:inline">Restore</span>
            </Button>
          )}
          {(canRestore(it) || isAdmin) && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button size="icon-sm" variant="ghost" aria-label={`More actions for ${it.title || it.id}`}><MoreHorizontal /></Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => navigate(itemHref(it))}>Open</DropdownMenuItem>
                {canRestore(it) && it.kind === 'document' && it.restoreAs === 'published' && <DropdownMenuItem onSelect={() => restore(it, 'draft')}><RotateCcw />Restore as a draft</DropdownMenuItem>}
                {isAdmin && <><DropdownMenuSeparator /><DropdownMenuItem variant="destructive" onSelect={() => purge([it])}><Trash2 />Delete permanently</DropdownMenuItem></>}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      ),
    },
  ]

  const filtered = !!(f.q || f.type || f.deletedBy || f.when !== 'any')
  return (
    <>
      {header(<>Deleted documents and media files of <span className="font-medium text-foreground">{p.ds}</span>. Restore brings them back with the same id, so references and URLs work again.{' '}
          {keptDays ? `Items are kept for ${keptDays} days, as long as revision history.` : keptDays === null ? 'Items are kept until someone deletes them permanently.' : ''}</>)}
      {tabs}
      <Toolbar label="Filters">
        <SearchInput value={f.q} onChange={(q) => setF({ q })} placeholder="Search by title or id" label="Search the Trash" />
        <Select value={f.type || ALL} onValueChange={(v) => setF({ type: v })}>
          <SelectTrigger size="sm" className="w-[calc(50%-0.25rem)] sm:w-44" aria-label="Type"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All types</SelectItem>
            {(list.data?.facets.types ?? []).map((x) => <SelectItem key={x.type} value={x.type}>{typeLabel(x.type)} ({x.count})</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={f.deletedBy || ALL} onValueChange={(v) => setF({ by: v })}>
          <SelectTrigger size="sm" className="w-[calc(50%-0.25rem)] sm:w-44" aria-label="Deleted by"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>Deleted by anyone</SelectItem>
            {(list.data?.facets.deletedBy ?? []).map((x) => <SelectItem key={x.id} value={x.id}>{x.label} ({x.count})</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={f.when} onValueChange={(v) => setF({ when: v })}>
          <SelectTrigger size="sm" className="w-full sm:w-40" aria-label="Deleted when"><SelectValue /></SelectTrigger>
          <SelectContent>{WHEN.map((w) => <SelectItem key={w.value} value={w.value}>{w.label}</SelectItem>)}</SelectContent>
        </Select>
        {filtered && <Button size="sm" variant="ghost" onClick={() => setParams(new URLSearchParams(), { replace: true })}><X />Clear</Button>}
      </Toolbar>
      {selectedItems.length > 0 && (
        <div role="region" aria-label="Selection" className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/40 px-3 py-2 text-sm" data-testid="trash-selection">
          <span className="font-medium">{selectedItems.length} selected</span>
          <div className="ml-auto flex flex-wrap gap-2">
            <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>Clear</Button>
            {selectedItems.some(canRestore) && <Button size="sm" onClick={restoreSelected} disabled={!!busy}>{busy === 'bulk' ? <Loader2 className="animate-spin" /> : <RotateCcw />}Restore</Button>}
            {isAdmin && <Button size="sm" variant="destructive" onClick={() => purge(selectedItems)} disabled={!!busy}><Trash2 />Delete permanently</Button>}
          </div>
        </div>
      )}
      <DataTable label="Trash" columns={columns} rows={items} total={list.data?.total} rowKey={(it) => it.id} state={t} loading={list.isLoading} fetching={list.isFetching}
        error={list.error} onRetry={() => list.refetch()} rowHref={itemHref} rowLabel={(it) => `Open ${it.title || 'Untitled'}`} selectedKey={cameFrom} itemLabel="items" pageKeys
        rowProps={(it) => ({ 'data-testid': 'trash-row', 'data-id': it.id })}
        selection={{ selected, onChange: setSelected, label: (it) => `Select ${it.title || it.id}` }}
        empty={filtered
          ? <EmptyState icon={Trash2} title="Nothing matches these filters" action={<Button size="sm" variant="outline" onClick={() => setParams(new URLSearchParams(), { replace: true })}>Clear filters</Button>} />
          : <EmptyState icon={Trash2} title="The Trash is empty">Deleted documents and media files appear here{keptDays ? ` for ${keptDays} days` : ''}, ready to restore.</EmptyState>} />
    </>
  )
}
