import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { resolveDocPath, docRedirects, headingsOf, docsIndex, searchDocs, isReleaseNotes, releaseNotesPages, instanceLlmsTxt } from '../src/server/routes/docs.ts'
import { docFrontMatter, withDocUpdated } from '../src/lib/markdown.ts'

test('doc paths stay inside docs/ and the allowed top-level files', () => {
  assert.equal(resolveDocPath('guides/studio.md')?.path, 'guides/studio.md')
  assert.equal(resolveDocPath('guides/../reference/cli.md')?.path, 'reference/cli.md')
  assert.equal(resolveDocPath('../CHANGELOG.md')?.path, '../CHANGELOG.md')
  // TES-470: TODO.md and internal/ are not documentation, whoever asks.
  for (const bad of ['../package.json', '../src/main.ts', '../../etc/passwd.md', '/etc/passwd.md', 'guides/../../secret.md', '../.env.md', 'x.ts', '', '../TODO.md', '../internal/naming.md', 'guides/../../internal/naming.md', '../internal/../TODO.md']) {
    assert.equal(resolveDocPath(bad), null, bad)
  }
})

test('headings get GitHub anchors, duplicates numbered, code fences ignored', () => {
  const h = headingsOf('# Title\n\n## Set up `separe`\n\n```md\n## not a heading\n```\n\n## Set up separe\n')
  assert.deepEqual(h.map((x) => x.anchor), ['title', 'set-up-separe', 'set-up-separe-1'])
  assert.equal(h[1].text, 'Set up separe')
})

test('index comes from docs/README.md and every indexed page exists', () => {
  const sections = docsIndex()
  const titles = sections.map((s) => s.title)
  assert.ok(titles.includes('Getting started') && titles.includes('Content modeling') && titles.includes('Self-hosting and operations') && titles.includes('Reference'), titles.join(', '))
  const pages = sections.flatMap((s) => s.pages)
  assert.ok(pages.length >= 30)
  assert.ok(pages.some((p) => p.path === 'guides/structure.md' && p.summary.length > 10 && !p.group))
  assert.ok(pages.some((p) => p.path === 'guides/automations.md' && p.group === 'Optional modules'))
  assert.equal(sections[0].pages[0].path, 'manual/find-your-way.md') // TES-862: the user manual is first
  assert.equal(sections[1].pages[0].path, 'getting-started/quick-start.md')
  assert.ok(sections.find((s) => s.id === 'getting-started')!.pages.every((p) => !p.group))
  for (const p of pages) assert.ok(resolveDocPath(p.path), p.path)
})

test('release notes: docs/releases/README.md is in the index, the per-version pages are searchable but not under "More"', () => {
  const sections = docsIndex()
  const pages = sections.flatMap((s) => s.pages)
  assert.ok(pages.some((p) => p.path === 'releases/README.md'), 'Releases is listed in docs/README.md')
  assert.ok(!pages.some((p) => isReleaseNotes(p.path)), 'no per-version page in the navigation')
  const notes = releaseNotesPages()
  assert.ok(notes.some((p) => p.path === 'releases/0.54.0.md' && p.title === 'Separe 0.54.0'))
  assert.ok(searchDocs('get_instance_database', 50).some((r) => r.path === 'releases/0.54.0.md'), 'search finds the detailed notes')
  assert.equal(isReleaseNotes('releases/README.md'), false)
  assert.match(instanceLlmsTxt('http://cms.test'), /http:\/\/cms\.test\/llms\/releases\/README\.md/)
})

test('front matter: the updated date is split off the page; withDocUpdated sets or replaces it', () => {
  assert.deepEqual(docFrontMatter('---\nupdated: 2026-11-12\n---\n\n# Title\n'), { updated: '2026-11-12', body: '# Title\n' })
  assert.deepEqual(docFrontMatter("---\r\nupdated: '2026-01-02'\r\n---\r\n# T"), { updated: '2026-01-02', body: '# T' })
  assert.deepEqual(docFrontMatter('# Title\n\n---\nupdated: 2026-11-12\n---\n'), { updated: null, body: '# Title\n\n---\nupdated: 2026-11-12\n---\n' }, 'only at the start')
  assert.deepEqual(docFrontMatter('---\ntitle: x\n---\n# T'), { updated: null, body: '# T' })
  assert.equal(withDocUpdated('# Title\n', '2026-11-12'), '---\nupdated: 2026-11-12\n---\n\n# Title\n')
  assert.equal(withDocUpdated('---\nupdated: 2025-01-01\n---\n\n# Title\n', '2026-11-12'), '---\nupdated: 2026-11-12\n---\n\n# Title\n')
})

test('every docs page has an updated date, and search and headings skip the front matter', () => {
  const pages = docsIndex().flatMap((s) => s.pages).filter((p) => !p.path.startsWith('../'))
  for (const p of pages) assert.match(docFrontMatter(readFileSync(resolveDocPath(p.path)!.file, 'utf8')).updated ?? '', /^\d{4}-\d{2}-\d{2}$/, p.path)
  assert.ok(!searchDocs('updated', 50).some((r) => /updated: \d{4}-/.test(r.snippet)), 'front matter is not searchable text')
})

