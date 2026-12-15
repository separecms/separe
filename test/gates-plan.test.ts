// The gates plan (scripts/gates-plan.mjs) and the e2e usage map it reads (scripts/e2e-map.mjs): which e2e specs, whether
// Postgres and whether a Docker build a change needs. A wrong plan skips a check, so each rule is pinned here on this
// checkout's real sources with a made-up usage map.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Repo } from '../scripts/gates-deps.mjs'
import { CORE_SPECS, areaTokens, planFor, allSpecs } from '../scripts/gates-plan.mjs'
import { Recorder, mergeRun, normalizePath, readMap, specName } from '../scripts/e2e-map.mjs'

const repo = new Repo()
const specs = allSpecs()
const usage = (files: string[] = [], api: string[] = []) => ({ files, api, at: '2026-12-15T00:00:00.000Z', commit: null })
const plan = (changed: string[], specsMap: Record<string, ReturnType<typeof usage>> = {}, sqlOf = () => true) =>
  planFor({ changed, repo, map: { version: 1, updated: null, specs: specsMap }, specs, sqlOf })

test('a changed spec runs; the e2e harness and the seed are broad and run the core specs', () => {
  assert.deepEqual([...plan(['e2e/tests/review-inbox.spec.ts']).e2e.keys()], ['review-inbox'])
  for (const f of ['e2e/support/fixtures.ts', 'src/cli/seed.ts']) {
    const p = plan([f])
    assert.ok(p.broad.some((b) => b.file === f), f)
    for (const s of CORE_SPECS) assert.ok(p.e2e.has(s), `${f}: ${s}`)
  }
  assert.equal(plan(['docs/guides/inbox.md', 'internal/TODO.md']).e2e.size, 0, 'docs alone run no spec')
})

test('a Studio file runs the specs that recorded it; one nearly every spec runs is broad', () => {
  const f = 'admin/src/components/tasks/ReviewInbox.tsx'
  const map = { 'review-inbox': usage([f]), 'automation-tasks': usage([f]), 'modules-tasks': usage(['admin/src/App.tsx']), smoke: usage(['admin/src/App.tsx']) }
  assert.deepEqual([...plan([f], map).e2e.keys()].sort(), ['automation-tasks', 'review-inbox'])
  const shell = Object.fromEntries(specs.slice(0, 60).map((s) => [s, usage(['admin/src/App.tsx'])]))
  const p = plan(['admin/src/App.tsx'], shell)
  assert.ok(p.broad.some((b) => b.file === 'admin/src/App.tsx'))
  assert.deepEqual([...p.e2e.keys()].sort(), [...CORE_SPECS].sort())
})

test('a server module runs the specs that call its nearest route file', () => {
  const map = { 'review-inbox': usage([], ['/v1/projects/:pid/inbox/counts']), comments: usage([], ['/v1/projects/:pid/comments']) }
  const p = plan(['src/inbox/jobs.ts'], map)
  assert.ok(p.e2e.has('review-inbox'), [...p.e2e.keys()].join(' '))
  assert.ok(!p.e2e.has('comments'))
  assert.ok(plan(['src/auth/permissions.ts'], map).broad.some((b) => b.file === 'src/auth/permissions.ts'), 'used by most route files: broad')
})

test('area names pick specs only where the map knows nothing', () => {
  const f = 'admin/src/components/sharing/NewThing.tsx'
  assert.ok(plan([f]).e2e.has('document-sharing'), 'no record: by name')
  assert.ok(!plan([f], { 'document-sharing': usage(['admin/src/App.tsx']), smoke: usage([f]) }).e2e.has('document-sharing'), 'recorded elsewhere: not by name')
  assert.deepEqual(areaTokens('admin/src/components/sharing/Share.tsx'), ['sharing'])
  assert.deepEqual(areaTokens('admin/src/lib/inbox.ts'), ['inbox'])
  assert.deepEqual(areaTokens('src/server/routes/inbox.ts'), ['server', 'inbox'].filter((t) => t !== 'server'))
  assert.deepEqual(areaTokens('admin/src/lib/utils.ts'), [])
})

