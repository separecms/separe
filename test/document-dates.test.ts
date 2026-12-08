// 0.29: WordPress-like document dates. Covers the type options (options.dates, options.schedule) and their
// meta-validation, the publish path (published filled only when empty, updated set unless minorChange, the future-date
// warning, scheduled and release publishes), scheduling_disabled on HTTP and MCP with the denial paths, _createdAt kept
// on admin imports (mutate keepCreatedAt, items import) and ignored for others, and the desk list date filters
// (admin/src/lib/datefilter.ts: every preset boundary, custom ranges, with search, language, counts and paging).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { documentsArchive } from './archive-helpers.ts' // TES-517 C13
import { securityHarness } from './security-helpers.ts'
import { checkSchema } from '../src/schema/meta.ts'
import { releases } from '../src/releases/service.ts'
import { dateClause, dateFieldOptions, dateRange, formatDateFilter, parseDateFilter, type DateFilter } from '../admin/src/lib/datefilter.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const act = (actions: unknown[], token?: string) => h.call('POST', `${P}/data/actions/production`, { body: { actions }, token })
const mutate = (mutations: unknown[], opts: { token?: string; keepCreatedAt?: boolean } = {}) =>
  h.call('POST', `${P}/data/mutate/production${opts.keepCreatedAt ? '?keepCreatedAt=1' : ''}`, { body: { mutations }, token: opts.token })
const get = async (id: string) => (await h.call('POST', `${P}/data/query/production`, { body: { query: '*[_id == $id][0]', params: { id }, perspective: 'raw' } })).json.result
let rpc = 0
async function tool(token: string, name: string, args: Record<string, unknown>) {
  const r = (await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } } })).json
  if (r.error) return { ok: false, data: { code: `jsonrpc_${r.error.code}`, message: r.error.message } }
  const text = r.result.content[0].text
  let parsed: any
  try { parsed = JSON.parse(text) } catch { parsed = text }
  return { ok: !r.result.isError, data: r.result.isError ? parsed.error : parsed }
}

const TYPES = [
  { name: 'post', type: 'document', i18n: 'document', options: { dates: { published: 'publishedAt', updated: 'updatedAt' } }, fields: [
    { name: 'title', type: 'string', validation: { required: true } },
    { name: 'publishedAt', type: 'datetime', validation: { required: true } },
    { name: 'updatedAt', type: 'datetime' },
  ] },
  { name: 'event', type: 'document', options: { dates: { published: 'day' }, schedule: false }, fields: [{ name: 'title', type: 'string' }, { name: 'day', type: 'date' }] },
  { name: 'note', type: 'document', fields: [{ name: 'title', type: 'string' }] },
]
let admin = '', publisher = '', writer = ''

test('setup: locales, schema with type options, tokens', async () => {
  assert.equal((await h.call('PATCH', `/v1/projects/${h.pid}/i18n`, { body: { i18n: { languages: [{ id: 'en', title: 'English' }, { id: 'sk', title: 'Slovak' }], defaultLanguage: 'en' } } })).status, 200)
  const r = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: TYPES } } })
  assert.equal(r.status, 200, r.text)
  admin = await h.token(['admin'])
  publisher = await h.token(['content:read', 'content:write', 'content:publish'])
  writer = await h.token(['content:read', 'content:write'])
})

// ------------------------------------------------------------------------------------------------ meta-validation

test('meta: valid options pass; plugin keys in options are left alone', () => {
  assert.deepEqual(checkSchema({ types: TYPES }), [])
  assert.deepEqual(checkSchema({ types: [{ name: 'a', type: 'document', options: { schedule: true, aiAssist: { exclude: true } }, fields: [] }] }), [])
})

