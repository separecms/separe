// TES-1000: the Studio's rules of Craft (admin/src/lib/craft.ts, assistant-suggestions.ts): the list of what a
// conversation changed, which waiting changes "Apply all" takes, the starters, and dictated words in the message box.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyAllOf, changesOf, clock, insertWords, planProgress, projectCreated } from '../admin/src/lib/craft.ts'
import { craftStarters } from '../admin/src/lib/assistant-suggestions.ts'

type Any = any
const NOW = Date.parse('2026-12-24T10:00:00Z')
const LATER = '2026-12-24T11:00:00Z', BEFORE = '2026-12-24T09:00:00Z'
const proposal = (id: string, o: Any = {}): Any => ({ id, kind: 'edit', title: id, type: 'post', typeTitle: 'Post', dataset: 'production', documentId: `doc-${id}`, status: 'pending', expiresAt: LATER, ...o })
const schema = (id: string, card: Any = {}): Any => proposal(id, { kind: 'schema', schema: { owner: 'live', destructive: false, breaking: false, forceRequired: false, problems: [], apply: { can: true }, ...card } })
const call = (id: string, o: Any = {}): Any => ({ approvalId: id, tool: 'create_task', title: 'Create task', reason: 'write', destructive: false, args: [], status: 'pending', expiresAt: LATER, ...o })
const turn = (proposals: Any[], calls: Any[] = [], o: Any = {}): Any => ({ key: 't', role: 'assistant', content: '', proposals, steps: calls.map((held, i) => ({ id: `s${i}`, tool: held.tool, held })), ...o })
const ids = (r: { items: { id: string }[]; others: number }) => [r.items.map((x) => x.id), r.others]

test('changes: every proposal and held call once, with its state and where it is', () => {
  const list = changesOf([
    turn([proposal('old', { replacedBy: 'new' }), proposal('new', { created: true }), proposal('done', { created: true, status: 'applied' }), proposal('back', { status: 'applied', undone: true }), proposal('late', { expiresAt: BEFORE }), schema('type')]),
    turn([], [call('ran', { status: 'ran' }), call('no', { status: 'cancelled' }), call('bad', { status: 'failed' }), call('wait')]),
  ], NOW)
  assert.deepEqual(list.map((c) => [c.id, c.state]), [['new', 'waiting'], ['done', 'applied'], ['back', 'undone'], ['late', 'expired'], ['type', 'waiting'], ['ran', 'applied'], ['no', 'discarded'], ['bad', 'failed'], ['wait', 'waiting']])
  assert.deepEqual(changesOf([turn([], [call('p', { tool: 'create_project', title: 'Create project', args: [{ name: 'name', value: 'Blog' }] }), call('h', { preview: { headline: 'Invites Eva', title: 'Invite member' } })])], NOW).map((c) => [c.title, c.kind]), [['Create project: Blog', 'Action'], ['Invites Eva', 'Invite member']])
  assert.equal(list[0].to, undefined, 'a document that is not made yet has no page')
  assert.deepEqual(list[1].to, { dataset: 'production', segments: ['content', 'post', 'doc-done'] })
  assert.deepEqual(list.map((c) => c.kind).slice(0, 5), ['New Post', 'New Post', 'Post', 'Post', 'Content model'])
  assert.deepEqual(list[4].to, { dataset: 'production', segments: ['schema', 'post'] })
})

test('Apply all: in the order of the cards, and only what waits', () => {
  assert.deepEqual(ids(applyAllOf(turn([schema('a'), proposal('b'), proposal('c', { status: 'applied' }), proposal('d', { expiresAt: BEFORE })], [call('e'), call('f', { status: 'ran' })]), false, NOW)), [['a', 'b', 'e'], 0])
  assert.deepEqual(ids(applyAllOf(turn([proposal('a')], [], { streaming: true }), false, NOW)), [[], 0], 'not while the answer still comes')
})

