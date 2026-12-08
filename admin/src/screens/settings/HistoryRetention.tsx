// WS-R (TES-014): revision history on Settings › Data retention (TES-517 B14; it was part of General): what stays beyond
// the age limit (saved with PATCH …/retention, TES-527), how autosaves are grouped, and the "Clean up now" preview/confirm dialog.
import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { History, Loader2, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { fullDate } from '@/lib/time'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DataTable } from '@/components/app/data-table'
import { SectionCard } from '@/components/app/layout'
import { qk } from '@/lib/queries'
import { EmptyState, ErrorState } from '@/components/app/common'
import { toastError } from '@/lib/toast'
import { TimeAgo } from '@/components/app/TimeAgo'
import { SaveBar } from '@/components/app/SaveBar'

interface Report {
  dryRun: boolean; deleted: number; cutoff: string; settings: { days: number; keepLast: number }
  datasets: { dataset: string; deleted: number; protected: { current: number; pinned: number }; documents: { id: string; revisions: number }[]; truncated: boolean }[]
}
interface Status { settings: { retention: boolean; days: number; keepLast: number; groupWindowMinutes: number }; lastRun: { ranAt: string; trigger: string; deleted: number } | null }

const key = (pid: string) => ['history-retention', pid] as const

/**
 * How revisions are kept beyond the age limit (which is a row of the list above): the newest revisions that always
 * stay, how autosaves are grouped in the History panel, the last clean-up and "Clean up now".
 */
export function RevisionHistoryCard({ readOnly }: { readOnly: boolean }) {
  const p = useProject()
  const qc = useQueryClient()
  const [open, setOpen] = useState(false)
  const status = useQuery({ queryKey: key(p.pid), queryFn: () => p.papi.get<{ history: Status }>('/retention').then((r) => r.history), staleTime: 30_000 }) // TES-715: part of GET …/retention
  const saved = status.data?.settings
  const [keep, setKeep] = useState('')
  const [group, setGroup] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (saved) { setKeep(String(saved.keepLast)); setGroup(String(saved.groupWindowMinutes)) } }, [saved?.keepLast, saved?.groupWindowMinutes])
  const k = Math.round(Number(keep))
  const g = Math.round(Number(group))
  const invalid = keep === '' || group === '' || !(k >= 1 && k <= 100000) || !(g >= 0 && g <= 1440)
  const dirty = !!saved && (k !== saved.keepLast || g !== saved.groupWindowMinutes)
  const save = async () => {
    setBusy(true)
    try {
      // TES-527: what stays is retention, saved through the one retention route (PATCH …/retention, like the list
      // above); how the History panel groups edits is a project setting.
      if (k !== saved!.keepLast) await p.papi.send('/retention', { method: 'PATCH', body: { historyKeepLast: k } })
      if (g !== saved!.groupWindowMinutes) await p.papi.patchProject({ settings: { history: { groupWindowMinutes: g } } })
      await Promise.all([qc.invalidateQueries({ queryKey: qk.project(p.pid) }), qc.invalidateQueries({ queryKey: key(p.pid) }), qc.invalidateQueries({ queryKey: ['retention', p.pid] })])
      toast.success('Revision history saved')
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <SectionCard id="revision-history" title="Revision history" description="Every save is a revision you can compare and restore. The age limit is in the list above; these decide what stays anyway and how the History panel reads.">
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void save() }}>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5"><Label htmlFor="history-keep">Always keep the newest (per document)</Label><Input id="history-keep" type="number" inputMode="numeric" min={1} max={100000} value={keep} onChange={(e) => setKeep(e.target.value)} disabled={readOnly || !saved} className="tabular-nums" /></div>
          <div className="space-y-1.5"><Label htmlFor="history-group">Group autosaves within (minutes)</Label><Input id="history-group" type="number" inputMode="numeric" min={0} max={1440} value={group} onChange={(e) => setGroup(e.target.value)} disabled={readOnly || !saved} className="tabular-nums" /></div>
        </div>
        <p className="text-xs text-muted-foreground">A revision is deleted only when it is older than the age limit and not among the newest revisions of its document. Current and release-pinned revisions always stay.</p>
        {!readOnly && <SaveBar variant="inline" dirty={dirty} saving={busy} disabled={invalid} onReset={() => { setKeep(String(saved!.keepLast)); setGroup(String(saved!.groupWindowMinutes)) }} saveTestId="history-save" />}
      </form>
      {!readOnly && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-muted/40 px-3 py-2 text-sm">
          <span className="text-muted-foreground" data-testid="retention-last-run">
            {status.isLoading ? <Skeleton className="h-4 w-48" /> : status.data?.lastRun ? <>Last clean-up <TimeAgo date={status.data.lastRun.ranAt} />: {status.data.lastRun.deleted} revision{status.data.lastRun.deleted === 1 ? '' : 's'} deleted</> : 'No clean-up has run yet.'}
          </span>
          <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}><History />Clean up now…</Button>
        </div>
      )}
      <CleanupDialog open={open} onOpenChange={setOpen} />
    </SectionCard>
  )
}

