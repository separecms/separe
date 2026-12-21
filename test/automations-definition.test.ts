// TES-281 (WS-M): the automation definition layer: registry, JSON Schema, static validation, templates.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stepTypes, triggerTypes, stepType, registerStepType, unregisterStepType, BUILTIN_STEP_TYPES, TRIGGER_TYPES } from '../src/automations/definition/registry.ts'
import { definitionSchema, LIMITS } from '../src/automations/definition/schema.ts'
import { validateDefinition, referencedSecrets, cronError, groqRefs } from '../src/automations/definition/validate.ts'
import { validateSchema } from '../src/automations/definition/jsonschema.ts'
import { automationExamples, automationExample } from './automation-example-helpers.ts'
import type { AutomationDefinition, ValidationResult } from '../src/automations/definition/types.ts'
import './all-modules.ts' // optional modules are off by default; this file runs with every module on

const codes = (r: ValidationResult, level?: 'error' | 'warning') => r.issues.filter((i) => !level || i.level === level).map((i) => i.code)
const def = (steps: unknown[], trigger: unknown = { type: 'manual' }, extra: Record<string, unknown> = {}) => ({ id: 'test-auto', title: 'Test', trigger, steps, ...extra }) as unknown as AutomationDefinition

// ------------------------------------------------------------------------------------------------ registry

test('registry: every planned step and trigger type, with full metadata and a valid example', () => {
  const planned = ['if', 'switch', 'forEach', 'set', 'transform', 'filter', 'delay', 'stop', 'fail', 'query', 'content.create', 'content.patch', 'content.upsert', 'content.publish', 'content.unpublish', 'content.delete', 'content.duplicate', 'content.from_template',
    'release.add', 'schedule.document', 'cache.revalidate', 'ai.action', 'ai.saved_action', 'ai.classify', 'ai.extract', 'ai.agent', 'http.request', 'webhook.send', 'email.send',
    'parallel', 'waitFor', 'approval', 'submission.update', 'notify', 'channel.post', 'comment.add', 'content.find'] // 0.10 (WS-F); TES-589: submission.update; TES-857: people steps, content.find
  assert.deepEqual([...BUILTIN_STEP_TYPES].sort(), planned.sort())
  assert.deepEqual([...TRIGGER_TYPES].sort(), ['asset.uploaded', 'content.changed', 'content.matches', 'date.relative', 'form.submitted', 'submission.assigned', 'submission.status', 'manual', 'mcp', 'release.published', 'schedule', 'schema.changed', 'incoming'].sort())
  for (const s of stepTypes()) {
    assert.ok(s.description.length > 60, `${s.type}: description`)
    assert.ok(['none', 'content', 'external'].includes(s.sideEffect) && ['run', 'simulate', 'skip'].includes(s.dryRun), s.type)
    assert.equal(s.withSchema.type, 'object', s.type)
    assert.ok(s.outputSchema && typeof s.outputSchema === 'object', s.type)
    if (s.sideEffect === 'external') assert.notEqual(s.dryRun, 'simulate', `${s.type}: external steps are skipped (mocked) in dry runs`)
    if (s.sideEffect === 'content') assert.ok(['simulate', 'skip'].includes(s.dryRun), `${s.type}: content writes are simulated or mocked`)
    const example = (s.withSchema.examples as unknown[])?.[0]
    assert.ok(example, `${s.type}: example`)
    assert.deepEqual(validateSchema(example, s.withSchema, 'with', { values: true }), [], `${s.type}: the example fits the schema`)
  }
  for (const t of triggerTypes()) {
    const example = (t.schema.examples as unknown[])?.[0]
    assert.deepEqual(validateSchema(example, t.schema), [], `${t.type}: example`)
    assert.ok((t.scopeSchema.properties as Record<string, unknown>).at, `${t.type}: $trigger.at`)
  }
})