test('meta: missing field, wrong field type, localized, same field, bad shapes, object types', () => {
  const issues = (options: unknown, fields: unknown[] = [{ name: 'when', type: 'datetime' }, { name: 'title', type: 'string' }, { name: 'day', type: 'date' }, { name: 'loc', type: 'datetime', localized: true }], type = 'document') =>
    checkSchema({ types: [{ name: 'a', type, options, fields }] }).map((i) => `${i.path}: ${i.message}`)
  const missing = issues({ dates: { published: 'publishedAt' } })
  assert.equal(missing.length, 1)
  assert.match(missing[0], /^types\[0\]\.options\.dates\.published: .*"publishedAt", which is not a field of this type.*date or datetime fields of this type: when, day/)
  assert.match(issues({ dates: { published: 'title' } })[0], /must be a date or datetime field; "title" is a string field/)
  assert.match(issues({ dates: { updated: 'day' } })[0], /dates\.updated must be a datetime field; "day" is a date field/, 'updated needs a time')
  assert.deepEqual(issues({ dates: { published: 'day', updated: 'when' } }), [], 'a date field may be the published date')
  assert.match(issues({ dates: { published: 'loc' } })[0], /cannot be a localized field/)
  assert.match(issues({ dates: { published: 'when', updated: 'when' } })[0], /must be different fields/)
  assert.match(issues({ dates: { created: 'when' } })[0], /Unknown date "created"/)
  assert.match(issues({ dates: 'when' })[0], /dates must be an object/)
  assert.match(issues({ dates: { published: 3 } })[0], /must name a date or datetime field/)
  assert.match(issues({ schedule: 'no' })[0], /schedule must be true or false/)
  assert.match(issues('x')[0], /options must be an object/)
  assert.match(issues({ schedule: false }, [], 'object').join('\n'), /options\.schedule applies to document types only/)
  assert.match(issues({ dates: {} }, [{ name: 'title', type: 'string' }]).join('\n') + issues({ dates: { published: 'x' } }, [{ name: 'title', type: 'string' }])[0], /Add a top-level date or datetime field/)
})

test('meta: the schema API refuses invalid options with invalid_schema and the path', async () => {
  const r = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [{ ...TYPES[0], options: { dates: { published: 'nope' } } }, ...TYPES.slice(1)] } } })
  assert.equal(r.status, 422)
  assert.equal(r.json.error.code, 'invalid_schema')
  assert.equal(r.json.error.details[0].path, 'types[0].options.dates.published')
})

test('get_schema: the digest names the dates and "no scheduling"', async () => {
  const r = await tool(admin, 'get_schema', {})
  const text = JSON.stringify(r.data)
  assert.match(text, /post.*\[dates: published=publishedAt \(set on first publish\), updated=updatedAt \(set on publish unless minorChange\)\]/)
  assert.match(text, /event.*\[dates: published=day \(set on first publish\)\] \[no scheduling\]/)
  const full = await tool(admin, 'get_schema', { type: 'event', format: 'full' })
  assert.match(JSON.stringify(full.data), /"schedule":false/)
})

// ------------------------------------------------------------------------------------------------ publish path

test('publish: an empty published date is filled with the publish time; updated is set; a required published date does not block the draft', async () => {
  const c = await act([{ actionType: 'sanity.action.document.create', publishedId: 'p1', attributes: { _type: 'post', title: 'First' } }])
  assert.equal(c.status, 200, c.text)
  const info = await h.call('GET', `${P}/data/info/production/p1`)
  assert.equal(info.status, 200, info.text)
  assert.deepEqual(info.json.validation.errors, [], 'the publish fills publishedAt, so the draft is publishable')
  const before = Date.now()
  const pub = await act([{ actionType: 'sanity.action.document.publish', publishedId: 'p1' }])
  assert.equal(pub.status, 200, pub.text)
  assert.equal(pub.json.warnings, undefined)
  const d = await get('p1')
  assert.ok(Date.parse(d.publishedAt) >= before - 1000 && Date.parse(d.publishedAt) <= Date.now(), d.publishedAt)
  assert.equal(d.updatedAt, d.publishedAt, 'both are the publish time')
  // The published document itself must have the date (required): a direct write without it is refused.
  const direct = await mutate([{ createOrReplace: { _id: 'p-direct', _type: 'post', title: 'Direct' } }])
  assert.equal(direct.status, 422)
  assert.equal(direct.json.error.code, 'validation_failed')
})

