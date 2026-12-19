// Workflow basics: TES-486 (Submissions as a work queue), TES-487 (view filters: "@me", relative dates, OR groups,
// personal views), TES-488 (upsert by a unique field), TES-489 (CSV export of views and types, CSV import). Each part
// checks the happy path over HTTP and MCP and the denial paths (permissions, type scopes, private types and documents).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness, documentViewsUrl } from './security-helpers.ts'
import { addDays, dayStart, localToday, periodRange, isPeriod } from '../src/views/relative.ts'
import { automations } from '../src/automations/service.ts'
import type { AutomationDefinition } from '../src/automations/definition/types.ts'
import { activityEvents } from './activity-helpers.ts'

import './all-modules.ts' // optional modules are off by default; this file runs with every module on
const h = await securityHarness()
// TES-517: saved views are /v1/views/documents; the paths below are written relative to the dataset (documentViewsUrl).
const call: typeof h.call = (method, path, opts) => h.call(method, documentViewsUrl(path), opts)
test.after(() => { try { automations(h.app).engine.stop() } catch { /* not started */ } h.cleanup() })
const P = `/p/${h.pid}/v1`
const V = `/v1/projects/${h.pid}/datasets/production/views`
const today = localToday(Date.now(), 'UTC')

const TYPES = [
  { name: 'company', type: 'document', fields: [{ name: 'name', type: 'string' }, { name: 'domain', type: 'string', validation: { unique: true } }] },
  { name: 'contact', type: 'document', fields: [
    { name: 'name', type: 'string', validation: { required: true } },
    { name: 'email', type: 'email', validation: { unique: true } },
    { name: 'phone', type: 'string' },
    { name: 'score', type: 'number' },
    { name: 'vip', type: 'boolean' },
    { name: 'since', type: 'date' },
    { name: 'company', type: 'reference', to: [{ type: 'company' }] },
    { name: 'tags', type: 'array', of: [{ type: 'string' }] },
    { name: 'owner', type: 'user' },
    { name: 'watchers', type: 'user', options: { multiple: true } },
    { name: 'bio', type: 'string', localized: true },
  ] },
  { name: 'task', type: 'document', perDocumentVisibility: true, fields: [
    { name: 'title', type: 'string' }, { name: 'due', type: 'date' }, { name: 'at', type: 'datetime' }, { name: 'owner', type: 'user' }, { name: 'state', type: 'string', options: { list: ['todo', 'done'] } },
  ] },
  { name: 'secret', type: 'document', visibility: 'private', fields: [{ name: 'title', type: 'string' }, { name: 'code', type: 'string', validation: { unique: true } }] },
  { name: 'lead', type: 'document', visibility: 'private', form: { enabled: true }, fields: [{ name: 'name', type: 'string' }, { name: 'email', type: 'email' }] },
]

let ownerId = ''
let editor: Awaited<ReturnType<typeof h.member>>
let viewer: Awaited<ReturnType<typeof h.member>>

test('setup: schema, members and documents', async () => {
  h.app.config.publicUrl = 'http://cms.test'
  const r = await call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: TYPES } } })
  assert.equal(r.status, 200, r.text)
  ownerId = h.app.admin.userByEmail?.('owner@sec.test')?.id ?? (await call('GET', '/v1/auth/me')).json.user.id
  editor = await h.member('editor@sec.test', 'editor')
  viewer = await h.member('viewer@sec.test', 'viewer')
  const m = await call('POST', `${P}/data/mutate/production`, { body: { mutations: [
    { createOrReplace: { _id: 'acme', _type: 'company', name: 'Acme', domain: 'acme.test' } },
    { createOrReplace: { _id: 'globex', _type: 'company', name: 'Globex', domain: 'globex.test' } },
    { createOrReplace: { _id: 'c1', _type: 'contact', name: 'Ada', email: 'ada@x.test', score: 5, owner: { _type: 'userRef', id: ownerId }, watchers: [{ _type: 'userRef', id: editor.user.id, _key: 'a' }] } },
    { createOrReplace: { _id: 'c2', _type: 'contact', name: 'Bob', email: 'bob@x.test', score: 2, owner: { _type: 'userRef', id: editor.user.id } } },
    { createOrReplace: { _id: 't-today', _type: 'task', title: 'Today', due: today, at: dayStart(today, 'UTC'), state: 'todo', owner: { _type: 'userRef', id: ownerId } } },
    { createOrReplace: { _id: 't-week', _type: 'task', title: 'Soon', due: addDays(today, 3), state: 'todo', owner: { _type: 'userRef', id: editor.user.id } } },
    { createOrReplace: { _id: 't-old', _type: 'task', title: 'Old', due: addDays(today, -40), state: 'done' } },
    { createOrReplace: { _id: 't-late', _type: 'task', title: 'Late', due: addDays(today, -2), state: 'todo' } },
    { createOrReplace: { _id: 't-hidden', _type: 'task', title: 'Hidden', due: today, state: 'todo', _visibility: 'private' } },
    { createOrReplace: { _id: 's1', _type: 'secret', title: 'Secret', code: 'S1' } },
  ] } })
  assert.equal(m.status, 200, m.text)
})

// ------------------------------------------------------------------------------------------------ TES-487 relative dates

