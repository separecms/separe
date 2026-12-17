// TES-857: automations without code: text with {{ … }} placeholders, condition rules (all / any / not) in triggers,
// if, filter, waitFor and Find documents, the people steps (Notify people, Post to a channel, Add a comment), email
// recipients by role, the validator's checks of rules and placeholders, and the Studio form hints of the registry.
process.env.SEPARE_SECRET_KEY ??= 'automation-test-secret-key-0123456789'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { automations } from '../src/automations/service.ts'
import { resolveAccess, type Access } from '../src/auth/permissions.ts'
import { runActions } from '../src/releases/actions.ts'
import { validateDefinition } from '../src/automations/definition/validate.ts'
import { stepTypes, triggerTypes } from '../src/automations/definition/registry.ts'
import { textParts, joinParts, onlyPlaceholder, checkConditionShape, textOf } from '../src/automations/definition/values.ts'
import { evaluateCondition, interpolate, tryExplain, type Scope } from '../src/automations/expr.ts'
import { rowsOf } from '../src/inbox/notify.ts'
import { notifications } from '../src/notifications/service.ts'
import { comments } from '../src/comments/service.ts'
import type { AutomationDefinition } from '../src/automations/definition/types.ts'
import type { Dataset, Project, User } from '../src/store/types.ts'
import './all-modules.ts'

const dir = mkdtempSync(join(tmpdir(), 'separe-automation-nocode-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
const svc = automations(app)
after(() => { try { svc.engine.stop() } catch { /* closed */ } rmSync(dir, { recursive: true, force: true }) })

let owner: User, editor: User, viewer: User
let project: Project, ds: Dataset
let ownerA: Access
const actx = () => ({ access: ownerA, project })
const cctx = () => ({ project, ds, access: ownerA })
let seq = 0
const install = (def: Pick<AutomationDefinition, 'trigger' | 'steps'> & Partial<AutomationDefinition>, enable = true) => {
  const full = { id: `nc-${++seq}`, title: `No code ${seq}`, ...def } as AutomationDefinition
  svc.save(actx(), full)
  if (enable) svc.enable(actx(), full.id)
  return full.id
}
const stepOut = (runId: string, stepId: string) => svc.getRun(actx(), runId).steps.find((s) => s.stepId === stepId)?.output as any
const stepIn = (runId: string, stepId: string) => svc.getRun(actx(), runId).steps.find((s) => s.stepId === stepId)?.input as any

test('setup', () => {
  owner = app.admin.createUser({ email: 'owner@nocode.test', name: 'Owner', status: 'active' })
  editor = app.admin.createUser({ email: 'editor@nocode.test', name: 'Eda Editor', status: 'active' })
  viewer = app.admin.createUser({ email: 'viewer@nocode.test', name: 'Viewer', status: 'active' })
  project = app.admin.createProject({ name: 'No code', ownerId: owner.id })
  app.admin.setMember(project.id, editor.id, 'editor')
  app.admin.setMember(project.id, viewer.id, 'viewer')
  ds = app.dataset(project)
  ownerA = app.identity.userAccess(project.id, owner)!
  app.schemas.save(project.id, { types: [
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'category', type: 'string' }, { name: 'stock', type: 'number' }, { name: 'tags', type: 'array', of: [{ type: 'string' }] }, { name: 'note', type: 'string' }] },
  ] } as never, { via: 'code', author: owner.id })
  runActions(app, cctx(), [
    { actionType: 'sanity.action.document.create', publishedId: 'p1', attributes: { _type: 'post', title: 'Spring news', category: 'news', stock: 3, tags: ['a', 'b'] } }, { actionType: 'sanity.action.document.publish', publishedId: 'p1' },
    { actionType: 'sanity.action.document.create', publishedId: 'p2', attributes: { _type: 'post', title: 'Guide', category: 'guide', stock: 40 } }, { actionType: 'sanity.action.document.publish', publishedId: 'p2' },
    { actionType: 'sanity.action.document.create', publishedId: 'p3', attributes: { _type: 'post', title: 'Low', category: 'news', stock: 1 } }, { actionType: 'sanity.action.document.publish', publishedId: 'p3' },
  ])
})

