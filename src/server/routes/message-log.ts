// TES-941: the message log of the whole server (src/email/message-log.ts), for instance admins: every email and every
// channel message of the server, its organizations and its projects.
//
//   GET /v1/instance/messages         the list: filters, paging, sorting, total
//   GET /v1/instance/messages/stats   the same filters: totals, failure rate, a time series, places, types, errors
//   GET /v1/instance/messages/:id     one message: an email as the email log shows it, or a channel message
//
// Filters: organization, project, level (server | organization | project), type (email or a channel kind), status (the
// shared words), source, template, recipient, q, and the period (range, or from and to). Lists are comma-separated.
//
// What a caller sees of an email is decided by the rules of the email logs (routes/email.ts passes them in): a project's
// email follows the project log's rule for this caller and, as every email, the server log's rule for sign-in links and
// personal digests. Agents do not search or sort by recipient, and reach no organization that turned their connection off.
import type { Context } from 'hono'
import type { App } from '../context.ts'
import type { Env, Helpers, Http } from './shared.ts'
import type { Access } from '../../auth/permissions.ts'
import { SepareError, badRequest } from '../../lib/errors.ts'
import { pageInfo, readPaging } from '../../lib/paging.ts'
import { parsePeriod } from '../../activity/filters.ts'
import { SOURCES, type MessageRow } from '../../email/store.ts'
import { emailService, type EmailService } from '../../email/service.ts'
import { maskAddress } from '../../email/settings.ts'
import { MESSAGE_LEVELS, MESSAGE_LOG_SORTS, MESSAGE_LOG_STATUSES, MessageLogStore, statusOf, type MessageLogEntry, type MessageLogFilter, type StatusCounts } from '../../email/message-log.ts'
import { CHANNEL_KINDS, type Channel } from '../../channels/types.ts'
import type { Delivery } from '../../notifications/types.ts'
import { notifications } from '../../notifications/service.ts'
import { moduleEnabled } from '../../modules.ts'
import { connectionAccess } from '../../mcp/credential.ts'
import { credentialReach } from '../../agent/reach.ts'
import { agents } from '../../agent/index.ts'

type View = ReturnType<EmailService['messageView']>
type Decision = { ok: boolean; reason?: string }
export interface Reader { agent: boolean; userId: string | null }
/** The rules of the email logs (src/server/routes/email.ts). */
export interface EmailRules {
  reader(c: Context<Env>): Reader
  /** The project log's rule for the body of an email. */
  projectBody(a: Access, r: MessageRow): Decision
  /** The server log's rule: sign-in links, personal digests. */
  serverBody(who: Reader): (r: MessageRow) => Decision
  masked(view: View): View & { recipientsHidden: true }
  detail(a: Access | null, r: MessageRow, o: { message: unknown; body: Decision }): object
}

const TYPES = ['email', ...CHANNEL_KINDS.filter((k) => k !== 'email')]
const HOURLY_SPAN = 72 * 3_600_000
const TOP_PLACES = 50, TOP_ERRORS = 10

