// TES-482 (N2): rollups and formulas. The schema check (each problem with its code and hint), the compiled expressions
// (once per schema version), views (columns, filters and sorts on computed values), read_page, typegen, the public
// schema, and the permission model: a rollup counts only what the reader may read (private types, read scopes,
// private documents, the dataset) and never a template.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { checkSchema } from '../src/schema/meta.ts'
import { SchemaIndex } from '../src/schema/builtins.ts'
import { generateTypes } from '../src/schema/typegen.ts'
import { publicSchema } from '../src/content/visibility.ts'
import { diffSchemas } from '../src/schema/diff.ts'
import { printGroq } from '../src/schema/computed.ts'
import { computedValues } from '../src/schema/computed-values.ts'
import { parse, runQuery, viewFromDocs } from '../src/query/index.ts'
import { evaluateIn } from '../src/query/evaluate.ts'
import type { SchemaDefinition, TypeDef } from '../src/schema/types.ts'

const TYPES: TypeDef[] = [
  { name: 'project', type: 'document', fields: [
    { name: 'title', type: 'string' },
    { name: 'due', type: 'date' },
    { name: 'lead', type: 'reference', to: [{ type: 'task' }] },
    { name: 'blockers', type: 'array', of: [{ type: 'reference', to: [{ type: 'task' }] }] },
    { name: 'openTasks', type: 'rollup', title: 'Open tasks', options: { relation: 'tasks', calc: 'count', where: 'status != "done"' } },
    { name: 'points', type: 'rollup', options: { relation: 'tasks', property: 'points', calc: 'sum' } },
    { name: 'avgPoints', type: 'rollup', options: { relation: 'tasks', property: 'points', calc: 'avg' } },
    { name: 'nextDue', type: 'rollup', options: { relation: 'tasks', property: 'due', calc: 'earliest', where: 'status != "done"' } },
    { name: 'lastDue', type: 'rollup', options: { relation: 'tasks', property: 'due', calc: 'latest' } },
    { name: 'donePct', type: 'rollup', options: { relation: 'tasks', property: 'done', calc: 'percent_checked' } },
    { name: 'noDuePct', type: 'rollup', options: { relation: 'tasks', property: 'due', calc: 'percent_empty' } },
    { name: 'withDue', type: 'rollup', options: { relation: 'tasks', property: 'due', calc: 'count_values' } },
    { name: 'statuses', type: 'rollup', options: { relation: 'tasks', property: 'status', calc: 'show_original' } },
    { name: 'leadPoints', type: 'rollup', options: { relation: 'lead', property: 'points', calc: 'sum' } },
    { name: 'blockerCount', type: 'rollup', options: { relation: 'blockers', calc: 'count' } },
    { name: 'noteCount', type: 'rollup', options: { relation: 'notes', calc: 'count' } },
    { name: 'overdue', type: 'formula', options: { expression: 'openTasks > 0 && due < "2026-11-23"', returns: 'boolean' } },
    { name: 'label', type: 'formula', options: { expression: 'title + " (" + string(openTasks) + " open)"', returns: 'string' } },
    { name: 'urgent', type: 'formula', options: { expression: 'overdue && openTasks >= 2', returns: 'boolean' } },
    { name: 'taskCount', type: 'formula', options: { expression: 'count(tasks)', returns: 'number' } },
  ] },
  { name: 'task', type: 'document', perDocumentVisibility: true, fields: [
    { name: 'title', type: 'string' },
    { name: 'status', type: 'string', options: { list: ['todo', 'doing', 'done'] } },
    { name: 'points', type: 'number' },
    { name: 'due', type: 'date' },
    { name: 'done', type: 'boolean' },
    { name: 'project', type: 'reference', to: [{ type: 'project' }], inverse: { name: 'tasks', title: 'Tasks' } },
  ] },
  { name: 'note', type: 'document', visibility: 'private', fields: [
    { name: 'title', type: 'string' },
    { name: 'secretScore', type: 'number' },
    { name: 'project', type: 'reference', to: [{ type: 'project' }], inverse: { name: 'notes' } },
  ] },
] as TypeDef[]
const SCHEMA: SchemaDefinition = { types: TYPES }
const project = (fields: unknown[]): SchemaDefinition => ({ types: TYPES.map((t) => (t.name === 'project' ? { ...t, fields: [{ name: 'title', type: 'string' }, { name: 'due', type: 'date' }, { name: 'tag', type: 'string', localized: true }, ...fields] } : t)) as TypeDef[] })
const codes = (def: SchemaDefinition) => checkSchema(def).map((i) => `${i.code ?? '-'} ${i.path}: ${i.message}`)
const issue = (def: SchemaDefinition) => { const all = checkSchema(def); assert.equal(all.length, 1, JSON.stringify(all)); return all[0] }
const rollup = (options: Record<string, unknown>, name = 'r') => ({ name, type: 'rollup', options })
const formula = (expression: string, returns = 'boolean', name = 'f') => ({ name, type: 'formula', options: { expression, returns } })

// ------------------------------------------------------------------------------------------------ schema check