test('publish: an existing (back-dated) published date is never overwritten; updated moves unless minorChange', async () => {
  await act([{ actionType: 'sanity.action.document.edit', publishedId: 'p1', patch: { set: { title: 'Second', publishedAt: '2020-05-01T10:00:00.000Z' } } }, { actionType: 'sanity.action.document.publish', publishedId: 'p1' }])
  const a = await get('p1')
  assert.equal(a.publishedAt, '2020-05-01T10:00:00.000Z', 'back-dated by hand')
  assert.ok(Date.parse(a.updatedAt) > Date.parse('2026-01-01'))
  // Minor change: the updated date stays as it was.
  await act([{ actionType: 'sanity.action.document.edit', publishedId: 'p1', patch: { set: { title: 'Typo fixed', updatedAt: '2021-01-01T00:00:00.000Z' } } }])
  const minor = await act([{ actionType: 'sanity.action.document.publish', publishedId: 'p1', minorChange: true }])
  assert.equal(minor.status, 200, minor.text)
  const b = await get('p1')
  assert.equal(b.title, 'Typo fixed')
  assert.equal(b.updatedAt, '2021-01-01T00:00:00.000Z', 'kept (also the hand-set value)')
  assert.equal(b.publishedAt, '2020-05-01T10:00:00.000Z')
  // Not a minor change: set to now.
  await act([{ actionType: 'sanity.action.document.edit', publishedId: 'p1', patch: { set: { title: 'Rewritten' } } }, { actionType: 'sanity.action.document.publish', publishedId: 'p1' }])
  assert.ok(Date.parse((await get('p1')).updatedAt) > Date.parse('2026-01-01'))
  const bad = await act([{ actionType: 'sanity.action.document.publish', publishedId: 'p1', minorChange: 'yes' }])
  assert.equal(bad.status, 400)
  assert.match(bad.json.error.message, /minorChange must be true or false/)
})

test('publish: types without options.dates are untouched; a date field gets the day', async () => {
  await act([{ actionType: 'sanity.action.document.create', publishedId: 'n1', attributes: { _type: 'note', title: 'Note' } }, { actionType: 'sanity.action.document.publish', publishedId: 'n1' }])
  const n = await get('n1')
  assert.deepEqual(Object.keys(n).filter((k) => !k.startsWith('_')), ['title'])
  await act([{ actionType: 'sanity.action.document.create', publishedId: 'e1', attributes: { _type: 'event', title: 'Meetup' } }, { actionType: 'sanity.action.document.publish', publishedId: 'e1' }])
  assert.match((await get('e1')).day, /^\d{4}-\d{2}-\d{2}$/)
})

test('publish: a future published date publishes now with a published_date_in_future warning (HTTP and MCP); dry runs warn too', async () => {
  const future = new Date(Date.now() + 7 * 86400e3).toISOString()
  await act([{ actionType: 'sanity.action.document.create', publishedId: 'p2', attributes: { _type: 'post', title: 'Later', publishedAt: future } }])
  const dry = await h.call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.publish', publishedId: 'p2' }], dryRun: true } })
  assert.equal(dry.json.warnings?.[0]?.code, 'published_date_in_future')
  const r = await act([{ actionType: 'sanity.action.document.publish', publishedId: 'p2' }])
  assert.equal(r.status, 200)
  assert.equal(r.json.warnings.length, 1)
  assert.equal(r.json.warnings[0].code, 'published_date_in_future')
  assert.equal(r.json.warnings[0].id, 'p2')
  assert.match(r.json.warnings[0].hint, /schedule_document/)
  assert.equal((await get('p2')).publishedAt, future, 'kept as set')
  // MCP publish with minorChange keeps updated, and reports the same warning.
  await act([{ actionType: 'sanity.action.document.edit', publishedId: 'p2', patch: { set: { title: 'Later, minor', updatedAt: '2022-02-02T00:00:00.000Z' } } }])
  const m = await tool(publisher, 'publish', { ids: ['p2'], minorChange: true })
  assert.ok(m.ok, JSON.stringify(m.data))
  assert.equal(m.data.warnings[0].code, 'published_date_in_future')
  const d = await get('p2')
  assert.equal(d.title, 'Later, minor')
  assert.equal(d.updatedAt, '2022-02-02T00:00:00.000Z')
})