test('relative dates: periods, days and time zones', () => {
  assert.deepEqual(periodRange('today', '2026-11-18'), { from: '2026-11-18', to: '2026-11-19' })
  assert.deepEqual(periodRange('this_week', '2026-11-18'), { from: '2026-11-16', to: '2026-11-23' }, 'weeks start on Monday')
  assert.deepEqual(periodRange('this_week', '2026-11-22'), { from: '2026-11-16', to: '2026-11-23' }, 'Sunday ends the week')
  assert.deepEqual(periodRange('last_week', '2026-11-18'), { from: '2026-11-09', to: '2026-11-16' })
  assert.deepEqual(periodRange('last_30_days', '2026-11-18'), { from: '2026-10-20', to: '2026-11-19' })
  assert.deepEqual(periodRange('next_7_days', '2026-11-18'), { from: '2026-11-18', to: '2026-11-26' })
  assert.deepEqual(periodRange('this_month', '2026-12-31'), { from: '2026-12-01', to: '2027-01-01' })
  assert.deepEqual(periodRange('last_month', '2026-01-15'), { from: '2025-12-01', to: '2026-01-01' })
  assert.ok(isPeriod('last_90_days') && !isPeriod('last_0_days') && !isPeriod('soon'))
  assert.equal(dayStart('2026-07-01', 'Europe/Bratislava'), '2026-06-30T22:00:00.000Z')
  assert.equal(dayStart('2026-01-01', 'Europe/Bratislava'), '2025-12-31T23:00:00.000Z')
})

// ------------------------------------------------------------------------------------------------ TES-487 view filters

const rowsOf = async (filter: unknown[], opts: { type?: string; token?: string; cookie?: string; csrf?: string } = {}) => {
  const r = await call('POST', `${V}/default.${opts.type ?? 'task'}.table/rows`, { token: opts.token, cookie: opts.cookie, csrf: opts.csrf,
    body: { limit: 200, view: { name: 'Q', filter, sort: [{ field: '_id', dir: 'asc' }] } } })
  assert.equal(r.status, 200, r.text)
  return r
}
const ids = async (filter: unknown[], opts: Parameters<typeof rowsOf>[1] = {}) => (await rowsOf(filter, opts)).json.rows.map((x: { _id: string }) => x._id)

test('views: "@me" for person fields resolves for whoever reads the view', async () => {
  assert.deepEqual(await ids([{ field: 'owner', op: '==', value: '@me' }]), ['t-today'])
  assert.deepEqual(await ids([{ field: 'owner', op: '==', value: '@me' }], { cookie: editor.cookie, csrf: editor.csrf }), ['t-week'])
  assert.deepEqual(await ids([{ field: 'owner', op: '!=', value: '@me' }], { cookie: editor.cookie, csrf: editor.csrf }), ['t-hidden', 't-late', 't-old', 't-today'])
  // A list of people: "in".
  assert.deepEqual(await ids([{ field: 'watchers', op: 'in', value: '@me' }], { type: 'contact', cookie: editor.cookie, csrf: editor.csrf }), ['c1'])
  // A project token is nobody: "@me" matches nothing.
  const reader = await h.token(['content:read'])
  assert.deepEqual(await ids([{ field: 'owner', op: '==', value: '@me' }], { token: reader }), [])
  const r = await rowsOf([{ field: 'owner', op: '==', value: '@me' }])
  assert.equal(r.json.groq.dynamic, true)
  assert.ok(Object.values(r.json.groq.params).includes(ownerId), 'the GROQ carries the resolved user id')
  assert.match(r.json.groq.query, /owner\.id == \$v0/)
  // Wrong operators for people.
  const bad = await call('POST', `${V}/default.task.table/rows`, { body: { view: { name: 'Q', filter: [{ field: 'owner', op: 'match', value: 'x' }] } } })
  assert.equal(bad.json.error.code, 'view_invalid')
  assert.match(bad.json.error.hint, /== != defined !defined/)
})

test('views: relative dates and "within" periods', async () => {
  // The owner reads the private task too (t-hidden, due today).
  assert.deepEqual(await ids([{ field: 'due', op: 'within', value: 'today' }]), ['t-hidden', 't-today'])
  assert.deepEqual(await ids([{ field: 'due', op: 'within', value: 'next_7_days' }]), ['t-hidden', 't-today', 't-week'])
  assert.deepEqual(await ids([{ field: 'due', op: 'within', value: 'last_30_days' }]), ['t-hidden', 't-late', 't-today'])
  assert.deepEqual(await ids([{ field: 'due', op: '<', value: '@today' }, { field: 'state', op: '==', value: 'todo' }]), ['t-late'], 'overdue')
  assert.deepEqual(await ids([{ field: 'due', op: '>=', value: '@today-45d' }, { field: 'due', op: '<=', value: '@today-30d' }]), ['t-old'])
  assert.deepEqual(await ids([{ field: 'at', op: 'within', value: 'today' }]), ['t-today'], 'datetime fields compare with the day\'s start and end')
  const r = await rowsOf([{ field: 'due', op: 'within', value: 'this_week' }])
  assert.equal(r.json.groq.dynamic, true)
  assert.match(r.json.groq.query, /\(due >= \$v0 && due < \$v1\)/)
  for (const [f, path] of [[{ field: 'due', op: 'within', value: 'soon' }, 'filter[0].value'], [{ field: 'state', op: 'within', value: 'today' }, 'filter[0].op'], [{ field: 'due', op: '<', value: '@yesterday' }, 'filter[0].value']] as const) {
    const x = await call('POST', `${V}/default.task.table/rows`, { body: { view: { name: 'Q', filter: [f] } } })
    assert.equal(x.json.error?.code, 'view_invalid', JSON.stringify(f))
    assert.equal(x.json.error.details.path, path)
  }
})

