// scripts/check-migrations.mjs (0.84, W-H): released migration files are append-only, both engines have the same files,
// and a squash may move released files into its record only. On a throwaway git repository with release tags.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { checkMigrations, missingReleaseTags } from '../scripts/check-migrations.mjs'

const root = mkdtempSync(join(tmpdir(), 'separe-check-migrations-'))
const git = (...args: string[]) => { const r = spawnSync('git', ['-c', 'user.email=test@example.com', '-c', 'user.name=Test', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout }
const write = (path: string, text: string) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text) }
const both = (name: string, text: string) => { for (const e of ['sqlite', 'postgres']) write(`src/store/${e}/migrations/${name}`, text) }
const release = (tag: string) => { git('add', '-A'); git('commit', '-q', '-m', tag, '--allow-empty'); git('tag', tag) }
const check = (opts: { squashesAllowed?: boolean; lastSquash?: string; frozenSince?: string } = {}) => checkMigrations({ root, frozenSince: '0.84.0', env: {}, squashesAllowed: true, ...opts })

test('released migration files are append-only, the engines match, and a squash moves files into its record only', () => {
  git('init', '-q')
  both('000_baseline.sql', 'CREATE TABLE a (id TEXT);\n')
  release('v0.83.0') // before the freeze: its files are not checked
  both('000_baseline.sql', 'CREATE TABLE a (id TEXT);\nCREATE TABLE b (id TEXT);\n')
  release('v0.84.0')
  let r = check()
  assert.deepEqual(r.problems, [])
  assert.deepEqual(r.tags, ['v0.84.0'])
  assert.equal(r.files, 2)

  // An edit of the released baseline.
  write('src/store/sqlite/migrations/000_baseline.sql', 'CREATE TABLE a (id TEXT, x TEXT);\nCREATE TABLE b (id TEXT);\n')
  r = check()
  assert.equal(r.problems.length, 1)
  assert.match(r.problems[0], /src\/store\/sqlite\/migrations\/000_baseline\.sql is released in v0\.84\.0 and has changed/)
  git('checkout', '--', '.')

  // A migration for one engine only.
  write('src/store/sqlite/migrations/001_x.sql', 'ALTER TABLE a ADD COLUMN x TEXT;\n')
  assert.match(check().problems.join('\n'), /The engines have different migration files: only sqlite \["001_x\.sql"\]/)
  both('001_x.sql', 'ALTER TABLE a ADD COLUMN x TEXT;\n')
  assert.deepEqual(check().problems, [])
  release('v0.85.0')

  // A released migration removed.
  rmSync(join(root, 'src/store/postgres/migrations/001_x.sql'))
  assert.match(check().problems.join('\n'), /postgres\/migrations\/001_x\.sql is released in v0\.85\.0 and has been removed/)
  git('checkout', '--', '.')

  // A squash: the released files move, unchanged, into the record of a later version, and a new baseline replaces them.
  const squash = (version: string) => {
    for (const e of ['sqlite', 'postgres']) {
      const dir = `src/store/${e}/migrations`
      mkdirSync(join(root, dir, 'squashed', version), { recursive: true })
      for (const f of ['000_baseline.sql', '001_x.sql']) renameSync(join(root, dir, f), join(root, dir, 'squashed', version, f))
      write(`${dir}/squashed/${version}/record.json`, JSON.stringify({ version, squashedAt: '2026-11-22', squashed: ['000_baseline.sql', '001_x.sql'], steps: [{ name: '000_baseline.sql', schema: 'sha256:1' }, { name: '001_x.sql', schema: 'sha256:2' }], schema: 'sha256:2' }))
      write(`${dir}/000_baseline.sql`, 'CREATE TABLE a (id TEXT, x TEXT);\nCREATE TABLE b (id TEXT);\n')
    }
  }
  squash('0.86.0')
  assert.deepEqual(check().problems, [])
  assert.match(check({ squashesAllowed: false }).problems.join('\n'), /squashed\/0\.86\.0 is a new squash, but squashing is closed/)
  assert.deepEqual(check({ squashesAllowed: false, lastSquash: '0.86.0' }).problems, [], 'the last squash is allowed before its release')

  // A squashed file changed on the way, and a name of a squashed migration used again.
  write('src/store/postgres/migrations/squashed/0.86.0/001_x.sql', 'ALTER TABLE a ADD COLUMN y TEXT;\n')
  write('src/store/sqlite/migrations/001_x.sql', 'SELECT 1;\n')
  write('src/store/postgres/migrations/001_x.sql', 'SELECT 1;\n')
  const p = check().problems.join('\n')
  assert.match(p, /postgres\/migrations\/001_x\.sql is released in v0\.85\.0 and has changed/)
  assert.match(p, /sqlite\/migrations\/001_x\.sql reuses the name of a squashed migration/)
  git('checkout', '--', '.')
  git('clean', '-fdq')

  // A squash record whose version is not later than the release that shipped the files does not cover them.
  squash('0.85.0')
  assert.match(check().problems.join('\n'), /000_baseline\.sql is released in v0\.85\.0 and has changed/)
  git('checkout', '--', '.')
  git('clean', '-fdq')

  // A broken record.
  squash('0.86.0')
  write('src/store/sqlite/migrations/squashed/0.86.0/record.json', JSON.stringify({ version: '0.86.0', squashed: ['000_baseline.sql'], steps: [], schema: 'x' }))
  const q = check().problems.join('\n')
  assert.match(q, /record\.json lists 000_baseline\.sql, the folder has 000_baseline\.sql, 001_x\.sql/)
  assert.match(q, /a step per squashed file/)
  assert.match(q, /the engines' records list different files/)

  // A released record may go only when no release since `frozenSince` needs it: a later squash starts from its baseline.
  git('checkout', '--', '.')
  git('clean', '-fdq')
  squash('0.86.0')
  release('v0.86.0')
  for (const e of ['sqlite', 'postgres']) rmSync(join(root, `src/store/${e}/migrations/squashed`), { recursive: true })
  assert.match(check().problems.join('\n'), /squashed\/0\.86\.0\/001_x\.sql is released in v0\.86\.0 and has been removed/)
  assert.deepEqual(check({ frozenSince: '0.86.0' }).problems, [])
})

/** A new throwaway repository: `run` runs git in it, `put` writes a file of both engines, `rel` commits and tags. */
function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'separe-check-migrations-'))
  const run = (...args: string[]) => { const r = spawnSync('git', ['-c', 'user.email=test@example.com', '-c', 'user.name=Test', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout }
  const file = (path: string, text: string) => { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), text) }
  const put = (name: string, text = 'SELECT 1;\n') => { for (const e of ['sqlite', 'postgres']) file(`src/store/${e}/migrations/${name}`, text) }
  const rel = (version: string, tag = true) => { file('package.json', JSON.stringify({ version })); run('add', '-A'); run('commit', '-q', '-m', `chore(release): ${version}`); if (tag) run('tag', `v${version}`) }
  run('init', '-q')
  return { dir, run, file, put, rel, check: (env: Record<string, string> = {}) => checkMigrations({ root: dir, frozenSince: '0.84.0', env, squashesAllowed: true }).problems.join('\n') }
}

