// TES-981: planned publishing runs with the right of whoever planned it. When they may not publish it at its time (they
// left, were disabled, lost the role, a type or a document; the token was revoked; the AI agent or automation is gone),
// nothing is published, a release waits as a whole, and a task waits for a person who may publish it (publish_waiting).
process.env.SEPARE_SECRET_KEY ??= 'planned-publishing-secret-0123456789'
import './all-modules.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { releases } from '../src/releases/service.ts'
import { ReleaseStore } from '../src/releases/store.ts'
import { WAITING_CODES } from '../src/releases/planner.ts'
import { decidersOf, runInbox } from '../src/inbox/jobs.ts'
import { automations } from '../src/automations/service.ts'
import { agents } from '../src/agent/index.ts'
import { credentialFromRef } from '../src/mcp/credential.ts'
import { agentCredential } from '../src/ai/custom-agents.ts'
import { RunStore } from '../src/ai/runtime/store.ts'
import { missedWork } from '../src/projects/missed.ts'
import type { Ctx } from '../src/content/types.ts'

const h = await securityHarness()
test.after(() => { try { automations(h.app).engine.stop() } catch { /* stopped */ } h.cleanup() })
const { app, pid } = h
const P = `/p/${pid}/v1`, M = `/v1/projects/${pid}`
type Auth = { token?: string; cookie?: string; csrf?: string }
type Person = Awaited<ReturnType<typeof h.member>>
const svc = releases(app)
const ds = () => app.dataset(app.project(pid), 'production')
const docs = () => app.store.load(ds())
const LATER = () => new Date(Date.now() + 3600e3).toISOString()
const DUE = () => new Date(Date.now() + 2 * 3600e3)
const run = () => svc.runDue(DUE())
const act = (actions: unknown[], auth: Auth = {}) => h.call('POST', `${P}/data/actions/production`, { ...auth, body: { actions } })
const as = (p: Person): Auth => ({ cookie: p.cookie, csrf: p.csrf })
const ctxOf = (userId: string): Ctx => ({ project: app.project(pid), ds: ds(), access: app.identity.access({ kind: 'user', user: app.admin.userById(userId)! }, pid) })
let n = 0
async function draft(type = 'post', id = `d${++n}`) {
  const r = await act([{ actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: type, title: `Title ${id}` } }])
  assert.equal(r.status, 200, r.text)
  return id
}
const schedule = async (id: string, auth: Auth, action = 'publish') => {
  const r = await h.call('POST', `${P}/schedules/production`, { ...auth, body: { documentId: id, action, at: LATER() } })
  assert.equal(r.status, 201, r.text)
  return r.json as { id: string; plannedBy: string }
}
async function release(ids: string[], auth: Auth) {
  const releaseId = `rel${++n}`
  const r = await act([{ actionType: 'sanity.action.release.create', releaseId, metadata: { title: `Release ${releaseId}` } },
    ...ids.map((id) => ({ actionType: 'sanity.action.document.version.create', publishedId: id, versionId: `versions.${releaseId}.${id}`, baseId: `drafts.${id}` }))])
  assert.equal(r.status, 200, r.text)
  const s = await act([{ actionType: 'sanity.action.release.schedule', releaseId, publishAt: LATER() }], auth)
  assert.equal(s.status, 200, s.text)
  return releaseId
}
const tasks = async (auth: Auth = {}) => (await h.call('GET', `${M}/tasks?kind=publish_waiting&pageSize=100`, auth)).json.tasks as any[]
const task = async (id: string, auth: Auth = {}) => (await tasks(auth)).find((t) => t.id === id)
const decide = async (id: string, decision: string, auth: Auth = {}, extra: Record<string, unknown> = {}) => {
  const r = await h.call('POST', `${M}/tasks/decide`, { ...auth, body: { ids: [id], decision, ...extra } })
  return r.json.results?.[0] ?? r.json
}
const sid = (id: string) => `waiting:schedule:${id}`
const rid = (id: string) => `waiting:release:production:${id}`
let editor = 0
const person = (role = 'editor') => h.member(`p${++editor}@plan.test`, role)
const outcome = (out: { schedules: any[] }, id: string) => out.schedules.find((x) => x.id === id)

