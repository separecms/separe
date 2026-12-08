// TES-517 (B4): the one reader and writer of instance settings in the `meta` table (key → JSON text).
//
// Every instance setting (modules, plugins, sessions, email, LLM, embeds, activity, logging limits, backups, site
// address, the setup wizard …) is one row of `meta`. Reads go through the database's read cache
// (src/store/read-cache.ts): `meta` is a tracked table, so a change by this process or another one (the CLI, a second
// server) is seen on the next read, with no per-module TTL cache.
//
//   app.admin.settings.get('instance.modules')        // parsed JSON, or undefined
//   instanceSettings(db).set('instance.sessions', v)  // without an App
//   settingFromRows(db.all, 'instance.email')         // the doctor: a bare connection that only runs SQL
import type { DatabaseSync, StatementSync } from 'node:sqlite'
import { readCache, type ReadCache } from './read-cache.ts'

/** Keys with one row per person (and project): not part of the bulk read. TES-530: `notify:<userId>`, a person's email switches. */
const PER_PERSON = ['onboarding:', 'notify:']

export class InstanceSettings {
  #db: DatabaseSync
  #cache: ReadCache
  #stmts = new Map<string, StatementSync>()

  constructor(db: DatabaseSync) { this.#db = db; this.#cache = readCache(db) }

  #s(sql: string): StatementSync {
    let s = this.#stmts.get(sql)
    if (!s) { s = this.#db.prepare(sql); this.#stmts.set(sql, s) }
    return s
  }

  /** The stored text of a key, or undefined (also when the table does not exist yet or the database is closed). */
  raw(key: string, o: { fresh?: boolean } = {}): string | undefined {
    try {
      // `fresh` skips the cache: a compare-and-set loop must see what another process wrote a moment ago.
      if (o.fresh) return (this.#s('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined)?.value
      // Per-person rows (the dismissed onboarding checklist) are read one by one; everything else comes with one query.
      if (PER_PERSON.some((p) => key.startsWith(p))) return this.#cache.get(`meta:${key}`, () => (this.#s('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined)?.value)
      return this.#all()[key]
    } catch { return undefined }
  }

  /**
   * Every setting in one query (one round trip on Postgres), cached until `meta` or another cached table changes: a
   * request reads several settings (modules, sessions, logging limits, the site address), and the cache is dropped
   * often.
   */
  #all(): Record<string, string> {
    return this.#cache.get('meta:*', () => {
      const out: Record<string, string> = {}
      for (const r of this.#s("SELECT key, value FROM meta WHERE key NOT LIKE 'onboarding:%' AND key NOT LIKE 'notify:%'").all() as { key: string; value: string }[]) out[r.key] = r.value
      return out
    })
  }

  /**
   * The stored value of a key, parsed; undefined when there is none or it is not JSON. The object is shared with the
   * cache and frozen: copy it before changing it.
   */
  get<T = unknown>(key: string): T | undefined {
    try {
      return this.#cache.get(`meta.json:${key}`, () => {
        const raw = this.raw(key)
        if (raw === undefined) return undefined
        try { return JSON.parse(raw) as T } catch { return undefined }
      })
    } catch { return undefined }
  }

  /** Store a value as JSON; null or undefined deletes the key. */
  set(key: string, value: unknown) {
    if (value === null || value === undefined) this.delete(key)
    else this.setRaw(key, JSON.stringify(value))
  }

  /** Store text as it is (values that are not JSON, and callers that compare the stored text). */
  setRaw(key: string, value: string) {
    this.#s('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, value)
  }

  delete(key: string) { this.#s('DELETE FROM meta WHERE key = ?').run(key) }

  /**
   * Compare-and-set on the stored text: true when this caller changed it (one process wins a scheduled run, a
   * one-time ticket). `expected: null` means "no row yet". Reads the database, not the cache.
   */
  compareAndSet(key: string, expected: string | null, value: string): boolean {
    if (expected === null) {
      if (this.#s('SELECT 1 AS one FROM meta WHERE key = ?').get(key)) return false
      try { this.#s('INSERT INTO meta (key, value) VALUES (?, ?)').run(key, value); return true } catch { return false }
    }
    return Number(this.#s('UPDATE meta SET value = ? WHERE key = ? AND value = ?').run(value, key, expected).changes) === 1
  }
}

const INSTANCES = new WeakMap<object, InstanceSettings>()

/** The instance settings of a database (one object per connection; `app.admin.settings` is the same one). */
export function instanceSettings(db: DatabaseSync): InstanceSettings {
  let s = INSTANCES.get(db)
  if (!s) { s = new InstanceSettings(db); INSTANCES.set(db, s) }
  return s
}

/**
 * One setting through a function that only runs SQL (the doctor and the upgrade check open the database without an
 * App, and the table may not exist yet): the parsed value, or undefined.
 */
export function settingFromRows<T = unknown>(all: (sql: string, params?: unknown[]) => Record<string, unknown>[], key: string): T | undefined {
  try {
    const raw = all('SELECT value FROM meta WHERE key = ?', [key])[0]?.value
    return raw === undefined || raw === null ? undefined : JSON.parse(String(raw)) as T
  } catch { return undefined }
}

