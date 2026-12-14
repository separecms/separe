// TES-771: the ⋯ menu of a row in Tasks › All: open the task, snooze it in your Inbox, copy its link, and the actions
// other areas add with one line (TASK_ROW_ACTIONS.push(...)), such as handing a task to an AI agent. An action returns
// null for a task it does not apply to.
import type { ReactNode } from 'react'
import { useNavigate } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { AlarmClock, ExternalLink, Link2, MoreHorizontal } from 'lucide-react'
import type { ProjectCtxValue } from '@/lib/project'
import { useProject } from '@/lib/project'
import { inboxApi, refreshInbox, snoozeChoices } from '@/lib/inbox'
import type { Task } from '@/lib/tasks'
import { toastError } from '@/lib/toast'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'

export interface TaskRowAction { id: string; label: string; icon?: ReactNode; run: (task: Task, p: ProjectCtxValue) => void | Promise<void> }
/** More row actions: `(task) => action | null`. Areas register theirs at import time. */
export const TASK_ROW_ACTIONS: ((task: Task) => TaskRowAction | null)[] = []

export function TaskRowActions({ task, href }: { task: Task; href: string }) {
  const p = useProject()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const extra = TASK_ROW_ACTIONS.map((f) => f(task)).filter((x): x is TaskRowAction => !!x)
  const snooze = async (at: string) => {
    try { await inboxApi(p.pid).state([task.id], { snoozeUntil: at }); refreshInbox(qc, p.pid); toast.success('Snoozed in your Inbox') } catch (e) { toastError(e) }
  }
  const copy = async () => { try { await navigator.clipboard.writeText(new URL(href, location.origin).toString()); toast.success('Link copied') } catch (e) { toastError(e) } }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${task.title}`} data-testid="task-row-actions"><MoreHorizontal /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuItem onSelect={() => navigate(href)}><ExternalLink />Open</DropdownMenuItem>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger data-testid="task-row-snooze"><AlarmClock />Snooze in my Inbox</DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            {snoozeChoices().map((c) => <DropdownMenuItem key={c.id} onSelect={() => void snooze(c.at.toISOString())}>{c.label}</DropdownMenuItem>)}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuItem onSelect={() => void copy()}><Link2 />Copy link</DropdownMenuItem>
        {extra.length > 0 && <DropdownMenuSeparator />}
        {extra.map((a) => <DropdownMenuItem key={a.id} onSelect={() => void a.run(task, p)}>{a.icon}{a.label}</DropdownMenuItem>)}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
