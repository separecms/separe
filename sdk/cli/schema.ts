// SPDX-License-Identifier: MIT

// TES-002: `separe schema diff | deploy | pull` and `separe plugins list`.
// Targets: a remote server (--url/--project/--token or the config's api block) or, where the server is installed,
// this machine's data directory.
// Exit codes: 0 ok · 1 error (or, with --exit-code, `diff` found changes) · 2 deploy blocked: a breaking change would make
// existing documents fail validation and --force was not given (TES-149: the same rule as the API).
import { parseArgs } from './args.ts'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { extname, isAbsolute, join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { ConfigError, importHint, type LoadedConfig } from './config.ts'
import { defineSchema, definePlugin } from '../schema.js'
import type { SchemaDefinition, TypeDef } from '../../src/schema/types.ts'
import type { SchemaSaveResult } from '../../src/schema/service.ts'
import { isObj, stableStringify } from './json.ts'
import { writeOut, writeErr, CliError, printError, reflow, outWidth, formatHelp, c, plural, table as kitTable } from './tty.ts'
import { str } from './args.ts'
import { siteRemote, remoteJson, remoteFetch, projectPath, loadSiteConfig, type Remote, type FetchLike } from './remote.ts'
import { loadStructureFile, toStructure } from './structure.ts'
import { localServer, localEngine, hasLocalServer } from './local-backend.ts'
import { SepareError } from './errors.ts'
import type { SchemaOwner } from '../../src/schema/owner.ts'
import type { DashboardDeployOutcome, DashboardChange } from '../../src/dashboards/service.ts'

export const EXIT = { ok: 0, error: 1, changes: 1, blocked: 2 } as const

/** 0.17: the result of a deploy (or its dry run): the schema plan, plus the Structure and the dashboard (TES-725) when sent. */
export type DeployResult = SchemaSaveResult & { structure?: StructureOutcome; dashboard?: DashboardDeployOutcome }
/** What a deploy sends besides the schema: undefined leaves a part as it is, null sets its default. */
interface DeployParts { structure: unknown; dashboard: unknown }
type Owner = 'code' | 'live'

interface Target {
  label: string
  /** Stored (user) schema, without plugin types. */
  pull(): Promise<{ version: number; schema: SchemaDefinition }>
  /** The pulled schema as separe.config.ts code (defineType / defineForm): the server writes it (GET /schema/code). */
  code(pulled: { version: number; schema: SchemaDefinition }): Promise<string>
  /** POST /schema/deploy: the schema and (unless undefined) the Structure and the dashboard (null = the default one). */
  deploy(def: SchemaDefinition, parts: DeployParts, opts: { dryRun: boolean; force: boolean; takeover: boolean }): Promise<DeployResult>
  owner(): Promise<SchemaOwner>
  setOwner(owner: SchemaOwner, dryRun: boolean): Promise<{ from: SchemaOwner; owner: SchemaOwner; changed: boolean; saved: boolean; note: string; types: string[] }>
  plugins(): Promise<{ name: string; version: string; enabled: boolean; title?: string }[]>
  /** TES-148: JSON Schema 2020-12 of the stored documents. */
  jsonSchema(): Promise<unknown>
  /** The stored Structure: `custom` is what was deployed or edited, `structure` what is in effect (the default when none is). */
  structure(): Promise<{ custom: unknown; structure: unknown; source: string; version: number }>
  /** TES-725: the project dashboard as defineDashboard code (GET /v1/dashboards/project/<id>/definition/code). */
  dashboardCode(): Promise<string>
  dashboardOwner(): Promise<Owner>
  setDashboardOwner(owner: Owner, dryRun: boolean): Promise<{ from: Owner; owner: Owner; changed: boolean; saved: boolean; note: string }>
  close(): Promise<void>
}

const USAGE = `Usage:
  separe schema diff   [target] [--schema file] [--exit-code] [--json]
  separe schema deploy [target] [--schema file] [--force] [--dry-run] [--takeover] [--json] [--structure file] [--skip-structure] [--skip-dashboard]
                        deploys the schema, the Structure (config \`structure\`; none = the default Structure) and the
                        project dashboard (config \`dashboard\`, defineDashboard; none = the dashboard stays as it is)
                        --takeover: replace a schema or a dashboard an admin took over for live editing (owner "live")
  separe schema pull   [target] [--out schema.ts|schema.json] [--format ts|json|json-schema|structure|dashboard]
                        ts: defineType / defineForm code for separe.config.ts
                        structure: the stored Structure as JSON (deploy it back as "structure" in separe.config.ts)
                        dashboard: the project dashboard as defineDashboard code (deploy it back as "dashboard")
                        json-schema: JSON Schema 2020-12 of the stored documents (for validators and code generators)
  separe schema owner  [target] [code|live] [--dashboard] [--dry-run] [--json]
                        show or change who owns the schema, or with --dashboard the project dashboard (admin token)
  separe schema import-acf <acf-export.json> [--out schema.ts|schema.json] [--json]   convert ACF field groups (server CLI: separe-server)
  separe plugins list  [target] [--check] [--json]

Target (defaults come from separe.config.* in the current directory, or --config, then SEPARE_URL,
SEPARE_PROJECT_ID and SEPARE_TOKEN, then the stored separe login):
  --url https://cms.example.com --project <id> --token <schema:write token>   remote server
  --project <id> without --url, where the server is installed                this machine's data directory (SEPARE_DATA_DIR)`

export async function schemaCli(argv: string[], out: (s: string) => void = writeOut, deps: { fetch?: FetchLike } = {}): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv, allowPositionals: true, strict: true,
    options: {
      config: { type: 'string' }, url: { type: 'string' }, project: { type: 'string' }, token: { type: 'string' },
      schema: { type: 'string' }, out: { type: 'string' }, format: { type: 'string' }, dataset: { type: 'string' }, structure: { type: 'string' }, 'skip-structure': { type: 'boolean' },
      'skip-dashboard': { type: 'boolean' }, dashboard: { type: 'boolean' },
      force: { type: 'boolean' }, takeover: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, 'exit-code': { type: 'boolean' }, json: { type: 'boolean' }, check: { type: 'boolean' }, help: { type: 'boolean' },
    },
  })
  const [group, sub] = positionals
  const print = (s = '') => out(reflow(s, outWidth()) + '\n') // TES-811: wrapped to the terminal
  if (values.help || !sub) { print(formatHelp(USAGE)); return values.help ? EXIT.ok : EXIT.error }
  let target: Target | undefined
  try {
    // The ACF converter is engine code (AGPL): the server CLI runs it.
    if (group === 'schema' && sub === 'import-acf') return localEngine('separe schema import-acf').importAcfCli(positionals[2], values, print)
    const cfg = await loadSiteConfig(values, process.cwd())
    target = await resolveTarget(values, cfg, deps.fetch, { serverOnly: group === 'plugins' })
    if (group === 'schema' && (sub === 'diff' || sub === 'deploy')) return await diffOrDeploy(sub, target, cfg, values, print)
    if (group === 'schema' && sub === 'pull') return await pull(target, values, print)
    if (group === 'schema' && sub === 'owner') return await ownerCmd(target, positionals[2], values, print)
    if (group === 'plugins' && sub === 'list') return await listPlugins(target, cfg, values, print)
    printError(new CliError(`Unknown command: separe ${group} ${sub}`, { code: 'unknown_command', hint: `separe ${group} --help shows the subcommands and options` }), { print: (l) => writeErr(`${l}\n`) })
    return EXIT.error
  } catch (e) {
    // TES-811: the one error layout (TES-686: schema issues, one per line with their code and hint, are its details)
    printError(e, { print: (l) => writeErr(`${l}\n`), json: !!values.json })
    return EXIT.error
  } finally {
    await target?.close()
  }
}

