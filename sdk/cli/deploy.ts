// SPDX-License-Identifier: MIT

// TES-818: `separe deploy` makes the server match this repository; `separe pull <part>` is the reverse.
//   deploy parts (each runs when the repository has it): schema (`schema` in separe.config.*, with the Structure and
//   the dashboard), settings (separe.settings.json or `settings` in the config), automations (./automations or
//   `automations` in the config), dictionary (`i18n.extract` in the config: t('key') calls in the code), plugins
//   (`plugins` in the config; compared only).
//   Every part is planned first (the server's dry runs); nothing is saved while one has a problem. --dry-run stops there.
//   pull parts: settings, automations, routes (the routing snapshot for createSepareProxy), firewall (the website rule
//   snapshot for withSepareFirewall). The schema: separe schema pull.
// One CliApi carries every part: a server over HTTP, or (server CLI without --url) this machine's data in-process as
// the instance admin, through the same routes.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { extname, join, relative, resolve } from 'node:path'
import { parseArgs, str, list, writeOut as writeFileOrStdout } from './args.ts'
import { CliError, printError, writeOut, writeErr, reflow, outWidth, plural } from './tty.ts'
import { apiTarget, datasetIn, loadSiteConfig, type ApiTargetDeps, type CliApi } from './remote.ts'
import type { LoadedConfig } from './config.ts'
import { planSchemaDeploy, schemaDeployVia, comparePlugins, pluginsTable, EXIT, type SchemaStep, type PluginsComparison } from './schema.ts'
import { settingsFile, planSettings, settingsProblems, changeLines, pullSettings, ask, type SettingsResult } from './settings-file.ts'
import { hasAutomations, loadAutomations, planAutomations, applyAutomations, pullAutomations, automationsDir, type AutomationsPlan } from './automations.ts'
import { unknownSubcommand } from './commands.ts'
import { helpText } from './help.ts'

export const DEPLOY_PARTS = ['schema', 'settings', 'automations', 'dictionary', 'plugins'] as const
export const PULL_PARTS = ['settings', 'automations', 'routes', 'firewall'] as const
type Part = typeof DEPLOY_PARTS[number]
type Values = Record<string, string | boolean | undefined>

export interface DeployDeps extends ApiTargetDeps {
  cwd?: string; api?: CliApi; out?: (s: string) => void
  /** For tests: the answer to the settings confirmation (undefined: a terminal asks; no terminal needs --yes). */
  confirm?: (question: string) => Promise<boolean>
}

/** `i18n.extract` of separe.config.*: where the website's code is and how it calls the dictionary. */
export interface ExtractConfig { paths?: string[]; functions?: string[]; ext?: string[]; lang?: string; unused?: boolean }

const TARGET = {
  url: { type: 'string' }, project: { type: 'string' }, token: { type: 'string' }, config: { type: 'string' }, dataset: { type: 'string' },
  json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
} as const
const OPTIONS = {
  ...TARGET, only: { type: 'string' }, 'dry-run': { type: 'boolean' }, 'exit-code': { type: 'boolean' }, force: { type: 'boolean' }, takeover: { type: 'boolean' }, yes: { type: 'boolean' },
  schema: { type: 'string' }, structure: { type: 'string' }, 'skip-structure': { type: 'boolean' }, 'skip-dashboard': { type: 'boolean' },
} as const
const PULL_OPTIONS = { ...TARGET, out: { type: 'string' }, site: { type: 'string' } } as const

// ------------------------------------------------------------------------------------------------ deploy

