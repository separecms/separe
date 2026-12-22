// TES-925: what deleting, restoring and deleting a project for good share: the dialog that asks to type a name, the
// choice about its snapshots, and the restore with its answer (what did not run meanwhile, what needs a look).
import { useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { useAuth } from '@/lib/auth'
import { toastError } from '@/lib/toast'
import { andList, formatBytes, plural } from '@/lib/format'
import { shortDate } from '@/lib/time'
import { MISSED_LABEL, deletedProjectsApi, deletedProjectsKey, type DeletedProject, type MissedItem, type RestoredProject, type SnapshotPlace } from '@/lib/deleted-projects'
import { Notice } from '@/components/app/Notice'
import { ConfirmDialog } from '@/components/app/confirm'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'

const placeName = (p: SnapshotPlace) => (p.targetId === 'local' ? 'the server disk' : p.stays === 'unreachable' ? 'a target the project no longer reaches' : `“${p.name}”`)
/** "3 snapshots on the server disk and “S3 archive” (1.2 GB)" */
export const snapshotsText = (places: SnapshotPlace[]) => {
  const bytes = places.reduce((n, p) => n + p.bytes, 0)
  return `${plural(places.reduce((n, p) => n + p.snapshots, 0), 'snapshot')} on ${andList(places.map(placeName))}${bytes ? ` (${formatBytes(bytes)})` : ''}`
}

/** A dialog that deletes when the name (or the id) of the project is typed. Escape and Cancel close it, Enter confirms. */
export function TypedDeleteDialog({ open, onOpenChange, title, description, word, what, confirmLabel, snapshots, onConfirm, testId, children }: {
  open: boolean; onOpenChange: (open: boolean) => void; title: ReactNode; description: ReactNode
  /** What has to be typed, and what it is ("name", "ID"). */ word: string; what: string
  confirmLabel: string
  /** The project's snapshots, when it is deleted for good: they stay unless the box is checked. */ snapshots?: SnapshotPlace[]
  /** Runs while the dialog is busy; it closes when this is done and stays open when it throws. */ onConfirm: (o: { snapshots: boolean }) => Promise<unknown>
  testId: string; children?: ReactNode
}) {
  const deletable = snapshots?.filter((p) => !p.stays) ?? [], staying = snapshots?.filter((p) => p.stays) ?? []
  const [typed, setTyped] = useState('')
  const [withSnapshots, setWithSnapshots] = useState(false)
  const [busy, setBusy] = useState(false)
  const close = (o: boolean) => { if (busy) return; if (!o) { setTyped(''); setWithSnapshots(false) } onOpenChange(o) }
  const submit = async () => {
    if (typed.trim() !== word.trim() || busy) return
    setBusy(true)
    try { await onConfirm({ snapshots: withSnapshots }); setTyped(''); setWithSnapshots(false); onOpenChange(false) } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="sm:max-w-md" data-testid={testId}>
        <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); void submit() }}>
          <DialogHeader>
            <DialogTitle className="[overflow-wrap:anywhere]">{title}</DialogTitle>
            <DialogDescription asChild><div className="space-y-2">{description}</div></DialogDescription>
          </DialogHeader>
          {children}
          {deletable.length > 0 && (
            <div className="flex items-start gap-2.5 text-sm">
              <Checkbox id={`${testId}-snapshots`} className="mt-0.5" checked={withSnapshots} onCheckedChange={(v) => setWithSnapshots(v === true)} aria-describedby={`${testId}-snapshots-hint`} data-testid={`${testId}-snapshots`} />
              <div className="space-y-0.5">
                <Label htmlFor={`${testId}-snapshots`} className="leading-snug font-normal">Also delete {snapshotsText(deletable)}</Label>
                <p id={`${testId}-snapshots-hint`} className="text-xs text-muted-foreground">Without this they stay: those of a backup schedule until its retention ends, the others until somebody deletes them. An administrator of the organization can make a new project from them.</p>
              </div>
            </div>
          )}
          {staying.length > 0 && <p className="text-sm text-muted-foreground" data-testid={`${testId}-staying`}>{snapshotsText(staying)} stay there{staying.some((p) => p.stays === 'organization') ? '. An administrator of the organization can delete them' : ''}.</p>}
          <div className="space-y-2">
            <Label htmlFor={`${testId}-confirm`} className="flex-wrap">Type the project {what} <code className="rounded bg-muted px-1 font-mono [overflow-wrap:anywhere]">{word}</code> to confirm</Label>
            <Input id={`${testId}-confirm`} className="font-mono" autoFocus autoComplete="off" spellCheck={false} value={typed} onChange={(e) => setTyped(e.target.value)} data-testid={`${testId}-confirm`} />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={() => close(false)}>Cancel</Button>
            <Button variant="destructive" disabled={busy || typed.trim() !== word.trim()} data-testid={`${testId}-submit`}>{busy && <Loader2 className="animate-spin" />}{confirmLabel}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

