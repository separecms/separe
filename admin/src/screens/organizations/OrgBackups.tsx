// TES-925: Organization settings › Backups: one backup policy for every project of the organization.
//   Projects   how each project's backups go, problems first, with Run now
//   Policy     on or off, targets, schedule, retention and the projects left out; saving shows first what changes
//   History    the backups of the organization's projects (the timeline of Server admin › Backups)
// The target editor, the schedule and retention fields and the history are the ones projects and the server use.
import { useMemo, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CircleAlert, CircleCheck, CirclePause, CircleSlash, Clock, ExternalLink, FolderKanban, FolderPlus, Loader2, Play, Plus, X } from 'lucide-react'
import { toast } from 'sonner'
import { useAuth } from '@/lib/auth'
import { cronWords } from '@/lib/cron'
import type { BackupTarget } from '@/lib/dataops'
import { formatBytes, plural } from '@/lib/format'
import { orgBackupKeys, orgBackupsApi, type LeftOut, type OrgBackupPolicy, type OrgBackupProject, type OrgBackups as OrgBackupsData, type OrgBackupStatus, type PlanProject, type PolicyInput, type PolicyPlan } from '@/lib/organization-backups'
import { toastError } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { EmptyState, ErrorState } from '@/components/app/common'
import { ConfirmDialog } from '@/components/app/confirm'
import { DataTable, type Column } from '@/components/app/data-table'
import { Notice } from '@/components/app/Notice'
import { PageTabs } from '@/components/app/PageTabs'
import { SaveBar } from '@/components/app/SaveBar'
import { TimeAgo } from '@/components/app/TimeAgo'
import { NewProjectFromSnapshotDialog, type NewProjectSource } from '@/components/projects/NewProjectFromSnapshot'
import { SecretKeyMissing, TargetCards, TargetDialog, type TargetsApi } from '@/components/dataops/BackupTargets'
import { KeptSnapshots } from '@/components/dataops/KeptSnapshots'
import { CronField, RetentionFields, retentionForm, retentionOf, retentionText, type RetentionForm } from '@/components/dataops/ScheduleFields'
import { BackupsHistory, Stat } from '@/screens/backups/BackupsHub'
import { SettingRow, SettingsHeader } from '@/screens/settings/shared'
import { useOrg } from './context'

const TABS = [{ id: 'projects', label: 'Projects' }, { id: 'policy', label: 'Policy' }, { id: 'history', label: 'History' }] as const
type TabId = typeof TABS[number]['id']

export function OrgBackups() {
  const { oid, org, sub, settingsPath, canManage } = useOrg()
  const navigate = useNavigate()
  const tab: TabId = TABS.some((t) => t.id === sub) ? (sub as TabId) : 'projects'
  const q = useQuery({ queryKey: orgBackupKeys.all(oid), queryFn: orgBackupsApi(oid).get, refetchInterval: 60_000 })
  const [making, setMaking] = useState<NewProjectSource | null>(null)
  const go = (t: TabId) => navigate(settingsPath('backups', t === 'projects' ? undefined : t))
  return (
    <>
      <SettingsHeader plain title="Backups" description={<>One policy backs up every project of {org.name}, a new one from its first day. While it is on, projects cannot change or pause their backups; their administrators still back up now and restore.</>}
        actions={canManage && <Button variant="outline" size="sm" onClick={() => setMaking({})} data-testid="org-backups-new-project"><FolderPlus />New project from a snapshot…</Button>} />
      {canManage && <NewProjectFromSnapshotDialog oid={oid} from={making} onOpenChange={() => setMaking(null)} />}
      <PageTabs label="Backup pages" testIdPrefix="org-backups-tab-" tabs={[...TABS]} value={tab} onChange={go} />
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
        : !q.data ? <div className="space-y-4" aria-busy="true" aria-label="Loading the backups"><Skeleton className="h-20 rounded-xl" /><Skeleton className="h-64 rounded-xl" /></div>
          : tab === 'policy' ? <PolicyForm key={q.data.policy.updatedAt ?? 'new'} data={q.data} />
            : tab === 'history' ? <BackupsHistory organization={{ id: oid, projects: q.data.projects, history: orgBackupsApi(oid).history }} />
              : <Projects data={q.data} onSetUp={() => go('policy')} />}
    </>
  )
}

// ------------------------------------------------------------------ projects

