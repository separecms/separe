// TES-763 (M2): knowledge bases (the knowledge module): the settings (PUT with a dry run, validation, the activity
// entry, update_settings), the built-in entry type in the expanded schema only while the module is on, the outline (tree
// paths, order, the cap of the prompt text), an entry by id or path with its freshness, the search with passages, the
// MCP tools, the knowledge segment of the assistant's prompt, and the denials (module off, a token without the private
// entry type, a dataset outside the token, a non-admin changing the settings).
import './all-modules.ts'
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { activityEvents } from './activity-helpers.ts'
import { ENTRY_TYPE } from '../src/knowledge/model.ts'
import { outlineText, promptKnowledge, type Outline } from '../src/knowledge/service.ts'
import { setProjectModules } from '../src/modules.ts'

const h = await securityHarness()
const { app, call, pid } = h
after(() => h.cleanup())
const M = `/v1/projects/${pid}`
const P = `/p/${pid}/v1`
const mutate = (mutations: unknown[]) => call('POST', `${P}/data/mutate/production`, { body: { mutations } })
const block = (key: string, text: string, style = 'normal') => ({ _type: 'block', _key: key, style, markDefs: [], children: [{ _type: 'span', _key: `${key}s`, text, marks: [] }] })
const tool = async (name: string, args: Record<string, unknown>, token?: string) => {
  const r = await call('POST', '/mcp?toolsets=all', { token: token ?? adminToken, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { project: pid, ...args } } } })
  const text = r.json.result.content[0].text as string
  return { error: r.json.result.isError as boolean, text, json: (() => { try { return JSON.parse(text) } catch { return null } })() }
}
let handbookRev = ''
let adminToken = ''

before(async () => {
  adminToken = await h.token(['admin'])
  const d = await call('POST', `${M}/schema/deploy`, { body: { schema: { types: [
    { name: 'handbook', type: 'document', visibility: 'private', tree: {}, fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'array', of: [{ type: 'block' }] }] },
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] },
  ] } } })
  assert.equal(d.status, 200, d.text)
  const r = await mutate([
    { createOrReplace: { _id: 'hb-returns', _type: 'handbook', title: 'Returns policy', body: [block('r1', 'Customers return goods within 30 days of delivery.'), block('r2', 'Refunds are paid within 14 days.')] } },
  ])
  assert.equal(r.status, 200, r.text)
  handbookRev = (await call('GET', `${P}/passages/production/hb-returns`)).json.rev
})

