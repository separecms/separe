// P (TES-013): open the database and blob storage chosen by the config (SQLite and local files by default,
// Postgres with SEPARE_DATABASE_URL, S3 with SEPARE_S3_URL).
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { Config } from '../config.ts'
import { openDatabase } from './sqlite/db.ts'
import { openPostgres, redactUrl } from './postgres/db.ts'
import { LocalBlobStorage, type BlobStorage } from '../media/media.ts'
import { S3BlobStorage } from '../media/s3-blobs.ts'
import { describeS3 } from './backend-config.ts'
import { readCache } from './read-cache.ts' // WS-X
import { analytics } from '../analytics/index.ts'
import { analyticsPlace } from '../analytics/target.ts'
import type { App } from '../server/context.ts'
import { dataDirHash, databaseSchemaFor } from './schema-name.ts'

type DatabaseKind = 'sqlite' | 'postgres'

/**
 * The admin + content database. Postgres is a PgDatabase with the node:sqlite surface the stores use (see
 * src/store/postgres/db.ts), so it is typed as DatabaseSync for them.
 */
export function openMainDatabase(config: Config): { db: DatabaseSync; kind: DatabaseKind; label: string } {
  if (config.databaseUrl) {
    const schema = databaseSchemaFor(config)
    const db = openPostgres(config.databaseUrl, { schema })
    return { db: db as unknown as DatabaseSync, kind: 'postgres', label: `Postgres ${redactUrl(config.databaseUrl)}${db.schema ? ` (schema ${db.schema})` : ''}` }
  }
  const file = join(config.dataDir, 'separe.db')
  return { db: openDatabase(file), kind: 'sqlite', label: `SQLite ${file}` }
}

export function openBlobStorage(config: Config): { blobs: BlobStorage; label: string } {
  if (config.s3) {
    // As with the schema: a `*` in the S3 prefix becomes a hash of the data directory (test isolation).
    const s3 = config.s3.prefix?.includes('*') ? { ...config.s3, prefix: config.s3.prefix.replace('*', dataDirHash(config.dataDir)) } : config.s3
    return { blobs: new S3BlobStorage(s3, join(config.dataDir, 'cache', 'blobs')), label: describeS3(s3) }
  }
  const dir = join(config.dataDir, 'blobs')
  return { blobs: new LocalBlobStorage(dir), label: dir }
}

/**
 * TES-995: where the analytics are, whether they can be stored now, and what is missing. `available: false`: requests are
 * counted in memory and stored when the database answers again; `lost` is what did not fit there since the start.
 */
export function analyticsStatus(app: Pick<App, 'config'>) {
  const { engine, dropped } = analytics(app as App), place = analyticsPlace(app.config), h = engine.health()
  return {
    kind: engine.name, location: engine.location, ...(place.engine === 'postgres' ? { schema: place.schema, sharedWithContent: place.main } : {}),
    available: h.available, ...(h.problem ? { since: new Date(h.since!).toISOString(), problem: h.problem } : {}), waiting: h.waiting, lost: { requests: h.lost.requests + dropped, logRows: h.lost.logRows },
  }
}

/** Storage status for instance admins and agents (GET /v1/instance/storage, MCP instance_storage_get). Never contains secrets. */
export function storageStatus(app: { database: DatabaseKind; admin: { db: DatabaseSync }; blobs: BlobStorage; storageInfo?: { database: string; blobs: string }; config: Config }) {
  const db = app.admin.db as unknown as { prepare(sql: string): { get(...a: unknown[]): unknown; all(...a: unknown[]): unknown[] } }
  const t0 = performance.now()
  let reachable = true
  let migrations = 0
  try { migrations = (db.prepare('SELECT name FROM _migrations_applied').all()).length } catch { reachable = false }
  const latencyMs = Math.round((performance.now() - t0) * 100) / 100
  const s3 = app.blobs instanceof S3BlobStorage ? app.blobs.cfg : null
  return {
    database: {
      kind: app.database, location: app.storageInfo?.database ?? 'SQLite', reachable, latencyMs, migrationsApplied: migrations,
      // WS-X: the admin read cache and, on Postgres, the round trips the event loop waited for since the start.
      readCache: (() => { const rc = readCache(app.admin.db); return { entries: rc.size, hits: rc.hits, misses: rc.misses } })(),
      ...(app.database === 'postgres' ? { traffic: (({ roundTrips, statements, batches, deferred, ms }) => ({ roundTrips, statements, batches, deferred, waitMs: Math.round(ms) }))((app.admin.db as unknown as { stats: { roundTrips: number; statements: number; batches: number; deferred: number; ms: number } }).stats) } : {}),
    },
    media: s3
      ? { kind: 's3' as const, bucket: s3.bucket, prefix: s3.prefix ?? '', endpoint: s3.endpoint ?? null, region: s3.region ?? null, pathStyle: app.blobs instanceof S3BlobStorage ? app.blobs.s3.pathStyle : false, localCacheMb: s3.cacheMb ?? 1024 }
      : { kind: 'local' as const, location: app.storageInfo?.blobs || (app.blobs as { root?: string }).root || '' },
    imageTransformCache: { kind: 'local' as const, maxMb: app.config.imageCacheMb },
    analytics: analyticsStatus(app),
    hint: app.database === 'sqlite' ? 'Move to Postgres or S3 with `separe-server instance move` (docs/self-hosting/storage.md), the analytics alone with `separe-server analytics setup`' : undefined,
  }
}
