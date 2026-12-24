// TES-995: the schema of the analytics on Postgres: its steps (./migrations/, the same names as the SQLite ones), whose it
// is, and the partitions of the request log.
import { SepareError } from '../../lib/errors.ts'
import { quoteIdent } from '../../store/sql.ts'
import { newerSchema, sideDir, sideSteps } from '../../store/side-migrations.ts'
import { LOCKS, lockKey, sqlState, type AnalyticsDb, type Tx } from './db.ts'

/** Meta key: the instance whose analytics these are. */
export const OWNER = 'instance'
export interface SchemaState {
  /** The step the tables are at; 0: there are none. */
  version: number
  /** The instance the data belongs to, or null. */
  owner: string | null
}

const exists = async (c: Tx, name: string): Promise<boolean> => (await c.query('SELECT to_regclass(current_schema() || $1) IS NOT NULL AS yes', [`.${name}`])).rows[0]?.yes === true

/** What is in the schema now; changes nothing. Throws when the schema is the content's. */
export async function schemaState(c: Tx, schema: string): Promise<SchemaState> {
  if (await exists(c, '_migrations_applied')) {
    throw new SepareError(500, 'analytics_database_in_use', `The schema ${schema} holds the content of a Separe instance`, { hint: 'The analytics need a schema of their own: set SEPARE_ANALYTICS_DATABASE_SCHEMA to another name (default separe_analytics)' })
  }
  // current_schema() is null while the schema does not exist.
  if (!(await exists(c, 'flushes'))) return { version: 0, owner: null }
  const meta = new Map((await c.query('SELECT k, v FROM meta WHERE k = ANY($1)', [['schema_version', OWNER]])).rows.map((r) => [r.k as string, r.v as string]))
  return { version: Number(meta.get('schema_version') ?? 0), owner: meta.get(OWNER) ?? null }
}

/** The number of the last step this Separe knows. */
export const knownVersion = (): number => sideSteps(sideDir('analytics/postgres')).at(-1)?.level ?? 0

/**
 * Bring the schema to the newest step: made when it is missing, for `instance`. The analytics of another instance are
 * refused (its retention would delete them), unless `adopt`.
 */
export async function openSchema(db: AnalyticsDb, instance: string, o: { adopt?: boolean } = {}): Promise<void> {
  const { schema } = db.target, steps = sideSteps(sideDir('analytics/postgres')), top = steps.at(-1)?.level ?? 0
  const check = (s: SchemaState) => {
    if (s.version > top) throw newerSchema(`The analytics schema ${schema}`, s.version, top, 'A newer Separe wrote it: upgrade Separe, do not downgrade. Or set another SEPARE_ANALYTICS_DATABASE_SCHEMA; Separe makes the tables there')
    if (s.owner !== null && s.owner !== instance && !o.adopt) {
      throw new SepareError(500, 'analytics_database_in_use', `The schema ${schema} holds the analytics of another Separe instance`, {
        hint: `Set SEPARE_ANALYTICS_DATABASE_SCHEMA to a name of its own for each instance. If this server replaces the other one, take the schema over with \`separe-server analytics setup\``,
      })
    }
    return s.version === top && s.owner === instance
  }
  if (await db.tx(async (c) => check(await schemaState(c, schema)), { mode: 'read' })) return
  await db.tx(async (c) => {
    // Servers that start at once wait for the first one.
    await c.query(`SELECT pg_advisory_xact_lock(${LOCKS.migrate}, hashtext($1))`, [schema])
    // Only when it is missing: IF NOT EXISTS needs the CREATE privilege on the database also for a schema that is there.
    if (!(await c.query('SELECT 1 FROM pg_namespace WHERE nspname = $1', [schema])).rowCount) await c.query(`CREATE SCHEMA ${quoteIdent(schema)}`)
    const at = await schemaState(c, schema)
    if (check(at)) return
    for (const step of steps) {
      if (step.level <= at.version) continue
      try { await c.query(step.sql) } catch (e) {
        if (!sqlState(e)) throw e
        throw new SepareError(500, 'migration_failed', `The analytics schema ${schema}: migration ${step.name} failed: ${(e as Error).message}`, {
          details: { schema, migration: step.name }, hint: 'Nothing was changed. The schema must be empty, or made by Separe: set another SEPARE_ANALYTICS_DATABASE_SCHEMA, or fix the cause and restart',
        })
      }
    }
    await c.query('INSERT INTO meta (k, v) VALUES ($1, $2), ($3, $4) ON CONFLICT (k) DO UPDATE SET v = excluded.v', ['schema_version', String(top), OWNER, instance])
  }, { statementMs: 10 * 60_000, lockMs: 60_000 })
}

// ------------------------------------------------------------------------------------------------ partitions
const DAY_MS = 86400_000
/** The partition of a day (epoch seconds of 00:00 UTC). */
export const partitionOf = (day: number): string => `requests_${new Date(day * 1000).toISOString().slice(0, 10).replaceAll('-', '')}`
/** The days that have a partition, oldest first. */
export async function partitions(c: Tx): Promise<number[]> {
  const { rows } = await c.query("SELECT c.relname AS name FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid WHERE i.inhparent = to_regclass('requests')")
  return rows.map((r) => /^requests_(\d{4})(\d\d)(\d\d)$/.exec(r.name as string)).filter((m) => m !== null).map((m) => Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 1000).sort((a, b) => a - b)
}
/**
 * Make the partitions of these days. A new table is attached to the log: that waits for nobody, while making it as a
 * partition at once would lock the whole log.
 */
export async function makePartitions(db: AnalyticsDb, days: number[]): Promise<void> {
  if (!days.length) return
  await db.tx(async (c) => {
    await c.query(`SELECT pg_advisory_xact_lock(${lockKey(LOCKS.partitions)})`)
    const have = new Set(await partitions(c))
    for (const day of new Set(days)) {
      if (have.has(day)) continue
      const name = quoteIdent(partitionOf(day)), from = day * 1000
      await c.query(`CREATE TABLE ${name} (LIKE requests INCLUDING DEFAULTS); ALTER TABLE requests ATTACH PARTITION ${name} FOR VALUES FROM (${from}) TO (${from + DAY_MS})`)
    }
  })
}
