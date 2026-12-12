// TES-770: a failed turn of the assistant in words with the next step (admin/src/lib/assistant-errors.ts): Send again
// for a model or network failure, a link to the settings that fix it only for someone who may open them.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isAbort, STOPPED_CODES, turnErrorNext } from '../admin/src/lib/assistant-errors.ts'

const admin = { pid: 'p1', ds: 'production', projectAdmin: true, instanceAdmin: false }
const editor = { ...admin, projectAdmin: false }

test('a provider failure: Send again; the project admin also gets the AI settings', () => {
  const e = { code: 'agent_provider_error', message: 'LLM provider returned HTTP 500' }
  const a = turnErrorNext(e, admin)
  assert.equal(a.retry, true)
  assert.equal(a.status, 502)
  assert.deepEqual(a.link, { label: 'Test the models', to: '/p/p1/production/settings/ai' })
  const b = turnErrorNext(e, editor)
  assert.equal(b.retry, true)
  assert.equal(b.link, undefined)
  assert.match(b.description, /tell a project admin/)
})

test('the budget: no Send again; the admin is linked to Settings › AI, everyone else is told who can raise it', () => {
  const e = { code: 'ai_budget_exceeded', message: 'The AI budget is spent' }
  assert.equal(turnErrorNext(e, admin).retry, false)
  assert.equal(turnErrorNext(e, admin).link?.to, '/p/p1/production/settings/ai')
  assert.equal(turnErrorNext(e, editor).link, undefined)
  assert.match(turnErrorNext(e, editor).description, /project admin can raise it/)
})

test('access and setup errors are not retried; the server model is linked for instance admins only', () => {
  for (const code of ['ai_disabled', 'ai_forbidden', 'ai_assistant_disabled']) assert.equal(turnErrorNext({ code, message: 'x' }, admin).retry, false)
  const none = { code: 'llm_not_configured', message: 'No model' }
  assert.equal(turnErrorNext(none, admin).link, undefined)
  assert.equal(turnErrorNext(none, { ...admin, instanceAdmin: true }).link?.to, '/instance/ai/providers')
  assert.equal(turnErrorNext({ code: 'rate_limited', message: 'Slow down' }, editor).retry, true)
  // Outside projects there is no project settings link.
  assert.equal(turnErrorNext({ code: 'agent_provider_error', message: 'x' }, { pid: null, ds: null, projectAdmin: false, instanceAdmin: true }).link, undefined)
})

test('a stopped reply is not an error', () => {
  assert.ok(STOPPED_CODES.has('client_closed'))
  assert.equal(isAbort(new DOMException('aborted', 'AbortError')), true)
  assert.equal(isAbort(new Error('x')), false)
})
