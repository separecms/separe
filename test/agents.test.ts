// WS-D: agent actions (mock provider), MCP OAuth 2.1 flow, governance (rate limits, type allow-lists, review queue,
// activity), MCP resources/prompts/annotations, and the LLM provider HTTP contracts (injected fetch).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import sharp from 'sharp'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { agents } from '../src/agent/index.ts'
import { AnthropicProvider, OpenAiCompatibleProvider, parseJsonLoose, type LlmProvider, type LlmRequest } from '../src/ai/provider.ts'
import { checkRedirectUri, redirectMatches } from '../src/agent/oauth.ts'
import { RateLimiter, perMinute } from '../src/lib/rate-limit.ts'
import { decideTask } from './task-helpers.ts'

const dir = mkdtempSync(join(tmpdir(), 'separe-agents-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-xyz'
const http = createHttpApp(app)
const svc = agents(app)
let cookie = ''
let csrf = ''

interface Res { status: number; json: any; text: string; headers: Headers }
async function call(method: string, path: string, opts: { body?: unknown; token?: string; form?: Record<string, string>; headers?: Record<string, string>; noAuth?: boolean; raw?: BodyInit } = {}): Promise<Res> {
  const headers: Record<string, string> = { ...opts.headers }
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  else if (!opts.noAuth && cookie) { headers.cookie = cookie; headers['x-csrf-token'] = csrf }
  let body: BodyInit | undefined = opts.raw
  if (opts.form) { headers['content-type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams(opts.form).toString() }
  else if (opts.body !== undefined) { headers['content-type'] = 'application/json'; body = JSON.stringify(opts.body) }
  const res = await http.request(`http://cms.test${path}`, { method, headers, body })
  const set = res.headers.get('set-cookie')
  if (set?.startsWith('separe_session=')) cookie = set.split(';')[0]
  const text = await res.text()
  let json: any
  try { json = JSON.parse(text) } catch { json = undefined }
  return { status: res.status, json, text, headers: res.headers }
}
const rpc = async (token: string, method: string, params?: unknown) => (await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method, params } }))

/** Mock LLM: answers every requested property with a plausible value; tests can override per call. */
class MockProvider implements LlmProvider {
  name = 'mock'
  model = 'mock-1'
  calls: LlmRequest[] = []
  queue: ((req: LlmRequest) => unknown)[] = []
  async complete(req: LlmRequest) {
    this.calls.push(req)
    const next = this.queue.shift()
    return { output: next ? next(req) : fill(req.jsonSchema as any, '', this.calls.length), usage: { inputTokens: 100, outputTokens: 20 }, model: 'mock-1' }
  }
}
function fill(schema: any, key = '', n = 1): unknown {
  if (schema.enum) return schema.enum[0]
  switch (schema.type) {
    case 'object': return Object.fromEntries(Object.entries(schema.properties ?? {}).map(([k, v]) => [k, fill(v, k, n)]))
    case 'array': return ['one', 'two']
    case 'number': case 'integer': return 3
    case 'boolean': return true
    default:
      if (/slug/i.test(key)) return n === 1 ? 'Hello Agents' : `Hello Agents ${n}`
      if (/body/i.test(key)) return '## Intro\n\nAgents **write** drafts.'
      return `Generated ${key}`.slice(0, 50)
  }
}
const mock = new MockProvider()

test.after(() => rmSync(dir, { recursive: true, force: true }))

let pid = ''
let agentToken = ''
let agentTokenId = ''
let adminToken = ''

test('setup: project, locales, schema, tokens', async () => {
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-xyz', email: 'owner@test.dev', password: 'password1234', projectName: 'Agents' } })
  assert.equal(s.status, 201)
  csrf = s.json.csrfToken
  pid = s.json.project.id
  assert.equal((await call('PATCH', `/v1/projects/${pid}/i18n`, { body: { i18n: { languages: [{ id: 'en', title: 'English' }, { id: 'sk', title: 'Slovak' }], defaultLanguage: 'en' } } })).status, 200)
  assert.equal((await call('POST', `/v1/projects/${pid}/ai/instructions`, { body: { slug: 'house-rules', title: 'House rules', body: 'Friendly, concise.' } })).status, 201) // TES-551
  const schema = { types: [
    { name: 'post', type: 'document', title: 'Post', fields: [
      { name: 'title', type: 'string', localized: true, validation: { required: true, max: 60 } },
      { name: 'slug', type: 'slug' },
      { name: 'excerpt', type: 'text', localized: true, validation: { max: 200 } },
      { name: 'body', type: 'array', of: [{ type: 'block' }] },
      { name: 'cover', type: 'image', fields: [{ name: 'alt', type: 'string' }] },
      { name: 'seo', type: 'object', fields: [{ name: 'metaTitle', type: 'string', validation: { max: 60 } }, { name: 'metaDescription', type: 'text', validation: { max: 160 } }] },
      { name: 'author', type: 'reference', to: [{ type: 'author' }] },
    ] },
    { name: 'author', type: 'document', fields: [{ name: 'name', type: 'string', title: 'Full name' }] },
  ] }
  const put = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema } })
  assert.equal(put.status, 200, JSON.stringify(put.json))
  const t = await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'password1234', label: 'Claude Code', permissions: ['content:read', 'content:write', 'assets:write', 'ai:use'] } })
  agentToken = t.json.secret
  agentTokenId = t.json.token.id
  adminToken = (await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'password1234', label: 'admin bot', permissions: ['admin'] } })).json.secret
  // 0.37 (TES-372): AI is off per project by default; the instance admin turns it on (tokens need ai:use).
  assert.equal((await call('PATCH', `/v1/projects/${pid}/ai`, { body: { enabled: true } })).status, 200)
})

test('agent actions are refused (409 llm_not_configured) without a provider', async () => {
  svc.setProvider(null)
  const st = await call('GET', `/p/${pid}/v1/agent/status`)
  assert.equal(st.json.enabled, false)
  const r = await call('POST', `/p/${pid}/v1/agent/action/production`, { body: { action: 'generate', type: 'post', instruction: 'x' } })
  assert.equal(r.status, 409) // 0.37 (TES-372): llm_not_configured (was 501 agent_actions_disabled)
  assert.equal(r.json.error.code, 'llm_not_configured')
  assert.ok(r.json.error.hint)
  assert.ok(!(await rpc(agentToken, 'tools/list')).json.result.tools.some((t: any) => t.name === 'run_agent_action'))
  svc.setProvider(mock)
  assert.equal((await call('GET', `/p/${pid}/v1/agent/status`)).json.model, 'mock-1')
})

