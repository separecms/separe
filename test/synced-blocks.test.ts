// TES-482 (N4): synced blocks. The schema member (only in rich text, `to` types with a body), the stored value (a weak
// reference, nothing copied), Markdown both ways, the cycle check (directly and through other originals), website reads
// (GROQ `@->` with the reader's access: a private original never reaches anonymous readers; the SDK renderers),
// backlinks of kind synced, read_page, and the MCP tools with their denial cases.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { checkSchema } from '../src/schema/meta.ts'
import { markdownToBlocks, blocksToMarkdown } from '../src/content/markdown.ts'
import { toHTML, toMarkdown } from '../sdk/portable-text.js'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
type Auth = { token?: string; anonymous?: boolean }
const act = (actions: unknown[], auth: Auth = {}, q = '') => h.call('POST', `${P}/data/actions/production${q}`, { ...auth, body: { actions } })
const query = async (q: string, auth: Auth = {}, perspective = 'published') => {
  const r = await h.call('POST', `${P}/data/query/production`, { ...auth, body: { query: q, perspective } })
  assert.equal(r.status, 200, r.text)
  return r.json.result
}
const mcp = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  const res = r.json.result
  if (!res) return { error: true, data: r.json.error }
  let data: any = res.content[0].text
  try { data = JSON.parse(data) } catch { /* text */ }
  return { error: res.isError as boolean, data }
}
const md = (text: string) => text

const SCHEMA = { types: [
  { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'array', of: [{ type: 'block' }, { type: 'syncedBlock', to: [{ type: 'snippet' }, { type: 'secretSnippet' }] }] }] },
  { name: 'snippet', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'array', of: [{ type: 'block' }, { type: 'syncedBlock', to: [{ type: 'snippet' }] }] }] },
  { name: 'secretSnippet', type: 'document', visibility: 'private', fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'array', of: [{ type: 'block' }] }] },
] }

test('schema: only in rich text, next to a block member, `to` types need a rich-text field', () => {
  assert.deepEqual(checkSchema(SCHEMA).map((i) => i.message), [])
  const bad = (f: unknown) => checkSchema({ types: [...SCHEMA.types, { name: 'plain', type: 'document', fields: [{ name: 'title', type: 'string' }] }, { name: 'x', type: 'document', fields: [{ name: 'title', type: 'string' }, f] }] }).map((i) => `${i.path}: ${i.message}`).join('\n')
  assert.match(bad({ name: 's', type: 'syncedBlock', to: [{ type: 'snippet' }] }), /is a block of rich text/)
  assert.match(bad({ name: 'b', type: 'array', of: [{ type: 'syncedBlock', to: [{ type: 'snippet' }] }] }), /the array needs \{ "type": "block" \} too/)
  assert.match(bad({ name: 'b', type: 'array', of: [{ type: 'block' }, { type: 'syncedBlock', to: [{ type: 'plain' }] }] }), /"plain" has no rich-text field to sync/)
  assert.match(bad({ name: 'b', type: 'array', of: [{ type: 'block' }, { type: 'syncedBlock' }] }), /Needs "to"/)
})

test('markdown: a synced block is a line of its own, both ways', () => {
  const blocks = markdownToBlocks('Intro\n\n[syncedBlock: doc:snippet-a]\n\nOutro', { syncedBlocks: true }) as any[]
  assert.deepEqual(blocks.map((b) => b._type), ['block', 'syncedBlock', 'block'])
  assert.equal(blocks[1]._ref, 'snippet-a')
  assert.deepEqual((markdownToBlocks('[syncedBlock: doc:snippet-a]') as any[]).map((b) => b._type), ['block'], 'text without the member')
  assert.match(blocksToMarkdown(blocks), /^Intro\n\n\[syncedBlock: doc:snippet-a\]\n\nOutro$/)
})

