// TES-758: which variables came from the .env file the CLI loaded at start (src/setup/load-env.ts), and from which
// file. The first-run wizard says where the setup token is: a variable of the environment, or the generated .env file.
// No side effects on import, so the routes can ask without loading a file themselves.
import { basename } from 'node:path'

let loaded: { file: string; keys: ReadonlySet<string> } | null = null

/** Called once by load-env.ts with what loadEnvFile() set (null: no file was read). */
export function rememberEnvFile(r: { file: string; keys: readonly string[] } | null): void {
  loaded = r ? { file: r.file, keys: new Set(r.keys) } : null
}

/** The file name (not the path) a variable was read from, or null when it came from the environment itself. */
export const envFileOf = (key: string): string | null => (loaded?.keys.has(key) ? basename(loaded.file) : null)