export async function deployCli(argv: string[], deps: DeployDeps = {}): Promise<number> {
  const out = deps.out ?? writeOut
  const print = (s = '') => out(reflow(s, outWidth()) + '\n') // TES-811: wrapped to the terminal
  let values: Values
  try { ({ values } = parseArgs({ args: argv, allowPositionals: false, strict: true, options: OPTIONS }) as { values: Values }) } catch (e) { printError(e, { print: (l) => writeErr(`${l}\n`) }); return 1 }
  if (values.help) { print(helpText('deploy')); return 0 }
  const json = !!values.json
  const dryRun = !!values['dry-run']
  const cwd = deps.cwd ?? process.cwd()
  const fail = (e: unknown) => { printError(e, { json, print: json ? print : (l) => writeErr(`${l}\n`) }); return EXIT.error }
  const only = list(str(values.only))
  const unknown = only?.filter((p) => !(DEPLOY_PARTS as readonly string[]).includes(p)) ?? []
  if (unknown.length) return fail(new CliError(`Unknown part: ${unknown.join(', ')}`, { code: 'bad_flag', hint: `separe deploy --only ${DEPLOY_PARTS.join(',')} (any of them)` }))

  let api: CliApi | undefined = deps.api
  try {
    const cfg = await loadSiteConfig(values, cwd)
    const has: Record<Part, boolean> = {
      schema: !!cfg?.config.schema || !!str(values.schema),
      settings: existsFile(settingsFile(cfg, cwd).path),
      automations: hasAutomations(cfg, cwd),
      dictionary: !!extractConfig(cfg),
      plugins: !!cfg?.config.plugins?.length,
    }
    const parts = DEPLOY_PARTS.filter((p) => (only ? only.includes(p) : has[p]))
    const missing = parts.filter((p) => !has[p])
    if (missing.length) return fail(new CliError(`This repository has no ${missing.join(', ')} to deploy`, { code: 'nothing_to_deploy', hint: NOTHING_HINT[missing[0]] }))
    if (!parts.length) return fail(new CliError('Nothing to deploy: this repository has no schema, settings file, automations or dictionary extraction', { code: 'nothing_to_deploy', hint: 'Add `schema` to separe.config.ts (npm create separe sets one up), or pull the server\'s parts first: separe pull settings' }))
    api ??= await apiTarget(values, cfg, { app: deps.app, fetch: deps.fetch }, { command: 'separe deploy', tokenHint: 'separe deploy needs a token that can write each part (settings need an admin token)' })
    if (!json) print(`Deploy to ${api.label}: ${parts.join(', ')}${dryRun ? ' (dry run)' : ''}`)

    // 1. Plan every part: nothing is saved yet.
    const problems: string[] = []
    const report: Record<string, unknown> = {}
    let changed = false
    let schema: SchemaStep | undefined
    let settings: { plan: SettingsResult; apply: () => Promise<SettingsResult> } | undefined
    let autos: { list: ReturnType<typeof loadAutomations>; plan: AutomationsPlan } | undefined
    let dict: DictionaryPlan | undefined
    let plugins: PluginsComparison | undefined
    if (parts.includes('schema')) {
      if (!json) print('\nSchema')
      schema = await planSchemaDeploy(schemaDeployVia(api), cfg, values, print)
      report.schema = schema.plan
      changed ||= schema.changed || schema.plan.owner !== 'code'
      if (schema.stop) problems.push(`schema: ${schema.stop.reason}`)
    }
    if (parts.includes('settings')) {
      const f = settingsFile(cfg, cwd)
      if (!json) print(`\nSettings (${f.name})`)
      try {
        settings = await planSettings(api, f.path, f.name)
        report.settings = settings.plan
        changed ||= settings.plan.changed
        if (!json) {
          for (const l of settings.plan.changed ? changeLines(settings.plan.changes) : ['Up to date.']) print(`  ${l}`)
          for (const w of settings.plan.warnings) print(`  ! ${w}`)
        }
      } catch (e) {
        const lines = settingsProblems(e, f.name)
        if (!lines) throw e
        problems.push(`settings: ${f.name} is invalid`)
        report.settings = { error: (e as { toJSON?: () => unknown }).toJSON?.() ?? { message: (e as Error).message } }
        if (!json) for (const l of lines) writeErr(`${l}\n`)
      }
    }
    if (parts.includes('automations')) {
      const list = loadAutomations(cfg, cwd)
      if (!json) print(`\nAutomations (${list.length})`)
      const plan = await planAutomations(api, list)
      autos = { list, plan }
      report.automations = plan
      const todo = plan.changes.filter((c) => c.action !== 'unchanged')
      changed ||= todo.length > 0
      if (plan.problems.length) problems.push(`automations: ${plural(plan.problems.filter((l) => l.startsWith('✖')).length, 'problem')}`)
      if (!json) {
        for (const c of plan.changes) print(`  ${c.action === 'create' ? '+' : c.action === 'unchanged' ? '=' : '~'} ${c.id}  ${c.action}${c.enable && c.action !== 'enable' ? ', then enable' : ''}`)
        if (!todo.length && !plan.problems.length) print('  Up to date.')
        for (const l of plan.problems) writeErr(`${l}\n`)
      }
    }
    if (parts.includes('dictionary')) {
      if (!json) print('\nDictionary')
      dict = await planDictionary(api, extractConfig(cfg)!, cfg?.dir ?? cwd)
      report.dictionary = dict.report
      changed ||= dict.report.new.length > 0
      if (!json) printDictionary(dict, print)
    }
    if (parts.includes('plugins')) {
      if (!json) print('\nPlugins')
      const installed = (await api.call<{ plugins: PluginsComparison['installed'] }>('GET', '/plugins')).plugins
      plugins = await comparePlugins(installed, cfg!, api.label)
      report.plugins = plugins
      if (!json) {
        if (plugins.installed.length) print(pluginsTable(plugins))
        for (const p of plugins.problems) writeErr(`! ${p}\n`)
        if (!plugins.problems.length) print('  As declared.')
      }
    }

    const blocked = problems.length > 0
    if (dryRun || blocked) {
      if (json) print(JSON.stringify({ dryRun: true, parts: report, changed, problems }, null, 2))
      else if (blocked) writeErr(`\n✖ Nothing was saved: ${problems.join('; ')}.\n  Next: fix the parts above and run separe deploy --dry-run again\n`)
      else print(`\nDry run: nothing was saved.${changed ? ' Next: separe deploy' : ' Everything is up to date.'}`)
      if (blocked) return schema?.stop?.exit === EXIT.blocked ? EXIT.blocked : EXIT.error
      return values['exit-code'] && (changed || !!plugins?.problems.length) ? EXIT.changes : EXIT.ok
    }
    if (!changed) {
      if (json) print(JSON.stringify({ dryRun: false, parts: report, changed: false, problems: plugins?.problems ?? [] }, null, 2))
      else print('\nEverything is up to date.')
      return EXIT.ok
    }
    // Settings can change access and webhooks: confirmed like `separe pull`'s reverse always was.
    if (settings?.plan.changed && !values.yes) {
      if (!deps.confirm && (json || !process.stdin.isTTY)) return fail(new CliError(`The settings change (${plural(settings.plan.changes.length, 'value')}) needs a confirmation`, { code: 'confirmation_required', hint: 'separe deploy --yes (scripts and CI), after reviewing separe deploy --dry-run' }))
      if (!(await (deps.confirm ?? ask)(`Apply ${plural(settings.plan.changes.length, 'settings change')} to ${api.label}?`))) { print('Cancelled: nothing was saved.'); return EXIT.error }
    }

    // 2. Apply, in the order the parts depend on each other: the schema first (settings and automations refer to its types).
    let exit: number = EXIT.ok
    const saved: Record<string, unknown> = {}
    if (schema?.changed || (schema && schema.plan.owner !== 'code')) {
      if (!json) print('\nSchema')
      const r = await schema.apply()
      saved.schema = r.result
      if (r.exit) exit = r.exit
    }
    if (settings?.plan.changed) {
      const r = await settings.apply()
      saved.settings = r
      if (!json) print(`\n✓ Settings: ${plural(r.applied.length, 'section')} applied (${r.applied.join(', ')})`)
    }
    if (autos && autos.plan.changes.some((c) => c.action !== 'unchanged')) {
      if (!json) print('\nAutomations')
      await applyAutomations(api, autos.list, autos.plan, json ? () => {} : (l) => print(l))
      saved.automations = autos.plan.changes
    }
    if (dict?.report.new.length) {
      const created = await dict.apply()
      saved.dictionary = { created }
      if (!json) print(`\n✓ Dictionary: ${plural(created.length, 'new key')} registered`)
    }
    if (json) print(JSON.stringify({ dryRun: false, parts: report, saved, changed: true, problems: plugins?.problems ?? [] }, null, 2))
    return exit
  } catch (e) {
    return fail(e)
  } finally {
    if (!deps.api) api?.close()
  }
}