test('Postgres runs for stores, migrations and changed SQL, not for other server code', () => {
  assert.ok(plan(['src/store/postgres/migrations/090_x.sql']).pg.length)
  assert.ok(plan(['src/store/sqlite/store.ts']).pg.length)
  assert.equal(plan(['admin/src/App.tsx', 'docs/guides/inbox.md']).pg.length, 0)
  const map = { 'review-inbox': usage([], ['/v1/projects/:pid/inbox/counts']) }
  const sql = plan(['src/inbox/service.ts'], map, () => true)
  assert.ok(sql.pg.length && sql.pgE2e.has('review-inbox'), 'SQL changed: Postgres with the specs of that code')
  assert.equal(plan(['src/inbox/service.ts'], map, () => false).pg.length, 0, 'logic next to unchanged SQL: SQLite covers it')
})

test('Docker builds for the Dockerfile, the build context, dependencies and the Studio config', () => {
  for (const f of ['Dockerfile', '.dockerignore', 'package-lock.json', 'admin/vite.config.ts']) assert.deepEqual(plan([f]).docker, [f], f)
  assert.deepEqual(plan(['src/inbox/jobs.ts', 'admin/src/App.tsx']).docker, [])
})

test('the usage map: request paths without ids, and function coverage mapped to source files through the source map', () => {
  assert.equal(normalizePath('/v1/projects/abc12345/inbox/counts?tab=x', 'abc12345'), '/v1/projects/:pid/inbox/counts')
  assert.equal(normalizePath('/v1/projects/p1/documents/0f8fad5b-d9cb-469f-a165-70867728950e', 'p1'), '/v1/projects/:pid/documents/:id')
  assert.equal(normalizePath('/v1/projects/p1/saved-views', 'p1'), '/v1/projects/:pid/saved-views')
  assert.equal(specName('/x/e2e/tests/review-inbox.spec.ts'), 'review-inbox')

  const root = mkdtempSync(join(tmpdir(), 'separe-e2e-map-'))
  mkdirSync(join(root, 'admin', 'dist', 'assets'), { recursive: true }); mkdirSync(join(root, '.tmp', 'studio-maps'), { recursive: true })
  const chunk = 'function a(){return 1}\nfunction b(){return 2}\n'
  writeFileSync(join(root, 'admin', 'dist', 'assets', 'x.js'), chunk)
  // Line 1 comes from admin/src/a.tsx, line 2 from admin/src/b.tsx.
  writeFileSync(join(root, '.tmp', 'studio-maps', 'x.js.map'), JSON.stringify({ version: 3, sources: ['../../src/a.tsx', '../../src/b.tsx'], names: [], mappings: 'AAAA;ACAA' }))
  const rec = new Recorder()
  const b = chunk.indexOf('function b')
  rec.coverage('review-inbox', [{ url: 'http://127.0.0.1:5/admin/assets/x.js', source: chunk, functions: [
    { functionName: '', ranges: [{ startOffset: 0, endOffset: chunk.length, count: 1 }] }, // the top level: loaded, not used
    { functionName: 'a', ranges: [{ startOffset: 0, endOffset: 22, count: 0 }] },
    { functionName: 'b', ranges: [{ startOffset: b, endOffset: b + 22, count: 3 }] },
  ] }])
  rec.request('review-inbox', 'http://127.0.0.1:5/v1/projects/p1/inbox/counts', 'http://127.0.0.1:5', 'p1')
  rec.request('review-inbox', 'http://127.0.0.1:5/admin/assets/x.js', 'http://127.0.0.1:5', 'p1')
  rec.flush(join(root, 'usage'))
  const file = join(root, 'map.json')
  assert.equal(mergeRun({ usageDir: join(root, 'usage'), root, file, commit: 'abc' }), 1)
  const m = readMap(file)
  assert.deepEqual(m.specs['review-inbox'].files, ['admin/src/b.tsx'])
  assert.deepEqual(m.specs['review-inbox'].api, ['/v1/projects/:pid/inbox/counts'])
  // A later run of another spec keeps this entry.
  const rec2 = new Recorder()
  rec2.request('smoke', 'http://127.0.0.1:5/v1/auth/me', 'http://127.0.0.1:5', 'p1')
  rec2.flush(join(root, 'usage2'))
  mergeRun({ usageDir: join(root, 'usage2'), root, file })
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(file, 'utf8')).specs).sort(), ['review-inbox', 'smoke'])
  assert.deepEqual(readMap(join(root, 'none.json')).specs, {}, 'no map: empty')
})
