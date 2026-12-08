// TES-482 (N4): the Portable Text diff (blocks by _key, words, marks, links, inline mentions, object blocks), the
// revision diff route and MCP get_revision_diff, and restoring one field or one block of a revision into the draft
// (the restore action, MCP restore_revision), with the denial cases.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { diffPortableText, diffWords, ptDiffToText, wordsToText } from '../src/content/pt-diff.ts'
import { diffDocuments } from '../src/content/revision-diff.ts'

const b = (k: string, text: string, extra: Record<string, unknown> = {}) => ({ _type: 'block', _key: k, style: 'normal', markDefs: [], children: [{ _type: 'span', _key: `${k}s`, text, marks: [] }], ...extra })

test('pt diff: blocks matched by key; added, removed, changed, moved; words inside a block', () => {
  const before = [b('a', 'The quick brown fox jumps.'), b('b', 'Second'), b('c', 'Gone'), b('d', 'Last')]
  const after = [b('a', 'The slow red fox jumps over.'), b('n', 'New one'), b('d', 'Last'), b('b', 'Second')]
  const d = diffPortableText(before, after)
  assert.deepEqual([d.added, d.removed, d.changed, d.moved, d.unchanged], [1, 1, 1, 1, 1])
  const a = d.blocks.find((x) => x.key === 'a')!
  assert.equal(a.status, 'changed')
  assert.equal(wordsToText(a.words!), 'The [-quick brown-]{+slow red+} fox jumps{+ over+}.')
  assert.equal(d.blocks.find((x) => x.key === 'c')!.status, 'removed')
  assert.equal(d.blocks.find((x) => x.key === 'n')!.status, 'added')
  // An inserted block does not make every later block "changed".
  const ins = diffPortableText([b('a', 'One'), b('b', 'Two')], [b('x', 'Zero'), b('a', 'One'), b('b', 'Two')])
  assert.deepEqual([ins.added, ins.changed, ins.unchanged], [1, 0, 2])
  assert.deepEqual(diffWords('one two three', 'one four five three'), [{ op: '=', text: 'one ' }, { op: '-', text: 'two ' }, { op: '+', text: 'four five ' }, { op: '=', text: 'three' }])
})

test('pt diff: style, marks and links on unchanged text, inline mentions, object blocks, blocks without keys', () => {
  const d = diffPortableText([b('a', 'bold here'), b('h', 'Title'), { _type: 'code', _key: 'c', language: 'ts', code: 'let a = 1' }],
    [{ _type: 'block', _key: 'a', style: 'normal', markDefs: [{ _key: 'l', _type: 'link', href: 'https://x.dev' }], children: [{ _type: 'span', _key: 's1', text: 'bold', marks: ['strong', 'l'] }, { _type: 'span', _key: 's2', text: ' here', marks: [] }] },
      b('h', 'Title', { style: 'h2' }), { _type: 'code', _key: 'c', language: 'ts', code: 'let a = 2' }])
  const a = d.blocks.find((x) => x.key === 'a')!
  assert.equal(a.words, undefined, 'same text: no word changes')
  assert.deepEqual(a.marks, [{ text: 'bold', added: ['link https://x.dev', 'strong'], removed: [] }])
  assert.deepEqual(a.links, { added: ['link https://x.dev'], removed: [] })
  assert.deepEqual(d.blocks.find((x) => x.key === 'h')!.style, { before: 'paragraph', after: 'heading 2' })
  const c = d.blocks.find((x) => x.key === 'c')!
  assert.deepEqual(c.fields, ['code'])
  assert.equal(wordsToText(c.words!), 'let a = [-1-]{+2+}')
  // A mention is one word of its own.
  const m = diffPortableText([b('m', 'Ask ')], [{ _type: 'block', _key: 'm', style: 'normal', markDefs: [], children: [{ _type: 'span', _key: 's', text: 'Ask ', marks: [] }, { _type: 'mention', _key: 'x', _ref: 'ana', _weak: true }] }])
  assert.equal(wordsToText(m.blocks[0].words!), 'Ask {+⟦@doc:ana⟧+}')
  // Blocks without _key are matched by content.
  const nk = diffPortableText([{ _type: 'block', children: [{ _type: 'span', text: 'A' }] }], [{ _type: 'block', children: [{ _type: 'span', text: 'Z' }] }, { _type: 'block', children: [{ _type: 'span', text: 'A' }] }])
  assert.deepEqual([nk.added, nk.unchanged], [1, 1])
  const text = ptDiffToText(d)
  assert.match(text, /^blocks: 3 changed/)
  assert.match(text, /~ heading 2 \[h\]: paragraph → heading 2/)
  // Other fields compare as values.
  const doc = diffDocuments({ title: 'Old', body: [b('a', 'x')], n: 1 }, { title: 'New', body: [b('a', 'x')], n: 1 })
  assert.equal(doc.changed, 1)
  assert.match(doc.text, /## title\n- "Old"\n\+ "New"/)
})

// ------------------------------------------------------------------------------------------------ HTTP and MCP

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const SCHEMA = { types: [
  { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'summary', type: 'string' }, { name: 'body', type: 'array', of: [{ type: 'block' }] }] },
  { name: 'secret', type: 'document', visibility: 'private', fields: [{ name: 'title', type: 'string' }] },
] }
const act = (actions: unknown[], token?: string, q = '') => h.call('POST', `${P}/data/actions/production${q}`, { token, body: { actions } })
const history = async (id: string) => (await h.call('GET', `${P}/data/history/production/documents/${id}`)).json.revisions as { rev: string; kind: string }[]
const mcp = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  const res = r.json.result
  if (!res) return { error: true, data: r.json.error }
  let data: any = res.content[0].text
  try { data = JSON.parse(data) } catch { /* text */ }
  return { error: res.isError as boolean, data }
}

