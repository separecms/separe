// WS-N: SQL for email settings, the email log / outbox, delivery events and suppressions (admin database;
// 000_baseline.sql of both engines). Runs unchanged on Postgres through the PgDatabase adapter.
import type { DatabaseSync } from 'node:sqlite'
import { stmt } from '../store/sqlite/db.ts'
import { DurableQueue, seconds } from '../lib/queue.ts' // C16
import { likeEscape as like, LIKE_ESCAPE } from '../store/like.ts'
import { nowIso } from '../lib/ids.ts'
import type { StoredSecrets } from '../lib/secrets.ts'
import { LAST_OUTCOME_SQL, FAILED_SINCE_SQL } from './status.ts'
import { notInTrash } from '../store/live-projects.ts' // TES-925: nothing runs for a project in the trash

type Row = Record<string, any>
const json = <T>(s: unknown): T | null => (typeof s === 'string' && s ? JSON.parse(s) as T : null)
const str = (v: unknown) => (v === undefined || v === null ? null : JSON.stringify(v))

export type MessageStatus = 'queued' | 'sent' | 'captured' | 'failed' | 'suppressed' | 'delivered' | 'bounced' | 'complained'
export const MESSAGE_STATUSES: MessageStatus[] = ['queued', 'sent', 'captured', 'failed', 'suppressed', 'delivered', 'bounced', 'complained']
export const SOURCES = ['automation', 'form', 'alert', 'analytics', 'invite', 'account', 'test', 'plugin', 'resend', 'system', 'notification', 'channel', 'digest'] as const // TES-530: system = server and organization notices, notification = mail to a person about their work; channel = an email channel of the notifications module; TES-819: digest = a digest an administrator defined (the digests module)
export type Source = (typeof SOURCES)[number]

/** 0.22 (TES-333): which level's transport sent a message (null for rows logged before 0.22). */
export type TransportLevel = 'project' | 'organization' | 'server'

export interface MessageError { code: string; message: string; hint?: string; permanent?: boolean }
export interface MessageRow {
  id: string
  projectId: string | null
  status: MessageStatus
  source: string
  ref: Record<string, unknown> | null
  tag: string | null
  idempotencyKey: string | null
  from: string
  replyTo: string | null
  to: string[]
  originalTo: string[] | null
  subject: string
  /** TES-450: `headers` are the extra headers of send() (X-*), kept so retries and resends carry them. */
  body: { text: string; html?: string; headers?: Record<string, string> } | null
  provider: string
  providerMessageId: string | null
  attempts: number
  nextAttemptAt: string | null
  leaseUntil: number | null
  error: MessageError | null
  transcript: string[] | null
  sensitive: boolean
  createdAt: string
  updatedAt: string
  sentAt: string | null
  /** 0.22 (TES-333): the transport's level. */
  level: TransportLevel | null
  /** 0.22 (TES-333): the organization whose transport sent it (or of an organization invitation or test email). */
  organizationId: string | null
}
interface EventRow { id: string; projectId: string; messageId: string | null; provider: string; type: string; recipient: string | null; detail: string | null; occurredAt: string; receivedAt: string }
interface SuppressionRow { projectId: string; address: string; reason: 'bounce' | 'complaint' | 'manual'; detail: string | null; messageId: string | null; createdBy: string | null; createdAt: string }

const toMessage = (r: Row): MessageRow => ({
  id: r.id, projectId: r.project_id ?? null, status: r.status, source: r.source, ref: json(r.ref), tag: r.tag ?? null, idempotencyKey: r.idempotency_key ?? null,
  from: r.sender, replyTo: r.reply_to ?? null, to: json<string[]>(r.recipients) ?? [], originalTo: json(r.original_recipients), subject: r.subject, body: json(r.body),
  provider: r.provider, providerMessageId: r.provider_message_id ?? null, attempts: Number(r.attempts ?? 0), nextAttemptAt: r.next_attempt_at ?? null,
  leaseUntil: r.lease_until === null || r.lease_until === undefined ? null : Number(r.lease_until), error: json(r.error), transcript: json(r.transcript),
  sensitive: !!Number(r.sensitive ?? 0), createdAt: r.created_at, updatedAt: r.updated_at, sentAt: r.sent_at ?? null,
  level: r.transport_level ?? null, organizationId: r.organization_id ?? null,
})
const toEvent = (r: Row): EventRow => ({ id: r.id, projectId: r.project_id, messageId: r.message_id ?? null, provider: r.provider, type: r.type, recipient: r.recipient ?? null, detail: r.detail ?? null, occurredAt: r.occurred_at, receivedAt: r.received_at })
const toSuppression = (r: Row): SuppressionRow => ({ projectId: r.project_id, address: r.address, reason: r.reason, detail: r.detail ?? null, messageId: r.message_id ?? null, createdBy: r.created_by ?? null, createdAt: r.created_at })

