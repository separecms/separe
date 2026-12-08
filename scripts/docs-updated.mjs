#!/usr/bin/env node
// Keeps the "last updated" date of every documentation page current. Each docs/**/*.md page starts with front matter
//   ---
//   updated: 2026-11-12
//   ---
// holding the UTC committer date of the last commit that changed the page's content; front matter changes alone (such
// as this script's own edits) do not count, and a moved page keeps the date of its last edit. A page with uncommitted
// content changes, or one git does not track yet, gets today's date (UTC).
//
// Usage: node scripts/docs-updated.mjs            set the dates (run it before committing docs changes)
//        node scripts/docs-updated.mjs --check    exit 1 listing the pages whose date is stale (scripts/gates.sh)
//        --root <dir>                             a checkout other than this one (tests)
// Without git history (no git, not a checkout, a shallow clone) it warns and exits 0: the dates in the files stand.
// No dependencies.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { docFrontMatter, withDocUpdated } from '../src/lib/markdown.ts'

const args = process.argv.slice(2)
const check = args.includes('--check')
const rootAt = args.indexOf('--root')
const ROOT = rootAt >= 0 ? resolve(args[rootAt + 1] ?? '.') : resolve(import.meta.dirname, '..')
const DOCS = join(ROOT, 'docs')

/** Lines of the page that are front matter: a page's first lines when they are "---", "updated: …" or blank. */
const FRONT_MATTER_LINES = 4
const isFrontMatterLine = (n, text) => n <= FRONT_MATTER_LINES && /^(---|updated:.*|)\s*$/.test(text)
const DIFF = ['--no-color', '--no-ext-diff', '--no-textconv', '--no-relative', '--unified=0', '--find-renames', '--src-prefix=a/', '--dst-prefix=b/']

function git(...a) {
  return execFileSync('git', ['-C', ROOT, '-c', 'core.quotePath=false', '-c', 'log.follow=false', '-c', 'log.showSignature=false', ...a],
    { encoding: 'utf8', maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'pipe'] })
}
function skip(reason) {
  console.warn(`docs-updated: skipped, ${reason}. The dates in the files stand.`)
  process.exit(0)
}

/**
 * Parses `git diff`/`git log -p` output (with DIFF options) into the files it touches: { from, to, content } where
 * content is true when a changed line is not front matter.
 */
function parseDiff(text) {
  const files = []
  let f = null, inHunk = false, oldLine = 0, newLine = 0
  for (const line of text.split('\n')) {
    const head = /^diff --git a\/(.*) b\/(.*)$/.exec(line)
    if (head) { f = { from: head[1], to: head[2], content: false }; files.push(f); inHunk = false; continue }
    if (!f) continue
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)
    if (hunk) { inHunk = true; oldLine = Number(hunk[1]); newLine = Number(hunk[2]); continue }
    if (!inHunk) {
      if (line.startsWith('rename from ')) f.from = line.slice(12)
      else if (line.startsWith('rename to ')) f.to = line.slice(10)
      continue
    }
    if (line.startsWith('-')) { if (!isFrontMatterLine(oldLine++, line.slice(1))) f.content = true }
    else if (line.startsWith('+')) { if (!isFrontMatterLine(newLine++, line.slice(1))) f.content = true }
    else if (!line.startsWith('\\')) inHunk = false // the next commit header or the end
  }
  return files
}

function pages() {
  const out = []
  const walk = (dir) => {
    for (const name of readdirSync(join(ROOT, dir)).sort()) {
      const rel = `${dir}/${name}`
      if (statSync(join(ROOT, rel)).isDirectory()) walk(rel)
      else if (name.endsWith('.md')) out.push(rel)
    }
  }
  if (existsSync(DOCS)) walk('docs')
  return out
}

// ------------------------------------------------------------------ git
try { if (git('rev-parse', '--is-inside-work-tree').trim() !== 'true') skip('not a git work tree') } catch { skip('no git checkout') }
if (git('rev-parse', '--is-shallow-repository').trim() === 'true') skip('shallow clone without the history the dates come from (git fetch --unshallow)')
const prefix = git('rev-parse', '--show-prefix').trim() // ROOT relative to the repository top ("" when it is the top)
const day = (seconds) => new Date(seconds * 1000).toISOString().slice(0, 10)
const today = new Date().toISOString().slice(0, 10)

const list = pages()
/** Historical path (relative to the repository top) → current page; renames add the old path. */
const alias = new Map(list.map((p) => [prefix + p, p]))
const last = new Map() // page → newest committer time (seconds) of a content change
const dirty = new Set()
let hasHead = true
try { git('rev-parse', '--verify', '--quiet', 'HEAD') } catch { hasHead = false }
if (hasHead) {
  // Newest first; merge commits show no diff, so each change counts once, with the commit that made it.
  const log = git('log', '--topo-order', '--format=%x00%ct', '-p', ...DIFF, '--', `${prefix}docs`)
  for (const entry of log.split('\0').slice(1)) {
    const nl = entry.indexOf('\n')
    const time = Number(entry.slice(0, nl === -1 ? undefined : nl))
    for (const f of parseDiff(nl === -1 ? '' : entry.slice(nl + 1))) {
      const page = alias.get(f.to)
      if (!page) continue
      if (f.content && time > (last.get(page) ?? 0)) last.set(page, time)
      if (f.from !== f.to && !alias.has(f.from)) alias.set(f.from, page)
    }
  }
  for (const f of parseDiff(git('diff', 'HEAD', ...DIFF, '--', `${prefix}docs`))) {
    if (f.content && alias.get(f.to) === f.to.slice(prefix.length)) dirty.add(f.to.slice(prefix.length))
  }
}
const untracked = git('ls-files', '--others', '--exclude-standard', '--full-name', '--', 'docs').split('\n').filter(Boolean)
for (const p of untracked) dirty.add(p.slice(prefix.length))

// ------------------------------------------------------------------ compare and write
const stale = []
for (const page of list) {
  const text = readFileSync(join(ROOT, page), 'utf8')
  const { updated } = docFrontMatter(text)
  const want = dirty.has(page) || !hasHead ? today : last.has(page) ? day(last.get(page)) : (updated ?? today)
  if (updated === want && text.startsWith('---\n')) continue
  stale.push({ page, updated, want })
  if (!check) writeFileSync(join(ROOT, page), withDocUpdated(text, want))
}

if (check) {
  if (stale.length) {
    console.error(`docs-updated: ${stale.length} page(s) with a stale "updated" date:`)
    for (const s of stale) console.error(`  ${s.page}: ${s.updated ?? 'no date'}, should be ${s.want}`)
    console.error('Run node scripts/docs-updated.mjs and commit the result.')
    process.exit(1)
  }
  console.log(`docs-updated: all ${list.length} pages have current dates`)
} else {
  for (const s of stale) console.log(`  ${s.page}: ${s.updated ?? 'no date'} → ${s.want}`)
  console.log(`docs-updated: ${stale.length} of ${list.length} pages updated`)
}