let firstRev = ''
test('setup: a page with three revisions', async () => {
  const r = await h.call('PUT', `/v1/projects/${h.pid}/schema`, { body: { schema: SCHEMA, force: true } })
  assert.ok(r.status < 300, r.text)
  let w = await act([{ actionType: 'sanity.action.document.create', publishedId: 'p1', attributes: { _type: 'page', title: 'First', summary: 'One', body: [b('a', 'Alpha'), b('b', 'Beta'), b('c', 'Gamma')] } }])
  assert.equal(w.status, 200, w.text)
  w = await act([{ actionType: 'sanity.action.document.publish', publishedId: 'p1' }])
  assert.equal(w.status, 200, w.text)
  firstRev = (await history('p1'))[0].rev
  w = await act([{ actionType: 'sanity.action.document.edit', publishedId: 'p1', patch: { set: { title: 'Second', summary: 'Two', body: [b('a', 'Alpha changed'), b('c', 'Gamma')] } } }])
  assert.equal(w.status, 200, w.text)
  w = await act([{ actionType: 'sanity.action.document.create', publishedId: 's1', attributes: { _type: 'secret', title: 'Hidden' } }])
  assert.equal(w.status, 200, w.text)
})

test('diff route: field by field, rich text by block; to another revision; only changed', async () => {
  const r = await h.call('GET', `${P}/data/history/production/documents/p1/diff?from=${firstRev}`)
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.changed, 3)
  assert.equal(r.json.to.current, true)
  const body = r.json.fields.find((f: any) => f.field === 'body')
  assert.equal(body.kind, 'portableText')
  assert.deepEqual([body.diff.changed, body.diff.removed], [1, 1])
  assert.match(r.json.text, /## body\nblocks: 1 removed, 1 changed\n~ paragraph \[a\]: Alpha\{\+ changed\+\}\n- paragraph \[b\]: Beta/)
  const only = await h.call('GET', `${P}/data/history/production/documents/p1/diff?from=${firstRev}&changed=1`)
  assert.deepEqual(only.json.fields.map((f: any) => f.field).sort(), ['body', 'summary', 'title'])
  const same = await h.call('GET', `${P}/data/history/production/documents/p1/diff?from=${firstRev}&to=${firstRev}`)
  assert.equal(same.json.changed, 0)
  assert.equal((await h.call('GET', `${P}/data/history/production/documents/p1/diff`)).status, 400, 'from is required')
  assert.equal((await h.call('GET', `${P}/data/history/production/documents/p1/diff?from=nope`)).status, 404)
})

test('diff route: denials (anonymous, a token outside the type scope, a private document)', async () => {
  const anon = await h.call('GET', `${P}/data/history/production/documents/p1/diff?from=${firstRev}`, { anonymous: true })
  assert.ok(anon.status === 401 || anon.status === 403, `anonymous: ${anon.status}`)
  const scoped = await h.token(['content:read'], { types: { read: ['secret'] } })
  assert.equal((await h.call('GET', `${P}/data/history/production/documents/p1/diff?from=${firstRev}`, { token: scoped })).status, 404)
  const reader = await h.token(['content:read'])
  const rev = (await history('s1'))[0].rev
  assert.equal((await h.call('GET', `${P}/data/history/production/documents/s1/diff?from=${rev}`, { token: reader })).status, 404, 'a private type stays hidden')
})

