// TES-934: what somebody new to the assistant meets: a spent budget or a missing model leaves it readable (and only for
// people who may use it), the questions it suggests are ones it can answer for them, and a running step reads as words.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { agents } from '../src/agent/index.ts'
import { OpenAiCompatibleProvider } from '../src/ai/provider.ts'
import { setBuiltin } from '../src/ai/agents.ts'
import { recordAiUsage } from '../src/ai/access.ts'
import { doingWords } from '../src/agent/call-words.ts'
import { standInModel } from '../scripts/ai-scenarios/stand-ins.ts'
import { suggestionsFor, suggestionTools, type SuggestionContext } from '../admin/src/lib/assistant-suggestions.ts'
import { pauseWords } from '../admin/src/lib/assistant-errors.ts'

const h = await securityHarness()
const { app, call, pid } = h
const model = await standInModel()
const provider = () => new OpenAiCompatibleProvider({ baseUrl: `${model.url}/v1`, apiKey: 'sk-test-0123456789abcdefghij', model: 'separe-stand-in-1', maxRetries: 0, timeoutMs: 5000 })
agents(app).setProvider(provider())
after(async () => { await model.close(); await h.cleanup() })
const editor = await h.member('editor@nu.test', 'editor'), viewer = await h.member('viewer@nu.test', 'viewer'), developer = await h.member('dev@nu.test', 'developer'), admin = await h.member('admin@nu.test', 'admin')
const settings = (ai: Record<string, unknown>) => app.admin.updateProject(pid, { settings: { ai } } as never)
const ON = { enabled: true, roles: ['owner', 'admin', 'editor', 'developer'] }
settings(ON)
setBuiltin(app, pid, 'assistant', { enabled: true, name: 'Ada' })
const status = async (who: Record<string, unknown> = {}) => (await call('GET', `/p/${pid}/v1/ai/assistant/status`, who)).json
const ask = (who: Record<string, unknown> = {}) => call('POST', `/p/${pid}/v1/ai/assistant/production?format=json`, { body: { message: 'Hi' }, ...who })

test('a spent budget: paused until the next period, readable, and only an instance admin may change it', async () => {
  const before = await ask(editor)
  assert.equal(before.status, 200, before.text)
  settings({ ...ON, budget: { limitUsd: 0.01, period: 'month' } })
  recordAiUsage(app, { projectId: pid, feature: 'assistant', status: 'ok', usage: { costUsd: 5 } })
  try {
    const mine = await status(editor)
    assert.equal(mine.available, false)
    assert.deepEqual({ ...mine.paused, until: null }, { reason: 'budget', until: null, period: 'month', canChange: false })
    assert.ok(Date.parse(mine.paused.until) > Date.now())
    assert.equal((await status(admin)).paused.canChange, false, 'a project admin does not set the budget')
    assert.equal((await status()).paused.canChange, true)
    // The conversation stays readable; the server refuses the next question.
    const read = await call('GET', `/p/${pid}/v1/ai/assistant/conversations/${before.json.conversationId}`, editor)
    assert.equal(read.status, 200)
    assert.ok(read.json.messages.length >= 2)
    const refused = await ask(editor)
    assert.equal(refused.json.error.code, 'ai_budget_exceeded')
    // Nobody else learns that there is an assistant.
    assert.equal((await status(viewer)).paused, undefined)
    setBuiltin(app, pid, 'assistant', { enabled: false, name: 'Ada' })
    assert.equal((await status(editor)).paused, undefined)
    setBuiltin(app, pid, 'assistant', { enabled: true, name: 'Ada' })
  } finally { settings({ ...ON, budget: null }) }
  const back = await status(editor)
  assert.equal(back.available, true)
  assert.equal(back.paused, undefined)
})

test('no model: paused for the people the project gave AI to, not where AI is off', async () => {
  agents(app).setProvider(null as never)
  try {
    assert.deepEqual((await status(editor)).paused, { reason: 'model', until: null, period: null, canChange: false })
    assert.equal((await status()).paused.canChange, true)
    assert.equal((await status(viewer)).paused, undefined)
    settings({ ...ON, enabled: false })
    assert.equal((await status()).paused, undefined)
    settings(ON)
    // Outside projects: the instance admin sets a model up; a member with nothing to read sees no assistant.
    assert.equal((await call('GET', '/v1/ai/assistant/status')).json.paused?.canChange, true)
    assert.equal((await call('GET', '/v1/ai/assistant/status', editor)).json.paused, undefined)
  } finally { settings(ON); agents(app).setProvider(provider()) }
})

test('no model outside projects: a member with past conversations keeps reading them', async () => {
  const r = await call('POST', '/v1/ai/assistant?format=json', { body: { message: 'Hi' }, ...editor })
  assert.equal(r.status, 200, r.text)
  agents(app).setProvider(null as never)
  try {
    assert.deepEqual((await call('GET', '/v1/ai/assistant/status', editor)).json.paused, { reason: 'model', until: null, period: null, canChange: false })
    const [c] = (await call('GET', '/v1/ai/assistant/conversations', editor)).json.conversations
    assert.equal((await call('GET', `/v1/ai/assistant/conversations/${c.id}`, editor)).status, 200)
  } finally { agents(app).setProvider(provider()) }
})

