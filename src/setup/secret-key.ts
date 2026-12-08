// SEPARE_SECRET_KEY without configuration: when the variable is unset, the server reads the key from a file next to
// the data (`<dataDir>/secret.key`) or creates it on first start (32 random
// bytes, base64url, mode 0600), and sets process.env.SEPARE_SECRET_KEY from it before anything reads the variable
// (src/lib/secrets.ts, src/auth/crypto.ts, src/forms/secret.ts, …). The variable always wins over the file.
// One-shot CLI commands only read the file (adoptSecretKeyFile); the doctor check `secret_key` reports where the key
// comes from. Guide: docs/self-hosting/install-and-configure.md#the-secret-key.
import { existsSync, readFileSync, mkdirSync, chmodSync, openSync, closeSync, writeSync } from 'node:fs'
import { env as vars, processEnvironment, type Environment } from '../config.ts'
import { dirname, join, resolve } from 'node:path'
import { randomBytes } from 'node:crypto'

/** Where the generated key lives for a configuration. */
export function secretKeyFile(config: { dataDir: string; fileRoot?: string }): string {
  return config.fileRoot ? join(resolve(config.fileRoot), '.separe', 'secret.key') : join(config.dataDir, 'secret.key')
}

/** The key in a file, or null when the file is missing or empty. */
export function readSecretKeyFile(file: string): string | null {
  if (!existsSync(file)) return null
  const v = readFileSync(file, 'utf8').trim()
  return v || null
}

/** Create the key file (0600) unless it exists; returns the key and whether it was created. */
export function readOrCreateSecretKeyFile(file: string): { key: string; created: boolean } {
  const existing = readSecretKeyFile(file)
  if (existing) return { key: existing, created: false }
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const key = randomBytes(32).toString('base64url')
  let fd: number
  try { fd = openSync(file, existsSync(file) ? 'w' : 'wx', 0o600) } catch (e) {
    // Another process created it a moment ago: use theirs.
    const k = (e as NodeJS.ErrnoException).code === 'EEXIST' ? readSecretKeyFile(file) : null
    if (k) return { key: k, created: false }
    throw e
  }
  try { writeSync(fd, key + '\n') } finally { closeSync(fd) }
  try { chmodSync(file, 0o600) } catch { /* best effort */ }
  return { key, created: true }
}

export interface SecretKeySource { source: 'env' | 'file' | 'created'; file?: string }

/**
 * Server start: make sure process.env.SEPARE_SECRET_KEY is set. The variable wins; otherwise the key file is read,
 * or created (one log line says where).
 */
export function ensureSecretKey(config: { dataDir: string; fileRoot?: string }, env: Environment = processEnvironment(), log: (line: string) => void = (l) => console.log(l)): SecretKeySource {
  if (vars.secret('SEPARE_SECRET_KEY', env)) return { source: 'env' }
  const file = secretKeyFile(config)
  const r = readOrCreateSecretKeyFile(file)
  vars.set('SEPARE_SECRET_KEY', r.key, env)
  if (r.created) log(`  Secret key: generated ${file} (0600). Back it up, or set SEPARE_SECRET_KEY in production (separe doctor).`)
  return { source: r.created ? 'created' : 'file', file }
}

/** One-shot CLI commands: use the key file the server created, without creating one. */
export function adoptSecretKeyFile(config: { dataDir: string; fileRoot?: string }, env: Environment = processEnvironment()): boolean {
  if (vars.secret('SEPARE_SECRET_KEY', env)) return false
  const key = readSecretKeyFile(secretKeyFile(config))
  if (key) vars.set('SEPARE_SECRET_KEY', key, env)
  return !!key
}
