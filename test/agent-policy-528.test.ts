// TES-528 (TES-465): the owner's decisions on the agent policy. "Ask before publishing" also holds update_assets (asset
// metadata is live at once) and the call_api routes behind update_assets, move_page, upsert_terms and
// sync_page_structure; a token that carries an agent policy is refused on the plain HTTP write routes (it writes over
// MCP, where the policy applies) and keeps reading there.
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'

const h = await securityHarness()
const { call, http, pid } = h
after(() => h.cleanup())
const P = `/p/${pid}/v1`

let rpcId = 0
const mcp = async (token: string, name: string, args: Record<string, unknown> = {}) => {
  const r = await http.request('http://cms.test/mcp?toolsets=all', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } }) })
  const j = await r.json() as any
  if (j.error) return { ok: false, data: j.error }
  const data = JSON.parse(j.result.content[0].text)
  return { ok: !j.result.isError, data: j.result.isError ? data.error : data }
}

const EDITOR = ['content:read', 'content:write', 'content:publish', 'assets:write']
const PUBLISHING = { requireApproval: ['content.publish'] }
let asset = ''

before(async () => {
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] },
    { name: 'kb', type: 'document', tree: {}, fields: [{ name: 'title', type: 'string' }] },
    { name: 'topic', type: 'document', taxonomy: { hierarchical: true } },
  ] } } })).status, 200)
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
  const up = await call('POST', `${P}/assets/images/production?filename=hero.png`, { raw: new Uint8Array(png), headers: { 'content-type': 'image/png' } })
  assert.equal(up.status, 201, up.text)
  asset = up.json.document._id
  const mut = await call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: 'kb-1', _type: 'kb', title: 'One' } }, { createOrReplace: { _id: 'kb-2', _type: 'kb', title: 'Two' } }] } })
  assert.equal(mut.status, 200, mut.text)
})

test('"Ask before publishing" holds update_assets; a dry run runs at once; a "media" policy still holds it', async () => {
  const editor = await h.token(EDITOR, { policy: PUBLISHING })
  const held = await mcp(editor, 'update_assets', { ids: [asset], set: { altText: 'A hero' } })
  assert.equal(held.data.status, 'approval_required', JSON.stringify(held.data))
  const dry = await mcp(editor, 'update_assets', { ids: [asset], set: { altText: 'A hero' }, dryRun: true })
  assert.ok(dry.ok && dry.data.status !== 'approval_required', JSON.stringify(dry.data))
  const media = await h.token(EDITOR, { policy: { requireApproval: ['media'] } })
  assert.equal((await mcp(media, 'update_assets', { ids: [asset], set: { altText: 'A hero' } })).data.status, 'approval_required')
  // A policy that asks before draft writes only does not hold it.
  const drafts = await h.token(EDITOR, { policy: { requireApproval: ['content.write'] } })
  const runs = await mcp(drafts, 'update_assets', { ids: [asset], set: { altText: 'Runs' } })
  assert.ok(runs.ok && runs.data.status !== 'approval_required', JSON.stringify(runs.data))
  // The listing tells the agent it waits.
  const r = await http.request('http://cms.test/mcp?toolsets=all', { method: 'POST', headers: { authorization: `Bearer ${editor}`, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method: 'tools/list' }) })
  const tool = ((await r.json() as any).result.tools as any[]).find((t) => t.name === 'update_assets')
  assert.match(tool.description, /Requires human approval/)
})

test('call_api: the routes behind update_assets, move_page, upsert_terms and sync_page_structure are publishing', async () => {
  const editor = await h.token(EDITOR, { policy: PUBLISHING })
  const api = (method: string, path: string, body?: unknown) => mcp(editor, 'call_api', { method, path, ...(body !== undefined ? { body } : {}) })
  assert.equal((await api('PATCH', `${P}/assets/production/${asset}`, { altText: 'Via the API' })).data.status, 'approval_required')
  assert.equal((await api('POST', `${P}/tree/production/kb/move`, { id: 'kb-2', parent: 'kb-1' })).data.status, 'approval_required')
  assert.equal((await api('POST', `${P}/tree/production/kb/sync-structure`, { from: 'en' })).data.status, 'approval_required')
  assert.equal((await api('POST', `${P}/taxonomies/production/topic/import`, { rows: [{ title: 'Design' }] })).data.status, 'approval_required')
  assert.equal((await api('POST', `${P}/taxonomies/production/topic/move`, { id: 'x', parent: null })).data.status, 'approval_required')
  // An import of draft terms changes no published document.
  const draftTerms = await api('POST', `${P}/taxonomies/production/topic/import`, { rows: [{ title: 'Design' }], publish: false })
  assert.notEqual(draftTerms.data.status, 'approval_required', JSON.stringify(draftTerms.data))
  // A caller that cannot publish moves drafts only and does not wait.
  const contributor = await h.token(['content:read', 'content:write'], { policy: PUBLISHING })
  const moved = await mcp(contributor, 'call_api', { method: 'POST', path: `${P}/tree/production/kb/move`, body: { id: 'kb-2', parent: 'kb-1', dryRun: true } })
  assert.notEqual(moved.data.status, 'approval_required', JSON.stringify(moved.data))
})

test('a token with an agent policy is refused on HTTP writes (agent_policy_requires_mcp) and still reads', async () => {
  const editor = await h.token(EDITOR, { policy: PUBLISHING })
  const w = await call('POST', `${P}/data/mutate/production`, { token: editor, body: { mutations: [{ create: { _id: 'drafts.p1', _type: 'post', title: 'x' } }] } })
  assert.equal(w.status, 403, w.text)
  assert.equal(w.json.error.code, 'agent_policy_requires_mcp')
  assert.match(w.json.error.hint, /MCP/)
  for (const [method, path, body] of [
    ['PATCH', `${P}/assets/production/${asset}`, { altText: 'x' }],
    ['POST', `${P}/tree/production/kb/move`, { id: 'kb-2', parent: null }],
  ] as const) {
    const r = await call(method, path, { token: editor, ...(body ? { body } : {}) })
    assert.equal(r.json.error?.code, 'agent_policy_requires_mcp', `${method} ${path}: ${r.text}`)
  }
  // Tokens are Studio only (TES-856): every agent hears studio_only there, policy or not.
  const tokens = await call('DELETE', `/v1/projects/${pid}/tokens/nope`, { token: editor })
  assert.equal(tokens.status, 403, tokens.text)
  assert.equal(tokens.json.error?.code, 'studio_only', tokens.text)
  // Reads work: GET, and the read-only query POST.
  assert.equal((await call('GET', `${P}/data/query/production?query=${encodeURIComponent('count(*)')}`, { token: editor })).status, 200)
  assert.equal((await call('POST', `${P}/data/query/production`, { token: editor, body: { query: 'count(*)' } })).status, 200)
  // Over MCP the same token writes, with the policy applied.
  const draft = await mcp(editor, 'create_document', { type: 'post', attributes: { title: 'Over MCP' } })
  assert.ok(draft.ok, JSON.stringify(draft.data))
  // A token without a policy writes over HTTP as before.
  const plain = await h.token(EDITOR)
  assert.equal((await call('POST', `${P}/data/mutate/production`, { token: plain, body: { mutations: [{ create: { _id: 'drafts.p2', _type: 'post', title: 'y' } }] } })).status, 200)
})
