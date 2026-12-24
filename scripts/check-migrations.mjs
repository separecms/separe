#!/usr/bin/env node
// The append-only rule of the schema migrations (0.84, W-H; AGENTS.md hard rule 6). A gate (scripts/gates.sh); it reads
// the release tags, so it is never cached. No network: `git ls-tree` and `git hash-object` on the local repository.
//
// It fails when:
//  - a migration file that a release tag (FROZEN_SINCE or later, src/store/migrations.ts) has is changed or removed,
//    the baseline included. The one exception is a squash (scripts/squash-migrations.mjs): a released file may move,
//    byte for byte, into the squash record of a later version (src/store/<engine>/migrations/squashed/<version>/);
//  - the two engines' migration files differ (names, squash records, the files each record lists);
//  - a squash record does not match its files (record.json lists other names, steps, or a schema that is not the last
//    step's), or a migration reuses the name of a squashed one;
//  - a squash record is newer than the last one (LAST_SQUASH) while squashes are closed (SQUASHES_ALLOWED is false);
//  - TES-555: a released step of a side database (analytics.db, the firewall's shared state; SIDE_MIGRATION_DIRS) is
//    changed or removed, or its folder does not start at 001_baseline.sql, numbered without gaps;
//  - a side database with two engines (the analytics; SIDE_ENGINE_DIRS) has steps of different names.
//
//   node scripts/check-migrations.mjs [--json]
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { BASELINE, FROZEN_SINCE, LAST_SQUASH, SQUASHES_ALLOWED, migrationNames } from '../src/store/migrations.ts'
import { SIDE_ENGINE_DIRS, SIDE_MIGRATION_DIRS } from '../src/store/side-migrations.ts'
import { compareVersions, parseVersion } from '../src/lib/semver.ts'

const ROOT = join(import.meta.dirname, '..')
const ENGINES = ['sqlite', 'postgres']
const dirOf = (engine) => `src/store/${engine}/migrations`

/** Every file under a directory, relative to it. */
function walk(dir, base = dir) {
  if (!existsSync(dir)) return []
  return readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? walk(p, base) : [relative(base, p)] })
}

/** The squash records of an engine directory: version → { record, files } (record null when record.json is missing or broken). */
function records(dir) {
  const root = join(dir, 'squashed')
  const out = new Map()
  if (!existsSync(root)) return out
  for (const v of readdirSync(root).sort(compareVersions)) {
    const files = walk(join(root, v)).filter((f) => f !== 'record.json').sort()
    let record = null
    try { record = JSON.parse(readFileSync(join(root, v, 'record.json'), 'utf8')) } catch { /* reported below */ }
    out.set(v, { record, files })
  }
  return out
}

/** The one escape hatch from the tag requirement below, for a local checkout without tags (CONTRIBUTING § Database migrations). */
export const WITHOUT_TAGS = 'SEPARE_MIGRATIONS_WITHOUT_TAGS'

/**
 * Null when this checkout has the release tags the checks need, else the problem. A checkout without tags (a shallow
 * clone, a fetch without --tags) would otherwise pass the append-only check and the upgrade test with nothing to
 * compare. Required: the tag of every release since `frozenSince` that the checkout knows of, from the package.json
 * version and the `chore(release): <version>` commits. The release commit itself is exempt while it waits for its
 * tag (its version bump is in HEAD, or not committed yet). SEPARE_MIGRATIONS_WITHOUT_TAGS=1 skips the requirement.
 */
export function missingReleaseTags({ root = ROOT, frozenSince = FROZEN_SINCE, env = process.env } = {}) {
  if (env[WITHOUT_TAGS] === '1') return null
  const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' })
  if (git('rev-parse', '--git-dir').status !== 0) return null // not a checkout: reported by the caller
  const versionAt = (rev) => { const r = git('show', `${rev}:package.json`); try { return r.status === 0 ? JSON.parse(r.stdout).version : null } catch { return null } }
  let current = null
  try { current = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version } catch { /* none */ }
  const head = versionAt('HEAD')
  const releasing = current !== head || git('log', '-1', '--format=%s').stdout.trim() === `chore(release): ${current}`
  const known = new Set()
  if (current && parseVersion(current) && compareVersions(current, frozenSince) >= 0 && !releasing) known.add(current)
  const headSha = git('rev-parse', 'HEAD').stdout.trim()
  for (const line of git('log', '--format=%H %s', '--grep', '^chore(release): ').stdout.split('\n')) {
    const m = /^(\S+) chore\(release\): (\S+)$/.exec(line)
    if (m && m[1] !== headSha && parseVersion(m[2]) && compareVersions(m[2], frozenSince) >= 0) known.add(m[2])
  }
  const tags = new Set(git('tag', '--list', 'v*').stdout.split('\n').filter(Boolean))
  const missing = [...known].filter((v) => !tags.has(`v${v}`)).sort(compareVersions)
  if (!missing.length) return null
  return `This checkout has no tag for release ${missing.map((v) => `v${v}`).join(', ')}, so the released migration files cannot be compared: fetch tags: git fetch --tags. Without tags on purpose (a local copy without the history), set ${WITHOUT_TAGS}=1`
}

