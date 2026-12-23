// TES-779: All tasks (TES-879: the Inbox's tasks tab) › All, every open task in one list with the list header: search, Filter (kind, who asked, document
// type, how long it has waited), Display (sort, density, Refresh), the count and Copy link to this view. The URL uses
// the route's own names (GET …/tasks?q=&kind=&type=&requestedBy=&olderThanDays=&sort=&order=), the same as list_tasks.
// A row opens the view of its kind, where the task is decided with its preview. TES-796: select tasks (X, or the
// checkboxes) and Approve or Reject them together (components/tasks/BulkDecide). TES-797: Display groups the rows and
// picks the columns (`group`, `props` in the URL).
import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ListChecks } from 'lucide-react'
import { useProject } from '@/lib/project'
import { shownApproval, tasksApi, taskKeys, type Task, type TaskKind } from '@/lib/tasks'
import { taskTo, tasksTo, type TasksView } from '@/lib/inbox'
import { EmptyState, NoMatches } from '@/components/app/common'
import { DataTable, useTableState, type Column } from '@/components/app/data-table'
import { ListHeader, useListDensity, useListDisplay, useListUrlState, type ListSort, type ListViewSpec } from '@/components/app/list-header'
import type { ListDisplaySpec } from '@/lib/list-view'
import { TimeAgo } from '@/components/app/TimeAgo'
import { BulkDecideButtons, targetsOf } from './BulkDecide' // TES-796
import { ApprovalProgress } from '@/components/agent/ApprovalQueue' // TES-771
import { TaskRowActions } from './TaskRowActions' // TES-771

export const TASK_KIND_LABEL: Record<TaskKind, string> = {
  draft_review: 'Agent draft', tool_call: 'Request', ai_call: 'AI agent call', ai_proposal: 'AI agent proposal', automation_step: 'Automation approval', schedule_failed: 'Failed schedule', publish_waiting: 'Planned publishing',
  ai_instruction: 'Proposed instruction', publish_review: 'Review before publishing', // TES-584
}
/** The kind of one task: a review also says what it is asked for (unpublishing and deleting are reviewed too). */
export function taskKindLabel(t: Pick<Task, 'kind' | 'details'>): string {
  const action = t.kind === 'publish_review' ? t.details?.action : undefined
  return action === 'unpublish' ? 'Review before unpublishing' : action === 'delete' ? 'Review before deleting' : TASK_KIND_LABEL[t.kind]
}
/** The view of All tasks that decides a task of this kind (as the server's src/inbox/paths.ts). */
export const TASK_KIND_TAB: Record<TaskKind, TasksView> = {
  draft_review: 'drafts', tool_call: 'requests', ai_call: 'review', ai_proposal: 'review', automation_step: 'automations', schedule_failed: 'schedules', publish_waiting: 'schedules', ai_instruction: 'review', publish_review: 'publishing', // TES-771, TES-849: AI proposals
}
const AGES = [{ value: '1', label: 'A day or longer' }, { value: '7', label: 'A week or longer' }, { value: '30', label: 'A month or longer' }]
const SORTS: ListSort[] = [{ id: 'time', label: 'Created', kind: 'time' }, { id: 'title', label: 'Title', kind: 'text', firstOrder: 'asc' }, { id: 'kind', label: 'Kind', kind: 'text', firstOrder: 'asc' }]
// TES-797: Display's Group by and the columns (the task's title always shows).
const DISPLAY = {
  groups: [{ id: 'kind', label: 'Kind' }, { id: 'requestedBy', label: 'Requested by' }, { id: 'type', label: 'Document type' }],
  properties: [{ id: 'kind', label: 'Kind' }, { id: 'document', label: 'Document' }, { id: 'requestedBy', label: 'Requested by' }, { id: 'time', label: 'Waiting since' }],
} satisfies ListDisplaySpec
const groupKey: Record<string, (t: Task) => string> = { kind: (t) => t.kind, requestedBy: (t) => t.requestedBy?.label ?? '', type: (t) => t.document?.type ?? '' }

