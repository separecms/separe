// WS-O (onboarding): the .env file `separe init` writes and every `separe` command reads.
//  - loadEnvFile(): values from ./.env (or SEPARE_ENV_FILE) fill in variables the environment does not set already.
//  - renderEnv(): a commented .env from grouped entries; writeEnvFile(): mode 0600, never overwrites without force,
//    backs up an existing file first.
// Guide: docs/self-hosting/install-and-configure.md#the-env-file.
import { existsSync, readFileSync, writeFileSync, chmodSync, copyFileSync, statSync, lstatSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { SepareError } from '../lib/errors.ts'
import { invokedName } from '../cli/invoked.ts'

// Reading is shared with the client CLI (sdk/cli/env-file.ts).
import { envFilePath, loadEnvFile, readEnvFile } from '../../sdk/cli/env-file.ts'
export { envFilePath, loadEnvFile, readEnvFile }

export interface EnvEntry { key: string; value: string; comment?: string }
export interface EnvGroup { title: string; entries: EnvEntry[] }

/**
 * Quote a value when it needs it (spaces, #, quotes). The same file is read by Node (`parseEnv`), Docker Compose and
 * systemd (EnvironmentFile), which agree only on single quotes (taken literally) and on double quotes around text
 * without `\`, `"`, `$` or a backtick. Values that fit neither (a newline, or `'` together with one of those) are
 * refused instead of being written in a form one of the readers would change.
 */
export function quoteEnv(value: string, key = 'value'): string {
  if (value === '') return ''
  if (/^[A-Za-z0-9_./:@,+=%-]+$/.test(value)) return value
  const unsafe = /[\r\n\0]/.test(value) || (value.includes("'") && /["\\$`]/.test(value))
  if (unsafe) {
    throw new SepareError(400, 'init_invalid_config', `${key} cannot be written to .env unchanged: it contains a line break, or a single quote together with ", \\, $ or a backtick`, {
      hint: 'Use a value without line breaks, and without a single quote when it also has ", \\, $ or `; for passwords, generate one without quotes',
    })
  }
  if (!value.includes("'")) return `'${value}'`
  return `"${value}"`
}

/** A .env file with a header and one commented block per group. */
export function renderEnv(groups: EnvGroup[], header: string[]): string {
  const out: string[] = header.map((l) => `# ${l}`.trimEnd())
  for (const g of groups) {
    if (!g.entries.length) continue
    out.push('', `# ---- ${g.title}`)
    for (const e of g.entries) {
      if (e.comment) out.push(`# ${e.comment}`)
      out.push(`${e.key}=${quoteEnv(e.value, e.key)}`)
    }
  }
  return out.join('\n') + '\n'
}

export interface WriteResult { path: string; backup: string | null; mode: string }

/**
 * Write a secrets file with mode 0600. An existing file is never replaced unless `force`; with force it is copied to
 * <file>.bak-<timestamp> (also 0600) first. Throws `{ code: 'env_exists' }` when it exists and force is off.
 */
export function writeSecretFile(path: string, content: string, opts: { force?: boolean; now?: Date } = {}): WriteResult {
  let backup: string | null = null
  // lstat, not exists: a dangling symlink at the path must not make us write the secrets wherever it points.
  let present: ReturnType<typeof lstatSync> | null = null
  try { present = lstatSync(path) } catch { /* not there */ }
  if (present) {
    if (!opts.force) throw Object.assign(new Error(`${path} exists`), { code: 'env_exists' })
    if (present.isFile()) {
      const stamp = (opts.now ?? new Date()).toISOString().replace(/[-:]/g, '').replace(/\..+$/, '')
      backup = `${path}.bak-${stamp}`
      copyFileSync(path, backup)
      try { chmodSync(backup, 0o600) } catch { /* best effort */ }
    }
    // Replace, never write through: the new file is created 0600 (a link or a looser mode of the old one is not kept).
    unlinkSync(path)
  }
  writeFileSync(path, content, { mode: 0o600, flag: 'wx' })
  try { chmodSync(path, 0o600) } catch { /* best effort (Windows) */ }
  return { path, backup, mode: modeOf(path) }
}

/** The permission bits of a file as an octal string ("600"). */
export function modeOf(path: string): string {
  try { return (statSync(path).mode & 0o777).toString(8) } catch { return '' }
}

/** Lines Separe needs in a project's .gitignore (secrets, data, backups). */
export const GITIGNORE_LINES = ['.env', '.env.*', '!.env.example', 'data/', 'data.bak*/']

/**
 * Add the missing lines to <dir>/.gitignore (created when absent). Returns the lines added. Lines already present
 * (exactly) are left alone; nothing is removed.
 */
export function ensureGitignore(dir: string, lines = GITIGNORE_LINES, opts: { dryRun?: boolean } = {}): string[] {
  const file = join(dir, '.gitignore')
  const current = existsSync(file) ? readFileSync(file, 'utf8') : ''
  const have = new Set(current.split(/\r?\n/).map((l) => l.trim()))
  const missing = lines.filter((l) => !have.has(l))
  if (missing.length && !opts.dryRun) {
    const block = `${current && !current.endsWith('\n') ? '\n' : ''}${current ? '\n' : ''}# Separe (${invokedName()} init): secrets and local data\n${missing.join('\n')}\n`
    writeFileSync(file, current + block)
  }
  return missing
}

