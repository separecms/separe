// TES-890: one approval policy at three levels (src/inbox/rules.ts).
//   - the rules of the server, the organization and the project hold together; a level below only adds. Who may read and
//     change each level (the denials), and agents: never (studio_only)
//   - `hold`: an agent's call a rule covers waits whatever its own policy says; every way to publish is covered, and a
//     call that does not name its type or dataset does not slip past a rule for one
//   - a rule of the organization never counts a role a project can create or name
//   - approvals: given for what the person saw, only while they may still approve; a changed rule lets nothing through by itself
//   - outside projects: several approvers, and approval_unavailable when there are too few
import './all-modules.ts'
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { securityHarness } from './security-helpers.ts'
import { decideTask } from './task-helpers.ts'
import { agents } from '../src/agent/index.ts'
import { agentRunTools } from '../src/mcp/server.ts'
import { judgeCall } from '../src/ai/runtime/decide.ts'
import { stmt } from '../src/store/sqlite/db.ts'
import { nowIso } from '../src/lib/ids.ts'
import { holdingRules, projectPlace, rulesAt } from '../src/inbox/rules.ts'
import { inboxCounts, inboxList } from '../src/inbox/service.ts'

const h = await securityHarness()
const { app, call, pid } = h
after(() => h.cleanup())
type Who = { cookie: string; csrf: string; user: { id: string } }
const as = (w: Who) => ({ cookie: w.cookie, csrf: w.csrf })
const oid = app.admin.project(pid)!.organizationId
const T = `/v1/projects/${pid}/tasks`
const AT = { project: `/v1/projects/${pid}/approval-rules`, organization: `/v1/organizations/${oid}/approval-rules`, instance: '/v1/instance/approval-rules' }
const put = async (level: keyof typeof AT, rules: unknown[], o: object = {}) => call('PUT', AT[level], { body: { rules }, ...o })
const set = async (level: keyof typeof AT, rules: unknown[]) => { const r = await put(level, rules); assert.equal(r.status, 200, r.text); return r }
const clear = async () => { for (const l of ['project', 'organization', 'instance'] as const) await set(l, []) }
const rpc = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = (await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })).json.result
  const data = JSON.parse(r.content[0].text)
  return { data, error: r.isError ? data.error ?? data : null }
}
const published = (id: string) => app.store.load(app.dataset(app.project(pid), 'production')).has(id)
let agent = ''
let admin: Who, editor: Who, orgAdmin: Who

before(async () => {
  const schema = { types: ['post', 'page'].map((name) => ({ name, type: 'document', fields: [{ name: 'title', type: 'string' }] })) }
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema } })).status, 200)
  agent = await h.token(['content:read', 'content:write', 'content:publish'])
  admin = await h.member('admin@levels.test', 'admin') as Who
  editor = await h.member('editor@levels.test', 'editor') as Who
  orgAdmin = await h.member('org@levels.test', 'viewer') as Who
  app.identity.orgs.setMember(oid, orgAdmin.user.id, 'administrator')
})

test('who reads and changes the rules of each level', async () => {
  const two = [{ id: 'two', actions: ['publish'], count: 2 }]
  for (const [level, who, get, write] of [['organization', admin, 403, 403], ['organization', editor, 403, 403], ['instance', admin, 403, 403], ['instance', orgAdmin, 403, 403], ['project', editor, 200, 403]] as const) {
    assert.equal((await call('GET', AT[level], as(who))).status, get, `${level} read`)
    assert.equal((await put(level, two, as(who))).status, write, `${level} write`)
  }
  for (const level of ['organization', 'instance'] as const) assert.equal((await call('GET', AT[level], { anonymous: true })).status, 401)
  assert.equal((await put('organization', two, as(orgAdmin))).status, 200)
  // An agent of the server's owner changes none of them.
  const { secret } = agents(app).credentials.createPersonal({ userId: app.admin.userByEmail('owner@sec.test')!.id, label: 'Owner agent', scope: 'instance' })
  for (const args of [{ project: pid, section: 'approvals', value: { rules: [] } }, { scope: 'organization', organizationId: oid, section: 'approvals', value: { rules: [] }, confirm: true }, { scope: 'instance', section: 'approvals', value: { rules: [] }, confirm: true }]) {
    const r = await rpc(secret, 'update_settings', args)
    assert.equal(r.error?.code, 'studio_only', JSON.stringify(r.data))
  }
  await clear()
})

