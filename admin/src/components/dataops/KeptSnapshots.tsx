// TES-925: the snapshots projects left when they were deleted for good: what they take, when they go, what is wrong with
// their target, and deleting them earlier by typing the project's name. In Organization settings › Backups for its
// administrators, and in Server admin › Backups › Projects for every organization. Nothing while there are none.
// Server: src/backups/kept.ts.
import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CircleAlert, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { keptApi, keptKey, type KeptProject, type KeptTarget } from '@/lib/kept-snapshots'
import { formatBytes, plural } from '@/lib/format'
import { fullDate, shortDate } from '@/lib/time'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { ErrorState } from '@/components/app/common'
import { DataTable, type Column } from '@/components/app/data-table'
import { SectionCard } from '@/components/app/layout'
import { TimeAgo } from '@/components/app/TimeAgo'
import { TypedDeleteDialog } from '@/components/projects/DeleteProject'

const WRONG: Record<Exclude<KeptTarget['state'], 'ok'>, (t: KeptTarget) => string> = {
  gone: () => 'This target was removed from the server',
  failing: (t) => t.error ?? 'The target does not answer',
  missing: () => 'Not every snapshot was found here',
}

function Target({ t }: { t: KeptTarget }) {
  const waiting = t.snapshots.some((s) => s.requested)
  return (
    <li className="min-w-0">
      <div className="truncate" title={t.path ? `${t.name}: ${t.path}` : t.name}>{t.name}</div>
      {t.state !== 'ok' && <div className="flex items-start gap-1.5 text-xs text-destructive"><CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden /><span className="line-clamp-2 [overflow-wrap:anywhere]" title={WRONG[t.state](t)}>{WRONG[t.state](t)}</span></div>}
      {waiting && t.state !== 'gone' && <div className="text-xs text-muted-foreground">The delete is tried again every hour</div>}
    </li>
  )
}

function Goes({ p }: { p: KeptProject }) {
  if (p.targets.every((t) => t.state !== 'gone' && t.snapshots.every((s) => s.requested))) return <span className="text-muted-foreground">Being deleted</span>
  if (!p.nextAt) return <span className="text-muted-foreground" title="No retention applies to them: they stay until somebody deletes them">No end date</span>
  const same = shortDate(p.nextAt) === shortDate(p.lastAt)
  return (
    <div title={same ? fullDate(p.nextAt) : `The first ${fullDate(p.nextAt)}, the last ${fullDate(p.lastAt)}`}>
      {same ? shortDate(p.nextAt) : <>{shortDate(p.nextAt)} to {shortDate(p.lastAt)}</>}
      {p.withoutDate > 0 && <div className="text-xs text-muted-foreground">{p.withoutDate} without an end date</div>}
    </div>
  )
}