test('views: OR groups', async () => {
  assert.deepEqual(await ids([{ any: [{ field: 'due', op: 'within', value: 'today' }, { field: 'state', op: '==', value: 'done' }] }]), ['t-hidden', 't-old', 't-today'])
  assert.deepEqual(await ids([{ field: 'state', op: '==', value: 'todo' }, { any: [{ field: 'owner', op: '==', value: '@me' }, { field: 'owner', op: '!defined' }] }]), ['t-hidden', 't-late', 't-today'])
  for (const [f, path] of [
    [{ any: [] }, 'filter[0].any'], [{ any: [{ any: [{ field: 'state', op: 'defined' }] }] }, 'filter[0].any[0]'],
    [{ any: [{ field: 'status', op: '==', value: 'draft' }] }, 'filter[0].any[0].field'], [{ any: [{ field: 'state', op: 'defined' }], extra: 1 }, 'filter[0]'],
  ] as const) {
    const x = await call('POST', `${V}/default.task.table/rows`, { body: { view: { name: 'Q', filter: [f] } } })
    assert.equal(x.json.error?.code, 'view_invalid', JSON.stringify(f))
    assert.equal(x.json.error.details.path, path)
  }
  // Saved and read back as stored.
  const saved = await call('PUT', `${V}/mine-or-late`, { body: { type: 'task', name: 'Mine or late', filter: [{ any: [{ field: 'owner', op: '==', value: '@me' }, { field: 'due', op: '<', value: '@today' }] }] } })
  assert.equal(saved.status, 201, saved.text)
  assert.deepEqual(saved.json.view.filter, [{ any: [{ field: 'owner', op: '==', value: '@me' }, { field: 'due', op: '<', value: '@today' }] }])
  const r = await call('POST', `${V}/mine-or-late/rows`, { body: { limit: 50 } })
  assert.deepEqual(r.json.rows.map((x: { _id: string }) => x._id).sort(), ['t-late', 't-old', 't-today'])
})

test('views: personal views are seen and changed only by their owner; content:read is enough', async () => {
  const mine = await call('PUT', `${V}/viewer-mine`, { cookie: viewer.cookie, csrf: viewer.csrf, body: { type: 'task', name: 'My tasks', personal: true, filter: [{ field: 'owner', op: '==', value: '@me' }] } })
  assert.equal(mine.status, 201, mine.text)
  assert.equal(mine.json.view.personal, true)
  // A viewer cannot save a shared view.
  const shared = await call('PUT', `${V}/viewer-shared`, { cookie: viewer.cookie, csrf: viewer.csrf, body: { type: 'task', name: 'Shared' } })
  assert.equal(shared.status, 403)
  // Others do not see it, cannot read, overwrite or delete it (404 like a missing view).
  const list = await call('GET', `${V}?type=task`)
  assert.ok(!list.json.views.some((v: { id: string }) => v.id === 'viewer-mine'))
  assert.equal((await call('GET', `${V}/viewer-mine`)).status, 404)
  assert.equal((await call('POST', `${V}/viewer-mine/rows`, { body: {} })).status, 404)
  assert.equal((await call('PUT', `${V}/viewer-mine`, { body: { type: 'task', name: 'Taken' } })).status, 404)
  assert.equal((await call('DELETE', `${V}/viewer-mine`)).status, 404)
  // The owner sees it after the shared views; a type with no shared views still offers the defaults.
  const own = await call('GET', `${V}?type=task`, { cookie: viewer.cookie, csrf: viewer.csrf })
  assert.deepEqual(own.json.views.map((v: { id: string }) => v.id), ['mine-or-late', 'viewer-mine'])
  const contactViews = await call('PUT', `${V}/viewer-contacts`, { cookie: viewer.cookie, csrf: viewer.csrf, body: { type: 'contact', name: 'Mine', personal: true } })
  assert.equal(contactViews.status, 201)
  const cl = await call('GET', `${V}?type=contact`, { cookie: viewer.cookie, csrf: viewer.csrf })
  assert.deepEqual(cl.json.views.map((v: { id: string }) => v.id), ['default.contact.table', 'default.contact.board', 'viewer-contacts'])
  // Making it shared needs content:write.
  assert.equal((await call('PUT', `${V}/viewer-mine`, { cookie: viewer.cookie, csrf: viewer.csrf, body: { type: 'task', name: 'Now shared', personal: false } })).status, 403)
  assert.equal((await call('DELETE', `${V}/viewer-mine`, { cookie: viewer.cookie, csrf: viewer.csrf })).json.deleted, true)
  // A token keeps its own personal views too.
  const reader = await h.token(['content:read'])
  assert.equal((await call('PUT', `${V}/token-mine`, { token: reader, body: { type: 'task', name: 'Agent', personal: true } })).status, 201)
  assert.equal((await call('GET', `${V}/token-mine`, { cookie: viewer.cookie, csrf: viewer.csrf })).status, 404)
})

// ------------------------------------------------------------------------------------------------ TES-488 upsert

const upsert = (b: Record<string, unknown>, opts: { token?: string; cookie?: string; csrf?: string } = {}) => call('POST', `${P}/data/upsert/production`, { ...opts, body: b })