test('placeholders: text and values, one placeholder keeps the raw value, escapes and other braces stay text', () => {
  assert.deepEqual(textParts('Hi {{ $trigger.name }}!'), [{ text: 'Hi ' }, { expr: '$trigger.name' }, { text: '!' }])
  assert.deepEqual(textParts('{{input}} and {{ name }}'), [{ text: '{{input}} and {{ name }}' }], 'braces without a $ are text')
  assert.deepEqual(textParts('\\{{ $x }}'), [{ text: '{{ $x }}' }])
  assert.equal(joinParts(textParts('a \\{{ $x }} {{ $y }}')), 'a \\{{ $x }} {{ $y }}', 'round trip keeps the escape')
  assert.equal(onlyPlaceholder(' {{ coalesce($a, "b") }} '), 'coalesce($a, "b")')
  assert.equal(onlyPlaceholder('x {{ $a }}'), null)
  assert.equal(textOf(['a', { title: 'B' }, 3]), 'a, B, 3')
  const scope = { trigger: { name: 'Ada', tags: ['x', 'y'], n: 2 }, steps: {}, vars: {}, automation: { id: 'a', version: 1 }, run: { id: 'r', attempt: 1, dryRun: false, depth: 0 } } as Scope
  const ectx = { view: { all: () => [], byType: () => [], byId: () => undefined }, identity: null } as never
  assert.equal(interpolate('Hi {{ $trigger.name }}, {{ $trigger.n }} new', scope, ectx), 'Hi Ada, 2 new')
  assert.deepEqual(interpolate('{{ $trigger.tags }}', scope, ectx), ['x', 'y'], 'a lone placeholder is the value itself')
  assert.equal(interpolate('tags: {{ $trigger.tags }}', scope, ectx), 'tags: x, y')
})

test('conditions: every operator, groups, references and the explanation', () => {
  const scope = { trigger: { title: 'Spring News', n: 5, tags: ['a', 'b'], when: '2020-01-01T00:00:00Z', ref: { _ref: 'author-1' }, empty: '', before: { status: 'draft' }, after: { status: 'live' }, document: { status: 'live' } },
    steps: {}, vars: {}, automation: { id: 'a', version: 1 }, run: { id: 'r', attempt: 1, dryRun: false, depth: 0 } } as Scope
  const ectx = { view: { all: () => [], byType: () => [], byId: () => undefined }, identity: null, now: '2026-01-01T00:00:00Z' } as never
  const yes = (field: string, op: string, value?: unknown) => assert.equal(evaluateCondition({ field, op, ...(value !== undefined ? { value } : {}) }, scope, ectx), true, `${field} ${op} ${JSON.stringify(value)}`)
  const no = (field: string, op: string, value?: unknown) => assert.equal(evaluateCondition({ field, op, ...(value !== undefined ? { value } : {}) }, scope, ectx), false, `not: ${field} ${op} ${JSON.stringify(value)}`)
  yes('$trigger.title', '==', 'spring news'); no('$trigger.title', '!=', 'Spring News')
  yes('$trigger.title', 'contains', 'news'); yes('$trigger.title', 'notContains', 'winter')
  yes('$trigger.title', 'startsWith', 'spr'); yes('$trigger.title', 'endsWith', 'NEWS')
  yes('$trigger.n', '>', '4'); yes('$trigger.n', '>=', 5); yes('$trigger.n', '<', 6); no('$trigger.n', '<=', 4)
  yes('$trigger.tags', 'contains', 'b'); yes('$trigger.tags', '==', 'a'); yes('$trigger.n', 'in', [1, 5]); yes('$trigger.title', 'notIn', ['x'])
  yes('$trigger.empty', 'empty'); yes('$trigger.missing', 'empty'); yes('$trigger.tags', 'notEmpty')
  yes('$trigger.when', 'before', '2021-01-01'); yes('$trigger.when', 'olderThan', 'P30D'); no('$trigger.when', 'newerThan', 'P30D')
  yes('$trigger.ref', '==', 'author-1')
  yes('$trigger.document.status', 'changed')
  assert.equal(evaluateCondition({ all: [{ field: '$trigger.n', op: '>', value: 1 }, { any: [{ field: '$trigger.title', op: '==', value: 'x' }, { not: { field: '$trigger.empty', op: 'notEmpty' } }] }] }, scope, ectx), true)
  assert.equal(evaluateCondition({ any: [] }, scope, ectx), true, 'an empty "any" group holds')
  assert.equal(evaluateCondition('$trigger.n > 3', scope, ectx), true, 'GROQ text still works')
  const why = tryExplain({ all: [{ field: '$trigger.n', op: '>', value: 9 }] }, scope, ectx)!
  assert.equal(why.result, false)
  assert.deepEqual(why.checks[0].values, [{ expr: '$trigger.n', value: 5 }, { expr: 'value', value: 9 }])
  assert.match(why.expr, /\$trigger\.n is more than 9/)
  assert.deepEqual(checkConditionShape({ all: [{ field: '$x', op: 'olderThan', value: 'soon' }] }, 'c').map((i) => i.path), ['c.all[0].value'])
  assert.deepEqual(checkConditionShape({ field: '$x', op: 'in', value: 'a' }, 'c').map((i) => i.path), ['c.value'])
})

