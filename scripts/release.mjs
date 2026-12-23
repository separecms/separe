#!/usr/bin/env node
// Release helper (no dependencies). See CONTRIBUTING.md → Releasing.
//
//   node scripts/release.mjs 0.2.0 [--date 2026-11-20] [--dry-run]
//     Assembles changes/*.md at two levels: each fragment's "Summary:" bullets become the short CHANGELOG.md section
//     (grouped Added / Changed / Removed / Fixed / Security, ending with a link to the detailed notes), and
//     each fragment's body becomes the detailed notes, docs/releases/<version>.md (Keep a Changelog sections,
//     workstream attribution removed), listed in docs/releases/README.md. A fragment without a summary, or with a summary
//     kind other than Breaking, Added, Changed, Removed, Fixed and Security (such as "Deprecated:"), stops it, and so does a
//     "Breaking:" bullet in a fragment without a "### Upgrade notes" section. When more than one fragment has upgrade
//     notes, each block gets the fragment's "## Title" as its heading; one without a title stops the release. It bumps the versions in package.json, admin/package.json, their
//     lockfiles, the published packages (packages/*/package.json, one version for all) and the SDK's SDK_VERSION
//     (sdk/internal/version.js), and prints the git commands. It never commits, tags or deletes the fragments.
//     The server (/healthz, MCP serverInfo) reads its version from package.json at runtime (src/version.ts).
//     TES-479: fragment links are rebased for each file they land in (fragmentLinkResolver), and a relative link to a
//     missing file or heading in any written section stops the release before anything is written (brokenLinks).
//
//     TES-419: it also releases every plugin under plugins/<name>/ that has fragments in plugins/<name>/changes/: the
//     fragments become a new section of plugins/<name>/CHANGELOG.md, the version in its manifest.json (and package.json)
//     goes up by the fragments' bump (Added / Changed / Removed → minor, Fixed / Security → patch; a plugin without a
//     released version keeps its manifest version), and the Separe section gets a
//     "### Plugins" list (`<plugin> <old> → <new>`). scripts/check-plugin-versions.mjs is the gate that asks for them.
//
//     TES-753: a fragment in changes/ may name the modules it is about (`Module: forms, workspace`, names from MODULES
//     in src/modules.ts; an unknown name stops the release). Their summary bullets become the module's entry for this
//     release in docs/releases/modules.json, and the release rewrites both indexes, docs/releases/modules.json and
//     docs/releases/plugins.json (scripts/modules-index.mjs; docs/reference/module-and-plugin-indexes.md).
//
//   node scripts/release.mjs --notes 0.2.0
//     Prints the short CHANGELOG.md section of a version with absolute links, ending with the link to its detailed
//     notes (the body of the GitHub release).
import { readFileSync, writeFileSync, readdirSync, existsSync, statSync, mkdirSync } from 'node:fs'
import { join, resolve, posix } from 'node:path'
import { spawnSync } from 'node:child_process'
import { markdownHeadings } from '../src/lib/markdown.ts'
import { buildIndexes, MODULES_INDEX, PLUGINS_INDEX, WHOLE_MODULES } from './modules-index.mjs'

export const SECTIONS = ['Added', 'Changed', 'Removed', 'Fixed', 'Security']
/** What an operator or a developer does when a release breaks something: the first section of a fragment's body and of the detailed notes. */
export const UPGRADE_NOTES = 'Upgrade notes'
/** The sections of a fragment's body, in the order of the detailed notes. */
export const BODY_SECTIONS = [UPGRADE_NOTES, ...SECTIONS]
/** The sections of the short changelog: a breaking change comes first. */
export const SUMMARY_SECTIONS = ['Breaking', ...SECTIONS]
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

/** Drop workstream attribution: "WS-B's x" → "the x", "the WS-B mailer" → "the mailer", "(WS-C)" → "". */
export function stripAttribution(line) {
  return line
    .replace(/\s*\((?:WS-[A-Z](?:\s*[,/&]\s*WS-[A-Z])*)\)/g, '')
    .replace(/\bWS-[A-Z]['’]s\s+/g, 'the ')
    .replace(/\bWS-[A-Z]:\s*/g, '')
    .replace(/\bWS-[A-Z]\s+/g, '')
    .replace(/\bthe the\b/g, 'the')
}

/** Parse one fragment into { Added: [lines], … }. Top-level (#, ##) headings are attribution and are dropped. */
export function parseFragment(text, name = 'fragment') {
  const out = {}
  let current = null
  const warnings = []
  let fence = null // a line in a code block is never a heading (a shell comment starts with "# ")
  for (const raw of parseSummary(text).body.split('\n')) {
    const mark = /^(```|~~~)/.exec(raw)?.[1]
    if (current && (fence || mark)) {
      if (!fence) fence = mark
      else if (mark === fence) fence = null
      out[current].push(stripAttribution(raw))
      continue
    }
    if (/^#{1,2}\s/.test(raw)) { current = null; continue }
    const h = /^###\s+(.+?)\s*$/.exec(raw)
    if (h) {
      const title = h[1].replace(/\s*\(.*\)$/, '')
      const section = BODY_SECTIONS.find((s) => s.toLowerCase() === title.toLowerCase())
      if (!section) { warnings.push(`${name}: unknown section "### ${h[1]}" (kept under Changed)`); current = 'Changed' } else current = section
      out[current] ??= []
      continue
    }
    if (!current) {
      if (raw.trim()) { warnings.push(`${name}: text before the first ### section (kept under Added): ${raw.trim().slice(0, 60)}`); current = 'Added'; out[current] ??= [] } else continue
    }
    out[current].push(stripAttribution(raw))
  }
  for (const k of Object.keys(out)) {
    while (out[k].length && !out[k][0].trim()) out[k].shift()
    while (out[k].length && !out[k].at(-1).trim()) out[k].pop()
    if (!out[k].length) delete out[k]
  }
  return { sections: out, warnings }
}

/** The fragment files of a changes/ directory, in a stable order (README.md excluded). */
export function fragmentFiles(dir) {
  if (!existsSync(dir)) return []
  return readdirSync(dir).filter((f) => f.endsWith('.md') && f.toLowerCase() !== 'readme.md')
    .sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }))
}

