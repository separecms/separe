// TES-281 (WS-M): `separe automations …`: automations as code. Definitions live in automations/<id>.json in the site
// repo (or `automations` in separe.config.*); `validate` checks them offline, `push` validates first and saves them as
// drafts, `pull` writes the server's drafts back, `test` dry-runs one. Everything else about automations (lists, runs,
// enabling, approval tasks) is one route each: `separe api` (TES-517).
//
// Target: --url <cms> --project <id> --token <token> (or SEPARE_URL / SEPARE_TOKEN / the config's api block), or
// local: the data directory of this machine (--project), acting as the instance admin.
import { parseArgs } from '../../sdk/cli/args.ts'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve, basename } from 'node:path'
import type { Automation, AutomationDefinition, Run, ValidationResult } from '../automations/definition/types.ts'
import { validateDefinition, summarizeIssues } from '../automations/definition/validate.ts'
import type { LoadedConfig } from '../plugins/config.ts'
import { stableStringify } from '../lib/json.ts'
import { CliError, printError, writeOut, formatHelp, reflow, outWidth } from '../../sdk/cli/tty.ts'
import { str as s, jsonArg } from '../../sdk/cli/args.ts'
import { apiTarget, loadSiteConfig, type ApiTargetDeps, type CliApi as Api } from '../../sdk/cli/remote.ts'

export const AUTOMATIONS_SUBCOMMANDS = ['pull', 'push', 'validate', 'test']

const HELP = `Automations as code

  separe automations pull [--dir automations]     write every draft to <dir>/<id>.json
  separe automations push [files…] [--dir automations] [--dry-run] [--enable]
                                                   validate, then save changed files as drafts (--enable: and enable them)
  separe automations validate [files…] [--dir automations]
                                                   static checks, offline (no server needed); exit 1 on errors
  separe automations test <id|file.json> [--document <id>] [--sample <file.json|JSON>] [--json]
                                                   dry run: content writes simulated, HTTP/email skipped

Lists, runs, enabling and approval tasks are API routes (docs/reference/http-api/automations-and-webhooks.md#automations):
  separe api GET automations                      separe api PATCH automations/<id> --data '{"enabled": true}'
  separe api GET automation-runs --query status=failed
  separe api POST automations/<id>/run --data '{"input": {}}'
  separe api GET tasks --query mine=1             separe api POST tasks/decide --data '{"ids": ["<taskId>"], "decision": "approve"}'

Files: positional paths, else --dir, else \`automations\` in separe.config.* (definitions or a directory), else ./automations/.
Target: --url <cms> --project <id> --token <token> (SEPARE_URL, SEPARE_TOKEN, or api.url/projectId in separe.config.*)
        or local: --project <id> on this machine's data directory (as the instance admin).`

type Values = Record<string, string | boolean | undefined>

export interface CliDeps extends ApiTargetDeps {
  /** Working directory for files (default process.cwd()). */
  cwd?: string
}

export async function automationsCli(argv: string[], out: (s: string) => void = writeOut, deps: CliDeps = {}): Promise<number> {
  const print = (x = '') => out(reflow(x, outWidth()) + '\n') // TES-811: wrapped to the terminal
  let parsed
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, strict: true, options: {
      url: { type: 'string' }, project: { type: 'string' }, token: { type: 'string' }, config: { type: 'string' },
      dir: { type: 'string' }, json: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, enable: { type: 'boolean' }, document: { type: 'string' },
      sample: { type: 'string' }, help: { type: 'boolean', short: 'h' },
    } })
  } catch (e) { printError(e, { print }); return 1 }
  const v = parsed.values as Values
  const [sub, ...args] = parsed.positionals
  if (v.help || !sub) { print(formatHelp(HELP)); return v.help ? 0 : 1 }
  if (!AUTOMATIONS_SUBCOMMANDS.includes(sub)) { printError(new CliError(`Unknown command: separe automations ${sub}`, { code: 'unknown_command', hint: `separe automations push|pull|test; listing, enabling, running and tasks are routes: separe api GET automations (separe automations --help shows them)` }), { print }); return 1 }
  const cwd = deps.cwd ?? process.cwd()
  let api: Api | undefined
  try {
    const cfg = await loadSiteConfig(v, cwd)
    if (sub === 'validate') return validateFiles(await loadDefinitions(args, v, cfg, cwd), print)
    api = await apiTarget(v, cfg, deps, { tokenHint: 'pull needs automations:read; push and test need automations:write' })
    switch (sub) {
      case 'pull': return await pull(api, v, cfg, cwd, print)
      case 'push': return await push(api, await loadDefinitions(args, v, cfg, cwd), v, print)
      case 'test': return await dryRun(api, need(args[0], 'test <id|file.json>'), v, cwd, print)
    }
    return 1
  } catch (e) {
    printError(e, { print })
    return 1
  } finally {
    api?.close()
  }
}

