// TES-774: testing and debugging a flow. Conditions explain themselves (if, filter, the trigger filter of a dry run and
// of run()), a switch says which cases it compared, a dry run takes $trigger.input and runs its AI steps on the model
// only when asked (writes stay simulated, ai.agent stays mocked), and the explanation text keeps the condition's meaning.
process.env.SEPARE_SECRET_KEY ??= 'automation-test-secret-key-0123456789'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { automations } from '../src/automations/service.ts'
import { explainCondition, exprText } from '../src/automations/expr.ts'
import { prepareQuery } from '../src/query/index.ts'
import { runActions } from '../src/releases/actions.ts'
import { agents } from '../src/agent/index.ts'
import { defaultAiSettings } from '../src/ai/settings.ts'
import type { Access } from '../src/auth/permissions.ts'
import type { AutomationDefinition } from '../src/automations/definition/types.ts'
import type { Dataset, Project } from '../src/store/types.ts'
import type { LlmProvider } from '../src/ai/provider.ts'
import './all-modules.ts'

const dir = mkdtempSync(join(tmpdir(), 'separe-flow-test-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
const svc = automations(app)
after(() => { try { svc.engine.stop() } catch { /* closed */ } rmSync(dir, { recursive: true, force: true }) })

let project: Project
let ds: Dataset
let ownerA: Access
const actx = () => ({ access: ownerA, project })
const doc = (id: string) => app.store.load(ds).get(id)
let seq = 0
const def = (d: Partial<AutomationDefinition> & Pick<AutomationDefinition, 'trigger' | 'steps'>) => ({ id: `flow-${++seq}`, title: 'Flow', ...d }) as AutomationDefinition
const scope = (trigger: unknown) => ({ trigger, steps: {}, vars: {}, automation: { id: 'a', version: 1 }, run: { id: 'r', attempt: 1, dryRun: true, depth: 0 } })
const view = { all: () => [], byType: () => [], byId: () => undefined }

test('setup', () => {
  const owner = app.admin.createUser({ email: 'owner@flow.test', name: 'Owner', status: 'active' })
  project = app.admin.createProject({ name: 'Flow tests', ownerId: owner.id })
  ds = app.dataset(project)
  ownerA = app.identity.userAccess(project.id, owner)!
  app.schemas.save(project.id, { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'score', type: 'number' }] }] } as never, { via: 'code', author: owner.id })
  runActions(app, { project, ds, access: ownerA }, [{ actionType: 'sanity.action.document.create', publishedId: 'p1', attributes: { _type: 'post', title: 'Hello', score: 3 } }, { actionType: 'sanity.action.document.publish', publishedId: 'p1' }])
})

test('explainCondition: each check with its result and the values it read', () => {
  const e = explainCondition('$trigger.score > 5 && defined($trigger.email) || $trigger.vip', scope({ score: 3, email: 'a@b.c', vip: null }), { view, identity: null })
  assert.equal(e.result, false)
  assert.deepEqual(e.checks.map((c) => c.expr), ['$trigger.score > 5', 'defined($trigger.email)', '$trigger.vip'])
  assert.deepEqual(e.checks.map((c) => c.result), [false, true, null])
  assert.deepEqual(e.checks[0].values, [{ expr: '$trigger.score', value: 3 }])
  assert.deepEqual(e.checks[1].values, [{ expr: '$trigger.email', value: 'a@b.c' }])
  assert.deepEqual(e.checks[2].values, [], 'a check that is one value shows it as its result')
  // ! over && / || is split too; literals are not repeated as values; long values are shortened.
  const n = explainCondition('!($trigger.type in ["a", "b"] || count($trigger.tags) > 2)', scope({ type: 'c', tags: ['x'], long: 'y'.repeat(500) }), { view, identity: null })
  assert.equal(n.result, true)
  assert.deepEqual(n.checks.map((c) => [c.expr, c.result]), [['$trigger.type in ["a", "b"]', false], ['count($trigger.tags) > 2', false]])
  assert.deepEqual(n.checks[1].values, [{ expr: '$trigger.tags', value: ['x'] }, { expr: 'count($trigger.tags)', value: 1 }])
  const long = explainCondition('$trigger.long == "z"', scope({ long: 'y'.repeat(500) }), { view, identity: null })
  assert.equal((long.checks[0].values[0].value as string).length, 201)
})

test('exprText keeps the meaning (precedence and grouping)', () => {
  for (const src of ['(a || b) && c', 'a || b && c', '!(a == 1)', '$steps.x.items[0].title', '-(1 + 2) * 3', 'a - (b - c)', 'lower($trigger.email) match "a*"']) {
    const text = exprText(prepareQuery(src).ast)
    assert.deepEqual(prepareQuery(text).ast, prepareQuery(src).ast, `${src} → ${text}`)
  }
})

