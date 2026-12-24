// SPDX-License-Identifier: MIT

// TES-281, TES-818: automations as code, the automations part of `separe deploy` (./deploy.ts) and
// `separe pull automations`. Definitions live in automations/<id>.json in the site repository (or `automations` in
// separe.config.*: a folder, or the definitions themselves). A file may say `"enabled": true`: deploy then enables the
// automation (its new version, when the draft changed). Checking a definition is the engine's: where the server is
// installed it runs offline (./local-backend.ts); in the separe package the server checks it (PUT with dryRun).
// Lists, runs, enabling by hand and approval tasks are routes: `separe api GET automations` and the MCP tools.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { CliError, plural } from './tty.ts'
import { stableStringify } from './json.ts'
import { hasLocalServer, localEngine } from './local-backend.ts'
import type { CliApi } from './remote.ts'
import type { LoadedConfig } from './config.ts'

interface Definition { id: string; [k: string]: unknown }
interface Automation { id: string; enabled: boolean; draft: Definition; draftVersion: number; activeVersion: number | null; hasChanges: boolean; approval?: { state?: string } }
interface Issue { level: string; path: string; code: string; message: string; hint?: string }

/** One definition file: where it came from, the definition, and whether the file asks for it to be enabled. */
export interface LoadedAutomation { file: string; def: Definition; enable: boolean }

/** The automations folder of a repository: `automations` in separe.config.* when it is a path, else ./automations. */
export function automationsDir(cfg: LoadedConfig | undefined, cwd: string): string {
  const c = (cfg?.config as { automations?: unknown } | undefined)?.automations
  return typeof c === 'string' ? resolve(cfg!.dir, c) : resolve(cfg?.dir ?? cwd, 'automations')
}

/** Whether this repository has automations: definitions in separe.config.*, or a folder with .json files. */
export function hasAutomations(cfg: LoadedConfig | undefined, cwd: string): boolean {
  if (Array.isArray((cfg?.config as { automations?: unknown } | undefined)?.automations)) return true
  const dir = automationsDir(cfg, cwd)
  return existsSync(dir) && readdirSync(dir).some((f) => f.endsWith('.json'))
}

/** The definitions: `automations` of separe.config.* (definitions or a folder), else ./automations/*.json. */
export function loadAutomations(cfg: LoadedConfig | undefined, cwd: string): LoadedAutomation[] {
  const take = (file: string, raw: unknown): LoadedAutomation => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new CliError(`${file}: an automation definition is a JSON object`, { code: 'invalid_automation', hint: 'separe pull automations writes one file per automation' })
    const { enabled, ...def } = raw as Record<string, unknown>
    return { file, def: def as Definition, enable: enabled === true }
  }
  const c = (cfg?.config as { automations?: unknown } | undefined)?.automations
  if (Array.isArray(c)) return c.map((def, i) => take(`${basename(cfg!.file)}#automations[${i}]`, def))
  const dir = automationsDir(cfg, cwd)
  if (!existsSync(dir)) return []
  return readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => {
    const file = join(dir, f)
    try { return take(file, JSON.parse(readFileSync(file, 'utf8'))) } catch (e) { if (e instanceof CliError) throw e; throw new CliError(`${file}: ${(e as Error).message}`, { code: 'invalid_automation', hint: 'Fix the JSON, or pull the file again: separe pull automations' }) }
  })
}

const enc = encodeURIComponent
const fileText = (def: Definition, enabled: boolean) => stableStringify(enabled ? { ...def, enabled: true } : def, 2) + '\n'

/** One planned change: create, update, enable, or nothing. */
export interface AutomationChange { id: string; file: string; action: 'create' | 'update' | 'enable' | 'unchanged'; enable: boolean }
export interface AutomationsPlan { changes: AutomationChange[]; problems: string[] }

/**
 * The automations part of `separe deploy`: every definition checked (offline where the engine is installed, else by
 * the server's dry run), then compared with the server's draft. Nothing is saved; `applyAutomations` saves.
 */
