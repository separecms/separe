// TES-736: the parts of the snapshot list and the snapshot page (Settings › Data › Backups): the kind badge, who made
// it, and the actions with their dialogs (compare with the current content, restore with its dry run, download, copy
// to another target, delete). The list's row menu and the page run the same actions.
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Archive, CalendarClock, Copy, Download, FileDiff, FolderPlus, Loader2, MoreHorizontal, RotateCcw, Send, ShieldCheck, Trash2, TriangleAlert, Wand2, type LucideIcon } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { fullDate } from '@/lib/time'
import { dataopsApi, dkeys, type BackupTarget, type RestoreResult, type Snapshot, type SnapshotDiff } from '@/lib/dataops'
import { SNAPSHOT_KINDS, kindLabel } from '@/lib/snapshots'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Checkbox } from '@/components/ui/checkbox'
import { Skeleton } from '@/components/ui/skeleton'
import { Label } from '@/components/ui/label'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { ToneBadge, type Tone } from '@/components/app/ToneBadge'
import { ErrorState } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { CommentRestoreLine, DiffCounts, DiffList, RedirectRestoreLine } from '@/components/dataops/DiffView'
import { NewProjectFromSnapshotDialog, type NewProjectSource } from '@/components/projects/NewProjectFromSnapshot'
import { toastError } from '@/lib/toast'
import { cn } from '@/lib/utils'

export function useDataops() {
  const p = useProject()
  return useMemo(() => dataopsApi(p.papi), [p.papi])
}

/** A snapshot as the actions need it (a list row or the page's detail). */
export type SnapshotRef = Pick<Snapshot, 'id' | 'targetId' | 'createdAt' | 'label' | 'scheduleId'> & { summary: { datasets: { name: string; documents: number }[] } }

const KIND_ICON: Record<string, LucideIcon> = { manual: Archive, scheduled: CalendarClock, safety: ShieldCheck, deploy: Send, migration: Wand2 }
const KIND_TONE: Record<string, Tone> = { manual: 'none', scheduled: 'violet', safety: 'plain', deploy: 'plain', migration: 'plain' }
export const kindIcon = (kind: string) => KIND_ICON[kind] ?? Archive

/** The kind with its icon (no dot): Scheduled in the schedule colour, the server's own kinds quiet. Its hint on hover. */
export function KindBadge({ kind, className }: { kind: string; className?: string }) {
  const Icon = kindIcon(kind)
  return (
    <ToneBadge tone={KIND_TONE[kind] ?? 'none'} title={SNAPSHOT_KINDS[kind]?.hint} data-kind={kind} data-testid="snapshot-kind" className={cn('h-5 shrink-0 gap-1 px-1.5 text-[11px] font-normal', className)}>
      <Icon className="size-3" aria-hidden />{kindLabel(kind)}
    </ToneBadge>
  )
}

/**
 * The actions of a snapshot and their dialogs. `open(kind, s)` starts one; `dialogs` renders them; `onDeleted` runs
 * after a delete (the page goes back to the list).
 */
export function useSnapshotActions({ targets, onChanged, onDeleted }: { targets: BackupTarget[]; onChanged: () => void; onDeleted?: (s: SnapshotRef) => void }) {
  const d = useDataops()
  const [diffing, setDiffing] = useState<SnapshotRef | null>(null)
  const [restoring, setRestoring] = useState<SnapshotRef | null>(null)
  const [copying, setCopying] = useState<SnapshotRef | null>(null)
  const [making, setMaking] = useState<NewProjectSource | null>(null)
  const remove = async (s: SnapshotRef) => {
    if (!(await confirmDialog({ title: `Delete snapshot ${s.id}?`, description: 'Its documents are removed from the target. Asset files shared with other snapshots stay until pruned.', confirmLabel: 'Delete snapshot', destructive: true }))) return
    try { await d.deleteSnapshot(s.id, s.targetId); toast.success('Snapshot deleted'); onChanged(); onDeleted?.(s) } catch (e) { toastError(e) }
  }
  // TES-925: what the organization's policy keeps is its administrators' to delete, and a copy goes where a snapshot may go.
  const p = useProject()
  const policy = useQuery({ queryKey: dkeys.policy(p.pid), queryFn: d.policy, enabled: p.can('admin') }).data
  const plan = policy?.organization
  const oid = p.organization?.id
  const canRemove = (s: SnapshotRef) => !!policy?.organizationAdmin || !(targets.find((t) => t.id === s.targetId)?.organization || (plan && s.targetId === 'local' && s.scheduleId === 'organization'))
  const others = (s: SnapshotRef) => targets.filter((t) => t.id !== s.targetId && (t.builtin || t.kind === 'separe' || (plan ? plan.targets.some((x) => x.id === t.id) : !t.organization)))
  return {
    compare: setDiffing, restore: setRestoring, copy: setCopying, remove, canRemove, others,
    /** TES-925: for administrators of the organization; a snapshot sent to another Separe server is there. */
    canMakeProject: (s: SnapshotRef) => !!policy?.organizationAdmin && !!oid && targets.find((t) => t.id === s.targetId)?.kind !== 'separe',
    makeProject: (s: SnapshotRef) => setMaking({ project: { id: p.pid, name: p.project.name }, snapshot: { id: s.id, targetId: s.targetId } }),
    downloadUrl: (s: SnapshotRef) => d.downloadUrl(s.id, s.targetId),
    dialogs: (
      <>
        <DiffDialog snapshot={diffing} onOpenChange={(o) => !o && setDiffing(null)} />
        <RestoreDialog snapshot={restoring} onOpenChange={(o) => !o && setRestoring(null)} onDone={onChanged} />
        <CopyDialog snapshot={copying} targets={copying ? others(copying) : []} onOpenChange={(o) => !o && setCopying(null)} onDone={onChanged} />
        {oid && <NewProjectFromSnapshotDialog oid={oid} from={making} onOpenChange={() => setMaking(null)} />}
      </>
    ),
  }
}
export type SnapshotActions = ReturnType<typeof useSnapshotActions>