test('the levels add up: a project cannot weaken a rule of its organization or the server', async () => {
  await set('instance', [{ id: 'floor', actions: ['publish'], count: 2 }])
  await set('organization', [{ id: 'floor', actions: ['publish'], approvers: { roles: ['organization:administrator', 'admin'] } }])
  await set('project', [{ id: 'floor', actions: ['publish'], count: 1, approvers: { roles: ['editor', 'admin', 'viewer'] } }])
  const seen = (await call('GET', AT.project)).json
  assert.deepEqual(seen.inherited.map((r: any) => `${r.level}:${r.id}`), ['instance:floor', 'organization:floor'], 'each rule says where it comes from')
  assert.deepEqual(rulesAt(app, projectPlace(pid)).map((r) => r.level), ['instance', 'organization', 'project'])
  await rpc(agent, 'create_document', { type: 'post', id: 'l1', attributes: { title: 'One' } })
  const id = 'review:production:l1'
  const t = (await call('GET', `${T}/${encodeURIComponent(id)}`, as(admin))).json.task
  assert.equal(t.publish.approval.need, 2)
  assert.deepEqual(t.publish.approval.rules, ['instance:floor', 'organization:floor', 'floor'])
  // The project's rule names the editor; the organization's does not.
  assert.equal((await decideTask(call, T, id, { body: { decision: 'publish' }, ...as(editor) })).json.error.code, 'approval_rule_forbids')
  assert.equal((await decideTask(call, T, id, { body: { decision: 'publish' }, ...as(admin) })).json.task.status, 'open')
  assert.equal(published('l1'), false)
  // A looser rule lets nothing through by itself: a person still decides.
  await clear()
  assert.equal((await call('GET', `${T}/${encodeURIComponent(id)}`)).json.task.status, 'open')
  assert.equal(published('l1'), false)
  assert.equal((await decideTask(call, T, id, { body: { decision: 'publish' } })).json.task.status, 'approved')
})

test('an approval counts only while its giver may still approve, and for the draft they saw', async () => {
  await set('organization', [{ id: 'two', actions: ['publish'], count: 2 }])
  const ed2 = await h.member('second@levels.test', 'editor') as Who
  const id = 'review:production:l2'
  const by = async () => (await call('GET', `${T}/${encodeURIComponent(id)}`)).json.task.publish.approval.by.length
  await rpc(agent, 'create_document', { type: 'post', id: 'l2', attributes: { title: 'Two' } })
  await decideTask(call, T, id, { body: { decision: 'publish' }, ...as(ed2) })
  assert.equal(await by(), 1)
  await rpc(agent, 'edit_document', { id: 'l2', set: { title: 'Two, changed' } })
  assert.equal(await by(), 0, 'the draft changed: its approvals are gone')
  await decideTask(call, T, id, { body: { decision: 'publish' }, ...as(ed2) })
  assert.equal(await by(), 1)
  stmt(app.admin.db, "UPDATE memberships SET role = 'viewer' WHERE user_id = ? AND project_id = ?").run(ed2.user.id, pid)
  assert.equal(await by(), 0, 'a viewer may not publish, so their approval does not count')
  assert.equal((await decideTask(call, T, id, { body: { decision: 'publish' } })).json.task.status, 'open')
  assert.equal(published('l2'), false)
  await clear()
})