// ------------------------------------------------------------------------------------------------ config & targets

type Values = Record<string, string | boolean | undefined>

/** A remote server in the CLI's one order (sdk/cli/remote.ts siteRemote()), else this machine's data directory. */
async function resolveTarget(values: Values, cfg: LoadedConfig | undefined, fetch?: FetchLike, opts: { serverOnly?: boolean } = {}): Promise<Target> {
  const remote = siteRemote(values, cfg, { fetch, read: 'fallback' })
  // TES-473: without a remote, the server CLI works on this machine's data directory, like the other commands (the
  // client CLI says it needs the server, and how to pass --url).
  if (!remote) return localTarget(str(values.project) ?? cfg?.config.projectId ?? process.env.SEPARE_PROJECT_ID, opts)
  if (!remote.project) throw new CliError('No project: pass --project, set projectId in separe.config.ts, or SEPARE_PROJECT_ID')
  return remoteTarget(remote)
}

/** TES-313: the schema API over the shared remote client. */
function remoteTarget(r: Remote): Target {
  const req = async (method: string, path: string, body?: unknown) => {
    try {
      return await remoteJson(r, method, projectPath(r, path), { body })
    } catch (e) {
      if (!(e instanceof CliError)) throw e
      if (e.status === 403) e.hint ??= path === '/schema/owner' ? 'Changing the schema owner needs an admin token' : 'The token needs schema:write (deploy) or content:read (diff/pull)'
      // A blocked deploy's changes are shown by the plan, not as error details.
      if (e.details && typeof e.details === 'object' && 'changes' in e.details) e.details = undefined
      throw e
    }
  }
  // TES-725: the project dashboard has its own routes (/v1/dashboards/project/<id>).
  const dashboard = `/v1/dashboards/project/${encodeURIComponent(r.project!)}`
  const dreq = async (method: string, path: string, body?: unknown) => {
    try { return await remoteJson(r, method, `${dashboard}${path}`, { body }) } catch (e) {
      if (e instanceof CliError && e.status === 403) e.hint ??= path === '/owner' ? 'Changing the dashboard owner needs an admin token' : 'The token needs content:read'
      throw e
    }
  }
  return {
    label: `${r.url} (project ${r.project})`,
    async pull() {
      const r = await req('GET', '/schema')
      return { version: r.version, schema: { types: (r.schema.types as TypeDef[]).filter((t) => !t.plugin) } }
    },
    deploy: (def, parts, opts) => req('POST', '/schema/deploy', {
      schema: def, ...(parts.structure === undefined ? {} : { structure: parts.structure }), ...(parts.dashboard === undefined ? {} : { dashboard: parts.dashboard }),
      dryRun: opts.dryRun, force: opts.force, takeover: opts.takeover,
    }),
    async owner() { return (await req('GET', '/schema/owner')).owner },
    setOwner: (owner, dryRun) => req('PUT', '/schema/owner', { owner, dryRun }),
    async plugins() { return (await req('GET', '/plugins')).plugins },
    jsonSchema: () => req('GET', '/schema/json-schema'),
    structure: () => req('GET', '/structure'),
    async dashboardCode() {
      try { return await (await remoteFetch(r, 'GET', `${dashboard}/definition/code`, { headers: { accept: 'text/plain' } })).text() } catch (e) {
        if (e instanceof CliError && e.status === 403) e.hint ??= 'The token needs schema:write'
        throw e
      }
    },
    async dashboardOwner() { return (await dreq('GET', '')).dashboard.owner ?? 'live' },
    setDashboardOwner: (owner, dryRun) => dreq('PUT', '/owner', { owner, dryRun }),
    async code() {
      try { return await (await remoteFetch(r, 'GET', projectPath(r, '/schema/code'), { headers: { accept: 'text/plain' } })).text() } catch (e) {
        if (e instanceof CliError && e.status === 403) e.hint ??= 'The token needs content:read'
        throw e
      }
    },
    async close() {},
  }
}