test('Apply all never takes a destructive, publishing or outside-text change', () => {
  const others: Any[] = [
    [proposal('x', { asks: { reason: 'outside_text', text: '' } }), null], [proposal('x', { asks: { reason: 'destructive', text: '' } }), null],
    [schema('x', { destructive: true }), null], [schema('x', { breaking: true }), null], [schema('x', { forceRequired: true }), null], [schema('x', { problems: ['p'] }), null], [schema('x', { apply: { can: false } }), null],
    ...[{ destructive: true }, { reason: 'outside_text' }, { reason: 'destructive' }, { because: 'a page' }, { publishes: ['doc'] }, { tool: 'publish_documents' }, { tool: 'schedule_release' }, { tool: 'promote_dataset' },
      { preview: { effect: 'destructive' } }, { preview: { external: true } }].map((o) => [null, call('x', o)]),
  ]
  for (const [p, c] of others) {
    const r = applyAllOf(turn([proposal('ok'), ...(p ? [p] : [])], c ? [c] : []), false, NOW)
    assert.deepEqual(ids(r), [['ok'], 1], JSON.stringify(p ?? c))
  }
  assert.deepEqual(ids(applyAllOf(turn([proposal('a'), proposal('b')]), true, NOW)), [[], 2], 'after text from outside every card is read on its own')
})

test('the project a conversation created', () => {
  const made = (status: string) => turn([], [call('p', { tool: 'create_project', status, args: [{ name: 'name', value: 'Blog' }] })])
  assert.equal(projectCreated([made('ran'), turn([])]), 'Blog')
  assert.equal(projectCreated([made('pending')]), null)
})

test('starters: four that fit the project and the tools of the person', () => {
  const all = ['upsert_type', 'propose_create', 'propose_edit', 'update_assets', 'create_project', 'get_instance_status', 'update_settings', 'list_members', 'list_ai_models']
  const labels = (c: Any) => craftStarters(c).map((s) => s.label)
  assert.deepEqual(labels({ scope: 'project', tools: all, project: 'empty' }), ['Build a blog', 'Build a company website', 'Build a handbook', 'Describe your own'])
  assert.deepEqual(labels({ scope: 'project', tools: all, project: 'content' }), ['Extend the content model', 'Write new content', 'Review the project', 'Tidy up the content'])
  assert.ok(!labels({ scope: 'project', tools: [], project: 'content' }).includes('Extend the content model'), 'nothing the person cannot do')
  for (const scope of ['project', 'instance']) for (const tools of [all, []]) for (const project of ['empty', 'types', 'content']) {
    if (scope === 'project' && project === 'empty' && !tools.length) continue // nothing to build with and nothing to read
    for (const s of craftStarters({ scope, tools, project } as Any)) assert.match(s.text, /\.$/, `${s.label}: a whole sentence on the card`)
    assert.equal(craftStarters({ scope, tools, project } as Any).length, 4, `${scope} ${project} ${tools.length}`)
  }
})

test('dictated words go to the caret, with spaces where words would touch', () => {
  assert.deepEqual(insertWords('', 0, 0, ' Hello there. '), { text: 'Hello there.', caret: 12 })
  assert.deepEqual(insertWords('Add a field', 5, 5, 'required'), { text: 'Add a required field', caret: 14 })
  assert.deepEqual(insertWords('one two three', 4, 7, '2'), { text: 'one 2 three', caret: 5 })
  assert.deepEqual(insertWords('Done.', 4, 4, 'now'), { text: 'Done now.', caret: 8 })
  assert.deepEqual(insertWords('Keep', 4, 4, '  '), { text: 'Keep', caret: 4 })
})

test('the time and the progress of a plan', () => {
  assert.deepEqual([clock(0), clock(7.9), clock(272)], ['0:00', '0:07', '4:32'])
  assert.deepEqual(planProgress({ title: 'x', steps: [{ id: 'a', title: 'a', status: 'done' }, { id: 'b', title: 'b', status: 'blocked' }] }), { done: 1, total: 2 })
})
