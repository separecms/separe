// TES-771: the one Inbox, its notifications, the approval rules and the reminders.
//   - approval rules: admins only (the denial), the dry run with the tasks it covers, 400 invalid_approval_rules; two
//     approvers for publishing: the first approval is recorded and the task stays open, the second publishes; the same
//     person twice (409 already_approved), a person no rule names (403 approval_rule_forbids), a token (human_required)
//   - the Inbox: needs (tasks the person may decide), updates (notifications), mine (My work); snooze, done, read; a
//     project token is refused (403 inbox_people_only); counts match the tabs
//   - notifications: a review request reaches who may read the document only; the mapped activity entries notify
//     their people (automation.run.failed, ai.agent.escalated, ai.goal.issues_found, ai.agent.acted)
//   - the job: new Needs you items notify the deciders (not the backlog), reminders once, saved view subscriptions
//   - delivery: immediate | daily | off per kind, on Account › Notifications and over MCP
//   - TES-843: the live Inbox stream: a person hears of their own Inbox only; tokens and anonymous callers are refused
//   - TES-879: one count: Needs you is its list (tasks, waiting threads, direct asks until read), no double count (a
//     task's notices are not in Updates, a comment mention counts once), snoozed and done left out, per project, no 100
//     cap; update_inbox (the one write) and get_project_context's inbox for a person, refused for project tokens
import './all-modules.ts'
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { decideTask } from './task-helpers.ts'
import { runInbox, scanNew, remind } from '../src/inbox/jobs.ts'
import { listTasks } from '../src/agent/tasks.ts'
import { systemAccess } from '../src/dataops/core.ts'
import { stmt } from '../src/store/sqlite/db.ts'
import { readSse } from './sse-helpers.ts'
import { inboxLive } from '../src/inbox/live.ts'
import { notify, rowsOf } from '../src/inbox/notify.ts'
import { inboxCounts } from '../src/inbox/service.ts'

const h = await securityHarness()
const { app, call, pid } = h
after(() => h.cleanup())
const T = `/v1/projects/${pid}/tasks`
const I = `/v1/projects/${pid}/inbox`
const RULES = `/v1/projects/${pid}/approval-rules`
type Who = { cookie: string; csrf: string; user: { id: string } }
const as = (w: Who) => ({ cookie: w.cookie, csrf: w.csrf })
let agentToken = ''
let admin: Who, editor: Who, viewer: Who, contributor: Who
const rpc = async (token: string, name: string, args: Record<string, unknown>) => (await call('POST', '/mcp?toolsets=core,collaboration', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })).json.result
const draft = async (id: string, title: string) => {
  const r = await rpc(agentToken, 'create_document', { type: 'post', id, attributes: { title } })
  assert.ok(!r.isError, JSON.stringify(r))
}
const flush = () => new Promise((r) => setTimeout(r, 5))

before(async () => {
  const schema = { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }, { name: 'secret', type: 'document', visibility: 'private', fields: [{ name: 'title', type: 'string' }] }] }
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema } })).status, 200)
  agentToken = (await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'Claude Code', permissions: ['content:read', 'content:write'] } })).json.secret
  admin = await h.member('admin@inbox.test', 'admin') as Who
  editor = await h.member('editor@inbox.test', 'editor') as Who
  viewer = await h.member('viewer@inbox.test', 'viewer') as Who
  contributor = await h.member('contributor@inbox.test', 'contributor') as Who
})

test('approval rules: admins only, a dry run lists the tasks they cover, bad rules are 400', async () => {
  await draft('r1', 'Rules post')
  const rule = { rules: [{ id: 'two-for-publish', title: 'Two people publish', actions: ['publish'], count: 2 }] }
  const denied = await call('PUT', RULES, { body: rule, ...as(editor) })
  assert.equal(denied.status, 403, denied.text)
  const dry = await call('PUT', `${RULES}?dryRun=true`, { body: rule })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.dryRun, true)
  assert.ok(JSON.stringify(dry.json.affected).includes('review:production:r1'), dry.text)
  assert.deepEqual((await call('GET', RULES)).json.approvals.rules, [])
  const bad = await call('PUT', RULES, { body: { rules: [{ id: 'Bad Id', count: 9 }] } })
  assert.equal(bad.status, 400)
  assert.equal(bad.json.error.code, 'invalid_approval_rules')
  assert.ok(bad.json.error.hint)
  assert.equal((await call('PUT', RULES, { body: rule })).status, 200)
  const read = await call('GET', RULES, as(viewer))
  assert.equal(read.status, 200)
  assert.equal(read.json.approvals.rules[0].count, 2)
})

