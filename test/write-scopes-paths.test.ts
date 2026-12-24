// TES-583: write scopes on the ways to change content other than one mutate call: MCP tools, bulk, releases, schedules
// and who planned them, the Trash, imports, AI proposals, sharing, form submissions, files, linked credentials. The rules
// themselves are in test/write-scopes.test.ts.
import './all-modules.ts'
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { securityHarness, type Res } from './security-helpers.ts'
import { MODULES, setInstanceModules } from '../src/modules.ts'
import { releases } from '../src/releases/service.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import { SepareError } from '../src/lib/errors.ts'
import type { Ctx } from '../src/content/types.ts'
import type { Doc } from '../src/query/index.ts'
import type { PreparedWrite } from '../src/store/types.ts'

const h = await securityHarness()
const { app, call, pid } = h
after(() => h.cleanup())
const P = `/v1/projects/${pid}`
const A = `/p/${pid}/v1`

const TYPES = [
  { name: 'office', type: 'document', fields: [{ name: 'name', type: 'string' }] },
  { name: 'listing', type: 'document', fields: [
    { name: 'title', type: 'string' }, { name: 'price', type: 'number' }, { name: 'summary', type: 'text' }, { name: 'photo', type: 'image' },
    { name: 'office', type: 'reference', to: [{ type: 'office' }] },
  ] },
  { name: 'page', type: 'document', tree: {}, perDocumentVisibility: true, fields: [{ name: 'title', type: 'string' }, { name: 'team', type: 'string' }] },
  { name: 'lead', type: 'document', visibility: 'private', form: { enabled: true }, fields: [{ name: 'email', type: 'string' }, { name: 'team', type: 'string' }] },
]
const NORTH = 'office._ref == "office-north"'
const EDITOR = ['content:read', 'content:write', 'content:publish', 'assets:write']
const office = (id: string) => ({ _type: 'reference', _ref: id })

let n = 0
type Auth = { cookie?: string; csrf?: string; token?: string }
const person = async (writeScope: unknown, permissions = EDITOR) => {
  const r = await call('POST', `${P}/roles`, { body: { name: `Path ${++n}`, permissions, writeScope, types: { read: ['*', 'lead'], write: null } } })
  assert.equal(r.status, 201, r.text)
  const m = await h.member(`path${n}@ws.test`, r.json.role.id)
  return { cookie: m.cookie, csrf: m.csrf, user: m.user, role: r.json.role.id as string }
}
const auth = (a: Auth | null): Auth => (a?.token ? { token: a.token } : a ? { cookie: a.cookie, csrf: a.csrf } : {})
const send = (a: Auth | null, method: string, path: string, body?: unknown) => call(method, path, { ...auth(a), ...(body === undefined ? {} : { body }) })
const mutate = (a: Auth | null, mutations: unknown[]) => send(a, 'POST', `${A}/data/mutate/production`, { mutations })
const act = (a: Auth | null, actions: unknown[]) => send(a, 'POST', `${A}/data/actions/production`, { actions })
const edit = (id: string, set: Record<string, unknown>) => ({ actionType: 'sanity.action.document.edit', publishedId: id, patch: { set } })
const ds = () => app.admin.dataset(pid, 'production')!
const raw = (id: string) => app.store.load(ds()).get(id) as Record<string, any> | undefined
const ok = (r: Res, what = '') => { assert.ok(r.status < 300, `${what} ${r.status} ${r.text}`); return r.json }
const CODES = ['document_out_of_scope', 'field_not_writable', 'publish_out_of_scope']
const refused = (r: Res, code: string, what = '') => { assert.equal(r.status, 403, `${what} ${r.status} ${r.text}`); assert.equal(r.json.error.code, code, `${what} ${r.text}`); return r.json.error }
const tool = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { ...args, confirm: true } } } })
  assert.ok(r.json.result, r.text)
  return { isError: !!r.json.result.isError, data: JSON.parse(r.json.result.content[0].text) }
}
const seed = async (id: string, extra: Record<string, unknown> = {}) => { ok(await mutate(null, [{ createOrReplace: { _id: id, _type: 'listing', title: id, price: 1, office: office('office-north'), ...extra } }])) }

