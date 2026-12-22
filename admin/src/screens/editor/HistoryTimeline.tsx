// TES-950: the timeline of a document's History: the revisions by day, each row with what happened, the time, who did
// it and the names of the changed fields. Consecutive edits by one author are one row (WS-R, TES-014, server ?group=1)
// that opens on demand. The field names come from the server for the rows that scroll into view (…/changes, names
// only): no revision is loaded to build the list. ↑ and ↓ move through the revisions, Home and End to the ends.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useQueries, type UseQueryResult } from '@tanstack/react-query'
import { Bot, ChevronRight, Cog, History, KeyRound, User, Workflow } from 'lucide-react'
import { entryPair, historyDays, isCreation, kindOfRevision, type HistoryEntry, type Revision, type WriterKind } from '@/lib/history'
import { useProject } from '@/lib/project'
import { fieldTitle } from '@/lib/schema'
import { fullDate, timeOnly } from '@/lib/time'
import type { FieldDef, RevisionGroup } from '@/lib/types'
import { ClipTip } from '@/components/app/ClipTip'
import { EmptyState, ErrorState } from '@/components/app/common'
import { TONE_TEXT } from '@/components/app/ToneBadge'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import type { WhoOf } from './HistoryView'

export const WRITER_ICON: Record<WriterKind, typeof User> = { person: User, agent: Bot, token: KeyRound, automation: Workflow, system: Cog }
export const WRITER_WORD: Record<WriterKind, string> = { person: 'Person', agent: 'AI agent', token: 'API token', automation: 'Automation', system: 'System' }

/** Entries per request for the changed fields (the server takes 50 pairs). */
const CHUNK = 25

/** The names of the changed fields per pair ("<from>~<to>"): undefined while loading, null when it cannot be said. */
function useChangedFields(id: string, entries: HistoryEntry[]) {
  const p = useProject()
  const [reach, setReach] = useState(1)
  // Chunks start at the oldest entry, so a new revision asks again for the newest chunk only.
  const chunks = useMemo(() => {
    const pairs = entries.map(entryPair).filter((x): x is string => x !== null)
    const out: string[][] = []
    for (let end = pairs.length; end > 0; end -= CHUNK) out.unshift(pairs.slice(Math.max(0, end - CHUNK), end))
    return out
  }, [entries])
  const known = useRef(new Map<string, string[] | null>())
  const results = useQueries({ queries: chunks.map((pairs, i) => ({
    queryKey: ['history-changes', p.pid, p.ds, id, pairs.join(',')], enabled: i <= reach, staleTime: 5 * 60_000, retry: 1,
    queryFn: async () => (await p.papi.historyChanges(p.ds, id, pairs)).map((c, k) => [pairs[k], c.fields] as [string, string[] | null]),
  })) })
  const failed = new Set<string>()
  results.forEach((r, i) => { if (r.data) for (const [k, v] of r.data) known.current.set(k, v); else if (r.isError) for (const k of chunks[i]) failed.add(k) })
  const more = reach < chunks.length - 1
  return { fieldsOf: (pair: string) => known.current.get(pair) ?? (known.current.has(pair) || failed.has(pair) ? null : undefined), more, next: () => setReach((r) => r + 1), chunkOf: (pair: string) => chunks.findIndex((c) => c.includes(pair)), reach }
}

