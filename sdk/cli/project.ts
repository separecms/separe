// SPDX-License-Identifier: MIT

// TES-535: `separe project settings pull | diff | push`, project settings as code. One reviewable JSON file with a
// project's settings, plugin options, custom roles and webhooks (TES-531: also form settings, AI settings, data
// retention and shared saved views), never a secret: pull it from one project, keep it in
// a repository, review it, and push it to the same or another project (an agency reusing one client's setup).
// Remote over HTTP (GET and PUT /v1/projects/:projectId/settings-file, an admin token), or, in the server CLI without
// --url, in-process on this machine's data directory as the instance admin (the same routes and checks).
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { parseArgs } from './args.ts'
import { CliError, printError, formatHelp, say, plural } from './tty.ts'
import { apiTarget, loadSiteConfig, type ApiTargetDeps, type CliApi } from './remote.ts'

export const PROJECT_SUBCOMMANDS = ['settings']
export const DEFAULT_SETTINGS_FILE = 'separe.settings.json'

const HELP = `Project settings as code

  separe project settings pull [--file separe.settings.json]
  separe project settings diff [--file separe.settings.json] [--json]
  separe project settings push [--file separe.settings.json] [--dry-run] [--yes] [--json]

  pull   write the project's settings file: settings (sites, languages, modules, media, cache, preview, …),
         the project options of its plugins, custom roles, webhooks, form settings, AI settings, data retention
         and shared saved views. Never a secret: secret settings, plugin secrets, webhook secrets, headers, URLs
         and AI provider keys stay on the server.
  diff   what push would change in the project, and every problem in the file (nothing is written)
  push   apply the file: everything is checked first, then saved. Keys the file leaves out stay as they are,
         null clears one; plugins, roles, webhooks, forms and views are created or updated, never deleted.
         Asks before it writes; --yes skips the question (scripts), --dry-run is diff.

  --file <path>  the settings file (default ${DEFAULT_SETTINGS_FILE}; - for standard output or input)

Target: --url <cms> --project <id> --token <admin token> (else the api block of separe.config.*, then SEPARE_URL,
        SEPARE_PROJECT_ID, SEPARE_TOKEN); where the server is installed, without --url: this machine's data directory
        as the instance admin.
Guide: docs/guides/settings-as-code.md`

interface Change { section: string; path: string; action: 'set' | 'clear' | 'create' | 'update'; from?: unknown; to?: unknown }
interface PushResult { dryRun: boolean; project: { id: string; name: string }; changed: boolean; changes: Change[]; applied: string[]; warnings: string[] }
interface Problem { path: string; code: string; message: string; hint?: string }

export interface ProjectCliDeps extends ApiTargetDeps {
  cwd?: string
  /** For tests: the answer to the confirmation question (undefined: a terminal asks; no terminal needs --yes). */
  confirm?: (question: string) => Promise<boolean>
  /** For tests: standard input (--file -). */
  stdin?: () => Promise<string>
}

const short = (v: unknown) => {
  if (v === undefined) return '(not set)'
  const s = JSON.stringify(v)
  return s.length > 80 ? `${s.slice(0, 77)}…` : s
}

/** One line per change: ~ changed, + new, - cleared. */
export function changeLines(changes: Change[]): string[] {
  return changes.map((c) => {
    if (c.action === 'create') return `+ ${c.path} (new)`
    if (c.action === 'clear') return `- ${c.path}: ${short(c.from)} (cleared)`
    return `~ ${c.path}: ${short(c.from)} → ${short(c.to)}`
  })
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = []
  for await (const ch of process.stdin) chunks.push(ch as Buffer)
  return Buffer.concat(chunks).toString('utf8')
}

async function ask(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stderr })
  try { return /^y(es)?$/i.test((await rl.question(`${question} [y/N] `)).trim()) } finally { rl.close() }
}