test('scheduled and release publishes maintain the dates too', async () => {
  const svc = releases(h.app)
  await act([{ actionType: 'sanity.action.document.create', publishedId: 'p3', attributes: { _type: 'post', title: 'Scheduled' } }])
  const at = new Date(Date.now() + 3600e3).toISOString()
  const s = await h.call('POST', `${P}/schedules/production`, { body: { documentId: 'p3', at } })
  assert.equal(s.status, 201, s.text)
  const run = svc.runDue(new Date(Date.now() + 2 * 3600e3))
  assert.deepEqual(run.schedules.map((x) => x.ok), [true])
  const d = await get('p3')
  assert.ok(d.publishedAt && d.updatedAt, 'filled by the scheduled publish')
  // Release publish: the version's empty updated date is set.
  const rel = await act([{ actionType: 'sanity.action.release.create', releaseId: 'rdates', metadata: { title: 'Dates', releaseType: 'asap' } },
    { actionType: 'sanity.action.document.edit', publishedId: 'p3', versionId: 'versions.rdates.p3', patch: { set: { title: 'In a release' }, unset: ['updatedAt'] } }])
  assert.equal(rel.status, 200, rel.text)
  assert.equal((await act([{ actionType: 'sanity.action.release.publish', releaseId: 'rdates' }])).status, 200)
  const after = await get('p3')
  assert.equal(after.title, 'In a release')
  assert.ok(after.updatedAt, 'set by the release publish')
  assert.equal(after.publishedAt, d.publishedAt, 'never overwritten')
})

// ------------------------------------------------------------------------------------------------ scheduling disabled

test('schedule: false refuses single-document schedules (HTTP and MCP) with scheduling_disabled; denials come first', async () => {
  await act([{ actionType: 'sanity.action.document.edit', publishedId: 'e1', patch: { set: { title: 'Meetup 2' } } }])
  const at = new Date(Date.now() + 3600e3).toISOString()
  const r = await h.call('POST', `${P}/schedules/production`, { body: { documentId: 'e1', at } })
  assert.equal(r.status, 422)
  assert.equal(r.json.error.code, 'scheduling_disabled')
  assert.match(r.json.error.hint, /Publish or unpublish it now/)
  const m = await tool(publisher, 'schedule_document', { documentId: 'e1', at })
  assert.equal(m.ok, false)
  assert.equal(m.data.code, 'scheduling_disabled')
  // Without content:publish the answer is the permission error, not the type's setting.
  const w = await h.call('POST', `${P}/schedules/production`, { body: { documentId: 'e1', at }, token: writer })
  assert.equal(w.status, 403)
  const wm = await tool(writer, 'schedule_document', { documentId: 'e1', at })
  assert.equal(wm.ok, false)
  assert.notEqual(wm.data.code, 'scheduling_disabled')
  // A type that allows scheduling still schedules; nothing was created for e1.
  assert.equal((await h.call('GET', `${P}/schedules/production?documentId=e1`)).json.schedules.length, 0)
})

// ------------------------------------------------------------------------------------------------ _createdAt on import

test('_createdAt: a first publish keeps the draft\'s creation time', async () => {
  await act([{ actionType: 'sanity.action.document.create', publishedId: 'p4', attributes: { _type: 'post', title: 'Created first' } }])
  const draft = await get('drafts.p4')
  await new Promise((r) => setTimeout(r, 15))
  await act([{ actionType: 'sanity.action.document.publish', publishedId: 'p4' }])
  assert.equal((await get('p4'))._createdAt, draft._createdAt)
})

