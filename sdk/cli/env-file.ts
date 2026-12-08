// The .env file every `separe` command reads (the client CLI and the server; src/setup/env-file.ts adds the writer
// that `separe init` uses).
//  - loadEnvFile(): values from ./.env (or SEPARE_ENV_FILE) fill in variables the environment does not set already.
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseEnv } from 'node:util'

/** Where the .env file is: SEPARE_ENV_FILE (a path), or ./.env. `SEPARE_ENV_FILE=none` turns loading off. */
export function envFilePath(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): string | null {
  const v = env.SEPARE_ENV_FILE?.trim()
  if (v === 'none' || v === '0' || v === 'off') return null
  return resolve(cwd, v || '.env')
}

/**
 * Load the .env file into process.env without overriding variables that are already set (the real environment wins,
 * as with `node --env-file`). Returns the file and the keys it set, or null when there is no file.
 */
export function loadEnvFile(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): { file: string; keys: string[] } | null {
  const file = envFilePath(env, cwd)
  if (!file || !existsSync(file)) {
    if (env.SEPARE_ENV_FILE && file) console.warn(`[separe] SEPARE_ENV_FILE=${env.SEPARE_ENV_FILE}: no such file`)
    return null
  }
  let parsed: Record<string, string>
  try { parsed = parseEnv(readFileSync(file, 'utf8')) as Record<string, string> } catch (e) {
    console.warn(`[separe] cannot read ${file}: ${(e as Error).message}`)
    return null
  }
  const keys: string[] = []
  for (const [k, v] of Object.entries(parsed)) {
    if (env[k] === undefined) { env[k] = v; keys.push(k) }
  }
  return { file, keys }
}

/** Parse a .env file (missing file: empty object). */
export function readEnvFile(file: string): Record<string, string> {
  if (!existsSync(file)) return {}
  return parseEnv(readFileSync(file, 'utf8')) as Record<string, string>
}

/** TES-746: the files a CLI command looked in for its variables, in order (for the hints of a 401 or a missing URL); null before loadSiteEnvFiles(). */
let looked: string[] | null = null

/**
 * The variables of a website-side command (schema, typegen, documents, login, …), the same in both CLIs: ./.env.local,
 * then ./.env (the first value wins, like Next.js), or only SEPARE_ENV_FILE (`none` turns loading off). The
 * environment itself always wins. Server commands (serve, seed, backups, …) read only the .env (loadEnvFile).
 */
export function loadSiteEnvFiles(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): { file: string; keys: string[] } | null {
  const shown = (f: string) => (f.startsWith(`${cwd}/`) ? `./${f.slice(cwd.length + 1)}` : f)
  looked = []
  if (!env.SEPARE_ENV_FILE?.trim()) {
    const local = resolve(cwd, '.env.local')
    looked.push(shown(local))
    try { for (const [k, v] of Object.entries(readEnvFile(local))) env[k] ??= v } catch { /* unreadable: ignore, as .env */ }
  }
  const file = envFilePath(env, cwd)
  if (file) looked.push(shown(file))
  return loadEnvFile(env, cwd)
}

/** Where loadSiteEnvFiles() looked, for a hint: "the environment, ./.env.local and ./.env"; undefined when it did not run. */
export function envSources(): string | undefined {
  if (!looked) return undefined
  return looked.length ? `the environment, ${looked.join(' and ')}` : 'the environment'
}