test('settings: PUT with a dry run, validation, an activity entry; admins only; update_settings section knowledge', async () => {
  assert.equal(app.schemas.get(pid).get(ENTRY_TYPE), undefined, 'no entry type before the project has a base')
  const bad = await call('PUT', `${M}/knowledge`, { body: { bases: [{ name: 'Support', dataset: 'nope' }] } })
  assert.equal(bad.status, 400)
  assert.equal(bad.json.error.code, 'invalid_knowledge_settings')
  assert.equal(bad.json.error.details.field, 'bases[0].dataset')
  const filter = await call('PUT', `${M}/knowledge`, { body: { bases: [{ name: 'Support', dataset: 'production', sources: [{ filter: '_type == ' }] }] } })
  assert.equal(filter.json.error.details.field, 'bases[0].sources[0].filter')
  const body = { bases: [{ name: 'Support handbook', purpose: 'Answer customer questions.', dataset: 'production', sources: [{ dataset: 'production', filter: '_type == "handbook"' }] }] }
  const dry = await call('PUT', `${M}/knowledge`, { body: { ...body, dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.dryRun, true)
  assert.equal(dry.json.bases[0].id, 'support-handbook')
  assert.equal((await call('GET', `${M}/knowledge`)).json.bases.length, 0, 'a dry run saves nothing')
  const editor = await h.member('editor@kb.test', 'editor')
  assert.equal((await call('PUT', `${M}/knowledge`, { cookie: editor.cookie, csrf: editor.csrf, body } as never)).status, 403)
  const saved = await tool('update_settings', { section: 'knowledge', value: body })
  assert.equal(saved.error, false, saved.text)
  // The entry type joins the schema once the project has a base: hand-written entries through the normal write path.
  const written = await mutate([
    { createOrReplace: { _id: 'kb-support', _type: ENTRY_TYPE, title: 'Support', slug: { _type: 'slug', current: 'support' }, tag: 'core', summary: 'How we help customers.', body: [block('s1', 'Support answers within one working day.')] } },
    { createOrReplace: { _id: 'kb-returns', _type: ENTRY_TYPE, title: 'Returns', slug: { _type: 'slug', current: 'returns' }, tag: 'core', parent: { _type: 'reference', _ref: 'kb-support' }, order: 2,
      summary: 'What a customer can return, and when the refund arrives.', critical: ['30 days to return', 'Refund within 14 days'],
      body: [block('b1', 'Goods come back within 30 days; the refund follows within 14 days.')] } },
    { createOrReplace: { _id: 'kb-shipping', _type: ENTRY_TYPE, title: 'Shipping', slug: { _type: 'slug', current: 'shipping' }, tag: 'peripheral', parent: { _type: 'reference', _ref: 'kb-support' }, order: 1, summary: 'Where we ship.' } },
  ])
  assert.equal(written.status, 200, written.text)
  await mutate([{ patch: { id: 'kb-returns', set: { citations: [{ _key: 'c1', _type: 'knowledgeCitation', document: 'hb-returns', revision: handbookRev, passage: 'body#r1' }] } } }])
  const got = await call('GET', `${M}/knowledge`)
  assert.equal(got.json.bases[0].id, 'support-handbook')
  assert.equal(got.json.bases[0].entries, 3)
  assert.equal(activityEvents(app, { projectId: pid, action: 'knowledge.settings_updated' }).length, 1)
})

test('the entry type is in the expanded schema only while the module is on, never in the stored one', async () => {
  const s = app.schemas.get(pid)
  assert.ok(s.get(ENTRY_TYPE))
  assert.ok(!s.def.types.some((t) => t.name === ENTRY_TYPE))
  const schema = await call('GET', `${M}/schema`)
  assert.ok(schema.json.resolved.types.some((t: { name: string }) => t.name === ENTRY_TYPE))
  assert.ok(!schema.json.schema.types.some((t: { name: string }) => t.name === ENTRY_TYPE))
})

test('outline: tree paths in order, tags, summaries; the prompt text is capped at a line', async () => {
  const r = await call('GET', `${M}/knowledge/support-handbook/outline`)
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.entries.map((e: { path: string; depth: number }) => [e.path, e.depth]), [['support', 0], ['support/shipping', 1], ['support/returns', 1]])
  assert.equal(r.json.entries[2].tag, 'core')
  assert.equal(r.json.stale, 0)
  const big: Outline = { base: { id: 'b', name: 'B', purpose: '', dataset: 'production' }, total: 400, truncated: false, stale: 0,
    entries: Array.from({ length: 400 }, (_v, i) => ({ id: `e${i}`, path: `topic-${i}`, depth: 0, title: `Topic ${i}`, tag: null, summary: 'A summary of moderate length for the entry.', stale: false, children: 0 })) }
  const text = outlineText(big, 2000)
  assert.ok(text.length <= 2000, `${text.length}`)
  assert.match(text, /more entries: get_knowledge_outline lists them all\.$/)
})

test('entry by id or path, with critical facts and citations; freshness says when a cited source changed', async () => {
  const byPath = await call('GET', `${M}/knowledge/support-handbook/entries/support/returns`)
  assert.equal(byPath.status, 200, byPath.text)
  assert.equal(byPath.json.id, 'kb-returns')
  assert.deepEqual(byPath.json.critical, ['30 days to return', 'Refund within 14 days'])
  assert.equal(byPath.json.citations[0].title, 'Returns policy')
  assert.equal(byPath.json.freshness.state, 'fresh')
  assert.equal(byPath.json.parent.path, 'support')
  assert.match(byPath.json.body, /within 30 days/)
  await mutate([{ patch: { id: 'hb-returns', set: { title: 'Returns policy (2027)' } } }])
  const after = await call('GET', `${M}/knowledge/support-handbook/entries/kb-returns`)
  assert.equal(after.json.freshness.state, 'stale')
  assert.equal(after.json.freshness.changed[0].document, 'hb-returns')
  assert.equal((await call('GET', `${M}/knowledge/support-handbook/outline`)).json.stale, 1)
  const missing = await call('GET', `${M}/knowledge/support-handbook/entries/support/nothing`)
  assert.equal(missing.status, 404)
  assert.equal(missing.json.error.code, 'knowledge_entry_not_found')
  assert.equal((await call('GET', `${M}/knowledge/nope/outline`)).json.error.code, 'knowledge_base_not_found')
})

test('search: entries with the passage that matched; sources: true adds the sources', async () => {
  const r = await call('GET', `${M}/knowledge/support-handbook/search?q=refund`)
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.hits[0].id, 'kb-returns')
  assert.equal(r.json.hits[0].path, 'support/returns')
  assert.match(r.json.hits[0].passage.snippet, /<mark>refund/i)
  const s = await call('GET', `${M}/knowledge/support-handbook/search?q=refunds+paid&sources=true`)
  assert.ok(s.json.hits.some((x: { kind: string; id: string }) => x.kind === 'source' && x.id === 'hb-returns'), s.text)
})