const SCHEMA = { types: [
  { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string', validation: { required: true } }, { name: 'embargo', type: 'datetime' }], options: { embargo: 'embargo' } },
  { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }] },
  { name: 'memo', type: 'document', perDocumentVisibility: true, fields: [{ name: 'title', type: 'string' }] },
] }

test('setup', async () => {
  const r = await h.call('POST', `${M}/schema/deploy`, { body: { schema: SCHEMA } })
  assert.equal(r.status, 200, r.text)
  app.admin.updateProject(pid, { settings: { ai: { enabled: true, roles: ['owner', 'admin', 'editor'] } } } as never)
})

test('a person who left, is disabled, was deleted, or lost the role, the type or the document: nothing is published, the plan waits', async () => {
  const cases: [string, string, (p: Person, doc: string) => Promise<unknown> | unknown, string?][] = [
    ['removed', 'planner_removed', (p) => h.call('DELETE', `${M}/members/${p.user.id}`)],
    ['disabled', 'planner_disabled', (p) => app.admin.updateUser(p.user.id, { status: 'disabled' })],
    ['deleted', 'planner_removed', (p) => app.admin.deleteUser(p.user.id)],
    ['a viewer now', 'planner_not_allowed', (p) => app.identity.store.setMember(pid, p.user.id, 'viewer', null)],
    ['another type only', 'planner_not_allowed', (p) => {
      const role = app.identity.store.createRole(pid, { name: `Pages ${++n}`, permissions: ['content:read', 'content:write', 'content:publish'], types: { read: null, write: ['page'] } } as never)
      app.identity.store.setMember(pid, p.user.id, 'viewer', role.id)
    }],
    ['not on the document', 'planner_not_allowed', async (_p, doc) => {
      const r = await h.call('PATCH', `${P}/access/production/${doc}`, { body: { restricted: true } })
      assert.equal(r.status, 200, r.text)
    }, 'memo'],
  ]
  for (const [label, code, lose, type] of cases) {
    const p = await person()
    const id = await draft(type)
    const s = await schedule(id, as(p))
    assert.equal(s.plannedBy, p.user.id)
    await lose(p, id)
    assert.deepEqual(outcome(run(), s.id), { id: s.id, ok: false, waiting: true, error: code }, label)
    assert.equal(docs().has(id), false, `${label}: nothing is published`)
    assert.ok(docs().has(`drafts.${id}`), label)
    const kept = svc.store.schedule(s.id)!
    assert.deepEqual([kept.state, kept.waiting?.code, kept.error], ['scheduled', code, null], label)
    const t = await task(sid(s.id))
    assert.equal(t.canDecide, true, label)
    assert.equal(t.publish.canDecide, true, label)
    assert.equal(t.details.waiting.code, code, label)
    assert.match(t.details.waiting.hint, /Inbox/)
    // It is held back once, and never runs by itself again.
    assert.equal(outcome(run(), s.id), undefined, `${label}: it does not run again`)
    assert.equal((await decide(sid(s.id), 'cancel')).ok, true, label)
  }
  assert.ok(WAITING_CODES.length >= 6)
})

test('a planner who still may publish publishes as before; a right that comes back does not publish what waits', async () => {
  const p = await person()
  const id = await draft()
  const s = await schedule(id, as(p))
  assert.deepEqual(outcome(run(), s.id), { id: s.id, ok: true })
  assert.ok(docs().has(id))
  const again = await draft()
  const s2 = await schedule(again, as(p))
  app.identity.store.setMember(pid, p.user.id, 'viewer', null)
  assert.equal(outcome(run(), s2.id).waiting, true)
  app.identity.store.setMember(pid, p.user.id, 'editor', null)
  assert.equal(outcome(run(), s2.id), undefined)
  assert.equal(docs().has(again), false)
  assert.equal(svc.store.nextDue(), null, 'the scheduler has nothing to wait for')
  await decide(sid(s2.id), 'cancel')
})

