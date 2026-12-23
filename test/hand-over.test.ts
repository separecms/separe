// TES-985: what somebody leaves in a project (GET …/hand-over) and handing it over to one person: planned publishing,
// `user` fields (as drafts, only when asked) and sole full access to restricted documents. Author documents and bylines
// never move, automations and agents are only listed, and nobody learns the title of what they may not read.
process.env.SEPARE_SECRET_KEY ??= 'hand-over-secret-0123456789abcdef'
import './all-modules.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { releases } from '../src/releases/service.ts'
import { automations } from '../src/automations/service.ts'
import { agents } from '../src/agent/index.ts'
import { credentialFromRef } from '../src/mcp/credential.ts'
import { leaves } from '../src/identity/handover.ts'
import { stmt } from '../src/store/sqlite/db.ts'

const h = await securityHarness()
test.after(() => { try { automations(h.app).engine.stop() } catch { /* stopped */ } h.cleanup() })
const { app, pid } = h
const P = `/p/${pid}/v1`, M = `/v1/projects/${pid}`
type Auth = { token?: string; cookie?: string; csrf?: string; anonymous?: boolean }
type Person = Awaited<ReturnType<typeof h.member>>
const svc = releases(app)
const docs = (d = 'production') => app.store.load(app.dataset(app.project(pid), d)) as Map<string, any>
const LATER = () => new Date(Date.now() + 3600e3).toISOString()
const as = (p: Person): Auth => ({ cookie: p.cookie, csrf: p.csrf })
const ownerId = () => app.admin.userByEmail('owner@sec.test')!.id
let n = 0
const ref = (id: string) => ({ _type: 'userRef', id })
async function doc(type: string, attributes: Record<string, unknown> = {}, o: { publish?: boolean; auth?: Auth; id?: string } = {}) {
  const id = o.id ?? `${type}-${++n}`
  const actions: unknown[] = [{ actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: type, title: `Title ${id}`, ...attributes } }]
  if (o.publish) actions.push({ actionType: 'sanity.action.document.publish', publishedId: id, draftId: `drafts.${id}` })
  const r = await h.call('POST', `${P}/data/actions/production`, { ...o.auth, body: { actions } })
  assert.equal(r.status, 200, r.text)
  return id
}
const schedule = async (id: string, auth: Auth) => {
  const r = await h.call('POST', `${P}/schedules/production`, { ...auth, body: { documentId: id, action: 'publish', at: LATER() } })
  assert.equal(r.status, 201, r.text)
  return r.json.id as string
}
async function release(ids: string[], auth: Auth) {
  const releaseId = `rel${++n}`
  const r = await h.call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.release.create', releaseId, metadata: { title: `Release ${releaseId}` } },
    ...ids.map((id) => ({ actionType: 'sanity.action.document.version.create', publishedId: id, versionId: `versions.${releaseId}.${id}`, baseId: `drafts.${id}` }))] } })
  assert.equal(r.status, 200, r.text)
  const s = await h.call('POST', `${P}/data/actions/production`, { ...auth, body: { actions: [{ actionType: 'sanity.action.release.schedule', releaseId, publishAt: LATER() }] } })
  assert.equal(s.status, 200, s.text)
  return releaseId
}
const restrict = async (id: string, auth: Auth = {}) => { const r = await h.call('PATCH', `${P}/access/production/${id}`, { ...auth, body: { restricted: true } }); assert.equal(r.status, 200, r.text) }
const list = async (uid: string, auth: Auth = {}) => {
  const r = await h.call('GET', `${M}/hand-over?users=${uid}`, auth)
  assert.equal(r.status, 200, r.text)
  return { ...r.json, one: r.json.projects[0].people[0] }
}
const over = (body: Record<string, unknown>, auth: Auth = {}) => h.call('POST', `${M}/hand-over`, { ...auth, body })
const plannerOf = (sid: string) => svc.store.schedulePlanner(svc.store.schedule(sid)!).id
let k = 0
const person = (role = 'editor') => h.member(`h${++k}@over.test`, role)
/** An editor who may publish pages only. */
async function pagesOnly() {
  const role = app.identity.store.createRole(pid, { name: `Pages ${++n}`, permissions: ['content:read', 'content:write', 'content:publish'], types: { read: null, write: ['page'] } } as never)
  const p = await person()
  app.identity.store.setMember(pid, p.user.id, 'viewer', role.id)
  return p
}