test('two approvers: the first approval is recorded, the same person twice is 409, a token is refused, the second publishes', async () => {
  const id = 'review:production:r1'
  const task = (await call('GET', `${T}/${encodeURIComponent(id)}`)).json.task
  assert.equal(task.publish.approval.need, 2)
  assert.equal(task.publish.approval.mayApprove, true)
  assert.equal(task.approval, undefined, 'the rule is about publishing: approving (the change stays in the draft) needs one person')
  const first = await decideTask(call, T, id, { body: { decision: 'publish' } })
  assert.equal(first.status, 200, JSON.stringify(first.json))
  assert.equal(first.json.task.status, 'open')
  assert.equal(first.json.task.publish.approval.by.length, 1)
  const again = await decideTask(call, T, id, { body: { decision: 'publish' } })
  assert.equal(again.status, 409)
  assert.equal(again.json.error.code, 'already_approved')
  const bot = await decideTask(call, T, id, { token: agentToken, body: { decision: 'publish' } })
  assert.ok(bot.status === 403, JSON.stringify(bot.json))
  // The dry run says what the second approval does.
  const check = await call('POST', `${T}/decide`, { body: { ids: [id], decision: 'publish', dryRun: true }, ...as(admin) })
  assert.equal(check.status, 200, check.text)
  const second = await decideTask(call, T, id, { body: { decision: 'publish' }, ...as(admin) })
  assert.equal(second.status, 200, JSON.stringify(second.json))
  assert.equal(second.json.task.status, 'approved')
  assert.ok(app.store.load(app.dataset(app.project(pid), 'production')).get('r1'), 'published')
  assert.equal(stmt(app.admin.db, 'SELECT COUNT(*) AS n FROM task_approvals WHERE project_id = ?').get(pid)!.n, 0, 'approvals cleared')
})

test('named approvers: someone the rule does not name may not publish', async () => {
  assert.equal((await call('PUT', RULES, { body: { rules: [{ id: 'owner-only', actions: ['publish'], approvers: { users: ['owner@sec.test'] } }] } })).status, 200)
  await draft('r2', 'Owner only')
  const id = 'review:production:r2'
  const r = await decideTask(call, T, id, { body: { decision: 'publish' }, ...as(admin) })
  assert.equal(r.status, 403)
  assert.equal(r.json.error.code, 'approval_rule_forbids')
  assert.ok(r.json.error.hint)
  // The rule is about publishing: the admin may still accept or reject the change, so it waits for them too.
  const seen = (await call('GET', I, as(admin))).json.items.find((x: any) => x.id === id)
  assert.equal(seen.task.canDecide, true)
  assert.equal(seen.task.publish.approval.reason, 'not_an_approver')
  assert.ok((await call('GET', I)).json.items.some((x: any) => x.id === id))
  assert.equal((await decideTask(call, T, id, { body: { decision: 'publish' } })).json.task.status, 'approved')
  assert.equal((await call('PUT', RULES, { body: { rules: [] } })).status, 200)
})

test('the Inbox belongs to a person: a project token and anonymous callers are refused', async () => {
  const tok = await call('GET', I, { token: agentToken })
  assert.equal(tok.status, 403)
  assert.equal(tok.json.error.code, 'inbox_people_only')
  assert.equal((await call('GET', I, { anonymous: true })).status, 401)
  const mcp = await rpc(agentToken, 'list_inbox', {})
  assert.ok(mcp.isError && mcp.content[0].text.includes('inbox_people_only'), JSON.stringify(mcp))
  assert.equal((await call('POST', `${I}/state`, { token: agentToken, body: { ids: ['x'], done: true } })).status, 403)
})

