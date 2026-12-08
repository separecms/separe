// TES-736: Settings › Data › Backups › <snapshot>: one snapshot's page (settings/data/backups/<id>?target=<target id>),
// after the detail pages of 2026-11-16 (an activity event, a member, a dataset): a back link to the list with its
// filters, the header with the kind and the actions of the row menu, what it holds per dataset, both of its sizes,
// who made it and when, and its activity (created, copied, downloaded, restored, deleted on any target).
import { useMemo, type ReactNode } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { Archive, Copy, Download, FileDiff, FileWarning, History, Info, Lock, MoreHorizontal, RotateCcw, SearchX, Trash2 } from 'lucide-react'
import { useProject } from '@/lib/project'
import { ago, fullDate } from '@/lib/time'
import { dkeys, type SnapshotDetail } from '@/lib/dataops'
import { SIZE_HELP, SNAPSHOT_KINDS, creatorWords, documentWords, fileWords, isQuietKind, kindLabel, snapshotIdTime, snapshotTitle } from '@/lib/snapshots'
import { activityApi, activityKeys, type ActivityEvent } from '@/lib/activity'
import { searchWithout } from '@/lib/detail-pages'
import { ApiError } from '@/lib/api'
import { formatBytes, plural } from '@/lib/format'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Skeleton } from '@/components/ui/skeleton'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { ToneBadge } from '@/components/app/ToneBadge'
import { CopyButton, EmptyState, ErrorState, SectionCard } from '@/components/app/common'
import { DataTable, type Column } from '@/components/app/data-table'
import { BackLink, DetailHeader, DetailMissing, DetailSkeleton } from '@/components/app/detail-page'
import { KindBadge, kindIcon, useDataops, useSnapshotActions } from '@/components/dataops/Snapshots'
import { ActorAvatar, actorName, EventTime, OutcomeBadge, ViaBadge } from '@/screens/activity/parts'
import { activityBase } from '@/screens/activity/source'
import { ReadOnlyNotice } from '@/screens/settings/shared'
import { snapshotHref, snapshotWhen } from './BackupsSettings'
import { cn } from '@/lib/utils'

export function SnapshotPage({ id }: { id: string }) {
  const p = useProject()
  const d = useDataops()
  const loc = useLocation()
  const [params] = useSearchParams()
  const target = params.get('target') || undefined
  const admin = p.can('admin')
  const list = `${p.to('settings', 'data', 'backups')}${searchWithout(loc.search, ['target'])}`
  const back = <BackLink to={list}>Backups</BackLink>
  const q = useQuery({ queryKey: dkeys.snapshot(p.pid, id, target), queryFn: () => d.snapshot(id, target), enabled: admin, retry: (c, e) => !(e instanceof ApiError && (e.status === 404 || e.status === 403)) && c < 2 })
  if (!admin) return <div className="space-y-6">{back}<ReadOnlyNotice /></div>
  if (q.error) {
    const missing = q.error instanceof ApiError && q.error.status === 404
    return (
      <DetailMissing back={back} testId="snapshot-page" missing={missing} icon={SearchX} title="Snapshot not found" heading="Snapshot"
        backTo={list} backLabel="Back to Backups" error={q.error} onRetry={() => q.refetch()}>
        It may have been deleted, by hand or by a schedule's retention, or it is stored on another target.
      </DetailMissing>
    )
  }
  if (!q.data) return <DetailSkeleton back={back} label="Loading the snapshot" testId="snapshot-page" cards={3} />
  return <SnapshotBody s={q.data} back={back} list={list} />
}

