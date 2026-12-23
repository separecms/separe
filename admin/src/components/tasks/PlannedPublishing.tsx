// Planned publishing that needs a person, a view of All tasks. TES-981: what was held back at its time, because whoever
// planned it may not publish it (kind publish_waiting): publish it now, plan it again (whoever does is its planner from
// then on) or cancel the plan. TES-528: schedules of single documents that failed (kind schedule_failed): anyone who may
// publish the document's type cancels one here, or moves it in the calendar to run it again.
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CalendarClock, CalendarX2, CircleOff, Loader2, Upload, X } from 'lucide-react'
import { TaskTabHeader, matchesSearch, useTaskTabView } from './TaskTabHeader'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { tasksApi, taskKeys, type Task } from '@/lib/tasks'
import { formatInZone, invalidateReleases, type Waiting } from '@/lib/releases'
import { calendarApi, invalidateCalendar } from '@/lib/calendar'
import { refreshInbox } from '@/lib/inbox'
import { docPath } from '@/lib/links'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { EmptyState, NoMatches, ErrorState } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { toastError } from '@/lib/toast'
import { TimeAgo } from '@/components/app/TimeAgo'
import { PeekButton, peekAttrs } from '@/components/app/PeekHost' // TES-788
import { DelegateButton } from '@/components/ai/agents/CustomAgents' // TES-772
import { ScheduleDialog } from '@/components/releases/ReleaseDialogs'

/** The details of a publish_waiting task (server: src/releases/waiting-tasks.ts). */
export interface WaitingDetails {
  target: 'schedule' | 'release'; releaseId?: string; scheduleId?: string; dataset: string; action: 'publish' | 'unpublish'
  plannedFor: string; timezone: string | null; waiting: Waiting; typeTitle?: string | null
  /** A release: its documents the caller sees, and how many they do not. */
  documents?: number; hidden?: number
  rev?: string; calendarEntry: string; mine: boolean
}
const waitingOf = (t: Task) => t.details as unknown as WaitingDetails
const many = (n: number) => `${n.toLocaleString()} document${n === 1 ? '' : 's'}`

export function PlannedPublishing() {
  const p = useProject()
  const [mine, setMine] = useState(false)
  const q = useQuery({ queryKey: [...taskKeys.all(p.pid), 'planned'], queryFn: () => tasksApi(p.pid).list({ kind: ['publish_waiting', 'schedule_failed'], status: 'open', limit: 500 }), refetchInterval: 30_000 })
  const view = useTaskTabView() // TES-796: the tab's list header
  const shown = (q.data?.tasks ?? []).filter((t) => (!mine || (t.details as { mine?: boolean }).mine) && matchesSearch(view.q, t.title, t.summary, t.document?.title, t.requestedBy?.label))
  const waiting = shown.filter((t) => t.kind === 'publish_waiting'), failed = shown.filter((t) => t.kind === 'schedule_failed')
  return (
    <div className="space-y-3" data-testid="planned-publishing">
      <TaskTabHeader id="tasks-schedules" view={view} noun="plan" count={q.isLoading ? undefined : shown.length} placeholder="Search document, release, who planned…"
        refresh={{ onRefresh: () => { void q.refetch() }, fetching: q.isFetching }}
        intro="Planned publishing that did not happen at its time. Nothing here runs by itself."
        show={(
          <ToggleGroup type="single" size="sm" variant="outline" value={mine ? 'mine' : 'all'} onValueChange={(v) => v && setMine(v === 'mine')} aria-label="Show">
            <ToggleGroupItem value="all" className="px-3 text-xs">All</ToggleGroupItem>
            <ToggleGroupItem value="mine" className="px-3 text-xs">Planned by me</ToggleGroupItem>
          </ToggleGroup>
        )} />
      {q.error ? <ErrorState size="compact" error={q.error} onRetry={() => q.refetch()} />
        : q.isLoading ? <div className="space-y-2" aria-busy="true">{[0, 1].map((i) => <Skeleton key={i} className="h-20 rounded-lg" />)}</div>
        : !shown.length && view.q ? <NoMatches query={view.q} onClear={() => view.clearAll()} />
        : !shown.length ? (
          <EmptyState icon={CalendarClock} title={mine ? 'Nothing you planned waits' : 'Everything ran as planned'} variant="card">
            When something planned is not published at its time, because whoever planned it may not publish it or because the document has errors, it waits here.
          </EmptyState>
        ) : (
          <div className="space-y-6">
            {waiting.length > 0 && <Group id="planned-waiting" title="Planned by somebody who may no longer publish this" text="Decide what happens with it. Whoever plans it again is responsible for it from then on.">{waiting.map((t) => <WaitingRow key={t.id} t={t} />)}</Group>}
            {failed.length > 0 && <Group id="planned-failed" title="Could not be published" text="Fix the document, then move it in the calendar or cancel it.">{failed.map((t) => <FailedRow key={t.id} t={t} />)}</Group>}
          </div>
        )}
    </div>
  )
}

