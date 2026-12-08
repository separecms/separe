// TES-533: bulk actions on selected documents (src/content/bulk.ts): POST /p/:pid/v1/data/bulk/:dataset and the MCP
// tool run_bulk_action. Each action with its dry run and its skips, documents that depend on each other, the batch cap,
// the denials (anonymous, a read token, a write-only token, a contributor, a type-scoped role) and the agent policy
// ("Ask before publishing" holds a bulk publish and trash, over the tool and over call_api; a dry run runs at once).
import './all-modules.ts' // the AI module (runAction)
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { agents } from '../src/agent/index.ts'
import type { LlmProvider, LlmRequest } from '../src/ai/provider.ts'

class Fake implements LlmProvider {
  name = 'fake'
  model = 'fake-1'
  calls = 0
  async complete(req: LlmRequest) {
    this.calls++
    const props = (req.jsonSchema as { properties?: Record<string, unknown> }).properties ?? {}
    return { output: Object.fromEntries(Object.keys(props).map((k) => [k, `AI text for ${k}`])), usage: { inputTokens: 10, outputTokens: 5 }, model: 'fake-1' }
  }
}
const fake = new Fake()
const h = await securityHarness()
const { app, call, pid } = h
agents(app).setProvider(fake)
after(() => { agents(app).resetProvider(); h.cleanup() })
const P = `/p/${pid}/v1`
const A = `/v1/projects/${pid}`
const bulk = (body: Record<string, unknown>, opts: Record<string, unknown> = {}) => call('POST', `${P}/data/bulk/production`, { body, ...opts })
const mutate = (mutations: unknown[]) => call('POST', `${P}/data/mutate/production`, { body: { mutations } })
const exists = async (id: string) => (await call('GET', `${P}/data/doc/production/${id}`)).json.documents?.length > 0
const byId = (r: any) => Object.fromEntries(r.json.results.map((x: any) => [x.id, x]))

let rpcId = 0
const mcp = async (token: string, name: string, args: Record<string, unknown> = {}) => {
  const r = await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } } })
  const j = r.json
  if (j.error) return { ok: false, data: j.error }
  const data = JSON.parse(j.result.content[0].text)
  return { ok: !j.result.isError, data: j.result.isError ? data.error : data }
}
const EDITOR = ['content:read', 'content:write', 'content:publish', 'assets:write']

before(async () => {
  assert.equal((await call('PUT', `${A}/schema/owner`, { body: { owner: 'live' } })).status, 200)
  const s = await call('PUT', `${A}/schema`, { body: { types: [
    { name: 'author', type: 'document', fields: [{ name: 'name', type: 'string' }] },
    { name: 'post', type: 'document', fields: [
      { name: 'title', type: 'string', validation: { required: true } },
      { name: 'category', type: 'string', options: { list: ['news', 'guide'] } },
      { name: 'featured', type: 'boolean' },
      { name: 'excerpt', type: 'text' },
      { name: 'author', type: 'reference', to: [{ type: 'author' }] },
      { name: 'body', type: 'array', of: [{ type: 'block' }] },
    ] },
    { name: 'kb', type: 'document', tree: {}, fields: [{ name: 'title', type: 'string' }] },
    { name: 'lead', type: 'document', visibility: 'private', fields: [{ name: 'email', type: 'string' }] },
  ] } })
  assert.equal(s.status, 200, s.text)
  const m = await mutate([
    { createOrReplace: { _id: 'a1', _type: 'author', name: 'Ada' } },
    { createOrReplace: { _id: 'drafts.p1', _type: 'post', title: 'One' } },
    { createOrReplace: { _id: 'drafts.p2', _type: 'post', title: 'Two' } },
    { createOrReplace: { _id: 'p3', _type: 'post', title: 'Three' } },
    { createOrReplace: { _id: 'drafts.p4', _type: 'post' } }, // invalid: no title
    { createOrReplace: { _id: 'kb-root', _type: 'kb', title: 'Root' } },
    { createOrReplace: { _id: 'kb-child', _type: 'kb', title: 'Child', parent: { _type: 'reference', _ref: 'kb-root' } } },
    { createOrReplace: { _id: 'p5', _type: 'post', title: 'Five', author: { _type: 'reference', _ref: 'a1' } } },
  ])
  assert.equal(m.status, 200, m.text)
  const ai = await call('PATCH', `${A}/ai`, { body: { enabled: true, roles: ['owner', 'admin', 'editor', 'contributor'] } })
  assert.equal(ai.status, 200, ai.text)
})

