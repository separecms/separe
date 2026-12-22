// TES-925: the trash of projects. Organization settings › Deleted projects (its administrators) and Server admin ›
// Deleted projects (instance admins: every organization's, and how many days they can be restored). Who deleted a
// project, when, how long it can be restored and what it still takes; Restore, and Delete for good by typing its name.
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { FolderPlus, Loader2, RotateCcw, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { deletedProjectsApi, deletedProjectsKey, useAllDeletedProjects, useDeletedProjects, type DeletedProject, type TrashSettings } from '@/lib/deleted-projects'
import { adminOrgHref, orgHomePath, orgSettingsPath, useOrganizations, useSingleOrganization } from '@/lib/organizations'
import { useAuth } from '@/lib/auth'
import { andList, formatBytes, plural } from '@/lib/format'
import { useSourceProjects, type SourceProject } from '@/lib/project-snapshots'
import { fullDate, shortDate } from '@/lib/time'
import { toastError } from '@/lib/toast'
import { confirmDialog } from '@/components/app/confirm'
import { EmptyState, ErrorState } from '@/components/app/common'
import { DataTable, type Column } from '@/components/app/data-table'
import { PageHeader, SectionCard } from '@/components/app/layout'
import { SaveBar } from '@/components/app/SaveBar'
import { TimeAgo } from '@/components/app/TimeAgo'
import { snapshotsText, TypedDeleteDialog, useRestoreProject } from '@/components/projects/DeleteProject'
import { NewProjectFromSnapshotDialog, type NewProjectSource } from '@/components/projects/NewProjectFromSnapshot'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { SettingsHeader } from '@/screens/settings/shared'
import { cn } from '@/lib/utils'
import { useOrg } from './context'

const daysText = (days: number) => (days === 0 ? 'A deleted project is gone for good at once' : `A deleted project can be restored for ${plural(days, 'day')}`)
const snapshotBytes = (p: DeletedProject) => p.snapshots.reduce((n, s) => n + s.bytes, 0)

function DeletedProjectsTable({ q, projects, canAct, organizations, empty }: {
  q: { isLoading: boolean; isFetching: boolean; error: unknown; refetch: () => unknown }
  projects?: DeletedProject[]; canAct: boolean; /** Show which organization each belongs to. */ organizations?: boolean; empty: string
}) {
  const qc = useQueryClient()
  const { restore, busy, dialog } = useRestoreProject()
  const [purge, setPurge] = useState<DeletedProject | null>(null)
  // The dialog keeps its text while it closes.
  const [shown, setShown] = useState<DeletedProject | null>(null)
  useEffect(() => { if (purge) setShown(purge) }, [purge])
  const columns: Column<DeletedProject>[] = [
    { id: 'project', header: 'Project', primary: true, cell: (p) => (
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2 font-medium [overflow-wrap:anywhere]">{p.name}{p.archived && <Badge variant="outline">Archived</Badge>}</div>
        <div className="font-mono text-xs text-muted-foreground">{p.id}</div>
      </div>) },
    ...(organizations ? [{ id: 'organization', header: 'Organization', showFrom: 'lg', cell: (p) => (p.organization ? <Link to={orgHomePath(p.organization.id)} className="hover:underline">{p.organization.name}</Link> : '–') } satisfies Column<DeletedProject>] : []),
    { id: 'deleted', header: 'Deleted', showFrom: 'sm', cell: (p) => <div className="text-sm"><TimeAgo date={p.deletedAt} />{p.deletedBy && <div className="truncate text-xs text-muted-foreground">by {p.deletedBy.name}</div>}</div> },
    { id: 'left', header: 'Can be restored', cell: (p) => (p.state === 'deleting'
      ? <span className="text-sm text-muted-foreground">Being deleted for good</span>
      : <div className="text-sm" title={fullDate(p.restoreUntil)}><span className={cn('tabular-nums', p.daysLeft <= 7 && 'font-medium text-amber-700 dark:text-amber-400')}>{p.daysLeft > 0 ? plural(p.daysLeft, 'day') : 'Until the next clean-up'}</span>{p.daysLeft > 0 && <div className="text-xs text-muted-foreground">until {shortDate(p.restoreUntil)}</div>}</div>) },
    { id: 'size', header: 'Space', showFrom: 'md', title: 'Its files, and its snapshots on the server disk and on backup targets', cell: (p) => (
      <div className="text-sm tabular-nums">{formatBytes(p.fileBytes)}{p.snapshots.length > 0 && <div className="text-xs text-muted-foreground" title={snapshotsText(p.snapshots)}>+ {formatBytes(snapshotBytes(p))} snapshots</div>}</div>) },
    ...(canAct ? [{ id: 'actions', header: <span className="sr-only">Actions</span>, align: 'right', width: '9rem', cell: (p) => (
      <div className="flex items-center justify-end gap-1">
        <Button size="icon-sm" variant="ghost" className="text-destructive hover:text-destructive" disabled={!!busy} onClick={() => setPurge(p)} aria-label={`Delete ${p.name} for good`} title="Delete for good" data-testid="deleted-project-purge"><Trash2 /></Button>
        {p.state === 'restorable' && <Button size="sm" variant="outline" disabled={!!busy} onClick={() => void restore(p, p.organization!.id)} aria-label={`Restore ${p.name}`} data-testid="deleted-project-restore">{busy === p.id ? <Loader2 className="animate-spin" /> : <RotateCcw />}Restore</Button>}
      </div>) } satisfies Column<DeletedProject>] : []),
  ]
  return (
    <>
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : (
        <DataTable label="Deleted projects" testId="deleted-projects" columns={columns} rows={projects} rowKey={(p) => p.id} maxHeight={null} hidePager loading={q.isLoading}
          rowProps={(p) => ({ 'data-testid': `deleted-project-${p.id}` })}
          empty={<EmptyState icon={Trash2} title="No deleted projects">{empty}</EmptyState>} />
      )}
      {dialog}
      <TypedDeleteDialog open={!!purge} onOpenChange={(o) => { if (!o) setPurge(null) }} testId="purge-project" word={shown?.name ?? ''} what="name" confirmLabel="Delete for good"
        title={`Delete “${shown?.name ?? ''}” for good?`} snapshots={shown?.state === 'restorable' ? shown.snapshots : undefined}
        description={<>
          <p>Its content, history, media, tokens, webhooks, settings and memberships are deleted now. <strong className="font-medium text-foreground">This cannot be undone.</strong></p>
          <p>Backups of the whole server still hold the project until they expire.</p>
        </>}
        onConfirm={async ({ snapshots }) => {
          const p = purge!
          await deletedProjectsApi.purge(p.organization!.id, p.id, p.name, snapshots)
          await Promise.all([qc.invalidateQueries({ queryKey: deletedProjectsKey }), qc.invalidateQueries({ queryKey: ['organization'] })])
          toast.success(`Project “${p.name}” deleted for good`)
        }} />
    </>
  )
}

