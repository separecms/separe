// TES-559: an enforced embargo. options.embargo names a datetime field; a document whose value there lies in the
// future is refused on every publish path with 409 embargoed and a hint to schedule (dry runs too): the publish action
// over HTTP, mutations of published ids, MCP tools (publish, mutate, upsert_documents), agents (with the AI review
// gate), bulk actions, releases (publish, scheduling, the scheduler), document schedules (creating, moving, running),
// automations, imports, duplicate and history restore followed by a publish, Trash restores, promotions and the store
// commit itself. Scheduled publishes at or after the embargo pass; drafts, unpublishing and deleting are untouched; a
// snapshot restore brings the data back as it was.
import './all-modules.ts'
import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { releases } from '../src/releases/service.ts'
import { systemCtx } from '../src/dataops/core.ts'
import { dataops } from '../src/dataops/service.ts'
import { checkSchema } from '../src/schema/meta.ts'
import { diffSchemas } from '../src/schema/diff.ts'
import { automations } from '../src/automations/service.ts'
import type { AutomationDefinition } from '../src/automations/definition/types.ts'
import { translation } from '../src/i18n/translation/index.ts'
import { agents } from '../src/agent/index.ts'
import type { LlmRequest } from '../src/ai/provider.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const A = `/v1/projects/${h.pid}`

const HOUR = 3_600_000
const iso = (ms: number) => new Date(ms).toISOString()
const LATER = iso(Date.now() + 2 * HOUR) // the embargo of most documents
const PAST = iso(Date.now() - HOUR)

const pressRelease = { name: 'pressRelease', type: 'document', options: { embargo: 'embargoUntil' },
  fields: [{ name: 'title', type: 'string' }, { name: 'embargoUntil', type: 'datetime' }, { name: 'body', type: 'text' }, { name: 'code', type: 'string', validation: { unique: true } }] }
const SCHEMA = { types: [
  pressRelease,
  // An AI-reviewed type with an embargo: both publish-time rules apply.
  { name: 'briefing', type: 'document', ai: { requireHumanReview: true }, options: { embargo: 'holdUntil' }, fields: [{ name: 'title', type: 'string' }, { name: 'holdUntil', type: 'datetime' }] },
  { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] },
] }
// The documents published before the type had an embargo: pr-live holds a future embargo and stays published.
const before = { types: SCHEMA.types.map((t) => (t.name === 'pressRelease' ? { ...t, options: {} } : t)) }
assert.equal((await h.call('POST', `${A}/schema/deploy`, { body: { schema: before } })).status, 200)
const seeded = await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [
  { createOrReplace: { _id: 'pr-live', _type: 'pressRelease', title: 'Live already', embargoUntil: LATER } },
  { createOrReplace: { _id: 'p1', _type: 'post', title: 'A post' } },
] } })
assert.equal(seeded.status, 200, seeded.text)
const deployed = await h.call('POST', `${A}/schema/deploy`, { body: { schema: SCHEMA } })
assert.equal(deployed.status, 200, deployed.text)
assert.ok(deployed.json.changes.some((c: any) => c.kind === 'type_options_changed' && c.path === 'pressRelease'), JSON.stringify(deployed.json.changes))

