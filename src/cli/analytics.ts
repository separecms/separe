// TES-995: `separe-server analytics status|setup`: the database of the analytics, SQLite (analytics.db) or Postgres. The
// work is src/analytics/setup.ts; this reads the options, asks, and prints. The guide: docs/self-hosting/analytics.md.
import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs, refuseFlags, str } from '../../sdk/cli/args.ts'
import { CANCELLED, confirmDestructive } from '../../sdk/cli/confirm.ts'
import { unknownSubcommand } from '../../sdk/cli/commands.ts'
import { CliError, Prompter, answer, plural, printError, sayErr, success, sym } from '../../sdk/cli/tty.ts'
import { helpText } from './help.ts'
import type { Config } from '../config.ts'

export const ANALYTICS_SUBCOMMANDS = ['status', 'setup']
const TO = 'sqlite, main, postgres or postgres://…'

export async function analyticsCli(argv: string[]): Promise<number> {
  let v: Record<string, string | boolean | undefined>, pos: string[]
  try {
    ({ values: v, positionals: pos } = parseArgs({
      args: argv, allowPositionals: true, strict: true,
      options: { to: { type: 'string' }, schema: { type: 'string' }, 'no-history': { type: 'boolean' }, json: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, yes: { type: 'boolean', short: 'y' }, help: { type: 'boolean', short: 'h' } },
    }))
  } catch (e) { printError(e); return 2 }
  const sub = pos[0]
  if (v.help || !sub) { console.log(helpText('analytics')); return v.help ? 0 : 1 }
  if (!ANALYTICS_SUBCOMMANDS.includes(sub)) { const u = unknownSubcommand('analytics', sub); printError(new CliError(u.message, u)); return 1 }
  try { refuseFlags(v, 'analytics', sub, { to: ['setup'], schema: ['setup'], 'no-history': ['setup'], 'dry-run': ['setup'], yes: ['setup'] }) } catch (e) { printError(e); return 2 }
  try {
    const { loadConfig } = await import('../config.ts')
    const config = loadConfig()
    return sub === 'status' ? await status(config, !!v.json) : await setup(config, v)
  } catch (e) {
    printError(e, v.json ? { json: true, print: (l) => console.log(l) } : {})
    return 1
  }
}

const size = (n: number) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : n >= 1024 ** 2 ? `${(n / 1024 ** 2).toFixed(1)} MB` : `${Math.round(n / 1024)} KB`)

async function status(config: Config, json: boolean): Promise<number> {
  const { analyticsPlace } = await import('../analytics/target.ts')
  const { locationOf, withDatabase } = await import('../analytics/setup.ts')
  const { countRows } = await import('../analytics/copy.ts')
  const { bytesOf } = await import('../store/inspect/analytics.ts')
  const place = analyticsPlace(config), file = join(config.dataDir, 'analytics.db')
  const base = { engine: place.engine, location: locationOf(place, config.dataDir), ...(place.engine === 'postgres' ? { schema: place.schema, sharedWithContent: place.main } : {}) }
  const lines = [`Analytics: ${place.engine === 'postgres' ? 'Postgres' : 'SQLite'}, ${base.location}`]
  let out: Record<string, unknown>
  if (place.engine === 'sqlite') {
    const n = await countRows({ engine: 'sqlite', file })
    const bytes = n ? ['', '-wal'].reduce((sum, x) => sum + (statSync(file + x, { throwIfNoEntry: false })?.size ?? 0), 0) : 0
    out = { ...base, available: true, created: !!n, ...(n ? { bytes, ...n } : {}) }
    lines.push(n ? `${size(bytes)}: ${plural(n.requests, 'request')} in the request log, ${plural(n.rows, 'row')} of counters and statistics` : 'Nothing is recorded yet: the file comes with the first requests')
  } else {
    const { checkPostgres } = await import('../analytics/postgres/check.ts')
    const r = await withDatabase(place, async (db) => ({ check: await checkPostgres(db), n: await countRows({ engine: 'postgres', db }), bytes: await bytesOf(db) }))
    const { check, n, bytes } = r
    out = { ...base, available: true, created: !!n, postgres: check.version, version: check.schema.version, freeConnections: check.freeConnections, lastStored: check.lastStored ? new Date(check.lastStored).toISOString() : null, ...(n ? { bytes, ...n } : {}), problems: check.problems, warnings: check.warnings }
    lines.push(`Postgres ${check.version}, user ${check.user}, ${plural(check.freeConnections, 'free connection')}`)
    lines.push(n ? `${size(bytes)}: ${plural(n.requests, 'request')} in the request log, ${plural(n.rows, 'row')} of counters and statistics` : 'Nothing is recorded yet: the server makes the tables when it starts')
    if (n) lines.push(check.lastStored ? `A server last stored something at ${new Date(check.lastStored).toISOString()}` : 'No server has stored anything yet')
    for (const x of [...check.problems, ...check.warnings]) lines.push(`${sym.warn()} ${x.message}. ${x.hint}`)
  }
  answer(json, out, lines.join('\n'))
  return 0
}