test('schema: a valid model has no problems; each mistake has a code, a path and a hint', () => {
  assert.deepEqual(codes(SCHEMA), [])
  const at = (def: SchemaDefinition, code: string, path: RegExp, message: RegExp) => {
    const i = issue(def)
    assert.equal(i.code, code, i.message)
    assert.match(i.path, path)
    assert.match(i.message, message)
    assert.ok(i.hint && i.hint.length > 10, `hint for ${code}`)
    return i
  }
  at(project([rollup({ relation: 'nope', calc: 'count' })]), 'rollup_unknown_relation', /fields\[3\]\.options\.relation$/, /has no field "nope"/)
  assert.match(at(project([rollup({ relation: 'due', calc: 'count' })]), 'rollup_unknown_relation', /relation$/, /a date field, not a relation/).hint!, /tasks/)
  at(project([rollup({ calc: 'count' })]), 'rollup_unknown_relation', /relation$/, /needs relation/)
  at(project([rollup({ relation: 'tasks', property: 'nope', calc: 'sum' })]), 'rollup_unknown_property', /property$/, /task has no field "nope"/)
  at(project([rollup({ relation: 'tasks', calc: 'sum' })]), 'rollup_unknown_property', /property$/, /sum needs property/)
  const m = at(project([rollup({ relation: 'tasks', property: 'title', calc: 'sum' })]), 'rollup_calc_mismatch', /calc$/, /sum needs a number property; "title" is a string value/)
  assert.match(m.hint!, /points/)
  at(project([rollup({ relation: 'tasks', property: 'points', calc: 'earliest' })]), 'rollup_calc_mismatch', /calc$/, /earliest needs a date property/)
  at(project([rollup({ relation: 'tasks', property: 'status', calc: 'percent_checked' })]), 'rollup_calc_mismatch', /calc$/, /percent_checked needs a boolean/)
  at(project([rollup({ relation: 'tasks', calc: 'median' })]), 'rollup_calc_mismatch', /calc$/, /calc must be one of count, count_values/)
  at(project([rollup({ relation: 'tasks', property: 'project', calc: 'count_values', where: 'status ==' })]), 'rollup_where_invalid', /where$/, /where does not parse/)
  at(project([rollup({ relation: 'tasks', calc: 'count', where: 'status == $s' })]), 'rollup_where_invalid', /where$/, /no parameters/)
  // No rollup of a rollup (nor of a formula or an inverse relation of the related type).
  const nested = { types: [...project([rollup({ relation: 'tasks', calc: 'count' }, 'n')]).types.map((t) => (t.name === 'task' ? { ...t, fields: [...t.fields, rollup({ relation: 'project', calc: 'count' }, 'siblings')] } : t)),
  ] } as SchemaDefinition
  assert.deepEqual(codes(nested), [])
  const rr = { types: nested.types.map((t) => (t.name === 'project' ? { ...t, fields: [...t.fields, rollup({ relation: 'tasks', property: 'siblings', calc: 'sum' }, 'rr')] } : t)) } as SchemaDefinition
  at(rr, 'rollup_of_rollup', /property$/, /"siblings" of task is computed \(rollup\); a rollup cannot read a rollup/)
  // Formulas: parse errors, unknown fields, cycles, returns that cannot be right, parameters and other documents.
  at(project([formula('due <')]), 'formula_parse_error', /options\.expression$/, /does not parse/)
  at(project([formula('due < $today')]), 'formula_parse_error', /expression$/, /no parameters/)
  at(project([formula('count(*[_type == "task"]) > 0')]), 'formula_parse_error', /expression$/, /use a rollup/)
  at(project([formula('nope > 1')]), 'formula_unknown_field', /expression$/, /names "nope", which is not a field of project/)
  at(project([formula('count(tasks) > 0', 'number')]), 'formula_returns_mismatch', /options\.returns$/, /gives a boolean, but returns is "number"/)
  at(project([formula('title + "!"', 'boolean')]), 'formula_returns_mismatch', /returns$/, /gives a string/)
  at(project([formula('due', 'date'), formula('1', 'percent', 'g')]), 'computed_field_invalid', /fields\[4\]\.options\.returns$/, /returns must be one of/)
  const cycle = checkSchema(project([formula('b', 'boolean', 'a'), formula('c', 'boolean', 'b'), formula('a', 'boolean', 'c'), formula('a && true', 'boolean', 'd')]))
  assert.deepEqual(cycle.map((i) => i.code), ['formula_cycle', 'formula_cycle', 'formula_cycle', 'formula_cycle'])
  assert.match(cycle[0].message, /depends on itself: a → b → c → a/)
  at(project([formula('f', 'boolean', 'f')]), 'formula_cycle', /expression$/, /f → f/)
  // Placement and stored-value keys.
  at(project([{ ...rollup({ relation: 'tasks', calc: 'count' }), localized: true }]), 'computed_field_invalid', /fields\[3\]$/, /cannot be localized/)
  at(project([{ ...formula('true'), validation: { required: true } }]), 'computed_field_invalid', /fields\[3\]$/, /no validation or initialValue/)
  at(project([rollup({ relation: 'tag', calc: 'count' })]), 'rollup_unknown_relation', /relation$/, /localized/)
  const nestedPlace = checkSchema(project([{ name: 'o', type: 'object', fields: [formula('true')] }]))
  assert.equal(nestedPlace[0].code, 'computed_field_invalid')
  assert.match(nestedPlace[0].message, /top-level field of a document type/)
  const objectType = checkSchema({ types: [...TYPES, { name: 'box', type: 'object', fields: [formula('true')] }] as TypeDef[] })
  assert.match(objectType.map((i) => i.message).join('\n'), /belongs to a document type|top-level field/)
})

test('review (N2): no rollup of a rollup through where or a nested scope; the hint of a list formula', () => {
  const nested = (t: TypeDef[]) => ({ types: TYPES.map((x) => (x.name === 'task' ? { ...x, fields: [...x.fields, rollup({ relation: 'project', calc: 'count' }, 'myCount')] } : x)).map((x) => (x.name === 'project' ? { ...x, fields: [...x.fields, ...t] } : x)) }) as unknown as SchemaDefinition
  assert.deepEqual(codes(nested([])), [])
  const where = issue(nested([rollup({ relation: 'tasks', calc: 'count', where: 'myCount > 0' }, 'w')] as never))
  assert.deepEqual([where.code, where.path.endsWith('options.where')], ['rollup_of_rollup', true])
  assert.match(where.message, /where reads "myCount", computed on task/)
  const scoped = issue(nested([formula('count(tasks[myCount > 0])', 'number', 'g')] as never))
  assert.equal(scoped.code, 'computed_in_scope')
  assert.match(scoped.message, /"myCount" \(computed: task\.myCount\)/)
  assert.equal(issue(nested([rollup({ relation: 'tasks', calc: 'count', where: '^.overdue' }, 'w')] as never)).code, 'computed_in_scope')
  assert.equal(issue(nested([formula('lead->openTasks > 0', 'boolean', 'g')] as never)).code, 'computed_in_scope')
  const list = issue(project([rollup({ relation: 'tasks', property: 'status', calc: 'show_original' }, 'sts'), formula('sts', 'string')]))
  assert.equal(list.code, 'formula_returns_mismatch')
  assert.match(list.hint!, /A list has no returns of its own: count\(…\) gives a number, array::join/)
})

