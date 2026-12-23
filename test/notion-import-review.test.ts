// TES-482 (N4) review: regressions for the importer's security and correctness findings. Time bounds on hostile input
// (the shared Markdown parser, stripHtml, wide CSVs), the ZIP reader's real-byte budget, the link filter after parsing
// (escaped labels, no person mentions, no notifications), names that are prototype members or collide with the page
// type, re-imports that keep edits made in Separe (conflicts, overwrite), stable row ids, refusing what the caller may
// not read, and checks that run before anything is saved.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { deflateRawSync, crc32 } from 'node:zlib'
import { randomBytes } from 'node:crypto'
import { securityHarness } from './security-helpers.ts'
import { readZip, writeZip, ZIP_LIMITS } from '../src/dataops/notion/zip.ts'
import { notionToBlocks, stripHtml } from '../src/dataops/notion/markdown.ts'
import { markdownToBlocks, inlineBlock } from '../src/content/markdown.ts'
import { updatesOf } from './inbox-helpers.ts' // TES-879: a person's notices are the Inbox's Updates

const ID = (n: number) => n.toString(16).padStart(32, 'a')
const ms = (f: () => unknown) => { const t = performance.now(); f(); return performance.now() - t }

// ------------------------------------------------------------------------------------------------ time bounds

test('markdown: a 2 MB line of "[" or of "[x](" parses in well under a second (shared parser and the importer)', () => {
  const brackets = '['.repeat(2 * 1048576)
  const mix = '[a](['.repeat(2 * 1048576 / 5)
  const cx = { members: new Set(['block']), mentions: true, internalLinks: true, resolve: () => null, asset: () => '', note: () => {} }
  for (const [name, s] of [['brackets', brackets], ['mix', mix]] as const) {
    assert.ok(ms(() => markdownToBlocks(s)) < 1500, `shared parser, ${name}`)
    assert.ok(ms(() => notionToBlocks(s, cx)) < 1500, `importer, ${name}`)
  }
  assert.ok(ms(() => stripHtml('<a'.repeat(1048576))) < 1000, 'stripHtml')
  // Links still parse, escaped brackets in labels included; over-long ones stay text.
  const b = inlineBlock('see [a \\[b\\] c](https://x.dev) and [y](doc:p1)', 'normal')
  assert.equal(b.markDefs.length, 2)
  assert.equal(inlineBlock(`[${'a'.repeat(1001)}](https://x.dev)`, 'normal').markDefs.length, 0)
})

// ------------------------------------------------------------------------------------------------ the ZIP reader

function rawZip(local: Buffer[], central: { name: string; local: number; csize: number; usize: number; crc: number; method: number }[]): Uint8Array {
  const body = Buffer.concat(local)
  const cds = central.flatMap((e) => {
    const name = Buffer.from(e.name), ch = Buffer.alloc(46)
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE((3 << 8) | 20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x800, 8); ch.writeUInt16LE(e.method, 10)
    ch.writeUInt32LE(e.crc, 16); ch.writeUInt32LE(e.csize, 20); ch.writeUInt32LE(e.usize, 24); ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(((0o100644 << 16) >>> 0), 38); ch.writeUInt32LE(e.local, 42)
    return [ch, name]
  })
  const cd = Buffer.concat(cds), end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length, 8); end.writeUInt16LE(central.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(body.length, 16)
  return new Uint8Array(Buffer.concat([body, cd, end]))
}
const localHeader = (name: string, method: number, crc: number, csize: number, usize: number) => {
  const n = Buffer.from(name), lh = Buffer.alloc(30)
  lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x800, 6); lh.writeUInt16LE(method, 8); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(csize, 18); lh.writeUInt32LE(usize, 22); lh.writeUInt16LE(n.length, 26)
  return Buffer.concat([lh, n])
}

test('zip: overlapping entries, padding that hides the real ratio, and the inflated total are refused on real bytes', () => {
  const page = Buffer.concat([Buffer.from('# T\n\n'), Buffer.from(randomBytes(300_000).toString('hex'))])
  const comp = deflateRawSync(page), crc = crc32(page) >>> 0
  const lh = localHeader('x.md', 8, crc, comp.length, page.length)
  const many = rawZip([lh, comp], Array.from({ length: 50 }, (_, i) => ({ name: `P ${ID(i)}.md`, local: 0, csize: comp.length, usize: page.length, crc, method: 8 })))
  assert.throws(() => readZip(many), /overlap/)
  // A 20 MB page deflates to ~20 KB; padding after the stream makes the declared ratio look fine.
  const big = Buffer.alloc(20 * 1048576, 97), bc = deflateRawSync(big), bcrc = crc32(big) >>> 0, pad = Buffer.alloc(big.length / 150)
  const padded = rawZip([localHeader('a.md', 8, bcrc, bc.length + pad.length, big.length), bc, pad], [{ name: 'a.md', local: 0, csize: bc.length + pad.length, usize: big.length, crc: bcrc, method: 8 }])
  assert.throws(() => readZip(padded)[0].data(), /compressed more than/)
  // The total of one import: refused from the directory, and again before each entry is inflated.
  const z = writeZip([{ path: 'a.md', data: 'x'.repeat(4000) }, { path: 'b.md', data: 'y'.repeat(4000) }])
  assert.throws(() => readZip(z, { ...ZIP_LIMITS, totalBytes: 6000 }), /unpacks to more than/)
  const e = readZip(z, { ...ZIP_LIMITS, totalBytes: 8000 })
  assert.equal(e[0].data().byteLength + e[1].data().byteLength, 8000)
  assert.equal(e[0].data().byteLength, 4000, 'an entry read again counts once')
  const tight = readZip(writeZip([{ path: 'a.md', data: 'x'.repeat(4000) }]), { ...ZIP_LIMITS, totalBytes: 4000 })
  assert.equal(tight[0].data().byteLength, 4000)
})