test('a rule of the organization names people and roles no project can make', async () => {
  const own = (await call('POST', `/v1/projects/${pid}/roles`, { body: { name: 'Legal', permissions: ['content:read', 'content:write', 'content:publish'], currentPassword: 'owner-password-1' } }))
  assert.ok(own.status < 300, own.text)
  const legal = app.identity.store.createOrgRole(oid, { name: 'Legal', permissions: ['content:read', 'content:write', 'content:publish'] })
  const bad = await put('organization', [{ id: 'legal', actions: ['publish'], approvers: { roles: ['Legal'] } }])
  assert.equal(bad.json.error.code, 'invalid_approval_rules', 'a name is not enough')
  assert.equal((await put('instance', [{ id: 'legal', approvers: { roles: [legal.id] } }])).status, 400, 'the server does not know an organization\'s roles')
  assert.equal((await call('PUT', AT.organization, { body: { rules: [], remindAfterHours: 3 } })).status, 400)
  await set('organization', [{ id: 'legal', actions: ['publish'], approvers: { roles: [legal.id] } }])
  const projectRole = app.identity.store.roles(pid).find((r) => r.name === 'Legal')!
  const spoof = await h.member('spoof@levels.test', projectRole.id) as Who
  const real = await h.member('legal@levels.test', legal.id) as Who
  await rpc(agent, 'create_document', { type: 'post', id: 'l3', attributes: { title: 'Three' } })
  assert.equal((await decideTask(call, T, 'review:production:l3', { body: { decision: 'publish' }, ...as(spoof) })).json.error.code, 'approval_rule_forbids')
  assert.equal((await decideTask(call, T, 'review:production:l3', { body: { decision: 'publish' }, ...as(real) })).json.task.status, 'approved')
  await clear()
})

test('hold: an agent\'s call waits because a rule says so, on every way to publish', async () => {
  await rpc(agent, 'create_document', { type: 'post', id: 'h1', attributes: { title: 'Hold me' } })
  await set('organization', [{ id: 'posts', actions: ['publish'], types: ['post'], datasets: ['production'], hold: true }])
  const ways: [string, Record<string, unknown>][] = [
    ['publish', { ids: ['h1'] }], ['run_document_actions', { actions: [{ actionType: 'sanity.action.document.publish', publishedId: 'h1', draftId: 'drafts.h1' }] }], ['decide_task', { id: 'review:production:h1', decision: 'publish' }],
    ['schedule_document', { documentId: 'h1', at: '2031-01-02T09:00:00Z' }],
    ['call_api', { method: 'POST', path: `/p/${pid}/v1/data/actions/production`, body: { actions: [{ actionType: 'sanity.action.document.publish', publishedId: 'h1', draftId: 'drafts.h1' }] } }],
  ]
  let held = ''
  for (const [name, args] of ways) {
    const r = await rpc(agent, name, args)
    assert.equal(r.data.status, 'approval_required', `${name}: ${JSON.stringify(r.data).slice(0, 300)}`)
    held ||= `call:${r.data.approval.id}`
  }
  assert.equal(published('h1'), false)
  // A publish of another type is not covered, whatever else the call says; one that hides a post in the list is.
  await rpc(agent, 'create_document', { type: 'page', id: 'p1', attributes: { title: 'Page' } })
  assert.equal((await rpc(agent, 'publish', { ids: ['p1'] })).data.status, undefined)
  assert.equal(published('p1'), true)
  for (const args of [{ ids: ['p1', 'h1'] }, { ids: ['p1', 'unknown'] }]) assert.equal((await rpc(agent, 'publish', args)).data.status, 'approval_required', JSON.stringify(args))
  assert.equal((await rpc(agent, 'run_document_actions', { actions: [{ actionType: 'sanity.action.document.publish', publishedId: 'p1', draftId: 'drafts.p1' }, { actionType: 'sanity.action.release.publish', releaseId: 'r' }] })).data.status, 'approval_required')
  // Reading, drafts and a dry run go through; a person's own publish is not held.
  assert.ok(!(await rpc(agent, 'get_document', { id: 'h1' })).error)
  assert.equal((await rpc(agent, 'create_document', { type: 'post', id: 'h2', attributes: { title: 'Draft' } })).data.status, undefined)
  assert.deepEqual(holdingRules(app, projectPlace(pid), 'person', { name: 'publish', group: 'content.publish', readOnly: false }, { boundary: true, policy: { requireApproval: ['*'] } }), [])
  assert.deepEqual(holdingRules(app, projectPlace(pid), 'agent', { name: 'publish', group: 'content.publish', readOnly: false, args: { ids: ['h1'] } }, { boundary: false }), [{ by: 'rule', rule: 'organization:posts' }])
  // The agent never lets its own call through; a person does.
  assert.equal((await decideTask(call, T, held, { token: agent, body: { decision: 'approve' } })).status, 403)
  // Switching the rule off does not release what waits.
  await clear()
  assert.equal(published('h1'), false)
  assert.equal((await call('GET', `${T}/${encodeURIComponent(held)}`)).json.task.status, 'open')
  assert.equal((await decideTask(call, T, held, { body: { decision: 'approve' } })).json.task.status, 'approved')
  assert.equal(published('h1'), true)
  // AI agents' runs ask the same evaluator.
  const project = app.project(pid)
  const acc = app.identity.userAccess(pid, app.admin.userByEmail('owner@sec.test')!)!
  const tool = agentRunTools(app, project, acc, { toolsets: ['content'] }).find((t) => t.name === 'publish')!
  const judge = () => judgeCall(app, tool, { ids: ['h1'] }, { projectId: pid, autonomy: 'auto' }, () => true).decision
  assert.equal(judge().kind, 'run')
  await set('project', [{ id: 'hold', actions: ['publish'], hold: true }])
  assert.deepEqual(judge(), { kind: 'approval', floor: null })
  await clear()
})