const SCHEMA = { types: [
  { name: 'author', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'account', type: 'user' }] },
  { name: 'step', type: 'object', fields: [{ name: 'label', type: 'string' }, { name: 'who', type: 'user' }] },
  { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'editor', type: 'user' }, { name: 'reviewers', type: 'user', multiple: true },
    { name: 'steps', type: 'array', of: [{ type: 'step' }] }, { name: 'byline', type: 'byline', to: [{ type: 'author' }] }] },
  { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'writer', type: 'reference', to: [{ type: 'author' }] }] },
  { name: 'memo', type: 'document', perDocumentVisibility: true, fields: [{ name: 'title', type: 'string' }, { name: 'editor', type: 'user' }] },
] }

test('setup', async () => {
  const r = await h.call('POST', `${M}/schema/deploy`, { body: { schema: SCHEMA } })
  assert.equal(r.status, 200, r.text)
})

test('somebody with nothing leaves an empty list, and an unknown id tells nothing', async () => {
  const p = await person()
  const l = await list(p.user.id)
  assert.equal(l.one.nothing, true)
  assert.equal(l.projects[0].canHandOver, true)
  assert.ok(l.candidates.some((c: any) => c.id === ownerId()))
  assert.ok(!l.candidates.some((c: any) => c.id === p.user.id), 'nobody takes over from themselves')
  const stranger = app.admin.createUser({ email: 'stranger@else.test', name: 'Stranger Else', status: 'active' } as never)
  const u = await list(stranger.id)
  assert.deepEqual([u.one.user.name, u.one.user.former, u.one.nothing], ['Former member', true, true])
  assert.equal(JSON.stringify(u).includes('else.test'), false)
})

test('the list: planned publishing, user fields at any depth, restricted documents, automations, author documents; notes are never in it', async () => {
  const p = await person()
  const uid = p.user.id
  const planned = await doc('post'), sid = await schedule(planned, as(p))
  const inRelease = await doc('post'), rid = await release([inRelease], as(p))
  const named = await doc('post', { editor: ref(uid), reviewers: [ref(uid), ref(ownerId())], steps: [{ _type: 'step', label: 'a', who: ref(uid) }] })
  const secret = await doc('memo'); await restrict(secret, as(p))
  const shared = await doc('memo'); await restrict(shared) // the owner's: not theirs
  const author = await doc('author', { account: ref(uid) }, { publish: true })
  await doc('post', { byline: [{ person: author, role: 'author' }] }); await doc('page', { writer: { _type: 'reference', _ref: author } })
  const note = await h.call('POST', `${P}/notes/production`, { ...as(p), body: { title: 'Private thoughts', body: [] } })
  const A = automations(app), access = app.identity.access({ kind: 'user', user: app.admin.userById(uid)! }, pid)
  const actx = { access: app.identity.access({ kind: 'user', user: app.admin.userById(ownerId())! }, pid), project: app.project(pid) }
  A.save(actx as never, { id: 'mine', title: 'Weekly check', trigger: { type: 'manual' }, steps: [{ id: 's', type: 'schedule.document', with: { id: 'x', at: '2099-01-01T00:00:00Z' } }] } as never)
  A.enable(actx as never, 'mine')
  stmt(app.admin.db, 'UPDATE automations SET enabled_by = ? WHERE id = ?').run(uid, 'mine')
  assert.ok(access)
  const l = (await list(uid)).one
  assert.equal(l.nothing, false)
  assert.deepEqual(l.planned.items.map((x: any) => [x.kind, x.id]).sort(), [['release', rid], ['schedule', sid]].sort())
  assert.deepEqual(l.documents, { total: 1, hidden: 0, items: [{ dataset: 'production', id: named, type: 'post', title: `Title ${named}`, fields: ['editor', 'reviewers', 'steps'] }] })
  assert.deepEqual(l.access.items.map((x: any) => x.id), [secret])
  assert.deepEqual(l.automations.items, [{ id: 'mine', title: 'Weekly check' }])
  assert.deepEqual(l.authors.items.map((x: any) => [x.id, x.credits]), [[author, 2]])
  assert.ok(note.status < 300 || note.status === 404, note.text)
  assert.equal(JSON.stringify(l).includes('Private thoughts'), false)
  assert.equal(JSON.stringify(l).includes(p.user.email), false, 'no email in the list')
})