// ------------------------------------------------------------------------------------------------ the importer

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const imp = (bytes: Uint8Array, q = '', token?: string) => h.call('POST', `${P}/import/production/notion${q}`, { raw: bytes as never, token, headers: { 'content-type': 'application/zip' } })
const draft = async (id: string) => (await h.call('GET', `${P}/data/doc/production/drafts.${id}`)).json.documents[0]

test('setup: a live schema', async () => {
  assert.equal((await h.call('PUT', `/v1/projects/${h.pid}/schema/owner`, { body: { owner: 'live' } })).status, 200)
})

test('limits before decoding: more pages than one import takes are refused from the file list alone', async () => {
  const files = Array.from({ length: 2001 }, (_, i) => ({ path: `P ${ID(1000 + i)}.md`, data: '# P', store: true }))
  const r = await imp(writeZip(files), '?dryRun=1')
  assert.equal(r.status, 413, r.text)
  assert.match(r.text, /2001 pages/)
})

test('a wide CSV: 20,000 blank headers finish quickly; columns past 500 are left out with a warning', async () => {
  const cols = 20_000
  const t = performance.now()
  const r = await imp(writeZip([{ path: `Wide ${ID(1)}.csv`, data: `Name${','.repeat(cols)}\nRow${','.repeat(cols)}\n` }]), '?dryRun=1')
  assert.equal(r.status, 200, r.text)
  assert.ok(performance.now() - t < 3000, `${Math.round(performance.now() - t)} ms`)
  assert.ok(r.json.warnings.some((w: any) => w.code === 'too_many_columns'))
  assert.equal(r.json.types.find((x: any) => x.source === 'database').fields.length, 502, 'title, 500 columns, body')
})

test('names: "constructor" and "toString" columns, and a database called "Page" next to the page type', async () => {
  const r = await imp(writeZip([
    { path: `Home ${ID(2)}.md`, data: '# Home\n\ntext' },
    { path: `Page ${ID(3)}.csv`, data: 'Name,constructor,toString,valueOf\nA,x,y,z\n' },
  ]), `?dryRun=1&columns=${encodeURIComponent(JSON.stringify({ Page: { valueOf: 'string' } }))}`)
  assert.equal(r.status, 200, r.text)
  const names = r.json.types.map((t: any) => t.name)
  assert.deepEqual(names, ['notionPage', 'notionPage2'])
  assert.deepEqual(r.json.types[1].fields.map((f: any) => f.name), ['title', 'constructor', 'toString', 'valueOf', 'body'])
})

test('links: escaped labels do not slip past the filter; imported text mentions nobody and notifies nobody', async () => {
  const m = await h.member('victim@review.test', 'editor')
  const id = ID(10)
  const md = ['# Hello', '', `Hi @[x\\]](user:${m.user.id}) please look`, 'Click [here\\]](javascript:alert%28document.cookie%29) now', 'Secret [s\\]](doc:some-private-doc) ref', `Plain @[Name](user:${m.user.id}) and [doc](doc:other)`].join('\n')
  const r = await imp(writeZip([{ path: `Note ${id}.md`, data: md }]))
  assert.equal(r.status, 201, r.text)
  const body = JSON.stringify((await draft(`notion-${id}`)).body)
  assert.ok(!body.includes('"user"'), body)
  assert.ok(!/"href":"javascript/i.test(body), body)
  assert.ok(!body.includes('"_ref":"some-private-doc"') && !body.includes('"_ref":"other"'), body)
  assert.ok(r.json.unsupported.mention_dropped && r.json.unsupported.link_dropped)
  const n = await updatesOf(h.call, h.pid, { cookie: m.cookie, csrf: m.csrf })
  assert.ok(!JSON.stringify(n.json).includes(`notion-${id}`))
  const hist = (await h.call('GET', `${P}/data/history/production/documents/notion-${id}`)).json.revisions
  assert.equal(hist[0].kind, 'import')
})

test('re-import: edits made in Separe stay when Notion did not change; both changed is a conflict; overwrite replaces', async () => {
  const id = ID(30)
  const v1 = writeZip([{ path: `Kept ${id}.md`, data: '# Kept\n\nfrom notion' }])
  assert.equal((await imp(v1)).status, 201)
  const e = await h.call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: `notion-${id}`, patch: { set: { icon: '🔥', title: 'Renamed in Separe' } } }] } })
  assert.ok(e.status < 300, e.text)
  let r = await imp(v1)
  assert.deepEqual([r.json.documents.update, r.json.documents.conflict, r.json.documents.keptEdits], [0, 0, 1])
  let d = await draft(`notion-${id}`)
  assert.deepEqual([d.title, d.icon], ['Renamed in Separe', '🔥'])
  const v2 = writeZip([{ path: `Kept ${id}.md`, data: '# Kept\n\nchanged in notion' }])
  r = await imp(v2, '?dryRun=1')
  assert.deepEqual(r.json.documents.conflicts, [`notion-${id}`])
  r = await imp(v2)
  assert.equal(r.json.documents.conflict, 1)
  assert.equal((await draft(`notion-${id}`)).title, 'Renamed in Separe', 'a conflict is skipped')
  r = await imp(v2, '?overwrite=1')
  d = await draft(`notion-${id}`)
  assert.equal(d.title, 'Kept')
  assert.match(JSON.stringify(d.body), /changed in notion/)
  // Changed in Notion, not edited in Separe: updated without a conflict.
  r = await imp(writeZip([{ path: `Kept ${id}.md`, data: '# Kept\n\nchanged again' }]))
  assert.deepEqual([r.json.documents.update, r.json.documents.conflict], [1, 0])
})