test('publish: the dry run lists what changes and what is skipped and why, and writes nothing; the run publishes the rest', async () => {
  const ids = ['p1', 'drafts.p2', 'p3', 'p4', 'missing']
  const dry = await bulk({ ids, action: 'publish', dryRun: true })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.dryRun, true)
  assert.deepEqual([dry.json.total, dry.json.ok, dry.json.skipped], [5, 2, 3])
  const r = byId(dry)
  assert.equal(r.p1.status, 'ok'); assert.equal(r.p1.title, 'One'); assert.equal(r.p1.type, 'post')
  assert.equal(r.p2.status, 'ok') // the drafts. prefix is accepted
  assert.equal(r.p3.code, 'already_published')
  assert.equal(r.p4.code, 'validation_failed')
  assert.ok(Array.isArray(r.p4.details) && r.p4.details.length > 0)
  assert.equal(r.missing.code, 'not_found')
  assert.deepEqual(dry.json.reasons, { already_published: 1, validation_failed: 1, not_found: 1 })
  assert.equal(await exists('p1'), false, 'a dry run publishes nothing')

  const run = await bulk({ ids, action: 'publish' })
  assert.equal(run.status, 200, run.text)
  assert.equal(run.json.ok, 2)
  assert.ok(byId(run).p1.transactionId)
  assert.equal(await exists('p1'), true)
  assert.equal(await exists('p2'), true)
  // Idempotent: publishing again skips them.
  const again = await bulk({ ids: ['p1', 'p2'], action: 'publish' })
  assert.deepEqual(again.json.reasons, { already_published: 2 })
  // History records a publish per document.
  const hist = await call('GET', `${P}/data/history/production/documents/p1`)
  assert.ok(hist.json.revisions.some((x: any) => x.kind === 'publish'), hist.text)
})

test('unpublish: published documents go offline, the others are not_published', async () => {
  const dry = await bulk({ ids: ['p3', 'p4'], action: 'unpublish', dryRun: true })
  assert.equal(byId(dry).p3.status, 'ok')
  assert.equal(byId(dry).p4.code, 'not_published')
  const run = await bulk({ ids: ['p3'], action: 'unpublish' })
  assert.equal(run.json.ok, 1, run.text)
  assert.equal(await exists('p3'), false)
  assert.equal((await call('GET', `${P}/data/doc/production/drafts.p3`)).json.documents.length, 1)
})

test('trash: a page and its child page go together (dry run and run); a referenced document is skipped', async () => {
  const alone = await bulk({ ids: ['kb-root'], action: 'trash', dryRun: true })
  assert.equal(byId(alone)['kb-root'].code, 'page_has_children')
  const dry = await bulk({ ids: ['kb-root', 'kb-child', 'a1'], action: 'trash', dryRun: true })
  const r = byId(dry)
  assert.equal(r['kb-root'].status, 'ok', JSON.stringify(r['kb-root']))
  assert.equal(r['kb-child'].status, 'ok')
  assert.equal(r.a1.code, 'reference_integrity') // p5 (published) references it
  const run = await bulk({ ids: ['kb-root', 'kb-child', 'a1'], action: 'trash' })
  assert.equal(run.json.ok, 2, run.text)
  assert.equal(await exists('kb-root'), false)
  assert.equal(await exists('a1'), true)
  const trash = await call('GET', `${P}/trash/production`)
  assert.equal(trash.status, 200, trash.text)
  assert.ok(JSON.stringify(trash.json).includes('kb-root'), 'trashed documents are in the Trash')
})