test('what the caller may not read is a number, never a title; who sees the list at all', async () => {
  const p = await person(), viewer = await person('viewer')
  const secret = await doc('memo', { editor: ref(p.user.id), title: 'Merger plan' }); await restrict(secret, as(p))
  await schedule(secret, as(p))
  const l = (await list(p.user.id, as(viewer))).one
  assert.deepEqual([l.documents.total, l.documents.hidden, l.documents.items], [1, 1, []])
  assert.deepEqual([l.planned.total, l.planned.hidden, l.planned.items], [1, 1, []])
  assert.equal(l.access, null, 'who has access to restricted documents is for project admins')
  assert.equal(l.automations, null)
  assert.equal(JSON.stringify(l).includes('Merger plan'), false)
  assert.equal(JSON.stringify(l).includes(secret), false)
  const v = await list(p.user.id, as(viewer))
  assert.deepEqual([v.projects[0].canHandOver, v.candidates], [false, []])
  // Nobody else reads it: anonymous callers, somebody of another project.
  assert.equal((await h.call('GET', `${M}/hand-over?users=${p.user.id}`, { anonymous: true })).status, 401)
  const other = await h.call('POST', '/v1/projects', { body: { name: 'Other' } })
  const outsider = await h.member('out@over.test', 'editor', other.json.project.id)
  assert.ok([403, 404].includes((await h.call('GET', `${M}/hand-over?users=${p.user.id}`, as(outsider))).status))
  assert.equal((await h.call('GET', `${M}/hand-over`)).status, 400)
  // An agent of a person reads it within that person's rights, over MCP.
  const { token } = agents(app).credentials.createPersonal({ userId: viewer.user.id, label: 'Agent', scope: 'all' as never })
  const access = credentialFromRef(app, { kind: 'personal', id: token.id }, pid)!.access(pid)!
  const mine = leaves(app, access, p.user.id)
  assert.deepEqual([mine.documents.hidden, mine.documents.items, mine.access], [1, [], null])
})

test('only a project admin hands over; the target is somebody else, active, in the project', async () => {
  const p = await person(), q = await person(), editor = await person(), viewer = await person('viewer')
  const sid = await schedule(await doc('post'), as(p))
  for (const who of [editor, viewer, p]) assert.equal((await over({ from: p.user.id, to: q.user.id }, as(who))).status, 403)
  assert.equal((await h.call('DELETE', `${M}/members/${p.user.id}`, { ...as(editor), body: { handOver: { to: q.user.id } } })).status, 403)
  const stranger = app.admin.createUser({ email: 'nobody@else.test', name: 'Nobody', status: 'active' } as never)
  const off = await person(); app.admin.updateUser(off.user.id, { status: 'disabled' })
  for (const [to, reason] of [[p.user.id, 'same_person'], [stranger.id, 'not_member'], [off.user.id, 'not_member'], ['usr_missing', 'not_member']] as const) {
    const r = await over({ from: p.user.id, to })
    assert.deepEqual([r.status, r.json.error.code, r.json.error.details.reason], [400, 'hand_over_target', reason], to)
    // A removal with a wrong target removes nobody.
    assert.equal((await h.call('DELETE', `${M}/members/${p.user.id}`, { body: { handOver: { to } } })).status, 400)
  }
  assert.equal((await over({ from: p.user.id })).status, 400)
  assert.equal((await over({ from: p.user.id, to: q.user.id, documents: 'yes' })).status, 400)
  assert.ok(app.identity.store.grant(pid, p.user.id))
  assert.equal(plannerOf(sid), p.user.id)
  // An admin token is a machine: giving things to people is a person's decision for agents, and the API needs admin.
  assert.equal((await over({ from: p.user.id, to: q.user.id }, { token: await h.token(['content:read', 'content:write', 'content:publish']) })).status, 403)
})

