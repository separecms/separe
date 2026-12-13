// Config as code (TES-001): find and load separe.config.{ts,mts,mjs,js,json}. Shared by the client CLI (schema
// diff/deploy/pull, typegen, the plugins part of deploy) and the server, which adds plugin resolution (src/plugins/config.ts).
import { existsSync, readFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { defineSchema } from '../schema.js'
import type { SepareConfig } from '../schema.js'
import { isObj } from './json.ts'

export const CONFIG_FILES = ['separe.config.ts', 'separe.config.mts', 'separe.config.mjs', 'separe.config.js', 'separe.config.json']

export interface LoadedConfig { file: string; dir: string; config: SepareConfig }

/** First config file in `dir` (code configs win over separe.config.json). */
export function findConfig(dir: string): string | undefined {
  for (const f of CONFIG_FILES) {
    const p = join(dir, f)
    if (existsSync(p)) return p
  }
  return undefined
}

/** The nearest package.json from `dir` upwards and its "type": Node loads .ts and .js files as ES modules only under "module". */
export function packageScope(dir: string): { file: string; type?: string } | null {
  for (let d = resolve(dir); ; d = dirname(d)) {
    const file = join(d, 'package.json')
    if (existsSync(file)) {
      try {
        const type = (JSON.parse(readFileSync(file, 'utf8')) as { type?: unknown }).type
        return typeof type === 'string' ? { file, type } : { file }
      } catch { return { file } }
    }
    if (dirname(d) === d) return null
  }
}

/**
 * The name of a new config file in `dir`: separe.config.ts where Node loads .ts as an ES module (a "type": "module"
 * package, or no package.json at all), else separe.config.mts, which is an ES module in any package (`npm init -y`
 * writes "type": "commonjs").
 */
export function configFileName(dir: string): string {
  const scope = packageScope(dir)
  return scope && scope.type !== 'module' ? 'separe.config.mts' : 'separe.config.ts'
}

/**
 * Why an ES module failed to load as CommonJS: `file` uses import/export, but its package.json scope is not
 * "type": "module". Undefined for every other error.
 */
export function moduleScopeProblem(e: unknown, file: string): { message: string; hint: string } | undefined {
  if (!(e instanceof SyntaxError) || !/\.(ts|js)$/.test(file)) return undefined
  if (!/Cannot use import statement outside a module|Unexpected token 'export'|import\.meta' outside a module/.test(e.message)) return undefined
  const scope = packageScope(dirname(file))
  const why = scope ? `${scope.file} ${scope.type ? `sets "type": "${scope.type}"` : 'has no "type": "module"'}` : 'no package.json makes it an ES module'
  const renamed = basename(file).replace(/\.(ts|js)$/, '.m$1')
  return {
    message: `${basename(file)} uses import/export, but Node loads it as CommonJS: ${why}`,
    hint: `Rename it to ${renamed} (an ES module in any package), or set "type": "module" in ${scope ? scope.file : 'a package.json next to it'} (npm pkg set type=module)`,
  }
}

export class ConfigError extends Error {
  /** TES-300: a stable code and a next step, so the CLI and `separe serve` print them instead of a stack. */
  code = 'config_error'
  hint?: string
  /** TES-323: the plugin's name when the manifest told it (catalog entries of plugins that failed to load). */
  pluginName?: string
  constructor(message: string, hint?: string) { super(message); this.name = 'ConfigError'; this.hint = hint }
}

/** TES-300: the next step for an error thrown while importing a config, schema or plugin module. */
export function importHint(e: unknown, file: string): string | undefined {
  const err = e as { code?: string; message?: string }
  if (err?.code === 'ERR_MODULE_NOT_FOUND') {
    const pkg = /Cannot find (?:package|module) '([^']+)'/.exec(err.message ?? '')?.[1]
    const bare = pkg && !pkg.startsWith('.') && !pkg.startsWith('/') && !pkg.startsWith('file:')
    const name = bare ? pkg.split('/').slice(0, pkg.startsWith('@') ? 2 : 1).join('/') : undefined
    // TES-323, AA (0.21): `separe` is the client package (the SDK and separe/schema). Until it is on npm, install the
    // tarball that scripts/pack.mjs builds.
    if (name === 'separe') {
      return `Install the separe package where ${basename(file)} lives: cd ${dirname(file)} && npm install separe ` +
        `(before it is on npm: npm install /path/to/separe-<version>.tgz, built by node scripts/pack.mjs in a Separe checkout). ` +
        `Plain objects work without it: export default { plugins: [...] }. docs/extending/plugins/write-a-plugin.md#importing-separeschema`
    }
    return name
      ? `Install the package where ${basename(file)} lives: cd ${dirname(file)} && npm install ${name}`
      : `Check the import path in ${file}`
  }
  const scope = moduleScopeProblem(e, file)
  if (scope) return scope.hint
  if (err?.code === 'ERR_UNKNOWN_FILE_EXTENSION') return `Use .ts, .mts, .mjs, .js or .json for ${file}`
  if (e instanceof SyntaxError) return `Fix the syntax error in ${file}`
  return undefined
}

/** Load a config file. Code configs may export the config as default, as `config`, or as a (async) function returning it. */
export async function loadConfigFile(file: string, opts: { fresh?: boolean; /** TES-360: false skips checking `schema` (the hosted server reads only `plugins`) */ checkSchema?: boolean } = {}): Promise<LoadedConfig> {
  const abs = resolve(file)
  if (!existsSync(abs)) throw new ConfigError(`Config file not found: ${abs}`)
  let config: unknown
  try {
    if (abs.endsWith('.json')) config = JSON.parse(readFileSync(abs, 'utf8'))
    else {
      const mod = await import(pathToFileURL(abs).href + (opts.fresh ? `?t=${Date.now()}` : ''))
      config = mod.default ?? mod.config ?? mod
      if (typeof config === 'function') config = await (config as () => unknown)()
    }
  } catch (e) {
    const scope = moduleScopeProblem(e, abs)
    throw new ConfigError(`Could not load ${abs}: ${scope ? scope.message : (e as Error).message}`, importHint(e, abs))
  }
  if (!isObj(config)) throw new ConfigError(`${abs} must export an object (use defineConfig from 'separe/schema')`)
  const c = config as SepareConfig
  if (c.schema !== undefined && opts.checkSchema !== false) {
    try { c.schema = defineSchema(c.schema) } catch (e) { throw new ConfigError(`${abs}: ${(e as Error).message}`) }
  }
  if (c.plugins !== undefined && !Array.isArray(c.plugins)) throw new ConfigError(`${abs}: "plugins" must be an array`)
  return { file: abs, dir: dirname(abs), config: c }
}