before(async () => {
  setInstanceModules(app, Object.fromEntries(MODULES.map((m) => [m, true])))
  ok(await call('POST', `${P}/schema/deploy`, { body: { schema: { types: TYPES } } }))
  ok(await mutate(null, [{ create: { _id: 'office-north', _type: 'office', name: 'North' } }, { create: { _id: 'office-south', _type: 'office', name: 'South' } }]))
  await seed('n1'); await seed('n2'); await seed('s1', { office: office('office-south') })
})

// ---------------------------------------------------------------- agents and bulk
test('MCP tools: an agent with a limited token', async () => {
  const token = await h.token(EDITOR, { writeScope: { filter: NORTH, fields: ['title', 'summary'] } })
  assert.equal((await tool(token, 'edit_document', { id: 'n1', set: { title: 'By agent' } })).isError, false)
  for (const [name, args] of [
    ['edit_document', { id: 'n1', set: { price: 9 } }], ['edit_document', { id: 's1', set: { title: 'x' } }], ['unpublish', { ids: ['s1'] }], ['delete_document', { ids: ['n1'] }], ['run_document_actions', { actions: [edit('s1', { title: 'x' })] }],
    ['create_document', { type: 'listing', attributes: { title: 'x', office: office('office-north') } }], ['mutate', { mutations: [{ patch: { id: 's1', set: { title: 'x' } } }] }],
  ] as const) {
    const r = await tool(token, name, args)
    assert.ok(r.isError && CODES.includes(r.data.error.code), `${name} ${JSON.stringify(r.data).slice(0, 300)}`)
    assert.ok(r.data.error.hint, name)
  }
  ok(await act(null, [{ actionType: 'sanity.action.document.discard', draftId: 'drafts.n1' }]))
  // The agent is told its limits before it tries.
  const seen = await tool(token, 'get_project_context', {})
  assert.deepEqual(seen.data.scope.writeScopes, [{ filter: NORTH, fields: ['title', 'summary'], locales: null }])
  assert.ok(JSON.stringify((await tool(token, 'whoami', {})).data).includes('writeScopes'))
})

test('bulk: documents outside the limit are skipped with the reason, the others change', async () => {
  const p = await person({ filter: NORTH })
  const r = ok(await send(p, 'POST', `${A}/data/bulk/production`, { ids: ['n1', 's1'], action: 'setField', params: { field: 'summary', value: 'bulk' } }))
  const by = Object.fromEntries(r.results.map((x: any) => [x.id, x]))
  assert.equal(r.ok, 1, JSON.stringify(r)); assert.ok(JSON.stringify(by.s1).includes('document_out_of_scope'), JSON.stringify(by.s1))
  assert.equal(raw('drafts.s1'), undefined)
  for (const action of ['publish', 'unpublish', 'trash']) {
    const b = ok(await send(p, 'POST', `${A}/data/bulk/production`, { ids: ['s1'], action }))
    assert.equal(b.ok, 0, `${action} ${JSON.stringify(b)}`)
  }
  assert.ok(raw('s1'))
  ok(await act(null, [{ actionType: 'sanity.action.document.discard', draftId: 'drafts.n1' }]))
})

test('upsert writes through the same check', async () => {
  const p = await person({ filter: NORTH })
  const r = await send(p, 'POST', `${A}/data/upsert/production`, { type: 'listing', match: 'title', documents: [{ title: 's1', summary: 'x' }] })
  assert.ok(!raw('drafts.s1') && raw('s1')!.summary === undefined, r.text)
})

// ---------------------------------------------------------------- releases
const release = async (a: Auth | null = null, id = `r${++n}`) => { ok(await act(a, [{ actionType: 'sanity.action.release.create', releaseId: id, metadata: { title: id, releaseType: 'asap' } }])); return id }
const version = (a: Auth | null, rel: string, id: string, input: Record<string, unknown>) => {
  const vid = `versions.${rel}.${id}`
  return act(a, [input.unpublish ? { actionType: 'sanity.action.document.version.unpublish', publishedId: id, versionId: vid }
    : input.discard ? { actionType: 'sanity.action.document.version.discard', versionId: vid }
    : input.document ? { actionType: 'sanity.action.document.version.replace', document: { ...(input.document as object), _id: vid } }
    : { actionType: 'sanity.action.document.edit', publishedId: id, versionId: vid, patch: { set: input.set } }])
}
const publishRelease = (a: Auth | null, id: string) => act(a, [{ actionType: 'sanity.action.release.publish', releaseId: id }])

