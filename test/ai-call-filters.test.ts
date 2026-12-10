// The AI log's filters (Server admin › AI › Calls, Settings › AI › Calls): the one filter grammar (src/lib/filters.ts) on
// ai_calls — lists, not.<dim>, (none), cost and latency ranges, text in the metadata —, sorting, the facets route, the
// previous period's totals and hourly totals of the usage, the MCP tools' new parameters, 400s with hints, and the
// denials (project routes without admin or activity:read, instance routes without an instance admin). Rows are written
// with recordAiUsage: no provider is called.
import './all-modules.ts' // optional modules are off by default; this file runs with every module on
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { recordAiUsage } from '../src/ai/log.ts'

const h = await securityHarness()
const { app, call, pid, member, token } = h
after(() => h.cleanup())
const AI = `/v1/projects/${pid}/ai`
const as = (who: { cookie: string; csrf: string }) => ({ cookie: who.cookie, csrf: who.csrf })

const now = Date.now()
const ago = (ms: number) => new Date(now - ms).toISOString()
const H = 3_600_000
const base = { projectId: pid, principal: 'automation:fixture', principalLabel: 'Fixture' } as const
const ids = {
  cheap: recordAiUsage(app, { ...base, feature: 'action', provider: 'openrouter', modelRequested: 'm/cheap', modelAnswered: 'm/cheap', usage: { inputTokens: 100, outputTokens: 10, costUsd: 0.0001 }, latencyMs: 300, status: 'ok', ts: ago(2 * H) }),
  pricey: recordAiUsage(app, { ...base, feature: 'assistant', provider: 'anthropic', modelRequested: 'm/big', modelAnswered: 'm/big', usage: { inputTokens: 9000, outputTokens: 900, costUsd: 0.2 }, latencyMs: 14_000, status: 'ok', conversationId: 'conv_fixture', ts: ago(3 * H) }),
  failed: recordAiUsage(app, { ...base, feature: 'translate', provider: 'openai', modelRequested: 'm/mid', usage: null, latencyMs: 800, status: 'error', errorCode: 'llm_timeout', errorMessage: 'The provider timed out', ts: ago(4 * H) }),
  refused: recordAiUsage(app, { ...base, feature: 'plugin:ai-assets', status: 'refused', errorCode: 'ai_forbidden', ts: ago(5 * H) }),
  old: recordAiUsage(app, { ...base, feature: 'action', provider: 'openrouter', modelRequested: 'm/cheap', modelAnswered: 'm/cheap', usage: { inputTokens: 50, outputTokens: 5, costUsd: 0.05 }, latencyMs: 100, status: 'ok', ts: ago(30 * H) }),
}
const list = async (qs: string, opts = {}) => {
  const r = await call('GET', `${AI}/calls?days=7&pageSize=50&${qs}`, opts)
  assert.equal(r.status, 200, r.text)
  return r.json as { calls: { id: string }[]; total: number; sort: string; order: string }
}
const idsOf = (r: { calls: { id: string }[] }) => r.calls.map((c) => c.id)

test('dimensions: lists are OR, dimensions AND, not.<dim> excludes, plugin matches every plugin', async () => {
  assert.deepEqual(idsOf(await list('feature=action,assistant')).sort(), [ids.cheap, ids.pricey, ids.old].sort())
  assert.deepEqual(idsOf(await list('feature=action&provider=openrouter&model=m/cheap')).sort(), [ids.cheap, ids.old].sort())
  assert.deepEqual(idsOf(await list('not.status=ok')).sort(), [ids.failed, ids.refused].sort())
  assert.deepEqual(idsOf(await list('feature=plugin')), [ids.refused])
  // (none): calls without a provider (refused before a model was asked); an exclusion keeps rows without a value.
  assert.deepEqual(idsOf(await list('provider=(none)')), [ids.refused])
  assert.equal((await list('not.provider=openrouter')).calls.some((c) => c.id === ids.refused), true)
  assert.deepEqual(idsOf(await list('user=Fixt&status=error')), [ids.failed], 'user matches part of the caller\'s label')
})