test('_createdAt: mutate keepCreatedAt keeps it for admins only; existing documents keep theirs', async () => {
  const old = '2019-03-04T05:06:07.000Z'
  const doc = (id: string) => ({ createOrReplace: { _id: id, _type: 'note', title: id, _createdAt: old } })
  assert.equal((await mutate([doc('k-admin')], { token: admin, keepCreatedAt: true })).status, 200)
  assert.equal((await get('k-admin'))._createdAt, old)
  assert.equal((await mutate([doc('k-session')], { keepCreatedAt: true })).status, 200, 'the owner session is an admin too')
  assert.equal((await get('k-session'))._createdAt, old)
  assert.equal((await mutate([doc('k-pub')], { token: publisher, keepCreatedAt: true })).status, 200, 'non-admins: ignored, not refused')
  assert.notEqual((await get('k-pub'))._createdAt, old)
  assert.equal((await mutate([doc('k-flagless')], { token: admin })).status, 200)
  assert.notEqual((await get('k-flagless'))._createdAt, old, 'only with the flag')
  assert.equal((await mutate([{ createOrReplace: { _id: 'k-pub', _type: 'note', title: 'again', _createdAt: old } }], { token: admin, keepCreatedAt: true })).status, 200)
  assert.notEqual((await get('k-pub'))._createdAt, old, 'an existing document keeps its creation time')
  assert.equal((await mutate([{ createOrReplace: { _id: 'k-future', _type: 'note', title: 'f', _createdAt: '2999-01-01T00:00:00Z' } }], { token: admin, keepCreatedAt: true })).status, 200)
  assert.notEqual((await get('k-future'))._createdAt, '2999-01-01T00:00:00.000Z', 'future creation times are ignored')
  const m = await tool(admin, 'mutate', { mutations: [doc('k-mcp')], keepCreatedAt: true })
  assert.ok(m.ok, JSON.stringify(m.data))
  assert.equal((await get('k-mcp'))._createdAt, old)
})

test('_createdAt: the document import keeps it for admins (also after the first publish), not for other importers', async () => {
  const old = '2018-08-08T08:08:08.000Z'
  const file = async (id: string) => documentsArchive([{ _id: `drafts.${id}`, _type: 'post', _createdAt: old, _updatedAt: old, _rev: 'x', title: id, _lang: 'en' }] as never)
  const gz = { 'content-type': 'application/gzip' }
  const a = await h.call('POST', `${P}/import/production`, { raw: await file('imp-admin') as BodyInit, headers: gz, token: admin })
  assert.equal(a.status, 201, a.text)
  assert.equal((await get('drafts.imp-admin'))._createdAt, old)
  await act([{ actionType: 'sanity.action.document.publish', publishedId: 'imp-admin' }])
  assert.equal((await get('imp-admin'))._createdAt, old, 'kept by the first publish')
  const b = await h.call('POST', `${P}/import/production`, { raw: await file('imp-pub') as BodyInit, headers: gz, token: publisher })
  assert.equal(b.status, 201, b.text)
  assert.notEqual((await get('drafts.imp-pub'))._createdAt, old)
})

// ------------------------------------------------------------------------------------------------ list date filters

// Local calendar times around a fixed "now" (Thursday 12 Nov 2026, noon, local time).
const NOW = new Date(2026, 10, 12, 12, 0, 0)
const at = (y: number, m: number, d: number, hh = 0, mm = 0) => new Date(y, m - 1, d, hh, mm).toISOString()
const SPOTS: [string, string][] = [
  ['todaystart', at(2026, 11, 12)], ['today', at(2026, 11, 12, 8)], ['ydaylate', at(2026, 11, 11, 23, 59)], ['d7start', at(2026, 11, 6)],
  ['d7before', at(2026, 11, 5, 23, 59)], ['d30start', at(2026, 10, 14)], ['d30before', at(2026, 10, 13, 23, 59)], ['jan1', at(2026, 1, 1)],
  ['lastyear', at(2025, 12, 31, 23, 59)], ['tomorrow', at(2026, 11, 13)], ['nextyear', at(2027, 1, 1)],
]
const ids = (names: string[]) => names.map((n) => `f-${n}`).sort()

