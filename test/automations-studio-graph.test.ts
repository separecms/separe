// TES-281: the Studio's pure helpers over automation definitions (admin/src/components/automations/graph.ts): the
// outline and flow the canvas and steps view draw, and the edits they make (connect, delete, rename, reorder, layout).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AutomationDefinition, StepTypeMeta, TriggerTypeMeta } from '../src/automations/definition/types.ts'
import {
  addStep, autoLayout, branchesOf, connect, disconnect, duplicateStep, earlierSteps, idFromType, issueTarget, moveStep, moveToSequence, outline,
  removeStep, renameStep, scopeCompletions, slugify, successor, uniqueId, TRIGGER, NODE_W, NODE_H, makeRoom, placeNear, setPosition,
} from '../admin/src/components/automations/graph.ts'
import './all-modules.ts' // optional modules are off by default; this file runs with every module on

const lead = (): AutomationDefinition => ({
  id: 'lead-routing', title: 'Route big leads',
  trigger: { type: 'form.submitted', form: 'contact' },
  steps: [
    { id: 'classify', type: 'ai.classify', with: { input: { expr: '$trigger.submission.message' } } },
    { id: 'lead', type: 'content.create', with: { document: { expr: '{ "segment": $steps.classify.label }' } } },
    { id: 'isEshop', type: 'if', with: { condition: { expr: '$steps.classify.label == "eshop"' } }, then: ['slack'], else: ['mail', 'mail2'] },
    { id: 'slack', type: 'http.request' },
    { id: 'mail', type: 'email.send' },
    { id: 'mail2', type: 'email.send' },
    { id: 'done', type: 'stop' },
  ],
} as AutomationDefinition)

test('outline: main flow in list order, branch members nested under their container', () => {
  const t = outline(lead())
  assert.deepEqual(t.map((x) => x.id), ['classify', 'lead', 'isEshop', 'done'])
  const ifNode = t[2]
  assert.deepEqual(ifNode.branches.map((b) => [b.key, b.items.map((i) => i.id)]), [['then', ['slack']], ['else', ['mail', 'mail2']]])
  assert.deepEqual(branchesOf({ id: 's', type: 'switch', cases: { a: ['x'], b: [] }, default: ['y'] } as never).map((b) => b.key), ['cases.a', 'cases.b', 'default'])
})

test('successor: list order, explicit next, joins after a branch, end of a forEach body', () => {
  const d = lead()
  assert.deepEqual(successor(d, 'classify'), { id: 'lead', explicit: false, join: false })
  assert.deepEqual(successor(d, 'mail'), { id: 'mail2', explicit: false, join: false })
  assert.deepEqual(successor(d, 'mail2'), { id: 'done', explicit: false, join: true })
  assert.deepEqual(successor(d, 'slack'), { id: 'done', explicit: false, join: true })
  d.steps[0].next = 'isEshop'
  assert.deepEqual(successor(d, 'classify'), { id: 'isEshop', explicit: true, join: false })
  d.steps[0].next = null
  assert.equal(successor(d, 'classify').id, null)
  const loop: AutomationDefinition = { id: 'x', title: 'x', trigger: { type: 'manual' }, steps: [{ id: 'each', type: 'forEach', body: ['a'] } as never, { id: 'a', type: 'set' }, { id: 'b', type: 'set' }] }
  assert.equal(successor(loop, 'a').id, null, 'the body loops back; it does not join the main flow')
})

test('earlierSteps: own sequence and enclosing containers only, never sibling branches', () => {
  const d = lead()
  assert.deepEqual(earlierSteps(d, 'lead'), ['classify'])
  assert.deepEqual(earlierSteps(d, 'mail2'), ['classify', 'lead', 'isEshop', 'mail'])
  assert.ok(!earlierSteps(d, 'mail').includes('slack'))
})

test('connect from a next handle sets next, unless the target is the default successor', () => {
  let d = connect(lead(), 'classify', 'next', 'isEshop')
  assert.equal(d.steps[0].next, 'isEshop')
  d = connect(d, 'classify', 'next', 'lead')
  assert.equal('next' in d.steps[0], false, 'connecting to the default successor clears next')
})