test('hold: one decision on drafts of two datasets does not pass a rule for one of them', async () => {
  await set('project', [{ id: 'staging', actions: ['publish'], datasets: ['staging'], hold: true }])
  const why = (ids: string[]) => holdingRules(app, projectPlace(pid), 'agent', { name: 'decide_task', group: 'content.publish', readOnly: false, args: { ids, decision: 'publish' } }, { boundary: false }).length
  assert.equal(why(['review:production:h1']), 0)
  assert.equal(why(['review:staging:h1']), 1)
  assert.equal(why(['review:production:h1', 'review:staging:h1']), 1, 'the call names two datasets')
  assert.equal(why(['review:staging:h1', 'step:x']), 1, 'an id that names no dataset')
  await clear()
})

test('hold: a schema change is covered by a rule for its type or for any dataset', async () => {
  const covers = (rule: object, name: string, args: object) => set('project', [{ id: 'schema', actions: ['schema'], hold: true, ...rule }]).then(() =>
    holdingRules(app, projectPlace(pid), 'agent', { name, group: 'schema', readOnly: false, args: args as Record<string, unknown> }, { boundary: false }).length === 1)
  const post = { types: ['post'] }
  assert.equal(await covers(post, 'upsert_type', { definition: { name: 'post', type: 'document', fields: [] } }), true)
  assert.equal(await covers(post, 'upsert_type', { types: [{ name: 'page' }, { name: 'post' }] }), true)
  assert.equal(await covers(post, 'upsert_type', { definition: { name: 'page' } }), false)
  assert.equal(await covers(post, 'delete_type', { name: 'post' }), true)
  assert.equal(await covers(post, 'call_api', { method: 'PATCH', path: `/v1/projects/${pid}/schema` }), true, 'a call that names no type')
  assert.equal(await covers({ datasets: ['staging'] }, 'delete_type', { name: 'post' }), true, 'every dataset shares the schema')
  await clear()
})