export async function projectCli(argv: string[], print: (line: string) => void = say, deps: ProjectCliDeps = {}): Promise<number> {
  let parsed
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, strict: true, options: {
      url: { type: 'string' }, project: { type: 'string' }, token: { type: 'string' }, config: { type: 'string' },
      file: { type: 'string' }, 'dry-run': { type: 'boolean' }, yes: { type: 'boolean', short: 'y' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    } })
  } catch (e) { printError(e, { print }); return 1 }
  const { values: v, positionals } = parsed
  const [area, sub] = positionals
  if (v.help || !area) { print(formatHelp(HELP)); return v.help ? 0 : 1 }
  if (area !== 'settings') { printError(new CliError(`Unknown command: separe project ${area}`, { code: 'unknown_command', hint: `separe project --help shows the subcommands and options` }), { print }); return 1 }
  if (!sub || !['pull', 'diff', 'push'].includes(sub)) { printError(new CliError(sub ? `Unknown command: separe project settings ${sub}` : 'separe project settings needs pull, diff or push', { code: sub ? 'unknown_command' : 'bad_request', hint: 'separe project settings pull|diff|push; separe project settings --help shows the options' }), { print }); return 1 }
  if (positionals.length > 2) { printError(new CliError(`Unexpected argument: ${positionals[2]}`, { code: 'bad_request', hint: `separe project --help shows the subcommands and options` }), { print }); return 1 }
  const cwd = deps.cwd ?? process.cwd()
  const fileArg = typeof v.file === 'string' && v.file ? v.file : DEFAULT_SETTINGS_FILE
  const path = fileArg === '-' ? '-' : resolve(cwd, fileArg)
  const json = !!v.json
  let api: CliApi | undefined
  try {
    api = await apiTarget(v, await loadSiteConfig(v, cwd), deps, { tokenHint: 'Project settings need an admin token of the project', command: `separe project settings ${sub}` })
    if (sub === 'pull') {
      const file = await api.call<Record<string, unknown>>('GET', '/settings-file')
      const text = `${JSON.stringify(file, null, 2)}\n`
      if (path === '-') { print(text.trimEnd()); return 0 }
      writeFileSync(path, text)
      const count = (k: string) => { const x = file[k]; return Array.isArray(x) ? x.length : x && typeof x === 'object' ? Object.keys(x).length : 0 }
      print(`✓ Wrote ${fileArg} from ${api.label}: ${count('settings')} settings, ${count('plugins')} plugins, ${count('roles')} roles, ${count('webhooks')} webhooks, ${count('forms')} forms, ${count('views')} views (no secrets)`)
      return 0
    }
    // diff and push read the file.
    let text: string
    if (path === '-') text = await (deps.stdin ?? readStdin)()
    else {
      if (!existsSync(path)) throw new CliError(`No settings file at ${fileArg}`, { code: 'not_found', hint: `Pull one first: separe project settings pull${fileArg === DEFAULT_SETTINGS_FILE ? '' : ` --file ${fileArg}`}` })
      text = readFileSync(path, 'utf8')
    }
    let file: unknown
    try { file = JSON.parse(text) } catch (e) { throw new CliError(`${fileArg} is not JSON: ${(e as Error).message}`, { code: 'invalid_settings_file', hint: 'Fix the JSON, or pull the file again' }) }
    const send = (dryRun: boolean) => api!.call<PushResult>('PUT', '/settings-file', file, dryRun ? { dryRun: 'true' } : undefined)
    const plan = await send(true)
    if (sub === 'diff' || v['dry-run']) {
      if (json) { print(JSON.stringify(plan, null, 2)); return 0 }
      print(plan.changes.length ? `Push would change ${plural(plan.changes.length, 'value')} in ${api.label}:` : `Nothing to change in ${api.label}: the project matches ${fileArg}`)
      for (const l of changeLines(plan.changes)) print(`  ${l}`)
      for (const w of plan.warnings) print(`  ! ${w}`)
      return 0
    }
    if (!plan.changes.length) {
      if (json) print(JSON.stringify(plan, null, 2)); else print(`Nothing to change in ${api.label}: the project matches ${fileArg}`)
      return 0
    }
    if (!v.yes) {
      const question = `Change ${plural(plan.changes.length, 'value')} in ${api.label}?`
      if (!deps.confirm && (json || !process.stdin.isTTY)) {
        throw new CliError(`separe project settings push changes ${plural(plan.changes.length, 'value')}; it needs confirmation`, { code: 'confirmation_required', hint: 'Add --yes to confirm (scripts and CI pass it). separe project settings diff shows what would change' })
      }
      if (!json) { print(`Push changes ${plural(plan.changes.length, 'value')} in ${api.label}:`); for (const l of changeLines(plan.changes)) print(`  ${l}`) }
      if (!(await (deps.confirm ?? ask)(question))) { print('Cancelled; nothing changed.'); return 1 }
    }
    const r = await send(false)
    if (json) { print(JSON.stringify(r, null, 2)); return 0 }
    print(`✓ Pushed ${fileArg} to ${api.label}: ${plural(r.changes.length, 'value')} changed (${r.applied.join(', ') || 'nothing'})`)
    for (const w of r.warnings) print(`  ! ${w}`)
    return 0
  } catch (e) {
    const x = e as { code?: string; details?: { problems?: Problem[] } }
    if (!json && x?.code === 'invalid_settings_file' && Array.isArray(x.details?.problems)) {
      print(`✖ ${fileArg} has ${plural(x.details.problems.length, 'problem')}; nothing was changed:`)
      for (const p of x.details.problems.slice(0, 50)) print(`  ✖ ${p.path}: ${p.message}${p.hint ? `\n      hint: ${p.hint}` : ''}`)
      return 1
    }
    printError(e, { print, json })
    return 1
  } finally {
    api?.close()
  }
}
