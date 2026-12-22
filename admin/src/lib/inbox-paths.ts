// TES-879: the Studio addresses of All tasks, the Inbox's tasks tab, and where an address of the old Tasks screen goes.
// No imports, so the unit tests load it (test/inbox-paths.test.ts); the server builds the same paths (src/inbox/paths.ts).

/** TES-879: the views of All tasks (the Inbox's tasks tab), one per kind of task besides All. */
export type TasksView = 'all' | 'review' | 'drafts' | 'requests' | 'automations' | 'schedules' | 'publishing'
/** The Studio address of All tasks (a view of it); `to` is the project's p.to. As the server's src/inbox/paths.ts. */
export const tasksTo = (to: (...segs: string[]) => string, view: TasksView = 'all') => `${to('inbox')}?tab=tasks${view === 'all' ? '' : `&view=${view}`}`
/**
 * TES-879: where an address of the Tasks screen goes in the Inbox's All tasks (`search` is its query string, `taskId`
 * its automation task). ?tab=<view> becomes &view=<view> (agents: AI proposals), the Automations view's ?view=mine|all|
 * closed becomes &show=; every other parameter (the search, the filters) is kept. Answers the path under /p/:pid/:ds/.
 */
export function tasksRedirect(search: string, taskId?: string): string {
  const old = new URLSearchParams(search)
  const next = new URLSearchParams()
  const tab = old.get('tab') === 'agents' ? 'review' : old.get('tab')
  const sub = old.get('view')
  const show = sub === 'all' || sub === 'closed' ? sub : null
  const view = tab && tab !== 'all' ? tab : show && !taskId ? 'automations' : null
  if (!taskId) next.set('tab', 'tasks')
  if (view) next.set('view', view)
  if (show) next.set('show', show)
  for (const [k, v] of old) if (k !== 'tab' && k !== 'view') next.append(k, v)
  const q = next.toString()
  return `${taskId ? `inbox/tasks/${encodeURIComponent(taskId)}` : 'inbox'}${q ? `?${q}` : ''}`
}
/** The Studio address of one automation task (it opens highlighted in All tasks › Automations). */
export const taskTo = (to: (...segs: string[]) => string, id: string) => to('inbox', 'tasks', id)
