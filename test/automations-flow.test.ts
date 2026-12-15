// TES-281 (WS-F 0.10): approvals, waits for events, parallel work and concurrent forEach, through AutomationService:
// the approval step and its tasks (assignees, agents, form input, deciding twice, other projects, viewers), timeouts
// after a restart, cancel and retry-from-step, dry runs (no task, no wait), waitFor on every event source, parallel
// branches (fail-fast, onError), forEach concurrency (limit, item order), restarts inside each kind of wait, the static
// validation of the new steps, and TES-292 (no automation query per commit when nothing listens).
// Runs on SQLite, and on Postgres with SEPARE_DATABASE_URL=… SEPARE_DATABASE_SCHEMA='t_*'.
process.env.SEPARE_SECRET_KEY ??= 'automation-test-secret-key-0123456789'
process.env.SEPARE_ALLOW_PRIVATE_NETWORK = '1'
import { runActions } from '../src/releases/actions.ts'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { automations, type AutomationServiceImpl } from '../src/automations/service.ts'
import { resolveAccess, type Access } from '../src/auth/permissions.ts'
import { releases } from '../src/releases/service.ts'
import { submitForm } from '../src/forms/submit.ts'
import { saveFormSettings } from '../src/forms/settings.ts'
import { setSubmissionStatus } from '../src/forms/submissions.ts'
import { validateDefinition } from '../src/automations/definition/validate.ts'
import { automationExample, automationExamples } from './automation-example-helpers.ts'
import { readCache } from '../src/store/read-cache.ts'
import type { AutomationDefinition, AutomationTask } from '../src/automations/definition/types.ts'
import type { Dataset, Permission, Project, User } from '../src/store/types.ts'
import './all-modules.ts' // optional modules are off by default; this file runs with every module on

const dir = mkdtempSync(join(tmpdir(), 'separe-automation-flow-'))
const cfg = () => loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' })
const app = new App(cfg())
const svc = automations(app)
const apps: App[] = [app]
const servers: { close(): void }[] = []
after(() => {
  for (const s of servers) s.close()
  for (const a of apps) { try { automations(a).engine.stop() } catch { /* closed */ } }
  rmSync(dir, { recursive: true, force: true })
})

let owner: User, editor: User, editor2: User, viewer: User
let project: Project, other: Project
let ds: Dataset
let ownerA: Access, editorA: Access, editor2A: Access, viewerA: Access, otherOwnerA: Access
const actx = (access: Access) => ({ access, project })
const cctx = (access: Access = ownerA) => ({ project, ds, access })
const tokenAccess = (perms: Permission[]) => {
  const { token } = app.admin.createToken({ projectId: project.id, label: `agent-${perms.join('+')}`, permissions: perms })
  return resolveAccess({ kind: 'token', token, via: 'mcp' }, project.id, () => undefined)
}
const act = (actions: unknown[], access: Access = ownerA, a: App = app) => runActions(a, { project, ds: a.dataset(project), access }, actions)
const doc = (id: string) => app.store.load(ds).get(id)
let seq = 0
const uid = (p: string) => `${p}-${++seq}`
const run = (id: string) => svc.getRun(actx(ownerA), id)
const stepOut = (runId: string, stepId: string, s: AutomationServiceImpl = svc) => s.getRun(actx(ownerA), runId).steps.find((x) => x.stepId === stepId)?.output as any
const rejects = async (p: Promise<unknown> | (() => unknown), check: (e: any) => boolean) => {
  try { await (typeof p === 'function' ? p() : p) } catch (e) { assert.ok(check(e), `unexpected error: ${(e as Error).message} (${(e as any).code})`); return }
  assert.fail('expected an error')
}