test('a release waits as a whole: one document the planner may not publish holds all of them back', async () => {
  const p = await person()
  const a = await draft('post'), b = await draft('memo')
  const r = await release([a, b], as(p))
  assert.equal((await h.call('PATCH', `${P}/access/production/${b}`, { body: { restricted: true } })).status, 200)
  const out = run()
  assert.deepEqual(out.releases.find((x) => x.id === r), { id: r, ok: false, waiting: true, error: 'planner_not_allowed' })
  assert.equal(docs().has(a), false, 'never in part')
  assert.equal(docs().has(b), false)
  const got = (await h.call('GET', `${P}/releases/production/${r}`)).json
  assert.equal(got.state, 'scheduled')
  assert.equal(got.waiting.code, 'planner_not_allowed')
  assert.match(got.waiting.message, /may not publish/)
  // The planner sees that it waits, how many documents they do not see, and may not decide it.
  const t = await task(rid(r), as(p))
  assert.deepEqual([t.canDecide, t.publish.canDecide, t.details.documents, t.details.hidden], [false, false, 1, 1])
  assert.equal(JSON.stringify(t).includes(b), false, 'the restricted document is not named')
  const no = await decide(rid(r), 'publish', as(p))
  assert.equal(no.error.code, 'release_hidden_documents')
  assert.equal((await decide(rid(r), 'cancel', as(p))).error.code, 'release_hidden_documents')
  // Somebody who may publish all of it publishes all of it.
  const ok = await decide(rid(r), 'publish')
  assert.equal(ok.ok, true, JSON.stringify(ok))
  assert.ok(docs().has(a) && docs().has(b))
  assert.equal(await task(rid(r)), undefined)
  const done = svc.store.release(ds().id, r)!
  assert.deepEqual([done.state, done.waiting], ['published', null])
})

test('tokens and connections: revoked, expired, or their person lost the right', async () => {
  const secret = await h.token(['content:read', 'content:write', 'content:publish'])
  const doc = await draft()
  const s = await schedule(doc, { token: secret })
  assert.ok(s.plannedBy.startsWith('tok_'))
  app.admin.deleteToken(pid, s.plannedBy)
  assert.equal(outcome(run(), s.id).error, 'credential_revoked')
  await decide(sid(s.id), 'cancel')

  const second = await h.token(['content:read', 'content:write', 'content:publish'])
  const s2 = await schedule(doc, { token: second })
  app.admin.db.prepare('UPDATE api_tokens SET expires_at = ? WHERE id = ?').run('2020-01-01T00:00:00.000Z', s2.plannedBy)
  assert.equal(outcome(run(), s2.id).error, 'credential_revoked')
  await decide(sid(s2.id), 'cancel')

  // A personal agent token acts for its person: it runs while they may publish, and waits when they may not.
  const p = await person()
  const pat = await h.call('POST', '/v1/auth/agent-tokens', { ...as(p), body: { label: 'My agent', permissions: ['content:read', 'content:write', 'content:publish'], projects: [pid] } })
  assert.equal(pat.status, 201, pat.text)
  const cred = agents(app).credentials.personalForUser(p.user.id).find((c) => c.label === 'My agent')!
  const plan = (documentId: string) => svc.scheduleDocument({ project: app.project(pid), ds: ds(), access: credentialFromRef(app, { kind: 'personal', id: cred.id }, pid)!.access(pid)! }, { documentId, at: LATER() })
  const s3 = plan(doc)
  assert.ok(s3.plannedBy.startsWith('pat_'), s3.plannedBy)
  assert.deepEqual(outcome(run(), s3.id), { id: s3.id, ok: true }, 'an agent acting for a person who may publish')
  const other = await draft()
  const s4 = plan(other)
  app.identity.store.setMember(pid, p.user.id, 'viewer', null)
  assert.equal(outcome(run(), s4.id).error, 'planner_not_allowed')
  assert.equal(docs().has(other), false)
  await decide(sid(s4.id), 'cancel')
  app.identity.store.setMember(pid, p.user.id, 'editor', null)
  const s5 = plan(other)
  agents(app).credentials.deletePersonal(p.user.id, s5.plannedBy)
  assert.equal(outcome(run(), s5.id).error, 'credential_revoked')
  await decide(sid(s5.id), 'cancel')
})