test('needs, snooze, done, counts', async () => {
  await draft('n1', 'Needs me')
  const id = 'review:production:n1'
  const needs = await call('GET', I)
  assert.equal(needs.status, 200, needs.text)
  assert.ok(needs.json.items.some((x: any) => x.id === id && x.source === 'task'))
  // A contributor may accept the change (it stays in the draft), not publish it; a viewer decides nothing.
  const theirs = (await call('GET', I, as(contributor))).json.items.find((x: any) => x.id === id)
  assert.deepEqual([theirs.task.canDecide, theirs.task.publish.canDecide], [true, false])
  assert.ok(!(await call('GET', I, as(viewer))).json.items.some((x: any) => x.id === id))
  const counts = (await call('GET', `${I}/counts`)).json
  assert.equal(counts.tasks, needs.json.items.filter((x: any) => x.source === 'task').length)
  assert.equal(counts.tasks, listTasks(app, app.identity.userAccess(pid, app.admin.userByEmail('owner@sec.test')!)!, { status: 'open', limit: 500 }).tasks.filter((t) => t.canDecide).length)
  const bad = await call('POST', `${I}/state`, { body: { ids: [id], snoozeUntil: '2000-01-01T00:00:00Z' } })
  assert.equal(bad.status, 400)
  assert.equal(bad.json.error.code, 'invalid_snooze')
  const until = new Date(Date.now() + 3600e3).toISOString()
  assert.equal((await call('POST', `${I}/state`, { body: { ids: [id], snoozeUntil: until } })).status, 200)
  assert.ok(!(await call('GET', I)).json.items.some((x: any) => x.id === id))
  assert.ok((await call('GET', `${I}?snoozed=true`)).json.items.some((x: any) => x.id === id && x.snoozedUntil))
  assert.equal((await call('GET', `${I}/counts`)).json.tasks, counts.tasks - 1)
  assert.equal((await call('POST', `${I}/state`, { body: { ids: [id], snoozeUntil: null } })).status, 200)
  assert.ok((await call('GET', I)).json.items.some((x: any) => x.id === id))
  const mine = await call('GET', `${I}?tab=mine`)
  assert.equal(mine.status, 200)
  assert.ok(Array.isArray(mine.json.mine.drafts) && typeof mine.json.mine.waiting === 'number')
  // TES-956: a draft without a title reads "Untitled" in My work, never its raw id.
  assert.equal((await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ create: { _id: 'drafts.no-title', _type: 'post' } }] } })).status, 200)
  const untitled = (await call('GET', `${I}?tab=mine`)).json.mine.drafts.find((d: any) => d.id === 'no-title')
  assert.equal(untitled?.title, 'Untitled')
  // An agent acting for the person: list_inbox pages; snooze over call_api, on the same route.
  const pat = (await call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'inbox' } })).json.secret as string
  const listed = await rpc(pat, 'list_inbox', { pageSize: 1 })
  assert.ok(!listed.isError, JSON.stringify(listed))
  const page = listed.structuredContent ?? JSON.parse(listed.content[0].text)
  assert.equal(page.items.length, 1)
  assert.equal(page.pageSize, 1)
  assert.ok(page.total >= 1 && page.pages === page.total)
  const snoozed = await rpc(pat, 'call_api', { method: 'POST', path: `${I}/state`, body: { ids: [id], snoozeUntil: until } })
  assert.ok(!snoozed.isError, JSON.stringify(snoozed))
  assert.ok((await call('GET', `${I}?snoozed=true`)).json.items.some((x: any) => x.id === id))
})

