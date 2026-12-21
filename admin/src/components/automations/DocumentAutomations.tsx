// TES-281: the document editor's "Run automation" menu items: enabled manual automations offered on documents of this
// type (trigger.on includes "document"). Small on purpose, since the editor imports it; the run dialog is a lazy chunk.
import { lazy, Suspense, useState } from 'react'
import { Link } from 'react-router'
import { Check, Clock, ShieldCheck, X, Workflow } from 'lucide-react'
import { useProject } from '@/lib/project'
import { fullDate } from '@/lib/time'
import { documentAutomations, useAutomations, useTasks, type Automation, type AutomationTask } from '@/lib/automations'
import { Button } from '@/components/ui/button'
import { TimeAgo } from '@/components/app/TimeAgo'
import { DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { taskTo } from '@/lib/inbox' // TES-879: All tasks is a tab of the Inbox

const RunAutomationDialog = lazy(() => import('./RunAutomationDialog'))
const DecideDialog = lazy(() => import('./TaskViews').then((m) => ({ default: m.DecideDialog })))

/** Menu items; render inside a DropdownMenuContent. Pair with <DocumentAutomationDialog> outside the menu. */
export function DocumentAutomationItems({ type, disabled, onPick }: { type: string; disabled?: boolean; onPick: (a: Automation) => void }) {
  const p = useProject()
  const allowed = p.can('automations:run') && p.can('automations:read')
  const q = useAutomations(p.pid, allowed)
  const list = allowed ? documentAutomations(q.data, type) : []
  if (!list.length) return null
  if (list.length <= 3) return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuLabel className="text-xs text-muted-foreground">Automations</DropdownMenuLabel>
      {list.map((a) => <DropdownMenuItem key={a.id} disabled={disabled} onSelect={() => onPick(a)} data-automation={a.id}><Workflow />Run “{a.title}”…</DropdownMenuItem>)}
    </>
  )
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuSub>
        <DropdownMenuSubTrigger disabled={disabled}><Workflow />Run automation</DropdownMenuSubTrigger>
        <DropdownMenuSubContent className="max-h-72 w-60 overflow-y-auto">
          {list.map((a) => <DropdownMenuItem key={a.id} onSelect={() => onPick(a)} data-automation={a.id}>{a.title}</DropdownMenuItem>)}
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    </>
  )
}

export function useDocumentAutomationDialog() {
  const [picked, setPicked] = useState<Automation | null>(null)
  return { picked, open: setPicked, close: () => setPicked(null) }
}

export function DocumentAutomationDialog({ automation, documentId, documentTitle, onClose, flush }: { automation: Automation | null; documentId: string; documentTitle?: string; onClose: () => void; flush?: () => Promise<unknown> }) {
  if (!automation) return null
  return (
    <Suspense fallback={null}>
      <RunAutomationDialog automation={automation} documentId={documentId} documentTitle={documentTitle} open onOpenChange={(o) => !o && onClose()} flush={flush} />
    </Suspense>
  )
}

/** TES-281 0.10: open approval tasks about this document that the signed-in person may decide, as a card under the
 *  editor header with Approve and Reject (the same dialog as the Tasks page). TES-301: the server filters by document. */
export function DocumentTasks({ documentId, documentTitle }: { documentId: string; documentTitle?: string }) {
  const p = useProject()
  const q = useTasks(p.pid, { status: ['open'], mine: true, documentId, limit: 20 })
  const titles = useAutomations(p.pid, p.can('automations:read'))
  const [deciding, setDeciding] = useState<{ task: AutomationTask; decision: 'approved' | 'rejected' } | null>(null)
  const tasks = (q.data?.tasks ?? []).filter((t) => t.documentId === documentId)
  if (!tasks.length && !deciding) return null
  const title = (t: AutomationTask) => titles.data?.find((a) => a.id === t.automationId)?.title
  return (
    <>
      <div role="region" aria-label="Approval tasks for this document" className="shrink-0 space-y-2 border-b border-amber-500/30 bg-amber-500/10 px-3 py-2 sm:px-4" data-testid="document-tasks">
        {tasks.map((t) => {
          const overdue = !!t.dueAt && new Date(t.dueAt).getTime() < Date.now()
          return (
            <div key={t.id} className="flex flex-wrap items-center gap-x-3 gap-y-2" data-task={t.id}>
              <ShieldCheck className="size-4 shrink-0 text-amber-700 dark:text-amber-300" />
              <div className="min-w-0 flex-1 text-sm">
                <p className="break-words"><span className="font-medium">Approval needed:</span> {t.title}</p>
                <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                  {title(t) && <span className="inline-flex items-center gap-1"><Workflow className="size-3" />{title(t)}</span>}
                  {t.dueAt && <span className={cn('inline-flex items-center gap-1', overdue && 'text-destructive')} title={fullDate(t.dueAt)}><Clock className="size-3" />{overdue ? 'was due' : 'due'} <TimeAgo date={t.dueAt} /></span>}
                  <Link className="underline-offset-2 hover:text-foreground hover:underline" to={taskTo(p.to, t.id)}>Open in All tasks</Link>
                </p>
              </div>
              <div className="flex gap-2 max-sm:w-full max-sm:justify-end">
                <Button size="sm" variant="outline" className="bg-background" onClick={() => setDeciding({ task: t, decision: 'rejected' })} data-testid="task-reject"><X />Reject</Button>
                <Button size="sm" onClick={() => setDeciding({ task: t, decision: 'approved' })} data-testid="task-approve"><Check />Approve</Button>
              </div>
            </div>
          )
        })}
      </div>
      {deciding && (
        <Suspense fallback={null}>
          <DecideDialog task={deciding.task} decision={deciding.decision} onOpenChange={(o) => !o && setDeciding(null)} automationTitle={title(deciding.task)} docTitle={documentTitle} />
        </Suspense>
      )}
    </>
  )
}
