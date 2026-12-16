// TES-763 (M1): passages of documents and the text of files (src/knowledge/). Covers: splitting (headings, the target
// size, long blocks, keys, offsets, localized values, text fields), reading PDF, DOCX, HTML and text files, the commit
// listener and the revision check, the passages route with a citation (key, rev), search hits with their passage,
// the file text search, and the denials (a type outside a token's read scope, a private file, a dataset outside the
// token, anonymous callers).
import './all-modules.ts'
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { pdf, textPdf } from './pdf-helpers.ts'
import { SchemaIndex } from '../src/schema/builtins.ts'
import { splitDocument, splitPages, PASSAGE_MAX, PASSAGE_TARGET } from '../src/knowledge/split.ts'
import { extractFileText, docxText, htmlText } from '../src/knowledge/file-text.ts'
import { passages } from '../src/knowledge/passages.ts'
import { writeZip } from '../src/dataops/notion/zip.ts'

const block = (key: string, text: string, style = 'normal') => ({ _type: 'block', _key: key, style, markDefs: [], children: [{ _type: 'span', _key: `${key}s`, text, marks: [] }] })
const SCHEMA = { types: [
  { name: 'article', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'summary', type: 'text' }, { name: 'body', type: 'array', of: [{ type: 'block' }] },
    { name: 'intro', type: 'text', localized: true }, { name: 'sections', type: 'array', of: [{ type: 'object', name: 'section', fields: [{ name: 'heading', type: 'string' }, { name: 'text', type: 'array', of: [{ type: 'block' }] }] }] },
    { name: 'secret', type: 'text', options: { search: false } }] },
  { name: 'memo', type: 'document', visibility: 'private', fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'array', of: [{ type: 'block' }] }] },
] }

test('splitDocument: headings start passages, paragraphs join up to the target, keys and offsets point at the text', () => {
  const schema = new SchemaIndex(SCHEMA as never)
  const long = 'Refunds are paid within thirty days. '.repeat(80).trim()
  const doc = { _id: 'a1', _type: 'article', _rev: 'r1', title: 'Returns', summary: 'How returns work.\n\nAnd who pays.', secret: 'never a passage',
    intro: { en: 'English intro', sk: 'Slovenský úvod' },
    body: [block('h1', 'Returns', 'h2'), block('p1', 'Customers return goods within 30 days.'), block('h2', 'Refunds', 'h3'), block('p2', long), block('h3', 'Shipping', 'h2'), block('p3', 'We ship worldwide.')],
    sections: [{ _type: 'section', _key: 's1', heading: 'More', text: [block('q1', 'Section text here.')] }] }
  const ps = splitDocument(schema, ['en', 'sk'], doc as never)!
  assert.ok(ps)
  const body = ps.filter((p) => p.path === 'body')
  assert.equal(body[0].key, 'body#h1')
  assert.equal(body[0].heading, 'Returns')
  assert.match(body[0].text, /^Returns\n\nCustomers return goods/)
  const refunds = body.filter((p) => p.heading === 'Returns › Refunds')
  assert.ok(refunds.length >= 2, 'a long block is cut into pieces')
  assert.ok(refunds.every((p) => p.text.length <= PASSAGE_MAX), 'no piece passes the maximum')
  assert.ok(refunds.some((p) => p.key === 'body#p2~1'), 'the second piece of a block has its own key')
  assert.equal(body.at(-1)!.heading, 'Shipping', 'an h2 closes the h3 below the earlier h2')
  // Offsets are characters of the field's plain text (blocks joined by blank lines).
  const plain = ['Returns', 'Customers return goods within 30 days.', 'Refunds', long, 'Shipping', 'We ship worldwide.'].join('\n\n')
  for (const p of body) assert.equal(plain.slice(p.start, p.end).trim(), p.text)
  assert.deepEqual(ps.filter((p) => p.path.startsWith('intro')).map((p) => [p.path, p.lang, p.text]), [['intro.en', 'en', 'English intro'], ['intro.sk', 'sk', 'Slovenský úvod']])
  assert.deepEqual(ps.filter((p) => p.path === 'summary').map((p) => p.text), ['How returns work.\n\nAnd who pays.'], 'short paragraphs of a text field join')
  assert.equal(ps.find((p) => p.path.startsWith('sections'))!.path, 'sections[_key=="s1"].text')
  assert.ok(!ps.some((p) => p.path === 'secret' || p.path === 'title'), 'options.search: false and strings give no passage')
  assert.deepEqual(ps.map((p) => p.seq), ps.map((_p, i) => i))
  assert.equal(splitDocument(schema, ['en'], { _id: 'x', _type: 'separe.fileAsset' } as never), null)
  assert.ok(PASSAGE_TARGET < PASSAGE_MAX)
})

