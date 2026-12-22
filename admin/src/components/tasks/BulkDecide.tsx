// TES-796: decide several tasks at once (Tasks › All, Agent drafts). Approve or Reject opens a confirm step that first
// asks the server what each decision would do (POST …/tasks/decide with dryRun: the same check the decision runs), lists
// the tasks with that answer, and takes an optional reason when rejecting. Only the tasks the dry run accepted are
// decided; the others stay in the list with the reason they cannot be.
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, CircleAlert, Loader2, X } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { tasksApi, taskKeys, type Task } from '@/lib/tasks'
import { toastError } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Skeleton } from '@/components/ui/skeleton'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { ErrorState } from '@/components/app/common'

/** A task to decide: its id (review:<dataset>:<id>, call:<id>, …), its title and, for a draft, the revision that was shown. */
export type DecideTarget = Pick<Task, 'id' | 'title'> & { rev?: string }
const revOf = (t: Task) => ((t.kind === 'draft_review' || t.kind === 'publish_review') && typeof t.details.rev === 'string' ? t.details.rev : undefined)
/** The targets of tasks: a draft that changed since it was shown is not decided unseen. */
export const targetsOf = (tasks: Task[]): DecideTarget[] => tasks.map((t) => ({ id: t.id, title: t.title, rev: revOf(t) }))

type Verdict = 'approve' | 'reject'
const plural = (n: number, one: string) => `${n.toLocaleString()} ${one}${n === 1 ? '' : 's'}`

/** The bulk bar's Reject and Approve, with their confirm step. `onDone` clears the selection after a decision. */
export function BulkDecideButtons({ tasks, onDone }: { tasks: DecideTarget[]; onDone: () => void }) {
  const [decision, setDecision] = useState<Verdict | null>(null)
  return (
    <>
      <Button size="sm" variant="outline" className="h-7" disabled={!tasks.length} onClick={() => setDecision('reject')} data-testid="tasks-bulk-reject"><X />Reject</Button>
      <Button size="sm" className="h-7" disabled={!tasks.length} onClick={() => setDecision('approve')} data-testid="tasks-bulk-approve"><Check />Approve</Button>
      {decision && <BulkDecideDialog tasks={tasks} decision={decision} onClose={() => setDecision(null)} onDone={onDone} />}
    </>
  )
}

export function BulkDecideDialog({ title, tasks, decision, onClose, onDone }: { /** One task decided from its own card: the dialog's title (left out: "Reject 2 tasks?"). */ title?: string; tasks: DecideTarget[]; decision: Verdict; onClose: () => void; onDone: () => void }) {
  const p = useProject()
  const qc = useQueryClient()
  const ids = tasks.map((t) => t.id)
  const revs = Object.fromEntries(tasks.flatMap((t) => (t.rev ? [[t.id, t.rev]] : [])))
  const check = useQuery({ queryKey: ['tasks-decide-dry-run', p.pid, decision, ids.join(',')], queryFn: () => tasksApi(p.pid).decideMany(ids, decision, { dryRun: true, revs }), gcTime: 0, staleTime: 0, retry: false })
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const results = check.data?.results
  const ready = results?.filter((r) => r.ok).map((r) => r.id) ?? []
  const refused = (results?.length ?? 0) - ready.length
  const verb = decision === 'approve' ? 'Approve' : 'Reject'

  const run = async () => {
    setBusy(true)
    try {
      const r = await tasksApi(p.pid).decideMany(ready, decision, { comment: reason.trim() || undefined, revs })
      if (r.ok) toast.success(`${decision === 'approve' ? 'Approved' : 'Rejected'} ${plural(r.ok, 'task')}`)
      for (const f of r.results.filter((x) => !x.ok)) toast.error(`${tasks.find((t) => t.id === f.id)?.title ?? f.id}: ${f.error?.message ?? 'failed'}`, { description: f.error?.hint })
      qc.invalidateQueries({ queryKey: taskKeys.all(p.pid) })
      qc.invalidateQueries({ queryKey: ['agent-reviews', p.pid] })
      qc.invalidateQueries({ queryKey: ['docs', p.pid] })
      qc.invalidateQueries({ queryKey: ['activity', p.pid] })
      onDone()
      onClose()
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose() }}>
      <DialogContent className="sm:max-w-lg" data-testid="tasks-bulk-dialog">
        <DialogHeader>
          <DialogTitle>{title ?? `${verb} ${plural(tasks.length, 'task')}?`}</DialogTitle>
          <DialogDescription>
            {title ? 'Only what is listed here changes.' : decision === 'approve' ? 'Each task goes on as its kind says: an agent\'s change stays in the draft and nothing is published, held calls run, automations continue.' : 'An agent\'s change to a draft is undone and what people wrote stays, held calls are refused, automations take their rejected path and schedules are cancelled.'}
          </DialogDescription>
        </DialogHeader>
        {check.error ? <ErrorState error={check.error} onRetry={() => check.refetch()} />
          : !results ? <div className="space-y-2" aria-busy="true">{tasks.slice(0, 4).map((t) => <Skeleton key={t.id} className="h-10 rounded-md" />)}</div>
          : (
            <ul className="max-h-72 divide-y overflow-y-auto rounded-md border text-sm" aria-label="What happens to each task" data-testid="tasks-bulk-list">
              {results.map((r) => {
                const t = tasks.find((x) => x.id === r.id)
                return (
                  <li key={r.id} className="flex items-start gap-2 px-3 py-2" data-testid="tasks-bulk-item" data-ok={r.ok ? 'true' : 'false'}>
                    {r.ok ? <Check className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden /> : <CircleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />}
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium">{t?.title ?? r.id}</p>
                      <p className={r.ok ? 'text-xs text-muted-foreground' : 'text-xs text-destructive'}>{r.ok ? r.outcome : <>Skipped: {r.error?.message.replace(/\.$/, '')}{r.error?.hint ? `. ${r.error.hint}` : ''}</>}</p>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        {decision === 'reject' && (
          <div className="space-y-1.5">
            <Label htmlFor="tasks-bulk-reason">Reason <span className="font-normal text-muted-foreground">(optional)</span></Label>
            <Textarea id="tasks-bulk-reason" value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={2000} placeholder={title ? 'Why it is rejected' : 'Why these are rejected'} data-testid="tasks-bulk-reason" />
            <p className="text-xs text-muted-foreground">{title ? 'Kept with the task' : 'Kept with each task'}, and shown to whoever asked.</p>
          </div>
        )}
        <DialogFooter>
          {refused > 0 && <p className="mr-auto self-center text-xs text-muted-foreground">{plural(refused, 'task')} cannot be {decision === 'approve' ? 'approved' : 'rejected'} and {refused === 1 ? 'stays' : 'stay'} open.</p>}
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant={decision === 'reject' ? 'destructive' : 'default'} onClick={run} disabled={busy || !ready.length} data-testid="tasks-bulk-confirm">
            {busy && <Loader2 className="animate-spin" />}{verb}{title || !ready.length ? '' : ` ${plural(ready.length, 'task')}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