function Group({ id, title, text, children }: { id: string; title: string; text: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="space-y-2" data-testid={id}>
      <div>
        <h2 id={id} className="text-sm font-medium">{title}</h2>
        <p className="text-xs text-muted-foreground">{text}</p>
      </div>
      <ul className="space-y-2">{children}</ul>
    </section>
  )
}

/** One plan that waits, with its three decisions. They run with the right of the person who decides. */
function WaitingRow({ t }: { t: Task }) {
  const p = useProject()
  const qc = useQueryClient()
  const d = waitingOf(t)
  const [busy, setBusy] = useState<'publish' | 'cancel' | null>(null)
  const [again, setAgain] = useState(false)
  const release = d.target === 'release'
  const down = d.action === 'unpublish'
  const here = d.dataset === p.ds
  const href = !here ? null : release ? p.to('releases', d.releaseId!) : t.document?.type ? docPath(p.to, t.document.type, t.document.id) : null
  const peek = here && t.document?.type ? { id: t.document.id, type: t.document.type, title: t.document.title, href: href! } : null
  const refresh = () => { refreshInbox(qc, p.pid); invalidateReleases(qc, p.pid, d.dataset); invalidateCalendar(qc, p.pid, d.dataset); void qc.invalidateQueries({ queryKey: ['docs', p.pid] }) }
  const decide = async (decision: 'publish' | 'cancel') => {
    const ask = decision === 'publish'
      ? { title: down ? `Unpublish “${t.title}” now?` : `Publish “${t.title}” now?`, description: release ? (d.documents === 1 ? 'Its document goes live now, in your name.' : `All ${many(d.documents ?? 0)} go live at once, in your name. If one fails, nothing is published.`) : down ? 'It leaves the website now, in your name. The content stays as a draft.' : 'The draft goes live now, as it is, in your name.', confirmLabel: down ? 'Unpublish now' : 'Publish now' }
      : { title: 'Cancel this plan?', description: release ? 'Nothing is published. The release stays open with its documents.' : down ? 'The document stays published.' : 'Nothing is published. The draft stays as it is.', confirmLabel: 'Cancel the plan', cancelLabel: 'Keep it waiting', destructive: true }
    if (!(await confirmDialog(ask))) return
    setBusy(decision)
    try {
      await tasksApi(p.pid).decide(t.id, decision, d.rev ? { rev: d.rev } : {})
      toast.success(decision === 'cancel' ? 'Plan cancelled' : `${down ? 'Unpublished' : 'Published'} “${t.title}”`)
    } catch (e) { toastError(e) } finally { setBusy(null); refresh() }
  }
  return (
    <li className="rounded-lg border bg-card" data-testid="waiting-plan" data-id={t.id} {...(peek ? peekAttrs(peek) : {})}>
      <div className="flex flex-col gap-3 p-3 sm:flex-row sm:items-start">
        <div className="flex size-8 shrink-0 items-center justify-center rounded-md border bg-muted">{down ? <CircleOff className="size-4" aria-hidden /> : <CalendarClock className="size-4" aria-hidden />}</div>
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex min-w-0 items-center gap-2">
            {href ? <Link className="min-w-0 truncate text-sm font-medium hover:underline" to={href}>{t.title}</Link> : <span className="min-w-0 truncate text-sm font-medium">{t.title}</span>}
            <Badge variant="secondary" className="h-5 shrink-0 text-[11px] font-normal">{release ? 'Release' : d.typeTitle ?? 'Document'}</Badge>
            {down && <Badge variant="outline" className="h-5 shrink-0 text-[11px] font-normal">Unpublish</Badge>}
          </div>
          <p className="text-xs break-words" data-testid="waiting-plan-why">{d.waiting.message}.</p>
          <p className="text-xs text-muted-foreground">
            {t.requestedBy ? `Planned by ${d.mine ? 'you' : t.requestedBy.label}` : 'Planned'} for {formatInZone(d.plannedFor, d.timezone)}
            {release && ` · ${many(d.documents ?? 0)}`}{d.hidden ? `, and ${d.hidden} you cannot see` : ''}
          </p>
        </div>
        {t.canDecide ? (
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {peek && <PeekButton target={peek} />}
            <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => void decide('cancel')} data-testid="waiting-plan-cancel">{busy === 'cancel' ? <Loader2 className="animate-spin" /> : <X />}Cancel</Button>
            <Button size="sm" variant="outline" disabled={!!busy} onClick={() => setAgain(true)} data-testid="waiting-plan-again"><CalendarClock />Plan again</Button>
            <Button size="sm" disabled={!!busy || !t.publish?.canDecide} onClick={() => void decide('publish')} data-testid="waiting-plan-publish">{busy === 'publish' ? <Loader2 className="animate-spin" /> : down ? <CircleOff /> : <Upload />}{down ? 'Unpublish now' : 'Publish now'}</Button>
          </div>
        ) : <p className="text-xs text-muted-foreground sm:max-w-56 sm:text-right" data-testid="waiting-plan-why-not">{d.hidden ? 'Somebody who sees every document of the release and may publish it decides.' : 'Somebody who may publish it decides.'}</p>}
      </div>
      {again && (
        <ScheduleDialog open onOpenChange={setAgain} title={`Plan “${t.title}” again`} initialZone={d.timezone} submitLabel="Plan it" takesDown={down}
          description="It runs at this time with your right to publish it."
          onSubmit={async (iso, zone) => {
            await calendarApi(p.pid, d.dataset).move(d.calendarEntry, iso, zone)
            toast.success('Planned again', { description: `${t.title}, ${formatInZone(iso, zone)}` })
            refresh()
          }} />
      )}
    </li>
  )
}

