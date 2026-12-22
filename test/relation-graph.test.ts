// TES-911: the relation graph (src/content/graph.ts) and the one walker of relations (src/content/relations.ts): every
// way a document points at another, the graph by type, by document, around a type and around a document, the limits, the
// findings, the MCP tool, and what each kind of caller must not learn: private types and documents, restricted
// documents, private datasets, read scopes, templates, drafts, notes, and that a target exists at all.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness, type Res } from './security-helpers.ts'
import { eachRelation, type Relation } from '../src/content/relations.ts'
import type { GraphAnswer } from '../src/content/graph.ts'
import type { TypeDef } from '../src/schema/types.ts'
import { setInstanceModules, onlyModules } from '../src/modules.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
setInstanceModules(h.app, onlyModules(['workspace.notes']), { replace: true })
const P = `/p/${h.pid}/v1`
type Auth = { token?: string; cookie?: string; csrf?: string; anonymous?: boolean }
const ref = (id: string, extra: Record<string, unknown> = {}) => ({ _type: 'reference', _ref: id, ...extra })
const ok = (r: Res, status = 200) => { assert.equal(r.status, status, r.text); return r }
const graph = (auth: Auth = {}, q = '', ds = 'production') => h.call('GET', `${P}/data/graph/${ds}${q}`, auth)
const read = async (auth: Auth = {}, q = '', ds = 'production') => ok(await graph(auth, q, ds)).json as GraphAnswer
const mutate = async (mutations: unknown[], ds = 'production') => ok(await h.call('POST', `${P}/data/mutate/${ds}`, { body: { mutations } }))
const put = (doc: Record<string, unknown>) => ({ createOrReplace: doc })
const tool = async (token: string, args: Record<string, unknown>) => {
  const r = ok(await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_backlinks', arguments: args } } }))
  return { error: !!r.json.result?.isError || !!r.json.error, text: (r.json.result?.content?.[0]?.text ?? JSON.stringify(r.json.error)) as string }
}
const ids = (a: GraphAnswer) => a.documents!.map((d) => d.id).sort()
const lines = (a: GraphAnswer) => (a.relations as { from: string; to: string; kind: string }[]).map((r) => `${r.from}>${r.to}:${r.kind}`).sort()

const to = (...types: string[]) => types.map((type) => ({ type }))
const BODY = { name: 'body', type: 'array', of: [{ type: 'block', of: [{ type: 'mention', to: to('author', 'post', 'wiki', 'memo') }, { type: 'object', name: 'aside', fields: [{ name: 'about', type: 'reference', to: to('post') }] }],
  options: { links: { internal: { to: to('author', 'post', 'wiki', 'memo') } } } }, { type: 'syncedBlock', to: to('wiki') }] }
const SCHEMA = { types: [
  { name: 'author', title: 'Author', type: 'document', fields: [{ name: 'name', type: 'string' }] },
  { name: 'topic', type: 'document', taxonomy: { hierarchical: false }, fields: [] },
  { name: 'post', title: 'Post', type: 'document', perDocumentVisibility: true, fields: [
    { name: 'title', type: 'string' }, { name: 'author', title: 'Written by', type: 'reference', to: to('author') },
    { name: 'byline', type: 'byline', to: to('author') }, { name: 'topics', type: 'array', of: [{ type: 'reference', to: to('topic') }] },
    { name: 'cta', type: 'link', options: { to: to('post', 'wiki') } }, { name: 'related', type: 'array', of: [{ type: 'reference', to: to('post', 'memo'), weak: true }] }, BODY] },
  { name: 'wiki', type: 'document', tree: {}, editor: { mode: 'document' }, fields: [{ name: 'title', type: 'string' }, { name: 'text', type: 'array', of: [{ type: 'block' }] }] },
  { name: 'memo', type: 'document', visibility: 'private', fields: [{ name: 'title', type: 'string' }, { name: 'about', type: 'reference', to: to('post'), weak: true }] },
  { name: 'settings', type: 'document', singleton: true, fields: [{ name: 'title', type: 'string' }, { name: 'home', type: 'reference', to: to('post'), weak: true }] },
] }

let editor: Auth, bob: Auth
let readToken = '', scoped = '', publicOnly = '', writeOnly = '', writer = ''

test('the walker finds every way to point at a document, once per place, with its kind', () => {
  const type = { name: 'x', type: 'document', tree: {}, editor: { mode: 'document', noteProperties: true }, fields: [{ name: 'author', title: 'Written by', type: 'reference' }] } as unknown as TypeDef
  const seen: Relation[] = []
  eachRelation({ _id: 'x', _type: 'x', _translationOf: 'orig', author: ref('drafts.a1'), parent: ref('p1'), nested: { deep: [{ person: ref('a2') }] }, cta: { _type: 'link', kind: 'internal', reference: ref('l1') },
    extraProperties: [{ name: 'Client', kind: 'relation', value: [ref('e1'), ref('e1')] }],
    body: [{ _type: 'block', _key: 'b', children: [{ _type: 'span', text: 'x', marks: ['m'] }, { _type: 'mention', _key: 'c', _ref: 'm1' }, { _type: 'mention', user: 'usr_1' }, { _type: 'aside', about: ref('i1') }],
      markDefs: [{ _key: 'm', _type: 'link', reference: ref('l2') }, { _key: 'h', _type: 'link', href: 'https://example.com' }] }, { _type: 'syncedBlock', _key: 's', _ref: 's1' }],
    cover: { _type: 'image', asset: ref('image-abc') } } as never, type, (r) => seen.push(r))
  assert.deepEqual(seen.map((r) => `${r.kind} ${r.field} ${r.target}`), [
    'field author a1', 'parent parent p1', 'field nested a2', 'field cta l1', 'extra extraProperties e1', 'mention body m1', 'field body i1', 'link body l2', 'synced body s1', 'field cover image-abc'])
  assert.equal(seen[0].title, 'Written by')
  assert.equal(seen[4].title, 'Client')
  assert.equal(seen[5].path, undefined, 'paths only with detail')
})

test('setup', async () => {
  ok(await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: SCHEMA } }))
  await mutate([
    put({ _id: 'ann', _type: 'author', name: 'Ann' }), put({ _id: 'ben', _type: 'author', name: 'Ben' }), put({ _id: 'cid', _type: 'author', name: 'Cid' }),
    put({ _id: 'news', _type: 'topic', title: 'News', slug: { _type: 'slug', current: 'news' } }),
    put({ _id: 'root', _type: 'wiki', title: 'Root' }), put({ _id: 'leaf', _type: 'wiki', title: 'Leaf', parent: ref('root') }),
    put({ _id: 'p2', _type: 'post', title: 'Second' }),
    put({ _id: 'hush', _type: 'post', title: 'HUSH-TITLE', _visibility: 'private' }),
    put({ _id: 'plan', _type: 'memo', title: 'PLAN-TITLE' }),
    put({ _id: 'drafts.soon', _type: 'post', title: 'SOON-TITLE' }),
    put({ _id: 'p1', _type: 'post', title: 'First', author: ref('ann'), byline: [{ _key: 'k', _type: 'bylineCredit', person: ref('ben'), role: 'author' }], topics: [ref('news', { _key: 't' })],
      cta: { _type: 'link', kind: 'internal', reference: ref('leaf') },
      related: [ref('p2', { _key: 'a', _weak: true }), ref('hush', { _key: 'b', _weak: true }), ref('plan', { _key: 'c', _weak: true }), ref('soon', { _key: 'd', _weak: true }), ref('gone-id', { _key: 'e', _weak: true })],
      body: [{ _type: 'block', _key: 'b1', style: 'normal', markDefs: [], children: [{ _type: 'span', _key: 's', text: 'By ', marks: [] }, { _type: 'mention', _key: 'm', _ref: 'ann', _weak: true }, { _type: 'mention', _key: 'm2', _ref: 'ann', _weak: true }] },
        { _type: 'syncedBlock', _key: 'y', _ref: 'root', _weak: true }] }),
    put({ _id: 'secret-memo', _type: 'memo', title: 'MEMO-TITLE', about: ref('p2', { _weak: true }) }),
    put({ _id: 'settings', _type: 'settings', title: 'Settings', home: ref('p1', { _weak: true }) }),
  ])
  editor = await h.member('ed@sec.test', 'editor')
  bob = await h.member('bob@sec.test', 'editor')
  readToken = await h.token(['content:read'], { types: { read: null } })
  scoped = await h.token(['content:read'], { types: { read: ['author', 'post'] } })
  publicOnly = await h.token(['content:read']) // every type, private content only when named
  writeOnly = await h.token(['content:create'], { types: { write: ['memo'] } })
  writer = await h.token(['content:read', 'content:write'], { types: { read: null } })
})