/** Dry run first (uses the saved settings), then delete on confirmation. */
function CleanupDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const p = useProject()
  const qc = useQueryClient()
  const [running, setRunning] = useState(false)
  const plan = useQuery({
    queryKey: ['history-retention-plan', p.pid], enabled: open, gcTime: 0, staleTime: 0,
    queryFn: () => p.papi.send<Report>('/history/prune', { method: 'POST', body: { dryRun: true } }),
  })
  const run = async () => {
    setRunning(true)
    try {
      const r = await p.papi.send<Report>('/history/prune', { method: 'POST', body: { dryRun: false } })
      toast.success(`Deleted ${r.deleted} old revision${r.deleted === 1 ? '' : 's'}`)
      qc.invalidateQueries({ queryKey: key(p.pid) })
      qc.invalidateQueries({ queryKey: ['history', p.pid] })
      onOpenChange(false)
    } catch (e) { toastError(e) } finally { setRunning(false) }
  }
  const r = plan.data
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85svh] flex-col sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Clean up old revisions</DialogTitle>
          <DialogDescription>{r ? `Revisions older than ${fullDate(r.cutoff)} that are not among the newest ${r.settings.keepLast} of their document. Current and release-pinned revisions are kept.` : 'Checking what the saved settings would delete…'}</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-y-auto" data-testid="retention-plan">
          {plan.isLoading ? <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-8" />)}</div>
            : plan.error ? <ErrorState error={plan.error} onRetry={() => plan.refetch()} />
            : !r?.deleted ? <EmptyState icon={History} title="Nothing to delete">Every revision is within the limits.</EmptyState>
            : (
              <div className="space-y-3">
                <p className="text-sm"><span className="font-medium">{r.deleted} revision{r.deleted === 1 ? '' : 's'}</span> would be deleted.</p>
                <DataTable label="Revisions to delete, per dataset" rows={r.datasets} rowKey={(d) => d.dataset} maxHeight={null} hidePager dense columns={[
                  { id: 'dataset', header: 'Dataset', className: 'font-medium', cell: (d) => d.dataset },
                  { id: 'delete', header: 'Delete', align: 'right', className: 'tabular-nums', cell: (d) => d.deleted },
                  { id: 'kept', header: 'Kept', align: 'right', className: 'tabular-nums text-muted-foreground', title: 'Past the limits but kept: the current draft or published revision, or pinned by a release',
                    cell: (d) => <>{d.protected.current + d.protected.pinned}{d.protected.pinned > 0 && <span className="text-xs"> ({d.protected.pinned} pinned)</span>}</> },
                ]} />
                <div className="space-y-1">
                  <h3 className="text-xs font-medium text-muted-foreground">Documents with the most deletions</h3>
                  <ul className="space-y-0.5 text-xs">{r.datasets.flatMap((d) => d.documents.slice(0, 5).map((doc) => <li key={`${d.dataset}:${doc.id}`} className="flex justify-between gap-2"><span className="truncate font-mono">{doc.id}</span><span className="tabular-nums text-muted-foreground">{doc.revisions}</span></li>))}</ul>
                </div>
              </div>
            )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button variant="destructive" disabled={running || !r?.deleted} onClick={run}>{running ? <Loader2 className="animate-spin" /> : <Trash2 />}{r?.deleted ? `Delete ${r.deleted} revision${r.deleted === 1 ? '' : 's'}` : 'Delete revisions'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