test('an AI agent: off, or whoever started its run may not publish', async () => {
  const made = await h.call('POST', `${M}/ai/agents`, { body: { name: 'Planner', slug: 'planner', role: 'editor', autonomy: 'auto', enabled: true, tools: { toolsets: ['core'] } } })
  assert.equal(made.status, 201, made.text)
  const agent = made.json.agent
  const cred = agentCredential(app, { id: agent.id, projectId: pid })!
  const starter = await person()
  const run1 = new RunStore(app.admin.db).createQueued({ projectId: pid, dataset: 'production', agentId: agent.id, agentVersion: 1, trigger: 'studio', starter: `user:${starter.user.id}`, userId: starter.user.id, task: 'x', input: null,
    autonomy: 'auto', dryRun: false, starterAs: { kind: 'user', id: starter.user.id }, reservedUsd: 0, state: {} } as never)
  const access = { ...app.identity.access({ kind: 'token', token: cred, via: 'agent' }, pid), agent: { kind: 'token' as const, tokenId: cred.id, via: 'agent' as const, agentId: agent.id, aiRunId: run1.id } }
  const ctx: Ctx = { project: app.project(pid), ds: ds(), access: access as never }
  const one = await draft(), two = await draft(), three = await draft()
  const ok = svc.scheduleDocument(ctx, { documentId: one, at: LATER() })
  assert.deepEqual(outcome(run(), ok.id), { id: ok.id, ok: true })
  const s = svc.scheduleDocument(ctx, { documentId: two, at: LATER() })
  app.identity.store.setMember(pid, starter.user.id, 'viewer', null)
  assert.equal(outcome(run(), s.id).error, 'planner_not_allowed', 'whoever started the run may not publish')
  app.identity.store.setMember(pid, starter.user.id, 'editor', null)
  const s2 = svc.scheduleDocument(ctx, { documentId: three, at: LATER() })
  assert.equal((await h.call('PUT', `${M}/ai/agents/${agent.id}`, { body: { enabled: false } })).status, 200)
  assert.equal(outcome(run(), s2.id).error, 'agent_off')
  for (const x of [s, s2]) await decide(sid(x.id), 'cancel')
})