test('by type: the types, how many documents, and the relations between them with their fields', async () => {
  const a = await read()
  assert.equal(a.by, 'type')
  assert.equal(a.documents, undefined)
  assert.deepEqual(Object.fromEntries(a.types.map((t) => [t.type, t.documents])), { post: 4, author: 3, wiki: 2, memo: 2, settings: 1, topic: 1 })
  assert.equal(a.types.find((t) => t.type === 'post')!.title, 'Post')
  const pa = (a.relations as any[]).find((r) => r.from === 'post' && r.to === 'author')
  assert.deepEqual(pa.fields.map((f: any) => [f.field, f.title, f.kind, f.relations]).sort(), [['author', 'Written by', 'field', 1], ['body', 'body', 'mention', 1], ['byline', 'byline', 'field', 1]].sort())
  assert.equal(pa.relations, 3)
  assert.deepEqual(a.kinds, { field: 10, mention: 1, synced: 1, parent: 1 })
  assert.equal(a.total.relations, 13)
})

test('by document: points, lines, how linked each is, status; filters by type and kind; people and files are no points', async () => {
  const a = await read({}, '?by=document')
  assert.deepEqual(ids(a), ['ann', 'ben', 'cid', 'hush', 'leaf', 'news', 'p1', 'p2', 'plan', 'root', 'secret-memo', 'settings', 'soon'])
  assert.deepEqual(lines(a), ['leaf>root:parent', 'p1>ann:field', 'p1>ann:mention', 'p1>ben:field', 'p1>hush:field', 'p1>leaf:field', 'p1>news:field', 'p1>p2:field', 'p1>plan:field', 'p1>root:synced', 'p1>soon:field', 'secret-memo>p2:field', 'settings>p1:field'].sort())
  const p1 = a.documents!.find((d) => d.id === 'p1')!
  assert.deepEqual([p1.title, p1.type, p1.status, p1.in, p1.out], ['First', 'post', 'published', 1, 9])
  assert.equal(a.documents!.find((d) => d.id === 'soon')!.status, 'draft')
  assert.equal((a.relations as any[]).find((r) => r.kind === 'mention').count, 2)
  assert.deepEqual(lines(await read({}, '?by=document&kinds=mention,parent')), ['leaf>root:parent', 'p1>ann:mention'])
  const t = await read({}, '?by=document&types=wiki')
  assert.deepEqual([ids(t), lines(t), t.total], [['leaf', 'root'], ['leaf>root:parent'], { documents: 2, relations: 1 }])
  assert.equal(t.types.length, 6, 'the list of types is there for the filter')
})