const NOTHING_HINT: Record<Part, string> = {
  schema: 'Add `schema` to separe.config.ts, or pull the server\'s: separe schema pull --format ts --out schema.ts',
  settings: 'separe pull settings writes separe.settings.json',
  automations: 'separe pull automations writes ./automations/<id>.json',
  dictionary: 'Add `i18n: { extract: { paths: ["src"] } }` to separe.config.ts',
  plugins: 'Add `plugins` to separe.config.ts',
}

const existsFile = (p: string) => { try { return statSync(p).isFile() } catch { return false } }
const isDir = (p: string) => { try { return statSync(p).isDirectory() } catch { return false } }

// ------------------------------------------------------------------------------------------------ dictionary

const DEFAULT_FUNCTIONS = ['t', 'i18n.t', '$t']
const SOURCE_EXTENSIONS = ['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts', '.astro', '.svelte', '.vue']
const IGNORED_DIRS = new Set(['node_modules', '.git', '.next', '.astro', '.svelte-kit', '.nuxt', '.output', '.vercel', '.turbo', 'dist', 'build', 'out', 'coverage'])
const MAX_FILE = 1_000_000
const MAX_FILES = 20_000
// The registration route scans at most 300 files and 4 MB per call (src/server/routes/dictionary.ts).
const BATCH_FILES = 300
const BATCH_BYTES = 3_500_000

