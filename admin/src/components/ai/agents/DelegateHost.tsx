// TES-772: "Delegate to an agent…" from places that only run a function (the ⋯ menu of a row in Tasks): openDelegate()
// opens the Delegate dialog that this host renders (mounted once in the project layout). The row action is offered for
// open tasks that have a document, while an agent can take work here (the agents module on, a custom agent on).
import { useEffect, useSyncExternalStore } from 'react'
import { Bot } from 'lucide-react'
import { TASK_ROW_ACTIONS } from '@/components/tasks/TaskRowActions'
import { DelegateDialog, useDelegateAgents, type HandedDocument } from './CustomAgents'

type Pending = { documents: HandedDocument[]; initialTask?: string } | null
let pending: Pending = null
let canDelegate = false
const subs = new Set<() => void>()
const emit = () => { for (const f of subs) f() }

/** Open the Delegate dialog with these documents (and a task text to start from). */
export function openDelegate(documents: HandedDocument[], initialTask?: string) { pending = { documents, initialTask }; emit() }

TASK_ROW_ACTIONS.push((task) => (canDelegate && task.status === 'open' && task.document?.id ? {
  id: 'delegate', label: 'Delegate to an agent…', icon: <Bot />,
  run: () => openDelegate([{ id: task.document!.id, title: task.document!.title ?? '' }], `Help with this task: ${task.title}${task.summary ? `\n${task.summary}` : ''}\n`),
} : null))

export function DelegateHost() {
  const open = useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f) } }, () => pending)
  const { agents } = useDelegateAgents()
  useEffect(() => { canDelegate = agents.length > 0; return () => { canDelegate = false } }, [agents.length])
  if (!open) return null
  return <DelegateDialog documents={open.documents} initialTask={open.initialTask} onClose={() => { pending = null; emit() }} />
}
