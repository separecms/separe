// TES-931: publish a draft an AI agent changed: its own, named step, apart from Approve. The dialog names the document,
// lists every field that goes live (a person's unpublished edits too, not only the agent's change) and the validation
// problems. It asks the server first what publishing would do (the dry run of the same decision: validation, embargo,
// locks, approval rules), and publishes the revision that is shown.
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import type { ReviewItem } from '@/lib/agent'
import { tasksApi, taskKeys } from '@/lib/tasks'
import { toastError } from '@/lib/toast'
import { ConfirmDialog } from '@/components/app/confirm'
import { Notice } from '@/components/app/Notice'
import { Skeleton } from '@/components/ui/skeleton'

export function PublishDraftDialog({ item, onClose }: { item: ReviewItem; onClose: () => void }) {
  const p = useProject()
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const id = item.task.id
  const invalid = item.problems.length > 0
  const check = useQuery({ queryKey: ['tasks-decide-dry-run', p.pid, 'publish', id, item.rev], gcTime: 0, staleTime: 0, retry: false, enabled: !invalid,
    queryFn: () => tasksApi(p.pid).decideMany([id], 'publish', { dryRun: true, revs: { [id]: item.rev } }).then((r) => r.results[0]) })
  const refused = check.data && !check.data.ok ? check.data.error : check.error ? { message: (check.error as Error).message, hint: undefined } : null
  // Under an approval rule this may only be one of the approvals it takes.
  const rule = item.task.publish?.approval
  const more = rule ? rule.need - rule.by.length - 1 : 0
  const title = item.title || item.id
  const publish = async () => {
    setBusy(true)
    try {
      const t = await tasksApi(p.pid).decide(id, 'publish', { rev: item.rev })
      toast.success(t.status === 'open' ? 'Your approval is recorded' : `Published “${title}”`, { description: t.status === 'open' ? t.outcome : undefined })
      onClose()
    } catch (e) { toastError(e) } finally {
      setBusy(false)
      for (const key of [taskKeys.all(p.pid), ['agent-reviews', p.pid], ['docs', p.pid], ['activity', p.pid]]) void qc.invalidateQueries({ queryKey: key })
    }
  }
  return (
    <ConfirmDialog open onOpenChange={(o) => { if (!o) onClose() }} busy={busy} disabled={invalid || !check.data?.ok} onConfirm={() => void publish()}
      title={<>Publish “{title}”?</>} confirmLabel={more > 0 ? 'Approve publishing' : 'Publish'} testId="review-publish-dialog" confirmTestId="review-publish-confirm"
      description={item.status === 'changed' ? 'The whole draft replaces the published version, not only the agent\'s change.' : 'The whole draft goes live, not only the agent\'s change.'}>
      <div className="space-y-3 text-sm">
        {item.publishes.length > 0 && (
          <div className="space-y-1">
            <p className="text-xs font-medium text-muted-foreground">Goes live</p>
            <p className="[overflow-wrap:anywhere]" data-testid="review-publish-fields">{item.publishes.join(', ')}</p>
          </div>
        )}
        {invalid ? (
          <Notice tone="bad" size="sm" title={`Fix ${item.errors} validation ${item.errors === 1 ? 'error' : 'errors'} first`} data-testid="review-publish-problems">
            <ul className="space-y-0.5">{item.problems.map((x) => <li key={x.path + x.message}><span className="font-medium">{x.label}</span>: {x.message}</li>)}</ul>
          </Notice>
        ) : refused ? <Notice tone="bad" size="sm" title={refused.message}>{refused.hint}</Notice>
          : !check.data && <Skeleton className="h-4 w-2/3" aria-label="Checking the draft" />}
        {more > 0 && !invalid && <p data-testid="review-publish-approvals">An approval rule asks for {rule!.need} approvals. Yours is recorded, and it is published after {more} more.</p>}
        {item.warnings > 0 && !invalid && <p className="text-xs text-muted-foreground">{item.warnings} validation {item.warnings === 1 ? 'warning' : 'warnings'}. Open the draft to see {item.warnings === 1 ? 'it' : 'them'}.</p>}
      </div>
    </ConfirmDialog>
  )
}