test('a dry run changes nothing; then planned publishing moves only where the new person may publish, and it publishes with their right', async () => {
  const p = await person(), q = await pagesOnly()
  const page = await doc('page'), post = await doc('post')
  const s1 = await schedule(page, as(p)), s2 = await schedule(post, as(p))
  const named = await doc('post', { editor: ref(p.user.id) })
  const dry = await over({ from: p.user.id, to: q.user.id, dryRun: true })
  assert.equal(dry.status, 200, dry.text)
  const plan = dry.json.people[0]
  assert.deepEqual([dry.json.dryRun, plan.planned, plan.documents, plan.kept.map((x: any) => [x.kind, x.id, x.code])], [true, 1, 0, [['planned', s2, 'hand_over_not_allowed']]])
  assert.deepEqual([plannerOf(s1), plannerOf(s2)], [p.user.id, p.user.id])
  const real = await over({ from: p.user.id, to: q.user.id })
  assert.deepEqual([real.json.people[0].planned, plannerOf(s1), plannerOf(s2)], [1, q.user.id, p.user.id])
  assert.equal(docs().get(`drafts.${named}`).editor.id, p.user.id, 'user fields only when asked')
  // Again: nothing left that can move.
  assert.equal((await over({ from: p.user.id, to: q.user.id })).json.people[0].planned, 0)
  assert.equal((await h.call('DELETE', `${M}/members/${p.user.id}`)).status, 200)
  const ran = svc.runDue(new Date(Date.now() + 2 * 3600e3)).schedules
  assert.deepEqual(ran.find((x) => x.id === s1), { id: s1, ok: true })
  assert.equal(ran.find((x) => x.id === s2)?.waiting, true, 'what nobody took over waits for a person')
  assert.ok(docs().has(page)); assert.ok(!docs().has(post))
})

test('user fields: replaced in the draft only, once per list; author documents, bylines and what was published stay', async () => {
  const p = await person(), q = await person()
  const both = await doc('post', { reviewers: [ref(p.user.id), ref(q.user.id)], steps: [{ _type: 'step', label: 'a', who: ref(p.user.id) }] })
  const live = await doc('post', { editor: ref(p.user.id) }, { publish: true })
  const author = await doc('author', { account: ref(p.user.id) }, { publish: true })
  const credited = await doc('post', { byline: [{ person: author, role: 'author' }] })
  const r = await h.call('DELETE', `${M}/members/${p.user.id}`, { body: { handOver: { to: q.user.id, documents: true } } })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.handedOver[0].documents, 2)
  assert.equal(app.identity.store.grant(pid, p.user.id), undefined)
  const d = docs().get(`drafts.${both}`)
  assert.deepEqual(d.reviewers.map((x: any) => x.id), [q.user.id])
  assert.equal(d.steps[0].who.id, q.user.id)
  assert.equal(docs().get(live).editor.id, p.user.id, 'nothing is published')
  assert.equal(docs().get(`drafts.${live}`).editor.id, q.user.id)
  assert.equal(docs().get(author).account.id, p.user.id)
  assert.equal(docs().get(`drafts.${credited}`).byline[0].person._ref, author)
  // After the removal the list still answers, for what stayed.
  const l = (await list(p.user.id)).one
  assert.deepEqual([l.user.former, l.documents.total, l.authors.total], [true, 0, 1])
})

