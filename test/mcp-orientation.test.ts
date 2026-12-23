// TES-344: the orientation tools whoami, search_docs and read_docs: in the core toolset, never held for approval,
// readable by every credential that can read (docs are public text), denied to write-only tokens like every tool, and
// read_docs never leaves docs/ (and the allowed top-level files).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHttpApp } from '../src/server/http.ts'
import { CORE_TOOLS } from '../src/mcp/server.ts'
import { seededDemo } from './demo-seed.ts' // one seed per test run, a copy per file

const dir = mkdtempSync(join(tmpdir(), 'separe-orientation-'))
const { app, seeded } = await seededDemo({ dataDir: dir, secondOrganization: false })
const pid = seeded.project.id
const http = createHttpApp(app)
const admin = app.admin.listUsers().find((u) => u.isInstanceAdmin)!
test.after(() => rmSync(dir, { recursive: true, force: true }))

const rpc = async (token: string, method: string, params?: unknown) => {
  const r = await http.request('http://cms.test/mcp', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })
  return (await r.json()) as any
}
const call = async (token: string, name: string, args: Record<string, unknown> = {}) => {
  const r = await rpc(token, 'tools/call', { name, arguments: args })
  return { r, json: r.result && !r.result.isError ? JSON.parse(r.result.content[0].text) : null, error: r.result?.isError ? JSON.parse(r.result.content[0].text) : r.error }
}

test('orientation: whoami, search_docs and read_docs are core tools with read-only annotations', async () => {
  for (const n of ['whoami', 'search_docs', 'read_docs']) assert.ok(CORE_TOOLS.includes(n), n)
  const tools = (await rpc(seeded.readToken, 'tools/list')).result.tools as { name: string; annotations: { readOnlyHint: boolean; destructiveHint: boolean }; title: string }[]
  for (const n of ['whoami', 'search_docs', 'read_docs']) {
    const t = tools.find((x) => x.name === n)
    assert.ok(t, `${n} is listed for a read token`)
    assert.equal(t!.annotations.readOnlyHint, true)
    assert.equal(t!.annotations.destructiveHint, false)
    assert.ok(t!.title)
  }
})

test('orientation: whoami describes a project token without leaking its secret', async () => {
  const { json, r } = await call(seeded.readToken, 'whoami')
  assert.equal(json.auth.method, 'project_token')
  assert.equal(json.credential.kind, 'token')
  assert.equal(json.user, null)
  assert.deepEqual(json.projects.map((p: { id: string }) => p.id), [pid])
  assert.ok(json.projects[0].permissions.includes('content:read'))
  assert.ok(!json.projects[0].permissions.includes('admin'))
  assert.equal(json.server.version.split('.').length, 3)
  assert.ok(!JSON.stringify(r).includes(seeded.readToken), 'the secret is never echoed')
})

test('orientation: whoami of a personal token names the user and the narrower scopes of the token', async () => {
  const { agents } = await import('../src/agent/index.ts')
  const { secret } = agents(app).credentials.createPersonal({ userId: admin.id, kind: 'pat', label: 'Laptop agent', permissions: ['content:read'], scope: 'organizations', organizations: [{ organizationId: app.project(pid).organizationId, projects: [pid] }] })
  const { json } = await call(secret, 'whoami')
  assert.equal(json.auth.method, 'personal_token')
  assert.equal(json.user.email, admin.email)
  assert.equal(json.projects[0].id, pid)
  assert.deepEqual(json.projects[0].permissions, ['content:read'])
})

