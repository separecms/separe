// A document's History, as a full-width view of the editor (it was a sheet). The URL holds it:
// ?history=revisions (the timeline), ?history=<rev> (that revision next to the current document) or ?history=activity
// (the document's events from the activity log), so a reload or a shared link opens the same view. The desk collapses
// its other panes while it is open (Desk.tsx). Revisions: consecutive edits by one author are grouped (WS-R, TES-014,
// server ?group=1) and expand on demand; the selected revision is compared field by field with the current document
// and can be restored as the draft. TES-482 (N4): rich text is compared block by block with the words that changed
// (PtDiffView), and one field or one block can be restored into the draft (onRestorePart).
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router'
import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import { ArrowLeft, Bot, Braces, ChevronRight, Hash, History, Loader2, MoreHorizontal, RotateCcw, SearchX } from 'lucide-react'
import { agentLabel } from '@/lib/agent' // WS-D
import { ApiError } from '@/lib/api'
import { useProject } from '@/lib/project'
import { qk, useProjectMembers } from '@/lib/queries'
import { ago, fullDate, DATE_LOCALE } from '@/lib/time'
import { fieldTitle } from '@/lib/schema'
import { fieldDiff } from '@/lib/diff'
import type { Doc, FieldDef, Revision, RevisionGroup, TypeDef } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Label } from '@/components/ui/label'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { EmptyState, ErrorState, copy } from '@/components/app/common'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { JsonTree } from '@/components/app/JsonTree'
import { confirmDialog } from '@/components/app/confirm'
import { cn } from '@/lib/utils'
import { DocumentActivity } from '@/screens/activity/DocumentActivity'
import { isPortableText } from '@separecms/pt-diff'
import { PtDiffView } from './PtDiffView'

/** The editor's ?history parameter. */
export const HISTORY_PARAM = 'history'
export const HISTORY_REVISIONS = 'revisions'
export const HISTORY_ACTIVITY = 'activity'

const KIND_STYLE: Record<string, string> = {
  publish: 'border-emerald-500/30 text-emerald-700 dark:text-emerald-400', edit: '', delete: 'border-destructive/30 text-destructive',
  unpublish: 'border-amber-500/30 text-amber-700 dark:text-amber-400', restore: 'border-sky-500/30 text-sky-700 dark:text-sky-400', discard: 'text-muted-foreground',
  cleanup: 'border-amber-500/30 text-amber-700 dark:text-amber-400', // TES-514: a data clean-up (Schema › Data check)
  review: 'border-emerald-500/30 text-emerald-700 dark:text-emerald-400', // TES-560: a person reviewed the AI-written content
}

/** TES-482 (N4): what part of a revision to restore into the draft: some top-level fields, or one block of a rich-text field. */
export type RestorePart = { fields: string[] } | { block: { field: string; key: string } }

