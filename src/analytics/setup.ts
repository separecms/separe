// TES-995: `separe-server analytics setup`: from one analytics database to another, in either direction. It checks the
// target, makes the database, the schema and the tables, copies the counters and statistics, and writes the setting. The
// server reads the setting when it starts, so nothing changes for a running one until then.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Config } from '../config.ts'
import { SepareError } from '../lib/errors.ts'
import { changeEnvFile } from '../setup/env-file.ts'
import { databaseCa, driverOptions, loadDriver } from '../store/postgres/connection.ts'
import { driverUrl, redactUrl } from '../store/postgres/db.ts'
import { quoteIdent } from '../store/sql.ts'
import { copyRows, countRows, prepareReports, type Side } from './copy.ts'
import { checkPostgres, type PgCheck } from './postgres/check.ts'
import { AnalyticsDb, describeFailure, sqlState, type PgTarget } from './postgres/db.ts'
import { openSchema } from './postgres/schema.ts'
import { DEFAULT_SCHEMA, analyticsPlace, isPostgresUrl, type AnalyticsPlace } from './target.ts'

const URL_KEY = 'SEPARE_ANALYTICS_DATABASE_URL', SCHEMA_KEY = 'SEPARE_ANALYTICS_DATABASE_SCHEMA'

export interface SetupRequest {
  config: Config
  /** `sqlite`, `main` or a postgres:// URL. */
  to: string
  schema?: string
  /** Copy the counters and statistics (default true). */
  history?: boolean
  dryRun?: boolean
  /** The id of this instance: null while there is none (a dry run on a server that never started). */
  instance: string | null
  /** The .env file to write the setting into; null: there is none. */
  envFile: string | null
  /** The setting is a variable of the environment, which wins over the file. */
  setOutside: boolean
  /** Asked before the target loses something. */
  confirm: (what: string) => Promise<boolean>
  progress?: (line: string) => void
}
export interface SetupResult {
  dryRun: boolean
  /** Stopped at the question: nothing was changed. */
  cancelled: boolean
  from: { engine: 'sqlite' | 'postgres'; location: string } | null
  to: { engine: 'sqlite' | 'postgres'; location: string; schema?: string; postgres?: string }
  /** What was done (or a dry run would do), one line each. */
  steps: string[]
  /** `rows`: the counters and statistics copied; `reason`: why none were. */
  history: { copied: boolean; rows: number; requestsLeft: number; reason: string | null }
  setting: { file: string | null; written: boolean; set: { name: string; value: string }[]; remove: string[]; problem: string | null }
  warnings: string[]
  next: string[]
}

/** Where a place is, without a password. */
export const locationOf = (p: AnalyticsPlace, dataDir: string): string => (p.engine === 'sqlite' ? join(dataDir, 'analytics.db') : `${redactUrl(p.url)} (schema ${p.schema})`)

/** Run `fn` with a connection to a place; an error names the cause without a password. */
export async function withDatabase<T>(target: PgTarget, fn: (db: AnalyticsDb) => Promise<T>): Promise<T> {
  const db = new AnalyticsDb(target)
  try { return await fn(db) } catch (e) {
    if (e instanceof SepareError) throw e
    const x = describeFailure(e, target)
    throw new SepareError(503, 'analytics_unavailable', `The analytics database ${db.label} cannot be used: ${x.message}`, { hint: x.hint, details: { cause: x.code } })
  } finally { await db.close() }
}