function install(def: Partial<AutomationDefinition> & Pick<AutomationDefinition, 'trigger' | 'steps'>, access: Access = ownerA) {
  const full = { id: uid('flow'), title: 'Flow test', ...def } as AutomationDefinition
  svc.save(actx(access), full)
  return svc.enable(actx(access), full.id)
}
/** A second process on the same database, with its own clock. */
function restart(offsetMs = 0) {
  const a2 = new App(cfg())
  apps.push(a2)
  const s2 = automations(a2)
  s2.engine.now = () => Date.now() + offsetMs
  return { app: a2, svc: s2, ownerA: a2.identity.userAccess(project.id, owner)!, editorA: a2.identity.userAccess(project.id, editor)! }
}
/** An HTTP fixture that answers after `ms` and records the highest number of requests it held at once. */
async function slowServer(ms: (body: string) => number = () => 40) {
  let open = 0
  const stats = { max: 0, seen: [] as string[] }
  const s = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      open++; stats.max = Math.max(stats.max, open); stats.seen.push(body)
      setTimeout(() => { open--; res.setHeader('content-type', 'application/json'); res.end(body || '{}') }, ms(body))
    })
  })
  servers.push({ close: () => { s.closeAllConnections(); s.close() } })
  const url = await new Promise<string>((resolve) => s.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(s.address() as { port: number }).port}`)))
  return { url, stats }
}

const approvalFlow = (extra: Record<string, unknown> = {}, assignees: Record<string, unknown> = { roles: ['editor'] }): Pick<AutomationDefinition, 'trigger' | 'steps'> => ({
  trigger: { type: 'manual', on: ['document'], types: ['post'] },
  steps: [
    { id: 'approve', type: 'approval', with: { title: { expr: '"Publish " + $trigger.document.title + "?"' }, description: 'Check the draft', assignees: assignees as never, form: { type: 'object', required: ['reason'], properties: { reason: { type: 'string', minLength: 2 } } }, timeout: 'P3D', ...extra } },
    { id: 'ok', type: 'if', with: { condition: { expr: '$steps.approve.decision == "approved"' } }, then: ['markApproved'], else: ['markRejected'] },
    { id: 'markApproved', type: 'content.patch', with: { id: { expr: '$trigger.documentId' }, set: { status: { expr: '"approved: " + $steps.approve.input.reason' } } } },
    { id: 'markRejected', type: 'content.patch', with: { id: { expr: '$trigger.documentId' }, set: { status: { expr: '"rejected: " + coalesce($steps.approve.comment, $steps.approve.decision)' } } } },
  ],
})
const taskOf = (runId: string, s: AutomationServiceImpl = svc, a: Access = ownerA): AutomationTask => s.tasks({ access: a, project }, { runId }).tasks[0]

test('setup: users, roles, schema, content', () => {
  owner = app.admin.createUser({ email: 'owner@flow.test', name: 'Owner', status: 'active' })
  editor = app.admin.createUser({ email: 'editor@flow.test', name: 'Editor', status: 'active' })
  editor2 = app.admin.createUser({ email: 'editor2@flow.test', name: 'Editor 2', status: 'active' })
  viewer = app.admin.createUser({ email: 'viewer@flow.test', name: 'Viewer', status: 'active' })
  project = app.admin.createProject({ name: 'Flow', ownerId: owner.id })
  other = app.admin.createProject({ name: 'Other flow', ownerId: owner.id })
  app.admin.setMember(project.id, editor.id, 'editor')
  app.admin.setMember(project.id, editor2.id, 'editor')
  app.admin.setMember(project.id, viewer.id, 'viewer')
  ds = app.dataset(project)
  ownerA = app.identity.userAccess(project.id, owner)!
  editorA = app.identity.userAccess(project.id, editor)!
  editor2A = app.identity.userAccess(project.id, editor2)!
  viewerA = app.identity.userAccess(project.id, viewer)!
  otherOwnerA = app.identity.userAccess(other.id, owner)!
  app.schemas.save(project.id, { types: [
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'status', type: 'string' }] },
    { name: 'log', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'note', type: 'string' }] },
    { name: 'lead', type: 'document', visibility: 'private', fields: [{ name: 'name', type: 'string' }, { name: 'email', type: 'email' }, { name: 'message', type: 'text' }],
      form: { enabled: true } },
  ] } as never, { via: 'code', author: owner.id })
  saveFormSettings(app, project.id, 'lead', { statuses: [{ value: 'new', title: 'New' }, { value: 'contacted', title: 'Contacted' }], rateLimit: { perMinute: 100, perHour: 1000 } })
  act([{ actionType: 'sanity.action.document.create', publishedId: 'p1', attributes: { _type: 'post', title: 'One' } }, { actionType: 'sanity.action.document.publish', publishedId: 'p1' },
    { actionType: 'sanity.action.document.create', publishedId: 'p2', attributes: { _type: 'post', title: 'Two' } }, { actionType: 'sanity.action.document.publish', publishedId: 'p2' }])
  assert.equal(doc('p1')?.title, 'One')
})

// ------------------------------------------------------------------------------------------------ approval

test('approval: the run waits with a task; an assignee decides with form input; the run continues', async () => {
  const a = install(approvalFlow())
  const r = await svc.run(actx(ownerA), a.id, { documentId: 'p1' })
  assert.equal(r.status, 'waiting')
  assert.equal(r.waiting?.kind, 'approval')
  assert.equal(r.waiting?.stepId, 'approve')
  assert.ok(r.waiting?.taskId && r.waiting.until && Date.parse(r.waiting.until) > Date.now() + 2.9 * 864e5)
  assert.equal((r.waiting as any).waitId, undefined, 'internal fields stay internal')

  const task = svc.getTask(actx(editorA), r.waiting!.taskId!) as AutomationTask & { canDecide: boolean }
  assert.equal(task.title, 'Publish One?')
  assert.equal(task.description, 'Check the draft')
  assert.equal(task.status, 'open')
  assert.equal(task.documentId, 'p1')
  assert.equal(task.runId, r.id)
  assert.deepEqual(task.assignees, { roles: ['editor'] })
  assert.equal(task.canDecide, true)
  assert.ok(task.form)
  // The editor's inbox: mine=1 with the count for the Studio badge.
  const mine = svc.tasks(actx(editorA), { mine: true, status: ['open'], limit: 0 })
  assert.deepEqual(mine.tasks, [])
  assert.ok((mine as any).total >= 1)
  assert.ok(svc.tasks(actx(editorA), { mine: true, status: ['open'] }).tasks.some((t) => t.id === task.id))

  // The form is checked; a decision without the required input is refused and the task stays open.
  await rejects(svc.decide(actx(editorA), task.id, { decision: 'approved' }), (e) => e.status === 422 && e.code === 'invalid_input')
  assert.equal(svc.getTask(actx(ownerA), task.id).status, 'open')
  const decided = await svc.decide(actx(editorA), task.id, { decision: 'approved', comment: 'Looks good', input: { reason: 'checked' } })
  assert.equal(decided.status, 'approved')
  assert.equal(decided.decidedBy, editor.id)
  assert.equal(decided.comment, 'Looks good')
  await svc.engine.drain()
  const done = run(r.id)
  assert.equal(done.status, 'succeeded', JSON.stringify(done.error))
  const out = stepOut(r.id, 'approve')
  assert.equal(out.decision, 'approved')
  assert.equal(out.by, editor.id)
  assert.equal(out.comment, 'Looks good')
  assert.deepEqual(out.input, { reason: 'checked' })
  assert.equal(out.taskId, task.id)
  assert.equal(out.timedOut, false)
  assert.equal(app.store.load(ds).get('drafts.p1')?.status, 'approved: checked')
  // Deciding twice.
  await rejects(svc.decide(actx(editorA), task.id, { decision: 'rejected' }), (e) => e.status === 409 && e.code === 'task_closed')
  await rejects(svc.decide(actx(ownerA), task.id, { decision: 'rejected' }), (e) => e.status === 409 && e.code === 'task_closed')
  svc.disable(actx(ownerA), a.id)
})

test('approval denials: non-assignee editor, viewers, agents without allowAgents, other projects', async () => {
  const a = install(approvalFlow({}, { users: [editor.id] }))
  const r = await svc.run(actx(ownerA), a.id, { documentId: 'p2' })
  const taskId = r.waiting!.taskId!
  // An editor who is not an assignee sees the task (automations:read) but cannot decide it.
  assert.equal((svc.getTask(actx(editor2A), taskId) as any).canDecide, false)
  assert.ok(!svc.tasks(actx(editor2A), { mine: true }).tasks.some((t) => t.id === taskId))
  await rejects(svc.decide(actx(editor2A), taskId, { decision: 'approved', input: { reason: 'xx' } }), (e) => e.status === 403 && e.code === 'forbidden')
  // Viewers have no automations:read: only their own tasks (mine), the rest is invisible.
  assert.throws(() => svc.tasks(actx(viewerA), {}), (e: any) => e.status === 403 && e.details.required === 'automations:read')
  assert.deepEqual(svc.tasks(actx(viewerA), { mine: true }).tasks, [])
  assert.throws(() => svc.getTask(actx(viewerA), taskId), (e: any) => e.status === 404)
  await rejects(svc.decide(actx(viewerA), taskId, { decision: 'approved' }), (e) => e.status === 404)
  // Agents: approval_needs_person, even with every permission.
  const agent = tokenAccess(['content:read', 'automations:read', 'automations:run', 'automations:write'])
  await rejects(svc.decide(actx(agent), taskId, { decision: 'approved', input: { reason: 'xx' } }), (e) => e.status === 403 && e.code === 'approval_needs_person' && /allowAgents/.test(e.hint))
  // Another project's access never reaches the task.
  assert.throws(() => svc.getTask({ access: otherOwnerA, project: other }, taskId), (e: any) => e.status === 404)
  assert.equal(svc.tasks({ access: otherOwnerA, project: other }, {}).tasks.length, 0)
  await rejects(svc.decide({ access: otherOwnerA, project: other }, taskId, { decision: 'approved' }), (e) => e.status === 404)
  // A viewer named as assignee may decide without any automations permission; owners always may.
  const b = install(approvalFlow({}, { users: [viewer.email] }))
  const r2 = await svc.run(actx(ownerA), b.id, { documentId: 'p2' })
  assert.ok(svc.tasks(actx(viewerA), { mine: true }).tasks.some((t) => t.id === r2.waiting!.taskId))
  assert.equal((await svc.decide(actx(viewerA), r2.waiting!.taskId!, { decision: 'rejected', comment: 'Not yet', input: { reason: 'no' } })).status, 'rejected')
  assert.equal((await svc.decide(actx(ownerA), taskId, { decision: 'approved', input: { reason: 'owner' } })).decidedBy, owner.id)
  await svc.engine.drain()
  assert.equal(run(r2.id).status, 'succeeded')
  assert.equal(stepOut(r2.id, 'approve').decision, 'rejected')
  assert.equal(stepOut(r.id, 'approve').decision, 'approved')
  assert.deepEqual(stepOut(r.id, 'approve').input, { reason: 'owner' })
  svc.disable(actx(ownerA), a.id); svc.disable(actx(ownerA), b.id)
})

test('approval: agents decide only with allowAgents and automations:run', async () => {
  const a = install(approvalFlow({ allowAgents: true, form: undefined }))
  const r = await svc.run(actx(ownerA), a.id, { documentId: 'p1' })
  const taskId = r.waiting!.taskId!
  const reader = tokenAccess(['content:read', 'automations:read'])
  await rejects(svc.decide(actx(reader), taskId, { decision: 'approved' }), (e) => e.status === 403 && e.code === 'approval_needs_person' && /automations:run/.test(e.hint))
  const runner = tokenAccess(['content:read', 'automations:read', 'automations:run'])
  assert.ok(svc.tasks(actx(runner), { mine: true }).tasks.some((t) => t.id === taskId))
  const t = await svc.decide(actx(runner), taskId, { decision: 'rejected', comment: 'agent says no' })
  assert.equal(t.status, 'rejected')
  assert.equal(t.decidedBy, runner.author)
  await svc.engine.drain()
  assert.equal(stepOut(r.id, 'approve').decision, 'rejected')
  assert.equal(app.store.load(ds).get('drafts.p1')?.status, 'rejected: agent says no')
  svc.disable(actx(ownerA), a.id)
})

test('durability: deciding in another process resumes the run there; the timeout fires after a restart', async () => {
  const a = install(approvalFlow({ form: undefined }))
  const r = await svc.run(actx(ownerA), a.id, { documentId: 'p1' })
  const p2 = restart()
  await p2.svc.decide({ access: p2.editorA, project }, r.waiting!.taskId!, { decision: 'approved' })
  await p2.svc.engine.drain()
  assert.equal(p2.svc.getRun({ access: p2.ownerA, project }, r.id).status, 'succeeded')
  p2.svc.engine.stop()

  // Timeouts: reject (default) → "timed_out"; approve; fail.
  const rej = install(approvalFlow({ form: undefined, timeout: 'PT1H' }))
  const app2 = install(approvalFlow({ form: undefined, timeout: 'PT1H', onTimeout: 'approve' }))
  const fail = install(approvalFlow({ form: undefined, timeout: 'PT1H', onTimeout: 'fail' }))
  const runs = [await svc.run(actx(ownerA), rej.id, { documentId: 'p1' }), await svc.run(actx(ownerA), app2.id, { documentId: 'p1' }), await svc.run(actx(ownerA), fail.id, { documentId: 'p1' })]
  for (const x of runs) assert.equal(x.status, 'waiting')
  const later = restart(2 * 3600_000)
  await later.svc.engine.drain()
  const get = (id: string) => later.svc.getRun({ access: later.ownerA, project }, id)
  assert.equal(get(runs[0].id).status, 'succeeded')
  assert.equal(stepOut(runs[0].id, 'approve', later.svc).decision, 'timed_out')
  assert.equal(stepOut(runs[0].id, 'approve', later.svc).timedOut, true)
  assert.equal(stepOut(runs[1].id, 'approve', later.svc).decision, 'approved')
  assert.equal(get(runs[2].id).status, 'failed')
  assert.equal(get(runs[2].id).error?.code, 'approval_timed_out')
  assert.equal(taskOf(runs[0].id).status, 'expired')
  await rejects(svc.decide(actx(ownerA), taskOf(runs[0].id).id, { decision: 'approved' }), (e) => e.code === 'task_closed')
  later.svc.engine.stop()
  for (const x of [a, rej, app2, fail]) svc.disable(actx(ownerA), x.id)
})

test('cancel cancels the task; retrying from the approval step creates a new task', async () => {
  const a = install(approvalFlow({ form: undefined }))
  const r = await svc.run(actx(ownerA), a.id, { documentId: 'p2' })
  const first = r.waiting!.taskId!
  svc.cancel(actx(ownerA), r.id)
  assert.equal(svc.getTask(actx(ownerA), first).status, 'cancelled')
  await rejects(svc.decide(actx(editorA), first, { decision: 'approved' }), (e) => e.code === 'task_closed')
  const again = await svc.retry(actx(ownerA), r.id, { fromStep: 'approve' })
  assert.equal(again.status, 'waiting')
  assert.ok(again.waiting!.taskId && again.waiting!.taskId !== first)
  assert.equal(svc.getTask(actx(ownerA), again.waiting!.taskId!).status, 'open')
  // Disabling the automation ends its waiting runs and their tasks.
  svc.disable(actx(ownerA), a.id)
  assert.equal(svc.getTask(actx(ownerA), again.waiting!.taskId!).status, 'cancelled')
  assert.equal(run(again.id).status, 'cancelled')
})

test('TES-845: retry from a step inside an if branch keeps the branch\'s decision and runs from that step', async () => {
  const def = (gate: boolean, boom: 'fail' | 'set') => ({
    trigger: { type: 'manual' },
    steps: [
      { id: 'pre', type: 'content.unpublish', with: { id: 'no-such-page' }, onError: 'continue' },
      { id: 'gate', type: 'if', with: { condition: gate }, then: ['first', 'boom'], else: ['other'] },
      { id: 'first', type: 'set', with: { first: true } },
      boom === 'fail' ? { id: 'boom', type: 'fail', with: { message: 'Boom' } } : { id: 'boom', type: 'set', with: { fixed: true } },
      { id: 'other', type: 'set', with: { other: true } },
      { id: 'after', type: 'set', with: { after: true } },
    ],
  }) as unknown as Pick<AutomationDefinition, 'trigger' | 'steps'>
  const a = install(def(true, 'fail'))
  const r = await svc.run(actx(ownerA), a.id, {})
  assert.equal(r.status, 'failed')
  assert.equal(r.error?.stepId, 'boom')
  const gateBefore = r.steps.find((s) => s.stepId === 'gate')!
  // The new version would decide the other way and no longer fails: a retry from boom keeps the original decision.
  svc.save(actx(ownerA), { ...def(false, 'set'), id: a.id, title: 'Flow test' } as AutomationDefinition)
  svc.enable(actx(ownerA), a.id)
  const again = await svc.retry(actx(ownerA), r.id, { fromStep: 'boom' })
  assert.equal(again.status, 'succeeded', JSON.stringify(again.error))
  const ran = (id: string) => again.steps.find((s) => s.stepId === id)
  assert.equal(ran('other'), undefined, 'the else branch never ran: the if was not decided again')
  assert.deepEqual(ran('gate')?.output, gateBefore.output, 'the if keeps its original decision')
  assert.equal(ran('gate')?.startedAt, gateBefore.startedAt, 'the if was not run again')
  assert.equal(ran('first')?.startedAt, r.steps.find((s) => s.stepId === 'first')!.startedAt, 'the step before it in the branch was not run again')
  assert.equal(ran('boom')?.status, 'succeeded')
  assert.equal(ran('after')?.status, 'succeeded')
  // The view says which steps were kept from the run it retries, and which run that was.
  assert.deepEqual(again.retryOf, { runId: r.id, stepId: 'boom' })
  assert.deepEqual(again.steps.filter((s) => s.kept).map((s) => s.stepId).sort(), ['first', 'gate', 'pre'].filter((id) => r.steps.find((x) => x.stepId === id)?.status === 'succeeded').sort())
  assert.equal(ran('boom')?.kept, undefined)
  // From an earlier step of the branch: only the steps before it keep their results.
  const early = await svc.retry(actx(ownerA), r.id, { fromStep: 'first' })
  assert.equal(early.status, 'succeeded')
  assert.deepEqual(early.steps.filter((s) => s.kept).map((s) => s.stepId).sort(), ['gate', 'pre'].filter((id) => r.steps.find((x) => x.stepId === id)?.status === 'succeeded').sort())
  assert.equal(early.steps.find((s) => s.stepId === 'other'), undefined)
  svc.disable(actx(ownerA), a.id)
})

test('dry runs create no task and never wait; sample.approval and sample.event answer', async () => {
  const def = { id: 'dry-flow', title: 'Dry', ...approvalFlow({ form: undefined }) } as AutomationDefinition
  const d1 = await svc.dryRun(actx(ownerA), def, { documentId: 'p1' })
  assert.equal(d1.status, 'succeeded', JSON.stringify(d1.error))
  assert.equal(stepOut(d1.id, 'approve').decision, 'approved')
  assert.equal(stepOut(d1.id, 'approve').dryRun, true)
  assert.equal(svc.tasks(actx(ownerA), { runId: d1.id }).tasks.length, 0)
  const d2 = await svc.dryRun(actx(ownerA), def, { sample: { documentId: 'p1', document: { title: 'One' }, approval: { decision: 'rejected', comment: 'no' } } })
  assert.equal(stepOut(d2.id, 'approve').decision, 'rejected')
  assert.equal(d2.steps.find((s) => s.stepId === 'markRejected')?.dryRun, 'simulated')
  const wait = { id: 'dry-wait', title: 'Dry wait', trigger: { type: 'manual' }, steps: [
    { id: 'w', type: 'waitFor', with: { event: { type: 'content.changed', types: ['post'] }, timeout: 'P1D' } },
    { id: 'p', type: 'parallel', branches: [['x'], ['y']] }, { id: 'x', type: 'set', with: { a: 1 } }, { id: 'y', type: 'delay', with: { duration: 'PT1H' } },
  ] } as AutomationDefinition
  const d3 = await svc.dryRun(actx(ownerA), wait, {})
  assert.equal(d3.status, 'succeeded')
  assert.equal(stepOut(d3.id, 'w').timedOut, true)
  assert.equal(stepOut(d3.id, 'w').why.result, 'no_sample', 'the test says it had no event to wait for')
  const d4 = await svc.dryRun(actx(ownerA), wait, { sample: { events: { w: { documentId: 'p1' } } } })
  assert.deepEqual(stepOut(d4.id, 'w').event, { documentId: 'p1' })
  assert.equal(stepOut(d4.id, 'w').why.result, 'matched')
  // TES-774: in the test, a sample event the filter refuses does not wake the step (as for real), and the checks say why.
  const filtered = { ...wait, id: 'dry-wait-filter', steps: [{ id: 'w', type: 'waitFor', with: { event: { type: 'content.changed', types: ['post'] }, filter: '$event.documentId == "p1"', timeout: 'P1D' } }] } as typeof wait
  const d5 = await svc.dryRun(actx(ownerA), filtered, { sample: { event: { documentId: 'p2' } } })
  assert.equal(stepOut(d5.id, 'w').timedOut, true)
  assert.equal(stepOut(d5.id, 'w').why.result, 'filter_false')
  assert.equal(stepOut(d5.id, 'w').why.explain.checks[0].values[0].value, 'p2')
  assert.equal(svc.store.waitsOf(project.id).filter((w) => w.runId === d3.id || w.runId === d4.id).length, 0)
})

// ------------------------------------------------------------------------------------------------ waitFor

test('waitFor content.changed: the filter sees $event and the run; only matching events wake it; timeouts', async () => {
  const a = install({ trigger: { type: 'manual', on: ['document'] }, steps: [
    { id: 'w', type: 'waitFor', with: { event: { type: 'content.changed', types: ['post'], events: ['published'] }, filter: '$event.documentId == $trigger.documentId && $event.document.title != $vars.skip', timeout: 'P1D' } },
    { id: 'log', type: 'content.create', with: { type: 'log', document: { expr: '{ "title": "saw " + coalesce($steps.w.event.document.title, "nothing") }' } } },
  ] })
  const r = await svc.run(actx(ownerA), a.id, { documentId: 'p1' })
  assert.equal(r.status, 'waiting')
  assert.equal(r.waiting?.kind, 'event')
  const due = svc.store.run(r.id)!.dueAt
  act([{ actionType: 'sanity.action.document.edit', publishedId: 'p2', patch: { set: { title: 'Two b' } } }, { actionType: 'sanity.action.document.publish', publishedId: 'p2' }]) // another document: no match
  assert.equal(svc.store.run(r.id)!.dueAt, due)
  // TES-774: the why of a wait that goes on: the event of its type whose filter was false, with the filter's checks.
  const waiting = svc.getRun(actx(ownerA), r.id).waiting!
  assert.equal(waiting.event?.type, 'content.changed')
  assert.equal(waiting.event?.filter, '$event.documentId == $trigger.documentId && $event.document.title != $vars.skip')
  assert.equal(waiting.event?.misses?.count, 1)
  const missed = waiting.event?.misses?.last?.explain as { result: boolean; checks: { expr: string; result: unknown }[] }
  assert.equal(missed.result, false)
  assert.equal(missed.checks[0].result, false, 'the document check is the false one')
  act([{ actionType: 'sanity.action.document.edit', publishedId: 'p1', patch: { set: { title: 'One b' } } }]) // a draft edit: not published
  assert.equal(svc.store.run(r.id)!.dueAt, due)
  act([{ actionType: 'sanity.action.document.publish', publishedId: 'p1' }])
  await svc.engine.drain()
  assert.equal(run(r.id).status, 'succeeded', JSON.stringify(run(r.id).error))
  assert.equal(stepOut(r.id, 'w').timedOut, false)
  assert.equal(stepOut(r.id, 'w').event.documentId, 'p1')
  assert.equal(stepOut(r.id, 'w').event.type, 'content.changed')
  assert.equal(stepOut(r.id, 'w').why.result, 'matched')
  assert.equal(stepOut(r.id, 'w').why.explain.result, true)
  assert.equal(stepOut(r.id, 'w').why.misses.count, 1)
  assert.ok([...app.store.load(ds).values()].some((d) => d.title === 'saw One b'))
  assert.equal(svc.store.waitsOf(project.id).filter((w) => w.runId === r.id).length, 0, 'the wait is gone')

  // Timeout: continue (default) and fail, after a restart.
  const cont = await svc.run(actx(ownerA), a.id, { documentId: 'p2' })
  const failing = install({ trigger: { type: 'manual' }, steps: [{ id: 'w', type: 'waitFor', with: { event: { type: 'release.published' }, timeout: 'PT1H', onTimeout: 'fail' } }] })
  const fr = await svc.run(actx(ownerA), failing.id, {})
  const later = restart(2 * 864e5)
  await later.svc.engine.drain()
  assert.equal(later.svc.getRun({ access: later.ownerA, project }, cont.id).status, 'succeeded', 'continues with a null event')
  const timedOut = later.svc.getRun({ access: later.ownerA, project }, cont.id).steps[0].output as { event: unknown; timedOut: boolean; why: { result: string; message: string } }
  assert.equal(timedOut.event, null)
  assert.equal(timedOut.timedOut, true)
  assert.equal(timedOut.why.result, 'timed_out')
  assert.match(timedOut.why.message, /none of that type arrived/)
  assert.equal(later.svc.getRun({ access: later.ownerA, project }, fr.id).error?.code, 'wait_timed_out')
  later.svc.engine.stop()
  svc.disable(actx(ownerA), a.id); svc.disable(actx(ownerA), failing.id)
})

test('waitFor: form submissions, submission status (the lead reminder template), releases and the incoming hook', async () => {
  // The template watches the "contact" form; this project's form type is "lead".
  const tpl = JSON.parse(JSON.stringify(automationExample('lead-reminder')).replaceAll('"form":"contact"', '"form":"lead"'))
  const reminder = install({ ...tpl, id: uid('lead-reminder') })
  const submit = (name: string) => submitForm(app, project, ds, 'lead', { fields: { name, email: `${name}@x.test`, message: 'Hello' }, files: [], ip: '127.0.0.1', userAgent: 'test', origin: null, selfOrigin: 'http://cms.test', access: resolveAccess({ kind: 'anonymous' }, project.id, () => undefined) })
  const answered = await submit('answered')
  const ignored = await submit('ignored')
  await svc.engine.drain()
  const runs = svc.runs(actx(ownerA), { automationId: reminder.id }).runs
  assert.equal(runs.length, 2)
  assert.ok(runs.every((x) => x.status === 'waiting' && x.waiting?.kind === 'event'))
  setSubmissionStatus(app, cctx(), 'lead', [answered.id], 'contacted')
  await svc.engine.drain()
  const byDoc = (id: string) => svc.runs(actx(ownerA), { automationId: reminder.id }).runs.find((x) => x.trigger.documentId === id)!
  assert.equal(byDoc(answered.id).status, 'succeeded')
  assert.equal(stepOut(byDoc(answered.id).id, 'answered').event.to, 'contacted')
  assert.equal(run(byDoc(answered.id).id).steps.find((s) => s.stepId === 'remind'), undefined, 'answered: no reminder')
  assert.equal(byDoc(ignored.id).status, 'waiting')
  svc.disable(actx(ownerA), reminder.id)

  // A form submission and a published release.
  const both = install({ trigger: { type: 'manual' }, steps: [
    { id: 'p', type: 'parallel', branches: [['sub'], ['rel']] },
    { id: 'sub', type: 'waitFor', with: { event: { type: 'form.submitted', form: 'lead' }, filter: '$event.submission.name == "wanted"', timeout: 'P1D' } },
    { id: 'rel', type: 'waitFor', with: { event: { type: 'release.published' }, timeout: 'P1D' } },
    { id: 'both', type: 'transform', with: { value: { expr: '[$steps.sub.event.submission.name, $steps.rel.event.release.title]' } } },
  ] })
  const rb = await svc.run(actx(ownerA), both.id, {})
  assert.equal(rb.status, 'waiting')
  await submit('unwanted')
  await submit('wanted')
  const rel = releases(app).create(cctx(), { title: 'Autumn' })
  releases(app).putVersion(cctx(), rel.id, 'p2', { patch: { set: { title: 'Autumn two' } } })
  releases(app).publish(cctx(), rel.id)
  await svc.engine.drain()
  assert.equal(run(rb.id).status, 'succeeded', JSON.stringify(run(rb.id)))
  assert.deepEqual(stepOut(rb.id, 'both'), ['wanted', 'Autumn'])
  svc.disable(actx(ownerA), both.id)

  // The incoming hook of an automation that waits for it (it has no incoming trigger): the key is created on enable.
  const hookDef = { id: uid('hook-wait'), title: 'Hook wait', trigger: { type: 'manual' }, steps: [
    { id: 'paid', type: 'waitFor', with: { event: { type: 'incoming' }, filter: '$event.input.orderId == $trigger.input.orderId', timeout: 'P1D' } },
    { id: 'amount', type: 'transform', with: { value: { expr: '$steps.paid.event.input.amount' } } },
  ] } as AutomationDefinition
  svc.save(actx(ownerA), hookDef)
  const enabled = svc.enable(actx(ownerA), hookDef.id) as any
  assert.ok(enabled.incoming?.key, 'a hook key for the waitFor')
  const hr = await svc.run(actx(ownerA), hookDef.id, { input: { orderId: 'A1' } })
  assert.equal(hr.status, 'waiting')
  assert.deepEqual(await svc.incoming(project.id, hookDef.id, enabled.incoming.key, { orderId: 'B2', amount: 1 }), { runId: '', resumed: 0 })
  assert.deepEqual(await svc.incoming(project.id, hookDef.id, enabled.incoming.key, { orderId: 'A1', amount: 42 }), { runId: '', resumed: 1 })
  await rejects(svc.incoming(project.id, hookDef.id, 'wrong-key', { orderId: 'A1' }), (e) => e.status === 404)
  await svc.engine.drain()
  assert.equal(stepOut(hr.id, 'amount'), 42)
  svc.disable(actx(ownerA), hookDef.id)
})

test('durability: an event that arrives in another process after a restart resumes the run there', async () => {
  const a = install({ trigger: { type: 'manual', on: ['document'] }, steps: [
    { id: 'w', type: 'waitFor', with: { event: { type: 'content.changed', types: ['post'] }, filter: '$event.documentId == $trigger.documentId', timeout: 'P1D' } },
  ] })
  const r = await svc.run(actx(ownerA), a.id, { documentId: 'p2' })
  assert.equal(r.status, 'waiting')
  const p2 = restart()
  act([{ actionType: 'sanity.action.document.edit', publishedId: 'p2', patch: { set: { title: 'Two c' } } }, { actionType: 'sanity.action.document.publish', publishedId: 'p2' }], p2.ownerA, p2.app)
  await p2.svc.engine.drain()
  const done = p2.svc.getRun({ access: p2.ownerA, project }, r.id)
  assert.equal(done.status, 'succeeded')
  assert.equal((done.steps[0].output as any).event.document.title, 'Two c')
  p2.svc.engine.stop()
  svc.disable(actx(ownerA), a.id)
})

// ------------------------------------------------------------------------------------------------ parallel

test('parallel: branches run at the same time; their outputs are available after the step', async () => {
  const srv = await slowServer(() => 60)
  const a = install({ trigger: { type: 'manual' }, steps: [
    { id: 'fan', type: 'parallel', branches: [['callA', 'setA'], ['callB']] },
    { id: 'callA', type: 'http.request', with: { url: srv.url, json: { b: 'A' } } },
    { id: 'setA', type: 'set', with: { a: { expr: '$steps.callA.body.b' } } },
    { id: 'callB', type: 'http.request', with: { url: srv.url, json: { b: 'B' } } },
    { id: 'after', type: 'transform', with: { value: { expr: '$steps.callA.body.b + $steps.callB.body.b + $vars.a' } } },
  ] })
  const r = await svc.run(actx(ownerA), a.id, {})
  assert.equal(r.status, 'succeeded', JSON.stringify(r.error))
  assert.equal(srv.stats.max, 2, 'both requests were open at once')
  assert.equal(stepOut(r.id, 'after'), 'ABA')
  assert.deepEqual(stepOut(r.id, 'fan'), { branches: [{ status: 'succeeded' }, { status: 'succeeded' }] })
  assert.equal(r.steps.find((s) => s.stepId === 'fan')?.status, 'succeeded')
  svc.disable(actx(ownerA), a.id)
})

test('parallel: a failing branch cancels the others (failFast); onError continue keeps going', async () => {
  const ff = install({ trigger: { type: 'manual' }, steps: [
    { id: 'fan', type: 'parallel', branches: [['boom'], ['slow', 'never']] },
    { id: 'boom', type: 'fail', with: { message: 'broken', code: 'broken_branch' } },
    { id: 'slow', type: 'delay', with: { duration: 'PT1H' } },
    { id: 'never', type: 'set', with: { x: 1 } },
  ] })
  const r = await svc.run(actx(ownerA), ff.id, {})
  assert.equal(r.status, 'failed')
  assert.equal(r.error?.code, 'broken_branch')
  assert.equal(r.error?.stepId, 'boom')
  assert.deepEqual((stepOut(r.id, 'fan').branches as any[]).map((b) => b.status), ['failed', 'cancelled'])
  assert.equal(r.steps.find((s) => s.stepId === 'never'), undefined)

  const soft = install({ trigger: { type: 'manual' }, steps: [
    { id: 'fan', type: 'parallel', with: { failFast: false }, onError: 'continue', branches: [['boom'], ['ok']] },
    { id: 'boom', type: 'fail', with: { message: 'broken' } },
    { id: 'ok', type: 'set', with: { y: 2 } },
    { id: 'after', type: 'transform', with: { value: { expr: '$steps.fan.branches[1].status + "/" + $steps.fan.error.code' } } },
  ] })
  const r2 = await svc.run(actx(ownerA), soft.id, {})
  assert.equal(r2.status, 'succeeded', JSON.stringify(r2.error))
  assert.equal(stepOut(r2.id, 'after'), 'succeeded/automation_failed')
  // A stop inside a branch ends the run successfully and cancels the other branches.
  const stop = install({ trigger: { type: 'manual' }, steps: [
    { id: 'fan', type: 'parallel', branches: [['halt'], ['slow']] }, { id: 'halt', type: 'stop', with: { reason: 'enough' } },
    { id: 'slow', type: 'delay', with: { duration: 'PT1H' } }, { id: 'never', type: 'set', with: { z: 1 } },
  ] })
  const r3 = await svc.run(actx(ownerA), stop.id, {})
  assert.equal(r3.status, 'succeeded')
  assert.equal(r3.steps.find((s) => s.stepId === 'fan')?.status, 'succeeded')
  assert.equal(r3.steps.find((s) => s.stepId === 'never'), undefined)
  for (const x of [ff, soft, stop]) svc.disable(actx(ownerA), x.id)
})

test('durability: a restart inside a parallel (one branch waits for a delay, one for an approval)', async () => {
  const a = install({ trigger: { type: 'manual', on: ['document'] }, steps: [
    { id: 'fan', type: 'parallel', branches: [['approve'], ['wait', 'mk']] },
    { id: 'approve', type: 'approval', with: { title: 'Go?', assignees: { roles: ['editor'] } } },
    { id: 'wait', type: 'delay', with: { duration: 'PT1H' } },
    { id: 'mk', type: 'content.create', with: { type: 'log', document: { title: 'parallel branch' } } },
    { id: 'after', type: 'transform', with: { value: { expr: '$steps.approve.decision + " " + $steps.mk.id' } } },
  ] })
  const r = await svc.run(actx(ownerA), a.id, { documentId: 'p1' })
  assert.equal(r.status, 'waiting')
  assert.equal(r.waiting?.stepId, 'wait', 'the earliest wait is shown')
  const p2 = restart(2 * 3600_000)
  await p2.svc.engine.drain()
  const mid = p2.svc.getRun({ access: p2.ownerA, project }, r.id)
  assert.equal(mid.status, 'waiting')
  assert.equal(mid.waiting?.kind, 'approval')
  assert.equal(mid.steps.find((s) => s.stepId === 'mk')?.status, 'succeeded')
  assert.equal(mid.steps.find((s) => s.stepId === 'fan')?.status, 'running')
  await p2.svc.decide({ access: p2.editorA, project }, mid.waiting!.taskId!, { decision: 'approved' })
  await p2.svc.engine.drain()
  const done = p2.svc.getRun({ access: p2.ownerA, project }, r.id)
  assert.equal(done.status, 'succeeded', JSON.stringify(done.error))
  assert.match(String(stepOut(r.id, 'after', p2.svc)), /^approved /)
  assert.equal([...p2.app.store.load(p2.app.dataset(project)).values()].filter((d) => d.title === 'parallel branch').length, 1)
  p2.svc.engine.stop()
  svc.disable(actx(ownerA), a.id)
})

test('nested forks: an approval decided deep inside wakes the run while a sibling delay still waits; retries keep their backoff', async () => {
  const a = install({ trigger: { type: 'manual' }, steps: [
    { id: 'outer', type: 'parallel', branches: [['inner'], ['quick']] },
    { id: 'inner', type: 'parallel', branches: [['nap'], ['ask']] },
    { id: 'nap', type: 'delay', with: { duration: 'PT1H' } },
    { id: 'ask', type: 'approval', with: { title: 'Nested?', assignees: { roles: ['editor'] } } },
    { id: 'quick', type: 'set', with: { q: 1 } },
  ] })
  const r = await svc.run(actx(ownerA), a.id, {})
  assert.equal(r.status, 'waiting')
  assert.equal(r.waiting?.stepId, 'nap')
  const task = taskOf(r.id)
  await svc.decide(actx(editorA), task.id, { decision: 'approved' })
  await svc.engine.drain()
  const mid = run(r.id)
  assert.equal(mid.status, 'waiting', 'the delay still waits')
  assert.equal(mid.waiting?.stepId, 'nap')
  assert.equal(stepOut(r.id, 'ask').decision, 'approved')
  assert.ok(Date.parse(svc.store.run(r.id)!.dueAt!) > Date.now() + 30 * 60_000, 'not woken again and again')
  const later = restart(2 * 3600_000)
  await later.svc.engine.drain()
  assert.equal(later.svc.getRun({ access: later.ownerA, project }, r.id).status, 'succeeded')
  later.svc.engine.stop()
  svc.disable(actx(ownerA), a.id)

  // A branch in a retry backoff does not retry early when another branch's approval wakes the run.
  let calls = 0
  const failing = createServer((_q, res) => { calls++; res.statusCode = calls === 1 ? 503 : 200; res.end('{}') })
  servers.push({ close: () => { failing.closeAllConnections(); failing.close() } })
  const url = await new Promise<string>((resolve) => failing.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(failing.address() as { port: number }).port}`)))
  const b = install({ trigger: { type: 'manual' }, steps: [
    { id: 'fan', type: 'parallel', branches: [['call'], ['ask']] },
    { id: 'call', type: 'http.request', with: { url }, retry: { attempts: 2, backoffSeconds: 600 } },
    { id: 'ask', type: 'approval', with: { title: 'Retry?', assignees: { roles: ['editor'] } } },
  ] })
  const rb = await svc.run(actx(ownerA), b.id, {})
  assert.equal(rb.status, 'waiting')
  assert.equal(calls, 1)
  await svc.decide(actx(editorA), taskOf(rb.id).id, { decision: 'approved' })
  await svc.engine.drain()
  assert.equal(calls, 1, 'no retry before the backoff')
  assert.equal(run(rb.id).waiting?.reason, 'retry')
  const after2 = restart(3600_000)
  await after2.svc.engine.drain()
  assert.equal(calls, 2)
  assert.equal(after2.svc.getRun({ access: after2.ownerA, project }, rb.id).status, 'succeeded')
  after2.svc.engine.stop()
  svc.disable(actx(ownerA), b.id)
})