export interface MessageFilter { projectId: string | null; status?: MessageStatus[]; source?: string[]; q?: string; to?: string; before?: { at: string; id: string }; limit?: number; ref?: { key: string; value: string }
  /** TES-530 (0.77): with projectId null, only this organization's own mail (its invitations, tests and notices). */
  organizationId?: string
  /** TES-364: page mode (offset, sort, order) instead of the `before` cursor; see countMessages() for the total. */
  offset?: number; sort?: MessageSort; order?: 'asc' | 'desc'
  /** TES-604: false = `q` leaves out the recipients (callers who see them masked). */
  searchRecipients?: boolean
  /** TES-799: only these templates (the message's tag, e.g. submission-assigned). */
  template?: string[] }
/** TES-364: sort keys of the email log. */
export const MESSAGE_SORTS = ['time', 'status', 'subject', 'to', 'source'] as const
export type MessageSort = typeof MESSAGE_SORTS[number]
const MESSAGE_SORT_SQL: Record<MessageSort, string> = { time: 'created_at', status: 'status', subject: 'LOWER(subject)', to: 'LOWER(recipients)', source: 'source' }

/** Retry delays of the outbox in seconds: after the last one the message fails (C16: src/lib/queue.ts). */
export const BACKOFF_S = [30, 120, 600, 3600, 21600]
/** How long a worker holds a message it sends. */
export const LEASE_MS = 60_000

export class EmailStore {
  db: DatabaseSync
  /** C16 (TES-517): the outbox is a durable queue (due rows, claim with a lease, backoff, give up). */
  readonly queue: DurableQueue
  constructor(db: DatabaseSync) {
    this.db = db
    this.queue = new DurableQueue(() => this.db, { table: 'email_messages', waiting: "status = 'queued'", backoffMs: seconds(BACKOFF_S), leaseMs: LEASE_MS, live: (a) => notInTrash(`${a}project_id`) })
  }

  #get(sql: string, ...p: unknown[]): Row | undefined { return stmt(this.db, sql).get(...(p as never[])) as Row | undefined }
  #all(sql: string, ...p: unknown[]): Row[] { return stmt(this.db, sql).all(...(p as never[])) as Row[] }
  #run(sql: string, ...p: unknown[]): number { return Number(stmt(this.db, sql).run(...(p as never[])).changes) }