export function HistoryView({ id, typeDef, title, currentRev, current, canWrite, onRestore, onRestorePart }: {
  id: string; typeDef: TypeDef; title: string; currentRev?: string; current: Doc; canWrite: boolean; onRestore: (rev: string) => void
  onRestorePart: (rev: string, part: RestorePart) => Promise<void>
}) {
  const p = useProject()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const [sp, setSp] = useSearchParams()
  const param = sp.get(HISTORY_PARAM) ?? HISTORY_REVISIONS
  const tab: 'revisions' | 'activity' = param === HISTORY_ACTIVITY ? 'activity' : 'revisions'
  const selected = param !== HISTORY_ACTIVITY && param !== HISTORY_REVISIONS && param !== '' ? param : null
  const setParam = (v: string) => setSp((cur) => { const n = new URLSearchParams(cur); n.set(HISTORY_PARAM, v); return n }, { replace: true })
  const closeTo = useMemo(() => { const n = new URLSearchParams(sp); n.delete(HISTORY_PARAM); return { pathname, search: n.toString() ? `?${n}` : '' } }, [sp, pathname])

  // Escape closes the view (not while a dialog or menu is open: those close themselves).
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('[role=dialog],[role=alertdialog],[role=menu],[role=listbox]')) return
      navigate(closeTo)
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [closeTo, navigate])

  const revs = useQuery({ queryKey: qk.history(p.pid, p.ds, id), queryFn: () => p.papi.historyGroups(p.ds, id) })
  const members = useProjectMembers(p.pid)
  // 0.121: a credential's writes carry its label (agent.label): personal agent tokens and account connections (pat_…) too, never the raw id.
  const who = (r: Pick<Revision, 'author' | 'agent'>) => { const m = members.data?.find((x) => x.id === r.author); return m?.name || m?.email || r.agent?.label || (/^(tok|pat)_/.test(r.author ?? '') ? 'API token / agent' : r.author || 'System') }
  const all = useMemo(() => revs.data?.flatMap((g) => g.revisions) ?? [], [revs.data])
  const sel = selected ? all.find((r) => r.rev === selected) ?? null : null

  return (
    <div className="@container/history flex h-full min-w-0 flex-col" data-testid="history-view" data-tab={tab} data-selected={selected ?? undefined}>
      <header className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b px-3 py-1.5 sm:px-4">
        <Button variant="ghost" size="sm" asChild className="-ml-1.5 shrink-0"><Link to={closeTo} data-testid="history-back" aria-label="Back to the document"><ArrowLeft /><span className="hidden @md/history:inline">Back to the document</span></Link></Button>
        <h2 className="flex min-w-0 flex-1 items-center gap-2 text-sm font-semibold">
          <History className="size-4 shrink-0 text-muted-foreground" aria-hidden /><span className="shrink-0">History</span>
          {title && <span className="min-w-0 truncate font-normal text-muted-foreground">· {title}</span>}
        </h2>
        <Tabs value={tab} onValueChange={(v) => setParam(v === 'activity' ? HISTORY_ACTIVITY : HISTORY_REVISIONS)}>
          <TabsList aria-label="History views" className="h-8">
            <TabsTrigger value="revisions" data-testid="history-tab-revisions">Revisions</TabsTrigger>
            <TabsTrigger value="activity" data-testid="history-tab-activity">Activity</TabsTrigger>
          </TabsList>
        </Tabs>
      </header>
      {tab === 'activity' ? (
        <div className="min-h-0 flex-1 overflow-y-auto"><div className="mx-auto w-full max-w-4xl">
          <p className="px-4 pt-4 text-sm text-muted-foreground">Who changed this document, when, and through which surface. Open a change's revision to compare it.</p>
          <DocumentActivity id={id} onRevision={(rev) => setParam(rev)} />
        </div></div>
      ) : (
        <div className="grid min-h-0 flex-1 @3xl/history:grid-cols-[19rem_minmax(0,1fr)]">
          <nav aria-label="Revisions" className={cn('min-h-0 overflow-y-auto @3xl/history:border-r', selected && '@max-3xl/history:hidden')} data-testid="history-timeline">
            <Timeline revs={revs} currentRev={currentRev} selected={selected} who={who} onSelect={(r) => setParam(r.rev)} />
          </nav>
          <div className={cn('min-h-0 min-w-0 overflow-y-auto', !selected && '@max-3xl/history:hidden')}>
            {selected
              ? <Compare key={selected} id={id} typeDef={typeDef} rev={selected} meta={sel} currentRev={currentRev} current={current} canWrite={canWrite} who={who} onRestore={onRestore} onRestorePart={onRestorePart} onBack={() => setParam(HISTORY_REVISIONS)} />
              : <EmptyState className="h-full" icon={History} title="Select a revision">Every change is a revision. Pick one on the left to see it next to the current version, field by field, and restore it.</EmptyState>}
          </div>
        </div>
      )}
    </div>
  )
}