let postId = ''
test('generate: dry run proposes a validated patch, apply writes exactly that draft with an agent tag', async () => {
  const dry = await call('POST', `/p/${pid}/v1/agent/action/production`, { body: { action: 'generate', type: 'post', instruction: 'A post about AI agents in a CMS', dryRun: true } })
  assert.equal(dry.status, 200, JSON.stringify(dry.json))
  assert.equal(dry.json.dryRun, true)
  assert.ok(dry.json.proposalId)
  const doc = dry.json.documents[0]
  assert.equal(doc.created, true)
  // Only writable fields are requested: no reference/image fields, localized fields get the locale.
  const props = Object.keys((mock.calls.at(-1)!.jsonSchema as any).properties)
  assert.ok(props.includes('title_en') && props.includes('body') && props.includes('seo') && !props.includes('author') && !props.includes('cover'), props.join(','))
  assert.match(mock.calls.at(-1)!.system, /Friendly, concise\./)
  assert.match(mock.calls.at(-1)!.input, /A post about AI agents/)
  assert.ok(dry.json.changes.some((ch: any) => ch.path === 'title.en' && ch.before === null))
  // Nothing written yet.
  assert.equal(app.store.load(app.dataset(app.project(pid))).size, 0)
  const callsBefore = mock.calls.length
  const applied = await call('POST', `/p/${pid}/v1/agent/action/production`, { body: { apply: dry.json.proposalId } })
  assert.equal(applied.status, 200, JSON.stringify(applied.json))
  assert.equal(mock.calls.length, callsBefore, 'apply must not call the model again')
  postId = doc.id
  const info = await call('GET', `/p/${pid}/v1/data/info/production/${postId}`)
  assert.equal(info.json.status, 'draft')
  assert.equal(info.json.published, null)
  assert.equal(info.json.draft.title.en, 'Generated title_en')
  assert.equal(info.json.draft.slug.current, 'hello-agents')
  assert.equal(info.json.draft.body[0]._type, 'block', 'Markdown is converted to Portable Text')
  const hist = await call('GET', `/p/${pid}/v1/data/history/production/documents/${postId}`)
  assert.equal(hist.json.revisions[0].agent.kind, 'llm')
  assert.equal(hist.json.revisions[0].agent.action, 'generate')
  assert.equal(hist.json.revisions[0].agent.model, 'mock-1')
  // A proposal can only be applied once (TES-551: stored, so a second apply is 409 proposal_decided).
  assert.equal((await call('POST', `/p/${pid}/v1/agent/action/production`, { body: { apply: dry.json.proposalId } })).status, 409)
})

test('TES-316: a slug written by an action follows the slug field (no dash left at the 96-character cut)', async () => {
  mock.queue.push(() => ({ slug: `${'a'.repeat(95)} tail` }))
  const r = await call('POST', `/p/${pid}/v1/agent/action/production`, { body: { action: 'transform', documentId: postId, paths: ['slug'], instruction: 'Longer', dryRun: true } })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.equal(r.json.changes.find((ch: any) => ch.path === 'slug').after, 'a'.repeat(95))
})

test('transform: invalid output is retried once with the validator feedback, then lands in the draft', async () => {
  mock.queue.push(() => ({ title_en: 'x'.repeat(90) }), () => ({ title_en: 'Agents, briefly' }))
  const r = await call('POST', `/p/${pid}/v1/agent/action/production`, { body: { action: 'transform', documentId: postId, paths: ['title'], instruction: 'Shorten' } })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.match(mock.calls.at(-1)!.input, /validation_feedback[\s\S]*title\.en/)
  assert.equal(r.json.changes[0].after, 'Agents, briefly')
  const draft = (await call('GET', `/p/${pid}/v1/data/info/production/${postId}`)).json.draft
  assert.equal(draft.title.en, 'Agents, briefly')
  // Persistently invalid output is refused with paths.
  mock.queue.push(() => ({ title_en: 'y'.repeat(90) }), () => ({ title_en: 'z'.repeat(90) }))
  const bad = await call('POST', `/p/${pid}/v1/agent/action/production`, { body: { action: 'transform', documentId: postId, paths: ['title'], instruction: 'Longer' } })
  assert.equal(bad.status, 422)
  assert.equal(bad.json.error.code, 'agent_output_invalid')
  assert.equal(bad.json.error.details[0].path, 'title.en')
  // Unsupported field types are rejected before any model call.
  const n = mock.calls.length
  assert.equal((await call('POST', `/p/${pid}/v1/agent/action/production`, { body: { action: 'transform', documentId: postId, paths: ['author'], instruction: 'x' } })).json.error.code, 'unsupported_field')
  assert.equal(mock.calls.length, n)
})

test('translate, summarize and seo write drafts only (published content stays untouched)', async () => {
  assert.equal((await call('POST', `/p/${pid}/v1/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.publish', publishedId: postId }] } })).status, 200)
  mock.queue.push((req) => {
    assert.match(req.input, /<source>[\s\S]*Agents, briefly/)
    return { title__sk: 'Agenti v skratke', excerpt__sk: 'Zhrnutie' }
  })
  const tr = await call('POST', `/p/${pid}/v1/agent/action/production`, { body: { action: 'translate', documentId: postId, from: 'en', to: ['sk'] } })
  assert.equal(tr.status, 200, JSON.stringify(tr.json))
  assert.deepEqual(tr.json.changes.map((c: any) => c.path).sort(), ['excerpt.sk', 'title.sk'])
  mock.queue.push(() => ({ excerpt_en: 'Short summary.' }))
  assert.equal((await call('POST', `/p/${pid}/v1/agent/action/production`, { body: { action: 'summarize', documentId: postId } })).json.changes[0].path, 'excerpt.en')
  mock.queue.push(() => ({ seo_metaTitle: 'Agents in Separe', seo_metaDescription: 'How agents draft content and humans publish it.' }))
  const seo = await call('POST', `/p/${pid}/v1/agent/action/production`, { body: { action: 'seo', documentId: postId } })
  assert.deepEqual(seo.json.changes.map((c: any) => c.path), ['seo.metaTitle', 'seo.metaDescription'])
  const info = (await call('GET', `/p/${pid}/v1/data/info/production/${postId}`)).json
  assert.equal(info.status, 'changed')
  assert.equal(info.published.title.sk, undefined)
  assert.equal(info.draft.title.sk, 'Agenti v skratke')
  assert.equal(info.draft.seo.metaTitle, 'Agents in Separe')
})

test('TES-815: apply some fields of a suggestion (paths): only those are written; wrong paths and whole-only suggestions are 400', async () => {
  mock.queue.push(() => ({ seo_metaTitle: 'Partly kept title', seo_metaDescription: 'Not wanted.' }))
  const dry = await call('POST', `/p/${pid}/v1/agent/action/production`, { body: { action: 'seo', documentId: postId, dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  const before = (await call('GET', `/p/${pid}/v1/data/info/production/${postId}`)).json.draft.seo
  const bad = await call('POST', `/p/${pid}/v1/agent/action/production`, { body: { apply: dry.json.proposalId, paths: ['seo.nope'] } })
  assert.equal(bad.status, 400)
  assert.deepEqual(bad.json.error.details.fields.sort(), ['seo.metaDescription', 'seo.metaTitle'])
  assert.ok(bad.json.error.hint)
  const ok = await call('POST', `/p/${pid}/v1/agent/action/production`, { body: { apply: dry.json.proposalId, paths: ['seo.metaTitle'] } })
  assert.equal(ok.status, 200, ok.text)
  assert.deepEqual(ok.json.appliedPaths, ['seo.metaTitle'])
  assert.deepEqual(ok.json.changes.map((c: any) => c.path), ['seo.metaTitle'])
  const after = (await call('GET', `/p/${pid}/v1/data/info/production/${postId}`)).json.draft.seo
  assert.equal(after.metaTitle, 'Partly kept title')
  assert.equal(after.metaDescription, before.metaDescription, 'the field left out is not written')
  // A suggestion that creates a document applies as a whole.
  const gen = await call('POST', `/p/${pid}/v1/agent/action/production`, { body: { action: 'generate', type: 'post', instruction: 'Another post', dryRun: true } })
  const whole = await call('POST', `/p/${pid}/v1/agent/action/production`, { body: { apply: gen.json.proposalId, paths: ['title.en'] } })
  assert.equal(whole.status, 400)
  assert.match(whole.json.error.message, /as a whole/)
})

test('altText: the image is sent to the model and the alt sub-field is written', async () => {
  const png = await sharp({ create: { width: 64, height: 48, channels: 3, background: '#3366ff' } }).png().toBuffer()
  const up = await call('POST', `/p/${pid}/v1/assets/images/production?filename=blue.png`, { raw: new Uint8Array(png), headers: { 'content-type': 'image/png' } })
  assert.equal(up.status, 201)
  const assetId = up.json.document._id
  await call('POST', `/p/${pid}/v1/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: postId, patch: { set: { cover: assetId } } }] } })
  mock.queue.push((req) => {
    assert.equal(req.images?.length, 1)
    assert.equal(req.images![0].mediaType, 'image/jpeg')
    return { alt: 'A solid blue rectangle' }
  })
  const r = await call('POST', `/p/${pid}/v1/agent/action/production`, { body: { action: 'altText', documentId: postId, path: 'cover' } })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.equal((await call('GET', `/p/${pid}/v1/data/info/production/${postId}`)).json.draft.cover.alt, 'A solid blue rectangle')
  // Asset-only: a suggestion, nothing written.
  mock.queue.push(() => ({ __alt: 'Blue' }))
  const s = await call('POST', `/p/${pid}/v1/agent/action/production`, { body: { action: 'altText', assetId } })
  assert.equal(s.json.suggestion.altText, 'Blue')
  assert.equal(s.json.dryRun, true)
})