/** This machine's data directory, opened in-process as the instance admin. */
async function localTarget(projectId: string | undefined, opts: { serverOnly?: boolean } = {}): Promise<Target> {
  const { loadConfig, App, structureService, schemaJsonSchema, localProjectId, schemaToCode, Dashboards, projectPlace, systemAccess } = localServer('separe schema without --url')
  const app = new App(loadConfig())
  // TES-690: `plugins list` on a server without projects still lists what is installed, with the server-wide switch.
  if (opts.serverOnly && !projectId && !app.admin.listProjects().length) {
    await app.plugins.loadFromEnv()
    return {
      label: `${app.config.dataDir} (no projects yet: ENABLED is the server-wide switch)`,
      async plugins() { return [...app.plugins.plugins.values()].map((lp) => ({ name: lp.name, version: lp.version, title: lp.def.title, enabled: app.plugins.instanceEnabled(lp.name) })) },
      async close() { await app.plugins.dispose(); app.admin.db.close() },
    } as Target
  }
  let pid: string
  try {
    pid = localProjectId(app, projectId, 'SEPARE_DATA_DIR selects the data directory; --url targets a remote server')
  } catch (e) { app.admin.db.close(); throw e }
  await app.plugins.loadFromEnv()
  // TES-725: the dashboard as the CLI (an admin of this machine's data directory).
  const dashboards = new Dashboards(app)
  const place = () => projectPlace(app, systemAccess(pid, 'cli'))
  return {
    label: `${app.config.dataDir} (project ${pid})`,
    async pull() { const s = app.admin.schema(pid); return { version: s.version, schema: s.definition } },
    async deploy(def, { structure, dashboard }, opts) {
      try {
        const r: DeployResult = app.schemas.save(pid, def, { author: 'cli', dryRun: opts.dryRun, force: opts.force, via: 'code', takeover: opts.takeover })
        // TES-343: the deploy replaces the Structure, so the stored one's stale items need no warning (the route does the same).
        if (structure !== undefined) r.warnings = r.warnings.filter((w) => w.code !== 'structure_references_unknown_type')
        if (r.saved) app.content.revalidateProject(pid) // now: the process exits right after (the server's job is deferred)
        if (structure !== undefined) {
          const svc = structureService(app)
          // 2026-12-02: a dry run's default Structure is generated from the schema it deploys, not the stored one.
          const o = { author: 'cli', dryRun: opts.dryRun, via: 'code' as const, takeover: opts.takeover, schema: r.changes.length && !r.saved ? app.schemas.preview(pid, def) : undefined }
          try {
            const before = stableStringify(svc.state(pid).custom)
            const s = structure === null ? svc.reset(pid, o) : svc.save(pid, structure, o)
            r.structure = { saved: s.saved, version: s.version, source: s.source, items: s.structure.items.length, warnings: s.warnings.length, changed: s.saved || before !== stableStringify(s.source === 'custom' ? s.structure : null) }
          } catch (e) {
            if (!(e instanceof SepareError) || e.code !== 'invalid_structure') throw e
            r.structure = { error: e.message, issues: e.details, pendingSchema: r.changes.length > 0 && !r.saved, changed: true }
          }
        }
        if (dashboard !== undefined) r.dashboard = dashboards.deploy(place(), dashboard, { dryRun: opts.dryRun, takeover: opts.takeover })
        return r
      } catch (e) {
        if (e instanceof SepareError) throw new CliError(e.message, { status: e.status, code: e.code, details: e.code === 'schema_breaking_change' ? undefined : e.details, hint: e.hint })
        throw e
      }
    },
    async code(pulled) { return schemaToCode(pulled.schema, pulled.version) },
    async owner() { return app.schemas.owner(pid) },
    async setOwner(owner, dryRun) { return app.schemas.setOwner(pid, owner, { dryRun }) },
    async jsonSchema() {
      const project = app.project(pid)
      return schemaJsonSchema(app.schemas.get(pid), { locales: project.settings.i18n.languages.map((l) => l.id), title: project.name })
    },
    async structure() { return structureService(app).state(pid) },
    async dashboardCode() { return dashboards.code(place()) },
    async dashboardOwner() { return dashboards.view(place()).dashboard.owner },
    async setDashboardOwner(owner, dryRun) { return dashboards.setOwner(place(), owner, { dryRun }) },
    async plugins() {
      const project = app.project(pid)
      return [...app.plugins.plugins.values()].map((lp) => ({ name: lp.name, version: lp.version, title: lp.def.title, enabled: app.plugins.isEnabled(project, lp.name) }))
    },
    async close() { await app.plugins.dispose(); app.admin.db.close() },
  }
}