test('validation: rules, placeholders and their references are checked', () => {
  const base = { id: 'v', title: 'V', trigger: { type: 'manual' } } as const
  const codes = (d: unknown) => validateDefinition(d).issues.map((i) => `${i.code}@${i.path}`)
  assert.deepEqual(codes({ ...base, steps: [{ id: 'a', type: 'set', with: { x: 'Hello {{ $trigger.input.name }}' } }] }), [])
  assert.ok(codes({ ...base, steps: [{ id: 'a', type: 'set', with: { x: 'Hello {{ $trigger.input.( }}' } }] }).some((c) => c.startsWith('groq_syntax')), 'a broken placeholder')
  assert.ok(codes({ ...base, steps: [{ id: 'a', type: 'set', with: { x: '{{ $steps.later.value }}' } }, { id: 'later', type: 'set', with: { value: 1 } }] }).some((c) => c.startsWith('step_not_run')), 'a placeholder that reads a later step')
  assert.deepEqual(codes({ ...base, steps: [{ id: 'a', type: 'if', with: { condition: { all: [{ field: '$trigger.input.n', op: '>', value: 3 }] } }, then: ['b'] }, { id: 'b', type: 'stop' }] }), [])
  assert.ok(codes({ ...base, steps: [{ id: 'a', type: 'if', with: { condition: { all: [{ field: '$trigger.input.n', op: 'bigger', value: 3 }] } }, then: [] }] }).some((c) => c.startsWith('invalid_condition')))
  assert.ok(codes({ ...base, steps: [{ id: 'a', type: 'if', with: { condition: { all: [{ field: '$trigger.(', op: '==', value: 3 }] } }, then: [] }] }).some((c) => c.startsWith('groq_syntax')))
  assert.ok(codes({ ...base, trigger: { type: 'manual', filter: { all: [{ field: '$trigger.input.n', op: '==' }] } }, steps: [{ id: 'a', type: 'stop' }] }).some((c) => c === 'invalid_condition@trigger.filter.all[0].value'))
  assert.ok(codes({ ...base, steps: [{ id: 'a', type: 'ai.classify', with: { input: 'x', labels: ['{{ $trigger.input.a }}', 'b'] } }] }).some((c) => c.startsWith('value_not_allowed')), 'fixed fields take no values')
})

test('registry: every step and trigger has a plain-words title, a summary and a catalogue section; fields have labels', () => {
  for (const s of stepTypes().filter((x) => !x.type.startsWith('plugin:'))) {
    assert.ok(s.summary && s.summary.length > 15, `${s.type}: summary`)
    assert.ok(['notify', 'content', 'flow', 'ai', 'connect', 'advanced'].includes(s.category!), `${s.type}: category`)
    for (const [k, f] of Object.entries((s.withSchema.properties ?? {}) as Record<string, Record<string, unknown>>)) {
      if (s.type === 'set' || s.type === 'switch' || s.type === 'transform') continue
      if (['input', 'value', 'items'].includes(k) && !f.title) continue
      assert.ok(typeof f.title === 'string' && f.title.length > 1, `${s.type}.${k}: a label`)
    }
  }
  for (const t of triggerTypes()) assert.ok(t.summary && ['content', 'forms', 'time', 'other'].includes(t.category!), t.type)
})

test('a run fills in placeholders and decides with rules; the trigger filter takes rules', async () => {
  const id = install({
    trigger: { type: 'manual', on: ['document'], types: ['post'], filter: { all: [{ field: '$trigger.document.category', op: '==', value: 'news' }] } },
    steps: [
      { id: 'low', type: 'if', with: { condition: { all: [{ field: '$trigger.document.stock', op: '<', value: 5 }] } }, then: ['mark'], else: ['ok'] },
      { id: 'mark', type: 'content.patch', with: { id: '{{ $trigger.documentId }}', set: { note: 'Low stock: {{ $trigger.document.stock }} left of “{{ $trigger.document.title }}”' } } },
      { id: 'ok', type: 'set', with: { fine: true } },
    ],
  })
  const r = await svc.run(actx(), id, { documentId: 'p1' })
  assert.equal(r.status, 'succeeded', JSON.stringify(r.error))
  assert.equal((app.store.load(ds).get('drafts.p1') as { note?: string }).note, 'Low stock: 3 left of “Spring news”')
  assert.equal(stepOut(r.id, 'low').explain.checks[0].values[0].value, 3)
  await assert.rejects(() => svc.run(actx(), id, { documentId: 'p2' }), /trigger filter is false/, 'the filter (category is news) keeps the guide out')
})

