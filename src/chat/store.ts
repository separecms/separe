// The chat app (TES-833): its SQL (migration 087_chat.sql, both engines). One SQL text in the SQLite dialect;
// the Postgres adapter runs it unchanged. The inbound queue's scheduling (due rows, claim with a lease, backoff, give
// up, prune) is the shared DurableQueue (src/lib/queue.ts).
import type { DatabaseSync } from 'node:sqlite'
import { stmt } from '../store/sqlite/db.ts'
import { DurableQueue, seconds } from '../lib/queue.ts'
import { newId, nowIso } from '../lib/ids.ts'
import type { StoredSecrets } from '../lib/secrets.ts'
import type { ChatConnection, ChatLink, ChatPlatform, ConnectionConfig } from './types.ts'
import { parentNotInTrash } from '../store/live-projects.ts' // TES-925: nothing runs for a project in the trash

type Row = Record<string, any>
const json = <T>(s: unknown, fallback: T): T => { if (typeof s !== 'string' || !s) return fallback; try { return JSON.parse(s) as T } catch { return fallback } }

/** The links that hold for one connection only: linked through it, their workspace ending with "/<connection id>". */
const THROUGH = 'connection_id = ? AND workspace LIKE ?'

/** Retry delays of an inbound event in seconds; after the last one it fails. */
export const EVENT_BACKOFF_S = [5, 30, 120]
/** How long a worker holds an event it answers (a turn streams for a while). */
export const EVENT_LEASE_MS = 5 * 60_000
/** Finished events are kept this long (their payload is cleared at once). */
export const EVENT_RETENTION_DAYS = 7

const toConnection = (r: Row): ChatConnection => ({
  id: r.id, organizationId: r.organization_id ?? null, projectId: r.project_id ?? null, platform: r.platform as ChatPlatform, name: r.name, dataset: r.dataset ?? null,
  config: json<ConnectionConfig>(r.config, {}), secrets: json<StoredSecrets>(r.secrets, {}), enabled: !!Number(r.enabled), sharedSpaces: !!Number(r.shared_spaces),
  lastEventAt: r.last_event_at ?? null, lastSentAt: r.last_sent_at ?? null, lastFailedAt: r.last_failed_at ?? null, lastError: r.last_error ?? null,
  consecutiveFailures: Number(r.consecutive_failures ?? 0), createdBy: r.created_by ?? null, createdAt: r.created_at, updatedAt: r.updated_at,
})
const toLink = (r: Row): ChatLink => ({
  id: r.id, userId: r.user_id, platform: r.platform as ChatPlatform, workspace: r.workspace ?? '', platformUserId: r.platform_user_id, displayName: r.display_name ?? null,
  connectionId: r.connection_id ?? null, linkedAt: r.linked_at, lastUsedAt: r.last_used_at ?? null,
})

export interface ChatEventRow { id: string; connectionId: string; messageId: string; kind: string; payload: unknown; status: string; attempts: number; createdAt: string }
const toEvent = (r: Row): ChatEventRow => ({ id: r.id, connectionId: r.connection_id, messageId: r.message_id, kind: r.kind, payload: json<unknown>(r.payload, null), status: r.status, attempts: Number(r.attempts ?? 0), createdAt: r.created_at })

export class ChatStore {
  db: DatabaseSync
  readonly queue: DurableQueue
  constructor(db: DatabaseSync) {
    this.db = db
    this.queue = new DurableQueue(() => this.db, { table: 'chat_events', waiting: "status = 'pending'", backoffMs: seconds(EVENT_BACKOFF_S), leaseMs: EVENT_LEASE_MS, live: (a) => parentNotInTrash(`${a}connection_id`, 'chat_connections'),
      finished: { where: "status != 'pending'", at: 'completed_at' } })
  }
  #get(sql: string, ...p: unknown[]): Row | undefined { return stmt(this.db, sql).get(...(p as never[])) as Row | undefined }
  #all(sql: string, ...p: unknown[]): Row[] { return stmt(this.db, sql).all(...(p as never[])) as Row[] }
  #run(sql: string, ...p: unknown[]): number { return Number(stmt(this.db, sql).run(...(p as never[])).changes) }

