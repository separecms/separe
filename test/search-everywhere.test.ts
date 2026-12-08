// TES-664: one search over every project and dataset the caller may read (GET|POST /v1/search, MCP
// search_everywhere), and date ranges on every search (updatedFrom/updatedTo, dateField with dateFrom/dateTo).
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { readBound } from '../src/search/service.ts'

const h = await securityHarness()
const { call, pid: A } = h
after(() => h.cleanup())
let B = ''
let editor: { cookie: string; csrf: string }
const code = (r: { json: any }) => r.json?.error?.code
const ids = (r: { json: any }) => (r.json.groups as any[]).flatMap((g) => g.hits.map((x: any) => `${g.project.id}/${g.dataset}/${x.id}`)).sort()
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)

const schema = { types: [
  { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'publishedAt', type: 'datetime' }, { name: 'eventDay', type: 'date' }] },
  { name: 'lead', type: 'document', visibility: 'private', fields: [{ name: 'title', type: 'string' }] },
] }
const write = async (pid: string, dataset: string, docs: Record<string, unknown>[]) => {
  const r = await call('POST', `/p/${pid}/v1/data/mutate/${dataset}`, { body: { mutations: docs.map((d) => ({ createOrReplace: d })) } })
  assert.equal(r.status, 200, r.text)
}

before(async () => {
  B = (await call('POST', '/v1/projects', { body: { name: 'Beacon' } })).json.project.id
  for (const pid of [A, B]) assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema } })).status, 200)
  assert.ok((await call('POST', `/v1/projects/${A}/datasets`, { body: { name: 'staging', visibility: 'private' } })).status < 300)
  await write(A, 'production', [
    { _id: 'a1', _type: 'post', title: 'Lighthouse keepers', publishedAt: '2026-03-10T08:00:00Z', eventDay: '2026-03-10' },
    { _id: 'a2', _type: 'post', title: 'Lighthouse history', publishedAt: '2026-05-01T08:00:00Z', eventDay: '2026-05-01' },
    { _id: 'a3', _type: 'lead', title: 'Lighthouse lead' },
  ])
  await write(A, 'staging', [{ _id: 's1', _type: 'post', title: 'Lighthouse draft for staging' }])
  await write(B, 'production', [{ _id: 'b1', _type: 'post', title: 'Lighthouse in Beacon' }])
  editor = await h.member('editor@everywhere.test', 'editor')
})

test('a session searches every project and dataset it may read, grouped per project and dataset', async () => {
  const r = await call('GET', '/v1/search?q=lighthouse')
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(ids(r), [`${A}/production/a1`, `${A}/production/a2`, `${A}/production/a3`, `${A}/staging/s1`, `${B}/production/b1`].sort())
  assert.equal(r.json.total, 5)
  assert.equal(r.json.searched, 3)
  assert.deepEqual(r.json.groups.map((g: any) => g.project.name).sort(), ['Beacon', 'Security', 'Security'])
  for (const g of r.json.groups) assert.ok(g.hits.every((x: any) => x.highlights.length && typeof x.score === 'number'))
  // POST takes the same fields as JSON, lists as arrays.
  const p = await call('POST', '/v1/search', { body: { q: 'lighthouse', projects: [B] } })
  assert.equal(p.status, 200, p.text)
  assert.deepEqual(ids(p), [`${B}/production/b1`])
  const ds = await call('POST', '/v1/search', { body: { q: 'lighthouse', datasets: ['staging'], types: ['post'] } })
  assert.deepEqual(ids(ds), [`${A}/staging/s1`])
  const small = await call('GET', '/v1/search?q=lighthouse&pageSize=1')
  const prod = small.json.groups.find((g: any) => g.project.id === A && g.dataset === 'production')
  assert.equal(prod.hits.length, 1)
  assert.equal(prod.total, 3, 'the total counts every match of the group')
})

test('an editor reaches only its own project: the other one is not found, whether it exists or not', async () => {
  const r = await call('GET', '/v1/search?q=lighthouse', editor)
  assert.equal(r.status, 200, r.text)
  assert.ok(r.json.groups.every((g: any) => g.project.id === A), JSON.stringify(r.json.groups))
  const other = await call('POST', '/v1/search', { body: { q: 'lighthouse', projects: [B] }, ...editor })
  const none = await call('POST', '/v1/search', { body: { q: 'lighthouse', projects: ['nosuchproject'] }, ...editor })
  assert.equal(other.status, 404); assert.equal(none.status, 404)
  assert.equal(code(other), 'not_found')
  assert.equal(other.json.error.message.replace(B, 'x'), none.json.error.message.replace('nosuchproject', 'x'), 'the same answer for a project out of reach and one that does not exist')
  assert.ok(other.json.error.hint)
})