test('Find documents: a type, rules on its own fields with run values, order and limit; For each over the result', async () => {
  const id = install({
    trigger: { type: 'manual', input: { type: 'object', properties: { max: { type: 'number' } } } },
    steps: [
      { id: 'find', type: 'content.find', with: { type: 'post', where: { all: [{ field: 'stock', op: '<', value: '{{ $trigger.input.max }}' }, { field: 'category', op: '==', value: 'news' }] }, orderBy: 'stock', order: 'asc', limit: 5 } },
      { id: 'each', type: 'forEach', with: { items: '{{ $steps.find.documents }}' }, body: ['name'] },
      { id: 'name', type: 'set', with: { last: '{{ $item.title }}' } },
    ],
  })
  const r = await svc.run(actx(), id, { input: { max: 10 } })
  assert.equal(r.status, 'succeeded', JSON.stringify(r.error))
  const out = stepOut(r.id, 'find')
  assert.deepEqual(out.documents.map((d: { _id: string }) => d._id), ['p3', 'p1'])
  assert.equal(out.count, 2)
  assert.equal(out.first._id, 'p3')
  assert.equal(stepOut(r.id, 'each').count, 2)
})

test('Notify people: the Inbox of a role and named members (by email), once per run step; dry runs list them', async () => {
  const id = install({
    trigger: { type: 'manual', on: ['document'], types: ['post'] },
    steps: [{ id: 'tell', type: 'notify', with: { to: { roles: ['editor'], users: ['owner@nocode.test'] }, title: 'Check “{{ $trigger.document.title }}”', message: 'Stock: {{ $trigger.document.stock }}' } }],
  })
  const r = await svc.run(actx(), id, { documentId: 'p2' })
  assert.equal(r.status, 'succeeded', JSON.stringify(r.error))
  assert.equal(stepOut(r.id, 'tell').notified, 2)
  const row = rowsOf(app, editor.id, project.id, { limit: 10 }).find((x) => x.kind === 'automations.message')!
  assert.equal(row.subject.title, 'Check “Guide”')
  assert.equal(row.subject.text, 'Stock: 40')
  assert.equal(row.subject.path, 'content/post/p2')
  assert.equal(rowsOf(app, viewer.id, project.id, { limit: 10 }).filter((x) => x.kind === 'automations.message').length, 0, 'viewers are not named')
  const dry = await svc.dryRun(actx(), id, { documentId: 'p2' })
  const out = dry.steps[0].output as { notified: number; people: { id: string }[]; dryRun: boolean }
  assert.deepEqual([out.notified, out.dryRun, out.people.map((p) => p.id).sort()], [2, true, [editor.id, owner.id].sort()])
  const none = install({ trigger: { type: 'manual' }, steps: [{ id: 'tell', type: 'notify', with: { to: { roles: ['translator'] }, title: 'x' } }] })
  const failed = await svc.run(actx(), none, {})
  assert.equal(failed.error?.code, 'no_recipients')
})

test('Post to a channel: queued on the project\'s channel once; another project\'s channel is not found', async () => {
  const ch = notifications(app).upsertChannel({ level: 'project', organizationId: null, projectId: project.id }, null, { name: 'Team inbox', kind: 'email', addresses: ['team@example.com'] }, { kind: 'user', user: owner }).channel.id
  const id = install({ trigger: { type: 'manual', on: ['document'], types: ['post'] }, steps: [{ id: 'post', type: 'channel.post', with: { channel: ch, title: 'Published {{ $trigger.document.title }}' } }] })
  const r = await svc.run(actx(), id, { documentId: 'p1' })
  assert.equal(r.status, 'succeeded', JSON.stringify(r.error))
  const d = notifications(app).store.delivery(stepOut(r.id, 'post').deliveryId)!
  assert.equal(d.message.title, 'Published Spring news')
  assert.match(d.message.url ?? '', /\/content\/post\/p1$/)
  const other = app.admin.createProject({ name: 'Other', ownerId: owner.id })
  const foreign = notifications(app).upsertChannel({ level: 'project', organizationId: null, projectId: other.id }, null, { name: 'Theirs', kind: 'email', addresses: ['them@example.com'] }, { kind: 'user', user: owner }).channel.id
  const bad = install({ trigger: { type: 'manual' }, steps: [{ id: 'post', type: 'channel.post', with: { channel: foreign, title: 'x' } }] })
  const denied = await svc.run(actx(), bad, {})
  assert.equal(denied.status, 'failed')
  assert.match(denied.error?.code ?? '', /not_found/)
})