test('rows without a page keep their ids when a row is added above them', async () => {
  const db = ID(40)
  assert.equal((await imp(writeZip([{ path: `Inv ${db}.csv`, data: 'Name,Qty\nApple,1\nPear,2\nPear,3\n' }]))).status, 201)
  const r = await imp(writeZip([{ path: `Inv ${db}.csv`, data: 'Name,Qty\nBanana,9\nApple,1\nPear,2\nPear,3\n' }]))
  assert.deepEqual([r.json.documents.create, r.json.documents.unchanged], [1, 3], JSON.stringify(r.json.documents))
  const rows = (await h.call('POST', `${P}/data/query/production`, { body: { query: '*[_type == "notionInv"]{ title }', perspective: 'drafts' } })).json.result
  assert.equal(rows.length, 4)
})

test('a document the caller may not read is refused without naming its type', async () => {
  const s = (await h.call('GET', `/v1/projects/${h.pid}/schema`)).json
  const types = (s.schema ?? s).types
  assert.ok((await h.call('PUT', `/v1/projects/${h.pid}/schema`, { body: { schema: { types: [...types, { name: 'vault', type: 'document', visibility: 'private', fields: [{ name: 'title', type: 'string' }] }] }, force: true } })).status < 300)
  const id = ID(50)
  assert.ok((await h.call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.create', publishedId: `notion-${id}`, attributes: { _type: 'vault', title: 'hidden' } }] } })).status < 300)
  const writer = await h.token(['content:read', 'content:write', 'assets:write'])
  const r = await imp(writeZip([{ path: `Probe ${id}.md`, data: '# Probe' }]), '?dryRun=1', writer)
  assert.equal(r.status, 403, r.text)
  assert.ok(!r.text.includes('vault'))
  const owner = await imp(writeZip([{ path: `Probe ${id}.md`, data: '# Probe' }]), '?dryRun=1')
  assert.equal(owner.status, 409)
  assert.ok(!owner.text.includes('vault'), 'the type is not named')
})

test('checks before effects: no assets:write means nothing is saved, not even the types', async () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  const token = await h.token(['content:read', 'content:write', 'schema:write'])
  const r = await imp(writeZip([{ path: `Pics ${ID(60)}.md`, data: `# Pics\n\n![x](Pics%20${ID(60)}/a.png)` }, { path: `Pics ${ID(60)}/a.png`, data: png }]), '?pageType=reviewPages', token)
  assert.equal(r.status, 403, r.text)
  assert.ok(!(await h.call('GET', `/v1/projects/${h.pid}/schema`)).text.includes('reviewPages'), 'the type was not created')
})

test('TES-982: the files of an import are private where the project makes new files private', async () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  const set = async (newFiles: string) => assert.equal((await h.call('PATCH', `/v1/projects/${h.pid}`, { body: { settings: { media: { newFiles } } } })).status, 200)
  await set('private')
  try {
    const r = await imp(writeZip([{ path: `Map ${ID(61)}.md`, data: `# Map\n\n![x](Map%20${ID(61)}/a.png)` }, { path: `Map ${ID(61)}/a.png`, data: png }]))
    assert.equal(r.json.assets?.uploaded, 1, r.text)
    const files = (await h.call('GET', `${P}/assets/production?visibility=private`)).json.assets as { url: string }[]
    assert.equal(files.length, 1)
    assert.equal((await h.call('GET', new URL(files[0].url).pathname, { anonymous: true })).status, 403)
  } finally { await set('public') }
})

test('MCP: import_notion is annotated destructive (a re-import replaces drafts)', async () => {
  const token = await h.token(['content:read', 'content:write'])
  const r = await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })
  const t = r.json.result.tools.find((x: any) => x.name === 'import_notion')
  assert.equal(t.annotations.destructiveHint, true)
})