test('list filters: fixtures (published date, created date, languages, titles)', async () => {
  const docs = SPOTS.map(([n, iso], i) => ({ createOrReplace: { _id: `f-${n}`, _type: 'post', title: `${i % 2 ? 'Alpha' : 'Beta'} ${n}`, publishedAt: iso, _lang: i % 3 ? 'en' : 'sk', _createdAt: iso } }))
  const r = await mutate(docs, { token: admin, keepCreatedAt: true })
  assert.equal(r.status, 200, r.text)
  const days: [string, string][] = [['ev-11', '2026-11-11'], ['ev-12', '2026-11-12'], ['ev-13', '2026-11-13']]
  assert.equal((await mutate(days.map(([id, day]) => ({ createOrReplace: { _id: id, _type: 'event', title: id, day } })))).status, 200)
})

async function list(filter: DateFilter | null, opts: { kind?: 'date' | 'datetime'; type?: string; search?: string; language?: string; from?: number; size?: number } = {}) {
  const clause = dateClause(filter, opts.kind ?? 'datetime', NOW)
  // The shape of admin/src/lib/doclist.ts pageQuery: one filter for the count and the page.
  let f = '_type in $_types && (string::startsWith(_id, "f-") || string::startsWith(_id, "ev-"))'
  if (opts.language) f += ' && coalesce(_lang, $_defaultLocale) == $_language'
  if (opts.search) f += ' && [title, _id] match $_q'
  if (clause) f += ` && ${clause.filter}`
  const from = opts.from ?? 0, size = opts.size ?? 50
  const query = `{"total": count(*[${f}]), "items": *[${f}] | order(_id asc)[$_from...$_to]{_id}}`
  const params = { _types: [opts.type ?? 'post'], _from: from, _to: from + size, ...(opts.language ? { _language: opts.language, _defaultLocale: 'en' } : {}), ...(opts.search ? { _q: `${opts.search}*` } : {}), ...clause?.params }
  const r = await h.call('POST', `${P}/data/query/production`, { body: { query, params, perspective: 'drafts' } })
  assert.equal(r.status, 200, r.text)
  return { total: r.json.result.total as number, ids: (r.json.result.items as { _id: string }[]).map((x) => x._id) }
}

test('list filters: each preset on a datetime field, boundaries included at the start and excluded at the end', async () => {
  const pf = (preset: DateFilter['preset']) => ({ field: 'publishedAt', preset })
  assert.deepEqual((await list(pf('today'))).ids, ids(['today', 'todaystart']))
  assert.deepEqual((await list(pf('7d'))).ids, ids(['today', 'todaystart', 'ydaylate', 'd7start']))
  assert.deepEqual((await list(pf('30d'))).ids, ids(['today', 'todaystart', 'ydaylate', 'd7start', 'd7before', 'd30start']))
  assert.deepEqual((await list(pf('year'))).ids, ids(['today', 'todaystart', 'ydaylate', 'd7start', 'd7before', 'd30start', 'd30before', 'jan1', 'tomorrow']))
  assert.equal((await list(null)).total, SPOTS.length, 'no filter: everything')
})

test('list filters: custom ranges (inclusive days, open ends) and the system creation date', async () => {
  const c = (from?: string, to?: string, field = 'publishedAt'): DateFilter => ({ field, preset: 'custom', ...(from ? { from } : {}), ...(to ? { to } : {}) })
  assert.deepEqual((await list(c('2026-11-05', '2026-11-11'))).ids, ids(['d7before', 'd7start', 'ydaylate']))
  assert.deepEqual((await list(c('2026-11-13'))).ids, ids(['tomorrow', 'nextyear']))
  assert.deepEqual((await list(c(undefined, '2025-12-31'))).ids, ids(['lastyear']))
  assert.deepEqual((await list(c('2026-11-12', '2026-11-12'))).ids, ids(['today', 'todaystart']))
  assert.equal(dateClause(c(), 'datetime', NOW), null, 'an empty custom range filters nothing')
  // _createdAt was imported with the same instants (future ones were refused: those documents were created now).
  const past = (r: { ids: string[] }) => r.ids.filter((id) => id !== 'f-tomorrow' && id !== 'f-nextyear')
  assert.deepEqual(past(await list({ field: '_createdAt', preset: '7d' })), ids(['today', 'todaystart', 'ydaylate', 'd7start']))
  assert.deepEqual((await list(c('2026-01-01', '2026-01-01', '_createdAt'))).ids, ids(['jan1']))
})