test('dry run: if and filter outputs explain their condition; a switch lists the cases it compared', async () => {
  const d = def({ trigger: { type: 'manual' }, steps: [
    { id: 'big', type: 'if', with: { condition: { expr: '$trigger.input.budget >= 10000' } }, then: ['vip'], else: ['small'] },
    { id: 'vip', type: 'set', with: { tier: 'vip' } },
    { id: 'small', type: 'set', with: { tier: 'small' } },
    { id: 'route', type: 'switch', with: { value: { expr: '$trigger.input.channel' } }, cases: { eshop: ['vip2'], web: ['vip3'] } } as never,
    { id: 'vip2', type: 'set', with: { x: 1 } },
    { id: 'vip3', type: 'set', with: { x: 2 } },
    { id: 'only', type: 'filter', with: { condition: '$trigger.input.budget > 100' } },
    { id: 'after', type: 'set', with: { y: 1 } },
  ] })
  const r = await svc.dryRun(actx(), d, { input: { budget: 50, channel: 'phone' } })
  assert.equal(r.status, 'succeeded', JSON.stringify(r.error))
  const out = (id: string) => r.steps.find((s) => s.stepId === id)?.output as any
  assert.equal(out('big').branch, 'else')
  assert.deepEqual(out('big').explain.checks, [{ expr: '$trigger.input.budget >= 10000', result: false, values: [{ expr: '$trigger.input.budget', value: 50 }] }])
  assert.deepEqual(out('route'), { value: 'phone', case: null, cases: ['eshop', 'web'] })
  assert.equal(out('only').passed, false)
  assert.deepEqual(out('only').explain.checks[0].values, [{ expr: '$trigger.input.budget', value: 50 }])
  assert.ok(!r.steps.some((s) => s.stepId === 'after'), 'the filter ended the run')
  assert.equal((r.scope as any).input.budget, 50, 'input is $trigger.input')
  // A matched switch has no cases list.
  const hit = await svc.dryRun(actx(), d, { input: { budget: 20000, channel: 'web' } })
  assert.deepEqual(hit.steps.find((s) => s.stepId === 'route')?.output, { value: 'web', case: 'web' })
})

test('dry run: a trigger filter that does not match says why; input sits next to a document', async () => {
  const d = def({ trigger: { type: 'manual', filter: '$trigger.document.score > 5 && $trigger.input.go == true' }, steps: [{ id: 's', type: 'set', with: { a: 1 } }] })
  const r = await svc.dryRun(actx(), d, { documentId: 'p1', input: { go: true } })
  assert.equal(r.status, 'cancelled')
  assert.equal(r.error?.code, 'trigger_filter_false')
  const e = r.error!.explain as any
  assert.deepEqual(e.checks.map((c: any) => [c.expr, c.result]), [['$trigger.document.score > 5', false], ['$trigger.input.go == true', true]])
  assert.deepEqual(e.checks[0].values, [{ expr: '$trigger.document.score', value: 3 }])
  assert.deepEqual(svc.getRun(actx(), r.id).error, r.error, 'stored with the run')
  // run(): the 422 carries the same explanation.
  svc.save(actx(), d)
  svc.enable(actx(), d.id)
  await assert.rejects(svc.run(actx(), d.id, { documentId: 'p1', input: { go: false } }),
    (err: any) => err.code === 'trigger_filter_false' && err.details.explain.checks.length === 2 && /details\.explain/.test(err.hint))
})

test('dry run: AI steps are mocked unless ai is asked; then they run on the model and their writes stay simulated', async () => {
  const calls: string[] = []
  const fake: LlmProvider = {
    name: 'fake', model: 'fake-1',
    async complete(req) {
      calls.push(req.input)
      const props = (req.jsonSchema as any).properties ?? {}
      if (props.label) return { output: { label: 'eshop', confidence: 0.9 }, usage: { inputTokens: 1, outputTokens: 1 } }
      const out: Record<string, unknown> = {}
      for (const k of Object.keys(props)) out[k] = 'Generated by the model'
      return { output: out, usage: { inputTokens: 1, outputTokens: 1 } }
    },
  }
  agents(app).setProvider(fake)
  app.admin.updateProject(project.id, { settings: { ai: { ...defaultAiSettings(), enabled: true, roles: [] } } })
  try {
    const d = def({ trigger: { type: 'manual' }, steps: [
      { id: 'cls', type: 'ai.classify', with: { input: 'We sell shoes online', labels: ['website', 'eshop'] } },
      { id: 'act', type: 'ai.action', with: { action: 'transform', documentId: 'p1', paths: ['title'], instruction: 'Shorten' } },
      { id: 'route', type: 'if', with: { condition: { expr: '$steps.cls.label == "eshop"' } }, then: ['yes'] },
      { id: 'yes', type: 'set', with: { ok: true } },
    ] })
    const mocked = await svc.dryRun(actx(), d, {})
    assert.equal(calls.length, 0, 'no model call without ai')
    assert.equal(mocked.ai, undefined, 'a mocked test says nothing of the model')
    assert.equal(mocked.steps[0].dryRun, 'skipped')
    assert.equal((mocked.steps[0].input as any).input, 'We sell shoes online', 'the input shows what the model would receive')
    const real = await svc.dryRun(actx(), d, { ai: true })
    assert.equal(real.status, 'succeeded', JSON.stringify(real.error))
    // TES-774: the run says its AI steps ran on the model (Test again repeats that), also when read again.
    assert.equal(real.ai, true)
    assert.equal(svc.getRun(actx(), real.id).ai, true)
    assert.equal(calls.length, 2, 'classify and the action asked the model')
    assert.equal(real.steps[0].dryRun, 'ran')
    assert.equal((real.steps[0].output as any).label, 'eshop')
    assert.equal((real.steps.find((s) => s.stepId === 'route')!.output as any).branch, 'then', 'the branch follows the real answer')
    assert.equal(doc('drafts.p1'), undefined, 'the action wrote nothing')
    assert.equal(doc('p1')?.title, 'Hello')
  } finally {
    agents(app).setProvider(null)
    app.admin.updateProject(project.id, { settings: { ai: defaultAiSettings() } })
  }
})
