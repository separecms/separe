// TES-791, TES-824: the rows of the dashboards' task lists (the organization's home and a project's Tasks for you):
// one row per document, saying what each of its tasks needs.
import type { Task } from './tasks.ts'

/** TES-791: what a task needs from the person, for a row that stands for several tasks about one document. */
const TASK_NEED: Record<Task['kind'], string> = {
  draft_review: 'Agent draft to approve', tool_call: 'Agent call to approve', automation_step: 'Approval step',
  schedule_failed: 'Failed schedule', ai_call: 'AI agent call to approve', ai_proposal: 'AI proposal to review', ai_instruction: 'Proposed instruction to review',
  knowledge_issue: 'Knowledge conflict or gap to resolve', // TES-763 (M3)
}
export interface OverviewTaskRow { id: string; kind: Task['kind']; kinds: Task['kind'][]; count: number; title: string; summary: string; createdAt: string; document?: Task['document'] }

/**
 * TES-791: one row per document. Tasks about the same document (an agent's draft and an automation's approval step of
 * it) become one row, named after the document, that says what each needs; the newest task gives its id and time.
 * Tasks without a document stay one row each. `tasks` is newest first (listTasks' order).
 */
export function taskRowsOf(tasks: Task[]): OverviewTaskRow[] {
  const groups = new Map<string, Task[]>()
  for (const t of tasks) {
    const key = t.document ? `doc:${t.document.dataset}:${t.document.id.replace(/^drafts\./, '')}` : `task:${t.id}`
    const g = groups.get(key)
    if (g) g.push(t); else groups.set(key, [t])
  }
  return [...groups.values()].map((g) => {
    const [first] = g
    const base = { id: first.id, kind: first.kind, kinds: [...new Set(g.map((t) => t.kind))], count: g.length, createdAt: first.createdAt, ...(first.document ? { document: first.document } : {}) }
    if (g.length === 1) return { ...base, title: first.title, summary: first.summary }
    const named = g.find((t) => t.document?.title && t.document.title !== t.document.id)?.document?.title
    return { ...base, title: named ?? first.title, summary: [...new Set(g.map((t) => TASK_NEED[t.kind]))].join(' · ') }
  })
}
