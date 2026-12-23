// TES-010: release controls of the editor.
//  - ReleasePicker (header): the perspective switcher (edit the draft or the document's version in a release), "Add to
//    release", remove from the release, open the release.
//  - VersionBanner: what the form shows when a release is selected.
//  - DocumentScheduleItems / ScheduleChip: schedule a single document to publish or unpublish, and show the pending one.
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CalendarClock, ChevronDown, CircleOff, ExternalLink, FilePen, Layers2, Loader2, Plus, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { stateStyle, formatInZone, invalidateReleases, relative, releaseKeys, releasesApi, useMembership, useReleases, type Release } from '@/lib/releases'
import { tasksTo } from '@/lib/inbox' // TES-981
import { Button } from '@/components/ui/button'
import { Notice } from '@/components/app/Notice'
import { Badge } from '@/components/ui/badge'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Label } from '@/components/ui/label'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { takeDown } from '@/components/reviews/Takedown'
import { confirmDialog } from '@/components/app/confirm'
import { ReleaseFormDialog, ScheduleDialog } from './ReleaseDialogs'
import { cn } from '@/lib/utils'
import { toastError } from '@/lib/toast'
import { ToneBadge } from '@/components/app/ToneBadge'
import { OptionalNote, noteToSend, type NoteDraft } from '@/components/corrections/Corrections' // TES-688


/** The releases holding a version of this document (any state). */
export function useDocReleases(id: string) {
  const p = useProject()
  return useQuery({ queryKey: releaseKeys.doc(p.pid, p.ds, id), queryFn: () => releasesApi(p.pid, p.ds).documentReleases(id), staleTime: 10_000, retry: false })
}