test('registry: plugin step types register with the plugin: prefix and can be removed; built-ins cannot', () => {
  const meta = { type: 'plugin:shop/create-order', group: 'plugin' as const, title: 'Create order', description: 'Creates an order in the shop and returns its id. Example: { "type": "plugin:shop/create-order", "with": { "sku": "A1" } }.',
    sideEffect: 'external' as const, withSchema: { type: 'object', properties: { sku: { type: 'string' }, qty: { type: 'number', 'x-expr-only': true } }, required: ['sku'], additionalProperties: false }, outputSchema: { type: 'object' }, needs: [], dryRun: 'skip' as const }
  assert.throws(() => registerStepType({ ...meta, type: 'create-order' }), /plugin:<plugin>\/<step>/)
  registerStepType(meta)
  try {
    assert.throws(() => registerStepType(meta), /already registered/)
    assert.ok(stepType('plugin:shop/create-order'))
    const r = validateDefinition(def([{ id: 'order', type: 'plugin:shop/create-order', with: { sku: 'A1' } }]))
    assert.ok(r.valid, JSON.stringify(r.issues))
    assert.deepEqual(r.sideEffects, ['external'])
    assert.equal(validateDefinition(def([{ id: 'order', type: 'plugin:shop/create-order', with: { sku: 'A1', qty: 2 } }])).issues[0].code, 'expr_required')
    assert.ok(validateDefinition(def([{ id: 'order', type: 'plugin:shop/create-order', with: { sku: 'A1', qty: { expr: '1 + 1' } } }])).valid)
    const schema = definitionSchema()
    assert.ok((schema.$defs as Record<string, unknown>)['step_plugin_shop_create_order'])
  } finally {
    assert.equal(unregisterStepType('plugin:shop/create-order'), true)
  }
  assert.equal(unregisterStepType('if'), false)
  assert.ok(stepType('if'))
})

// ------------------------------------------------------------------------------------------------ JSON Schema

test('schema: 2020-12, a discriminated union per step and trigger type, Expr/SecretRef where values are allowed', () => {
  const s = definitionSchema()
  assert.equal(s.$schema, 'https://json-schema.org/draft/2020-12/schema')
  const defs = s.$defs as Record<string, any>
  assert.equal((s.properties as any).steps.items.oneOf.length, stepTypes().length)
  assert.equal((s.properties as any).trigger.oneOf.length, triggerTypes().length)
  const http = defs.step_http_request.properties.with.properties
  assert.deepEqual(http.url.anyOf.slice(1), [{ $ref: '#/$defs/Expr' }, { $ref: '#/$defs/SecretRef' }], 'url accepts secrets')
  assert.deepEqual(defs.step_email_send.properties.with.properties.text.anyOf.slice(1), [{ $ref: '#/$defs/Expr' }], 'text accepts expressions only')
  assert.equal(http.method.anyOf, undefined, 'x-literal fields take no expressions')
  assert.equal(defs.step_query.properties.with.properties.query.type, 'string')
  // Valid definitions pass the exported schema; broken ones do not.
  for (const d of automationExamples()) assert.deepEqual(validateSchema(d, s), [], d.id)
  assert.ok(validateSchema(def([{ id: 'x', type: 'nope' }]), s).length > 0)
  assert.ok(validateSchema(def([{ id: 'x', type: 'stop', with: { reason: { secret: 'A' } } }]), s).length > 0)
})

// ------------------------------------------------------------------------------------------------ validation

test('validate: the design example is valid; needs and side effects are aggregated', () => {
  const r = validateDefinition(automationExample('lead-routing'))
  assert.ok(r.valid, JSON.stringify(r.issues))
  assert.deepEqual(r.issues, [])
  assert.deepEqual(r.needs, ['content:publish', 'content:write'])
  assert.deepEqual(r.sideEffects, ['none', 'content', 'external'])
  assert.deepEqual(referencedSecrets(automationExample('lead-routing')), ['SLACK_WEBHOOK_URL'])
})

