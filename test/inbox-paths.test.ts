// TES-879: Tasks is the Inbox's All tasks tab. The server's task paths (src/inbox/paths.ts: emails, chat, notices) and
// the Studio's (admin/src/lib/inbox-paths.ts) are the same addresses, and an address of the old Tasks screen (a
// bookmark, an older email) opens the matching view of All tasks.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { taskAddress, taskPath, tasksView } from '../src/inbox/paths.ts'
import { taskTo, tasksRedirect, tasksTo, type TasksView } from '../admin/src/lib/inbox-paths.ts'

const to = (...segs: string[]) => segs.join('/')

test('the server and the Studio build the same All tasks addresses', () => {
  for (const v of ['all', 'review', 'drafts', 'requests', 'automations', 'schedules'] as TasksView[]) assert.equal(tasksTo(to, v), tasksView(v), v)
  assert.equal(tasksView(), 'inbox?tab=tasks')
  assert.equal(taskTo(to, 'step:t1'), 'inbox/tasks/step:t1')
  assert.equal(taskAddress('step:t 1'), 'inbox/tasks/step%3At%201')
  assert.equal(taskPath({ kind: 'automation_step', id: 'step:t1' }), taskAddress('step:t1'), 'an automation task has its own address')
  assert.equal(taskPath({ kind: 'draft_review', id: 'review:production:p1' }), 'inbox?tab=tasks&view=drafts')
  assert.equal(taskPath({ kind: 'tool_call', id: 'call:x' }), 'inbox?tab=tasks&view=requests')
  for (const kind of ['ai_call', 'ai_proposal', 'ai_instruction'] as const) assert.equal(taskPath({ kind, id: 'x' }), 'inbox?tab=tasks&view=review', kind)
  assert.equal(taskPath({ kind: 'schedule_failed', id: 'x' }), 'inbox?tab=tasks&view=schedules')
  assert.equal(taskPath({ kind: 'publish_waiting' as never, id: 'x' }), 'inbox?tab=tasks&view=schedules')
  assert.equal(taskPath({ kind: 'something_new' as never, id: 'x' }), 'inbox?tab=tasks', 'an unknown kind opens All')
})

test('an address of the Tasks screen redirects to the matching view of All tasks', () => {
  assert.equal(tasksRedirect(''), 'inbox?tab=tasks')
  assert.equal(tasksRedirect('?tab=all'), 'inbox?tab=tasks')
  assert.equal(tasksRedirect('?tab=drafts'), 'inbox?tab=tasks&view=drafts')
  assert.equal(tasksRedirect('?tab=agents'), 'inbox?tab=tasks&view=review', 'the tab\'s oldest name')
  assert.equal(tasksRedirect('?tab=review&q=hero'), 'inbox?tab=tasks&view=review&q=hero', 'the search and filters are kept')
  assert.equal(tasksRedirect('?kind=tool_call&olderThanDays=7'), 'inbox?tab=tasks&kind=tool_call&olderThanDays=7')
  assert.equal(tasksRedirect('?tab=automations&view=closed'), 'inbox?tab=tasks&view=automations&show=closed', 'the Automations view\'s own Show')
  assert.equal(tasksRedirect('?view=all'), 'inbox?tab=tasks&view=automations&show=all')
  assert.equal(tasksRedirect('', 'step:t1'), 'inbox/tasks/step%3At1')
  assert.equal(tasksRedirect('?view=closed', 'step:t1'), 'inbox/tasks/step%3At1?show=closed')
})
