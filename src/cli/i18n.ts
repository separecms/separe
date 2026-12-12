// WS-I 0.15: `separe i18n extract [paths…]`: find t('key', params, 'Fallback') calls in a website's source code
// (src/i18n/extract.ts), compare them with the project's dictionary and register the new keys through
// POST /p/:pid/v1/i18n/dictionary/missing (source "extract"). Like i18next-parser or `lingui extract`, but the catalog is the CMS.
// Keys the dictionary has and the code no longer uses are listed, never deleted.
// Target: --url <cms> --project <id> --token <token> (SEPARE_URL, SEPARE_TOKEN, the config's api block) or local.
import { parseArgs } from '../../sdk/cli/args.ts'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { extname, join, relative, resolve } from 'node:path'
import { apiTarget, loadSiteConfig, type ApiTargetDeps, type CliApi } from '../../sdk/cli/remote.ts'
import { CliError, printError, writeOut, formatHelp, reflow, outWidth } from '../../sdk/cli/tty.ts'
import { list } from '../../sdk/cli/args.ts'
import { DEFAULT_FUNCTIONS, SOURCE_EXTENSIONS, extractKeys, type ExtractResult } from '../i18n/extract.ts'

export const I18N_SUBCOMMANDS = ['extract']

const IGNORED_DIRS = new Set(['node_modules', '.git', '.next', '.astro', '.svelte-kit', '.nuxt', '.output', '.vercel', '.turbo', 'dist', 'build', 'out', 'coverage'])
const MAX_FILE = 1_000_000
const MAX_FILES = 20_000
const BATCH = 100

const HELP = `UI dictionary

  separe i18n extract [paths…] [--dry-run] [--functions t,i18n.t,$t] [--ext .ts,.vue] [--lang en] [--unused] [--json]
      Scan JS/TS/JSX/TSX/Astro/Svelte/Vue files (default: the current directory) for t('key', params, 'Fallback')
      calls, print new, existing and unused keys, then register the new ones (status "new", source "extract").
      --dry-run      print only; register nothing
      --functions    translation function names (default ${DEFAULT_FUNCTIONS.join(', ')})
      --lang         language of the fallback texts (default: the project's default language)
      --unused       list every dictionary key the code no longer uses (otherwise the first 20); never deletes them

Target: --url <cms> --project <id> --token <token> (SEPARE_URL, SEPARE_TOKEN, or api.url/projectId in separe.config.*)
        or local: --project <id> on this machine's data directory (as the instance admin).
Permissions: dictionary:register registers keys; content:read also lists existing and unused keys.`

export interface I18nCliDeps extends ApiTargetDeps { cwd?: string; api?: CliApi }
type CliValues = Record<string, string | boolean | undefined>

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

