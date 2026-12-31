// Users, sessions, projects, memberships, datasets, tokens, CORS, schema versions, webhooks (SQLite).
import { AsyncLocalStorage } from 'node:async_hooks'
import type { NameParts } from '../../identity/names.ts'
import { DurableQueue, seconds } from '../../lib/queue.ts' // C16
import type { DatabaseSync } from 'node:sqlite'
import { env } from '../../config.ts'
import { writeScopeFromJson, writeScopeJson, type WriteScope } from '../../auth/write-scope.ts' // TES-583
import { tokenRolePermissions, roleForPermissions, typesFromJson, typesJson, TOKEN_TYPES } from '../../auth/permissions.ts' // 0.17 (WS-C); C15
import { newId, newProjectId, randomSecret, sha256, nowIso } from '../../lib/ids.ts'
import { tx, stmt, runDeferred } from './db.ts'
import { toUser } from './user-row.ts'
import { SepareError } from '../../lib/errors.ts'
import type { ApiToken, CredentialOrigin, TypeScope, Dataset, DatasetFreeze, Permission, Project, ProjectSettings, Role, TokenRole, User, Webhook } from '../types.ts'
import type { SchemaDefinition } from '../../schema/types.ts'
import { withI18n, mergeSettings } from '../../i18n/settings.ts' // WS-K: settings.i18n normalization
import { normalizeI18n } from '../../i18n/permalinks.ts'
import { seal, unseal } from '../../lib/secrets.ts' // WS-S (TES-242)
import { readCache, type ReadCache } from '../read-cache.ts' // WS-X
import { instanceSettings, type InstanceSettings } from '../settings.ts' // TES-517 (B4)
import { DATASET_NAME } from '../../lib/names.ts'
import { notInTrash, parentNotInTrash } from '../live-projects.ts' // TES-925
import { HookList, aroundHooks, type AroundHook } from '../../lib/hooks.ts' // TES-878
import { DEFAULT_ORGANIZATION_ID, joinOrganizationOfProject } from '../../organizations/store.ts' // 0.18 (WS-O1)
import { noteRemoved } from '../../auth/sso/removed.ts' // TES-582
import { DEFAULT_LIMITS, sessionClock, sessionDeadline, touchInterval, type SessionEnd, type SessionLimits, type SessionTimes } from '../../auth/sessions.ts' // TES-429

type Row = Record<string, any>

export const DEFAULT_SETTINGS: ProjectSettings = {
  i18n: normalizeI18n({}), // English only
  defaultDataset: 'production',
  exposeSchema: false,
  schemaOwner: 'code', // 0.17: the schema is defined in code until an admin takes it over (src/schema/owner.ts)
}

/** TES-364: sort keys of a webhook's delivery log. */
export const DELIVERY_SORTS = ['time', 'status', 'attempts', 'document'] as const
/** Retry delays of webhook deliveries in seconds; after the last one a delivery fails (C16: src/lib/queue.ts). */
export const WEBHOOK_BACKOFF_S = [30, 120, 600, 3600, 21600]
/** How long a worker holds the deliveries it sends: longer than one pass (20 deliveries of one webhook at 10 s each). */
export const WEBHOOK_LEASE_MS = 5 * 60_000
export type DeliverySort = typeof DELIVERY_SORTS[number]
const DELIVERY_SORT_SQL: Record<DeliverySort, string> = { time: 'created_at', status: 'status', attempts: 'attempts', document: 'document_id' }

/** Stored settings; `delivery` (replaced by `cache`) may still be in older rows and is left out. */
const storedSettings = (json: string) => { const { delivery: _old, ...s } = JSON.parse(json); return s }
const toProject = (r: Row): Project => ({
  id: r.id, name: r.name, settings: withI18n({ ...DEFAULT_SETTINGS, ...storedSettings(r.settings) }) as ProjectSettings, schemaVersion: r.schema_version, createdAt: r.created_at,
  archivedAt: r.archived_at ?? null, archivedBy: r.archived_by ? JSON.parse(r.archived_by) : null, // WS-G (TES-209)
  organizationId: r.organization_id, // 0.18 (WS-O1)
})
/** TES-925: a project in the trash: who deleted it and when, and whether its final deletion began. */
export interface TrashedProject extends Project { deletedAt: string; deletedBy: string | null; purgeStartedAt: string | null
  /** It was never live: a project that is being made from a snapshot, or whose making was interrupted (createUnfinished()). */ unfinished: boolean }
/**
 * TES-925: the deleted_at of a project that is still being made from a snapshot (src/projects/from-snapshot.ts). Nothing
 * else ever deleted a project at that time, so no migration is needed: every rule of the trash already hides the project,
 * and with purge_started_at set as well the trash job removes it when the process that makes it died.
 */
const UNFINISHED_AT = '1970-01-01T00:00:00.000Z'
const toTrashed = (r: Row): TrashedProject => ({ ...toProject(r), deletedAt: r.deleted_at, deletedBy: r.deleted_by ?? null, purgeStartedAt: r.purge_started_at ?? null, unfinished: r.deleted_at === UNFINISHED_AT })
const toDataset = (r: Row): Dataset => ({
  id: r.id, projectId: r.project_id, name: r.name, visibility: r.visibility, contentVersion: r.content_version, createdAt: r.created_at,
  frozen: r.frozen ? JSON.parse(r.frozen) : null, // TES-536
})
const toToken = (r: Row): ApiToken => ({
  id: r.id, projectId: r.project_id, label: r.label, prefix: r.token_prefix, role: r.role ?? null, permissions: JSON.parse(r.permissions), // 0.17: role
  datasets: r.datasets ? JSON.parse(r.datasets) : null, createdBy: r.created_by, createdAt: r.created_at, lastUsedAt: r.last_used_at,
  rateLimit: r.rate_limit ?? null, types: typesFromJson(r.types, TOKEN_TYPES), // WS-D governance; C15 type scope
  writeScope: writeScopeFromJson(r.write_scope), // TES-583
  agentPolicy: r.agent_policy ? JSON.parse(r.agent_policy) : null, // WS-O
  origin: r.origin ? JSON.parse(r.origin) : null, // WS-G (TES-208)
  agentId: r.agent_id ?? null, // TES-551 (M2): a custom agent's credential
  actsAsAgentId: r.acts_as_agent_id ?? null, // TES-551 (M3): an external token that acts as a custom agent
})
/** WS-S (TES-242): stored secrets are "enc:v1:…" (sealed), "plain:…" (no SEPARE_SECRET_KEY yet) or legacy plain text. */
const openHookSecret = (stored: string): string | null => (/^(plain:|enc:v1:)/.test(stored) ? unseal(stored) : stored)
/** The last four characters of a secret, shown instead of the secret (none for short secrets). */
const hookSecretHint = (secret: string): string | null => (secret.length >= 16 ? secret.slice(-4) : null)
/** TES-450: custom headers are sealed like the secret ("enc:v1:…" / "plain:…" JSON); older rows hold plain JSON. */
const sealHeaders = (h: Record<string, string> | undefined | null): string => seal(JSON.stringify(h ?? {}))
const openHeaders = (stored: string): Record<string, string> | null => {
  const text = /^(plain:|enc:v1:)/.test(stored) ? unseal(stored) : stored
  if (text === null) return null
  try { const v = JSON.parse(text); return v && typeof v === 'object' && !Array.isArray(v) ? v : {} } catch { return {} }
}
const toHook = (r: Row, headers = openHeaders(r.headers)): Webhook => ({
  id: r.id, projectId: r.project_id, datasetId: r.dataset_id, name: r.name, url: r.url, events: JSON.parse(r.events),
  filter: r.filter, projection: r.projection, headers: headers ?? {}, ...(headers === null ? { headersUnreadable: true } : {}), secret: openHookSecret(r.secret) ?? '', secretHint: r.secret_hint ?? null, enabled: !!r.enabled,
  consecutiveFailures: r.consecutive_failures, createdAt: r.created_at,
  failingSince: r.failing_since ?? null, // TES-530: when the current failing streak began
  includePrivate: !!r.include_private, // WS-I
  debounceSeconds: Number(r.debounce_seconds ?? 0), // C4
})


