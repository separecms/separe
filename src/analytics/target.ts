// TES-995: which database the analytics use, from the configuration. The server, the CLI and the doctor ask here.
//
//   SEPARE_ANALYTICS_DATABASE_URL     unset: analytics.db in the data directory · main: the Postgres of the content ·
//                                     postgres://…: another Postgres
//   SEPARE_ANALYTICS_DATABASE_SCHEMA  the schema of the tables there (separe_analytics)
import { randomUUID } from 'node:crypto'
import type { Config } from '../config.ts'
import { SepareError } from '../lib/errors.ts'
import type { InstanceSettings } from '../store/settings.ts'
import { databaseSchemaFor, schemaNameFor } from '../store/schema-name.ts'
import type { PgTarget } from './postgres/db.ts'

export const DEFAULT_SCHEMA = 'separe_analytics'
/** `main`: the schema is in the database of the content. */
export type AnalyticsPlace = { engine: 'sqlite' } | ({ engine: 'postgres'; main: boolean } & PgTarget)

/** The database the configuration names; throws with the variable and the fix when it cannot be used. */
export function analyticsPlace(config: Pick<Config, 'databaseUrl' | 'databaseSchema' | 'analyticsDatabaseUrl' | 'analyticsDatabaseSchema' | 'dataDir'>): AnalyticsPlace {
  const value = config.analyticsDatabaseUrl?.trim()
  if (!value || /^sqlite(:|$)/i.test(value)) return { engine: 'sqlite' }
  const main = value.toLowerCase() === 'main'
  if (main && !config.databaseUrl) {
    throw new SepareError(500, 'analytics_database_url_invalid', 'SEPARE_ANALYTICS_DATABASE_URL is main, but the content is not on Postgres (SEPARE_DATABASE_URL is not set)', {
      hint: 'Leave SEPARE_ANALYTICS_DATABASE_URL unset to keep the analytics in SQLite, or set it to the postgres:// URL of a database',
    })
  }
  // The value is not shown: it can be a URL with a password and a typing error at its start.
  if (!main && !isPostgresUrl(value)) {
    throw new SepareError(500, 'analytics_database_url_invalid', 'SEPARE_ANALYTICS_DATABASE_URL must be main or a postgres:// URL', { hint: 'main uses the Postgres of the content (SEPARE_DATABASE_URL). Leave it unset to keep the analytics in SQLite' })
  }
  const schema = schemaNameFor(config.analyticsDatabaseSchema?.trim() || DEFAULT_SCHEMA, config.dataDir)
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(schema) || schema.startsWith('pg_')) {
    throw new SepareError(500, 'analytics_database_schema_invalid', `SEPARE_ANALYTICS_DATABASE_SCHEMA "${schema}" is not a schema name`, { hint: `Use lowercase letters, digits and _, at most 63 characters, not starting with a digit or pg_, such as ${DEFAULT_SCHEMA}` })
  }
  if (main && schema === (databaseSchemaFor(config) ?? 'public')) {
    throw new SepareError(500, 'analytics_database_schema_invalid', `SEPARE_ANALYTICS_DATABASE_SCHEMA is "${schema}", the schema of the content`, { hint: `The analytics need a schema of their own. Leave the variable unset for ${DEFAULT_SCHEMA}` })
  }
  return { engine: 'postgres', main, url: main ? config.databaseUrl! : value, schema }
}

/** A postgres:// URL that can be read. */
export function isPostgresUrl(value: string): boolean {
  if (!/^postgres(ql)?:\/\//i.test(value)) return false
  try { new URL(value); return true } catch { return false }
}

/**
 * The id of this instance, made with the first use: a Postgres schema of analytics belongs to one instance (its retention
 * deletes what belongs to no project of its own). It is in the content's database, so it moves with it.
 */
export function instanceId(settings: InstanceSettings): string {
  const stored = () => { const v = settings.raw(INSTANCE_KEY, { fresh: true }); return v ? JSON.parse(v) as string : null }
  const id = stored()
  if (id) return id
  settings.compareAndSet(INSTANCE_KEY, null, JSON.stringify(randomUUID())) // two servers that start at once: one of them wins
  return stored() ?? randomUUID()
}
/** The setting that holds the id. */
export const INSTANCE_KEY = 'analytics.instance'