async function localSchema(values: Values, cfg: LoadedConfig | undefined): Promise<{ schema: SchemaDefinition; from: string }> {
  const file = str(values.schema)
  if (file) {
    const abs = resolve(file)
    if (!existsSync(abs)) throw new CliError(`--schema ${abs} not found`)
    let raw: unknown
    try {
      if (abs.endsWith('.json')) raw = JSON.parse(readFileSync(abs, 'utf8'))
      else { const m = await import(new URL(`file://${abs}`).href); raw = m.default ?? m.schema }
    } catch (e) { throw new CliError(`Could not load ${abs}: ${(e as Error).message}`, { hint: importHint(e, abs) }) }
    try { return { schema: defineSchema(raw as never) as SchemaDefinition, from: abs } } catch (e) { throw new CliError((e as Error).message) }
  }
  if (!cfg?.config.schema) throw new CliError('No local schema: add `schema` to separe.config.ts or pass --schema <file>')
  return { schema: cfg.config.schema as SchemaDefinition, from: cfg.file }
}

// ------------------------------------------------------------------------------------------------ commands

/** Warnings the plan already shows with their hint (TES-343: stale Structure items, 0.17: removed fields with data). */
const PLAN_WARNINGS = new Set(['fields_removed_with_data', 'structure_references_unknown_type'])

