// TES-460 (0.79), TES-818: `separe-server database …`: the status (the schema migrations, the maintenance actions and the
// search index), the database maintenance of Server admin › Database & storage › Maintenance on the
// server (src/store/maintenance/). It opens the database of SEPARE_DATA_DIR or SEPARE_DATABASE_URL, takes the same lock as the server (one action at a time across every process) and records the run in
// the server's history and activity log. The CLI on the server needs no step-up confirmation; heavy actions ask on a
// terminal, or need --yes. In Docker:
//   docker compose exec separe separe-server database check
import { parseArgs } from '../../sdk/cli/args.ts'
import { printError, CliError } from '../../sdk/cli/tty.ts'
import { str } from '../../sdk/cli/args.ts'
import { unknownSubcommand } from '../../sdk/cli/commands.ts'
import type { App } from '../server/context.ts'
import { confirmDestructive, CANCELLED } from '../../sdk/cli/confirm.ts'
import type { RunRecord } from '../store/maintenance/index.ts'
import { unknownProject } from './local.ts'
import { helpText } from './help.ts'

export const DATABASE_SUBCOMMANDS = ['status', 'optimize', 'check', 'vacuum', 'reindex', 'unlock', 'rebuild-search']

function actionOf(sub: string, engine: 'sqlite' | 'postgres', v: Record<string, unknown>): string {
  if (sub === 'optimize' && engine === 'postgres') return 'analyze' // Postgres refreshes the statistics with ANALYZE
  if (sub === 'check') return v.quick ? 'quick-check' : 'integrity-check'
  if (sub === 'vacuum') {
    if (v.incremental && v.full) throw new CliError('--incremental and --full do not go together', { code: 'bad_request', hint: 'SQLite: --incremental returns free pages, plain vacuum rewrites the file. Postgres: --full is VACUUM FULL' })
    if (v.incremental) { if (engine === 'postgres') throw new CliError('Postgres has no incremental vacuum', { code: 'maintenance_unavailable', hint: 'separe-server database vacuum runs VACUUM (ANALYZE), online' }); return 'incremental-vacuum' }
    return engine === 'postgres' && v.full ? 'vacuum-full' : 'vacuum'
  }
  return sub
}