test('upsert: the match field must be unique; create and update by it', async () => {
  const notUnique = await upsert({ type: 'contact', matchBy: 'name', documents: [{ name: 'X' }] })
  assert.equal(notUnique.status, 422)
  assert.equal(notUnique.json.error.code, 'upsert_field_not_unique')
  assert.match(notUnique.json.error.hint, /Unique fields of contact: email/)
  const dry = await upsert({ type: 'contact', matchBy: 'email', dryRun: true, documents: [{ email: 'ada@x.test', score: 9 }, { email: 'cy@x.test', name: 'Cy' }] })
  assert.equal(dry.status, 200, dry.text)
  assert.deepEqual(dry.json.rows.map((r: any) => [r.action, r.id === 'c1' ? 'c1' : 'new', r.key]), [['update', 'c1', 'ada@x.test'], ['create', 'new', 'cy@x.test']])
  assert.equal((await call('GET', `${P}/data/doc/production/c1`)).json.documents[0].score, 5, 'a dry run writes nothing')
  const r = await upsert({ type: 'contact', matchBy: 'email', publish: true, documents: [{ email: ' ada@x.test ', score: 9 }, { email: 'cy@x.test', name: 'Cy' }] })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual([r.json.created, r.json.updated, r.json.failed], [1, 1, 0])
  const docs = (await call('POST', `${P}/data/query/production`, { body: { query: '*[_type == "contact"]|order(email){_id, email, score, name}' } })).json.result
  assert.deepEqual(docs.map((d: any) => [d.email, d.score ?? null, d.name]), [['ada@x.test', 9, 'Ada'], ['bob@x.test', 2, 'Bob'], ['cy@x.test', null, 'Cy']])
  // Per-document errors: duplicate in the batch, missing value, validation; nothing is written without skipErrors.
  const bad = await upsert({ type: 'contact', matchBy: 'email', documents: [{ email: 'dee@x.test', name: 'Dee' }, { email: 'dee@x.test', name: 'Dee 2' }, { name: 'No email' }, { email: 'eve@x.test' }] })
  assert.equal(bad.status, 422)
  assert.equal(bad.json.error.code, 'upsert_failed')
  assert.deepEqual(bad.json.error.details.map((e: any) => [e.index, e.code]), [[1, 'upsert_duplicate_in_batch'], [2, 'upsert_value_missing'], [3, 'required']])
  assert.equal((await call('POST', `${P}/data/query/production`, { body: { query: 'count(*[_type == "contact" && email == "dee@x.test"])', perspective: 'drafts' } })).json.result, 0)
  const skip = await upsert({ type: 'contact', matchBy: 'email', skipErrors: true, documents: [{ email: 'dee@x.test', name: 'Dee' }, { name: 'No email' }] })
  assert.equal(skip.status, 200, skip.text)
  assert.deepEqual([skip.json.created, skip.json.failed], [1, 1])
  // Without matchBy every document is created.
  const plain = await upsert({ type: 'company', documents: [{ name: 'Initech', domain: 'initech.test' }] })
  assert.equal(plain.json.created, 1)
})

test('upsert: permissions, type scopes and private types', async () => {
  const reader = await h.token(['content:read'])
  assert.equal((await upsert({ type: 'contact', matchBy: 'email', documents: [{ email: 'x@x.test', name: 'X' }] }, { token: reader })).status, 403)
  const writer = await h.token(['content:read', 'content:write'])
  const pub = await upsert({ type: 'contact', matchBy: 'email', publish: true, documents: [{ email: 'x@x.test', name: 'X' }] }, { token: writer })
  assert.equal(pub.status, 403, 'publish needs content:publish')
  const companiesOnly = await h.token(['content:read', 'content:write'], { types: { read: ['*'], write: ['company'] } })
  assert.equal((await upsert({ type: 'contact', matchBy: 'email', documents: [{ email: 'x@x.test', name: 'X' }] }, { token: companiesOnly })).status, 403)
  // A private type without the grant is not found; with it, it works.
  const noPrivate = await h.token(['content:read', 'content:write'], { types: { read: ['*'] } })
  assert.equal((await upsert({ type: 'secret', matchBy: 'code', documents: [{ code: 'S1', title: 'X' }] }, { token: noPrivate })).status, 404)
  const granted = await h.token(['content:read', 'content:write'], { types: { read: ['*', 'secret'] } })
  const ok = await upsert({ type: 'secret', matchBy: 'code', documents: [{ code: 'S1', title: 'Renamed' }] }, { token: granted })
  assert.equal(ok.status, 200, ok.text)
  assert.equal(ok.json.rows[0].id, 's1')
  // Form types take submissions through their form only.
  assert.equal((await upsert({ type: 'lead', documents: [{ name: 'X' }] })).json.error.code, 'upsert_not_supported')
  assert.equal((await call('POST', `${P}/data/upsert/production`, { anonymous: true, body: { type: 'contact', matchBy: 'email', documents: [{ email: 'a@x.test' }] } })).status, 401)
})

// ------------------------------------------------------------------------------------------------ TES-489 CSV export

const exportCsv = (id: string, b: Record<string, unknown> = {}, opts: { token?: string; cookie?: string; csrf?: string } = {}) => call('POST', `${V}/${id}/export`, { ...opts, body: b })

