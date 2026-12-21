// Settings → Backups: snapshots (create, diff, restore, download, copy, delete), backup targets (with a connection test)
// and schedules with retention. WS-E. TES-736: the list says what each snapshot holds, who made it and both of its
// sizes; a row opens the snapshot's page (settings/data/backups/<id>, SnapshotPage.tsx).
import { cronWords } from '@/lib/cron'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'
import { useSearchParams } from '@/lib/search-params'
import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query'
import { Archive, Building2, CalendarClock, ExternalLink, Info, Loader2, Lock, Pencil, Play, Plus, RefreshCw, Trash2, TriangleAlert } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { ago, fullDate } from '@/lib/time'
import { dkeys, type BackupTarget, type OrganizationPlan, type Schedule, type Snapshot } from '@/lib/dataops'
import { SIZE_TOOLTIP, SNAPSHOT_KINDS, contentLine, creatorWords, documentWords, fileWords, isQuietKind, sizeWords, snapshotTitle } from '@/lib/snapshots'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Switch } from '@/components/ui/switch'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { EmptyState, ErrorState } from '@/components/app/common'
import { Notice } from '@/components/app/Notice'
import { DataTable, type Column, type TableState, useTableState } from '@/components/app/data-table'
import { confirmDialog } from '@/components/app/confirm'
import { TargetCards, TargetDialog, SecretKeyMissing, type TargetsApi } from '@/components/dataops/BackupTargets'
import { CronField, RetentionFields, retentionForm, retentionOf, retentionText, type RetentionForm } from '@/components/dataops/ScheduleFields'
import { KindBadge, SnapshotMenu, useDataops, useSnapshotActions } from '@/components/dataops/Snapshots'
import { useAuth } from '@/lib/auth'
import { ReadOnlyNotice, SettingsHeader } from '@/screens/settings/shared'
import { toastError } from '@/lib/toast'
import { andList, formatBytes } from '@/lib/format'
import { orgSettingsPath } from '@/lib/organizations'
import { cn } from '@/lib/utils'
import { TimeAgo } from '@/components/app/TimeAgo'

const targetName = (targets: BackupTarget[] | undefined, id: string) => targets?.find((t) => t.id === id)?.name ?? id
/** "2 Dec 2026, 07:21": the restored snapshot's time in a safety snapshot's title. */
export const snapshotWhen = (iso: string) => fullDate(iso)

/** TES-736: the kind filter: everything, what people and schedules made (the server's own snapshots left out), or one kind. */
const KIND_FILTERS: { value: string; label: string; kinds?: string }[] = [
  { value: 'all', label: 'All kinds' },
  { value: 'own', label: 'Manual and scheduled', kinds: 'manual,scheduled' },
]

/** The address of a snapshot's page, keeping the list's filters and page (its back link returns to them). */
export function snapshotHref(base: string, s: Pick<Snapshot, 'id' | 'targetId'>, search: string) {
  const q = new URLSearchParams(search)
  q.set('target', s.targetId)
  return `${base}/${encodeURIComponent(s.id)}?${q.toString()}`
}

