// TES-482 (N4): the Notion importer. The ZIP reader's safety checks (zip slip, symlinks, bombs, limits, nested parts),
// the export fixture (test/fixtures/notion-export: pages, a database as CSV with its row pages, an image) as a dry-run
// report, then the import (types, page tree, properties, relations, people, links, files, fallbacks, untrusted text),
// a second import that changes nothing, the denial cases, and MCP import_notion. No network: the fixture is zipped here.
import '../src/cli/local-server.ts' // TES-818: the data commands (sdk/cli/dataops.ts) run locally through it
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { securityHarness } from './security-helpers.ts'
import { readZip, writeZip, safePath, ZIP_LIMITS } from '../src/dataops/notion/zip.ts'

const FIXTURE = join(import.meta.dirname, 'fixtures/notion-export')
const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? files(join(dir, n)) : [join(dir, n)]))
const EXPORT = writeZip(files(FIXTURE).map((f) => ({ path: relative(FIXTURE, f), data: new Uint8Array(readFileSync(f)) })))

const W = 'notion-1a2b3c4d5e6f40718293a4b5c6d7e8f9', O = 'notion-2b3c4d5e6f7a48192a3b4c5d6e7f8091', R1 = 'notion-4d5e6f7a8b9c40314c5d6e7f80910213'

test('zip: safe paths, symlinks, bombs, limits, nested parts', () => {
  assert.equal(safePath('a/b.md'), 'a/b.md')
  for (const p of ['../evil.md', '/etc/passwd', 'C:/x.md', 'a/../../b', 'a\\..\\b', 'a/./b', 'a\u0000b']) assert.equal(safePath(p), null, p)
  assert.throws(() => readZip(writeZip([{ path: '../evil.md', data: 'x' }])), /Unsafe path/)
  assert.throws(() => readZip(writeZip([{ path: 'link.md', data: '/etc/passwd', symlink: true }])), /symbolic link/)
  assert.throws(() => readZip(new Uint8Array([1, 2, 3])), /Not a ZIP/)
  // A bomb: 4 MB of zeros compress far beyond 200:1.
  assert.throws(() => readZip(writeZip([{ path: 'zeros.md', data: new Uint8Array(4 * 1048576) }])), (e: any) => e.code === 'too_large' && /compressed more than/.test(e.message))
  assert.throws(() => readZip(writeZip([{ path: 'a.md', data: 'a' }, { path: 'b.md', data: 'b' }]), { ...ZIP_LIMITS, entries: 1 }), /more than 1 files/)
  assert.throws(() => readZip(writeZip([{ path: 'a.md', data: 'abcdef' }]), { ...ZIP_LIMITS, totalBytes: 3 }), /unpacks to more than/)
  // A damaged entry (the CRC does not match) is refused.
  const z = writeZip([{ path: 'a.md', data: 'hello', store: true }])
  z[30 + 'a.md'.length] = 'j'.charCodeAt(0)
  assert.throws(() => readZip(z)[0].data(), /damaged/)
  // Notion's large exports: Part-N.zip files inside one .zip.
  const outer = writeZip([{ path: 'Export-Part-1.zip', data: writeZip([{ path: 'Page 0123456789abcdef0123456789abcdef.md', data: '# Page' }]) }])
  assert.deepEqual(readZip(outer).map((e) => e.path), ['Export-Part-1/Page 0123456789abcdef0123456789abcdef.md'])
})

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const importZip = (bytes: Uint8Array, q = '', token?: string, anonymous = false) => h.call('POST', `${P}/import/production/notion${q}`, { raw: bytes as never, token, anonymous, headers: { 'content-type': 'application/zip' } })
const doc = async (id: string) => (await h.call('GET', `${P}/data/doc/production/drafts.${id}`)).json.documents[0]

test('setup: a live schema', async () => {
  const r = await h.call('PUT', `/v1/projects/${h.pid}/schema/owner`, { body: { owner: 'live' } })
  assert.equal(r.status, 200, r.text)
})