test('sole full access moves with the person who takes over, and lets them take over a restricted plan', async () => {
  const p = await person(), q = await person()
  const secret = await doc('memo'); await restrict(secret, as(p))
  const sid = await schedule(secret, as(p))
  assert.equal((await h.call('GET', `${P}/data/doc/production/${secret}`, as(q))).json.documents?.length ?? 0, 0)
  const dry = await over({ from: p.user.id, to: q.user.id, dryRun: true })
  assert.deepEqual([dry.json.people[0].access, dry.json.people[0].planned, dry.json.people[0].kept], [1, 1, []])
  assert.equal(app.sharing.rows(app.dataset(app.project(pid), 'production')).get(secret)!.people.has(q.user.id), false)
  const r = await over({ from: p.user.id, to: q.user.id })
  assert.deepEqual([r.json.people[0].access, r.json.people[0].planned, r.json.people[0].kept], [1, 1, []])
  assert.equal(app.sharing.rows(app.dataset(app.project(pid), 'production')).get(secret)!.people.get(q.user.id), 'full')
  assert.equal(plannerOf(sid), q.user.id)
  assert.equal((await list(p.user.id)).one.access.total, 0)
})

test('a removal that cannot happen hands over nothing; a bulk removal hands over for everybody', async () => {
  const p = await person(), p2 = await person(), q = await person()
  const s1 = await schedule(await doc('post'), as(p)), s2 = await schedule(await doc('post'), as(p2))
  const bad = await h.call('PATCH', `${M}/members`, { body: { userIds: [p.user.id, ownerId()], remove: true, handOver: { to: q.user.id } } })
  assert.equal(bad.status, 409, bad.text)
  assert.equal(plannerOf(s1), p.user.id)
  assert.equal((await h.call('PATCH', `${M}/members`, { body: { userIds: [p.user.id], role: 'viewer', handOver: { to: q.user.id } } })).status, 400)
  assert.equal((await h.call('PATCH', `${M}/members`, { body: { userIds: [p.user.id, q.user.id], remove: true, handOver: { to: q.user.id } } })).json.error.code, 'hand_over_target')
  const dry = await h.call('PATCH', `${M}/members`, { body: { userIds: [p.user.id, p2.user.id], remove: true, handOver: { to: q.user.id }, dryRun: true } })
  assert.deepEqual(dry.json.handedOver.map((x: any) => x.planned), [1, 1])
  assert.ok(app.identity.store.grant(pid, p.user.id))
  const r = await h.call('PATCH', `${M}/members`, { body: { userIds: [p.user.id, p2.user.id], remove: true, handOver: { to: q.user.id } } })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual([plannerOf(s1), plannerOf(s2)], [q.user.id, q.user.id])
  assert.equal(app.identity.store.grant(pid, p2.user.id), undefined)
  const events = (await h.call('GET', `${M}/activity?action=member.handed_over&limit=10`)).json
  assert.match(JSON.stringify(events), /Handed over what h\d+@over\.test had to h\d+@over\.test: 1 planned publish/)
})

test('an interrupted hand-over is finished by running it again: an error stops before the removal', async () => {
  const p = await person(), q = await person()
  const a = await doc('post', { editor: ref(p.user.id) }), b = await doc('post', { editor: ref(p.user.id) })
  const sid = await schedule(await doc('post'), as(p))
  const real = app.content.actions.bind(app.content)
  let calls = 0
  app.content.actions = ((...x: Parameters<typeof real>) => { if (++calls === 2) throw new Error('disk full'); return real(...x) }) as never
  const r = await h.call('DELETE', `${M}/members/${p.user.id}`, { body: { handOver: { to: q.user.id, documents: true } } })
  app.content.actions = real as never
  assert.equal(r.status, 500)
  assert.ok(app.identity.store.grant(pid, p.user.id), 'still a member')
  assert.equal(plannerOf(sid), p.user.id)
  const again = await h.call('DELETE', `${M}/members/${p.user.id}`, { body: { handOver: { to: q.user.id, documents: true } } })
  assert.equal(again.status, 200, again.text)
  assert.deepEqual([again.json.handedOver[0].documents, again.json.handedOver[0].planned], [1, 1])
  assert.deepEqual([a, b].map((id) => docs().get(`drafts.${id}`).editor.id), [q.user.id, q.user.id])
})