function Timeline({ revs, currentRev, selected, who, onSelect }: {
  revs: UseQueryResult<RevisionGroup[]>; currentRev?: string; selected: string | null; who: (r: Pick<Revision, 'author' | 'agent'>) => string; onSelect: (r: Revision) => void
}) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const toggle = (rev: string, o: boolean) => setExpanded((s) => { const n = new Set(s); if (o) n.add(rev); else n.delete(rev); return n })
  // A selected revision inside a group keeps its group open.
  useEffect(() => {
    const g = revs.data?.find((x) => x.revisions.slice(1).some((r) => r.rev === selected))
    if (g) setExpanded((s) => (s.has(g.rev) ? s : new Set(s).add(g.rev)))
  }, [selected, revs.data])
  // TES-748: a publish also removes the draft, a second revision of the same transaction ("Publish · removed"). It is
  // part of the publish, so the publish row stands for both.
  const groups = useMemo(() => {
    const live = new Set((revs.data ?? []).flatMap((g) => g.revisions.filter((r) => !r.deleted).map((r) => r.rev)))
    return (revs.data ?? []).map((g) => ({ ...g, revisions: g.revisions.filter((r) => !(r.deleted && r.kind === 'publish' && live.has(r.rev))) }))
      .filter((g) => g.revisions.length > 0)
  }, [revs.data])
  if (revs.error) return <ErrorState size="compact" className="m-4" error={revs.error} onRetry={() => revs.refetch()} />
  if (revs.isLoading) return <div className="space-y-3 p-4" aria-busy="true">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-14" />)}</div>
  if (!groups.length) return <EmptyState icon={History} title="No history yet">Revisions appear here once the document is saved.</EmptyState>
  return (
    <ol className="relative p-3 sm:p-4">
      {groups.map((g, i) => {
        const head = g.revisions[0]
        const rest = g.revisions.slice(1)
        const isCurrent = g.revisions.some((r) => r.rev === currentRev && !r.deleted)
        const isOpen = expanded.has(g.rev)
        return (
          <li key={`${g.rev}-${i}`} className="relative flex gap-3 pb-1" data-testid="history-group" data-count={g.count}>
            <div className="flex flex-col items-center"><span className={cn('mt-3 size-2.5 shrink-0 rounded-full border-2 border-background ring-1 ring-border', isCurrent ? 'bg-primary' : 'bg-muted-foreground/40')} />{i < groups.length - 1 && <span className="w-px flex-1 bg-border" />}</div>
            <div className="min-w-0 flex-1">
              <RevisionRow r={head} group={g} current={head.rev === currentRev && !head.deleted} selected={selected === head.rev} who={who} onSelect={onSelect} />
              {rest.length > 0 && (
                <Collapsible open={isOpen} onOpenChange={(o) => toggle(g.rev, o)}>
                  <CollapsibleTrigger asChild>
                    <Button variant="ghost" size="sm" className="ml-1 h-7 gap-1 px-2 text-xs font-normal text-muted-foreground" data-testid="history-group-toggle">
                      <ChevronRight className={cn('size-3.5 transition-transform', isOpen && 'rotate-90')} />
                      {isOpen ? 'Hide' : 'Show'} {rest.length} earlier edit{rest.length === 1 ? '' : 's'}
                    </Button>
                  </CollapsibleTrigger>
                  <CollapsibleContent>
                    <ol className="mt-1 ml-3 space-y-0.5 border-l pl-2" aria-label={`Earlier edits by ${who(head)}`}>
                      {rest.map((r, j) => <li key={`${r.rev}-${j}`}><RevisionRow r={r} compact current={r.rev === currentRev && !r.deleted} selected={selected === r.rev} who={who} onSelect={onSelect} /></li>)}
                    </ol>
                  </CollapsibleContent>
                </Collapsible>
              )}
            </div>
          </li>
        )
      })}
    </ol>
  )
}

/** One revision in the timeline: kind, when, who; `group` (count > 1) adds the "N edits" summary to the newest revision of a group. */
function RevisionRow({ r, group, compact, current, selected, who, onSelect }: { r: Revision; group?: RevisionGroup; compact?: boolean; current: boolean; selected: boolean; who: (r: Pick<Revision, 'author' | 'agent'>) => string; onSelect: (r: Revision) => void }) {
  const many = group && group.count > 1
  return (
    <button type="button" data-testid="history-revision" data-kind={r.kind} data-rev={r.rev} disabled={r.deleted} onClick={() => onSelect(r)} aria-current={selected || undefined}
      className={cn('w-full min-w-0 rounded-lg text-left transition-colors enabled:hover:bg-accent disabled:cursor-default disabled:opacity-60 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none', compact ? 'px-2 py-1.5' : 'p-2', selected && 'bg-accent')}>
      {/* TES-748: lines that never wrap: "Current" sits at the end of the author line, so it keeps its place while "just now" grows. */}
      <div className="flex min-w-0 items-center gap-2">
        {!compact && <Badge variant="outline" className={cn('shrink-0', KIND_STYLE[r.kind])}><span className="capitalize">{r.kind}</span>{r.deleted ? ' · removed' : ''}</Badge>}
        <span className={cn('min-w-0 truncate', compact ? 'text-xs' : 'text-sm')} title={`${fullDate(r.createdAt)} · revision ${r.rev}`}>{compact ? new Date(r.createdAt).toLocaleString(DATE_LOCALE, { dateStyle: 'medium', timeStyle: 'medium' }) : ago(r.createdAt)}</span>
        {many && <span className="shrink-0 text-xs text-muted-foreground" data-testid="history-group-summary" title={`${fullDate(group.from)} – ${fullDate(group.to)}`}>{group.count} edits</span>}
        {compact && current && <Badge variant="secondary" className="ml-auto shrink-0">Current</Badge>}
      </div>
      {!compact && <div className="mt-1 flex min-w-0 items-center gap-2 text-xs text-muted-foreground"><span className="min-w-0 truncate">{who(r)}</span>
        {r.agent && <Badge variant="outline" className="shrink-0 gap-1 border-violet-500/30 text-violet-700 dark:text-violet-400"><Bot className="size-3" />{agentLabel(r.agent)}</Badge>}
        {current && <Badge variant="secondary" className="ml-auto shrink-0">Current</Badge>}</div>}
    </button>
  )
}

