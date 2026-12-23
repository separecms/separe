// TES-010: Content → Releases. The list (open, published, archived) and a release's detail: its documents with a diff
// against the published version and their validation, and the lifecycle actions (publish, schedule, archive, revert).
import { typeLabel } from '@/lib/schema'
import { useMemo, useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useSearchParams } from '@/lib/search-params'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AlertCircle, Archive, ArchiveRestore, CalendarClock, CalendarX2, Check, ChevronDown, ChevronRight, CircleOff,
  Copy, FilePen, FilePlus2, Layers2, Loader2, MoreHorizontal, Pencil, Plus, RotateCcw, SquareTerminal, Trash2, Upload, Share2,
} from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { typeIcon } from '@/lib/icons'
import { ago } from '@/lib/time'
import { playgroundSearch } from '@/lib/playground'
import {
  TYPE_LABEL, stateStyle, formatInZone, invalidateReleases, relative, releaseKeys, releasesApi, usePerspective,
  type FieldChange, type Release, type ReleaseDoc, type ReleaseState,
} from '@/lib/releases'
import { Button } from '@/components/ui/button'
import { TimeAgo } from '@/components/app/TimeAgo'
import { Notice } from '@/components/app/Notice'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { ShareDialog } from '@/components/sharing/ShareDialog' // TES-561, TES-888: the Share dialog (its Preview link part)
import { usePreviewSharing } from '@/lib/preview-links'
import { ActionError, copy, EmptyState, ErrorState, Page, PageHeader } from '@/components/app/common'
import { pageColumn } from '@/components/app/layout' // TES-880
import { Pagination, useTableState } from '@/components/app/data-table'
import { confirmDialog } from '@/components/app/confirm'
import { ReleaseFormDialog, ScheduleDialog } from '@/components/releases/ReleaseDialogs'
import { ReleaseReviews, reviewsOf } from '@/components/reviews/ReleaseReviews' // TES-584
import { PublishWithoutReviewDialog } from '@/components/reviews/DocumentReview'
import { invalidateDesk } from '@/components/structure/api'
import { cn } from '@/lib/utils'
import { toastError } from '@/lib/toast'
import { ToneBadge, type Tone } from '@/components/app/ToneBadge'
import { useAssistantLocation } from '@/lib/assistant-location' // TES-776
import { peekAttrs } from '@/lib/peek' // TES-788
import { PeekButton } from '@/components/app/PeekHost'
import { ReleaseSummarySection } from '@/components/releases/ReleaseSummary' // TES-770
import { StatePanel } from '@/components/app/StateScreen' // TES-808
import { AddDocumentsDialog } from '@/components/releases/AddDocumentsDialog' // TES-827

const Checking = ({ className }: { className?: string }) => <Loader2 className={cn('animate-spin', className)} aria-hidden />

type Tab = 'open' | 'published' | 'archived'
const TAB_STATES: Record<Tab, ReleaseState[]> = { open: ['active', 'scheduled'], published: ['published'], archived: ['archived'] }

export function ReleasesPage() {
  const { id } = useParams()
  return id ? <ReleaseDetail key={id} id={id} /> : <ReleaseList />
}

function StateBadge({ release }: { release: Release }) {
  const s = stateStyle(release)
  return <ToneBadge tone={s.tone} className="gap-1.5 font-medium"><span className={cn('size-1.5 rounded-full', s.dot)} />{s.label}</ToneBadge>
}

/** When the release publishes (or did), in words. `noted`: the page says "not scheduled yet" in its callout (TES-791: once). */
function when(r: Release, noted = false): string {
  if (r.state === 'published' || r.publishedAt) return `Published ${ago(r.publishedAt)}`
  if (r.waiting) return `Planned for ${formatInZone(r.publishAt, r.timezone)}, not published` // TES-981
  if (r.state === 'scheduled') return `Publishes ${relative(r.publishAt)} · ${formatInZone(r.publishAt, r.timezone)}`
  if (r.releaseType === 'scheduled' && r.publishAt) return `Planned for ${formatInZone(r.publishAt, r.timezone)}${noted ? '' : ', not scheduled yet'}` // TES-748
  return TYPE_LABEL[r.releaseType]
}