test('list filters: date fields compare calendar days', async () => {
  const ev = (f: DateFilter) => list(f, { kind: 'date', type: 'event' }).then((r) => r.ids)
  assert.deepEqual(await ev({ field: 'day', preset: 'today' }), ['ev-12'])
  assert.deepEqual(await ev({ field: 'day', preset: '7d' }), ['ev-11', 'ev-12'])
  assert.deepEqual(await ev({ field: 'day', preset: 'custom', from: '2026-11-12' }), ['ev-12', 'ev-13'])
})

test('list filters: combined with search and language, counted and paged', async () => {
  const f: DateFilter = { field: 'publishedAt', preset: 'year' }
  const all = await list(f)
  const alpha = await list(f, { search: 'alpha' })
  assert.ok(alpha.total > 0 && alpha.total < all.total)
  assert.ok(alpha.ids.every((id) => all.ids.includes(id)))
  const sk = await list(f, { language: 'sk' })
  const both = await list(f, { language: 'sk', search: 'alpha' })
  assert.ok(both.ids.every((id) => sk.ids.includes(id) && alpha.ids.includes(id)))
  assert.equal(both.total, both.ids.length)
  // Pages of 4: the count is the full total, pages do not overlap and add up to the whole list.
  const p1 = await list(f, { size: 4 }), p2 = await list(f, { size: 4, from: 4 }), p3 = await list(f, { size: 4, from: 8 })
  assert.equal(p1.total, all.total)
  assert.deepEqual([...p1.ids, ...p2.ids, ...p3.ids], all.ids)
  assert.equal(p1.ids.length, 4)
})

test('list filters: URL form, field options and local ranges', () => {
  for (const f of [{ field: 'publishedAt', preset: '7d' }, { field: '_createdAt', preset: 'custom', from: '2026-01-01', to: '2026-02-01' }, { field: 'x', preset: 'custom', to: '2026-02-01' }] as DateFilter[]) {
    assert.deepEqual(parseDateFilter(formatDateFilter(f)), f)
  }
  for (const bad of ['', 'publishedAt', ':7d', 'publishedAt:soon', 'a b:7d', 'x:..', 'x:2026-1-1..']) assert.equal(parseDateFilter(bad), null, bad)
  const opts = dateFieldOptions([{ name: 'post', fields: TYPES[0].fields, options: TYPES[0].options as never }])
  assert.deepEqual(opts.map((o) => o.field), ['publishedAt', 'updatedAt', '_createdAt', '_updatedAt'])
  assert.deepEqual(dateFieldOptions([{ name: 'note', fields: [] }]).map((o) => o.field), ['_createdAt', '_updatedAt'])
  assert.equal(dateFieldOptions([{ name: 'event', fields: TYPES[1].fields, options: TYPES[1].options as never }])[0].kind, 'date')
  // Mixed lists offer a type date only when every type names the same field.
  assert.deepEqual(dateFieldOptions([{ name: 'post', fields: TYPES[0].fields, options: TYPES[0].options as never }, { name: 'note', fields: [] }]).map((o) => o.field), ['_createdAt', '_updatedAt'])
  const r = dateRange({ field: 'x', preset: 'year' }, NOW)!
  assert.equal(r.from!.getTime(), new Date(2026, 0, 1).getTime())
  assert.equal(r.to!.getTime(), new Date(2027, 0, 1).getTime())
})
