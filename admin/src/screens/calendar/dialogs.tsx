// TES-501: the calendar's dialogs: move an entry to a day and time (the keyboard path next to dragging), plan a draft
// on a day, and the private iCal feeds of this person in this project (listed and revoked here; TES-517 C11).
import { DateTimeInput } from '@/components/app/DateTimeInput'
import { TimeAgo } from '@/components/app/TimeAgo'
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CalendarPlus, Loader2, Rss, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { ago, zoneName } from '@/lib/time'
import { utcToZoned } from '@/lib/releases'
import { toastError } from '@/lib/toast'
import {
  KIND_LABEL, calendarApi, calendarKeys, dayLabel, filterCount, revokeFeed,
  type CalendarEntry, type CalendarFeed, type CalendarFilter, type PlanningType,
} from '@/lib/calendar'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Checkbox } from '@/components/ui/checkbox'
import { Skeleton } from '@/components/ui/skeleton'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { CopyButton, EmptyState, ErrorState, SecretOnce } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { LocaleLabel } from '@/components/i18n/LocalePicker'

/** Pick a day (and a time, unless the entry is a whole day) for an entry. Submits a day or a local "YYYY-MM-DDTHH:mm". */
export function MoveDialog({ entry, timezone, onOpenChange, onMove }: { entry: CalendarEntry | null; timezone: string; onOpenChange: (open: boolean) => void; onMove: (entry: CalendarEntry, to: string) => Promise<boolean> }) {
  const [date, setDate] = useState('')
  const [time, setTime] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!entry) return
    const z = utcToZoned(entry.at, timezone)
    setDate(entry.date)
    setTime(entry.allDay ? '' : z.time)
  }, [entry, timezone])
  const timed = !!entry && !entry.allDay
  const to = timed && time ? `${date}T${time}` : date
  const submit = async () => {
    if (!entry || !date) return
    setBusy(true)
    try { if (await onMove(entry, to)) onOpenChange(false) } finally { setBusy(false) }
  }
  return (
    <Dialog open={!!entry} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md" data-testid="calendar-move-dialog">
        <form onSubmit={(e) => { e.preventDefault(); submit() }} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Move to another day</DialogTitle>
            <DialogDescription>{entry ? <>{KIND_LABEL[entry.kind]}: <span className="font-medium text-foreground">{entry.title}</span></> : null}</DialogDescription>
          </DialogHeader>
          <div className={timed ? 'grid grid-cols-2 gap-3' : ''}>
            <div className="space-y-1.5"><Label htmlFor="calendar-move-date">Date</Label><DateTimeInput id="calendar-move-date" dateClassName="w-full" value={date} onChange={setDate} required /></div>
            {timed && <div className="space-y-1.5"><Label htmlFor="calendar-move-time">Time</Label><DateTimeInput kind="time" id="calendar-move-time" className="w-full" value={time} onChange={setTime} required /></div>}
          </div>
          <p className="text-xs text-muted-foreground">{timed ? `Times are in ${zoneName(timezone)}.` : 'This entry is a whole day (its date field has no time).'}</p>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={busy || !date || (timed && !time)} data-testid="calendar-move-submit">{busy && <Loader2 className="animate-spin" />}Move</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** A new draft of a chosen type with its planned date on this day. */
export function PlanDialog({ date, planning, timezone, onOpenChange, onPlanned }: { date: string | null; planning: PlanningType[]; timezone: string; onOpenChange: (open: boolean) => void; onPlanned: (id: string, type: string, open: boolean) => void }) {
  const p = useProject()
  const [day, setDay] = useState('')
  const [type, setType] = useState('')
  const [title, setTitle] = useState('')
  const [lang, setLang] = useState('')
  const [busy, setBusy] = useState<'create' | 'open' | null>(null)
  useEffect(() => { if (date) { setDay(date); setTitle(''); setType((t) => (planning.some((x) => x.type === t) ? t : planning[0]?.type ?? '')) } }, [date]) // eslint-disable-line react-hooks/exhaustive-deps
  const def = p.schema.types.find((t) => t.name === type)
  const perLanguage = def?.i18n === 'document' && p.locales.length > 1
  const submit = async (open: boolean) => {
    if (!type || !day) return
    setBusy(open ? 'open' : 'create')
    try {
      const r = await calendarApi(p.pid, p.ds).plan({ type, date: day, title: title.trim() || undefined, lang: perLanguage ? lang || p.defaultLocale : undefined, timezone })
      if (r.documentId) onPlanned(r.documentId, r.type, open)
      onOpenChange(false)
    } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  return (
    <Dialog open={!!date} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md" data-testid="calendar-plan-dialog">
        <form onSubmit={(e) => { e.preventDefault(); submit(false) }} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Plan a draft</DialogTitle>
            <DialogDescription>{day ? `A new draft with its planned date on ${dayLabel(day)}.` : 'A new draft with a planned date.'}</DialogDescription>
          </DialogHeader>
          {!planning.length ? (
            <EmptyState icon={CalendarPlus} title="No type can be planned yet" variant="card" size="compact" data-testid="calendar-plan-none">
              A type needs a date field for its plan: its planned date, or its publish date.
              {p.can('schema:write') ? <> Set one in <Link className="underline underline-offset-2" to={p.to('schema')}>Schema</Link> → the type → Publishing.</> : ' Ask a project admin to set one in the schema.'}
            </EmptyState>
          ) : (<>
            <div className="space-y-1.5">
              <Label htmlFor="calendar-plan-type">Type</Label>
              <Select value={type} onValueChange={setType}>
                <SelectTrigger id="calendar-plan-type" className="w-full" data-testid="calendar-plan-type"><SelectValue placeholder="Choose a type" /></SelectTrigger>
                <SelectContent>{planning.map((t) => <SelectItem key={t.type} value={t.type}>{t.title}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5"><Label htmlFor="calendar-plan-title">Title</Label><Input id="calendar-plan-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Working title" autoFocus maxLength={200} data-testid="calendar-plan-title" /></div>
            <div className={perLanguage ? 'grid grid-cols-2 gap-3' : ''}>
              <div className="space-y-1.5"><Label htmlFor="calendar-plan-date">Planned for</Label><DateTimeInput id="calendar-plan-date" dateClassName="w-full" value={day} onChange={setDay} required /></div>
              {perLanguage && (
                <div className="space-y-1.5">
                  <Label htmlFor="calendar-plan-lang">Language</Label>
                  <Select value={lang || p.defaultLocale} onValueChange={setLang}>
                    <SelectTrigger id="calendar-plan-lang" className="w-full"><SelectValue /></SelectTrigger>
                    <SelectContent>{p.locales.map((l) => <SelectItem key={l.id} value={l.id}><LocaleLabel locale={l} /></SelectItem>)}</SelectContent>
                  </Select>
                </div>
              )}
            </div>
          </>)}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>{planning.length ? 'Cancel' : 'Close'}</Button>
            {planning.length > 0 && <>
              <Button type="button" variant="outline" disabled={!!busy || !type || !day} onClick={() => submit(true)} data-testid="calendar-plan-open">{busy === 'open' && <Loader2 className="animate-spin" />}Create and open</Button>
              <Button type="submit" disabled={!!busy || !type || !day} data-testid="calendar-plan-submit">{busy === 'create' && <Loader2 className="animate-spin" />}Create draft</Button>
            </>}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** This person's private iCal feeds of the project: make one (the address is shown once) and revoke. */
export function FeedDialog({ open, onOpenChange, filter }: { open: boolean; onOpenChange: (open: boolean) => void; filter: CalendarFilter }) {
  const p = useProject()
  const qc = useQueryClient()
  const capi = calendarApi(p.pid, p.ds)
  const q = useQuery({ queryKey: calendarKeys.feeds(p.pid), queryFn: () => capi.feeds(), enabled: open, retry: false })
  const [name, setName] = useState('')
  const [filtered, setFiltered] = useState(false)
  const [made, setMade] = useState<{ url: string; name: string } | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (open) { setMade(null); setName(''); setFiltered(false) } }, [open])
  const n = filterCount(filter)
  const refresh = () => qc.invalidateQueries({ queryKey: calendarKeys.feeds(p.pid) })
  const create = async () => {
    setBusy(true)
    try {
      const r = await capi.createFeed({ name: name.trim() || undefined, filter: filtered ? filter : undefined })
      setMade({ url: r.url, name: r.feed.name })
      // Show the new feed at once; the refetch behind it only confirms the list.
      qc.setQueryData<CalendarFeed[]>(calendarKeys.feeds(p.pid), (cur) => [...(cur ?? []).filter((f) => f.id !== r.feed.id), r.feed])
      refresh()
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  const revoke = async (id: string, label: string) => {
    if (!await confirmDialog({ title: `Revoke “${label}”?`, description: 'Calendar apps that subscribe to its address stop getting updates at once. This cannot be undone; make a new feed to subscribe again.', confirmLabel: 'Revoke', destructive: true })) return
    try { await revokeFeed(id); refresh(); toast.success('Feed revoked') } catch (e) { toastError(e) }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg" data-testid="calendar-feed-dialog">
        <DialogHeader>
          <DialogTitle>Subscribe in a calendar app</DialogTitle>
          <DialogDescription>A private, read-only address (iCal) for Google Calendar, Apple Calendar or Outlook. It shows what you may read here, and stops working when you revoke it.</DialogDescription>
        </DialogHeader>
        {made ? (
          <div className="space-y-3" data-testid="calendar-feed-made">
            <SecretOnce title={null} description={<>Copy the address of <span className="font-medium text-foreground">{made.name}</span> now. It is shown only once, and anyone who has it can read this calendar as you.</>} />
            <div className="flex items-center gap-2">
              <Input readOnly value={made.url} aria-label="Feed address" className="font-mono text-xs" onFocus={(e) => e.currentTarget.select()} data-testid="calendar-feed-url" />
              <CopyButton text={made.url} />
            </div>
            <p className="text-xs text-muted-foreground">In the calendar app choose “Add calendar from URL” (or “Subscribe”) and paste it. Apps refresh on their own schedule, usually within a few hours.</p>
          </div>
        ) : (
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); create() }}>
            <div className="space-y-1.5"><Label htmlFor="calendar-feed-name">Name</Label><Input id="calendar-feed-name" value={name} onChange={(e) => setName(e.target.value)} placeholder={`${p.project.name} calendar`} maxLength={80} data-testid="calendar-feed-name" /></div>
            {n > 0 && (
              <label className="flex items-start gap-2.5 text-sm">
                <Checkbox checked={filtered} onCheckedChange={(v) => setFiltered(v === true)} className="mt-0.5" />
                <span><span className="font-medium">Only what the current filters show</span><span className="block text-xs text-muted-foreground">Off: the whole calendar of this dataset.</span></span>
              </label>
            )}
            <Button type="submit" disabled={busy} data-testid="calendar-feed-create">{busy ? <Loader2 className="animate-spin" /> : <CalendarPlus />}Create feed address</Button>
          </form>
        )}
        <div className="space-y-2 border-t pt-4">
          <h3 className="text-sm font-medium">Your feeds in this project</h3>
          {q.error ? <ErrorState size="compact" error={q.error} onRetry={() => q.refetch()} />
            : q.isLoading ? <Skeleton className="h-12" />
            : !q.data?.length ? <p className="text-sm text-muted-foreground">None yet.</p>
            : (
              <ul className="divide-y rounded-lg border" data-testid="calendar-feed-list">
                {q.data.map((f) => (
                  <li key={f.id} className="flex items-center gap-3 px-3 py-2">
                    <Rss className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium">{f.name}</div>
                      <div className="truncate text-xs text-muted-foreground">{f.dataset} · made <TimeAgo date={f.createdAt} /> · {f.lastUsedAt ? `read ${ago(f.lastUsedAt)}` : 'never read'}</div>
                    </div>
                    <Button variant="ghost" size="icon-sm" aria-label={`Revoke ${f.name}`} onClick={() => revoke(f.id, f.name)} data-testid="calendar-feed-revoke"><Trash2 /></Button>
                  </li>
                ))}
              </ul>
            )}
          <p className="text-xs text-muted-foreground">Signing out everywhere (Account › Sessions) revokes every feed of yours too.</p>
        </div>
        <DialogFooter><Button variant="outline" onClick={() => onOpenChange(false)}>{made ? 'Done' : 'Close'}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
