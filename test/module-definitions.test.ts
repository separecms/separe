// TES-894: the optional modules as one list (src/modules/index.ts). The deletion test: taking an entry off the list
// takes the module's routes and tools with it and leaves every other route, and the server still starts and answers.
import './all-modules.ts'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { MODULES, MODULE_INFO } from '../src/modules.ts'
import { MODULE_DEFINITIONS } from '../src/modules/index.ts'
import type { ModuleDefinition } from '../src/modules/define.ts'
import { providers, globalProviders } from '../src/mcp/registry.ts'
import { factsOf } from '../src/server/route-facts.ts'
import { securityHarness } from './security-helpers.ts'

const all = [...MODULE_DEFINITIONS]
const use = (list: ModuleDefinition[]) => { MODULE_DEFINITIONS.splice(0, MODULE_DEFINITIONS.length, ...list) }
after(() => use(all))

/** Routes of core areas that go with a module by their fact: AI actions on a document (routes/agents.ts), the traffic and blocks of the security log (routes/security.ts). */
const CORE_AREAS = /\/agent\/action\/|\/v1\/instance\/firewall\/(traffic|block|unblock|allow|bans\/all)/

/** A server with these definitions: its routes with their module, and whether the core answers. */
async function server(list: ModuleDefinition[]) {
  use(list)
  const h = await securityHarness()
  try {
    const { pid, call } = h
    const deploy = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } } })
    assert.equal(deploy.status, 200, deploy.text)
    const write = await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ create: { _id: 'a', _type: 'post', title: 'A' } }] } })
    assert.equal(write.status, 200, write.text)
    for (const path of ['/v1/auth/me', '/v1/instance/modules', `/v1/projects/${pid}`, `/v1/projects/${pid}/tasks`, `/p/${pid}/v1/trash/production`]) {
      const r = await call('GET', path)
      assert.equal(r.status, 200, `${path}: ${r.text}`)
    }
    return new Map(h.http.routes.filter((r) => r.method !== 'ALL').map((r) => [`${r.method} ${r.path}`, factsOf(r)?.module]))
  } finally { h.cleanup() }
}

test('every optional module has one definition', () => {
  assert.deepEqual(all.flatMap((m) => [m, ...(m.parts ?? [])]).map((m) => m.name).sort(), [...MODULES].sort())
  for (const m of all) for (const x of m.parts ?? []) assert.ok(x.name.startsWith(`${m.name}.`) && MODULE_INFO[x.name].partOf === m.name, x.name)
  for (const n of MODULES) assert.equal(MODULE_INFO[n].partOf, n.includes('.') ? n.split('.')[0] : undefined, `${n}: the name says what it is a part of`)
})

test('without the list the core stands alone; with it every module adds its tools once', async () => {
  const before = [providers.length, globalProviders.length]
  await server([])
  assert.deepEqual([providers.length, globalProviders.length], before, 'an empty list registers no module tools')
  await server(all)
  const full = [providers.length, globalProviders.length]
  const declared = all.flatMap((m) => [m, ...(m.parts ?? [])]).reduce((n, m) => n + (m.adds?.().tools?.length ?? 0), 0)
  assert.ok(declared > 0 && full[0] + full[1] >= before[0] + before[1] + declared, 'every declared registration ran')
  await server(all)
  assert.deepEqual([providers.length, globalProviders.length], full, 'a second App adds nothing')
})

test('removing a module is removing its entry: its routes go, every other route stays', async () => {
  const full = await server(all)
  for (const m of all) {
    const rest = await server(all.filter((x) => x !== m))
    const gone = [...full].filter(([k]) => !rest.has(k))
    const names = [m, ...(m.parts ?? [])].map((x) => x.name as string)
    if ([m, ...(m.parts ?? [])].some((x) => x.routes?.length)) assert.ok(gone.length, `${m.name}: some routes go`)
    const own = new Set([...full].filter(([, mod]) => names.includes(mod!)).map(([k]) => k))
    // A module's area may hold a route with a fact of its own ('core': a public link; 'agents' in the AI area).
    const other = gone.filter(([k, mod]) => !own.has(k) && mod !== 'core' && !(m.name === 'ai' && mod === 'agents'))
    assert.deepEqual(other, [], `${m.name}: takes another module's routes with it`)
    // The agents module's routes are in the AI area's route file.
    if (m.name !== 'agents') assert.deepEqual([...rest].filter(([k, mod]) => names.includes(mod!) && !CORE_AREAS.test(k)).map(([k]) => k), [], `${m.name}: routes left behind`)
  }
})