// ------------------------------------------------------------------------------------------------ forEach concurrency

test('forEach concurrency: at most N items at a time, results in item order', async () => {
  // Earlier items take longer, so they finish after later ones.
  const srv = await slowServer((b) => 20 + (6 - Number(JSON.parse(b || '{}').i ?? 0)) * 15)
  const a = install({ trigger: { type: 'manual' }, steps: [
    { id: 'each', type: 'forEach', with: { items: [1, 2, 3, 4, 5, 6], concurrency: 3 }, body: ['call', 'double'] },
    { id: 'call', type: 'http.request', with: { url: srv.url, json: { i: { expr: '$item' } } } },
    { id: 'double', type: 'transform', with: { value: { expr: '$steps.call.body.i * 2' } } },
    { id: 'sum', type: 'transform', with: { value: { expr: '$steps.each.results[].double' } } },
  ] })
  const r = await svc.run(actx(ownerA), a.id, {})
  assert.equal(r.status, 'succeeded', JSON.stringify(r.error))
  assert.equal(srv.stats.max, 3)
  assert.deepEqual(stepOut(r.id, 'sum'), [2, 4, 6, 8, 10, 12])
  assert.equal(stepOut(r.id, 'each').count, 6)
  assert.deepEqual(r.steps.filter((s) => s.stepId === 'double').map((s: any) => s.iterationPath).sort(), ['0', '1', '2', '3', '4', '5'])
  // Invalid concurrency.
  assert.ok(validateDefinition({ id: 'x', title: 'x', trigger: { type: 'manual' }, steps: [{ id: 'e', type: 'forEach', with: { items: [1], concurrency: 11 }, body: [] }] }).issues.some((i) => i.code === 'invalid_value'))
  svc.disable(actx(ownerA), a.id)
})

