#!/usr/bin/env node
// TES-753: the machine-readable indexes of the modules and the first-party plugins, in the shape a plugin registry
// would serve (TES-329), for the website's module and plugin pages (separe-web scripts/sync-docs.mjs) and a future
// marketplace. Format: docs/reference/module-and-plugin-indexes.md.
//
//   docs/releases/modules.json   every module of src/modules.ts (title, summary, description, what stops while it is
//                                off, category, docs, requires, default) with its changelog: the summary bullets of the
//                                fragments tagged `Module: <name>`, per release, newest first
//   docs/releases/plugins.json   every plugin in plugins/<name>/ with a manifest.json: the catalog fields of the
//                                manifest (src/plugins/catalog.ts fromManifest), the icon, what it adds and its
//                                CHANGELOG.md as entries
//
// scripts/release.mjs writes both at each release (with the release's version, date and module entries). Between
// releases they describe the last release; run this script to see the working tree:
//
//   node scripts/modules-index.mjs                 rewrite both files in docs/releases/ (the module history is kept)
//   node scripts/modules-index.mjs --out <dir>     write modules.json and plugins.json to <dir> instead
//
// No dependencies. The module history lives only in docs/releases/modules.json: the fragments are deleted at release.
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { MODULES, MODULE_INFO, MODULE_CATEGORIES, DEFAULT_ON } from '../src/modules.ts'
import { fromManifest, pluginKinds } from '../src/plugins/catalog.ts'
import { resolvePluginIcon } from '../src/plugins/icon.ts'
import { parseChangelog } from '../src/plugins/changelog.ts'

/** The format of both files; a change that removes or renames a field raises it. */
export const INDEX_FORMAT = 1
export const MODULES_INDEX = 'docs/releases/modules.json'
export const PLUGINS_INDEX = 'docs/releases/plugins.json'
/** Where the docs are published (a docs path `guides/forms` is `${DOCS_URL}/guides/forms`). */
export const DOCS_URL = 'https://separe.dev/docs'

const fileReader = (root) => (rel) => {
  const p = join(root, rel)
  return existsSync(p) && statSync(p).isFile() ? readFileSync(p, 'utf8') : null
}