async function diffOrDeploy(sub: 'diff' | 'deploy', target: Target, cfg: LoadedConfig | undefined, values: Values, print: (s?: string) => void): Promise<number> {
  const local = await localSchema(values, cfg)
  const parts: DeployParts = { structure: await localStructure(values, cfg), dashboard: await localDashboard(values, cfg) }
  const takeover = !!values.takeover
  const plan = await target.deploy(local.schema, parts, { dryRun: true, force: false, takeover })
  const dry = sub === 'diff' || !!values['dry-run']
  const changed = (p: DeployResult) => p.changes.length > 0 || !!p.structure?.changed || !!p.dashboard?.changed
  const liveBlock = plan.owner === 'live' && !takeover && !plan.firstDeploy // TES-468: a new project's first deploy takes it over
  // TES-725: a dashboard arranged in the Studio is replaced only with --takeover, like a live schema.
  const dashboardBlock = plan.dashboard?.code === 'dashboard_managed_live'
  const partError = (p: DeployResult) => (!!p.structure?.error && !p.structure.pendingSchema) || (!!p.dashboard?.error && !dashboardBlock)
  if (values.json && dry) { print(JSON.stringify(plan, null, 2)); return sub === 'diff' && values['exit-code'] && changed(plan) ? EXIT.changes : partError(plan) && sub === 'deploy' ? EXIT.error : EXIT.ok }
  if (!values.json) {
    print(`Schema ${sub}: ${local.from} → ${target.label} (server version ${plan.version}, owner ${plan.owner})`)
    print(renderPlan(plan))
    for (const w of plan.warnings ?? []) if (PLAN_WARNINGS.has(w.code)) writeErr(`! ${w.message}\n  hint: ${w.hint ?? ''}\n`)
    // TES-514: what the change leaves in stored documents (nothing is removed by a deploy).
    const di = plan.dataIntegrity
    if (di && di.added.issues > 0) {
      const kinds = Object.entries(di.addedKinds).filter(([, n]) => n).map(([k, n]) => `${k} ${n}`).join(', ')
      writeErr(`! This change leaves data the schema does not describe in stored documents (${kinds}); ${plural(di.documents, 'stored document version')} hold such data afterwards.\n  hint: ${di.hint ?? 'The Studio lists them in Schema › Data check'}\n`)
    }
    if (plan.structure) print(renderStructurePlan(plan.structure))
    if (plan.dashboard) print(renderDashboardPlan(plan.dashboard))
    if (liveBlock) writeErr(`! The schema is edited live (owner "live"). Deploying replaces the live schema: run \`separe schema pull --out schema.ts\` to keep live changes, then deploy with --takeover.\n`)
    if (dashboardBlock) writeErr('! The project dashboard was arranged in the Studio (owner "live"). Deploying replaces it: run `separe schema pull --format dashboard --out separe.dashboard.ts` to keep it, then deploy with --takeover.\n')
  }
  if (sub === 'diff') return values['exit-code'] && changed(plan) ? EXIT.changes : EXIT.ok
  if (values['dry-run']) { print('Dry run: nothing was saved.'); return partError(plan) ? EXIT.error : EXIT.ok }
  if (liveBlock) { if (values.json) print(JSON.stringify({ ...plan, saved: false, blocked: 'schema_managed_live' }, null, 2)); return EXIT.blocked }
  if (dashboardBlock) { if (values.json) print(JSON.stringify({ ...plan, saved: false, blocked: 'dashboard_managed_live' }, null, 2)); return EXIT.blocked }
  // TES-149: same rule as the API: --force is needed only when existing documents would fail validation.
  if (plan.forceRequired && !values.force) {
    const failing = Object.values(plan.impact).reduce((n, i) => n + i.wouldFail, 0)
    writeErr(`✖ Breaking changes: ${plural(failing, 'document')} would fail validation. Fix them, or re-run with --force to deploy anyway.\n`)
    if (values.json) print(JSON.stringify({ ...plan, saved: false, blocked: true }, null, 2))
    return EXIT.blocked
  }
  if (!changed(plan) && plan.owner === 'code') { if (values.json) print(JSON.stringify(plan, null, 2)); else print('Nothing to deploy.'); return EXIT.ok }
  const result = await target.deploy(local.schema, parts, { dryRun: false, force: !!values.force, takeover })
  if (values.json) print(JSON.stringify(result, null, 2))
  else {
    print(result.saved ? `✓ Deployed schema version ${result.version}.` : 'Schema: up to date.')
    for (const w of result.warnings ?? []) if (!PLAN_WARNINGS.has(w.code)) writeErr(`! ${w.message} (${w.paths.join(', ')})\n`)
    if (takeover && plan.owner === 'live' && !plan.firstDeploy) print('✓ The schema is managed in code again (owner "code").')
    else if (plan.firstDeploy) print('✓ The schema is managed in code from now on (owner "code"): change it in separe.config.ts and deploy.')
    if (result.structure?.error) {
      writeErr(`✖ Structure not deployed: ${result.structure.error}\n`)
      if (Array.isArray(result.structure.issues)) for (const d of (result.structure.issues as { path?: string; message?: string }[]).slice(0, 20)) writeErr(`  ${d.path ?? ''}  ${d.message ?? JSON.stringify(d)}\n`)
    } else if (result.structure) print(result.structure.saved ? `✓ Deployed the ${result.structure.source === 'default' ? 'default ' : ''}Structure (version ${result.structure.version}, ${result.structure.items} top-level items).` : 'Structure: up to date.')
    const d = result.dashboard
    if (d?.error) writeErr(`✖ Dashboard not deployed: ${d.code ? `${d.code}: ` : ''}${d.error}\n${d.hint ? `  hint: ${d.hint}\n` : ''}`)
    else if (d) {
      print(d.saved ? `✓ Deployed the ${d.source === 'default' ? 'default ' : ''}project dashboard (${plural(d.sections, 'section')}, ${plural(d.widgets, 'widget')}).` : 'Dashboard: up to date.')
      if (d.saved && d.from === 'live') print('✓ The project dashboard is managed in code from now on (owner "code"): the Studio shows it read-only.')
    }
  }
  return result.structure?.error || result.dashboard?.error ? EXIT.error : EXIT.ok
}

