// TES-411 (large page trees) and TES-410 (the tree picker's reads). A seeded tree of 20,000+ pages (built here, nothing
// committed): the whole-tree read stops at 5,000 pages, fullUpTo switches to one level, levels page with offset/limit,
// search and id lookups run on the server with their ancestors, a move in a level of thousands of siblings writes a
// handful of pages, get_page_tree pages through a long level, and a reference filter marks the pages that may be picked
// (evaluated as the caller, with its denial paths). Timings are reported as test diagnostics.
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { MAX_TREE_NODES } from '../src/tree/service.ts'

const h = await securityHarness()
const { call, http, pid } = h
after(() => h.cleanup())

const KB = { name: 'kb', type: 'document', title: 'Knowledge base', tree: {}, fields: [
  { name: 'title', type: 'string', validation: { required: true } },
  { name: 'audience', type: 'string', options: { list: ['staff', 'public'] } },
] }
const ref = (id: string) => ({ _type: 'reference', _ref: id })
const DS = 'production'
const tree = (qs = '', opts: Record<string, unknown> = {}) => call('GET', `/p/${pid}/v1/tree/${DS}/kb${qs}`, opts)
const SECTIONS = 20, SUBS = 10, LEAVES = 100, FLAT = 6000
const TOTAL = SECTIONS * (1 + SUBS * (1 + LEAVES)) + 1 + FLAT
const timed = async <T>(t: { diagnostic: (m: string) => void }, label: string, f: () => Promise<T>): Promise<T> => {
  const t0 = performance.now()
  const r = await f()
  t.diagnostic(`${label}: ${Math.round(performance.now() - t0)} ms`)
  return r
}

before(async () => {
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [KB] } } })).status, 200)
  // 20 sections › 10 chapters › 100 pages (22,220 pages), plus one section with 6,000 child pages in a single level.
  const docs: Record<string, unknown>[] = []
  for (let s = 0; s < SECTIONS; s++) {
    docs.push({ _id: `s${s}`, _type: 'kb', title: `Section ${s}`, order: (s + 1) * 10 })
    for (let c = 0; c < SUBS; c++) {
      docs.push({ _id: `s${s}c${c}`, _type: 'kb', title: `Chapter ${c}`, parent: ref(`s${s}`), order: (c + 1) * 10 })
      for (let p = 0; p < LEAVES; p++) docs.push({ _id: `s${s}c${c}p${p}`, _type: 'kb', title: p === 7 ? 'Overview' : `Page ${s}.${c}.${p}`, parent: ref(`s${s}c${c}`), order: (p + 1) * 10, audience: p % 2 ? 'staff' : 'public' })
    }
  }
  docs.push({ _id: 'flat', _type: 'kb', title: 'Glossary', order: 9999 })
  for (let i = 0; i < FLAT; i++) docs.push({ _id: `g${i}`, _type: 'kb', title: `Term ${String(i).padStart(5, '0')}`, parent: ref('flat'), order: (i + 1) * 10 })
  for (let i = 0; i < docs.length; i += 1000) {
    const r = await call('POST', `/p/${pid}/v1/data/mutate/${DS}`, { body: { mutations: docs.slice(i, i + 1000).map((d) => ({ createOrReplace: d })) } })
    assert.equal(r.status, 200, r.text)
  }
})