export function BackupsSettings() {
  const p = useProject()
  const d = useDataops()
  const qc = useQueryClient()
  const admin = p.can('admin')
  const targets = useQuery({ queryKey: dkeys.targets(p.pid), queryFn: d.targets, enabled: admin })
  // TES-736: the filters live in the address (on = target, kind), so a snapshot's page leads back to the same list.
  const [params, setParams] = useSearchParams()
  const filter = params.get('on') || 'all'
  const kind = params.get('kind') || 'all'
  const setParam = (k: string, v: string | null) => setParams((cur) => { const n = new URLSearchParams(cur); if (!v || v === 'all') n.delete(k); else n.set(k, v); return n }, { replace: true })
  const kinds = KIND_FILTERS.find((f) => f.value === kind)?.kinds ?? (kind !== 'all' && SNAPSHOT_KINDS[kind] ? kind : undefined)
  // TES-364: server paging; page, page size and sort in the URL.
  const t = useTableState({ defaultSort: 'created', defaultPageSize: 25, resetOn: [filter, kind] })
  const snaps = useQuery({ queryKey: [...dkeys.snapshots(p.pid, filter), kinds ?? 'all', t.query], queryFn: () => d.snapshotPage(filter === 'all' ? undefined : filter, t.query, kinds), enabled: admin, placeholderData: (prev) => prev })
  const [creating, setCreating] = useState(false)
  const refresh = () => { qc.invalidateQueries({ queryKey: ['snapshots', p.pid] }); qc.invalidateQueries({ queryKey: dkeys.targets(p.pid) }); qc.invalidateQueries({ queryKey: dkeys.schedules(p.pid) }) }
  const policy = useQuery({ queryKey: dkeys.policy(p.pid), queryFn: d.policy, enabled: admin }) // TES-430
  const off = policy.data && !policy.data.enabled
  const plan = policy.data?.organization ?? null // TES-925: the organization decides; the project sees, backs up now and restores
  if (!admin) return <div className="space-y-6"><SettingsHeader title="Backups" description="Snapshots, backup targets and schedules." /><ReadOnlyNotice /></div>
  const filtered = filter !== 'all' || kind !== 'all'
  return (
    <div className="space-y-10">
      <SettingsHeader title="Backups" description="Point-in-time snapshots of every document, the schema, settings and assets. Assets are content-addressed, so each file is uploaded to a target only once. Restores always take a safety snapshot first."
        actions={<Button onClick={() => setCreating(true)} disabled={!!off}><Archive />{plan ? 'Back up now' : 'Create snapshot'}</Button>} />
      {off && (
        <Alert data-testid="project-backups-off"><TriangleAlert /><AlertTitle>An instance admin turned this project's backups off</AlertTitle>
          <AlertDescription>{policy.data!.policy?.reason ? `Reason: ${policy.data!.policy.reason}. ` : ''}Manual and scheduled snapshots do not run; safety snapshots before restores and imports still do, and the server's own backups include this project.</AlertDescription></Alert>
      )}
      {plan && <OrganizationPlanNotice plan={plan} organizationAdmin={!!policy.data?.organizationAdmin} />}
      <section className="space-y-3" aria-labelledby="snaps-h">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="snaps-h" className="text-sm font-semibold">Snapshots</h2>
          <div className="flex min-w-0 flex-wrap items-center gap-2" role="group" aria-label="Filter snapshots">
            <Select value={kind} onValueChange={(v) => setParam('kind', v)}>
              <SelectTrigger size="sm" className="w-48 max-w-full" aria-label="Filter by kind" data-testid="snapshot-kind-filter"><SelectValue /></SelectTrigger>
              <SelectContent>
                {KIND_FILTERS.map((f) => <SelectItem key={f.value} value={f.value}>{f.label}</SelectItem>)}
                <SelectSeparator />
                <SelectGroup><SelectLabel>One kind</SelectLabel>{Object.entries(SNAPSHOT_KINDS).map(([k, v]) => <SelectItem key={k} value={k}>{v.label}</SelectItem>)}</SelectGroup>
              </SelectContent>
            </Select>
            <Select value={filter} onValueChange={(v) => setParam('on', v)}>
              <SelectTrigger size="sm" className="w-44 max-w-full" aria-label="Filter by target"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All targets</SelectItem>{targets.data?.targets.map((t) => <SelectItem key={t.id} value={t.id}>{t.name}</SelectItem>)}</SelectContent>
            </Select>
            <Tooltip><TooltipTrigger asChild><Button variant="outline" size="icon-sm" aria-label="Rescan target" disabled={filter === 'all'}
              onClick={async () => { try { await d.snapshots(filter, true); refresh(); toast.success('Index rebuilt from the target') } catch (e) { toastError(e) } }}><RefreshCw /></Button></TooltipTrigger>
              <TooltipContent>{filter === 'all' ? 'Pick a target to rescan it' : 'Rebuild the list from what is stored on the target'}</TooltipContent></Tooltip>
          </div>
        </div>
        <p className="flex gap-1.5 text-xs text-muted-foreground" data-testid="snapshot-size-help"><Info className="mt-px size-3.5 shrink-0" aria-hidden />
          <span>Size is what a restore brings back. Files are stored once per target and shared by its snapshots, so a new snapshot usually adds only its documents: that is what “added” says.</span></p>
        <SnapshotTable q={snaps} state={t} targets={targets.data?.targets ?? []} onChanged={refresh}
          empty={filtered
            ? <EmptyState icon={Archive} title="No snapshots match these filters" action={<Button variant="outline" onClick={() => { setParam('on', null); setParam('kind', null) }}>Show all snapshots</Button>}>Another kind or target may have some.</EmptyState>
            : <EmptyState icon={Archive} title="No snapshots yet" action={<Button variant="outline" onClick={() => setCreating(true)}><Plus />{plan ? 'Back up now' : 'Create the first snapshot'}</Button>}>
              Snapshots capture the whole project in one consistent moment. {plan ? 'The organization\'s backup policy takes the first one within a day.' : 'Add a schedule below to take them automatically.'}
            </EmptyState>} />
      </section>
      {!policy.isLoading && <>
        <TargetsSection targets={targets} plan={plan} onChanged={refresh} />
        <SchedulesSection targets={targets.data?.targets ?? []} plan={plan} />
      </>}
      <CreateSnapshotDialog open={creating} onOpenChange={setCreating} plan={plan} targets={targets.data?.targets.filter((t) => (plan ? plan.targets.some((x) => x.id === t.id) : !t.organization)) ?? []} onDone={refresh} />
    </div>
  )
}