/** A webhook delivery log entry. `lastResponse` is the receiver's last answer, cut to 1 KB. */
export interface Delivery {
  id: string; webhookId: string; webhookName: string; transactionId: string; documentId: string; operation: string; status: 'pending' | 'succeeded' | 'failed'; attempts: number
  /** When a pending delivery goes out (C4: a debounced one waits for more changes). */
  nextAttemptAt: string | null
  lastStatus: number | null; lastError: string | null; lastResponse: string | null; createdAt: string; completedAt: string | null
}

/** TES-429: a session row (the cookie's hash and its times). */
export interface SessionRow extends SessionTimes {
  idHash: string
  /** TES-582: the connection a session of single sign-on came from, and when the provider answered; null for every other session. */
  sso: { connectionId: string; at: string } | null
  /** TES-582: when the person's own second factor was asked for and right in this session; null when it was not. */
  secondFactorAt: string | null
}
/** TES-429: why a cookie no longer signs in, and whether it was a remembered session. TES-582: `sso`, the organization asks for a new sign-in with its provider. */
export interface SessionEndReason { reason: SessionEnd | 'revoked' | 'sso'; remember: boolean }
/** TES-582: how a session was made (none: the person's own sign-in, without a second factor). */
export interface SessionOrigin { ssoConnectionId?: string; /** the sign-in at the provider (default: now) */ ssoAt?: string; secondFactor?: boolean }
const originOf = (r: Row) => ({ sso: r.sso_connection_id ? { connectionId: r.sso_connection_id as string, at: r.sso_at as string } : null, secondFactorAt: (r.second_factor_at as string | null) ?? null })

/** TES-460: the last touch of each session made by this process (the stored row may wait in the deferred queue). */
const touchedAt = new Map<string, string>()
const TOUCHED_MAX = 20_000
function noteTouch(hash: string, at: string) {
  touchedAt.delete(hash)
  touchedAt.set(hash, at)
  if (touchedAt.size > TOUCHED_MAX) touchedAt.delete(touchedAt.keys().next().value!)
}

export class AdminStore {
  db: DatabaseSync
  /**
   * WS-X: projects, datasets, schema versions, tokens, sessions, CORS rules, memberships and webhooks are read on
   * nearly every request; on Postgres each read is a network round trip. Cached until any of their tables changes
   * (src/store/read-cache.ts). Returned objects are frozen and shared.
   */
  cache: ReadCache
  /** TES-517: instance settings (the `meta` table), read through the same cache. */
  settings: InstanceSettings
  /**
   * TES-878: what goes with a deleted account, project or dataset that its rows' foreign keys do not take (files,
   * settings, personal data elsewhere). Each hook runs before the delete, in the order added, and may return what runs
   * after it (src/lib/hooks.ts aroundHooks).
   */
  readonly deletion = { user: new HookList<AroundHook<[id: string]>>(), project: new HookList<AroundHook<[id: string]>>(), dataset: new HookList<AroundHook<[id: string]>>() }
  constructor(db: DatabaseSync) { this.db = db; this.cache = readCache(db); this.settings = instanceSettings(db); this.sealWebhookSecrets() }

  #get(sql: string, ...p: any[]): Row | undefined { return stmt(this.db, sql).get(...p) as Row | undefined }
  /** WS-X: cache `load()` under `key`, but only when it found something (misses are not cached). */
  #cachedPositive<T>(key: string, load: () => T | undefined): T | undefined { return this.cache.get(key, load, false) }
  #all(sql: string, ...p: any[]): Row[] { return stmt(this.db, sql).all(...p) as Row[] }
  #run(sql: string, ...p: any[]) { return stmt(this.db, sql).run(...p) }