test('an automation: its new credential counts, not the one it planned with; deleted, or its enabler lost the right, it waits', async () => {
  const p = await person('admin')
  const A = automations(app)
  const actx = { access: ctxOf(p.user.id).access, project: app.project(pid) }
  const one = await draft(), two = await draft(), three = await draft()
  const def = { id: 'plan-it', title: 'Plan it', trigger: { type: 'manual' }, steps: [{ id: 's', type: 'schedule.document', with: { id: 'x', at: '2099-01-01T00:00:00Z' } }] }
  A.save(actx as never, def as never); A.enable(actx as never, 'plan-it')
  const plan = (documentId: string) => {
    const row = A.store.automation(pid, 'plan-it')!
    const ctx = A.engine.runCtx({ id: 'run_x', projectId: pid, automationId: 'plan-it', dataset: 'production', depth: 0 }, row.runAs)
    return svc.scheduleDocument(ctx, { documentId, at: LATER() })
  }
  const s = plan(one)
  const before = A.store.automation(pid, 'plan-it')!.runAs
  A.enable(actx as never, 'plan-it') // a new credential
  assert.notEqual(A.store.automation(pid, 'plan-it')!.runAs, before)
  assert.deepEqual(outcome(run(), s.id), { id: s.id, ok: true })
  const s2 = plan(two)
  app.identity.store.setMember(pid, p.user.id, 'viewer', null)
  assert.equal(outcome(run(), s2.id).waiting, true)
  assert.equal((await task(sid(s2.id))).requestedBy.kind, 'automation')
  assert.equal((await task(sid(s2.id))).requestedBy.label, 'Plan it')
  app.identity.store.setMember(pid, p.user.id, 'admin', null)
  A.enable({ access: ctxOf(p.user.id).access, project: app.project(pid) } as never, 'plan-it')
  const s3 = plan(three)
  A.remove({ access: ctxOf(p.user.id).access, project: app.project(pid) } as never, 'plan-it')
  assert.equal(outcome(run(), s3.id).error, 'automation_off')
  for (const x of [s2, s3]) await decide(sid(x.id), 'cancel')
})

test('plans the server makes need nobody\'s right; plans from before the planner was kept go by who made them', async () => {
  const sys = svc.systemCtx(app.project(pid), ds())
  const own = await draft()
  const s = svc.scheduleDocument({ ...sys, access: { ...sys.access, author: 'system' } }, { documentId: own, at: LATER() })
  assert.deepEqual(outcome(run(), s.id), { id: s.id, ok: true })
  // Rows of an older version: no planner, a release without scheduled_by.
  const good = await person(), gone = await person()
  const a = await draft(), b = await draft(), c = await draft()
  const s1 = await schedule(a, as(good)), s2 = await schedule(b, as(gone))
  const r = await release([c], as(gone))
  app.admin.db.prepare('UPDATE document_schedules SET planner = NULL WHERE id IN (?, ?)').run(s1.id, s2.id)
  app.admin.db.prepare('UPDATE releases SET planner = NULL, scheduled_by = NULL, created_by = ? WHERE id = ?').run(gone.user.id, r)
  assert.equal((await h.call('DELETE', `${M}/members/${gone.user.id}`)).status, 200)
  const out = run()
  assert.deepEqual(outcome(out, s1.id), { id: s1.id, ok: true })
  assert.equal(outcome(out, s2.id).error, 'planner_removed')
  assert.equal(out.releases.find((x) => x.id === r)!.error, 'planner_removed')
  // An id nobody knows (a token deleted long ago) waits as well.
  const d = await draft()
  const s3 = await schedule(d, {})
  app.admin.db.prepare("UPDATE document_schedules SET planner = NULL, created_by = 'tok_deleted' WHERE id = ?").run(s3.id)
  assert.equal(outcome(run(), s3.id).error, 'credential_revoked')
  for (const x of [sid(s2.id), sid(s3.id), rid(r)]) assert.equal((await decide(x, 'cancel')).ok, true)
  assert.equal(svc.store.release(ds().id, r)!.state, 'active', 'a cancelled release stays open')
  assert.ok(svc.store.version(ds().id, r, c), 'with its documents')
})

test('several processes: one of them holds the plan back, records it and tells people', async () => {
  const p = await person()
  const id = await draft()
  const s = await schedule(id, as(p))
  await h.call('DELETE', `${M}/members/${p.user.id}`)
  const second = new ReleaseStore(app.admin.db)
  const row = second.dueSchedules(DUE().toISOString()).find((x) => x.id === s.id)!
  run()
  assert.equal(second.holdSchedule(row.id, { since: new Date().toISOString(), code: 'planner_removed' }), false, 'the other process comes too late')
  const events = (await h.call('GET', `${M}/activity?pageSize=100`)).json.events as { action: string; details: any; summary: string }[]
  const waits = events.filter((e) => e.action === 'schedule.waiting' && e.details.scheduleId === s.id)
  assert.equal(waits.length, 1)
  assert.match(waits[0].summary, /whoever planned it may not publish it/)
  await decide(sid(s.id), 'cancel')
})