/** `kinds`: the kinds this project has (the modules that are off have none); `open`: every open task, for the Filter's suggestions. */
export function AllTasks({ kinds, open }: { kinds: TaskKind[]; open: Task[] | undefined }) {
  const p = useProject()
  const spec = useMemo(() => ({ dims: [
    { id: 'kind', label: 'Kind', hint: 'Reviews before publishing, agent drafts, requests, AI agents\' calls and proposals, proposed instructions, automations, planned publishing that waits, failed schedules', values: kinds.map((k) => ({ value: k, label: TASK_KIND_LABEL[k] })) },
    { id: 'requestedBy', label: 'Requested by', hint: 'The agent, token or person that asked' },
    { id: 'type', label: 'Document type', hint: 'The type of the document the task is about', mono: true },
    { id: 'olderThanDays', label: 'Waiting', hint: 'How long the task has waited', single: true, values: AGES },
  ] }) satisfies ListViewSpec, [kinds])
  const v = useListUrlState(spec)
  const t = useTableState({ defaultSort: 'time', defaultPageSize: 500, resetOn: [v.query] })
  const density = useListDensity('tasks', 'comfortable')
  const display = useListDisplay(DISPLAY)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const vals = (id: string) => v.dims[id]?.in
  const query = {
    status: 'open' as const, limit: 500, q: v.q || undefined, kind: vals('kind') as TaskKind[] | undefined, type: vals('type'), requestedBy: vals('requestedBy'),
    olderThanDays: vals('olderThanDays')?.[0] ? Number(vals('olderThanDays')![0]) : undefined, sort: t.sort as 'time' | 'title' | 'kind' | undefined, order: t.order,
  }
  const list = useQuery({ queryKey: [...taskKeys.all(p.pid), 'all', JSON.stringify(query)], queryFn: () => tasksApi(p.pid).list(query), refetchInterval: 30_000, placeholderData: (prev) => prev })
  const rows = list.data?.tasks
  const decidable = rows?.filter((task) => task.canDecide) ?? []
  const chosen = decidable.filter((task) => selected.has(task.id))

  // The Filter's suggestions: who asked and the document types among the open tasks, with their counts.
  const facets = (dim: string) => {
    if (!open || (dim !== 'requestedBy' && dim !== 'type')) return undefined
    const m = new Map<string, { label: string; count: number }>()
    for (const task of open) {
      const key = dim === 'type' ? task.document?.type : task.requestedBy?.id
      if (!key) continue
      const e = m.get(key) ?? { label: dim === 'type' ? key : task.requestedBy!.label, count: 0 }
      e.count++; m.set(key, e)
    }
    return [...m].sort((a, b) => b[1].count - a[1].count).map(([value, e]) => ({ value, label: e.label, count: e.count }))
  }
  const whoLabel = (id: string) => open?.find((x) => x.requestedBy?.id === id)?.requestedBy?.label ?? id
  const filtered = !!(v.q || v.count)
  // An automation step has its own address (highlighted in its view); the others open the view of their kind.
  const tabHref = (task: Task) => (task.kind === 'automation_step' ? taskTo(p.to, task.id) : tasksTo(p.to, TASK_KIND_TAB[task.kind]))

  const columns: Column<Task>[] = [
    { id: 'title', header: 'Task', primary: true, className: 'max-w-0', sortable: true, firstOrder: 'asc', cell: (task) => (
      <span className="flex min-w-0 items-start gap-2">
        <span className="block min-w-0 flex-1"><span className="block truncate font-medium">{task.title}</span>{task.summary && <span className="block truncate text-xs text-muted-foreground">{task.summary}</span>}</span>
        {shownApproval(task) && <ApprovalProgress {...shownApproval(task)!} />}
      </span>
    ) },
    // The Task column takes what the others leave (about 320 px at 1280): their widths are fixed and small, the document
    // and who asked truncate, and on a narrow table they hide first (Requested by, then Document).
    { id: 'kind', header: 'Kind', width: '9rem', sortable: true, firstOrder: 'asc', className: 'text-muted-foreground', cell: (task) => taskKindLabel(task) },
    { id: 'document', header: 'Document', width: '11rem', showFrom: '3xl', className: 'text-muted-foreground', cell: (task) => (task.document ? <span className="block max-w-[11rem] truncate" title={`${task.document.type} · ${task.document.id}`}>{task.document.title || task.document.id}</span> : '—') },
    { id: 'requestedBy', header: 'Requested by', width: '9rem', showFrom: '4xl', className: 'text-muted-foreground', cell: (task) => <span className="block max-w-[9rem] truncate">{task.requestedBy?.label ?? '—'}</span> },
    { id: 'time', header: 'Waiting since', width: '7.5rem', align: 'right', sortable: true, className: 'text-muted-foreground tabular-nums', cell: (task) => <TimeAgo date={task.createdAt} /> },
  ]
  // TES-771: the row's ⋯ menu (open, snooze, copy link, and actions other areas register) is always the last column.
  const actions: Column<Task> = { id: 'actions', header: <span className="sr-only">Actions</span>, width: '3rem', align: 'right', cell: (task) => <TaskRowActions task={task} href={tabHref(task)} /> }

  return (
    <div className="space-y-3" data-testid="tasks-all">
      <ListHeader id="tasks" view={v} dims={spec.dims} facets={facets} search={{ placeholder: 'Search title, document, who asked…', label: 'Search tasks' }}
        valueLabel={(dim, value) => (dim === 'requestedBy' ? whoLabel(value) : dim === 'kind' ? TASK_KIND_LABEL[value as TaskKind] ?? value : AGES.find((a) => a.value === value)?.label ?? value)}
        sort={{ state: t, options: SORTS, defaultSort: 'time' }} density={density} display={display}
        refresh={{ onRefresh: () => { void list.refetch() }, fetching: list.isFetching }}
        count={rows ? `${rows.length.toLocaleString()} ${rows.length === 1 ? 'task' : 'tasks'}` : undefined}
        selection={{ count: chosen.length, total: decidable.length, onSelectAll: () => setSelected(new Set(decidable.map((task) => task.id))), onClear: () => setSelected(new Set()), testId: 'tasks-selection',
          actions: <BulkDecideButtons tasks={targetsOf(chosen)} onDone={() => setSelected(new Set())} /> }} />
      <DataTable label="Open tasks" testId="tasks-all-list" rows={rows} rowKey={(task) => task.id} columns={[...display.columns(columns), actions]} state={t} hidePager pageKeys dense={density.value === 'compact'}
        selection={{ selected, onChange: setSelected, disabled: (task) => !task.canDecide, label: (task) => `Select ${task.title}`, allLabel: 'Select all tasks you may decide' }}
        group={display.group ? { id: display.group, key: groupKey[display.group], label: (k) => (display.group === 'kind' ? TASK_KIND_LABEL[k as TaskKind] ?? k : k || (display.group === 'type' ? 'No document' : 'Unknown')) } : undefined}
        loading={list.isLoading} fetching={list.isFetching} error={list.error} onRetry={() => list.refetch()} rowHref={tabHref} rowLabel={(task) => `Open ${task.title}`} itemLabel="tasks"
        empty={filtered
          ? <NoMatches query={v.q} filtered={v.count > (v.q ? 1 : 0)} onClear={() => v.clearAll()} />
          : <EmptyState icon={ListChecks} title="Nothing waits for a person" variant="card">Drafts written by AI agents, held tool calls, automation approvals and planned publishing that did not happen appear here.</EmptyState>} />
    </div>
  )
}