test('setup', async () => {
  const r = await h.call('PUT', `/v1/projects/${h.pid}/schema`, { body: { schema: SCHEMA, force: true } })
  assert.ok(r.status < 300, r.text)
  const w = await act([
    { actionType: 'sanity.action.document.create', publishedId: 'contacts', attributes: { _type: 'snippet', title: 'Support contacts', body: md('Ask **#editorial**.') } },
    { actionType: 'sanity.action.document.create', publishedId: 'secret', attributes: { _type: 'secretSnippet', title: 'Internal numbers', body: 'Call 555-0100.' } },
    { actionType: 'sanity.action.document.create', publishedId: 'p1', attributes: { _type: 'page', title: 'First', body: 'Hello\n\n[syncedBlock: doc:contacts]\n\n[syncedBlock: doc:secret]' } },
    { actionType: 'sanity.action.document.create', publishedId: 'p2', attributes: { _type: 'page', title: 'Second', body: [{ _type: 'syncedBlock', _key: 'k1', _ref: 'contacts' }] } },
    ...['contacts', 'secret', 'p1', 'p2'].map((id) => ({ actionType: 'sanity.action.document.publish', publishedId: id })),
  ])
  assert.equal(w.status, 200, w.text)
  const p1 = (await h.call('GET', `${P}/data/doc/production/p1`)).json.documents[0]
  assert.deepEqual(p1.body[1], { _type: 'syncedBlock', _key: p1.body[1]._key, _ref: 'contacts', _weak: true }, 'stored as a weak reference, nothing copied')
})

test('cycles: a synced block cannot show its own document, directly or through other originals (error; never published)', async () => {
  const cycle = (w: { json: any }) => JSON.stringify(w.json.validation ?? w.json).includes('synced_block_cycle')
  let w = await act([{ actionType: 'sanity.action.document.create', publishedId: 'loop', attributes: { _type: 'snippet', title: 'Loop', body: '[syncedBlock: doc:loop]' } }])
  assert.ok(cycle(w), w.text)
  w = await act([{ actionType: 'sanity.action.document.publish', publishedId: 'loop' }])
  assert.equal(w.status, 422, 'a draft with a cycle is never published')
  w = await act([
    { actionType: 'sanity.action.document.create', publishedId: 'a', attributes: { _type: 'snippet', title: 'A', body: 'A' } },
    { actionType: 'sanity.action.document.create', publishedId: 'b', attributes: { _type: 'snippet', title: 'B', body: '[syncedBlock: doc:a]' } },
  ])
  assert.equal(w.status, 200, w.text)
  assert.ok(!cycle(w))
  w = await act([{ actionType: 'sanity.action.document.edit', publishedId: 'a', patch: { set: { body: '[syncedBlock: doc:b]' } } }])
  assert.ok(cycle(w), `a → b → a: ${w.text}`)
  const strict = await h.call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: 'b', patch: { set: { title: 'B2' } } }], strict: true } })
  assert.equal(strict.status, 422, 'strict writes refuse it')
})