/** TES-925: the organization's backup policy as a project sees it: what it does and how it went; its administrators get the way to change it. */
function OrganizationPlanNotice({ plan, organizationAdmin }: { plan: OrganizationPlan; organizationAdmin: boolean }) {
  const failed = plan.status === 'failing' || plan.status === 'late'
  return (
    <Notice tone={failed ? 'bad' : 'info'} icon={failed ? undefined : Building2} data-testid="organization-backups"
      title={failed ? `The last backup by ${plan.organization.name} ${plan.status === 'late' ? 'is late' : 'failed'}` : `${plan.organization.name} sets the backups of this project`}
      actions={organizationAdmin && <Button variant="outline" size="sm" asChild><Link to={orgSettingsPath(plan.organization.id, 'backups')}>Organization backups</Link></Button>}>
      <p>{cronWords(plan.cron, 'UTC') ?? plan.cron} to {andList(plan.targets.map((t) => t.name))}; {retentionText(plan.retention)}. {plan.lastSuccessAt ? <>Last backup <TimeAgo date={plan.lastSuccessAt} /></> : 'No backup yet'}{plan.nextRunAt && <>, next <TimeAgo date={plan.nextRunAt} /></>}.</p>
      <p>{organizationAdmin ? 'Schedules and targets are set for all projects of the organization.' : 'You can back up now and restore. An administrator of the organization changes the schedule and the targets.'}</p>
    </Notice>
  )
}