test('durability: a restart inside a concurrent forEach resumes waiting items and starts the rest', async () => {
  const a = install({ trigger: { type: 'manual' }, steps: [
    { id: 'each', type: 'forEach', with: { items: [1, 2, 3], concurrency: 2 }, body: ['wait', 'times'] },
    { id: 'wait', type: 'delay', with: { duration: 'PT1H' } },
    { id: 'times', type: 'transform', with: { value: { expr: '$item * 10' } } },
  ] })
  const r = await svc.run(actx(ownerA), a.id, {})
  assert.equal(r.status, 'waiting')
  const p2 = restart(2 * 3600_000)
  await p2.svc.engine.drain()
  assert.equal(p2.svc.getRun({ access: p2.ownerA, project }, r.id).status, 'waiting', 'item 3 started after a slot freed and now waits')
  p2.svc.engine.now = () => Date.now() + 4 * 3600_000
  await p2.svc.engine.drain()
  const done = p2.svc.getRun({ access: p2.ownerA, project }, r.id)
  assert.equal(done.status, 'succeeded', JSON.stringify(done.error))
  assert.deepEqual((stepOut(r.id, 'each', p2.svc).results as any[]).map((x) => x.times), [10, 20, 30])
  p2.svc.engine.stop()
  svc.disable(actx(ownerA), a.id)
})