test('CSV export: what the view shows, with the caller\'s access', async () => {
  const r = await exportCsv('default.contact.table', { view: { name: 'VIP', columns: ['email', 'score', 'owner', 'company'], filter: [{ field: 'score', op: '>=', value: 5 }], sort: [{ field: 'email', dir: 'asc' }] } })
  assert.equal(r.status, 200, r.text)
  assert.match(r.headers.get('content-type') ?? '', /text\/csv/)
  assert.match(r.headers.get('content-disposition') ?? '', /attachment; filename="contact-/)
  const lines = r.text.replace(/^﻿/, '').trim().split('\r\n')
  // C14: the title (here the type's name field) is the second column, as the list shows it.
  assert.equal(lines[0], '_id,name,email,score,owner,company')
  assert.deepEqual(lines.slice(1), [`c1,Ada,ada@x.test,9,${ownerId},`])
  // Formula-like text is neutralized; a whole type exports every field.
  await call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ patch: { id: 'c2', set: { phone: '=HYPERLINK("x")', company: { _type: 'reference', _ref: 'acme' }, tags: ['a', 'b'] } } }] } })
  const all = await exportCsv('default.contact.table', { allFields: true })
  const text = all.text.replace(/^﻿/, '')
  assert.ok(text.startsWith('_id,name,email,phone,score,vip,since,company,tags,owner,watchers,bio\r\n'), text.slice(0, 200))
  assert.match(text, /c2,Bob,bob@x\.test,"'=HYPERLINK\(""x""\)",2,,,acme,"a; b",/)
  assert.equal(all.headers.get('x-separe-rows'), String(text.trim().split('\r\n').length - 1))
  // Private documents and types never leak: a reader without the private grant does not see the private task; the private type is not found.
  const reader = await h.token(['content:read'], { types: { read: ['*'] } })
  const tasks = await exportCsv('default.task.table', {}, { token: reader })
  assert.equal(tasks.status, 200, tasks.text)
  assert.doesNotMatch(tasks.text, /t-hidden|Hidden/)
  assert.match((await exportCsv('default.task.table')).text, /t-hidden/, 'the owner sees it')
  assert.equal((await exportCsv('default.secret.table', {}, { token: reader })).status, 404)
  assert.equal((await exportCsv('default.lead.table', {}, { token: reader })).status, 404)
  // Anonymous and other datasets: no.
  assert.ok([401, 403].includes((await call('POST', `${V}/default.contact.table/export`, { anonymous: true, body: {} })).status))
  assert.ok((await call('POST', `/v1/projects/${h.pid}/datasets`, { body: { name: 'staging', visibility: 'private' } })).status < 300)
  const other = await h.token(['content:read'], { datasets: ['staging'] })
  assert.equal((await exportCsv('default.contact.table', {}, { token: other })).status, 403)
  // Recorded in the activity log.
  const events = activityEvents(h.app, { projectId: h.pid, action: 'view.exported' })
  assert.ok(events.length >= 3, `${events.length} export events`)
  assert.equal((events[0].details as { format?: string }).format, 'csv')
})

// ------------------------------------------------------------------------------------------------ TES-489 CSV import

const importCsv = (b: Record<string, unknown>, opts: { token?: string } = {}) => call('POST', `${P}/data/upsert/production`, { ...opts, body: b })

test('CSV import: mapping, conversion, references by a unique field, dry run and errors per row', async () => {
  const csv = 'Name;E-mail;Score;VIP;Since;Company;Tags;Notes\nFay;fay@x.test;7,5;yes;2026-01-02;globex.test;"a; b"\nAda;ada@x.test;10;no;;acme.test;;\n'
  const dry = await importCsv({ type: 'contact', csv, mapping: { 'E-mail': 'email', Notes: null }, matchBy: 'email', references: { company: 'domain' }, dryRun: true })
  assert.equal(dry.status, 200, dry.text)
  assert.deepEqual(dry.json.columns.map((c: any) => [c.column, c.field, c.auto]), [['Name', 'name', true], ['E-mail', 'email', false], ['Score', 'score', true], ['VIP', 'vip', true], ['Since', 'since', true], ['Company', 'company', true], ['Tags', 'tags', true], ['Notes', null, false]])
  assert.deepEqual(dry.json.rows.map((r: any) => [r.row, r.action]), [[2, 'create'], [3, 'update']])
  assert.deepEqual(dry.json.preview[0], { name: 'Fay', email: 'fay@x.test', score: 7.5, vip: true, since: '2026-01-02', company: { _type: 'reference', _ref: 'globex' }, tags: ['a', 'b'] })
  assert.equal(dry.json.rows[1].id, 'c1')
  const done = await importCsv({ type: 'contact', csv, mapping: { 'E-mail': 'email', Notes: null }, matchBy: 'email', references: { company: 'domain' }, publish: true })
  assert.equal(done.status, 200, done.text)
  assert.deepEqual([done.json.created, done.json.updated, done.json.failed], [1, 1, 0])
  const ada = (await call('GET', `${P}/data/doc/production/c1`)).json.documents[0]
  assert.deepEqual([ada.score, ada.vip, ada.company._ref, ada.name], [10, false, 'acme', 'Ada'], 'empty cells keep the stored value')
  // Errors per row: a bad number, an unknown reference, a missing required name; nothing is imported.
  const bad = await importCsv({ type: 'contact', csv: 'name,email,score,company\nGus,gus@x.test,lots,acme\nHal,hal@x.test,1,nope\n,ivy@x.test,1,\n', matchBy: 'email' })
  assert.equal(bad.status, 422)
  assert.equal(bad.json.error.code, 'csv_import_failed')
  assert.deepEqual(bad.json.error.details.map((r: any) => [r.row, r.errors[0].code]), [[2, 'csv_cell_invalid'], [3, 'csv_cell_invalid'], [4, 'required']])
  assert.match(bad.json.error.details[1].errors[0].hint, /references/)
  assert.equal((await call('POST', `${P}/data/query/production`, { body: { query: 'count(*[_type == "contact" && email in ["gus@x.test", "hal@x.test", "ivy@x.test"]])', perspective: 'drafts' } })).json.result, 0)
  const skip = await importCsv({ type: 'contact', csv: 'name,email,score\nGus,gus@x.test,lots\nJo,jo@x.test,3\n', matchBy: 'email', skipErrors: true })
  assert.deepEqual([skip.json.created, skip.json.failed], [1, 1])
  // Localized fields: "bio.de" or the lang default; unknown columns and fields are reported.
  const loc = await importCsv({ type: 'contact', csv: 'email,bio\njo@x.test,Hello\n', matchBy: 'email', dryRun: true })
  assert.deepEqual(loc.json.preview[0], { email: 'jo@x.test', 'bio.en': 'Hello' })
  assert.equal((await importCsv({ type: 'contact', csv: 'email,bio\na@x.test,x\n', mapping: { bio: 'nope' } })).json.error.code, 'csv_invalid')
  assert.equal((await importCsv({ type: 'contact', csv: 'email\n' })).json.error.code, 'csv_invalid')
  assert.equal((await importCsv({ type: 'contact', csv: 'x,y\n1,2\n' })).json.error.code, 'csv_invalid')
  // 0.121 (HTTP-11): one route for JSON documents and CSV text; both at once is refused, and /data/csv is gone.
  const both = await importCsv({ type: 'contact', csv: 'email\na@x.test\n', documents: [{ email: 'b@x.test' }], dryRun: true })
  assert.deepEqual([both.status, both.json.error.code], [400, 'bad_request'])
  assert.equal((await call('POST', `${P}/data/csv/production`, { body: { type: 'contact', csv: 'email\na@x.test\n', dryRun: true } })).status, 404)
})