test('review requests reach who may read the document; updates read, done and unread', async () => {
  const doc = await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: 'rq1', _type: 'post', title: 'Please look' } }] } })
  assert.equal(doc.status, 200, doc.text)
  const r = await call('POST', `${I}/review-requests`, { body: { documentId: 'rq1', users: ['editor@inbox.test', 'nobody@x.test'], note: 'The intro' } })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.asked.map((x: any) => x.name), ['editor@inbox.test'])
  assert.equal(r.json.skipped[0].reason, 'not_a_member')
  const denied = await call('POST', `${I}/review-requests`, { body: { documentId: 'rq1', users: ['editor@inbox.test'] }, token: agentToken })
  assert.equal(denied.status, 200, 'a token with content:read may ask') // asking is a write of nobody's content
  const gone = await call('POST', `${I}/review-requests`, { body: { documentId: 'nope', users: ['viewer@inbox.test'] }, ...as(editor) })
  assert.equal(gone.status, 404)
  const up = await call('GET', `${I}?tab=updates`, as(editor))
  const item = up.json.items.find((x: any) => x.kind === 'review.requested')
  assert.ok(item, up.text)
  assert.equal(item.readAt, null)
  assert.match(item.title, /asks you to review/)
  assert.equal(item.path, 'content/post/rq1')
  // TES-879: a review request asks the person: it waits in Needs you too (counted) until they read it.
  const needsOf = async () => (await call('GET', I, as(editor))).json
  const counts0 = (await call('GET', `${I}/counts`, as(editor))).json
  assert.ok((await needsOf()).items.some((x: any) => x.id === item.id && x.source === 'notification' && x.tab === 'needs'))
  assert.ok(counts0.asks >= 1)
  assert.equal(counts0.needs, (await needsOf()).total, 'the count is the list')
  assert.equal(counts0.needs, counts0.tasks + counts0.threads + counts0.asks)
  assert.equal((await call('POST', `${I}/state`, { body: { ids: [item.id], read: true }, ...as(editor) })).status, 200)
  assert.ok((await call('GET', `${I}?tab=updates`, as(editor))).json.items.find((x: any) => x.id === item.id).readAt)
  assert.ok(!(await needsOf()).items.some((x: any) => x.id === item.id), 'read: it leaves Needs you, and stays in Updates')
  assert.equal((await call('GET', `${I}/counts`, as(editor))).json.needs, counts0.needs - 1)
  assert.equal((await call('POST', `${I}/state`, { body: { ids: [item.id], read: false }, ...as(editor) })).status, 200)
  assert.equal((await call('GET', `${I}?tab=updates`, as(editor))).json.items.find((x: any) => x.id === item.id).readAt, null)
  assert.ok((await needsOf()).items.some((x: any) => x.id === item.id), 'unread again: back in Needs you')
  assert.equal((await call('POST', `${I}/state`, { body: { ids: [item.id], done: true }, ...as(editor) })).status, 200)
  assert.ok(!(await call('GET', `${I}?tab=updates`, as(editor))).json.items.some((x: any) => x.id === item.id))
  assert.ok((await call('GET', `${I}?tab=updates&done=true`, as(editor))).json.items.some((x: any) => x.id === item.id))
  assert.ok(!(await needsOf()).items.some((x: any) => x.id === item.id), 'done: out of both')
  assert.equal((await call('GET', `${I}/counts`, as(editor))).json.needs, counts0.needs - 1)
  // TES-879: the notification routes of the comments are gone; the Inbox is the one list.
  assert.equal((await call('GET', `/v1/projects/${pid}/comments/notifications`, as(editor))).status, 404)
  // Another person never sees it.
  assert.ok(!(await call('GET', `${I}?tab=updates`, as(viewer))).json.items.some((x: any) => x.kind === 'review.requested'))
})

test('mapped activity entries notify their people, within their read permissions', async () => {
  const record = (action: string, details: Record<string, unknown>) => app.activity.record({ action: action as never, projectId: pid, dataset: 'production', actor: { kind: 'system', id: null, label: 'Separe' } as never, details })
  record('automation.run.failed', { automationId: 'au_missing', runId: 'run_x', stepId: 'send', errorCode: 'http_500', status: 'failed', title: 'Nightly sync', message: 'The hook answered 500' })
  record('ai.agent.escalated', { runId: 'nope', reason: 'Which image?', users: ['editor@inbox.test'] })
  record('ai.goal.issues_found', { goalId: 'g_missing', count: 3, title: 'Broken links' })
  await flush()
  const kinds = async (w?: Who) => (await call('GET', `${I}?tab=updates&limit=200`, w ? as(w) : {})).json.items.map((x: any) => x.kind)
  const ownerKinds = await kinds()
  assert.ok(ownerKinds.includes('automations.failed'), ownerKinds.join())
  const failed = (await call('GET', `${I}?tab=updates&limit=200`)).json.items.find((x: any) => x.kind === 'automations.failed')
  assert.equal(failed.summary, 'Step: send', 'the step as people read it (its title, else its id), not "Step send (http_500)"')
  assert.ok(ownerKinds.includes('agents.goals'))
  assert.ok(!ownerKinds.includes('agents.escalated'), 'the escalation names the editor')
  const ed = await kinds(editor)
  assert.ok(ed.includes('agents.escalated'))
  assert.ok(!ed.includes('automations.failed'), 'failed runs go to the maker or the admins')
  assert.ok(!(await kinds(viewer)).includes('automations.failed'))
})

