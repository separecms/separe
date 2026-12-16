// 0.18: built-in plugins. First-party plugins that ship with the server (in `plugins/<name>/`) and load without a
// separe.config entry, enabled by default in every project. Sanity ships Structure and Vision inside the `sanity`
// package the same way. They use only the public plugin API, so they double as reference plugins for authors.
//
// Instance control (docs/extending/plugins.md#built-in-plugins):
//   - Server admin › Modules & plugins turns a built-in off for the whole instance (no routes, tools, hooks or schema types anywhere)
//   - config entry { use: 'builtin:geo', options, enabled }   instance options, and the default for projects
//   - a config entry for another plugin with the same name replaces the built-in
// Projects turn a built-in off or configure it like any plugin (Settings › Modules & plugins, PATCH /v1/projects/:pid/plugins and the settings pages).
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { PluginEntry } from '../../sdk/schema.js'

export interface BuiltinPlugin { name: string; /** Absolute path of the plugin module (default export: the plugin). */ module: string }

export const BUILTIN_PREFIX = 'builtin:'

const at = (rel: string) => fileURLToPath(new URL(rel, import.meta.url))

/** The built-in plugins, in load order. */
export const BUILTIN_PLUGINS: readonly BuiltinPlugin[] = [
  { name: 'seo', module: at('../../plugins/seo/index.js') },
  { name: 'geo', module: at('../../plugins/geo/index.js') },
  // 0.44 (TES-414): Share images, off in every project until turned on (manifest defaultEnabled: false).
  { name: 'og', module: at('../../plugins/og/index.js') },
  // TES-727: navigation menus, off in every project until turned on (manifest defaultEnabled: false).
  { name: 'menus', module: at('../../plugins/menus/index.js') },
]

/** The folder of the plugins that ship with the server (`plugins/` in the Separe checkout or package). */
export const BUNDLED_DIR = at('../../plugins/')

/**
 * 0.18 (TES-323), 0.21 (WS-W): first-party plugins that ship in `plugins/` but are not built in. They load from a config
 * entry, or an instance admin installs them in Server admin › Modules & plugins (src/plugins/install.ts) without a restart. Discovered
 * from `plugins/<name>/manifest.json` with `firstParty: true` and no `builtin: true`.
 */
export const OPTIONAL_FIRST_PARTY: readonly BuiltinPlugin[] = discoverBundled()

function discoverBundled(): BuiltinPlugin[] {
  const out: BuiltinPlugin[] = []
  let dirs: string[] = []
  try { dirs = readdirSync(BUNDLED_DIR).sort() } catch { return out }
  for (const d of dirs) {
    const file = join(BUNDLED_DIR, d, 'manifest.json')
    if (!existsSync(file)) continue
    try {
      const m = JSON.parse(readFileSync(file, 'utf8')) as { name?: unknown; firstParty?: unknown; builtin?: unknown; entry?: unknown }
      if (m.firstParty !== true || m.builtin === true || typeof m.name !== 'string' || BUILTIN_PLUGINS.some((b) => b.name === m.name)) continue
      const module = resolve(BUNDLED_DIR, d, typeof m.entry === 'string' ? m.entry : 'index.js')
      if (module.startsWith(join(BUNDLED_DIR, d) + sep) && existsSync(module)) out.push({ name: m.name, module })
    } catch { /* an unreadable manifest: not offered */ }
  }
  return out
}

/** The bundled optional plugin of that name (Server admin › Modules & plugins › Install), if any. */
export const bundledPlugin = (name: string) => OPTIONAL_FIRST_PARTY.find((b) => b.name === name)

/** Is a module path one of the plugins that ship with the server (built in or optional)? */
export const isBundledModule = (path: string | undefined) => !!path && resolve(path).startsWith(BUNDLED_DIR)

/** The built-in a config entry names with `builtin:<name>` (as a string or as `use`), if any. */
export function builtinName(entry: PluginEntry): string | undefined {
  const use = typeof entry === 'string' ? entry : entry && typeof entry === 'object' && 'use' in entry ? entry.use : undefined
  return typeof use === 'string' && use.startsWith(BUILTIN_PREFIX) ? use.slice(BUILTIN_PREFIX.length) : undefined
}

/** Rewrite a `builtin:<name>` entry to the built-in's module path; other entries pass through unchanged. */
export function expandBuiltin(entry: PluginEntry): PluginEntry {
  const name = builtinName(entry)
  if (name === undefined) return entry
  const b = BUILTIN_PLUGINS.find((x) => x.name === name)
  if (!b) throw new Error(`Unknown built-in plugin "${name}" (built-ins: ${BUILTIN_PLUGINS.map((x) => x.name).join(', ')})`)
  return typeof entry === 'string' ? b.module : { ...(entry as Exclude<PluginEntry, string>), use: b.module } as PluginEntry
}

/** `builtin:<name>` entries for the built-ins that are not loaded yet (a config entry of that name wins). */
export function builtinEntries(loaded: Set<string>): string[] {
  return BUILTIN_PLUGINS.filter((b) => !loaded.has(b.name)).map((b) => `${BUILTIN_PREFIX}${b.name}`)
}