function SnapshotTable({ q, state, targets, onChanged, empty }: { q: UseQueryResult<{ snapshots: Snapshot[]; total: number }>; state: TableState; targets: BackupTarget[]; onChanged: () => void; empty: ReactNode }) {
  const p = useProject()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const actions = useSnapshotActions({ targets, onChanged })
  const base = p.to('settings', 'data', 'backups')
  const href = (s: Pick<Snapshot, 'id' | 'targetId'>) => snapshotHref(base, s, params.toString())
  const columns: Column<Snapshot>[] = [
    { id: 'created', header: 'Snapshot', sortable: true, className: 'w-full max-w-0', cell: (s) => {
      const who = creatorWords(s.createdBy)
      const size = sizeWords(s, formatBytes)
      return (
        <div className="min-w-0 space-y-1 py-0.5">
          <div className="flex min-w-0 items-center gap-2">
            <KindBadge kind={s.kind} />
            <span className={cn('min-w-0 truncate', isQuietKind(s.kind) ? 'text-muted-foreground' : 'font-medium')} data-testid="snapshot-title">{snapshotTitle(s, snapshotWhen)}</span>
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
            <TimeAgo date={s.createdAt} className="whitespace-nowrap" data-testid="snapshot-time" />
            {who && <><span aria-hidden>·</span><span className="min-w-0 truncate" data-testid="snapshot-by">{who}</span></>}
          </div>
          {/* Phones: what it holds and its size, the columns this width hides. */}
          <div className="truncate text-xs text-muted-foreground @md:hidden" data-testid="snapshot-compact">{contentLine(s)}{size.full ?? size.added ? ` · ${size.full ?? size.added}` : ''}</div>
        </div>
      )
    } },
    { id: 'content', header: 'Content', showFrom: 'md', width: '15rem', className: 'max-w-60 text-sm', cell: (s) => (
      <div className="min-w-0 space-y-0.5" data-testid="snapshot-content">
        {s.summary.datasets.map((x) => <div key={x.name} className="truncate"><span className="font-medium">{x.name}</span> <span className="text-muted-foreground">{documentWords(x)}</span></div>)}
        {s.summary.assets > 0 && <div className="text-xs text-muted-foreground">{fileWords(s.summary.assets)}</div>}
      </div>
    ) },
    { id: 'size', header: 'Size', sortable: true, align: 'right', showFrom: 'md', title: SIZE_TOOLTIP, className: 'tabular-nums', cell: (s) => {
      const size = sizeWords(s, formatBytes)
      return (
        <div className="whitespace-nowrap" data-testid="snapshot-size" title={SIZE_TOOLTIP}>
          {size.full && <div>{size.full}</div>}
          <div className={cn(size.full && 'text-xs text-muted-foreground')}>{size.added ? `${size.full ? '+' : ''}${size.added} added` : 'added: unknown'}</div>
        </div>
      )
    } },
    { id: 'target', header: 'Target', showFrom: 'xl', className: 'text-muted-foreground', cell: (s) => (
      <span className="inline-flex min-w-0 items-center gap-1">{s.summary.encrypted && <Lock className="size-3.5 shrink-0" aria-label="Encrypted" />}<span className="truncate">{targetName(targets, s.targetId)}</span></span>
    ) },
    { id: 'actions', header: <span className="sr-only">Actions</span>, width: '3rem', cell: (s) => (
      <SnapshotMenu s={s} actions={actions} label={`Actions for snapshot ${s.id}`}
        extra={s.restoreOf?.exists ? <DropdownMenuItem onSelect={() => navigate(href({ id: s.restoreOf!.id, targetId: s.restoreOf!.targetId ?? 'local' }))}><ExternalLink />Open the restored snapshot</DropdownMenuItem> : undefined} />
    ) },
  ]
  return (
    <div>
      <DataTable label="Snapshots" columns={columns} rows={q.data?.snapshots} total={q.data?.total} rowKey={(s) => `${s.targetId}:${s.id}`} state={state} itemLabel="snapshots" maxHeight={null}
        rowHref={href} rowLabel={(s) => `${snapshotTitle(s, snapshotWhen)}, ${fullDate(s.createdAt)}`} testId="snapshot-table"
        rowProps={(s) => ({ 'data-snapshot': s.id, 'data-kind': s.kind, className: isQuietKind(s.kind) ? 'bg-muted/20' : undefined })}
        loading={q.isLoading} fetching={q.isFetching && !q.isLoading} error={q.error} onRetry={() => q.refetch()} empty={empty} />
      {actions.dialogs}
    </div>
  )
}

