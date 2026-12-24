// TES-882: the rules of a navigation tree (admin/src/lib/nav-tree.ts): who has a place, what an address answers and what a search
// finds. What the real trees give each person is test/studio-navigation.test.ts.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { studioModule } from './studio-modules.ts'

const { refusal, visible, grouped, locate, resolve, destinations } = await studioModule('lib/nav-tree')

const node = (id: string, o: object = {}) => ({ id, label: id.toUpperCase(), icon: null, hint: `about ${id}`, group: 'a', ...o })
const tree = {
  label: 'Hub', groups: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }, { id: 'c', label: 'C' }],
  nodes: [
    node('secret', { perm: 'admin' }),
    node('list', { pages: [{ id: 'all', label: 'All', items: true }, { id: 'log', label: 'Log', module: 'log' }, { id: 'keys', label: 'Keys', perm: 'admin' }] }),
    node('mod', { group: 'b', module: 'mod', perm: 'admin' }),
    node('plain', { group: 'b', also: ['old-plain'], parts: [{ id: 'part', label: 'Part' }] }),
    node('deep', { group: 'b', path: ['org', 'deep'], within: 'Org' }),
    node('empty', { pages: [{ id: 'x', label: 'X', perm: 'admin' }] }),
  ],
}
const env = (perms: string[] = [], modules: string[] = [], o: object = {}) => ({ can: (p: string) => perms.includes(p), moduleOn: (m: string) => modules.includes(m), ...o })
const ids = (list: any[]) => list.map((n) => n.id)

test('refusal: the module first, then every condition of the rule', () => {
  assert.equal(refusal({}, env()), null)
  assert.equal(refusal({ module: 'mod', perm: 'admin' }, env()), 'module')
  assert.equal(refusal({ module: 'mod', perm: 'admin' }, env([], ['mod'])), 'access')
  assert.equal(refusal({ perm: 'read', when: () => false }, env(['read'])), 'access')
  assert.equal(refusal({ use: 'write' }, env(['read'])), 'access', 'reading alone does not give the page')
  assert.equal(refusal({ use: 'write' }, env(['admin'])), null)
  assert.equal(refusal({ use: 'write' }, env([], [], { suspended: true, role: 'admin' })), null, 'the administrator of a suspended organization still sees it')
  assert.equal(refusal({ use: 'write' }, env([], [], { suspended: true, role: 'editor' })), 'access')
})

test('visible: only the places and pages of the person; a place without a page left is not there', () => {
  assert.deepEqual(ids(visible(tree, env())), ['list', 'plain', 'deep'])
  assert.deepEqual(ids(visible(tree, env())[0].pages), ['all'])
  assert.deepEqual(ids(visible(tree, env(['admin'], ['mod', 'log']))), ['secret', 'list', 'mod', 'plain', 'deep', 'empty'])
  assert.deepEqual(grouped(tree, visible(tree, env())).map((g: any) => [g.id, ids(g.items)]), [['a', ['list']], ['b', ['plain', 'deep']]])
})

test('visible: a place says only what the person finds in it, and parts follow the rules of their own', () => {
  const t = { ...tree, nodes: [
    node('api', { hint: 'Tokens and connections', keywords: 'secret', pages: [{ id: 'tokens', label: 'Tokens', perm: 'admin', keywords: 'secret' }, { id: 'connections', label: 'Connections', parts: [{ id: 'open', label: 'Open' }, { id: 'closed', label: 'Closed', perm: 'admin' }, { id: 'log', label: 'Log', module: 'log' }] }] }),
  ] }
  const [mine] = visible(t, env())
  assert.deepEqual([mine.hint, mine.keywords, ids(mine.pages), ids(mine.pages[0].parts)], ['Connections', undefined, ['connections'], ['open']])
  const [all] = visible(t, env(['admin'], ['log']))
  assert.deepEqual([all.hint, all.keywords, ids(all.pages[1].parts)], ['Tokens and connections', 'secret', ['open', 'closed', 'log']])
})

test('resolve: a page, a module that is off, another address, no such place', () => {
  const at = (path: string, e = env(), t: any = tree) => {
    const a = resolve(t, path.split('/').filter(Boolean), e)
    return a.kind === 'page' ? [a.node.id, a.page?.id, a.rest.join('/')] : a.kind === 'off' ? ['off', a.module, a.to.join('/')] : a.kind === 'to' ? ['to', a.to.join('/')] : [a.kind]
  }
  assert.deepEqual(at(''), ['to', 'list'], 'the first place the person has')
  assert.deepEqual(at('', env(), { ...tree, opensOn: (n: any) => n.group === 'b' }), ['to', 'plain'])
  assert.deepEqual(at('', env(), { ...tree, nodes: [node('home', { index: true })] }), ['home', undefined, ''])
  assert.deepEqual(at('nothing'), ['unknown'])
  assert.deepEqual(at('secret'), ['to', 'list'], 'refused: never the page')
  assert.deepEqual(at('empty'), ['to', 'list'])
  assert.deepEqual(at('mod'), ['off', 'mod', 'list'], 'whoever opens it learns that the module is off')
  assert.deepEqual(at('mod', env([], ['mod'])), ['to', 'list'])
  assert.deepEqual(at('list'), ['list', 'all', ''])
  assert.deepEqual(at('list/log'), ['off', 'log', 'list'])
  assert.deepEqual(at('list/keys'), ['to', 'list'])
  assert.deepEqual(at('list/nothing'), ['to', 'list'])
  assert.deepEqual(at('list/all/one/more'), ['list', 'all', 'one/more'])
  assert.deepEqual(at('old-plain/x'), ['plain', undefined, 'x'])
  assert.deepEqual(at('org/deep/x'), ['deep', undefined, 'x'])
  assert.deepEqual(at('org'), ['unknown'])
  const strict = { ...tree, strict: true }
  assert.deepEqual(at('list/all/one', env(), strict), ['list', 'all', 'one'])
  assert.deepEqual(at('list/log/one', env([], ['log']), strict), ['to', 'list/log'], 'the page has no items')
})

test('locate and destinations: names for a title, and every place, page and part for a search', () => {
  assert.equal(locate(tree, ['secret'])?.node.id, 'secret', 'a name, not access')
  assert.equal(locate(tree, ['list', 'log'])?.page.label, 'Log')
  assert.equal(locate(tree, ['nothing']), null)
  assert.deepEqual(destinations(tree, visible(tree, env())).map((d: any) => `${d.trail} › ${d.label} ${d.path.join('/')}${d.hash ? `#${d.hash}` : ''}`),
    ['Hub › LIST list', 'Hub › LIST › All list/all', 'Hub › PLAIN plain', 'Hub › PLAIN › Part plain#part', 'Hub › Org › DEEP org/deep'])
})
