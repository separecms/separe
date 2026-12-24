// WS-X: a per-database cache for the small admin rows that nearly every request reads: the project, its datasets and
// schema version, API tokens, sessions, memberships, OAuth client names, translation and firewall settings.
//
// On SQLite each of these lookups costs a few microseconds; on Postgres each is a blocking network round trip of the
// event loop (0.3 ms on the same host, 0.5 to 2 ms to a managed database), and a cached delivery query used to run
// six of them. The cache keeps one entry per key and drops *all* entries when any tracked table may have changed (in a
// cached column: TRACKED_COLUMNS; a token's last-used stamp drops only that token's entries, TES-680, and a session's
// activity stamp only that session's entry, TES-687):
//
// - SQLite: temporary triggers on the tracked tables call a JS function that bumps a counter (every write by this
//   connection, whoever runs it), and `PRAGMA data_version` changes when another connection or process commits.
// - Postgres: PgDatabase counts its own writes to the tracked tables, and a statement-level trigger (migration
//   000_baseline.sql) sends NOTIFY on every change; the connection's worker thread LISTENs and bumps a shared counter,
//   so writes by other processes (CLI, migrations) invalidate without a round trip.
//
// Entries are not added inside a transaction once it has written to a tracked table (a rollback would make them
// stale), and values are deep-frozen: callers get shared objects and must not mutate them.
import type { DatabaseSync, StatementSync } from 'node:sqlite'

/** Tables whose rows are cached somewhere through readCache(). A write to any of them drops every entry. */
export const TRACKED_TABLES = [
  'projects', 'datasets', 'schema_versions', 'api_tokens', 'sessions', 'users', 'memberships', 'roles', 'cors_origins',
  'webhooks', 'oauth_grants', 'oauth_clients', 'personal_tokens', 'translation_settings', 'firewall_settings',
  // TES-292: the enabled automations and the event waits of a project (read in every commit by the trigger hook).
  'automations', 'automation_waits',
  // 0.18 (WS-O1): organizations, their members and tokens (read on every project access check).
  'organizations', 'organization_members', 'organization_tokens',
  // feat/org-roles: organization roles (a member's grant joins them on every project access check).
  'organization_roles',
  // TES-475: instance tokens (looked up by secret on every request that carries one).
  'instance_tokens',
  // TES-517: instance settings (src/store/settings.ts), read on most requests (modules, sessions, logging limits).
  'meta',
  // TES-556: restricted documents and their people (read on every content read of a project that has one).
  'restricted_documents', 'document_access',
  // TES-584: whether a dataset has a review that is open or approved (asked twice in every commit).
  'document_reviews',
  // TES-582: single sign-on: the connections, their domains and who signs in with them (read for every session).
  'sso_connections', 'sso_domains', 'sso_identities',
] as const
/**
 * Tables where only some columns are cached: an UPDATE of other columns does not drop the cache (SQLite triggers
 * `UPDATE OF …`, Postgres the same in its NOTIFY trigger, PgDatabase in trackedWrite). Every commit bumps
 * datasets.content_version; every schedule tick moves automations.next_fire_at; a matched wait records its event.
 * A Postgres trigger names its columns in a migration: a change here needs one (test/read-cache.test.ts compares them).
 */
export const TRACKED_COLUMNS: Record<string, string[]> = {
  datasets: ['id', 'project_id', 'name', 'visibility', 'frozen'], // TES-536: frozen
  automations: ['enabled', 'active_version', 'trigger_type'],
  automation_waits: [],
  // TES-584: only whether a live review exists is cached.
  document_reviews: ['dataset_id', 'state'],
  // TES-475: last_used_at and last_used_ip change once a minute per token; the cached row does not need them fresh.
  instance_tokens: ['id', 'label', 'description', 'scope', 'token_hash', 'organizations', 'types', 'allowed_ips', 'rate_limit', 'expires_at', 'revoked_at'],
  // TES-680: every column but last_used_at (stamped once a minute per token in use). The code that stamps a token drops
  // the cache entries that hold its row (cache.delete), so lists and the next stamp see the new time; nothing else.
  api_tokens: ['id', 'project_id', 'label', 'token_hash', 'token_prefix', 'permissions', 'datasets', 'created_by', 'created_at', 'expires_at', 'rate_limit', 'types', 'agent_policy', 'origin', 'role', 'agent_id', 'acts_as_agent_id', 'write_scope'],
  personal_tokens: ['id', 'user_id', 'kind', 'label', 'token_hash', 'token_prefix', 'permissions', 'projects', 'datasets', 'types', 'agent_policy', 'rate_limit', 'created_at', 'expires_at', 'project_datasets', 'organization_id', 'org_scope', 'write_scope'],
  organization_tokens: ['id', 'organization_id', 'label', 'role', 'token_hash', 'token_prefix', 'created_by', 'created_at', 'expires_at', 'agent_policy', 'rate_limit'],
  oauth_grants: ['id', 'client_id', 'user_id', 'project_id', 'api_token_id', 'personal_token_id', 'resource', 'created_at'],
  oauth_clients: ['id', 'secret_hash', 'name', 'redirect_uris', 'grant_types', 'auth_method', 'scope', 'client_uri', 'logo_uri', 'software_id', 'software_version', 'source', 'registered_ip', 'created_at', 'updated_at'],
  // TES-687: every column but last_seen_at and expires_at, which activity moves once per touch interval per session
  // (src/auth/sessions.ts touchInterval). The touching process drops that session's entry (AdminStore.session()); a
  // process that did not see another's touch re-reads the row before it calls a session ended. Sign-in, sign-out and
  // revocation (INSERT, DELETE) and changes to users, memberships and roles still drop every entry at once.
  sessions: ['id_hash', 'user_id', 'csrf_token', 'created_at', 'ip', 'user_agent', 'remember', 'step_up_until', 'sso_connection_id', 'sso_at', 'second_factor_at'], // TES-693: step_up_until; TES-582: how it was made
}
const TRACKED = new Set<string>(TRACKED_TABLES)
export const isTrackedTable = (t: string) => TRACKED.has(t)

