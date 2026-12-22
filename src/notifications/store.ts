// The notifications module's SQL (migration 072_notification_channels.sql, both engines): channels, rules and the
// delivery queue. One SQL text in the SQLite dialect; the Postgres adapter runs it unchanged. The queue's scheduling
// (due rows, claim with a lease, backoff, give up, prune) is the shared DurableQueue (src/lib/queue.ts).
import type { DatabaseSync } from 'node:sqlite'
import { stmt } from '../store/sqlite/db.ts'
import { DurableQueue, seconds } from '../lib/queue.ts'
import { newId, nowIso } from '../lib/ids.ts'
import type { StoredSecrets } from '../lib/secrets.ts'
import type { ActivityMatch } from '../activity/match.ts'
import type { Channel, ChannelConfig, ChannelKind, DeliveryEvent, Level, Message, Owner } from '../channels/types.ts'
import type { Delivery, DeliveryStatus, QuietHours, Rule, RuleTemplate } from './types.ts'
import { notInTrash, parentNotInTrash } from '../store/live-projects.ts' // TES-925: nothing runs for a project in the trash

type Row = Record<string, any>
const json = <T>(s: unknown, fallback: T): T => { if (typeof s !== 'string' || !s) return fallback; try { return JSON.parse(s) as T } catch { return fallback } }
const levelOf = (r: Row): Level => (r.project_id ? 'project' : r.organization_id ? 'organization' : 'instance')
const ownerOf = (r: Row): Owner => ({ level: levelOf(r), organizationId: r.organization_id ?? null, projectId: r.project_id ?? null })

/** Retry delays in seconds; after the last one a delivery fails. */
export const BACKOFF_S = [30, 120, 600, 3600]
/** How long a worker holds a delivery it sends. */
export const LEASE_MS = 60_000

const toChannel = (r: Row): Channel => ({
  id: r.id, ...ownerOf(r), name: r.name, kind: r.kind as ChannelKind, config: json<ChannelConfig>(r.config, {}), secrets: json<StoredSecrets>(r.secrets, {}),
  enabled: !!Number(r.enabled), pausedAt: r.paused_at ?? null, pausedReason: r.paused_reason ?? null, consecutiveFailures: Number(r.consecutive_failures ?? 0),
  lastSentAt: r.last_sent_at ?? null, lastFailedAt: r.last_failed_at ?? null, lastError: r.last_error ?? null, createdBy: r.created_by ?? null, createdAt: r.created_at, updatedAt: r.updated_at,
})
const toRule = (r: Row): Rule => ({
  id: r.id, ...ownerOf(r), name: r.name, enabled: !!Number(r.enabled), filters: json<ActivityMatch>(r.filters, {}), channels: json<string[]>(r.channels, []),
  template: json<RuleTemplate | null>(r.template, null), batchSeconds: Number(r.batch_seconds ?? 0), maxPerHour: r.max_per_hour === null || r.max_per_hour === undefined ? null : Number(r.max_per_hour),
  quietHours: json<QuietHours | null>(r.quiet_hours, null), includePrivate: !!Number(r.include_private), lastMatchedAt: r.last_matched_at ?? null,
  createdBy: r.created_by ?? null, createdAt: r.created_at, updatedAt: r.updated_at,
})
const toDelivery = (r: Row): Delivery => ({
  id: r.id, channelId: r.channel_id, ruleId: r.rule_id ?? null, status: r.status as DeliveryStatus, events: json<DeliveryEvent[]>(r.events, []), eventCount: Number(r.event_count ?? 0),
  batchKey: r.batch_key ?? null, message: json<Message>(r.message, { title: '', text: '', url: null, lines: [], more: 0 }), test: !!Number(r.test), units: Number(r.units ?? 0),
  progress: json<{ sent?: string[] } | null>(r.progress, null), attempts: Number(r.attempts ?? 0), nextAttemptAt: r.status === 'pending' ? r.next_attempt_at ?? null : null,
  lastStatus: r.last_status === null || r.last_status === undefined ? null : Number(r.last_status), lastError: r.last_error ?? null, lastResponse: r.last_response ?? null,
  createdAt: r.created_at, completedAt: r.completed_at ?? null, ...(r.channel_name !== undefined ? { channelName: r.channel_name, channelKind: r.channel_kind } : {}),
  ...(r.rule_name !== undefined ? { ruleName: r.rule_name ?? null } : {}),
})