export function registerMessageLog(http: Http, app: App, h: Helpers, rules: EmailRules) {
  const log = () => new MessageLogStore(app.admin.db)
  const channelsOn = () => moduleEnabled(app, 'notifications')

  /** Organizations an agent's connection does not act in (revoked, turned off, or without admin there). */
  const unreached = (c: Context<Env>): string[] => {
    const p = c.get('principal')
    if (p.kind !== 'user') return []
    const out = new Set(p.organizationExcluded ?? [])
    const pat = p.agent?.tokenId ? agents(app).credentials.personal(p.agent.tokenId) : null
    if (pat) for (const o of credentialReach(app, p.user, pat)) if (o.status !== 'active' || (o.permissions && !o.permissions.includes('admin'))) out.add(o.id)
    return [...out]
  }

  const filterOf = (c: Context<Env>): MessageLogFilter & { period: ReturnType<typeof parsePeriod> } => {
    const q = c.req.query()
    const list = (name: string, allowed?: readonly string[]): string[] | undefined => {
      const v = q[name]?.split(',').map((s) => s.trim()).filter(Boolean)
      if (!v?.length) return undefined
      if (v.length > 50 || v.some((x) => x.length > 100)) throw badRequest(`${name} takes up to 50 values of up to 100 characters`)
      const wrong = allowed && v.find((x) => !allowed.includes(x))
      if (wrong) throw badRequest(`Unknown ${name} "${wrong}"`, { [name]: wrong, allowed }, `${name} is one or more of ${allowed.join(', ')} (comma-separated)`)
      return [...new Set(v)]
    }
    if (q.recipient && q.recipient.length > 254) throw badRequest('recipient must be an email address or a part of one (up to 254 characters)', undefined, 'For example recipient=@example.com')
    const { agent } = rules.reader(c)
    if (agent && (q.recipient || q.q?.includes('@') || q.sort === 'to')) {
      throw new SepareError(403, 'forbidden', 'Agents cannot search or sort the message log by recipient address', { hint: 'Search by subject or template, or ask an instance admin to look it up in the Studio (Server admin › Message log)' })
    }
    const period = parsePeriod(q)
    return { organizations: list('organization'), projects: list('project'), levels: list('level', MESSAGE_LEVELS) as MessageLogFilter['levels'], types: list('type', TYPES),
      status: list('status', MESSAGE_LOG_STATUSES) as MessageLogFilter['status'], sources: list('source', SOURCES), templates: list('template'), recipient: q.recipient || undefined,
      q: q.q || undefined, searchRecipients: !agent, from: period.from, to: period.to, channels: channelsOn(), withoutOrganizations: unreached(c), period }
  }
  const periodOut = (p: ReturnType<typeof parsePeriod>) => ({ from: p.from, to: p.to, range: p.label, tz: p.tz })

  // ------------------------------------------------------------------------------------------------ one row
  /** An email with this caller's rules: both must allow the body; the recipients hide as in the log it comes from. */
  const emailOf = (c: Context<Env>, r: MessageRow) => {
    const who = rules.reader(c)
    const a = r.projectId ? connectionAccess(app, c.get('principal'), r.projectId).access : null
    const project = a ? rules.projectBody(a, r) : { ok: true }
    const server = rules.serverBody(who)(r)
    const view = emailService(app).messageView(r)
    const hidden = !project.ok || (who.agent && r.sensitive)
    return { view: hidden ? rules.masked(view) : view, body: server.ok ? project : server, access: a, hidden }
  }
  const place = (e: MessageLogEntry) => ({
    level: e.projectId ? 'project' : e.organizationId ? 'organization' : 'server',
    organization: e.organizationId ? { id: e.organizationId, name: e.organizationName ?? e.organizationId } : null,
    project: e.projectId ? { id: e.projectId, name: e.projectName ?? e.projectId } : null,
  })
  const emailRow = (e: MessageLogEntry, m: View & { recipientsHidden?: true }) => ({
    id: m.id, kind: 'email' as const, type: 'email', status: statusOf('email', m.status), originalStatus: m.status, source: m.source, template: m.tag, subject: m.subject,
    to: m.to, ...(m.recipientsHidden ? { recipientsHidden: true } : {}), channel: null, rule: null, provider: m.provider, attempts: m.attempts, error: m.error, ...place(e), createdAt: m.createdAt, completedAt: m.sentAt,
  })
  /** The addresses an email channel's error names are recipients: agents see them masked. */
  const textFor = (c: Context<Env>, ch: Channel | null, s: string | null) => (s && ch?.kind === 'email' && rules.reader(c).agent ? s.replace(/[^\s<>"'(),;:]+@[^\s<>"'(),;:]+/g, (x) => maskAddress(x)) : s)
  const source = (d: Delivery) => (d.test ? 'test' : d.batchKey?.startsWith('digest:') ? 'digest' : d.batchKey?.startsWith('automation:') ? 'automation' : 'channel')
  const deliveryRow = (c: Context<Env>, e: MessageLogEntry, d: Delivery) => {
    const store = notifications(app).store
    const ch = store.channel(d.channelId)
    const rule = d.ruleId ? store.rule(d.ruleId) : null
    const error = textFor(c, ch, d.lastError)
    return {
      id: d.id, kind: 'channel' as const, type: ch?.kind ?? 'channel', status: statusOf('channel', d.status), originalStatus: d.status, source: source(d), template: null, subject: d.message.title,
      to: null, channel: { id: d.channelId, name: ch?.name ?? d.channelId, kind: ch?.kind ?? null }, rule: rule ? { id: rule.id, name: rule.name } : null, provider: null, attempts: d.attempts,
      error: error ? { message: error, ...(d.lastStatus ? { status: d.lastStatus } : {}) } : null, ...place(e), createdAt: d.createdAt, completedAt: d.completedAt,
    }
  }
  const rowOf = (c: Context<Env>, e: MessageLogEntry) => {
    if (e.kind === 'email') { const m = emailService(app).store.message(e.id); return m ? emailRow(e, emailOf(c, m).view) : null }
    const d = notifications(app).store.delivery(e.id)
    return d ? deliveryRow(c, e, d) : null
  }

  // ------------------------------------------------------------------------------------------------ the routes
  http.get('/v1/instance/messages', (c) => {
    h.instanceAdmin(c)
    c.header('Cache-Control', 'private, no-store')
    const f = filterOf(c)
    const p = readPaging(c.req.query(), { sorts: MESSAGE_LOG_SORTS, defaultSort: 'time', maxPageSize: 200 })
    const total = log().count(f)
    const messages = log().list(f, { sort: p.sort, order: p.order, offset: p.offset, limit: p.pageSize }).map((e) => rowOf(c, e)).filter((x) => x !== null)
    return c.json({ messages, ...pageInfo(p, total), period: periodOut(f.period) })
  })

  http.get('/v1/instance/messages/stats', (c) => {
    h.instanceAdmin(c)
    c.header('Cache-Control', 'private, no-store')
    const f = filterOf(c)
    const s = log()
    const span = f.from ? Date.parse(f.to ?? new Date().toISOString()) - Date.parse(f.from) : Infinity
    const unit = span <= HOURLY_SPAN ? 'hour' as const : 'day' as const
    const compare = f.period.compare
    const facet = (column: 'type' | 'source' | 'template') => s.facet(f, column).map(({ key, ...n }) => ({ [column]: key, ...n }))
    return c.json({
      period: periodOut(f.period), ...withRate(s.totals(f)),
      ...(compare ? { previous: { ...withRate(s.totals({ ...f, from: compare.from, to: compare.to })), from: compare.from, to: compare.to } } : {}),
      series: { unit, buckets: s.series(f, unit) },
      places: s.places(f, TOP_PLACES).map(({ organizationId, organizationName, projectId, projectName, lastFailedAt, ...n }) => ({ ...place({ id: '', kind: 'email', createdAt: '', organizationId, organizationName, projectId, projectName }), ...withRate(n), lastFailedAt })),
      types: facet('type'), sources: facet('source'), templates: facet('template'), errors: s.errors(f, TOP_ERRORS),
    })
  })

  http.get('/v1/instance/messages/:id', (c) => {
    h.instanceAdmin(c)
    c.header('Cache-Control', 'private, no-store')
    const id = c.req.param('id')
    const missing = () => new SepareError(404, 'not_found', 'Message not found', { hint: 'GET /v1/instance/messages lists the log (messages expire after their log\'s retention; a project in the trash is left out)' })
    const e = log().entry(id)
    if (!e || (e.organizationId && unreached(c).includes(e.organizationId)) || (e.kind === 'channel' && !channelsOn())) throw missing()
    if (e.kind === 'email') {
      const r = emailService(app).store.message(id)
      if (!r) throw missing()
      const m = emailOf(c, r)
      const base = r.projectId ? `/v1/projects/${encodeURIComponent(r.projectId)}` : '/v1/instance'
      // What the resend of that log accepts: a project's own mail with a stored body; of the server's, only a failed one.
      const again = !!r.body && (r.projectId ? !r.sensitive && r.status !== 'queued' && m.body.ok && !(r.originalTo ?? r.to).some((x) => x.includes('***')) : r.status === 'failed')
      return c.json({ entry: emailRow(e, m.view), ...rules.detail(m.access, r, { message: m.view, body: m.body }), sendAgain: again ? { method: 'POST', path: `${base}/email/messages/${encodeURIComponent(id)}/resend` } : null })
    }
    const d = notifications(app).store.delivery(id)
    if (!d) throw missing()
    const entry = deliveryRow(c, e, d)
    const ch = notifications(app).store.channel(d.channelId)
    const base = e.projectId ? `/v1/projects/${encodeURIComponent(e.projectId)}` : e.organizationId ? `/v1/organizations/${encodeURIComponent(e.organizationId)}` : '/v1/instance'
    return c.json({ entry, delivery: { ...notifications(app).deliveryView(d), lastError: textFor(c, ch, d.lastError), lastResponse: textFor(c, ch, d.lastResponse) },
      sendAgain: d.status === 'failed' || d.status === 'pending' ? { method: 'POST', path: `${base}/notification-deliveries/${encodeURIComponent(id)}/retry` } : null })
  })
}

/** The share of failed messages among those that were sent or failed (waiting, skipped and captured ones say nothing about delivery). */
function withRate(n: StatusCounts) {
  const done = n.sent + n.failed
  const { total, ...byStatus } = pick(n)
  return { total, byStatus, failureRate: done ? Math.round((n.failed / done) * 10_000) / 10_000 : null }
}
const pick = (n: StatusCounts): StatusCounts => ({ total: n.total, sent: n.sent, waiting: n.waiting, failed: n.failed, skipped: n.skipped, captured: n.captured })