const ago = (iso: string) => { const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000); return s < 90 ? `${Math.round(s)} s ago` : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 129600 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} days ago` }
const size = (n: number | null | undefined) => (n === null || n === undefined ? '—' : n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : n >= 1024 ** 2 ? `${(n / 1024 ** 2).toFixed(1)} MB` : `${Math.round(n / 1024)} KB`)
const secs = (s: number) => (s < 90 ? `~${s} s` : `~${Math.round(s / 60)} min`)

export async function databaseCli(argv: string[]): Promise<number> {
  let v: Record<string, string | boolean | undefined>, pos: string[]
  try {
    ({ values: v, positionals: pos } = parseArgs({
      args: argv, allowPositionals: true, strict: true,
      options: { json: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, yes: { type: 'boolean', short: 'y' }, database: { type: 'string' }, quick: { type: 'boolean' },
        incremental: { type: 'boolean' }, full: { type: 'boolean' }, force: { type: 'boolean' }, project: { type: 'string' }, dataset: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
    }))
  } catch (e) { printError(e); return 2 }
  const sub = pos[0]
  if (v.help || !sub) { console.log(helpText('database')); return v.help ? 0 : 1 } // TES-467: a bare group exits 1
  if (!DATABASE_SUBCOMMANDS.includes(sub)) { const u = unknownSubcommand('database', sub); printError(new CliError(u.message, u)); return 1 }
  // TES-654: the migrations are read before the App is opened, which would migrate the database.
  let migrations: import('./migrate.ts').MigrationsReport | undefined
  if (sub === 'status') {
    try { migrations = await (await import('./migrate.ts')).migrationsReport() } catch (e) { printError(e, { json: !!v.json, ...(v.json ? { print: (l: string) => console.log(l) } : {}) }); return 1 }
    // A database the next start would migrate (or refuse) is not opened: status never migrates.
    if (migrations.state !== 'current') {
      if (v.json) console.log(JSON.stringify({ migrations: migrations.json }, null, 2))
      else console.log([...migrations.lines, '', migrations.state === 'none' ? '' : 'Maintenance and the search index: after the server has started on this database.'].join('\n').trimEnd())
      return migrations.state === 'unknown' ? 1 : 0
    }
  }

  const { loadConfig } = await import('../config.ts')
  const { App } = await import('../server/context.ts')
  const m = await import('../store/maintenance/index.ts')
  const app = new App(loadConfig())
  try {
    if (sub === 'status') {
      searchModule = await import('../search/service.ts')
      const view = m.maintenanceView(app)
      const search = searchStatus(app, str(v.project))
      if (v.json) console.log(JSON.stringify({ migrations: migrations!.json, ...view, search }, null, 2))
      else console.log([...migrations!.lines, '', renderStatus(view), renderSearch(search)].join('\n'))
      return 0
    }
    if (sub === 'rebuild-search') {
      const out = await rebuildSearch(app, { project: str(v.project), dataset: str(v.dataset) })
      if (v.json) console.log(JSON.stringify({ rebuilt: out }, null, 2))
      else if (!out.length) console.log('No projects in this data directory: nothing to rebuild.')
      else for (const r of out) console.log(`✓ ${r.project}/${r.dataset}: ${r.documents} documents, ${r.rows} rows in ${r.ms} ms`)
      return 0
    }
    if (sub === 'unlock') {
      const r = m.unlockMaintenance(app, { force: !!v.force })
      if (v.json) console.log(JSON.stringify(r, null, 2))
      else console.log(r.cleared && r.forced ? `! ${r.message}` : r.message)
      return 0
    }
    const database = m.parseTarget(v.database)
    const action = actionOf(sub, m.targetEngine(app, database), v)
    const plan = m.planMaintenance(app, { action, database })
    if (v['dry-run']) {
      if (v.json) console.log(JSON.stringify(plan, null, 2))
      else console.log(renderPlan(plan))
      return plan.ok ? 0 : 1
    }
    if (plan.action.heavy) {
      const how = plan.pauses ?? plan.action.locks
      const what = plan.action.id === 'reindex' ? `every index of the ${database} database (REINDEX rebuilds them). ${how}` : `the ${database} database's files (${plan.action.title.toLowerCase()} rewrites them). ${how}`
      if (!(await confirmDestructive(what, { yes: !!v.yes, json: !!v.json, command: `separe-server database ${sub}` }))) { console.error(CANCELLED); return 1 }
    }
    const started = m.startMaintenance(app, { action, database }, { actor: { kind: 'system', id: 'cli', label: 'separe-server database' }, via: 'cli' })
    // TES-460 (review): Ctrl-C or a stop of the container records the run as interrupted and releases the lock (as far as
    // the database lets this process write; a holder whose process is gone counts as gone for everyone else).
    const onSignal = (sig: NodeJS.Signals) => {
      m.abortMaintenance(app)
      console.error(`\n${started.title} interrupted (${sig}).`)
      try { app.admin.db.close() } catch { /* closed */ }
      process.exit(sig === 'SIGINT' ? 130 : 143)
    }
    process.once('SIGINT', onSignal)
    process.once('SIGTERM', onSignal)
    if (!v.json && plan.pauses) console.error(plan.pauses)
    if (!v.json) console.error(`${started.title} of the ${database} database: started (${secs(started.estimateSeconds)})…`)
    let r: RunRecord | null = started
    let shown = ''
    while (r && r.status === 'running') {
      r = await m.waitForRun(app, started.id, 2000)
      const p = r?.progress
      if (!v.json && p && process.stderr.isTTY) { const line = `  ${p.done}/${p.total}${p.step ? ` ${p.step}` : ''}`; if (line !== shown) { process.stderr.write(`\r${line.padEnd(60)}`); shown = line } }
    }
    process.off('SIGINT', onSignal)
    process.off('SIGTERM', onSignal)
    if (shown) process.stderr.write('\n')
    if (!r) throw new Error('The run was lost')
    if (v.json) console.log(JSON.stringify(r, null, 2))
    else console.log(renderRun(r))
    return r.status === 'ok' ? 0 : 1
  } catch (e) {
    if (v.json) printError(e, { json: true, print: (l) => console.log(l) })
    else printError(e)
    return 1
  } finally {
    ;(app.admin.db as unknown as { flush?: () => void }).flush?.()
    app.admin.db.close()
  }
}

type View = ReturnType<typeof import('../store/maintenance/index.ts').maintenanceView>
type Plan = ReturnType<typeof import('../store/maintenance/index.ts').planMaintenance>

function renderStatus(view: View): string {
  const lines: string[] = []
  if (view.running) lines.push(`Running: ${view.running.title} of the ${view.running.database} database since ${ago(view.running.startedAt)}${view.running.elsewhere ? ' (another process)' : ''}`, '')
  for (const t of view.targets) {
    lines.push(`${t.label} (${t.engine === 'postgres' ? `Postgres, schema ${t.postgres?.schema ?? ''}` : `SQLite, ${t.path}`})${t.exists ? `, ${size(t.bytes)}` : ', not created yet'}`)
    if (t.engine === 'sqlite' && t.exists) lines.push(`  free pages ${size(t.freeBytes)} · auto-vacuum ${t.autoVacuum}${t.disk ? ` · disk free ${size(t.disk.freeBytes)}` : ''}`)
    if (t.postgres) lines.push(`  amcheck ${t.postgres.amcheck ?? 'not installed'} · dead rows ${t.postgres.deadRows}${t.postgres.lastVacuum ? ` · last vacuum ${ago(t.postgres.lastVacuum)}` : ''}`)
    for (const a of t.actions) {
      const last = a.lastRun ? `last ${a.lastRun.status} ${ago(a.lastRun.finishedAt ?? a.lastRun.startedAt)}` : 'never run'
      lines.push(`  ${a.title.padEnd(20)} ${secs(a.estimateSeconds).padEnd(8)} ${a.heavy ? 'heavy ' : '      '} ${last}${a.available ? '' : ` · not now: ${a.unavailable?.message}`}`)
      lines.push(`  ${''.padEnd(20)} ${a.cli}`)
    }
    lines.push('')
  }
  lines.push(...view.notes)
  return lines.join('\n')
}