test('the job: new Needs you items notify the deciders, not the backlog; a reminder goes out once', async () => {
  await draft('j0', 'Backlog draft') // opened before the Inbox first ran for the project, as after an upgrade (TES-851)
  await flush()
  app.admin.settings.delete(`inbox:since:${pid}`)
  scanNew(app, pid, [], Date.now()) // the Inbox's first pass: it records when it started
  await runInbox(app, Date.now(), { all: true }) // the mark
  await draft('j1', 'Fresh draft')
  const open = listTasks(app, systemAccess(pid), { status: 'open', limit: 500 }).tasks
  assert.ok(scanNew(app, pid, open, Date.now() + 1000) >= 2, 'the owner and the admins')
  // TES-879: the task's notices are stored (email, chat) but not listed in Updates: the task itself waits in Needs you.
  const rowsFor = (w: Who) => rowsOf(app, w.user.id, pid, { limit: 500 })
  assert.ok(rowsFor(admin).some((x) => x.kind === 'review.waiting' && x.subject.taskId === 'review:production:j1'))
  assert.ok(rowsFor(contributor).some((x) => x.kind === 'review.waiting'), 'a contributor may accept or reject the change')
  assert.ok(!rowsFor(viewer).some((x) => x.kind === 'review.waiting'), 'a viewer decides nothing')
  const adminUpdates = (await call('GET', `${I}?tab=updates&limit=200`, as(admin))).json.items
  assert.ok(!adminUpdates.some((x: any) => x.kind === 'review.waiting' || x.kind === 'review.reminder'), 'not in Updates')
  assert.ok((await call('GET', I, as(admin))).json.items.some((x: any) => x.id === 'review:production:j1'), 'the task in Needs you')
  const later = Date.now() + 25 * 3600e3
  const first = remind(app, pid, open, later)
  assert.ok(first > 0)
  assert.equal(remind(app, pid, open, later), 0, 'once')
  const reminders = rowsFor(admin).filter((x) => x.kind === 'review.reminder')
  assert.ok(reminders.some((x) => x.subject.taskId === 'review:production:j1'), 'a task opened since the first scan is reminded')
  assert.ok(!reminders.some((x) => x.subject.taskId === 'review:production:j0'), 'the backlog an upgrade finds is not reminded about')
  assert.equal(reminders.find((x) => x.subject.taskId === 'review:production:j1')!.subject.path, 'inbox?tab=tasks&view=drafts', 'it leads to the task\'s view of All tasks')
  const text = reminders.find((x) => x.subject.taskId === 'review:production:j1')!.subject.text ?? ''
  assert.match(text, /^Waiting since \d{1,2} \w{3} \d{4}, \d{2}:\d{2} \S+\.$/, 'a date for people, not ISO text')
})

test('saved view subscriptions notify new matches only', async () => {
  const v = await call('PUT', `/v1/views/documents/to-check?scope=project:${pid}&dataset=production`, { body: { type: 'post', name: 'Drafts to check', kind: 'table' } })
  assert.ok(v.status < 300, v.text)
  const viewId = 'to-check'
  const sub = await call('PUT', `${I}/subscriptions`, { body: { viewId }, ...as(admin) })
  assert.equal(sub.status, 200, sub.text)
  assert.equal(sub.json.following, true)
  await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: 'v-new', _type: 'post', title: 'Entered the view' } }] } })
  await runInbox(app, Date.now(), { all: true })
  const ups = (await call('GET', `${I}?tab=updates&limit=200`, as(admin))).json.items.filter((x: any) => x.kind === 'views.matched')
  assert.equal(ups.length, 1, JSON.stringify(ups))
  assert.match(ups[0].title, /Entered the view/)
  assert.equal((await call('PUT', `${I}/subscriptions`, { body: { viewId }, token: agentToken })).status, 403)
  assert.equal((await call('PUT', `${I}/subscriptions`, { body: { viewId, on: false }, ...as(admin) })).json.following, false)
})