const STATUS: Record<OrgBackupStatus, { label: string; icon: typeof CircleCheck; className: string }> = {
  failing: { label: 'Failing', icon: CircleAlert, className: 'text-destructive' },
  late: { label: 'Late', icon: Clock, className: 'text-destructive' },
  none: { label: 'No schedule', icon: CirclePause, className: 'text-amber-700 dark:text-amber-400' },
  off: { label: 'Turned off', icon: CircleSlash, className: 'text-muted-foreground' },
  waiting: { label: 'First one due', icon: Clock, className: 'text-muted-foreground' },
  ok: { label: 'Backed up', icon: CircleCheck, className: 'text-emerald-700 dark:text-emerald-400' },
}

const policyLine = (p: OrgBackupPolicy) => `${cronWords(p.cron, 'UTC') ?? p.cron}, spread over the hour after it, to ${p.targets.map((t) => t.name).join(' and ')}; ${retentionText(p.retention)} per project.`

function Projects({ data, onSetUp }: { data: OrgBackupsData; onSetUp: () => void }) {
  const { oid, canManage } = useOrg()
  const qc = useQueryClient()
  const [running, setRunning] = useState<string | null>(null)
  const { policy, summary } = data
  const run = async (p: OrgBackupProject) => {
    setRunning(p.id)
    try {
      const r = await orgBackupsApi(oid).run(p.id)
      if (r.ok) toast.success(`${p.name} is backed up`)
      else toast.error(`The backup of ${p.name} failed`, { description: r.error ?? undefined })
    } catch (e) { toastError(e) } finally { setRunning(null); void qc.invalidateQueries({ queryKey: orgBackupKeys.all(oid) }) }
  }
  const columns: Column<OrgBackupProject>[] = [
    { id: 'name', header: 'Project', primary: true, className: 'w-full max-w-0', cell: (p) => (
      <div className="min-w-0 space-y-0.5">
        <div className="flex min-w-0 items-center gap-2"><span className="min-w-0 truncate font-medium">{p.name}</span>
          {p.archived && <Badge variant="outline" className="font-normal">archived</Badge>}{!p.covered && policy.enabled && <Badge variant="outline" className="font-normal">left out</Badge>}</div>
        {p.leftOut && <div className="truncate text-xs text-muted-foreground" title={p.leftOut}>{p.leftOut}</div>}
        {p.error && <div className="line-clamp-2 text-xs text-destructive [overflow-wrap:anywhere]" title={p.error}>{p.error}</div>}
      </div>) },
    { id: 'status', header: 'Status', cell: (p) => { const s = STATUS[p.status]; return <span className={cn('inline-flex items-center gap-1.5 text-sm whitespace-nowrap', s.className)}><s.icon className="size-4" aria-hidden />{s.label}</span> } },
    { id: 'last', header: 'Last backup', className: 'text-sm whitespace-nowrap', cell: (p) => (p.lastSuccessAt ? <TimeAgo date={p.lastSuccessAt} /> : <span className="text-muted-foreground">Never</span>) },
    { id: 'next', header: 'Next', showFrom: 'md', className: 'text-sm whitespace-nowrap', cell: (p) => (p.nextRunAt ? <TimeAgo date={p.nextRunAt} /> : <span className="text-muted-foreground">None</span>) },
    { id: 'size', header: 'Size', align: 'right', showFrom: 'md', title: 'What a restore of the last backup brings back', className: 'text-sm tabular-nums whitespace-nowrap', cell: (p) => (
      <><div>{p.bytes === null ? <span className="text-muted-foreground">None</span> : formatBytes(p.bytes)}</div>{p.snapshots > 0 && <div className="text-xs text-muted-foreground">{plural(p.snapshots, 'snapshot')}</div>}</>) },
    { id: 'actions', header: <span className="sr-only">Actions</span>, width: '6rem', align: 'right', cell: (p) => (
      <div className="flex items-center justify-end gap-1">
        {p.covered && canManage && p.status !== 'off' && <Button variant="ghost" size="icon-sm" title="Run now" aria-label={`Back up ${p.name} now`} disabled={!!running} onClick={() => void run(p)}>{running === p.id ? <Loader2 className="animate-spin" /> : <Play />}</Button>}
        <Button variant="ghost" size="icon-sm" asChild><Link to={`/p/${p.id}/${p.defaultDataset}/settings/data/backups`} title="Snapshots and restore" aria-label={`Snapshots of ${p.name}`}><ExternalLink /></Link></Button>
      </div>) },
  ]
  const attention = summary.failing + summary.late
  return (
    <div className="space-y-6" data-testid="org-backups-projects">
      {!policy.enabled
        ? <Notice tone={summary.none ? 'warn' : 'info'} title={policy.configured ? 'The backup policy is off' : 'No backup policy yet'} actions={canManage && <Button size="sm" onClick={onSetUp}>{policy.configured ? 'Open the policy' : 'Set up the policy'}</Button>}>
          Each project sets its own backups.{summary.none ? ` ${plural(summary.none, 'project')} ${summary.none === 1 ? 'runs' : 'run'} none on a schedule.` : ''}</Notice>
        : <>
          <p className="text-sm text-muted-foreground" data-testid="org-backups-line">{policyLine(policy)}</p>
          {policy.warnings.length > 0 && <Notice tone="warn">{policy.warnings.map((w) => <p key={w}>{w}</p>)}</Notice>}
        </>}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Covered by the policy" value={`${summary.covered} of ${summary.projects}`} />
        <Stat label="Failing or late" value={attention} tone={attention ? 'text-destructive' : undefined} />
        <Stat label="No schedule" value={summary.none} tone={summary.none ? 'text-amber-700 dark:text-amber-400' : undefined} />
        <Stat label="Stored" value={formatBytes(summary.storedBytes)} />
      </div>
      <DataTable label="Backups of the projects" columns={columns} rows={data.projects} rowKey={(p) => p.id} maxHeight={null} testId="org-backups-table"
        rowProps={(p) => ({ 'data-project': p.id, 'data-status': p.status })}
        empty={<EmptyState icon={FolderKanban} title="No projects yet">Create a project; the policy backs it up from its first day.</EmptyState>} />
      <KeptSnapshots oid={oid} canManage={canManage} />
    </div>
  )
}