test('a project token searches its project, its datasets and the types it may read', async () => {
  const staging = await h.token(['content:read'], { datasets: ['staging'] })
  const r = await call('GET', '/v1/search?q=lighthouse', { token: staging })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(ids(r), [`${A}/staging/s1`])
  // A token limited to public types never sees the private lead.
  const posts = await h.token(['content:read'], { types: { read: ['post'], write: null } })
  const p = await call('GET', '/v1/search?q=lighthouse', { token: posts })
  assert.equal(p.status, 200, p.text)
  assert.ok(!ids(p).some((x) => x.endsWith('/a3')), 'the private type stays hidden')
  assert.ok(ids(p).some((x) => x.endsWith('/a1')))
  // Published only: the anonymous rules of each dataset are not loosened by a token's visibility=public.
  const pub = await call('GET', '/v1/search?q=lighthouse&visibility=public', { token: staging })
  assert.equal(pub.status, 200, pub.text)
})

test('without a sign-in or a token the search of every project is refused', async () => {
  const r = await call('GET', '/v1/search?q=lighthouse', { anonymous: true })
  assert.equal(r.status, 401)
  assert.equal(code(r), 'unauthorized')
  assert.ok(r.json.error.hint)
})

test('fields of one dataset\'s search are refused with a hint; q is required', async () => {
  for (const [k, v] of [['facets', 'type'], ['site', 'web'], ['page', '2'], ['terms', 't1'], ['projection', '{_id}']]) {
    const r = await call('GET', `/v1/search?q=lighthouse&${k}=${v}`)
    assert.equal(r.status, 400, `${k}: ${r.text}`)
    assert.ok(r.json.error.hint, k)
  }
  assert.equal((await call('GET', '/v1/search')).status, 400)
  assert.equal((await call('GET', '/v1/search?q=lighthouse&pageSize=999')).status, 400)
})

test('updatedFrom and updatedTo: the last change, a date covers its whole day', async () => {
  const today = await call('GET', `/v1/search?q=lighthouse&updatedFrom=${day(0)}&updatedTo=${day(0)}`)
  assert.equal(today.status, 200, today.text)
  assert.equal(today.json.total, 5)
  const future = await call('GET', `/v1/search?q=lighthouse&updatedFrom=${day(1)}`)
  assert.equal(future.json.total, 0)
  assert.deepEqual(future.json.groups, [])
  const past = await call('GET', `/v1/search?q=lighthouse&updatedTo=${day(-1)}`)
  assert.equal(past.json.total, 0)
  // One dataset's search takes the same range (the index filters it, no candidate cap).
  const one = await call('GET', `/p/${A}/v1/search/production?q=lighthouse&perspective=drafts&updatedFrom=${day(1)}`)
  assert.equal(one.status, 200, one.text)
  assert.equal(one.json.total, 0)
  assert.equal(one.json.capped, undefined)
  const now = await call('GET', `/p/${A}/v1/search/production?q=lighthouse&perspective=drafts&updatedFrom=${new Date(Date.now() - 3_600_000).toISOString()}`)
  assert.equal(now.json.total, 3)
})

test('dateField with dateFrom and dateTo: a datetime field and a date field, inclusive ends', async () => {
  const march = await call('POST', '/v1/search', { body: { q: 'lighthouse', dateField: 'publishedAt', dateFrom: '2026-03-01', dateTo: '2026-03-31' } })
  assert.equal(march.status, 200, march.text)
  assert.deepEqual(ids(march), [`${A}/production/a1`])
  const may = await call('POST', '/v1/search', { body: { q: 'lighthouse', dateField: 'eventDay', dateFrom: '2026-05-01', dateTo: '2026-05-01' } })
  assert.deepEqual(ids(may), [`${A}/production/a2`], 'a date field equal to both ends is inside')
  const open = await call('POST', '/v1/search', { body: { q: 'lighthouse', dateField: 'publishedAt', dateFrom: '2026-04-01' } })
  assert.deepEqual(ids(open), [`${A}/production/a2`], 'documents without the field are left out')
  // With the caller's own filter, both apply.
  const both = await call('POST', '/v1/search', { body: { q: 'lighthouse', dateField: 'publishedAt', dateFrom: '2026-01-01', filter: 'title match "keepers"' } })
  assert.deepEqual(ids(both), [`${A}/production/a1`])
  // _updatedAt goes to the index's own range.
  const upd = await call('POST', '/v1/search', { body: { q: 'lighthouse', dateField: '_updatedAt', dateFrom: day(1) } })
  assert.equal(upd.json.total, 0)
})