test('large tree: the whole tree stops at 5,000; fullUpTo switches to the top level; levels page', async (t) => {
  const full = await timed(t, `whole tree (${TOTAL} pages)`, () => tree())
  assert.equal(full.json.count, TOTAL)
  assert.equal(full.json.nodes.length, MAX_TREE_NODES)
  assert.equal(full.json.truncated, true)
  const top = await timed(t, 'fullUpTo=1000 (top level)', () => tree('?fullUpTo=1000'))
  assert.equal(top.json.partial, true)
  assert.equal(top.json.parent, null)
  assert.equal(top.json.nodes.length, SECTIONS + 1)
  assert.equal(top.json.nodes[0].children, SUBS)
  // A small tree still comes whole with fullUpTo.
  assert.equal((await tree('?fullUpTo=100000')).json.partial, false)
  const level = await timed(t, 'one level (cached index)', () => tree('?parent=s3c4'))
  assert.equal(level.json.total, LEAVES)
  assert.deepEqual([level.json.nodes[0].id, level.json.nodes[0].depth, level.json.nodes[0].path], ['s3c4p0', 2, ['s3', 's3c4']])
  // A level longer than one answer: limit/offset and nextOffset.
  const long = await tree('?parent=flat')
  assert.deepEqual([long.json.total, long.json.nodes.length, long.json.truncated, long.json.nextOffset], [FLAT, MAX_TREE_NODES, true, MAX_TREE_NODES])
  const rest = await tree(`?parent=flat&offset=${long.json.nextOffset}`)
  assert.deepEqual([rest.json.nodes.length, rest.json.truncated, rest.json.nodes[0].id], [FLAT - MAX_TREE_NODES, false, `g${MAX_TREE_NODES}`])
  assert.equal((await tree('?parent=flat&offset=10&limit=5')).json.nodes.map((n: any) => n.id).join(','), 'g10,g11,g12,g13,g14')
  assert.equal((await tree('?parent=nope')).status, 404)
  assert.equal((await tree('?offset=-1&parent=')).status, 400)
})

test('large tree: server search with ancestors (q, ids, limit) tells same-titled pages apart by their path', async (t) => {
  const s = await timed(t, 'search "overview"', () => tree('?q=overview&limit=5'))
  assert.equal(s.json.partial, true)
  assert.equal(s.json.truncated, true)
  const hits = s.json.nodes.filter((n: any) => n.match)
  assert.equal(hits.length, 5)
  assert.deepEqual(hits[0].path, ['s0', 's0c0'])
  assert.ok(s.json.nodes.some((n: any) => n.id === 's0c0' && !n.match), 'ancestors come along')
  const byId = await tree('?ids=s19c9p99,g5999')
  assert.deepEqual(byId.json.nodes.filter((n: any) => n.match).map((n: any) => n.id), ['s19c9p99', 'g5999'])
  assert.deepEqual(byId.json.nodes.map((n: any) => n.id), ['s19', 's19c9', 's19c9p99', 'flat', 'g5999'])
  assert.equal((await tree(`?q=${'x'.repeat(201)}`)).status, 400)
})

test('large tree: a move in a level of 6,000 siblings writes only the pages whose order must change', async (t) => {
  const mv = await timed(t, 'move within 6,000 siblings', () => call('POST', `/p/${pid}/v1/tree/${DS}/kb/move`, { body: { id: 'g5000', parent: 'flat', after: 'g10' } }))
  assert.equal(mv.status, 200, mv.text)
  assert.equal(mv.json.results.length, 1)
  const lvl = await tree('?parent=flat&offset=10&limit=3')
  assert.deepEqual(lvl.json.nodes.map((n: any) => n.id), ['g10', 'g5000', 'g11'])
  assert.ok(lvl.json.nodes[1].order > lvl.json.nodes[0].order && lvl.json.nodes[1].order < lvl.json.nodes[2].order)
  // Moves into the same gap until it is used up shift only the following pages that need it.
  for (const id of ['g5001', 'g5002', 'g5003', 'g5004']) assert.equal((await call('POST', `/p/${pid}/v1/tree/${DS}/kb/move`, { body: { id, parent: 'flat', after: 'g10' } })).status, 200)
  const after = await tree('?parent=flat&offset=10&limit=7')
  assert.deepEqual(after.json.nodes.map((n: any) => n.id), ['g10', 'g5004', 'g5003', 'g5002', 'g5001', 'g5000', 'g11'])
  const orders = after.json.nodes.map((n: any) => n.order)
  assert.deepEqual([...orders].sort((a, b) => a - b), orders)
  assert.equal(new Set(orders).size, orders.length)
  // Moving a whole section with its 1,010 pages is one write.
  const sec = await call('POST', `/p/${pid}/v1/tree/${DS}/kb/move`, { body: { id: 's1', parent: 's0' } })
  assert.equal(sec.status, 200, sec.text)
  assert.equal((await tree('?parent=s0')).json.nodes.at(-1).id, 's1')
})