  // ------------------------------------------------------------------------------------------------ connections
  connections(projectId: string): ChatConnection[] {
    return this.#all('SELECT * FROM chat_connections WHERE project_id = ? ORDER BY LOWER(name), id', projectId).map(toConnection)
  }
  connection(id: string): ChatConnection | null { const r = this.#get('SELECT * FROM chat_connections WHERE id = ?', id); return r ? toConnection(r) : null }
  insertConnection(c: Pick<ChatConnection, 'projectId' | 'platform' | 'name' | 'dataset' | 'config' | 'secrets' | 'enabled' | 'sharedSpaces' | 'createdBy'>): string {
    const id = newId('chc'), now = nowIso()
    this.#run('INSERT INTO chat_connections (id, organization_id, project_id, platform, name, dataset, config, secrets, enabled, shared_spaces, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
      id, null, c.projectId, c.platform, c.name, c.dataset, JSON.stringify(c.config), JSON.stringify(c.secrets), c.enabled ? 1 : 0, c.sharedSpaces ? 1 : 0, c.createdBy, now, now)
    return id
  }
  updateConnection(id: string, c: Pick<ChatConnection, 'name' | 'dataset' | 'config' | 'secrets' | 'enabled' | 'sharedSpaces'>) {
    this.#run('UPDATE chat_connections SET name = ?, dataset = ?, config = ?, secrets = ?, enabled = ?, shared_spaces = ?, consecutive_failures = 0, updated_at = ? WHERE id = ?',
      c.name, c.dataset, JSON.stringify(c.config), JSON.stringify(c.secrets), c.enabled ? 1 : 0, c.sharedSpaces ? 1 : 0, nowIso(), id)
  }
  /**
   * The notification channels that post through a connection (the notifications module's table, the same
   * database; a chat channel belongs to the connection's project). Deleting a connection they use is refused.
   */
  channelsUsing(projectId: string, connectionId: string): { id: string; name: string }[] {
    return this.#all("SELECT id, name, config FROM notification_channels WHERE project_id = ? AND kind = 'google_chat' ORDER BY LOWER(name), id", projectId)
      .filter((r) => json<{ connectionId?: unknown }>(r.config, {}).connectionId === connectionId).map((r) => ({ id: r.id as string, name: r.name as string }))
  }
  deleteConnection(id: string) {
    this.#run('DELETE FROM chat_events WHERE connection_id = ?', id)
    this.#run('DELETE FROM chat_threads WHERE connection_id = ?', id)
    this.#run(`DELETE FROM chat_links WHERE ${THROUGH}`, id, `%/${id}`) // a link that holds for this app only means nothing without it
    this.#run('UPDATE chat_links SET connection_id = NULL WHERE connection_id = ?', id)
    this.#run('DELETE FROM chat_connections WHERE id = ?', id)
  }
  /** Accounts linked for this connection only (ChatLink.workspace ends with its id). */
  linksThrough(id: string): number { return Number((this.#get(`SELECT COUNT(*) AS n FROM chat_links WHERE ${THROUGH}`, id, `%/${id}`) as { n: number | bigint }).n) }
  deleteLinksThrough(id: string) {
    this.#run(`DELETE FROM chat_links WHERE ${THROUGH}`, id, `%/${id}`)
    this.#run('DELETE FROM chat_threads WHERE connection_id = ?', id)
  }
  heard(id: string) { this.#run('UPDATE chat_connections SET last_event_at = ? WHERE id = ?', nowIso(), id) }
  sent(id: string) { this.#run('UPDATE chat_connections SET last_sent_at = ?, consecutive_failures = 0 WHERE id = ?', nowIso(), id) }
  failed(id: string, error: string) {
    this.#run('UPDATE chat_connections SET last_failed_at = ?, last_error = ?, consecutive_failures = consecutive_failures + 1 WHERE id = ?', nowIso(), error.slice(0, 500), id)
  }

  // ------------------------------------------------------------------------------------------------ links and codes
  linksOf(userId: string): ChatLink[] { return this.#all('SELECT * FROM chat_links WHERE user_id = ? ORDER BY linked_at, id', userId).map(toLink) }
  link(id: string): ChatLink | null { const r = this.#get('SELECT * FROM chat_links WHERE id = ?', id); return r ? toLink(r) : null }
  linkOf(platform: ChatPlatform, workspace: string, platformUserId: string): ChatLink | null {
    const r = this.#get('SELECT * FROM chat_links WHERE platform = ? AND workspace = ? AND platform_user_id = ?', platform, workspace, platformUserId)
    return r ? toLink(r) : null
  }
  /** Link a chat account to a person (an account linked to someone else before moves to this person). */
  setLink(l: Pick<ChatLink, 'userId' | 'platform' | 'workspace' | 'platformUserId' | 'displayName' | 'connectionId'>): ChatLink {
    const now = nowIso()
    this.#run('DELETE FROM chat_links WHERE platform = ? AND workspace = ? AND platform_user_id = ?', l.platform, l.workspace, l.platformUserId)
    const id = newId('chl')
    this.#run('INSERT INTO chat_links (id, user_id, platform, workspace, platform_user_id, display_name, connection_id, linked_at) VALUES (?,?,?,?,?,?,?,?)',
      id, l.userId, l.platform, l.workspace, l.platformUserId, l.displayName ? l.displayName.slice(0, 200) : null, l.connectionId, now)
    return this.link(id)!
  }
  usedLink(id: string) { this.#run('UPDATE chat_links SET last_used_at = ? WHERE id = ?', nowIso(), id) }
  deleteLink(id: string): ChatLink | null {
    const l = this.link(id)
    if (!l) return null
    if (l.connectionId && l.workspace.endsWith(`/${l.connectionId}`)) this.#run('DELETE FROM chat_threads WHERE user_id = ? AND connection_id = ?', l.userId, l.connectionId)
    else this.#run('DELETE FROM chat_threads WHERE user_id = ? AND connection_id IN (SELECT id FROM chat_connections WHERE platform = ?)', l.userId, l.platform)
    this.#run('DELETE FROM chat_links WHERE id = ?', id)
    return l
  }
  /** Store a code (a person has one valid code at a time; expired codes go). */
  putCode(hash: string, userId: string, expiresAt: string) {
    const now = nowIso()
    this.#run('DELETE FROM chat_link_codes WHERE user_id = ? OR expires_at < ?', userId, now)
    this.#run('INSERT INTO chat_link_codes (code_hash, user_id, expires_at, created_at) VALUES (?,?,?,?)', hash, userId, expiresAt, now)
  }
  /** Use a code once: the person it names, or null (unknown or expired). */
  takeCode(hash: string): string | null {
    const r = this.#get('SELECT user_id, expires_at FROM chat_link_codes WHERE code_hash = ?', hash)
    if (!r) return null
    if (this.#run('DELETE FROM chat_link_codes WHERE code_hash = ?', hash) !== 1) return null
    return String(r.expires_at) > nowIso() ? String(r.user_id) : null
  }

  // ------------------------------------------------------------------------------------------------ threads
  conversationOf(connectionId: string, threadId: string, userId: string): string | null {
    const r = this.#get('SELECT conversation_id FROM chat_threads WHERE connection_id = ? AND thread_id = ? AND user_id = ?', connectionId, threadId, userId)
    return (r?.conversation_id as string | null) ?? null
  }
  setThread(connectionId: string, threadId: string, userId: string, o: { direct: boolean; conversationId?: string | null }) {
    const now = nowIso()
    const changed = this.#run(`UPDATE chat_threads SET updated_at = ?${o.conversationId !== undefined ? ', conversation_id = ?' : ''} WHERE connection_id = ? AND thread_id = ? AND user_id = ?`,
      ...(o.conversationId !== undefined ? [now, o.conversationId] : [now]), connectionId, threadId, userId)
    if (!changed) this.#run('INSERT INTO chat_threads (connection_id, thread_id, user_id, direct, conversation_id, updated_at) VALUES (?,?,?,?,?,?)', connectionId, threadId, userId, o.direct ? 1 : 0, o.conversationId ?? null, now)
  }
  /** The person's newest direct-message thread with a connection's app, or null (they never wrote to it). */
  directThread(connectionId: string, userId: string): string | null {
    const r = this.#get('SELECT thread_id FROM chat_threads WHERE connection_id = ? AND user_id = ? AND direct = 1 ORDER BY updated_at DESC LIMIT 1', connectionId, userId)
    return (r?.thread_id as string | undefined) ?? null
  }
  /** The connection the conversation is asked from (a card's click continues it there). */
  threadOfConversation(conversationId: string): { connectionId: string; threadId: string; userId: string } | null {
    const r = this.#get('SELECT connection_id, thread_id, user_id FROM chat_threads WHERE conversation_id = ? ORDER BY updated_at DESC LIMIT 1', conversationId)
    return r ? { connectionId: r.connection_id, threadId: r.thread_id, userId: r.user_id } : null
  }
  linkedUsers(connectionId: string): number {
    return Number((this.#get('SELECT COUNT(DISTINCT user_id) AS n FROM chat_threads WHERE connection_id = ?', connectionId) as { n: number | bigint } | undefined)?.n ?? 0)
  }

  // ------------------------------------------------------------------------------------------------ the inbound queue
  /** Queue one event; false when the platform delivered it before (a retry). */
  enqueue(connectionId: string, messageId: string, kind: string, payload: unknown): string | null {
    const id = newId('che'), now = nowIso()
    const r = this.#run("INSERT INTO chat_events (id, connection_id, message_id, kind, payload, status, next_attempt_at, created_at) VALUES (?,?,?,?,?,'pending',?,?) ON CONFLICT DO NOTHING",
      id, connectionId, messageId.slice(0, 300), kind, JSON.stringify(payload), now, now)
    return r ? id : null
  }
  due(nowMs: number, limit = 10): ChatEventRow[] { return this.queue.dueRows<Row>(nowMs, { limit }).map(toEvent) }
  event(id: string): ChatEventRow | null { const r = this.#get('SELECT * FROM chat_events WHERE id = ?', id); return r ? toEvent(r) : null }
  claim(id: string, nowMs: number): boolean { return this.queue.claim(id, nowMs) }
  finish(id: string, status: 'done' | 'failed' | 'skipped', error: string | null = null) {
    this.#run('UPDATE chat_events SET status = ?, payload = NULL, last_error = ?, lease_until = NULL, completed_at = ?, next_attempt_at = NULL WHERE id = ?', status, error?.slice(0, 500) ?? null, nowIso(), id)
  }
  retry(id: string, attempts: number, nextAttemptAt: string, error: string) {
    this.#run('UPDATE chat_events SET attempts = ?, next_attempt_at = ?, lease_until = NULL, last_error = ? WHERE id = ?', attempts, nextAttemptAt, error.slice(0, 500), id)
  }
  prune(beforeIso: string): number { return this.queue.prune(beforeIso) }
  /** Messages a connection took in since a time (the hourly cap). */
  eventsSince(connectionId: string, sinceIso: string): number {
    return Number((this.#get("SELECT COUNT(*) AS n FROM chat_events WHERE connection_id = ? AND kind = 'message' AND created_at >= ?", connectionId, sinceIso) as { n: number | bigint } | undefined)?.n ?? 0)
  }
}