test('releases: a version is a change like any other, by document', async () => {
  const p = await person({ filter: NORTH })
  const rel = await release()
  refused(await version(p, rel, 's1', { set: { title: 'x' } }), 'document_out_of_scope', 'a version of a foreign document')
  refused(await version(p, rel, 's1', { document: { _type: 'listing', title: 'x', office: office('office-north') } }), 'document_out_of_scope', 'taking it in a version')
  refused(await version(p, rel, 's1', { unpublish: true }), 'document_out_of_scope', 'taking it offline')
  refused(await version(p, rel, 'n1', { set: { office: office('office-south') } }), 'field_not_writable', 'pushing one out')
  refused(await version(p, rel, 'brand-new', { document: { _type: 'listing', title: 'x', office: office('office-south') } }), 'document_out_of_scope', 'a new one')
  ok(await version(p, rel, 'n1', { set: { title: 'In release' } }))
  // Somebody else adds a foreign document: publishing, planning, archiving or emptying the release is no longer mine.
  ok(await version(null, rel, 's1', { set: { title: 'Foreign' } }))
  refused(await version(p, rel, 's1', { discard: true }), 'document_out_of_scope')
  refused(await publishRelease(p, rel), 'document_out_of_scope')
  refused(await act(p, [{ actionType: 'sanity.action.release.schedule', releaseId: rel, publishAt: new Date(Date.now() + 864e5).toISOString() }]), 'document_out_of_scope')
  refused(await act(p, [{ actionType: 'sanity.action.release.archive', releaseId: rel }]), 'document_out_of_scope')
  ok(await version(null, rel, 's1', { discard: true }))
  ok(await publishRelease(p, rel))
  assert.equal(raw('n1')!.title, 'In release')
  // A revert brings the earlier content back: the same question about what it brings.
  const other = await release()
  ok(await version(null, other, 's1', { set: { title: 'South 2' } })); ok(await publishRelease(null, other))
  const r = await send(p, 'POST', `${A}/data/actions/production`, { actions: [{ actionType: 'separe.action.release.revert', releaseId: other }] })
  assert.ok(r.status >= 400, r.text)
  assert.throws(() => releases(app).revert(ctxOf(p), other), (e) => e instanceof SepareError && e.code === 'document_out_of_scope')
})

const ctxOf = (p: { user: { id: string } }): Ctx => ({ project: app.project(pid), ds: ds(), access: app.identity.userAccess(pid, app.admin.userById(p.user.id)!)! })

test('releases: by field, also what others put in the version', async () => {
  const p = await person({ fields: ['title'] })
  const rel = await release()
  ok(await version(p, rel, 'n2', { set: { title: 'Mine' } }))
  refused(await version(p, rel, 'n2', { set: { price: 5 } }), 'field_not_writable')
  refused(await version(p, rel, 'n2', { document: { _type: 'listing', title: 'Mine' } }), 'field_not_writable', 'a version without the other fields')
  refused(await version(p, rel, 'n1', { unpublish: true }), 'field_not_writable')
  refused(await version(p, rel, 'made-up', { document: { _type: 'listing', title: 'x' } }), 'field_not_writable')
  ok(await version(null, rel, 'n2', { set: { price: 5 } }))
  refused(await publishRelease(p, rel), 'publish_out_of_scope')
  assert.equal(raw('n2')!.price, 1)
  // The report on the release stays readable, and the dry run of the publish says why not.
  assert.equal(releases(app).validate(ctxOf(p), rel).valid, true)
  assert.equal((releases(app).publish(ctxOf(p), rel, { dryRun: true }) as any).error.code, 'publish_out_of_scope')
  ok(await publishRelease(null, rel))
})

// ---------------------------------------------------------------- schedules
const schedule = (a: Auth | null, documentId: string, action = 'publish') => send(a, 'POST', `${A}/schedules/production`, { documentId, action, at: new Date(Date.now() + 3600e3).toISOString() })
const later = () => new Date(Date.now() + 2 * 3600e3)

