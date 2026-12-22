// TES-941: the message log of the whole server (Server admin › Monitoring › Message log): every email (email_messages)
// and every channel message (notification_deliveries) of the server, its organizations and its projects in one list, with
// its statistics. Read only; the routes are in src/server/routes/message-log.ts, where the callers and what they may see
// are decided. One SQL text for both engines: the two tables are filtered on their own indexes, joined with UNION ALL,
// and sorted, paged and counted in the database.
//
//  - Status: the tables have different words, so the log has five of its own (MESSAGE_LOG_STATUSES). `originalStatus`
//    keeps the table's word.
//  - An email channel writes both a delivery and one email per address. The emails are shown (they know the recipient
//    and what became of the message); the delivery only while it has no email, e.g. one that waits or was skipped.
//  - Organization: an email's own organization_id is the organization whose transport sent it (null for project mail that
//    went through the server's), so a project's messages take the organization of the project.
//  - Projects in the trash are left out, as in every list above the projects.
import type { DatabaseSync } from 'node:sqlite'
import { stmt } from '../store/sqlite/db.ts'
import { likeEscape, LIKE_ESCAPE } from '../store/like.ts'
import { notInTrash } from '../store/live-projects.ts'
import type { DeliveryStatus } from '../notifications/types.ts'
import type { MessageStatus } from './store.ts'

type Row = Record<string, any>

export const MESSAGE_LOG_STATUSES = ['sent', 'waiting', 'failed', 'skipped', 'captured'] as const
export type MessageLogStatus = (typeof MESSAGE_LOG_STATUSES)[number]
/** What each shared status means in the two tables. */
export const STATUS_WORDS: Record<MessageLogStatus, { email: MessageStatus[]; channel: DeliveryStatus[] }> = {
  sent: { email: ['sent', 'delivered'], channel: ['sent'] },
  waiting: { email: ['queued'], channel: ['pending'] },
  failed: { email: ['failed', 'bounced', 'complained'], channel: ['failed'] },
  skipped: { email: ['suppressed'], channel: ['skipped'] },
  captured: { email: ['captured'], channel: [] },
}
export const statusOf = (kind: 'email' | 'channel', original: string): MessageLogStatus =>
  MESSAGE_LOG_STATUSES.find((s) => (STATUS_WORDS[s][kind] as string[]).includes(original)) ?? 'failed'

/** Whose message it is: the server's own (account mail, notices), an organization's own, or a project's. */
export const MESSAGE_LEVELS = ['server', 'organization', 'project'] as const
export type MessageLevel = (typeof MESSAGE_LEVELS)[number]
export const MESSAGE_LOG_SORTS = ['time', 'status', 'subject', 'to', 'type', 'source', 'project'] as const
export type MessageLogSort = (typeof MESSAGE_LOG_SORTS)[number]

export interface MessageLogFilter {
  /** Organizations: their own messages and their projects'. */
  organizations?: string[]
  projects?: string[]
  levels?: MessageLevel[]
  /** 'email' (an email, also one of an email channel) or the kind of a channel. */
  types?: string[]
  status?: MessageLogStatus[]
  sources?: string[]
  templates?: string[]
  /** An address or a part of one: emails only, a channel message has no recipient in the log. */
  recipient?: string
  q?: string
  /** False: `q` leaves out the recipients (callers who see them masked). */
  searchRecipients?: boolean
  from?: string | null
  to?: string | null
  /** False: only emails (the notifications module is off). */
  channels?: boolean
  /** Organizations the caller does not reach (an agent connection revoked there): their messages and their projects' are left out. */
  withoutOrganizations?: string[]
}

export interface MessageLogEntry {
  id: string
  kind: 'email' | 'channel'
  createdAt: string
  organizationId: string | null
  organizationName: string | null
  projectId: string | null
  projectName: string | null
}
export interface StatusCounts { total: number; sent: number; waiting: number; failed: number; skipped: number; captured: number }

const marks = (list: unknown[]) => list.map(() => '?').join(',')
/** Where the delivery id of an email channel's email is: `notification:<delivery id>:<address>` (src/channels/kinds/email.ts). */
const DELIVERY_OF_EMAIL = 'substr(e.idempotency_key, 14, 24)'
/** SQL: the shared status of a table's status column. */
const statusSql = (kind: 'email' | 'channel', col: string) =>
  `CASE ${MESSAGE_LOG_STATUSES.filter((s) => STATUS_WORDS[s][kind].length).map((s) => `WHEN ${col} IN (${STATUS_WORDS[s][kind].map((x) => `'${x}'`).join(',')}) THEN '${s}'`).join(' ')} END`