test('delivery per kind: immediate | daily | off', async () => {
  const get = await call('GET', '/v1/auth/notifications', as(editor))
  assert.equal(get.status, 200)
  const k = get.json.kinds.find((x: any) => x.id === 'review.requested')
  assert.equal(k.delivery, 'immediate')
  const set = await call('PATCH', '/v1/auth/notifications', { body: { delivery: { 'review.requested': 'daily', 'automations.failed': 'off' } }, ...as(editor) })
  assert.equal(set.status, 200, set.text)
  const after = (await call('GET', '/v1/auth/notifications', as(editor))).json.kinds
  assert.equal(after.find((x: any) => x.id === 'review.requested').delivery, 'daily')
  assert.equal(after.find((x: any) => x.id === 'automations.failed').delivery, 'off')
  const bad = await call('PATCH', '/v1/auth/notifications', { body: { delivery: { 'review.reminder': 'daily' } }, ...as(editor) })
  assert.equal(bad.status, 400)
})

test('MCP: update_settings { section: "approvals" } is Studio only (a dry run too), a write token is refused; a person sets the rules with a dry run first', async () => {
  const adminToken = await h.token(['admin'])
  const call1 = async (token: string, args: Record<string, unknown>) => (await call('POST', '/mcp?toolsets=core', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'update_settings', arguments: args } } })).json.result
  assert.equal((await call('PUT', RULES, { body: { rules: [], remindAfterHours: 6 } })).status, 200)
  // TES-856: approval rules are a person's decision; every agent hears studio_only with the Studio address.
  for (const dryRun of [true, false]) {
    const token = adminToken
    const r = await call1(token, { section: 'approvals', value: { rules: [{ id: 'two', actions: ['publish'], count: 2 }] }, dryRun })
    assert.equal(r.isError, true, JSON.stringify(r))
    assert.equal(r.structuredContent.error.code, 'studio_only')
    assert.match(r.structuredContent.error.details.url, /\/settings\/members\/approvals$/)
  }
  const denied = await call1(agentToken, { section: 'approvals', value: { rules: [] } })
  assert.ok(denied.isError, JSON.stringify(denied)) // a write token lacks admin
  assert.equal((await call('GET', RULES)).json.approvals.rules.length, 0, 'nothing stored')
  assert.equal((await call('PUT', RULES, { token: adminToken, body: { rules: [] } })).json.error?.code, 'studio_only')
  // A person in the Studio: a dry run stores nothing, then the rules are saved.
  const dry = await call('PUT', RULES, { body: { rules: [{ id: 'two', actions: ['publish'], count: 2 }], remindAfterHours: 6, dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.equal((await call('GET', RULES)).json.approvals.rules.length, 0, 'nothing stored')
  assert.equal((await call('PUT', RULES, { body: { rules: [{ id: 'two', actions: ['publish'], count: 2 }], remindAfterHours: 6 } })).status, 200)
  const now = (await call('GET', RULES)).json.approvals
  assert.equal(now.rules[0].id, 'two')
  assert.equal(now.remindAfterHours, 6)
  assert.equal((await call('PUT', RULES, { body: { rules: [] } })).status, 200)
})

test('TES-843: the live Inbox stream: a person hears of their own Inbox only; tokens and anonymous callers are refused', async () => {
  const E = `http://cms.test${I}/events`
  const open = (w: Who) => h.http.request(E, { headers: { cookie: w.cookie } }) as Promise<Response>
  const tok = await h.http.request(E, { headers: { authorization: `Bearer ${agentToken}` } }) as Response
  assert.equal(tok.status, 403)
  assert.equal((await tok.json()).error.code, 'inbox_people_only')
  assert.equal((await h.http.request(E) as Response).status, 401)
  const [ed, vi] = await Promise.all([open(editor), open(viewer)])
  assert.equal(ed.status, 200)
  assert.match(ed.headers.get('content-type') ?? '', /text\/event-stream/)
  const before = (await call('GET', `${I}/counts`, as(editor))).json
  const edEvents = readSse(ed, (ev) => ev.some((e) => e.event === 'inbox'), 4000)
  const viEvents = readSse(vi, () => false, 1500)
  // A review request to the editor only: the editor's stream sends the new counts, the viewer's sends nothing.
  await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: 'live1', _type: 'post', title: 'Live' } }] } })
  assert.equal((await call('POST', `${I}/review-requests`, { body: { documentId: 'live1', users: ['editor@inbox.test'] } })).status, 200)
  await new Promise((r) => setTimeout(r, 400))
  inboxLive(app).flush()
  const got = await edEvents
  assert.equal(got[0].event, 'welcome')
  assert.deepEqual(got[0].data.counts, before)
  const update = got.find((e) => e.event === 'inbox')
  assert.ok(update, JSON.stringify(got))
  assert.equal(update!.data.counts.needs, before.needs + 1, 'TES-879: a review request waits in Needs you')
  assert.equal(update!.data.counts.asks, before.asks + 1)
  assert.deepEqual(Object.keys(update!.data).sort(), ['at', 'counts', 'type'], 'counts only: no item, id or title')
  const other = await viEvents
  assert.equal(other[0].event, 'welcome')
  assert.ok(!other.some((e) => e.event === 'inbox'), JSON.stringify(other))
  // Six streams of one person: the sixth is refused.
  const many = await Promise.all([0, 1, 2, 3, 4].map(() => open(viewer)))
  const sixth = await open(viewer)
  assert.equal(sixth.status, 429)
  for (const r of many) await r.body!.cancel()
})