test('around a type, and around a document one and two relations away', async () => {
  const f = await read({}, '?focus=author')
  assert.deepEqual(ids(f), ['ann', 'ben', 'cid', 'p1'])
  const one = await read({}, '?id=drafts.ann')
  assert.deepEqual(one.documents!.map((d) => [d.id, d.step]), [['ann', 0], ['p1', 1]])
  const two = await read({}, '?id=ann&depth=2')
  assert.deepEqual(two.documents!.filter((d) => d.step === 2).map((d) => d.id).sort(), ['ben', 'hush', 'leaf', 'news', 'p2', 'plan', 'root', 'settings', 'soon'])
  assert.ok(lines(two).includes('leaf>root:parent'), 'relations among the neighbours are there')
  assert.equal(ok(await graph({}, '?id=nope'), 404).json.error.code, 'not_found')
})

test('limits: the most linked documents stay, truncated says so, the total counts them all', async () => {
  const a = await read({}, '?by=document&limit=3')
  assert.equal(a.documents!.length, 3)
  assert.equal(a.documents![0].id, 'p1')
  assert.equal(a.truncated, true)
  assert.deepEqual(a.total, { documents: 13, relations: 13 })
  assert.ok(a.documents!.length === 3 && (a.relations as any[]).every((r) => ids(a).includes(r.from) && ids(a).includes(r.to)))
  const near = await read({}, '?id=p1&limit=2')
  assert.equal(near.documents![0].id, 'p1', 'the document itself always stays')
  assert.equal(near.truncated, true)
  for (const q of ['?limit=0', '?limit=x', '?by=x', '?kinds=nope', '?id=p1&depth=3', '?depth=2', '?id=p1&focus=post', '?by=type&id=p1', '?perspective=raw']) {
    const r = ok(await graph({}, q), 400)
    assert.ok(r.json.error.hint, q)
  }
})

