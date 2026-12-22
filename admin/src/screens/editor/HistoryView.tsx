// A document's History, as a full-width view of the editor (it was a sheet). The URL holds it:
// ?history=revisions (the timeline, with the newest revision open), ?history=<rev> (that revision) or ?history=activity
// (the document's events from the activity log), so a reload or a shared link opens the same view; ?against=current
// compares with the current version instead of the version before. The desk collapses its other panes while it is open
// (Desk.tsx). The timeline is HistoryTimeline.tsx, the open revision HistoryRevision.tsx (TES-950).
import { useEffect, useMemo } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { useSearchParams } from '@/lib/search-params'
import { useQuery } from '@tanstack/react-query'
import { History } from 'lucide-react'
import { useAutomations } from '@/lib/automations'
import { HISTORY_LIMIT, historyEntries, writerOf, type Revision, type Writer } from '@/lib/history'
import { useProject } from '@/lib/project'
import { qk, useProjectMembers } from '@/lib/queries'
import type { Doc, TypeDef } from '@/lib/types'
import { BackButton } from '@/components/app/BackButton'
import { ClipText } from '@/components/app/ClipTip'
import { EmptyState } from '@/components/app/common'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { cn } from '@/lib/utils'
import { DocumentActivity } from '@/screens/activity/DocumentActivity'
import { HistoryTimeline } from './HistoryTimeline'
import { HistoryRevision } from './HistoryRevision'

/** The editor's ?history parameter. */
export const HISTORY_PARAM = 'history'
export const HISTORY_REVISIONS = 'revisions'
export const HISTORY_ACTIVITY = 'activity'
/** ?against=current: compare with the current version (default: with the version before). */
const AGAINST_PARAM = 'against'

/** TES-482 (N4): what part of a revision to restore into the draft: some top-level fields, or one block of a rich-text field. */
export type RestorePart = { fields: string[] } | { block: { field: string; key: string } }
export type WhoOf = (r: Pick<Revision, 'author' | 'agent'>) => Writer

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
  const setParam = (name: string, v: string | null) => setSp((cur) => { const n = new URLSearchParams(cur); if (v === null) n.delete(name); else n.set(name, v); return n }, { replace: true })
  const open = (rev: string) => setParam(HISTORY_PARAM, rev)
  const closeTo = useMemo(() => { const n = new URLSearchParams(sp); n.delete(HISTORY_PARAM); n.delete(AGAINST_PARAM); return { pathname, search: n.toString() ? `?${n}` : '' } }, [sp, pathname])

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
  const entries = useMemo(() => historyEntries(revs.data ?? []), [revs.data])
  const members = useProjectMembers(p.pid)
  const automated = entries.some((e) => e.head.agent?.via === 'automation')
  const automations = useAutomations(p.pid, automated && p.moduleOn('automations') && p.can('automations:read'))
  const who = useMemo<WhoOf>(() => { const titles = new Map((automations.data ?? []).map((a) => [a.id, a.title])); return (r) => writerOf(r, members.data, titles) }, [members.data, automations.data])

  // Nothing picked: the newest revision that holds content is open next to the timeline.
  const shown = selected ?? entries.find((e) => !e.head.deleted)?.head.rev ?? null
  const entry = entries.find((e) => e.head.rev === shown) ?? null
  const single = entry ? null : entries.flatMap((e) => e.rest).find((r) => r.rev === shown) ?? null
  const picked = entry ?? (single && { head: single, rest: [], from: single.createdAt, to: single.createdAt, previous: single.previous ?? null })
  const timeOf = useMemo(() => new Map(entries.flatMap((e) => [e.head, ...e.rest]).filter((r) => !r.deleted).map((r) => [r.rev, r.createdAt])), [entries])

  return (
    <div className="@container/history flex h-full min-w-0 flex-col" data-testid="history-view" data-tab={tab} data-selected={shown ?? undefined}>
      <header className="flex min-h-14 shrink-0 items-center gap-3 border-b px-4 py-1.5">
        <BackButton to={closeTo} label="Back to the document" className="-ml-2 shrink-0" data-testid="history-back"><span className="hidden @2xl/history:inline">Back to the document</span></BackButton>
        <div className="min-w-0 flex-1 border-l pl-3">
          <h2 className="min-w-0 text-sm font-semibold"><ClipText>{title || 'Untitled'}</ClipText></h2>
          <p className="truncate text-xs text-muted-foreground">History of this {(typeDef.title ?? typeDef.name).toLowerCase()}</p>
        </div>
        <Tabs value={tab} onValueChange={(v) => setParam(HISTORY_PARAM, v === 'activity' ? HISTORY_ACTIVITY : HISTORY_REVISIONS)} className="shrink-0">
          <TabsList variant="segmented" aria-label="History views">
            <TabsTrigger value="revisions" data-testid="history-tab-revisions">Revisions</TabsTrigger>
            <TabsTrigger value="activity" data-testid="history-tab-activity">Activity</TabsTrigger>
          </TabsList>
        </Tabs>
      </header>
      {tab === 'activity' ? (
        <div className="min-h-0 flex-1 overflow-y-auto"><div className="mx-auto w-full max-w-4xl">
          <p className="px-4 pt-4 text-sm text-muted-foreground">Who changed this document, when, and through what. Choose Diff on a row to see what it changed.</p>
          <DocumentActivity id={id} onRevision={open} />
        </div></div>
      ) : (
        <div className="grid min-h-0 flex-1 @2xl/history:grid-cols-[18rem_minmax(0,1fr)] @5xl/history:grid-cols-[21rem_minmax(0,1fr)]">
          <nav aria-label="Revisions" className={cn('min-h-0 overflow-y-auto @2xl/history:border-r', selected && '@max-2xl/history:hidden')} data-testid="history-timeline">
            <HistoryTimeline id={id} revs={revs} entries={entries} fields={typeDef.fields} createdAt={current._createdAt} currentRev={currentRev} selected={shown} who={who} onSelect={open} full={timeOf.size >= HISTORY_LIMIT} />
          </nav>
          <div className={cn('min-h-0 min-w-0', !selected && '@max-2xl/history:hidden')}>
            {shown
              ? <HistoryRevision key={shown} id={id} typeDef={typeDef} rev={shown} entry={picked} listed={!revs.isLoading} timeOf={timeOf} currentRev={currentRev} current={current} canWrite={canWrite} who={who}
                  against={sp.get(AGAINST_PARAM) === 'current' ? 'current' : 'before'} onAgainst={(v) => setParam(AGAINST_PARAM, v === 'current' ? 'current' : null)}
                  onOpen={open} onRestore={onRestore} onRestorePart={onRestorePart} onBack={() => setParam(HISTORY_PARAM, HISTORY_REVISIONS)} />
              : revs.data ? <EmptyState className="h-full" icon={History} title="Nothing to compare yet">Every change of this document will be listed here, with what it changed.</EmptyState> : null}
          </div>
        </div>
      )}
    </div>
  )
}