test('TES-879: one count: no double count of a mention, snoozed and done left out, per project, no 100 cap', async () => {
  const owner = app.admin.userByEmail('owner@sec.test')!
  const ownerAccess = () => app.identity.userAccess(pid, owner)!
  // A comment that mentions the editor: the waiting thread is in Needs you once; its notice is only in Updates.
  await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: 'c1', _type: 'post', title: 'Commented' } }] } })
  const c = await call('POST', `/p/${pid}/v1/comments/production`, { body: { documentId: 'c1', body: `<@${editor.user.id}> can you check this?` } })
  assert.equal(c.status, 201, c.text)
  const needs = (await call('GET', I, as(editor))).json
  const counts = (await call('GET', `${I}/counts`, as(editor))).json
  assert.equal(needs.items.filter((x: any) => x.kind === 'thread.mention' && x.title === 'Commented').length, 1)
  assert.ok(!needs.items.some((x: any) => x.kind === 'comments.mention'), 'the comment notice is not a second item')
  assert.ok((await call('GET', `${I}?tab=updates`, as(editor))).json.items.some((x: any) => x.kind === 'comments.mention'))
  assert.equal(counts.needs, needs.total)
  // Snoozed: out of the count; done: out of the count.
  const thread = needs.items.find((x: any) => x.kind === 'thread.mention')
  assert.equal((await call('POST', `${I}/state`, { body: { ids: [thread.id], snoozeUntil: new Date(Date.now() + 3600e3).toISOString() }, ...as(editor) })).status, 200)
  const snoozed = (await call('GET', `${I}/counts`, as(editor))).json
  assert.deepEqual([snoozed.needs, snoozed.threads], [counts.needs - 1, counts.threads - 1])
  assert.equal(snoozed.needs, (await call('GET', I, as(editor))).json.total)
  assert.equal((await call('POST', `${I}/state`, { body: { ids: [thread.id], snoozeUntil: null, done: true }, ...as(editor) })).status, 200)
  assert.equal((await call('GET', `${I}/counts`, as(editor))).json.needs, counts.needs - 1)
  // A direct ask about a private document the person cannot read (a role that reads posts only) is neither listed nor counted.
  await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: 's1', _type: 'secret', title: 'Hidden' } }] } })
  const role = await call('POST', `/v1/projects/${pid}/roles`, { body: { name: 'Posts only', permissions: ['content:read'], types: { read: ['post'], write: [] } } })
  assert.ok(role.status < 300, role.text)
  const reader = await h.member('reader@inbox.test', role.json.role.id) as Who
  const ask = (id: string, documentId: string, type: string) => stmt(app.admin.db, 'INSERT INTO inbox_notifications (id, user_id, project_id, dataset, kind, dedupe_key, subject, created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(id, reader.user.id, pid, 'production', 'review.requested', `test:${id}`, JSON.stringify({ title: `Review ${documentId}`, path: `content/${type}/${documentId}`, documentId, type }), new Date().toISOString())
  ask('inb_secretask', 's1', 'secret')
  ask('inb_postask', 'c1', 'post')
  const rc = (await call('GET', `${I}/counts`, as(reader))).json
  const rn = (await call('GET', I, as(reader))).json.items.map((x: any) => x.id)
  assert.deepEqual([rn.includes('inb_secretask'), rn.includes('inb_postask')], [false, true])
  assert.equal(rc.asks, 1, JSON.stringify(rc))
  // Per project: an ask in another project is not counted here.
  const other = await call('POST', '/v1/projects', { body: { name: 'Second' } })
  const pid2 = other.json.project?.id ?? other.json.id
  assert.ok(pid2, other.text)
  const here = inboxCounts(app, ownerAccess())
  notify(app, [owner], { kind: 'agents.escalated', projectId: pid2, dataset: null, key: 'test:elsewhere', subject: { title: 'An agent asks in the second project', path: 'settings/ai/agents' }, email: false })
  assert.deepEqual(inboxCounts(app, ownerAccess()), here, 'the first project\'s count does not move')
  assert.equal(inboxCounts(app, app.identity.userAccess(pid2, owner)!).asks, 1)
  // No 100 cap: 120 unread updates are 120.
  const before = inboxCounts(app, ownerAccess()).updates
  for (let i = 0; i < 120; i++) notify(app, [owner], { kind: 'views.matched', projectId: pid, dataset: 'production', key: `test:many:${i}`, subject: { title: `Match ${i}`, path: 'content' }, email: false })
  assert.equal(inboxCounts(app, ownerAccess()).updates, before + 120)
})