test('validate: schema errors carry paths, codes and hints', () => {
  const r = validateDefinition({ id: 'Bad Id', title: '', trigger: { type: 'manual' }, steps: [{ id: 'a', type: 'http.request', with: { method: 'FETCH', bogus: 1 } }], extra: true })
  assert.equal(r.valid, false)
  const by = Object.fromEntries(r.issues.map((i) => [i.path, i]))
  assert.equal(by.id.code, 'invalid_id')
  assert.ok(by.id.hint)
  assert.equal(by.title.code, 'invalid_value')
  assert.equal(by.extra.code, 'unknown_field')
  assert.equal(by['steps[0].with.url'].code, 'missing_field')
  assert.match(by['steps[0].with.url'].hint!, /Example/)
  assert.equal(by['steps[0].with.method'].code, 'invalid_value')
  assert.equal(by['steps[0].with.bogus'].code, 'unknown_field')
  assert.equal(validateDefinition('nope').issues[0].code, 'invalid_type')
  assert.deepEqual(codes(validateDefinition(def([])), 'warning'), ['no_steps'])
  assert.ok(validateDefinition(def([])).valid, 'an empty draft is valid')
  assert.deepEqual(codes(validateDefinition({ ...def([{ id: 'a', type: 'stop' }]), id: 'step-types' })), ['reserved_id'])
})

test('validate: unique ids, unknown step and trigger types with suggestions, misplaced fields', () => {
  const r = validateDefinition(def([
    { id: 'a', type: 'stop' }, { id: 'a', type: 'stop' }, { id: 'b', type: 'content.craete', with: {} }, { id: '9x', type: 'stop' },
    { id: 'c', type: 'stop', then: ['a'] }, { id: 'd', type: 'email.send', subject: 'x', with: { to: ['a@b.co'], subject: 's', text: 't' } },
  ], { type: 'form.submited' }))
  const by = (code: string) => r.issues.filter((i) => i.code === code)
  assert.equal(by('duplicate_step_id')[0].path, 'steps[1].id')
  assert.match(by('unknown_step_type')[0].hint!, /content\.create/)
  assert.equal(by('invalid_step_id')[0].path, 'steps[3].id')
  assert.match(by('unknown_trigger_type')[0].hint!, /form\.submitted/)
  assert.deepEqual(by('unknown_field').map((i) => i.path).sort(), ['steps[4].then', 'steps[5].subject'])
  assert.match(by('unknown_field').find((i) => i.path === 'steps[5].subject')!.hint!, /inside "with"/)
})

test('validate: branches must exist, belong to one parent and not contain themselves', () => {
  const r = validateDefinition(def([
    { id: 'a', type: 'if', with: { condition: true }, then: ['b', 'missing'], else: ['a'] },
    { id: 'b', type: 'stop' },
    { id: 'c', type: 'if', with: { condition: true }, then: ['b', 'd'] },
    { id: 'd', type: 'if', with: { condition: true }, then: ['e'] },
    { id: 'e', type: 'if', with: { condition: true }, then: ['d'] },
  ]))
  const c = codes(r, 'error')
  assert.ok(c.includes('unknown_branch_step'))
  assert.ok(c.includes('branch_cycle'))
  assert.ok(c.includes('step_in_two_branches'))
  assert.equal(r.issues.find((i) => i.code === 'unknown_branch_step')!.path, 'steps[0].then[1]')
})

