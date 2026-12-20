// 0.121 (workstream F): every refusal of the AI, collaboration, analytics and firewall routes names the next step: a
// hint on each error an agent could act on (found by a pass over every route of the area against a seeded server).
import './all-modules.ts' // optional modules are off by default; this file runs with every module on
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'

const h = await securityHarness()
after(() => h.cleanup())
const { call, pid } = h

const CASES: [string, string, unknown, number, string][] = [
  ['POST', `/p/${pid}/v1/agent/action/production`, { dryRun: true }, 400, 'bad_request'],
  ['GET', `/p/${pid}/v1/ai/assistant/conversations/conv_nope`, undefined, 404, 'not_found'],
  ['PATCH', `/p/${pid}/v1/ai/assistant/conversations/conv_nope`, { title: 'x' }, 404, 'not_found'],
  ['DELETE', `/p/${pid}/v1/ai/assistant/conversations/conv_nope`, undefined, 404, 'not_found'],
  ['GET', '/v1/instance/ai/conversations/conv_nope', undefined, 404, 'not_found'],
  ['GET', `/v1/projects/${pid}/ai/calls/aic_nope`, undefined, 404, 'not_found'],
  ['GET', '/v1/instance/ai/calls/aic_nope', undefined, 404, 'not_found'],
  ['POST', `/v1/projects/${pid}/ai/actions`, {}, 400, 'bad_request'],
  ['POST', `/v1/projects/${pid}/ai/evals/cases/from-run`, {}, 400, 'bad_request'],
  ['POST', `/v1/projects/${pid}/inbox/state`, {}, 400, 'bad_request'], // TES-879: the Inbox's one write
  ['DELETE', `/v1/projects/${pid}/firewall/bans`, undefined, 400, 'bad_request'],
  ['DELETE', '/v1/instance/firewall/bans', undefined, 400, 'bad_request'],
  ['GET', `/p/${pid}/v1/calendar-feed/nope`, undefined, 404, 'not_found'],
  ['GET', `/p/${pid}/v1/feeds/production/feed`, undefined, 400, 'bad_request'],
  ['GET', `/v1/projects/${pid}/analytics/requests/not-a-number`, undefined, 404, 'not_found'],
]

test('a tool of analytics or automations while its module is off answers module_disabled with how to turn it on', async () => {
  const tok = (await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'mcp', role: 'admin' } })).json.secret as string
  const rpc = async (name: string, args: Record<string, unknown> = {}) => (await call('POST', '/mcp?toolsets=all', { token: tok, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })).json
  // TES-856: the firewall has no tools (Studio only, reads too), so automations stand in as the second module.
  assert.match(JSON.stringify(await rpc('get_firewall')), /unknown_tool/)
  for (const [module, tool] of [['analytics', 'get_analytics_overview'], ['automations', 'list_automations']] as const) {
    assert.equal((await call('PATCH', `/v1/projects/${pid}/modules`, { body: { modules: { [module]: false } } })).status, 200)
    const r = await rpc(tool)
    const text = JSON.stringify(r)
    assert.match(text, /module_disabled/, `${tool}: ${text.slice(0, 300)}`)
    assert.match(text, /hint/)
    assert.equal((await call('PATCH', `/v1/projects/${pid}/modules`, { body: { modules: { [module]: true } } })).status, 200)
    assert.doesNotMatch(JSON.stringify(await rpc(tool)), /module_disabled/)
  }
})

test('refusals of the area\'s routes carry a code and a hint', async () => {
  for (const [method, path, body, status, code] of CASES) {
    const r = await call(method as never, path, body === undefined ? {} : { body })
    assert.equal(r.status, status, `${method} ${path}: ${r.text}`)
    assert.equal(r.json?.error?.code, code, `${method} ${path}`)
    assert.ok(r.json.error.hint, `${method} ${path} has a hint: ${r.text}`)
  }
})