test('schedules: planned only for what the planner could publish now', async () => {
  const p = await person({ filter: NORTH }), f = await person({ fields: ['title'] })
  ok(await act(null, [edit('s1', { title: 'Later' })]))
  refused(await schedule(p, 's1'), 'document_out_of_scope'); refused(await schedule(p, 's1', 'unpublish'), 'document_out_of_scope')
  refused(await schedule(f, 'n1', 'unpublish'), 'field_not_writable')
  const s = ok(await schedule(null, 's1'))
  const id = s.id ?? s.schedule?.id
  assert.throws(() => releases(app).cancelSchedule(ctxOf(p), id), (e) => e instanceof SepareError && e.code === 'document_out_of_scope')
  assert.throws(() => releases(app).rescheduleDocument(ctxOf(p), id, { at: later().toISOString() }), (e) => e instanceof SepareError && e.code === 'document_out_of_scope')
  releases(app).cancelSchedule(ctxOfOwner(), id)
  ok(await act(null, [{ actionType: 'sanity.action.document.discard', draftId: 'drafts.s1' }]))
})
const ctxOfOwner = (): Ctx => ({ project: app.project(pid), ds: ds(), access: resolveAccess({ kind: 'user', user: app.admin.listUsers()[0] }, pid, () => 'owner') })

test('schedules: asked again at their time, with the role and the draft as they are then', async () => {
  const f = await person({ fields: ['title'] })
  // Another person's change lands in the draft after the plan.
  await seed('late'); ok(await act(f, [edit('late', { title: 'Planned' })])); ok(await schedule(f, 'late'))
  ok(await act(null, [edit('late', { price: 777 })]))
  const ran = releases(app).runDue(later())
  assert.ok(ran.schedules.some((x) => x.waiting), JSON.stringify(ran))
  assert.equal(raw('late')!.price, 1); assert.equal(raw('late')!.title, 'late')
  // The role gets narrower between the plan and its time.
  await seed('narrow')
  const g = await person(null)
  ok(await act(g, [edit('narrow', { price: 5 })])); ok(await schedule(g, 'narrow'))
  ok(await call('PATCH', `${P}/roles/${g.role}`, { body: { writeScope: { fields: ['title'] } } }))
  assert.ok(releases(app).runDue(later()).schedules.some((x) => x.waiting))
  assert.equal(raw('narrow')!.price, 1)
  // Without a foreign change it runs.
  await seed('fine'); ok(await act(f, [edit('fine', { title: 'Goes live' })])); ok(await schedule(f, 'fine'))
  assert.ok(releases(app).runDue(later()).schedules.some((x) => x.ok))
  assert.equal(raw('fine')!.title, 'Goes live')
})

test('a planned release waits when its planner may no longer publish every document', async () => {
  const p = await person({ filter: NORTH })
  const rel = await release()
  ok(await version(p, rel, 'n1', { set: { title: 'Release plan' } }))
  ok(await act(p, [{ actionType: 'sanity.action.release.schedule', releaseId: rel, publishAt: new Date(Date.now() + 3600e3).toISOString() }]))
  ok(await call('PATCH', `${P}/roles/${p.role}`, { body: { writeScope: { filter: 'office._ref == "office-south"' } } }))
  const ran = releases(app).runDue(later())
  assert.ok(ran.releases.some((x) => x.id === rel && x.waiting), JSON.stringify(ran))
  assert.notEqual(raw('n1')!.title, 'Release plan')
})

// ---------------------------------------------------------------- Trash, import, proposals
test('the Trash: a document comes back only inside the limit, and as a whole', async () => {
  await seed('gone-s', { office: office('office-south') }); await seed('gone-n')
  ok(await mutate(null, [{ delete: { id: 'gone-s' } }, { delete: { id: 'gone-n' } }]))
  const restore = (a: Auth, id: string) => send(a, 'POST', `${A}/trash/production/restore`, { ids: [id] })
  const p = await person({ filter: NORTH }), f = await person({ fields: ['title'] })
  await restore(p, 'gone-s'); assert.equal(raw('gone-s'), undefined)
  await restore(f, 'gone-n'); assert.equal(raw('gone-n'), undefined)
  ok(await restore(p, 'gone-n')); assert.ok(raw('gone-n') ?? raw('drafts.gone-n'))
})

