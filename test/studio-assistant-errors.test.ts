// TES-770: a failed turn of the assistant in words with the next step (admin/src/lib/assistant-errors.ts): Send again
// for a model or network failure, a link to the settings that fix it only for someone who may open them.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isAbort, STOPPED_CODES, turnErrorNext } from '../admin/src/lib/assistant-errors.ts'

const admin = { pid: 'p1', ds: 'production', projectAdmin: true, instanceAdmin: false }
const editor = { ...admin, projectAdmin: false }

const boss = { ...admin, projectAdmin: false, instanceAdmin: true }

test('a provider failure that passes: Send again with the server\'s next step; the instance admin can test the connection', () => {
  for (const code of ['agent_provider_error', 'agent_provider_rate_limited', 'agent_provider_timeout', 'agent_provider_unreachable']) {
    const e = { code, message: 'The AI service did not answer in time', hint: 'Send the message again in a few minutes' }
    const a = turnErrorNext(e, editor)
    assert.deepEqual([a.retry, a.status, a.link, a.description], [true, 502, undefined, `${e.hint}.`])
    assert.equal(turnErrorNext(e, admin).link, undefined, 'a project admin has no provider to test')
    assert.equal(turnErrorNext(e, boss).link?.to, '/instance/ai/providers')
  }
})

test('a provider failure an administrator has to fix: no Send again, a link only for instance admins', () => {
  for (const code of ['agent_provider_setup', 'agent_provider_auth', 'agent_provider_no_credit', 'agent_provider_model_unknown']) {
    assert.equal(turnErrorNext({ code, message: 'x' }, editor).retry, false)
    assert.equal(turnErrorNext({ code, message: 'x' }, admin).link, undefined)
    assert.equal(turnErrorNext({ code, message: 'x' }, boss).link?.to, '/instance/ai/providers')
  }
})

test('the budget: no Send again; only an instance admin is linked to it, everyone else is told who can raise it', () => {
  const e = { code: 'ai_budget_exceeded', message: 'The AI budget is spent (5.00 of 5.00 USD)' }
  for (const who of [admin, editor]) {
    const n = turnErrorNext(e, who)
    assert.deepEqual([n.retry, n.link], [false, undefined])
    assert.match(n.description, /administrator of this server can raise/)
    assert.doesNotMatch(n.title!, /USD/)
  }
  assert.equal(turnErrorNext(e, boss).link?.to, '/instance/ai/projects/p1')
  const cap = turnErrorNext({ code: 'ai_budget_exceeded', message: 'The organization reached the spending cap of its AI connection for this month; it resets at 2027-01-01 00:00 UTC' }, boss)
  assert.deepEqual([cap.retry, cap.link], [false, undefined])
  assert.match(cap.description, /administrator of the organization/)
})

test('access and setup errors are not retried; the server model is linked for instance admins only', () => {
  for (const code of ['ai_disabled', 'ai_forbidden', 'ai_assistant_disabled']) assert.equal(turnErrorNext({ code, message: 'x' }, admin).retry, false)
  const none = { code: 'llm_not_configured', message: 'No model' }
  assert.equal(turnErrorNext(none, admin).link, undefined)
  assert.equal(turnErrorNext(none, { ...admin, instanceAdmin: true }).link?.to, '/instance/ai/providers')
  assert.equal(turnErrorNext({ code: 'rate_limited', message: 'Slow down' }, editor).retry, true)
})

test('a stopped reply is not an error', () => {
  assert.ok(STOPPED_CODES.has('client_closed'))
  assert.equal(isAbort(new DOMException('aborted', 'AbortError')), true)
  assert.equal(isAbort(new Error('x')), false)
})