test('review (N2): a formula too large to compile is refused fast; 0.93: a chain of formulas that name each other twice grows linearly', async () => {
  // Each formula names the one before twice. Copied in full (before 0.93) that doubled at every level; bound once each,
  // the 40th holds 40 short expressions.
  const chain = (levels: number) => { const f: unknown[] = [formula('due', 'date', 'f0')]; for (let i = 1; i < levels; i++) f.push(formula(`coalesce(f${i - 1}, f${i - 1})`, 'date', `f${i}`)); return project(f) }
  const heap = process.memoryUsage().heapUsed
  const started = performance.now()
  assert.deepEqual(codes(chain(40)), [])
  const s = new SchemaIndex(chain(40))
  assert.ok(performance.now() - started < 1000, `${(performance.now() - started).toFixed(0)} ms`)
  assert.ok(process.memoryUsage().heapUsed - heap < 100e6, 'no exponential text')
  const f39 = s.get('project')!.fields.find((f) => f.name === 'f39')!.groq!
  assert.ok(f39.length < 2000, String(f39.length))
  assert.equal(f39.split('coalesce(f0, f0)').length - 1, 1, 'every formula once')
  const docs = [{ _id: 'p', _type: 'project', due: '2026-12-01' }]
  assert.deepEqual(runQuery(`*[_id == "p"][0]{"v": ${f39}}`, viewFromDocs(docs as any)), { v: '2026-12-01' })
  // Too large: three long formulas read by one.
  const long = (i: number) => formula(`title == "${String(i).repeat(1900)}"`, 'boolean', `l${i}`)
  const all = checkSchema(project([long(1), long(2), long(3), formula('l1 && l2 && l3', 'boolean', 'all3'), formula('all3 || l1', 'boolean', 'via')]))
  const big = all.filter((i) => i.code === 'computed_too_large')
  assert.equal(big.length, 2, JSON.stringify(all))
  assert.match(big[0].message, /would be about [\d,]+ characters \(at most 4,000\)/)
  assert.match(big[1].message, /names "all3", which is too large to compile/)
  assert.match(big[0].hint!, /each once, however often it names them/)
  assert.equal(issue(project([rollup({ relation: 'tasks', calc: 'count', where: `status != "${'x'.repeat(600)}"` })])).code, 'rollup_where_invalid')
  assert.equal(issue(project([formula(`title == "${'x'.repeat(2100)}"`)])).code, 'formula_parse_error')
  const h = await securityHarness()
  try {
    const t0 = performance.now()
    const d = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: project([long(1), long(2), long(3), formula('l1 && l2 && l3', 'boolean', 'all3')]) } })
    assert.equal(d.status, 422, d.text)
    assert.ok(d.json.error.details.some((i: any) => i.code === 'computed_too_large'))
    assert.ok(performance.now() - t0 < 2000)
  } finally { h.cleanup() }
})

test('schema save: invalid_schema carries the codes and hints in details', async () => {
  const h = await securityHarness()
  try {
    const r = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: project([rollup({ relation: 'tasks', property: 'title', calc: 'sum' })]) } })
    assert.equal(r.status, 422, r.text)
    assert.equal(r.json.error.code, 'invalid_schema')
    const d = r.json.error.details[0]
    assert.equal(d.code, 'rollup_calc_mismatch')
    assert.match(d.path, /^types\[0\]\.fields\[3\]\.options\.calc$/)
    assert.match(d.hint, /points/)
  } finally { h.cleanup() }
})

// ------------------------------------------------------------------------------------------------ compiled expressions

test('compiled once per schema version: the expanded fields carry groq, returns and readOnly; formulas bind what they name once', () => {
  const s = new SchemaIndex(SCHEMA, 3)
  const f = (n: string) => s.get('project')!.fields.find((x) => x.name === n)!
  assert.equal(f('openTasks').returns, 'number')
  assert.equal(f('openTasks').readOnly, true)
  assert.equal(f('openTasks').groq, '(count(*[_type == "task" && project._ref == ^._id && defined(_id) && _template != true && (status != "done")]))')
  assert.equal(f('nextDue').returns, 'date')
  assert.equal(f('statuses').returns, 'list')
  assert.equal(f('leadPoints').groq, '(math::sum([lead->][defined(_id) && _template != true][].points))')
  assert.equal(f('blockerCount').groq, '(count(blockers[]->[defined(_id) && _template != true]))')
  assert.equal(f('overdue').returns, 'boolean')
  assert.equal(f('overdue').groq, '(@{..., "openTasks": count(*[_type == "task" && project._ref == ^._id && defined(_id) && _template != true && status != "done"])}{"overdue": openTasks > 0 && due < "2026-11-23"}.overdue)')
  // 0.93: urgent names overdue and openTasks, and overdue names openTasks too: the rollup is bound once, in the first layer.
  assert.equal(f('urgent').groq, '(@{..., "openTasks": count(*[_type == "task" && project._ref == ^._id && defined(_id) && _template != true && status != "done"])}{..., "overdue": openTasks > 0 && due < "2026-11-23"}{"urgent": overdue && openTasks >= 2}.urgent)')
  assert.equal(f('taskCount').groq, '(@{..., "tasks": *[_type == "task" && project._ref == ^._id]}{"taskCount": count(tasks)}.taskCount)', 'an inverse relation bound')
  // A formula that names no computed field is its expression.
  assert.equal(f('label').groq!.startsWith('(@{..., "openTasks"'), true)
  const plain = new SchemaIndex(project([formula('title + "!"', 'string', 'shout')])).get('project')!.fields.find((x) => x.name === 'shout')!
  assert.equal(plain.groq, '(title + "!")')
  // The stored schema is unchanged; the same version reuses the same expanded schema.
  assert.equal((SCHEMA.types[0].fields.find((x) => x.name === 'openTasks') as any).groq, undefined)
  assert.equal(s.get('project'), s.get('project'))
  // A rollup that does not compile has no groq (it reads as null), never a broken expression.
  const bad = new SchemaIndex(project([rollup({ relation: 'nope', calc: 'count' })]))
  assert.equal(bad.get('project')!.fields.find((x) => x.name === 'r')!.groq, undefined)
})