/** TES-725: the dashboard to deploy: the config's `dashboard` (defineDashboard), null for the default; undefined leaves it as it is. */
async function localDashboard(values: Values, cfg: LoadedConfig | undefined): Promise<unknown> {
  if (values['skip-dashboard']) return undefined
  const v = cfg?.config.dashboard
  if (v === undefined || v === null) return v
  try {
    const { defineDashboard } = await import('../dashboard.js')
    return defineDashboard(v as never)
  } catch (e) { throw new CliError(`Cannot load the dashboard: ${(e as Error).message}`, { hint: 'dashboard in separe.config.ts is defineDashboard({ sections: [...] }) from \'separe/dashboard\'' }) }
}

const CHANGE_MARK: Record<DashboardChange['kind'], string> = {
  section_added: '+', section_removed: '-', section_changed: '~', section_moved: '>', widget_added: '+', widget_removed: '-', widget_changed: '~', widget_moved: '>',
}
function renderDashboardPlan(p: DashboardDeployOutcome): string {
  if (p.error) return `\nDashboard: not deployed — ${p.code ? `${p.code}: ` : ''}${p.error}${p.hint ? `\n  hint: ${p.hint}` : ''}`
  const what = p.source === 'default' ? 'the default dashboard' : `${plural(p.sections, 'section')}, ${plural(p.widgets, 'widget')}`
  const lines = [`\nDashboard: ${what}, valid, ${p.changed ? 'will be updated' : 'up to date'}${p.from === 'live' ? ' (from now on managed in code: the Studio shows it read-only)' : ''}.`]
  for (const c of (p.changes ?? []).slice(0, 40)) {
    const name = c.kind.startsWith('section') ? `section ${c.key}` : `widget ${c.key}${c.widget && c.widget !== c.key ? ` (${c.widget})` : ''}`
    const where = c.kind === 'widget_moved' && c.from ? ` to ${c.section} (from ${c.from})` : c.kind.startsWith('widget') && c.section ? ` in ${c.section}` : ''
    lines.push(`  ${CHANGE_MARK[c.kind]} ${name}${where}${c.fields?.length ? `: ${c.fields.join(', ')}` : ''}${c.kind.endsWith('moved') && !c.from ? ' (moved)' : ''}`)
  }
  if ((p.changes?.length ?? 0) > 40) lines.push(`  … and ${p.changes!.length - 40} more`)
  return lines.join('\n')
}

interface StructureOutcome { items?: number; source?: 'custom' | 'default'; changed?: boolean; saved?: boolean; version?: number; warnings?: number | unknown[]; error?: string; pendingSchema?: boolean; issues?: unknown }

/** The Structure to deploy: --structure <file>, else the config's `structure`, else null (the default Structure); undefined with --skip-structure. */
async function localStructure(values: Values, cfg: LoadedConfig | undefined): Promise<unknown> {
  if (values['skip-structure']) return undefined
  const file = str(values.structure)
  try {
    if (file) return await loadStructureFile(file)
    return cfg?.config.structure === undefined ? null : await toStructure(cfg.config.structure)
  } catch (e) { throw new CliError(`Cannot load the Structure: ${(e as Error).message}`) }
}

function renderStructurePlan(p: StructureOutcome): string {
  if (p.error) {
    const issues = Array.isArray(p.issues) ? (p.issues as { path?: string; message?: string }[]).slice(0, 10).map((i) => `\n  ${i.path || '(root)'}  ${i.message}`).join('') : ''
    return `\nStructure: invalid${p.pendingSchema ? ' against the current schema (it may pass once the schema is deployed)' : ''} — ${p.error}${issues}`
  }
  const warnings = Array.isArray(p.warnings) ? p.warnings.length : p.warnings ?? 0
  // 2026-12-02: without `structure` in the config, the deploy sets the default Structure (generated from the schema): say so.
  return `\nStructure: ${p.source === 'default' ? 'the default (generated from the schema), ' : ''}${plural(p.items, 'top-level item')}, valid${warnings ? ` with ${plural(warnings, 'warning')}` : ''}, ${p.changed ? 'will be updated' : 'up to date'}.`
}