test('CSV import: round trip of an export, and denials', async () => {
  const exp = await exportCsv('default.company.table', { allFields: true })
  const changed = exp.text.replace(/^﻿/, '').replace('Acme', 'Acme Inc.')
  const r = await importCsv({ type: 'company', csv: changed, matchBy: 'domain', dryRun: true })
  assert.equal(r.status, 200, r.text)
  assert.ok(r.json.rows.every((x: any) => x.action === 'update'), JSON.stringify(r.json.rows))
  const reader = await h.token(['content:read'])
  assert.equal((await importCsv({ type: 'company', csv: changed }, { token: reader })).status, 403)
  const noPrivate = await h.token(['content:read', 'content:write'], { types: { read: ['*'] } })
  assert.equal((await importCsv({ type: 'secret', csv: 'code,title\nS9,X\n' }, { token: noPrivate })).status, 404)
  // References to documents the caller cannot read are not found.
  const contactsOnly = await h.token(['content:read', 'content:write'], { types: { read: ['*'] } })
  const ref = await importCsv({ type: 'contact', csv: 'name,email,company\nKim,kim@x.test,acme\n', dryRun: true }, { token: contactsOnly })
  assert.equal(ref.json.rows[0].action, 'create')
})

// ------------------------------------------------------------------------------------------------ MCP

let rpc = 0
async function mcp(token: string, name: string, args: Record<string, unknown>) {
  const r = (await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } } })).json
  const text = r.result?.content?.[0]?.text ?? JSON.stringify(r.error)
  let json: any
  try { json = JSON.parse(text) } catch { json = text }
  return { isError: !!(r.error || r.result?.isError), json, text }
}

test('MCP: upsert_documents, upsert_documents and export_csv with annotations; denials', async () => {
  const admin = await h.token(['admin'])
  const list = (await call('POST', '/mcp?toolsets=all', { token: admin, body: { jsonrpc: '2.0', id: ++rpc, method: 'tools/list', params: {} } })).json.result.tools
  const t = (n: string) => list.find((x: { name: string }) => x.name === n)
  for (const [n, ro] of [['upsert_documents', false], ['upsert_documents', false], ['export_csv', true], ['add_submission_note', false]] as const) {
    assert.ok(t(n)?.title, n)
    assert.equal(t(n).annotations.readOnlyHint, ro, n)
  }
  const writer = await h.token(['content:read', 'content:write'])
  const dry = await mcp(writer, 'upsert_documents', { type: 'contact', matchBy: 'email', documents: [{ email: 'ada@x.test', score: 1 }], dryRun: true })
  assert.ok(!dry.isError, dry.text)
  assert.equal(dry.json.rows[0].action, 'update')
  const imp = await mcp(writer, 'upsert_documents', { type: 'company', csv: 'name,domain\nUmbrella,umbrella.test\n', matchBy: 'domain' })
  assert.ok(!imp.isError, imp.text)
  assert.equal(imp.json.created, 1)
  const exp = await mcp(writer, 'export_csv', { id: 'default.company.table', allFields: true })
  assert.ok(!exp.isError, exp.text)
  assert.match(exp.json.csv, /umbrella\.test/)
  assert.equal(exp.json.rows, 4)
  const reader = await h.token(['content:read'])
  assert.ok((await mcp(reader, 'upsert_documents', { type: 'contact', matchBy: 'email', documents: [{ email: 'z@x.test', name: 'Z' }] })).isError)
  assert.ok((await mcp(reader, 'upsert_documents', { type: 'company', csv: 'name,domain\nZ,z.test\n' })).isError)
  // Personal views over MCP: a reader saves one.
  const pv = await mcp(reader, 'upsert_view', { id: 'reader-mcp', type: 'task', name: 'Mine', personal: true, filter: [{ field: 'due', op: 'within', value: 'this_week' }] })
  assert.ok(!pv.isError, pv.text)
  assert.equal(pv.json.view.personal, true)
  assert.ok((await mcp(reader, 'upsert_view', { id: 'reader-shared', type: 'task', name: 'Shared' })).isError, 'a reader still cannot save shared views')
})

// ------------------------------------------------------------------------------------------------ TES-486 Submissions work queue

const F = `${P}/forms/production/lead`
let subs: string[] = []

