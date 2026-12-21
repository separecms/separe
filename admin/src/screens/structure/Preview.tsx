// Settings › Structure: an interactive preview of the Content desk. It resolves on the server like the desk does (dynamic
// items, live badge counts, roles and the selected site) and navigates as a stack: clicking an item drills into its
// list, its documents or its document; the breadcrumb and Back go up. Read-only: "Open in Content" goes to the real desk.
// Keyboard: ↑/↓/Home/End move between rows, Enter opens, Backspace or Escape goes back.
import { Fragment, useEffect, useRef, type KeyboardEvent } from 'react'
import { Link } from 'react-router'
import { ArrowUpRight, ChevronRight, ExternalLink, FileQuestion, FileText, FolderOpen, Loader2, SearchX } from 'lucide-react'
import { useProject } from '@/lib/project'
import { namedType } from '@/lib/schema'
import { typeIcon } from '@/lib/icons'
import { ago } from '@/lib/time'
import { Button } from '@/components/ui/button'
import { TimeAgo } from '@/components/app/TimeAgo'
import { BackButton } from '@/components/app/BackButton'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState, ErrorState, StatusBadge } from '@/components/app/common'
import { cn } from '@/lib/utils'
import type { ResolvedItem, ResolvedPane, ResolveResult } from '@/components/structure/api'
import { CountBadge, itemIcon } from '@/components/structure/StructurePane'
import { FolderIcon, structureIcon } from '@/components/structure/icons'
import { useDocExists, usePaneDocs } from './data'

export interface PreviewSelection { path: string[]; leaf: string | null }

const opensPane = (it: ResolvedItem) => it.opens === 'list' || it.opens === 'documents' || it.opens === 'document'