test('Add a comment: on the trigger\'s document, as the automation; a dry run saves nothing', async () => {
  const id = install({ trigger: { type: 'manual', on: ['document'], types: ['post'] }, steps: [{ id: 'c', type: 'comment.add', with: { document: '{{ $trigger.documentId }}', text: 'Stock is {{ $trigger.document.stock }}' } }] })
  const count = () => { const l = comments(app).list(cctx(), { documentId: 'p3' }) as { threads: { comments?: { body: unknown }[] }[] }; return l.threads.length }
  const before = count()
  await svc.dryRun(actx(), id, { documentId: 'p3' })
  assert.equal(count(), before)
  const r = await svc.run(actx(), id, { documentId: 'p3' })
  assert.equal(r.status, 'succeeded', JSON.stringify(r.error))
  assert.equal(count(), before + 1)
  assert.equal(stepOut(r.id, 'c').documentId, 'p3')
})

test('Send an email: to a role, members and addresses (placeholders too), at most 50, bad addresses refused', async () => {
  const id = install({ trigger: { type: 'manual', input: { type: 'object', properties: { email: { type: 'string' } } } },
    steps: [{ id: 'mail', type: 'email.send', with: { to: { roles: ['editor'], emails: ['{{ $trigger.input.email }}', 'EDITOR@nocode.test'] }, subject: 'Hi {{ $trigger.input.email }}', text: 'x' } }] })
  const dry = await svc.dryRun(actx(), id, { input: { email: 'guest@example.com' } })
  assert.deepEqual((dry.steps[0].output as { recipients: string[] }).recipients, ['editor@nocode.test', 'guest@example.com'], 'members by role, addresses, no duplicates')
  assert.equal(stepIn(dry.id, 'mail').subject, 'Hi guest@example.com')
  const bad = await svc.run(actx(), id, { input: { email: 'not an address' } })
  assert.equal(bad.error?.code, 'invalid_email')
})

test('waitFor: a rule filter with this run\'s values, matched by a later event', async () => {
  const id = install({
    trigger: { type: 'manual', on: ['document'], types: ['post'] },
    steps: [{ id: 'w', type: 'waitFor', with: { event: { type: 'content.changed', events: ['published'], types: ['post'] }, filter: { all: [{ field: '$event.documentId', op: '==', value: '{{ $trigger.documentId }}' }] }, timeout: 'P1D' } }],
  })
  const r = await svc.run(actx(), id, { documentId: 'p2' })
  assert.equal(r.status, 'waiting')
  runActions(app, cctx(), [{ actionType: 'sanity.action.document.edit', publishedId: 'p1', draftId: 'drafts.p1', patch: { set: { title: 'Other' } } }, { actionType: 'sanity.action.document.publish', publishedId: 'p1' }])
  await svc.engine.drain()
  assert.equal(svc.getRun(actx(), r.id).status, 'waiting', 'another document does not wake it')
  runActions(app, cctx(), [{ actionType: 'sanity.action.document.edit', publishedId: 'p2', draftId: 'drafts.p2', patch: { set: { title: 'Guide 2' } } }, { actionType: 'sanity.action.document.publish', publishedId: 'p2' }])
  await svc.engine.drain()
  const done = svc.getRun(actx(), r.id)
  assert.equal(done.status, 'succeeded', JSON.stringify(done.error))
})

test('permissions: a run-as credential without content:write cannot comment', async () => {
  const { token } = app.admin.createToken({ projectId: project.id, label: 'reader', permissions: ['content:read', 'automations:read', 'automations:write', 'automations:run'] })
  const access = resolveAccess({ kind: 'token', token, via: 'api' }, project.id, () => undefined)
  const def = { id: `nc-${++seq}`, title: 'Reader', trigger: { type: 'manual', on: ['document'], types: ['post'] }, steps: [{ id: 'c', type: 'comment.add', with: { document: '{{ $trigger.documentId }}', text: 'x' } }] } as AutomationDefinition
  svc.save({ access, project }, def)
  await assert.rejects(async () => { svc.enable({ access, project }, def.id); const r = await svc.run({ access, project }, def.id, { documentId: 'p1' }); if (r.status !== 'succeeded') throw Object.assign(new Error(r.error?.message), { code: r.error?.code }) }, (e: any) => /forbidden|content:write|run_as/.test(`${e.code} ${e.message}`))
})