test('who may decide: denials for a viewer, another type, tokens, agents and another project', async () => {
  const p = await person(), viewer = await person('viewer')
  const id = await draft()
  const s = await schedule(id, as(p))
  await h.call('DELETE', `${M}/members/${p.user.id}`)
  run()
  const T = sid(s.id)
  assert.equal((await task(T, as(viewer))).canDecide, false)
  for (const d of ['publish', 'cancel', 'reject']) assert.equal((await decide(T, d, as(viewer))).error.code, 'forbidden', d)
  const pages = await person('viewer')
  const role = app.identity.store.createRole(pid, { name: 'Pages only', permissions: ['content:read', 'content:write', 'content:publish'], types: { read: null, write: ['page'] } } as never)
  app.identity.store.setMember(pid, pages.user.id, 'viewer', role.id)
  assert.equal((await decide(T, 'publish', as(pages))).error.code, 'type_not_allowed')
  // A token with the right does not decide here: it uses its own tools, under its approvals.
  const secret = await h.token(['admin'])
  const no = await decide(T, 'publish', { token: secret })
  assert.equal(no.error.code, 'human_required')
  assert.match(no.error.hint, /reschedule_calendar_entry/)
  const mcp = await h.call('POST', `/mcp?project=${pid}&toolsets=all`, { token: secret, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'decide_task', arguments: { id: T, decision: 'publish' } } } })
  assert.match(mcp.text, /human_required/)
  const list = await h.call('POST', `/mcp?project=${pid}&toolsets=all`, { token: secret, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_schedules', arguments: { documentId: id } } } })
  assert.match(list.text, /planner_removed/)
  // Another project's admin.
  const other = app.admin.createProject({ name: 'Other', ownerId: viewer.user.id })
  const far = await h.call('POST', `/v1/projects/${other.id}/tasks/decide`, { ...as(viewer), body: { ids: [T], decision: 'publish' } })
  assert.equal(far.json.results[0].error.status ?? 404, 404)
  assert.equal(far.json.results[0].ok, false)
  assert.equal((await decide(T, 'approve')).error.code, 'bad_request')
  assert.equal(docs().has(id), false)
  assert.equal(svc.store.schedule(s.id)!.state, 'scheduled')
  await decide(T, 'cancel')
  assert.equal(svc.store.schedule(s.id)!.state, 'cancelled')
})

test('Publish now publishes the draft that was looked at; plan again makes whoever does it the planner', async () => {
  const p = await person(), next = await person()
  const id = await draft()
  const s = await schedule(id, as(p))
  await h.call('DELETE', `${M}/members/${p.user.id}`)
  run()
  const T = sid(s.id)
  const rev = (await task(T, as(next))).details.rev
  assert.equal((await act([{ actionType: 'sanity.action.document.edit', publishedId: id, patch: { set: { title: 'Changed meanwhile' } } }])).status, 200)
  const stale = await decide(T, 'publish', as(next), { revs: { [T]: rev } })
  assert.equal(stale.ok, false)
  assert.equal(stale.error.status, 409)
  assert.equal(docs().has(id), false)
  // Planned again by somebody who may publish it: it runs with their right.
  const moved = await h.call('POST', `${P}/calendar/production/reschedule`, { ...as(next), body: { entry: `schedule:${s.id}`, to: LATER() } })
  assert.equal(moved.status, 200, moved.text)
  const now = svc.store.schedule(s.id)!
  assert.deepEqual([now.waiting, now.plannedBy, now.createdBy], [null, next.user.id, p.user.id])
  assert.equal(await task(T), undefined)
  assert.deepEqual(outcome(run(), s.id), { id: s.id, ok: true })
  assert.equal(docs().get(id)!.title, 'Changed meanwhile')
  // Publish now, with the draft as it is, in the name of who decides.
  const two = await draft()
  const s2 = await schedule(two, as(next))
  await h.call('DELETE', `${M}/members/${next.user.id}`)
  run()
  const t2 = await task(sid(s2.id))
  const ok = await decide(sid(s2.id), 'publish', {}, { revs: { [sid(s2.id)]: t2.details.rev } })
  assert.equal(ok.ok, true, JSON.stringify(ok))
  assert.match(ok.task.outcome, /published now/)
  assert.ok(docs().has(two))
  assert.equal(svc.store.schedule(s2.id)!.state, 'done')
  // Deciding it twice: nothing waits any more.
  assert.equal((await decide(sid(s2.id), 'publish')).ok, false)
})