  // ---------------------------------------------------------------- settings
  settings(projectId: string): { settings: unknown; secrets: StoredSecrets; eventsTokenHash: string | null; updatedBy: string | null; updatedAt: string } | undefined {
    const r = this.#get('SELECT * FROM email_settings WHERE project_id = ?', projectId)
    return r && { settings: json(r.settings), secrets: json<StoredSecrets>(r.secrets) ?? {}, eventsTokenHash: r.events_token_hash ?? null, updatedBy: r.updated_by ?? null, updatedAt: r.updated_at }
  }
  saveSettings(projectId: string, settings: unknown, secrets: StoredSecrets, by: string | null) {
    const now = nowIso()
    this.#run(`INSERT INTO email_settings (project_id, settings, secrets, updated_by, updated_at) VALUES (?,?,?,?,?)
      ON CONFLICT (project_id) DO UPDATE SET settings = excluded.settings, secrets = excluded.secrets, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    projectId, JSON.stringify(settings), JSON.stringify(secrets), by, now)
  }
  setEventsTokenHash(projectId: string, hash: string, settings: unknown, by: string | null) {
    const now = nowIso()
    this.#run(`INSERT INTO email_settings (project_id, settings, secrets, events_token_hash, updated_by, updated_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT (project_id) DO UPDATE SET events_token_hash = excluded.events_token_hash, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    projectId, JSON.stringify(settings), '{}', hash, by, now)
  }
  /** Live projects with stored settings (retention). */
  settingsRows(): { projectId: string; settings: unknown }[] {
    return this.#all(`SELECT project_id, settings FROM email_settings WHERE ${notInTrash()}`).map((r) => ({ projectId: r.project_id, settings: json(r.settings) }))
  }

  // ---------------------------------------------------------------- messages
  insertMessage(m: Omit<MessageRow, 'updatedAt'>): void {
    this.#run(`INSERT INTO email_messages (id, project_id, status, source, ref, tag, idempotency_key, sender, reply_to, recipients, original_recipients, subject, body, provider,
      provider_message_id, attempts, next_attempt_at, lease_until, error, transcript, sensitive, created_at, updated_at, sent_at, transport_level, organization_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    m.id, m.projectId, m.status, m.source, str(m.ref), m.tag, m.idempotencyKey, m.from, m.replyTo, JSON.stringify(m.to), str(m.originalTo), m.subject.slice(0, 998), str(m.body), m.provider,
    m.providerMessageId, m.attempts, m.nextAttemptAt, m.leaseUntil, str(m.error), str(m.transcript), m.sensitive ? 1 : 0, m.createdAt, m.createdAt, m.sentAt, m.level ?? null, m.organizationId ?? null)
  }
  message(id: string): MessageRow | undefined {
    const r = this.#get('SELECT * FROM email_messages WHERE id = ?', id)
    return r && toMessage(r)
  }
  messageByKey(projectId: string | null, key: string): MessageRow | undefined {
    const r = projectId === null
      ? this.#get('SELECT * FROM email_messages WHERE project_id IS NULL AND idempotency_key = ?', key)
      : this.#get('SELECT * FROM email_messages WHERE project_id = ? AND idempotency_key = ?', projectId, key)
    return r && toMessage(r)
  }
  messageByProviderId(projectId: string, providerMessageId: string): MessageRow | undefined {
    const r = this.#get('SELECT * FROM email_messages WHERE provider_message_id = ? AND project_id = ? ORDER BY created_at DESC LIMIT 1', providerMessageId, projectId)
    return r && toMessage(r)
  }
  updateMessage(id: string, patch: Partial<Pick<MessageRow, 'status' | 'providerMessageId' | 'attempts' | 'nextAttemptAt' | 'leaseUntil' | 'error' | 'transcript' | 'body' | 'sentAt' | 'to' | 'originalTo' | 'subject' | 'provider' | 'from' | 'level' | 'organizationId'>>): void {
    const cols: string[] = []
    const vals: unknown[] = []
    const set = (c: string, v: unknown) => { cols.push(`${c} = ?`); vals.push(v) }
    if (patch.status !== undefined) set('status', patch.status)
    if (patch.providerMessageId !== undefined) set('provider_message_id', patch.providerMessageId)
    if (patch.attempts !== undefined) set('attempts', patch.attempts)
    if (patch.nextAttemptAt !== undefined) set('next_attempt_at', patch.nextAttemptAt)
    if (patch.leaseUntil !== undefined) set('lease_until', patch.leaseUntil)
    if (patch.error !== undefined) set('error', str(patch.error))
    if (patch.transcript !== undefined) set('transcript', str(patch.transcript))
    if (patch.body !== undefined) set('body', str(patch.body))
    if (patch.sentAt !== undefined) set('sent_at', patch.sentAt)
    if (patch.to !== undefined) set('recipients', JSON.stringify(patch.to))
    if (patch.originalTo !== undefined) set('original_recipients', str(patch.originalTo))
    if (patch.subject !== undefined) set('subject', patch.subject.slice(0, 998))
    if (patch.provider !== undefined) set('provider', patch.provider)
    if (patch.from !== undefined) set('sender', patch.from)
    if (patch.level !== undefined) set('transport_level', patch.level)
    if (patch.organizationId !== undefined) set('organization_id', patch.organizationId)
    set('updated_at', nowIso())
    this.#run(`UPDATE email_messages SET ${cols.join(', ')} WHERE id = ?`, ...vals, id)
  }
  /** Take the worker lease on a queued row (true when this process may send it). */
  claim(id: string, nowMs: number): boolean { return this.queue.claim(id, nowMs) }
  /** Queued rows whose next attempt is due and that nobody holds. */
  due(nowMs: number, limit = 20): MessageRow[] { return this.queue.dueRows<Row>(nowMs, { limit }).map(toMessage) }
  listMessages(f: MessageFilter): MessageRow[] {
    const { where, vals } = this.#messageWhere(f)
    if (f.offset !== undefined) {
      const dir = f.order === 'asc' ? 'ASC' : 'DESC'
      return this.#all(`SELECT * FROM email_messages WHERE ${where.join(' AND ')} ORDER BY ${MESSAGE_SORT_SQL[f.sort ?? 'time']} ${dir}, created_at ${dir}, id ${dir} LIMIT ? OFFSET ?`, ...vals, f.limit ?? 50, f.offset).map(toMessage)
    }
    if (f.before) { where.push('(created_at < ? OR (created_at = ? AND id < ?))'); vals.push(f.before.at, f.before.at, f.before.id) }
    return this.#all(`SELECT * FROM email_messages WHERE ${where.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT ?`, ...vals, f.limit ?? 50).map(toMessage)
  }
  /** TES-364: messages matching the filter (the paged log's total; the cursor is ignored). */
  countMessages(f: MessageFilter): number {
    const { where, vals } = this.#messageWhere(f)
    return Number(this.#get(`SELECT COUNT(*) AS n FROM email_messages WHERE ${where.join(' AND ')}`, ...vals)?.n ?? 0)
  }
  #messageWhere(f: MessageFilter): { where: string[]; vals: unknown[] } {
    const where: string[] = [f.projectId === null ? 'project_id IS NULL' : 'project_id = ?']
    const vals: unknown[] = f.projectId === null ? [] : [f.projectId]
    if (f.projectId === null && f.organizationId) { where.push('organization_id = ?'); vals.push(f.organizationId) }
    if (f.status?.length) { where.push(`status IN (${f.status.map(() => '?').join(',')})`); vals.push(...f.status) }
    if (f.source?.length) { where.push(`source IN (${f.source.map(() => '?').join(',')})`); vals.push(...f.source) }
    if (f.template?.length) { where.push(`tag IN (${f.template.map(() => '?').join(',')})`); vals.push(...f.template) }
    if (f.to) { where.push(`LOWER(recipients) LIKE ? ${LIKE_ESCAPE}`); vals.push(`%${like(f.to.toLowerCase())}%`) }
    if (f.q) {
      const q = `%${like(f.q.toLowerCase())}%`
      // TES-604: callers who see masked recipients search subjects and tags only (a fragment would probe the addresses).
      if (f.searchRecipients === false) { where.push(`(LOWER(subject) LIKE ? ${LIKE_ESCAPE} OR LOWER(COALESCE(tag, '')) LIKE ? ${LIKE_ESCAPE})`); vals.push(q, q) }
      else { where.push(`(LOWER(subject) LIKE ? ${LIKE_ESCAPE} OR LOWER(recipients) LIKE ? ${LIKE_ESCAPE} OR LOWER(COALESCE(tag, '')) LIKE ? ${LIKE_ESCAPE})`); vals.push(q, q, q) }
    }
    if (f.ref) { where.push(`ref LIKE ? ${LIKE_ESCAPE}`); vals.push(`%${like(JSON.stringify(f.ref.key) + ':' + JSON.stringify(f.ref.value))}%`) }
    return { where, vals }
  }
  /**
   * TES-799: the templates (tags) of a log since a time, most used first (the Template filter's suggestions): a project's
   * log, the server's (projectId null) or, with organizationId, an organization's own mail.
   */
  templateCounts(projectId: string | null, sinceIso: string, organizationId?: string): { template: string; count: number }[] {
    const scope = projectId !== null ? 'project_id = ?' : organizationId ? 'project_id IS NULL AND organization_id = ?' : 'project_id IS NULL'
    const args = projectId !== null ? [projectId] : organizationId ? [organizationId] : []
    return this.#all(`SELECT tag, COUNT(*) AS n FROM email_messages WHERE ${scope} AND tag IS NOT NULL AND created_at >= ? GROUP BY tag ORDER BY n DESC, tag LIMIT 100`, ...args, sinceIso)
      .map((r) => ({ template: String(r.tag), count: Number(r.n) }))
  }
  /** Counts per status (the Studio's filter chips). */
  counts(projectId: string | null, sinceIso: string): Record<string, number> {
    const rows = projectId === null
      ? this.#all('SELECT status, COUNT(*) AS n FROM email_messages WHERE project_id IS NULL AND created_at >= ? GROUP BY status', sinceIso)
      : this.#all('SELECT status, COUNT(*) AS n FROM email_messages WHERE project_id = ? AND created_at >= ? GROUP BY status', projectId, sinceIso)
    return Object.fromEntries(rows.map((r) => [r.status, Number(r.n)]))
  }
  /**
   * 0.22 (TES-333): messages that went through an organization's transport since a time, by status (its projects' mail,
   * its invitations and test emails).
   */
  organizationCounts(organizationId: string, sinceIso: string): Record<string, number> {
    const rows = this.#all(`SELECT status, COUNT(*) AS n FROM email_messages WHERE organization_id = ? AND transport_level = 'organization' AND created_at >= ? GROUP BY status`, organizationId, sinceIso)
    return Object.fromEntries(rows.map((r) => [r.status, Number(r.n)]))
  }
  /** TES-530 (0.77): the organization's own mail since a time, by status (Organization settings › Email). */
  organizationLogCounts(organizationId: string, sinceIso: string): Record<string, number> {
    const rows = this.#all('SELECT status, COUNT(*) AS n FROM email_messages WHERE project_id IS NULL AND organization_id = ? AND created_at >= ? GROUP BY status', organizationId, sinceIso)
    return Object.fromEntries(rows.map((r) => [r.status, Number(r.n)]))
  }
  /** 0.22 (TES-333): test emails of an organization since a time (the test rate limit). */
  organizationTests(organizationId: string, sinceIso: string): number {
    return Number(this.#get(`SELECT COUNT(*) AS n FROM email_messages WHERE organization_id = ? AND project_id IS NULL AND source = 'test' AND created_at >= ?`, organizationId, sinceIso)?.n ?? 0)
  }
  /** TES-298: the last message that reached a transport (src/email/status.ts). */
  lastOutcome(projectId: string): Record<string, unknown> | undefined { return this.#get(LAST_OUTCOME_SQL, projectId) }
  failedSince(projectId: string, sinceIso: string): number { return Number(this.#get(FAILED_SINCE_SQL, projectId, sinceIso)?.n ?? 0) }
  /** Messages handed to the provider since a time (rate limit). */
  sentSince(projectId: string, sinceIso: string): number {
    return Number(this.#get(`SELECT COUNT(*) AS n FROM email_messages WHERE project_id = ? AND sent_at IS NOT NULL AND sent_at >= ?`, projectId, sinceIso)?.n ?? 0)
  }

  // ---------------------------------------------------------------- events
  /** false when the dedupe key was seen before (a replay). */
  insertEvent(e: Omit<EventRow, 'receivedAt'> & { dedupeKey: string }): boolean {
    return this.#run(`INSERT INTO email_events (id, project_id, message_id, provider, type, recipient, detail, dedupe_key, occurred_at, received_at) VALUES (?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT DO NOTHING`, e.id, e.projectId, e.messageId, e.provider, e.type, e.recipient, e.detail?.slice(0, 1000) ?? null, e.dedupeKey.slice(0, 300), e.occurredAt, nowIso()) > 0
  }
  events(messageId: string): EventRow[] {
    return this.#all('SELECT * FROM email_events WHERE message_id = ? ORDER BY occurred_at, received_at', messageId).map(toEvent)
  }

  // ---------------------------------------------------------------- suppressions
  /** `domainOnly` (TES-604): `q` matches only the part after the "@" (callers who see the addresses masked). */
  suppressions(projectId: string, o: { q?: string; limit?: number; domainOnly?: boolean } = {}): SuppressionRow[] {
    return (o.q
      ? this.#all(`SELECT * FROM email_suppressions WHERE project_id = ? AND address LIKE ? ${LIKE_ESCAPE} ORDER BY created_at DESC LIMIT ?`, projectId, `%${o.domainOnly ? '@%' : ''}${like(o.q.toLowerCase())}%`, o.limit ?? 200)
      : this.#all('SELECT * FROM email_suppressions WHERE project_id = ? ORDER BY created_at DESC LIMIT ?', projectId, o.limit ?? 200)).map(toSuppression)
  }
  suppressed(projectId: string, addresses: string[]): Set<string> {
    if (!addresses.length) return new Set()
    return new Set(this.#all(`SELECT address FROM email_suppressions WHERE project_id = ? AND address IN (${addresses.map(() => '?').join(',')})`, projectId, ...addresses).map((r) => r.address))
  }
  addSuppression(s: Omit<SuppressionRow, 'createdAt'>): boolean {
    return this.#run(`INSERT INTO email_suppressions (project_id, address, reason, detail, message_id, created_by, created_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`,
      s.projectId, s.address, s.reason, s.detail, s.messageId, s.createdBy, nowIso()) > 0
  }
  removeSuppression(projectId: string, address: string): boolean {
    return this.#run('DELETE FROM email_suppressions WHERE project_id = ? AND address = ?', projectId, address) > 0
  }

  // ---------------------------------------------------------------- retention
  /**
   * Delete log rows (and their events) created before `cutoff` in one scope, and the delivery events that match no
   * message (a provider account shared with other senders reports their mail too) received before it.
   */
  prune(scope: { projectId: string | null } | { otherThan: string[] }, cutoff: string): number {
    if ('projectId' in scope) {
      const cond = scope.projectId === null ? 'project_id IS NULL' : 'project_id = ?'
      const p = scope.projectId === null ? [] : [scope.projectId]
      this.#run(`DELETE FROM email_events WHERE message_id IN (SELECT id FROM email_messages WHERE ${cond} AND created_at < ? AND status <> 'queued')`, ...p, cutoff)
      if (scope.projectId !== null) this.#run('DELETE FROM email_events WHERE message_id IS NULL AND project_id = ? AND received_at < ?', scope.projectId, cutoff)
      return this.#run(`DELETE FROM email_messages WHERE ${cond} AND created_at < ? AND status <> 'queued'`, ...p, cutoff)
    }
    const not = `${scope.otherThan.length ? ` AND project_id NOT IN (${scope.otherThan.map(() => '?').join(',')})` : ''} AND ${notInTrash()}`
    this.#run(`DELETE FROM email_events WHERE message_id IN (SELECT id FROM email_messages WHERE project_id IS NOT NULL${not} AND created_at < ? AND status <> 'queued')`, ...scope.otherThan, cutoff)
    this.#run(`DELETE FROM email_events WHERE message_id IS NULL${not} AND received_at < ?`, ...scope.otherThan, cutoff)
    return this.#run(`DELETE FROM email_messages WHERE project_id IS NOT NULL${not} AND created_at < ? AND status <> 'queued'`, ...scope.otherThan, cutoff)
  }
  /** Drop stored bodies of sent mail older than `cutoff` (dev-inbox rows keep theirs until the row expires). */
  pruneBodies(projectId: string | null, cutoff: string): number {
    const cond = projectId === null ? 'project_id IS NULL' : 'project_id = ?'
    return this.#run(`UPDATE email_messages SET body = NULL WHERE ${cond} AND body IS NOT NULL AND status <> 'queued' AND provider <> 'capture' AND created_at < ?`, ...(projectId === null ? [] : [projectId]), cutoff)
  }
}

/** TES-732: where a transport is configured (the email check's level). */
export type TransportScope = { level: 'server' } | { level: 'organization'; organizationId: string } | { level: 'project'; projectId: string }
/** The window in which a sent email still proves the sender (TES-732). */
export const SENDER_PROOF_DAYS = 30
/**
 * TES-732: when this level's transport last had an email from the domain accepted by the provider (status sent or
 * delivered) in the last SENDER_PROOF_DAYS days, else null. The email check uses it where the provider cannot be asked
 * about the sender (a sending-only key).
 */
export function senderProvenAt(db: DatabaseSync, scope: TransportScope, provider: string, domain: string | null, now = Date.now()): string | null {
  if (!domain) return null
  const d = like(domain.toLowerCase())
  const where = scope.level === 'project' ? 'AND project_id = ?' : scope.level === 'organization' ? 'AND organization_id = ?' : ''
  const id = scope.level === 'project' ? [scope.projectId] : scope.level === 'organization' ? [scope.organizationId] : []
  const row = stmt(db, `SELECT MAX(sent_at) AS at FROM email_messages WHERE provider = ? AND transport_level = ? AND status IN ('sent','delivered') AND sent_at >= ?
    AND (lower(sender) LIKE ? ${LIKE_ESCAPE} OR lower(sender) LIKE ? ${LIKE_ESCAPE}) ${where}`)
    .get(provider, scope.level, new Date(now - SENDER_PROOF_DAYS * 86_400_000).toISOString(), `%@${d}`, `%@${d}>`, ...id) as { at?: string | null } | undefined
  return row?.at ?? null
}