test('large tree: get_page_tree pages through a long level (TES-638: page, pageSize, total, pages)', async () => {
  const owner = await h.token(['content:read'])
  const run = async (args: Record<string, unknown>) => {
    const r = await http.request('http://cms.test/mcp?toolsets=core', { method: 'POST', headers: { authorization: `Bearer ${owner}`, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_page_tree', arguments: { dataset: DS, ...args } } }) })
    return JSON.parse(((await r.json()) as any).result.content[0].text)
  }
  const first = await run({ root: 'flat' })
  assert.deepEqual([first.tree.length, first.page, first.pageSize, first.total, first.pages, first.truncated], [100, 1, 100, FLAT, Math.ceil(FLAT / 100), false])
  const big = await run({ root: 'flat', pageSize: 500, page: 2 })
  assert.deepEqual([big.tree.length, big.page, big.pageSize, big.pages], [500, 2, 500, Math.ceil(FLAT / 500)])
  assert.notEqual(big.tree[0].id, first.tree[0].id)
  const last = await run({ root: 'flat', pageSize: 500, page: Math.ceil(FLAT / 500) })
  assert.equal(last.tree.length, FLAT - (Math.ceil(FLAT / 500) - 1) * 500)
  assert.equal((await run({ root: 'flat', page: 1000 })).tree.length, 0, 'a page past the end is empty')
  // The old offset is an unknown argument; a page size above the maximum is capped.
  assert.match(JSON.stringify(await run({ root: 'flat', offset: 10 })), /invalid_arguments/)
  assert.equal((await run({ root: 'flat', pageSize: 501 })).error?.code ?? 'ok', 'ok')
})

test('reference filter (TES-410): pages outside the filter are not selectable and never search hits; denial paths', async () => {
  const q = encodeURIComponent('audience == $who')
  const lvl = await tree(`?parent=s2c2&limit=4&filter=${q}&$who=${encodeURIComponent('"staff"')}`)
  assert.equal(lvl.status, 200, lvl.text)
  assert.deepEqual(lvl.json.nodes.map((n: any) => [n.id, n.selectable !== false]), [['s2c2p0', false], ['s2c2p1', true], ['s2c2p2', false], ['s2c2p3', true]])
  const s = await tree(`?q=overview&limit=500&filter=${q}&$who=staff`)
  assert.equal(s.json.nodes.filter((n: any) => n.match).length, SECTIONS * SUBS) // p7 is odd: staff
  assert.equal((await tree(`?q=overview&filter=${q}&$who=public`)).json.nodes.filter((n: any) => n.match).length, 0)
  const bad = await tree(`?parent=&filter=${encodeURIComponent('audience ==')}`)
  assert.equal(bad.status, 400, bad.text)
  // The same denials as the tree read: anonymous, no content:read, another dataset's token, a type outside the read scope.
  assert.equal((await tree(`?parent=&filter=${q}`, { anonymous: true })).status, 401)
  assert.equal((await tree(`?parent=&filter=${q}`, { token: await h.token(['dictionary:register']) })).status, 403)
  assert.equal((await call('POST', `/v1/projects/${pid}/datasets`, { body: { name: 'other' } })).status, 201)
  assert.equal((await tree(`?parent=&filter=${q}`, { token: await h.token(['content:read'], { datasets: ['other'] }) })).status, 403)
  const role = await call('POST', `/v1/projects/${pid}/roles`, { body: { name: 'No kb', permissions: ['content:read'], types: { read: ['note'] } } })
  assert.equal(role.status, 201, role.text)
  const member = await h.member('nokb@kb.test', role.json.role.id)
  assert.equal((await tree(`?parent=&filter=${q}`, member)).status, 404)
})