test('migration numbers: unique, one width, and a new file above every released one', () => {
  const r = repo()
  r.put('000_baseline.sql')
  r.put('001_a.sql')
  r.put('003_c.sql')
  r.rel('0.84.0')
  assert.equal(r.check(), '')
  r.put('002_b.sql') // below the released 003
  assert.match(r.check(), /002_b\.sql is new, but its number is not above the highest released one \(003\)/)
  rmSync(join(r.dir, 'src/store/sqlite/migrations/002_b.sql')); rmSync(join(r.dir, 'src/store/postgres/migrations/002_b.sql'))
  r.put('004_d.sql')
  r.put('004_e.sql')
  assert.match(r.check(), /004_e\.sql has the number of 004_d\.sql: numbers are unique/)
  rmSync(join(r.dir, 'src/store/sqlite/migrations/004_e.sql')); rmSync(join(r.dir, 'src/store/postgres/migrations/004_e.sql'))
  r.put('0005_f.sql')
  assert.match(r.check(), /0005_f\.sql: the number has 4 digits; every migration uses 3/)
  rmSync(join(r.dir, 'src/store/sqlite/migrations/0005_f.sql')); rmSync(join(r.dir, 'src/store/postgres/migrations/0005_f.sql'))
  assert.equal(r.check(), '')
})

