// TES-995: can this Postgres hold the analytics? `separe-server analytics setup` asks before it changes anything, and the
// doctor asks for the one that is configured. Reads only.
import { PG_MIN_VERSION_NUM } from '../../store/postgres/connection.ts'
import type { AnalyticsDb } from './db.ts'
import { knownVersion, schemaState } from './schema.ts'

export interface PgCheck {
  version: string
  user: string
  database: string
  /** Is the schema there, and at which step are its tables (0: none)? */
  schema: { exists: boolean; version: number; known: number; owner: string | null }
  /** Connections the server still accepts for this user. */
  freeConnections: number
  /** When a server last stored something (ms), or null. */
  lastStored: number | null
  /** The same for two addresses of one schema. */
  identity: string
  /** What stands in the way, and what is worth knowing. */
  problems: { message: string; hint: string }[]
  warnings: { message: string; hint: string }[]
}
/** Connections one Separe server keeps for the analytics at most (./db.ts). */
const NEEDED = 5

export async function checkPostgres(db: AnalyticsDb): Promise<PgCheck> {
  const { schema } = db.target
  return db.tx(async (c) => {
    const r = (await c.query(`SELECT current_setting('server_version') AS version, current_setting('server_version_num')::int AS num, current_user AS "user", current_database() AS database,
        current_setting('server_encoding') AS encoding, has_database_privilege(current_database(), 'CREATE') AS may_make, (SELECT oid FROM pg_namespace WHERE nspname = $1) AS schema_id,
        (SELECT has_schema_privilege(oid, 'CREATE') AND has_schema_privilege(oid, 'USAGE') FROM pg_namespace WHERE nspname = $1) AS may_use,
        (SELECT oid FROM pg_database WHERE datname = current_database()) || ' ' || pg_postmaster_start_time() AS place,
        current_setting('max_connections')::int - current_setting('superuser_reserved_connections')::int - (SELECT count(*) FROM pg_stat_activity WHERE backend_type = 'client backend') AS free`, [schema])).rows[0]
    const state = r.schema_id === null ? { version: 0, owner: null } : await schemaState(c, schema)
    const at = state.version ? (await c.query('SELECT max(at) AS at FROM flushes')).rows[0].at as number | null : null
    const out: PgCheck = {
      version: String(r.version).split(' ')[0], user: r.user, database: r.database, schema: { exists: r.schema_id !== null, known: knownVersion(), ...state },
      freeConnections: Number(r.free), lastStored: at, identity: `${r.place} ${r.schema_id ?? schema}`, problems: [], warnings: [],
    }
    if (r.num < PG_MIN_VERSION_NUM) out.problems.push({ message: `Postgres ${out.version} is older than 14`, hint: 'Use Postgres 14 or newer' })
    if (r.encoding !== 'UTF8') out.problems.push({ message: `The database ${r.database} stores text as ${r.encoding}`, hint: 'Use a database with the encoding UTF8' })
    if (r.schema_id === null && !r.may_make) out.problems.push({ message: `The user "${r.user}" may not create the schema "${schema}"`, hint: `As an administrator of the database, run: CREATE SCHEMA ${schema} AUTHORIZATION ${r.user};` })
    if (r.schema_id !== null && !r.may_use) out.problems.push({ message: `The user "${r.user}" may not create tables in the schema "${schema}"`, hint: `As an administrator of the database, run: ALTER SCHEMA ${schema} OWNER TO ${r.user};` })
    if (state.version > out.schema.known) out.problems.push({ message: `The schema "${schema}" was made by a newer Separe`, hint: 'Upgrade this Separe, or use another schema' })
    if (out.freeConnections < NEEDED) out.warnings.push({ message: `The Postgres server has ${Math.max(0, out.freeConnections)} free connections; Separe opens up to ${NEEDED} for the analytics`, hint: 'Raise max_connections, or use a connection pooler' })
    return out
  }, { mode: 'read', statementMs: 10_000 })
}