export async function i18nCli(argv: string[], out: (s: string) => void = writeOut, deps: I18nCliDeps = {}): Promise<number> {
  const print = (x = '') => out(reflow(x, outWidth()) + '\n') // TES-811: wrapped to the terminal
  let parsed
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, strict: true, options: {
      url: { type: 'string' }, project: { type: 'string' }, token: { type: 'string' }, config: { type: 'string' },
      'dry-run': { type: 'boolean' }, functions: { type: 'string' }, ext: { type: 'string' }, lang: { type: 'string' }, unused: { type: 'boolean' },
      json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    } })
  } catch (e) { printError(e, { print }); return 1 }
  const v = parsed.values as CliValues
  const [sub, ...paths] = parsed.positionals
  if (v.help || !sub) { print(formatHelp(HELP)); return v.help ? 0 : 1 }
  if (!I18N_SUBCOMMANDS.includes(sub)) { printError(new CliError(`Unknown command: separe i18n ${sub}`, { code: 'unknown_command', hint: `separe i --help shows the subcommands and options` }), { print }); return 1 }
  const cwd = deps.cwd ?? process.cwd()
  const functions = list(v.functions) ?? DEFAULT_FUNCTIONS
  const exts = list(v.ext)?.map((x) => (x.startsWith('.') ? x : `.${x}`).toLowerCase()) ?? SOURCE_EXTENSIONS
  const dryRun = !!v['dry-run']
  const files = sourceFiles(paths, cwd, exts)
  const found: ExtractResult = extractKeys(files.map((f) => ({ path: relative(cwd, f) || f, content: readFileSync(f, 'utf8') })), functions)

  let api: CliApi | undefined = deps.api
  try {
    if (!api) {
      const cfg = await loadSiteConfig(v, cwd)
      api = await apiTarget(v, cfg, { app: deps.app, fetch: deps.fetch })
    }
    const missingPath = `/p/${encodeURIComponent(api.project)}/v1/i18n/dictionary/missing` // TES-517: the one registration route (the content API)
    // Existing and unused keys need content:read; a register-only token classifies the found keys with a dry run instead.
    let known: Set<string> | null = null
    try {
      const view = await api.call<{ entries: { key: string }[] }>('GET', '/i18n/dictionary')
      known = new Set(view.entries.map((e) => e.key))
    } catch (e) { if ((e as { status?: number }).status !== 403) throw e }
    const items = found.keys.map((k) => ({ key: k.key, ...(k.defaultValue !== undefined ? { defaultValue: k.defaultValue } : {}), ...(k.params.length ? { params: k.params } : {}) }))
    let fresh: string[]
    if (known) fresh = items.filter((k) => !known!.has(k.key)).map((k) => k.key)
    else {
      fresh = []
      for (let i = 0; i < items.length; i += BATCH) {
        const r = await api.request<{ created: string[] }>('POST', missingPath, { keys: items.slice(i, i + BATCH), source: 'extract', dryRun: true, ...(v.lang ? { lang: v.lang } : {}) })
        fresh.push(...r.created)
      }
    }
    const freshSet = new Set(fresh)
    const existing = items.filter((k) => !freshSet.has(k.key)).map((k) => k.key)
    const used = new Set(found.keys.map((k) => k.key))
    const unused = known ? [...known].filter((k) => !used.has(k)).sort() : null
    const created: string[] = []
    if (!dryRun && fresh.length) {
      const todo = items.filter((k) => freshSet.has(k.key))
      for (let i = 0; i < todo.length; i += BATCH) {
        const r = await api.request<{ created: string[] }>('POST', missingPath, { keys: todo.slice(i, i + BATCH), source: 'extract', ...(v.lang ? { lang: v.lang } : {}) })
        created.push(...r.created)
      }
    }
    const report = { files: files.length, dryRun, new: fresh, created, existing, unused, dynamic: found.dynamic, invalid: found.invalid, conflicts: found.conflicts }
    if (v.json) { print(JSON.stringify(report, null, 2)); return 0 }
    const byKey = new Map(found.keys.map((k) => [k.key, k]))
    print(`Scanned ${files.length} file(s) in ${api.label}: ${found.keys.length} key(s) in code, ${fresh.length} new, ${existing.length} existing${unused ? `, ${unused.length} unused` : ''}`)
    if (fresh.length) {
      print(`\n${dryRun ? 'New (dry run, not registered)' : `Registered ${created.length} new key(s)`}`)
      for (const k of fresh) { const f = byKey.get(k)!; print(`  + ${k}${f.defaultValue !== undefined ? `  "${f.defaultValue}"` : ''}  (${f.uses[0].file}:${f.uses[0].line})`) }
    }
    if (unused?.length) {
      print('\nIn the dictionary but not found in the code (not deleted; check dynamic keys first)')
      for (const k of v.unused ? unused : unused.slice(0, 20)) print(`  - ${k}`)
      if (!v.unused && unused.length > 20) print(`  … ${unused.length - 20} more (--unused lists all)`)
    }
    if (!known) print('\nExisting and unused keys need a token with content:read; this one can only register keys.')
    if (found.dynamic.length || found.invalid.length || found.conflicts.length) print('\nWarnings')
    if (found.dynamic.length) print(`  ${found.dynamic.length} call(s) with a dynamic key cannot be extracted:`)
    for (const d of found.dynamic.slice(0, 10)) print(`  ! ${d.file}:${d.line}  ${d.code}`)
    for (const i of found.invalid.slice(0, 10)) print(`  ! ${i.file}:${i.line}  "${i.key}" is not a valid key (letters, digits and _, grouped with . or -)`)
    for (const c of found.conflicts.slice(0, 10)) print(`  ! ${c.key} has different fallbacks: ${c.values.map((x) => JSON.stringify(x)).join(', ')} (the first one is used)`)
    if (dryRun && fresh.length) print('\nRun again without --dry-run to register the new keys.')
    return 0
  } catch (e) {
    printError(e, { print })
    return 1
  } finally {
    if (!deps.api) api?.close()
  }
}