test('connect from a branch handle puts the target at the head of that branch and out of others', () => {
  const d = connect(lead(), 'isEshop', 'then', 'mail')
  const ifStep = d.steps.find((s) => s.id === 'isEshop') as unknown as { then: string[]; else: string[] }
  assert.deepEqual(ifStep.then, ['mail', 'slack'])
  assert.deepEqual(ifStep.else, ['mail2'])
})

test('TES-774: removing a line changes what it means in the definition', () => {
  // A step that simply follows: the flow ends there (next: null); the steps after it stay, unconnected.
  const ended = disconnect(lead(), 'classify', 'next', 'lead')
  assert.equal(ended.steps[0].next, null)
  assert.deepEqual(outline(ended).map((t) => t.id), ['classify', 'lead', 'isEshop', 'done'], 'nothing else moves')
  // A jump: the jump goes, and the flow continues with the following step.
  const jumped = connect(lead(), 'classify', 'next', 'isEshop')
  assert.equal('next' in disconnect(jumped, 'classify', 'next', 'isEshop').steps[0], false)
  // Branch lines, the trigger's line and joins are not fields: unchanged.
  const d = lead()
  assert.equal(disconnect(d, 'isEshop', 'then', 'slack'), d)
  assert.equal(disconnect(d, '$trigger', 'next', 'classify'), d)
})

test('TES-774: inserting a step on a line: between two steps, on a jump, at the start, at the head of a branch', () => {
  const x = { id: 'x', type: 'set' } as AutomationDefinition['steps'][number]
  let d = addStep(lead(), x, { after: 'classify', before: 'lead' })
  assert.deepEqual(outline(d).map((t) => t.id), ['classify', 'x', 'lead', 'isEshop', 'done'])
  // On a jump, the source flows into the new step, which jumps on.
  d = addStep(connect(lead(), 'classify', 'next', 'isEshop'), x, { after: 'classify', before: 'isEshop' })
  assert.equal('next' in d.steps.find((s) => s.id === 'classify')!, false)
  assert.equal(d.steps.find((s) => s.id === 'x')!.next, 'isEshop')
  // Inside a branch, between two steps.
  d = addStep(lead(), x, { after: 'mail', before: 'mail2' })
  assert.deepEqual((d.steps.find((s) => s.id === 'isEshop') as unknown as { else: string[] }).else, ['mail', 'x', 'mail2'])
  // The trigger's line and a branch's first line.
  assert.equal(addStep(lead(), x, { start: true }).steps[0].id, 'x')
  d = addStep(lead(), x, { branch: { parent: 'isEshop', key: 'else' }, index: 0 })
  assert.deepEqual((d.steps.find((s) => s.id === 'isEshop') as unknown as { else: string[] }).else, ['x', 'mail', 'mail2'])
})

test('removeStep drops references and keeps the flow going through the removed step’s next', () => {
  const d0 = lead()
  d0.steps[0].next = 'lead'
  d0.steps[1].next = 'done'
  d0.ui = { positions: { lead: [0, 0], classify: [0, 100] } }
  const d = removeStep(d0, 'lead')
  assert.equal(d.steps[0].next, 'done')
  assert.equal(d.ui?.positions?.lead, undefined)
  const e = removeStep(lead(), 'mail')
  assert.deepEqual((e.steps.find((s) => s.id === 'isEshop') as unknown as { else: string[] }).else, ['mail2'])
})

test('renameStep rewrites branches, next, goto handlers, positions and $steps references', () => {
  const d0 = lead()
  d0.steps[2].onError = 'goto:classify'
  d0.trigger.filter = '$steps.classify.label != null'
  d0.ui = { positions: { classify: [1, 2] } }
  const d = renameStep(d0, 'classify', 'segment')
  assert.equal(d.steps[0].id, 'segment')
  assert.equal(d.steps[2].onError, 'goto:segment')
  assert.deepEqual(d.ui?.positions?.segment, [1, 2])
  assert.match(JSON.stringify(d.steps[1].with), /\$steps\.segment\.label/)
  assert.match(JSON.stringify(d.steps[2].with), /\$steps\.segment\.label/)
  assert.equal(renameStep(d0, 'classify', 'lead'), d0, 'a taken id is refused')
})