export function StructurePreview({ data, loading, fetching, blocked, sel, onSelect, className }: {
  data: ResolveResult | undefined
  loading: boolean
  fetching: boolean
  /** Why nothing can be resolved (invalid JSON, blocking problems, a request error). */
  blocked: string | null
  sel: PreviewSelection
  onSelect: (sel: PreviewSelection) => void
  className?: string
}) {
  const p = useProject()
  const box = useRef<HTMLDivElement>(null)
  const focusNext = useRef<string | null>(null)
  const panes = data?.panes ?? []
  // Panes along the selected path that resolved; the last list pane is what the preview shows.
  const depth = Math.min(sel.path.length, Math.max(panes.length - 1, 0))
  const current: ResolvedPane | undefined = panes[depth]
  const notFound = !!data?.notFound && panes.length <= sel.path.length
  const crumbs = [{ title: panes[0]?.title || 'Content', path: [] as string[] }, ...sel.path.slice(0, depth).map((_, i) => ({ title: panes[i + 1]?.title ?? sel.path[i], path: sel.path.slice(0, i + 1) }))]

  const go = (next: PreviewSelection, focus: string | null) => { focusNext.current = focus; onSelect(next) }
  const back = () => {
    if (sel.leaf) return go({ path: sel.path, leaf: null }, `id:${sel.leaf}`)
    if (sel.path.length) go({ path: sel.path.slice(0, -1), leaf: null }, `id:${sel.path[sel.path.length - 1]}`)
  }
  const open = (it: ResolvedItem) => {
    if (opensPane(it)) go({ path: [...sel.path.slice(0, depth), it.id], leaf: null }, 'first')
    else go({ path: sel.path.slice(0, depth), leaf: sel.leaf === it.id ? null : it.id }, `id:${it.id}`)
  }

  // Focus follows navigation: the first row of the opened list (or the pane body), or the row we came back to.
  useEffect(() => {
    const want = focusNext.current
    if (!want || fetching || !box.current) return
    const rows = [...box.current.querySelectorAll<HTMLElement>('[data-preview-row]')]
    const target = want === 'first' ? rows[0] ?? box.current.querySelector<HTMLElement>('[data-preview-focus]') : rows.find((r) => r.dataset.id === want.slice(3))
    if (target) { target.focus(); focusNext.current = null }
  })

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if ((e.key === 'Escape' || e.key === 'Backspace') && (sel.path.length || sel.leaf)) {
      const t = e.target as HTMLElement
      if (t.matches('input, textarea, [contenteditable="true"]')) return
      e.preventDefault(); back(); return
    }
    const el = e.target as HTMLElement
    if (!el.matches('[data-preview-row]')) return
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-preview-row]')]
    const i = rows.indexOf(el)
    const move = (n: number) => { e.preventDefault(); rows[Math.max(0, Math.min(rows.length - 1, n))]?.focus() }
    if (e.key === 'ArrowDown') move(i + 1)
    else if (e.key === 'ArrowUp') move(i - 1)
    else if (e.key === 'Home') move(0)
    else if (e.key === 'End') move(rows.length - 1)
    else if (e.key === 'ArrowLeft' && sel.path.length) { e.preventDefault(); back() }
    else if (e.key === 'ArrowRight' && el.dataset.opens === 'pane') { e.preventDefault(); el.click() }
  }

  const HeaderIcon = current && depth > 0 && current.icon ? structureIcon(current.icon, FolderIcon) : null
  return (
    <div ref={box} onKeyDown={onKeyDown} data-testid="structure-preview"
      className={cn('flex min-h-[22rem] min-w-0 flex-col overflow-hidden rounded-lg border bg-background shadow-xs', className)}>
      <div className="shrink-0 border-b">
        {crumbs.length > 1 && (
          <nav aria-label="Preview path" className="flex min-w-0 items-center gap-0.5 overflow-hidden px-3 pt-2 text-xs text-muted-foreground" data-testid="structure-breadcrumb">
            {crumbs.slice(0, -1).map((c, i) => (
              <Fragment key={c.path.join('/') || 'root'}>
                {i > 0 && <ChevronRight className="size-3 shrink-0 opacity-60" aria-hidden />}
                <button type="button" onClick={() => go({ path: c.path, leaf: null }, `id:${sel.path[c.path.length]}`)}
                  className="max-w-[10rem] min-w-0 shrink truncate rounded outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring/50">{c.title}</button>
              </Fragment>
            ))}
            <ChevronRight className="size-3 shrink-0 opacity-60" aria-hidden />
          </nav>
        )}
        <div className="flex h-11 items-center gap-1 px-2">
          {(sel.path.length > 0 || sel.leaf) && <BackButton onClick={back} />}
          <h3 className="flex min-w-0 flex-1 items-center gap-1.5 px-1 text-sm font-semibold" aria-current="location" data-testid="structure-preview-title">
            {HeaderIcon && <HeaderIcon className="size-4 shrink-0 text-muted-foreground" />}<span className="truncate">{crumbs[crumbs.length - 1].title}</span>
          </h3>
          {fetching && <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" aria-label="Loading" />}
          {current && current.kind !== 'list' && (
            <Button variant="ghost" size="sm" asChild className="shrink-0 text-xs" data-testid="structure-preview-open">
              <Link to={p.to('content', ...sel.path.slice(0, depth))}>Open<ArrowUpRight className="size-3.5" /></Link>
            </Button>
          )}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto outline-none" tabIndex={-1} data-preview-focus="">
        {blocked ? <p className="p-6 text-center text-sm text-muted-foreground">{blocked}</p>
          : loading && !data ? <RowsSkeleton />
          : notFound ? (
            <EmptyState className="py-10" icon={SearchX} title="Not in the desk">
              <span className="block">“{data?.notFound}” is not shown here: it is hidden for your role or website, or it no longer exists.</span>
              <Button variant="outline" size="sm" className="mt-3" onClick={back}>Back</Button>
            </EmptyState>
          )
          : current?.kind === 'list' ? <ListBody pane={current} sel={sel} depth={depth} onOpen={open} />
          : current?.kind === 'documents' ? <DocumentsBody pane={current} path={sel.path.slice(0, depth)} />
          : current?.kind === 'document' ? <DocumentBody pane={current} path={sel.path.slice(0, depth)} />
          : null}
      </div>
    </div>
  )
}

function ListBody({ pane, sel, depth, onOpen }: { pane: Extract<ResolvedPane, { kind: 'list' }>; sel: PreviewSelection; depth: number; onOpen: (it: ResolvedItem) => void }) {
  const p = useProject()
  if (!pane.items.length) return <EmptyState className="py-10" icon={FolderIcon} title="Nothing here">This list has no items you can see.</EmptyState>
  const selectedId = sel.leaf ?? (sel.path.length > depth ? sel.path[depth] : null)
  return (
    <div role="list" aria-label={pane.title || 'Content'} className="p-1.5" data-testid="structure-preview-list">
      {pane.items.map((it, i) => {
        const section = it.section && it.section !== pane.items[i - 1]?.section ? it.section : null
        if (it.kind === 'divider') {
          return (
            <div key={`d${i}`} role="separator" className="mx-2 my-1.5">
              {it.title ? <div className="pt-2 pb-0.5 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">{it.title}</div> : <div className="h-px bg-border" />}
            </div>
          )
        }
        const Icon = itemIcon(it, (t) => typeIcon(namedType(p.schema, t)))
        const selected = selectedId === it.id
        const drills = opensPane(it)
        return (
          <Fragment key={it.id || i}>
            {section && <div className="px-2 pt-3 pb-1 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">{section}</div>}
            <div role="listitem">
              <button type="button" onClick={() => onOpen(it)} data-preview-row="" data-id={it.id} data-opens={drills ? 'pane' : 'leaf'} aria-current={selected ? 'true' : undefined}
                title={it.description}
                className={cn('group flex h-8 w-full items-center gap-2.5 rounded-md px-2 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
                  selected ? 'bg-accent font-medium text-foreground' : 'text-foreground/80 hover:bg-accent/60 hover:text-foreground')}>
                <Icon className={cn('size-4 shrink-0', selected ? 'text-foreground' : 'text-muted-foreground group-hover:text-foreground')} />
                <span className="min-w-0 flex-1 truncate">{it.title || <span className="text-muted-foreground italic">Untitled</span>}</span>
                {it.badge && <CountBadge badge={it.badge} />}
                {it.opens === 'link' ? <ExternalLink className="size-3.5 shrink-0 opacity-40" /> : it.opens === 'list' || it.opens === 'documents' ? <ChevronRight className="size-3.5 shrink-0 opacity-40" /> : null}
              </button>
            </div>
          </Fragment>
        )
      })}
    </div>
  )
}

