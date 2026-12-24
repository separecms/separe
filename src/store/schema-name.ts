// The Postgres schema names of an instance (the content's and the analytics').
import { createHash } from 'node:crypto'
import type { Config } from '../config.ts'

export const dataDirHash = (dataDir: string): string => createHash('sha256').update(dataDir).digest('hex').slice(0, 12)
/** A `*` in a schema name becomes a hash of the data directory: one schema per data dir (test isolation; CLI subprocesses on the same data dir share it). */
export const schemaNameFor = (name: string, dataDir: string): string => name.replace('*', dataDirHash(dataDir))
/** The schema of the content (SEPARE_DATABASE_SCHEMA). */
export const databaseSchemaFor = (config: Pick<Config, 'databaseSchema' | 'dataDir'>): string | undefined => (config.databaseSchema === undefined ? undefined : schemaNameFor(config.databaseSchema, config.dataDir))