/**
 * The problems of the migration files of the checkout at `root` (empty when it follows the rule). `frozenSince` and
 * `squashesAllowed` and `lastSquash` default to the constants of src/store/migrations.ts (tests pass their own).
 */
export function checkMigrations({ root = ROOT, frozenSince = FROZEN_SINCE, squashesAllowed = SQUASHES_ALLOWED, lastSquash = LAST_SQUASH, env = process.env } = {}) {
  const problems = []
  const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })

  // The engines against each other, and each record against its files.
  const state = Object.fromEntries(ENGINES.map((e) => {
    const dir = join(root, dirOf(e))
    return [e, { dir, names: existsSync(dir) ? migrationNames(dir) : [], records: records(dir) }]
  }))
  const [a, b] = ENGINES.map((e) => state[e])
  if (a.names.join() !== b.names.join()) {
    const only = (x, y) => x.names.filter((n) => !y.names.includes(n))
    problems.push(`The engines have different migration files: only sqlite ${JSON.stringify(only(a, b))}, only postgres ${JSON.stringify(only(b, a))}. Every migration needs a file of the same name in ${dirOf('sqlite')} and ${dirOf('postgres')}`)
  }
  if (!a.names.includes(BASELINE)) problems.push(`${dirOf('sqlite')} has no ${BASELINE}`)
  if ([...a.records.keys()].join() !== [...b.records.keys()].join()) problems.push(`The engines have different squash records: sqlite ${[...a.records.keys()].join(', ') || 'none'}, postgres ${[...b.records.keys()].join(', ') || 'none'}`)
  for (const e of ENGINES) {
    const { names, records: recs } = state[e]
    const squashedNames = new Set()
    for (const [v, { record, files }] of recs) {
      const where = `${dirOf(e)}/squashed/${v}`
      if (!parseVersion(v)) { problems.push(`${where}: the folder of a squash record is named after a version (0.90.0)`); continue }
      if (!record) { problems.push(`${where}/record.json is missing or not JSON`); continue }
      const listed = [...(record.squashed ?? [])]
      if ([...listed].sort().join() !== files.join()) problems.push(`${where}: record.json lists ${listed.join(', ')}, the folder has ${files.join(', ')}`)
      if ((record.steps ?? []).map((s) => s.name).join() !== listed.join()) problems.push(`${where}: record.json has a step per squashed file, in order`)
      if (record.schema !== record.steps?.at(-1)?.schema) problems.push(`${where}: record.json's schema is the checksum of its last step`)
      if (record.version !== v) problems.push(`${where}: record.json says version ${record.version}`)
      const other = state[e === 'sqlite' ? 'postgres' : 'sqlite'].records.get(v)?.record
      if (other && e === 'sqlite' && (other.squashed ?? []).join() !== listed.join()) problems.push(`squash ${v}: the engines' records list different files`)
      for (const n of listed) if (n !== BASELINE) squashedNames.add(n)
    }
    for (const n of names) if (squashedNames.has(n)) problems.push(`${dirOf(e)}/${n} reuses the name of a squashed migration: take the next free number`)
  }

  // The release tags.
  if (git('rev-parse', '--git-dir').status !== 0) return { problems: [...problems, `${root} is not a git checkout: the check compares the migration files with the release tags`], tags: [], files: 0 }
  const tags = git('tag', '--list', 'v*').stdout.split('\n').filter((t) => parseVersion(t) && compareVersions(t, `v${frozenSince}`) >= 0).sort(compareVersions)
  const missing = missingReleaseTags({ root, frozenSince, env })
  if (missing) problems.push(missing)
  let files = 0
  const released = new Set() // squash record folders some release has
  const releasedNames = new Set() // the file names some release has, top level or squashed
  for (const tag of tags) {
    const version = tag.slice(1)
    const ls = git('ls-tree', '-r', tag, '--', ...ENGINES.map(dirOf), ...SIDE_MIGRATION_DIRS)
    if (ls.status !== 0) { problems.push(`git ls-tree ${tag} failed: ${ls.stderr.trim()}`); continue }
    const entries = ls.stdout.split('\n').filter(Boolean).map((l) => { const [meta, path] = l.split('\t'); return { blob: meta.split(' ')[2], path } })
    const present = entries.filter((x) => existsSync(join(root, x.path)))
    const current = new Map()
    if (present.length) {
      const out = spawnSync('git', ['hash-object', '--stdin-paths'], { cwd: root, encoding: 'utf8', input: present.map((x) => x.path).join('\n') + '\n' }).stdout.split('\n')
      present.forEach((x, i) => current.set(x.path, out[i]))
    }
    for (const { blob, path } of entries) {
      files++
      const side = SIDE_MIGRATION_DIRS.find((d) => path.startsWith(`${d}/`))
      if (path.endsWith('.sql') && !side) releasedNames.add(path.split('/').pop())
      const m =/^src\/store\/(sqlite|postgres)\/migrations\/squashed\/([^/]+)\//.exec(path)
      if (m) released.add(`${m[1]}/${m[2]}`)
      if (current.get(path) === blob) continue
      // The record of a squash up to `frozenSince` may go: a later squash starts from its baseline, and no older database upgrades.
      if (m && compareVersions(m[2], frozenSince) <= 0 && !existsSync(join(root, m[0]))) continue
      // A squash: the released file moved, unchanged, into the record of a later version.
      const top = /^(src\/store\/(?:sqlite|postgres)\/migrations)\/([^/]+\.sql)$/.exec(path)
      const moved = top && [...records(join(root, top[1])).keys()].some((v) => {
        if (compareVersions(v, version) <= 0) return false
        const into = `${top[1]}/squashed/${v}/${top[2]}`
        return existsSync(join(root, into)) && spawnSync('git', ['hash-object', into], { cwd: root, encoding: 'utf8' }).stdout.trim() === blob
      })
      if (moved) continue
      if (side) { problems.push(`${path} is released in ${tag} and has ${existsSync(join(root, path)) ? 'changed' : 'been removed'}. Released steps are append-only: restore it (git checkout ${tag} -- ${path}) and put the change in the next NNN_<topic>.sql of ${side}`); continue }
      problems.push(`${path} is released in ${tag} and has ${existsSync(join(root, path)) ? 'changed' : 'been removed'}. Released migrations are append-only: restore it (git checkout ${tag} -- ${path}) and put the change in the next NNN_<topic>.sql of both engines`)
    }
  }
  // Numbers: unique, one width (the baseline's), and a new file above every released one.
  for (const e of ENGINES) {
    const { names } = state[e]
    const width = BASELINE.split('_')[0].length
    const seen = new Map()
    for (const n of names) {
      const num = n.split('_')[0]
      if (num.length !== width) problems.push(`${dirOf(e)}/${n}: the number has ${num.length} digits; every migration uses ${width} (${'0'.repeat(width - 1)}1_<topic>.sql)`)
      if (seen.has(Number(num))) problems.push(`${dirOf(e)}/${n} has the number of ${seen.get(Number(num))}: numbers are unique, take the next free one`)
      else seen.set(Number(num), n)
    }
    const top = Math.max(-1, ...[...releasedNames].map((n) => Number(n.split('_')[0])).filter((x) => Number.isFinite(x)))
    for (const n of names) {
      if (releasedNames.has(n)) continue
      if (Number(n.split('_')[0]) <= top) problems.push(`${dirOf(e)}/${n} is new, but its number is not above the highest released one (${String(top).padStart(width, '0')}): a database that applied the later file would apply it out of order. Take the next free number`)
    }
  }
  // TES-555: the side databases count their version by the step number, so 001_baseline.sql, 002_…, without gaps.
  for (const d of SIDE_MIGRATION_DIRS) {
    const dir = join(root, d)
    if (!existsSync(dir)) continue // a removed folder of released steps is reported by the release tags above
    const names = migrationNames(dir)
    if (names[0] !== '001_baseline.sql') problems.push(`${d} does not start with 001_baseline.sql`)
    names.forEach((n, i) => { if (n.split('_')[0] !== String(i + 1).padStart(3, '0')) problems.push(`${d}/${n}: the steps are numbered 001, 002, … without gaps (the number is the file's schema version)`) })
  }
  for (const dirs of SIDE_ENGINE_DIRS) {
    const [x, y] = dirs.map((d) => (existsSync(join(root, d)) ? migrationNames(join(root, d)) : []))
    if (x.length && x.join() !== y.join()) problems.push(`${dirs[0]} and ${dirs[1]} have different steps: only the first ${JSON.stringify(x.filter((n) => !y.includes(n)))}, only the second ${JSON.stringify(y.filter((n) => !x.includes(n)))}. Every step needs a file of the same name for both engines (one that changes nothing on an engine says so in a comment)`)
  }
  if (!squashesAllowed) {
    for (const e of ENGINES) for (const v of state[e].records.keys()) {
      if (!released.has(`${e}/${v}`) && compareVersions(v, lastSquash) !== 0) problems.push(`${dirOf(e)}/squashed/${v} is a new squash, but squashing is closed (SQUASHES_ALLOWED and LAST_SQUASH in src/store/migrations.ts). Restore the files and add a migration instead`)
    }
  }
  return { problems, tags, files }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const r = checkMigrations()
  if (process.argv.includes('--json')) console.log(JSON.stringify(r, null, 2))
  else if (r.problems.length) { for (const p of r.problems) console.error(`✖ ${p}`); console.error(`\n${r.problems.length} problem(s). The rule: AGENTS.md hard rule 6, CONTRIBUTING § Database migrations.`) }
  else console.log(`ok: ${r.files} migration file(s) of ${r.tags.length} release(s) since ${FROZEN_SINCE} unchanged${r.tags.length ? '' : ' (none released yet)'}; both engines have the same files`)
  process.exit(r.problems.length ? 1 : 0)
}
