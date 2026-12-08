// Plugin persistence (000_baseline.sql): per-project key/value data and secret option values.
import type { DatabaseSync } from 'node:sqlite'
import { stmt } from '../store/sqlite/db.ts'
import { nowIso } from '../lib/ids.ts'
import { seal, unseal } from '../lib/secrets.ts'

const MAX_KEY = 200
const MAX_VALUE_BYTES = 256 * 1024

type Row = Record<string, any>

export class PluginDataStore {
  db: DatabaseSync
  constructor(db: DatabaseSync) { this.db = db }

  /** Prepared once per SQL text (the shared statement cache): hooks and public routes use the store on every call. */
  #sql(sql: string) { return stmt(this.db, sql) }

  get(projectId: string, plugin: string, key: string): unknown {
    const r = this.#sql('SELECT value FROM plugin_kv WHERE project_id = ? AND plugin = ? AND key = ?').get(projectId, plugin, key) as Row | undefined
    return r ? JSON.parse(r.value) : undefined
  }

  set(projectId: string, plugin: string, key: string, value: unknown) {
    if (typeof key !== 'string' || !key || key.length > MAX_KEY) throw new TypeError(`Plugin store keys must be 1-${MAX_KEY} characters`)
    if (value === undefined) return this.delete(projectId, plugin, key)
    const json = JSON.stringify(value)
    if (Buffer.byteLength(json) > MAX_VALUE_BYTES) throw new RangeError(`Plugin store values are limited to ${MAX_VALUE_BYTES / 1024} KB`)
    this.#sql('INSERT INTO plugin_kv (project_id, plugin, key, value, updated_at) VALUES (?,?,?,?,?) ON CONFLICT(project_id, plugin, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
      .run(projectId, plugin, key, json, nowIso())
  }

  delete(projectId: string, plugin: string, key: string) {
    this.#sql('DELETE FROM plugin_kv WHERE project_id = ? AND plugin = ? AND key = ?').run(projectId, plugin, key)
  }

  list(projectId: string, plugin: string, prefix = ''): { key: string; value: unknown; updatedAt: string }[] {
    const rows = this.#sql("SELECT key, value, updated_at FROM plugin_kv WHERE project_id = ? AND plugin = ? AND substr(key, 1, ?) = ? ORDER BY key LIMIT 1000")
      .all(projectId, plugin, prefix.length, prefix) as Row[]
    return rows.map((r) => ({ key: r.key, value: JSON.parse(r.value), updatedAt: r.updated_at }))
  }

  secrets(projectId: string, plugin: string): Record<string, string> {
    const rows = this.#sql('SELECT name, value FROM plugin_secrets WHERE project_id = ? AND plugin = ?').all(projectId, plugin) as Row[]
    // WS-S (TES-219): sealed with SEPARE_SECRET_KEY when set; rows written before 0.3 are plain text.
    return Object.fromEntries(rows.map((r) => [r.name, /^(plain:|enc:v1:)/.test(r.value) ? unseal(r.value) ?? '' : r.value]))
  }

  setSecret(projectId: string, plugin: string, name: string, value: string | null) {
    if (value === null || value === '') {
      this.#sql('DELETE FROM plugin_secrets WHERE project_id = ? AND plugin = ? AND name = ?').run(projectId, plugin, name)
      return
    }
    this.#sql('INSERT INTO plugin_secrets (project_id, plugin, name, value, updated_at) VALUES (?,?,?,?,?) ON CONFLICT(project_id, plugin, name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
      .run(projectId, plugin, name, seal(value), nowIso())
  }
}