// ------------------------------------------------------------------ the policy

const SERVER_DISK: BackupTarget = { id: 'local', name: 'Server disk', kind: 'local', config: {}, secrets: {}, encrypt: false, builtin: true, createdAt: '', updatedAt: '', lastTest: null }

function PolicyForm({ data }: { data: OrgBackupsData }) {
  const { oid, org, canManage } = useOrg()
  const { me } = useAuth()
  const qc = useQueryClient()
  const api = useMemo(() => orgBackupsApi(oid), [oid])
  const saved = data.policy
  const [enabled, setEnabled] = useState(saved.enabled)
  const [cron, setCron] = useState(saved.cron)
  const [retention, setRetention] = useState<RetentionForm>(() => retentionForm(saved.retention))
  const [chosen, setChosen] = useState<string[]>(() => saved.targets.map((t) => t.id))
  const [leftOut, setLeftOut] = useState<LeftOut[]>(() => saved.leftOut.map(({ projectId, reason }) => ({ projectId, reason })))
  const [editing, setEditing] = useState<BackupTarget | 'new' | null>(null)
  const [busy, setBusy] = useState(false)
  const [plan, setPlan] = useState<PolicyPlan | null>(null)
  const targets = useQuery({ queryKey: orgBackupKeys.targets(oid), queryFn: api.targets })
  const kinds = useQuery({ queryKey: orgBackupKeys.kinds(oid), queryFn: api.kinds, enabled: !!editing })
  const refresh = () => qc.invalidateQueries({ queryKey: orgBackupKeys.all(oid) })
  const targetsApi: TargetsApi = useMemo(() => ({
    create: async (b) => { const r = await api.createTarget(b); setChosen((c) => [...c, r.target.id]); return r }, // a new target is for the policy
    update: api.updateTarget, test: api.testTarget,
    remove: async (id) => { const r = await api.deleteTarget(id); setChosen((c) => c.filter((x) => x !== id)); return r },
  }), [api])

  const input: PolicyInput = { enabled, cron: cron.trim(), targets: chosen, retention: retentionOf(retention), leftOut: leftOut.map((x) => ({ ...x, reason: x.reason.trim() })) }
  const before: PolicyInput = { enabled: saved.enabled, cron: saved.cron, targets: saved.targets.map((t) => t.id), retention: saved.retention, leftOut: saved.leftOut.map(({ projectId, reason }) => ({ projectId, reason })) }
  const dirty = JSON.stringify(input) !== JSON.stringify(before)
  const problem = enabled && !chosen.length ? 'Choose a target' : leftOut.some((x) => !x.reason.trim()) ? 'Say why each project is left out' : null
  const reset = () => { setEnabled(saved.enabled); setCron(saved.cron); setRetention(retentionForm(saved.retention)); setChosen(before.targets); setLeftOut(before.leftOut) }
  const store = async () => { await api.save(input, false); setPlan(null); toast.success(enabled ? 'Backup policy saved' : 'Backup policy off'); await refresh() }
  // What the change does to the projects is shown first; a change that touches none of them is saved at once.
  const save = async () => {
    setBusy(true)
    try {
      const r = await api.save(input, true)
      if (r.plan.covered.some((p) => p.isNew) || r.plan.released.length) setPlan(r.plan)
      else await store()
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  const confirm = async () => { setBusy(true); try { await store() } catch (e) { toastError(e) } finally { setBusy(false) } }
  const names = new Map(data.projects.map((p) => [p.id, p.name]))
  const free = data.projects.filter((p) => !leftOut.some((x) => x.projectId === p.id))
  return (
    <div className="space-y-8" data-testid="org-backups-policy">
      {!canManage && <Notice tone="muted">Read-only: administrators of an active organization change the policy.</Notice>}
      <SettingRow label="Back up every project" htmlFor="org-backups-on" description={`Every project of ${org.name} and every new one, except those left out below. Off: each project sets its own backups.`}>
        <Switch id="org-backups-on" checked={enabled} disabled={!canManage} onCheckedChange={setEnabled} data-testid="org-backups-on" />
      </SettingRow>
      <section className="space-y-3" aria-labelledby="org-targets-h">
        <div className="flex items-center justify-between gap-2"><h2 id="org-targets-h" className="text-sm font-semibold">Targets</h2>{canManage && <Button variant="outline" size="sm" onClick={() => setEditing('new')}><Plus />Add target</Button>}</div>
        <p className="text-xs text-muted-foreground">Every backup goes to each target that is on. Projects write into their own folder there (projects/&lt;id&gt;) and never see each other's.</p>
        {targets.data && !targets.data.secretKeyConfigured && <SecretKeyMissing />}
        {targets.error ? <ErrorState error={targets.error} onRetry={() => targets.refetch()} /> : !targets.data ? <Skeleton className="h-28 rounded-xl" /> : (
          <TargetCards targets={[...targets.data.targets, SERVER_DISK]} api={targetsApi} onChanged={refresh} onEdit={setEditing} locked={(t) => t.builtin || !canManage}
            toggle={(t) => ({ checked: chosen.includes(t.id), onChange: (on) => canManage && setChosen((c) => (on ? [...c, t.id] : c.filter((x) => x !== t.id))) })}
            badges={(t) => t.encrypt && <Badge variant="outline" className="font-normal">encrypted</Badge>}
            removeDescription="Data already stored on it is not deleted, but its snapshots are no longer listed and cannot be restored from the Studio." />
        )}
        {chosen.length === 1 && chosen[0] === 'local' && <Notice tone="warn" data-testid="org-backups-disk-only">These backups are only on the server disk: a lost server or disk loses the websites and their backups together. Add a target off this server.</Notice>}
        {chosen.length > 1 && chosen.includes('local') && <Notice tone="muted" size="sm">The copies on the server disk are quick to restore, but a lost server or disk loses them too.</Notice>}
        <TargetDialog target={editing} kinds={kinds.data?.kinds} scope="organization" api={targetsApi} onOpenChange={(o) => !o && setEditing(null)} onDone={refresh}
          secretKeyConfigured={targets.data?.secretKeyConfigured ?? false} instanceAdmin={!!me?.user.isInstanceAdmin} />
      </section>
      <div className="grid gap-8 md:grid-cols-2">
        <CronField cron={cron} onChange={setCron} disabled={!canManage} label="Schedule" help="At most once an hour. The projects start one after another, each at its own minute of the hour after the schedule's time." />
        <RetentionFields value={retention} onChange={setRetention} disabled={!canManage} help="For each project on each target. Applies to the policy's snapshots, not to those made with Back up now. Empty everywhere keeps all." />
      </div>
      <section className="space-y-3" aria-labelledby="org-leftout-h">
        <div className="flex flex-wrap items-center justify-between gap-2"><h2 id="org-leftout-h" className="text-sm font-semibold">Left out</h2>
          {canManage && free.length > 0 && (
            <Select value="" onValueChange={(id) => setLeftOut((l) => [...l, { projectId: id, reason: '' }])}><SelectTrigger size="sm" className="w-52" aria-label="Leave a project out"><SelectValue placeholder="Leave a project out…" /></SelectTrigger>
              <SelectContent>{free.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}</SelectContent></Select>
          )}</div>
        {!leftOut.length ? <p className="text-sm text-muted-foreground">None: the policy covers every project.</p> : (
          <ul className="divide-y rounded-xl border">{leftOut.map((x) => (
            <li key={x.projectId} className="flex items-center gap-3 p-3">
              <span className="w-44 shrink-0 truncate text-sm font-medium">{names.get(x.projectId) ?? x.projectId}</span>
              <Input value={x.reason} disabled={!canManage} maxLength={300} aria-label={`Why ${names.get(x.projectId) ?? x.projectId} is left out`} placeholder="Why, e.g. its agency backs it up" onChange={(e) => setLeftOut((l) => l.map((y) => (y.projectId === x.projectId ? { ...y, reason: e.target.value } : y)))} />
              {canManage && <Button variant="ghost" size="icon-sm" aria-label={`Cover ${names.get(x.projectId) ?? x.projectId} again`} onClick={() => setLeftOut((l) => l.filter((y) => y.projectId !== x.projectId))}><X /></Button>}
            </li>
          ))}</ul>
        )}
      </section>
      {canManage && <SaveBar dirty={dirty} saving={busy} disabled={!!problem} status={problem ?? undefined} onSave={() => void save()} onReset={reset} saveTestId="org-backups-save" />}
      <PlanDialog plan={plan} busy={busy} onConfirm={() => void confirm()} onCancel={() => setPlan(null)} />
    </div>
  )
}

/** What saving does to the projects (the server's dry run). */
function PlanDialog({ plan, busy, onConfirm, onCancel }: { plan: PolicyPlan | null; busy: boolean; onConfirm: () => void; onCancel: () => void }) {
  const added = plan?.covered.filter((p) => p.isNew) ?? []
  const own = (p: PlanProject) => [...p.schedules.filter((s) => s.enabled).map((s) => `schedule “${s.name}”`), ...p.targets.map((t) => `target “${t.name}”`)]
  const list = (title: string, projects: PlanProject[], line: (p: PlanProject) => ReactNode) => projects.length > 0 && (
    <div className="space-y-1.5"><h3 className="text-sm font-medium">{title}</h3>
      <ul className="divide-y rounded-lg border">{projects.map((p) => <li key={p.id} className="px-3 py-2 text-sm" data-project={p.id}><div className="font-medium [overflow-wrap:anywhere]">{p.name}</div><div className="text-xs text-muted-foreground">{line(p)}</div></li>)}</ul></div>
  )
  return (
    <ConfirmDialog open={!!plan} onOpenChange={(o) => !o && onCancel()} busy={busy} onConfirm={onConfirm} className="sm:max-w-lg" testId="org-backups-plan" confirmTestId="org-backups-confirm"
      title={!plan?.enabled ? 'Turn the backup policy off?' : added.length ? `Back up ${plural(added.length, 'more project')}?` : 'Change the backup policy?'}
      description={!plan?.enabled ? 'The snapshots already made stay listed and restorable.' : 'While the policy covers a project, the project\'s own schedules and targets wait. They are kept, and their snapshots stay listed and restorable.'}
      confirmLabel={!plan?.enabled ? 'Turn off' : 'Save the policy'} destructive={!plan?.enabled}>
      <div className="max-h-[45vh] space-y-4 overflow-y-auto">
        {list('Covered from now on', added, (p) => <>{own(p).length ? `Waits: ${own(p).join(', ')}` : 'Runs no schedule of its own'}{p.off && '. An instance admin turned its backups off: they stay off'}</>)}
        {list('No longer covered', plan?.released ?? [], (p) => (p.unprotected ? <span className="text-destructive">Nothing backs it up after this</span> : `Runs again: ${own(p).join(', ')}`))}
      </div>
    </ConfirmDialog>
  )
}