export function ReleasePicker({ id, type, release, onRelease, canWrite, flush, open, onOpenChange, published = false }: {
  id: string; type: string; release: string | null; onRelease: (r: string | null) => void; canWrite: boolean; flush: () => Promise<boolean>
  /** TES-820: the document is published with no draft; the picker's main version then says Published, not Draft. */ published?: boolean
  /** TES-517: the editor opens the menu from its document menu on a phone. */ open?: boolean; onOpenChange?: (o: boolean) => void
}) {
  const p = useProject()
  const qc = useQueryClient()
  const docQ = useDocReleases(id)
  const listQ = useReleases(p.pid, p.ds)
  const [creating, setCreating] = useState(false)
  const [busy, setBusy] = useState(false)
  const rapi = releasesApi(p.pid, p.ds)
  const mine = (docQ.data?.releases ?? []).filter((r) => r.release.state === 'active' || r.release.state === 'scheduled')
  const addable = (listQ.data ?? []).filter((r) => r.state === 'active' && !mine.some((m) => m.release.id === r.id))
  const current = (listQ.data ?? []).find((r) => r.id === release)
  const inCurrent = mine.find((m) => m.release.id === release)

  const add = async (r: Release) => {
    setBusy(true)
    try {
      await flush()
      await rapi.putVersion(r.id, id, { type, from: 'draft' })
      toast.success(`Added to “${r.title}”`, { description: 'You are now editing its version; the draft stays as it is.' })
      invalidateReleases(qc, p.pid, p.ds)
      onRelease(r.id)
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  const remove = async () => {
    if (!inCurrent) return
    if (!(await confirmDialog({ title: `Remove from “${inCurrent.release.title}”?`, description: 'The changes made in this release are dropped. The draft and the published document stay as they are.', confirmLabel: 'Remove', destructive: true }))) return
    try {
      await rapi.removeVersion(inCurrent.release.id, id)
      toast.success('Removed from the release')
      invalidateReleases(qc, p.pid, p.ds)
      onRelease(null)
    } catch (e) { toastError(e) }
  }
  // TES-748: a document outside the selected release shows its draft, and the picker says so (the release stays selected
  // for the documents that are in it). While this document's releases load, the selection is taken at its word.
  const showsRelease = !!release && !!current && (!docQ.data || !!inCurrent)
  const main = published ? 'Published' : 'Draft'
  const label = showsRelease ? current!.title : main
  return (
    <>
      <DropdownMenu open={open} onOpenChange={onOpenChange}>
        <Tooltip><TooltipTrigger asChild><DropdownMenuTrigger asChild>
          <Button variant={showsRelease ? 'secondary' : 'ghost'} size="sm" className={cn('max-w-44 gap-1.5 px-2', showsRelease && 'border border-violet-500/30 bg-violet-500/10 text-violet-800 hover:bg-violet-500/15 dark:text-violet-200')}
            aria-label={`Editing: ${label}. Change perspective or add to a release`} data-testid="release-picker" disabled={busy}>
            {busy ? <Loader2 className="animate-spin" /> : <Layers2 />}
            <span className={cn('truncate', !showsRelease && 'hidden @4xl/editor-header:inline')}>{label}</span>{/* TES-350: "Draft" or "Published" only in a wide editor; a release stays named */}
            {mine.length > 0 && !showsRelease && <Badge variant="secondary" className="h-4 px-1 text-[10px]">{mine.length}</Badge>}
            <ChevronDown className="size-3.5 opacity-60" />
          </Button>
        </DropdownMenuTrigger></TooltipTrigger><TooltipContent>Perspective: edit the draft or a release version</TooltipContent></Tooltip>
        <DropdownMenuContent align="end" className="w-72">
          <DropdownMenuLabel className="text-xs text-muted-foreground">Edit</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={showsRelease ? release! : '__draft'} onValueChange={(v) => onRelease(v === '__draft' ? null : v)}>
            <DropdownMenuRadioItem value="__draft"><FilePen />{main}</DropdownMenuRadioItem>
            {mine.map((m) => (
              <DropdownMenuRadioItem key={m.release.id} value={m.release.id}>
                <span className={cn('size-2 shrink-0 rounded-full', stateStyle(m.release).dot)} />
                <span className="min-w-0 flex-1 truncate">{m.release.title}</span>
                {m.action === 'unpublish' && <CircleOff className="text-muted-foreground" aria-label="Unpublishes" />}
                {m.release.state === 'scheduled' && <span className="text-xs text-muted-foreground">{m.release.waiting ? 'waiting' : relative(m.release.publishAt)}</span>}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          {canWrite && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuSub>
                <DropdownMenuSubTrigger><Plus />Add to release</DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="w-64">
                  {addable.length === 0 && <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">{listQ.isLoading ? 'Loading…' : 'No other active release'}</DropdownMenuLabel>}
                  {addable.map((r) => <DropdownMenuItem key={r.id} onSelect={() => add(r)}><Layers2 /><span className="truncate">{r.title}</span></DropdownMenuItem>)}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => setCreating(true)}><Plus />New release…</DropdownMenuItem>
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            </>
          )}
          {inCurrent && canWrite && inCurrent.release.state === 'active' && <DropdownMenuItem variant="destructive" onSelect={remove}><Trash2 />Remove from this release</DropdownMenuItem>}
          <DropdownMenuSeparator />
          {release && <DropdownMenuItem asChild><Link to={p.to('releases', release)}><ExternalLink />Open release</Link></DropdownMenuItem>}
          <DropdownMenuItem asChild><Link to={p.to('releases')}><Layers2 />All releases</Link></DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ReleaseFormDialog open={creating} onOpenChange={setCreating} onSubmit={async (v) => {
        const r = await rapi.create(v)
        await add(r)
      }} />
    </>
  )
}

/**
 * Shown above the form when a release is selected. TES-748: for a document that is not in the release, only a quiet line
 * (the form shows the draft as usual); the release stays selected for the documents that are in it.
 */
export function VersionBanner({ release, inRelease, action, onAdd, onDraft, canWrite }: {
  release: Release | undefined; inRelease: boolean; action?: string; onAdd: () => void; onDraft: () => void; canWrite: boolean
}) {
  const p = useProject()
  if (!release) return null
  const s = stateStyle(release)
  if (!inRelease) return (
    <div role="status" className="flex h-8 shrink-0 items-center gap-2 border-b px-3 text-xs text-muted-foreground sm:px-4" data-testid="version-note">
      <Layers2 className="size-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1 truncate">Not in <span className="font-medium text-foreground">{release.title}</span>, so you are editing the draft.</span>
      {canWrite && release.state === 'active' && <Button size="xs" variant="ghost" className="h-6 shrink-0" onClick={onAdd}><Plus />Add<span className="max-sm:sr-only">&nbsp;to release</span></Button>}
      <Tooltip><TooltipTrigger asChild>
        <Button size="icon-xs" variant="ghost" className="size-6 shrink-0" onClick={onDraft} aria-label={`Stop viewing ${release.title}`} data-testid="version-note-close"><X /></Button>
      </TooltipTrigger><TooltipContent>Stop viewing {release.title}: every document opens as its draft</TooltipContent></Tooltip>
    </div>
  )
  return (
    <Notice bar="top" tone="violet" icon={Layers2} data-testid="version-banner" actions={<>
      {/* TES-825: the state only when it changes what happens (scheduled); an open release is the normal case. */}
      {release.state !== 'active' && <ToneBadge tone={s.tone} className="gap-1.5"><span className={cn('size-1.5 rounded-full', s.dot)} />{s.label}{release.state === 'scheduled' && !release.waiting && ` · ${formatInZone(release.publishAt, release.timezone)}`}</ToneBadge>}
      <Button size="xs" variant="ghost" onClick={onDraft}><X />Back to draft</Button>
    </>}>
        {action === 'unpublish'
          ? <>Release <Link className="font-medium underline-offset-2 hover:underline" to={p.to('releases', release.id)}>{release.title}</Link> takes this document offline.</>
          : <>Editing the version in <Link className="font-medium underline-offset-2 hover:underline" to={p.to('releases', release.id)}>{release.title}</Link>. The draft and the published document are not changed.</>}
    </Notice>
  )
}

/** Pending single-document schedules of the document, with cancel. */
export function ScheduleChip({ id, canPublish }: { id: string; canPublish: boolean }) {
  const p = useProject()
  const qc = useQueryClient()
  const docQ = useDocReleases(id)
  const list = docQ.data?.schedules ?? []
  if (!list.length) return null
  const cancel = async (sid: string) => {
    try { await releasesApi(p.pid, p.ds).cancelSchedule(sid); toast.success('Schedule cancelled'); invalidateReleases(qc, p.pid, p.ds) } catch (e) { toastError(e) }
  }
  return (
    <>
      {list.map((s) => (
        <span key={s.id} className={cn('inline-flex h-6 items-center gap-1 rounded-md border px-1.5 text-xs', s.state === 'failed' ? 'border-destructive/40 text-destructive' : s.waiting ? 'border-orange-500/50 bg-orange-500/10 text-orange-800 dark:text-orange-200' : 'border-violet-500/30 bg-violet-500/10 text-violet-800 dark:text-violet-200')} data-testid="schedule-chip"
          title={s.state === 'failed' ? `Failed: ${s.error?.message ?? ''}` : s.waiting ? `${s.waiting.message}. It was planned for ${formatInZone(s.runAt, s.timezone)}.` : formatInZone(s.runAt, s.timezone)}>
          <CalendarClock className="size-3" />
          {/* TES-748: the words only in a wide footer (the date control shows the time), so the footer keeps one row */}
          <span className="sr-only @3xl/editor-footer:not-sr-only">{s.state === 'failed' ? `${s.action === 'publish' ? 'Publish' : 'Unpublish'} failed` : s.waiting ? <Link className="hover:underline" to={tasksTo(p.to, 'schedules')}>{s.action === 'publish' ? 'Publishing' : 'Unpublishing'} waits for a person</Link> : `${s.action === 'publish' ? 'Publishes' : 'Unpublishes'} ${relative(s.runAt)}`}</span>
          {canPublish && <button type="button" onClick={() => cancel(s.id)} className="rounded p-0.5 hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none" aria-label="Cancel schedule"><X className="size-3" /></button>}
        </span>
      ))}
    </>
  )
}

/**
 * "Schedule…" for one document: publish the draft or unpublish at a time. TES-688: a published document of a type with a
 * corrections log (`correctionsLog`) can take an optional note for readers with a scheduled publish: the server adds it
 * to the draft, dated the scheduled time, and creates the schedule in one request (a refused schedule adds no note).
 */
export function DocumentScheduleDialog({ id, open, onOpenChange, hasDraft, published, flush, initial, correctionsLog = false, onScheduled }: {
  id: string; open: boolean; onOpenChange: (o: boolean) => void; hasDraft: boolean; published: boolean; flush: () => Promise<boolean>
  /** TES-559: the time it opens at (the document's embargo time). */
  initial?: string | null
  /** TES-688: the type keeps a corrections log (offered only for a published document). */
  correctionsLog?: boolean
  /** After a schedule with a note: the draft changed on the server. */
  onScheduled?: () => void
}) {
  const p = useProject()
  const qc = useQueryClient()
  const [action, setAction] = useState<'publish' | 'unpublish'>(hasDraft || !published ? 'publish' : 'unpublish')
  const [note, setNote] = useState<NoteDraft | null>(null)
  // The dialog stays mounted with the editor: each time it opens, the action follows the document as it is now (a
  // published document that got a draft since offers "Publish the draft", not the Unpublish it started with).
  useEffect(() => { if (open) { setNote(null); setAction(hasDraft || !published ? 'publish' : 'unpublish') } }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  const offerNote = correctionsLog && published && action === 'publish'
  return (
    <ScheduleDialog open={open} onOpenChange={onOpenChange} title="Schedule this document" submitLabel="Schedule" initial={initial}
      description="The draft as it is at that time is published; later edits are included."
      onSubmit={async (iso, zone) => {
        await flush()
        const correction = offerNote ? noteToSend(note) : null
        // TES-973: a rule may hold unpublishing: then its review is asked for, and it is scheduled once it is approved.
        if (!(await takeDown(p, { title: 'this document', run: (exception) => releasesApi(p.pid, p.ds).scheduleDocument(id, action, iso, zone, correction, exception) }))) return
        toast.success(action === 'publish' ? (correction ? 'Publish scheduled with a note for readers' : 'Publish scheduled') : 'Unpublish scheduled', { description: formatInZone(iso, zone) })
        invalidateReleases(qc, p.pid, p.ds)
        if (correction) onScheduled?.()
      }}
      after={offerNote && <OptionalNote value={note} onChange={setNote} idPrefix="schedule-note"
        hint="This document is already published. The note goes to its corrections and updates now, in the draft, dated the scheduled time: readers see it when the change goes live." />}>
      <RadioGroup value={action} onValueChange={(v) => setAction(v as 'publish' | 'unpublish')} className="grid grid-cols-2 gap-2" aria-label="Action">
        {(['publish', 'unpublish'] as const).map((a) => (
          <Label key={a} htmlFor={`sched-${a}`} className={cn('flex cursor-pointer items-center gap-2 rounded-md border p-2.5 text-sm font-normal has-[[data-state=checked]]:border-foreground/40 has-[[data-state=checked]]:bg-accent', (a === 'publish' ? !hasDraft : !published) && 'cursor-not-allowed opacity-50')}>
            <RadioGroupItem id={`sched-${a}`} value={a} disabled={a === 'publish' ? !hasDraft : !published} />{a === 'publish' ? 'Publish the draft' : 'Unpublish'}
          </Label>
        ))}
      </RadioGroup>
    </ScheduleDialog>
  )
}

/** Small badge for document list rows: in an open release, or scheduled. */
/** TES-863: a document's releases and schedules in one line (null: none), for a row's badge or activity mark. */
export function useReleaseRowInfo(id: string): { label: string; scheduled: boolean; count: number } | null {
  const p = useProject()
  const { data } = useMembership(p.pid, p.ds) // one request per list: rows share the cached result
  const rels = data?.documents[id] ?? []
  const sch = data?.schedules[id] ?? []
  if (!rels.length && !sch.length) return null
  const label = [...rels.map((r) => `${r.title}${r.action === 'unpublish' ? ' (unpublishes)' : ''}${r.waiting ? ' · waits for a person' : r.state === 'scheduled' ? ` · ${formatInZone(r.publishAt)}` : ''}`), ...sch.map((s) => (s.waiting ? `${s.action === 'publish' ? 'Publishing' : 'Unpublishing'} waits for a person` : `${s.action === 'publish' ? 'Publishes' : 'Unpublishes'} ${formatInZone(s.runAt)}`))].join(' · ')
  return { label, scheduled: rels.some((r) => r.state === 'scheduled') || sch.length > 0, count: rels.length }
}

export function ReleaseRowBadge({ id }: { id: string }) {
  const info = useReleaseRowInfo(id)
  if (!info) return null
  const { label, scheduled, count } = info
  return (
    <Tooltip><TooltipTrigger asChild>
      <span className="inline-flex h-5 shrink-0 items-center gap-0.5 rounded border border-violet-500/30 bg-violet-500/10 px-1 text-[10px] font-medium text-violet-800 dark:text-violet-200" aria-label={`In releases: ${label}`} data-testid="release-row-badge">
        {scheduled ? <CalendarClock className="size-3" /> : <Layers2 className="size-3" />}{count > 1 ? count : ''}
      </span>
    </TooltipTrigger><TooltipContent className="max-w-72">{label}</TooltipContent></Tooltip>
  )
}