/** Organization settings › Deleted projects. */
export function OrgDeletedProjects() {
  const { oid, canManage } = useOrg()
  const q = useDeletedProjects(oid, true)
  const days = q.data?.days
  return (
    <>
      <SettingsHeader title="Deleted projects" description={days === undefined ? 'Projects you can still restore.' : `${daysText(days)}${days ? ', exactly as it was. Then it is deleted for good.' : '.'}`} />
      <DeletedProjectsTable q={q} projects={q.data?.projects} canAct={canManage} empty="A project you delete waits here, ready to restore." />
      {canManage && <GoneProjects oid={oid} />}
    </>
  )
}

/** The projects deleted for good whose snapshots are still stored: a new project can be made from one. Nothing while there are none. */
function GoneProjects({ oid }: { oid: string }) {
  const q = useSourceProjects(oid, true)
  const [from, setFrom] = useState<NewProjectSource | null>(null)
  const gone = q.data?.projects.filter((p) => p.state === 'gone') ?? []
  if (q.error) return <ErrorState size="compact" error={q.error} onRetry={() => q.refetch()} />
  if (!gone.length) return null
  const columns: Column<SourceProject>[] = [
    { id: 'project', header: 'Project', primary: true, className: 'pl-4 sm:pl-5', headerClassName: 'pl-4 sm:pl-5', cell: (p) => (
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2 font-medium [overflow-wrap:anywhere]">{p.name}{p.unknownOwner && <Badge variant="outline" title="Nothing on this server says which organization it belonged to. Only instance admins see it.">Unknown organization</Badge>}</div>
        <div className="font-mono text-xs text-muted-foreground">{p.id}</div>
      </div>) },
    { id: 'deleted', header: 'Deleted', showFrom: 'sm', className: 'text-sm', cell: (p) => (p.deletedAt ? <TimeAgo date={p.deletedAt} /> : <span className="text-muted-foreground">Unknown</span>) },
    { id: 'snapshots', header: 'Snapshots', cell: (p) => (
      <div className="text-sm"><span className="tabular-nums">{p.places.reduce((n, x) => n + x.snapshots, 0)}</span><div className="text-xs text-muted-foreground">{andList(p.places.map((x) => x.name))}</div></div>) },
    { id: 'actions', header: <span className="sr-only">Actions</span>, align: 'right', className: 'pr-4 sm:pr-5', headerClassName: 'pr-4 sm:pr-5', cell: (p) => (
      <Button size="sm" variant="outline" onClick={() => setFrom({ project: { id: p.id, name: p.name } })} aria-label={`New project from a snapshot of ${p.name}`} data-testid="gone-project-new"><FolderPlus />New project…</Button>) },
  ]
  return (
    <SectionCard title="Deleted for good, with snapshots" description="These projects are gone. Their snapshots are still stored, and you can make a new project from one." bodyClassName="p-0 sm:p-0">
      <DataTable label="Projects deleted for good" testId="gone-projects" flush columns={columns} rows={gone} rowKey={(p) => p.id} maxHeight={null} hidePager rowProps={(p) => ({ 'data-testid': `gone-project-${p.id}` })} />
      <NewProjectFromSnapshotDialog oid={oid} from={from} onOpenChange={() => setFrom(null)} />
    </SectionCard>
  )
}

