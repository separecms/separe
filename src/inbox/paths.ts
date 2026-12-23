// TES-879: the Studio addresses of the task queue, now the Inbox's All tasks tab (screens/inbox). One place for every
// link the server writes (Inbox rows, emails, chat cards, digests). Paths are inside a project and dataset; the Studio
// still redirects the old /tasks addresses.
import type { Task } from '../agent/task-types.ts'

/** A view of All tasks: all, review (AI proposals), drafts, requests, automations, schedules, publishing (reviews before publishing). */
export const tasksView = (view: string = 'all') => `inbox?tab=tasks${view === 'all' ? '' : `&view=${view}`}`
/** An automation step's own address (its approval screen). */
export const taskAddress = (id: string) => `inbox/tasks/${encodeURIComponent(id)}`

const KIND_VIEW: Record<string, string> = { draft_review: 'drafts', tool_call: 'requests', ai_call: 'review', ai_proposal: 'review', ai_instruction: 'review', automation_step: 'automations', schedule_failed: 'schedules', publish_waiting: 'schedules', publish_review: 'publishing' }
/** Where a task is decided: its view of All tasks (an automation step has its own address). */
export const taskPath = (t: Pick<Task, 'id' | 'kind'>) => (t.kind === 'automation_step' ? taskAddress(t.id) : tasksView(KIND_VIEW[t.kind] ?? 'all'))