test('without the release tags both checks fail with the fix, except on the release commit and with the escape hatch', () => {
  const r = repo()
  r.put('000_baseline.sql')
  r.rel('0.83.0', false) // before the freeze: no tag needed
  assert.equal(missingReleaseTags({ root: r.dir, frozenSince: '0.84.0', env: {} }), null)
  r.rel('0.84.0', false) // the release commit, waiting for its tag
  assert.equal(missingReleaseTags({ root: r.dir, frozenSince: '0.84.0', env: {} }), null)
  r.file('README.md', 'after the release\n')
  r.run('add', '-A'); r.run('commit', '-q', '-m', 'docs: after')
  assert.match(r.check(), /no tag for release v0\.84\.0.*fetch tags: git fetch --tags/)
  assert.equal(r.check({ SEPARE_MIGRATIONS_WITHOUT_TAGS: '1' }), '')
  r.run('tag', 'v0.84.0', 'HEAD~1')
  assert.equal(r.check(), '')
  r.file('package.json', JSON.stringify({ version: '0.85.0' })) // release.mjs bumped, not committed yet
  assert.equal(missingReleaseTags({ root: r.dir, frozenSince: '0.84.0', env: {} }), null)
})

test('the repository follows the rule', () => {
  assert.deepEqual(checkMigrations().problems, [])
})

test('TES-555: released steps of the side databases are append-only and numbered without gaps', () => {
  const dir = mkdtempSync(join(tmpdir(), 'separe-check-side-'))
  const g = (...args: string[]) => { const r = spawnSync('git', ['-c', 'user.email=test@example.com', '-c', 'user.name=Test', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout }
  const put = (path: string, text: string) => { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), text) }
  const run = () => checkMigrations({ root: dir, frozenSince: '0.84.0', env: {}, squashesAllowed: true }).problems
  try {
    g('init', '-q')
    for (const e of ['sqlite', 'postgres']) put(`src/store/${e}/migrations/000_baseline.sql`, 'CREATE TABLE a (id TEXT);\n')
    const side = 'src/analytics/migrations', other = 'src/analytics/postgres/migrations'
    for (const d of [side, other]) put(`${d}/001_baseline.sql`, 'CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);\n')
    g('add', '-A'); g('commit', '-q', '-m', 'v0.90.0'); g('tag', 'v0.90.0')
    assert.deepEqual(run(), [])
    put(`${side}/001_baseline.sql`, 'CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);\n')
    assert.match(run().join('\n'), /src\/analytics\/migrations\/001_baseline\.sql is released in v0\.90\.0 and has changed.*next NNN_<topic>\.sql of src\/analytics\/migrations/)
    g('checkout', '--', '.')
    put(`${side}/003_gap.sql`, 'SELECT 1;\n')
    assert.match(run().join('\n'), /003_gap\.sql: the steps are numbered 001, 002, … without gaps/)
    rmSync(join(dir, side, '003_gap.sql'))
    put(`${side}/002_next.sql`, 'ALTER TABLE meta ADD COLUMN x TEXT;\n')
    assert.match(run().join('\n'), /different steps: only the first \["002_next\.sql"\]/)
    put(`${other}/002_next.sql`, 'ALTER TABLE meta ADD COLUMN x TEXT;\n')
    assert.deepEqual(run(), [])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
