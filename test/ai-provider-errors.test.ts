// TES-934: what people, agents and administrators read when the AI provider fails, against the stand-in model
// (scripts/ai-scenarios/stand-ins.ts) that fails as real providers do: the cause and the fix for instance admins, plain
// words for everyone, and never a key, the provider's answer, an address or the account in an answer.
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { agents } from '../src/agent/index.ts'
import { ChainProvider, OpenAiCompatibleProvider } from '../src/ai/provider.ts'
import { callErrorBody, callErrorLog, modelCallError, providerAnswerError, providerConnectionError, providerFacts, ProviderError } from '../src/ai/provider-errors.ts'
import { listAiCalls } from '../src/ai/log.ts'
import { setBuiltin } from '../src/ai/agents.ts'
import { SepareError } from '../src/lib/errors.ts'
import { standInModel, type ProviderFailure } from '../scripts/ai-scenarios/stand-ins.ts'

const h = await securityHarness()
const { app, call, pid } = h
const model = await standInModel()
const provider = (over: Record<string, unknown> = {}) => new OpenAiCompatibleProvider({ baseUrl: `${model.url}/v1`, apiKey: 'sk-test-0123456789abcdefghij', model: 'separe-stand-in-1', maxRetries: 0, timeoutMs: 300, ...over })
agents(app).setProvider(provider())
after(async () => { await model.close(); await h.cleanup() })

/** What must never be in an answer: the key, the account, the model's name, an address, the provider's words. */
const SECRETS = /sk-|wxyz|org-Acme|secret-tuned|10\.0\.0\.7|127\.0\.0\.1|:9000|\.internal|exploded|billing/i
const SETUP = ['key', 'credit', 'model'] as const
const CAUSE: Record<ProviderFailure, string> = { key: 'agent_provider_auth', credit: 'agent_provider_no_credit', model: 'agent_provider_model_unknown', rate: 'agent_provider_rate_limited', down: 'agent_provider_error', timeout: 'agent_provider_timeout' }

let editor: Awaited<ReturnType<typeof h.member>>, admin: Awaited<ReturnType<typeof h.member>>
before(async () => {
  editor = await h.member('editor@pe.test', 'editor')
  admin = await h.member('admin@pe.test', 'admin')
  app.admin.updateProject(pid, { settings: { ai: { enabled: true, roles: ['owner', 'admin', 'editor'] } } } as never)
  setBuiltin(app, pid, 'assistant', { enabled: true, name: 'Ada' })
})
const ask = async (opts: Record<string, unknown>) => {
  const r = await call('POST', `/p/${pid}/v1/ai/assistant/production?format=json`, { body: { message: 'Hi' }, ...opts })
  assert.equal(r.status, 200, r.text)
  return r
}

for (const kind of Object.keys(CAUSE) as ProviderFailure[]) {
  const setup = (SETUP as readonly string[]).includes(kind)
  test(`assistant, ${kind}: a member reads plain words, an instance admin the cause; the log keeps the cause`, async () => {
    model.fail = kind
    const mine = await ask(editor)
    const e = mine.json.error
    assert.equal(e.code, setup ? 'agent_provider_setup' : CAUSE[kind])
    assert.ok(e.message && e.hint, 'words and a next step')
    assert.doesNotMatch(mine.text, SECRETS)
    const read = await call('GET', `/p/${pid}/v1/ai/assistant/conversations/${mine.json.conversationId}`, editor)
    assert.deepEqual(read.json.messages.at(-1).error, e, 'the stored message says the same')
    const run = await call('GET', `/v1/projects/${pid}/ai/runs/${mine.json.runId}`, admin)
    assert.equal(run.status, 200, run.text)
    assert.equal(run.json.run.error.code, setup ? 'agent_provider_setup' : CAUSE[kind])
    assert.doesNotMatch(run.text, SECRETS)
    if (setup) assert.doesNotMatch(run.text, new RegExp(CAUSE[kind]))

    // The project's administrator may not change the provider: the same words as a member.
    assert.equal((await ask(admin)).json.error.code, e.code)

    const boss = await ask({})
    assert.equal(boss.json.error.code, CAUSE[kind])
    assert.match(boss.json.error.hint, /Server admin › AI/)
    assert.doesNotMatch(boss.text, SECRETS)
    // Their conversation, read by the project's administrator (the audit), names no cause.
    const audit = await call('GET', `/p/${pid}/v1/ai/assistant/conversations/${boss.json.conversationId}`, admin)
    assert.equal(audit.json.messages.at(-1).error.code, e.code)

    const row = listAiCalls(app, { projectId: pid }, { page: 1, pageSize: 1 }).calls[0]
    assert.equal(row.errorCode, CAUSE[kind])
    assert.doesNotMatch(row.errorMessage ?? '', SECRETS)
    const forAdmin = await call('GET', `/v1/projects/${pid}/ai/calls/${row.id}`, admin)
    assert.equal(forAdmin.json.body.body.response.error.answer, undefined, 'the provider\'s words are for instance admins')
    const inLog = (await call('GET', `/v1/projects/${pid}/ai/calls?pageSize=1`, admin)).json.calls[0]
    assert.deepEqual([inLog.errorCode, forAdmin.json.call.errorCode, forAdmin.json.body.body.response.error.code], Array(3).fill(e.code), 'their project\'s log says the same')
    if (setup) {
      assert.doesNotMatch(forAdmin.text, new RegExp(CAUSE[kind]))
      const found = async (who: Record<string, unknown>) => (await call('GET', `/v1/projects/${pid}/ai/calls?q=${CAUSE[kind]}`, who)).json.total
      assert.deepEqual([await found(admin), await found({}) > 0], [0, true], 'and a search does not tell')
    }
    const forBoss = await call('GET', `/v1/projects/${pid}/ai/calls/${row.id}`)
    assert.equal(typeof forBoss.json.body.body.response.error.answer, 'string')
    assert.doesNotMatch(forBoss.json.body.body.response.error.answer, /sk-|wxyz|10\.0\.0\.7|:9000|\.internal/, 'no key and no address, not even there')
    model.fail = null
  })
}