test('a release that waits is planned again with the schedule action or the calendar', async () => {
  const p = await person(), next = await person()
  const id = await draft()
  const r = await release([id], as(p))
  await h.call('DELETE', `${M}/members/${p.user.id}`)
  run()
  const viewer = await person('viewer')
  assert.equal((await act([{ actionType: 'sanity.action.release.schedule', releaseId: r, publishAt: LATER() }], as(viewer))).status, 403)
  const again = await act([{ actionType: 'sanity.action.release.schedule', releaseId: r, publishAt: LATER() }], as(next))
  assert.equal(again.status, 200, again.text)
  const now = svc.store.release(ds().id, r)!
  assert.deepEqual([now.waiting, now.scheduledBy, now.state], [null, next.user.id, 'scheduled'])
  assert.deepEqual(run().releases.find((x) => x.id === r), { id: r, ok: true })
})

test('the item changes while it waits: published another way it is done, deleted it is cancelled', async () => {
  const p = await person()
  const a = await draft(), b = await draft(), c = await draft()
  const live = await draft()
  assert.equal((await act([{ actionType: 'sanity.action.document.publish', publishedId: live }])).status, 200)
  const [sa, sb, sc, sd] = [await schedule(a, as(p)), await schedule(b, as(p)), await schedule(c, as(p)), await schedule(live, as(p), 'unpublish')]
  const r = await release([await draft()], as(p))
  await h.call('DELETE', `${M}/members/${p.user.id}`)
  run()
  assert.equal((await tasks()).length, 5)
  assert.equal((await act([{ actionType: 'sanity.action.document.publish', publishedId: a }])).status, 200)
  assert.equal((await act([{ actionType: 'sanity.action.document.delete', publishedId: b, includeDrafts: [`drafts.${b}`] }])).status, 200)
  assert.equal((await act([{ actionType: 'sanity.action.document.discard', draftId: `drafts.${c}` }])).status, 200)
  assert.equal((await act([{ actionType: 'sanity.action.document.unpublish', publishedId: live }])).status, 200)
  assert.equal((await act([{ actionType: 'sanity.action.release.publish', releaseId: r }])).status, 200)
  assert.deepEqual([sa, sb, sc, sd].map((s) => svc.store.schedule(s.id)!.state), ['done', 'cancelled', 'cancelled', 'done'])
  assert.deepEqual(await tasks(), [])
})

test('an embargo holds what waits back too: Publish now is refused until it ends', async () => {
  const p = await person()
  const id = await draft()
  const s = await schedule(id, as(p))
  await h.call('DELETE', `${M}/members/${p.user.id}`)
  assert.equal((await act([{ actionType: 'sanity.action.document.edit', publishedId: id, patch: { set: { embargo: new Date(Date.now() + 9 * 3600e3).toISOString() } } }])).status, 200)
  run()
  const no = await decide(sid(s.id), 'publish')
  assert.equal(no.error.code, 'embargoed')
  assert.ok(await task(sid(s.id)), 'it still waits')
  assert.equal(docs().has(id), false)
  await decide(sid(s.id), 'cancel')
})