test('restore one field and one block into the draft; history records it; the rest of the draft stays', async () => {
  let w = await act([{ actionType: 'separe.action.document.restore', publishedId: 'p1', revision: firstRev, fields: ['title'] }])
  assert.equal(w.status, 200, w.text)
  let doc = (await h.call('GET', `${P}/data/doc/production/drafts.p1`)).json.documents[0]
  assert.equal(doc.title, 'First')
  assert.equal(doc.summary, 'Two', 'other fields stay')
  assert.equal((await history('p1'))[0].kind, 'restore')
  // A removed block comes back after the block that preceded it.
  w = await act([{ actionType: 'separe.action.document.restore', publishedId: 'p1', revision: firstRev, block: { field: 'body', key: 'b' } }])
  assert.equal(w.status, 200, w.text)
  doc = (await h.call('GET', `${P}/data/doc/production/drafts.p1`)).json.documents[0]
  assert.deepEqual(doc.body.map((x: any) => x._key), ['a', 'b', 'c'])
  assert.equal(doc.body[0].children[0].text, 'Alpha changed', 'other blocks stay')
  // A changed block is replaced where it is.
  w = await act([{ actionType: 'separe.action.document.restore', publishedId: 'p1', revision: firstRev, block: { field: 'body', key: 'a' } }])
  doc = (await h.call('GET', `${P}/data/doc/production/drafts.p1`)).json.documents[0]
  assert.equal(doc.body[0].children[0].text, 'Alpha')
  // Errors: an unknown block, both at once, a system field.
  w = await act([{ actionType: 'separe.action.document.restore', publishedId: 'p1', revision: firstRev, block: { field: 'body', key: 'zz' } }])
  assert.equal(w.status, 404); assert.equal(w.json.error.code, 'block_missing')
  w = await act([{ actionType: 'separe.action.document.restore', publishedId: 'p1', revision: firstRev, fields: ['title'], block: { field: 'body', key: 'a' } }])
  assert.equal(w.status, 400)
  w = await act([{ actionType: 'separe.action.document.restore', publishedId: 'p1', revision: firstRev, fields: ['_id'] }])
  assert.equal(w.status, 400)
})

test('restore: a read-only token is refused', async () => {
  const reader = await h.token(['content:read'])
  const w = await act([{ actionType: 'separe.action.document.restore', publishedId: 'p1', revision: firstRev, fields: ['summary'] }], reader)
  assert.equal(w.status, 403, w.text)
})

test('MCP: get_revision_diff answers a compact text diff; restore_revision restores a field; denials', async () => {
  const writer = await h.token(['content:read', 'content:write'])
  const c = await mcp(writer, 'get_revision_diff', { id: 'p1', fromRevision: firstRev })
  assert.equal(c.error, false, JSON.stringify(c.data))
  assert.match(c.data.diff, /## summary\n- "One"\n\+ "Two"/)
  assert.ok(c.data.fields.every((f: any) => f.changed))
  const j = await mcp(writer, 'get_revision_diff', { id: 'p1', fromRevision: firstRev, format: 'json' })
  assert.ok(Array.isArray(j.data.fields.find((f: any) => f.field === 'summary') ? j.data.fields : []))
  const dry = await mcp(writer, 'restore_revision', { id: 'p1', revision: firstRev, fields: ['summary'], dryRun: true })
  assert.equal(dry.error, false, JSON.stringify(dry.data))
  assert.equal((await h.call('GET', `${P}/data/doc/production/drafts.p1`)).json.documents[0].summary, 'Two', 'dry run saves nothing')
  const r = await mcp(writer, 'restore_revision', { id: 'p1', revision: firstRev, fields: ['summary'] })
  assert.equal(r.error, false, JSON.stringify(r.data))
  assert.equal((await h.call('GET', `${P}/data/doc/production/drafts.p1`)).json.documents[0].summary, 'One')
  const reader = await h.token(['content:read'])
  const denied = await mcp(reader, 'restore_revision', { id: 'p1', revision: firstRev, fields: ['title'] })
  assert.equal(denied.error, true)
  const rev = (await history('s1'))[0].rev
  const hidden = await mcp(reader, 'get_revision_diff', { id: 's1', fromRevision: rev })
  assert.equal(hidden.error, true)
})

test('review: one diff has a budget: a large document compares quickly, past the budget blocks are "changed" without words', () => {
  const words = (n: number, seed: number) => Array.from({ length: n }, (_, i) => `w${(i * 7 + seed) % 997}`).join(' ')
  const a = Array.from({ length: 100 }, (_, i) => b(`b${i}`, words(1000, 1)))
  const c = Array.from({ length: 100 }, (_, i) => b(`b${i}`, words(1000, 2)))
  const t = performance.now()
  const d = diffPortableText(a, c)
  assert.ok(performance.now() - t < 1500, `${Math.round(performance.now() - t)} ms`)
  assert.equal(d.truncated, true)
  assert.equal(d.changed, 100)
  assert.ok(d.blocks.some((x) => x.truncated && !x.words))
  assert.match(ptDiffToText(d), /too large to compare word by word/)
})
