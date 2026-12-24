// One release: when it goes live, what it does and whether it is ready, side by side at the top; then only what a person
// has to act on, its summary, and its documents with their changes (ReleaseDocuments.tsx). The lifecycle actions
// (publish, schedule, archive, revert) are in the header.
import { useMemo, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AlertCircle, Archive, ArchiveRestore, CalendarClock, CalendarX2, CircleCheck, Copy, Layers2, Loader2, MoreHorizontal, Pencil, RotateCcw,
  Share2, SquareTerminal, Trash2, Upload, UserRoundSearch,
} from 'lucide-react'
import { toast } from 'sonner'
import { useAssistantLocation } from '@/lib/assistant-location' // TES-776
import { playgroundSearch } from '@/lib/playground'
import { usePreviewSharing } from '@/lib/preview-links'
import { useProject } from '@/lib/project'
import { checkText, contentsText, documents, planPassed } from '@/lib/release-groups'
import { TYPE_LABEL, formatInZone, invalidateReleases, releaseKeys, releasesApi, type ReleaseDetails, type ReleaseReport } from '@/lib/releases'
import { ago, fullDate } from '@/lib/time'
import { toastError } from '@/lib/toast'
import type { Tone } from '@/lib/tone'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { ActionError, copy, ErrorState, Page, PageHeader } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { pageColumn } from '@/components/app/layout' // TES-880
import { Notice } from '@/components/app/Notice'
import { StatePanel } from '@/components/app/StateScreen' // TES-808
import { TONE_TEXT } from '@/components/app/ToneBadge'
import { AddDocumentsDialog } from '@/components/releases/AddDocumentsDialog' // TES-827
import { ReleaseFormDialog, ScheduleDialog } from '@/components/releases/ReleaseDialogs'
import { ReleaseSummarySection } from '@/components/releases/ReleaseSummary' // TES-770
import { PublishWithoutReviewDialog } from '@/components/reviews/DocumentReview'
import { ReleaseReviews, reviewsOf } from '@/components/reviews/ReleaseReviews' // TES-584
import { ShareDialog } from '@/components/sharing/ShareDialog' // TES-561, TES-888: the Share dialog (its Preview link part)
import { invalidateDesk } from '@/components/structure/api'
import { cn } from '@/lib/utils'
import { ReleaseDocuments } from './ReleaseDocuments'
import { StateBadge } from './release-parts'