test('dry run: the mapping report (types and fields, counts, fallbacks, warnings); nothing is written', async () => {
  const r = await importZip(EXPORT, '?dryRun=1')
  assert.equal(r.status, 200, r.text)
  const rep = r.json
  assert.equal(rep.dryRun, true)
  assert.deepEqual([rep.source.pages, rep.source.databases, rep.source.rows], [2, 1, 4])
  assert.deepEqual(rep.types.map((t: any) => [t.name, t.action, t.source]), [['notionPage', 'create', 'pages'], ['notionTasks', 'create', 'database']])
  const tasks = rep.types[1]
  const kind = (col: string) => tasks.fields.find((f: any) => f.column === col)?.kind
  assert.deepEqual(['Status', 'Assignee', 'Due', 'Tags', 'Done', 'Estimate', 'Related page', 'Website'].map(kind), ['select', 'string', 'date', 'multiSelect', 'boolean', 'number', 'relation', 'url'])
  assert.ok(rep.warnings.some((w: any) => w.code === 'person_as_text' && w.column === 'Assignee'), 'a person who is no member keeps the column as text')
  assert.deepEqual([rep.documents.total, rep.documents.create], [6, 6])
  assert.deepEqual([rep.assets.files, rep.assets.images], [1, 1])
  for (const k of ['link_dropped']) assert.ok(rep.unsupported[k], k)
  for (const k of ['todo_as_bullet', 'toggle_flattened', 'equation_as_code']) assert.equal(rep.unsupported[k], undefined, `${k}: the page body holds to-dos, toggles (TES-722) and equations (TES-723)`)
  assert.ok(rep.links.rewritten >= 3)
  assert.ok(tasks.definition.description.includes('(notion:3c4d5e6f7a8b49203b4c5d6e7f809102)'))
  assert.equal((await h.call('GET', `${P}/data/doc/production/${W}`)).json.documents.length, 0, 'nothing written')
  assert.ok(!(await h.call('GET', `/v1/projects/${h.pid}/schema`)).text.includes('notionPage'))
})

test('denials: anonymous, read-only, and a writer without schema:write when types must be created', async () => {
  assert.ok([401, 403].includes((await importZip(EXPORT, '', undefined, true)).status))
  const reader = await h.token(['content:read'])
  assert.equal((await importZip(EXPORT, '?dryRun=1', reader)).status, 403)
  const writer = await h.token(['content:read', 'content:write', 'assets:write'])
  const w = await importZip(EXPORT, '', writer)
  assert.equal(w.status, 403, w.text)
  assert.match(w.text, /schema:write/)
  const publish = await importZip(EXPORT, '?publish=1', writer)
  assert.equal(publish.status, 403, 'publishing needs content:publish')
})

test('import: the page tree, the database with its properties, links, files and fallbacks', async () => {
  const r = await importZip(EXPORT)
  assert.equal(r.status, 201, r.text)
  assert.equal(r.json.assets.uploaded, 1)
  const schema = (await h.call('GET', `/v1/projects/${h.pid}/schema`)).json
  assert.ok(JSON.stringify(schema).includes('"notionTasks"'))
  const wiki = await doc(W)
  assert.equal(wiki.title, 'Team Wiki')
  assert.equal(wiki.icon, '🏠')
  const types = wiki.body.map((b: any) => b._type)
  for (const t of ['callout', 'databaseView', 'code', 'table', 'toggle', 'divider']) assert.ok(types.includes(t), t)
  const toggle = wiki.body.find((b: any) => b._type === 'toggle')
  assert.ok(toggle.title && toggle.body?.length, JSON.stringify(toggle))
  assert.equal(wiki.body.find((b: any) => b._type === 'databaseView').view, 'default.notionTasks.table')
  assert.equal(wiki.body.find((b: any) => b._type === 'callout').icon, '💡')
  assert.equal(wiki.body.find((b: any) => b._type === 'equation').latex, 'E = mc^2', 'TES-723: an equation block')
  // A link to another page whose text is its title is a mention; javascript: links and HTML stay text.
  const text = JSON.stringify(wiki.body)
  assert.ok(text.includes(`"_ref":"${O}"`), 'Onboarding mentioned')
  assert.ok(!text.includes('javascript:') && !text.includes('<script>'), text.slice(0, 400))
  const todos = wiki.body.filter((b: any) => b.listItem === 'todo').map((b: any) => [b.children[0].text, !!b.checked])
  assert.deepEqual(todos, [['Read the handbook', false], ['Set up your laptop', true]])
  const onboarding = await doc(O)
  assert.equal(onboarding.parent._ref, W, 'the hierarchy is kept')
  const img = onboarding.body.find((b: any) => b._type === 'image')
  assert.match(img.asset._ref, /^image-/)
  assert.equal(img.alt, 'Team diagram')
  const row = await doc(R1)
  assert.equal(row._type, 'notionTasks')
  assert.equal(row.status, 'In progress')
  assert.equal(row.due, '2026-11-17')
  assert.deepEqual(row.tags, ['writing', 'onboarding'])
  assert.equal(row.done, false)
  assert.equal(row.estimate, 3)
  assert.equal(row.website, 'https://example.com/welcome')
  assert.deepEqual(row.relatedPage?.map?.((x: any) => x._ref), [O], JSON.stringify(row))
  assert.match(JSON.stringify(row.body), /Draft the email for new starters/)
  assert.ok(!JSON.stringify(row.body).includes('Status: In progress'), 'the property lines are not in the text')
  // A row without a page gets a stable id from its database and title.
  const rows = (await h.call('POST', `${P}/data/query/production`, { body: { query: '*[_type == "notionTasks"]{ _id, title }', perspective: 'drafts' } })).json.result
  assert.equal(rows.length, 4)
})