export function HistoryTimeline({ id, revs, entries, fields, createdAt, currentRev, selected, who, onSelect, full }: {
  id: string; revs: UseQueryResult<RevisionGroup[]>; entries: HistoryEntry[]; fields: FieldDef[]; /** when the document was created */ createdAt: unknown; currentRev?: string; selected: string | null; who: WhoOf; onSelect: (rev: string) => void
  /** The list holds the most rows one request returns: older revisions may exist. */ full: boolean
}) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const toggle = (rev: string, o: boolean) => setExpanded((s) => { const n = new Set(s); if (o) n.add(rev); else n.delete(rev); return n })
  const list = useRef<HTMLDivElement>(null)
  const changes = useChangedFields(id, entries)
  // The names of the next rows are asked for when the last named row comes near, or was jumped over (End).
  const mark = useRef<HTMLLIElement>(null)
  useEffect(() => {
    if (!changes.more || !mark.current || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) changes.next() }, { root: mark.current.closest('nav'), rootMargin: '1000000px 0px 300px 0px' })
    io.observe(mark.current)
    return () => io.disconnect()
  }, [changes.reach, changes.more, entries]) // eslint-disable-line react-hooks/exhaustive-deps
  // A selected revision inside a group keeps its group open, and the selected row stays in view.
  useEffect(() => {
    const g = entries.find((x) => x.rest.some((r) => r.rev === selected))
    if (g) setExpanded((s) => (s.has(g.head.rev) ? s : new Set(s).add(g.head.rev)))
  }, [selected, entries])
  const seen = useRef<string | null>(null)
  useEffect(() => {
    if (seen.current === selected) return
    const row = list.current?.querySelector('[data-testid="history-revision"][aria-current]')
    if (row) { row.scrollIntoView({ block: 'nearest' }); seen.current = selected }
  }, [selected, entries, expanded])

  const titles = useMemo(() => new Map(fields.map((f, i) => [f.name, { title: fieldTitle(f), at: i }])), [fields])
  const inWords = (names: string[]) => [...names].sort((a, b) => (titles.get(a)?.at ?? 1e9) - (titles.get(b)?.at ?? 1e9)).map((n) => titles.get(n)?.title ?? fieldTitle({ name: n })).join(', ')
  const said = (e: HistoryEntry): string | undefined => {
    const kind = kindOfRevision(e.head.kind)
    if (e.head.deleted) return kind.removed ?? 'This version was removed.'
    const pair = entryPair(e)
    if (!pair) return isCreation(e, createdAt) ? 'The document was created' : 'The first version kept'
    const names = changes.fieldsOf(pair)
    return names === undefined ? undefined : names === null ? 'The version before is no longer kept' : names.length ? inWords(names) : kind.note ?? 'No field changed'
  }

  const onKeyDown = (e: KeyboardEvent) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key) || e.altKey || e.metaKey || e.ctrlKey) return
    const rows = [...list.current!.querySelectorAll<HTMLElement>('[data-testid="history-revision"]')]
    if (!rows.length) return
    e.preventDefault()
    const at = rows.findIndex((r) => r === document.activeElement || (document.activeElement?.closest('li')?.contains(r) ?? false))
    const to = rows[e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : Math.min(rows.length - 1, Math.max(0, at + (e.key === 'ArrowDown' ? 1 : -1)))]
    to.focus()
    onSelect(to.dataset.rev!)
  }

  if (revs.error) return <ErrorState size="compact" className="m-4" error={revs.error} onRetry={() => revs.refetch()} />
  if (revs.isLoading) return <div className="space-y-4 p-4" aria-busy="true" aria-label="Loading the revisions">{[0, 1, 2, 3, 4].map((i) => <div key={i} className="space-y-1.5"><Skeleton className="h-4 w-2/3" /><Skeleton className="h-3 w-1/2" /><Skeleton className="h-3 w-5/6" /></div>)}</div>
  if (!entries.length) return <EmptyState icon={History} title="No history yet">Revisions appear here once the document is saved.</EmptyState>
  const tabbable = entries.some((e) => e.head.rev === selected || e.rest.some((r) => r.rev === selected)) ? selected : entries[0].head.rev
  const lastAsked = entries.findLast((e) => { const pair = entryPair(e); return !!pair && changes.chunkOf(pair) <= changes.reach })
  return (
    <div ref={list} onKeyDown={onKeyDown}>
      {historyDays(entries).map((d) => (
        <section key={d.day} aria-label={d.title}>
          <h3 className="sticky top-0 z-10 border-b bg-background px-4 py-2 text-xs font-medium text-muted-foreground">{d.title}</h3>
          <ol className="space-y-0.5 p-2">
            {d.entries.map((e) => {
              const isOpen = expanded.has(e.head.rev)
              const row = { selected, tabbable, currentRev, who, onSelect }
              return (
                <li key={e.head.rev} ref={e === lastAsked ? mark : undefined} data-testid="history-group" data-count={e.rest.length + 1}>
                  <Row r={e.head} entry={e} said={said(e)} created={isCreation(e, createdAt)} {...row} />
                  {e.rest.length > 0 && (
                    <Collapsible open={isOpen} onOpenChange={(o) => toggle(e.head.rev, o)}>
                      <CollapsibleTrigger asChild>
                        <Button variant="ghost" size="sm" className="h-7 gap-1 px-2 text-xs font-normal text-muted-foreground" data-testid="history-group-toggle">
                          <ChevronRight className={cn('size-3.5 transition-transform', isOpen && 'rotate-90')} />
                          {isOpen ? 'Hide' : 'Show'} {e.rest.length} earlier edit{e.rest.length === 1 ? '' : 's'}
                        </Button>
                      </CollapsibleTrigger>
                      <CollapsibleContent>
                        <ol className="mb-1 ml-3.5 space-y-0.5 border-l pl-2" aria-label={`Earlier edits by ${who(e.head).name}`}>
                          {e.rest.map((r) => <li key={r.rev}><Row r={r} {...row} /></li>)}
                        </ol>
                      </CollapsibleContent>
                    </Collapsible>
                  )}
                </li>
              )
            })}
          </ol>
        </section>
      ))}
      {full && <p className="border-t px-4 py-3 text-xs text-muted-foreground" data-testid="history-full">These are the newest revisions. Older ones are not listed.</p>}
    </div>
  )
}

