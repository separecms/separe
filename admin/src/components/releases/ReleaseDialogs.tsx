// TES-010: dialogs shared by the Releases page and the editor: create/edit a release, and pick a date, time and time
// zone (stored as an absolute UTC instant; the zone is kept for display).
import { useEffect, useState, type ReactNode } from 'react'
import { CalendarClock, Globe, Loader2 } from 'lucide-react'
import { TYPE_LABEL, browserZone, formatInZone, relative, utcToZoned, zonedToUtc, type Release, type ReleaseType } from '@/lib/releases'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Select, SelectContent, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { toastError } from '@/lib/toast'
import { fullDate } from '@/lib/time'
import { DateTimeInput } from '@/components/app/DateTimeInput'
import { TimeZoneItems } from '@/components/app/TimeZoneItems'

const inAnHour = () => new Date(Math.ceil((Date.now() + 3600e3) / 900e3) * 900e3).toISOString()

/** Date + time + time zone inputs. Calls onChange with the UTC instant (null while incomplete). */
export function DateTimeZone({ value, zone, onChange, onZone, idPrefix, planned, takesDown }: {
  value: string | null; zone: string; onChange: (iso: string | null) => void; onZone: (z: string) => void; idPrefix: string
  /** TES-748: an intended time (a new release), not a schedule: the summary says "Planned for", never "Publishes". */
  planned?: boolean
  /** The document is taken offline at that time: "Unpublishes". */
  takesDown?: boolean
}) {
  const init = utcToZoned(value ?? inAnHour(), zone)
  const [date, setDate] = useState(init.date)
  const [time, setTime] = useState(init.time)
  useEffect(() => { onChange(zonedToUtc(date, time, zone)) }, [date, time, zone]) // eslint-disable-line react-hooks/exhaustive-deps
  const iso = zonedToUtc(date, time, zone)
  const past = iso ? Date.parse(iso) <= Date.now() : false
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5"><Label htmlFor={`${idPrefix}-date`}>Date</Label><DateTimeInput id={`${idPrefix}-date`} dateClassName="w-full" value={date} onChange={setDate} required /></div>
        <div className="space-y-1.5"><Label htmlFor={`${idPrefix}-time`}>Time</Label><DateTimeInput kind="time" id={`${idPrefix}-time`} className="w-full" value={time} onChange={setTime} required /></div>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${idPrefix}-zone`}>Time zone</Label>
        <Select value={zone} onValueChange={onZone}>
          <SelectTrigger id={`${idPrefix}-zone`} className="w-full"><Globe className="size-3.5 opacity-60" /><SelectValue /></SelectTrigger>
          <SelectContent className="max-h-72"><TimeZoneItems also={zone} /></SelectContent>
        </Select>
      </div>
      <p className={past ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'} aria-live="polite" data-testid="release-when-summary">
        {!iso ? 'Pick a date and a time.' : past ? 'This time is in the past.' : <>{planned ? 'Planned:' : takesDown ? 'Unpublishes' : 'Publishes'} {relative(iso)} · {fullDate(iso)}{zone !== browserZone() ? ' your time' : ''}</>}
      </p>
    </div>
  )
}

/** Pick when something publishes. `children` adds controls above the time (e.g. publish vs unpublish). */
export function ScheduleDialog({ open, onOpenChange, title, description, initial, initialZone, submitLabel = 'Schedule', onSubmit, children, after, takesDown }: {
  open: boolean; onOpenChange: (o: boolean) => void; title: string; description?: ReactNode; initial?: string | null; initialZone?: string | null
  submitLabel?: string; onSubmit: (iso: string, zone: string) => Promise<void>; children?: ReactNode
  /** TES-688: below the time (the optional note for readers of a scheduled publish). */
  after?: ReactNode
  takesDown?: boolean
}) {
  const [zone, setZone] = useState(initialZone || browserZone())
  const [iso, setIso] = useState<string | null>(initial ?? null)
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (open) { setZone(initialZone || browserZone()); setIso(initial && Date.parse(initial) > Date.now() ? initial : null) } }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  const valid = !!iso && Date.parse(iso) > Date.now()
  const submit = async () => {
    if (!valid) return
    setBusy(true)
    try { await onSubmit(iso!, zone); onOpenChange(false) } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><CalendarClock className="size-4" />{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); submit() }}>
          {children}
          {open && <DateTimeZone key={String(open)} value={iso && Date.parse(iso) > Date.now() ? iso : null} zone={zone} onChange={setIso} onZone={setZone} idPrefix="schedule" takesDown={takesDown} />}
          {after}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={!valid || busy}>{busy ? <Loader2 className="animate-spin" /> : <CalendarClock />}{submitLabel}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export interface ReleaseFormValue { title: string; description: string; releaseType: ReleaseType; publishAt: string | null; timezone: string | null }

/** Create a release, or edit its title, description and intended time. */
export function ReleaseFormDialog({ open, onOpenChange, release, onSubmit }: {
  open: boolean; onOpenChange: (o: boolean) => void; release?: Release | null; onSubmit: (v: ReleaseFormValue) => Promise<void>
}) {
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [type, setType] = useState<ReleaseType>('asap')
  const [zone, setZone] = useState(browserZone())
  const [iso, setIso] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const locked = release?.state === 'scheduled'
  useEffect(() => {
    if (!open) return
    setTitle(release?.title ?? ''); setDescription(release?.description ?? ''); setType(release?.releaseType ?? 'asap')
    setZone(release?.timezone || browserZone()); setIso(release?.publishAt ?? null)
  }, [open, release])
  const submit = async () => {
    if (!title.trim()) return
    setBusy(true)
    try {
      await onSubmit({ title: title.trim(), description, releaseType: type, publishAt: type === 'scheduled' ? iso : null, timezone: type === 'scheduled' ? zone : null })
      onOpenChange(false)
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{release ? 'Edit release' : 'New release'}</DialogTitle>
          <DialogDescription>A release groups changes to several documents so they go live together.</DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); submit() }}>
          <div className="space-y-1.5"><Label htmlFor="rel-title">Title</Label><Input id="rel-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Spring campaign" autoFocus required maxLength={200} /></div>
          <div className="space-y-1.5"><Label htmlFor="rel-desc">Description <span className="font-normal text-muted-foreground">(optional)</span></Label><Textarea id="rel-desc" value={description} onChange={(e) => setDescription(e.target.value)} rows={2} maxLength={4000} placeholder="What this release is for" /></div>
          <fieldset className="space-y-2" disabled={locked}>
            <legend className="mb-2 text-sm font-medium">When should it publish?</legend>
            <RadioGroup value={type} onValueChange={(v) => setType(v as ReleaseType)} className="grid gap-2 sm:grid-cols-3">
              {(['asap', 'scheduled', 'undecided'] as ReleaseType[]).map((t) => (
                <Label key={t} htmlFor={`rel-type-${t}`} className="flex cursor-pointer items-center gap-2 rounded-md border p-2.5 text-sm font-normal has-[[data-state=checked]]:border-foreground/40 has-[[data-state=checked]]:bg-accent">
                  <RadioGroupItem id={`rel-type-${t}`} value={t} />{TYPE_LABEL[t]}
                </Label>
              ))}
            </RadioGroup>
            {locked && <p className="text-xs text-muted-foreground">Scheduled for {formatInZone(release!.publishAt, release!.timezone)}. Unschedule to change the time.</p>}
          </fieldset>
          {type === 'scheduled' && !locked && open && (
            <div className="rounded-lg border bg-muted/30 p-3">
              {/* TES-748: a release is scheduled in a second step, once its documents are in (a scheduled release is locked). */}
              <p className="mb-3 text-xs text-muted-foreground" data-testid="release-planned-note"><span className="font-medium text-foreground">Planned, not scheduled.</span> It publishes only after you press <span className="font-medium text-foreground">Schedule</span> on the release page, once its documents are in. The time is filled in for you there.</p>
              <DateTimeZone value={iso} zone={zone} onChange={setIso} onZone={setZone} idPrefix="rel" planned />
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={!title.trim() || busy}>{busy && <Loader2 className="animate-spin" />}{release ? 'Save' : 'Create release'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