test('findings: nothing points at it, the most linked, a missing target, one that is not published', async () => {
  const f = (await read({}, '?findings=true')).findings!
  // Not: the settings singleton, pages of the tree, anything with a relation to it.
  assert.deepEqual(f.unlinked.documents.map((d) => d.id).sort(), ['cid', 'secret-memo'])
  assert.deepEqual([f.mostLinked[0].id, f.mostLinked[0].links], ['p2', 2])
  assert.equal(f.mostLinked.find((d) => d.id === 'ann')!.links, 1, 'one document that links twice counts once')
  assert.equal(f.mostLinked.find((d) => d.id === 'root')!.links, 1, 'child pages are not links')
  assert.deepEqual([f.missing.checked, f.missing.total, f.missing.relations.map((r) => [r.from.id, r.field, r.target])], [true, 1, [['p1', 'related', 'gone-id']]])
  assert.deepEqual(f.unpublished.relations.map((r) => [r.from.id, r.target, r.to!.title]), [['p1', 'soon', 'SOON-TITLE']])
  // The same from the published side, where the draft is no point.
  const pub = await read({}, '?perspective=published&findings=true&by=document')
  assert.ok(!ids(pub).includes('soon'))
  assert.deepEqual(pub.findings!.unpublished.relations.map((r) => r.target), ['soon'])
  assert.deepEqual(pub.findings!.missing.relations.map((r) => r.target), ['gone-id'])
  // A relation that only a draft has is work in progress, not a finding.
  await mutate([put({ _id: 'drafts.p2', _type: 'post', title: 'Second', related: [ref('soon', { _key: 'x', _weak: true })] })])
  assert.equal((await read({}, '?findings=true')).findings!.unpublished.total, 1)
  await mutate([{ delete: { id: 'drafts.p2' } }])
  // The number of links of a document is the total of its backlinks.
  for (const d of f.mostLinked) assert.equal(ok(await h.call('GET', `${P}/data/backlinks/production/${d.id}`)).json.total, d.links, d.id)
})

test('TES-953: a reference inside an inline object of a text is a backlink too, and only for who may read its source', async () => {
  const aside = (id: string, to: string, extra: Record<string, unknown> = {}) => put({ _id: id, _type: 'post', title: id, ...extra,
    body: [{ _type: 'block', _key: 'b', markDefs: [], children: [{ _type: 'span', _key: 's', text: 'See ', marks: [] }, { _type: 'aside', _key: 'a', about: ref(to) }] }] })
  await mutate([put({ _id: 'inl-target', _type: 'post', title: 'Target' }), aside('inl-open', 'inl-target'), aside('inl-hidden', 'inl-target', { _visibility: 'private' })])
  const links = async (auth: Auth) => ok(await h.call('GET', `${P}/data/backlinks/production/inl-target?perspective=published`, auth)).json
  const all = await links({})
  assert.deepEqual(all.backlinks.map((b: any) => b.id).sort(), ['inl-hidden', 'inl-open'])
  assert.deepEqual(all.backlinks[0].via.map((v: any) => [v.kind, v.field]), [['field', 'body']])
  assert.deepEqual((await links({ token: publicOnly })).backlinks.map((b: any) => b.id), ['inl-open'])
  await mutate(['inl-open', 'inl-hidden', 'inl-target'].map((id) => ({ delete: { id } })))
})

test('the graph follows writes', async () => {
  await mutate([put({ _id: 'ben2', _type: 'post', title: 'By Ben', author: ref('ben') })])
  assert.ok(lines(await read({}, '?id=ben')).includes('ben2>ben:field'))
  await mutate([{ delete: { id: 'ben2' } }])
  assert.deepEqual(ids(await read({}, '?id=ben')), ['ben', 'p1'])
})

// ------------------------------------------------------------------------------------------------ who may not