test('outside projects: a rule of the server asks for two people; too few of them refuse the call', async () => {
  const ownerId = app.admin.userByEmail('owner@sec.test')!.id
  const { secret } = agents(app).credentials.createPersonal({ userId: ownerId, label: 'Server agent', scope: 'instance' })
  await set('instance', [{ id: 'two', count: 2, hold: true, kinds: ['tool_call'] }])
  const none = await rpc(secret, 'create_organization', { name: 'Nope' })
  assert.equal(none.error?.code, 'approval_unavailable', JSON.stringify(none.data))
  assert.deepEqual([none.error.details.need, none.error.details.have], [2, 1])
  stmt(app.admin.db, 'UPDATE users SET is_instance_admin = 1 WHERE id = ?').run(admin.user.id)
  const r = await rpc(secret, 'create_organization', { name: 'Two agree' })
  assert.equal(r.data.status, 'approval_required', JSON.stringify(r.data))
  const id = `call:${r.data.approval.id}`
  // Needs you of every project of a person who may decide it, and of nobody else; an agent of theirs does not see it.
  const user = app.admin.userById(ownerId)!
  const mine = app.identity.access({ kind: 'user', user } as never, pid)
  assert.ok(inboxList(app, mine).items.some((x) => x.id === id && x.outside && x.path.startsWith('/inbox?task=')))
  assert.equal(inboxCounts(app, mine).outside, 1)
  assert.equal(inboxCounts(app, app.identity.access({ kind: 'user', user: app.admin.userById(orgAdmin.user.id)! } as never, pid)).outside, 0)
  assert.equal(inboxCounts(app, app.identity.access({ kind: 'user', user, seeAs: { by: user } } as never, pid)).outside, 0)
  const decide = (o: object = {}, decision = 'approve') => call('POST', `/v1/inbox/tasks/${id}/decide`, { body: { decision }, ...o })
  assert.equal((await decide(as(orgAdmin))).status, 404)
  const first = await decide()
  assert.equal(first.json.task.status, 'open', first.text)
  assert.equal(first.json.task.approval.by.length, 1)
  assert.equal((await decide()).json.error.code, 'already_approved')
  assert.ok(!app.identity.orgs.list().some((o) => o.name === 'Two agree'))
  assert.equal((await decide(as(admin))).json.task.status, 'approved')
  assert.ok(app.identity.orgs.list().some((o) => o.name === 'Two agree'))
  await clear()
})

test('the upgrade: approvals of a text edited since are asked again, the others stay', () => {
  const row = (task: string, at: string) => stmt(app.admin.db, 'INSERT INTO task_approvals (project_id, task_id, user_id, rule_id, comment, created_at) VALUES (?,?,?,?,?,?)').run(pid, task, admin.user.id, 'two', null, at)
  const ins = (id: string, at: string) => stmt(app.admin.db, `INSERT INTO ai_instructions (id, slug, level, scope_id, project_id, title, description, body, activation, enabled, status, origin, version, created_at, updated_at)
    VALUES (?, ?, 'project', ?, ?, 'T', '', 'B', 'always', 1, 'pending', 'agent', 1, ?, ?)`).run(id, id.replace('_', '-'), pid, pid, at, at)
  ins('ins_edited', '2026-12-02T00:00:00.000Z'); ins('ins_same', '2026-12-01T00:00:00.000Z')
  row('aiinstr:ins_edited', '2026-12-01T12:00:00.000Z'); row('aiinstr:ins_same', '2026-12-01T12:00:00.000Z'); row('review:production:x#publish', nowIso())
  const sql = readFileSync(join(import.meta.dirname, '../src/store/sqlite/migrations/110_agent_call_approvals.sql'), 'utf8')
  app.admin.db.exec(sql.slice(sql.indexOf('DELETE FROM task_approvals')))
  assert.deepEqual((stmt(app.admin.db, "SELECT task_id FROM task_approvals WHERE rule_id = 'two' ORDER BY task_id").all() as { task_id: string }[]).map((r) => r.task_id), ['aiinstr:ins_same', 'review:production:x#publish'])
})