/** The selected revision next to the current document, field by field, with Restore. */
function Compare({ id, typeDef, rev, meta, currentRev, current, canWrite, who, onRestore, onRestorePart, onBack }: {
  id: string; typeDef: TypeDef; rev: string; meta: Revision | null; currentRev?: string; current: Doc; canWrite: boolean; who: (r: Pick<Revision, 'author' | 'agent'>) => string; onRestore: (rev: string) => void
  onRestorePart: (rev: string, part: RestorePart) => Promise<void>; onBack: () => void
}) {
  const p = useProject()
  const [onlyChanged, setOnlyChanged] = useState(true)
  const snap = useQuery({ queryKey: ['revision', p.pid, p.ds, id, rev], queryFn: () => p.papi.revision(p.ds, id, rev) })
  const rows = useMemo(() => (snap.data ? fieldDiff(snap.data as Record<string, unknown>, current as Record<string, unknown>, typeDef.fields.map((f) => f.name)) : []), [snap.data, current, typeDef])
  const changed = rows.filter((r) => r.changed).length
  const [restoring, setRestoring] = useState<string | null>(null)
  const restoreField = async (key: string, name: string) => {
    if (!(await confirmDialog({ title: `Restore “${name}”?`, description: 'This field takes its value from this revision in the draft. The other fields stay as they are, and nothing is published.', confirmLabel: 'Restore field' }))) return
    setRestoring(key)
    try { await onRestorePart(rev, { fields: [key] }) } finally { setRestoring(null) }
  }
  const at = meta?.createdAt ?? (snap.data?._updatedAt as string | undefined)
  const restore = async () => {
    if (await confirmDialog({ title: 'Restore this revision?', description: `The version from ${at ? fullDate(at) : 'this revision'} becomes the current draft. Nothing is published until you publish.`, confirmLabel: 'Restore' })) onRestore(rev)
  }
  const back = <Button variant="ghost" size="sm" className="-ml-1.5 @3xl/history:hidden" onClick={onBack}><ArrowLeft />All revisions</Button>
  if (snap.error) {
    const missing = snap.error instanceof ApiError && snap.error.status === 404
    return (
      <div className="space-y-4 p-4" data-testid="history-compare" data-state={missing ? 'not-found' : 'error'}>
        {back}
        {missing ? <EmptyState icon={SearchX} title="Revision not found">This document has no revision <span className="font-mono">{rev}</span>. It may have been removed by the history retention.</EmptyState>
          : <ErrorState size="compact" error={snap.error} onRetry={() => snap.refetch()} />}
      </div>
    )
  }
  if (snap.isLoading) return <div className="flex justify-center p-10" data-testid="history-compare" data-state="loading"><Loader2 className="size-5 animate-spin text-muted-foreground" aria-label="Loading the revision" /></div>
  const visible = rows.filter((d) => !onlyChanged || d.changed)
  const def = (key: string) => typeDef.fields.find((x) => x.name === key)
  return (
    <section className="space-y-4 p-3 sm:p-4" data-testid="history-compare" data-state="ready" aria-labelledby="history-compare-h">
      {back}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h3 id="history-compare-h" className="flex flex-wrap items-center gap-2 text-base font-semibold">
            Compare with current
            {meta && <Badge variant="outline" className={cn('capitalize', KIND_STYLE[meta.kind])}>{meta.kind}</Badge>}
            {rev === currentRev && <Badge variant="secondary">Current</Badge>}
          </h3>
          <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
            {at ? <span title={fullDate(at)}>{fullDate(at)}</span> : 'Revision'}{meta ? <> by <span className="text-foreground">{who(meta)}</span></> : null}
            {meta?.agent && <> · <Bot className="inline size-3.5" aria-hidden /> {agentLabel(meta.agent)}</>}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canWrite && <Button size="sm" onClick={restore} disabled={rev === currentRev} data-testid="history-restore"><RotateCcw />Restore this version</Button>}
          {/* TES-748: for developers, out of the way */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button size="icon-sm" variant="outline" aria-label="More revision actions" title="More revision actions" data-testid="history-more"><MoreHorizontal /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuItem onSelect={() => copy(JSON.stringify(snap.data, null, 2), 'JSON copied')} data-testid="history-copy-json"><Braces />Copy JSON</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => copy(rev, 'Revision id copied')}><Hash />Copy revision id<span className="ml-auto max-w-20 truncate font-mono text-xs text-muted-foreground">{rev.slice(0, 8)}</span></DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-y py-2">
        <p className="text-sm" data-testid="history-summary">{changed ? <><span className="font-medium">{changed} field{changed === 1 ? '' : 's'}</span> {changed === 1 ? 'differs' : 'differ'} from the current version</> : 'Identical to the current version'}</p>
        <Label className="flex items-center gap-2 text-xs font-normal"><Switch checked={onlyChanged} onCheckedChange={setOnlyChanged} />Only changed fields</Label>
      </div>
      {visible.length === 0 ? <p className="text-sm text-muted-foreground">No field changed. Turn off “Only changed fields” to see them all.</p> : (
        <ul className="space-y-3" aria-label="Fields">
          {visible.map((d) => {
            const name = fieldTitle(typeDef.fields.find((x) => x.name === d.key) ?? { name: d.key })
            return (
              <li key={d.key} className={cn('overflow-hidden rounded-lg border', d.changed && 'border-amber-500/40')} data-testid="history-field" data-field={d.key} data-changed={d.changed || undefined}>
                <div className={cn('flex min-h-9 items-center justify-between gap-2 px-3 py-1 text-xs font-medium', d.changed ? 'bg-amber-500/10' : 'bg-muted/40')}>
                  <span className="min-w-0 truncate">{name}</span>
                  <span className="flex shrink-0 items-center gap-1">
                    {d.changed && <Badge variant="outline" className="border-amber-500/40 text-[10px] text-amber-700 dark:text-amber-400">changed</Badge>}
                    {d.changed && canWrite && (
                      <Button variant="ghost" size="sm" className="h-7 gap-1 px-2 text-xs" disabled={restoring !== null} onClick={() => restoreField(d.key, name)} data-testid="history-restore-field">
                        {restoring === d.key ? <Loader2 className="size-3.5 animate-spin" /> : <RotateCcw className="size-3.5" />}Restore field
                      </Button>
                    )}
                  </span>
                </div>
                {d.changed && (isPortableText(d.before) || isPortableText(d.after)) ? (
                  <PtDiffView before={d.before} after={d.after} canRestore={canWrite} onRestoreBlock={(key) => onRestorePart(rev, { block: { field: d.key, key } })} />
                ) : d.changed ? (
                  <div className="grid divide-y @xl/history:grid-cols-2 @xl/history:divide-x @xl/history:divide-y-0">
                    <Side label="This revision" tone="bg-destructive/5"><Value v={d.before} field={def(d.key)} /></Side>
                    <Side label="Current" tone="bg-emerald-500/5"><Value v={d.after} field={def(d.key)} /></Side>
                  </div>
                ) : <div className="px-3 py-2"><Value v={d.before} field={def(d.key)} muted /></div>}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

function Side({ label, tone, children }: { label: string; tone: string; children: ReactNode }) {
  return <div className={cn('min-w-0', tone)}><div className="px-3 pt-2 text-[10px] font-medium tracking-wide text-muted-foreground uppercase">{label}</div><div className="px-3 pt-1 pb-2">{children}</div></div>
}

/** A field value, read-only: text as text, other values as a JSON tree; empty when missing. */
function Value({ v, muted, field }: { v: unknown; muted?: boolean; field?: FieldDef }) {
  if (v === undefined || v === null || v === '') return <span className="text-xs text-muted-foreground italic">Empty</span>
  // TES-748: a date or a date and time reads like the Studio's other dates; the stored value is on hover.
  if (typeof v === 'string' && (field?.type === 'datetime' || field?.type === 'date') && !Number.isNaN(Date.parse(v))) {
    const text = field.type === 'date' && /^\d{4}-\d{2}-\d{2}$/.test(v)
      ? new Date(`${v}T12:00:00Z`).toLocaleDateString(DATE_LOCALE, { dateStyle: 'medium', timeZone: 'UTC' }) : fullDate(v)
    return <p className={cn('text-sm', muted && 'text-muted-foreground')} title={v}>{text}</p>
  }
  if (typeof v === 'string') return <p className={cn('max-h-64 overflow-auto text-sm whitespace-pre-wrap [overflow-wrap:anywhere]', muted && 'text-muted-foreground')}>{v}</p>
  if (typeof v !== 'object') return <span className={cn('font-mono text-xs', muted && 'text-muted-foreground')}>{String(v)}</span>
  return <div className="-ml-1 max-h-72 overflow-auto"><JsonTree value={v} openDepth={1} /></div>
}