const enc = encodeURIComponent
function need(x: string | undefined, usage: string): string {
  if (!x) throw new CliError(`Usage: separe automations ${usage}`)
  return x
}

// ------------------------------------------------------------------------------------------------ config, files, target

interface Loaded { file: string; def: AutomationDefinition }

/** Definitions from positional files, --dir, the config's `automations`, or ./automations/. */
async function loadDefinitions(files: string[], v: Values, cfg: LoadedConfig | undefined, cwd: string): Promise<Loaded[]> {
  const readFile = (f: string): Loaded => {
    let def: unknown
    try { def = JSON.parse(readFileSync(f, 'utf8')) } catch (e) { throw new CliError(`${f}: ${(e as Error).message}`) }
    return { file: f, def: def as AutomationDefinition }
  }
  const fromDir = (d: string): Loaded[] => {
    if (!existsSync(d)) throw new CliError(`No automations directory at ${d}`, { hint: 'Pass files, --dir, or run separe automations pull first' })
    return readdirSync(d).filter((f) => f.endsWith('.json')).sort().map((f) => readFile(join(d, f)))
  }
  if (files.length) return files.map((f) => readFile(resolve(cwd, f)))
  if (s(v.dir)) return fromDir(resolve(cwd, s(v.dir)!))
  const c = (cfg?.config as { automations?: unknown } | undefined)?.automations
  if (Array.isArray(c)) return c.map((def, i) => ({ file: `${basename(cfg!.file)}#automations[${i}]`, def: def as AutomationDefinition }))
  if (typeof c === 'string') return fromDir(resolve(cfg!.dir, c))
  return fromDir(resolve(cfg?.dir ?? cwd, 'automations'))
}

// ------------------------------------------------------------------------------------------------ subcommands

function printIssues(r: ValidationResult, print: (s: string) => void) {
  for (const i of r.issues) print(`  ${i.level === 'error' ? '✖' : '!'} ${i.path || '(root)'}  ${i.code}: ${i.message}${i.hint ? `\n      hint: ${i.hint}` : ''}`)
}

function validateFiles(list: Loaded[], print: (s: string) => void): number {
  if (!list.length) { print('No automation definitions found'); return 1 }
  let failed = 0
  for (const { file, def } of list) {
    const r = validateDefinition(def)
    print(`${r.valid ? '✓' : '✖'} ${file}: ${summarizeIssues(r)}${r.valid && r.needs.length ? ` (needs ${r.needs.join(', ')})` : ''}`)
    printIssues(r, print)
    if (!r.valid) failed++
  }
  if (list.length > 1) print(`\n${list.length - failed}/${list.length} valid`)
  return failed ? 1 : 0
}

const fileText = (def: AutomationDefinition) => stableStringify(def, 2) + '\n'

async function pull(api: Api, v: Values, cfg: LoadedConfig | undefined, cwd: string, print: (s: string) => void): Promise<number> {
  const c = (cfg?.config as { automations?: unknown } | undefined)?.automations
  const dir = s(v.dir) ? resolve(cwd, s(v.dir)!) : typeof c === 'string' ? resolve(cfg!.dir, c) : resolve(cfg?.dir ?? cwd, 'automations')
  const r = await api.call<{ automations: Automation[] }>('GET', '/automations')
  mkdirSync(dir, { recursive: true })
  let written = 0
  for (const a of r.automations) {
    const file = join(dir, `${a.id}.json`)
    const text = fileText(a.draft)
    if (existsSync(file) && readFileSync(file, 'utf8') === text) continue
    writeFileSync(file, text)
    written++
    print(`  wrote ${file}`)
  }
  print(`✓ ${r.automations.length} automation${r.automations.length === 1 ? '' : 's'} from ${api.label}: ${written} written, ${r.automations.length - written} unchanged`)
  return 0
}