test('addToRelease: an active release, already_in_release on a second run, a new release by title, a missing one', async () => {
  const c = await call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.release.create', releaseId: 'spring', metadata: { title: 'Spring' } }] } })
  assert.equal(c.status, 200, c.text)
  const dry = await bulk({ ids: ['p1', 'p2', 'missing'], action: 'addToRelease', params: { releaseId: 'spring' }, dryRun: true })
  assert.equal(dry.status, 200, dry.text)
  assert.deepEqual([dry.json.ok, dry.json.skipped], [2, 1])
  assert.equal(dry.json.release.title, 'Spring')
  const run = await bulk({ ids: ['p1', 'p2'], action: 'addToRelease', params: { releaseId: 'spring' } })
  assert.equal(run.json.ok, 2, run.text)
  const rel = await call('GET', `${P}/releases/production/spring`)
  assert.deepEqual(rel.json.documents.map((d: any) => d.id).sort(), ['p1', 'p2'])
  const again = await bulk({ ids: ['p1'], action: 'addToRelease', params: { releaseId: 'spring' } })
  assert.equal(byId(again).p1.code, 'already_in_release')
  const fresh = await bulk({ ids: ['p1'], action: 'addToRelease', params: { release: { title: 'Autumn' } } })
  assert.equal(fresh.status, 200, fresh.text)
  assert.equal(fresh.json.release.created, true)
  assert.equal(fresh.json.ok, 1)
  const missing = await bulk({ ids: ['p1'], action: 'addToRelease', params: { releaseId: 'nope' } })
  assert.equal(missing.status, 404)
  assert.equal(missing.json.error.code, 'release_not_found')
  const noParams = await bulk({ ids: ['p1'], action: 'addToRelease' })
  assert.equal(noParams.status, 400)
  assert.ok(noParams.json.error.hint)
})

test('setField: a select value, unchanged, an invalid value, a field another type lacks, clearing, a reference', async () => {
  const dry = await bulk({ ids: ['p1', 'p2', 'a1'], action: 'setField', params: { field: 'category', value: 'news' }, dryRun: true })
  assert.equal(dry.status, 200, dry.text)
  const r = byId(dry)
  assert.equal(r.p1.status, 'ok'); assert.equal(r.p2.status, 'ok')
  assert.equal(r.a1.code, 'unknown_field')
  assert.equal(dry.json.field.name, 'category')
  const run = await bulk({ ids: ['p1', 'p2'], action: 'setField', params: { field: 'category', value: 'news' } })
  assert.equal(run.json.ok, 2, run.text)
  const d = (await call('GET', `${P}/data/doc/production/drafts.p1`)).json.documents[0]
  assert.equal(d.category, 'news')
  const same = await bulk({ ids: ['p1'], action: 'setField', params: { field: 'category', value: 'news' } })
  assert.equal(byId(same).p1.code, 'unchanged')
  const invalid = await bulk({ ids: ['p1'], action: 'setField', params: { field: 'category', value: 'gossip' }, dryRun: true })
  assert.equal(byId(invalid).p1.code, 'validation_failed', invalid.text)
  // p4 has no title (invalid elsewhere) but the value itself is valid: it is set.
  const elsewhere = await bulk({ ids: ['p4'], action: 'setField', params: { field: 'featured', value: true } })
  assert.equal(elsewhere.json.ok, 1, elsewhere.text)
  const ref = await bulk({ ids: ['p2'], action: 'setField', params: { field: 'author', value: { _type: 'reference', _ref: 'a1' } } })
  assert.equal(ref.json.ok, 1, ref.text)
  const cleared = await bulk({ ids: ['p1'], action: 'setField', params: { field: 'category', value: null } })
  assert.equal(cleared.json.ok, 1, cleared.text)
  assert.equal((await call('GET', `${P}/data/doc/production/drafts.p1`)).json.documents[0].category, undefined)
  const unknown = await bulk({ ids: ['p1'], action: 'setField', params: { field: 'nope', value: 1 } })
  assert.equal(unknown.status, 400)
  assert.ok(unknown.json.error.details.settable.includes('category'))
  const array = await bulk({ ids: ['p1'], action: 'setField', params: { field: 'body', value: [] } })
  assert.equal(array.status, 400, 'arrays are not settable in bulk')
})