  // ---------- users ----------
  userCount(): number { return (this.#get('SELECT COUNT(*) AS n FROM users') as Row).n }
  createUser(input: { email: string; name?: string; passwordHash?: string | null; isInstanceAdmin?: boolean; status?: User['status'] }): User {
    const id = newId('usr'); const now = nowIso()
    this.#run('INSERT INTO users (id,email,name,password_hash,is_instance_admin,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      id, input.email.trim().toLowerCase(), input.name ?? '', input.passwordHash ?? null, input.isInstanceAdmin ? 1 : 0,
      input.status ?? (input.passwordHash ? 'active' : 'invited'), now, now)
    return this.userById(id)!
  }
  /**
   * TES-507: cached (users is a table of the read cache). Lists label their rows with it (the actor of every activity
   * event, who deleted each Trash item), which on Postgres was one round trip per person and request.
   */
  userById(id: string): User | undefined { return this.#cachedPositive(`user:${id}`, () => { const r = this.#get('SELECT * FROM users WHERE id = ?', id); return r && toUser(r) }) }
  userByEmail(email: string): (User & { passwordHash: string | null }) | undefined {
    const r = this.#get('SELECT * FROM users WHERE email = ?', email.trim().toLowerCase())
    return r && { ...toUser(r), passwordHash: r.password_hash }
  }
  listUsers(): User[] { return this.#all('SELECT * FROM users ORDER BY created_at').map(toUser) }
  /** `names`: the name parts (null drops them); the caller derives `name` from them (src/identity/names.ts applyNames). */
  updateUser(id: string, patch: { name?: string; names?: NameParts | null; passwordHash?: string; isInstanceAdmin?: boolean; status?: User['status'] }) {
    const u = this.#get('SELECT * FROM users WHERE id = ?', id)
    if (!u) return
    const now = nowIso()
    // TES-846: when the person becomes an instance admin (a two-factor policy of instance admins counts from then).
    const promoted = patch.isInstanceAdmin === true && !u.is_instance_admin
    this.#run('UPDATE users SET name=?, name_parts=?, password_hash=?, is_instance_admin=?, admin_since=?, status=?, updated_at=? WHERE id=?',
      patch.name ?? u.name, patch.names === undefined ? u.name_parts ?? null : patch.names ? JSON.stringify(patch.names) : null,
      patch.passwordHash ?? u.password_hash, patch.isInstanceAdmin === undefined ? u.is_instance_admin : patch.isInstanceAdmin ? 1 : 0,
      promoted ? now : u.admin_since ?? null, patch.status ?? u.status, now, id)
  }
  deleteUser(id: string) { aroundHooks(this.deletion.user, [id], () => this.#deleteUser(id)) }
  #deleteUser(id: string) {
    const run = () => {
      for (const oid of this.organizationsWith(id)) noteRemoved(this.db, oid, id) // TES-582
      // The person's assistant conversations go with them (GDPR), with their messages and proposals, not 90 days later.
      // TES-551: so do their AI runs (with their steps) and every proposal they made (AI actions too).
      const conv = 'SELECT id FROM ai_threads WHERE user_id = ?'
      this.#run(`DELETE FROM ai_proposals WHERE conversation_id IN (${conv}) OR user_id = ? OR owner = ?`, id, id, `user:${id}`)
      this.#run(`DELETE FROM ai_messages WHERE conversation_id IN (${conv})`, id)
      this.#run(`DELETE FROM ai_run_steps WHERE run_id IN (SELECT id FROM ai_runs WHERE user_id = ? OR thread_id IN (${conv}))`, id, id)
      this.#run(`DELETE FROM ai_run_artifacts WHERE run_id IN (SELECT id FROM ai_runs WHERE user_id = ? OR thread_id IN (${conv}))`, id, id) // TES-551 (M3)
      this.#run(`DELETE FROM ai_runs WHERE user_id = ? OR thread_id IN (${conv})`, id, id)
      this.#run('DELETE FROM ai_threads WHERE user_id = ?', id)
      // TES-551 (design §7.3): the AI log keeps its rows (cost and usage stay true) without the person: their calls lose
      // the request and response bodies (their words), the user id, and their name where the person made the call.
      this.#run('DELETE FROM ai_call_bodies WHERE call_id IN (SELECT id FROM ai_calls WHERE user_id = ? OR principal_id = ?)', id, id)
      this.#run(`UPDATE ai_calls SET principal_id = NULL, principal_label = 'Deleted user' WHERE principal_id = ?`, id)
      this.#run(`UPDATE ai_calls SET principal_label = 'Deleted connection' WHERE user_id = ? AND substr(principal_id, 1, 4) = 'pat_'`, id)
      this.#run('UPDATE ai_calls SET user_id = NULL WHERE user_id = ?', id)
      this.#run('DELETE FROM users WHERE id = ?', id)
      this.#run('DELETE FROM meta WHERE key = ?', `notify:${id}`) // TES-530: the person's email switches
      this.#run('DELETE FROM meta WHERE key = ?', `devices.after:${id}`) // TES-537: known browsers
    }
    if (this.db.isTransaction) run(); else tx(this.db, run)
  }
  /** TES-537: the person proved they read their address (an emailed link). */
  markEmailVerified(id: string) { this.#run('UPDATE users SET email_verified_at = ? WHERE id = ?', nowIso(), id) }
  touchLogin(id: string) { runDeferred(this.db, 'UPDATE users SET last_login_at = ? WHERE id = ?', nowIso(), id) } // WS-X: write-behind

  // ---------- sessions ----------
  /** TES-429: the session limits in effect (set by the App from the environment and Server admin › Sign-in methods › Sessions). */
  sessionLimits: () => SessionLimits = () => DEFAULT_LIMITS

  /** TES-429: `remember` marks a "Remember me" sign-in (a persistent cookie and the long idle window). */
  createSession(userId: string, opts: { remember?: boolean } & SessionOrigin = {}): { cookie: string; csrf: string; session: SessionRow } {
    const cookie = randomSecret(32); const csrf = randomSecret(18); const now = new Date(sessionClock.now()).toISOString()
    const session: SessionRow = { idHash: sha256(cookie), createdAt: now, lastSeenAt: now, remember: !!opts.remember,
      sso: opts.ssoConnectionId ? { connectionId: opts.ssoConnectionId, at: opts.ssoAt ?? now } : null, secondFactorAt: opts.secondFactor ? now : null }
    this.#run('INSERT INTO sessions (id_hash,user_id,csrf_token,created_at,expires_at,last_seen_at,remember,sso_connection_id,sso_at,second_factor_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      session.idHash, userId, csrf, now, new Date(sessionDeadline(session, this.sessionLimits()).at).toISOString(), now, session.remember ? 1 : 0, session.sso?.connectionId ?? null, session.sso?.at ?? null, session.secondFactorAt)
    return { cookie, csrf, session }
  }
  /**
   * The user of a session cookie, or undefined when it is unknown, ended (idle or past its maximum) or its user is
   * disabled (sessionEnd() says which). Activity moves `last_seen_at` once per touch interval unless `touch` is false
   * (background requests, live streams re-checking); `touched` tells the caller to refresh a remembered cookie.
   * `force` touches now (POST /v1/auth/session, "Stay signed in").
   */
  session(cookie: string, opts: { touch?: boolean; force?: boolean } = {}): { user: User; csrf: string; session: SessionRow; touched: boolean } | undefined {
    const hash = sha256(cookie)
    const key = `session:${hash}`
    // WS-X: unknown cookies are not cached (anyone can send them); known sessions are, until a session or user changes.
    // TES-687: an activity stamp (last_seen_at, expires_at) is no change: it drops only this session's entry, below.
    const load = () => {
      const r = this.#get('SELECT s.csrf_token, s.created_at AS s_created_at, s.last_seen_at, s.remember, s.sso_connection_id, s.sso_at, s.second_factor_at, u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id_hash = ?', hash)
      return r && { user: toUser(r), csrf: r.csrf_token as string, session: { idHash: hash, createdAt: r.s_created_at as string, lastSeenAt: r.last_seen_at as string, remember: !!r.remember, ...originOf(r) }, status: r.status as string }
    }
    let r = this.#cachedPositive(key, load)
    if (!r || r.status === 'disabled') return
    const limits = this.sessionLimits()
    const now = sessionClock.now()
    // TES-460: a touch that waits in the deferred queue (heavy maintenance holds the file) counts as made: the later of
    // the stored time and the one this process noted, so a session never runs out while its touches wait.
    const seenOf = (s: SessionRow) => { const noted = touchedAt.get(hash); return noted && noted > s.lastSeenAt ? { ...s, lastSeenAt: noted } : s }
    let seen = seenOf(r.session)
    if (sessionDeadline(seen, limits).at <= now) {
      // TES-687: another server process may have moved last_seen_at since this one cached the row (its stamp does not
      // drop this cache): read the row again before the session counts as ended.
      this.cache.delete(key)
      r = this.#cachedPositive(key, load)
      if (!r || r.status === 'disabled') return
      seen = seenOf(r.session)
      // TES-429: an ended session stays in the table until pruneSessions() (a day later), so a request can be told why.
      if (sessionDeadline(seen, limits).at <= now) return
    }
    let session = seen
    let touched = false
    if (opts.force || (opts.touch !== false && now - Date.parse(seen.lastSeenAt) > touchInterval(seen.remember, limits))) {
      const next = { ...seen, lastSeenAt: new Date(now).toISOString() }
      const expires = new Date(sessionDeadline(next, limits).at).toISOString()
      // runDeferred: on a locked file the touch waits in the queue (coalesced per session) and never fails the request.
      runDeferred(this.db, 'UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id_hash = ?', next.lastSeenAt, expires, hash)
      noteTouch(hash, next.lastSeenAt)
      this.cache.delete(key) // TES-687: the stamp leaves every other entry in place (read-cache.ts TRACKED_COLUMNS)
      session = next
      touched = true
    }
    return { user: r.user, csrf: r.csrf, session, touched }
  }
  /**
   * TES-429: why a cookie no longer signs in (only asked after session() refused it): `idle` or `max` for a session
   * that ran out, `revoked` for one that was signed out, revoked, pruned or never existed, or whose user is disabled.
   */
  sessionEnd(cookie: string): SessionEndReason {
    const r = this.#get('SELECT s.created_at, s.last_seen_at, s.remember, u.status FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id_hash = ?', sha256(cookie))
    if (!r || r.status === 'disabled') return { reason: 'revoked', remember: false }
    const d = sessionDeadline({ createdAt: r.created_at, lastSeenAt: r.last_seen_at, remember: !!r.remember }, this.sessionLimits())
    return { reason: d.at <= sessionClock.now() ? d.by : 'revoked', remember: !!r.remember }
  }
  deleteSession(cookie: string) { this.#run('DELETE FROM sessions WHERE id_hash = ?', sha256(cookie)) }

  // ---------- projects ----------
  /**
   * 0.18 (WS-O1): every project belongs to one organization. Without `organizationId` (CLI, tests) it goes into
   * the default organization (the migrated one, else the oldest). Routes always pass the organization they checked.
   */
  createProject(input: { name: string; ownerId?: string; id?: string; organizationId?: string; settings?: Partial<ProjectSettings>; datasets?: { name: string; visibility: Dataset['visibility'] }[] }): Project {
    return this.project(this.#insertProject(input, null))!
  }
  /**
   * TES-925: a project nobody sees yet, without datasets. `work` fills it: only its own calls know the project (project(),
   * datasets()), every other request, job and process finds none. finishProject() makes it an ordinary project.
   */
  createUnfinished(input: { id: string; name: string; ownerId?: string; organizationId: string; settings?: Partial<ProjectSettings> }): string {
    return this.#insertProject({ ...input, datasets: [] }, UNFINISHED_AT)
  }
  inUnfinished<T>(id: string, work: () => T): T { return this.#making.run(id, work) }
  /** The one moment it appears, whole; false when it is gone or not an unfinished one. */
  finishProject(id: string): boolean {
    return Number(this.#run('UPDATE projects SET deleted_at = NULL, purge_started_at = NULL, updated_at = ? WHERE id = ? AND deleted_at = ?', nowIso(), id, UNFINISHED_AT).changes) === 1
  }
  #making = new AsyncLocalStorage<string>()
  #insertProject(input: { name: string; ownerId?: string; id?: string; organizationId?: string; settings?: Partial<ProjectSettings>; datasets?: { name: string; visibility: Dataset['visibility'] }[] }, hidden: string | null): string {
    const id = input.id ?? newProjectId(); const now = nowIso()
    const settings = mergeSettings({ ...DEFAULT_SETTINGS }, input.settings) as ProjectSettings // WS-K
    const organizationId = input.organizationId ?? this.defaultOrganizationId()
    tx(this.db, () => {
      this.#run('INSERT INTO projects (id,name,settings,created_at,updated_at,organization_id,deleted_at,purge_started_at) VALUES (?,?,?,?,?,?,?,?)', id, input.name, JSON.stringify(settings), now, now, organizationId, hidden, hidden)
      if (input.ownerId) { this.#run('INSERT INTO memberships (project_id,user_id,role,created_at) VALUES (?,?,?,?)', id, input.ownerId, 'owner', now); joinOrganizationOfProject(this.db, id, input.ownerId) }
      for (const d of input.datasets ?? [{ name: settings.defaultDataset, visibility: 'public' as const }]) {
        this.#run('INSERT INTO datasets (id,project_id,name,visibility,created_at) VALUES (?,?,?,?,?)', newId('dst'), id, d.name, d.visibility, now)
      }
    })
    return id
  }
  /** 0.18 (WS-O1): the organization new projects join when no organization is named (created on demand). */
  defaultOrganizationId(): string {
    const r = this.#get('SELECT id FROM organizations ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END, created_at LIMIT 1', DEFAULT_ORGANIZATION_ID)
    if (r) return r.id
    const now = nowIso()
    this.#run('INSERT INTO organizations (id,name,slug,quotas,settings,created_at,updated_at) VALUES (?,?,?,?,?,?,?)', DEFAULT_ORGANIZATION_ID, 'Default', 'default', '{}', '{}', now, now)
    return DEFAULT_ORGANIZATION_ID
  }
  /** A live project. TES-925: one in the trash is unknown here, in listProjects(), datasets(), membership() and to its tokens. */
  project(id: string): Project | undefined {
    if (this.#making.getStore() === id) return this.storedProjects().find((p) => p.id === id)
    return this.#cachedPositive(`project:${id}`, () => { const r = this.#get('SELECT * FROM projects WHERE id = ? AND deleted_at IS NULL', id); return r && toProject(r) })
  }
  listProjects(): Project[] { return this.cache.get('projects', () => this.#all('SELECT * FROM projects WHERE deleted_at IS NULL ORDER BY created_at').map(toProject)) }
  /**
   * TES-925: every project the database holds, the trash included. Only for work on what is stored, not on what is
   * served: erasing a person's data, deciding whether a file is still named somewhere, the size of the server.
   */
  storedProjects(): Project[] { return this.cache.get('projects:stored', () => this.#all('SELECT * FROM projects ORDER BY created_at').map(toProject)) }

  // ---------- the trash of projects (TES-925; the rules are in src/projects/trash.ts) ----------
  /** The projects in the trash, the last deleted first; of one organization, or of every one. */
  trashedProjects(organizationId?: string): TrashedProject[] {
    return this.#hidden().filter((p) => !p.unfinished && (organizationId === undefined || p.organizationId === organizationId))
  }
  /** Projects that are being made from a snapshot, or were when their process stopped (the trash job removes those). */
  unfinishedProjects(): TrashedProject[] { return this.#hidden().filter((p) => p.unfinished) }
  #hidden(): TrashedProject[] { return this.cache.get('projects:trash', () => this.#all('SELECT * FROM projects WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC, id').map(toTrashed)) }
  /** One project of the trash, an unfinished one too (`unfinished`). */
  trashedProject(id: string): TrashedProject | undefined { return this.#hidden().find((p) => p.id === id) }
  inTrash(id: string): boolean { return this.#making.getStore() !== id && !!this.trashedProject(id) }
  /** Move a live project to the trash; false when it is not live (any more). */
  trashProject(id: string, by: string | null, at = nowIso()): boolean {
    return Number(this.#run('UPDATE projects SET deleted_at = ?, deleted_by = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL', at, by, nowIso(), id).changes) === 1
  }
  /** Take a project out of the trash; false when it is not there, or its final deletion began. */
  untrashProject(id: string): boolean {
    return Number(this.#run('UPDATE projects SET deleted_at = NULL, deleted_by = NULL, updated_at = ? WHERE id = ? AND deleted_at IS NOT NULL AND purge_started_at IS NULL', nowIso(), id).changes) === 1
  }
  /** The point of no return: from here on the project cannot be restored. True when it is in the trash (again true for an interrupted deletion). */
  startPurge(id: string): boolean {
    return Number(this.#run('UPDATE projects SET purge_started_at = COALESCE(purge_started_at, ?) WHERE id = ? AND deleted_at IS NOT NULL', nowIso(), id).changes) === 1
  }
  /** A stored project and its datasets, in the trash or not (as storedProjects()). */
  storedProject(id: string): Project | undefined { return this.project(id) ?? this.trashedProject(id) }
  storedDatasets(id: string): Dataset[] { return this.inTrash(id) ? this.#all('SELECT * FROM datasets WHERE project_id = ? ORDER BY created_at', id).map(toDataset) : this.datasets(id) }

  projectsForUser(userId: string): (Project & { role: Role })[] {
    return this.#all('SELECT p.*, m.role FROM projects p JOIN memberships m ON m.project_id = p.id WHERE m.user_id = ? AND p.deleted_at IS NULL ORDER BY p.created_at', userId)
      .map((r) => ({ ...toProject(r), role: r.role }))
  }
  updateProject(id: string, patch: { name?: string; settings?: Partial<ProjectSettings> }) {
    const p = this.project(id)
    if (!p) return
    this.#run('UPDATE projects SET name = ?, settings = ?, updated_at = ? WHERE id = ?', patch.name ?? p.name,
      JSON.stringify(mergeSettings(p.settings, patch.settings)), nowIso(), id)
  }
  /** For good: the row, and with it everything that hangs on it. A person's delete goes to the trash first (src/projects/trash.ts). */
  deleteProject(id: string) { aroundHooks(this.deletion.project, [id], () => this.#run('DELETE FROM projects WHERE id = ?', id)) }
  /** WS-G (TES-209): archive (by = who) or unarchive (archived = false) a project. */
  setArchived(id: string, archived: boolean, by: CredentialOrigin | null = null) {
    this.#run('UPDATE projects SET archived_at = ?, archived_by = ?, updated_at = ? WHERE id = ?', archived ? nowIso() : null, archived && by ? JSON.stringify(by) : null, nowIso(), id)
  }
  /** WS-G (TES-209): true while the project is archived (cheap: every write asks). */
  isArchived(id: string): boolean { return !!this.project(id)?.archivedAt }
  /** 0.18 (WS-O1): the project's organization while it is suspended, else null (cheap: every write asks). */
  suspendedOrganization(projectId: string): { id: string; name: string } | null {
    return this.cache.get(`suspended:${projectId}`, () => {
      const r = this.#get('SELECT o.id, o.name FROM projects p JOIN organizations o ON o.id = p.organization_id WHERE p.id = ? AND p.deleted_at IS NULL AND o.suspended_at IS NOT NULL', projectId)
      return r ? { id: r.id as string, name: r.name as string } : null
    })
  }

  // ---------- memberships ----------
  members(projectId: string): (User & { role: Role })[] {
    return this.#all('SELECT u.*, m.role FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.project_id = ? ORDER BY m.created_at', projectId)
      .map((r) => ({ ...toUser(r), role: r.role }))
  }
  membership(projectId: string, userId: string): Role | undefined {
    return this.cache.get(`membership:${projectId}:${userId}`, () => this.#get(`SELECT role FROM memberships WHERE project_id = ? AND user_id = ? AND ${notInTrash()}`, projectId, userId)?.role)
  }
  setMember(projectId: string, userId: string, role: Role) {
    // TES-846: role_since, when the role changes (a two-factor policy of some roles counts from then).
    this.#run(`INSERT INTO memberships (project_id,user_id,role,created_at) VALUES (?,?,?,?) ON CONFLICT (project_id,user_id) DO UPDATE SET role = excluded.role,
      role_since = CASE WHEN memberships.role <> excluded.role THEN excluded.created_at ELSE memberships.role_since END`,
      projectId, userId, role, nowIso())
    joinOrganizationOfProject(this.db, projectId, userId) // 0.18 (WS-O1)
  }
  removeMember(projectId: string, userId: string) {
    this.#run('DELETE FROM memberships WHERE project_id = ? AND user_id = ?', projectId, userId)
    // TES-582: whoever was in the organization through this project only has left it: single sign-on does not bring them back.
    const o = this.#get('SELECT organization_id AS id FROM projects WHERE id = ?', projectId)
    if (o && !this.organizationsWith(userId).includes(o.id)) noteRemoved(this.db, o.id, userId)
  }
  /** The organizations a person is in, by a role there or by a project (one in the trash too). */
  organizationsWith(userId: string): string[] {
    return this.#all('SELECT organization_id AS id FROM organization_members WHERE user_id = ? UNION SELECT p.organization_id AS id FROM memberships m JOIN projects p ON p.id = m.project_id WHERE m.user_id = ?', userId, userId).map((r) => r.id as string)
  }

  // ---------- datasets ----------
  /** WS-X: cached; `contentVersion` of the returned datasets is not kept current (use contentVersion()). */
  datasets(projectId: string): Dataset[] {
    if (this.#making.getStore() === projectId) return this.#all('SELECT * FROM datasets WHERE project_id = ? ORDER BY created_at', projectId).map(toDataset)
    return this.cache.get(`datasets:${projectId}`, () => this.#all(`SELECT * FROM datasets WHERE project_id = ? AND ${notInTrash()} ORDER BY created_at`, projectId).map(toDataset))
  }
  dataset(projectId: string, name: string): Dataset | undefined {
    if (this.#making.getStore() === projectId) return this.datasets(projectId).find((d) => d.name === name)
    return this.#cachedPositive(`dataset:${projectId}:${name}`, () => { const r = this.#get(`SELECT * FROM datasets WHERE project_id = ? AND name = ? AND ${notInTrash()}`, projectId, name); return r && toDataset(r) })
  }
  createDataset(projectId: string, name: string, visibility: Dataset['visibility']): Dataset {
    // WS-S (TES-215): one rule for every caller (REST, copy, MCP, imports): names are URL and path segments.
    if (typeof name !== 'string' || !DATASET_NAME.test(name)) throw new SepareError(400, 'bad_request', 'Dataset names: lowercase letters, digits, "-" and "_" (max 64)')
    if (visibility !== 'public' && visibility !== 'private') throw new SepareError(400, 'bad_request', 'visibility must be public or private')
    this.#run('INSERT INTO datasets (id,project_id,name,visibility,created_at) VALUES (?,?,?,?,?)', newId('dst'), projectId, name, visibility, nowIso())
    return this.dataset(projectId, name)!
  }
  updateDataset(id: string, visibility: Dataset['visibility']) { this.#run('UPDATE datasets SET visibility = ? WHERE id = ?', visibility, id) }
  /**
   * TES-536: set or clear a dataset's freeze. `ifOperation`: only while the stored freeze is that operation's (an
   * operation renews or ends its own freeze, never one an admin set or replaced). Returns whether a row changed.
   */
  /** TES-536: freeze only while the stored value is still `expected` (none, or the expired freeze read): a compare-and-set. */
  freezeIfFree(id: string, frozen: DatasetFreeze, expected: DatasetFreeze | null): boolean {
    const r = expected === null
      ? this.#run('UPDATE datasets SET frozen = ? WHERE id = ? AND frozen IS NULL', JSON.stringify(frozen), id)
      : this.#run('UPDATE datasets SET frozen = ? WHERE id = ? AND frozen = ?', JSON.stringify(frozen), id, JSON.stringify(expected))
    return Number(r.changes) === 1
  }
  setDatasetFrozen(id: string, frozen: DatasetFreeze | null, ifOperation?: string): boolean {
    if (ifOperation === undefined) return Number(this.#run('UPDATE datasets SET frozen = ? WHERE id = ?', frozen ? JSON.stringify(frozen) : null, id).changes) === 1
    const cur = this.#get('SELECT frozen FROM datasets WHERE id = ?', id)?.frozen
    const op = cur ? (JSON.parse(cur) as DatasetFreeze).operation?.id : undefined
    if (op !== ifOperation) return false
    return Number(this.#run('UPDATE datasets SET frozen = ? WHERE id = ? AND frozen = ?', frozen ? JSON.stringify(frozen) : null, id, cur).changes) === 1
  }
  deleteDataset(id: string) { aroundHooks(this.deletion.dataset, [id], () => this.#run('DELETE FROM datasets WHERE id = ?', id)) }
  /** WS-X: write-behind on Postgres outside a transaction; contentVersion() reads after it see the new value. */
  bumpContentVersion(id: string): void {
    runDeferred(this.db, 'UPDATE datasets SET content_version = content_version + 1 WHERE id = ?', id)
    this.cache.delete(`contentVersion:${id}`)
  }
  /**
   * WS-X: cached (route resolution asks on every request). Bumps by this process drop the entry; on SQLite a commit by
   * another connection clears the cache; on Postgres another process's bump is not seen, like its content (the
   * in-memory mirror is per process).
   */
  contentVersion(id: string): number { return this.cache.get(`contentVersion:${id}`, () => this.#get('SELECT content_version FROM datasets WHERE id = ?', id)?.content_version ?? 0) }

  // ---------- API tokens ----------
  createToken(input: { projectId: string; label: string; permissions: Permission[]; role?: TokenRole | null; datasets?: string[] | null; createdBy?: string | null; secret?: string; types?: TypeScope | null; writeScope?: WriteScope | null; origin?: CredentialOrigin | null; /** TES-551 (M2) */ agentId?: string | null }): { token: ApiToken; secret: string } {
    const id = newId('tok'); const secret = input.secret ?? `tsk_${randomSecret(32)}`
    // 0.17 (WS-C): a permission list that equals a built-in role is stored as that role (the role's permissions apply).
    const role = input.role !== undefined ? input.role : roleForPermissions(input.permissions)
    // TES-469: one INSERT (it was an INSERT and up to four UPDATEs, so a failure part-way left a token without its
    // type limits). types: the C15 type scope (default: every type, no private content); origin: WS-G (TES-208).
    this.#run('INSERT INTO api_tokens (id,project_id,label,token_hash,token_prefix,permissions,datasets,created_by,created_at,types,origin,role,agent_id,write_scope) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      id, input.projectId, input.label, sha256(secret), secret.slice(0, 12), JSON.stringify(role ? tokenRolePermissions(role) : input.permissions),
      input.datasets?.length ? JSON.stringify(input.datasets) : null, input.createdBy ?? null, nowIso(), typesJson(input.types ?? TOKEN_TYPES),
      input.origin ? JSON.stringify(input.origin) : null, role || null, input.agentId ?? null, writeScopeJson(input.writeScope))
    return { token: toToken(this.#get('SELECT * FROM api_tokens WHERE id = ?', id)!), secret }
  }
  /**
   * TES-680: a last-used stamp does not drop the read cache (src/store/read-cache.ts TRACKED_COLUMNS); the entries that
   * hold the token's row are dropped here, so the token list and the next stamp see the new time.
   */
  forgetTokenRow(projectId: string, hash?: string) {
    this.cache.delete(`tokens:${projectId}`)
    if (hash) this.cache.delete(`token:${hash}`)
  }
  tokens(projectId: string): ApiToken[] { return this.cache.get(`tokens:${projectId}`, () => this.#all('SELECT * FROM api_tokens WHERE project_id = ? ORDER BY created_at', projectId).map(toToken)) }
  /** TES-976: the live tokens a credential created, in every project (not those of AI agents: they go with their agent). */
  tokensCreatedBy(credentialId: string): ApiToken[] {
    return this.#all(`SELECT * FROM api_tokens WHERE origin LIKE ? AND agent_id IS NULL AND (expires_at IS NULL OR expires_at >= ?) AND ${notInTrash()} ORDER BY created_at, id`, `%${credentialId}%`, nowIso())
      .map(toToken).filter((t) => t.origin?.id === credentialId)
  }
  tokenBySecret(secret: string): ApiToken | undefined {
    const hash = sha256(secret)
    // WS-X: unknown secrets are not cached (anyone can send them).
    const r = this.#cachedPositive(`token:${hash}`, () => { const r = this.#get(`SELECT * FROM api_tokens WHERE token_hash = ? AND ${notInTrash()}`, hash); return r && { token: toToken(r), expiresAt: r.expires_at as string | null } })
    if (!r || (r.expiresAt && r.expiresAt < nowIso())) return
    if (!r.token.lastUsedAt || Date.now() - Date.parse(r.token.lastUsedAt) > 60e3) {
      runDeferred(this.db, 'UPDATE api_tokens SET last_used_at = ? WHERE id = ?', nowIso(), r.token.id)
      this.forgetTokenRow(r.token.projectId, hash)
    }
    return r.token
  }
  /** C15: set the type scope of a token (WS-D write lists, WS-S private content). */
  setTokenTypes(projectId: string, id: string, types: TypeScope): boolean {
    return Number(this.#run('UPDATE api_tokens SET types = ? WHERE project_id = ? AND id = ?', typesJson(types), projectId, id).changes) > 0
  }
  /** TES-583: set or clear (null) the documents and fields a token may change. */
  setTokenWriteScope(projectId: string, id: string, scope: WriteScope | null): boolean {
    return Number(this.#run('UPDATE api_tokens SET write_scope = ? WHERE project_id = ? AND id = ?', writeScopeJson(scope), projectId, id).changes) > 0
  }
  /** TES-865: set a token's permissions (stored as a built-in role when the list equals one, as on create). */
  setTokenPermissions(projectId: string, id: string, permissions: Permission[]): boolean {
    const role = roleForPermissions(permissions)
    return Number(this.#run('UPDATE api_tokens SET permissions = ?, role = ? WHERE project_id = ? AND id = ?', JSON.stringify(role ? tokenRolePermissions(role) : permissions), role || null, projectId, id).changes) > 0
  }
  deleteToken(projectId: string, id: string) { this.#run('DELETE FROM api_tokens WHERE project_id = ? AND id = ?', projectId, id) }

  // ---------- CORS ----------
  cors(projectId: string): { id: string; origin: string; allowCredentials: boolean }[] {
    return this.cache.get(`cors:${projectId}`, () => this.#all('SELECT * FROM cors_origins WHERE project_id = ? ORDER BY created_at', projectId)
      .map((r) => ({ id: r.id, origin: r.origin, allowCredentials: !!r.allow_credentials })))
  }
  addCors(projectId: string, origin: string, allowCredentials: boolean) {
    this.#run('INSERT INTO cors_origins (id,project_id,origin,allow_credentials,created_at) VALUES (?,?,?,?,?) ON CONFLICT (project_id,origin) DO UPDATE SET allow_credentials = excluded.allow_credentials',
      newId('cor'), projectId, origin.replace(/\/$/, ''), allowCredentials ? 1 : 0, nowIso())
  }
  deleteCors(projectId: string, id: string) { this.#run('DELETE FROM cors_origins WHERE project_id = ? AND id = ?', projectId, id) }

  // ---------- schema ----------
  schema(projectId: string): { definition: SchemaDefinition; version: number } {
    const r = this.#get('SELECT * FROM schema_versions WHERE project_id = ? ORDER BY version DESC LIMIT 1', projectId)
    return r ? { definition: JSON.parse(r.definition), version: r.version } : { definition: { types: [] }, version: 0 }
  }
  /** TES-191: the latest schema version without parsing the definition (hot path: every request asks). */
  latestSchemaVersion(projectId: string): number {
    return this.cache.get(`schemaVersion:${projectId}`, () => this.#get('SELECT MAX(version) AS v FROM schema_versions WHERE project_id = ?', projectId)?.v ?? 0)
  }
  saveSchema(projectId: string, definition: SchemaDefinition, changes: unknown, author: string): number {
    return tx(this.db, () => {
      const version = this.schema(projectId).version + 1
      this.#run('INSERT INTO schema_versions (project_id,version,definition,changes,author,created_at) VALUES (?,?,?,?,?,?)',
        projectId, version, JSON.stringify(definition), JSON.stringify(changes), author, nowIso())
      this.#run('UPDATE projects SET schema_version = ?, updated_at = ? WHERE id = ?', version, nowIso(), projectId)
      return version
    })
  }
  schemaVersions(projectId: string, version?: number): { version: number; author: string; createdAt: string; changes: unknown }[] {
    if (version !== undefined) return this.#all('SELECT version, author, created_at, changes FROM schema_versions WHERE project_id = ? AND version = ?', projectId, version)
      .map((r) => ({ version: r.version, author: r.author, createdAt: r.created_at, changes: JSON.parse(r.changes) }))
    return this.#all('SELECT version, author, created_at, changes FROM schema_versions WHERE project_id = ? ORDER BY version DESC LIMIT 100', projectId)
      .map((r) => ({ version: r.version, author: r.author, createdAt: r.created_at, changes: JSON.parse(r.changes) }))
  }
  schemaVersion(projectId: string, version: number): SchemaDefinition | undefined {
    const r = this.#get('SELECT definition FROM schema_versions WHERE project_id = ? AND version = ?', projectId, version)
    return r && JSON.parse(r.definition)
  }

  // ---------- webhooks ----------
  hooks(projectId: string): Webhook[] { return this.#all('SELECT * FROM webhooks WHERE project_id = ? ORDER BY created_at', projectId).map((r) => toHook(r)) }
  /** WS-X: cached (every commit asks); frozen. */
  hooksForDataset(datasetId: string): Webhook[] { return this.cache.get(`hooks:${datasetId}`, () => this.#all('SELECT * FROM webhooks WHERE dataset_id = ? AND enabled = 1', datasetId).map((r) => toHook(r))) }
  hook(projectId: string, id: string): Webhook | undefined { const r = this.#get('SELECT * FROM webhooks WHERE project_id = ? AND id = ?', projectId, id); return r && toHook(r) }
  createHook(input: Omit<Webhook, 'id' | 'createdAt' | 'consecutiveFailures' | 'secret' | 'secretHint' | 'enabled' | 'includePrivate' | 'debounceSeconds'> & { secret?: string; enabled?: boolean; includePrivate?: boolean; debounceSeconds?: number }): Webhook {
    const id = newId('whk'); const now = nowIso()
    const secret = input.secret || randomSecret(24)
    this.#run('INSERT INTO webhooks (id,project_id,dataset_id,name,url,events,filter,projection,headers,secret,secret_hint,enabled,debounce_seconds,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      id, input.projectId, input.datasetId, input.name, input.url, JSON.stringify(input.events), input.filter, input.projection,
      sealHeaders(input.headers), seal(secret), hookSecretHint(secret), input.enabled === false ? 0 : 1, input.debounceSeconds ?? 0, now, now)
    if (input.includePrivate) this.#run('UPDATE webhooks SET include_private = 1 WHERE id = ?', id) // WS-I
    return this.hook(input.projectId, id)!
  }
  updateHook(projectId: string, id: string, patch: Partial<Pick<Webhook, 'name' | 'url' | 'events' | 'filter' | 'projection' | 'headers' | 'enabled' | 'includePrivate' | 'debounceSeconds'>>) {
    const h = this.hook(projectId, id)
    if (!h) return
    if (patch.includePrivate !== undefined) this.#run('UPDATE webhooks SET include_private = ? WHERE id = ?', patch.includePrivate ? 1 : 0, id) // WS-I
    if (patch.debounceSeconds !== undefined) this.#run('UPDATE webhooks SET debounce_seconds = ? WHERE id = ?', patch.debounceSeconds, id) // C4
    const m = { ...h, ...patch }
    // Switching a webhook on starts afresh: no failures, no failing streak (TES-530: a new streak may email again).
    const fresh = patch.enabled ? 1 : 0
    this.#run(`UPDATE webhooks SET name=?, url=?, events=?, filter=?, projection=?, headers=?, enabled=?, consecutive_failures = CASE WHEN ? = 1 THEN 0 ELSE consecutive_failures END,
      failing_since = CASE WHEN ? = 1 THEN NULL ELSE failing_since END, failing_span_at = CASE WHEN ? = 1 THEN NULL ELSE failing_span_at END,
      last_failed_at = CASE WHEN ? = 1 THEN NULL ELSE last_failed_at END, failing_notified = CASE WHEN ? = 1 THEN NULL ELSE failing_notified END, updated_at=? WHERE id=?`,
      m.name, m.url, JSON.stringify(m.events), m.filter, m.projection, patch.headers !== undefined || !h.headersUnreadable ? sealHeaders(m.headers) : this.#get('SELECT headers FROM webhooks WHERE id = ?', id)!.headers, m.enabled ? 1 : 0, fresh, fresh, fresh, fresh, fresh, nowIso(), id)
  }
  /** WS-S (TES-242): replace the signing secret (generated when omitted); returns the new secret (shown once). */
  setHookSecret(projectId: string, id: string, secret?: string): string | undefined {
    if (!this.hook(projectId, id)) return undefined
    const next = secret || randomSecret(24)
    this.#run('UPDATE webhooks SET secret = ?, secret_hint = ?, updated_at = ? WHERE id = ?', seal(next), hookSecretHint(next), nowIso(), id)
    return next
  }
  /**
   * WS-S (TES-242): seal secrets stored in plain text (before 0.5, or while SEPARE_SECRET_KEY was unset) and fill
   * missing hints. Runs at startup; a no-op once every secret is sealed.
   */
  sealWebhookSecrets(): number {
    const key = env.isSet('SEPARE_SECRET_KEY')
    let n = 0
    for (const r of this.#all("SELECT id, secret, secret_hint FROM webhooks WHERE secret NOT LIKE 'enc:v1:%' OR secret_hint IS NULL")) {
      const plain = openHookSecret(r.secret)
      if (plain === null) continue // sealed with another key: left alone (deliveries report it; rotate the secret)
      const stored = key && !String(r.secret).startsWith('enc:v1:') ? seal(plain) : r.secret
      if (stored === r.secret && (r.secret_hint ?? null) === hookSecretHint(plain)) continue
      this.#run('UPDATE webhooks SET secret = ?, secret_hint = ? WHERE id = ?', stored, hookSecretHint(plain), r.id)
      n++
    }
    // TES-450: custom headers (often an Authorization value) are sealed the same way: plain JSON of older rows, and
    // "plain:" values once the key is set.
    for (const r of this.#all("SELECT id, headers FROM webhooks WHERE headers NOT LIKE 'enc:v1:%'")) {
      if (!key && String(r.headers).startsWith('plain:')) continue
      const h = openHeaders(r.headers)
      if (h === null) continue
      this.#run('UPDATE webhooks SET headers = ? WHERE id = ?', sealHeaders(h), r.id)
      n++
    }
    return n
  }
  deleteHook(projectId: string, id: string) { this.#run('DELETE FROM webhooks WHERE project_id = ? AND id = ?', projectId, id) }

  /**
   * Queue a delivery. C4: with `debounceSeconds`, the delivery waits that long, and a change that comes while it waits
   * replaces it (body, document, operation) and starts the wait again, so a burst of changes is one request. Only a
   * delivery nobody has tried or claimed yet is replaced; one statement, so it is safe with several server processes.
   */
  enqueueDelivery(d: { webhookId: string; transactionId: string; documentId: string; operation: string; body: string }, debounceSeconds = 0) {
    const now = nowIso()
    const at = debounceSeconds > 0 ? new Date(Date.now() + debounceSeconds * 1000).toISOString() : now
    if (debounceSeconds > 0) {
      const merged = this.#run(`UPDATE webhook_deliveries SET transaction_id = ?, document_id = ?, operation = ?, body = ?, next_attempt_at = ?
        WHERE id = (SELECT id FROM webhook_deliveries WHERE webhook_id = ? AND status = 'pending' AND attempts = 0 AND lease_until IS NULL AND next_attempt_at > ? AND transaction_id NOT LIKE 'held:%' ORDER BY created_at DESC LIMIT 1)`,
        d.transactionId, d.documentId, d.operation, d.body, at, d.webhookId, now)
      if (Number(merged.changes) > 0) return
    }
    this.#run('INSERT INTO webhook_deliveries (id,webhook_id,transaction_id,document_id,operation,body,status,next_attempt_at,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      newId('dlv'), d.webhookId, d.transactionId, d.documentId, d.operation, d.body, 'pending', at, now)
  }
  /** Was a delivery of this transaction queued for the webhook since then? For a sender that takes over from one that died. */
  hasDelivery(webhookId: string, transactionId: string, since: string): boolean { return !!this.#get('SELECT 1 AS found FROM webhook_deliveries WHERE webhook_id = ? AND transaction_id = ? AND created_at >= ? LIMIT 1', webhookId, transactionId, since) }
  /**
   * TES-544: a delivery held back until `until`, for an asset event group that is still running (src/webhooks/assets.ts).
   * It is stored inside the write's transaction, so a crash cannot lose it: an unreleased hold simply runs out and the
   * delivery goes out with what was committed. Its transaction id carries `held:` until it is released, which keeps
   * the debounce merge of enqueueDelivery away from it. Returns the delivery id.
   */
  holdDelivery(d: { webhookId: string; transactionId: string; documentId: string; operation: string; body: string }, until: string): string {
    const id = newId('dlv')
    this.#run('INSERT INTO webhook_deliveries (id,webhook_id,transaction_id,document_id,operation,body,status,next_attempt_at,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      id, d.webhookId, `held:${d.transactionId}`, d.documentId, d.operation, d.body, 'pending', until, nowIso())
    return id
  }
  /** TES-544: change a held delivery that nobody has tried or claimed yet; false when it is gone or on its way. */
  rewriteHeldDelivery(id: string, d: { transactionId: string; documentId: string; operation: string; body: string }, until: string): boolean {
    return Number(this.#run(`UPDATE webhook_deliveries SET transaction_id = ?, document_id = ?, operation = ?, body = ?, next_attempt_at = ?
      WHERE id = ? AND status = 'pending' AND attempts = 0 AND lease_until IS NULL`, `held:${d.transactionId}`, d.documentId, d.operation, d.body, until, id).changes) > 0
  }
  /** TES-544: remove a held delivery that nobody has tried or claimed yet (its group no longer has that event). */
  dropHeldDelivery(id: string) {
    this.#run("DELETE FROM webhook_deliveries WHERE id = ? AND status = 'pending' AND attempts = 0 AND lease_until IS NULL AND transaction_id LIKE 'held:%'", id)
  }
  /** TES-544: let a held delivery go: due at `at`, with its real transaction id. */
  releaseHeldDelivery(id: string, transactionId: string, at: string) {
    this.#run("UPDATE webhook_deliveries SET transaction_id = ?, next_attempt_at = ? WHERE id = ? AND status = 'pending' AND transaction_id LIKE 'held:%'", transactionId, at, id)
  }
  /** C16 (TES-517): deliveries are a durable queue (due rows, claim with a lease, backoff, give up, prune). */
  readonly deliveryQueue = new DurableQueue(() => this.db, {
    table: 'webhook_deliveries', waiting: "status = 'pending'", backoffMs: seconds(WEBHOOK_BACKOFF_S), leaseMs: WEBHOOK_LEASE_MS, live: (a) => parentNotInTrash(`${a}webhook_id`, 'webhooks'),
    finished: { where: "status != 'pending'", at: 'completed_at' },
  })
  /** Pending deliveries that are due and that no worker holds. A disabled webhook's deliveries wait: they go out once it is enabled again. */
  dueDeliveries(limit = 20, nowMs = Date.now()): (Row & { hook: Webhook })[] {
    // TES-507: one lookup per webhook, not per delivery (a burst of deliveries of one webhook was a query each).
    const hooks = new Map<string, Webhook>()
    const hookOf = (id: string) => { let h = hooks.get(id); if (!h) { h = toHook(this.#get('SELECT * FROM webhooks WHERE id = ?', id)!); hooks.set(id, h) } return h }
    const due = this.deliveryQueue.due(nowMs, 'd.')
    return this.#all(`SELECT d.*, w.id AS w_id, ds.name AS dataset_name FROM webhook_deliveries d JOIN webhooks w ON w.id = d.webhook_id
      LEFT JOIN datasets ds ON ds.id = w.dataset_id
      WHERE d.status = 'pending' AND ${due.sql} AND w.enabled = 1 ORDER BY d.next_attempt_at LIMIT ?`, ...due.params, limit)
      .map((r) => ({ ...r, hook: hookOf(r.webhook_id) }))
  }
  /** C16: take the lease on a due delivery (false: another process has it, or it is no longer pending). */
  claimDelivery(id: string, nowMs = Date.now()): boolean { return this.deliveryQueue.claim(id, nowMs) }
  finishDelivery(id: string, ok: boolean, info: { status?: number; error?: string; response?: string; nextAttemptAt?: string | null; webhookId: string }) {
    const status = ok ? 'succeeded' : info.nextAttemptAt ? 'pending' : 'failed'
    this.#run(`UPDATE webhook_deliveries SET status = ?, attempts = attempts + 1, next_attempt_at = ?, last_status = ?, last_error = ?, last_response = ?, lease_until = NULL,
      completed_at = CASE WHEN ? != 'pending' THEN ? ELSE NULL END WHERE id = ?`,
      status, info.nextAttemptAt ?? null, info.status ?? null, info.error ?? null, info.response?.slice(0, 1024) ?? null, status, nowIso(), id)
    // TES-530: failing_since is when the streak began (the "failing for 24 hours" email, src/email/notices.ts); a success ends it.
    if (ok) this.#run('UPDATE webhooks SET consecutive_failures = 0, failing_since = NULL, failing_span_at = NULL, last_failed_at = NULL, failing_notified = NULL WHERE id = ?', info.webhookId)
    else {
      const now = Date.now()
      this.#run(`UPDATE webhooks SET consecutive_failures = consecutive_failures + 1, failing_since = COALESCE(failing_since, ?), failing_span_at = COALESCE(failing_span_at, ?), last_failed_at = ?,
        enabled = CASE WHEN consecutive_failures + 1 >= 50 THEN 0 ELSE enabled END WHERE id = ?`, new Date(now).toISOString(), new Date(now + 864e5).toISOString(), new Date(now).toISOString(), info.webhookId)
    }
  }
  /** Delivery log, newest first: one webhook's (`webhookId`), or every webhook's of a project (`projectId`, C4: the dashboard widget). */
  deliveries(of: string | { projectId: string }, limit = 50, page?: { offset: number; sort: DeliverySort; order: 'asc' | 'desc' }): Delivery[] {
    const cols = 'd.id, d.webhook_id, w.name AS webhook_name, d.transaction_id, d.document_id, d.operation, d.status, d.attempts, d.next_attempt_at, d.last_status, d.last_error, d.last_response, d.created_at, d.completed_at'
    const [where, arg] = typeof of === 'string' ? ['d.webhook_id = ?', of] : ['w.project_id = ?', of.projectId]
    const from = `webhook_deliveries d JOIN webhooks w ON w.id = d.webhook_id WHERE ${where}`
    const dir = page?.order === 'asc' ? 'ASC' : 'DESC'
    const rows = page // TES-364: page mode
      ? this.#all(`SELECT ${cols} FROM ${from} ORDER BY d.${DELIVERY_SORT_SQL[page.sort]} ${dir}, d.created_at ${dir}, d.id ${dir} LIMIT ? OFFSET ?`, arg, limit, page.offset)
      : this.#all(`SELECT ${cols} FROM ${from} ORDER BY d.created_at DESC, d.rowid DESC LIMIT ?`, arg, limit)
    return rows
      .map((r) => ({
        id: r.id, webhookId: r.webhook_id, webhookName: r.webhook_name, transactionId: r.transaction_id, documentId: r.document_id, operation: r.operation, status: r.status, attempts: r.attempts,
        nextAttemptAt: r.status === 'pending' ? r.next_attempt_at ?? null : null,
        lastStatus: r.last_status ?? null, lastError: r.last_error ?? null, lastResponse: r.last_response ?? null, createdAt: r.created_at, completedAt: r.completed_at ?? null,
      }))
  }
  /** TES-364: deliveries of a webhook, or of every webhook of a project (the paged log's total). */
  deliveryCount(of: string | { projectId: string }): number {
    return typeof of === 'string'
      ? Number(this.#get('SELECT COUNT(*) AS n FROM webhook_deliveries WHERE webhook_id = ?', of)?.n ?? 0)
      : Number(this.#get('SELECT COUNT(*) AS n FROM webhook_deliveries d JOIN webhooks w ON w.id = d.webhook_id WHERE w.project_id = ?', of.projectId)?.n ?? 0)
  }
  /**
   * Delete finished deliveries (succeeded or failed) completed before `before`. Their bodies are copies of the documents
   * (with includePrivate, of form submissions too), so they must not outlive the content's own retention.
   */
  pruneDeliveries(before: string): number { return this.deliveryQueue.prune(before) }
  /** Re-queue a delivery; only when it belongs to a webhook of `projectId`. Returns false otherwise. */
  retryDelivery(projectId: string, id: string): boolean {
    // A pending one is sent now (C4: also a debounced one that waits); one a worker holds right now is left alone.
    const r = this.#run(`UPDATE webhook_deliveries SET status = 'pending', next_attempt_at = ?, lease_until = NULL
      WHERE id = ? AND (lease_until IS NULL OR lease_until < ?) AND webhook_id IN (SELECT id FROM webhooks WHERE project_id = ?)`, nowIso(), id, Date.now(), projectId)
    return Number(r.changes) > 0
  }
}