test('validate: next and goto jump forward within a sequence; backward jumps are cycles; unreachable steps warn', () => {
  const ok = validateDefinition(def([
    { id: 'a', type: 'set', with: { values: { x: 1 } }, next: 'c' },
    { id: 'b', type: 'stop' },
    { id: 'c', type: 'transform', with: { value: { expr: '$steps.a.x' } }, onError: 'goto:e' },
    { id: 'd', type: 'stop' },
    { id: 'e', type: 'fail', with: { message: 'handler' } },
    { id: 'f', type: 'stop' },
  ]))
  assert.ok(ok.valid, JSON.stringify(ok.issues))
  assert.deepEqual(ok.issues.filter((i) => i.code === 'unreachable_step').map((i) => i.path).sort(), ['steps[1]', 'steps[5]'])
  const loop = validateDefinition(def([{ id: 'a', type: 'stop', with: {}, next: 'a' }, { id: 'b', type: 'transform', with: { value: 1 }, next: 'a' }]))
  assert.ok(loop.valid, 'the engine runs next loops (bounded by the steps-per-run limit)')
  assert.deepEqual(codes(loop, 'warning').filter((c) => c === 'cycle'), ['cycle', 'cycle'])
  assert.match(loop.issues.find((i) => i.code === 'cycle')!.hint!, /forEach/)
  const intoBranch = validateDefinition(def([
    { id: 'a', type: 'if', with: { condition: true }, then: ['b'] }, { id: 'b', type: 'stop' }, { id: 'c', type: 'transform', with: { value: 1 }, next: 'b' }, { id: 'd', type: 'stop', next: 'zzz' },
  ]))
  assert.deepEqual(codes(intoBranch, 'error').sort(), ['bad_jump', 'unknown_next_step'])
  // A jump out of a branch to a later main step is fine.
  const out = validateDefinition(def([
    { id: 'a', type: 'if', with: { condition: true }, then: ['b'] }, { id: 'b', type: 'transform', with: { value: 1 }, next: 'd' }, { id: 'c', type: 'stop' }, { id: 'd', type: 'stop' },
  ]))
  assert.ok(out.valid, JSON.stringify(out.issues))
})

test('validate: GROQ is parsed in every expression, filter, condition and query', () => {
  const r = validateDefinition(def([
    { id: 'q', type: 'query', with: { query: '*[_type == "post"', params: { n: { expr: '1 +' } } } },
    { id: 't', type: 'transform', with: { value: { expr: '{ "a": [1, 2 }' } } },
    { id: 'ok', type: 'transform', with: { value: { expr: 'count(*[_type == "post"])' } } },
  ], { type: 'content.matches', condition: 'stock <', filter: '$trigger.document.' }))
  const paths = r.issues.filter((i) => i.code === 'groq_syntax').map((i) => i.path).sort()
  assert.deepEqual(paths, ['steps[0].with.params.n', 'steps[0].with.query', 'steps[1].with.value', 'trigger.condition', 'trigger.filter'])
  assert.match(r.issues.find((i) => i.code === 'groq_syntax')!.hint!, /double quotes/)
  assert.deepEqual(groqRefs('$steps.lead.id + $trigger.submission.name'), { refs: [{ param: 'steps', path: ['lead', 'id'] }, { param: 'trigger', path: ['submission', 'name'] }] })
})

test('validate: $steps.X before X can have run on every path is an error with a hint', () => {
  const r = validateDefinition(def([
    { id: 'early', type: 'transform', with: { value: { expr: '$steps.late.value' } } },
    { id: 'late', type: 'set', with: { values: { value: 1 } } },
    { id: 'branch', type: 'if', with: { condition: { expr: '$steps.late.value > 0' } }, then: ['onlyThen'], else: ['onlyElse'] },
    { id: 'onlyThen', type: 'transform', with: { value: { expr: '$steps.branch.result' } } },
    { id: 'onlyElse', type: 'transform', with: { value: 2 } },
    { id: 'after', type: 'transform', with: { value: { expr: '[$steps.onlyThen, $steps.branch.result, $steps.late.value]' } } },
    { id: 'self', type: 'transform', with: { value: { expr: '$steps.self' } } },
    { id: 'ghost', type: 'transform', with: { value: { expr: '$steps.nobody' } } },
  ], { type: 'manual', filter: '$steps.late.value > 1' }))
  const issues = r.issues.filter((i) => ['step_not_run', 'unknown_step_ref'].includes(i.code)).map((i) => `${i.path} ${i.code}`).sort()
  assert.deepEqual(issues, ['steps[0].with.value step_not_run', 'steps[5].with.value step_not_run', 'steps[6].with.value step_not_run', 'steps[7].with.value unknown_step_ref', 'trigger.filter step_not_run'])
  const early = r.issues.find((i) => i.path === 'steps[0].with.value')!
  assert.match(early.message, /\$steps\.late is used before step "late"/)
  assert.match(early.hint!, /Move step "late" before "early"/)
  assert.match(r.issues.find((i) => i.path === 'steps[5].with.value')!.message, /only in the then branch of "branch"/)
  // A step run in both branches is available after the if.
  const both = validateDefinition(def([
    { id: 'b', type: 'if', with: { condition: true }, then: ['x'], else: ['y'] },
    { id: 'x', type: 'set', with: { values: { v: 1 } } }, { id: 'y', type: 'set', with: { values: { v: 2 } } },
    { id: 'after', type: 'transform', with: { value: { expr: '$vars.v' } } },
  ]))
  assert.ok(both.valid, JSON.stringify(both.issues))
})