test('denied: anonymous callers, write-only tokens, private datasets out of scope', async () => {
  for (const q of ['', '?by=document', '?id=p1', '?id=plan', '?findings=true&perspective=published']) {
    assert.equal((await graph({ anonymous: true }, q)).status, 401, q)
    assert.equal((await graph({ token: writeOnly }, q)).status, 403, q)
  }
  assert.ok((await tool(writeOnly, { map: {} })).error)
  ok(await h.call('POST', `/v1/projects/${h.pid}/datasets`, { body: { name: 'inside', visibility: 'private' } }), 201)
  await mutate([put({ _id: 'x1', _type: 'author', name: 'INSIDE-TITLE' })], 'inside')
  const outside = await h.token(['content:read'], { datasets: ['production'], types: { read: null } })
  for (const auth of [{ token: outside }, { anonymous: true }]) {
    const r = await graph(auth, '?by=document', 'inside')
    assert.ok([401, 403, 404].includes(r.status), r.text)
    assert.ok(!r.text.includes('INSIDE-TITLE') && !r.text.includes('x1'))
  }
  assert.deepEqual(ids(await read({}, '?by=document', 'inside')), ['x1'])
})

/** Everything the graph says to a caller, in every form, as one text. */
const everything = async (token: string) => {
  const out: string[] = []
  for (const q of ['?findings=true', '?by=document&findings=true', '?by=document&perspective=published&findings=true', '?focus=post', '?id=p1&depth=2', '?id=p2&depth=2', '?limit=1&by=document']) out.push(ok(await graph({ token }, q)).text)
  for (const args of [{ map: { findings: true } }, { map: { by: 'document', findings: true } }, { id: 'p1', map: { depth: 2 } }]) { const r = await tool(token, args); assert.equal(r.error, false, r.text); out.push(r.text) }
  return out.join('\n')
}

test('hidden: private types and private documents leave no point, id, title or count; a hidden target and a missing one look the same', async () => {
  for (const [who, token] of [['a read scope', scoped], ['a token without private types', publicOnly]] as const) {
    const text = await everything(token)
    for (const s of ['plan', 'PLAN-TITLE', 'secret-memo', 'MEMO-TITLE', 'memo', 'gone-id']) assert.ok(!text.includes(s), `${who}: ${s}`)
    const a = await read({ token }, '?by=document&findings=true')
    // p1 points at a private memo and at an id that does not exist: neither is counted, neither is told apart.
    assert.deepEqual([a.findings!.missing.checked, a.findings!.missing.total, a.findings!.missing.relations], [false, 0, []], who)
    assert.equal(a.total.relations, (a.relations as any[]).length)
    assert.equal(a.documents!.find((d) => d.id === 'p2')!.in, 1, `${who}: the memo that points at it is not counted`)
    // The document as a target, asked for directly, is as unknown as one that does not exist.
    const hidden = ok(await graph({ token }, '?id=plan'), 404).json.error, none = ok(await graph({ token }, '?id=planx'), 404).json.error
    assert.deepEqual({ ...hidden, message: hidden.message.replaceAll('plan', '*') }, { ...none, message: none.message.replaceAll('planx', '*') })
    // A type outside the scope answers like one that does not exist.
    const t = await read({ token }, '?focus=memo'), u = await read({ token }, '?focus=nope')
    assert.deepEqual([t.documents, t.relations, t.total], [u.documents, u.relations, u.total])
  }
  assert.ok(!(await everything(publicOnly)).includes('HUSH-TITLE'), 'a private document of a public type')
  assert.ok((await everything(scoped)).includes('HUSH-TITLE'), 'its type is named: it is readable')
})

test('hidden: the answer is the same whether a hidden target exists or not', async () => {
  const before = await everything(publicOnly)
  await mutate([{ delete: { id: 'plan' } }])
  assert.equal(await everything(publicOnly), before, 'a private target that goes away changes nothing')
  await mutate([put({ _id: 'plan', _type: 'memo', title: 'PLAN-TITLE' }), put({ _id: 'gone-id', _type: 'memo', title: 'BACK' })])
  assert.equal(await everything(publicOnly), before, 'nor one that appears')
  await mutate([{ delete: { id: 'gone-id' } }])
})