test('HTTP and MCP: an AI action that fails answers a member without the cause, an instance admin with it', async () => {
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', title: 'Post', fields: [{ name: 'title', type: 'string' }] }] } } })).status, 200)
  const args = { transcript: 'Person: shorten the title. Assistant: done.', type: 'post' }
  const url = `/v1/projects/${pid}/ai/actions/draft`
  const token = (await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'agent', permissions: ['content:read', 'content:write', 'ai:use'] } })).json.secret as string
  model.fail = 'key'
  const member = await call('POST', url, { body: args, ...admin })
  const boss = await call('POST', url, { body: args })
  const tool = await call('POST', '/mcp?toolsets=core,ai', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'draft_ai_action', arguments: args } } })
  model.fail = null
  assert.equal(member.json.error.code, 'agent_provider_setup', member.text)
  assert.doesNotMatch(member.text, SECRETS)
  assert.equal(boss.json.error.code, 'agent_provider_auth', boss.text)
  assert.doesNotMatch(boss.text, SECRETS)
  assert.match(tool.text, /agent_provider_setup/)
  assert.doesNotMatch(tool.text, SECRETS)
})

test('a chain: the last entry\'s cause for the caller, every attempt in the log only', async () => {
  model.fail = 'credit'
  const chain = new ChainProvider([provider(), provider({ model: 'second' })].map((p) => ({ provider: p, vision: null, price: null })))
  const e = await chain.complete({ system: 's', input: 'i', jsonSchema: {} }).then(() => null, (x: unknown) => x)
  model.fail = null
  assert.ok(e instanceof ProviderError)
  assert.equal(e.code, 'agent_provider_no_credit')
  assert.equal(e.details, undefined)
  assert.equal(providerFacts(e).attempts.length, 1)
  assert.match(callErrorLog(e).errorMessage, /HTTP 429, after 1 fallback/)
  assert.equal((callErrorBody(e).attempts as unknown[]).length, 1)
})

test('causes: how the providers word their errors', () => {
  const of = (status: number | null, body: unknown) => providerAnswerError(status, body).code
  assert.equal(of(400, { type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low to access the Anthropic API.' } }), 'agent_provider_no_credit')
  assert.equal(of(402, { error: { message: 'Insufficient credits', code: 402 } }), 'agent_provider_no_credit')
  assert.equal(of(403, { error: { message: 'Key limit exceeded (monthly limit)', code: 403 } }), 'agent_provider_no_credit')
  assert.equal(of(404, { type: 'error', error: { type: 'not_found_error', message: 'model: claude-nope' } }), 'agent_provider_model_unknown')
  assert.equal(of(400, { error: { message: 'foo/bar is not a valid model ID', code: 400 } }), 'agent_provider_model_unknown')
  assert.equal(of(400, { error: { message: 'This model does not support image input' } }), 'agent_provider_error')
  assert.equal(of(529, { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }), 'agent_provider_rate_limited')
  assert.equal(of(null, { error: { type: 'overloaded_error', message: 'Overloaded' } }), 'agent_provider_rate_limited')
  assert.equal(of(null, { error: { code: 402, message: 'more credits needed' } }), 'agent_provider_no_credit')
  assert.equal(of(502, '<html>Bad gateway</html>'), 'agent_provider_error')
  assert.equal(of(504, null), 'agent_provider_timeout')
})

test('a connection that fails: unreachable or a timeout, a cancelled request stays one; no address in any words', () => {
  const refused = providerConnectionError(Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('connect ECONNREFUSED 10.1.2.3:8443'), { code: 'ECONNREFUSED' }) }))
  assert.equal(refused.code, 'agent_provider_unreachable')
  assert.equal(providerFacts(refused).answer, 'fetch failed: connect ECONNREFUSED [address]')
  assert.doesNotMatch(JSON.stringify([refused, refused.message, refused.stack]), /10\.1\.2\.3/)
  assert.equal(providerConnectionError(new DOMException('The operation was aborted due to timeout', 'TimeoutError')).code, 'agent_provider_timeout')
  assert.equal(providerConnectionError(new DOMException('aborted', 'AbortError')).code, 'client_closed')
  // The server's own outbound rules name the address they refuse: that stays inside too.
  const blocked = providerConnectionError(new SepareError(400, 'private_address', 'llm.corp resolves to 10.1.2.3'))
  assert.equal(blocked.code, 'agent_provider_unreachable')
  assert.doesNotMatch(`${blocked.message} ${blocked.hint} ${providerFacts(blocked).answer}`, /10\.1|llm\.corp/)
  assert.equal(modelCallError(new Error('boom')).code, 'agent_provider_error')
  assert.doesNotMatch(modelCallError(new Error('boom')).message, /boom/)
})
