// DEAD-2 (0.121): the routes that take a dry run are declared in src/mcp/dry-runs.ts, not guessed from a handler's
// source text. Every route whose handler reads dryRun is in the set, every entry is a route, and a route whose handler
// hands its body to a service (the asset bulk route) is declared too, so call_api accepts its dry run.
import test from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { DRY_RUN_ROUTES } from '../src/mcp/dry-runs.ts'
import { routeTable } from '../src/mcp/dispatch.ts'
import { apiCatalog } from '../src/mcp/api.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const routes = routeTable(h.app).map((r) => ({ key: `${r.method} ${r.path.replace(/\/$/, '')}`, src: typeof r.handler === 'function' ? String(r.handler) : '' }))
const IN_REACH = /^(GET|POST|PUT|PATCH|DELETE) (\/v1\/projects\/:pid(\/|$)|\/p\/:pid\/:ver\/|\/v1\/organizations\/:oid(\/|$)|\/v1\/instance(\/|$)|\/v1\/views\/|\/v1\/dashboards\/)/ // TES-712: the instance routes, saved views and dashboards too
/** Handlers that name dryRun without taking one: the automation dry run is itself the dry run. */
const NOT_A_FLAG = new Set(['POST /v1/projects/:pid/automations/dry-run'])

test('every route whose handler reads dryRun is declared, and every declared route exists', () => {
  const missing = routes.filter((r) => IN_REACH.test(r.key) && r.src.includes('dryRun') && !NOT_A_FLAG.has(r.key) && !DRY_RUN_ROUTES.has(r.key)).map((r) => r.key)
  assert.deepEqual([...new Set(missing)], [], 'add these to src/mcp/dry-runs.ts')
  const keys = new Set(routes.map((r) => r.key))
  assert.deepEqual([...DRY_RUN_ROUTES].filter((k) => !keys.has(k)), [], 'declared routes that do not exist')
})

test('the asset bulk route (its handler delegates to a service) takes a dry run through call_api', async () => {
  const entry = apiCatalog(h.app, h.pid).find((r) => r.method === 'POST' && r.path.endsWith('/assets/:dataset/bulk'))
  assert.equal(entry?.dryRun, true)
  const admin = await h.token(['admin'])
  const r = await h.call('POST', '/mcp', { token: admin, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'call_api', arguments: { method: 'POST', path: `/p/${h.pid}/v1/assets/production/bulk`, body: { ids: ['image-nope'], action: 'delete' }, dryRun: true } } } })
  const text = r.json.result.content[0].text as string
  assert.doesNotMatch(text, /dry_run_unsupported/, text)
})