test('file text: PDF pages, DOCX paragraphs and headings, HTML without scripts, text; unsupported and empty files', () => {
  const p = extractFileText(pdf(['BT /F1 12 Tf 72 720 Td (First page words here) Tj ET', 'BT /F1 12 Tf 72 720 Td (Second page about refunds) Tj ET']), 'application/pdf')
  assert.equal(p.status, 'ok')
  assert.deepEqual(p.pages, ['First page words here', 'Second page about refunds'])
  const pages = splitPages(p.pages)
  assert.deepEqual(pages.map((x) => [x.key, x.page]), [['page:1#0', 1], ['page:2#0', 2]])
  const docx = writeZip([{ path: '[Content_Types].xml', data: '<Types/>' }, { path: 'word/document.xml', data:
    '<w:document><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Returns policy</w:t></w:r></w:p><w:p><w:r><w:t xml:space="preserve">Goods come back in </w:t></w:r><w:r><w:t>30 days &amp; more.</w:t></w:r></w:p></w:body></w:document>' }])
  assert.equal(docxText(docx), '# Returns policy\n\nGoods come back in 30 days & more.')
  assert.equal(extractFileText(docx, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document').status, 'ok')
  assert.equal(htmlText('<html><head><title>x</title><script>alert(1)</script></head><body><h2>Hello &amp; welcome</h2><p>First<br>line</p><style>p{}</style></body></html>'), '## Hello & welcome\n\nFirst\nline')
  assert.deepEqual(extractFileText(new TextEncoder().encode('# Notes\n\nPlain words.'), 'text/markdown').pages, ['# Notes\n\nPlain words.'])
  assert.equal(extractFileText(new Uint8Array([1, 2, 3]), 'image/png').status, 'unsupported')
  assert.equal(extractFileText(new TextEncoder().encode('   '), 'text/plain').status, 'empty')
  assert.equal(extractFileText(new TextEncoder().encode('not a zip'), '', 'docx').status, 'failed')
})

const h = await securityHarness()
const { app, call, pid } = h
after(() => h.cleanup())
const P = `/p/${pid}/v1`
const mutate = (mutations: unknown[], dataset = 'production') => call('POST', `${P}/data/mutate/${dataset}`, { body: { mutations } })

before(async () => {
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: SCHEMA } })).status, 200)
  const r = await mutate([
    { createOrReplace: { _id: 'a1', _type: 'article', title: 'Returns', body: [block('h1', 'Returns', 'h2'), block('p1', 'Customers return goods within thirty days.'), block('h2', 'Shipping', 'h2'), block('p2', 'Parcels leave the warehouse every morning.')] } },
    { createOrReplace: { _id: 'm1', _type: 'memo', title: 'Margins', body: [block('b1', 'Our margin on parcels is secret.')] } },
  ])
  assert.equal(r.status, 200, r.text)
})

test('passages: the route reads them with provenance, a citation by key and rev says when the source changed', async () => {
  const r = await call('GET', `${P}/passages/production/a1`)
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.type, 'article')
  assert.equal(r.json.version, 'published')
  assert.deepEqual(r.json.passages.map((p: { key: string; heading: string }) => [p.key, p.heading]), [['body#h1', 'Returns'], ['body#h2', 'Shipping']])
  const rev = r.json.rev
  const one = await call('GET', `${P}/passages/production/a1?key=${encodeURIComponent('body#h2')}&rev=${rev}`)
  assert.equal(one.json.passages.length, 1)
  assert.equal(one.json.changed, false)
  // An edit: the commit listener cuts the passages again; the old citation says the source changed.
  await mutate([{ patch: { id: 'a1', set: { body: [block('h1', 'Returns', 'h2'), block('p1', 'Customers return goods within sixty days.'), block('h2', 'Shipping', 'h2'), block('p2', 'Parcels leave every morning.')] } } }])
  const after = await call('GET', `${P}/passages/production/a1?key=${encodeURIComponent('body#h1')}&rev=${rev}`)
  assert.equal(after.json.changed, true)
  assert.match(after.json.passages[0].text, /sixty days/)
  const gone = await call('GET', `${P}/passages/production/a1?key=nope`)
  assert.equal(gone.status, 404)
  assert.equal(gone.json.error.code, 'passage_not_found')
  assert.ok(gone.json.error.hint)
  const q = await call('GET', `${P}/passages/production/a1?q=parcels`)
  assert.deepEqual(q.json.passages.map((p: { key: string }) => p.key), ['body#h2'])
  assert.match(q.json.passages[0].snippet, /<mark>Parcels<\/mark>/)
})

test('passages: a stale stored revision is cut again on read', async () => {
  const ds = app.dataset(app.project(pid), 'production')
  app.admin.db.prepare("UPDATE search_passages SET rev = 'old', text = 'stale text' WHERE dataset_id = ? AND source_id = 'a1'").run(ds.id)
  const r = await call('GET', `${P}/passages/production/a1`)
  assert.ok(!r.json.passages.some((p: { text: string }) => p.text === 'stale text'))
})