function FailedRow({ t }: { t: Task }) {
  const p = useProject()
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const cancel = async () => {
    if (!(await confirmDialog({ title: 'Cancel this schedule?', description: `${t.document?.title ?? 'The document'} stays as it is. Schedule it again from the document when it is ready.`, confirmLabel: 'Cancel schedule', destructive: true }))) return
    setBusy(true)
    try {
      await tasksApi(p.pid).decide(t.id, 'reject')
      toast.success('Schedule cancelled')
      refreshInbox(qc, p.pid)
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  const peek = t.document?.type && t.document.dataset === p.ds ? { id: t.document.id, type: t.document.type, title: t.document.title, href: docPath(p.to, t.document.type, t.document.id) } : null
  return (
    <li className="rounded-lg border bg-card" data-testid="failed-schedule" {...(peek ? peekAttrs(peek) : {})}>{/* TES-788: Space or the eye peeks at the document */}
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
          {p.can('content:read') && <Button size="sm" variant="outline" asChild><Link to={p.to('calendar')}><CalendarClock />Calendar</Link></Button>}
          {t.canDecide && <Button size="sm" variant="outline" disabled={busy} onClick={() => void cancel()} data-testid="failed-schedule-cancel">{busy ? <Loader2 className="animate-spin" /> : <X />}Cancel schedule</Button>}
        </div>
      </div>
    </li>
  )
}
