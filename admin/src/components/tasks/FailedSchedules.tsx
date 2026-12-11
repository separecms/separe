// TES-528: single-document schedules that failed (task kind schedule_failed). The person who scheduled one sees it as
// theirs; anyone who may publish the document's type cancels it here, or moves it in the calendar to run it again.
import { useState } from 'react'
import { Link } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CalendarClock, CalendarX2, Loader2, SearchX, X } from 'lucide-react'
import { TaskTabHeader, matchesSearch, useTaskTabView } from './TaskTabHeader'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { tasksApi, taskKeys, type Task } from '@/lib/tasks'
import { docPath } from '@/lib/links'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { EmptyState, ErrorState } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { toastError } from '@/lib/toast'
import { TimeAgo } from '@/components/app/TimeAgo'
import { PeekButton, peekAttrs } from '@/components/app/PeekHost' // TES-788
import { DelegateButton } from '@/components/ai/agents/CustomAgents' // TES-772

export function FailedSchedules() {
  const p = useProject()
  const qc = useQueryClient()
  const [mine, setMine] = useState(false)
  const q = useQuery({ queryKey: [...taskKeys.all(p.pid), 'schedule_failed', mine], queryFn: () => tasksApi(p.pid).list({ kind: ['schedule_failed'], status: 'open', mine, limit: 500 }), refetchInterval: 30_000 })
  const [busy, setBusy] = useState<string | null>(null)
  const cancel = async (t: Task) => {
    if (!(await confirmDialog({ title: 'Cancel this schedule?', description: `${t.document?.title ?? 'The document'} stays as it is. Schedule it again from the document when it is ready.`, confirmLabel: 'Cancel schedule', destructive: true }))) return
    setBusy(t.id)
    try {
      await tasksApi(p.pid).decide(t.id, 'reject')
      toast.success('Schedule cancelled')
      qc.invalidateQueries({ queryKey: taskKeys.all(p.pid) })
    } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  const calendarOn = p.moduleOn('calendar')
  const view = useTaskTabView() // TES-796: the tab's list header
  const shown = (q.data?.tasks ?? []).filter((t) => matchesSearch(view.q, t.title, t.summary, t.document?.title, t.requestedBy?.label))
  return (
    <div className="space-y-3" data-testid="failed-schedules">
      <TaskTabHeader id="tasks-schedules" view={view} noun="failed schedule" count={q.isLoading ? undefined : shown.length} placeholder="Search document, error, who scheduled…"
        refresh={{ onRefresh: () => { void q.refetch() }, fetching: q.isFetching }}
        intro="Scheduled publishes and unpublishes that could not run. Fix the document, then move the schedule or cancel it."
        show={(
          <ToggleGroup type="single" size="sm" variant="outline" value={mine ? 'mine' : 'all'} onValueChange={(v) => v && setMine(v === 'mine')} aria-label="Show">
            <ToggleGroupItem value="all" className="px-3 text-xs">All</ToggleGroupItem>
            <ToggleGroupItem value="mine" className="px-3 text-xs">Scheduled by me</ToggleGroupItem>
          </ToggleGroup>
        )} />
      {q.error ? <ErrorState size="compact" error={q.error} onRetry={() => q.refetch()} />
        : q.isLoading ? <div className="space-y-2">{[0, 1].map((i) => <Skeleton key={i} className="h-20 rounded-lg" />)}</div>
        : !shown.length && view.q ? <EmptyState icon={SearchX} title="Nothing matches the search" action={<Button size="sm" variant="outline" onClick={() => view.clearAll()}>Clear the search</Button>}>Try other words.</EmptyState>
        : !shown.length ? (
          <EmptyState icon={CalendarClock} title="No failed schedules" variant="card">
            When a scheduled publish or unpublish cannot run, for example because the document no longer validates, it waits here for the person who scheduled it.
          </EmptyState>
        ) : (
          <ul className="space-y-2">
            {shown.map((t) => { const peek = t.document?.type && t.document.dataset === p.ds ? { id: t.document.id, type: t.document.type, title: t.document.title, href: docPath(p.to, t.document.type, t.document.id) } : null; return (
              <li key={t.id} className="rounded-lg border bg-card" {...(peek ? peekAttrs(peek) : {})}>{/* TES-788: Space or the eye peeks at the document */}
                <div className="flex flex-col gap-3 p-3 sm:flex-row sm:items-start">
                  <div className="flex size-8 shrink-0 items-center justify-center rounded-md border bg-muted"><CalendarX2 className="size-4" aria-hidden /></div>
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {t.document?.type ? <Link className="min-w-0 truncate text-sm font-medium hover:underline" to={docPath(p.to, t.document.type, t.document.id)}>{t.title}</Link> : <span className="min-w-0 truncate text-sm font-medium">{t.title}</span>}
                      {(t.details as { mine?: boolean }).mine && <Badge variant="outline" className="h-5 text-[11px] font-normal">Yours</Badge>}
                    </div>
                    <p className="text-xs break-words text-destructive">{t.summary}</p>
                    <p className="text-xs text-muted-foreground">Scheduled by {t.requestedBy?.label ?? 'someone'} · failed <TimeAgo date={t.createdAt} /></p>
                  </div>
                  <div className="flex shrink-0 flex-wrap gap-2">
                    {peek && <PeekButton target={peek} />}
                    {t.document?.id && <DelegateButton documents={[{ id: t.document.id, title: t.document.title ?? '' }]} initialTask={`Fix this document so its scheduled change can run. What failed: ${t.summary ?? t.title}\n`} />}
                    {calendarOn && <Button size="sm" variant="outline" asChild><Link to={p.to('calendar')}><CalendarClock />Calendar</Link></Button>}
                    {t.canDecide && <Button size="sm" variant="outline" disabled={!!busy} onClick={() => cancel(t)} data-testid="failed-schedule-cancel">{busy === t.id ? <Loader2 className="animate-spin" /> : <X />}Cancel schedule</Button>}
                  </div>
                </div>
              </li>
            ) })}
          </ul>
        )}
    </div>
  )
}