test('hidden: a restricted document, for a member who is not invited', async () => {
  ok(await h.call('PATCH', `${P}/access/production/hush`, { ...editor, body: { restricted: true } }))
  assert.ok(ids(await read(editor, '?by=document')).includes('hush'))
  const a = ok(await graph(bob, '?by=document&findings=true'))
  assert.ok(!a.text.includes('hush') && !a.text.includes('HUSH-TITLE') && !a.text.includes('gone-id'))
  assert.equal(a.json.findings.missing.checked, false)
  assert.equal(a.json.types.find((t: any) => t.type === 'post').documents, 3)
  assert.equal((await graph(bob, '?id=hush')).status, 404)
  assert.equal(ok(await graph({}, '?findings=true')).json.findings.missing.checked, true, 'an admin reads everything')
  ok(await h.call('PATCH', `${P}/access/production/hush`, { ...editor, body: { restricted: false } }))
})

test('hidden: templates, for everyone; a reader who may not see templates is not told what is missing', async () => {
  ok(await h.call('POST', `/v1/projects/${h.pid}/datasets/production/templates`, { body: { from: 'p1', id: 'tpl-one', title: 'TPL-TITLE' } }), 201)
  await mutate([put({ _id: 'p3', _type: 'post', title: 'Third', related: [ref('tpl-one', { _key: 'a', _weak: true })] })])
  for (const token of [readToken, writer]) {
    const text = await everything(token)
    assert.ok(!text.includes('tpl-one') && !text.includes('TPL-TITLE'))
  }
  assert.equal((await graph({ token: writer }, '?id=tpl-one')).status, 404)
  assert.equal((await read({ token: readToken }, '?findings=true')).findings!.missing.checked, false)
  assert.equal((await read({ token: writer }, '?findings=true')).findings!.missing.checked, true)
  await mutate([{ delete: { id: 'p3' } }])
})

test('hidden: notes, a note that links to a document included, for its author too', async () => {
  const n = ok(await h.call('POST', `${P}/notes/production`, { ...editor, body: { title: 'NOTE-TITLE', links: ['p1'] } }), 201).json
  const note: string = n.id ?? n.note.id
  assert.match(note, /^note-/)
  await mutate([put({ _id: 'drafts.p4', _type: 'post', title: 'Fourth', related: [ref(note, { _key: 'a', _weak: true })] })])
  for (const auth of [{}, editor, bob]) {
    const r = ok(await graph(auth, '?by=document&findings=true'))
    assert.ok(!r.text.includes(note) && !r.text.includes('NOTE-TITLE') && !r.text.includes('separe.note'))
    assert.equal(r.json.documents.find((d: any) => d.id === 'p1').in, 1)
  }
  assert.equal((await graph(editor, `?id=${note}`)).status, 404)
  await mutate([{ delete: { id: 'drafts.p4' } }])
})

test('MCP: the same answer for an agent, small by default, with the address of the map', async () => {
  const r = await tool(readToken, { map: { findings: true } })
  assert.equal(r.error, false, r.text)
  const a = JSON.parse(r.text)
  assert.equal(a.by, 'type')
  assert.match(a.studioUrl, /\/production\/relations$/)
  assert.ok(a.findings.mostLinked.length)
  assert.ok((await tool(readToken, { id: 'nope', map: {} })).text.includes('not_found'))
  const around = JSON.parse((await tool(readToken, { id: 'p1', map: { depth: 2 } })).text)
  const { studioUrl, ...answer } = around
  assert.deepEqual(answer, await read({ token: readToken }, '?id=p1&depth=2'))
  assert.match(studioUrl, /\/relations\?doc=p1&depth=2$/)
})

test('MCP: without map the backlinks answer and its errors; what the map does not take is refused', async () => {
  const list = JSON.parse((await tool(readToken, { id: 'p1' })).text)
  assert.ok(Array.isArray(list.backlinks) && !('relations' in list))
  for (const [args, says] of [[{}, /missing required argument \\?"id/], [{ map: 'all' }, /must be an object/], [{ map: { deep: 2 } }, /unknown argument \\?"deep/],
    [{ map: {}, cursor: 'x' }, /unknown argument \\?"cursor/], [{ map: {}, includeTree: true }, /unknown argument \\?"includeTree/]] as [Record<string, unknown>, RegExp][]) {
    const r = await tool(readToken, args)
    assert.ok(r.error, JSON.stringify(args)); assert.match(r.text, says); assert.match(r.text, /invalid_arguments/)
  }
})