test('leaving an organization and deleting an account: every project, with the reasons where nothing moved', async () => {
  const p = await person(), q = await person()
  const oid = app.project(pid).organizationId!
  const s1 = await schedule(await doc('post'), as(p))
  const second = (await h.call('POST', '/v1/projects', { body: { name: 'Second', organizationId: oid } })).json.project.id
  app.identity.store.setMember(second, p.user.id, 'editor', null)
  const view = await h.call('GET', `/v1/organizations/${oid}/members/${p.user.id}/hand-over`)
  assert.equal(view.status, 200, view.text)
  assert.deepEqual(view.json.projects.map((x: any) => x.project.id).sort(), [pid, second].sort())
  assert.deepEqual(view.json.candidates.find((c: any) => c.id === q.user.id).projects, [pid])
  assert.equal((await h.call('GET', `/v1/organizations/${oid}/members/${p.user.id}/hand-over`, as(q))).status, 403)
  const mine = await h.call('GET', `/v1/organizations/${oid}/members/${p.user.id}/hand-over`, as(p))
  assert.deepEqual([mine.status, mine.json.projects[0].canHandOver, mine.json.candidates], [200, false, []])
  // A typing mistake removes nobody.
  assert.equal((await h.call('DELETE', `/v1/organizations/${oid}/members/${p.user.id}`, { body: { handOver: { to: 'usr_nobody' } } })).json.error.code, 'hand_over_target')
  assert.ok(app.identity.orgs.role(oid, p.user.id))
  const dry = await h.call('DELETE', `/v1/organizations/${oid}/members/${p.user.id}`, { body: { handOver: { to: q.user.id }, dryRun: true } })
  assert.equal(dry.json.handedOver.find((x: any) => x.project.id === second).skipped.code, 'hand_over_target')
  assert.ok(app.identity.orgs.role(oid, p.user.id))
  const r = await h.call('DELETE', `/v1/organizations/${oid}/members/${p.user.id}`, { body: { handOver: { to: q.user.id } } })
  assert.equal(r.status, 200, r.text)
  assert.ok(!app.identity.orgs.role(oid, p.user.id))
  assert.equal(app.identity.store.grant(pid, p.user.id), undefined)
  assert.equal(plannerOf(s1), q.user.id)
  // The account.
  const s2 = await schedule(await doc('post'), as(q))
  assert.equal((await h.call('GET', `/v1/instance/users/${q.user.id}/hand-over`, as(await person('admin')))).status, 403)
  const acc = await h.call('GET', `/v1/instance/users/${q.user.id}/hand-over`)
  assert.equal(acc.json.projects.find((x: any) => x.project.id === pid).people[0].planned.total, 2)
  const gone = await h.call('DELETE', `/v1/instance/users/${q.user.id}`, { body: { handOver: { to: ownerId() } } })
  assert.equal(gone.status, 200, gone.text)
  assert.equal(app.admin.userById(q.user.id), undefined)
  assert.deepEqual([plannerOf(s1), plannerOf(s2)], [ownerId(), ownerId()])
  // Leaving on one's own without handing over is always possible.
  const own = await person()
  assert.equal((await h.call('DELETE', `/v1/organizations/${oid}/members/${own.user.id}`, as(own))).status, 204)
})

test('an archived project: the removal works, the hand-over does not', async () => {
  const other = (await h.call('POST', '/v1/projects', { body: { name: 'Archive' } })).json.project.id
  const a = await h.member('arch1@over.test', 'editor', other), b = await h.member('arch2@over.test', 'editor', other)
  app.admin.setArchived(other, true)
  const r = await h.call('DELETE', `/v1/projects/${other}/members/${a.user.id}`, { body: { handOver: { to: b.user.id } } })
  assert.deepEqual([r.status, r.json.error.code], [409, 'project_archived'])
  assert.equal((await h.call('DELETE', `/v1/projects/${other}/members/${a.user.id}`)).status, 200)
})