const MISSED_SHOWN = 8
function MissedRow({ item: m }: { item: MissedItem }) {
  return (
    <li className="flex items-baseline justify-between gap-3 px-3 py-2 text-sm">
      <span className="min-w-0"><span className="text-muted-foreground">{MISSED_LABEL[m.kind] ?? m.kind}</span> <span className="font-medium [overflow-wrap:anywhere]">{m.name}</span>{m.count > 1 && <span className="text-muted-foreground"> ({m.count})</span>}</span>
      <span className="shrink-0 text-xs text-muted-foreground">{m.outcome === 'next' ? (m.nextAt ? `Next ${shortDate(m.nextAt, { time: true })}` : 'No next time') : m.dueAt ? `Was due ${shortDate(m.dueAt, { time: true })}` : 'Stopped'}</span>
    </li>
  )
}

/** What a restore brings with it: warnings first, then what did not run while the project was deleted. */
function RestoreReport({ r }: { r: RestoredProject }) {
  const stopped = r.missed.items.filter((m) => m.outcome === 'stopped'), next = r.missed.items.filter((m) => m.outcome === 'next')
  const list = (title: string, items: MissedItem[]) => items.length > 0 && (
    <section className="space-y-1.5">
      <h3 className="text-sm font-medium">{title}</h3>
      <ul className="max-h-56 divide-y overflow-y-auto rounded-md border">{items.slice(0, MISSED_SHOWN).map((m, i) => <MissedRow key={i} item={m} />)}</ul>
      {items.length > MISSED_SHOWN && <p className="text-xs text-muted-foreground">and {items.length - MISSED_SHOWN} more</p>}
    </section>
  )
  return (
    <div className="space-y-4" data-testid="restore-report">
      {r.warnings.map((w) => <Notice key={w} size="sm">{w}</Notice>)}
      {list('Will not run any more', stopped)}
      {list('Goes on at its next time', next)}
    </div>
  )
}

/** Restore: at once when nothing needs a look, else after a dialog that lists it. `dialog` belongs in the page. */
export function useRestoreProject() {
  const qc = useQueryClient()
  const { refresh } = useAuth()
  const navigate = useNavigate()
  const [busy, setBusy] = useState<string | null>(null)
  const [review, setReview] = useState<RestoredProject | null>(null)
  const run = async (oid: string, id: string) => {
    const r = await deletedProjectsApi.restore(oid, id)
    await Promise.all([qc.invalidateQueries({ queryKey: deletedProjectsKey }), qc.invalidateQueries({ queryKey: ['projects'] }), qc.invalidateQueries({ queryKey: ['organization'] }), refresh()])
    toast.success(`Project “${r.name}” restored`, { description: 'Its website and API answer again.', action: { label: 'Open', onClick: () => navigate(`/p/${r.id}`) } })
  }
  const restore = async (p: Pick<DeletedProject, 'id'>, oid: string) => {
    setBusy(p.id)
    try {
      const r = await deletedProjectsApi.restore(oid, p.id, true)
      if (r.warnings.length || r.missed.total) setReview(r)
      else await run(oid, p.id)
    } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  const confirm = async () => {
    if (!review) return
    setBusy(review.id)
    try { await run(review.organizationId, review.id); setReview(null) } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  const dialog = (
    <ConfirmDialog open={!!review} onOpenChange={(o) => { if (!o) setReview(null) }} title={`Restore “${review?.name ?? ''}”?`} confirmLabel="Restore project" busy={!!busy} onConfirm={() => void confirm()}
      testId="restore-project-dialog" confirmTestId="restore-project-submit" className="sm:max-w-lg"
      description={review?.missed.total ? 'It comes back as it was when it was deleted. What was due in the meantime does not run late:' : 'It comes back as it was when it was deleted.'}>
      {review && <RestoreReport r={review} />}
    </ConfirmDialog>
  )
  return { restore, run, busy, dialog }
}