// ---------------------------------------------------------------- list
function ReleaseList() {
  const p = useProject()
  const qc = useQueryClient()
  const navigate = useNavigate()
  // TES-364: the tab, page, page size and sort live in the URL; the server pages each tab.
  const [sp, setSp] = useSearchParams()
  const tab: Tab = (['open', 'published', 'archived'] as Tab[]).find((x) => x === sp.get('tab')) ?? 'open'
  const setTab = (v: Tab) => setSp((cur) => { const n = new URLSearchParams(cur); if (v === 'open') n.delete('tab'); else n.set('tab', v); n.delete('page'); return n }, { replace: true })
  const t = useTableState({ defaultSort: tab === 'published' ? 'publishedAt' : 'created', defaultPageSize: 25, resetOn: tab })
  const pageQuery = { state: TAB_STATES[tab].join(','), ...t.query }
  const q = useQuery({ queryKey: releaseKeys.page(p.pid, p.ds, pageQuery), queryFn: () => releasesApi(p.pid, p.ds).page(pageQuery), placeholderData: (prev) => prev })
  const [creating, setCreating] = useState(false)
  const canWrite = p.can('content:write')
  const counts = useMemo(() => Object.fromEntries((Object.keys(TAB_STATES) as Tab[]).map((x) => [x, TAB_STATES[x].reduce((n, s) => n + (q.data?.counts[s] ?? 0), 0)])) as Record<Tab, number>, [q.data])
  const rows = q.data?.releases ?? []
  useAssistantLocation({ screen: 'releases', label: 'Releases', params: { tab, releases: counts[tab] } }) // TES-776
  return (
    <Page>
        <PageHeader title="Releases"
          description="Group changes to several documents and publish them together, now or at a set time. Preview a release with the release perspective."
          actions={canWrite && <Button onClick={() => setCreating(true)}><Plus />New release</Button>} />
        <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)}>
          <TabsList>
            {(['open', 'published', 'archived'] as Tab[]).map((t) => (
              <TabsTrigger key={t} value={t} className="capitalize">{t}{counts[t] > 0 && <Badge variant="secondary" className="ml-1 h-4 px-1 text-[10px] tabular-nums">{counts[t]}</Badge>}</TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
          : q.isLoading ? <div className="space-y-2" aria-busy="true">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-[68px] rounded-xl" />)}</div>
          : !rows.length ? (
            <EmptyState icon={Layers2} title={tab === 'open' ? 'No open releases' : tab === 'published' ? 'Nothing published from a release yet' : 'No archived releases'} variant="card"
              action={tab === 'open' && canWrite && <Button onClick={() => setCreating(true)}><Plus />Create a release</Button>}>
              {tab === 'open' ? 'Create a release, then add the documents it should publish together.' : 'Releases show up here once they reach this state.'}
            </EmptyState>
          ) : (
            <ul className={cn('space-y-2', q.isPlaceholderData && 'opacity-60 transition-opacity')} data-testid="release-list">
              {rows.map((r) => (
                <li key={r.id} data-prefetch={`release:${r.id}`}>{/* TES-787: read on hover or focus */}
                  <Link to={p.to('releases', r.id)} className="flex items-center gap-3 rounded-xl border bg-card p-3 transition-colors outline-none hover:bg-accent/50 focus-visible:ring-3 focus-visible:ring-ring/50 sm:p-4">
                    <div className={cn('flex size-9 shrink-0 items-center justify-center rounded-lg border', r.waiting ? 'bg-amber-500/10 text-amber-700 dark:text-amber-300' : r.state === 'scheduled' ? 'bg-violet-500/10 text-violet-700 dark:text-violet-300' : 'bg-muted/50 text-muted-foreground')}>
                      {r.state === 'scheduled' ? <CalendarClock className="size-4" /> : <Layers2 className="size-4" />}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex min-w-0 items-center gap-2"><span className="truncate font-medium">{r.title}</span>{r.error && <AlertCircle className="size-4 shrink-0 text-destructive" aria-label="Last publish failed" />}</div>
                      <div className="truncate text-xs text-muted-foreground">{when(r)} · {r.documentCount ?? 0} document{r.documentCount === 1 ? '' : 's'}</div>
                    </div>
                    <span className="hidden sm:inline-flex"><StateBadge release={r} /></span>
                    <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        {!q.error && (q.data?.total ?? 0) > 0 && (
          <Pagination page={t.page} pageSize={t.pageSize} total={q.data?.total} pageSizes={t.pageSizes} onPage={t.setPage} onPageSize={t.setPageSize} itemLabel="releases" busy={q.isFetching} />
        )}

      <ReleaseFormDialog open={creating} onOpenChange={setCreating} onSubmit={async (v) => {
        const r = await releasesApi(p.pid, p.ds).create(v)
        invalidateReleases(qc, p.pid, p.ds)
        toast.success('Release created')
        navigate(p.to('releases', r.id))
      }} />
    </Page>
  )
}

// ---------------------------------------------------------------- detail
function ReleaseDetail({ id }: { id: string }) {
  const p = useProject()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const rapi = releasesApi(p.pid, p.ds)
  const [, setPersp] = usePerspective(p.pid, p.ds)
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
  const [open, setOpen] = useState<string | null>(null)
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
    <div className={cn('space-y-4 py-6 sm:py-8', pageColumn())} aria-busy="true">
      <Skeleton className="h-6 w-56" /><Skeleton className="h-4 w-80" />
      {[0, 1, 2].map((i) => <Skeleton key={i} className="h-14 rounded-xl" />)}
    </div>
  )

  const open_ = r.state === 'active' || r.state === 'scheduled'
  const canAdd = r.state === 'active' && canWrite // TES-827: a scheduled release is locked
  const canSharePreview = open_ && p.can('preview:share') && previewSharing.data?.canShare !== false // TES-561, TES-888: Who can share
  const reviews = reviewsOf(report.data) // TES-584: versions that only miss an approval are not invalid
  const invalidCount = (report.data?.documents.filter((d) => !d.valid).length ?? 0) - reviews.ids.length
  const valid = report.data?.valid ?? false
  const publishBlock = !canPublish ? 'Your role cannot publish. Ask an editor to publish the release.' : !r.documents.length ? 'Add documents first.'
    : report.isLoading ? 'Checking…' : reviews.only ? 'Its documents need a review first.' : !valid ? (report.data?.error?.message ?? `${invalidCount} document${invalidCount === 1 ? '' : 's'} have errors.`) : ''
  const publish = () => act('publish', async () => {
    if (!(await confirmDialog({ title: `Publish “${r.title}” now?`, description: <>{r.documents.length === 1 ? 'Its document goes live.' : `All ${r.documents.length} documents go live at once.`} If one fails, nothing is published.{r.state === 'scheduled' && ' The schedule is replaced by publishing now.'}</>, confirmLabel: 'Publish release' }))) return
    await rapi.publish(id)
    toast.success('Release published', { description: `${r.documents.length} document${r.documents.length === 1 ? ' is' : 's are'} live.` })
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
  const editHref = (d: ReleaseDoc) => p.to('content', d.type, d.id)
  const openInEditor = (d: ReleaseDoc) => { if (open_) setPersp(r.id); navigate(editHref(d)) }

  return (
    <Page>
        <PageHeader back={{ to: p.to('releases'), label: 'Releases', testId: 'release-back' }} /* an item's page: the way back replaces the breadcrumb (TES-880) */
          title={<span className="flex flex-wrap items-center gap-2"><span className="break-words">{r.title}</span><StateBadge release={r} /></span>}
          description={<>
            {r.description && <span className="mb-1 block">{r.description}</span>}
            <span className="block">{when(r, r.state === 'active')}{r.reverts && <> · reverts <Link className="underline-offset-2 hover:underline" to={p.to('releases', r.reverts)}>{r.reverts}</Link></>}</span>
          </>}
          actions={<>
            {r.state === 'active' && canPublish && (
              <Tooltip><TooltipTrigger asChild><span tabIndex={publishBlock ? 0 : -1} className="rounded-md focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
                <Button variant="outline" onClick={() => setScheduling(true)} disabled={!!publishBlock || !!busy}><CalendarClock />Schedule</Button>
              </span></TooltipTrigger>{publishBlock && <TooltipContent>{publishBlock}</TooltipContent>}</Tooltip>
            )}
            {r.state === 'scheduled' && canPublish && <Button variant="outline" onClick={() => act('unschedule', () => rapi.unschedule(id), 'Unscheduled: the release is editable again')} disabled={!!busy}>{busy === 'unschedule' ? <Loader2 className="animate-spin" /> : <CalendarX2 />}Unschedule</Button>}
            {open_ && canPublish && (
              <Tooltip><TooltipTrigger asChild><span tabIndex={publishBlock ? 0 : -1} className="rounded-md focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
                <Button onClick={publish} disabled={!!publishBlock || !!busy} data-testid="publish-release">{busy === 'publish' ? <Loader2 className="animate-spin" /> : <Upload />}Publish now</Button>
              </span></TooltipTrigger>{publishBlock && <TooltipContent>{publishBlock}</TooltipContent>}</Tooltip>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button variant="outline" size="icon" aria-label="More release actions" disabled={!!busy}><MoreHorizontal /></Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-60">
                {open_ && canWrite && <DropdownMenuItem onSelect={() => setEditing(true)}><Pencil />Edit details</DropdownMenuItem>}
                {canSharePreview && <DropdownMenuItem onSelect={() => setSharing(true)} data-testid="menu-share"><Share2 />Share…</DropdownMenuItem>}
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
                {canPublish && (r.state === 'archived' || (r.state === 'active' && !r.documents.length)) && <DropdownMenuItem variant="destructive" onSelect={remove}><Trash2 />Delete release</DropdownMenuItem>}
              </DropdownMenuContent>
            </DropdownMenu>
          </>} />

        {r.state === 'active' && r.releaseType === 'scheduled' && r.publishAt && (
          <p className="flex items-start gap-2 rounded-lg border bg-muted/30 p-3 text-sm text-muted-foreground" data-testid="release-planned">
            <CalendarClock className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>Not scheduled yet, so it does not publish by itself. When its documents are ready, press <span className="font-medium text-foreground">Schedule</span>: the planned time is filled in.</span>
          </p>
        )}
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

        {open_ && reviews.ids.length > 0 && <ReleaseReviews releaseId={r.id} ids={reviews.ids} canWrite={canWrite} onChanged={refresh} onException={reviews.only && p.can('admin') ? () => setExceptionOpen(true) : undefined} />}
        {open_ && r.documents.length > 0 && !reviews.only && (
          <Notice tone={report.isLoading ? 'muted' : valid ? 'ok' : 'warn'} icon={report.isLoading ? Checking : undefined} data-testid="release-validation">
            {report.isLoading ? 'Validating the release…' : valid ? (r.documents.length === 1 ? 'Ready to publish: its document is valid.' : `Ready to publish: all ${r.documents.length} documents are valid together.`) : report.data?.error ? report.data.error.message : `${invalidCount} of ${r.documents.length} document${r.documents.length === 1 ? '' : 's'} would not publish.`}
          </Notice>
        )}

        <ReleaseSummarySection release={r} editable={open_ && canWrite} onSaved={refresh} />

        <section aria-labelledby="rel-docs" className="space-y-2">
          <div className="flex min-h-8 items-center justify-between gap-2">
            <h2 id="rel-docs" className="text-sm font-medium">Documents <span className="font-normal text-muted-foreground tabular-nums">{r.documents.length}</span></h2>
            {canAdd && r.documents.length > 0 && <Button size="sm" variant="outline" onClick={() => setAdding(true)} data-testid="add-documents"><Plus />Add documents</Button>}
          </div>
          {!r.documents.length ? (
            <EmptyState icon={FilePlus2} title={open_ ? 'No documents yet' : 'No documents'} variant="card"
              action={canAdd && <Button onClick={() => setAdding(true)} data-testid="add-documents"><Plus />Add documents</Button>}>
              {/* TES-827: the one hint of how documents get into a release */}
              {canAdd ? <>Add documents, or add one from its editor with <strong>Add to release</strong>.</>
                : r.state === 'scheduled' ? 'Unschedule the release to add documents.'
                : r.state === 'active' ? 'You need permission to edit content to add documents.'
                : 'It was archived before any document was added.'}
            </EmptyState>
          ) : (
            <ul className="divide-y rounded-xl border" data-testid="release-documents" data-peek-list="">
              {r.documents.map((d) => {
                const rep = report.data?.documents.find((x) => x.id === d.id)
                const TIcon = typeIcon(p.schema.types.find((t) => t.name === d.type))
                const expanded = open === d.id
                return (
                  <li key={d.id} {...peekAttrs({ id: d.id, type: d.type, title: d.title })}>{/* TES-788: Space or the eye peeks at the document */}
                    <div className="flex items-center pr-2">
                    <button type="button" onClick={() => setOpen(expanded ? null : d.id)} aria-expanded={expanded} data-peek-key=""
                      className="flex min-w-0 flex-1 items-center gap-3 px-3 py-2.5 text-left outline-none hover:bg-accent/40 focus-visible:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset">
                      {expanded ? <ChevronDown className="size-4 shrink-0 text-muted-foreground" /> : <ChevronRight className="size-4 shrink-0 text-muted-foreground" />}
                      <TIcon className="size-4 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{d.title || <span className="text-muted-foreground italic">Untitled</span>}</span>
                        <span className="block truncate text-xs text-muted-foreground">{typeLabel(p.schema, d.type)} · edited <TimeAgo date={d.updatedAt} /></span>{/* TES-820: the type's title, no document id */}
                      </span>
                      {d.outdated && open_ && <Tooltip><TooltipTrigger asChild><ToneBadge tone="warn" className="hidden sm:inline-flex">Outdated</ToneBadge></TooltipTrigger><TooltipContent className="max-w-64">The published document changed after this version was made. Publishing overwrites it.</TooltipContent></Tooltip>}
                      <ChangeBadge status={d.status} />
                      {rep && !rep.valid && reviews.ids.includes(d.id) ? <span className="shrink-0 text-xs text-muted-foreground" data-testid="release-needs-review">Needs a review</span> : rep && (rep.valid ? <Check className="size-4 shrink-0 text-emerald-600" aria-label="Valid" /> : <span className="flex shrink-0 items-center gap-1 text-xs text-destructive"><AlertCircle className="size-4" aria-hidden />{rep.errors.length}<span className="sr-only"> errors</span></span>)}
                    </button>
                    <PeekButton target={{ id: d.id, type: d.type, title: d.title }} />
                    </div>
                    {expanded && <VersionPanel releaseId={r.id} doc={d} open={open_} canWrite={canWrite && r.state === 'active'} onOpen={() => openInEditor(d)}
                      errors={reviews.ids.includes(d.id) ? [] : rep?.errors ?? []} onRemoved={() => { setOpen(null); refresh() }} />}
                  </li>
                )
              })}
            </ul>
          )}
        </section>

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

function ChangeBadge({ status }: { status: ReleaseDoc['status'] }) {
  const m: Record<ReleaseDoc['status'], { label: string; icon: ReactNode; tone: Tone }> = {
    new: { label: 'New', icon: <FilePlus2 className="size-3" />, tone: 'ok' },
    changed: { label: 'Changed', icon: <FilePen className="size-3" />, tone: 'info' },
    unpublish: { label: 'Unpublish', icon: <CircleOff className="size-3" />, tone: 'bad' },
  }
  const s = m[status]
  return <ToneBadge tone={s.tone} className="shrink-0 gap-1">{s.icon}<span className="max-sm:sr-only">{s.label}</span></ToneBadge>
}

/** The diff against published, validation errors and actions of one version. */
function VersionPanel({ releaseId, doc, open, canWrite, errors, onOpen, onRemoved }: {
  releaseId: string; doc: ReleaseDoc; open: boolean; canWrite: boolean; errors: { path: string; message: string }[]; onOpen: () => void; onRemoved: () => void
}) {
  const p = useProject()
  const v = useQuery({ queryKey: releaseKeys.version(p.pid, p.ds, releaseId, doc.id), queryFn: () => releasesApi(p.pid, p.ds).version(releaseId, doc.id) })
  const remove = async () => {
    if (!(await confirmDialog({ title: 'Remove from the release?', description: 'The changes made in this release are dropped. The draft and the published document stay as they are.', confirmLabel: 'Remove', destructive: true }))) return
    try { await releasesApi(p.pid, p.ds).removeVersion(releaseId, doc.id); toast.success('Removed from the release'); onRemoved() } catch (e) { toastError(e) }
  }
  return (
    <div className="space-y-3 border-t bg-muted/20 px-3 py-3 sm:px-10" data-testid="version-panel">
      {errors.length > 0 && (
        <ul className="space-y-1 text-sm">{errors.slice(0, 8).map((e, i) => <li key={i} className="flex gap-2 text-destructive"><AlertCircle className="mt-0.5 size-3.5 shrink-0" /><span className="min-w-0"><span className="font-mono text-xs">{e.path || '(document)'}</span> {e.message}</span></li>)}</ul>
      )}
      {v.error ? <ErrorState error={v.error} onRetry={() => v.refetch()} />
        : v.isLoading ? <div className="space-y-2">{[0, 1].map((i) => <Skeleton key={i} className="h-10" />)}</div>
        : doc.action === 'unpublish' ? <p className="text-sm text-muted-foreground">The release takes this document offline. Its content moves back to a draft.</p>
        : !v.data!.diff.length ? <p className="text-sm text-muted-foreground">No changes against the published version.</p>
        : <DiffList changes={v.data!.diff} isNew={!v.data!.published} />}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={onOpen}><FilePen />{open && canWrite ? 'Edit in the editor' : 'Open in the editor'}</Button>
        {canWrite && <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" onClick={remove}><Trash2 />Remove from release</Button>}
      </div>
    </div>
  )
}

function DiffList({ changes, isNew }: { changes: FieldChange[]; isNew: boolean }) {
  return (
    <div className="overflow-hidden rounded-lg border bg-background">
      <p className="border-b px-3 py-1.5 text-xs text-muted-foreground">{isNew ? 'New document: every field is added.' : `${changes.length} change${changes.length === 1 ? '' : 's'} against the published version`}</p>
      <ul className="divide-y">
        {changes.map((c, i) => (
          <li key={i} className="grid gap-1 px-3 py-2 text-sm sm:grid-cols-[minmax(0,10rem)_minmax(0,1fr)] sm:gap-3">
            <span className="truncate font-mono text-xs text-muted-foreground" title={c.path}>{c.path}</span>
            <span className="min-w-0 space-y-0.5">
              {c.op !== 'added' && <span className="block break-words text-red-700 line-through decoration-red-700/40 dark:text-red-400"><span className="sr-only">Before: </span>{fmt(c.before)}</span>}
              {c.op !== 'removed' && <span className="block break-words text-emerald-700 dark:text-emerald-400"><span className="sr-only">After: </span>{fmt(c.after)}</span>}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** Short readable form of a field value. */
function fmt(v: unknown): string {
  if (v === undefined || v === null || v === '') return '(empty)'
  if (typeof v === 'string') return v.length > 240 ? `${v.slice(0, 240)}…` : v
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  if (Array.isArray(v)) {
    const text = v.filter((b: any) => b?._type === 'block').map((b: any) => (b.children ?? []).map((c: any) => c.text ?? '').join('')).join(' ')
    return text ? fmt(text) : `${v.length} item${v.length === 1 ? '' : 's'}`
  }
  const o = v as Record<string, unknown>
  if (typeof o._ref === 'string') return `→ ${o._ref}`
  if (typeof o.current === 'string') return o.current
  if (o.asset && typeof (o.asset as any)._ref === 'string') return `${o._type === 'image' ? 'Image' : 'File'} ${(o.asset as any)._ref}`
  const s = JSON.stringify(v)
  return s.length > 240 ? `${s.slice(0, 240)}…` : s
}