export function ReleaseDetail({ id }: { id: string }) {
  const p = useProject()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const rapi = releasesApi(p.pid, p.ds)
  const q = useQuery({ queryKey: releaseKeys.one(p.pid, p.ds, id), queryFn: () => rapi.get(id), retry: (n, e: any) => e?.status !== 404 && n < 2 })
  const report = useQuery({ queryKey: releaseKeys.report(p.pid, p.ds, id), queryFn: () => rapi.report(id), enabled: !!q.data && (q.data.state === 'active' || q.data.state === 'scheduled') })
  // TES-776: one release: its id, title and state (the title is the release's own, so it is a param, not the label).
  useAssistantLocation({ screen: 'release', label: 'Releases › Release', params: { release: id, title: q.data?.title, state: q.data?.state } })
  const [editing, setEditing] = useState(false)
  const [sharing, setSharing] = useState(false) // TES-561: preview links
  const previewSharing = usePreviewSharing(q.data?.state === 'active' || q.data?.state === 'scheduled') // TES-888: Who can share
  const [scheduling, setScheduling] = useState(false)
  const [adding, setAdding] = useState(false) // TES-827
  const [exceptionOpen, setExceptionOpen] = useState(false) // TES-584
  const [busy, setBusy] = useState<string | null>(null)
  const canWrite = p.can('content:write')
  const canPublish = p.can('content:publish')
  const r = q.data
  const inRelease = useMemo(() => (r?.documents ?? []).map((d) => d.id), [r])

  const refresh = () => {
    invalidateReleases(qc, p.pid, p.ds)
    qc.invalidateQueries({ queryKey: ['docs', p.pid, p.ds] })
    qc.invalidateQueries({ queryKey: ['info', p.pid, p.ds] })
    qc.invalidateQueries({ queryKey: ['overview', p.pid, p.ds] })
    invalidateDesk(qc, p.pid, p.ds)
  }
  const act = async (label: string, fn: () => Promise<unknown>, done?: string) => {
    setBusy(label)
    try { await fn(); if (done) toast.success(done); refresh() } catch (e) { toastError(e); refresh() } finally { setBusy(null) }
  }

  if (q.error) {
    if ((q.error as any)?.status === 404) return <StatePanel framed={false} className="h-full justify-center" data-state="not_found" icon={Layers2} title="Release not found" description="It may have been deleted, or the link is outdated." actions={<Button variant="outline" size="sm" asChild><Link to={p.to('releases')}>All releases</Link></Button>} />
    return <div className="p-6"><ErrorState error={q.error} onRetry={() => q.refetch()} /></div>
  }
  if (!r) return (
    <div className={cn('space-y-6 py-6 sm:py-8', pageColumn())} aria-busy="true" aria-label="Loading the release">
      <div className="space-y-2"><Skeleton className="h-6 w-56" /><Skeleton className="h-4 w-80" /></div>
      <Skeleton className="h-24 rounded-xl" /><Skeleton className="h-80 rounded-xl" />
    </div>
  )

  const open = r.state === 'active' || r.state === 'scheduled'
  const canAdd = r.state === 'active' && canWrite // TES-827: a scheduled release is locked
  const canSharePreview = open && p.can('preview:share') && previewSharing.data?.canShare !== false // TES-561, TES-888: Who can share
  const reviews = reviewsOf(report.data) // TES-584: versions that only miss an approval are not invalid
  const count = r.documents.length
  const invalid = (report.data?.documents.filter((d) => !d.valid).length ?? 0) - reviews.ids.length
  const publishBlock = !canPublish ? 'Your role cannot publish. Ask an editor to publish the release.' : !count ? 'Add documents first.'
    : report.isLoading ? 'Checking…' : reviews.only ? 'Its documents need a review first.' : !report.data?.valid ? (report.data?.error?.message ?? `${documents(invalid)} ${invalid === 1 ? 'has' : 'have'} errors.`) : ''
  const publish = () => act('publish', async () => {
    if (!(await confirmDialog({ title: `Publish “${r.title}” now?`, description: <>{count === 1 ? 'Its document goes live.' : `All ${count} documents go live at once.`} If one fails, nothing is published.{r.state === 'scheduled' && ' The schedule is replaced by publishing now.'}</>, confirmLabel: 'Publish release' }))) return
    await rapi.publish(id)
    toast.success('Release published', { description: `${documents(count)} ${count === 1 ? 'is' : 'are'} live.` })
  })
  const revert = (now: boolean) => act('revert', async () => {
    if (!(await confirmDialog({ title: now ? 'Revert and publish now?' : 'Create a revert release?', description: now
      ? 'A new release restores every document to the revision it had before this release, and publishes it right away.'
      : 'A new release restores every document to the revision it had before this release. Review it, then publish it.', confirmLabel: now ? 'Revert now' : 'Create revert release', destructive: now }))) return
    const out = await rapi.revert(id, now)
    toast.success(now ? 'Release reverted' : 'Revert release created', { description: out.changedSince.length ? `${out.changedSince.length} document(s) changed after the release; the revert overwrites those changes too.` : undefined })
    navigate(p.to('releases', out.release.id))
  })
  const remove = () => act('delete', async () => {
    if (!(await confirmDialog({ title: `Delete “${r.title}”?`, description: 'The release and its versions are deleted for good. Published content is not changed.', confirmLabel: 'Delete release', destructive: true }))) return
    await rapi.remove(id)
    toast.success('Release deleted')
    navigate(p.to('releases'))
  })
  const playground = `${p.to('query')}${playgroundSearch({ query: `*[_id in $ids]{_id, _type, _originalId, ...}`, params: JSON.stringify({ ids: r.documents.map((d) => d.id) }, null, 2) })}&perspective=${encodeURIComponent(`release:${r.id}`)}`
  const developer = p.can('schema:write')
  // Why Publish and Schedule are off, on the button itself.
  const blocked = (button: ReactNode) => (
    <Tooltip><TooltipTrigger asChild><span tabIndex={publishBlock ? 0 : -1} className="rounded-md focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">{button}</span></TooltipTrigger>{publishBlock && <TooltipContent>{publishBlock}</TooltipContent>}</Tooltip>
  )

  return (
    <Page>
      <PageHeader back={{ to: p.to('releases'), label: 'Releases', testId: 'release-back' }} /* an item's page: the way back replaces the breadcrumb (TES-880) */
        title={<span className="flex flex-wrap items-center gap-2"><span className="break-words">{r.title}</span><StateBadge release={r} /></span>}
        description={r.description || undefined}
        actions={<>
          {canSharePreview && <Button variant="ghost" onClick={() => setSharing(true)} data-testid="release-share"><Share2 />Share</Button>}
          {r.state === 'active' && canPublish && blocked(<Button variant="outline" onClick={() => setScheduling(true)} disabled={!!publishBlock || !!busy}><CalendarClock />Schedule</Button>)}
          {r.state === 'scheduled' && canPublish && <Button variant="outline" onClick={() => act('unschedule', () => rapi.unschedule(id), 'Unscheduled: the release is editable again')} disabled={!!busy}>{busy === 'unschedule' ? <Loader2 className="animate-spin" /> : <CalendarX2 />}Unschedule</Button>}
          {open && canPublish && blocked(<Button onClick={publish} disabled={!!publishBlock || !!busy} data-testid="publish-release">{busy === 'publish' ? <Loader2 className="animate-spin" /> : <Upload />}Publish now</Button>)}
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button variant="outline" size="icon" aria-label="More release actions" disabled={!!busy}><MoreHorizontal /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-60">
              {open && canWrite && <DropdownMenuItem onSelect={() => setEditing(true)}><Pencil />Edit details</DropdownMenuItem>}
              {/* TES-956: for people who work with the API: who may change the schema or administers the project */}
              {developer && <DropdownMenuItem asChild><Link to={playground}><SquareTerminal />Preview in query playground</Link></DropdownMenuItem>}
              {/* TES-748: the perspective string is for developers, so it is here and not beside the date */}
              {developer && <DropdownMenuItem onSelect={() => copy(`release:${r.id}`, 'Perspective copied')} data-testid="copy-perspective"><Copy />Copy perspective<span className="ml-auto max-w-24 truncate font-mono text-xs text-muted-foreground">release:{r.id}</span></DropdownMenuItem>}
              {canPublish && r.publishedAt && r.state !== 'archived' && <>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => revert(false)}><RotateCcw />Revert (review first)</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => revert(true)}><RotateCcw />Revert and publish now</DropdownMenuItem>
              </>}
              {canPublish && (r.state === 'active' || r.state === 'published') && <><DropdownMenuSeparator /><DropdownMenuItem onSelect={() => act('archive', () => rapi.archive(id), 'Release archived')}><Archive />Archive</DropdownMenuItem></>}
              {canPublish && r.state === 'archived' && <DropdownMenuItem onSelect={() => act('unarchive', () => rapi.unarchive(id), 'Release restored')}><ArchiveRestore />Unarchive</DropdownMenuItem>}
              {canPublish && (r.state === 'archived' || (r.state === 'active' && !count)) && <DropdownMenuItem variant="destructive" onSelect={remove}><Trash2 />Delete release</DropdownMenuItem>}
            </DropdownMenuContent>
          </DropdownMenu>
        </>} />

      <Overview r={r} open={open} report={report.data} loading={report.isLoading} invalid={invalid} reviews={reviews} link={(x) => p.to('releases', x)} />

      {r.waiting && (
        <Notice tone="warn" title="Not published as planned" data-testid="release-waiting"
          actions={canPublish && <Button size="sm" variant="outline" onClick={() => setScheduling(true)} disabled={!!publishBlock || !!busy} data-testid="release-plan-again"><CalendarClock />Plan again</Button>}>
          {r.waiting.message}. The whole release waits. {canPublish ? 'Publish it now, plan it again, or unschedule it to change it.' : 'Somebody who may publish it decides.'}
        </Notice>
      )}
      {r.error && (
        <ActionError title={`Last publish failed ${ago(r.error.at)}`} error={r.error} data-testid="release-publish-error">
          <p className="text-muted-foreground">Nothing was published. Fix the documents below, then publish or schedule again.</p>
        </ActionError>
      )}
      {open && reviews.ids.length > 0 && <ReleaseReviews releaseId={r.id} ids={reviews.ids} canWrite={canWrite} onChanged={refresh} onException={reviews.only && p.can('admin') ? () => setExceptionOpen(true) : undefined} />}

      <ReleaseSummarySection release={r} editable={open && canWrite} onSaved={refresh} />
      <ReleaseDocuments release={r} report={report.data} reviews={reviews.ids} open={open} canWrite={canWrite} onAdd={canAdd ? () => setAdding(true) : undefined} onChanged={refresh} />

      {/* TES-841: stays mounted while open when the release stops being active meanwhile, so the dialog can say why */}
      {(canAdd || (adding && canWrite)) && <AddDocumentsDialog release={r} inRelease={inRelease} open={adding} onOpenChange={setAdding} onChanged={refresh} />}
      <PublishWithoutReviewDialog open={exceptionOpen} onOpenChange={setExceptionOpen} what="this release" onPublish={async (reason) => {
        try { await rapi.publish(id, { reason }); toast.success('Release published', { description: 'Activity keeps the reason.' }); return true } catch (e) { toastError(e); return false } finally { refresh() }
      }} />
      {canSharePreview && <ShareDialog open={sharing} onOpenChange={setSharing} tab="preview" onTabChange={() => {}} preview={{ target: { kind: 'release', id: r.id, title: r.title } }} />}
      <ReleaseFormDialog open={editing} onOpenChange={setEditing} release={r} onSubmit={async (v) => {
        await rapi.update(id, r.state === 'scheduled' ? { title: v.title, description: v.description } : v)
        refresh()
      }} />
      <ScheduleDialog open={scheduling} onOpenChange={setScheduling} title={r.waiting ? `Plan “${r.title}” again` : `Schedule “${r.title}”`} initial={r.publishAt} initialZone={r.timezone} submitLabel="Schedule release"
        description="The release is locked until it publishes (unschedule to edit it). It is validated now and again when it publishes."
        onSubmit={async (iso, zone) => { await rapi.schedule(id, iso, zone); toast.success('Release scheduled', { description: formatInZone(iso, zone) }); refresh() }} />
    </Page>
  )
}