// ------------------------------------------------------------------------------------------------ validation

test('validation: parallel branches, sibling references, jumps out of branches, waitFor and approval fields', () => {
  const v = (steps: unknown[], trigger: unknown = { type: 'manual' }) => validateDefinition({ id: 'v', title: 'V', trigger, steps })
  const ok = v([{ id: 'p', type: 'parallel', branches: [['a'], ['b']] }, { id: 'a', type: 'set', with: { x: 1 } }, { id: 'b', type: 'set', with: { y: 2 } },
    { id: 'after', type: 'transform', with: { value: { expr: '[$steps.a, $steps.b]' } } }])
  assert.equal(ok.valid, true, JSON.stringify(ok.issues))
  const sibling = v([{ id: 'p', type: 'parallel', branches: [['a'], ['b']] }, { id: 'a', type: 'set', with: { x: 1 } }, { id: 'b', type: 'transform', with: { value: { expr: '$steps.a' } } }])
  const s = sibling.issues.find((i) => i.code === 'step_not_run')!
  assert.ok(s && s.level === 'error' && /same time/.test(s.hint!) && /parallel step "p"/.test(s.message), JSON.stringify(sibling.issues))
  const jump = v([{ id: 'p', type: 'parallel', branches: [['a'], ['b']] }, { id: 'a', type: 'set', with: { x: 1 }, next: 'end' }, { id: 'b', type: 'set', with: { y: 2 } }, { id: 'end', type: 'stop' }])
  assert.ok(jump.issues.some((i) => i.code === 'bad_jump' && /parallel step "p"/.test(i.message)))
  assert.ok(v([{ id: 'p', type: 'parallel' }]).issues.some((i) => i.code === 'missing_field' && i.path.endsWith('branches')))
  assert.ok(v([{ id: 's', type: 'set', with: { x: 1 }, branches: [['a']] }]).issues.some((i) => i.code === 'unknown_field' && /parallel/.test(i.hint!)))
  // waitFor: $event is defined in the filter; the event is checked against its trigger schema.
  const w = v([{ id: 'w', type: 'waitFor', with: { event: { type: 'content.changed', types: ['post'] }, filter: '$event.documentId == $trigger.documentId', timeout: 'P1D' } }])
  assert.deepEqual(w.issues, [])
  assert.ok(v([{ id: 'w', type: 'waitFor', with: { event: { type: 'content.changed' }, filter: '$nope == 1', timeout: 'P1D' } }]).issues.some((i) => i.code === 'unknown_param'))
  assert.ok(v([{ id: 'w', type: 'waitFor', with: { event: { type: 'content.changed', typo: 1 }, timeout: 'P1D' } }]).issues.some((i) => i.code === 'unknown_field' && i.path === 'steps[0].with.event.typo'))
  assert.ok(v([{ id: 'w', type: 'waitFor', with: { event: { type: 'content.changed', filter: 'x' }, timeout: 'P1D' } }]).issues.some((i) => i.path === 'steps[0].with.event.filter'))
  assert.ok(v([{ id: 'w', type: 'waitFor', with: { event: { type: 'schedule' }, timeout: 'P1D' } }]).issues.some((i) => i.path.startsWith('steps[0].with.event')))
  assert.ok(v([{ id: 'w', type: 'waitFor', with: { event: { type: 'content.changed' } } }]).issues.some((i) => i.code === 'missing_field'))
  assert.ok(v([{ id: 'w', type: 'waitFor', with: { event: { type: 'content.changed' }, timeout: 'P120D' } }]).issues.some((i) => i.code === 'invalid_value'))
  // approval: title and assignees are required; at least one assignee.
  assert.ok(v([{ id: 'a', type: 'approval', with: { title: 'x' } }]).issues.some((i) => i.code === 'missing_field'))
  assert.ok(v([{ id: 'a', type: 'approval', with: { title: 'x', assignees: {} } }]).issues.some((i) => i.path.startsWith('steps[0].with.assignees')))
  assert.equal(v([{ id: 'a', type: 'approval', with: { title: 'x', assignees: { roles: ['editor'] }, timeout: 'P2D', onTimeout: 'approve' } }]).valid, true)
  for (const d of automationExamples().filter((x) => ['approve-before-publishing', 'lead-reminder'].includes(x.id))) assert.deepEqual(validateDefinition(d).issues, [], d.id)
})