test('an import writes as the caller', async () => {
  const p = await person({ filter: NORTH })
  const lines = [{ _id: 's1', _type: 'listing', title: 'Imported', office: office('office-north') }, { _id: 'imp-s', _type: 'listing', title: 'x', office: office('office-south') }].map((d) => JSON.stringify(d)).join('\n')
  for (const as of ['draft', 'published']) {
    const r = await call('POST', `${A}/import/production?conflict=overwrite&as=${as}`, { ...auth(p), raw: lines, headers: { 'content-type': 'application/x-ndjson' } })
    assert.notEqual(raw('s1')!.title, 'Imported', r.text); assert.equal(raw('drafts.s1'), undefined, r.text)
    assert.equal(raw('imp-s') ?? raw('drafts.imp-s'), undefined, r.text)
  }
})

// ---------------------------------------------------------------- sharing and submissions
test('sharing: locking or restricting a page is a change to it and to the pages below', async () => {
  ok(await mutate(null, [{ create: { _id: 'mine', _type: 'page', title: 'Mine', team: 'a' } }, { create: { _id: 'foreign', _type: 'page', title: 'Foreign', team: 'b' } },
    { create: { _id: 'parent', _type: 'page', title: 'Parent', team: 'a' } }, { create: { _id: 'child', _type: 'page', title: 'Child', team: 'b', parent: { _type: 'reference', _ref: 'parent' } } }]))
  const p = await person({ filter: 'team == "a"' }), f = await person({ fields: ['title'] })
  const lock = (a: Auth, id: string, body: Record<string, unknown> = { generalAccess: 'view' }) => send(a, 'PATCH', `${A}/access/production/${id}`, body)
  refused(await lock(p, 'foreign'), 'document_out_of_scope'); refused(await lock(p, 'foreign', { restricted: true }), 'document_out_of_scope')
  refused(await lock(p, 'foreign', { generalAccess: 'view', dryRun: true }), 'document_out_of_scope', 'a dry run says it')
  refused(await lock(p, 'parent'), 'document_out_of_scope', 'the page below follows the lock')
  refused(await lock(f, 'mine'), 'field_not_writable')
  const may = async (a: Auth, id: string) => { const r = ok(await send(a, 'GET', `${A}/access/production/${id}`)); return [r.canLock, r.canRestrict || r.canManage] }
  assert.deepEqual(await may(p, 'foreign'), [false, false]); assert.deepEqual(await may(p, 'parent'), [false, false]); assert.equal((await may(p, 'mine'))[0], true)
  ok(await lock(p, 'mine'))
  assert.deepEqual(await may(p, 'mine'), [false, true])
})

test('form submissions: triage is a change, a visitor is not limited', async () => {
  const perms = [...EDITOR, 'content:private-fields']
  ok(await mutate(null, [{ create: { _id: 'lead-a', _type: 'lead', email: 'a@x.test', team: 'a' } }, { create: { _id: 'lead-b', _type: 'lead', email: 'b@x.test', team: 'b' } }]))
  const p = await person({ filter: 'team == "a"' }, perms), f = await person({ fields: ['email'] }, perms)
  const S = `${A}/forms/production/lead/submissions`
  const triage = (a: Auth, id: string, more = {}) => send(a, 'PATCH', S, { ids: [id], followUp: '2027-01-01', ...more })
  refused(await triage(p, 'lead-b'), 'document_out_of_scope'); refused(await triage(p, 'lead-b', { dryRun: true }), 'document_out_of_scope')
  refused(await triage(f, 'lead-a'), 'field_not_writable')
  refused(await send(p, 'POST', `${S}/lead-b/notes`, { text: 'x' }), 'document_out_of_scope')
  refused(await send(p, 'POST', `${S}/delete`, { ids: ['lead-b'] }), 'document_out_of_scope'); refused(await send(f, 'POST', `${S}/delete`, { ids: ['lead-a'] }), 'field_not_writable')
  assert.ok(raw('lead-b'))
  ok(await triage(p, 'lead-a'))
})