/** The source of a channel message, in the words of an email's source. */
const CHANNEL_SOURCE = "CASE WHEN d.test = 1 THEN 'test' WHEN d.batch_key LIKE 'digest:%' THEN 'digest' WHEN d.batch_key LIKE 'automation:%' THEN 'automation' ELSE 'channel' END"

export class MessageLogStore {
  db: DatabaseSync
  constructor(db: DatabaseSync) { this.db = db }
  #all(sql: string, p: unknown[]): Row[] { return stmt(this.db, sql).all(...(p as never[])) as Row[] }

  /** A text field of a delivery's stored message (JSON), on both engines. */
  #field(name: 'title' | 'text'): string {
    return (this.db as { dialect?: string }).dialect === 'postgres' ? `COALESCE(d.message::jsonb ->> '${name}', '')` : `COALESCE(json_extract(d.message, '$.${name}'), '')`
  }

  /** The rows of both tables that match, as one table. `subject` is read only for the sort that needs it. */
  #rows(f: MessageLogFilter, o: { subject?: boolean } = {}): { sql: string; params: unknown[] } {
    const parts: string[] = []
    const params: unknown[] = []
    const common = (w: string[], a: unknown[], alias: 'm' | 'c', time: string) => {
      const org = `CASE WHEN ${alias}.project_id IS NOT NULL THEN p.organization_id ELSE ${alias}.organization_id END`
      if (f.from) { w.push(`${time} >= ?`); a.push(f.from) }
      if (f.to) { w.push(`${time} <= ?`); a.push(f.to) }
      if (f.projects?.length) { w.push(`${alias}.project_id IN (${marks(f.projects)})`); a.push(...f.projects) }
      if (f.organizations?.length) { w.push(`${org} IN (${marks(f.organizations)})`); a.push(...f.organizations) }
      if (f.withoutOrganizations?.length) { w.push(`(${org} IS NULL OR ${org} NOT IN (${marks(f.withoutOrganizations)}))`); a.push(...f.withoutOrganizations) }
      if (f.levels?.length) {
        const by: Record<MessageLevel, string> = { project: `${alias}.project_id IS NOT NULL`, organization: `(${alias}.project_id IS NULL AND ${alias}.organization_id IS NOT NULL)`, server: `(${alias}.project_id IS NULL AND ${alias}.organization_id IS NULL)` }
        w.push(`(${f.levels.map((l) => by[l]).join(' OR ')})`)
      }
      return org
    }
    const like = f.q ? `%${likeEscape(f.q.toLowerCase())}%` : null

    const emailWords = f.status?.flatMap((s) => STATUS_WORDS[s].email)
    if ((!f.types?.length || f.types.includes('email')) && (!emailWords || emailWords.length)) {
      const w: string[] = [], a: unknown[] = []
      const org = common(w, a, 'm', 'm.created_at')
      if (emailWords) { w.push(`m.status IN (${marks(emailWords)})`); a.push(...emailWords) }
      if (f.sources?.length) { w.push(`m.source IN (${marks(f.sources)})`); a.push(...f.sources) }
      if (f.templates?.length) { w.push(`m.tag IN (${marks(f.templates)})`); a.push(...f.templates) }
      if (f.recipient) { w.push(`LOWER(m.recipients) LIKE ? ${LIKE_ESCAPE}`); a.push(`%${likeEscape(f.recipient.toLowerCase())}%`) }
      if (like) {
        const cols = ['m.subject', "COALESCE(m.tag, '')", ...(f.searchRecipients === false ? [] : ['m.recipients'])]
        w.push(`(${cols.map((c) => `LOWER(${c}) LIKE ? ${LIKE_ESCAPE}`).join(' OR ')})`); a.push(...cols.map(() => like))
      }
      parts.push(`SELECT m.id AS id, 'email' AS kind, m.created_at AS created_at, 'email' AS type, m.status AS original, ${statusSql('email', 'm.status')} AS status, m.source AS source, m.tag AS template,
        m.project_id AS project_id, ${org} AS organization_id, ${o.subject ? 'LOWER(m.subject)' : "''"} AS subject, LOWER(m.recipients) AS recipients, m.error AS error
        FROM email_messages m LEFT JOIN projects p ON p.id = m.project_id WHERE ${[notInTrash('m.project_id'), ...w].join(' AND ')}`)
      params.push(...a)
    }

    const channelWords = f.status?.flatMap((s) => STATUS_WORDS[s].channel)
    const wanted = f.channels !== false && !f.templates?.length && !f.recipient && (!channelWords || channelWords.length)
    if (wanted) {
      const w: string[] = [], a: unknown[] = []
      const org = common(w, a, 'c', 'd.created_at')
      // Type "email" also finds the deliveries of email channels that have no email yet.
      if (f.types?.length) { w.push(`c.kind IN (${marks(f.types)})`); a.push(...f.types) }
      if (channelWords) { w.push(`d.status IN (${marks(channelWords)})`); a.push(...channelWords) }
      if (f.sources?.length) { w.push(`${CHANNEL_SOURCE} IN (${marks(f.sources)})`); a.push(...f.sources) }
      if (like) {
        const cols = [this.#field('title'), this.#field('text'), 'c.name', "COALESCE(r.name, '')"]
        w.push(`(${cols.map((c) => `LOWER(${c}) LIKE ? ${LIKE_ESCAPE}`).join(' OR ')})`); a.push(...cols.map(() => like))
      }
      // `|| ''`: SQLite compares an indexed expression with a bare column by a scan of the index, with an expression by a search.
      w.push(`NOT (c.kind = 'email' AND EXISTS (SELECT 1 FROM email_messages e WHERE e.source = 'channel' AND ${DELIVERY_OF_EMAIL} = d.id || ''))`)
      parts.push(`SELECT d.id AS id, 'channel' AS kind, d.created_at AS created_at, c.kind AS type, d.status AS original, ${statusSql('channel', 'd.status')} AS status, ${CHANNEL_SOURCE} AS source, NULL AS template,
        c.project_id AS project_id, ${org} AS organization_id, ${o.subject ? `LOWER(${this.#field('title')})` : "''"} AS subject, '' AS recipients, d.last_error AS error
        FROM notification_deliveries d JOIN notification_channels c ON c.id = d.channel_id LEFT JOIN projects p ON p.id = c.project_id${like ? ' LEFT JOIN notification_rules r ON r.id = d.rule_id' : ''} WHERE ${[notInTrash('c.project_id'), ...w].join(' AND ')}`)
      params.push(...a)
    }
    // Nothing can match (e.g. captured channel messages): an empty table with the same columns.
    if (!parts.length) parts.push(`SELECT m.id AS id, 'email' AS kind, m.created_at AS created_at, 'email' AS type, m.status AS original, m.status AS status, m.source AS source, m.tag AS template,
      m.project_id AS project_id, m.organization_id AS organization_id, '' AS subject, '' AS recipients, m.error AS error FROM email_messages m WHERE ${notInTrash('m.project_id')} AND 1 = 0`)
    return { sql: parts.join(' UNION ALL '), params }
  }

  /** One page: which messages, with their organization and project. The rows themselves are read by id. */
  list(f: MessageLogFilter, p: { sort: MessageLogSort; order: 'asc' | 'desc'; offset: number; limit: number }): MessageLogEntry[] {
    const { sql, params } = this.#rows(f, { subject: p.sort === 'subject' })
    const by: Record<MessageLogSort, string> = { time: 'x.created_at', status: 'x.status', subject: 'x.subject', to: 'x.recipients', type: 'x.type', source: 'x.source', project: "LOWER(COALESCE(pr.name, og.name, ''))" }
    const dir = p.order === 'asc' ? 'ASC' : 'DESC'
    return this.#all(`SELECT x.id AS id, x.kind AS kind, x.created_at AS created_at, x.project_id AS project_id, x.organization_id AS organization_id, pr.name AS project_name, og.name AS organization_name
      FROM (${sql}) x LEFT JOIN projects pr ON pr.id = x.project_id AND pr.deleted_at IS NULL LEFT JOIN organizations og ON og.id = x.organization_id
      ORDER BY ${p.sort === 'time' ? '' : `${by[p.sort]} ${dir}, `}x.created_at ${dir}, x.id ${dir} LIMIT ? OFFSET ?`, [...params, p.limit, p.offset]).map(toEntry)
  }
  count(f: MessageLogFilter): number {
    const { sql, params } = this.#rows(f)
    return Number(this.#all(`SELECT COUNT(*) AS n FROM (${sql}) x`, params)[0]?.n ?? 0)
  }
  /** Where one message belongs (null: unknown, or its project is in the trash). */
  entry(id: string): MessageLogEntry | null {
    const r = id.startsWith('ndl_')
      ? this.#all(`SELECT d.id AS id, 'channel' AS kind, d.created_at AS created_at, c.project_id AS project_id, CASE WHEN c.project_id IS NOT NULL THEN pr.organization_id ELSE c.organization_id END AS organization_id
          FROM notification_deliveries d JOIN notification_channels c ON c.id = d.channel_id LEFT JOIN projects pr ON pr.id = c.project_id WHERE d.id = ? AND ${notInTrash('c.project_id')}`, [id])[0]
      : this.#all(`SELECT m.id AS id, 'email' AS kind, m.created_at AS created_at, m.project_id AS project_id, CASE WHEN m.project_id IS NOT NULL THEN pr.organization_id ELSE m.organization_id END AS organization_id
          FROM email_messages m LEFT JOIN projects pr ON pr.id = m.project_id WHERE m.id = ? AND ${notInTrash('m.project_id')}`, [id])[0]
    if (!r) return null
    const project = r.project_id ? this.#all('SELECT name FROM projects WHERE id = ? AND deleted_at IS NULL', [r.project_id])[0] : null
    const organization = r.organization_id ? this.#all('SELECT name FROM organizations WHERE id = ?', [r.organization_id])[0] : null
    return toEntry({ ...r, project_name: project?.name, organization_name: organization?.name })
  }

  // ------------------------------------------------------------------------------------------------ statistics
  totals(f: MessageLogFilter): StatusCounts {
    const { sql, params } = this.#rows(f)
    return countsOf(this.#all(`SELECT x.status AS k, COUNT(*) AS n FROM (${sql}) x GROUP BY x.status`, params))
  }
  /** By UTC hour or day, only the buckets with messages. */
  series(f: MessageLogFilter, unit: 'hour' | 'day'): ({ at: string } & StatusCounts)[] {
    const { sql, params } = this.#rows(f)
    const len = unit === 'hour' ? 13 : 10
    const by = new Map<string, Row[]>()
    for (const r of this.#all(`SELECT substr(x.created_at, 1, ${len}) AS t, x.status AS k, COUNT(*) AS n FROM (${sql}) x GROUP BY substr(x.created_at, 1, ${len}), x.status ORDER BY t`, params)) by.set(r.t, [...(by.get(r.t) ?? []), r])
    return [...by].map(([t, rows]) => ({ at: unit === 'hour' ? `${t}:00:00Z` : `${t}T00:00:00Z`, ...countsOf(rows) }))
  }
  /** Messages per type, source and template, most used first. */
  facet(f: MessageLogFilter, column: 'type' | 'source' | 'template', limit = 100): ({ key: string } & Pick<StatusCounts, 'total' | 'failed'>)[] {
    const { sql, params } = this.#rows(f)
    return this.#all(`SELECT x.${column} AS k, COUNT(*) AS n, SUM(CASE WHEN x.status = 'failed' THEN 1 ELSE 0 END) AS failed FROM (${sql}) x WHERE x.${column} IS NOT NULL GROUP BY x.${column} ORDER BY n DESC, k LIMIT ?`, [...params, limit])
      .map((r) => ({ key: String(r.k), total: Number(r.n), failed: Number(r.failed) }))
  }
  /** Projects, organizations (their own messages) and the server, the ones with the most failed messages first. */
  places(f: MessageLogFilter, limit: number): (Pick<MessageLogEntry, 'organizationId' | 'organizationName' | 'projectId' | 'projectName'> & StatusCounts & { lastFailedAt: string | null })[] {
    const { sql, params } = this.#rows(f)
    const sum = (s: MessageLogStatus) => `SUM(CASE WHEN x.status = '${s}' THEN 1 ELSE 0 END) AS ${s}`
    return this.#all(`SELECT g.*, pr.name AS project_name, og.name AS organization_name FROM (
        SELECT x.project_id AS project_id, x.organization_id AS organization_id, COUNT(*) AS total, ${MESSAGE_LOG_STATUSES.map(sum).join(', ')}, MAX(CASE WHEN x.status = 'failed' THEN x.created_at END) AS last_failed
        FROM (${sql}) x GROUP BY x.project_id, x.organization_id) g
      LEFT JOIN projects pr ON pr.id = g.project_id AND pr.deleted_at IS NULL LEFT JOIN organizations og ON og.id = g.organization_id
      ORDER BY g.failed DESC, g.total DESC, g.project_id, g.organization_id LIMIT ?`, [...params, limit])
      .map((r) => ({ organizationId: r.organization_id ?? null, organizationName: r.organization_name ?? null, projectId: r.project_id ?? null, projectName: r.project_name ?? null, total: Number(r.total),
        ...(Object.fromEntries(MESSAGE_LOG_STATUSES.map((s) => [s, Number(r[s])])) as Omit<StatusCounts, 'total'>), lastFailedAt: r.last_failed ?? null }))
  }
  /** The most frequent errors of the failed messages, in words that name nobody (redactError). */
  errors(f: MessageLogFilter, limit: number): { error: string; count: number; lastAt: string; types: string[] }[] {
    if (f.status?.length && !f.status.includes('failed')) return []
    const { sql, params } = this.#rows({ ...f, status: ['failed'] })
    const out = new Map<string, { error: string; count: number; lastAt: string; types: string[] }>()
    // Texts differ by the address or the id they name: the most frequent 1000 are read, then merged without them.
    for (const r of this.#all(`SELECT x.kind AS kind, x.type AS type, x.original AS original, x.error AS error, COUNT(*) AS n, MAX(x.created_at) AS last FROM (${sql}) x
      GROUP BY x.kind, x.type, x.original, x.error ORDER BY n DESC, last DESC LIMIT 1000`, params)) {
      const error = redactError(errorText(r)), n = Number(r.n)
      const had = out.get(error)
      if (!had) out.set(error, { error, count: n, lastAt: r.last, types: [r.type] })
      else { had.count += n; if (r.last > had.lastAt) had.lastAt = r.last; if (!had.types.includes(r.type)) had.types.push(r.type) }
    }
    return [...out.values()].sort((a, b) => b.count - a.count || (a.lastAt < b.lastAt ? 1 : -1)).slice(0, limit)
  }
}

const toEntry = (r: Row): MessageLogEntry => ({ id: r.id, kind: r.kind, createdAt: r.created_at, organizationId: r.organization_id ?? null, organizationName: r.organization_name ?? null, projectId: r.project_id ?? null, projectName: r.project_name ?? null })
function countsOf(rows: Row[]): StatusCounts {
  const c: StatusCounts = { total: 0, sent: 0, waiting: 0, failed: 0, skipped: 0, captured: 0 }
  for (const r of rows) { const n = Number(r.n); c[r.k as MessageLogStatus] += n; c.total += n }
  return c
}
const errorText = (r: Row): string => {
  let text = typeof r.error === 'string' ? r.error : ''
  if (r.kind === 'email' && text) { try { text = String((JSON.parse(text) as { message?: unknown }).message ?? '') } catch { /* kept as it is */ } }
  return text || (r.original === 'bounced' ? 'The address bounced' : r.original === 'complained' ? 'The recipient marked it as spam' : 'No error text')
}

/** An error text without what tells messages apart or names somebody: addresses, links, phone numbers and ids. */
export function redactError(s: string): string {
  return s.replace(/\bhttps?:\/\/[^\s"'<>)]+/gi, '[link]')
    .replace(/[^\s<>"'(),;:]+@[^\s<>"'(),;:]+/g, '[address]')
    .replace(/\+?\d[\d ().-]{5,}\d/g, (x) => (x.replace(/\D/g, '').length >= (x.startsWith('+') ? 7 : 9) ? '[number]' : x))
    .replace(/\b(?=[\w-]*\d)[\w-]{20,}\b/g, '[id]')
    .replace(/\s+/g, ' ').trim().slice(0, 300)
}