async function ownerCmd(target: Target, next: string | undefined, values: Values, print: (s?: string) => void): Promise<number> {
  if (values.dashboard) return dashboardOwnerCmd(target, next, values, print)
  if (next === undefined) {
    const owner = await target.owner()
    if (values.json) print(JSON.stringify({ owner }))
    else print(owner === 'code' ? 'Schema owner: code (deployed with `separe schema deploy`; live edits are refused).' : 'Schema owner: live (edited in the Studio or over MCP; `separe schema deploy` needs --takeover).')
    return EXIT.ok
  }
  if (next !== 'code' && next !== 'live') throw new CliError('Usage: separe schema owner [code|live] [--dry-run]')
  const r = await target.setOwner(next, !!values['dry-run'])
  if (values.json) { print(JSON.stringify(r, null, 2)); return EXIT.ok }
  print(r.changed ? `${values['dry-run'] ? 'Would change' : '✓ Changed'} the schema owner: ${r.from} → ${r.owner} (${plural(r.types.length, 'type')}).` : `The schema owner is already "${r.owner}".`)
  if (r.changed) print(r.note)
  return EXIT.ok
}

/** TES-725: `separe schema owner [code|live] --dashboard`: who arranges the project dashboard. */
async function dashboardOwnerCmd(target: Target, next: string | undefined, values: Values, print: (s?: string) => void): Promise<number> {
  if (next === undefined) {
    const owner = await target.dashboardOwner()
    if (values.json) print(JSON.stringify({ owner }))
    else print(owner === 'code' ? 'Dashboard owner: code (deployed with `separe schema deploy`; the Studio shows it read-only).' : 'Dashboard owner: live (project admins arrange it in the Studio; once arranged, a deploy with `dashboard` needs --takeover).')
    return EXIT.ok
  }
  if (next !== 'code' && next !== 'live') throw new CliError('Usage: separe schema owner [code|live] --dashboard [--dry-run]')
  const r = await target.setDashboardOwner(next, !!values['dry-run'])
  if (values.json) { print(JSON.stringify(r, null, 2)); return EXIT.ok }
  print(r.changed ? `${values['dry-run'] ? 'Would change' : '✓ Changed'} the dashboard owner: ${r.from} → ${r.owner}.` : `The dashboard owner is already "${r.owner}".`)
  if (r.changed) print(r.note)
  return EXIT.ok
}

export function renderPlan(plan: SchemaSaveResult): string {
  if (!plan.changes.length) return 'No changes: the schema is up to date.'
  const lines: string[] = ['']
  const mark = (k: string) => (k.endsWith('_added') && !k.includes('required') ? '+' : k.endsWith('_removed') ? '-' : '~')
  lines.push(...table(['', 'CHANGE', 'PATH', ''], plan.changes.map((c) => [mark(c.kind), c.kind, c.path, c.breaking ? 'BREAKING' : ''])))
  const impact = Object.entries(plan.impact).filter(([, i]) => i.documents > 0)
  if (impact.length) {
    lines.push('', 'Impact:')
    lines.push(...table(['TYPE', 'DOCUMENTS', 'WOULD FAIL', 'SAMPLE'], impact.map(([t, i]) => [t, String(i.documents), String(i.wouldFail), i.sample.join(', ')])))
  }
  const breaking = plan.changes.filter((c) => c.breaking).length
  const failing = impact.reduce((n, [, i]) => n + i.wouldFail, 0)
  lines.push('', `${plural(plan.changes.length, 'change')}, ${breaking} breaking, ${plural(failing, 'document')} would fail validation.`)
  if (breaking) lines.push(plan.forceRequired ? 'Deploying needs --force (documents would fail validation).' : 'Breaking, but no existing document fails: deploys without --force (with a warning).')
  return lines.join('\n')
}

/**
 * TES-811: the kit's table: a muted header, column widths from the content, cut at the terminal's edge. The diff
 * marker (+ added, - removed, ~ changed) and BREAKING take the status colours.
 */
function table(head: string[], rows: string[][]): string[] {
  const markColor: Record<string, (s: string) => string> = { '+': c.success, '-': c.error, '~': c.warning, '>': c.muted, BREAKING: c.error, yes: c.success }
  return kitTable(rows, { header: head, width: process.stdout.isTTY ? outWidth() : Infinity, style: (cell, _col, row) => (row < 0 ? c.muted(cell) : markColor[cell]?.(cell) ?? cell) }).split('\n')
}