/** `oid`: an organization's; without it every organization's (instance admins). */
export function KeptSnapshots({ oid, canManage = true }: { oid?: string; canManage?: boolean }) {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: keptKey(oid), queryFn: () => keptApi.list(oid), refetchInterval: 60_000 })
  const [deleting, setDeleting] = useState<KeptProject | null>(null)
  // The dialog keeps its text while it closes.
  const [shown, setShown] = useState<KeptProject | null>(null)
  const [forget, setForget] = useState(false)
  useEffect(() => { if (deleting) { setShown(deleting); setForget(false) } }, [deleting])
  if (q.error) return <ErrorState size="compact" error={q.error} onRetry={() => q.refetch()} />
  if (!q.data?.projects.length) return null
  const projects = q.data.projects
  const columns: Column<KeptProject>[] = [
    { id: 'project', header: 'Project', primary: true, className: 'pl-4 sm:pl-5', headerClassName: 'pl-4 sm:pl-5', cell: (p) => (
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2 font-medium [overflow-wrap:anywhere]">{p.name}{!oid && !p.organization && <Badge variant="outline" title="Nothing on this server says which organization it belonged to, or the organization was deleted">Unknown organization</Badge>}</div>
        <div className="text-xs text-muted-foreground">{!oid && p.organization ? p.organization.name : <span className="font-mono">{p.projectId}</span>}</div>
      </div>) },
    { id: 'deleted', header: 'Project deleted', showFrom: 'md', className: 'text-sm whitespace-nowrap', cell: (p) => (p.deletedAt ? <TimeAgo date={p.deletedAt} /> : <span className="text-muted-foreground">Unknown</span>) },
    { id: 'where', header: 'Stored on', className: 'text-sm max-w-72', cell: (p) => <ul className="space-y-1">{p.targets.map((t) => <Target key={t.targetId} t={t} />)}</ul> },
    { id: 'size', header: 'Size', align: 'right', className: 'text-sm tabular-nums whitespace-nowrap', cell: (p) => (
      <div title={`Made from ${fullDate(p.oldestAt)} to ${fullDate(p.newestAt)}`}>{p.bytes ? formatBytes(p.bytes) : <span className="text-muted-foreground">Unknown</span>}<div className="text-xs text-muted-foreground">{plural(p.snapshots, 'snapshot')}</div></div>) },
    { id: 'goes', header: 'Kept until', title: 'When the retention of their schedule ends', className: 'text-sm whitespace-nowrap', cell: (p) => <Goes p={p} /> },
    ...(canManage ? [{ id: 'actions', header: <span className="sr-only">Actions</span>, align: 'right', width: '4rem', className: 'pr-4 sm:pr-5', headerClassName: 'pr-4 sm:pr-5', cell: (p) => (
      <Button size="icon-sm" variant="ghost" className="text-destructive hover:text-destructive" onClick={() => setDeleting(p)} aria-label={`Delete the snapshots of ${p.name}`} title="Delete now" data-testid="kept-delete"><Trash2 /></Button>) } satisfies Column<KeptProject>] : []),
  ]
  const onlyGone = !!shown && shown.targets.every((t) => t.state === 'gone')
  const stuck = shown?.targets.filter((t) => t.state !== 'ok') ?? []
  const off = onlyGone || forget
  return (
    <SectionCard title="Snapshots of deleted projects" bodyClassName="p-0 sm:p-0" data-testid="kept-snapshots"
      description={`Of projects deleted for good: ${plural(q.data.summary.snapshots, 'snapshot')} (${formatBytes(q.data.summary.bytes)}). Each goes when the retention of its schedule ends${projects.some((p) => p.withoutDate) ? '; those without an end date stay until you delete them' : ''}.${q.data.looking ? ' Snapshots of projects deleted earlier are still being looked for: a target does not answer.' : ''}`}>
      <DataTable label="Snapshots of deleted projects" testId="kept-snapshots-table" flush columns={columns} rows={projects} rowKey={(p) => `${p.projectId}/${p.organization?.id ?? ''}`} maxHeight={null}
        rowProps={(p) => ({ 'data-testid': `kept-${p.projectId}` })} />
      <TypedDeleteDialog open={!!deleting} onOpenChange={(o) => { if (!o) setDeleting(null) }} testId="kept-delete-dialog" word={shown?.name ?? ''} what="name" confirmLabel={off ? 'Take off the list' : 'Delete snapshots'}
        title={off ? `Take the snapshots of “${shown?.name ?? ''}” off the list?` : `Delete the snapshots of “${shown?.name ?? ''}”?`}
        description={off
          ? <p>The server cannot delete {stuck.length === 1 ? `what is on “${stuck[0].name}”` : 'what is on these targets'}. The files stay there, and nothing here will name them again. Delete them where they are stored first.</p>
          : <><p>This deletes {plural(shown?.snapshots ?? 0, 'snapshot')} ({formatBytes(shown?.bytes ?? 0)}) now. The project can then only come back from a backup of the whole server. <strong className="font-medium text-foreground">This cannot be undone.</strong></p>
            {stuck.length > 0 && <p>A target that does not answer is tried again every hour.</p>}</>}
        onConfirm={async () => {
          const p = deleting!
          const r = await keptApi.remove(p, off)
          await Promise.all([qc.invalidateQueries({ queryKey: keptKey(oid) }), qc.invalidateQueries({ queryKey: ['organization'] })])
          const waiting = r.left.filter((x) => x.state !== 'gone')
          if (off) toast.success(`${plural(r.snapshots, 'snapshot')} of “${p.name}” off the list`)
          else if (waiting.length) toast.warning(r.snapshots ? `${plural(r.snapshots, 'snapshot')} of “${p.name}” deleted, not all` : `The snapshots of “${p.name}” are not deleted yet`, { description: `${waiting[0].name}: ${waiting[0].error ?? 'it does not answer'}. The server tries again every hour.` })
          else toast.success(`${plural(r.snapshots, 'snapshot')} of “${p.name}” deleted`)
        }}>
        {!onlyGone && stuck.length > 0 && (
          <div className="flex items-start gap-2.5 text-sm">
            <Checkbox id="kept-forget" className="mt-0.5" checked={forget} onCheckedChange={(v) => setForget(v === true)} data-testid="kept-forget" />
            <Label htmlFor="kept-forget" className="leading-snug font-normal">Only take what cannot be deleted off the list; the files stay on {stuck.map((t) => `“${t.name}”`).join(' and ')}</Label>
          </div>
        )}
      </TypedDeleteDialog>
    </SectionCard>
  )
}