/** When, what, whether it is ready, and who: the four answers about a release in one row. */
function Overview({ r, open, report, loading, invalid, reviews, link }: {
  r: ReleaseDetails; open: boolean; report: ReleaseReport | undefined; loading: boolean; invalid: number; reviews: { ids: string[]; only: boolean }; link: (id: string) => string
}) {
  const count = r.documents.length
  const changes = { new: 0, changed: 0, unpublish: 0 }
  for (const d of r.documents) changes[d.status]++
  const by = (x: { name: string } | null) => (x ? ` by ${x.name}` : '')
  const refLink = (x: { id: string; title: string }) => <Link to={link(x.id)} className="text-foreground underline underline-offset-2">{x.title}</Link>

  let when: { label: string; value: string; note: ReactNode; tone?: Tone; testId?: string }
  if (r.state === 'archived') when = { label: 'Archived', value: fullDate(r.archivedAt), note: r.publishedAt ? `Published ${formatInZone(r.publishedAt)}` : 'Never published' }
  else if (r.publishedAt) when = { label: 'Published', value: formatInZone(r.publishedAt), note: `${ago(r.publishedAt)}${by(r.people.publishedBy)}` }
  else if (r.waiting) when = { label: 'Planned for', value: formatInZone(r.publishAt, r.timezone), note: 'Its time passed and nothing was published', tone: 'warn' }
  else if (r.state === 'scheduled') when = { label: 'Publishes', value: formatInZone(r.publishAt, r.timezone), note: `${ago(r.publishAt)}, scheduled${by(r.people.scheduledBy)}` }
  else if (planPassed(r)) when = { label: 'Planned for', value: formatInZone(r.publishAt, r.timezone), note: 'The planned time has passed. It was not scheduled.', tone: 'warn', testId: 'release-planned' }
  else if (r.releaseType === 'scheduled' && r.publishAt) when = { label: 'Planned for', value: formatInZone(r.publishAt, r.timezone), note: 'Not scheduled yet, so it does not publish by itself', testId: 'release-planned' } // TES-748
  else when = { label: 'Publishes', value: TYPE_LABEL[r.releaseType], note: 'When somebody publishes or schedules it' }

  const check = report && checkText({ valid: report.valid, invalid, reviews: reviews.ids.length, error: report.error }, count)
  const Icon = !check ? null : check.tone === 'ok' ? CircleCheck : check.tone === 'violet' ? UserRoundSearch : check.tone === 'bad' ? AlertCircle : null
  return (
    <dl className="grid overflow-hidden rounded-xl border bg-card max-xl:divide-y sm:max-xl:grid-cols-2 xl:auto-cols-fr xl:grid-flow-col xl:divide-x" data-testid="release-overview">
      <Cell label={when.label} value={when.value} note={when.note} noteTone={when.tone} testId={when.testId} />
      <Cell label="Documents" value={documents(count)} note={contentsText(changes) || 'Nothing to publish yet'} />
      {open && count > 0 && (
        <Cell label="Check" testId="release-validation" tone={check?.tone}
          value={loading || !check ? <span className="flex items-center gap-1.5"><Loader2 className="size-4 animate-spin" aria-hidden />Checking…</span> : <span className="flex items-center gap-1.5">{Icon && <Icon className="size-4 shrink-0" aria-hidden />}{check.label}</span>}
          note={!check ? 'Validating the documents together' : report.error ? report.error.message : check.tone === 'ok' ? (count === 1 ? 'Its document is valid' : `All ${count} are valid together`) : check.tone === 'violet' ? 'Everything else is valid' : 'Fix them below, nothing publishes until then'} />
      )}
      {(r.revertOf || r.revertedBy) && (
        <Cell label="Revert" value={r.revertedBy ? (r.revertedBy.state === 'published' ? 'Reverted' : 'Revert prepared') : 'Brings back older content'} note={r.revertedBy ? <>by {refLink(r.revertedBy)}</> : <>from before {refLink(r.revertOf!)}</>} />
      )}
      <Cell label="Created" value={fullDate(r.createdAt)} note={`${ago(r.createdAt)}${by(r.people.createdBy)}`} />
    </dl>
  )
}

function Cell({ label, value, note, tone, noteTone, testId }: { label: string; value: ReactNode; note: ReactNode; tone?: Tone; noteTone?: Tone; testId?: string }) {
  return (
    <div className="min-w-0 px-5 py-4" data-testid={testId}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1">
        <span className={cn('block text-sm font-medium [overflow-wrap:anywhere]', tone && tone !== 'muted' && TONE_TEXT[tone])}>{value}</span>
        <span className={cn('mt-0.5 block text-xs [overflow-wrap:anywhere]', noteTone ? TONE_TEXT[noteTone] : 'text-muted-foreground')}>{note}</span>
      </dd>
    </div>
  )
}