test('websites: the original resolves with the reader\'s access; a private original stays null for anonymous readers', async () => {
  const q = '*[_id == "p1"][0]{ body[]{ ..., _type == "syncedBlock" => { "content": @->body } } }'
  const anon = await query(q, { anonymous: true })
  const synced = anon.body.filter((b: any) => b._type === 'syncedBlock')
  assert.equal(synced.length, 2)
  assert.equal(synced[0].content[0].children[1].text, '#editorial')
  assert.equal(synced[1].content, null, 'the private original is not readable')
  assert.ok(!JSON.stringify(anon).includes('555-0100'))
  const html = toHTML(anon.body)
  assert.match(html, /<div class="synced-block"><p>Ask <strong>#editorial<\/strong>\.<\/p><\/div>/)
  assert.ok(!html.includes('555'))
  assert.match(toMarkdown(anon.body), /Hello\n\nAsk \*\*#editorial\*\*\./)
  const admin = await query(q)
  assert.equal(admin.body[2].content[0].children[0].text, 'Call 555-0100.', 'readers who may read it see it')
})

test('backlinks of kind synced: the pages that show an original; read_page expands with the reader\'s access', async () => {
  const r = await h.call('GET', `${P}/data/backlinks/production/contacts?kind=synced`)
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.backlinks.map((b: any) => b.id).sort(), ['b', 'p1', 'p2'].filter((x) => x !== 'b').sort())
  assert.equal(r.json.backlinks[0].via[0].kind, 'synced')
  assert.equal((await h.call('GET', `${P}/data/backlinks/production/contacts?kind=nope`)).status, 400)
  const writer = await h.token(['content:read', 'content:write'])
  const page = await mcp(writer, 'get_document', { format: 'text',  id: 'p1' })
  assert.equal(page.error, false, JSON.stringify(page.data))
  assert.match(page.data.text, /\[syncedBlock: doc:contacts\]/)
  assert.equal(page.data.synced[0].title, 'Support contacts')
  assert.match(page.data.synced[0].text, /Ask \*\*#editorial\*\*/)
  assert.equal(page.data.synced[1].text, null, 'a token without the private type reads nothing of it')
  const original = await mcp(writer, 'get_document', { format: 'text',  id: 'contacts' })
  assert.equal(original.data.syncedIn, 2)
})

test('MCP: create (an ordinary document), insert and list usages; denials', async () => {
  const writer = await h.token(['content:read', 'content:write'])
  const kinds = await mcp(writer, 'list_synced_block_usages', {})
  assert.deepEqual(kinds.data.types, [{ type: 'snippet', field: 'body' }, { type: 'secretSnippet', field: 'body' }])
  assert.match(kinds.data.hint, /create_document \{ "type": "snippet", "attributes": \{ "title": "…", "body": "<Markdown>" \} \}/)
  const c = await mcp(writer, 'create_document', { type: 'snippet', id: 'disclaimer', attributes: { title: 'Disclaimer', body: 'Prices may change.' } })
  assert.equal(c.error, false, JSON.stringify(c.data))
  const i = await mcp(writer, 'add_synced_block', { pageId: 'p2', original: 'disclaimer', after: 'k1' })
  assert.equal(i.error, false, JSON.stringify(i.data))
  const draft = (await h.call('GET', `${P}/data/doc/production/drafts.p2`)).json.documents[0]
  assert.deepEqual(draft.body.map((b: any) => b._ref), ['contacts', 'disclaimer'])
  const usages = await mcp(writer, 'list_synced_block_usages', { id: 'disclaimer' })
  assert.equal(usages.data.total, 1)
  assert.equal(usages.data.pages[0].id, 'p2')
  const all = await mcp(writer, 'list_synced_block_usages', {})
  assert.ok(all.data.originals.find((o: any) => o.id === 'contacts' && o.usedIn === 2), JSON.stringify(all.data))
  assert.ok(!all.data.originals.some((o: any) => o.id === 'secret'), 'private originals stay hidden')
  // A self-including page is refused; a read-only token may not write.
  const self = await mcp(writer, 'add_synced_block', { pageId: 'b', original: 'b' })
  assert.equal(self.error, true)
  const reader = await h.token(['content:read'])
  assert.equal((await mcp(reader, 'add_synced_block', { pageId: 'p2', original: 'contacts' })).error, true)
  assert.equal((await mcp(reader, 'add_synced_block', { pageId: 'p2', original: 'secret' })).error, true, 'an original the caller cannot read')
})

test('0.93: unsync_block copies the original\'s blocks into the page (a draft, in the history); dry run; denials', async () => {
  const writer = await h.token(['content:read', 'content:write'])
  const p1 = (await h.call('GET', `${P}/data/doc/production/p1`)).json.documents[0]
  const key = p1.body[1]._key
  // A dry run shows the copy and writes nothing.
  const dry = await mcp(writer, 'unsync_block', { pageId: 'p1', key, dryRun: true })
  assert.equal(dry.error, false, JSON.stringify(dry.data))
  assert.deepEqual([dry.data.field, dry.data.original, dry.data.copied, dry.data.dryRun], ['body', 'contacts', 1, true])
  assert.match(JSON.stringify(dry.data.blocks), /editorial/)
  assert.equal((await h.call('GET', `${P}/data/doc/production/drafts.p1`)).json.documents.length, 0)
  const r = await mcp(writer, 'unsync_block', { pageId: 'p1', key })
  assert.equal(r.error, false, JSON.stringify(r.data))
  const draft = (await h.call('GET', `${P}/data/doc/production/drafts.p1`)).json.documents[0]
  assert.deepEqual(draft.body.map((b: any) => b._type), ['block', 'block', 'syncedBlock'])
  assert.match(blocksToMarkdown([draft.body[1]]), /Ask \*\*#editorial\*\*\./)
  const original = (await h.call('GET', `${P}/data/doc/production/contacts`)).json.documents[0]
  assert.notEqual(draft.body[1]._key, original.body[0]._key, 'a new key in the page')
  assert.deepEqual(r.data.keys, [draft.body[1]._key])
  // The copy is the page's own: the original changes, the page does not.
  assert.equal((await act([{ actionType: 'sanity.action.document.edit', draftId: 'drafts.contacts', publishedId: 'contacts', patch: { set: { body: 'Ask **#support**.' } } }])).status, 200)
  assert.match(blocksToMarkdown([(await h.call('GET', `${P}/data/doc/production/drafts.p1`)).json.documents[0].body[1]]), /#editorial/)
  // The history keeps the step.
  const hist = await h.call('GET', `${P}/data/history/production/documents/p1`)
  assert.equal(hist.status, 200, hist.text)
  assert.ok(JSON.stringify(hist.json).includes(r.data.transactionId), 'the unsync is a revision of the page')
  // Denials: an original the caller may not read (nothing to copy), a read-only token, an unknown key.
  const secretKey = draft.body[2]._key
  const hidden = await mcp(writer, 'unsync_block', { pageId: 'p1', key: secretKey })
  assert.equal(hidden.error, true)
  assert.match(JSON.stringify(hidden.data), /deleted, or you may not read it/)
  const reader = await h.token(['content:read'])
  const denied = await mcp(reader, 'unsync_block', { pageId: 'p1', key: secretKey })
  assert.equal(denied.error, true)
  assert.doesNotMatch(JSON.stringify(denied.data), /555-0100/)
  const unknown = await mcp(writer, 'unsync_block', { pageId: 'p1', key: 'nope' })
  assert.equal(unknown.error, true)
  assert.match(JSON.stringify(unknown.data), new RegExp(`body: ${secretKey}`))
  assert.equal((await h.call('GET', `${P}/data/doc/production/drafts.p1`)).json.documents[0].body.length, 3, 'nothing else changed')
})

// ------------------------------------------------------------------------------------------------ review (N4)

test('review: a cycle of six originals is found (no depth cap), and so is one a publish would close', async () => {
  const ids = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6']
  let w = await act(ids.map((id, i) => ({ actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: 'snippet', title: id, body: i < 5 ? `[syncedBlock: doc:${ids[i + 1]}]` : 'end' } })))
  assert.equal(w.status, 200, w.text)
  w = await act([{ actionType: 'sanity.action.document.edit', publishedId: 'c6', patch: { set: { body: '[syncedBlock: doc:c1]' } } }])
  assert.match(w.text, /synced_block_cycle/)
  // x's published version shows y; its draft no longer does. y → x would close the cycle once both are published.
  w = await act([
    { actionType: 'sanity.action.document.create', publishedId: 'px', attributes: { _type: 'snippet', title: 'X', body: '[syncedBlock: doc:py]' } },
    { actionType: 'sanity.action.document.create', publishedId: 'py', attributes: { _type: 'snippet', title: 'Y', body: 'plain' } },
    { actionType: 'sanity.action.document.publish', publishedId: 'px' }, { actionType: 'sanity.action.document.publish', publishedId: 'py' },
  ])
  assert.equal(w.status, 200, w.text)
  assert.equal((await act([{ actionType: 'sanity.action.document.edit', publishedId: 'px', patch: { set: { body: 'no more' } } }])).status, 200)
  w = await act([{ actionType: 'sanity.action.document.edit', publishedId: 'py', patch: { set: { body: '[syncedBlock: doc:px]' } } }, { actionType: 'sanity.action.document.publish', publishedId: 'py' }])
  assert.equal(w.status, 422, w.text)
  assert.match(w.text, /synced_block_cycle/)
})

test('review: a synced block that leads to more than 100 originals is refused (synced_block_limit)', async () => {
  const n = 105
  const ids = Array.from({ length: n }, (_, i) => `chain${i}`)
  const w = await act(ids.map((id, i) => ({ actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: 'snippet', title: id, body: i < n - 1 ? `[syncedBlock: doc:${ids[i + 1]}]` : 'end' } })))
  assert.equal(w.status, 200, w.text)
  const t = performance.now()
  const r = await act([{ actionType: 'sanity.action.document.create', publishedId: 'chainhead', attributes: { _type: 'page', title: 'Head', body: '[syncedBlock: doc:chain0]' } }])
  assert.match(r.text, /synced_block_limit/)
  assert.ok(performance.now() - t < 2000)
})