/** Database objects that track changes themselves (PgDatabase). */
interface SelfTracking { changeVersion(): number; isTransaction: boolean }

const MAX_ENTRIES = 5000

export class ReadCache {
  #map = new Map<string, unknown>()
  #version: () => number
  #inTx: () => boolean
  #seen = -1
  /** A change was seen inside the current transaction: it may be uncommitted, so nothing is stored until it ends. */
  #dirty = false
  hits = 0
  misses = 0

  constructor(version: () => number, inTx: () => boolean) { this.#version = version; this.#inTx = inTx }

  /**
   * The cached value of `key`, or `load()` (not stored when the load itself wrote, or inside a transaction that
   * changed a tracked table).
   * `cacheMisses: false` does not store an undefined result (lookups by secrets anyone can send).
   */
  get<T>(key: string, load: () => T, cacheMisses = true): T {
    const v = this.#version()
    const inTx = this.#inTx()
    if (v !== this.#seen) { this.#map.clear(); this.#seen = v; this.#dirty = inTx }
    else if (!inTx) this.#dirty = false
    if (this.#map.has(key)) { this.hits++; return this.#map.get(key) as T }
    this.misses++
    const value = load()
    // Inside a transaction a row is stored only while the transaction has not changed a tracked table (then it is
    // the committed row); a rollback cannot make it stale.
    if ((cacheMisses || value !== undefined) && !(inTx && this.#dirty) && this.#version() === v) {
      if (this.#map.size >= MAX_ENTRIES) this.#map.clear()
      this.#map.set(key, freeze(value))
    }
    return value
  }

  /**
   * A number that changes whenever a tracked table may have changed (the counter that drops the entries). For caches
   * kept elsewhere that read tracked tables and must not outlive a change, e.g. the two-factor policy answers (TES-853).
   */
  changeVersion(): number { return this.#version() }
  /** Drop every entry (tests, or after writes the trackers cannot see). */
  clear() { this.#map.clear() }
  /** Drop one entry (a value this process changed in a column the trackers ignore, e.g. datasets.content_version). */
  delete(key: string) { this.#map.delete(key) }
  get size() { return this.#map.size }
}

function freeze<T>(v: T): T {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v)
    for (const k of Object.keys(v)) freeze((v as Record<string, unknown>)[k])
  }
  return v
}

const CACHES = new WeakMap<object, ReadCache>()

/** The read cache of a database (one per connection, shared by every store that uses it). */
export function readCache(db: DatabaseSync): ReadCache {
  let c = CACHES.get(db)
  if (c) return c
  const pg = db as unknown as Partial<SelfTracking>
  if (typeof pg.changeVersion === 'function') {
    c = new ReadCache(() => pg.changeVersion!(), () => !!pg.isTransaction)
  } else {
    c = sqliteCache(db)
  }
  CACHES.set(db, c)
  return c
}

let seq = 0
function sqliteCache(db: DatabaseSync): ReadCache {
  let local = 0
  const fn = `separe_changed_${++seq}`
  db.function(fn, { deterministic: false, directOnly: false }, () => { local++; return null })
  const tables = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name))
  const ddl: string[] = []
  for (const t of TRACKED_TABLES) {
    if (!tables.has(t)) continue
    for (const ev of ['INSERT', 'UPDATE', 'DELETE']) {
      // Only the cached columns count (TRACKED_COLUMNS); a table whose rows never change in a cached column has no UPDATE trigger.
      const cols = TRACKED_COLUMNS[t]
      if (ev === 'UPDATE' && cols && !cols.length) continue
      const on = ev === 'UPDATE' && cols ? `UPDATE OF ${cols.join(', ')}` : ev
      ddl.push(`CREATE TEMP TRIGGER IF NOT EXISTS separe_rc_${t}_${ev.toLowerCase()} AFTER ${on} ON main.${t} BEGIN SELECT ${fn}(); END;`)
    }
  }
  db.exec(ddl.join('\n'))
  const dv: StatementSync = db.prepare('PRAGMA data_version')
  let lastDv = -1
  let checked = false
  // One monotonic counter: local writes (exact, through the triggers), plus one for every commit by another connection.
  // data_version is read once per event-loop turn: a request's lookups in the same turn share one snapshot.
  const version = () => {
    if (!checked) {
      checked = true
      setImmediate(() => { checked = false })
      const d = Number((dv.get() as { data_version: number }).data_version)
      if (d !== lastDv) { lastDv = d; local++ }
    }
    return local
  }
  return new ReadCache(version, () => db.isTransaction)
}