test('submissions: assign, follow up and note submissions; "Assigned to me"; email to the assignee', async () => {
  for (const name of ['Lia', 'Max', 'Ned']) {
    const r = await call('POST', F, { anonymous: true, body: { name, email: `${name.toLowerCase()}@x.test` }, headers: { 'x-forwarded-for': `10.9.0.${subs.length + 1}` } })
    assert.equal(r.status, 201, r.text)
    subs.push(r.json.id)
  }
  // Assign to the editor (email), and one to me.
  const a = await call('PATCH', `${F}/submissions`, { body: { ids: [subs[0], subs[1]], assignee: editor.user.id, followUp: today } })
  assert.equal(a.status, 200, a.text)
  assert.equal(a.json.updated, 2)
  const me = await call('PATCH', `${F}/submissions`, { body: { ids: [subs[2]], assignee: 'me', followUp: addDays(today, 5) } })
  assert.equal(me.status, 200, me.text)
  const list = await call('GET', `${F}/submissions?assignee=me`, { cookie: editor.cookie, csrf: editor.csrf })
  assert.equal(list.status, 200, list.text)
  assert.deepEqual(list.json.submissions.map((d: any) => d._id).sort(), [subs[0], subs[1]].sort())
  assert.equal(list.json.submissions[0]._submission.assignee, editor.user.id)
  assert.equal(list.json.submissions[0]._submission.assignedBy, ownerId)
  assert.equal((await call('GET', `${F}/submissions?assignee=me`)).json.total, 1)
  assert.equal((await call('GET', `${F}/submissions?assignee=none`)).json.total, 0)
  assert.equal((await call('GET', `${F}/submissions?due=true`)).json.total, 2, 'follow-up today or earlier')
  const sorted = await call('GET', `${F}/submissions?sort=followUp&order=asc&page=1`)
  assert.equal(sorted.json.submissions[2]._id, subs[2])
  const summary = await call('GET', `${P}/forms/production`, { cookie: editor.cookie, csrf: editor.csrf })
  assert.equal(summary.json.forms.find((f: any) => f.type === 'lead').assignedToMe, 2)
  // Resolving takes it out of "due" and the count.
  await call('PATCH', `${F}/submissions`, { body: { ids: [subs[1]], status: 'resolved' } })
  assert.equal((await call('GET', `${F}/submissions?due=true`)).json.total, 1)
  // The assignee got one email for the two items (a link, no submitted data).
  const mails = h.app.email.store.listMessages({ projectId: h.pid, source: ['form'], limit: 50 }).filter((m) => m.subject.startsWith('Assigned to you'))
  assert.equal(mails.length, 1, JSON.stringify(mails.map((m) => m.subject)))
  assert.deepEqual(mails[0].to, ['editor@sec.test'])
  assert.match(mails[0].subject, /2 Lead submissions|2 lead submissions/i)
  assert.doesNotMatch(JSON.stringify(mails[0]), /lia@x\.test/, 'no submitted data in the email')
  // Notes: add, list, delete (own or admin).
  const note = await call('POST', `${F}/submissions/${subs[0]}/notes`, { cookie: editor.cookie, csrf: editor.csrf, body: { text: 'Called back, sends specs tomorrow' } })
  assert.equal(note.status, 201, note.text)
  const one = await call('GET', `${F}/submissions?id=${subs[0]}`)
  assert.equal(one.json.submissions[0]._submission.notes[0].text, 'Called back, sends specs tomorrow')
  assert.equal(one.json.submissions[0]._submission.notes[0].by, editor.user.id)
  assert.equal((await call('POST', `${F}/submissions/${subs[0]}/notes`, { body: { text: 'x'.repeat(4001) } })).json.error.code, 'note_too_long')
  const other = await h.member('editor2@sec.test', 'editor')
  assert.equal((await call('DELETE', `${F}/submissions/${subs[0]}/notes/${note.json.note._key}`, { cookie: other.cookie, csrf: other.csrf })).status, 403)
  assert.equal((await call('DELETE', `${F}/submissions/${subs[0]}/notes/${note.json.note._key}`)).json.deleted, true, 'an admin may')
  // Unassign; validation of the assignee and the date.
  assert.equal((await call('PATCH', `${F}/submissions`, { body: { ids: [subs[2]], assignee: null } })).json.updated, 1)
  const outsider = h.app.admin.createUser({ email: 'out@sec.test', name: 'Out', passwordHash: 'x', status: 'active' })
  for (const [b, code] of [[{ assignee: outsider.id }, 'invalid_assignee'], [{ assignee: 42 }, 'invalid_assignee'], [{ followUp: 'tomorrow' }, 'invalid_follow_up'], [{}, 'bad_request']] as const) {
    const r = await call('PATCH', `${F}/submissions`, { body: { ids: [subs[2]], ...b } })
    assert.equal(r.json.error?.code, code, JSON.stringify(b))
  }
  // A member whose role cannot read the form cannot be assigned.
  const role = await call('POST', `/v1/projects/${h.pid}/roles`, { body: { name: 'Tasks only', permissions: ['content:read', 'content:write'], types: { read: ['task'], write: ['task'] } } })
  assert.ok(role.status < 300, role.text)
  const limited = await h.member('limited@sec.test', role.json.role?.id ?? role.json.id)
  assert.equal((await call('PATCH', `${F}/submissions`, { body: { ids: [subs[2]], assignee: limited.user.id } })).json.error.code, 'invalid_assignee')
})