/** One revision: what happened and the time, who, the changed fields. Inside an open group only the time (`entry` absent). */
function Row({ r, entry, said, created, selected, tabbable, currentRev, who, onSelect }: {
  r: Revision; entry?: HistoryEntry; said?: string; created?: boolean; selected: string | null; tabbable: string | null; currentRev?: string; who: WhoOf; onSelect: (rev: string) => void
}) {
  const kind = kindOfRevision(r.kind)
  const w = who(r)
  const Icon = WRITER_ICON[w.kind]
  const many = entry && entry.rest.length > 0
  const on = selected === r.rev
  const badge = r.rev === currentRev && !r.deleted && <Badge variant="secondary" className="shrink-0">Current</Badge>
  const button = (
    <button type="button" data-testid="history-revision" data-kind={r.kind} data-rev={r.rev} data-removed={r.deleted || undefined} onClick={() => onSelect(r.rev)} aria-current={on || undefined} tabIndex={tabbable === r.rev ? 0 : -1}
      className={cn('block w-full min-w-0 scroll-mt-11 scroll-mb-2 rounded-md px-2 text-left transition-colors hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none', entry ? 'py-2' : 'py-1.5', on && 'bg-accent')}>
      <span className="flex min-w-0 items-center gap-2 text-sm">
        {entry && <span className={cn('truncate font-medium', kind.tone && TONE_TEXT[kind.tone])} data-testid={many ? 'history-group-summary' : undefined}>{many ? `${entry.rest.length + 1} edits` : created ? 'Created' : kind.label}</span>}
        {!entry && <span className="text-xs tabular-nums">{timeOnly(r.createdAt, { seconds: true })}</span>}
        {badge}
        {entry && <time dateTime={r.createdAt} className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums">{timeOnly(r.createdAt)}</time>}
      </span>
      {entry && <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <Icon className="size-3.5 shrink-0" aria-label={WRITER_WORD[w.kind]} /><span className="truncate" data-clip>{w.name}</span>
      </span>}
      {entry && (said === undefined ? <Skeleton className="mt-1.5 h-3 w-3/5" /> : <span className="mt-0.5 block truncate text-xs text-foreground/80" data-clip data-testid="history-changed">{said}</span>)}
    </button>
  )
  return (
    // On the left: the revision and its controls on the right stay free.
    <ClipTip side="left" content={<span className="block space-y-0.5"><span className="block font-medium">{w.name}</span><span className="block">{fullDate(r.createdAt)}</span>{said && <span className="block">{said}</span>}</span>}>{button}</ClipTip>
  )
}