test('bad date ranges are 400 with a hint', async () => {
  const cases: Record<string, unknown>[] = [
    { updatedFrom: 'yesterday' }, { updatedFrom: '2026-02-30' }, { updatedTo: '2026-01-01T10:00:00' }, // no zone
    { updatedFrom: '2026-02-01', updatedTo: '2026-01-01' },
    { dateFrom: '2026-01-01' }, { dateField: 'publishedAt' }, { dateField: 'bad field!', dateFrom: '2026-01-01' },
    { dateField: '_updatedAt', dateFrom: '2026-01-01', updatedFrom: '2026-01-01' },
  ]
  for (const extra of cases) {
    const r = await call('POST', '/v1/search', { body: { q: 'lighthouse', ...extra } })
    assert.equal(r.status, 400, `${JSON.stringify(extra)}: ${r.text}`)
    assert.ok(r.json.error.hint, JSON.stringify(extra))
    const one = await call('POST', `/p/${A}/v1/search/production`, { body: { q: 'lighthouse', perspective: 'drafts', ...extra } })
    assert.equal(one.status, 400, `one dataset ${JSON.stringify(extra)}`)
  }
})

test('the bounds: a date is its UTC day, a datetime its own instant, ends exclusive inside', () => {
  assert.equal(readBound('2026-01-31', 'x', false), '2026-01-31T00:00:00.000Z')
  assert.equal(readBound('2026-01-31', 'x', true), '2026-02-01T00:00:00.000Z')
  assert.equal(readBound('2026-01-31T09:00:00+02:00', 'x', false), '2026-01-31T07:00:00.000Z')
  assert.equal(readBound('2026-01-31T09:00:00Z', 'x', true), '2026-01-31T09:00:00.001Z')
  assert.equal(readBound('', 'x', false), undefined)
})

test('MCP search_everywhere: a personal agent token searches its user\'s projects; search_documents takes the dates', async () => {
  const pt = await call('POST', '/v1/auth/agent-tokens', { ...editor, body: { label: 'finder' } })
  assert.equal(pt.status, 201, pt.text)
  const mcp = async (name: string, args: Record<string, unknown>, path = '/mcp?toolsets=all') => {
    const r = await call('POST', path, { token: pt.json.secret, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
    assert.equal(r.status, 200, r.text)
    return r.json.result as { isError?: boolean; structuredContent?: any; content: { text: string }[] }
  }
  const list = await call('POST', '/mcp?toolsets=all', { token: pt.json.secret, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })
  const tool = list.json.result.tools.find((t: any) => t.name === 'search_everywhere')
  assert.ok(tool, 'listed')
  assert.equal(tool.annotations.readOnlyHint, true)
  const r = await mcp('search_everywhere', { q: 'lighthouse' })
  assert.equal(r.isError, false, JSON.stringify(r))
  const groups = r.structuredContent.groups as any[]
  assert.ok(groups.length && groups.every((g) => g.project.id === A), 'only the editor\'s project')
  assert.ok(groups.some((g) => g.hits.some((x: any) => x.id === 'a1')))
  const bad = await mcp('search_everywhere', { q: 'lighthouse', projects: [B] })
  assert.equal(bad.isError, true)
  const ranged = await mcp('search_everywhere', { q: 'lighthouse', dateField: 'publishedAt', dateFrom: '2026-04-01', dateTo: '2026-12-31' })
  assert.deepEqual(ranged.structuredContent.groups.flatMap((g: any) => g.hits.map((x: any) => x.id)), ['a2'])
  const one = await mcp('search_documents', { project: A, q: 'lighthouse', updatedFrom: day(1) }, `/mcp?project=${A}&toolsets=all`)
  assert.equal(one.isError, false, JSON.stringify(one))
  assert.equal(one.structuredContent.total, 0)
})