test('the words of a pause: what happened, until when, who can change it, a link only for who may', () => {
  const o = { name: 'Ada', pid: 'p1', date: () => 'Jan 1, 1:00 AM' }
  const mine = pauseWords({ reason: 'budget', until: '2027-01-01T00:00:00.000Z', period: 'month', canChange: false }, o)
  assert.equal(mine.title, 'Ada is paused until Jan 1, 1:00 AM')
  assert.match(mine.text, /budget of this project for this month is spent\. An administrator of this server can raise it/)
  assert.equal(mine.link, undefined)
  assert.equal(pauseWords({ reason: 'budget', until: null, period: 'day', canChange: true }, o).link?.to, '/instance/ai/projects/p1')
  // TES-864: the cap of the organization's connection is its administrators' to raise.
  const cap = pauseWords({ reason: 'budget', until: null, period: 'month', canChange: false, organizationId: 'org_1' }, o)
  assert.match(cap.text, /spending cap for this month\. An administrator of the organization can raise it/)
  assert.equal(pauseWords({ reason: 'budget', until: null, period: 'month', canChange: true, organizationId: 'org_1' }, o).link?.to, '/organizations/org_1/settings/ai/connections')
  assert.equal(pauseWords({ reason: 'model', until: null, period: null, canChange: false }, o).link, undefined)
  assert.equal(pauseWords({ reason: 'model', until: null, period: null, canChange: true }, o).link?.to, '/instance/ai/providers')
})

// ---------------------------------------------------------------- the questions it suggests

const at = (id: string, params: Record<string, string> = {}) => ({ path: '/', screen: { id, label: id }, params }) as never
const on = (tools: string[], id: string, more: Partial<SuggestionContext> = {}) => suggestionsFor(at(id), { scope: 'project', tools, ...more })

test('the suggested questions follow what the assistant can do for this person', async () => {
  settings({ ...ON, roles: [...ON.roles, 'viewer'] })
  try {
    const [v, e, d, a] = await Promise.all([viewer, editor, developer, admin].map(async (w) => (await status(w)).tools as string[]))
    assert.ok(!v.includes('propose_edit') && e.includes('propose_edit'))
    // A read-only person is not offered writes.
    for (const q of [...on(v, 'editor'), ...on(v, 'content'), ...on(v, 'home'), ...on(v, 'media')]) assert.doesNotMatch(q, /^(Draft|Write|Add|Suggest a better)/)
    assert.ok(on(e, 'editor').includes('Suggest a better title'))
    assert.ok(!on(e, 'editor', { docReadOnly: true }).includes('Suggest a better title'))
    // The activity log is the administrators'; so are the members and the settings.
    for (const t of [v, e, d]) assert.doesNotMatch(on(t, 'activity').join(' '), /Who edited/)
    assert.ok(on(a, 'activity').includes('Who edited the most this week?'))
    assert.doesNotMatch(on(e, 'settings').join(' '), /members/)
    assert.match(on(a, 'settings').join(' '), /members/)
    // The content model.
    assert.doesNotMatch(on(e, 'schema').join(' '), /^Add|Add an SEO/)
    assert.match(on(d, 'schema').join(' '), /Add an SEO/)
    for (const t of [v, e, d, a]) for (const s of ['editor', 'content', 'home', 'activity', 'settings', 'submissions', 'analytics', 'nowhere']) {
      const n = on(t, s).length
      assert.ok(n >= 1 && n <= 3, `${s}: ${n}`)
    }
    // A module that is off takes its tools, and the questions that need them.
    assert.ok(!on(a.filter((x) => x !== 'list_submissions'), 'submissions').join(' ').includes('submissions'))
    // Every tool a question names is a real one (a renamed tool would hide its question for everybody).
    const server = (await call('GET', '/v1/ai/assistant/status')).json.tools as string[]
    const mcp = new Set([...a, ...server])
    const missing = suggestionTools().filter((t) => !mcp.has(t))
    assert.deepEqual(missing.filter((t) => !/analytics|list_submissions/.test(t)), [], 'analytics and forms are off here')
  } finally { settings(ON) }
})

// ---------------------------------------------------------------- what it is doing

test('a running step reads as words, never as a tool id, and a name from data stays in quotes', () => {
  assert.equal(doingWords({ name: 'search_documents' }, { q: 'spring "sale"' }), 'Searching the content for “spring \'sale\'”')
  assert.equal(doingWords({ name: 'get_documents' }, { ids: ['a', 'drafts.b'] }), 'Reading 2 documents')
  assert.equal(doingWords({ name: 'publish', title: 'Publish' }, { ids: ['a', 'b'] }), 'Preparing: Publish 2 documents now')
  assert.equal(doingWords({ name: 'list_redirects', title: 'Redirects' }, {}), 'Using “Redirects”')
  assert.equal(doingWords({ name: 'list_redirects' }, {}), 'Using “List redirects”')
  assert.doesNotMatch(doingWords({ name: 'search_docs' }, { q: 'Bearer abcdef0123456789' }), /0123456789/)
})