/** `--to postgres`: the URL from the environment, or asked for without showing it. */
async function urlFor(to: string, config: Config, json: boolean): Promise<string> {
  if (to !== 'postgres') return to
  const { isPostgresUrl } = await import('../analytics/target.ts')
  if (config.analyticsDatabaseUrl && isPostgresUrl(config.analyticsDatabaseUrl)) return config.analyticsDatabaseUrl
  if (!process.stdin.isTTY || json) throw new CliError('--to postgres needs the URL of the database', { code: 'bad_request', hint: 'Set SEPARE_ANALYTICS_DATABASE_URL for the command, or run it in a terminal: it asks' })
  return new Prompter().secret('Postgres URL', { hint: 'postgres://user:password@host:5432/database?sslmode=require (hidden)', validate: (x) => (isPostgresUrl(x) ? null : 'Must be a postgres:// URL') })
}

async function setup(config: Config, v: Record<string, string | boolean | undefined>): Promise<number> {
  const json = !!v.json, dryRun = !!v['dry-run'], given = str(v.to)?.trim()
  if (!given) throw new CliError('separe analytics setup needs --to <where>', { code: 'bad_request', hint: `--to ${TO}` })
  const { isPostgresUrl, instanceId, INSTANCE_KEY } = await import('../analytics/target.ts')
  if (!['sqlite', 'main', 'postgres'].includes(given.toLowerCase()) && !isPostgresUrl(given)) throw new CliError('--to is not a place for the analytics', { code: 'bad_request', hint: `Use ${TO}` })
  const to = await urlFor(isPostgresUrl(given) ? given : given.toLowerCase(), config, json)

  const { migrationsReport } = await import('./migrate.ts')
  const { envFilePath, readEnvFile } = await import('../setup/env-file.ts')
  const { envFileOf } = await import('../setup/env-origin.ts')
  const { setupAnalytics } = await import('../analytics/setup.ts')
  // The id of this instance is in the content's database, which is not migrated here.
  const state = (await migrationsReport()).state
  if (state !== 'current' && !(dryRun && ['none', 'empty'].includes(state))) {
    throw new CliError(state === 'none' || state === 'empty' ? 'This server has not started yet' : 'The database of the content is not up to date with this version', {
      code: 'server_not_started', hint: state === 'none' || state === 'empty' ? 'There is nothing to copy: set SEPARE_ANALYTICS_DATABASE_URL and start the server, it makes the tables' : 'Start the server once (it migrates the database), then run this command again' })
  }
  let instance: string | null = null
  if (dryRun) {
    if (state === 'current') {
      const { cliProbe } = await import('../setup/doctor.ts')
      const probe = cliProbe(config)
      try { const value = probe?.all('SELECT value FROM meta WHERE key = ?', [INSTANCE_KEY])[0]?.value; instance = value ? JSON.parse(String(value)) as string : null } finally { probe?.close() }
    }
  } else {
    const { App } = await import('../server/context.ts')
    const app = new App(config)
    try { instance = instanceId(app.admin.settings) } finally { (app.admin.db as unknown as { flush?: () => void }).flush?.(); app.admin.db.close() }
  }

  const envFile = envFilePath()
  let setOutside = [['SEPARE_ANALYTICS_DATABASE_URL', config.analyticsDatabaseUrl], ['SEPARE_ANALYTICS_DATABASE_SCHEMA', config.analyticsDatabaseSchema]].some(([k, x]) => x !== undefined && !envFileOf(k!))
  // A URL given in the environment of this command only: the server's own setting is what the .env file says.
  if (given.toLowerCase() === 'postgres' && setOutside && envFile && existsSync(envFile)) {
    const file = readEnvFile(envFile)
    config = { ...config, analyticsDatabaseUrl: file.SEPARE_ANALYTICS_DATABASE_URL || undefined, analyticsDatabaseSchema: file.SEPARE_ANALYTICS_DATABASE_SCHEMA || undefined }
    setOutside = false
  }

  let shown = false
  const r = await setupAnalytics({
    config, to, schema: str(v.schema), history: !v['no-history'], dryRun, instance, envFile, setOutside,
    confirm: (what) => confirmDestructive(what, { yes: !!v.yes, json, command: 'separe analytics setup', preview: true }),
    progress: json || !process.stderr.isTTY ? undefined : (line) => { process.stderr.write(`\r  ${line.padEnd(60)}`); shown = true },
  })
  if (shown) process.stderr.write(`\r${' '.repeat(62)}\r`)
  if (r.cancelled) { if (json) answer(true, r, ''); else sayErr(CANCELLED); return 1 }
  answer(json, r, render(r))
  return 0
}

function render(r: import('../analytics/setup.ts').SetupResult): string {
  const lines = [`${r.dryRun ? 'Dry run, nothing is changed' : 'Analytics'}: ${r.to.engine === 'postgres' ? `Postgres${r.to.postgres ? ` ${r.to.postgres}` : ''}` : 'SQLite'}, ${r.to.location}`, '']
  for (const s of r.steps) lines.push(r.dryRun ? `  ${s}` : success(s))
  if (r.history.reason) lines.push(`  No history was copied. ${r.history.reason}`)
  if (r.setting.problem) lines.push(`  ${r.setting.problem}: set it yourself`)
  for (const w of r.warnings) lines.push(`${sym.warn()} ${w}`)
  if (r.next.length) lines.push('', r.dryRun ? 'Afterwards:' : 'Next:', ...r.next.map((x, i) => `  ${i + 1}. ${x}`))
  else if (!r.dryRun) lines.push('', 'The server uses this database already. Nothing else to do.')
  return lines.join('\n')
}