test('moveStep reorders within the sequence; moveToSequence moves between branches', () => {
  let d = moveStep(lead(), 'mail2', -1)
  assert.deepEqual((d.steps.find((s) => s.id === 'isEshop') as unknown as { else: string[] }).else, ['mail2', 'mail'])
  d = moveStep(lead(), 'lead', -1)
  assert.deepEqual(outline(d).map((t) => t.id), ['lead', 'classify', 'isEshop', 'done'])
  assert.equal(moveStep(lead(), 'classify', -1).steps[0].id, 'classify', 'the first step stays first')
  // TES-825: saved canvas positions follow the move (the two steps swap places); without positions nothing is added.
  const placed = { ...lead(), ui: { positions: { classify: [0, 100], lead: [0, 200], isEshop: [0, 300] } as Record<string, [number, number]> } }
  assert.deepEqual(moveStep(placed, 'lead', -1).ui?.positions, { classify: [0, 200], lead: [0, 100], isEshop: [0, 300] })
  assert.equal(moveStep(lead(), 'lead', -1).ui, lead().ui)
  d = moveToSequence(lead(), 'done', { parent: 'isEshop', key: 'then' })
  assert.deepEqual((d.steps.find((s) => s.id === 'isEshop') as unknown as { then: string[] }).then, ['slack', 'done'])
})

test('addStep and duplicateStep: after a step, into a branch, unique ids', () => {
  let d = addStep(lead(), { id: 'x', type: 'set' }, { after: 'mail' })
  assert.deepEqual((d.steps.find((s) => s.id === 'isEshop') as unknown as { else: string[] }).else, ['mail', 'x', 'mail2'])
  d = addStep(lead(), { id: 'y', type: 'set' }, { branch: { parent: 'isEshop', key: 'then' }, index: 0 })
  assert.deepEqual((d.steps.find((s) => s.id === 'isEshop') as unknown as { then: string[] }).then, ['y', 'slack'])
  const dup = duplicateStep(lead(), 'isEshop')
  assert.equal(dup.id, 'isEshopCopy')
  const copy = dup.def.steps.find((s) => s.id === 'isEshopCopy') as unknown as { then: string[]; else: string[] }
  assert.deepEqual([copy.then, copy.else], [[], []], 'a copied container starts with empty branches')
  assert.equal(uniqueId(lead(), 'mail'), 'mail3')
  assert.equal(idFromType('http.request'), 'httpRequest')
  assert.equal(idFromType('plugin:shop/sync-stock'), 'syncStock')
  assert.equal(slugify('Route big leads!'), 'route-big-leads')
})

test('autoLayout: every step and empty branch placed, no two nodes overlap', () => {
  const d = lead()
  d.steps.push({ id: 'sw', type: 'switch', cases: { a: [], b: [] }, default: [] } as never)
  const pos = autoLayout(d)
  for (const s of d.steps) assert.ok(pos[s.id], `${s.id} has a position`)
  assert.ok(pos[TRIGGER])
  assert.ok(pos['+sw:cases.a'] && pos['+sw:default'], 'empty branches get placeholders')
  const boxes = d.steps.map((s) => pos[s.id])
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const [a, b] = [boxes[i], boxes[j]]
    assert.ok(Math.abs(a[0] - b[0]) >= NODE_W || Math.abs(a[1] - b[1]) >= NODE_H, `${d.steps[i].id} and ${d.steps[j].id} overlap`)
  }
  assert.ok(pos.slack[1] > pos.isEshop[1] && pos.done[1] > pos.mail2[1], 'top to bottom')
})

