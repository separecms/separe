// scripts/docs-updated.mjs: every docs page carries the UTC date of its last content change in git, front matter
// edits and moves do not count, uncommitted changes mean today, and a checkout without history is skipped.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync, cpSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { docFrontMatter } from '../src/lib/markdown.ts'

const SCRIPT = resolve(import.meta.dirname, '../scripts/docs-updated.mjs')
const today = () => new Date().toISOString().slice(0, 10)

function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'separe-docs-updated-'))
  const git = (args: string[], date?: string) => execFileSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}) },
  })
  git(['init', '-q'])
  const write = (path: string, text: string) => { mkdirSync(join(dir, path, '..'), { recursive: true }); writeFileSync(join(dir, path), text) }
  const read = (path: string) => readFileSync(join(dir, path), 'utf8')
  const commit = (date: string) => { git(['add', '-A']); git(['commit', '-q', '-m', 'change'], date) }
  const run = (...args: string[]) => spawnSync(process.execPath, [SCRIPT, '--root', dir, ...args], { encoding: 'utf8' })
  const date = (path: string) => docFrontMatter(read(path)).updated
  return { dir, git, write, read, commit, run, date }
}

test('docs-updated: dates come from the last content commit (UTC), front matter commits and moves do not count', () => {
  const r = repo()
  try {
    r.write('docs/a.md', '# A\n\nFirst.\n')
    r.write('docs/sub/b.md', '# B\n\nFirst.\n')
    r.write('notes.md', '# Not a docs page\n')
    r.commit('2026-01-05T23:30:00-02:00') // 2026-01-06 01:30 UTC

    let c = r.run('--check')
    assert.equal(c.status, 1)
    assert.match(c.stderr, /docs\/a\.md: no date, should be 2026-01-06/)
    assert.match(c.stderr, /docs\/sub\/b\.md: no date, should be 2026-01-06/)
    assert.match(c.stderr, /Run node scripts\/docs-updated\.mjs/)

    assert.equal(r.run().status, 0)
    assert.equal(r.read('docs/a.md'), '---\nupdated: 2026-01-06\n---\n\n# A\n\nFirst.\n')
    assert.equal(r.read('notes.md'), '# Not a docs page\n', 'only pages under docs/')
    assert.equal(r.run('--check').status, 0, 'uncommitted front matter alone is not a change')
    r.commit('2026-02-01T12:00:00Z')
    assert.equal(r.run('--check').status, 0, 'a commit that only sets dates does not move them')

    r.write('docs/sub/b.md', r.read('docs/sub/b.md').replace('First.', 'Second.'))
    r.commit('2026-03-03T08:00:00Z')
    c = r.run('--check')
    assert.equal(c.status, 1)
    assert.match(c.stderr, /docs\/sub\/b\.md: 2026-01-06, should be 2026-03-03/)
    assert.doesNotMatch(c.stderr, /docs\/a\.md/)
    assert.equal(r.run().status, 0)
    assert.equal(r.date('docs/sub/b.md'), '2026-03-03')
    assert.equal(r.date('docs/a.md'), '2026-01-06')
    r.commit('2026-03-04T08:00:00Z')

    mkdirSync(join(r.dir, 'docs/guides'))
    r.git(['mv', 'docs/a.md', 'docs/guides/a.md'])
    r.commit('2026-04-04T08:00:00Z')
    assert.equal(r.run('--check').status, 0, 'a moved page keeps the date of its last edit')

    r.write('docs/guides/a.md', r.read('docs/guides/a.md') + '\nMore.\n')
    r.write('docs/c.md', '# C\n')
    c = r.run('--check')
    assert.equal(c.status, 1)
    assert.match(c.stderr, new RegExp(`docs/guides/a\\.md: 2026-01-06, should be ${today()}`), 'uncommitted content changes mean today')
    assert.match(c.stderr, new RegExp(`docs/c\\.md: no date, should be ${today()}`), 'an untracked page is new today')
    assert.equal(r.run().status, 0)
    assert.equal(r.date('docs/guides/a.md'), today())
    assert.equal(r.run('--check').status, 0)
  } finally {
    rmSync(r.dir, { recursive: true, force: true })
  }
})

test('docs-updated: a shallow clone or a directory without git is skipped with a warning, not a failure', () => {
  const r = repo()
  const plain = mkdtempSync(join(tmpdir(), 'separe-docs-plain-'))
  const shallow = join(plain, 'shallow')
  try {
    r.write('docs/a.md', '# A\n')
    r.commit('2026-01-01T00:00:00Z')
    r.write('docs/a.md', '# A\n\nMore.\n')
    r.commit('2026-01-02T00:00:00Z')
    execFileSync('git', ['clone', '-q', '--depth', '1', `file://${r.dir}`, shallow], { stdio: 'ignore' })
    let c = spawnSync(process.execPath, [SCRIPT, '--root', shallow, '--check'], { encoding: 'utf8' })
    assert.equal(c.status, 0)
    assert.match(c.stderr, /skipped, shallow clone/)
    assert.equal(readFileSync(join(shallow, 'docs/a.md'), 'utf8'), '# A\n\nMore.\n', 'nothing is written')

    const copy = join(plain, 'copy')
    cpSync(join(r.dir, 'docs'), join(copy, 'docs'), { recursive: true })
    c = spawnSync(process.execPath, [SCRIPT, '--root', copy], { encoding: 'utf8', env: { ...process.env, GIT_CEILING_DIRECTORIES: plain } })
    assert.equal(c.status, 0)
    assert.match(c.stderr, /skipped/)
  } finally {
    rmSync(r.dir, { recursive: true, force: true })
    rmSync(plain, { recursive: true, force: true })
  }
})
