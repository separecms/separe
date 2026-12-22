// DEAD-2 (0.121), TES-894: a route declares its dry run where it is registered (`dryRun`, src/server/route-facts.ts); it is
// not guessed from the handler's source text. Every route whose handler reads dryRun declares it, and a route whose
// handler hands its body to a service (the asset bulk route) does too, so call_api accepts its dry run.
import test from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { routeTable } from '../src/mcp/dispatch.ts'
import { apiCatalog } from '../src/mcp/api.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const routes = routeTable(h.app).map((r) => ({ key: `${r.method} ${r.path.replace(/\/$/, '')}`, dryRun: r.dryRun, src: typeof r.handler === 'function' ? String(r.handler) : '' }))
const IN_REACH = /^(GET|POST|PUT|PATCH|DELETE) (\/v1\/projects\/:pid(\/|$)|\/p\/:pid\/:ver\/|\/v1\/organizations\/:oid(\/|$)|\/v1\/instance(\/|$)|\/v1\/views\/|\/v1\/dashboards\/)/ // TES-712: the instance routes, saved views and dashboards too
/** Handlers that name dryRun without taking one: the automation dry run is itself the dry run. */
const NOT_A_FLAG = new Set(['POST /v1/projects/:pid/automations/dry-run'])

test('every route whose handler reads dryRun declares it', () => {
  const missing = routes.filter((r) => IN_REACH.test(r.key) && r.src.includes('dryRun') && !NOT_A_FLAG.has(r.key) && !r.dryRun).map((r) => r.key)
  assert.deepEqual([...new Set(missing)], [], 'declare { dryRun: true } where these are registered')
})

test('the asset bulk route (its handler delegates to a service) takes a dry run through call_api', async () => {
  const entry = apiCatalog(h.app, h.pid).find((r) => r.method === 'POST' && r.path.endsWith('/assets/:dataset/bulk'))
  assert.equal(entry?.dryRun, true)
  const admin = await h.token(['admin'])
  const r = await h.call('POST', '/mcp', { token: admin, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'call_api', arguments: { method: 'POST', path: `/p/${h.pid}/v1/assets/production/bulk`, body: { ids: ['image-nope'], action: 'delete' }, dryRun: true } } } })
  const text = r.json.result.content[0].text as string
  assert.doesNotMatch(text, /dry_run_unsupported/, text)
})