test('a suspended organization: the removal works, the hand-over does not', async () => {
  const oid = (await h.call('POST', '/v1/organizations', { body: { name: 'Paused' } })).json.organization.id
  const other = (await h.call('POST', '/v1/projects', { body: { name: 'Paused site', organizationId: oid } })).json.project.id
  const a = await h.member('pause1@over.test', 'editor', other), b = await h.member('pause2@over.test', 'editor', other)
  assert.equal((await h.call('PATCH', `/v1/organizations/${oid}`, { body: { suspended: true } })).status, 200)
  const view = await h.call('GET', `/v1/projects/${other}/hand-over?users=${a.user.id}`)
  assert.deepEqual([view.json.projects[0].canHandOver, view.json.candidates], [false, []])
  const r = await h.call('DELETE', `/v1/projects/${other}/members/${a.user.id}`, { body: { handOver: { to: b.user.id } } })
  assert.deepEqual([r.status, r.json.error.code], [423, 'organization_suspended'])
  assert.equal((await h.call('DELETE', `/v1/projects/${other}/members/${a.user.id}`)).status, 200)
})

test('Set a field: replace one person with another in user fields, bylines and references', async () => {
  const p = await person(), q = await person()
  const jana = await doc('author', {}, { publish: true }), peter = await doc('author', {}, { publish: true })
  const one = await doc('post', { editor: ref(p.user.id), reviewers: [ref(p.user.id), ref(q.user.id)], byline: [{ person: jana, role: 'author' }, { person: peter, role: 'author' }, { person: jana, role: 'photos' }] })
  const none = await doc('post', { byline: [{ person: peter, role: 'author' }] })
  const page = await doc('page', { writer: { _type: 'reference', _ref: jana } })
  const bulk = (ids: string[], params: unknown, dryRun = false, auth: Auth = {}) => h.call('POST', `${P}/data/bulk/production`, { ...auth, body: { ids, action: 'setField', params, dryRun } })
  const dry = await bulk([one, none], { field: 'byline', replace: { from: jana, with: peter } }, true)
  assert.equal(dry.status, 200, dry.text)
  assert.deepEqual(dry.json.results.map((x: any) => [x.status, x.code]), [['ok', undefined], ['skipped', 'unchanged']])
  assert.deepEqual(dry.json.field.replace, { from: jana, with: peter })
  assert.equal(docs().get(`drafts.${one}`).byline.length, 3)
  await bulk([one], { field: 'byline', replace: { from: jana, with: peter } })
  assert.deepEqual(docs().get(`drafts.${one}`).byline.map((c: any) => [c.person._ref, c.role]), [[peter, 'author'], [peter, 'photos']])
  await bulk([one], { field: 'reviewers', replace: { from: p.user.id, with: q.user.id } })
  assert.deepEqual(docs().get(`drafts.${one}`).reviewers.map((x: any) => x.id), [q.user.id])
  await bulk([one], { field: 'editor', replace: { from: p.user.id, with: null } })
  assert.equal(docs().get(`drafts.${one}`).editor, undefined)
  await bulk([page], { field: 'writer', replace: { from: jana, with: peter } })
  assert.equal(docs().get(`drafts.${page}`).writer._ref, peter)
  // A value works for both types too.
  assert.equal((await bulk([none], { field: 'editor', value: ref(q.user.id) })).json.ok, 1)
  assert.equal((await bulk([none], { field: 'byline', value: [{ person: jana, role: 'author' }] })).json.ok, 1)
  assert.equal(docs().get(`drafts.${none}`).byline[0].person._ref, jana)
  // Mistakes in the request, and people outside the project.
  for (const params of [{ field: 'title', replace: { from: 'a', with: 'b' } }, { field: 'editor', replace: { from: p.user.id, with: 'usr_missing' } }, { field: 'editor', replace: { from: p.user.id } },
    { field: 'editor', replace: { from: p.user.id, with: p.user.id } }, { field: 'editor', value: null, replace: { from: p.user.id, with: null } }]) assert.equal((await bulk([one], params)).status, 400, JSON.stringify(params))
  for (const bad of ['author-missing', none]) assert.equal((await bulk([one], { field: 'byline', replace: { from: peter, with: bad } }, true)).status, 400, bad)
  assert.equal((await bulk([one], { field: 'byline', replace: { from: peter, with: jana } }, true, as(await person('viewer')))).status, 403)
})