test('issueTarget maps validation paths to nodes and fields', () => {
  const d = lead()
  assert.deepEqual(issueTarget(d, 'steps[3].with.url'), { node: 'slack', field: 'with.url' })
  assert.deepEqual(issueTarget(d, 'trigger.filter'), { node: TRIGGER, field: 'filter' })
  assert.deepEqual(issueTarget(d, 'steps.mail.with.to'), { node: 'mail', field: 'with.to' })
  assert.deepEqual(issueTarget(d, 'settings.concurrency'), { node: null, field: 'settings.concurrency' })
})

test('scopeCompletions: $trigger from the scope schema, earlier steps’ outputs, $item inside forEach', () => {
  const metas: StepTypeMeta[] = [
    { type: 'ai.classify', group: 'ai', title: 'Classify', description: '', sideEffect: 'none', withSchema: {}, outputSchema: { type: 'object', properties: { label: { type: 'string' } } }, needs: [], dryRun: 'run' },
    { type: 'forEach', group: 'logic', title: 'For each', description: '', sideEffect: 'none', withSchema: {}, outputSchema: {}, needs: [], dryRun: 'run', branches: ['body'] },
  ]
  const triggers: TriggerTypeMeta[] = [{ type: 'form.submitted', title: 'Form', description: '', schema: {}, scopeSchema: { type: 'object', properties: { submission: { type: 'object', properties: { email: { type: 'string' } } } } } }]
  const d = lead()
  const at = (id: string) => scopeCompletions(d, id, metas, triggers).map((c) => c.label)
  assert.ok(at('lead').includes('$trigger.submission.email'))
  assert.ok(at('lead').includes('$steps.classify.label'))
  assert.ok(!at('classify').some((l) => l.startsWith('$steps.classify')), 'a step cannot read its own output')
  assert.ok(!at(TRIGGER).some((l) => l.startsWith('$steps')), 'the trigger filter sees no steps')
  d.steps.push({ id: 'each', type: 'forEach', body: ['inner'] } as never, { id: 'inner', type: 'set' })
  assert.ok(scopeCompletions(d, 'inner', metas, triggers).some((c) => c.label === '$item'))
  assert.ok(!scopeCompletions(d, 'done', metas, triggers).some((c) => c.label === '$item'))
})

// ---------------------------------------------------------------- 0.10: parallel branches (TES-281 phase 2, WS-T)

const par = (): AutomationDefinition => ({
  id: 'par', title: 'Parallel',
  trigger: { type: 'manual' },
  steps: [
    { id: 'fan', type: 'parallel', branches: [['a1', 'a2'], ['b1'], []] },
    { id: 'a1', type: 'set' }, { id: 'a2', type: 'set' }, { id: 'b1', type: 'set' },
    { id: 'after', type: 'stop' },
  ],
} as AutomationDefinition)

test('parallel: each entry of branches is a branch, nested in the outline, joining the step after the parallel', async () => {
  const { addBranch, removeBranch, emptyBranches, setBranch, hasBranchList } = await import('../admin/src/components/automations/graph.ts')
  const d = par()
  assert.deepEqual(branchesOf(d.steps[0]).map((b) => [b.key, b.label, b.ids]), [['branches.0', 'branch 1', ['a1', 'a2']], ['branches.1', 'branch 2', ['b1']], ['branches.2', 'branch 3', []]])
  assert.deepEqual(branchesOf(d.steps[0], { branches: ['branches'] }).length, 3)
  assert.ok(hasBranchList(d.steps[0]))
  assert.deepEqual(outline(d).map((t) => t.id), ['fan', 'after'])
  assert.deepEqual(outline(d)[0].branches.map((b) => b.items.map((i) => i.id)), [['a1', 'a2'], ['b1'], []])
  assert.deepEqual(successor(d, 'a2'), { id: 'after', explicit: false, join: true })
  assert.deepEqual(successor(d, 'b1'), { id: 'after', explicit: false, join: true })
  // A sibling branch may not have run yet: its outputs are not offered.
  assert.deepEqual(earlierSteps(d, 'b1'), ['fan'])
  assert.deepEqual(earlierSteps(d, 'after'), ['fan'])
  // setBranch, add and remove.
  assert.deepEqual((setBranch(d.steps[0], 'branches.4', ['x']) as { branches: string[][] }).branches, [['a1', 'a2'], ['b1'], [], [], ['x']])
  assert.equal((addBranch(d, 'fan').steps[0] as { branches: string[][] }).branches.length, 4)
  const removed = removeBranch(d, 'fan', 0)
  assert.deepEqual((removed.steps[0] as { branches: string[][] }).branches, [['b1'], []])
  assert.deepEqual(outline(removed).map((t) => t.id), ['fan', 'a1', 'a2', 'after'], 'the removed branch steps join the main flow')
  assert.deepEqual(emptyBranches('parallel'), { branches: [[], []] })
  assert.deepEqual(emptyBranches('switch'), { cases: {}, default: [] })
})