async function pull(target: Target, values: Values, print: (s?: string) => void): Promise<number> {
  const outFile = str(values.out)
  const format = str(values.format) ?? (outFile && ['.ts', '.mts', '.js', '.mjs'].includes(extname(outFile)) ? 'ts' : 'json')
  if (format !== 'ts' && format !== 'json' && format !== 'json-schema' && format !== 'structure' && format !== 'dashboard') throw new CliError('--format must be ts, json, json-schema, structure or dashboard')
  if (format === 'dashboard') { // TES-725
    const text = await target.dashboardCode()
    if (outFile) { writeFileSync(resolve(outFile), text); print(`✓ Wrote the project dashboard to ${outFile}: add it to separe.config.ts as \`dashboard\``) } else process.stdout.write(text)
    return EXIT.ok
  }
  if (format === 'structure') { // TES-517: was `separe structure pull`
    const st = await target.structure()
    const text = JSON.stringify(st.custom ?? st.structure, null, 2) + '\n'
    if (outFile) { writeFileSync(resolve(outFile), text); print(`✓ Wrote the Structure (${st.source}, version ${st.version}) to ${outFile}`) } else process.stdout.write(text)
    return EXIT.ok
  }
  if (format === 'json-schema') { // TES-148
    const js = await target.jsonSchema()
    const text = JSON.stringify(js, null, 2) + '\n'
    if (outFile) { writeFileSync(resolve(outFile), text); print(`✓ Wrote the JSON Schema to ${outFile}`) } else process.stdout.write(text)
    return EXIT.ok
  }
  const pulled = await target.pull()
  const version = pulled.version
  const schema = pulled.schema
  const text = format === 'ts' ? await target.code(pulled) : stableStringify(schema, 2) + '\n'
  if (outFile) { writeFileSync(resolve(outFile), text); print(`✓ Wrote schema version ${version} (${schema.types.length} types) to ${outFile}`) } else out(text)
  return EXIT.ok
  function out(s: string) { process.stdout.write(s) }
}

async function listPlugins(target: Target, cfg: LoadedConfig | undefined, values: Values, print: (s?: string) => void): Promise<number> {
  const declared: { name: string; version: string; source: string }[] = []
  const problems: string[] = []
  for (const entry of cfg?.config.plugins ?? []) {
    try {
      const r = hasLocalServer() ? await localServer('separe plugins list').resolvePluginEntry(entry as never, cfg!.dir) : await declaredPlugin(entry, cfg!.dir)
      declared.push({ name: r.plugin.name, version: r.plugin.version, source: r.source })
    } catch (e) {
      problems.push(`config entry ${typeof entry === 'string' ? entry : ''} failed to load: ${(e as Error).message}`)
    }
  }
  const installed = await target.plugins()
  for (const d of declared) {
    const s = installed.find((p) => p.name === d.name)
    if (!s) problems.push(`${d.name} is declared in ${cfg!.file} but not installed on ${target.label}`)
    else if (s.version !== d.version) problems.push(`${d.name}: config has ${d.version}, server runs ${s.version}`)
    else if (!s.enabled) problems.push(`${d.name} is installed but disabled for this project`)
  }
  if (values.json) print(JSON.stringify({ target: target.label, installed, declared, problems }, null, 2))
  else {
    print(`Plugins on ${target.label}:`)
    if (!installed.length) print('  (none installed)')
    else print(table(['NAME', 'VERSION', 'ENABLED', 'IN CONFIG'], installed.map((p) => [p.name, p.version, p.enabled ? 'yes' : 'no', declared.some((d) => d.name === p.name) ? 'yes' : ''])).join('\n'))
    for (const p of problems) print(`! ${p}`)
  }
  return values.check && problems.length ? EXIT.error : EXIT.ok
}

export { ConfigError }

/**
 * The client CLI's reading of one `plugins: [...]` entry: the plugin's name and version. Manifests and compatibility
 * are the server's to check when it loads the plugin (src/plugins/config.ts resolvePluginEntry, used where the server
 * is installed).
 */
async function declaredPlugin(entry: unknown, baseDir: string): Promise<{ plugin: { name: string; version: string }; source: string }> {
  let use: unknown = isObj(entry) && 'use' in entry ? entry.use : entry
  const options = isObj(entry) && isObj(entry.options) ? entry.options : {}
  let source = 'inline'
  if (typeof use === 'string') {
    source = use
    let file: string
    if (use.startsWith('file:')) file = new URL(use).pathname
    else if (isAbsolute(use)) file = use
    else if (use.startsWith('.')) file = resolve(baseDir, use)
    else {
      try { file = createRequire(join(baseDir, 'noop.js')).resolve(use) } catch { throw new CliError(`Cannot find plugin package "${use}"`, { hint: `Install it next to the config: cd ${baseDir} && npm install ${use}` }) }
    }
    let mod: Record<string, unknown>
    try { mod = await import(pathToFileURL(file).href) } catch (e) { throw new CliError(`Cannot import plugin "${use}": ${(e as Error).message}`, { hint: importHint(e, file) }) }
    use = mod.default ?? mod.plugin
    if (typeof use === 'function') use = await (use as (o: unknown) => unknown)(options)
  }
  if (!isObj(use)) throw new CliError(`Plugin entry ${source === 'inline' ? '' : `"${source}" `}is not a plugin object (export default definePlugin({...}))`)
  const plugin = definePlugin(use as never) as { name: string; version: string }
  return { plugin: { name: plugin.name, version: plugin.version }, source: source === 'inline' ? `inline:${plugin.name}` : source }
}