test('runAction: a dry run spends nothing; the run writes drafts; wrong types are skipped; the AI run cap', async () => {
  const ins = await call('POST', `${A}/ai/actions`, { body: { title: 'Excerpt', prompt: 'Write a short excerpt.', type: 'post', path: 'excerpt', target: 'field', visibility: 'shared' } })
  assert.equal(ins.status, 201, ins.text)
  const id = ins.json.id ?? ins.json.instruction?.id
  const before = fake.calls
  const dry = await bulk({ ids: ['p1', 'p2', 'a1'], action: 'runAction', params: { actionId: id }, dryRun: true })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(fake.calls, before, 'a dry run calls no model')
  assert.equal(byId(dry).a1.code, 'ai_action_wrong_type')
  assert.equal(dry.json.ok, 2)
  const run = await bulk({ ids: ['p1', 'p2'], action: 'runAction', params: { actionId: id } })
  assert.equal(run.status, 200, run.text)
  assert.equal(run.json.ok, 2, run.text)
  assert.equal(fake.calls, before + 2)
  assert.equal((await call('GET', `${P}/data/doc/production/drafts.p1`)).json.documents[0].excerpt, 'AI text for excerpt')
  const many = Array.from({ length: 26 }, (_, i) => `x${i}`)
  const capped = await bulk({ ids: many, action: 'runAction', params: { actionId: id } })
  assert.equal(capped.status, 400)
  assert.equal(capped.json.error.code, 'too_many_documents')
  assert.equal((await bulk({ ids: many, action: 'runAction', params: { actionId: id }, dryRun: true })).status, 200)
  const missing = await bulk({ ids: ['p1'], action: 'runAction', params: { actionId: 'ins_nope' }, dryRun: true })
  assert.equal(missing.status, 404)
})

test('the request: the batch cap, unknown actions and ids', async () => {
  const many = Array.from({ length: 501 }, (_, i) => `d${i}`)
  const capped = await bulk({ ids: many, action: 'publish', dryRun: true })
  assert.equal(capped.status, 400)
  assert.equal(capped.json.error.code, 'too_many_documents')
  assert.equal(capped.json.error.details.limit, 500)
  assert.match(capped.json.error.hint, /500/)
  const bad = await bulk({ ids: ['p1'], action: 'explode' })
  assert.equal(bad.status, 400)
  assert.match(bad.json.error.hint, /dryRun/)
  assert.equal((await bulk({ ids: [], action: 'publish' })).status, 400)
  assert.equal((await bulk({ ids: ['bad id!'], action: 'publish' })).json.error.code, 'invalid_id')
})

test('denials: anonymous, a read token, a write-only token, a contributor publishing, a type-scoped role', async () => {
  assert.equal((await bulk({ ids: ['p1'], action: 'publish' }, { anonymous: true })).status, 401)
  const reader = await h.token(['content:read'])
  const r1 = await bulk({ ids: ['p1'], action: 'setField', params: { field: 'featured', value: true } }, { token: reader })
  assert.equal(r1.status, 403); assert.equal(r1.json.error.code, 'forbidden')
  const writeOnly = await h.token(['content:create'], { types: { write: ['lead'] } })
  const r2 = await bulk({ ids: ['p1'], action: 'publish', dryRun: true }, { token: writeOnly })
  assert.equal(r2.status, 403, r2.text)
  const contributor = await h.token(['content:read', 'content:write'])
  const r3 = await bulk({ ids: ['p1'], action: 'publish', dryRun: true }, { token: contributor })
  assert.equal(r3.status, 403); assert.match(r3.json.error.message, /content:publish/)
  // A contributor may still set fields and add to releases.
  assert.equal((await bulk({ ids: ['p1'], action: 'setField', params: { field: 'featured', value: false }, dryRun: true }, { token: contributor })).status, 200)
  // A role that writes only authors: the posts are skipped one by one, the author goes through.
  const role = await call('POST', `${A}/roles`, { body: { name: 'Authors only', permissions: ['content:read', 'content:write', 'content:publish'], types: { write: ['author'] } } })
  assert.equal(role.status, 201, role.text)
  const m = await h.member('scoped@bulk.test', role.json.role.id)
  const r4 = await bulk({ ids: ['p1', 'a1'], action: 'setField', params: { field: 'name', value: 'Ada L.' }, dryRun: true }, { cookie: m.cookie, csrf: m.csrf })
  assert.equal(r4.status, 200, r4.text)
  assert.equal(byId(r4).p1.code, 'type_not_allowed')
  assert.equal(byId(r4).a1.status, 'ok')
  const r5 = await bulk({ ids: ['p1', 'p2'], action: 'publish', dryRun: true }, { cookie: m.cookie, csrf: m.csrf })
  assert.deepEqual(r5.json.reasons, { type_not_allowed: 2 })
})