test('orientation: search_docs ranks sections and read_docs returns a page or one section', async () => {
  const { json } = await call(seeded.readToken, 'search_docs', { q: 'schema deploy', pageSize: 5 })
  assert.ok(json.results.length > 0 && json.results.length <= 5)
  // TES-715 (CON-3): the paging fields; page 2 continues where page 1 stopped.
  assert.deepEqual([json.page, json.pageSize, json.pages], [1, 5, Math.max(1, Math.ceil(json.total / 5))])
  if (json.total > 5) assert.notDeepEqual((await call(seeded.readToken, 'search_docs', { q: 'schema deploy', pageSize: 5, page: 2 })).json.results[0], json.results[0])
  const first = json.results[0]
  assert.match(first.path, /\.md$/)
  assert.match(first.uri, /^separe:\/\/docs\//)
  const page = await call(seeded.readToken, 'read_docs', { path: 'reference/cli.md' })
  assert.match(page.json.markdown, /^# /, 'the front matter is not part of the Markdown')
  assert.match(page.json.updated, /^\d{4}-\d{2}-\d{2}$/, 'the page date from its front matter')
  assert.ok(page.json.headings.length > 3)
  const anchor = page.json.headings.find((h: { depth: number }) => h.depth === 2).anchor
  const section = await call(seeded.readToken, 'read_docs', { path: 'reference/cli.md', anchor })
  assert.ok(section.json.markdown.length < page.json.markdown.length)
  assert.match(section.json.markdown, /^## /)
  assert.equal(section.json.updated, page.json.updated)
  assert.equal((await call(seeded.readToken, 'read_docs', { path: 'docs/reference/cli.md' })).json.path, 'reference/cli.md', 'a docs/ prefix is accepted')
  const empty = await call(seeded.readToken, 'search_docs', { q: 'zzzqqqxxyy' })
  assert.deepEqual(empty.json.results, [])
  assert.ok(empty.json.hint)
})

test('orientation: read_docs stays inside docs/ (no source, no data, no traversal)', async () => {
  for (const path of ['../package.json', '../src/cli.ts', '../../etc/passwd', '/etc/passwd', 'guides/../../.env', 'missing-page.md', '../data/separe.db']) {
    const { error } = await call(seeded.readToken, 'read_docs', { path })
    assert.ok(error, `${path} must fail`)
    assert.equal(error.code ?? error.error?.code, 'not_found', `${path}: ${JSON.stringify(error)}`)
  }
  const bad = await call(seeded.readToken, 'read_docs', { path: 'reference/cli.md', anchor: 'no-such-heading' })
  assert.ok(bad.error)
})

test('orientation: write-only tokens get none of these tools', async () => {
  const tok = app.admin.createToken({ projectId: pid, label: 'forms only', permissions: ['content:create'], types: { read: ['*'], write: ['lead'] }, createdBy: admin.id })
  const list = await rpc(tok.secret, 'tools/list')
  const names = (list.result?.tools ?? []).map((t: { name: string }) => t.name)
  for (const n of ['whoami', 'search_docs', 'read_docs']) assert.ok(!names.includes(n), n)
  const r = await call(tok.secret, 'search_docs', { q: 'schema' })
  assert.equal(r.json, null)
})

test('agent quickstart (TES-344): /llms.txt points to it first, and it is public with this server filled in', async () => {
  const llms = await (await http.request('http://cms.test/llms.txt')).text()
  const lines = llms.split('\n').filter(Boolean)
  assert.equal(lines[0], '# Separe')
  // TES-875: http links to the public pages (a summary where an agent starts), no separe:// address that works only over MCP.
  assert.match(llms, /\(http:\/\/cms\.test\/llms\/getting-started\/quick-start\.md\): .+\n/)
  assert.ok(!/separe:\/\/docs\//.test(llms), 'no MCP-only docs address')
  assert.ok(llms.length < 40_000, `the index stays slim (${llms.length})`)
  assert.match(lines[1], /^> AI coding agents: .*http:\/\/cms\.test\/llms\/ai-coding-agents\.md/)
  const res = await http.request('http://cms.test/llms/ai-coding-agents.md')
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-type')!, /^text\/markdown/)
  const md = await res.text()
  assert.match(md, /^# Quickstart: AI coding agents/)
  assert.ok(md.includes('npx separe login --url http://cms.test') && !md.includes('<url>'))
  assert.match(md, /\]\(http:\/\/cms\.test\/llms\/getting-started\/connect-an-agent\.md\)/)
  assert.ok(!/\]\((?![a-z]+:|#)/.test(md), 'no relative links left')
})

test('TES-875: the docs are public at /llms/<path>.md (only docs/ files), with /llms-full.txt; anonymous and cacheable', async () => {
  const get = (path: string) => http.request(`http://cms.test${path}`)
  const page = await get('/llms/guides/studio.md')
  assert.equal(page.status, 200)
  assert.match(page.headers.get('content-type')!, /^text\/markdown/)
  assert.match(page.headers.get('cache-control')!, /public/)
  const md = await page.text()
  assert.match(md, /^# /)
  assert.ok(!md.startsWith('---'), 'no front matter')
  assert.ok(!/\]\((?![a-z]+:|#)/.test(md), 'no relative link: docs/ pages are /llms/ addresses, the repository files its source')
  assert.match(md, /\]\(http:\/\/cms\.test\/llms\/[a-z-]+\/[a-z0-9-]+\.md/)
  // Images the pages show are served too.
  const img = /\]\((http:\/\/cms\.test\/llms\/images\/[^)\s]+)\)/.exec((await (await get('/llms/reference/cli/login-and-agents.md')).text()))
  assert.ok(img, 'a page with an image')
  const pic = await http.request(img![1])
  assert.equal(pic.status, 200)
  assert.match(pic.headers.get('content-type')!, /^image\//)
  // Only files inside docs/: no top-level files, no traversal (plain or encoded), no folders, no other file types.
  for (const bad of ['/llms/../package.json', '/llms/%2e%2e/package.json', '/llms/..%2fpackage.json', '/llms/guides/..%2f..%2fpackage.json', '/llms/%2e%2e%2f%2e%2e%2fsrc%2fconfig.ts',
    '/llms/../CHANGELOG.md', '/llms/..%2fCHANGELOG.md', '/llms/..%2finternal%2FTODO.md', '/llms/guides', '/llms/redirects.json', '/llms/guides/nope.md', '/llms/%00.md', '/llms/']) {
    const r = await get(bad)
    assert.notEqual(r.status, 200, bad)
    const text = await r.text()
    assert.ok(!/"version":|SEPARE_|TES-\d/.test(text), `${bad}: nothing outside docs/`)
  }
  // The full file: the pages of the index, with the orientation first.
  const full = await get('/llms-full.txt')
  assert.equal(full.status, 200)
  const all = await full.text()
  assert.ok(all.startsWith('# Separe\n'))
  assert.ok(all.includes('<!-- http://cms.test/llms/guides/studio.md -->'))
  assert.ok(all.length > 500_000, 'the whole documentation')
  assert.ok(!/separe:\/\/docs\//.test(all.slice(0, 5000)))
  // TES-904: the lists of error codes are links to pages that answer; the overview, which says where a code is, stays.
  assert.ok(all.includes('<!-- http://cms.test/llms/reference/http-api/error-codes.md -->'))
  assert.ok(!all.includes('<!-- http://cms.test/llms/reference/http-api/error-codes/'), 'no list of error codes in full')
  const index = await (await get('/llms.txt')).text()
  const lists = [...new Set(index.match(/http:\/\/cms\.test\/llms\/reference\/http-api\/error-codes\/[\w-]+\.md/g))]
  assert.ok(lists.length >= 8)
  const left = all.slice(all.indexOf('## Not in this file'), all.indexOf('\n---\n'))
  for (const url of lists) {
    assert.ok(left.includes(`](${url})`), url)
    assert.equal((await get(url.replace('http://cms.test', ''))).status, 200, url)
  }
})