// ---------------------------------------------------------------- credentials add up
test('a credential never reaches further than its person, and scopes add up', async () => {
  const p = await person({ filter: NORTH, fields: ['title', 'price'] })
  const token = { kind: 'token', token: { id: 't', projectId: pid, userId: p.user.id, permissions: EDITOR, datasets: null, types: { read: null, write: null }, writeScope: { filter: null, fields: ['price', 'summary'] }, userWriteScopes: app.identity.userAccess(pid, app.admin.userById(p.user.id)!)!.writeScopes } } as never
  const access = resolveAccess(token, pid, () => undefined)
  assert.equal(access.writeScopes.length, 2, 'its own and the person\'s')
  const ctx: Ctx = { project: app.project(pid), ds: ds(), access }
  const patch = (id: string, set: Record<string, unknown>) => () => app.content.mutate(ctx, [{ patch: { id, set } }] as never, { dryRun: true })
  assert.throws(patch('n1', { title: 'x' }), (e) => (e as SepareError).code === 'field_not_writable', 'only the person may')
  assert.throws(patch('n1', { summary: 'x' }), (e) => (e as SepareError).code === 'field_not_writable', 'only the token may')
  assert.throws(patch('s1', { price: 3 }), (e) => (e as SepareError).code === 'document_out_of_scope')
  patch('n1', { price: 3 })()
})

// ---------------------------------------------------------------- a path that forgets to ask
test('a commit that does not say how the limits were asked is asked itself', async () => {
  const p = await person({ filter: NORTH })
  const write = (d: Doc): PreparedWrite => ({ transactionId: `tx${++n}`, author: 'x', upserts: [{ ...d, _rev: 'x' }] as Doc[], deletes: [], validation: new Map(), mutations: [], kinds: new Map(), schemaVersion: 1, previous: new Map() }) as never
  const code = (d: Doc) => { try { app.content.commit(ctxOf(p), write(d), { quiet: true }); return 'written' } catch (e) { return (e as SepareError).code } }
  assert.equal(code({ ...raw('s1')!, title: 'around' } as unknown as Doc), 'document_out_of_scope')
  assert.equal(code({ ...raw('n1')!, office: office('office-south') } as unknown as Doc), 'field_not_writable')
  assert.notEqual(raw('s1')!.title, 'around')
})

/** Every place that commits documents, and how the write scopes are asked there. A new one fails the test below. */
const COMMITS: Record<string, string> = {
  'src/content/write.ts': 'the pipeline: checkWriteScopes, checkWriteScopeResults, checkInheritedScopes (writeScope: checked)',
  'src/forms/submit.ts': 'a visitor\'s submission (writeScope: visitor)',
  'src/content/commit.ts': 'systemCommit (files only) and the repair of inherited visibility (system access)',
  'src/content/site-assign.ts': 'giving documents to a website: for admins (PUT /sites), whom no write scope can limit; commit asks a scoped access anyway',
  'src/forms/retention.ts': 'commitPrivate: asked by commit',
  'src/dataops/core.ts': 'restore and promotion, for admins, with system access',
}
test('the list of commit callers is complete, and only two of them answer for themselves', () => {
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'node_modules' ? [] : files(`${dir}/${e.name}`)) : /\.(ts|mjs|js)$/.test(e.name) ? [`${dir}/${e.name}`] : []))
  const found: string[] = [], answers: string[] = []
  for (const f of [...files('src'), ...files('plugins')]) {
    const s = readFileSync(f, 'utf8')
    if (/(?:content|svc|this)\.commit\(\s*ctx|content\.commit\(/.test(s)) found.push(f)
    if (/writeScope: '(?:checked|visitor)'/.test(s)) answers.push(f)
    if (!f.startsWith('src/store/') && f !== 'src/content/outbox.ts') assert.ok(!/\bstore\.commit\(/.test(s), `${f} commits to the store directly`)
  }
  assert.deepEqual(found.sort(), Object.keys(COMMITS).sort(), 'say in COMMITS how the write scopes are asked in the new path')
  assert.deepEqual(answers.sort(), ['src/content/write.ts', 'src/forms/submit.ts'])
})