/** Server admin › Deleted projects: every organization's, and the setting. */
export function InstanceDeletedProjectsPanel() {
  const q = useAllDeletedProjects()
  const single = useSingleOrganization()
  return (
    <>
      <PageHeader title="Deleted projects" description="The deleted projects of this server. Their websites and APIs are off; an administrator of the organization, or you, can restore them exactly as they were." />
      <DeletedProjectsTable q={q} projects={q.data?.projects} canAct organizations={!single.single} empty="A deleted project waits here, ready to restore." />
      {single.single && single.org && <GoneProjects oid={single.org.id} />}
      {q.data && <TrashDays settings={q.data.settings} />}
    </>
  )
}

function TrashDays({ settings }: { settings: TrashSettings }) {
  const qc = useQueryClient()
  const [value, setValue] = useState(String(settings.days))
  const [saving, setSaving] = useState(false)
  useEffect(() => { setValue(String(settings.days)) }, [settings.days])
  const days = Number(value)
  const valid = value.trim() !== '' && Number.isInteger(days) && days >= 0 && days <= 3650
  const save = async () => {
    if (!valid) return
    setSaving(true)
    try {
      const { settings: after } = await deletedProjectsApi.setDays(days, true)
      if (after.due > settings.due && !(await confirmDialog({ title: `Keep deleted projects for ${plural(days, 'day')}?`, destructive: true, confirmLabel: 'Save', testId: 'trash-days-dialog', confirmTestId: 'trash-days-confirm',
        description: `${plural(after.due, 'project')} in the list ${after.due === 1 ? 'was' : 'were'} deleted longer ago and will be deleted for good within the hour. This cannot be undone.` }))) return
      await deletedProjectsApi.setDays(days)
      await qc.invalidateQueries({ queryKey: deletedProjectsKey })
      toast.success('Saved', { description: `${daysText(days)}.` })
    } catch (e) { toastError(e) } finally { setSaving(false) }
  }
  return (
    <SectionCard title="How long deleted projects are kept" description="Applies to every organization, also to the projects in the list.">
      <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); void save() }}>
        <Label htmlFor="trash-days">Days</Label>
        <Input id="trash-days" type="number" inputMode="numeric" min={0} max={3650} step={1} className="w-32" value={value} onChange={(e) => setValue(e.target.value)} aria-invalid={!valid || undefined} aria-describedby="trash-days-hint" data-testid="trash-days" />
        <p id="trash-days-hint" className={cn('text-xs', valid ? 'text-muted-foreground' : 'text-destructive')}>{!valid ? 'A whole number from 0 to 3650.' : days === 0 ? 'There is no trash: a project is deleted for good at once, and nobody can bring it back.' : `${daysText(days)}. ${settings.default === days ? 'This is the default.' : `The default is ${settings.default}.`}`}</p>
        <SaveBar variant="inline" dirty={value !== String(settings.days)} saving={saving} disabled={!valid} saveTestId="trash-days-save" onReset={() => setValue(String(settings.days))} />
      </form>
    </SectionCard>
  )
}

/** "Deleted projects (n)" beside a project list, for people who can restore them; nothing while there are none. */
export function DeletedProjectsLink({ oid, className }: { oid?: string; className?: string }) {
  const { me } = useAuth()
  const admin = !!me?.user.isInstanceAdmin
  const { orgs } = useOrganizations()
  const single = useSingleOrganization()
  const allowed = !!oid && (admin || orgs.find((o) => o.id === oid)?.role === 'administrator')
  const one = useDeletedProjects(oid, allowed), all = useAllDeletedProjects(!oid && admin)
  const n = (oid ? one.data : all.data)?.projects.length ?? 0
  if (!n) return null
  const to = !oid ? '/instance/deleted-projects' : admin && single.single ? adminOrgHref('deleted-projects') : orgSettingsPath(oid, 'deleted-projects')
  return <Link to={to} className={cn('inline-flex w-fit items-center gap-1.5 text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline', className)} data-testid="deleted-projects-link"><Trash2 className="size-3.5" aria-hidden />Deleted projects ({n})</Link>
}