test('the calendar and the lists say that it waits, and why', async () => {
  const p = await person()
  const id = await draft()
  const s = await schedule(id, as(p))
  await h.call('DELETE', `${M}/members/${p.user.id}`)
  run()
  const cal = (await h.call('GET', `${P}/calendar/production?status=waiting`)).json.entries as any[]
  assert.deepEqual(cal.map((e) => [e.id, e.status, e.waiting.code]), [[`schedule:${s.id}`, 'waiting', 'planner_removed']])
  assert.equal((await h.call('GET', `${P}/calendar/production?status=scheduled`)).json.entries.some((e: any) => e.id === `schedule:${s.id}`), false)
  const rel = (await h.call('GET', `${P}/releases/production/documents/${id}`)).json
  assert.equal(rel.schedules[0].waiting.message, 'Whoever planned this has no access to the project any more')
  assert.equal((await h.call('GET', `${P}/releases/production/membership`)).json.schedules[id][0].waiting, true)
  // The Trash: a project that was deleted and restored does not turn what waited into a failure.
  assert.equal(missedWork(app, { ...app.admin.project(pid)!, deletedAt: '2020-01-01T00:00:00.000Z' } as never, { now: DUE().getTime() }).items.some((x) => x.kind === 'schedule'), false)
  await decide(sid(s.id), 'cancel')
})

test('notices: everyone who may publish it hears once; a plan that waits again is news again; nobody may publish: the server\'s administrators', async () => {
  const p = await person(), publisher = await person(), viewer = await person('viewer')
  const id = await draft()
  await runInbox(app, Date.now(), { all: true }) // the first scan sets the mark
  await new Promise((r) => setTimeout(r, 5))
  const s = await schedule(id, as(p))
  await h.call('DELETE', `${M}/members/${p.user.id}`)
  run()
  const notes = (userId: string) => (app.admin.db.prepare("SELECT subject FROM inbox_notifications WHERE user_id = ? AND kind = 'review.waiting' AND dedupe_key LIKE ?").all(userId, `waiting:${sid(s.id)}%`) as { subject: string }[]).map((x) => JSON.parse(x.subject))
  await new Promise((r) => setTimeout(r, 5))
  await runInbox(app, Date.now(), { all: true })
  await runInbox(app, Date.now(), { all: true })
  assert.equal(notes(publisher.user.id).length, 1)
  assert.match(notes(publisher.user.id)[0].title, /^“Title .+” was not published as planned$/)
  assert.match(notes(publisher.user.id)[0].text, /Publish it now, plan it again or cancel it/)
  assert.equal(notes(viewer.user.id).length, 0)
  // Planned again by the publisher, who then leaves: the owner hears about the second wait too.
  const owner = app.admin.userByEmail('owner@sec.test')!
  assert.equal((await h.call('POST', `${P}/calendar/production/reschedule`, { ...as(publisher), body: { entry: `schedule:${s.id}`, to: LATER() } })).status, 200)
  await h.call('DELETE', `${M}/members/${publisher.user.id}`)
  run()
  await new Promise((r) => setTimeout(r, 5))
  await runInbox(app, Date.now(), { all: true })
  assert.equal(notes(owner.id).length, 2)
  // Nobody in the project may decide it: the instance admin does.
  const members = app.admin.members(pid)
  const admin = app.admin.createUser({ email: 'server@plan.test', name: 'Server admin', status: 'active', isInstanceAdmin: true } as never)
  for (const m of members) app.identity.store.setMember(pid, m.id, 'viewer', null)
  const oid = app.identity.orgs.ofProject(pid)
  for (const m of oid ? app.identity.orgs.members(oid) : []) app.admin.updateUser(m.userId, { status: 'disabled' })
  assert.ok(decidersOf(app, pid, sid(s.id)).some((u) => u.id === admin.id))
})