test('validate: forEach scopes $item and its body outputs to the loop', () => {
  const r = validateDefinition(def([
    { id: 'loop', type: 'forEach', with: { items: { expr: '*[_type == "product"]' } }, body: ['patch'] },
    { id: 'patch', type: 'content.patch', with: { id: { expr: '$item._id' }, set: { checked: true } } },
    { id: 'after', type: 'transform', with: { value: { expr: '[$steps.loop.count, $steps.patch.id]' } } },
    { id: 'outside', type: 'transform', with: { value: { expr: '$item' } } },
  ]))
  assert.deepEqual(r.issues.map((i) => `${i.path} ${i.code}`).sort(), ['steps[2].with.value step_not_run', 'steps[3].with.value item_outside_foreach'])
  assert.match(r.issues.find((i) => i.code === 'step_not_run')!.hint!, /\$steps\.loop\.results/)
})

test('validate: unknown $trigger fields, $vars and params are warnings; secrets only where allowed', () => {
  const r = validateDefinition(def([
    { id: 'a', type: 'transform', with: { value: { expr: '[$trigger.submision, $trigger.submission.anything, $vars.nope, $foo]' } } },
    { id: 'b', type: 'email.send', with: { to: ['a@b.co'], subject: { secret: 'SUBJECT' }, text: 'x' } },
    { id: 'c', type: 'http.request', with: { url: { secret: 'lower-case' }, headers: { Authorization: { secret: 'API_TOKEN' } } } },
    { id: 'q', type: 'query', with: { query: '*[_type == $t][0...$n]', params: { t: 'post' } } },
  ], { type: 'form.submitted' }))
  const by = (code: string) => r.issues.filter((i) => i.code === code)
  assert.equal(by('unknown_trigger_field').length, 1)
  assert.match(by('unknown_trigger_field')[0].hint!, /submission/)
  assert.equal(by('unknown_trigger_field')[0].level, 'warning')
  assert.equal(by('unknown_var')[0].level, 'warning')
  assert.deepEqual(by('unknown_param').map((i) => i.message.split(' ')[0]).sort(), ['$foo', '$n'])
  assert.equal(by('secret_not_allowed')[0].path, 'steps[1].with.subject')
  assert.equal(by('invalid_secret_name')[0].path, 'steps[2].with.url')
  assert.deepEqual(referencedSecrets(def([{ id: 'c', type: 'http.request', with: { url: 'https://x.test', headers: { Authorization: { secret: 'API_TOKEN' } } } }])), ['API_TOKEN'])
})

test('validate: triggers: cron, schedule shape, time zones, durations', () => {
  assert.equal(cronError('0 7 * * 1'), null)
  assert.equal(cronError('*/15 8-18 * JAN-MAR MON-FRI'), null)
  assert.match(cronError('0 7 * *')!, /5 fields/)
  assert.match(cronError('61 * * * *')!, /minute/)
  const bad = validateDefinition(def([{ id: 'a', type: 'stop' }], { type: 'schedule', cron: '0 25 * * *', timezone: 'Mars/Olympus' }))
  assert.deepEqual(codes(bad, 'error').sort(), ['invalid_cron', 'invalid_timezone'])
  assert.deepEqual(codes(validateDefinition(def([{ id: 'a', type: 'stop' }], { type: 'schedule' }))), ['schedule_needs_one'])
  const dur = validateDefinition(def([{ id: 'a', type: 'delay', with: { duration: '2 hours' } }], { type: 'date.relative', types: ['event'], field: 'date', offset: '1 day' }))
  assert.deepEqual(dur.issues.map((i) => i.path).sort(), ['steps[0].with.duration', 'trigger.offset'])
  assert.ok(validateDefinition(def([{ id: 'a', type: 'delay', with: { duration: 'PT2H' } }], { type: 'date.relative', types: ['event'], field: 'date', offset: '-P1D' })).valid)
  assert.equal(validateDefinition(def([{ id: 'a', type: 'delay', with: {} }])).issues[0].code, 'missing_field')
})