/** A docs path without `.md` (`guides/forms`, as MODULE_INFO and a manifest's `about.guide` write it) → the page's file and URL. */
export function docsLink(read, docs) {
  if (typeof docs !== 'string' || !docs) return null
  const [page, anchor] = docs.split('#')
  const clean = page.replace(/^\/+|\/+$/g, '').replace(/\.md$/, '')
  const path = [`docs/${clean}.md`, `docs/${clean}/README.md`].find((p) => read(p) != null) ?? null
  return { page: clean, path, url: `${DOCS_URL}/${clean}${anchor ? `#${anchor}` : ''}` }
}

/**
 * The modules index. `previous` is the index written at the last release (its changelogs are kept); `release`, when
 * given, is this release's module entries: `{ version, date, notes, modules: { <name>: [{ kind, text }] } }`.
 */
export function modulesIndex({ version, date, read, previous = null, release = null }) {
  const history = new Map((Array.isArray(previous?.modules) ? previous.modules : []).map((m) => [m.name, Array.isArray(m.changelog) ? m.changelog : []]))
  return {
    format: INDEX_FORMAT,
    kind: 'modules',
    version,
    date,
    categories: MODULE_CATEGORIES.map((c) => ({ id: c.id, title: c.title, description: c.description })),
    modules: WHOLE_MODULES.map((name) => {
      const i = MODULE_INFO[name]
      const past = (history.get(name) ?? []).filter((e) => e.version !== release?.version)
      const now = release?.modules?.[name]?.length ? [{ version: release.version, date: release.date, notes: release.notes, entries: release.modules[name] }] : []
      return {
        name,
        title: i.title,
        summary: i.summary,
        description: i.description,
        whenOff: i.whenOff,
        offSummary: i.offSummary,
        category: i.category,
        requires: i.requires ?? [],
        defaultOn: DEFAULT_ON.includes(name),
        // Fields of format 1 the website reads: every module has all three levels and its switch on the Modules page (TES-888).
        instanceOnly: false,
        manage: null,
        docs: docsLink(read, i.docs),
        // TES-891: the parts of the module, each with a switch in it (workspace).
        ...(MODULES.some((m) => MODULE_INFO[m].partOf === name) ? { parts: MODULES.filter((m) => MODULE_INFO[m].partOf === name).map((m) => part(m, read)) } : {}),
        changelog: [...now, ...past],
      }
    }),
  }
}

/** The modules without their parts: what the index lists and a fragment's `Module:` tag names. */
export const WHOLE_MODULES = MODULES.filter((m) => !MODULE_INFO[m].partOf)

function part(name, read) {
  const i = MODULE_INFO[name]
  return { name, title: i.title, summary: i.summary, description: i.description, whenOff: i.whenOff, offSummary: i.offSummary, defaultOn: DEFAULT_ON.includes(name), docs: docsLink(read, i.docs) }
}

/** The plugin folders under plugins/ that have a manifest.json, sorted. */
export function indexedPlugins(root) {
  const dir = join(root, 'plugins')
  if (!existsSync(dir)) return []
  return readdirSync(dir).filter((d) => !d.startsWith('.') && existsSync(join(dir, d, 'manifest.json'))).sort()
}

/** One plugin as the index lists it: the catalog's manifest fields plus what a registry page needs. */
export function pluginEntry(root, name, read) {
  const rel = `plugins/${name}`
  const text = read(`${rel}/manifest.json`)
  let m
  try { m = JSON.parse(text) } catch (e) { throw new Error(`${rel}/manifest.json is not valid JSON (${e.message})`) }
  const { manifest: _hasManifest, ...base } = fromManifest(m, { name })
  const icon = resolvePluginIcon(m.icon, join(root, rel))
  const changelog = read(`${rel}/CHANGELOG.md`)
  const builtin = m.builtin === true
  return {
    ...base,
    icon: icon.icon,
    iconUrl: icon.iconUrl,
    origin: builtin ? 'builtin' : 'bundled',
    builtin,
    defaultEnabled: m.defaultEnabled !== false,
    permissionPurposes: m.permissions && typeof m.permissions === 'object' && !Array.isArray(m.permissions) ? m.permissions : {},
    provides: m.provides && typeof m.provides === 'object' ? m.provides : {},
    kinds: pluginKinds({ category: base.category, provides: m.provides ?? {}, extensionPoints: base.extensionPoints }),
    about: m.about && typeof m.about === 'object' ? m.about : null,
    guide: docsLink(read, m.about?.guide),
    source: rel,
    readme: read(`${rel}/README.md`) != null,
    changelog: changelog ? parseChangelog(changelog).entries.filter((e) => e.version !== 'Unreleased') : [],
  }
}

/** The plugins index: every plugin in plugins/ with a manifest. */
export function pluginsIndex(root, { version, date, read }) {
  return { format: INDEX_FORMAT, kind: 'plugins', version, date, plugins: indexedPlugins(root).map((n) => pluginEntry(root, n, read)) }
}

const json = (v) => JSON.stringify(v, null, 2) + '\n'

/**
 * Both indexes as files to write: `[{ path, text }]`. `read` overlays files a release is about to write (a plugin's new
 * CHANGELOG.md and manifest.json); `release` adds this release's module entries (see modulesIndex).
 */
export function buildIndexes(root, { version, date, read = fileReader(root), release = null, dir = 'docs/releases' } = {}) {
  const prevText = read(MODULES_INDEX)
  let previous = null
  if (prevText) { try { previous = JSON.parse(prevText) } catch (e) { throw new Error(`${MODULES_INDEX} is not valid JSON (${e.message}); restore it from git, it holds the module changelogs`) } }
  return [
    { path: `${dir}/modules.json`, text: json(modulesIndex({ version, date, read, previous, release })) },
    { path: `${dir}/plugins.json`, text: json(pluginsIndex(root, { version, date, read })) },
  ]
}

function main(argv) {
  const args = argv.slice(2)
  const flag = (n) => { const i = args.indexOf(n); return i < 0 ? undefined : args[i + 1] }
  if (args.includes('--help')) { console.log('Usage: node scripts/modules-index.mjs [--out <dir>] [--root <separe checkout>]'); return 0 }
  const root = resolve(flag('--root') ?? join(import.meta.dirname, '..'))
  const out = flag('--out')
  const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
  const files = buildIndexes(root, { version, date: new Date().toISOString().slice(0, 10) })
  for (const f of files) {
    const target = out ? join(resolve(out), f.path.split('/').pop()) : join(root, f.path)
    mkdirSync(join(target, '..'), { recursive: true })
    writeFileSync(target, f.text)
    console.log(`${target}: ${JSON.parse(f.text)[f.path.endsWith('modules.json') ? 'modules' : 'plugins'].length} entries`)
  }
  return 0
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  try { process.exitCode = main(process.argv) } catch (e) { console.error(`modules-index: ${e.message}`); process.exitCode = 1 }
}
