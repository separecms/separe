// Config as code (TES-001): resolve the plugin entries of separe.config.{ts,mts,mjs,js,json}. Finding and loading the
// file is shared with the client CLI (sdk/cli/config.ts); the server adds plugins, manifests and compatibility here.
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { env as vars, processEnvironment } from '../config.ts'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { definePlugin } from '../../sdk/schema.js'
import type { PluginEntry, SeparePlugin } from '../../sdk/schema.js'
import { isObj, type Obj } from '../lib/json.ts'
import { compatibilityProblems, findManifestFor, manifestFromDefinition } from './manifest.ts' // 0.18 (TES-323)
import { CONFIG_FILES, ConfigError, findConfig, importHint, loadConfigFile, type LoadedConfig } from '../../sdk/cli/config.ts'
export { CONFIG_FILES, ConfigError, findConfig, importHint, loadConfigFile, type LoadedConfig }

export interface ResolvedEntry {
  plugin: SeparePlugin<any>; source: string; options: Obj; enabled: boolean; modulePath?: string; /** TES-244: operator override of plugin.includePrivate */ includePrivate?: boolean
  /** 0.18 (TES-323): the plugin's manifest (definition, package.json `separe.manifest` or manifest.json next to the module). */
  manifest?: Obj
  manifestFile?: string
  /** Whether the config entry set `enabled` (otherwise the manifest's `defaultEnabled` decides the project default). */
  enabledExplicit?: boolean
  /** TES-892: the project default of the plugin's parts, `{ "<part>": true | false }`. */
  parts?: Obj
}

/** Turn one `plugins: [...]` entry into a validated plugin. Module specifiers resolve relative to `baseDir`. */
export async function resolvePluginEntry(entry: PluginEntry, baseDir: string): Promise<ResolvedEntry> {
  let use: unknown = entry
  let options: Obj = {}
  let enabled = true
  let enabledExplicit = false
  let includePrivate: boolean | undefined
  let parts: Obj | undefined
  if (isObj(entry) && 'use' in entry) {
    const ip = (entry as { includePrivate?: unknown }).includePrivate
    if (ip !== undefined && typeof ip !== 'boolean') throw new ConfigError('Plugin entry "includePrivate" must be true or false')
    includePrivate = ip as boolean | undefined
    use = entry.use
    if (entry.options !== undefined && !isObj(entry.options)) throw new ConfigError('Plugin entry "options" must be an object')
    options = (entry.options as Obj) ?? {}
    const pt = (entry as { parts?: unknown }).parts
    if (pt !== undefined && !isObj(pt)) throw new ConfigError('Plugin entry "parts" must be an object like { "<part>": false }')
    parts = pt as Obj | undefined
    if (entry.enabled !== undefined) { enabled = entry.enabled !== false; enabledExplicit = true }
  }
  let source = 'inline'
  let modulePath: string | undefined
  let manifest: Obj | undefined
  let manifestFile: string | undefined
  if (typeof use === 'string') {
    source = use
    modulePath = resolveSpecifier(use, baseDir)
    // TES-323: an incompatible plugin is refused from its manifest, before any of its code runs.
    let found: ReturnType<typeof findManifestFor> = null
    try { found = findManifestFor(modulePath) } catch (e) { throw new ConfigError(`Plugin "${use}": invalid manifest: ${(e as Error).message}`) }
    if (found) {
      const problems = compatibilityProblems(found.manifest)
      if (problems.length) {
        const err = new ConfigError(`Plugin "${use}" is not compatible: ${problems.join('; ')}`, 'Install a version of the plugin made for this Separe version, or upgrade Separe')
        if (typeof found.manifest.name === 'string') err.pluginName = found.manifest.name
        throw err
      }
    }
    let mod: Record<string, unknown>
    try { mod = await import(pathToFileURL(modulePath).href) } catch (e) { throw new ConfigError(`Cannot import plugin "${use}": ${(e as Error).message}`, importHint(e, modulePath)) }
    use = mod.default ?? mod.plugin
    if (typeof use === 'function') use = await (use as (o: Obj) => unknown)(options)
    if (found) { manifest = found.manifest; manifestFile = found.file }
    else if (isObj(mod.manifest)) manifest = mod.manifest as Obj
  }
  if (!isObj(use)) throw new ConfigError(`Plugin entry ${source === 'inline' ? '' : `"${source}" `}is not a plugin object (export default definePlugin({...}))`)
  let plugin: SeparePlugin<any>
  try { plugin = definePlugin(use as any) } catch (e) { throw new ConfigError((e as Error).message) }
  if (source === 'inline') source = `inline:${plugin.name}`
  // A manifest on the definition wins over the file next to the module.
  if ((plugin as { manifest?: unknown }).manifest !== undefined) {
    try {
      const m = manifestFromDefinition((plugin as { manifest?: unknown }).manifest, modulePath ? dirname(modulePath) : baseDir)
      if (m) { manifest = m.manifest; manifestFile = m.file }
    } catch (e) { throw new ConfigError(`${plugin.name}: invalid manifest: ${(e as Error).message}`) }
  }
  return { plugin, source, options, enabled, enabledExplicit, modulePath, includePrivate, manifest, manifestFile, parts }
}

function resolveSpecifier(spec: string, baseDir: string): string {
  if (spec.startsWith('file:')) return new URL(spec).pathname
  if (isAbsolute(spec)) return spec
  if (spec.startsWith('.')) return resolve(baseDir, spec)
  // Bare package name: resolve from the config's directory (its node_modules), then from Separe's own.
  for (const from of [join(baseDir, 'noop.js'), import.meta.filename]) {
    try { return createRequire(from).resolve(spec) } catch { /* try next */ }
  }
  throw new ConfigError(`Cannot find plugin package "${spec}"`, `Install it next to the config: cd ${baseDir} && npm install ${spec}`)
}

/** Config file for the server: SEPARE_CONFIG, else ./separe.config.* in the working directory. */
export function serverConfigPath(opts: { env?: NodeJS.ProcessEnv; cwd?: string } = {}): string | undefined {
  const file = vars.raw('SEPARE_CONFIG', opts.env ?? processEnvironment())
  if (file) return resolve(file)
  return findConfig(resolve(opts.cwd ?? process.cwd()))
}