test('ranges: cost in US dollars and latency in milliseconds; unknown costs are outside every range', async () => {
  assert.deepEqual(idsOf(await list('cost=0.01..')).sort(), [ids.pricey, ids.old].sort())
  assert.deepEqual(idsOf(await list('cost=..0.001')), [ids.cheap])
  assert.deepEqual(idsOf(await list('latency=10000..')), [ids.pricey])
  assert.deepEqual(idsOf(await list('latency=200..1000')).sort(), [ids.cheap, ids.failed].sort())
  // Excluding the expensive ones keeps the calls without a cost.
  assert.equal((await list('not.cost=0.01..')).calls.some((c) => c.id === ids.refused), true)
})

test('text: q searches the metadata (error, model, conversation), never the bodies', async () => {
  assert.deepEqual(idsOf(await list('q=timed out')), [ids.failed])
  assert.deepEqual(idsOf(await list('q=LLM_TIMEOUT')), [ids.failed], 'case-insensitive on both engines')
  assert.deepEqual(idsOf(await list('q=conv_fixture')), [ids.pricey])
  assert.deepEqual(idsOf(await list('q=100%25')), [], 'wildcards are escaped')
})

test('sort and order: cost, latency, tokens; unknown values last; the answer echoes them', async () => {
  const byCost = await list('sort=cost')
  assert.deepEqual([byCost.sort, byCost.order], ['cost', 'desc'])
  assert.deepEqual(idsOf(byCost).slice(0, 3), [ids.pricey, ids.old, ids.cheap])
  assert.deepEqual(idsOf(byCost).slice(-2).sort(), [ids.failed, ids.refused].sort(), 'calls without a cost come last')
  const cheapest = await list('sort=cost&order=asc')
  assert.equal(idsOf(cheapest)[0], ids.cheap)
  assert.deepEqual(idsOf(cheapest).slice(-2).sort(), [ids.failed, ids.refused].sort(), 'still last in ascending order')
  assert.equal(idsOf(await list('sort=latency'))[0], ids.pricey)
  assert.equal(idsOf(await list('sort=tokens'))[0], ids.pricey)
  assert.deepEqual(idsOf(await list('')).slice(0, 2), [ids.cheap, ids.pricey], 'newest first by default')
})

test('400 with a hint: unknown status, a bad range, sort, order, not. of an unknown dimension, project on a project route', async () => {
  for (const qs of ['status=done', 'cost=cheap', 'latency=5..1', 'sort=price', 'order=up', 'not.colour=red', 'not.project=x', 'from=2026-12-01&to=2026-11-01']) {
    const r = await call('GET', `${AI}/calls?${qs}`)
    assert.equal(r.status, 400, `${qs}: ${r.text}`)
    assert.equal(r.json.error.code, 'bad_request')
    assert.ok(r.json.error.hint, `${qs} has a hint`)
  }
  assert.equal((await call('GET', `${AI}/calls/facets?dim=colour`)).status, 400)
  assert.equal((await call('GET', `${AI}/calls/facets?dim=project`)).status, 400, 'a project has no project facet')
})

test('facets: values with their calls under the other filters, labels for projects; denied without the permission', async () => {
  const r = await call('GET', `${AI}/calls/facets?days=7&status=ok`)
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.total, 3)
  const feature = Object.fromEntries(r.json.facets.feature.map((x: { value: string; count: number }) => [x.value, x.count]))
  assert.deepEqual(feature, { action: 2, assistant: 1 })
  // A dimension's own filter is left out of its facet, so more values can be picked.
  const status = Object.fromEntries((await call('GET', `${AI}/calls/facets?days=7&status=ok&dim=status`)).json.facets.status.map((x: { value: string; count: number }) => [x.value, x.count]))
  assert.deepEqual(status, { ok: 3, error: 1, refused: 1 })
  assert.equal('project' in r.json.facets, false)
  const inst = await call('GET', `/v1/instance/ai/calls/facets?days=7&dim=project,provider`)
  assert.equal(inst.status, 200, inst.text)
  const mine = inst.json.facets.project.find((x: { value: string }) => x.value === pid)
  assert.ok(mine && mine.label && mine.count >= 4)
  assert.ok(inst.json.facets.provider.some((x: { value: string }) => x.value === '(none)'))
  // Denials.
  const editor = await member('editor@filters.test', 'editor')
  assert.equal((await call('GET', `${AI}/calls/facets`, as(editor))).status, 403)
  assert.equal((await call('GET', `${AI}/calls?cost=0.01..`, as(editor))).status, 403)
  assert.equal((await call('GET', '/v1/instance/ai/calls/facets', as(editor))).status, 403)
  assert.equal((await call('GET', '/v1/instance/ai/calls/facets', { anonymous: true })).status, 401)
  const tok = await token(['activity:read'])
  assert.equal((await call('GET', `${AI}/calls/facets?dim=feature`, { token: tok })).status, 200, 'activity:read reads the facets')
})