function SnapshotBody({ s, back, list }: { s: SnapshotDetail; back: ReactNode; list: string }) {
  const p = useProject()
  const d = useDataops()
  const navigate = useNavigate()
  const loc = useLocation()
  const targets = useQuery({ queryKey: dkeys.targets(p.pid), queryFn: d.targets })
  const ref = useMemo(() => ({ id: s.id, targetId: s.targetId, createdAt: s.createdAt, label: s.label, summary: { datasets: s.datasets } }), [s])
  const actions = useSnapshotActions({ targets: targets.data?.targets ?? [], onChanged: () => {}, onDeleted: () => navigate(list) })
  const Icon = kindIcon(s.kind)
  const who = creatorWords(s.createdBy)
  const documents = s.datasets.reduce((n, x) => n + x.documents, 0)
  const drafts = s.datasets.reduce((n, x) => n + x.drafts, 0)
  const restoredHref = s.restoreOf ? snapshotHref(p.to('settings', 'data', 'backups'), { id: s.restoreOf.id, targetId: s.restoreOf.targetId ?? 'local' }, searchWithout(loc.search, ['target'])) : null
  const others = actions.others(ref)
  return (
    <div className="space-y-6" data-testid="snapshot-page" data-state="ready" data-id={s.id} data-kind={s.kind}>
      <DetailHeader back={back}
        leading={<span aria-hidden className="flex size-10 items-center justify-center rounded-xl border bg-muted/50 text-muted-foreground"><Icon className="size-5" /></span>}
        title={<span data-testid="snapshot-page-title">{snapshotTitle(s, snapshotWhen)}</span>}
        badges={<>
          <KindBadge kind={s.kind} />
          {s.encrypted && <Badge variant="outline" className="h-5 gap-1 px-1.5 text-[11px] font-normal"><Lock className="size-3" aria-hidden />Encrypted</Badge>}
          {s.missingAssets.length > 0 && <ToneBadge tone="warn" className="h-5 gap-1 px-1.5 text-[11px] font-normal"><FileWarning className="size-3" aria-hidden />{plural(s.missingAssets.length, 'file')} missing</ToneBadge>}
        </>}
        subtitle={<span data-testid="snapshot-page-when"><time dateTime={s.createdAt}>{ago(s.createdAt)}</time> · <span className="tabular-nums">{fullDate(s.createdAt)}</span>{who && <> · by <span className="text-foreground" data-testid="snapshot-page-by">{who}</span></>}</span>}
        actions={<>
          <Button variant="outline" size="sm" onClick={() => actions.compare(ref)}><FileDiff />Compare…</Button>
          <Button size="sm" onClick={() => actions.restore(ref)}><RotateCcw />Restore…</Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button variant="outline" size="icon-sm" aria-label="More actions"><MoreHorizontal /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem asChild><a href={actions.downloadUrl(ref)} download><Download />Download .tar.gz</a></DropdownMenuItem>
              {others.length > 0 && <DropdownMenuItem onSelect={() => actions.copy(ref)}><Copy />Copy to another target…</DropdownMenuItem>}
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={() => actions.remove(ref)}><Trash2 />Delete…</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </>} />

      {s.restoreOf ? (
        <Alert data-testid="snapshot-restore-of"><Info />
          <AlertTitle>Taken before a restore</AlertTitle>
          <AlertDescription>
            <p>The server saved the project as it was before the snapshot {s.restoreOf.label ? <>“{s.restoreOf.label}” </> : null}of {fullDate(s.restoreOf.createdAt ?? snapshotIdTime(s.restoreOf.id))} was restored. Restoring this one undoes that restore.</p>
            {s.restoreOf.exists && restoredHref ? <Link className="font-medium underline underline-offset-4" to={restoredHref} data-testid="snapshot-restore-of-link">Open the restored snapshot</Link>
              : <p className="text-muted-foreground">The restored snapshot has been deleted since.</p>}
          </AlertDescription>
        </Alert>
      ) : isQuietKind(s.kind) && (
        <Alert><Info /><AlertTitle>{kindLabel(s.kind)} snapshot</AlertTitle><AlertDescription>{SNAPSHOT_KINDS[s.kind]?.hint}.</AlertDescription></Alert>
      )}
      {s.missingAssets.length > 0 && (
        <Alert variant="destructive" data-testid="snapshot-missing"><FileWarning />
          <AlertTitle>{plural(s.missingAssets.length, 'file was', 'files were')} missing on the server</AlertTitle>
          <AlertDescription>
            <p>When the snapshot was taken, these files were already gone from the server's storage. A restore brings back the documents that use them, without the files: upload them again afterwards.</p>
            <ul className="mt-1 max-h-40 overflow-auto font-mono text-xs [overflow-wrap:anywhere]">{s.missingAssets.slice(0, 50).map((f) => <li key={f}>{f}</li>)}</ul>
            {s.missingAssets.length > 50 && <p className="text-xs">And {plural(s.missingAssets.length - 50, 'more file')}.</p>}
          </AlertDescription>
        </Alert>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="snapshot-stats">
        <Stat label="Documents" value={documents.toLocaleString('en')} sub={drafts ? `${plural(drafts, 'draft')} among them` : 'no drafts'} testId="snapshot-stat-documents" />
        <Stat label="Files" value={s.assets.length.toLocaleString('en')} sub={formatBytes(s.sizes.files)} testId="snapshot-stat-files" />
        <Stat label="Full size" value={formatBytes(s.sizes.total)} sub="what a restore brings back" title={SIZE_HELP.full} testId="snapshot-stat-total" />
        <Stat label="Added" value={s.sizes.added === null ? 'Unknown' : formatBytes(s.sizes.added)} sub={s.sizes.added === null ? 'found by a rescan of the target' : `stored on ${s.target} by this snapshot`} title={SIZE_HELP.added} testId="snapshot-stat-added" />
      </div>

      <SectionCard title="Contents" description="Every document of each dataset (drafts and asset documents included), with its comments." bodyClassName="p-0 sm:p-0">
        <DataTable label="Datasets in this snapshot" testId="snapshot-datasets" flush maxHeight={null} hidePager rows={s.datasets} rowKey={(x) => x.name}
          columns={[
            { id: 'name', header: 'Dataset', className: 'pl-4 sm:pl-5', headerClassName: 'pl-4 sm:pl-5', cell: (x) => (
              <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5"><span className="font-medium">{x.name}</span><Badge variant="outline" className="h-5 px-1.5 text-[11px] font-normal">{x.visibility}</Badge></span>
            ) },
            { id: 'documents', header: 'Documents', cell: (x) => <span className="whitespace-nowrap">{documentWords(x)}</span> },
            { id: 'comments', header: 'Comments', align: 'right', showFrom: 'sm', className: 'tabular-nums', cell: (x) => (x.comments ? x.comments.count.toLocaleString('en') : <span className="text-muted-foreground" title="Snapshots made before comments were backed up do not hold them">–</span>) },
            { id: 'bytes', header: 'Packed', align: 'right', showFrom: 'md', className: 'pr-4 tabular-nums sm:pr-5', headerClassName: 'pr-4 sm:pr-5', title: 'The dataset\'s documents and comments as stored, compressed', cell: (x) => formatBytes(x.bytes) },
          ] satisfies Column<SnapshotDetail['datasets'][number]>[]} />
        <p className="border-t px-4 py-3 text-sm text-muted-foreground sm:px-5" data-testid="snapshot-discussions">
          {s.discussions ? <>{plural(s.discussions.count, 'discussion')} of the project{s.discussions.count ? ', with their posts' : ''}.</> : 'Discussions are not in this snapshot (it is older than their backup).'} {fileWords(s.assets.length)}, stored once on the target and shared with its other snapshots.
        </p>
      </SectionCard>

      <div className="grid items-start gap-6 md:grid-cols-2" data-testid="snapshot-facts">
        <FactCard title="Snapshot" testId="snapshot-facts-main">
          <Fact label="Taken"><time dateTime={s.createdAt}>{fullDate(s.createdAt)}</time><span className="block text-xs text-muted-foreground">{ago(s.createdAt)}</span></Fact>
          <Fact label="Made by" testId="snapshot-fact-by">{who ?? <span className="text-muted-foreground">Not recorded</span>}{s.createdBy?.kind === 'system' && <span className="block text-xs text-muted-foreground">Taken on its own, as part of another operation</span>}</Fact>
          <Fact label="Kind"><span className="inline-flex flex-wrap items-center gap-2"><KindBadge kind={s.kind} /><span className="text-xs text-muted-foreground">{SNAPSHOT_KINDS[s.kind]?.hint}</span></span></Fact>
          <Fact label="Label">{s.label || <span className="text-muted-foreground">None</span>}</Fact>
          {s.schedule && <Fact label="Schedule">{s.schedule.name ?? s.schedule.id}{!s.schedule.exists && <span className="block text-xs text-muted-foreground">The schedule has been deleted.</span>}</Fact>}
          <Fact label="Target">{s.target}{s.encrypted && <span className="block text-xs text-muted-foreground">Encrypted on the target with the server's key</span>}</Fact>
          <Fact label="Schema">Version {s.schema.version} · {plural(s.schema.types.length, 'type')}</Fact>
        </FactCard>
        <FactCard title="Size" testId="snapshot-facts-size">
          <Fact label="Full size" hint={SIZE_HELP.full}>{formatBytes(s.sizes.total)}</Fact>
          <Fact label="Added" hint={SIZE_HELP.added}>{s.sizes.added === null ? 'Unknown: the snapshot was found by a rescan of its target' : formatBytes(s.sizes.added)}</Fact>
          <Fact label="Data" hint="Its documents, comments and discussions as stored">{formatBytes(s.sizes.data)}</Fact>
          <Fact label="Files" hint="Every file it uses">{formatBytes(s.sizes.files)} in {fileWords(s.assets.length)}</Fact>
          <Fact label="Uncompressed" hint="Its documents before compression">{s.sizes.documents === null ? <span className="text-muted-foreground">Not recorded</span> : formatBytes(s.sizes.documents)}</Fact>
          <Fact label="Compression">{s.compression === 'none' ? 'None' : s.compression === 'zstd' ? 'Zstandard' : 'gzip'}</Fact>
        </FactCard>
      </div>

      <SnapshotActivity id={s.id} targets={targets.data?.targets ?? []} />

      <SectionCard title="Technical ids" description="For agents (get_snapshot), the HTTP API and the CLI (separe-server backup inspect)." bodyClassName="p-0 sm:p-0">
        <dl className="divide-y" data-testid="snapshot-ids">
          {([['Snapshot', s.id, 'snapshot-id'], ['Target', s.targetId, 'snapshot-target-id'], ['Schedule', s.schedule?.id, 'snapshot-schedule-id']] as const).filter(([, v]) => !!v).map(([label, v, testId]) => (
            <div key={label} className="flex min-w-0 items-center gap-3 px-4 py-2 sm:px-5" data-testid={testId}>
              <dt className="w-20 shrink-0 text-xs text-muted-foreground">{label} id</dt>
              <dd className="min-w-0 flex-1 font-mono text-xs break-all">{v}</dd>
              <CopyButton text={v!} label={`Copy ${label.toLowerCase()} id`} size="icon-sm" variant="ghost" className="size-7 shrink-0 text-muted-foreground" />
            </div>
          ))}
        </dl>
      </SectionCard>
      {actions.dialogs}
    </div>
  )
}

function Stat({ label, value, sub, title, testId }: { label: string; value: ReactNode; sub: ReactNode; title?: string; testId?: string }) {
  return (
    <div className="min-w-0 rounded-xl border bg-card p-4" title={title} data-testid={testId}>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 text-xl font-semibold tracking-tight tabular-nums [overflow-wrap:anywhere]">{value}</div>
      <div className="mt-0.5 text-xs text-muted-foreground [overflow-wrap:anywhere]">{sub}</div>
    </div>
  )
}

function FactCard({ title, children, testId }: { title: string; children: ReactNode; testId: string }) {
  return (
    <section className="min-w-0 rounded-xl border bg-card" aria-labelledby={`${testId}-h`} data-testid={testId}>
      <h2 id={`${testId}-h`} className="border-b px-4 py-3 text-sm font-semibold sm:px-5">{title}</h2>
      <dl className="divide-y">{children}</dl>
    </section>
  )
}
function Fact({ label, children, hint, testId }: { label: string; children: ReactNode; hint?: ReactNode; testId?: string }) {
  return (
    <div className="grid min-w-0 gap-x-4 gap-y-0.5 px-4 py-2.5 sm:grid-cols-[7rem_minmax(0,1fr)] sm:px-5" data-testid={testId}>
      <dt className="text-xs text-muted-foreground sm:pt-0.5">{label}</dt>
      <dd className="min-w-0 text-sm [overflow-wrap:anywhere]">{children}{hint && <span className="block text-xs text-muted-foreground">{hint}</span>}</dd>
    </div>
  )
}

/** The snapshot's events (GET …/activity?targetType=snapshot&target=<id>): for readers of the activity log. */
function SnapshotActivity({ id, targets }: { id: string; targets: { id: string; name: string }[] }) {
  const p = useProject()
  const allowed = p.can('activity:read')
  const api = useMemo(() => activityApi(activityBase('project', p.pid)), [p.pid])
  const q = useQuery({
    queryKey: activityKeys.of(p.pid, 'snapshot', { id }), enabled: allowed,
    queryFn: () => api.list({ targetType: 'snapshot', target: id, page: 1, pageSize: 50, sort: 'time', order: 'desc' }),
  })
  const more = `${p.to('activity')}?${new URLSearchParams({ targetType: 'snapshot', target: id, range: '1y' })}`
  const targetOf = (e: ActivityEvent) => { const t = e.details?.target ?? e.details?.to; return typeof t === 'string' ? targets.find((x) => x.id === t || x.name === t)?.name ?? (t === 'local' ? 'Local (server disk)' : t) : null }
  const base = p.to('settings', 'data', 'backups')
  return (
    <SectionCard title="Activity" description="Who created, copied, downloaded, restored or deleted this snapshot, on any target." bodyClassName="p-0 sm:p-0"
      actions={allowed && q.data && q.data.items.length > 0 ? <Button variant="ghost" size="sm" asChild><Link to={more}><History />Open in Activity</Link></Button> : undefined}>
      <div data-testid="snapshot-activity">
        {!allowed ? <p className="px-4 py-4 text-sm text-muted-foreground sm:px-5" data-testid="snapshot-activity-hidden">Your role cannot read the activity log (activity:read), so this snapshot's activity is not shown.</p>
          : q.error ? <ErrorState className="m-4" error={q.error} onRetry={() => q.refetch()} />
          : !q.data ? <div className="space-y-2 p-4" aria-busy="true">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-10" />)}</div>
          : !q.data.items.length ? <EmptyState size="compact" icon={Archive} title="No activity recorded">Its creation may be older than the activity log keeps.</EmptyState>
          : (
            <ol className="divide-y">
              {q.data.items.map((e) => {
                const where = targetOf(e)
                const safety = typeof e.details?.safetySnapshot === 'string' ? e.details.safetySnapshot : null
                return (
                  <li key={e.id} className={cn('flex gap-2.5 px-4 py-2.5 sm:px-5', e.outcome !== 'success' && 'bg-amber-500/[0.04]')} data-testid="snapshot-activity-row" data-action={e.action}>
                    <ActorAvatar e={e} size="sm" />
                    <div className="min-w-0 flex-1 space-y-1">
                      <p className="text-sm leading-snug break-words">{e.summary} <OutcomeBadge e={e} />{where && <span className="text-muted-foreground"> · {where}</span>}</p>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                        <span className="font-medium text-foreground/80">{actorName(e)}</span>
                        <ViaBadge e={e} drill={false} />
                        <EventTime iso={e.ts}>{ago(e.ts)}</EventTime>
                        {safety && <Link className="underline underline-offset-4" to={snapshotHref(base, { id: safety, targetId: 'local' }, '')}>Safety snapshot</Link>}
                      </div>
                    </div>
                    <Button variant="ghost" size="sm" className="h-7 shrink-0 self-start px-2 text-xs" asChild><Link to={`${p.to('activity')}/${encodeURIComponent(e.id)}`} aria-label={`Open the event: ${e.summary}`}>Details</Link></Button>
                  </li>
                )
              })}
            </ol>
          )}
      </div>
    </SectionCard>
  )
}