/** The fragment's title: its first `## ` line, without attribution; null when it has none (code blocks do not count). */
export function fragmentTitle(text) {
  const m = /^##[ \t]+(.+?)[ \t]*$/m.exec(text.replace(FENCE, ''))
  return (m && stripAttribution(m[1]).trim()) || null
}

/**
 * TES-974: the upgrade notes of several fragments, each block under the title of its fragment, so a reader sees where
 * one change ends and the next begins. One block alone needs no heading. A block that starts with its own `#### `
 * headings keeps them.
 */
function headedUpgradeNotes(blocks) {
  if (blocks.length < 2) return blocks.flatMap((b) => b.lines)
  const own = (b) => /^####\s/.test(b.lines[0])
  const bare = blocks.filter((b) => !own(b) && !b.title).map((b) => b.name)
  if (bare.length) {
    throw new Error(`${bare.join(', ')}: upgrade notes without a title. ${blocks.length} fragments of this release have upgrade notes, and each block needs a heading: start the fragment with a "## <what changed>" line, such as "## Automation secrets" (CONTRIBUTING.md § Changelog)`)
  }
  return blocks.flatMap((b, i) => [...(i ? [''] : []), ...(own(b) ? [] : [`#### ${b.title}`, '']), ...b.lines])
}

/** Build the `## [version] - date` section from fragment texts (plus any entries already under [Unreleased]). */
export function buildSection(version, date, fragments, unreleased = '', opts = {}) {
  const merged = {}
  const warnings = []
  const upgrades = []
  const all = unreleased.trim() ? [{ name: '[Unreleased]', text: unreleased }, ...fragments] : fragments
  for (const f of all) {
    const r = parseFragment(f.text, f.name)
    warnings.push(...r.warnings)
    for (const [k, lines] of Object.entries(r.sections)) {
      if (k === UPGRADE_NOTES) upgrades.push({ name: f.name, title: fragmentTitle(f.text), lines })
      else (merged[k] ??= []).push(...lines)
    }
  }
  if (upgrades.length) merged[UPGRADE_NOTES] = headedUpgradeNotes(upgrades)
  const parts = [`## [${version}] - ${date}`]
  for (const s of BODY_SECTIONS) if (merged[s]?.length) parts.push(`### ${s}\n${merged[s].join('\n')}`)
  if (parts.length === 1 && !opts.allowEmpty) throw new Error(`No changelog entries found in ${opts.where ?? 'changes/*.md'}`)
  return { section: parts.join('\n\n') + '\n', warnings }
}