test('submissions: permissions for triage and notes', async () => {
  // content:read with content:private-fields reads (TES-865), but triage and notes need content:publish (like the status).
  const reader = await h.token(['content:read', 'content:private-fields'], { types: { read: ['*', 'lead'] } })
  assert.equal((await call('GET', `${F}/submissions?assignee=any`, { token: reader })).status, 200)
  assert.equal((await call('PATCH', `${F}/submissions`, { token: reader, body: { ids: [subs[0]], followUp: today } })).status, 403)
  assert.equal((await call('POST', `${F}/submissions/${subs[0]}/notes`, { token: reader, body: { text: 'x' } })).status, 403)
  // Without the private grant the form is refused, even with content:publish (TES-697: 403 private_type_not_granted, not "not found").
  const publisher = await h.token(['content:read', 'content:write', 'content:publish'], { types: { read: ['*'] } })
  assert.equal((await call('PATCH', `${F}/submissions`, { token: publisher, body: { ids: [subs[0]], followUp: today } })).json.error.code, 'private_type_not_granted')
  assert.equal((await call('POST', `${F}/submissions/${subs[0]}/notes`, { token: publisher, body: { text: 'x' } })).json.error.code, 'private_type_not_granted')
  assert.equal((await call('GET', `${F}/submissions?assignee=me`, { anonymous: true })).status >= 401, true)
  // A project token is nobody: "me" cannot be assigned.
  const granted = await h.token(['content:read', 'content:private-fields', 'content:write', 'content:publish'], { types: { read: ['*', 'lead'] } })
  assert.equal((await call('PATCH', `${F}/submissions`, { token: granted, body: { ids: [subs[0]], assignee: 'me' } })).json.error.code, 'invalid_assignee')
  // MCP: triage with assignee and follow-up, add a note.
  const t = await mcp(granted, 'update_submission_status', { type: 'lead', ids: [subs[0]], assignee: editor.user.id, followUp: addDays(today, 1) })
  assert.ok(!t.isError, t.text)
  const n = await mcp(granted, 'add_submission_note', { type: 'lead', id: subs[0], text: 'Agent: sent the price list' })
  assert.ok(!n.isError, n.text)
  const l = await mcp(granted, 'list_submissions', { type: 'lead', assignee: editor.user.id })
  assert.ok(l.json.submissions.some((d: any) => d._id === subs[0] && d._submission.notes.some((x: any) => x.text === 'Agent: sent the price list')))
  assert.ok((await mcp(reader, 'add_submission_note', { type: 'lead', id: subs[0], text: 'no' })).isError)
})

test('automations: submission.assigned fires on a new assignee; content.upsert creates or updates', async () => {
  const svc = automations(h.app)
  const ownerUser = h.app.admin.userById(ownerId)!
  const access = h.app.identity.access({ kind: 'user', user: ownerUser }, h.pid)
  const project = h.app.project(h.pid)
  const actx = { access, project }
  const save = (def: Partial<AutomationDefinition> & Pick<AutomationDefinition, 'id' | 'trigger' | 'steps'>) => { svc.save(actx, { title: def.id, ...def } as AutomationDefinition); return svc.enable(actx, def.id) }
  save({ id: 'on-assign', trigger: { type: 'submission.assigned', form: 'lead' }, steps: [{ id: 's', type: 'set', with: { to: { expr: '$trigger.assignee' }, from: { expr: '$trigger.previous' } } }] })
  save({ id: 'only-owner', trigger: { type: 'submission.assigned', assignees: [ownerId] }, steps: [{ id: 's', type: 'set', with: { x: 1 } }] })
  save({ id: 'upsert-contact', trigger: { type: 'form.submitted', form: 'lead' }, steps: [{ id: 'u', type: 'content.upsert', with: { type: 'contact', matchBy: 'email', document: { expr: '{ "email": $trigger.submission.email, "name": $trigger.submission.name }' } } }] })
  await call('PATCH', `${F}/submissions`, { body: { ids: [subs[1]], assignee: ownerId } })
  await call('PATCH', `${F}/submissions`, { body: { ids: [subs[1]], assignee: ownerId, followUp: today } }) // same assignee: no event
  await call('PATCH', `${F}/submissions`, { body: { ids: [subs[1]], assignee: null } }) // unassigned: no event
  await svc.engine.drain()
  const runs = svc.runs(actx, { automationId: 'on-assign', limit: 10 }).runs
  assert.equal(runs.length, 1)
  assert.deepEqual(svc.getRun(actx, runs[0].id).steps[0].output, { to: ownerId, from: editor.user.id })
  assert.equal(svc.runs(actx, { automationId: 'only-owner', limit: 10 }).runs.length, 1)
  // content.upsert: a submission from a known email updates the contact, a new email creates one.
  for (const [name, email] of [['Ada Lovelace', 'ada@x.test'], ['Ola', 'ola@x.test']]) {
    const r = await call('POST', F, { anonymous: true, body: { name, email }, headers: { 'x-forwarded-for': `10.9.1.${name.length}` } })
    assert.equal(r.status, 201, r.text)
  }
  await svc.engine.drain()
  const up = svc.runs(actx, { automationId: 'upsert-contact', limit: 10 }).runs.map((r) => svc.getRun(actx, r.id))
  assert.equal(up.length, 2)
  assert.deepEqual(up.map((r) => (r.steps[0].output as { created: boolean }).created).sort(), [false, true])
  const contacts = (await call('POST', `${P}/data/query/production`, { body: { query: '*[_type == "contact" && email in ["ada@x.test", "ola@x.test"]]{_id, name, email}', perspective: 'drafts' } })).json.result
  assert.ok(contacts.some((c: any) => c._id === 'c1' && c.name === 'Ada Lovelace'), JSON.stringify(contacts))
  assert.ok(contacts.some((c: any) => c.email === 'ola@x.test'))
  for (const id of ['on-assign', 'only-owner', 'upsert-contact']) svc.disable(actx, id)
})