/** The WHERE of one level's rows (alias with its dot, e.g. "c."). */
function levelSql(o: Pick<Owner, 'organizationId' | 'projectId'>, alias = ''): { sql: string; args: unknown[] } {
  if (o.projectId) return { sql: `${alias}project_id = ?`, args: [o.projectId] }
  if (o.organizationId) return { sql: `${alias}project_id IS NULL AND ${alias}organization_id = ?`, args: [o.organizationId] }
  return { sql: `${alias}project_id IS NULL AND ${alias}organization_id IS NULL`, args: [] }
}

export class NotificationStore {
  db: DatabaseSync
  readonly queue: DurableQueue
  constructor(db: DatabaseSync) {
    this.db = db
    this.queue = new DurableQueue(() => this.db, { table: 'notification_deliveries', waiting: "status = 'pending'", backoffMs: seconds(BACKOFF_S), leaseMs: LEASE_MS, live: (a) => parentNotInTrash(`${a}channel_id`, 'notification_channels'),
      finished: { where: "status != 'pending'", at: 'completed_at' } })
  }
  #get(sql: string, ...p: unknown[]): Row | undefined { return stmt(this.db, sql).get(...(p as never[])) as Row | undefined }
  #all(sql: string, ...p: unknown[]): Row[] { return stmt(this.db, sql).all(...(p as never[])) as Row[] }
  #run(sql: string, ...p: unknown[]): number { return Number(stmt(this.db, sql).run(...(p as never[])).changes) }