/** Insert the section after `## [Unreleased]` (whose own entries move into the release). */
export function insertSection(changelog, version, section) {
  if (new RegExp(`^## \\[${version.replace(/\./g, '\\.')}\\]`, 'm').test(changelog)) throw new Error(`CHANGELOG.md already has a [${version}] section`)
  const m = /^## \[Unreleased\][^\n]*\n/m.exec(changelog)
  if (!m) throw new Error('CHANGELOG.md has no "## [Unreleased]" heading')
  const start = m.index + m[0].length
  const next = changelog.slice(start).search(/^## \[/m)
  const end = next < 0 ? changelog.length : start + next
  return `${changelog.slice(0, start)}\n${section}\n${changelog.slice(end)}`
}

/** The entries currently under [Unreleased]. */
export function unreleasedEntries(changelog) {
  const m = /^## \[Unreleased\][^\n]*\n/m.exec(changelog)
  if (!m) return ''
  const rest = changelog.slice(m.index + m[0].length)
  const next = rest.search(/^## \[/m)
  return next < 0 ? rest : rest.slice(0, next)
}

/** The body of a version's section (for release notes). */
export function sectionOf(changelog, version) {
  const re = new RegExp(`^## \\[${version.replace(/\./g, '\\.')}\\][^\\n]*\\n`, 'm')
  const m = re.exec(changelog)
  if (!m) return null
  const rest = changelog.slice(m.index + m[0].length)
  const next = rest.search(/^## \[/m)
  return (next < 0 ? rest : rest.slice(0, next)).trim() + '\n'
}

// ---------------------------------------------------------------- two levels: the summary and the detailed notes

/** Where the detailed notes of each release live (docs/releases/<version>.md, listed in its README.md). */
export const RELEASES_DIR = 'docs/releases'
const SUMMARY_KIND = /^(Breaking|Added|Changed|Removed|Fixed|Security)\s*:\s*/i
/** A kind a summary bullet may not use: nothing is deprecated, a removal is a Breaking line with upgrade notes (CONTRIBUTING.md § Changelog). */
const REJECTED_KIND = /^Deprecated\s*:/i
/** "**Breaking:** x" reads as "Breaking: x". */
const plainKind = (b) => b.replace(/^\*\*([A-Za-z]+)\s*:\*\*\s*/, '$1: ')
const cap = (s) => s.replace(/^([*_]*)(\p{Ll})/u, (_, mark, c) => mark + c.toUpperCase())

/**
 * A fragment's "Summary:" block, the one-line bullets for the short changelog. It comes first (after any `#`/`##`
 * title): "Summary:" followed by "- " bullets, or one line "Summary: text". A bullet may start with its kind
 * ("Breaking:", "Added:", "Changed:", "Removed:", "Fixed:" or "Security:"); without one it takes the fragment's first
 * section. Returns the entries, the body without the block, `found`, and `rejected`: bullets led by a kind that does
 * not exist (`Deprecated:`), which buildSummary refuses.
 */
export function parseSummary(text) {
  const lines = parseModuleTag(text).text.split('\n')
  let i = 0
  while (i < lines.length && (!lines[i].trim() || /^#{1,2}\s/.test(lines[i]))) i++
  const head = /^\s*\*{0,2}Summary\s*:\*{0,2}\s*(.*)$/i.exec(lines[i] ?? '')
  if (!head) return { found: false, entries: [], rejected: [], body: lines.join('\n') }
  const bullets = []
  if (head[1].trim()) bullets.push(head[1].trim())
  let j = i + 1
  for (; j < lines.length; j++) {
    const l = lines[j]
    if (/^[-*]\s+/.test(l)) { bullets.push(l.replace(/^[-*]\s+/, '').trim()); continue }
    if (/^\s{2,}\S/.test(l) && bullets.length) { bullets[bullets.length - 1] += ' ' + l.trim(); continue }
    if (!l.trim() && !bullets.length) continue
    break
  }
  const body = [...lines.slice(0, i), ...lines.slice(j)].join('\n')
  const first = /^###\s+(.+?)\s*$/m.exec(body)?.[1]?.replace(/\s*\(.*\)$/, '')
  const fallback = SECTIONS.find((s) => s.toLowerCase() === first?.toLowerCase()) ?? 'Changed'  // never Breaking or the upgrade notes: a breaking change is always labelled
  const kept = bullets.filter(Boolean).map(plainKind)
  const rejected = kept.filter((b) => REJECTED_KIND.test(b))
  const entries = kept.filter((b) => !rejected.includes(b)).map((b) => {
    const k = SUMMARY_KIND.exec(b)
    const kind = k ? cap(k[1].toLowerCase()) : fallback
    return { kind, text: cap(stripAttribution(k ? b.slice(k[0].length) : b).trim()) }
  })
  return { found: true, entries, rejected, body }
}

/** A summary bullet's text: `#anchor` links point into the version's detailed notes. */
const summaryText = (e, version) => e.text.replace(/\]\(#([^)\s]*)\)/g, `](${RELEASES_DIR}/${version}.md#$1)`)
/** One summary bullet. */
function summaryLine(e, version) {
  return `- ${summaryText(e, version)}`
}

// ---------------------------------------------------------------- TES-753: the modules a fragment is about

/** "Module: forms, notes" (or "Modules:", bold or not) on a line of its own before the first ### section. */
const MODULE_TAG = /^\*{0,2}Modules?\s*:\*{0,2}\s*(.*)$/i

/**
 * A fragment's `Module:` tag: the names it lists (backticks dropped), the ones that are not modules (a part of one is not: `workspace.notes`), and the text
 * without the tag line (what parseSummary and parseFragment read). `found` is false without a tag.
 */
export function parseModuleTag(text) {
  const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n')
  const end = lines.findIndex((l) => /^###\s/.test(l))
  const at = lines.findIndex((l, i) => (end < 0 || i < end) && MODULE_TAG.test(l))
  if (at < 0) return { found: false, names: [], unknown: [], text: lines.join('\n') }
  const names = [...new Set(MODULE_TAG.exec(lines[at])[1].split(/[,\s]+/).map((n) => n.replace(/`/g, '').trim()).filter(Boolean))]
  return { found: true, names, unknown: names.filter((n) => !WHOLE_MODULES.includes(n)), text: [...lines.slice(0, at), ...lines.slice(at + 1)].join('\n') }
}

/** Problems with the `Module:` tags of fragments, one line each (an empty tag, or a name that is not a module). */
export function moduleTagProblems(fragments) {
  const out = []
  for (const f of fragments) {
    const t = parseModuleTag(f.text)
    if (!t.found) continue
    if (!t.names.length) out.push(`${f.name}: "Module:" names no module`)
    for (const n of t.unknown) out.push(`${f.name}: "${n}" is not a module`)
  }
  return out
}

/** The error a release stops with when a fragment's `Module:` tag is wrong. */
const moduleTagError = (problems) => new Error(`${problems.join('; ')}. "Module:" lists module names from MODULES in src/modules.ts without the parts of a module, separated by commas: ${WHOLE_MODULES.join(', ')}. A plugin is not a module: its fragments go in plugins/<name>/changes/ (CONTRIBUTING.md § Changelog)`)

/**
 * This release's entries per module: the summary bullets of every fragment tagged with it, with the links of the
 * short changelog (from the repository root). `{ <module>: [{ kind, text }] }`.
 */
export function moduleEntries(fragments, version, fix) {
  const out = {}
  for (const f of fragments) {
    const t = parseModuleTag(f.text)
    if (!t.names.length) continue
    const entries = parseSummary(f.text).entries.map((e) => ({ kind: e.kind, text: rebaseLinks(summaryText(e, version), '', '', fix) }))
    for (const n of t.names) (out[n] ??= []).push(...entries)
  }
  return out
}

/** The last line of each version in CHANGELOG.md. */
export const detailsLink = (version) => `[Detailed notes for ${version}](${RELEASES_DIR}/${version}.md)`

/**
 * The short CHANGELOG.md section of a release from the fragments' summaries (plus hand-written entries already
 * under [Unreleased]), with the plugin list and the link to the detailed notes. Throws when a fragment has no summary.
 */
export function buildSummary(version, date, fragments, unreleased = '', opts = {}) {
  const missing = fragments.filter((f) => { const s = parseSummary(f.text); return !s.entries.length && !s.rejected.length }).map((f) => f.name)
  if (missing.length) {
    throw new Error(`${missing.join(', ')}: no "Summary:" block. Start each fragment with "Summary:" and one to three one-line bullets for CHANGELOG.md, such as "- Added: **Audio field.** Upload audio with chapters and a player." (CONTRIBUTING.md § Changelog)`)
  }
  const rejected = fragments.flatMap((f) => parseSummary(f.text).rejected.map((b) => `${f.name}: "${b.slice(0, 60)}"`))
  if (rejected.length) {
    throw new Error(`${rejected.join(', ')}: unknown summary kind. A summary bullet starts with Breaking:, Added:, Changed:, Removed:, Fixed: or Security:; nothing is deprecated, so a behaviour that goes away is a Breaking: line with upgrade notes (CONTRIBUTING.md § Changelog)`)
  }
  const noNotes = fragments.filter((f) => parseSummary(f.text).entries.some((e) => e.kind === 'Breaking') && !parseFragment(f.text, f.name).sections[UPGRADE_NOTES]?.length).map((f) => f.name)
  if (noNotes.length) {
    throw new Error(`${noNotes.join(', ')}: a "Breaking:" summary bullet without upgrade notes. Add a "### ${UPGRADE_NOTES}" section to the fragment that says what to change and in which order (CONTRIBUTING.md § Changelog)`)
  }
  const merged = {}
  for (const f of fragments) for (const e of parseSummary(f.text).entries) (merged[e.kind] ??= []).push(summaryLine(e, version))
  if (unreleased.trim()) for (const [k, lines] of Object.entries(parseFragment(unreleased, '[Unreleased]').sections)) (merged[k] ??= []).push(...lines)
  const parts = [`## [${version}] - ${date}`]
  for (const s of SUMMARY_SECTIONS) if (merged[s]?.length) parts.push(`### ${s}\n${merged[s].join('\n')}`)
  if (opts.plugins) parts.push(opts.plugins.trimEnd())
  if (parts.length === 1 && !opts.allowEmpty) throw new Error('No changelog entries found in changes/*.md')
  parts.push(detailsLink(version))
  return parts.join('\n\n') + '\n'
}

/** Apply fn to Markdown outside fenced code blocks and inline code. */
function outsideCode(md, fn) {
  const kept = []
  const keep = (m) => `\u0000${kept.push(m) - 1}\u0000`
  const masked = md.replace(FENCE, keep).replace(/`[^`\n]*`/g, keep)
  return fn(masked).replace(/\u0000(\d+)\u0000/g, (_, n) => kept[Number(n)])
}

const isRelative = (target) => !/^[a-z][a-z0-9+.-]*:|^#|^\//i.test(target)

/**
 * Rewrite the relative links of Markdown written in `fromDir` (repository-relative, '' for the root) so they work from
 * `toDir`. `fix(path, anchor)`, given the repository path, may return `{ path, anchor }` to use instead, or null to
 * keep only the label.
 */
export function rebaseLinks(md, fromDir, toDir, fix) {
  return outsideCode(md, (text) => text.replace(/(!?)\[((?:[^\]\[\n]|\[[^\]\n]*\])*)\]\(\s*([^)\s]+)((?:\s+"[^"]*")?)\s*\)/g, (all, bang, label, target, title) => {
    if (!isRelative(target)) return all
    const [path, anchor] = target.split('#')
    let to = { path: posix.normalize(posix.join(fromDir || '.', path)), anchor }
    if (fix) { const f = fix(to.path, anchor); if (f === null) return bang ? all : label; if (f) to = f }
    return `${bang}[${label}](${posix.relative(toDir || '.', to.path) || '.'}${to.anchor ? `#${to.anchor}` : ''}${title})`
  }))
}

/**
 * TES-479: a fragment's relative links may be written from the repository root (`docs/guides/a.md`, the documented
 * form), from the fragment's own folder (`../docs/guides/a.md`, what an editor resolves) or from the file the entries
 * end up in (`../guides/a.md` for docs/releases/). Given those folders, most likely first, this returns the `fix` for
 * rebaseLinks (which reads links from the root) that picks the first reading naming an existing file. A link that
 * names none is kept as written, and brokenLinks reports it.
 */
export function fragmentLinkResolver(exists, dirs) {
  return (path, anchor) => {
    for (const dir of dirs) {
      const p = posix.normalize(posix.join(dir || '.', path))
      if (p !== '..' && !p.startsWith('../') && exists(safeDecode(p))) return { path: p, anchor }
    }
    return undefined
  }
}

const safeDecode = (s) => { try { return decodeURIComponent(s) } catch { return s } }
const LINK = /!?\[(?:[^\]\[\n]|\[[^\]\n]*\])*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g
const FENCE = /^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm

/** The heading anchors of a Markdown text (GitHub slugs, as scripts/check-docs-links.mjs reads them), plus `<a id>`. */
function anchorsOf(md) {
  const text = md.replace(FENCE, '')
  return new Set([...markdownHeadings(text).map((h) => h.anchor), ...[...text.matchAll(/<a\s+(?:id|name)="([^"]+)"/g)].map((m) => m[1])])
}

/**
 * TES-479: the relative links of Markdown that will be written to `file` (repository-relative) that point at no file,
 * outside the repository, or at a heading the target does not have. `read(path)` returns a file's text, `''` for a
 * directory, or null when it does not exist (files the release is about to write included). One line per link.
 */
export function brokenLinks(md, file, read) {
  const out = []
  const dir = posix.dirname(file)
  const check = (raw) => {
    if (/^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith('/')) return
    const [pathPart, anchor] = raw.split('#')
    const target = pathPart ? posix.normalize(posix.join(dir, safeDecode(pathPart))) : file
    const report = (why) => out.push(`${file}: ${raw} (${why})`)
    if (target === '..' || target.startsWith('../')) return report('points outside the repository')
    const text = target === file && !pathPart ? md : read(target)
    if (text == null) return report('file not found')
    if (anchor && (!target.endsWith('.md') || !anchorsOf(text).has(safeDecode(anchor)))) report(`no heading #${anchor} in ${target}`)
  }
  outsideCode(md, (text) => {
    for (const m of text.matchAll(LINK)) check(m[1])
    for (const m of text.matchAll(/^\s*\[[^\]]+\]:\s*(\S+)/gm)) check(m[1])
    return text
  })
  return out
}

/** A release's detailed notes as a docs page: front matter, title, date, then its sections one heading level up. */
export function releasePage(version, date, body, fix) {
  const sections = rebaseLinks(body.trim(), '', RELEASES_DIR, fix).replace(/^(#{3,6})\s/gm, (_, h) => `${h.slice(1)} `)
  return [
    '---', `updated: ${date}`, '---', '',
    `# Separe ${version}`, '',
    `Released ${date}. The short summary is in the [changelog](../../CHANGELOG.md); every release is listed under [Releases](README.md).`, '',
    sections, '',
  ].join('\n')
}

/** The start of docs/releases/README.md, the index of the detailed notes (newest first). */
export function releasesIndexHeader(date) {
  return [
    '---', `updated: ${date}`, '---', '',
    '# Releases', '',
    'The detailed notes of every Separe release, newest first: new routes, MCP tools, error codes and settings. The [changelog](../../CHANGELOG.md) has the short version, a few lines per release.', '',
    'Before 1.0, a minor release (0.x.0) adds features and may change behaviour; a change that needs something from you is listed under Breaking in the changelog, and its release page starts with Upgrade notes. A patch release (0.x.y) only fixes. How to upgrade a server: [Upgrading](../self-hosting/deployment.md#upgrading).', '',
    '| Release | Date |', '|---|---|', '',
  ].join('\n')
}

/** Add a release to the index table, newest first, and date the page (its `updated` front matter) with the release. */
export function addToReleasesIndex(index, version, date) {
  index = index.replace(/^updated: .*$/m, `updated: ${date}`)
  if (index.includes(`](${version}.md)`)) throw new Error(`${RELEASES_DIR}/README.md already lists ${version}`)
  const m = /^\| Release \| Date \|\n\|[-| :]+\|\n/m.exec(index)
  if (!m) throw new Error(`${RELEASES_DIR}/README.md has no "| Release | Date |" table`)
  const at = m.index + m[0].length
  return `${index.slice(0, at)}| [Separe ${version}](${version}.md) | ${date} |\n${index.slice(at)}`
}

/** A changelog section for a GitHub release: relative links become absolute (the detailed notes on main, the rest at the tag). */
export function absoluteLinks(md, version) {
  return outsideCode(md, (text) => text.replace(/\]\(\s*([^)\s]+)\s*\)/g, (all, target) => {
    if (!isRelative(target)) return all
    const ref = target.startsWith(`${RELEASES_DIR}/`) ? 'main' : `v${version}`
    return `](${REPOSITORY_URL}/blob/${ref}/${posix.normalize(target)})`
  }))
}

/** AA (0.21): the published packages (scripts/pack.mjs). One version for all; @separecms/server pins separe to it. */
export const PACKAGE_MANIFESTS = ['packages/separe/package.json', 'packages/server/package.json', 'packages/create-separe/package.json']

/**
 * Set the top-level "version" of a package.json / package-lock.json text, keeping its formatting. A dependency on
 * one of our own packages (separe, @separecms/*) is pinned to the same version.
 */
export function bumpPackageText(text, version) { return setVersionText(text, version, { pinOwn: true }) }

/** TES-419: set only the top-level "version" of a JSON file (a plugin's manifest.json or package.json), keeping its formatting. */
export function setJsonVersion(text, version) { return setVersionText(text, version, { pinOwn: false }) }

function setVersionText(text, version, { pinOwn }) {
  const json = JSON.parse(text)
  const trailing = text.endsWith('\n') ? '\n' : ''
  json.version = version
  if (json.packages?.['']) json.packages[''].version = version // lockfile v2/v3
  if (pinOwn) for (const deps of [json.dependencies, json.peerDependencies]) for (const name of Object.keys(deps ?? {})) if (name === 'separe' || name.startsWith('@separecms/')) deps[name] = version
  const roundTrip = JSON.stringify(JSON.parse(text), null, 2) + trailing === text
  if (roundTrip) return JSON.stringify(json, null, 2) + trailing
  // Unusual formatting: replace only the first top-level "version" line.
  return text.replace(/^(\s{2}"version":\s*")[^"]*(")/m, `$1${version}$2`)
}

/** TES-361: the SDK's own version constant (`X-Separe-Client: separe-js/<version>`); the SDK cannot read package.json. */
export const SDK_VERSION_FILE = 'sdk/internal/version.js'
export function bumpSdkVersionText(text, version) {
  if (!/export const SDK_VERSION = '[^']*'/.test(text)) throw new Error(`${SDK_VERSION_FILE}: no SDK_VERSION line`)
  return text.replace(/(export const SDK_VERSION = ')[^']*(')/, `$1${version}$2`)
}

/** The README's release badge (`img.shields.io/badge/release-<v>-…`); a static badge, because the repository can be private. */
export const README_FILE = 'README.md'
export function bumpReadmeText(text, version) {
  const badge = /(img\.shields\.io\/badge\/release-)[^-"]+(-[0-9A-Fa-f]{6}" alt="Release )[^"]+(")/
  if (!badge.test(text)) throw new Error(`${README_FILE}: no release badge (img.shields.io/badge/release-<version>-<color>)`)
  return text.replace(badge, `$1${version}$2${version}$3`)
}

// ---------------------------------------------------------------- TES-419: plugin versions and changelogs

/** Where the first-party plugins live; each folder is one plugin with its own version, CHANGELOG.md and changes/. */
export const PLUGINS_DIR = 'plugins'
/** Links in the "### Plugins" list of the release notes (to the plugin's changelog at the release tag). */
export const REPOSITORY_URL = 'https://github.com/separecms/separe'

/** The plugin folders under plugins/ (a folder with a manifest.json or an index.js), sorted. */
export function pluginNames(root) {
  const dir = join(root, PLUGINS_DIR)
  if (!existsSync(dir)) return []
  return readdirSync(dir).filter((d) => !d.startsWith('.') && statSync(join(dir, d)).isDirectory() && (existsSync(join(dir, d, 'manifest.json')) || existsSync(join(dir, d, 'index.js')))).sort()
}

/** The first lines of a plugin's CHANGELOG.md (a new plugin gets this at its first release). */
export function pluginChangelogHeader(name, title = name) {
  return `# Changelog: ${title}\n\nAll notable changes to the \`${name}\` plugin. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the plugin uses [Semantic Versioning](https://semver.org/). Its version lives in \`manifest.json\`; entries come from \`changes/*.md\` fragments, assembled at each Separe release.\n\n## [Unreleased]\n`
}

const LEVELS = ['patch', 'minor']

/**
 * The version bump a set of fragments asks for: `minor` for Added / Changed / Removed and for upgrade notes, `patch`
 * for Fixed / Security only, null for no entries.
 */
export function bumpLevel(fragments) {
  let level = null
  const raise = (l) => { if (LEVELS.indexOf(l) > LEVELS.indexOf(level)) level = l }
  for (const f of fragments) {
    const { sections } = parseFragment(f.text, f.name)
    for (const [k, lines] of Object.entries(sections)) {
      if (!lines.some((l) => l.trim())) continue
      raise(k === 'Fixed' || k === 'Security' ? 'patch' : 'minor')
    }
  }
  return level
}

const core = (v) => { const m = /^(\d+)\.(\d+)\.(\d+)/.exec(v ?? ''); if (!m) throw new Error(`"${v}" is not a semantic version (x.y.z)`); return m.slice(1).map(Number) }

/** Compare two versions by their x.y.z core: <0, 0, >0. */
export function compareVersions(a, b) {
  const x = core(a), y = core(b)
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]
  return 0
}

/** The next version for a bump level. */
export function bumpVersion(version, level) {
  const [ma, mi, pa] = core(version)
  if (level === 'minor') return `${ma}.${mi + 1}.0`
  if (level === 'patch') return `${ma}.${mi}.${pa + 1}`
  throw new Error(`unknown bump level "${level}"`)
}

/** The newest released version in a changelog (the first `## [x.y.z]` heading), or null. */
export function latestVersion(changelog) {
  return /^## \[(\d+\.\d+\.\d+[^\]]*)\]/m.exec(changelog ?? '')?.[1] ?? null
}

/**
 * Plan one plugin's release: null when plugins/<name>/changes/ has no fragments. A plugin whose CHANGELOG.md has no
 * released version yet (a new plugin) is released at its manifest version and gets a CHANGELOG.md. A manifest version
 * above the computed one (bumped by hand) wins, with a warning; nothing is ever lowered.
 */
export function planPluginRelease(root, name, date) {
  const dir = join(root, PLUGINS_DIR, name)
  const rel = `${PLUGINS_DIR}/${name}`
  const files = fragmentFiles(join(dir, 'changes'))
  if (!files.length) return null
  const manifestPath = join(dir, 'manifest.json')
  if (!existsSync(manifestPath)) throw new Error(`${rel}: changes/ has fragments but the plugin has no manifest.json (its version source)`)
  const manifestText = readFileSync(manifestPath, 'utf8')
  const manifest = JSON.parse(manifestText)
  if (typeof manifest.version !== 'string' || !SEMVER.test(manifest.version)) throw new Error(`${rel}/manifest.json: "version" must be a semantic version (x.y.z)`)
  const fragments = files.map((f) => ({ name: `${rel}/changes/${f}`, text: readFileSync(join(dir, 'changes', f), 'utf8') }))
  const tagged = fragments.filter((f) => parseModuleTag(f.text).found).map((f) => f.name)
  if (tagged.length) throw new Error(`${tagged.join(', ')}: a plugin fragment has no "Module:" tag; the plugin's own CHANGELOG.md is its changelog. Remove the line (CONTRIBUTING.md § Plugin changelogs)`)
  const changelogPath = join(dir, 'CHANGELOG.md')
  const exists = existsSync(changelogPath)
  const changelog = exists ? readFileSync(changelogPath, 'utf8') : pluginChangelogHeader(name, typeof manifest.title === 'string' ? manifest.title : name)
  const released = latestVersion(changelog)
  const level = bumpLevel(fragments)
  const warnings = []
  let version = manifest.version
  if (released) {
    if (!level) throw new Error(`No changelog entries found in ${rel}/changes/*.md`)
    version = bumpVersion(released, level)
    if (compareVersions(manifest.version, version) > 0) { warnings.push(`${rel}: manifest.json is at ${manifest.version}, above the computed ${version} (${level} after ${released}); releasing ${manifest.version}`); version = manifest.version }
  }
  const built = buildSection(version, date, fragments, unreleasedEntries(changelog), { where: `${rel}/changes/*.md` })
  warnings.push(...built.warnings)
  // TES-479: fragment links (from the root, the fragment's folder or the plugin's folder) rebased to the plugin's CHANGELOG.md.
  const section = rebaseLinks(built.section, '', rel, fragmentLinkResolver((p) => existsSync(join(root, p)), ['', `${rel}/changes`, rel]))
  let next
  try { next = insertSection(changelog, version, section).replace(/\n+$/, '\n') } catch (e) { throw new Error(`${rel}/CHANGELOG.md: ${e.message.replace(/^CHANGELOG\.md /, '')}`) }
  const writes = [{ path: `${rel}/CHANGELOG.md`, text: next }]
  if (version !== manifest.version) writes.push({ path: `${rel}/manifest.json`, text: setJsonVersion(manifestText, version) })
  const pkgPath = join(dir, 'package.json')
  if (existsSync(pkgPath)) {
    const text = readFileSync(pkgPath, 'utf8')
    if (JSON.parse(text).version !== version) writes.push({ path: `${rel}/package.json`, text: setJsonVersion(text, version) })
  }
  writes.push(...tutorialCopies(root, rel, version))
  return {
    name, title: typeof manifest.title === 'string' ? manifest.title : name, before: released, version, level: released ? level : 'first',
    section, warnings, newChangelog: !exists, files: files.map((f) => `${rel}/changes/${f}`), writes,
  }
}

/** The "### Plugins" list of the Separe release section: `<plugin> <old> → <new>` with a link to its changelog. */
/** The Markdown files under docs/, repository-relative. */
function docsPages(root, dir = 'docs') {
  if (!existsSync(join(root, dir))) return []
  return readdirSync(join(root, dir)).flatMap((n) => {
    const rel = `${dir}/${n}`
    return statSync(join(root, rel)).isDirectory() ? docsPages(root, rel) : n.endsWith('.md') ? [rel] : []
  })
}

/**
 * A guide can quote a plugin's manifest.json or package.json in full (`<!-- tutorial-file: plugins/<name>/manifest.json -->`
 * above a json block; test/plugin-tutorial.test.ts compares it with the file). Their "version" follows the release,
 * or the bumped plugin breaks the guide's test (0.58.0).
 */
export function tutorialCopies(root, rel, version) {
  const writes = []
  for (const page of docsPages(root)) {
    const text = readFileSync(join(root, page), 'utf8')
    const next = text.replace(/(<!-- tutorial-file: (\S+) -->\n```json\n)([\s\S]*?)(\n```)/g, (all, head, file, body, tail) =>
      (file === `${rel}/manifest.json` || file === `${rel}/package.json`) && /^\s*"version"\s*:/m.test(body) ? `${head}${setJsonVersion(body, version)}${tail}` : all)
    if (next !== text) writes.push({ path: page, text: next })
  }
  return writes
}

export function pluginsSection(plans, separeVersion) {
  if (!plans.length) return ''
  const line = (p) => `- **${p.title}** (\`${p.name}\`) ${p.before ? `${p.before} → ${p.version}` : `${p.version}, first release`} ([changelog](${REPOSITORY_URL}/blob/v${separeVersion}/${PLUGINS_DIR}/${p.name}/CHANGELOG.md))`
  return `### Plugins\n${plans.map(line).join('\n')}\n`
}

export function release(root, version, opts = {}) {
  if (!SEMVER.test(version)) throw new Error(`"${version}" is not a semantic version (x.y.z)`)
  const date = opts.date ?? new Date().toISOString().slice(0, 10)
  const changelogPath = join(root, 'CHANGELOG.md')
  const changelog = readFileSync(changelogPath, 'utf8')
  const files = fragmentFiles(join(root, 'changes'))
  const fragments = files.map((f) => ({ name: f, text: readFileSync(join(root, 'changes', f), 'utf8') }))
  const tagProblems = moduleTagProblems(fragments)
  if (tagProblems.length) throw moduleTagError(tagProblems)
  // TES-419: every plugin with fragments is planned first, so a problem in one writes nothing at all.
  const plugins = pluginNames(root).map((n) => planPluginRelease(root, n, date)).filter(Boolean)
  const unreleased = unreleasedEntries(changelog)
  const pluginList = plugins.length ? pluginsSection(plugins, version) : ''
  // Two levels: the summaries become the short CHANGELOG.md section, the bodies the detailed notes page.
  const pagePath = `${RELEASES_DIR}/${version}.md`
  const indexPath = `${RELEASES_DIR}/README.md`
  // TES-479: what this release writes, so links to the new page resolve before it exists, and every link is checked.
  const writing = new Map([[pagePath, '']])
  const read = (p) => writing.get(p) ?? (!existsSync(join(root, p)) ? null : statSync(join(root, p)).isFile() ? readFileSync(join(root, p), 'utf8') : '')
  const fix = fragmentLinkResolver((p) => read(p) != null, ['', 'changes', RELEASES_DIR])
  const section = rebaseLinks(buildSummary(version, date, fragments, unreleased, { allowEmpty: plugins.length > 0, plugins: pluginList }), '', '', fix)
  const built = buildSection(version, date, fragments, unreleased, { allowEmpty: plugins.length > 0 })
  const detailed = built.section.replace(/^## [^\n]*\n+/, '') + (pluginList ? `\n${pluginList}` : '')
  const nextChangelog = insertSection(changelog, version, section)
  if (existsSync(join(root, pagePath))) throw new Error(`${pagePath} already exists`)
  const page = releasePage(version, date, detailed, fix)
  const index = addToReleasesIndex(existsSync(join(root, indexPath)) ? readFileSync(join(root, indexPath), 'utf8') : releasesIndexHeader(date), version, date)
  writing.set(pagePath, page).set(indexPath, index).set('CHANGELOG.md', nextChangelog)
  for (const w of plugins.flatMap((p) => p.writes)) writing.set(w.path, w.text)
  // TES-753: the module and plugin indexes, with this release's module entries and the plugins' new versions.
  const modules = moduleEntries(fragments, version, fix)
  const indexes = buildIndexes(root, { version, date, read, release: { version, date, notes: pagePath, modules } })
  for (const w of indexes) writing.set(w.path, w.text)
  const broken = [
    ...brokenLinks(page, pagePath, read), ...brokenLinks(section, 'CHANGELOG.md', read),
    ...plugins.flatMap((p) => brokenLinks(p.section, `${PLUGINS_DIR}/${p.name}/CHANGELOG.md`, read)),
  ]
  if (broken.length) {
    throw new Error(`${broken.length} broken link(s) in the release notes; nothing was written:\n${broken.map((b) => `  ${b}`).join('\n')}\n` +
      'Fix the fragments: link from the repository root (docs/guides/a.md#anchor) to a file and a heading that exist (CONTRIBUTING.md § Changelog).')
  }
  const warnings = [...built.warnings, ...plugins.flatMap((p) => p.warnings)]
  const pkgs = ['package.json', 'package-lock.json', 'admin/package.json', 'admin/package-lock.json', ...PACKAGE_MANIFESTS].filter((p) => existsSync(join(root, p)))
  const bumped = pkgs.map((p) => ({ path: p, before: JSON.parse(readFileSync(join(root, p), 'utf8')).version, text: bumpPackageText(readFileSync(join(root, p), 'utf8'), version) }))
  if (existsSync(join(root, SDK_VERSION_FILE))) {
    const text = readFileSync(join(root, SDK_VERSION_FILE), 'utf8')
    bumped.push({ path: SDK_VERSION_FILE, before: /SDK_VERSION = '([^']*)'/.exec(text)?.[1], text: bumpSdkVersionText(text, version) })
  }
  if (existsSync(join(root, README_FILE))) {
    const text = readFileSync(join(root, README_FILE), 'utf8')
    if (/img\.shields\.io\/badge\/release-/.test(text)) bumped.push({ path: README_FILE, before: /badge\/release-([^-"]+)-/.exec(text)?.[1], text: bumpReadmeText(text, version) })
  }
  if (!opts.dryRun) {
    writeFileSync(changelogPath, nextChangelog)
    mkdirSync(join(root, RELEASES_DIR), { recursive: true })
    writeFileSync(join(root, pagePath), page)
    writeFileSync(join(root, indexPath), index)
    for (const b of bumped) writeFileSync(join(root, b.path), b.text)
    for (const w of plugins.flatMap((p) => p.writes)) writeFileSync(join(root, w.path), w.text)
    for (const w of indexes) writeFileSync(join(root, w.path), w.text)
  }
  const fragmentPaths = [...files.map((f) => `changes/${f}`), ...plugins.flatMap((p) => p.files)]
  const commands = [
    `git add CHANGELOG.md ${pagePath} ${indexPath} ${[...bumped.map((b) => b.path), ...plugins.flatMap((p) => p.writes.map((w) => w.path)), ...indexes.map((w) => w.path)].join(' ')}`,
    ...(fragmentPaths.length ? [`git rm ${fragmentPaths.join(' ')}`] : []),
    `git commit -m "chore(release): ${version}"`,
    `git tag -a v${version} -m "Separe ${version}"`,
    `node scripts/pack.mjs   # dist/separe-${version}.tgz, dist/separe-server-${version}.tgz, dist/create-separe-${version}.tgz (attach to the GitHub release; npm publish is the owner's step)`,
    `git push origin HEAD --follow-tags`,
    `gh release create v${version} --title "Separe ${version}" --notes "$(node scripts/release.mjs --notes ${version})"   # GitHub Actions are disabled; nothing builds on GitHub`,
    `node scripts/publish-skills.mjs --dry-run && node scripts/publish-skills.mjs --push   # mirror the client skills to separecms/separe-skills (tag v${version})`,
  ]
  return {
    version, date, section, page: { path: pagePath, text: page }, warnings, files: fragmentPaths, bumped: bumped.map(({ path, before }) => ({ path, before })), commands,
    modules, indexes: indexes.map((w) => w.path),
    plugins: plugins.map(({ name, title, before, version: v, level, section: s, newChangelog, files: f, writes }) => ({ name, title, before, version: v, level, section: s, newChangelog, files: f, paths: writes.map((w) => w.path) })),
  }
}

/**
 * 0.84 (W-H): the reminder of the upgrade test. Migrations are append-only from 0.84, and a release must upgrade the
 * databases of the one before it: test/upgrade.test.ts (in the unit tests of the gates) upgrades a database of the
 * latest tag with the demo and compares it with a fresh install. Names the migrations added since that tag, which
 * also need the Postgres gates.
 */
export function upgradeReminder(root, version) {
  const git = (...a) => spawnSync('git', a, { cwd: root, encoding: 'utf8' })
  const last = git('describe', '--tags', '--abbrev=0', '--match', 'v[0-9]*.[0-9]*.[0-9]*', 'HEAD')
  if (last.status !== 0) return null
  const from = last.stdout.trim()
  if (from === `v${version}`) return null
  const added = git('diff', '--name-only', '--diff-filter=A', from, '--', 'src/store/sqlite/migrations', 'src/store/postgres/migrations').stdout.split('\n').filter(Boolean)
  const names = [...new Set(added.map((p) => p.split('/').pop()))]
  return [
    `Upgrade test: ${from} → ${version}. scripts/gates.sh runs test/upgrade.test.ts and scripts/check-migrations.mjs on this commit; act on its exit code.`,
    names.length
      ? `This release adds ${names.length} migration file(s) (${names.join(', ')}): run scripts/gates.sh --postgres too, so the upgrade test runs on Postgres.`
      : 'No migration since then: the upgrade test checks that the schema is unchanged.',
  ]
}

function main(argv) {
  const args = argv.slice(2)
  const flag = (n) => { const i = args.indexOf(n); if (i < 0) return undefined; const v = args[i + 1]; args.splice(i, 2); return v }
  const root = resolve(flag('--root') ?? join(import.meta.dirname, '..'))
  const notes = flag('--notes')
  if (notes) {
    const v = notes.replace(/^v/, '')
    const body = sectionOf(readFileSync(join(root, 'CHANGELOG.md'), 'utf8'), v)
    if (!body) { console.error(`CHANGELOG.md has no [${notes}] section`); return 1 }
    // A section from before the two levels has no link to its detailed notes: add it when the page exists.
    const linked = body.includes(`](${RELEASES_DIR}/${v}.md)`) || !existsSync(join(root, RELEASES_DIR, `${v}.md`)) ? body : `${body}\n${detailsLink(v)}\n`
    process.stdout.write(absoluteLinks(linked, v))
    return 0
  }
  const date = flag('--date')
  const dryRun = args.includes('--dry-run')
  const version = args.find((a) => !a.startsWith('--'))?.replace(/^v/, '')
  if (!version || args.includes('--help')) {
    console.log('Usage: node scripts/release.mjs <version> [--date YYYY-MM-DD] [--dry-run]\n       node scripts/release.mjs --notes <version>')
    return version ? 0 : 1
  }
  const r = release(root, version, { date, dryRun })
  for (const w of r.warnings) console.warn(`warning: ${w}`)
  for (const line of upgradeReminder(root, r.version) ?? []) console.log(line)
  if (dryRun) {
    process.stdout.write(`--- CHANGELOG.md\n\n${r.section}`)
    process.stdout.write(`\n--- ${r.page.path}\n\n${r.page.text}`)
    for (const p of r.plugins) process.stdout.write(`\n--- plugins/${p.name}/CHANGELOG.md (${p.before ? `${p.before} → ${p.version}, ${p.level}` : `${p.version}, first release`})\n\n${p.section}`)
    process.stdout.write(`\n--- ${MODULES_INDEX} (this release's module entries) and ${PLUGINS_INDEX}\n\n`)
    const tagged = Object.entries(r.modules)
    process.stdout.write(tagged.length ? tagged.map(([n, es]) => `${n}:\n${es.map((e) => `- ${e.kind}: ${e.text}`).join('\n')}`).join('\n') + '\n' : '(no fragment names a module)\n')
    console.log('\n(dry run: nothing written)')
    return 0
  }
  console.log(`CHANGELOG.md: added [${r.version}] - ${r.date} from ${r.files.length - r.plugins.reduce((n, p) => n + p.files.length, 0)} fragment(s)`)
  console.log(`${r.page.path}: the detailed notes (listed in ${RELEASES_DIR}/README.md)`)
  for (const b of r.bumped) console.log(`${b.path}: ${b.before} → ${r.version}`)
  for (const p of r.plugins) console.log(`plugins/${p.name}: ${p.before ? `${p.before} → ${p.version} (${p.level})` : `${p.version} (first release${p.newChangelog ? ', new CHANGELOG.md' : ''})`} from ${p.files.length} fragment(s)`)
  const tagged = Object.keys(r.modules)
  console.log(`${r.indexes.join(', ')}: the module and plugin indexes${tagged.length ? ` (entries for ${tagged.join(', ')})` : ''}`)
  console.log('/healthz and MCP serverInfo read the version from package.json (src/version.ts).')
  console.log('\nReview the diff, then run:\n')
  for (const c of r.commands) console.log(`  ${c}`)
  return 0
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  try { process.exitCode = main(process.argv) } catch (e) { console.error(`release: ${e.message}`); process.exitCode = 1 }
}