function renderPlan(p: Plan): string {
  const lines = [`${p.action.title} of the ${p.database} database (dry run)`, `  ${p.action.description}`, `  Locks: ${p.action.locks}`, `  Takes: ${secs(p.estimateSeconds)} (${p.estimateBasis === 'last run' ? 'from the last run' : 'from the size'})`]
  if (p.needs.freeBytes) lines.push(`  Needs free: ${size(p.needs.freeBytes.onDisk)} next to the database${p.needs.freeBytes.onTemp ? `, ${size(p.needs.freeBytes.onTemp)} in the temporary folder` : ''}`)
  if (p.pauses) lines.push(`  While it runs: ${p.pauses}`)
  if (p.action.warning) lines.push(`  Note: ${p.action.warning}`)
  if (p.lastRun) lines.push(`  Last run: ${p.lastRun.status} ${ago(p.lastRun.finishedAt ?? p.lastRun.startedAt)}`)
  lines.push(p.ok ? '  Ready to run.' : `  Cannot run now:\n${p.problems.map((x) => `    ${x.code}: ${x.message}\n      Next: ${x.hint}`).join('\n')}`)
  return lines.join('\n')
}

function renderRun(r: RunRecord): string {
  const head = r.error ? `✖ ${r.title} failed: ${r.error.message}` : `${r.status === 'ok' ? '✓' : '✖'} ${r.result?.summary ?? r.status} (${((r.ms ?? 0) / 1000).toFixed(1)} s)`
  const extra = [...(r.result?.problems ?? []).map((p) => `  ✖ ${p}`), ...(r.result?.warnings ?? []).map((w) => `  ! ${w}`)]
  return [head, ...extra].join('\n')
}

// ------------------------------------------------------------------------------------------------ search (TES-432)

function projectsOf(app: App, project?: string) {
  if (project) {
    if (!app.admin.project(project)) { const u = unknownProject(app, project, 'separe-server project list shows the projects'); throw new CliError(u.message, { code: 'not_found', hint: u.hint }) }
    return [app.project(project)]
  }
  return app.admin.listProjects().map((p) => app.project(p.id))
}

/** Rebuilds the full-text search index of the datasets; a running server picks it up at once (the index is in the database). */
export async function rebuildSearch(app: App, opts: { project?: string; dataset?: string }) {
  const { search } = await import('../search/service.ts')
  const svc = search(app)
  const out: { project: string; dataset: string; documents: number; rows: number; ms: number }[] = []
  const projects = projectsOf(app, opts.project)
  if (opts.dataset && projects.length !== 1) throw new CliError('--dataset needs --project', { code: 'bad_request', hint: 'separe database rebuild-search --project <id> --dataset <name>, or neither for every dataset' })
  for (const project of projects) {
    const datasets = opts.dataset ? [app.dataset(project, opts.dataset)] : app.admin.datasets(project.id)
    for (const ds of datasets) out.push({ project: project.id, ...(await svc.reindex(project, ds)) })
  }
  return out
}

type SearchStatus = ReturnType<typeof searchStatus>
function searchStatus(app: App, project?: string) {
  // A static import would load the search service for every database command; status is the only reader here.
  const { search } = searchModule!
  return projectsOf(app, project).map((p) => ({ project: p.id, ...search(app).status(p) }))
}
let searchModule: typeof import('../search/service.ts') | undefined

function renderSearch(s: SearchStatus): string {
  const lines = ['Search index']
  if (!s.length) lines.push('  No projects yet.')
  for (const p of s) {
    lines.push(`  ${p.project} (${p.engine}; typos: ${p.features.fuzzy}, words inside words: ${p.features.substring ? 'yes' : 'no'})${p.features.degraded ? `\n    ${p.features.degraded}` : ''}`)
    for (const d of p.datasets) lines.push(`    ${d.dataset}: ${d.state}, ${d.documents} documents, ${d.rows} rows${d.builtAt ? `, built ${d.builtAt}` : ''}`)
  }
  return lines.join('\n')
}