test('MCP run_bulk_action: the dry run, "Ask before publishing" holds publish and trash but not setField, trash needs confirm', async () => {
  const editor = await h.token(EDITOR)
  const dry = await mcp(editor, 'run_bulk_action', { ids: ['p1', 'p3'], action: 'unpublish', dryRun: true })
  assert.ok(dry.ok, JSON.stringify(dry.data))
  assert.equal(dry.data.total, 2)
  const noConfirm = await mcp(editor, 'run_bulk_action', { ids: ['p5'], action: 'trash' })
  assert.equal(noConfirm.data.code, 'confirmation_required', JSON.stringify(noConfirm.data))
  const held = await h.token(EDITOR, { policy: { requireApproval: ['content.publish'] } })
  const pub = await mcp(held, 'run_bulk_action', { ids: ['p4'], action: 'publish' })
  assert.equal(pub.data.status, 'approval_required', JSON.stringify(pub.data))
  const trash = await mcp(held, 'run_bulk_action', { ids: ['p5'], action: 'trash', confirm: true })
  assert.equal(trash.data.status, 'approval_required', JSON.stringify(trash.data))
  const dryHeld = await mcp(held, 'run_bulk_action', { ids: ['p4'], action: 'publish', dryRun: true })
  assert.ok(dryHeld.ok && dryHeld.data.status !== 'approval_required', JSON.stringify(dryHeld.data))
  const set = await mcp(held, 'run_bulk_action', { ids: ['p4'], action: 'setField', params: { field: 'featured', value: false } })
  assert.ok(set.ok && set.data.status !== 'approval_required', JSON.stringify(set.data))
  // call_api to the route is judged the same way.
  const api = await mcp(held, 'call_api', { method: 'POST', path: `${P}/data/bulk/production`, body: { ids: ['p4'], action: 'publish' } })
  assert.equal(api.data.status, 'approval_required', JSON.stringify(api.data))
  const apiDry = await mcp(held, 'call_api', { method: 'POST', path: `${P}/data/bulk/production`, body: { ids: ['p4'], action: 'publish' }, dryRun: true })
  assert.ok(apiDry.ok && apiDry.data.status !== 'approval_required', JSON.stringify(apiDry.data))
  // The tool is listed with its annotations.
  const list = await call('POST', '/mcp?toolsets=all', { token: editor, body: { jsonrpc: '2.0', id: ++rpcId, method: 'tools/list' } })
  const tool = (list.json.result.tools as any[]).find((t) => t.name === 'run_bulk_action')
  assert.ok(tool, 'run_bulk_action is listed')
  assert.equal(tool.annotations.destructiveHint, true)
  assert.ok(tool.title)
  // A read token does not see it.
  const reader = await h.token(['content:read'])
  const rl = await call('POST', '/mcp?toolsets=all', { token: reader, body: { jsonrpc: '2.0', id: ++rpcId, method: 'tools/list' } })
  assert.ok(!(rl.json.result.tools as any[]).some((t) => t.name === 'run_bulk_action'))
})