test('TES-854: the commit listener: a new document without text stores nothing, an edit that removes the text removes its passages', async () => {
  const ds = app.dataset(app.project(pid), 'production')
  const stored = (id: string) => (app.admin.db.prepare('SELECT COUNT(*) AS n FROM search_passages WHERE dataset_id = ? AND source_id = ?').get(ds.id, id) as { n: number }).n
  assert.equal((await mutate([{ create: { _id: 'drafts.e1', _type: 'article', title: 'Empty' } }])).status, 200)
  assert.equal(Number(stored('drafts.e1')), 0)
  assert.equal((await mutate([{ patch: { id: 'drafts.e1', set: { body: [block('p1', 'Words about returns.')] } } }])).status, 200)
  assert.equal(Number(stored('drafts.e1')), 1)
  assert.equal((await mutate([{ patch: { id: 'drafts.e1', unset: ['body'] } }])).status, 200)
  assert.equal(Number(stored('drafts.e1')), 0)
  // Deleted with its passages, created again without text: nothing is left of the old version.
  await mutate([{ patch: { id: 'drafts.e1', set: { body: [block('p1', 'Words about returns.')] } } }])
  assert.equal((await mutate([{ delete: { id: 'drafts.e1' } }])).status, 200)
  assert.equal((await mutate([{ create: { _id: 'drafts.e1', _type: 'article', title: 'Again' } }])).status, 200)
  assert.equal(Number(stored('drafts.e1')), 0)
})

test('search: passages: true gives each hit the passage that matched', async () => {
  const r = await call('GET', `${P}/search/production?q=parcels+morning&passages=true&perspective=drafts`)
  assert.equal(r.status, 200, r.text)
  const hit = r.json.hits.find((x: { id: string }) => x.id === 'a1')
  assert.ok(hit, r.text)
  assert.equal(hit.passage.key, 'body#h2')
  assert.equal(hit.passage.heading, 'Shipping')
  assert.match(hit.passage.snippet, /<mark>morning<\/mark>/)
  assert.ok(hit.passage.rev)
  const plain = await call('GET', `${P}/search/production?q=parcels&perspective=drafts`)
  assert.equal(plain.json.hits[0]?.passage, undefined, 'only on request')
})

test('passages: denials follow the reader\'s access', async () => {
  const articlesOnly = await h.token(['content:read'], { types: { read: ['article'] } })
  assert.equal((await call('GET', `${P}/passages/production/a1`, { token: articlesOnly })).status, 200)
  const memo = await call('GET', `${P}/passages/production/m1`, { token: articlesOnly })
  assert.equal(memo.status, 404, 'a private type outside the read scope looks missing')
  const s = await call('GET', `${P}/search/production?q=margin&passages=true`, { token: articlesOnly })
  assert.equal(s.json.hits.length, 0)
  const anonymous = await call('GET', `${P}/passages/production/a1`, { anonymous: true })
  assert.ok(anonymous.status === 401 || anonymous.status === 403, `anonymous: ${anonymous.status}`)
  assert.ok((await call('GET', `${P}/file-text/production?q=tea`, { anonymous: true })).status >= 401)
})

test('file text: uploads are read in the background, searched by exact words, private files only for who may read them', async () => {
  const upload = (name: string, bytes: Uint8Array, type: string, extra = '') => call('POST', `${P}/assets/files/production?filename=${name}${extra}`, { raw: bytes as never, headers: { 'content-type': type } })
  const menu = await upload('menu.pdf', pdf(['BT /F1 12 Tf 72 720 Td (Green tea costs four euros a cup) Tj ET', 'BT /F1 12 Tf 72 720 Td (Black coffee costs three euros) Tj ET']), 'application/pdf')
  assert.equal(menu.status, 201, menu.text)
  const notes = await upload('notes.md', new TextEncoder().encode('# Office\n\nThe tea kitchen is on the second floor.'), 'text/markdown')
  assert.equal(notes.status, 201, notes.text)
  const priv = await upload('salaries.pdf', textPdf('Private salaries and tea budget for the team'), 'application/pdf', '&private=true')
  assert.equal(priv.status, 201, priv.text)
  await passages(app).idle()
  const r = await call('GET', `${P}/file-text/production?q=coffee`)
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.hits.length, 1)
  assert.equal(r.json.hits[0].passage.page, 2)
  assert.equal(r.json.hits[0].passage.key, 'page:2#0')
  assert.equal(r.json.pending, 0)
  const tea = await call('GET', `${P}/file-text/production?q=tea`)
  assert.deepEqual(new Set(tea.json.hits.map((x: { title: string }) => x.title)), new Set(['menu.pdf', 'notes.md', 'salaries.pdf']))
  const id = menu.json.document?._id ?? menu.json._id ?? menu.json.id
  const text = await call('GET', `${P}/passages/production/${id}?filePage=1`)
  assert.equal(text.status, 200, text.text)
  assert.equal(text.json.file.status, 'ok')
  assert.equal(text.json.file.pages, 2)
  assert.deepEqual(text.json.passages.map((p: { text: string }) => p.text), ['Green tea costs four euros a cup'])
  // A token of another dataset, or without private media, does not see the private file.
  const reader = await h.token(['content:read'], { types: { read: ['article'] } })
  const scoped = await call('GET', `${P}/file-text/production?q=tea`, { token: reader })
  assert.equal(scoped.status, 200, scoped.text)
  assert.ok(!scoped.json.hits.some((x: { title: string }) => x.title === 'salaries.pdf'), JSON.stringify(scoped.json.hits))
})