export async function planAutomations(api: CliApi, list: LoadedAutomation[]): Promise<AutomationsPlan> {
  const problems: string[] = []
  const ids = new Map<string, string>()
  const invalid = new Set<string>()
  for (const { file, def } of list) {
    if (typeof def.id === 'string') {
      if (ids.has(def.id)) problems.push(`✖ ${file}: id "${def.id}" is also used by ${ids.get(def.id)}`)
      ids.set(def.id, file)
    }
    if (hasLocalServer()) {
      const { validateDefinition, summarizeIssues } = localEngine('separe deploy (automations)')
      const r = validateDefinition(def as never)
      if (!r.valid) { invalid.add(file); problems.push(`✖ ${file}: ${summarizeIssues(r)}`, ...issueLines(r.issues as Issue[])) }
    }
  }
  const changes: AutomationChange[] = []
  for (const { file, def, enable } of list) {
    if (invalid.has(file)) continue
    if (typeof def.id !== 'string') { problems.push(`✖ ${file}: no "id"`); continue }
    let cur: Automation | null = null
    try { cur = await api.call<Automation>('GET', `/automations/${enc(def.id)}`) } catch (e) { if ((e as { status?: number }).status !== 404) throw e }
    const same = !!cur && stableStringify(cur.draft) === stableStringify(def)
    if (!same) {
      // The server checks the definition too: offline checks cannot see plugin step types, credentials or the schema.
      try { await api.call('PUT', `/automations/${enc(def.id)}`, { definition: def, ...(cur ? { ifVersion: cur.draftVersion } : {}), dryRun: true }) } catch (e) {
        const x = e as { status?: number; message: string; details?: unknown }
        if (x.status !== 400 && x.status !== 422) throw e
        problems.push(`✖ ${file}: ${x.message}`, ...issueLines(Array.isArray(x.details) ? x.details as Issue[] : []))
        continue
      }
    }
    const needsEnable = enable && (!cur?.enabled || !same || !!cur.hasChanges)
    changes.push({ id: def.id, file, action: !cur ? 'create' : !same ? 'update' : needsEnable ? 'enable' : 'unchanged', enable: needsEnable })
  }
  return { changes, problems }
}

const issueLines = (issues: Issue[]) => issues.slice(0, 30).map((i) => `    ${i.level === 'warning' ? '!' : '✖'} ${i.path || '(root)'}  ${i.code}: ${i.message}${i.hint ? `\n        Next: ${i.hint}` : ''}`)

/** Saves the planned changes as drafts, and enables the ones whose file says `"enabled": true`. */
export async function applyAutomations(api: CliApi, list: LoadedAutomation[], plan: AutomationsPlan, print: (line: string) => void): Promise<void> {
  for (const c of plan.changes) {
    if (c.action === 'unchanged') continue
    const { def } = list.find((x) => x.def.id === c.id)!
    if (c.action !== 'enable') {
      let cur: Automation | null = null
      try { cur = await api.call<Automation>('GET', `/automations/${enc(c.id)}`) } catch (e) { if ((e as { status?: number }).status !== 404) throw e }
      await api.call('PUT', `/automations/${enc(c.id)}`, { definition: def, ...(cur ? { ifVersion: cur.draftVersion } : {}) })
      print(`  ✓ ${c.action === 'create' ? 'created' : 'updated'} ${c.id} (draft)`)
    }
    if (c.enable) {
      const a = await api.call<Automation>('PATCH', `/automations/${enc(c.id)}`, { enabled: true })
      print(a.approval?.state === 'pending' ? `  … ${c.id}: enabling waits for approval` : `  ✓ enabled ${c.id} (version ${a.activeVersion})`)
    }
  }
}

/** `separe pull automations`: every automation's draft into <dir>/<id>.json, with `"enabled": true` when it is on; resolves with the file names. */
export async function pullAutomations(api: CliApi, dir: string, name: string, print: (line: string) => void): Promise<{ written: string[]; unchanged: string[] }> {
  const r = await api.call<{ automations: Automation[] }>('GET', '/automations')
  mkdirSync(dir, { recursive: true })
  const written: string[] = [], unchanged: string[] = []
  for (const a of r.automations) {
    const file = join(dir, `${a.id}.json`)
    const text = fileText(a.draft, a.enabled)
    if (existsSync(file) && readFileSync(file, 'utf8') === text) { unchanged.push(`${a.id}.json`); continue }
    writeFileSync(file, text)
    written.push(`${a.id}.json`)
  }
  print(`✓ Pulled ${plural(r.automations.length, 'automation')} from ${api.label} into ${name}: ${written.length} written, ${unchanged.length} unchanged`)
  for (const f of written) print(`  ${f}`)
  return { written, unchanged }
}