test('MCP: outline, entry and search tools; the assistant prompt carries the outline', async () => {
  const o = await tool('get_knowledge_outline', {})
  assert.equal(o.error, false, o.text)
  assert.equal(o.json.total, 3)
  const t = await tool('get_knowledge_outline', { format: 'text' })
  assert.match(t.json.text, /support\/returns: Returns \[core\] \[stale\]/)
  const e = await tool('get_knowledge_entry', { entry: 'support/returns' })
  assert.equal(e.json.id, 'kb-returns')
  const s = await tool('search_knowledge_base', { q: 'shipping' })
  assert.equal(s.json.hits[0].id, 'kb-shipping')
  const p = await tool('get_passages', { id: 'hb-returns', key: 'body#r1' })
  assert.match(p.json?.passages?.[0]?.text ?? p.text, /Refunds are paid/)
  const f = await tool('search_documents', { q: 'refunds', passages: true })
  assert.ok(f.json.hits.some((x: { passage?: unknown }) => x.passage), f.text)
  const preview = await call('POST', `${M}/ai/prompt/preview`, { body: { surface: 'assistant' } })
  assert.equal(preview.status, 200, preview.text)
  const seg = preview.json.segments.find((x: { id: string }) => x.id === 'knowledge')
  assert.ok(seg, JSON.stringify(preview.json.segments.map((x: { id: string }) => x.id)))
  assert.match(seg.text, /Knowledge base "Support handbook"/)
  assert.match(seg.text, /support\/returns: Returns/)
  assert.ok(preview.json.tools.some((x: { name: string }) => x.name === 'get_knowledge_entry'), 'the assistant is offered the knowledge tools')
})

test('denials: a token without the entry type, a dataset outside a token, the module off', async () => {
  const posts = await h.token(['content:read'], { types: { read: ['post'] } })
  const outline = await call('GET', `${M}/knowledge/support-handbook/outline`, { token: posts })
  assert.equal(outline.status, 200)
  assert.equal(outline.json.total, 0, 'entries are a private type outside the token\'s read scope')
  assert.equal((await call('GET', `${M}/knowledge/support-handbook/entries/kb-returns`, { token: posts })).status, 404)
  const entries = await h.token(['content:read'], { types: { read: [ENTRY_TYPE] } })
  const e = await call('GET', `${M}/knowledge/support-handbook/entries/kb-returns`, { token: entries })
  assert.equal(e.status, 200, e.text)
  assert.equal(e.json.citations[0].title, null, 'a source the token may not read has no title')
  assert.equal(e.json.freshness.missing.length, 1, 'and counts as missing, like a deleted one')
  assert.equal((await call('GET', `${M}/knowledge/support-handbook/outline`, { anonymous: true })).status >= 401, true)
  setProjectModules(app, pid, { knowledge: false })
  const off = await call('GET', `${M}/knowledge/support-handbook/outline`)
  assert.equal(off.status, 404)
  assert.equal(off.json.error.code, 'module_disabled')
  assert.equal(app.schemas.get(pid).get(ENTRY_TYPE), undefined)
  const listed = await call('POST', '/mcp?toolsets=all', { token: adminToken, body: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} } })
  assert.ok(!JSON.stringify(listed.json).includes('get_knowledge_outline'))
  assert.equal(promptKnowledge(app, { project: app.project(pid), ds: app.dataset(app.project(pid), 'production'), access: { projectId: pid } } as never), null)
  setProjectModules(app, pid, { knowledge: null })
})