test('the printer writes GROQ-lite that parses back to the same tree', () => {
  for (const q of ['a && (b || !c)', 'count(*[_type == "t" && x._ref == ^._id][0...3])', '(x | order(a desc, b asc))[0].a', 'select(a > 1 => "big", "small")',
    'coalesce(a, b, 0) * -2 + 3 ** 2', 'tags[]->title', '[a, ...b][-1]', '*[x in ["a", "b"]]{_id, "t": title, ...}', 'string(a) + " / " + lower(b)', 'p->{name}', 'a.b[c == 1][].d']) {
    assert.deepEqual(parse(printGroq(parse(q))), parse(q), q)
  }
})

test('values: every calc over in-memory documents', () => {
  const s = new SchemaIndex(SCHEMA)
  const docs = [
    { _id: 'p1', _type: 'project', title: 'Launch', due: '2026-11-01', lead: { _ref: 't1' }, blockers: [{ _ref: 't3' }, { _ref: 'gone' }] },
    { _id: 'p2', _type: 'project', title: 'Quiet', due: '2027-01-01' },
    { _id: 't1', _type: 'task', title: 'A', status: 'todo', points: 3, due: '2026-12-10', done: false, project: { _ref: 'p1' } },
    { _id: 't2', _type: 'task', title: 'B', status: 'done', points: 5, done: true, project: { _ref: 'p1' } },
    { _id: 't3', _type: 'task', title: 'C', status: 'doing', points: 2, due: '2026-12-01', project: { _ref: 'p1' } },
    { _id: 'tt', _type: 'task', _template: true, title: 'Template', status: 'todo', points: 100, project: { _ref: 'p1' } },
  ]
  const view = viewFromDocs(docs as any)
  const v = computedValues(view, s.get('project')!, docs[0] as any)
  assert.deepEqual(v, {
    openTasks: 2, points: 10, avgPoints: 10 / 3, nextDue: '2026-12-01', lastDue: '2026-12-10', donePct: 33.3, noDuePct: 33.3, withDue: 2, statuses: ['todo', 'done', 'doing'],
    leadPoints: 3, blockerCount: 1, noteCount: 3 - 3, overdue: true, label: 'Launch (2 open)', urgent: true, taskCount: 4,
  })
  const empty = computedValues(view, s.get('project')!, docs[1] as any)
  assert.deepEqual([empty.openTasks, empty.points, empty.avgPoints, empty.nextDue, empty.donePct, empty.statuses, empty.overdue, empty.leadPoints], [0, 0, null, null, null, [], false, 0])
  // The same expression in a query (websites project the `groq` of the resolved schema).
  const groq = s.get('project')!.fields.find((x) => x.name === 'openTasks')!.groq
  assert.deepEqual(runQuery(`*[_type == "project"] | order(${groq} desc){_id, "open": ${groq}}`, view), [{ _id: 'p1', open: 2 }, { _id: 'p2', open: 0 }])
})

test('0.93: bound formulas give the values the copied expressions gave, ^ that reaches out of the formula included', () => {
  const s = new SchemaIndex(project([
    rollup({ relation: 'tasks', calc: 'count', where: 'status != "done"' }, 'open'),
    formula('open * 2', 'number', 'twice'),
    formula('twice + open + count(tasks[status == "done"])', 'number', 'score'),
    formula('open > 0 && ^._id == "outer"', 'boolean', 'outerSeen'),
    formula('count(tasks[project._ref == ^._id])', 'number', 'own'),
  ]))
  const groq = (n: string) => s.get('project')!.fields.find((x) => x.name === n)!.groq!
  // The same expressions copied in, as before 0.93.
  const copied: Record<string, string> = {
    open: '(count(*[_type == "task" && project._ref == ^._id && defined(_id) && _template != true && (status != "done")]))',
    twice: '(count(*[_type == "task" && project._ref == ^._id && defined(_id) && _template != true && (status != "done")]) * 2)',
    score: '(count(*[_type == "task" && project._ref == ^._id && defined(_id) && _template != true && (status != "done")]) * 2 + count(*[_type == "task" && project._ref == ^._id && defined(_id) && _template != true && (status != "done")]) + count(*[_type == "task" && project._ref == ^._id][status == "done"]))',
    outerSeen: '(count(*[_type == "task" && project._ref == ^._id && defined(_id) && _template != true && (status != "done")]) > 0 && ^._id == "outer")',
    own: '(count(*[_type == "task" && project._ref == ^._id][project._ref == ^._id]))',
  }
  const docs = [
    { _id: 'outer', _type: 'project', title: 'Outer' },
    { _id: 'p1', _type: 'project', title: 'One' },
    { _id: 't1', _type: 'task', status: 'todo', project: { _ref: 'p1' } },
    { _id: 't2', _type: 'task', status: 'done', project: { _ref: 'p1' } },
    { _id: 't3', _type: 'task', status: 'doing', project: { _ref: 'p1' } },
  ]
  const view = viewFromDocs(docs as any)
  for (const name of Object.keys(copied)) {
    const q = (e: string) => `*[_id == "outer"][0]{ "inner": *[_id == "p1"][0]{ "v": ${e} }, "self": ${e} }`
    assert.deepEqual(runQuery(q(groq(name)), view), runQuery(q(copied[name]), view), name)
  }
  assert.deepEqual(runQuery(`*[_id == "outer"][0]{ "inner": *[_id == "p1"][0]{ "v": ${groq('outerSeen')} } }`, view), { inner: { v: true } })
  assert.equal(groq('score').split('count(*[_type == "task" && project._ref == ^._id && defined(_id)').length - 1, 1, 'the rollup once')
})