function CreateSnapshotDialog({ open, onOpenChange, plan, targets, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; plan: OrganizationPlan | null; targets: BackupTarget[]; onDone: () => void }) {
  const d = useDataops()
  const [label, setLabel] = useState('')
  const [chosen, setTarget] = useState('')
  const target = targets.some((t) => t.id === chosen) ? chosen : plan?.targets[0]?.id ?? 'local'
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    setBusy(true)
    try {
      const { snapshot } = await d.createSnapshot({ target, label: label || undefined })
      toast.success('Snapshot created', { description: `${snapshot.summary.datasets.reduce((n, x) => n + x.documents, 0)} documents, ${snapshot.uploadedAssets} new asset file(s) uploaded` })
      setLabel(''); onDone(); onOpenChange(false)
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <form className="space-y-6" onSubmit={(e) => { e.preventDefault(); submit() }}>
          <DialogHeader><DialogTitle>{plan ? 'Back up now' : 'Create snapshot'}</DialogTitle><DialogDescription>Captures every dataset, the schema and settings at this moment.</DialogDescription></DialogHeader>
          <div className="space-y-2"><Label htmlFor="snap-label">Label</Label><Input id="snap-label" autoFocus value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Before the redesign" maxLength={200} /></div>
          <div className="space-y-2"><Label>Target</Label>
            <Select value={target} onValueChange={setTarget}><SelectTrigger className="w-full" aria-label="Target"><SelectValue /></SelectTrigger>
              <SelectContent>{targets.map((t) => <SelectItem key={t.id} value={t.id}>{t.name} <span className="text-muted-foreground">({t.kind})</span></SelectItem>)}</SelectContent></Select></div>
          <DialogFooter><Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button><Button disabled={busy}>{busy && <Loader2 className="animate-spin" />}{plan ? 'Back up now' : 'Create snapshot'}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

// ------------------------------------------------------------------ targets

function TargetsSection({ targets, plan, onChanged }: { targets: UseQueryResult<{ targets: BackupTarget[]; secretKeyConfigured: boolean }>; plan: OrganizationPlan | null; onChanged: () => void }) {
  const d = useDataops()
  const p = useProject()
  const { me } = useAuth()
  const [editing, setEditing] = useState<BackupTarget | 'new' | null>(null)
  const kinds = useQuery({ queryKey: dkeys.kinds(p.pid), queryFn: d.kinds, enabled: !!editing })
  const paused = (t: BackupTarget) => !!plan && !t.organization && t.kind !== 'separe' && !plan.targets.some((x) => x.id === t.id) && !t.builtin
  const api: TargetsApi = useMemo(() => ({ create: d.createTarget, update: d.updateTarget, remove: d.deleteTarget, test: d.testTarget }), [d])
  return (
    <section className="space-y-3" aria-labelledby="targets-h">
      <div className="flex items-center justify-between gap-2"><h2 id="targets-h" className="text-sm font-semibold">Targets</h2><Button variant="outline" size="sm" onClick={() => setEditing('new')}><Plus />{plan ? 'Add a Separe server' : 'Add target'}</Button></div>
      {plan && targets.data?.targets.some((t) => paused(t)) && <p className="text-xs text-muted-foreground">The project's own targets wait while the organization sets the backups. Their snapshots stay listed and restorable.</p>}
      {targets.data && !targets.data.secretKeyConfigured && <SecretKeyMissing />}
      {targets.error ? <ErrorState error={targets.error} /> : targets.isLoading ? <Skeleton className="h-24 rounded-xl" /> : (
        <TargetCards targets={targets.data!.targets} api={api} onChanged={onChanged} onEdit={setEditing}
          locked={(t) => !!t.organization || (!!plan && t.kind !== 'separe')}
          badges={(t) => <>{t.encrypt && <Badge variant="outline" className="font-normal">encrypted</Badge>}{t.organization && <Badge variant="outline" className="font-normal">organization</Badge>}{paused(t) && <Badge variant="outline" className="font-normal">waits</Badge>}</>}
          removeDescription="Data already stored on it is not deleted. Its schedules are removed." />
      )}
      <TargetDialog target={editing} kinds={plan ? kinds.data?.kinds.filter((k) => k.kind === 'separe') : kinds.data?.kinds} defaultKind={plan ? 'separe' : undefined} scope="project" api={api} onOpenChange={(o) => !o && setEditing(null)} onDone={onChanged}
        secretKeyConfigured={targets.data?.secretKeyConfigured ?? false} instanceAdmin={!!me?.user.isInstanceAdmin} />
    </section>
  )
}

// ------------------------------------------------------------------ schedules

function SchedulesSection({ targets, plan }: { targets: BackupTarget[]; plan: OrganizationPlan | null }) {
  const d = useDataops()
  const p = useProject()
  const qc = useQueryClient()
  const q = useQuery({ queryKey: dkeys.schedules(p.pid), queryFn: d.schedules })
  const [editing, setEditing] = useState<Schedule | 'new' | null>(null)
  const [running, setRunning] = useState<string | null>(null)
  const refresh = () => { qc.invalidateQueries({ queryKey: dkeys.schedules(p.pid) }); qc.invalidateQueries({ queryKey: ['snapshots', p.pid] }) }
  const run = async (s: Schedule) => { setRunning(s.id); try { await d.runSchedule(s.id); toast.success(`${s.name}: snapshot created`); refresh() } catch (e) { toastError(e); refresh() } finally { setRunning(null) } }
  const toggle = async (s: Schedule, enabled: boolean) => { try { await d.updateSchedule(s.id, { enabled }); refresh() } catch (e) { toastError(e) } }
  const remove = async (s: Schedule) => {
    if (!(await confirmDialog({ title: `Delete schedule “${s.name}”?`, description: 'Existing snapshots are kept.', confirmLabel: 'Delete schedule', destructive: true }))) return
    try { await d.deleteSchedule(s.id); refresh() } catch (e) { toastError(e) }
  }
  if (plan && q.data && !q.data.length) return null
  return (
    <section className="space-y-3" aria-labelledby="sched-h">
      <div className="flex items-center justify-between gap-2"><h2 id="sched-h" className="text-sm font-semibold">Schedules</h2>{!plan && <Button variant="outline" size="sm" onClick={() => setEditing('new')}><Plus />Add schedule</Button>}</div>
      {plan && <p className="text-xs text-muted-foreground" data-testid="schedules-wait">The project's own schedules wait while the organization sets the backups. They run again when its policy no longer covers the project.</p>}
      {q.error ? <ErrorState error={q.error} /> : q.isLoading ? <Skeleton className="h-20 rounded-xl" /> : !q.data!.length ? (
        <EmptyState icon={CalendarClock} title="No schedules" variant="card">Run snapshots automatically, e.g. nightly to an offsite bucket, with retention (keep 7 daily, 4 weekly, 6 monthly).</EmptyState>
      ) : (
        <div className="divide-y rounded-xl border">
          {q.data!.map((s) => (
            <div key={s.id} className="flex flex-wrap items-center gap-3 p-4">
              <Switch checked={s.enabled} disabled={!!plan} onCheckedChange={(v) => toggle(s, v)} aria-label={`${s.enabled ? 'Disable' : 'Enable'} ${s.name}`} />
              {/* On a phone the actions take their own line, so the name and schedule keep the row's width. */}
              <div className="min-w-0 flex-1 basis-56">
                <div className="flex flex-wrap items-center gap-2"><span className="font-medium">{s.name}</span>{cronWords(s.cron, 'UTC') ? <Badge variant="outline" className="text-[11px] font-normal" title={s.cron}>{cronWords(s.cron, 'UTC')}</Badge> : <Badge variant="outline" className="font-mono text-[11px] font-normal">{s.cron}</Badge>}<span className="text-xs text-muted-foreground">→ {targetName(targets, s.targetId)}</span></div>
                <div className="text-xs text-muted-foreground">
                  {s.enabled && plan ? 'Waits' : s.enabled && s.nextRunAt ? `Next ${fullDate(s.nextRunAt)}` : 'Paused'}{s.lastRunAt ? ` · last ${ago(s.lastRunAt)}` : ''}
                  {s.lastStatus === 'error' && <span className="text-destructive" title={s.lastError ?? ''}> · failed: {s.lastError}</span>}
                  {' · '}{retentionText(s.retention)}
                </div>
              </div>
              {!plan && <div className="ml-auto flex items-center gap-1">
                <Button variant="outline" size="sm" onClick={() => run(s)} disabled={running === s.id}>{running === s.id ? <Loader2 className="animate-spin" /> : <Play />}Run now</Button>
                <Button variant="ghost" size="icon-sm" aria-label={`Edit ${s.name}`} onClick={() => setEditing(s)}><Pencil /></Button>
                <Button variant="ghost" size="icon-sm" aria-label={`Delete ${s.name}`} onClick={() => remove(s)}><Trash2 /></Button>
              </div>}
            </div>
          ))}
        </div>
      )}
      <ScheduleDialog schedule={editing} targets={targets} onOpenChange={(o) => !o && setEditing(null)} onDone={refresh} />
    </section>
  )
}

function ScheduleDialog({ schedule, targets, onOpenChange, onDone }: { schedule: Schedule | 'new' | null; targets: BackupTarget[]; onOpenChange: (o: boolean) => void; onDone: () => void }) {
  const d = useDataops()
  const existing = schedule && schedule !== 'new' ? schedule : null
  const [name, setName] = useState('')
  const [cron, setCron] = useState('0 3 * * *')
  const [target, setTarget] = useState('local')
  const [ret, setRet] = useState<RetentionForm>({})
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!schedule) return
    setName(existing?.name ?? 'Nightly backup'); setCron(existing?.cron ?? '0 3 * * *'); setTarget(existing?.targetId ?? 'local')
    const r = existing?.retention ?? { keepLast: 7, keepDaily: 7, keepWeekly: 4, keepMonthly: 6 }
    setRet(retentionForm(r))
  }, [schedule]) // eslint-disable-line react-hooks/exhaustive-deps
  const submit = async () => {
    const retention = retentionOf(ret)
    setBusy(true)
    try {
      if (existing) await d.updateSchedule(existing.id, { name, cron, target, retention })
      else await d.createSchedule({ name, cron, target, retention })
      toast.success(existing ? 'Schedule saved' : 'Schedule added'); onDone(); onOpenChange(false)
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <Dialog open={!!schedule} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); submit() }}>
          <DialogHeader><DialogTitle>{existing ? 'Edit schedule' : 'Add schedule'}</DialogTitle><DialogDescription>Runs inside the server process. Times are UTC.</DialogDescription></DialogHeader>
          <div className="space-y-2"><Label htmlFor="sc-name">Name</Label><Input id="sc-name" required value={name} onChange={(e) => setName(e.target.value)} /></div>
          <CronField cron={cron} onChange={setCron} />
          <div className="space-y-2"><Label>Target</Label>
            <Select value={target} onValueChange={setTarget}><SelectTrigger className="w-full" aria-label="Target"><SelectValue /></SelectTrigger>
              <SelectContent>{targets.map((t) => <SelectItem key={t.id} value={t.id}>{t.name}</SelectItem>)}</SelectContent></Select></div>
          <RetentionFields value={ret} onChange={setRet} help="Applies to snapshots this schedule created. Empty everywhere keeps all." />
          <DialogFooter><Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button><Button disabled={busy || !name || !cron}>{busy && <Loader2 className="animate-spin" />}Save schedule</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