/** `i18n.extract` of the config: `true` takes the defaults. */
export function extractConfig(cfg: LoadedConfig | undefined): ExtractConfig | null {
  const x = (cfg?.config as { i18n?: { extract?: unknown } } | undefined)?.i18n?.extract
  if (x === true) return {}
  return x && typeof x === 'object' ? x as ExtractConfig : null
}

/** Source files under the paths (files are taken as given; directories are walked, skipping build output and node_modules). */
export function sourceFiles(paths: string[], cwd: string, exts: string[] = SOURCE_EXTENSIONS): string[] {
  const out: string[] = []
  const walk = (p: string) => {
    if (out.length >= MAX_FILES) return
    let st
    try { st = statSync(p) } catch { return }
    if (st.isDirectory()) {
      for (const e of readdirSync(p, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (e.isDirectory() && (IGNORED_DIRS.has(e.name) || e.name.startsWith('.'))) continue
        walk(join(p, e.name))
      }
    } else if (st.isFile() && st.size <= MAX_FILE && exts.includes(extname(p).toLowerCase()) && !p.endsWith('.d.ts')) out.push(p)
  }
  for (const p of paths.length ? paths : ['.']) walk(resolve(cwd, p))
  return out
}

interface Found { key: string; defaultValue?: string; file?: string; line?: number }
interface Extracted { keys: number; found: Found[]; dynamic: { file: string; line: number; code: string }[]; invalid: { file: string; line: number; key: string }[]; conflicts: { key: string; values: unknown[] }[] }
interface DictionaryPlan {
  report: { files: number; keys: number; new: string[]; existing: string[]; unused: string[] | null; dynamic: Extracted['dynamic']; invalid: Extracted['invalid']; conflicts: Extracted['conflicts'] }
  found: Map<string, Found>
  showUnused: boolean
  apply(): Promise<string[]>
}

/**
 * The dictionary part: the code is scanned by the server (the registration route with `files`, in batches), as a dry
 * run first. Keys in the dictionary that the code no longer uses are listed (with content:read), never deleted.
 */
async function planDictionary(api: CliApi, x: ExtractConfig, dir: string): Promise<DictionaryPlan> {
  const functions = x.functions?.length ? x.functions : DEFAULT_FUNCTIONS
  const exts = x.ext?.map((e) => (e.startsWith('.') ? e : `.${e}`).toLowerCase()) ?? SOURCE_EXTENSIONS
  // Without paths: ./src when the repository has one, else the whole repository (build output and node_modules skipped).
  const files = sourceFiles(x.paths?.length ? x.paths : [existsFile(join(dir, 'src')) || isDir(join(dir, 'src')) ? 'src' : '.'], dir, exts)
  // Only files that call one of the functions travel; the server does the real parsing.
  const calls = new RegExp(`(?:^|[^\\w$.])(?:${functions.map((f) => f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\s*\\(`)
  const sources = files.map((f) => ({ path: relative(dir, f) || f, content: readFileSync(f, 'utf8') })).filter((f) => calls.test(f.content))
  const batches: { path: string; content: string }[][] = []
  let cur: typeof sources = [], bytes = 0
  for (const s of sources) {
    if (cur.length && (cur.length >= BATCH_FILES || bytes + s.content.length > BATCH_BYTES)) { batches.push(cur); cur = []; bytes = 0 }
    cur.push(s); bytes += s.content.length
  }
  if (cur.length) batches.push(cur)
  const missingPath = `/p/${encodeURIComponent(api.project)}/v1/i18n/dictionary/missing`
  const send = (batch: typeof sources, dryRun: boolean) => api.request<{ created: string[]; existing: string[]; extracted?: Extracted }>('POST', missingPath, { files: batch, functions, source: 'extract', dryRun, ...(x.lang ? { lang: x.lang } : {}) })
  const found = new Map<string, Found>()
  const fresh = new Set<string>()
  const merged: Pick<Extracted, 'dynamic' | 'invalid' | 'conflicts'> = { dynamic: [], invalid: [], conflicts: [] }
  for (const b of batches) {
    const r = await send(b, true)
    for (const k of r.created) fresh.add(k)
    for (const f of r.extracted?.found ?? []) if (!found.has(f.key)) found.set(f.key, f)
    merged.dynamic.push(...r.extracted?.dynamic ?? []); merged.invalid.push(...r.extracted?.invalid ?? []); merged.conflicts.push(...r.extracted?.conflicts ?? [])
  }
  let unused: string[] | null = null
  try {
    const view = await api.call<{ entries: { key: string }[] }>('GET', '/i18n/dictionary')
    unused = view.entries.map((e) => e.key).filter((k) => !found.has(k)).sort()
  } catch (e) { if ((e as { status?: number }).status !== 403) throw e }
  const newKeys = [...fresh].sort()
  return {
    found, showUnused: !!x.unused,
    report: { files: sources.length, keys: found.size, new: newKeys, existing: [...found.keys()].filter((k) => !fresh.has(k)).sort(), unused, ...merged },
    async apply() {
      const created: string[] = []
      for (const b of batches) created.push(...(await send(b, false)).created)
      return created
    },
  }
}

function printDictionary(d: DictionaryPlan, print: (s?: string) => void) {
  const r = d.report
  print(`  ${plural(r.files, 'file')} with calls, ${plural(r.keys, 'key')} in the code: ${r.new.length} new, ${r.existing.length} in the dictionary${r.unused ? `, ${r.unused.length} not used` : ''}`)
  for (const k of r.new) { const f = d.found.get(k); print(`  + ${k}${f?.defaultValue !== undefined ? `  "${f.defaultValue}"` : ''}${f?.file ? `  (${f.file}:${f.line})` : ''}`) }
  if (r.unused?.length) {
    print('  In the dictionary, not found in the code (never deleted; check dynamic keys first):')
    for (const k of d.showUnused ? r.unused : r.unused.slice(0, 10)) print(`  - ${k}`)
    if (!d.showUnused && r.unused.length > 10) print(`  … ${r.unused.length - 10} more (i18n.extract.unused: true lists them all)`)
  }
  if (!r.unused) print('  Keys the code no longer uses: a token with content:read lists them.')
  for (const x of r.dynamic.slice(0, 10)) print(`  ! ${x.file}:${x.line}  a dynamic key cannot be extracted: ${x.code}`)
  for (const x of r.invalid.slice(0, 10)) print(`  ! ${x.file}:${x.line}  "${x.key}" is not a valid key (letters, digits and _, grouped with . or -)`)
  for (const x of r.conflicts.slice(0, 10)) print(`  ! ${x.key} has different fallbacks: ${x.values.map((v) => JSON.stringify(v)).join(', ')} (the first one is used)`)
}

// ------------------------------------------------------------------------------------------------ pull

export async function pullCli(argv: string[], deps: DeployDeps = {}): Promise<number> {
  const out = deps.out ?? writeOut
  const print = (s = '') => out(reflow(s, outWidth()) + '\n')
  let values: Values, positionals: string[]
  try { ({ values, positionals } = parseArgs({ args: argv, allowPositionals: true, strict: true, options: PULL_OPTIONS }) as { values: Values; positionals: string[] }) } catch (e) { printError(e, { print: (l) => writeErr(`${l}\n`) }); return 1 }
  const [part] = positionals
  if (values.help || !part) { print(helpText('pull')); return values.help ? 0 : 1 }
  const json = !!values.json
  const fail = (e: unknown) => { printError(e, { json, print: json ? print : (l) => writeErr(`${l}\n`) }); return EXIT.error }
  if (!(PULL_PARTS as readonly string[]).includes(part)) {
    const u = part === 'schema' ? { message: 'The schema is pulled with separe schema pull', code: 'unknown_command', hint: 'separe schema pull --format ts --out schema.ts' } : unknownSubcommand('pull', part)
    return fail(new CliError(u.message, u))
  }
  const cwd = deps.cwd ?? process.cwd()
  let api: CliApi | undefined = deps.api
  try {
    const cfg = await loadSiteConfig(values, cwd)
    const read = part === 'routes' || part === 'firewall'
    api ??= await apiTarget(values, cfg, { app: deps.app, fetch: deps.fetch }, { command: `separe pull ${part}`, read, tokenHint: part === 'settings' ? 'separe pull settings needs an admin token of the project' : undefined })
    // Status lines go to standard error when the file itself goes to standard output (--out -).
    const toStdout = str(values.out) === '-'
    const status = json ? () => {} : toStdout ? (l: string) => writeErr(`${l}\n`) : (l: string) => print(l)
    /** TES-977: --json names what was written; with --out - the file itself is the JSON on standard output. */
    const wrote = (what: Record<string, unknown>): number => { if (json && !toStdout) print(JSON.stringify({ part, ...what }, null, 2)); return 0 }
    if (part === 'settings') {
      const f = settingsFile(cfg, cwd)
      const path = str(values.out) === '-' ? '-' : str(values.out) ? resolve(cwd, str(values.out)!) : f.path
      const name = str(values.out) ?? f.name
      return wrote({ file: name, holds: await pullSettings(api, path, name, status) })
    }
    if (part === 'automations') {
      const dir = str(values.out) ? resolve(cwd, str(values.out)!) : automationsDir(cfg, cwd)
      const name = str(values.out) ?? (relative(cwd, dir) || '.')
      return wrote({ folder: name, ...await pullAutomations(api, dir, name, status) })
    }
    const dataset = str(values.dataset) ?? cfg?.config.dataset ?? process.env.SEPARE_DATASET ?? 'production'
    const file = str(values.out) ?? (part === 'routes' ? 'separe.routing.json' : 'separe.firewall.json')
    const path = file === '-' ? undefined : resolve(cwd, file)
    if (part === 'routes') {
      const snap = await api.request<{ routes?: unknown[] }>('GET', `/p/${encodeURIComponent(api.project)}/v1/routes/${encodeURIComponent(dataset)}/config`, undefined, { site: str(values.site) })
      writeFileOrStdout(JSON.stringify(snap, null, 2) + '\n', path, () => {})
      status(`✓ ${path ? `Wrote ${file}` : 'Routing snapshot'} of ${str(values.site) ? `site ${str(values.site)}, ` : ''}${datasetIn(dataset, api)}`)
      return wrote({ file, dataset, ...(str(values.site) ? { site: str(values.site) } : {}), routes: snap.routes?.length })
    }
    const snap = await api.call<{ version?: string; mode?: string; listsVersion?: string; rules?: unknown[] }>('GET', '/firewall/snapshot')
    if (!snap || !Array.isArray(snap.rules)) throw new CliError('The answer is not a firewall snapshot', { code: 'bad_response', hint: 'separe doctor --url <server> checks the server' })
    writeFileOrStdout(JSON.stringify(snap, null, 2) + '\n', path, () => {})
    status(`✓ ${path ? `Wrote ${file}: ` : ''}mode ${snap.mode}, ${plural(snap.rules.length, 'website rule')}, lists ${snap.listsVersion}, snapshot ${snap.version}`)
    return wrote({ file, mode: snap.mode, rules: snap.rules.length, listsVersion: snap.listsVersion, version: snap.version })
  } catch (e) {
    return fail(e)
  } finally {
    if (!deps.api) api?.close()
  }
}