/** The name of the database in a URL (libpq: the user's name without one). */
const databaseIn = (url: string): string => { const u = new URL(url); return decodeURIComponent(u.pathname.slice(1) || u.username) }
/** Make the database of a URL, on the same server. */
async function createDatabase(url: string): Promise<void> {
  const { Client } = await loadDriver(URL_KEY)
  const u = new URL(driverUrl(url))
  u.pathname = '/postgres'
  const client = new Client({ ...driverOptions(u.toString(), databaseCa()), application_name: 'separe-analytics', connectionTimeoutMillis: 5000 })
  const name = databaseIn(url)
  try {
    await client.connect()
    // template0: the only template that takes another encoding than its own.
    try { await client.query(`CREATE DATABASE ${quoteIdent(name)} ENCODING 'UTF8' TEMPLATE template0`) } catch (e) { if (sqlState(e) !== '42P04') throw e } // made meanwhile
  } catch (e) {
    const x = describeFailure(e, { url, schema: '' })
    throw new SepareError(503, 'analytics_unavailable', `The database "${name}" does not exist, and it could not be created: ${x.message}`, { hint: `As an administrator of the Postgres server, run: CREATE DATABASE ${quoteIdent(name)} OWNER <user>;`, details: { cause: x.code } })
  } finally { await client.end().catch(() => { /* not connected */ }) }
}
const missingDatabase = (e: unknown) => e instanceof SepareError && (e.details as { cause?: string } | undefined)?.cause === '3D000'
const rows = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'row' : 'rows'}`

export async function setupAnalytics(o: SetupRequest): Promise<SetupResult> {
  const { config, dryRun = false } = o, progress = o.progress ?? (() => {})
  const file = join(config.dataDir, 'analytics.db')
  const place = analyticsPlace({ ...config, analyticsDatabaseUrl: o.to, analyticsDatabaseSchema: o.schema ?? config.analyticsDatabaseSchema })
  // A setting that cannot be used is what this command may be asked to repair.
  let now: AnalyticsPlace | null = null
  try { now = analyticsPlace(config) } catch { /* see above */ }

  const steps: string[] = [], warnings: string[] = [], next: string[] = []
  const out: SetupResult = {
    dryRun, cancelled: false, from: null, steps, warnings, next, history: { copied: false, rows: 0, requestsLeft: 0, reason: null },
    to: { engine: place.engine, location: locationOf(place, config.dataDir), ...(place.engine === 'postgres' ? { schema: place.schema } : {}) },
    setting: { file: o.envFile, written: false, set: [], remove: [], problem: null },
  }
  const will = (did: string, would: string) => steps.push(dryRun ? would : did)

  // ---------------------------------------------------------------------------------------------- the target
  let check: PgCheck | null = null, database = true
  if (place.engine === 'postgres') {
    const look = () => withDatabase(place, checkPostgres)
    try { check = await look() } catch (e) {
      if (place.main || !missingDatabase(e)) throw e
      will(`Created the database ${databaseIn(place.url)}`, `Create the database ${databaseIn(place.url)}`)
      if (dryRun) database = false
      else { await createDatabase(place.url); check = await look() }
    }
    if (check) {
      out.to.postgres = check.version
      if (check.problems.length) throw new SepareError(409, 'analytics_setup_refused', check.problems.map((x) => x.message).join('. '), { hint: check.problems.map((x) => x.hint).join('. '), details: { problems: check.problems } })
      warnings.push(...check.warnings.map((x) => `${x.message}. ${x.hint}`))
    }
  }

  // ---------------------------------------------------------------------------------------------- the source
  const same = async (): Promise<boolean> => {
    if (!now || now.engine !== place.engine) return false
    if (now.engine === 'sqlite' || place.engine === 'sqlite') return true
    if (now.url === place.url && now.schema === place.schema) return true
    // Another address or user of the same schema.
    if (!check || now.schema !== place.schema) return false
    try { return (await withDatabase(now, checkPostgres)).identity === check.identity } catch { return false }
  }
  const already = await same()
  // The setting can be there before the history is (a platform where the variable is set first): it comes from the file then.
  const source: AnalyticsPlace | null = !already ? now ?? { engine: 'sqlite' } : place.engine === 'postgres' ? { engine: 'sqlite' } : null
  const opened: AnalyticsDb[] = []
  const side = (p: AnalyticsPlace): Side => { if (p.engine === 'sqlite') return { engine: 'sqlite', file }; const db = new AnalyticsDb(p); opened.push(db); return { engine: 'postgres', db } }
  try {
    const to = side(place)
    const has = database ? await countRows(to) : null
    const foreign = !!check?.schema.owner && check.schema.owner !== o.instance
    let from: Side | null = null, holds: Awaited<ReturnType<typeof countRows>> = null
    if (source) {
      out.from = { engine: source.engine, location: locationOf(source, config.dataDir) }
      if (o.history !== false) {
        from = side(source)
        try { holds = await countRows(from) } catch (e) {
          const x = source.engine === 'postgres' ? describeFailure(e, source) : { message: (e as Error).message }
          throw new SepareError(503, 'analytics_unavailable', `The history cannot be read from ${out.from.location}: ${x.message}`, { hint: 'Start that database, or go on without the history: --no-history' })
        }
      }
    }
    const copies = !!from && !!holds?.rows && !(already && has?.rows)
    if (!copies) {
      out.history.reason = already && (place.engine === 'sqlite' || has?.rows) ? 'The analytics are in this database already'
        : o.history === false ? 'Left out (--no-history)' : 'There is no history yet'
    }

    // ---------------------------------------------------------------------------------------------- what would be lost
    const loses = [
      ...(foreign ? [`the analytics of another Separe instance in ${out.to.location}: this instance takes the schema over`] : []),
      ...(copies && has?.rows ? [`the ${rows(has.rows)} of counters and statistics in ${out.to.location}`] : []),
    ]
    if (loses.length) {
      if (dryRun) warnings.push(`This replaces ${loses.join(', and ')}. It asks first (or needs --yes)`)
      else if (!(await o.confirm(loses.join(', and ')))) { out.cancelled = true; return out }
    }

    // ---------------------------------------------------------------------------------------------- the schema, the copy
    if (to.engine === 'postgres') {
      if (!check?.schema.exists || !check.schema.version) will(`Created the tables in the schema ${to.db.target.schema}`, `Create the tables in the schema ${to.db.target.schema}`)
      else if (check.schema.version < check.schema.known) will(`Brought the tables in the schema ${to.db.target.schema} up to date`, `Bring the tables in the schema ${to.db.target.schema} up to date`)
      if (!dryRun) await openSchema(to.db, o.instance!, { adopt: foreign })
    }
    if (copies) {
      const short = source!.engine === 'sqlite' ? 'analytics.db' : `the schema ${source!.schema}`
      out.history = { copied: !dryRun, rows: holds!.rows, requestsLeft: holds!.requests, reason: null }
      if (!dryRun) {
        out.history.rows = await copyRows(from!, to, (n) => progress(`${rows(n)} copied`))
        progress('Preparing the reports')
        await prepareReports(to)
      }
      will(`Copied ${rows(out.history.rows)} of counters and statistics from ${short}`, `Copy ${rows(out.history.rows)} of counters and statistics from ${short}`)
      if (holds!.requests) steps.push(`The request log starts empty: ${rows(holds!.requests)} stay in ${short}`)
    }
  } catch (e) {
    if (e instanceof SepareError || place.engine === 'sqlite') throw e
    const x = describeFailure(e, place)
    throw new SepareError(503, 'analytics_unavailable', `The setup of ${out.to.location} failed: ${x.message}`, { hint: `${x.hint}. The setting was not changed: run the command again`, details: { cause: x.code } })
  } finally { await Promise.all(opened.map((db) => db.close())) }

  // ---------------------------------------------------------------------------------------------- the setting
  const want: Record<string, string | null> = place.engine === 'sqlite' ? { [URL_KEY]: null, [SCHEMA_KEY]: null }
    : { [URL_KEY]: place.main ? 'main' : o.to, ...((o.schema ?? config.analyticsDatabaseSchema ?? DEFAULT_SCHEMA) === DEFAULT_SCHEMA ? { [SCHEMA_KEY]: null } : { [SCHEMA_KEY]: o.schema ?? config.analyticsDatabaseSchema! }) }
  const has: Record<string, string | undefined> = { [URL_KEY]: config.analyticsDatabaseUrl, [SCHEMA_KEY]: config.analyticsDatabaseSchema }
  out.setting.set = Object.entries(want).filter((x): x is [string, string] => x[1] !== null).map(([name, value]) => ({ name, value: isPostgresUrl(value) ? redactUrl(value) : value }))
  out.setting.remove = Object.entries(want).filter(([k, v]) => v === null && has[k] !== undefined && !(k === SCHEMA_KEY && has[k] === DEFAULT_SCHEMA)).map(([k]) => k)
  const settled = Object.entries(want).every(([k, v]) => (v ?? undefined) === has[k] || (k === SCHEMA_KEY && v === null && has[k] === DEFAULT_SCHEMA))
  if (settled) { out.setting.set = []; out.setting.remove = [] }
  else if (o.setOutside) out.setting.problem = 'The variable is set in the environment of the server, not in a .env file'
  else if (!o.envFile || !existsSync(o.envFile)) out.setting.problem = 'There is no .env file here'
  else if (dryRun) steps.push(`Write the setting into ${o.envFile}`)
  else {
    try {
      changeEnvFile(o.envFile, want, 'The database of the analytics (https://separe.dev/docs/self-hosting/analytics)')
      out.setting.written = true
      steps.push(`Wrote the setting into ${o.envFile}`)
    } catch (e) { out.setting.problem = `${o.envFile} cannot be written (${(e as NodeJS.ErrnoException).code ?? (e as Error).message})` }
  }

  // ---------------------------------------------------------------------------------------------- what is left to do
  if (out.setting.problem) {
    for (const x of out.setting.set) next.push(`Set ${x.name}=${x.value}${x.value.includes('***') ? ' (with the password)' : ''}`)
    for (const x of out.setting.remove) next.push(`Remove ${x}`)
  }
  if (!settled) next.push('Restart Separe. Until then it records into the old database; what it counts from now on is not in the new one')
  if (!already && out.from) {
    next.push(now?.engine === 'postgres' ? `When the numbers in the Studio are right, delete the old tables: DROP SCHEMA ${quoteIdent(now.schema)} CASCADE;`
      : existsSync(file) ? `When the numbers in the Studio are right, delete the old file (analytics.db, analytics.db-wal and analytics.db-shm in ${config.dataDir})` : '')
  }
  out.next = next.filter(Boolean)
  return out
}
