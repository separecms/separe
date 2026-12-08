#!/usr/bin/env node
// TES-419: the plugin version gate (scripts/gates.sh). Every plugin under plugins/<name>/ has one version source and
// a changelog, and a change to a plugin comes with a changelog fragment:
//
//   1. manifest.json exists, its "name" is the folder name and its "version" is semver; package.json (if any) has
//      the same version; index.js reads the version from the manifest instead of repeating it.
//   2. CHANGELOG.md has a "## [Unreleased]" heading and its newest version is the manifest version (a new plugin
//      without CHANGELOG.md needs a fragment; its first release writes the file).
//   3. Fragments (plugins/<name>/changes/*.md) use the Keep a Changelog sections and have at least one entry.
//   4. Files of plugins/<name>/ changed since the last release tag (`git describe --tags --abbrev=0`, or --since <ref>)
//      need a fragment in plugins/<name>/changes/. Files that do not ship behaviour are ignored: CHANGELOG.md,
//      changes/, README.md, CORE-NEEDS.md and tests (*.test.*, test/, tests/, __tests__/). A plugin already released
//      in this checkout (its manifest version is newer than at the tag and CHANGELOG.md has that version) passes.
//
//   node scripts/check-plugin-versions.mjs [--since <ref>] [--root <dir>]
// Exit code 1 lists each problem with the plugin and the fix. Docs: CONTRIBUTING.md#plugin-changelogs.
import { readFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { PLUGINS_DIR, pluginNames, fragmentFiles, parseFragment, latestVersion, compareVersions } from './release.mjs'

const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
const FIX = 'CONTRIBUTING.md#plugin-changelogs'

/** Paths inside a plugin folder that need no fragment when they change (relative to the folder, with "/"). */
export function ignoredPluginPath(rel) {
  return rel === 'CHANGELOG.md' || rel === 'README.md' || rel === 'CORE-NEEDS.md' || rel.startsWith('changes/') ||
    /(^|\/)(test|tests|__tests__)\//.test(rel) || /\.test\.[cm]?[jt]sx?$/.test(rel)
}

/** A hard-coded version in a plugin module's definition (`version: '1.0.0'`), which must come from manifest.json. */
export const HARD_CODED_VERSION = /^\s*version:\s*['"`]\d+\.\d+\.\d+[^'"`]*['"`]/m

const git = (root, args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })

/** The last release tag, or null (no git, no tags). */
export function lastReleaseTag(root) {
  try { return git(root, ['describe', '--tags', '--abbrev=0']).trim() || null } catch { return null }
}

/** Files under plugins/ that differ from `ref` (committed, staged, unstaged and untracked), with "/" separators. */
export function changedPluginFiles(root, ref) {
  const diff = git(root, ['diff', '--name-only', ref, '--', `${PLUGINS_DIR}/`]).split('\n')
  const untracked = git(root, ['ls-files', '--others', '--exclude-standard', '--', `${PLUGINS_DIR}/`]).split('\n')
  return [...new Set([...diff, ...untracked].map((f) => f.trim()).filter(Boolean))].sort()
}

function versionAt(root, ref, name) {
  try { return JSON.parse(git(root, ['show', `${ref}:${PLUGINS_DIR}/${name}/manifest.json`])).version ?? null } catch { return null }
}

/** Check every plugin. `since`: a git ref (default: the last release tag; false skips the changed-files check). */
export function checkPlugins(root, opts = {}) {
  const errors = []
  const notes = []
  const plugins = pluginNames(root)
  const info = new Map()
  for (const name of plugins) {
    const dir = join(root, PLUGINS_DIR, name)
    const rel = `${PLUGINS_DIR}/${name}`
    const err = (msg, fix) => errors.push({ plugin: name, message: `${rel}: ${msg}`, fix })
    const fragments = fragmentFiles(join(dir, 'changes'))
    let manifest = null
    if (!existsSync(join(dir, 'manifest.json'))) err('has no manifest.json', `Add ${rel}/manifest.json with "manifestVersion": 1, "name": "${name}", "version": "1.0.0", title, description and compatibility (docs/reference/plugin-catalog.md), and read the version from it in index.js`)
    else {
      try { manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) } catch (e) { err(`manifest.json is not valid JSON (${e.message})`, 'Fix the JSON') }
    }
    const version = typeof manifest?.version === 'string' ? manifest.version : null
    if (manifest) {
      if (manifest.name !== name) err(`manifest.json "name" is ${JSON.stringify(manifest.name)}, not the folder name "${name}"`, `Name the folder after the plugin, or set "name": "${name}"`)
      if (!version || !SEMVER.test(version)) err('manifest.json "version" is not a semantic version', 'Set "version": "x.y.z"')
    }
    if (existsSync(join(dir, 'package.json')) && version) {
      try {
        const pv = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version
        if (pv !== version) err(`package.json version ${pv} differs from manifest.json ${version}`, `Set "version": "${version}" in ${rel}/package.json (scripts/release.mjs keeps them in step)`)
      } catch (e) { err(`package.json is not valid JSON (${e.message})`, 'Fix the JSON') }
    }
    const entry = typeof manifest?.entry === 'string' ? manifest.entry : 'index.js'
    if (existsSync(join(dir, entry)) && HARD_CODED_VERSION.test(readFileSync(join(dir, entry), 'utf8'))) {
      err(`${entry} hard-codes the version`, `Read it from the manifest: const manifest = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8')), then version: manifest.version`)
    }
    for (const f of fragments) {
      const r = parseFragment(readFileSync(join(dir, 'changes', f), 'utf8'), `${rel}/changes/${f}`)
      for (const w of r.warnings) err(`fragment: ${w.replace(`${rel}/changes/`, 'changes/')}`, 'Use ### Added, ### Changed, ### Removed, ### Fixed or ### Security, with the entries under them')
      if (!Object.keys(r.sections).length) err(`changes/${f} has no entries`, 'Add a "### Added" (or Changed, Fixed, …) section with at least one "- " line, or delete the file')
    }
    const changelogPath = join(dir, 'CHANGELOG.md')
    const changelog = existsSync(changelogPath) ? readFileSync(changelogPath, 'utf8') : null
    const released = changelog ? latestVersion(changelog) : null
    if (!changelog) {
      if (!fragments.length) err('has no CHANGELOG.md', `Add ${rel}/CHANGELOG.md (Keep a Changelog, "## [Unreleased]" then "## [${version ?? '1.0.0'}] - <date>"), or for a new plugin a fragment in ${rel}/changes/ (the first release writes the changelog)`)
    } else {
      if (!/^## \[Unreleased\]/m.test(changelog)) err('CHANGELOG.md has no "## [Unreleased]" heading', 'Add "## [Unreleased]" above the newest version (scripts/release.mjs inserts the next version under it)')
      if (version && released && SEMVER.test(version)) {
        if (compareVersions(version, released) < 0) err(`manifest.json is at ${version}, below CHANGELOG.md's newest version ${released}`, `Set the manifest version to ${released}`)
        else if (compareVersions(version, released) > 0 && !fragments.length) err(`manifest.json is at ${version} but CHANGELOG.md's newest version is ${released}, and there is no fragment`, `Do not bump plugin versions by hand: set it back to ${released} and add a fragment in ${rel}/changes/; scripts/release.mjs bumps it`)
      } else if (version && !released && !fragments.length) err('CHANGELOG.md has no released version and there is no fragment', `Add "## [${version}] - <date>" with the plugin's first entries, or a fragment in ${rel}/changes/`)
    }
    info.set(name, { fragments: fragments.length, version, released })
  }

  // 4. Changed since the last release without a fragment.
  if (opts.since !== false) {
    const ref = opts.since ?? lastReleaseTag(root)
    if (!ref) notes.push('no release tag found: the changed-files check is skipped')
    else {
      let changed = null
      try { changed = changedPluginFiles(root, ref) } catch (e) { notes.push(`git diff against ${ref} failed (${e.message.split('\n')[0]}): the changed-files check is skipped`) }
      const byPlugin = new Map()
      for (const f of changed ?? []) {
        const [, name, ...rest] = f.split('/')
        const inner = rest.join('/')
        if (!name || !rest.length || !info.has(name) || ignoredPluginPath(inner)) continue
        if (!byPlugin.has(name)) byPlugin.set(name, [])
        byPlugin.get(name).push(inner)
      }
      for (const [name, files] of byPlugin) {
        const i = info.get(name)
        if (i.fragments) continue
        const at = versionAt(root, ref, name)
        if (i.version && i.released === i.version && at && SEMVER.test(at) && compareVersions(i.version, at) > 0) continue // released in this checkout
        // A first release in this checkout: the plugin (or its manifest) did not exist at the tag, and release.mjs has just
        // written CHANGELOG.md at the manifest version (between `release.mjs` and the release commit's tag).
        if (i.version && i.released === i.version && !at) continue
        const rel = `${PLUGINS_DIR}/${name}`
        errors.push({
          plugin: name,
          message: `${rel}: ${files.length} file${files.length === 1 ? '' : 's'} changed since ${ref} (${files.slice(0, 5).join(', ')}${files.length > 5 ? ', …' : ''}) but ${rel}/changes/ has no fragment`,
          fix: `Add ${rel}/changes/<topic>.md with "### Added", "### Changed", "### Removed" or "### Fixed"; scripts/release.mjs turns it into the plugin's next version`,
        })
      }
      notes.push(`changed-files check against ${ref}`)
    }
  }
  return { plugins, errors, notes }
}

function main(argv) {
  const args = argv.slice(2)
  const flag = (n) => { const i = args.indexOf(n); if (i < 0) return undefined; const v = args[i + 1]; args.splice(i, 2); return v }
  const root = resolve(flag('--root') ?? join(import.meta.dirname, '..'))
  const since = flag('--since')
  const r = checkPlugins(root, { since })
  for (const n of r.notes) console.log(`note: ${n}`)
  if (!r.errors.length) { console.log(`plugin versions: ${r.plugins.length} plugins ok`); return 0 }
  for (const e of r.errors) console.error(`${e.message}\n  fix: ${e.fix}`)
  console.error(`\n${r.errors.length} problem${r.errors.length === 1 ? '' : 's'} in ${new Set(r.errors.map((e) => e.plugin)).size} plugin(s); see ${FIX}`)
  return 1
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  try { process.exitCode = main(process.argv) } catch (e) { console.error(`check-plugin-versions: ${e.message}`); process.exitCode = 1 }
}