const writer = await h.token(['content:read', 'content:write', 'content:publish', 'assets:write'])
const adminToken = await h.token(['admin'])
const agent = (await h.call('POST', `${A}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'Writer agent', role: 'editor' } })).json.secret as string
const project = () => h.app.project(h.pid)
const ds = () => h.app.dataset(project(), 'production')
const ctx = () => systemCtx(h.app, project(), ds(), 'test')
const docs = () => h.app.store.load(ds())
const mut = (mutations: unknown[], q = '') => h.call('POST', `${P}/data/mutate/production${q}`, { token: writer, body: { mutations } })
const actions = (list: unknown[], token = writer) => h.call('POST', `${P}/data/actions/production`, { token, body: { actions: list } })
const draft = (id: string, embargoUntil: string | null, extra: Record<string, unknown> = {}) => mut([{ createOrReplace: { _id: `drafts.${id}`, _type: 'pressRelease', title: `Release ${id}`, ...(embargoUntil ? { embargoUntil } : {}), ...extra } }])
const isEmbargoed = (e: any) => e?.code === 'embargoed'
const embargoed = (r: { status: number; json: any; text: string }, label: string, id?: string) => {
  assert.equal(r.status, 409, `${label}: ${r.text}`)
  assert.equal(r.json.error.code, 'embargoed', label)
  assert.equal(r.json.error.details.field, 'embargoUntil', label)
  if (id) assert.equal(r.json.error.details.id, id, label)
  assert.match(r.json.error.hint, /schedule_document|schedules/, label)
}
let rpcId = 1
const rpc = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: rpcId++, method: 'tools/call', params: { name, arguments: args } } })
  const text = r.json.result?.content?.[0]?.text ?? JSON.stringify(r.json)
  const json = (() => { try { return JSON.parse(text) } catch { return text } })()
  return { error: !!r.json.result?.isError, json, code: json?.error?.code ?? json?.code }
}
/** Runs `fn` with the clock at `ms` (Date only: the scheduler and the write check read it). */
const at = <T>(ms: number, fn: () => T): T => {
  mock.timers.enable({ apis: ['Date'], now: ms })
  try { return fn() } finally { mock.timers.reset() }
}

test('the schema option: meta-validation with codes, form types, typegen, JSON Schema and get_schema', async () => {
  const issues = (options: unknown, extra: Record<string, unknown> = {}, fields: unknown[] = pressRelease.fields) =>
    checkSchema({ types: [{ name: 't', type: 'document', options, fields, ...extra }] } as never)
  assert.deepEqual(issues({ embargo: 'embargoUntil' }), [])
  const code = (o: unknown, extra?: Record<string, unknown>, fields?: unknown[]) => issues(o, extra, fields).map((i) => [i.code, !!i.hint])
  assert.deepEqual(code({ embargo: 'nope' }), [['embargo_field_missing', true]])
  assert.deepEqual(code({ embargo: 'title' }), [['embargo_field_type', true]])
  assert.deepEqual(code({ embargo: 7 }), [['invalid_embargo', true]])
  assert.deepEqual(code({ embargo: 'at' }, {}, [{ name: 'at', type: 'datetime', localized: true }]), [['embargo_field_localized', true]])
  assert.deepEqual(code({ embargo: 'embargoUntil', dates: { updated: 'embargoUntil' } }), [['embargo_is_updated_date', true]])
  assert.deepEqual(code({ embargo: 'embargoUntil' }, { visibility: 'private', form: { enabled: true } }), [['embargo_on_form', true]])
  assert.match(checkSchema({ types: [{ name: 'o', type: 'object', options: { embargo: 'at' }, fields: [{ name: 'at', type: 'datetime' }] }] } as never).map((i) => i.message).join(' '), /applies to document types only/)
  assert.deepEqual(diffSchemas(before as never, SCHEMA as never).map((c) => [c.kind, c.breaking]), [['type_options_changed', false]])
  const ts = await h.call('GET', `${A}/schema/typescript`)
  assert.match(ts.text, /Embargo \(options\.embargo\): not published before the time in embargoUntil/)
  const js = await rpc(adminToken, 'get_schema', { format: 'json-schema', type: 'pressRelease' })
  assert.ok(JSON.stringify(js.json).includes('"x-separe-embargo":"embargoUntil"'), JSON.stringify(js.json).slice(0, 300))
  // Agents: the digest marks the type and says how to list embargoed documents; the type view names the field.
  const digest = String((await rpc(writer, 'get_schema', {})).json)
  assert.match(digest, /\[embargo: embargoUntil/)
  assert.match(digest, /Embargo \(pressRelease\.embargoUntil, briefing\.holdUntil\).*409 embargoed.*embargoUntil > now\(\)/)
  assert.equal((await rpc(writer, 'get_schema', { type: 'pressRelease' })).json.embargo.field, 'embargoUntil')
  // The GROQ example of the digest lists embargoed documents (drafts perspective).
  assert.equal((await draft('pr-q', LATER)).status, 200)
  const q = await h.call('POST', `${P}/data/query/production`, { token: writer, body: { query: '*[_type == "pressRelease" && embargoUntil > now()]._id', perspective: 'drafts' } })
  assert.deepEqual(q.json.result.sort(), ['pr-live', 'pr-q'], q.text)
})

test('drafts, edits, previews, unpublish and delete are not affected; an empty or past embargo publishes', async () => {
  assert.equal((await draft('pr-a', LATER)).status, 200, 'saving a draft')
  assert.equal((await mut([{ patch: { id: 'drafts.pr-a', set: { body: 'Text' } } }])).status, 200, 'editing it')
  const preview = await h.call('POST', `${P}/data/query/production`, { token: writer, body: { query: '*[_id == "pr-a"][0].body', perspective: 'drafts' } })
  assert.equal(preview.json.result, 'Text')
  assert.equal((await draft('pr-empty', null)).status, 200)
  assert.equal((await actions([{ actionType: 'sanity.action.document.publish', publishedId: 'pr-empty' }])).status, 200, 'no embargo')
  assert.equal((await draft('pr-past', PAST)).status, 200)
  assert.equal((await actions([{ actionType: 'sanity.action.document.publish', publishedId: 'pr-past' }])).status, 200, 'an embargo in the past')
  // An already published document with an embargo ahead (published before the type had the option) stays published;
  // unpublishing and deleting are not publishes.
  assert.equal((await actions([{ actionType: 'sanity.action.document.unpublish', publishedId: 'pr-empty' }])).status, 200)
  assert.equal((await actions([{ actionType: 'sanity.action.document.delete', publishedId: 'pr-empty' }])).status, 200)
  assert.ok(docs().has('pr-live'))
})

test('the calendar marks embargoed drafts at their embargo time; the entry does not move', async () => {
  const day = LATER.slice(0, 10)
  const r = await h.call('GET', `${P}/calendar/production?from=${day}&to=${day}&tz=UTC&kind=embargo`, { token: writer })
  assert.equal(r.status, 200, r.text)
  const e = r.json.entries.find((x: any) => x.id === 'embargo:pr-a')
  assert.ok(e, r.text)
  assert.deepEqual([e.kind, e.at, e.field, e.can.reschedule], ['embargo', LATER, 'embargoUntil', false])
  assert.ok(!r.json.entries.some((x: any) => x.documentId === 'pr-live'), 'a published document without a draft is not held back')
})

test('the publish action over HTTP and in process, mutations of published ids and dry runs answer 409 embargoed', async () => {
  const r = await actions([{ actionType: 'sanity.action.document.publish', publishedId: 'pr-a' }])
  embargoed(r, 'publish action', 'pr-a')
  assert.equal(r.json.error.details.until, LATER)
  assert.match(r.json.error.hint, new RegExp(`"at": "${LATER}"`))
  embargoed(await h.call('POST', `${P}/data/actions/production?dryRun=true`, { token: writer, body: { actions: [{ actionType: 'sanity.action.document.publish', publishedId: 'pr-a' }] } }), 'publish dry run')
  assert.throws(() => h.app.content.actions(ctx(), [{ actionType: 'publish', id: 'pr-a' }]), isEmbargoed, 'in-process publish (Studio, CLI, plugins)')
  assert.throws(() => h.app.content.actions(ctx(), [{ actionType: 'publish', id: 'pr-a' }], { dryRun: true }), isEmbargoed, 'its dry run')
  embargoed(await mut([{ create: { _id: 'pr-direct', _type: 'pressRelease', title: 'Straight to live', embargoUntil: LATER } }]), 'create on a published id')
  embargoed(await mut([{ createOrReplace: { _id: 'pr-direct', _type: 'pressRelease', title: 'Straight to live', embargoUntil: LATER } }], '?dryRun=true'), 'createOrReplace dry run')
  // A write that sets the embargo and publishes in one transaction is judged as it leaves the document.
  embargoed(await actions([{ actionType: 'sanity.action.document.edit', publishedId: 'pr-past', patch: { set: { embargoUntil: LATER } } }, { actionType: 'sanity.action.document.publish', publishedId: 'pr-past' }]), 'edit and publish')
  assert.ok(!docs().has('pr-a') && !docs().has('pr-direct'))
  assert.equal(Date.parse(String(docs().get('pr-past')!.embargoUntil)), Date.parse(PAST), 'the published version is unchanged')
})

test('an already published document stays published; moving its embargo into the future is refused; the same embargo passes', async () => {
  // pr-past is published with a past embargo. Moving the published version's embargo later is a publish of it: refused.
  embargoed(await mut([{ patch: { id: 'pr-past', set: { embargoUntil: LATER } } }]), 'patch of the published version')
  assert.equal((await draft('pr-past', LATER)).status, 200, 'the draft may hold it')
  embargoed(await actions([{ actionType: 'sanity.action.document.publish', publishedId: 'pr-past' }]), 'publishing the draft that moves it')
  assert.ok(docs().has('pr-past'), 'still published, unchanged')
  assert.ok(Date.parse(String(docs().get('pr-past')!.embargoUntil)) < Date.now())
  // pr-live was published with its embargo (before the type had the option): writes that keep it pass.
  assert.equal((await mut([{ patch: { id: 'pr-live', set: { body: 'A typo fixed' } } }])).status, 200)
  // To hold a published document back until its embargo: unpublish it, then schedule the publish.
  assert.equal((await actions([{ actionType: 'sanity.action.document.unpublish', publishedId: 'pr-past' }])).status, 200)
  assert.ok(!docs().has('pr-past') && docs().has('drafts.pr-past'))
})

test('MCP tools and agents: publish, mutate and upsert_documents refuse; the AI review gate applies as well', async () => {
  const pub = await rpc(writer, 'publish', { ids: ['pr-a'] })
  assert.ok(pub.error, JSON.stringify(pub.json))
  assert.equal(pub.code, 'embargoed')
  assert.equal((await rpc(writer, 'publish', { ids: ['pr-a'], dryRun: true })).code, 'embargoed', 'dry run')
  assert.equal((await rpc(writer, 'mutate', { mutations: [{ createOrReplace: { _id: 'pr-m', _type: 'pressRelease', title: 'M', embargoUntil: LATER } }] })).code, 'embargoed')
  const up = await rpc(writer, 'upsert_documents', { type: 'pressRelease', documents: [{ title: 'Upserted', code: 'UP-1', embargoUntil: LATER }], matchBy: 'code', publish: true })
  assert.ok(up.error && JSON.stringify(up.json).includes('embargoed'), JSON.stringify(up.json))
  assert.ok(![...docs().values()].some((d) => d.code === 'UP-1'), 'nothing written')
  // An agent (an MCP token with a role) writes a briefing: the embargo refuses first; once it is over, the review gate.
  assert.equal((await rpc(agent, 'create_document', { type: 'briefing', id: 'b1', attributes: { title: 'Agent text', holdUntil: LATER } })).error, false)
  const a1 = await rpc(agent, 'publish', { ids: ['b1'] })
  assert.equal(a1.code, 'embargoed', JSON.stringify(a1.json))
  assert.equal((await rpc(agent, 'edit_document', { id: 'b1', set: { holdUntil: PAST } })).error, false)
  assert.equal((await rpc(agent, 'publish', { ids: ['b1'] })).code, 'human_review_required')
  // The agent runtime's floor: an AI run's tool call is a write like any other (refused in the pipeline).
  assert.throws(() => h.app.content.actions(ctx(), [{ actionType: 'publish', id: 'pr-a' }], { agent: { kind: 'llm', via: 'agent', action: 'publish' } as never }), isEmbargoed)
})

test('bulk publish skips embargoed documents with the code; the others publish', async () => {
  assert.equal((await mut([{ createOrReplace: { _id: 'drafts.p2', _type: 'post', title: 'Another post' } }])).status, 200)
  const b = await h.call('POST', `${P}/data/bulk/production`, { token: writer, body: { ids: ['pr-a', 'p2'], action: 'publish' } })
  assert.equal(b.status, 200, b.text)
  assert.equal(b.json.results.find((r: any) => r.id === 'pr-a').code, 'embargoed', b.text)
  assert.equal(b.json.results.find((r: any) => r.id === 'p2').status, 'ok', b.text)
  assert.ok(docs().has('p2') && !docs().has('pr-a'))
  const viaMcp = await rpc(writer, 'run_bulk_action', { ids: ['pr-a'], action: 'publish' })
  assert.ok(JSON.stringify(viaMcp.json).includes('embargoed'), JSON.stringify(viaMcp.json))
})

test('duplicate, history restore and Trash restore followed by a publish are refused; the drafts they make are fine', async () => {
  // Duplicate and publish the copy in one request.
  assert.throws(() => h.app.content.actions(ctx(), [{ actionType: 'duplicate', id: 'pr-a', newId: 'pr-a-copy' } as never, { actionType: 'publish', id: 'pr-a-copy' }]), isEmbargoed)
  assert.equal(h.app.content.actions(ctx(), [{ actionType: 'duplicate', id: 'pr-a', newId: 'pr-a-copy' } as never]).results[0].operation, 'create')
  // A revision of a draft that held an embargo comes back as the draft; publishing it is refused.
  assert.equal((await draft('pr-h', null)).status, 200)
  assert.equal((await actions([{ actionType: 'sanity.action.document.publish', publishedId: 'pr-h' }])).status, 200)
  assert.equal((await draft('pr-h', LATER)).status, 200)
  const rev = docs().get('drafts.pr-h')!._rev as string
  assert.equal((await actions([{ actionType: 'sanity.action.document.discard', draftId: 'drafts.pr-h' }])).status, 200)
  assert.throws(() => h.app.content.actions(ctx(), [{ actionType: 'restore', id: 'pr-h', revision: rev }, { actionType: 'publish', id: 'pr-h' }]), isEmbargoed)
  assert.equal(h.app.content.actions(ctx(), [{ actionType: 'restore', id: 'pr-h', revision: rev }]).results[0].operation, 'create', 'restored as the draft')
  // The Trash: a published version with an embargo ahead comes back as a draft only.
  assert.equal((await actions([{ actionType: 'sanity.action.document.delete', publishedId: 'pr-live' }])).status, 200)
  embargoed(await h.call('POST', `${P}/trash/production/restore`, { token: writer, body: { id: 'pr-live' } }), 'Trash restore as published')
  const asDraft = await h.call('POST', `${P}/trash/production/restore`, { token: writer, body: { id: 'pr-live', as: 'draft' } })
  assert.equal(asDraft.status, 200, asDraft.text)
  assert.ok(docs().has('drafts.pr-live') && !docs().has('pr-live'))
})

test('document schedules: before the embargo refused, at it accepted and published when it runs; moved later, the run fails visibly', async () => {
  const sched = (documentId: string, when: string) => h.call('POST', `${P}/schedules/production`, { token: writer, body: { documentId, action: 'publish', at: when } })
  const early = await sched('pr-a', iso(Date.parse(LATER) - 60_000))
  embargoed(early, 'a schedule before the embargo')
  assert.equal(early.json.error.details.at, iso(Date.parse(LATER) - 60_000))
  const ok = await sched('pr-a', LATER)
  assert.equal(ok.status, 201, ok.text)
  // Moving it before the embargo is refused too (the calendar's drag, reschedule_calendar_entry).
  assert.throws(() => releases(h.app).rescheduleDocument(ctx(), ok.json.id, { at: iso(Date.now() + HOUR) }), isEmbargoed)
  // At its time the scheduler publishes it.
  const out = at(Date.parse(LATER) + 1000, () => releases(h.app).runDue(new Date(Date.parse(LATER) + 1000)))
  assert.deepEqual(out.schedules.map((s) => [s.id, s.ok]), [[ok.json.id, true]], JSON.stringify(out))
  assert.ok(docs().has('pr-a'), 'published by the schedule')
  // A schedule made for the embargo time, then the embargo moved later: the run fails with the code (schedule.failed).
  assert.equal((await draft('pr-b', LATER)).status, 200)
  const s2 = await sched('pr-b', LATER)
  assert.equal(s2.status, 201, s2.text)
  assert.equal((await mut([{ patch: { id: 'drafts.pr-b', set: { embargoUntil: iso(Date.parse(LATER) + 3 * HOUR) } } }])).status, 200)
  const out2 = at(Date.parse(LATER) + 1000, () => releases(h.app).runDue(new Date(Date.parse(LATER) + 1000)))
  assert.deepEqual(out2.schedules.map((s) => [s.ok, s.error]), [[false, 'embargoed']])
  const failed = releases(h.app).store.schedule(s2.json.id)!
  assert.deepEqual([failed.state, failed.error?.code], ['failed', 'embargoed'])
  const activity = (await h.call('GET', `${A}/activity?pageSize=50`)).json.events as { action: string; details: any }[]
  assert.ok(activity.some((e) => e.action === 'schedule.failed' && e.details?.error === 'embargoed'), 'the failure is recorded')
  assert.ok(!docs().has('pr-b'))
})

test('releases: publishing now is refused naming every embargoed document; scheduling before the embargo is refused, at it accepted', async () => {
  assert.equal((await draft('pr-c', LATER)).status, 200)
  assert.equal((await draft('pr-d', LATER)).status, 200)
  assert.equal((await actions([{ actionType: 'sanity.action.release.create', releaseId: 'launch', metadata: { title: 'Launch' } }])).status, 200)
  const add = await actions(['pr-c', 'pr-d'].map((id) => ({ actionType: 'sanity.action.document.version.create', versionId: `versions.launch.${id}`, publishedId: id })))
  assert.equal(add.status, 200, add.text)
  const now = await actions([{ actionType: 'sanity.action.release.publish', releaseId: 'launch' }])
  assert.equal(now.json.error?.code, 'embargoed', now.text)
  assert.deepEqual(now.json.error.details.documents.map((d: any) => d.id).sort(), ['pr-c', 'pr-d'])
  const early = await actions([{ actionType: 'sanity.action.release.schedule', releaseId: 'launch', publishAt: iso(Date.parse(LATER) - 60_000) }])
  assert.equal(early.json.error?.code, 'embargoed', early.text)
  const sch = await actions([{ actionType: 'sanity.action.release.schedule', releaseId: 'launch', publishAt: LATER }])
  assert.equal(sch.status, 200, sch.text)
  const dsId = h.app.admin.dataset(h.pid, 'production')!.id
  assert.equal(releases(h.app).validate(ctx(), 'launch').valid, true, 'valid as of its publish time')
  // The scheduler publishes it at that time.
  const out = at(Date.parse(LATER) + 1000, () => releases(h.app).runDue(new Date(Date.parse(LATER) + 1000)))
  assert.deepEqual(out.releases.map((r) => [r.id, r.ok]), [['launch', true]], JSON.stringify(out))
  assert.equal(releases(h.app).store.release(dsId, 'launch')!.state, 'published')
  assert.ok(docs().has('pr-c') && docs().has('pr-d'))
  // A scheduled release whose document's embargo moved later fails back to active with the error.
  assert.equal((await draft('pr-e', LATER)).status, 200)
  assert.equal((await actions([{ actionType: 'sanity.action.release.create', releaseId: 'later', metadata: { title: 'Later' } }])).status, 200)
  assert.equal((await actions([{ actionType: 'sanity.action.document.version.create', versionId: 'versions.later.pr-e', publishedId: 'pr-e' },
    { actionType: 'sanity.action.release.schedule', releaseId: 'later', publishAt: LATER }])).status, 200)
  assert.equal((await actions([{ actionType: 'sanity.action.document.edit', versionId: 'versions.later.pr-e', publishedId: 'pr-e', patch: { set: { embargoUntil: iso(Date.parse(LATER) + 3 * HOUR) } } }])).json.error?.code, 'release_locked', 'a scheduled release is locked: unschedule, edit, schedule again')
  assert.equal((await actions([{ actionType: 'sanity.action.release.unschedule', releaseId: 'later' }])).status, 200)
  assert.equal((await actions([{ actionType: 'sanity.action.document.edit', versionId: 'versions.later.pr-e', publishedId: 'pr-e', patch: { set: { embargoUntil: iso(Date.parse(LATER) + 3 * HOUR) } } }])).status, 200)
  embargoed(await actions([{ actionType: 'sanity.action.release.schedule', releaseId: 'later', publishAt: LATER }]), 'rescheduling before the new embargo')
  // Scheduled at the embargo time; the version's embargo then changes in the release store (an edit refuses while the
  // release is scheduled, so the test writes the store): the run checks it again and the release fails back to active.
  assert.equal((await actions([{ actionType: 'sanity.action.document.edit', versionId: 'versions.later.pr-e', publishedId: 'pr-e', patch: { set: { embargoUntil: LATER } } }])).status, 200)
  assert.equal((await actions([{ actionType: 'sanity.action.release.schedule', releaseId: 'later', publishAt: LATER }])).status, 200)
  const v = releases(h.app).store.version(dsId, 'later', 'pr-e')!
  releases(h.app).store.putVersion(dsId, { ...v, document: { ...v.document, embargoUntil: iso(Date.parse(LATER) + 3 * HOUR) } as never })
  const out2 = at(Date.parse(LATER) + 1000, () => releases(h.app).runDue(new Date(Date.parse(LATER) + 1000)))
  assert.deepEqual(out2.releases.map((r) => [r.ok, r.error]), [[false, 'embargoed']])
  const rel = releases(h.app).store.release(dsId, 'later')!
  assert.deepEqual([rel.state, rel.error?.code], ['active', 'embargoed'], 'back to active with the error')
  assert.match(rel.error!.message, /pr-e/)
})

test('an automation\'s content.publish step fails with the code', async () => {
  assert.equal((await draft('pr-f', LATER)).status, 200)
  const owner = h.app.admin.userByEmail('owner@sec.test')!
  const access = h.app.identity.userAccess(h.pid, owner)!
  const svc = automations(h.app)
  const def = { id: 'auto-embargo', title: 'Publish', trigger: { type: 'manual' }, steps: [{ id: 'pub', type: 'content.publish', with: { id: 'pr-f' } }] } as unknown as AutomationDefinition
  svc.save({ access, project: project() }, def)
  svc.enable({ access, project: project() }, def.id)
  const run = await svc.run({ access, project: project() }, def.id, {})
  assert.equal(run.status, 'failed', JSON.stringify(run))
  assert.equal(run.error?.code, 'embargoed', JSON.stringify(run.error))
  assert.ok(!docs().has('pr-f'))
})

test('imports leave embargoed published documents out, per document; promotions are refused; a snapshot restore passes', async () => {
  // pr-c and pr-d were published by the release at their embargo time (the clock moved for the scheduler): exported
  // today, they are published versions whose embargo is ahead.
  const exported = await h.http.request(`http://cms.test${A}/export?dataset=production`, { headers: { authorization: `Bearer ${adminToken}` } })
  const archive = new Uint8Array(await exported.arrayBuffer())
  assert.equal((await h.call('POST', `${A}/datasets`, { body: { name: 'imports', visibility: 'private' } })).status, 201)
  const imp = await h.call('POST', `${P}/import/imports?as=archive`, { token: adminToken, raw: archive, headers: { 'content-type': 'application/gzip' } })
  assert.equal(imp.status, 201, imp.text)
  const item = (id: string) => imp.json.items.find((i: any) => i.id === id)
  assert.deepEqual([item('pr-c').status, item('pr-c').reason], ['error', 'embargoed'], JSON.stringify(item('pr-c')))
  assert.equal(item('p1').status, 'create', 'the other documents are imported')
  const imported = h.app.store.load(h.app.dataset(project(), 'imports'))
  assert.ok(imported.has('p1') && !imported.has('pr-c'))
  // A promotion that would publish an embargoed version is refused (dry run too).
  assert.equal((await h.call('POST', `${A}/datasets`, { body: { name: 'staging', visibility: 'private' } })).status, 201)
  const staging = h.app.dataset(project(), 'staging')
  h.app.store.copyDataset(ds(), staging)
  // Staging gets a published version with an embargo ahead (written as the store would, outside the checks, for the test).
  const now = new Date().toISOString()
  h.app.store.load(staging).set('pr-staged', { _id: 'pr-staged', _type: 'pressRelease', _rev: 'tx-staged', _createdAt: now, _updatedAt: now, title: 'Staged', embargoUntil: LATER } as never)
  await assert.rejects(dataops(h.app).promote(h.pid, 'staging', 'production', { author: 'test', dryRun: true }), isEmbargoed, 'dry run')
  await assert.rejects(dataops(h.app).promote(h.pid, 'staging', 'production', { author: 'test' }), isEmbargoed)
  assert.ok(!docs().has('pr-staged'))
  // A snapshot restore brings published versions back as they were, embargo or not.
  const snap = await h.call('POST', `${A}/snapshots`, { body: { datasets: ['production'], label: 'with pr-c' } })
  assert.equal(snap.status, 201, snap.text)
  assert.equal((await actions([{ actionType: 'sanity.action.document.unpublish', publishedId: 'pr-c' }])).status, 200)
  assert.ok(!docs().has('pr-c'))
  const rs = await h.call('POST', `${A}/snapshots/${snap.json.snapshot?.id ?? snap.json.id}/restore`, { body: { datasets: ['production'], schema: false } })
  assert.equal(rs.status, 200, rs.text)
  assert.ok(docs().has('pr-c'), 'restored as it was')
})