function DocumentsBody({ pane, path }: { pane: Extract<ResolvedPane, { kind: 'documents' }>; path: string[] }) {
  const p = useProject()
  const q = usePaneDocs(p, pane.list)
  const first = q.data?.pages[0]
  const rows = first?.rows ?? []
  const total = first?.total ?? rows.length
  if (q.error) return <ErrorState className="m-6" error={q.error} onRetry={() => q.refetch()} />
  if (!first) return <RowsSkeleton />
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between gap-2 border-b bg-muted/30 px-3 py-1.5 text-xs text-muted-foreground" data-testid="structure-preview-count">
        <span>{total} document{total === 1 ? '' : 's'}{pane.list.ordering.length ? ` · ordered by ${pane.list.ordering.map((o) => `${o.field} ${o.direction ?? 'asc'}`).join(', ')}` : ' · last edited first'}</span>
      </div>
      {!rows.length ? (
        <EmptyState className="py-10" icon={FileText} title="No documents">Nothing matches this list yet. Editors create documents here with + New.</EmptyState>
      ) : (
        <ul className="p-1.5" aria-label={`Documents in ${pane.title}`}>
          {rows.slice(0, 20).map((d) => (
            <li key={d.id}>
              <Link to={p.to('content', ...path, d.id)} data-preview-row="" data-id={d.id}
                className="flex min-h-9 items-center gap-2.5 rounded-md px-2 py-1 text-sm outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring/50">
                <FileText className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{d.title || <span className="text-muted-foreground italic">Untitled</span>}</span>
                  <span className="block truncate text-xs text-muted-foreground">{d.subtitle || ago(d.updatedAt)}</span>
                </span>
                <StatusBadge status={d.status} compact />
              </Link>
            </li>
          ))}
          {total > 20 && <li className="px-2 py-2 text-xs text-muted-foreground">and {total - 20} more in Content</li>}
        </ul>
      )}
    </div>
  )
}

function DocumentBody({ pane, path }: { pane: Extract<ResolvedPane, { kind: 'document' }>; path: string[] }) {
  const p = useProject()
  const q = useDocExists(p, pane.documentId)
  const Icon = structureIcon(pane.icon, typeIcon(namedType(p.schema, pane.type)))
  return (
    <div className="flex flex-col items-center gap-3 px-6 py-10 text-center">
      <span className="flex size-10 items-center justify-center rounded-full bg-muted"><Icon className="size-5 text-muted-foreground" /></span>
      <div className="space-y-1">
        <p className="text-sm font-medium">{pane.title}</p>
        <p className="text-xs text-muted-foreground">Opens the editor for <code className="font-mono">{pane.documentId}</code> ({pane.type})</p>
        <p className="text-xs text-muted-foreground" data-testid="structure-preview-doc-state">
          {q.isLoading ? 'Checking…' : q.data ? <>Exists · edited <TimeAgo date={q.data._updatedAt} /></> : <span className="inline-flex items-center gap-1"><FileQuestion className="size-3.5" />Not created yet: the editor creates it on the first save</span>}
        </p>
      </div>
      <Button variant="outline" size="sm" asChild>
        <Link to={p.to('content', ...path)}><FolderOpen />Open in Content</Link>
      </Button>
    </div>
  )
}

function RowsSkeleton() {
  return <div className="space-y-1.5 p-2" aria-busy="true">{Array.from({ length: 7 }, (_, i) => <div key={i} className="flex h-8 items-center gap-2.5 px-2"><Skeleton className="size-4 rounded" /><Skeleton className="h-3.5" style={{ width: `${45 + ((i * 37) % 40)}%` }} /></div>)}</div>
}
