// Settings › Data › Datasets › <name>: technical details, statistics and operations of one dataset (GET …/datasets/:name).
import { useMemo, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Activity, ArrowRightLeft, BarChart3, Copy, Database, DatabaseBackup, Download, ExternalLink, FileText, FolderOpen, History, Image, KeyRound,
  Loader2, Lock, Globe, Scissors, Snowflake, Star, Trash2, type LucideIcon,
} from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { qk } from '@/lib/queries'
import { absoluteTime, datasetKey, datasetsApi, freezeText, type DatasetDetail as Detail, type DatasetOperation } from '@/lib/datasets'
import { dataopsApi, dkeys, KIND_LABEL } from '@/lib/dataops'
import { Button } from '@/components/ui/button'
import { TimeAgo } from '@/components/app/TimeAgo'
import { Badge } from '@/components/ui/badge'
import { Switch } from '@/components/ui/switch'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { DataTable, type Column } from '@/components/app/data-table'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { BackLink } from '@/components/app/detail-page'
import { PageTrail } from '@/components/app/layout'
import { CodeBlock, CopyButton, EmptyState, ErrorState, PageHeader, SectionCard } from '@/components/app/common'
import { describeError } from '@/lib/api'
import { cn } from '@/lib/utils'
import type { Dataset } from '@/lib/types'
import { CopyDatasetDialog, DeleteDatasetDialog } from './Datasets'
import { toastError } from '@/lib/toast'
import { formatBytes, plural } from '@/lib/format'

const n = (x: number) => x.toLocaleString('en')
const pct = (x: number | null) => (x === null ? '–' : `${(x * 100).toFixed(x > 0 && x < 0.01 ? 2 : 1)} %`)

const NO_TRAIL: never[] = []

export function DatasetDetail({ name }: { name: string }) {
  const p = useProject()
  const q = useQuery({ queryKey: datasetKey(p.pid, name), queryFn: () => datasetsApi(p.papi).detail(name), retry: (c, e: any) => e?.status !== 404 && e?.status !== 403 && c < 2 })
  const back = p.to('settings', 'data')
  return (
    <div className="space-y-6" data-testid="dataset-detail">
      {/* The back link of every detail page (a member, an AI run): one way back instead of a breadcrumb and an arrow. */}
      <BackLink to={back}>Datasets</BackLink>
      <PageTrail.Provider value={NO_TRAIL}>{/* 2026-12-21: the back link replaces the Settings breadcrumb, not both (TES-880) */}
        {q.isPending ? <DetailSkeleton name={name} back={back} />
          : q.isError ? <DetailError error={q.error} name={name} back={back} onRetry={() => q.refetch()} />
          : <DetailBody d={q.data} />}
      </PageTrail.Provider>
    </div>
  )
}

function DetailSkeleton({ name, back }: { name: string; back: string }) {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading dataset details">
      <PageHeader title={<span className="font-mono">{name}</span>} bordered description={<Skeleton className="h-4 w-64 max-w-full" />} />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-24 rounded-xl" />)}</div>
      <Skeleton className="h-56 rounded-xl" />
      <Skeleton className="h-40 rounded-xl" />
    </div>
  )
}

function DetailError({ error, name, back, onRetry }: { error: unknown; name: string; back: string; onRetry: () => void }) {
  const status = (error as { status?: number })?.status
  if (status === 404 || status === 403) {
    return (
      <EmptyState variant="card" icon={Database} title={status === 404 ? `No dataset named “${name}”` : `You can’t open “${name}”`}
        action={<Button variant="outline" asChild><Link to={back}>Back to datasets</Link></Button>}>
        {status === 404 ? 'It may have been deleted or renamed.' : describeError(error).description ?? 'Your role or token is limited to other datasets.'}
      </EmptyState>
    )
  }
  return <ErrorState error={error} onRetry={onRetry} />
}