test('instance: project=(none) is the server\'s own calls; not.project leaves a project out', async () => {
  const none = await call('GET', '/v1/instance/ai/calls?days=7&project=(none)')
  assert.equal(none.status, 200, none.text)
  assert.equal(none.json.total, 0, 'every call has a project today')
  const without = await call('GET', `/v1/instance/ai/calls?days=7&not.project=${pid}`)
  assert.equal(without.json.calls.some((c: { projectId: string }) => c.projectId === pid), false)
})

test('usage: compare=previous adds the previous period\'s totals; 72 hours or less adds byHour', async () => {
  const u = await call('GET', `${AI}/usage?days=1&compare=previous`)
  assert.equal(u.status, 200, u.text)
  assert.equal(u.json.total.calls, 4)
  assert.equal(u.json.previous.label, 'previous')
  assert.equal(u.json.previous.total.calls, 1, 'the call of 30 hours ago')
  assert.ok(Array.isArray(u.json.byHour) && u.json.byHour.length >= 3)
  assert.match(u.json.byHour[0].hour, /^\d{4}-\d{2}-\d{2}T\d{2}:00:00Z$/)
  const month = await call('GET', `${AI}/usage?days=30&feature=action`)
  assert.equal('previous' in month.json, false)
  assert.equal('byHour' in month.json, false)
  assert.equal(month.json.total.calls, 2, 'the usage takes the same filters')
  assert.equal((await call('GET', `${AI}/usage?compare=lastweek`)).status, 400)
})

test('range: the period presets of the Studio (24h, 7d, …, yesterday) on the calls and the usage; unknown presets are a 400', async () => {
  assert.equal((await call('GET', `${AI}/calls?range=24h`)).json.total, 4, 'the last 24 hours leave out the call of 30 hours ago')
  assert.equal((await call('GET', `${AI}/calls?range=7d`)).json.total, 5)
  const u = await call('GET', `${AI}/usage?range=24h&compare=previous`)
  assert.equal(u.json.total.calls, 4)
  assert.equal(u.json.previous.total.calls, 1)
  assert.ok(Array.isArray(u.json.byHour))
  const y = await call('GET', `${AI}/calls?range=yesterday&tz=UTC`)
  assert.equal(y.status, 200, y.text)
  assert.ok(y.json.total <= 5)
  const bad = await call('GET', `${AI}/calls?range=fortnight`)
  assert.equal(bad.status, 400, bad.text)
  assert.ok(bad.json.error.hint, 'the error names the presets')
})

test('MCP: list_ai_calls and get_ai_usage take the new filters, exclude, sort and compare', async () => {
  const tok = await token(['admin'])
  const mcp = async (name: string, args: Record<string, unknown>) => {
    const r = await call('POST', '/mcp?toolsets=all', { token: tok, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
    assert.equal(r.json.result?.isError ?? false, false, JSON.stringify(r.json))
    return JSON.parse(r.json.result.content[0].text)
  }
  const calls = await mcp('list_ai_calls', { days: 7, cost: '0.01..', sort: 'cost', exclude: { feature: ['action'] } })
  assert.deepEqual(calls.calls.map((c: { id: string }) => c.id), [ids.pricey])
  const usage = await mcp('get_ai_usage', { days: 1, compare: 'previous', provider: 'openrouter' })
  assert.deepEqual([usage.total.calls, usage.previous.total.calls], [1, 1])
  assert.equal((await mcp('list_ai_calls', { range: '24h' })).total, 4, 'the period presets too')
})
