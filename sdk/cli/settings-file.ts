// SPDX-License-Identifier: MIT

// TES-535: project settings as code. One reviewable JSON file with a project's settings, plugin options, custom roles
// and webhooks (TES-531: also form settings, AI settings, data retention and shared saved views), never a secret: pull
// it from one project, keep it in a repository, review it, and deploy it to the same or another project (an agency
// reusing one client's setup). TES-818: the settings part of `separe deploy` (./deploy.ts) and `separe pull settings`.
// Over HTTP (GET and PUT /v1/projects/:projectId/settings-file, an admin token), or, in the server CLI without --url,
// in-process on this machine's data directory as the instance admin (the same routes and checks).
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { CliError, plural } from './tty.ts'
import type { CliApi } from './remote.ts'
import type { LoadedConfig } from './config.ts'

export const DEFAULT_SETTINGS_FILE = 'separe.settings.json'

export interface SettingsChange { section: string; path: string; action: 'set' | 'clear' | 'create' | 'update'; from?: unknown; to?: unknown }
export interface SettingsResult { dryRun: boolean; project: { id: string; name: string }; changed: boolean; changes: SettingsChange[]; applied: string[]; warnings: string[] }
interface Problem { path: string; code: string; message: string; hint?: string }

const short = (v: unknown) => {
  if (v === undefined) return '(not set)'
  const s = JSON.stringify(v)
  return s.length > 80 ? `${s.slice(0, 77)}…` : s
}

/** One line per change: ~ changed, + new, - cleared. */
export function changeLines(changes: SettingsChange[]): string[] {
  return changes.map((c) => {
    if (c.action === 'create') return `+ ${c.path} (new)`
    if (c.action === 'clear') return `- ${c.path}: ${short(c.from)} (cleared)`
    return `~ ${c.path}: ${short(c.from)} → ${short(c.to)}`
  })
}

/** The settings file of a repository: `settings` in separe.config.* (a path), else separe.settings.json next to it (or in `cwd`). */
export function settingsFile(cfg: LoadedConfig | undefined, cwd: string): { path: string; name: string } {
  const named = (cfg?.config as { settings?: unknown } | undefined)?.settings
  const name = typeof named === 'string' && named ? named : DEFAULT_SETTINGS_FILE
  return { path: resolve(cfg?.dir ?? cwd, name), name }
}

/** `separe pull settings`: writes the project's settings file (`-`: standard output); resolves with how many of each part it holds. */
export async function pullSettings(api: CliApi, path: string, name: string, print: (line: string) => void): Promise<Record<string, number>> {
  const file = await api.call<Record<string, unknown>>('GET', '/settings-file')
  const text = `${JSON.stringify(file, null, 2)}\n`
  const count = (k: string) => { const x = file[k]; return Array.isArray(x) ? x.length : x && typeof x === 'object' ? Object.keys(x).length : 0 }
  const notify = (file.notifications ?? {}) as { channels?: unknown[]; rules?: unknown[] }
  const n = (notify.channels?.length ?? 0) + (notify.rules?.length ?? 0)
  const holds = { ...Object.fromEntries(['settings', 'plugins', 'roles', 'webhooks', 'forms', 'views'].map((k) => [k, count(k)])), notifications: n }
  if (path === '-') { process.stdout.write(text); return holds }
  writeFileSync(path, text)
  print(`✓ Wrote ${name} from ${api.label}: ${plural(count('settings'), 'setting')}, ${plural(count('plugins'), 'plugin')}, ${plural(count('roles'), 'role')}, ${plural(count('webhooks'), 'webhook')}, ${plural(count('forms'), 'form')}, ${plural(count('views'), 'view')}${n ? `, ${n} notification channels and rules` : ''} (no secrets)`)
  return holds
}

/**
 * The settings part of `separe deploy`: the file checked by the server (a dry run of PUT /settings-file), its changes,
 * and `apply` to save it. An invalid file throws invalid_settings_file with one problem per line in its details.
 */
export async function planSettings(api: CliApi, path: string, name: string): Promise<{ plan: SettingsResult; apply: () => Promise<SettingsResult> }> {
  if (!existsSync(path)) throw new CliError(`No settings file at ${name}`, { code: 'not_found', hint: 'separe pull settings' })
  let file: unknown
  try { file = JSON.parse(readFileSync(path, 'utf8')) } catch (e) { throw new CliError(`${name} is not JSON: ${(e as Error).message}`, { code: 'invalid_settings_file', hint: 'Fix the JSON, or pull the file again: separe pull settings' }) }
  const send = (dryRun: boolean) => api.call<SettingsResult>('PUT', '/settings-file', file, dryRun ? { dryRun: 'true' } : undefined)
  return { plan: await send(true), apply: () => send(false) }
}

/** The problems of an invalid settings file, one line each (the server's details.problems). */
export function settingsProblems(e: unknown, name: string): string[] | null {
  const x = e as { code?: string; details?: { problems?: Problem[] } }
  if (x?.code !== 'invalid_settings_file' || !Array.isArray(x.details?.problems)) return null
  return [`✖ ${name} has ${plural(x.details.problems.length, 'problem')}:`, ...x.details.problems.slice(0, 50).map((p) => `  ✖ ${p.path}: ${p.message}${p.hint ? `\n      Next: ${p.hint}` : ''}`)]
}

/** A yes/no question on the terminal (standard error, so standard output stays the result). */
export async function ask(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stderr })
  try { return /^y(es)?$/i.test((await rl.question(`${question} [y/N] `)).trim()) } finally { rl.close() }
}