// ------------------------------------------------------------------------------------------------ TES-292

test('TES-292: a commit in a project without automations or waits makes no automation query', async () => {
  const quiet = app.admin.createProject({ name: 'Quiet', ownerId: owner.id })
  const qa = app.identity.userAccess(quiet.id, owner)!
  const qds = app.dataset(quiet)
  app.schemas.save(quiet.id, { types: [{ name: 'note', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } as never, { via: 'code', author: owner.id })
  const write = (n: number) => app.content.actions({ project: quiet, ds: qds, access: qa }, [{ actionType: 'create', type: 'note', id: `n${n}`, attributes: { title: `n${n}` } }, { actionType: 'publish', id: `n${n}` }] as never)
  const rc = readCache(app.admin.db)
  write(1); write(2)
  // Count the automation lookups that miss the cache in the next commits.
  let loads = 0
  const orig = rc.get.bind(rc)
  rc.get = ((key: string, load: () => unknown, cacheMisses?: boolean) => orig(key, () => { if (key.startsWith('automations:')) loads++; return load() }, cacheMisses)) as typeof rc.get
  try {
    write(3); write(4); write(5)
    assert.equal(loads, 0, 'no automation query per commit')
    // Enabling an automation drops the cached list: the next commit sees it and starts a run.
    const def = { id: 'quiet-auto', title: 'Q', trigger: { type: 'content.changed', types: ['note'] }, steps: [{ id: 's', type: 'set', with: { t: { expr: '$trigger.document.title' } } }] } as AutomationDefinition
    svc.save({ access: qa, project: quiet }, def)
    svc.enable({ access: qa, project: quiet }, def.id)
    write(6)
    assert.ok(loads >= 1)
    await svc.engine.drain()
    assert.equal(svc.runs({ access: qa, project: quiet }, { automationId: def.id }).runs.length, 1)
    // On Postgres the NOTIFY of the enable reaches this process a moment later and drops the cache once more.
    await new Promise((r) => setTimeout(r, 100))
    write(7)
    const before = loads
    write(8); write(9)
    assert.equal(loads, before, 'cached again after the reload')
    svc.disable({ access: qa, project: quiet }, def.id)
    write(10)
    await svc.engine.drain()
    assert.equal(svc.runs({ access: qa, project: quiet }, { automationId: def.id }).runs.length, 4, 'disabled: the commit after does not start a run')
  } finally { rc.get = orig as typeof rc.get }
})