async function push(api: Api, list: Loaded[], v: Values, print: (s: string) => void): Promise<number> {
  if (!list.length) { print('No automation definitions to push'); return 1 }
  // 1. Validate everything first: nothing is pushed when any file is invalid.
  const ids = new Map<string, string>()
  let bad = 0
  for (const { file, def } of list) {
    const r = validateDefinition(def)
    if (!r.valid) { bad++; print(`✖ ${file}: ${summarizeIssues(r)}`); printIssues(r, print) }
    const id = (def as { id?: unknown }).id
    if (typeof id === 'string') {
      if (ids.has(id)) { bad++; print(`✖ ${file}: id "${id}" is also used by ${ids.get(id)}`) }
      ids.set(id, file)
    }
  }
  if (bad) { print(`\nNothing pushed: fix ${bad} file${bad === 1 ? '' : 's'} first (separe automations validate)`); return 1 }
  // 2. Save the changed ones as drafts.
  const dry = !!v['dry-run']
  let created = 0, updated = 0, unchanged = 0
  for (const { file, def } of list) {
    let cur: Automation | null = null
    try { cur = await api.call<Automation>('GET', `/automations/${enc(def.id)}`) } catch (e) { if ((e as { status?: number }).status !== 404) throw e }
    const same = cur && stableStringify(cur.draft) === stableStringify(def)
    if (same) unchanged++
    else {
      await api.call('PUT', `/automations/${enc(def.id)}`, { definition: def, ...(cur ? { ifVersion: cur.draftVersion } : {}), ...(dry ? { dryRun: true } : {}) })
      if (cur) updated++; else created++
      print(`  ${dry ? 'would ' : ''}${cur ? 'update' : 'create'} ${def.id} (${file})`)
    }
    if (v.enable && !dry && (!cur?.enabled || !same || cur.hasChanges)) {
      const a = await api.call<Automation>('PATCH', `/automations/${enc(def.id)}`, { enabled: true })
      print(a.approval?.state === 'pending' ? `  … ${def.id}: enabling waits for approval` : `  enabled ${def.id} (version ${a.activeVersion})`)
    }
  }
  print(`${dry ? 'Dry run: ' : '✓ '}${created} ${dry ? 'to create' : 'created'}, ${updated} ${dry ? 'to update' : 'updated'}, ${unchanged} unchanged on ${api.label}${!dry && (created || updated) && !v.enable ? '. Saved as drafts: enable them with --enable or separe api POST automations/<id>/enable' : ''}`)
  return 0
}

function printRun(r: Run, print: (s: string) => void) {
  print(`${r.dryRun ? 'Dry run' : 'Run'} ${r.id}: ${r.status}${r.error ? ` (${r.error.code}: ${r.error.message})` : ''}`)
  for (const st of r.steps) print(`  ${st.stepId.padEnd(20)} ${st.type.padEnd(18)} ${st.status.padEnd(10)}${st.dryRun ? ` ${st.dryRun}` : ''}${st.error ? `  ${st.error.code}: ${st.error.message}` : ''}`)
}

async function dryRun(api: Api, idOrFile: string, v: Values, cwd: string, print: (s: string) => void): Promise<number> {
  const input = { ...(s(v.document) ? { documentId: s(v.document) } : {}), ...(s(v.sample) ? { sample: jsonArg(s(v.sample)!, cwd, '--sample') } : {}) }
  const isFile = idOrFile.endsWith('.json') || existsSync(resolve(cwd, idOrFile))
  let r: Run
  if (isFile) {
    const def = jsonArg(`@${idOrFile}`, cwd, idOrFile) as AutomationDefinition
    const val = validateDefinition(def)
    if (!val.valid) { print(`✖ ${idOrFile}: ${summarizeIssues(val)}`); printIssues(val, print); return 1 }
    r = await api.call<Run>('POST', '/automations/dry-run', { definition: def, ...input })
  } else r = await api.call<Run>('POST', '/automations/dry-run', { id: idOrFile, ...input })
  if (v.json) print(JSON.stringify(r, null, 2)); else printRun(r, print)
  return r.status === 'failed' || r.status === 'timed_out' ? 1 : 0
}