test('TES-721: docs/redirects.json sends each moved page to its new path; the old file is gone', () => {
  const redirects = docRedirects()
  assert.ok(Object.keys(redirects).length >= 2)
  for (const [from, to] of Object.entries(redirects)) {
    const r = resolveDocPath(from)!
    assert.equal(r.path, to, from)
    assert.equal(r.redirectedFrom, from)
    assert.ok(existsSync(r.file), `${to} exists`)
    assert.ok(!existsSync(resolveDocPath(from, ['.md'], false)!.file), `${from} is gone, so the redirect is used`)
    assert.ok(docsIndex().some((s) => s.pages.some((p) => p.path === to)), `${to} is in the index`)
  }
  assert.equal(resolveDocPath('guides/studio.md')!.redirectedFrom, undefined)
  // Entries for a moved section name a heading that exists, and are not page redirects.
  const raw = JSON.parse(readFileSync(join(import.meta.dirname, '../docs/redirects.json'), 'utf8')) as Record<string, string>
  for (const [from, to] of Object.entries(raw).filter(([k]) => k.includes('#'))) {
    assert.equal(redirects[from], undefined)
    const [page, anchor] = to.split('#')
    const r = resolveDocPath(page)!
    assert.ok(headingsOf(readFileSync(r.file, 'utf8')).some((h) => h.anchor === anchor), `${from} → ${to}`)
    assert.ok(!headingsOf(readFileSync(resolveDocPath(from.split('#')[0])!.file, 'utf8')).some((h) => h.anchor === from.split('#')[1]), `${from} moved`)
  }
})

test('TES-721: the error codes index names every code of its area pages', () => {
  const index = readFileSync(resolveDocPath('reference/http-api/error-codes.md')!.file, 'utf8')
  const areas = [...index.matchAll(/\]\((error-codes\/[a-z-]+\.md)#/g)].map((m) => m[1])
  assert.ok(areas.length >= 8, 'the index links the area pages')
  for (const page of new Set(areas)) {
    const md = readFileSync(resolveDocPath(`reference/http-api/${page}`)!.file, 'utf8')
    const rows = md.split('\n').filter((l) => /^\|/.test(l) && !/^\|\s*(-|Status)/.test(l))
    for (const row of rows) for (const m of (row.split('|')[2] ?? '').matchAll(/`([^`]+)`/g)) assert.ok(index.includes(`\`${m[1]}\``), `${m[1]} (${page}) is on the index`)
  }
})

test('search ranks heading matches and returns anchors', () => {
  const r = searchDocs('write-only token')
  assert.ok(r.length > 0)
  assert.ok(r.slice(0, 5).some((x) => x.path === 'guides/forms.md'), JSON.stringify(r.slice(0, 5).map((x) => x.path)))
  assert.deepEqual(searchDocs(' '), [])
})

test('HTTP: docs need a signed-in user; pages, search and traversal guard', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'separe-docs-'))
  try {
    const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
    app.setupToken = 'setup-1'
    const http = createHttpApp(app)
    const req = (path: string, init: RequestInit = {}) => http.request(`http://cms.test${path}`, init)
    assert.equal((await req('/v1/docs')).status, 401)
    const setup = await req('/v1/auth/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ setupToken: 'setup-1', email: 'o@test.dev', password: 'password1234' }) })
    const cookie = setup.headers.get('set-cookie')!.split(';')[0]
    const get = (path: string) => req(path, { headers: { cookie } })
    const idx = await (await get('/v1/docs')).json()
    assert.ok(idx.version && idx.sections.length >= 3)
    const page = await (await get('/v1/docs/page?path=guides/studio.md')).json()
    assert.equal(page.path, 'guides/studio.md')
    assert.ok(page.markdown.startsWith('#') && page.headings.length > 3)
    assert.match(page.updated, /^\d{4}-\d{2}-\d{2}$/)
    const changelog = await (await get('/v1/docs/page?path=../CHANGELOG.md')).json()
    assert.ok(changelog.markdown.startsWith('#') && changelog.updated === null, 'top-level files have no front matter')
    assert.equal((await get('/v1/docs/page?path=../package.json')).status, 400)
    assert.equal((await get('/v1/docs/page?path=../TODO.md')).status, 400, 'TES-470: the open work list is not a Help page')
    assert.equal((await get('/v1/docs/page?path=../internal/naming.md')).status, 400)
    assert.equal((await get('/v1/docs/page?path=guides/nope.md')).status, 404)
    const moved = await (await get('/v1/docs/page?path=self-hosting/automations.md')).json()
    assert.equal(moved.path, 'guides/automations.md', 'TES-721: a moved page answers from its new path')
    assert.equal(moved.redirectedFrom, 'self-hosting/automations.md')
    assert.equal(page.redirectedFrom, undefined)
    assert.equal((await get('/v1/docs/asset?path=../src/main.ts')).status, 404)
    const s = await (await get('/v1/docs/search?q=singleton')).json()
    assert.ok(s.results.length > 0 && s.results[0].snippet)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