  // ------------------------------------------------------------------------------------------------ channels
  channels(o: Pick<Owner, 'organizationId' | 'projectId'>): Channel[] {
    const l = levelSql(o)
    return this.#all(`SELECT * FROM notification_channels WHERE ${l.sql} ORDER BY LOWER(name), id`, ...l.args).map(toChannel)
  }
  channel(id: string): Channel | null { const r = this.#get('SELECT * FROM notification_channels WHERE id = ?', id); return r ? toChannel(r) : null }
  channelsById(ids: string[]): Map<string, Channel> {
    if (!ids.length) return new Map()
    return new Map(this.#all(`SELECT * FROM notification_channels WHERE id IN (${ids.map(() => '?').join(',')})`, ...ids).map((r) => [r.id, toChannel(r)]))
  }
  insertChannel(c: Pick<Channel, 'organizationId' | 'projectId' | 'name' | 'kind' | 'config' | 'secrets' | 'enabled' | 'createdBy'>): string {
    const id = newId('nch'), now = nowIso()
    this.#run(`INSERT INTO notification_channels (id, organization_id, project_id, name, kind, config, secrets, enabled, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      id, c.organizationId, c.projectId, c.name, c.kind, JSON.stringify(c.config), JSON.stringify(c.secrets), c.enabled ? 1 : 0, c.createdBy, now, now)
    return id
  }
  updateChannel(id: string, c: Pick<Channel, 'name' | 'config' | 'secrets' | 'enabled'> & { resume?: boolean }) {
    this.#run(`UPDATE notification_channels SET name = ?, config = ?, secrets = ?, enabled = ?, updated_at = ?${c.resume ? ', paused_at = NULL, paused_reason = NULL, consecutive_failures = 0' : ''} WHERE id = ?`,
      c.name, JSON.stringify(c.config), JSON.stringify(c.secrets), c.enabled ? 1 : 0, nowIso(), id)
  }
  deleteChannel(id: string): boolean { return this.#run('DELETE FROM notification_channels WHERE id = ?', id) > 0 }
  /** A delivery worked: the failure streak ends. */
  channelSent(id: string) {
    this.#run('UPDATE notification_channels SET consecutive_failures = 0, last_sent_at = ? WHERE id = ?', nowIso(), id)
  }
  /** A delivery attempt failed: one more in the streak. Returns the streak. */
  channelFailed(id: string, error: string): number {
    this.#run('UPDATE notification_channels SET consecutive_failures = consecutive_failures + 1, last_failed_at = ?, last_error = ? WHERE id = ?', nowIso(), error.slice(0, 500), id)
    return Number(this.#get('SELECT consecutive_failures AS n FROM notification_channels WHERE id = ?', id)?.n ?? 0)
  }
  /** Pause a channel (once: false when it was paused already). */
  pauseChannel(id: string, reason: string): boolean {
    return this.#run('UPDATE notification_channels SET paused_at = ?, paused_reason = ? WHERE id = ? AND paused_at IS NULL', nowIso(), reason.slice(0, 500), id) > 0
  }

  // ------------------------------------------------------------------------------------------------ rules
  rules(o: Pick<Owner, 'organizationId' | 'projectId'>): Rule[] {
    const l = levelSql(o)
    return this.#all(`SELECT * FROM notification_rules WHERE ${l.sql} ORDER BY LOWER(name), id`, ...l.args).map(toRule)
  }
  /** Every enabled rule of the server (the matcher's cache). */
  enabledRules(): Rule[] { return this.#all(`SELECT * FROM notification_rules WHERE enabled = 1 AND ${notInTrash()}`).map(toRule) }
  rule(id: string): Rule | null { const r = this.#get('SELECT * FROM notification_rules WHERE id = ?', id); return r ? toRule(r) : null }
  insertRule(r: Omit<Rule, 'id' | 'level' | 'lastMatchedAt' | 'createdAt' | 'updatedAt'>): string {
    const id = newId('nrl'), now = nowIso()
    this.#run(`INSERT INTO notification_rules (id, organization_id, project_id, name, enabled, filters, channels, template, batch_seconds, max_per_hour, quiet_hours, include_private, created_by, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, id, r.organizationId, r.projectId, r.name, r.enabled ? 1 : 0, JSON.stringify(r.filters), JSON.stringify(r.channels),
    r.template ? JSON.stringify(r.template) : null, r.batchSeconds, r.maxPerHour, r.quietHours ? JSON.stringify(r.quietHours) : null, r.includePrivate ? 1 : 0, r.createdBy, now, now)
    return id
  }
  updateRule(id: string, r: Pick<Rule, 'name' | 'enabled' | 'filters' | 'channels' | 'template' | 'batchSeconds' | 'maxPerHour' | 'quietHours' | 'includePrivate'>) {
    this.#run(`UPDATE notification_rules SET name = ?, enabled = ?, filters = ?, channels = ?, template = ?, batch_seconds = ?, max_per_hour = ?, quiet_hours = ?, include_private = ?, updated_at = ? WHERE id = ?`,
      r.name, r.enabled ? 1 : 0, JSON.stringify(r.filters), JSON.stringify(r.channels), r.template ? JSON.stringify(r.template) : null, r.batchSeconds, r.maxPerHour,
      r.quietHours ? JSON.stringify(r.quietHours) : null, r.includePrivate ? 1 : 0, nowIso(), id)
  }
  deleteRule(id: string): boolean { return this.#run('DELETE FROM notification_rules WHERE id = ?', id) > 0 }
  ruleMatched(id: string) { this.#run('UPDATE notification_rules SET last_matched_at = ? WHERE id = ?', nowIso(), id) }
  /** Rules of a level that send to a channel (the channel's delete answer). */
  rulesUsing(channelId: string): Rule[] { return this.#all('SELECT * FROM notification_rules WHERE channels LIKE ?', `%"${channelId}"%`).map(toRule).filter((r) => r.channels.includes(channelId)) }

  // ------------------------------------------------------------------------------------------------ deliveries
  insertDelivery(d: { channelId: string; ruleId: string | null; status: DeliveryStatus; batchKey: string | null; events: DeliveryEvent[]; eventCount: number; message: Message; test?: boolean; nextAttemptAt: string | null; error?: string | null; leaseUntil?: number | null }): string {
    const id = newId('ndl'), now = nowIso()
    this.#run(`INSERT INTO notification_deliveries (id, channel_id, rule_id, status, batch_key, events, event_count, message, test, next_attempt_at, lease_until, last_error, created_at, completed_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, id, d.channelId, d.ruleId, d.status, d.batchKey, JSON.stringify(d.events), d.eventCount, JSON.stringify(d.message), d.test ? 1 : 0,
    d.nextAttemptAt, d.leaseUntil ?? null, d.error ?? null, now, d.status === 'pending' ? null : now)
    return id
  }
  delivery(id: string): Delivery | null { const r = this.#get('SELECT * FROM notification_deliveries WHERE id = ?', id); return r ? toDelivery(r) : null }
  /** The delivery of a burst that still waits and nobody has tried or claimed (burst windows and quiet hours collapse into it). */
  openBatch(batchKey: string): Delivery | null {
    const r = this.#get("SELECT * FROM notification_deliveries WHERE batch_key = ? AND status = 'pending' AND attempts = 0 AND lease_until IS NULL ORDER BY created_at DESC LIMIT 1", batchKey)
    return r ? toDelivery(r) : null
  }
  /** TES-857: the delivery an automation step queued under this key (any status): a retried step posts once. */
  byBatchKey(batchKey: string): Delivery | null {
    const r = this.#get('SELECT * FROM notification_deliveries WHERE batch_key = ? ORDER BY created_at DESC LIMIT 1', batchKey)
    return r ? toDelivery(r) : null
  }
  /** The skipped row of a rule's limit in this hour (later events over the limit count into it). */
  openSkip(batchKey: string, sinceIso: string): Delivery | null {
    const r = this.#get("SELECT * FROM notification_deliveries WHERE batch_key = ? AND status = 'skipped' AND created_at >= ? ORDER BY created_at DESC LIMIT 1", batchKey, sinceIso)
    return r ? toDelivery(r) : null
  }
  /** Add events to a waiting batch (only while it still waits untouched). */
  growDelivery(id: string, events: DeliveryEvent[], eventCount: number, message: Message, waiting = true): boolean {
    return this.#run(`UPDATE notification_deliveries SET events = ?, event_count = ?, message = ? WHERE id = ?${waiting ? " AND status = 'pending' AND attempts = 0 AND lease_until IS NULL" : ''}`,
      JSON.stringify(events), eventCount, JSON.stringify(message), id) > 0
  }
  /** Messages a rule sent (or has waiting) to a channel since a time: the per-hour limit. */
  countSince(ruleId: string, channelId: string, sinceIso: string): number {
    return Number(this.#get("SELECT COUNT(*) AS n FROM notification_deliveries WHERE rule_id = ? AND channel_id = ? AND test = 0 AND status != 'skipped' AND created_at >= ?", ruleId, channelId, sinceIso)?.n ?? 0)
  }
  /** SMS (or other units) a channel sent since a time: the daily cap. */
  unitsSince(channelId: string, sinceIso: string): number {
    return Number(this.#get('SELECT COALESCE(SUM(units), 0) AS n FROM notification_deliveries WHERE channel_id = ? AND created_at >= ?', channelId, sinceIso)?.n ?? 0)
  }
  /** Due deliveries of enabled, running channels, oldest first. A paused or disabled channel's deliveries wait. */
  due(nowMs: number, limit = 20): Delivery[] {
    const d = this.queue.due(nowMs, 'd.')
    return this.#all(`SELECT d.* FROM notification_deliveries d JOIN notification_channels c ON c.id = d.channel_id
      WHERE d.status = 'pending' AND ${d.sql} AND c.enabled = 1 AND c.paused_at IS NULL ORDER BY d.next_attempt_at, d.created_at LIMIT ?`, ...d.params, limit).map(toDelivery)
  }
  claim(id: string, nowMs: number): boolean { return this.queue.claim(id, nowMs) }
  /** Record progress inside a delivery (the SMS numbers already sent, so a retry never texts them twice). */
  setProgress(id: string, progress: { sent: string[] }, units: number) {
    this.#run('UPDATE notification_deliveries SET progress = ?, units = ? WHERE id = ?', JSON.stringify(progress), units, id)
  }
  finish(id: string, o: { status: DeliveryStatus; nextAttemptAt: string | null; httpStatus?: number | null; error?: string | null; response?: string | null }) {
    this.#run(`UPDATE notification_deliveries SET status = ?, attempts = attempts + 1, next_attempt_at = ?, last_status = ?, last_error = ?, last_response = ?, lease_until = NULL,
      completed_at = CASE WHEN ? != 'pending' THEN ? ELSE NULL END WHERE id = ?`,
    o.status, o.nextAttemptAt, o.httpStatus ?? null, o.error?.slice(0, 1000) ?? null, o.response?.slice(0, 1000) ?? null, o.status, nowIso(), id)
  }
  /** Let a held delivery wait until `at` without counting an attempt (quiet hours). */
  postpone(id: string, at: string) { this.#run('UPDATE notification_deliveries SET next_attempt_at = ?, lease_until = NULL WHERE id = ?', at, id) }
  /** Test messages sent to a channel since a time. */
  testsSince(channelId: string, sinceIso: string): number {
    return Number(this.#get('SELECT COUNT(*) AS n FROM notification_deliveries WHERE channel_id = ? AND test = 1 AND created_at >= ?', channelId, sinceIso)?.n ?? 0)
  }
  /** Send a waiting or failed delivery again now (false: unknown, or a worker holds it). */
  retry(id: string): boolean {
    return this.#run(`UPDATE notification_deliveries SET status = 'pending', next_attempt_at = ?, lease_until = NULL, completed_at = NULL
      WHERE id = ? AND status IN ('pending', 'failed') AND (lease_until IS NULL OR lease_until < ?)`, nowIso(), id, Date.now()) > 0
  }
  /** The delivery log of a level (or one channel, or one rule), newest first. */
  deliveries(o: Pick<Owner, 'organizationId' | 'projectId'>, f: { channelId?: string; ruleId?: string; status?: DeliveryStatus[]; offset?: number; limit?: number } = {}): { items: Delivery[]; total: number } {
    const l = levelSql(o, 'c.')
    const w = [l.sql], a: unknown[] = [...l.args]
    if (f.channelId) { w.push('d.channel_id = ?'); a.push(f.channelId) }
    if (f.ruleId) { w.push('d.rule_id = ?'); a.push(f.ruleId) }
    if (f.status?.length) { w.push(`d.status IN (${f.status.map(() => '?').join(',')})`); a.push(...f.status) }
    const from = `notification_deliveries d JOIN notification_channels c ON c.id = d.channel_id LEFT JOIN notification_rules r ON r.id = d.rule_id WHERE ${w.join(' AND ')}`
    const total = Number(this.#get(`SELECT COUNT(*) AS n FROM ${from}`, ...a)?.n ?? 0)
    const items = this.#all(`SELECT d.*, c.name AS channel_name, c.kind AS channel_kind, r.name AS rule_name FROM ${from} ORDER BY d.created_at DESC, d.id DESC LIMIT ? OFFSET ?`, ...a, f.limit ?? 50, f.offset ?? 0).map(toDelivery)
    return { items, total }
  }
  /** Delete finished deliveries older than the retention. */
  prune(beforeIso: string): number { return this.queue.prune(beforeIso) }
}