test('MCP run_agent_action by a token: proposal in the review queue, publish and reject', async () => {
  const tools = (await rpc(agentToken, 'tools/list')).json.result.tools
  const tool = tools.find((t: any) => t.name === 'run_agent_action')
  assert.ok(tool)
  assert.equal(tool.annotations.openWorldHint, true)
  const r = await rpc(agentToken, 'tools/call', { name: 'run_agent_action', arguments: { action: 'generate', type: 'post', instruction: 'Second post' } })
  assert.equal(r.json.result.isError, false, r.json.result.content[0].text)
  const newId = r.json.result.structuredContent.documentId
  // A plain draft write by the token is a proposal too.
  const c = await rpc(agentToken, 'tools/call', { name: 'create_document', arguments: { type: 'author', id: 'a1', attributes: { name: 'Ada' } } })
  assert.equal(c.json.result.isError, false, c.json.result.content[0].text)
  const q = await call('GET', `/v1/projects/${pid}/tasks?kind=draft_review&dataset=production`)
  const items = q.json.tasks.map((t: any) => t.details)
  const ids = items.map((i: any) => i.id)
  assert.ok(ids.includes(newId) && ids.includes('a1'), JSON.stringify(ids))
  const item = items.find((i: any) => i.id === newId)
  assert.equal(item.proposedBy, 'Claude Code')
  assert.equal(item.agent.via, 'mcp')
  assert.equal(item.status, 'draft')
  // TES-791: people read the schema's field titles, agents keep the keys (an untitled field reads as its humanized name).
  const a1 = q.json.tasks.find((t: any) => t.details.id === 'a1')
  assert.deepEqual(a1.details.changedFields, ['name'])
  assert.deepEqual(a1.details.changedFieldTitles, ['Full name'])
  assert.equal(a1.summary, `New ${a1.details.typeTitle}: Full name`)
  assert.ok(item.changedFields.includes('seo.metaTitle') && item.changedFieldTitles.includes('Seo › Meta Title'), JSON.stringify(item.changedFieldTitles))
  assert.equal(item.created, true)
  assert.ok((await rpc(agentToken, 'tools/call', { name: 'list_tasks', arguments: { mine: true, kind: ['draft_review'] } })).json.result.content[0].text.includes('review:production:a1'))
  // The agent token cannot approve its own proposals (no content:publish).
  const self = await decideTask(call, `/v1/projects/${pid}/tasks`, 'review:production:a1', { token: agentToken, body: { decision: 'approve' } })
  assert.equal(self.status, 403)
  const yes = await call('POST', `/v1/projects/${pid}/tasks/decide`, { body: { ids: [`review:production:${newId}`], decision: 'publish' } })
  const no = await call('POST', `/v1/projects/${pid}/tasks/decide`, { body: { ids: ['review:production:a1'], decision: 'reject' } })
  assert.equal(yes.status, 200)
  assert.ok([...yes.json.results, ...no.json.results].every((x: any) => x.ok), JSON.stringify([yes.json, no.json]))
  assert.equal((await call('GET', `/v1/projects/${pid}/tasks?kind=draft_review`)).json.tasks.length, 0)
  const raw = app.store.load(app.dataset(app.project(pid)))
  assert.ok(raw.has(newId) && !raw.has(`drafts.${newId}`))
  assert.ok(!raw.has('a1') && !raw.has('drafts.a1'))
  // The activity log holds the agent's action, its writes and the review decisions (TES-517: the 0.33 feed route is gone).
  const feed = (await call('GET', `/v1/projects/${pid}/activity?dataset=production&pageSize=200`)).json.events
  const actions = feed.map((e: any) => e.action)
  for (const k of ['agent.action', 'agent.review_approved', 'agent.review_rejected']) assert.ok(actions.includes(k), `${k} in ${actions}`)
  const approved = feed.find((e: any) => e.action === 'agent.review_approved')
  assert.equal(approved.details.proposedBy, 'Claude Code')
  assert.equal(approved.actor.label, 'owner@test.dev')
  assert.ok(feed.find((e: any) => e.action === 'agent.action').details.usage.inputTokens > 0)
  // Human edits keep the proposal but mark it.
  await rpc(agentToken, 'tools/call', { name: 'edit_document', arguments: { id: newId, set: { 'excerpt.en': 'agent edit' } } })
  await call('POST', `/p/${pid}/v1/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: newId, patch: { set: { 'excerpt.en': 'human edit' } } }] } })
  assert.equal((await call('GET', `/v1/projects/${pid}/tasks?kind=draft_review`)).json.tasks[0].details.humanEdited, true)
})

test('TES-779: the task list searches and filters by document type, who asked and age; anonymous and write-only callers are refused', async () => {
  for (const args of [{ type: 'author', id: 'tes779-a', attributes: { name: 'Grace' } }, { type: 'post', id: 'tes779-p', attributes: { title: { en: 'Filtered post' } } }]) {
    const r = await rpc(agentToken, 'tools/call', { name: 'create_document', arguments: args })
    assert.equal(r.json.result.isError, false, r.json.result.content[0].text)
  }
  const T = `/v1/projects/${pid}/tasks?kind=draft_review`
  const ids = async (qs: string) => (await call('GET', `${T}&${qs}`)).json.tasks.map((t: any) => t.document?.id).sort()
  assert.deepEqual(await ids('type=author'), ['tes779-a'])
  assert.deepEqual(await ids('type=author,post&q=tes779'), ['tes779-a', 'tes779-p'])
  assert.deepEqual(await ids('q=TES779-P'), ['tes779-p']) // the document id, case-insensitive
  const who = (await call('GET', `${T}&type=author`)).json.tasks[0].requestedBy.id
  assert.ok(who)
  assert.deepEqual(await ids(`requestedBy=${encodeURIComponent(who)}&q=tes779`), ['tes779-a', 'tes779-p'])
  assert.deepEqual(await ids('requestedBy=nobody'), [])
  assert.deepEqual(await ids('olderThanDays=1&q=tes779'), []) // both were made just now
  assert.deepEqual(await ids('olderThanDays=0&q=tes779'), ['tes779-a', 'tes779-p'])
  const bad = await call('GET', `${T}&olderThanDays=soon`)
  assert.equal(bad.status, 400)
  assert.ok(bad.json.error.hint)
  // The same filters over MCP.
  const m = await rpc(adminToken, 'tools/call', { name: 'list_tasks', arguments: { kind: ['draft_review'], q: 'tes779', type: ['post'], olderThanDays: 0 } })
  assert.equal(m.json.result.isError, false, m.json.result.content[0].text)
  assert.deepEqual(m.json.result.structuredContent.tasks.map((t: any) => t.document?.id), ['tes779-p'])
  // Denied: no credential, and a token without content:read.
  assert.equal((await call('GET', `${T}&q=tes779`, { noAuth: true })).status, 401)
  const writeOnly = (await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'password1234', label: 'dictionary bot', permissions: ['dictionary:register'] } })).json.secret
  assert.ok(writeOnly)
  assert.equal((await call('GET', `${T}&q=tes779`, { token: writeOnly })).status, 403)
  await call('POST', `/v1/projects/${pid}/tasks/decide`, { body: { ids: ['review:production:tes779-a', 'review:production:tes779-p'], decision: 'reject' } })
})

test('TES-796: bulk decide: a dry run says what each decision does and changes nothing; decide_task takes ids; denials', async () => {
  for (const args of [{ type: 'author', id: 'tes796-a', attributes: { name: 'Ada' } }, { type: 'author', id: 'tes796-b', attributes: { name: 'Bea' } }]) {
    const r = await rpc(agentToken, 'tools/call', { name: 'create_document', arguments: args })
    assert.equal(r.json.result.isError, false, r.json.result.content[0].text)
  }
  const ids = ['review:production:tes796-a', 'review:production:tes796-b']
  const D = `/v1/projects/${pid}/tasks/decide`
  // The dry run: both changes would stay in their drafts; nothing is decided.
  const dry = await call('POST', D, { body: { ids, decision: 'approve', dryRun: true } })
  assert.equal(dry.status, 200, JSON.stringify(dry.json))
  assert.equal(dry.json.dryRun, true)
  assert.equal(dry.json.ok, 2)
  assert.deepEqual(dry.json.results.map((r: any) => r.outcome), Array(2).fill('The agent\'s change stays in the draft. Nothing is published.'))
  assert.equal((await call('GET', `/v1/projects/${pid}/tasks?kind=draft_review&q=tes796`)).json.tasks.length, 2)
  // A decision that does not fit the kind, and an unknown id, fail on their own in the same dry run.
  const mixed = await call('POST', `${D}?dryRun=true`, { body: { ids: [ids[0], 'review:production:nope'], decision: 'cancel' } })
  assert.deepEqual(mixed.json.results.map((r: any) => r.ok), [false, false])
  assert.equal(mixed.json.results[0].error.code, 'bad_request')
  assert.ok(mixed.json.results[0].error.hint)
  assert.equal(mixed.json.results[1].error.status, 404)
  // Over MCP: decide_task with ids (dry run, then for real), each with its own result.
  const mdry = await rpc(adminToken, 'tools/call', { name: 'decide_task', arguments: { ids, decision: 'reject', dryRun: true } })
  assert.equal(mdry.json.result.isError, false, mdry.json.result.content[0].text)
  assert.deepEqual(mdry.json.result.structuredContent.results.map((r: any) => r.outcome), Array(2).fill('The agent created this document and nobody edited it since, so it moves to the Trash.'))
  assert.equal((await call('GET', `/v1/projects/${pid}/tasks?kind=draft_review&q=tes796`)).json.tasks.length, 2)
  const none = await rpc(adminToken, 'tools/call', { name: 'decide_task', arguments: { decision: 'reject' } })
  assert.equal(none.json.result.isError, true)
  // Denied: a token without content:read decides nothing, also not in a dry run.
  const writeOnly = (await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'password1234', label: 'tes796 bot', permissions: ['dictionary:register'] } })).json.secret
  assert.equal((await call('POST', D, { token: writeOnly, body: { ids, decision: 'reject', dryRun: true } })).status, 403)
  assert.equal((await call('POST', D, { noAuth: true, body: { ids, decision: 'reject' } })).status, 401)
  const real = await rpc(adminToken, 'tools/call', { name: 'decide_task', arguments: { ids, decision: 'reject', comment: 'Not needed' } })
  assert.equal(real.json.result.structuredContent.ok, 2, real.json.result.content[0].text)
  assert.equal((await call('GET', `/v1/projects/${pid}/tasks?kind=draft_review&q=tes796`)).json.tasks.length, 0)
  // A decided task is gone from the queue: the dry run says so.
  assert.equal((await call('POST', D, { body: { ids: [ids[0]], decision: 'approve', dryRun: true } })).json.results[0].error.status, 404)
})

test('governance: per-token type allow-list and rate limit', async () => {
  const g = await call('PATCH', `/v1/projects/${pid}/tokens/${agentTokenId}`, { body: { types: { write: ['post'] } } })
  assert.equal(g.status, 200, JSON.stringify(g.json))
  assert.deepEqual(g.json.token.types.write, ['post'])
  assert.equal((await call('PATCH', `/v1/projects/${pid}/tokens/${agentTokenId}`, { body: { types: { write: ['nope'] } } })).status, 400)
  const denied = await call('POST', `/p/${pid}/v1/data/actions/production`, { token: agentToken, body: { actions: [{ actionType: 'sanity.action.document.create', attributes: { _type: 'author', name: 'B' } }] } })
  assert.equal(denied.status, 403)
  assert.equal(denied.json.error.code, 'type_not_allowed')
  const enumTypes = (await rpc(agentToken, 'tools/list')).json.result.tools.find((t: any) => t.name === 'create_document').inputSchema.properties.type.enum
  assert.deepEqual(enumTypes, ['post'])
  assert.equal((await call('POST', `/p/${pid}/v1/data/actions/production`, { token: agentToken, body: { actions: [{ actionType: 'sanity.action.document.create', attributes: { _type: 'post', title: 'ok' } }] } })).status, 200)
  const before = mock.calls.length
  const act = await call('POST', `/p/${pid}/v1/agent/action/production`, { token: agentToken, body: { action: 'generate', type: 'author', instruction: 'x' } })
  assert.equal(act.json.error.code, 'type_not_allowed')
  assert.equal(mock.calls.length, before, 'no model call for a forbidden type')

  await call('PATCH', `/v1/projects/${pid}/tokens/${agentTokenId}`, { body: { rateLimit: 3, types: { write: null } } })
  const statuses: number[] = []
  let last: Res | undefined
  for (let i = 0; i < 4; i++) { last = await call('GET', `/p/${pid}/v1/data/query/production?query=count(*)`, { token: agentToken }); statuses.push(last.status) }
  assert.deepEqual(statuses, [200, 200, 200, 429])
  assert.equal(last!.json.error.code, 'rate_limited')
  assert.ok(Number(last!.headers.get('retry-after')) >= 1)
  assert.equal(last!.headers.get('x-ratelimit-limit'), '3')
  const list = await call('GET', `/v1/projects/${pid}/tokens`)
  assert.equal(list.json.tokens.find((t: any) => t.id === agentTokenId).effectiveRateLimit, 3)
  await call('PATCH', `/v1/projects/${pid}/tokens/${agentTokenId}`, { body: { rateLimit: null } })
  assert.equal((await call('GET', `/p/${pid}/v1/data/query/production?query=count(*)`, { token: agentToken })).status, 200)
})

test('rate limiter: sliding windows; a refused hit is not counted; several windows; failures only', () => {
  const rl = new RateLimiter()
  let now = 0
  rl.now = () => now
  assert.ok(rl.take('k', perMinute(2)).ok)
  now = 20_000
  const second = rl.take('k', perMinute(2))
  assert.deepEqual([second.ok, second.limit, second.remaining], [true, 2, 0])
  const d = rl.take('k', perMinute(2))
  assert.equal(d.ok, false)
  assert.equal(d.retryAfter, 40, 'until the oldest hit is a minute old')
  now = 59_000
  assert.equal(rl.take('k', perMinute(2)).ok, false)
  now = 60_000
  assert.ok(rl.take('k', perMinute(2)).ok, 'the first hit left the window; refused hits were not counted')
  assert.equal(rl.take('k', perMinute(2)).ok, false)
  assert.ok(rl.take('x', perMinute(0)).ok, '0 = unlimited')
  // Two windows (forms): 2 a minute and 3 an hour.
  const windows = [{ limit: 2, windowMs: 60_000 }, { limit: 3, windowMs: 3600_000 }]
  now = 0
  assert.ok(rl.take('f', windows).ok && rl.take('f', windows).ok)
  assert.equal(rl.take('f', windows).retryAfter, 60)
  now = 61_000
  assert.ok(rl.take('f', windows).ok)
  now = 200_000
  const hour = rl.take('f', windows)
  assert.deepEqual([hour.ok, hour.retryAfter], [false, 3400])
  // Fixed windows, counting only what went wrong (sign-in throttles).
  const logins = new RateLimiter([{ limit: 2, windowMs: 60_000 }])
  logins.now = () => now
  assert.ok(logins.allowed('a'))
  logins.hit('a'); logins.hit('a')
  assert.equal(logins.allowed('a'), false)
  assert.equal(logins.retryAfter('a'), 60)
  logins.reset('a')
  assert.ok(logins.allowed('a'))
})

// ---------------------------------------------------------------- OAuth 2.1
const pkce = () => {
  const verifier = randomBytes(32).toString('base64url')
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
}
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback'
let clientId = ''

test('OAuth discovery: 401 + WWW-Authenticate, protected resource and authorization server metadata', async () => {
  const unauth = await call('POST', '/mcp?toolsets=all', { noAuth: true, body: { jsonrpc: '2.0', id: 7, method: 'initialize', params: { protocolVersion: '2025-11-25' } } })
  assert.equal(unauth.status, 401)
  assert.equal(unauth.json.id, 7)
  const www = unauth.headers.get('www-authenticate')!
  assert.match(www, /^Bearer resource_metadata="http:\/\/cms\.test\/\.well-known\/oauth-protected-resource\/mcp"/)
  const bad = await call('POST', '/mcp?toolsets=all', { token: 'tso_nope', body: { jsonrpc: '2.0', id: 1, method: 'ping' } })
  assert.equal(bad.status, 401)
  assert.match(bad.headers.get('www-authenticate')!, /error="invalid_token"/)
  const prm = await call('GET', '/.well-known/oauth-protected-resource/mcp', { noAuth: true })
  assert.equal(prm.json.resource, 'http://cms.test/mcp')
  assert.deepEqual(prm.json.authorization_servers, ['http://cms.test'])
  assert.equal(prm.headers.get('access-control-allow-origin'), '*')
  assert.equal((await call('GET', '/.well-known/oauth-protected-resource', { noAuth: true })).json.resource, 'http://cms.test/mcp')
  const as = (await call('GET', '/.well-known/oauth-authorization-server', { noAuth: true })).json
  assert.equal(as.issuer, 'http://cms.test')
  assert.deepEqual(as.code_challenge_methods_supported, ['S256'])
  assert.ok(as.grant_types_supported.includes('refresh_token'))
  assert.equal(as.registration_endpoint, 'http://cms.test/oauth/register')
  // WS-O: admin is grantable over OAuth (opt-in on the consent screen, never a default).
  assert.ok(as.scopes_supported.includes('admin'))
  // The challenge's scope is one a client may register and authorize with (the MCP SDK sends it as is): only OAuth scopes.
  const scope = /scope="([^"]*)"/.exec(www)?.[1] ?? ''
  assert.ok(scope.length > 0 && scope.split(' ').every((s) => as.scopes_supported.includes(s)), scope)
  const reg = await call('POST', '/oauth/register', { noAuth: true, body: { client_name: 'SDK', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none', scope } })
  assert.equal(reg.status, 201, JSON.stringify(reg.json))
})

test('OAuth dynamic client registration validates redirect URIs and metadata', async () => {
  for (const uri of ['http://evil.example/cb', 'javascript:alert(1)', 'https://x.test/cb#frag', 'not a url']) {
    const r = await call('POST', '/oauth/register', { noAuth: true, body: { redirect_uris: [uri], client_name: 'x' } })
    assert.equal(r.status, 400, uri)
    assert.equal(r.json.error, 'invalid_redirect_uri')
  }
  assert.equal((await call('POST', '/oauth/register', { noAuth: true, body: { redirect_uris: [REDIRECT], grant_types: ['client_credentials'] } })).json.error, 'invalid_client_metadata')
  // TES-728: application_type (MCP 2026-07-28 clients send it) is checked and returned.
  assert.equal((await call('POST', '/oauth/register', { noAuth: true, body: { redirect_uris: [REDIRECT], application_type: 'service' } })).json.error, 'invalid_client_metadata')
  assert.equal((await call('POST', '/oauth/register', { noAuth: true, body: { redirect_uris: [REDIRECT], application_type: 'native' } })).json.application_type, 'native')
  const r = await call('POST', '/oauth/register', { noAuth: true, body: { client_name: 'Claude', redirect_uris: [REDIRECT, 'http://127.0.0.1:33418/callback'], token_endpoint_auth_method: 'none' } })
  assert.equal(r.status, 201, JSON.stringify(r.json))
  assert.match(r.json.client_id, /^tsc_/)
  assert.equal(r.json.client_secret, undefined)
  clientId = r.json.client_id
  assert.equal(r.headers.get('cache-control'), 'no-store')
})

async function authorize(extra: Record<string, string> = {}, redirect = REDIRECT) {
  const { verifier, challenge } = pkce()
  const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256', state: 'st-123', scope: 'content:read content:write content:publish', resource: 'http://cms.test/mcp', ...extra })
  const a = await call('GET', `/oauth/authorize?${q}`, { noAuth: true })
  assert.equal(a.status, 302, a.text)
  const loc = a.headers.get('location')!
  assert.match(loc, /^\/admin\/oauth\/consent\?request=/)
  const requestId = new URL(loc, 'http://cms.test').searchParams.get('request')!
  return { verifier, requestId }
}
async function approve(requestId: string, permissions = ['content:read', 'content:write']) {
  const r = await call('POST', `/v1/oauth/requests/${encodeURIComponent(requestId)}/approve`, { body: { currentPassword: 'password1234', projectId: pid, permissions } })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  const u = new URL(r.json.redirectTo)
  return { code: u.searchParams.get('code')!, url: u }
}
const exchange = (code: string, verifier: string, redirect = REDIRECT) =>
  call('POST', '/oauth/token', { noAuth: true, form: { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirect, client_id: clientId, resource: 'http://cms.test/mcp' } })

test('OAuth authorize: errors on unverified redirect never redirect; protocol errors go back with state', async () => {
  const html = await call('GET', `/oauth/authorize?response_type=code&client_id=${clientId}&redirect_uri=${encodeURIComponent('https://evil.example/cb')}&code_challenge=x`, { noAuth: true })
  assert.equal(html.status, 400)
  assert.match(html.text, /not registered/)
  assert.equal((await call('GET', '/oauth/authorize?response_type=code&client_id=tsc_unknown', { noAuth: true })).status, 400)
  const noPkce = await call('GET', `/oauth/authorize?response_type=code&client_id=${clientId}&redirect_uri=${encodeURIComponent(REDIRECT)}&state=abc`, { noAuth: true })
  assert.equal(noPkce.status, 302)
  const loc = new URL(noPkce.headers.get('location')!)
  assert.equal(loc.origin + loc.pathname, REDIRECT)
  assert.equal(loc.searchParams.get('error'), 'invalid_request')
  assert.equal(loc.searchParams.get('state'), 'abc')
  assert.equal(loc.searchParams.get('iss'), 'http://cms.test')
  const plain = await call('GET', `/oauth/authorize?response_type=code&client_id=${clientId}&redirect_uri=${encodeURIComponent(REDIRECT)}&code_challenge=${'a'.repeat(43)}&code_challenge_method=plain`, { noAuth: true })
  assert.match(plain.headers.get('location')!, /error=invalid_request/)
  const scope = await call('GET', `/oauth/authorize?response_type=code&client_id=${clientId}&redirect_uri=${encodeURIComponent(REDIRECT)}&code_challenge=${'a'.repeat(43)}&code_challenge_method=S256&scope=root`, { noAuth: true })
  assert.match(scope.headers.get('location')!, /error=invalid_scope/)
  const target = await call('GET', `/oauth/authorize?response_type=code&client_id=${clientId}&redirect_uri=${encodeURIComponent(REDIRECT)}&code_challenge=${'a'.repeat(43)}&code_challenge_method=S256&resource=https://other.example/mcp`, { noAuth: true })
  assert.match(target.headers.get('location')!, /error=invalid_target/)
  // Loopback IP redirects may use any port (RFC 8252 §7.3).
  await authorize({}, 'http://127.0.0.1:51234/callback')
})

let refresh = ''
let access = ''
test('OAuth flow: consent → code → token (PKCE) → MCP call → refresh rotation → revoke', async () => {
  const { verifier, requestId } = await authorize()
  // The consent screen sees the client, the requested scopes and the user's projects; defaults exclude publish.
  const info = await call('GET', `/v1/oauth/requests/${encodeURIComponent(requestId)}`)
  assert.equal(info.status, 200, JSON.stringify(info.json))
  assert.equal(info.json.client.name, 'Claude')
  assert.equal(info.json.client.redirectHost, 'claude.ai')
  assert.deepEqual(info.json.requested, ['content:read', 'content:write', 'content:publish'])
  assert.deepEqual(info.json.defaults, ['content:read', 'content:write'])
  assert.equal(info.json.projects[0].id, pid)
  // Consent requires a signed-in user.
  assert.equal((await call('GET', `/v1/oauth/requests/${encodeURIComponent(requestId)}`, { noAuth: true })).status, 401)
  // Cannot grant what was not requested.
  assert.equal((await call('POST', `/v1/oauth/requests/${encodeURIComponent(requestId)}/approve`, { body: { currentPassword: 'password1234', projectId: pid, permissions: ['schema:write'] } })).status, 400)
  const { code, url } = await approve(requestId)
  assert.equal(url.searchParams.get('state'), 'st-123')
  assert.equal(url.searchParams.get('iss'), 'http://cms.test')
  // The request is single use.
  assert.equal((await call('GET', `/v1/oauth/requests/${encodeURIComponent(requestId)}`)).status, 404)

  assert.equal((await exchange(code, pkce().verifier)).json.error, 'invalid_grant', 'wrong verifier')
  // A failed verification does not burn the code; the right verifier still works.
  const tok = await exchange(code, verifier)
  assert.equal(tok.status, 200, JSON.stringify(tok.json))
  assert.equal(tok.json.token_type, 'Bearer')
  assert.equal(tok.json.expires_in, 3600)
  assert.equal(tok.json.scope, 'content:read content:write')
  assert.equal(tok.headers.get('cache-control'), 'no-store')
  access = tok.json.access_token
  refresh = tok.json.refresh_token
  assert.match(access, /^tso_/)
  assert.match(refresh, /^tsr_/)

  const tools = (await rpc(access, 'tools/list')).json.result.tools.map((t: any) => t.name)
  assert.ok(tools.includes('create_document') && !tools.includes('publish'))
  const created = await rpc(access, 'tools/call', { name: 'create_document', arguments: { type: 'author', id: 'oauth-author', attributes: { name: 'Via OAuth' } } })
  assert.equal(created.json.result.isError, false, created.json.result.content[0].text)
  const hist = (await call('GET', `/p/${pid}/v1/data/history/production/documents/oauth-author`)).json.revisions[0]
  assert.equal(hist.agent.via, 'mcp')
  assert.equal(hist.agent.client, 'Claude')
  // Access tokens are bound to the MCP endpoint (audience).
  assert.equal((await call('GET', `/p/${pid}/v1/data/query/production?query=count(*)`, { token: access })).status, 401)
  // Connected apps list.
  const grants = (await call('GET', `/v1/projects/${pid}/oauth/grants`)).json.grants
  assert.equal(grants.length, 1)
  assert.equal(grants[0].client.name, 'Claude')
  assert.equal(grants[0].rateLimit, 120)

  // Code replay revokes the grant issued from it.
  const replay = await exchange(code, verifier)
  assert.equal(replay.json.error, 'invalid_grant')
  assert.equal((await rpc(access, 'ping')).status, 401)
  assert.equal((await call('GET', `/v1/projects/${pid}/oauth/grants`)).json.grants.length, 0)
})

test('OAuth refresh rotation, reuse detection and revocation', async () => {
  const { verifier, requestId } = await authorize()
  const { code } = await approve(requestId)
  const t1 = (await exchange(code, verifier)).json
  const r = await call('POST', '/oauth/token', { noAuth: true, form: { grant_type: 'refresh_token', refresh_token: t1.refresh_token, client_id: clientId } })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.notEqual(r.json.refresh_token, t1.refresh_token)
  assert.equal((await rpc(r.json.access_token, 'ping')).status, 200)
  // Another client cannot use this refresh token.
  const other = (await call('POST', '/oauth/register', { noAuth: true, body: { client_name: 'Other', redirect_uris: ['https://other.example/cb'] } })).json.client_id
  assert.equal((await call('POST', '/oauth/token', { noAuth: true, form: { grant_type: 'refresh_token', refresh_token: r.json.refresh_token, client_id: other } })).json.error, 'invalid_grant')
  // Reusing the rotated refresh token kills the whole grant.
  const reuse = await call('POST', '/oauth/token', { noAuth: true, form: { grant_type: 'refresh_token', refresh_token: t1.refresh_token, client_id: clientId } })
  assert.equal(reuse.json.error, 'invalid_grant')
  assert.equal((await rpc(r.json.access_token, 'ping')).status, 401)

  // RFC 7009 revocation.
  const second = await authorize()
  const t2 = (await exchange((await approve(second.requestId)).code, second.verifier)).json
  assert.equal((await rpc(t2.access_token, 'ping')).status, 200)
  const rv = await call('POST', '/oauth/revoke', { noAuth: true, form: { token: t2.refresh_token, client_id: clientId } })
  assert.equal(rv.status, 200)
  assert.equal((await rpc(t2.access_token, 'ping')).status, 401)
  assert.equal((await call('POST', '/oauth/revoke', { noAuth: true, form: { token: 'unknown', client_id: clientId } })).status, 200)

  // Revoking from the Studio (connected apps) works the same.
  const third = await authorize()
  const t3 = (await exchange((await approve(third.requestId)).code, third.verifier)).json
  const g = (await call('GET', `/v1/projects/${pid}/oauth/grants`)).json.grants[0]
  assert.equal((await call('DELETE', `/v1/projects/${pid}/oauth/grants/${g.id}`)).status, 200)
  assert.equal((await rpc(t3.access_token, 'ping')).status, 401)
  // Denying consent redirects back with access_denied.
  const denied = await authorize()
  // TES-804: the consent screen's answers need the session's CSRF token; without it nothing is answered.
  for (const answer of ['deny', 'approve']) {
    const forged = await call('POST', `/v1/oauth/requests/${encodeURIComponent(denied.requestId)}/${answer}`, { noAuth: true, headers: { cookie }, body: answer === 'deny' ? {} : { organizations: '*', permissions: ['content:read'] } })
    assert.equal(forged.status, 403, `${answer} without the CSRF token: ${forged.text}`)
  }
  const d = await call('POST', `/v1/oauth/requests/${encodeURIComponent(denied.requestId)}/deny`, { body: {} })
  assert.match(d.json.redirectTo, /error=access_denied/)
  assert.match(d.json.redirectTo, /state=st-123/)
})

test('OAuth confidential clients and client ID metadata documents', async () => {
  const reg = (await call('POST', '/oauth/register', { noAuth: true, body: { client_name: 'Server app', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'client_secret_basic' } })).json
  assert.match(reg.client_secret, /^tss_/)
  const save = clientId
  clientId = reg.client_id
  const { verifier, requestId } = await authorize()
  const { code } = await approve(requestId)
  const form = { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: REDIRECT }
  const noAuth = await call('POST', '/oauth/token', { noAuth: true, form: { ...form, client_id: reg.client_id } })
  assert.equal(noAuth.status, 401)
  assert.equal(noAuth.json.error, 'invalid_client')
  const basic = 'Basic ' + Buffer.from(`${reg.client_id}:${reg.client_secret}`).toString('base64')
  const ok = await call('POST', '/oauth/token', { noAuth: true, form, headers: { authorization: basic } })
  assert.equal(ok.status, 200, JSON.stringify(ok.json))
  clientId = save

  const cimd = 'https://app.example.com/oauth/client.json'
  svc.oauth.fetchMetadata = async (url) => ({ client_id: url, client_name: 'Example App', redirect_uris: ['https://app.example.com/cb'] })
  const { challenge } = pkce()
  const a = await call('GET', `/oauth/authorize?${new URLSearchParams({ response_type: 'code', client_id: cimd, redirect_uri: 'https://app.example.com/cb', code_challenge: challenge, code_challenge_method: 'S256' })}`, { noAuth: true })
  assert.equal(a.status, 302, a.text)
  const reqId = new URL(a.headers.get('location')!, 'http://cms.test').searchParams.get('request')!
  const info = (await call('GET', `/v1/oauth/requests/${encodeURIComponent(reqId)}`)).json
  assert.equal(info.client.verifiedHost, 'app.example.com')
  assert.equal(info.client.name, 'Example App')
  svc.oauth.fetchMetadata = async () => ({ client_id: 'https://someone-else.example/x', redirect_uris: ['https://app.example.com/cb'] })
  assert.equal((await call('GET', `/oauth/authorize?client_id=${encodeURIComponent('https://bad.example/meta.json')}&response_type=code`, { noAuth: true })).status, 400)
})

test('redirect URI helpers', () => {
  assert.equal(checkRedirectUri('https://claude.ai/api/mcp/auth_callback'), null)
  assert.equal(checkRedirectUri('http://localhost:3000/cb'), null)
  assert.equal(checkRedirectUri('com.example.app:/oauth'), null)
  assert.equal(checkRedirectUri('cursor://anysphere.cursor-retrieval/oauth/callback'), null)
  assert.ok(checkRedirectUri('http://example.com/cb'))
  assert.ok(checkRedirectUri('data:text/html,hi'))
  assert.ok(checkRedirectUri('myapp:/cb'), 'private-use schemes need reverse-domain form')
  assert.ok(redirectMatches(['https://a.test/cb'], 'https://a.test/cb'))
  assert.ok(!redirectMatches(['https://a.test/cb'], 'https://a.test/cb/'))
  assert.ok(!redirectMatches(['https://a.test/cb'], 'https://a.test/cb?x=1'))
  assert.ok(redirectMatches(['http://127.0.0.1/cb'], 'http://127.0.0.1:9999/cb'))
  assert.ok(redirectMatches(['http://localhost/callback', 'http://127.0.0.1/callback'], 'http://localhost:55830/callback'), 'Claude Code: localhost on a port chosen per sign-in')
  assert.ok(!redirectMatches(['http://localhost/callback'], 'http://localhost:55830/other'), 'the path still matches exactly')
  assert.ok(!redirectMatches(['http://localhost/callback'], 'https://localhost:55830/callback'))
  assert.ok(!redirectMatches(['http://localhost/callback'], 'http://localhost.evil.test:55830/callback'))
})

// ---------------------------------------------------------------- MCP polish
test('MCP resources, prompts and tool annotations', async () => {
  const init = (await rpc(adminToken, 'initialize', { protocolVersion: '2025-11-25' })).json.result
  assert.deepEqual(Object.keys(init.capabilities).sort(), ['prompts', 'resources', 'tasks', 'tools']) // TES-551: tasks (start_ai_run) with 2025-11-25
  const res = (await rpc(adminToken, 'resources/list')).json.result.resources
  const uris = res.map((r: any) => r.uri)
  assert.ok(uris.includes('separe://schema') && uris.includes('separe://llms.txt'))
  assert.ok(uris.includes(`separe://doc/${postId}`))
  const schema = (await rpc(adminToken, 'resources/read', { uri: 'separe://schema' })).json.result.contents[0]
  assert.equal(schema.mimeType, 'application/json')
  assert.ok(JSON.parse(schema.text).types.some((t: any) => t.name === 'post'))
  assert.match((await rpc(adminToken, 'resources/read', { uri: 'separe://llms.txt' })).json.result.contents[0].text, /post/)
  const doc = JSON.parse((await rpc(adminToken, 'resources/read', { uri: `separe://doc/${postId}` })).json.result.contents[0].text)
  assert.equal(doc.id, postId)
  assert.equal((await rpc(adminToken, 'resources/read', { uri: 'separe://doc/missing' })).json.error.code, -32002)
  assert.equal((await rpc(adminToken, 'resources/templates/list')).json.result.resourceTemplates[0].uriTemplate, 'separe://doc/{id}')

  const prompts = (await rpc(adminToken, 'prompts/list')).json.result.prompts.map((p: any) => p.name)
  assert.ok(['write_blog_post', 'translate_document', 'improve_seo', 'review_drafts', 'fill_missing_fields'].every((n) => prompts.includes(n)))
  const p = (await rpc(adminToken, 'prompts/get', { name: 'translate_document', arguments: { id: postId, to: 'sk' } })).json.result
  assert.equal(p.messages[0].role, 'user')
  assert.match(p.messages[0].content.text, new RegExp(`Translate document ${postId}`))
  assert.match(p.messages[0].content.text, /run_agent_action/)
  assert.equal((await rpc(adminToken, 'prompts/get', { name: 'translate_document', arguments: {} })).json.error.code, -32602)
  assert.match((await rpc(agentToken, 'prompts/get', { name: 'write_blog_post', arguments: { topic: 'x' } })).json.result.messages[0].content.text, /cannot publish/)

  const tools = (await rpc(adminToken, 'tools/list')).json.result.tools
  const by = (n: string) => tools.find((t: any) => t.name === n)
  assert.equal(by('query').annotations.readOnlyHint, true)
  assert.equal(by('query').title, 'Query content (GROQ)')
  assert.equal(by('publish').annotations.destructiveHint, true)
  assert.equal(by('create_document').annotations.destructiveHint, false)
  assert.equal(by('upload_asset').annotations.openWorldHint, true)
  assert.ok(tools.every((t: any) => t.annotations), tools.filter((t: any) => !t.annotations).map((t: any) => t.name).join(','))
})

// ---------------------------------------------------------------- provider HTTP contracts
test('Anthropic provider: Messages API request shape, structured output, retries, refusals', async () => {
  const seen: { url: string; init: RequestInit }[] = []
  const replies: Response[] = [
    new Response('{"type":"error","error":{"type":"overloaded_error","message":"busy"}}', { status: 529, headers: { 'retry-after': '0' } }),
    Response.json({ model: 'claude-sonnet-5-5', stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: '{"title_en":"Hi"}' }], usage: { input_tokens: 12, output_tokens: 3 } }),
  ]
  const p = new AnthropicProvider({ apiKey: 'sk-test', fetch: async (url, init) => { seen.push({ url: String(url), init: init! }); return replies.shift()! } })
  assert.equal(p.model, 'claude-sonnet-5-5')
  const out = await p.complete({ system: 'sys', input: 'in', jsonSchema: { type: 'object', properties: { title_en: { type: 'string' } }, required: ['title_en'], additionalProperties: false }, images: [{ mediaType: 'image/jpeg', data: 'AAAA' }] })
  assert.deepEqual(out.output, { title_en: 'Hi' })
  assert.equal(out.usage?.inputTokens, 12)
  assert.equal(seen.length, 2, 'retried after 529')
  assert.equal(seen[1].url, 'https://api.anthropic.com/v1/messages')
  const h = seen[1].init.headers as Record<string, string>
  assert.equal(h['x-api-key'], 'sk-test')
  assert.equal(h['anthropic-version'], '2026-10-21')
  assert.equal(h['anthropic-beta'], 'server-side-fallback-2026-07-01')
  const body = JSON.parse(String(seen[1].init.body))
  assert.equal(body.model, 'claude-sonnet-5-5')
  assert.equal(body.fallbacks, 'default')
  assert.equal(body.output_config.format.type, 'json_schema')
  assert.equal(body.output_config.effort, 'medium')
  assert.equal(body.messages[0].content[0].type, 'image')
  assert.equal(body.temperature, undefined)
  assert.equal(body.tool_choice, undefined)

  const refusing = new AnthropicProvider({ apiKey: 'k', model: 'claude-haiku-5-5', fetch: async () => Response.json({ stop_reason: 'refusal', stop_details: { category: 'cyber' }, content: [] }) })
  await assert.rejects(refusing.complete({ system: '', input: '', jsonSchema: {} }), (e: any) => e.code === 'agent_refused' && e.status === 422)
  const unauth = new AnthropicProvider({ apiKey: 'bad', fetch: async () => Response.json({ error: { message: 'invalid x-api-key' } }, { status: 401 }) })
  await assert.rejects(unauth.complete({ system: '', input: '', jsonSchema: {} }), (e: any) => e.code === 'agent_provider_auth')
})

test('OpenAI-compatible provider and loose JSON parsing', async () => {
  let body: any
  const p = new OpenAiCompatibleProvider({ baseUrl: 'http://llm.local/v1/', apiKey: 'k', model: 'local-model', fetch: async (url, init) => {
    assert.equal(String(url), 'http://llm.local/v1/chat/completions')
    body = JSON.parse(String(init!.body))
    return Response.json({ model: 'local-model', choices: [{ finish_reason: 'stop', message: { content: '```json\n{"a":1}\n```' } }], usage: { prompt_tokens: 5, completion_tokens: 2 } })
  } })
  assert.deepEqual((await p.complete({ system: 's', input: 'i', jsonSchema: { type: 'object' } })).output, { a: 1 })
  assert.equal(body.response_format.type, 'json_schema')
  assert.equal(body.messages[0].role, 'system')
  assert.deepEqual(parseJsonLoose('Sure: {"x": 2} done'), { x: 2 })
  assert.throws(() => parseJsonLoose('no json'), (e: any) => e.code === 'agent_output_invalid')
})