function DetailBody({ d }: { d: Detail }) {
  const p = useProject()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const api = useMemo(() => datasetsApi(p.papi), [p.papi])
  const ds = d.dataset
  const asDataset: Dataset = { id: ds.id, projectId: p.pid, name: ds.name, visibility: ds.visibility, contentVersion: 0, createdAt: ds.createdAt }
  const ops = Object.fromEntries(d.operations.map((o) => [o.id, o])) as Record<DatasetOperation['id'], DatasetOperation>
  const [copying, setCopying] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [pruning, setPruning] = useState(false)
  const [freezing, setFreezing] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const refresh = async () => { await Promise.all([qc.invalidateQueries({ queryKey: datasetKey(p.pid, ds.name) }), qc.invalidateQueries({ queryKey: qk.project(p.pid) })]) }
  const run = async (id: string, fn: () => Promise<unknown>, done: string) => {
    setBusy(id)
    try { await fn(); await refresh(); toast.success(done) } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  const contentHref = (type?: string) => `/p/${p.pid}/${encodeURIComponent(ds.name)}${type ? `/content/${encodeURIComponent(type)}` : ''}`
  const analyticsOn = p.moduleOn('analytics') && p.can('analytics:read')
  const analyticsHref = `${p.to('analytics')}?range=7d&dataset=${encodeURIComponent(ds.name)}`
  const urls: [string, string][] = [['Query', d.urls.query], ['Document', d.urls.doc], ['Mutate', d.urls.mutate], ['Actions', d.urls.actions],
    ['Upload images', d.urls.assets.images], ['Upload files', d.urls.assets.files], ['Media files', d.urls.media], ['Live events', d.urls.live]]

  return (
    <div className="space-y-6">
      <PageHeader
        title={<span className="font-mono">{ds.name}</span>}
        badge={<span className="flex flex-wrap items-center gap-1.5 font-sans">
          {ds.default && <Badge variant="secondary">default</Badge>}
          {ds.name === p.ds && <Badge variant="outline">current</Badge>}
          <Badge variant="outline" className="gap-1">{ds.visibility === 'public' ? <Globe className="size-3" /> : <Lock className="size-3" />}{ds.visibility}</Badge>
          {ds.frozen && <Badge variant="outline" className="gap-1" data-testid="dataset-frozen-badge"><Snowflake className="size-3" />read-only</Badge>}
        </span>}
        description={<span className="flex flex-wrap gap-x-3 gap-y-1">
          <span>Created {absoluteTime(ds.createdAt)}</span>
          <span className="inline-flex min-w-0 items-center gap-1">ID <code className="font-mono text-xs [overflow-wrap:anywhere]">{ds.id}</code></span>
        </span>}
        actions={<Button variant="outline" asChild><Link to={contentHref()}><FolderOpen />Open content</Link></Button>}
        bordered
      />

      {/* ---- TES-536: frozen */}
      {ds.frozen && (
        <Alert data-testid="dataset-frozen">
          <Snowflake aria-hidden />
          <AlertTitle>This dataset is read-only</AlertTitle>
          <AlertDescription className="space-y-2">
            <p>Frozen {freezeText(ds.frozen)} since <TimeAgo date={ds.frozen.at} title={absoluteTime(ds.frozen.at)} />. Every write is refused: editing, publishing, uploads, imports, form submissions and agents. Reads and the website keep working.</p>
            {ds.frozen.operation && <p>If that operation stopped, the freeze ends by itself <TimeAgo date={ds.frozen.operation.expiresAt} />; an admin can unfreeze it now.</p>}
            {ops.unfreeze && (ops.unfreeze.allowed
              ? <Button variant="outline" size="sm" disabled={busy === 'unfreeze'} data-testid="dataset-unfreeze"
                onClick={() => run('unfreeze', () => api.update(ds.name, { frozen: false }), `${ds.name} is writable again`)}>{busy === 'unfreeze' && <Loader2 className="animate-spin" />}Unfreeze</Button>
              : <p className="text-muted-foreground">{ops.unfreeze.reason}</p>)}
          </AlertDescription>
        </Alert>
      )}

      {/* ---- stats */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="dataset-stats">
        <Stat icon={FileText} label="Documents" value={n(d.documents.published)} testid="stat-documents"
          sub={`published · ${plural(d.documents.drafts, 'draft')}${d.documents.versions ? ` · ${plural(d.documents.versions, 'version')} in ${plural(d.documents.releases, 'release')}` : ''}`} />
        <Stat icon={Image} label="Assets" value={n(d.assets.count)} testid="stat-assets" sub={`${formatBytes(d.assets.bytes) || '0 B'} · ${plural(d.assets.images.count, 'image')}, ${plural(d.assets.files.count, 'file')}`}
          href={`${contentHref()}/media?view=storage`} hrefLabel="Media storage" />
        <Stat icon={History} label="Revisions" value={n(d.history.revisions)} testid="stat-revisions"
          sub={plural(d.history.transactions, 'transaction')} />
        <Stat icon={Activity} label="Requests, 7 days" testid="stat-requests"
          value={d.requests ? n(d.requests.requests) : '–'}
          sub={d.requests ? `${pct(d.requests.errorRate)} errors · Studio not counted` : d.unavailable.find((u) => u.field === 'requests')?.reason ?? 'Not available'}
          href={analyticsOn ? analyticsHref : undefined} hrefLabel="Analytics" />
      </div>

      {/* ---- documents per type */}
      <SectionCard title="Documents per type" description="Published documents, drafts and versions in open releases, largest first." bodyClassName="p-0 sm:p-0">
        {d.documents.types.length === 0
          ? <EmptyState icon={FileText} title="No documents yet" action={<Button variant="outline" size="sm" asChild><Link to={contentHref()}>Open content</Link></Button>}>Documents written to this dataset show up here by type.</EmptyState>
          : <DataTable label="Documents per type" testId="dataset-types" flush maxHeight={null} hidePager rows={d.documents.types} rowKey={(t) => t.type}
            columns={[
              { id: 'type', header: 'Type', className: 'pl-4 sm:pl-5', headerClassName: 'pl-4 sm:pl-5', cell: (t) => (
                <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                  {t.inSchema ? <Link className="font-medium [overflow-wrap:anywhere] hover:underline" to={contentHref(t.type)}>{t.title}</Link> : <span className="font-medium [overflow-wrap:anywhere]">{t.title}</span>}
                  <code className="hidden truncate text-xs text-muted-foreground @2xl:inline">{t.type}</code>
                  {t.private && <Badge variant="outline" className="shrink-0">private</Badge>}
                  {!t.inSchema && <Badge variant="outline" className="shrink-0" title="Documents of a type the schema no longer has">not in schema</Badge>}
                </div>
              ) },
              { id: 'published', header: 'Published', align: 'right', className: 'tabular-nums', cell: (t) => n(t.published) },
              { id: 'drafts', header: 'Drafts', align: 'right', className: 'tabular-nums', cell: (t) => n(t.drafts) },
              { id: 'versions', header: 'Versions', align: 'right', showFrom: 'lg', className: 'pr-4 tabular-nums sm:pr-5', headerClassName: 'pr-4 sm:pr-5', cell: (t) => n(t.versions) },
            ] satisfies Column<Detail['documents']['types'][number]>[]} />}
        {d.unavailable.filter((u) => u.field === 'documents.types').map((u) => <p key={u.field} className="border-t px-4 py-3 text-sm text-muted-foreground sm:px-5">{u.reason}.</p>)}
      </SectionCard>

      {/* ---- activity and storage */}
      <SectionCard title="Activity and storage">
        <dl className="grid gap-x-8 gap-y-4 text-sm sm:grid-cols-2">
          <Fact label="Last write">
            {d.lastWrite ? <><TimeAgo date={d.lastWrite.at} title={absoluteTime(d.lastWrite.at)} />{d.lastWrite.author && <> by <span className="font-medium">{d.lastWrite.author.name}</span>{d.lastWrite.author.kind === 'token' && ' (token)'}</>}
              <span className="block text-xs text-muted-foreground">{absoluteTime(d.lastWrite.at)}</span></> : <span className="text-muted-foreground">Nothing written yet</span>}
          </Fact>
          <Fact label="Storage on disk">
            {d.storage.bytes !== null ? formatBytes(d.storage.bytes) || '0 B' : <span className="text-muted-foreground">Not measured</span>}
            <span className="block text-xs text-muted-foreground">{d.storage.note}</span>
          </Fact>
          <Fact label="Assets">
            {plural(d.assets.images.count, 'image')} ({formatBytes(d.assets.images.bytes) || '0 B'}), {plural(d.assets.files.count, 'file')} ({formatBytes(d.assets.files.bytes) || '0 B'})
          </Fact>
          <Fact label="History">
            {plural(d.history.revisions, 'revision')}{d.history.oldestRevision && <>, the oldest from {absoluteTime(d.history.oldestRevision)}</>}
            <span className="block text-xs text-muted-foreground">Retention: {d.history.retention.enabled ? `revisions older than ${d.history.retention.days} days are pruned, keeping the newest ${d.history.retention.keepLast} per document` : 'off, every revision is kept'} (project-wide, <Link className="underline underline-offset-2" to={p.to('settings', 'retention')}>Data retention</Link>).</span>
          </Fact>
        </dl>
      </SectionCard>

      {/* ---- API */}
      <SectionCard title="API" description={<>Endpoints of this dataset. The path takes <code className="text-xs">v1</code> or a dated API version such as <code className="text-xs">v2026-11-01</code>.</>}>
        <div className="space-y-4">
          <ul className="divide-y rounded-lg border" data-testid="dataset-urls">
            {urls.map(([label, url]) => (
              <li key={label} className="flex items-center gap-3 px-3 py-2">
                <div className="min-w-0 flex-1"><div className="text-xs text-muted-foreground">{label}</div><code className="block font-mono text-xs [overflow-wrap:anywhere]">{url}</code></div>
                <CopyButton text={url} size="icon-sm" variant="ghost" label={`Copy the ${label.toLowerCase()} URL`} className="shrink-0" />
              </li>
            ))}
          </ul>
          <CodeBlock label="separe client" lang="ts" code={d.client} />
        </div>
      </SectionCard>

      {/* ---- access */}
      <AccessCard d={d} />

      {/* ---- operations */}
      <SectionCard title="Operations" description="Each operation names the permission it needs; unavailable ones say why.">
        <div className="divide-y" data-testid="dataset-operations">
          <OpRow op={ops.visibility} icon={ds.visibility === 'public' ? Globe : Lock} title="Public"
            text={ds.visibility === 'public'
              ? 'Anyone can read the published documents of public types without a token. Turning this off breaks websites that read without a token.'
              : 'Every read needs a token with content:read. Turning this on serves published documents of public types to anyone; drafts and private types stay protected.'}
            control={<Switch checked={ds.visibility === 'public'} disabled={!ops.visibility.allowed || busy === 'visibility'} aria-label="Public dataset" data-testid="dataset-visibility"
              onCheckedChange={(v) => run('visibility', () => api.update(ds.name, { visibility: v ? 'public' : 'private' }), `${ds.name} is now ${v ? 'public' : 'private'}`)} />} />
          <OpRow op={ops.setDefault} icon={Star} title="Default dataset" text={ops.setDefault.effect}
            control={<Button variant="outline" size="sm" disabled={!ops.setDefault.allowed || busy === 'default'} data-testid="dataset-set-default"
              onClick={() => run('default', () => api.update(ds.name, { default: true }), `${ds.name} is now the default dataset`)}>{busy === 'default' && <Loader2 className="animate-spin" />}Set as default</Button>} />
          <OpRow op={ops.copy} icon={Copy} title="Copy" text={ops.copy.effect} control={<Button variant="outline" size="sm" disabled={!ops.copy.allowed} onClick={() => setCopying(true)}>Copy…</Button>} />
          <OpRow op={ops.export} icon={Download} title="Export" text={ops.export.effect}
            control={<Button variant="outline" size="sm" disabled={!ops.export.allowed} asChild={ops.export.allowed}>{ops.export.allowed ? <Link to={`${p.to('settings', 'data', 'transfer')}?dataset=${encodeURIComponent(ds.name)}`}>Export…</Link> : <span>Export…</span>}</Button>} />
          <BackupRow op={ops.backup} name={ds.name} />
          <OpRow op={ops.promote} icon={ArrowRightLeft} title="Promote" text={ops.promote.effect}
            control={<Button variant="outline" size="sm" disabled={!ops.promote.allowed} asChild={ops.promote.allowed}>{ops.promote.allowed ? <Link to={`${p.to('settings', 'data', 'promote')}?from=${encodeURIComponent(ds.name)}`}>Promote…</Link> : <span>Promote…</span>}</Button>} />
          <OpRow op={ops.retention} icon={Scissors} title="Prune old revisions" text={ops.retention.effect}
            control={<Button variant="outline" size="sm" disabled={!ops.retention.allowed} onClick={() => setPruning(true)}>Prune…</Button>} />
          {ops.freeze
            ? <OpRow op={ops.freeze} icon={Snowflake} title="Freeze (read-only)" text={ops.freeze.effect}
              control={<Button variant="outline" size="sm" disabled={!ops.freeze.allowed} onClick={() => setFreezing(true)} data-testid="dataset-freeze">Freeze…</Button>} />
            : ops.unfreeze && <OpRow op={ops.unfreeze} icon={Snowflake} title="Read-only" text={ops.unfreeze.effect}
              control={<Button variant="outline" size="sm" disabled={!ops.unfreeze.allowed || busy === 'unfreeze'}
                onClick={() => run('unfreeze', () => api.update(ds.name, { frozen: false }), `${ds.name} is writable again`)}>Unfreeze</Button>} />}
        </div>
      </SectionCard>

      <SectionCard title="Danger zone" className="border-destructive/30">
        <OpRow op={ops.delete} icon={Trash2} title="Delete dataset" text={ops.delete.effect} destructive
          control={<Button variant="destructive" size="sm" disabled={!ops.delete.allowed} onClick={() => setDeleting(true)} data-testid="dataset-delete">Delete…</Button>} />
      </SectionCard>

      <CopyDatasetDialog from={copying ? asDataset : null} onOpenChange={(o) => !o && setCopying(false)} onDone={refresh} />
      <DeleteDatasetDialog dataset={deleting ? asDataset : null} onOpenChange={(o) => !o && setDeleting(false)}
        onDone={async () => { await qc.invalidateQueries({ queryKey: qk.project(p.pid) }); navigate(ds.name === p.ds ? `/p/${p.pid}/${encodeURIComponent(p.project.settings.defaultDataset)}/settings/data` : p.to('settings', 'data')) }} />
      <PruneDialog open={pruning} onOpenChange={setPruning} name={ds.name} onDone={refresh} />
      <FreezeDialog open={freezing} onOpenChange={setFreezing} name={ds.name} onDone={refresh} />
    </div>
  )
}

/** TES-536: make the dataset read-only, with an optional note that says why (shown to whoever is refused). */
function FreezeDialog({ open, onOpenChange, name, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; name: string; onDone: () => void | Promise<void> }) {
  const p = useProject()
  const api = useMemo(() => datasetsApi(p.papi), [p.papi])
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    setBusy(true)
    try { await api.update(name, { frozen: true, ...(note.trim() ? { note: note.trim() } : {}) }); toast.success(`${name} is read-only`); await onDone(); onOpenChange(false); setNote('') } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>Freeze “{name}”?</DialogTitle>
          <DialogDescription>Every write to this dataset is refused until an admin unfreezes it: editing, publishing, uploads, imports, form submissions and agents. Reads and the website keep working.</DialogDescription></DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="freeze-note">Why (optional)</Label>
          <Input id="freeze-note" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Content freeze for the launch" onKeyDown={(e) => { if (e.key === 'Enter' && !busy) void submit() }} />
          <p className="text-xs text-muted-foreground">Shown on this page and to agents that read the dataset. Refused writers see that it is frozen, not the note.</p>
        </div>
        <DialogFooter><Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={busy} onClick={submit} data-testid="dataset-freeze-confirm">{busy && <Loader2 className="animate-spin" />}Freeze</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function Stat({ icon: Icon, label, value, sub, href, hrefLabel, testid }: { icon: LucideIcon; label: string; value: string; sub: string; href?: string; hrefLabel?: string; testid: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-xl border bg-card p-4" data-testid={testid}>
      <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground"><Icon className="size-3.5 shrink-0" aria-hidden /><span className="truncate">{label}</span></div>
      <div className="text-2xl font-semibold tabular-nums" data-testid={`${testid}-value`}>{value}</div>
      <div className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{sub}</div>
      {href && <Link to={href} className="mt-auto inline-flex items-center gap-1 pt-1 text-xs font-medium text-primary hover:underline">{hrefLabel}<ExternalLink className="size-3" aria-hidden /></Link>}
    </div>
  )
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return <div className="min-w-0"><dt className="text-xs font-medium text-muted-foreground">{label}</dt><dd className="mt-0.5 [overflow-wrap:anywhere]">{children}</dd></div>
}

function OpRow({ op, icon: Icon, title, text, control, destructive }: { op: DatasetOperation; icon: LucideIcon; title: string; text: string; control: ReactNode; destructive?: boolean }) {
  return (
    <div className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0 sm:flex-row sm:items-start sm:justify-between" data-testid={`op-${op.id}`}>
      <div className="flex min-w-0 gap-3">
        <Icon className={cn('mt-0.5 size-4 shrink-0 text-muted-foreground', destructive && 'text-destructive')} aria-hidden />
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-sm font-medium">{title}<Badge variant="outline" className="font-mono text-[11px] font-normal">{op.permission}</Badge></div>
          <p className="text-sm text-muted-foreground">{text}</p>
          {op.reason && <p className="text-sm text-amber-700 dark:text-amber-400" data-testid={`op-${op.id}-reason`}>{op.reason}</p>}
        </div>
      </div>
      <div className="shrink-0 pl-7 sm:pl-0">{control}</div>
    </div>
  )
}

function BackupRow({ op, name }: { op: DatasetOperation; name: string }) {
  const p = useProject()
  const qc = useQueryClient()
  const d = useMemo(() => dataopsApi(p.papi), [p.papi])
  const [busy, setBusy] = useState(false)
  const snaps = useQuery({
    queryKey: [...dkeys.snapshots(p.pid), 'dataset', name], enabled: op.allowed,
    queryFn: () => d.snapshotPage(undefined, { page: 1, pageSize: 100, sort: 'created', order: 'desc' }).then((r) => r.snapshots.filter((s) => s.summary.datasets.some((x) => x.name === name)).slice(0, 5)),
  })
  const backup = async () => {
    setBusy(true)
    try { const r = await datasetsApi(p.papi).backup(name); toast.success(`Backup of ${name} created`, { description: `Snapshot ${r.snapshot.id}` }); await qc.invalidateQueries({ queryKey: dkeys.snapshots(p.pid) }) } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <div className="space-y-3 py-4">
      <OpRow op={op} icon={DatabaseBackup} title="Back up" text={op.effect}
        control={<Button variant="outline" size="sm" disabled={!op.allowed || busy} onClick={backup} data-testid="dataset-backup">{busy && <Loader2 className="animate-spin" />}Back up now</Button>} />
      {op.allowed && (
        <div className="pl-7" data-testid="dataset-snapshots">
          {snaps.isPending ? <Skeleton className="h-8 w-full" />
            : snaps.isError ? <ErrorState error={snaps.error} onRetry={() => snaps.refetch()} />
            : snaps.data.length === 0 ? <p className="text-sm text-muted-foreground">No snapshot includes this dataset yet.</p>
            : <ul className="space-y-1 text-sm">
              {snaps.data.map((s) => {
                const x = s.summary.datasets.find((y) => y.name === name)
                return <li key={`${s.targetId}:${s.id}`} className="flex flex-wrap items-baseline gap-x-2"><TimeAgo date={s.createdAt} title={absoluteTime(s.createdAt)} /><span className="text-muted-foreground">{KIND_LABEL[s.kind] ?? s.kind}{s.label ? ` · ${s.label}` : ''}{x ? ` · ${n(x.documents)} documents` : ''}</span></li>
              })}
            </ul>}
          <Link to={p.to('settings', 'data', 'backups')} className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">All backups<ExternalLink className="size-3" aria-hidden /></Link>
        </div>
      )}
    </div>
  )
}

function AccessCard({ d }: { d: Detail }) {
  const p = useProject()
  const a = d.access
  const scopeBadge = (scope: 'dataset' | 'all') => <Badge variant="outline" className="shrink-0 text-[11px] font-normal">{scope === 'dataset' ? 'this dataset' : 'all datasets'}</Badge>
  return (
    <SectionCard title="Access" description="Who can read and change this dataset.">
      <div className="space-y-5" data-testid="dataset-access">
        <div className="flex gap-3 rounded-lg border bg-muted/30 p-3 text-sm">
          {a.visibility === 'public' ? <Globe className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden /> : <Lock className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />}
          <p><span className="font-medium capitalize">{a.visibility}.</span> {a.anonymous}</p>
        </div>
        {a.tokens ? (
          <div className="grid gap-5 md:grid-cols-2">
            <AccessList title="Tokens and connections" href={p.to('settings', 'api', 'tokens')} count={a.tokens.length} empty="No token reaches this dataset.">
              {a.tokens.map((t) => <li key={t.id} className="flex min-w-0 flex-wrap items-center gap-2"><KeyRound className="size-3.5 shrink-0 text-muted-foreground" aria-hidden /><span className="min-w-0 truncate">{t.label}</span>{scopeBadge(t.scope)}<span className="text-xs text-muted-foreground">{t.role ?? 'custom'}{t.agent ? ' · agent' : ''}</span></li>)}
            </AccessList>
            <AccessList title="Custom roles" href={p.to('settings', 'members', 'roles')} count={a.roles?.length ?? 0} empty="No custom role; built-in roles reach every dataset.">
              {(a.roles ?? []).map((r) => <li key={r.id} className="flex min-w-0 flex-wrap items-center gap-2"><span className="min-w-0 truncate">{r.name}</span>{scopeBadge(r.scope)}<span className="text-xs text-muted-foreground">{r.members} member{r.members === 1 ? '' : 's'}</span></li>)}
            </AccessList>
            <AccessList title="CORS origins" href={p.to('settings', 'api', 'cors')} count={a.cors?.length ?? 0} empty="No browser origin may call the API (server-side reads still work). CORS is per project.">
              {(a.cors ?? []).map((o) => <li key={o.origin} className="font-mono text-xs [overflow-wrap:anywhere]">{o.origin}{o.allowCredentials && <span className="font-sans text-muted-foreground"> · credentials</span>}</li>)}
            </AccessList>
            <AccessList title="Webhooks" href={p.to('settings', 'api', 'webhooks')} count={a.webhooks?.length ?? 0} empty="No webhook fires for this dataset.">
              {(a.webhooks ?? []).map((w) => <li key={w.id} className="flex min-w-0 flex-wrap items-center gap-2"><span className="min-w-0 truncate">{w.name}</span>{!w.enabled && <Badge variant="outline" className="text-[11px] font-normal">off</Badge>}{w.consecutiveFailures > 0 && <Badge variant="outline" className="text-[11px] font-normal text-destructive">{w.consecutiveFailures} failures</Badge>}</li>)}
            </AccessList>
          </div>
        ) : <p className="text-sm text-muted-foreground">Tokens, custom roles, CORS origins and webhooks are shown to project admins.</p>}
        {p.can('analytics:read') && p.moduleOn('analytics') && <Link to={`${p.to('analytics')}?range=7d&dataset=${encodeURIComponent(d.dataset.name)}`} className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline"><BarChart3 className="size-4" aria-hidden />Who calls this dataset: Analytics</Link>}
      </div>
    </SectionCard>
  )
}

function AccessList({ title, href, empty, children, count }: { title: string; href: string; empty: string; count: number; children: ReactNode }) {
  return (
    <div className="min-w-0 space-y-2">
      <div className="flex items-center justify-between gap-2"><h3 className="text-sm font-medium">{title} <span className="font-normal text-muted-foreground">({count})</span></h3><Link to={href} className="text-xs font-medium text-primary hover:underline" aria-label={`Manage ${title.toLowerCase()}`}>Manage</Link></div>
      {count === 0 ? <p className="text-sm text-muted-foreground">{empty}</p> : <ul className="space-y-1.5 text-sm">{children}</ul>}
    </div>
  )
}

function PruneDialog({ open, onOpenChange, name, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; name: string; onDone: () => void }) {
  const p = useProject()
  const api = useMemo(() => datasetsApi(p.papi), [p.papi])
  const preview = useQuery({ queryKey: ['retention-preview', p.pid, name], queryFn: () => api.retention(name, true), enabled: open, gcTime: 0, staleTime: 0 })
  const [busy, setBusy] = useState(false)
  const count = preview.data?.deleted ?? 0
  const submit = async () => {
    setBusy(true)
    try { const r = await api.retention(name, false); toast.success(`${n(r.deleted)} revision${r.deleted === 1 ? '' : 's'} pruned`); onDone(); onOpenChange(false) } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>Prune old revisions of “{name}”?</DialogTitle>
          <DialogDescription>Uses the project’s history retention settings. Current documents, and revisions that releases or schedules need, are always kept.</DialogDescription></DialogHeader>
        <div className="text-sm" aria-live="polite">
          {preview.isPending ? <span className="inline-flex items-center gap-2 text-muted-foreground"><Loader2 className="size-4 animate-spin" />Checking what would be deleted…</span>
            : preview.isError ? <ErrorState error={preview.error} onRetry={() => preview.refetch()} />
            : count === 0 ? 'Nothing to prune: every revision is within the retention limits.' : <><span className="font-medium">{n(count)}</span> revision{count === 1 ? '' : 's'} would be deleted.</>}
        </div>
        <DialogFooter><Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button variant="destructive" disabled={busy || preview.isPending || count === 0} onClick={submit}>{busy && <Loader2 className="animate-spin" />}Prune {count > 0 ? n(count) : ''} revisions</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