test('0.93: now() in formulas and rollup conditions is the project time zone\'s (separe::now())', () => {
  const s = new SchemaIndex(project([
    formula('string::split(now(), "T")[0]', 'string', 'today'),
    formula('defined(due) && due < string::split(now(), "T")[0]', 'boolean', 'late'),
    rollup({ relation: 'tasks', calc: 'count', where: 'due < now()' }, 'pastDue'),
  ]))
  const f = (n: string) => s.get('project')!.fields.find((x) => x.name === n)!
  assert.equal(f('today').groq, '(string::split(separe::now(), "T")[0])')
  assert.equal(f('today').returns, 'string')
  assert.match(f('pastDue').groq!, /\(due < separe::now\(\)\)/)
  const docs = [{ _id: 'p', _type: 'project', due: '2026-11-24' }, { _id: 't', _type: 'task', due: '2026-11-24', project: { _ref: 'p' } }]
  const view = viewFromDocs(docs as any)
  // 23:30 UTC on the 24th is 00:30 on the 25th in Bratislava (winter, UTC+1).
  const at = '2026-11-24T23:30:00.000Z'
  const run = (timeZone?: string) => evaluateIn(parse(`{"today": ${f('today').groq}, "late": ${f('late').groq}, "pastDue": ${f('pastDue').groq}, "now": separe::now()}`), { data: view, params: {}, now: at, timeZone }, docs[0])
  assert.deepEqual(run(), { today: '2026-11-24', late: false, pastDue: 1, now: at })
  assert.deepEqual(run('Europe/Bratislava'), { today: '2026-11-25', late: true, pastDue: 1, now: '2026-11-25T00:30:00.000+01:00' })
  assert.equal((run("America/New_York") as any).today, "2026-11-24")
  assert.equal((run('America/New_York') as any).now, '2026-11-24T18:30:00.000-05:00')
  assert.equal((run('Not/AZone') as any).now, at, 'an unknown zone reads UTC')
  // computedValues takes the zone too (read_page).
  assert.equal(computedValues(view, s.get('project')!, docs[0] as any, ['today'], 'Asia/Tokyo').today, new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10))
})

test('typegen: computed fields are read-only optional values; diff: computed changes never break stored documents', () => {
  const ts = generateTypes(SCHEMA, ['en'])
  assert.match(ts, /\/\*\* Computed \(rollup → number\): not stored; project it with its GROQ expression: \(count\(\*\[_type == "task"[^\n]*\*\/\n  readonly openTasks\?: number \| null/)
  assert.match(ts, /readonly overdue\?: boolean \| null/)
  assert.match(ts, /readonly nextDue\?: string \| null/)
  assert.match(ts, /readonly statuses\?: unknown\[\] \| null/)
  const before = project([{ name: 'x', type: 'string' }])
  const after = project([formula('true', 'boolean', 'x')])
  const changes = diffSchemas(before, after)
  assert.deepEqual(changes.map((c) => [c.kind, c.breaking]), [['field_type_changed', false]])
  assert.deepEqual(diffSchemas(after, project([formula('false', 'boolean', 'x')])).map((c) => [c.kind, c.breaking]), [['field_settings_changed', false]])
})

test('the public schema leaves out rollups over private types and the formulas that read them', () => {
  const pub = publicSchema(new SchemaIndex(SCHEMA))
  const names = pub.get('project')!.fields.map((f) => f.name)
  assert.ok(!names.includes('noteCount'), 'a rollup over a private type')
  assert.ok(names.includes('openTasks') && names.includes('overdue'))
  assert.doesNotMatch(JSON.stringify(pub.expanded), /"note"|secretScore/)
  const withFormula = publicSchema(new SchemaIndex(project([rollup({ relation: 'notes', property: 'secretScore', calc: 'sum' }, 'secret'), formula('secret > 1', 'boolean', 'hot'), formula('hot || false', 'boolean', 'hotter')])))
  assert.deepEqual(withFormula.get('project')!.fields.filter((f) => ['secret', 'hot', 'hotter'].includes(f.name)), [])
  // Review (N2): every shape that can read a private type goes, decided from what the field compiles to.
  const shapes: SchemaDefinition = { types: [
    { name: 'project', type: 'document', fields: [{ name: 'title', type: 'string' },
      { name: 'hasNotes', type: 'formula', options: { expression: 'count(notes) > 0', returns: 'boolean' } }, // a private inverse relation
      { name: 'rel', type: 'array', of: [{ type: 'reference', weak: true, to: [{ type: 'post' }, { type: 'note' }] }] },
      { name: 'mixed', type: 'rollup', options: { relation: 'rel', property: 'salary', calc: 'sum', where: 'ssn match "123*"' } }, // public and private targets
      { name: 'lead', type: 'reference', weak: true, to: [{ type: 'person' }] },
      { name: 'pay', type: 'formula', options: { expression: 'coalesce(lead->salary, 0) > 100', returns: 'boolean' } }, // a dereference into a private type
      { name: 'payLabel', type: 'formula', options: { expression: 'select(pay => "high", "low")', returns: 'string' } }, // depends on one
      { name: 'posts', type: 'rollup', options: { relation: 'rel', calc: 'count', where: 'defined(title)' } },
      { name: 'plain', type: 'formula', options: { expression: 'title + "!"', returns: 'string' } },
    ] },
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'salary', type: 'number' }, { name: 'ssn', type: 'string' }] },
    { name: 'person', type: 'document', visibility: 'private', fields: [{ name: 'salary', type: 'number' }] },
    { name: 'note', type: 'document', visibility: 'private', fields: [{ name: 'salary', type: 'number' }, { name: 'ssn', type: 'string' }, { name: 'title', type: 'string' },
      { name: 'project', type: 'reference', to: [{ type: 'project' }], inverse: { name: 'notes' } }] },
  ] as TypeDef[] }
  assert.deepEqual(codes(shapes), [])
  const shown = publicSchema(new SchemaIndex(shapes))
  assert.deepEqual(shown.get("project")!.fields.map((f) => f.name), ["title", "rel", "lead", "plain"])
  assert.doesNotMatch(JSON.stringify(shown.def.types.find((t) => t.name === "project")), /salary|ssn|hasNotes|payLabel|"note"|person/)
})