test('a second import of the same export changes nothing; with publish it publishes', async () => {
  const again = await importZip(EXPORT)
  assert.equal(again.status, 201, again.text)
  assert.deepEqual([again.json.documents.create, again.json.documents.update, again.json.documents.unchanged], [0, 0, 6], JSON.stringify(again.json.documents))
  assert.ok(again.json.types.every((t: any) => t.action === 'reuse'))
  const pub = await importZip(EXPORT, '?publish=1')
  assert.equal(pub.status, 201, pub.text)
  assert.equal(pub.json.published, 6)
  assert.equal((await h.call('GET', `${P}/data/doc/production/${O}`)).json.documents[0].title, 'Onboarding')
})

test('MCP import_notion: a real import needs confirm (0.121, CON-4), dryRun reports; a read-only token is refused', async () => {
  const writer = await h.token(['content:read', 'content:write', 'assets:write'])
  const call = async (token: string, args: Record<string, unknown>) => {
    const r = await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'import_notion', arguments: args } } })
    const res = r.json.result
    return { error: res?.isError ?? true, data: res ? JSON.parse(res.content[0].text) : r.json.error }
  }
  const unconfirmed = await call(writer, { base64: Buffer.from(EXPORT).toString('base64') })
  assert.equal(unconfirmed.data.error?.code ?? unconfirmed.data.code, 'confirmation_required', JSON.stringify(unconfirmed.data))
  const dry = await call(writer, { base64: Buffer.from(EXPORT).toString('base64'), dryRun: true })
  assert.equal(dry.error, false, JSON.stringify(dry.data).slice(0, 300))
  assert.equal(dry.data.dryRun, true)
  assert.equal(dry.data.documents.unchanged, 6, JSON.stringify(dry.data.documents))
  const reader = await h.token(['content:read'])
  assert.equal((await call(reader, { base64: Buffer.from(EXPORT).toString('base64'), dryRun: true })).error, true)
  assert.equal((await call(writer, { base64: Buffer.from('not a zip').toString('base64'), dryRun: true })).error, true)
})

test('CLI dataset import <export.zip> --url: a Notion export, detected; without --dataset, the project\'s default dataset', async () => {
  const { dataopsCli } = await import('../sdk/cli/dataops.ts')
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const dir = mkdtempSync(join(tmpdir(), 'separe-notion-cli-'))
  const zip = join(dir, 'export.zip')
  writeFileSync(zip, EXPORT)
  h.app.admin.createDataset(h.pid, 'drafting', 'public')
  assert.equal((await h.call('PATCH', `/v1/projects/${h.pid}/datasets/drafting`, { body: { default: true } })).status, 200)
  const token = await h.token(['content:read', 'content:write', 'assets:write'])
  const lines: string[] = []
  const log = console.log, prev = globalThis.fetch
  console.log = (...a: unknown[]) => { lines.push(a.join(' ')) }
  globalThis.fetch = ((u: string, i?: RequestInit) => h.http.request(u, i)) as typeof fetch
  let code: number
  try {
    code = await dataopsCli('dataset', ['import', zip, '--url', 'http://cms.test', '--project', h.pid, '--token', token, '--dry-run', '--json'])
    // --conflict overwrite replaces edits made in Separe: confirmed (no terminal and no --yes: refused).
    assert.equal(await dataopsCli('dataset', ['import', zip, '--url', 'http://cms.test', '--project', h.pid, '--token', token, '--conflict', 'overwrite']), 1)
  } finally { console.log = log; globalThis.fetch = prev; rmSync(dir, { recursive: true, force: true }) }
  assert.equal(code, 0, lines.join('\n'))
  assert.equal(JSON.parse(lines.join('\n')).dataset, 'drafting')
  assert.equal((await h.call('PATCH', `/v1/projects/${h.pid}/datasets/production`, { body: { default: true } })).status, 200)
})