test('parallel: moving and connecting steps between branches', () => {
  const d = par()
  const moved = moveToSequence(d, 'a2', { parent: 'fan', key: 'branches.2' })
  assert.deepEqual((moved.steps[0] as { branches: string[][] }).branches, [['a1'], ['b1'], ['a2']])
  const connected = connect(d, 'fan', 'branches.1', 'a1')
  assert.deepEqual((connected.steps[0] as { branches: string[][] }).branches, [['a2'], ['a1', 'b1'], []])
  assert.deepEqual((removeStep(d, 'b1').steps[0] as { branches: string[][] }).branches, [['a1', 'a2'], [], []])
  assert.deepEqual((renameStep(d, 'a1', 'first').steps[0] as { branches: string[][] }).branches[0], ['first', 'a2'])
  assert.deepEqual((moveStep(d, 'a2', -1).steps[0] as { branches: string[][] }).branches[0], ['a2', 'a1'])
  const dup = duplicateStep(d, 'fan')
  assert.deepEqual((dup.def.steps.find((s) => s.id === dup.id) as { branches: string[][] }).branches, [[], [], []])
  // Branches sit side by side under the parallel step; the empty third branch gets a placeholder.
  const pos = autoLayout(d)
  assert.ok(pos.a1[0] < pos.b1[0] && pos.a1[1] === pos.b1[1])
  assert.ok(pos['+fan:branches.2'])
})

test('TES-774: a step inserted on a line lands under the step before it; the steps below move down to make room', () => {
  const d = { id: 'x', title: 'X', trigger: { type: 'manual' }, steps: [{ id: 'a', type: 'set' }, { id: 'b', type: 'set' }, { id: 'c', type: 'set' }],
    ui: { positions: { a: [0, 140], b: [0, 280], c: [300, 420] } } } as unknown as AutomationDefinition
  const at = placeNear(d, { after: 'a', before: 'b' })!
  assert.deepEqual(at, [0, 140 + NODE_H + 64], 'right under the step before it')
  const roomy = makeRoom(d, at)
  const pos = roomy.ui!.positions!
  assert.deepEqual(pos.a, [0, 140], 'the step above stays')
  assert.deepEqual(pos.b, [0, 280 + NODE_H + 64], 'the step in the way moves down a row')
  assert.deepEqual(pos.c, [300, 420 + NODE_H + 64], 'and so does everything below it')
  const placed = setPosition(addStep(roomy, { id: 'n', type: 'set' } as never, { after: 'a', before: 'b' }), 'n', at)
  const all = Object.entries(placed.ui!.positions!)
  for (const [i, p] of all) for (const [j, q] of all) if (i < j) assert.ok(Math.abs(p[0] - q[0]) >= NODE_W || Math.abs(p[1] - q[1]) >= NODE_H, `${i} and ${j} overlap`)
  // At the end of the flow nothing is in the way: nothing moves.
  const end = placeNear(d, { after: 'c' })!
  assert.equal(makeRoom(d, end), d)
})