test('TES-879: update_inbox and get_project_context: the person\'s own Inbox; a project token is refused', async () => {
  const pat = (await call('POST', '/v1/auth/agent-tokens', { ...as(editor), body: { currentPassword: 'member-password-1', label: 'inbox-879' } })).json.secret as string
  assert.ok(pat)
  const tools = (await call('POST', '/mcp?toolsets=core,collaboration', { token: pat, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).json.result.tools as any[]
  const tool = tools.find((t) => t.name === 'update_inbox')
  assert.ok(tool, 'offered with the collaboration toolset')
  assert.deepEqual([tool.annotations.readOnlyHint, tool.annotations.destructiveHint, tool.annotations.idempotentHint], [false, false, true])
  assert.ok(!tools.some((t) => t.name === 'list_comment_notifications'), 'removed')
  notify(app, [app.admin.userById(editor.user.id)!], { kind: 'agents.escalated', projectId: pid, dataset: null, key: 'test:mcp-ask', subject: { title: 'An agent asks the editor', path: 'settings/ai/agents' }, email: false })
  const ctx0 = await rpc(pat, 'get_project_context', { setup: false })
  const inbox0 = (ctx0.structuredContent ?? JSON.parse(ctx0.content[0].text)).inbox
  assert.equal(inbox0.needs, inboxCounts(app, app.identity.userAccess(pid, app.admin.userById(editor.user.id)!)!).needs)
  const listed = await rpc(pat, 'list_inbox', {})
  const ask = (listed.structuredContent ?? JSON.parse(listed.content[0].text)).items.find((x: any) => x.kind === 'agents.escalated' && x.title === 'An agent asks the editor')
  assert.ok(ask, JSON.stringify(listed).slice(0, 400))
  const done = await rpc(pat, 'update_inbox', { ids: [ask.id], read: true })
  assert.ok(!done.isError, JSON.stringify(done))
  const ctx1 = await rpc(pat, 'get_project_context', { setup: false })
  assert.equal((ctx1.structuredContent ?? JSON.parse(ctx1.content[0].text)).inbox.needs, inbox0.needs - 1, 'read: out of Needs you')
  // Another person's ids change nothing of theirs: the owner's ask stays unread.
  const ownerAsk = notify(app, [app.admin.userByEmail('owner@sec.test')!], { kind: 'agents.escalated', projectId: pid, dataset: null, key: 'test:owner-ask', subject: { title: 'For the owner', path: 'settings/ai/agents' }, email: false })[0]
  await rpc(pat, 'update_inbox', { ids: [ownerAsk.id], read: true })
  assert.equal(rowsOf(app, ownerAsk.userId, pid, { limit: 500 }).find((x) => x.id === ownerAsk.id)!.readAt, null, 'not the editor\'s to mark')
  // A project token has no Inbox.
  const refused = await rpc(agentToken, 'update_inbox', { ids: [ask.id], read: false })
  assert.ok(refused.isError && JSON.stringify(refused).includes('inbox_people_only'), JSON.stringify(refused))
  const tctx = await rpc(agentToken, 'get_project_context', { setup: false })
  assert.equal((tctx.structuredContent ?? JSON.parse(tctx.content[0].text)).inbox, null)
})