test('the store commit refuses an embargoed published version (the backstop for writes outside the pipeline)', () => {
  const w = { transactionId: 'tx-embargo', author: 'x', upserts: [{ _id: 'pr-z', _type: 'pressRelease', _rev: 'tx-embargo', embargoUntil: LATER } as never], deletes: [], validation: new Map(), mutations: [], kinds: new Map(), schemaVersion: 0 }
  assert.throws(() => h.app.store.commit(ds(), w), isEmbargoed)
  // A draft is not a publish.
  h.app.store.commit(ds(), { ...w, transactionId: 'tx-embargo-2', upserts: [{ _id: 'drafts.pr-z', _type: 'pressRelease', _rev: 'tx-embargo-2', embargoUntil: LATER } as never] })
  assert.ok(docs().has('drafts.pr-z'))
})

test('translation review: accepting (publishing) an embargoed translation fails for that item with the code', async () => {
  const t = await securityHarness()
  try {
    const TP = `/p/${t.pid}/v1`, TA = `/v1/projects/${t.pid}`
    assert.equal((await t.call('PATCH', `${TA}/i18n`, { body: { i18n: { languages: [{ id: 'en', title: 'English' }, { id: 'sk', title: 'Slovenčina' }], defaultLanguage: 'en' } } })).status, 200)
    const dep = await t.call('POST', `${TA}/schema/deploy`, { body: { schema: { types: [{ name: 'story', type: 'document', i18n: 'document', options: { embargo: 'embargoUntil' },
      fields: [{ name: 'title', type: 'string' }, { name: 'embargoUntil', type: 'datetime' }] }] } } })
    assert.equal(dep.status, 200, dep.text)
    assert.equal((await t.call('PATCH', TA + '/ai', { body: { enabled: true } })).status, 200)
    agents(t.app).setProvider({ name: 'mock', model: 'mock', async complete(req: LlmRequest) {
      const strings = (JSON.parse(req.input) as { strings: string[] }).strings
      return { output: { translations: strings.map((x) => `[sk] ${x}`) }, model: 'mock', provider: 'mock' }
    } } as never)
    assert.equal((await t.call('POST', `${TP}/data/mutate/production`, { body: { mutations: [{ create: { _id: 'st1', _type: 'story', _lang: 'en', title: 'Hello', embargoUntil: PAST } }] } })).status, 200)
    const job = await t.call('POST', `${TA}/translation/jobs`, { body: { ids: ['st1'], targetLocales: ['sk'], provider: 'llm' } })
    assert.equal(job.status, 201, job.text)
    await translation(t.app).idle()
    const target = t.app.store.load(t.app.dataset(t.app.project(t.pid), 'production'))
    const id = [...target.keys()].find((k) => k.startsWith('drafts.') && k !== 'drafts.st1')!
    assert.ok(id, 'the translation draft')
    // The translation is held back until its own embargo time.
    assert.equal((await t.call('POST', `${TP}/data/mutate/production`, { body: { mutations: [{ patch: { id, set: { embargoUntil: LATER } } }] } })).status, 200)
    const acc = await t.call('POST', `${TA}/translation/review`, { body: { decision: 'publish', items: [{ jobId: job.json.id }] } })
    assert.equal(acc.status, 200, acc.text)
    assert.deepEqual(acc.json.results.map((r: any) => [r.outcome, r.error?.code]), [['failed', 'embargoed']], acc.text)
  } finally {
    agents(t.app).resetProvider()
    t.cleanup()
  }
})