// ------------------------------------------------------------------------------------------------ server

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
type Auth = { token?: string; cookie?: string; csrf?: string; anonymous?: boolean }
const mutate = (mutations: unknown[], auth: Auth = {}) => h.call('POST', `${P}/data/mutate/production`, { ...auth, body: { mutations } })
const ref = (id: string) => ({ _type: 'reference', _ref: id })
const rows = async (config: Record<string, unknown>, auth: Auth = {}, perspective = 'drafts') => {
  const r = await h.call('POST', `/v1/projects/${h.pid}/datasets/production/views/default.project.table/rows`, { ...auth, body: { perspective, view: { type: 'project', kind: 'table', name: 'x', ...config } } })
  assert.equal(r.status, 200, r.text)
  return r.json
}
const mcp = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  const res = r.json.result
  const text = res.content[0].text as string
  let data: any = text
  try { data = JSON.parse(text) } catch { /* text */ }
  return { error: res.isError as boolean, data }
}

test('setup: deploy the schema and the documents', async () => {
  const d = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: SCHEMA } })
  assert.equal(d.status, 200, d.text)
  const r = await mutate([
    { createOrReplace: { _id: 'p1', _type: 'project', title: 'Launch', due: '2026-11-01', openTasks: 999 } },
    { createOrReplace: { _id: 'p2', _type: 'project', title: 'Quiet', due: '2027-01-01' } },
    { createOrReplace: { _id: 'p3', _type: 'project', title: 'Busy', due: '2026-10-01' } },
    { createOrReplace: { _id: 't1', _type: 'task', title: 'A', status: 'todo', points: 3, due: '2026-12-10', project: ref('p1') } },
    { createOrReplace: { _id: 't2', _type: 'task', title: 'B', status: 'done', points: 5, done: true, project: ref('p1') } },
    { createOrReplace: { _id: 't3', _type: 'task', title: 'C', status: 'doing', points: 2, project: ref('p3') } },
    { createOrReplace: { _id: 't4', _type: 'task', title: 'D', status: 'todo', points: 1, project: ref('p3') } },
    { createOrReplace: { _id: 't5', _type: 'task', title: 'E', status: 'todo', points: 1, project: ref('p3') } },
    // A private task (per-document visibility), a template of a task and a note (a private type), all on p1.
    { createOrReplace: { _id: 'tsecret', _type: 'task', title: 'SECRET TASK', status: 'todo', points: 50, project: ref('p1'), _visibility: 'private' } },
    { createOrReplace: { _id: 'ttpl', _type: 'task', title: 'Template task', status: 'todo', points: 100, project: ref('p1'), _template: true } },
    { createOrReplace: { _id: 'n1', _type: 'note', title: 'SECRET NOTE', secretScore: 7, project: ref('p1') } },
  ])
  assert.equal(r.status, 200, r.text)
  // A value sent for a computed field is never stored.
  const raw = h.app.store.load(h.app.dataset(h.app.project(h.pid))).get('p1')
  assert.equal((raw as any).openTasks, undefined)
})