test('validate: limits on steps and size', () => {
  const many = Array.from({ length: LIMITS.steps + 1 }, (_, i) => ({ id: `s${i}`, type: 'stop' }))
  assert.ok(codes(validateDefinition(def(many))).includes('too_many_steps'))
  const big = def([{ id: 'a', type: 'transform', with: { value: 'x'.repeat(LIMITS.definitionBytes) } }])
  assert.ok(codes(validateDefinition(big)).includes('definition_too_large'))
  const longExpr = def([{ id: 'a', type: 'transform', with: { value: { expr: `"${'x'.repeat(LIMITS.exprLength)}"` } } }])
  assert.ok(codes(validateDefinition(longExpr)).includes('expr_too_long'))
})

test('validate: never throws on hostile input', () => {
  const nasty: unknown[] = [null, [], 1, { steps: 'x' }, { steps: [null, 1, 'x', { id: {} }] }, { trigger: 'x', steps: [{ id: 'a', type: 'if', then: 'x', with: [] }] },
    { id: 'a', title: 'b', trigger: { type: 'manual' }, steps: [{ id: 'a', type: 'switch', cases: { x: ['a'] }, with: { value: 1 } }] },
    { id: 'a', title: 'b', trigger: { type: 'manual' }, steps: [{ id: 'a', type: 'forEach', body: ['b'], with: { items: [] } }, { id: 'b', type: 'forEach', body: ['a'], with: { items: [] } }] }]
  for (const n of nasty) assert.equal(validateDefinition(n).valid, false, JSON.stringify(n))
})

// ------------------------------------------------------------------------------------------------ TES-517 C6: skill examples

test('the separe-automations skill examples: valid without warnings, unique ids, the common triggers covered', () => {
  const list = automationExamples()
  assert.ok(list.length >= 6)
  assert.equal(new Set(list.map((d) => d.id)).size, list.length, 'unique ids')
  for (const d of list) {
    const r = validateDefinition(d)
    assert.ok(r.valid, `${d.id}: ${JSON.stringify(r.issues)}`)
    assert.deepEqual(r.issues, [], `${d.id} has warnings`)
    assert.ok(Array.isArray(referencedSecrets(d)))
  }
  const kinds = new Set(list.map((d) => d.trigger.type))
  for (const k of ['form.submitted', 'content.matches', 'date.relative', 'content.changed', 'schedule', 'manual']) assert.ok(kinds.has(k as never), k)
})

test('TES-934: the input of the AI steps is a text field in the Studio; stored text, expressions and data all stay valid', () => {
  for (const type of ['ai.classify', 'ai.extract', 'ai.agent']) {
    const schema = (stepType(type)!.withSchema as { properties: Record<string, Record<string, unknown>> }).properties.input
    assert.equal(schema['x-ui'], 'textarea', type)
    assert.equal(schema.type, undefined, `${type} takes any value`)
  }
  for (const input of ['{{ $trigger.document.title }}', { expr: 'upper($trigger.document.title)' }, { title: '{{ $trigger.document.title }}', tags: ['a'] }, ['a', 'b'], 5]) {
    const r = validateDefinition(def([{ id: 'sort', type: 'ai.classify', with: { input, labels: ['a', 'b'] } }]))
    assert.deepEqual(r.issues.filter((i) => i.level === 'error'), [], JSON.stringify(input))
  }
})