/** The row menu: the same actions as the page, plus Open. */
export function SnapshotMenu({ s, actions, extra, label }: { s: SnapshotRef; actions: SnapshotActions; extra?: ReactNode; label: string }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={label}><MoreHorizontal /></Button></DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {extra}
        <DropdownMenuItem onSelect={() => actions.compare(s)}><FileDiff />Compare with current content…</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => actions.restore(s)}><RotateCcw />Restore…</DropdownMenuItem>
        {actions.canMakeProject(s) && <DropdownMenuItem onSelect={() => actions.makeProject(s)}><FolderPlus />New project from it…</DropdownMenuItem>}
        <DropdownMenuItem asChild><a href={actions.downloadUrl(s)} download><Download />Download .tar.gz</a></DropdownMenuItem>
        {actions.others(s).length > 0 && <DropdownMenuItem onSelect={() => actions.copy(s)}><Copy />Copy to another target…</DropdownMenuItem>}
        {actions.canRemove(s) && <><DropdownMenuSeparator /><DropdownMenuItem variant="destructive" onSelect={() => actions.remove(s)}><Trash2 />Delete…</DropdownMenuItem></>}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function DiffDialog({ snapshot, onOpenChange }: { snapshot: SnapshotRef | null; onOpenChange: (o: boolean) => void }) {
  const d = useDataops()
  const p = useProject()
  const q = useQuery<SnapshotDiff>({ queryKey: ['snapshot-diff', p.pid, snapshot?.targetId, snapshot?.id], queryFn: () => d.diff(snapshot!.id, snapshot!.targetId), enabled: !!snapshot })
  return (
    <Dialog open={!!snapshot} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader><DialogTitle>Changes since this snapshot</DialogTitle><DialogDescription>From {snapshot && fullDate(snapshot.createdAt)} to the live project.</DialogDescription></DialogHeader>
        {q.error ? <ErrorState error={q.error} /> : !q.data ? <Skeleton className="h-40" /> : (
          <div className="space-y-5">
            {q.data.schema.changes > 0 && <Alert><TriangleAlert /><AlertTitle>Schema changed</AlertTitle><AlertDescription>{q.data.schema.changes} schema change(s){q.data.schema.breaking ? ', including breaking ones' : ''}.</AlertDescription></Alert>}
            {q.data.datasets.map((ds) => (
              <div key={ds.name} className="space-y-2"><div className="flex flex-wrap items-center justify-between gap-2"><span className="text-sm font-medium">{ds.name}</span><DiffCounts diff={ds} /></div><DiffList diff={ds} /></div>
            ))}
          </div>
        )}
        <DialogFooter><Button variant="outline" onClick={() => onOpenChange(false)}>Close</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function RestoreDialog({ snapshot, onOpenChange, onDone }: { snapshot: SnapshotRef | null; onOpenChange: (o: boolean) => void; onDone: () => void }) {
  const d = useDataops()
  const qc = useQueryClient()
  const [datasets, setDatasets] = useState<string[]>([])
  const [schema, setSchema] = useState(true)
  const [settings, setSettings] = useState(false)
  const [preview, setPreview] = useState<RestoreResult | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (snapshot) { setDatasets(snapshot.summary.datasets.map((x) => x.name)); setPreview(null); setSchema(true); setSettings(false) } }, [snapshot])
  const opts = () => ({ target: snapshot!.targetId, datasets: datasets.length ? datasets : undefined, schema, settings })
  const runPreview = async () => { setBusy(true); try { setPreview(await d.restore(snapshot!.id, { ...opts(), dryRun: true })) } catch (e) { toastError(e) } finally { setBusy(false) } }
  const restore = async () => {
    setBusy(true)
    try {
      const r = await d.restore(snapshot!.id, opts())
      toast.success('Snapshot restored', { description: r.safetySnapshot ? `The previous state was saved as safety snapshot ${r.safetySnapshot}.` : undefined })
      qc.invalidateQueries()
      onDone(); onOpenChange(false)
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  const toggle = (n: string, on: boolean) => { setPreview(null); setDatasets((cur) => (on ? [...new Set([...cur, n])] : cur.filter((x) => x !== n))) }
  return (
    <Dialog open={!!snapshot} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader><DialogTitle>Restore snapshot</DialogTitle><DialogDescription>Each selected dataset is replaced atomically with its state from {snapshot && fullDate(snapshot.createdAt)}. A safety snapshot of the current state is taken first.</DialogDescription></DialogHeader>
        <div className="space-y-4">
          <fieldset className="space-y-2"><legend className="text-sm font-medium">Datasets</legend>
            <div className="flex flex-wrap gap-4">{snapshot?.summary.datasets.map((x) => (
              <label key={x.name} className="flex items-center gap-2 text-sm"><Checkbox checked={datasets.includes(x.name)} onCheckedChange={(v) => toggle(x.name, !!v)} />{x.name}<span className="text-muted-foreground">({x.documents})</span></label>
            ))}</div>
          </fieldset>
          <div className="flex flex-wrap gap-6">
            <label className="flex items-center gap-2 text-sm"><Switch checked={schema} onCheckedChange={(v) => { setSchema(v); setPreview(null) }} />Restore schema</label>
            <label className="flex items-center gap-2 text-sm"><Switch checked={settings} onCheckedChange={(v) => { setSettings(v); setPreview(null) }} />Restore settings (locales, sites)</label>
          </div>
          {preview && (
            <div className="space-y-3 rounded-lg border bg-muted/30 p-3">
              <p className="text-sm">Schema: <span className="font-medium">{preview.schema === 'restored' ? `${preview.schemaChanges} change(s) will be reverted` : preview.schema}</span></p>
              {preview.datasets.map((x) => x.diff && (
                <div key={x.dataset} className="space-y-2"><div className="flex flex-wrap items-center justify-between gap-2"><span className="text-sm font-medium">{x.dataset}</span><DiffCounts diff={x.diff} /></div><DiffList diff={x.diff} max={50} /><CommentRestoreLine comments={x.comments} /><RedirectRestoreLine redirects={x.redirects} /></div>
              ))}
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          {!preview ? <Button onClick={runPreview} disabled={busy || !datasets.length}>{busy && <Loader2 className="animate-spin" />}Preview changes</Button>
            : <Button variant="destructive" onClick={restore} disabled={busy}>{busy && <Loader2 className="animate-spin" />}Restore now</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** POST …/snapshots/:id/copy: only the files the other target does not have travel. */
function CopyDialog({ snapshot, targets, onOpenChange, onDone }: { snapshot: SnapshotRef | null; targets: BackupTarget[]; onOpenChange: (o: boolean) => void; onDone: () => void }) {
  const d = useDataops()
  const p = useProject()
  const qc = useQueryClient()
  const [to, setTo] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (snapshot) setTo(targets[0]?.id ?? '') }, [snapshot]) // eslint-disable-line react-hooks/exhaustive-deps
  const submit = async () => {
    setBusy(true)
    try {
      await d.copySnapshot(snapshot!.id, snapshot!.targetId, to)
      toast.success(`Snapshot copied to ${targets.find((t) => t.id === to)?.name ?? to}`)
      qc.invalidateQueries({ queryKey: ['snapshots', p.pid] }); qc.invalidateQueries({ queryKey: dkeys.targets(p.pid) })
      onDone(); onOpenChange(false)
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <Dialog open={!!snapshot} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); void submit() }}>
          <DialogHeader><DialogTitle>Copy to another target</DialogTitle>
            <DialogDescription>The snapshot of {snapshot && fullDate(snapshot.createdAt)} is stored on the other target too. Only the files that target does not have yet are uploaded.</DialogDescription></DialogHeader>
          <div className="space-y-2"><Label htmlFor="snap-copy-to">Target</Label>
            <Select value={to} onValueChange={setTo}><SelectTrigger id="snap-copy-to" className="w-full"><SelectValue placeholder="Choose a target" /></SelectTrigger>
              <SelectContent>{targets.map((t) => <SelectItem key={t.id} value={t.id}>{t.name} <span className="text-muted-foreground">({t.kind})</span></SelectItem>)}</SelectContent></Select></div>
          <DialogFooter><Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button><Button disabled={busy || !to}>{busy && <Loader2 className="animate-spin" />}Copy snapshot</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