test('views: computed columns, filters and sorts (table, board, list, gallery and calendar)', async () => {
  const all = await rows({ columns: ['openTasks', 'points', 'nextDue', 'overdue', 'label', 'statuses', 'noteCount'], sort: [{ field: 'openTasks', dir: 'desc' }] })
  assert.deepEqual(all.rows.map((r: any) => [r._id, r.values.openTasks]), [['p3', 3], ['p1', 2], ['p2', 0]])
  const p1 = all.rows.find((r: any) => r._id === 'p1').values
  assert.deepEqual(p1, { openTasks: 2, points: 58, nextDue: '2026-12-10', overdue: true, label: 'Launch (2 open)', statuses: ['todo', 'done', 'todo'], noteCount: 1 })
  assert.match(all.groq.query, /"openTasks": \(count\(\*\[_type == "task"/)
  assert.deepEqual((await rows({ filter: [{ field: 'openTasks', op: '>=', value: 3 }] })).rows.map((r: any) => r._id), ['p3'])
  assert.deepEqual((await rows({ filter: [{ field: 'overdue', op: 'true' }], sort: [{ field: 'title', dir: 'asc' }] })).rows.map((r: any) => r._id), ['p3', 'p1'], 'Busy, Launch')
  assert.deepEqual((await rows({ filter: [{ field: 'label', op: 'match', value: 'Quiet*' }] })).rows.map((r: any) => r._id), ['p2'])
  assert.deepEqual((await rows({ filter: [{ field: 'nextDue', op: 'defined' }] })).rows.map((r: any) => r._id), ['p1'])
  assert.deepEqual((await rows({ filter: [{ field: 'statuses', op: 'defined' }] })).rows.length, 3, 'a list: defined and !defined only')
  // Board grouped by a formula, a calendar on a rollup's date, a list and a gallery with computed properties.
  const board = await rows({ kind: 'board', groupBy: 'overdue', columns: ['openTasks'] })
  assert.deepEqual(board.groups.map((g: any) => [g.value, g.count]), [[true, 2], [false, 1], [null, 0]])
  // A calendar places documents by a stored date (it moves them by writing it); computed values are its properties and filters.
  const cal = await rows({ kind: 'calendar', date: 'due', columns: ['openTasks'], filter: [{ field: 'openTasks', op: '>', value: 0 }] })
  assert.deepEqual(cal.rows.map((r: any) => [r._id, r.start, r.values.openTasks]), [['p1', '2026-11-01', 2], ['p3', '2026-10-01', 3]])
  const calBad = await h.call('POST', `/v1/projects/${h.pid}/datasets/production/views/default.project.table/rows`, { body: { view: { type: 'project', kind: 'calendar', name: 'x', date: 'nextDue' } } })
  assert.equal(calBad.status, 422, calBad.text)
  assert.equal((await rows({ kind: 'list', columns: ['openTasks'] })).rows.length, 3)
  assert.equal((await rows({ kind: 'gallery', cover: 'none', columns: ['overdue'] })).rows.find((r: any) => r._id === 'p2').values.overdue, false)
  // Operators that do not apply to the value are refused at save, like for stored fields.
  const bad = await h.call('POST', `/v1/projects/${h.pid}/datasets/production/views/default.project.table/rows`, { body: { view: { type: 'project', kind: 'table', name: 'x', filter: [{ field: 'statuses', op: '==', value: 'x' }] } } })
  assert.equal(bad.status, 422, bad.text)
  // A record view cannot fill a computed field.
  const form = await h.call('POST', `/v1/projects/${h.pid}/datasets/production/views/default.project.table/rows`, { body: { view: { type: 'project', kind: 'record', name: 'x', columns: ['title', 'openTasks'] } } })
  assert.equal(form.status, 422, form.text)
  assert.match(form.text, /it is computed/)
})

test('permissions: a rollup counts only what the reader may read; templates never count', async () => {
  // Owner: every task except the template, the private task, and the private note.
  const owner = (await rows({ columns: ['openTasks', 'points', 'noteCount'] })).rows.find((r: any) => r._id === 'p1').values
  assert.deepEqual(owner, { openTasks: 2, points: 58, noteCount: 1 })
  // A read token: no private documents, no private types.
  const site = await h.token(['content:read'])
  const s = (await rows({ columns: ['openTasks', 'points', 'noteCount', 'statuses'] }, { token: site }, 'published')).rows.find((r: any) => r._id === 'p1')
  assert.deepEqual(s.values, { openTasks: 1, points: 8, noteCount: 0, statuses: ['todo', 'done'] })
  // A role that reads projects only (types.read): nothing of the tasks counts.
  const role = await h.call('POST', `/v1/projects/${h.pid}/roles`, { body: { name: 'Projects only', permissions: ['content:read'], types: { read: ['project'] } } })
  assert.equal(role.status, 201, role.text)
  const m = await h.member('projects@computed.test', role.json.role.id)
  const scoped = (await rows({ columns: ['openTasks', 'points', 'label'] }, { cookie: m.cookie, csrf: m.csrf })).rows.find((r: any) => r._id === 'p1')
  assert.deepEqual(scoped.values, { openTasks: 0, points: 0, label: 'Launch (0 open)' })
  // Anonymous readers of the public dataset: the same as the read token, through /query with the schema's groq.
  const schema = await h.call('GET', `/v1/projects/${h.pid}/schema`)
  const groq = JSON.stringify(schema.json).includes('"groq"') ? (schema.json.expanded ?? schema.json.schema ?? schema.json).types?.find?.((t: any) => t.name === 'project')?.fields?.find((f: any) => f.name === 'points')?.groq : null
  const expr = groq ?? new SchemaIndex(SCHEMA).get('project')!.fields.find((f) => f.name === 'points')!.groq
  const q = await h.call('POST', `${P}/data/query/production`, { anonymous: true, body: { query: `*[_id == "p1"][0]{"points": ${expr}}` } })
  assert.equal(q.status, 200, q.text)
  assert.deepEqual(q.json.result, { points: 8 })
  // read_page follows the caller too.
  const pageSite = await mcp(site, 'get_document', { format: 'text',  id: 'p1' })
  assert.equal(pageSite.error, false, JSON.stringify(pageSite.data))
  assert.deepEqual(pageSite.data.properties.find((p: any) => p.name === 'points'), { name: 'points', title: 'points', kind: 'rollup', value: 8, text: '8', returns: 'number' })
  assert.doesNotMatch(JSON.stringify(pageSite.data), /SECRET|secretScore/)
})

test('read_page and get_schema: computed properties with their values; the digest describes them', async () => {
  const admin = await h.token(['admin'])
  const page = await mcp(admin, 'get_document', { format: 'text',  id: 'p1' })
  assert.equal(page.error, false, JSON.stringify(page.data))
  const props = Object.fromEntries(page.data.properties.map((p: any) => [p.name, [p.kind, p.value, p.returns]]))
  assert.deepEqual(props.openTasks, ['rollup', 2, 'number'])
  assert.deepEqual(props.overdue, ['formula', true, 'boolean'])
  assert.match(page.data.text, /Open tasks: 2/)
  assert.match(page.data.text, /overdue: yes/)
  const schema = await mcp(admin, 'get_schema', {})
  const digest = typeof schema.data === 'string' ? schema.data : JSON.stringify(schema.data)
  assert.match(digest, /openTasks:rollup\(count tasks where status != "done"\) → number, computed/)
  assert.match(digest, /overdue:formula\(openTasks > 0 && due < "2026-11-23"\) → boolean, computed/)
  // upsert_type takes the new types and refuses a broken one with the code and the hint.
  const live = await h.call('PUT', `/v1/projects/${h.pid}/schema/owner`, { body: { owner: 'live' } })
  assert.equal(live.status, 200, live.text)
  const okType = await mcp(admin, 'upsert_type', { definition: { ...TYPES[0], fields: [...TYPES[0].fields, rollup({ relation: 'tasks', property: 'points', calc: 'max' }, 'maxPoints')] }, dryRun: true })
  assert.equal(okType.error, false, JSON.stringify(okType.data))
  const badType = await mcp(admin, 'upsert_type', { definition: { ...TYPES[0], fields: [...TYPES[0].fields, rollup({ relation: 'tasks', property: 'title', calc: 'max' }, 'maxPoints')] }, dryRun: true })
  assert.equal(badType.error, true)
  assert.match(JSON.stringify(badType.data), /rollup_calc_mismatch/)
})

test('preview: a draft rollup is checked, compiled and computed on a sample as the caller reads it; denials', async () => {
  const url = `/v1/projects/${h.pid}/schema/types/project/computed-preview`
  const draft = { ...TYPES[0], fields: [...TYPES[0].fields, rollup({ relation: 'tasks', property: 'points', calc: 'max' }, 'maxPoints')] }
  const ok = await h.call('POST', url, { body: { definition: draft, field: 'maxPoints', id: 'p1' } })
  assert.equal(ok.status, 200, ok.text)
  assert.deepEqual({ ...ok.json, groq: undefined }, { field: 'maxPoints', type: 'project', groq: undefined, returns: 'number', issues: [], dataset: 'production', sample: { _id: 'p1', title: 'Launch' }, value: 50 })
  assert.match(ok.json.groq, /^\(math::max\(\*\[_type == "task"/)
  // Without an id: the most recent document whose value says something (only p1 has a note).
  assert.deepEqual((await h.call('POST', url, { body: { field: 'noteCount' } })).json.sample, { _id: 'p1', title: 'Launch' })
  // The saved type, without a definition; a broken draft answers its problems, with no value.
  assert.equal((await h.call('POST', url, { body: { field: 'openTasks', id: 'p3' } })).json.value, 3)
  const broken = await h.call('POST', url, { body: { definition: { ...draft, fields: [...TYPES[0].fields, rollup({ relation: 'tasks', property: 'title', calc: 'max' }, 'maxPoints')] }, field: 'maxPoints' } })
  assert.equal(broken.status, 200, broken.text)
  assert.equal(broken.json.groq, null)
  assert.deepEqual(broken.json.issues.map((i: any) => [i.code, i.path]), [['rollup_calc_mismatch', 'fields[20].options.calc']])
  assert.equal((await h.call('POST', url, { body: { field: 'title' } })).status, 400)
  // Without `dataset`: the project's default dataset, not a fixed "production".
  h.app.admin.createDataset(h.pid, 'stage', 'public')
  assert.equal((await h.call('PATCH', `/v1/projects/${h.pid}/datasets/stage`, { body: { default: true } })).status, 200)
  const staged = await h.call('POST', url, { body: { field: 'openTasks' } })
  assert.equal(staged.status, 200, staged.text)
  assert.equal(staged.json.dataset, 'stage')
  assert.equal(staged.json.sample, null, 'no projects in the new dataset')
  assert.equal((await h.call('PATCH', `/v1/projects/${h.pid}/datasets/production`, { body: { default: true } })).status, 200)
  // Denials: without schema:write, and the value never counts what the caller cannot read (MCP, a schema-only token).
  const reader = await h.token(['content:read'])
  assert.equal((await h.call('POST', url, { token: reader, body: { field: 'openTasks' } })).status, 403)
  const builder = await h.token(['schema:write', 'content:read'])
  // 0.121: agents preview through call_api (preview_computed_field only forwarded to this route).
  const viaMcp = await mcp(builder, 'call_api', { method: 'POST', path: url, body: { field: 'points', id: 'p1' } })
  assert.equal(viaMcp.error, false, JSON.stringify(viaMcp.data))
  assert.equal(viaMcp.data.value, 8, 'no private task, no template')
  const denied = await mcp(reader, 'call_api', { method: 'POST', path: url, body: { field: 'points' } })
  assert.equal(denied.error, true)
})

test('review (N2): a view of several large computed columns is longer than a caller\'s 10 KB query, and still answers', async () => {
  const live = await h.call('PUT', `/v1/projects/${h.pid}/schema/owner`, { body: { owner: 'live' } })
  assert.equal(live.status, 200, live.text)
  // 0.93: a formula is as long as what it reads (each computed field once), so make the expressions long themselves.
  const wide = (i: number) => formula(`openTasks + length("${'x'.repeat(1900)}") * 0 + ${i}`, 'number', `wide${i}`)
  const put = await h.call('PUT', `/v1/projects/${h.pid}/schema/types/project`, { body: { ...TYPES[0], fields: [...TYPES[0].fields, wide(1), wide(2), wide(3), wide(4)] } })
  assert.equal(put.status, 200, put.text)
  const r = await rows({ columns: ['wide1', 'wide2', 'wide3', 'wide4'], filter: [{ field: 'wide1', op: '>', value: 1 }], sort: [{ field: 'wide2', dir: 'desc' }] })
  assert.ok(r.groq.query.length > 10_000, String(r.groq.query.length))
  assert.deepEqual(r.rows.map((x: any) => [x._id, x.values.wide1]), [['p3', 4], ['p1', 3]])
})

test('performance: a 500-row view with rollups and a formula filters, sorts and pages without a query per row', async () => {
  const docs: unknown[] = []
  for (let i = 0; i < 500; i++) {
    docs.push({ createOrReplace: { _id: `bp${i}`, _type: 'project', title: `Bulk ${i}`, due: '2026-01-01' } })
    for (let j = 0; j < 4; j++) docs.push({ createOrReplace: { _id: `bt${i}-${j}`, _type: 'task', title: `T${j}`, status: j === 0 ? 'done' : 'todo', points: j, project: ref(`bp${i}`) } })
  }
  for (let i = 0; i < docs.length; i += 500) assert.equal((await mutate(docs.slice(i, i + 500))).status, 200)
  const started = performance.now()
  const r = await rows({ columns: ['openTasks', 'points', 'overdue'], filter: [{ field: 'overdue', op: 'true' }], sort: [{ field: 'points', dir: 'desc' }], }, {}, 'drafts')
  const ms = performance.now() - started
  assert.ok(r.total >= 500, String(r.total))
  assert.equal(r.rows[0].values.points, 58)
  assert.ok(ms < 3000, `${ms.toFixed(0)} ms`)
})
