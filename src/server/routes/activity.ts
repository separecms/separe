// 0.34 (N1, TES-365): the activity log API (docs/guides/activity.md).
// Three levels with the same routes under their base:
//   /v1/projects/:pid/activity        activity:read (admins; roles can grant it). Dataset-scoped readers see their
//                                     datasets; private datasets only for their readers; type-scoped roles their types.
//   /v1/organizations/:oid/activity   organization administrators (the organization's events and its projects')
//   /v1/instance/activity                      instance admins (everything)
//   GET  …                  list: filters (0.32 grammar), period, paging (page, pageSize, total, sort), after=<cursor>
//                           tails, archive=<YYYY-MM> searches an archived month (streams the file, read-only)
//   GET  …/facets           counts per dimension value (?dim= for one, up to 100 values)
//   GET  …/live             Server-Sent Events: welcome, activity (new or coalesced events), ping, goaway, reconnect
//   GET  …/export           csv | ndjson | json, every matching event, streamed (recorded as activity.exported)
//   GET  …/archives         archived months (month, events, bytes, checksum, backup copies)
//   GET  …/archives/:month  download a month's file (?scope= at the organization and instance level; recorded)
//   POST …/archive/run      run the archive job now (project admins for their project; instance admins for all)
//   GET  …/settings         retention and archive settings, and where archives are copied; PUT changes them (admins)
//   GET  …/:id              one event with links to the document, the revision diff and the request
//   GET  /v1/projects/:pid/activity/documents/:id?dataset=   per-document activity for readers of the document (editors)
import type { Context } from 'hono'
import { effectiveClientDetails } from '../../client-details/settings.ts' // TES-823: the IP policy
import { createGzip } from 'node:zlib'
import { createReadStream } from 'node:fs'
import { Readable } from 'node:stream'
import { createInterface } from 'node:readline'
import { createGunzip } from 'node:zlib'
import type { App } from '../context.ts'
import { SepareError, badRequest, documentNotFound } from '../../lib/errors.ts'
import { can, isSuperadmin, principalKey, type Access, type Principal } from '../../auth/permissions.ts'
import { privateTypes } from '../../content/visibility.ts'
import { csvLine } from '../../lib/csv.ts'
import { parsePaging, pageOut } from '../../analytics/filters.ts'
import { orgCaller, limitedToProjects, callerProjectIds } from '../../organizations/access.ts'
import { connectionAccess } from '../../mcp/credential.ts' // TES-718
import { ACTIVITY_SORTS, cursorOf, dimsOut, eventMatches, parseActivityDims, parseCursor, parsePeriod, type ActivityDims, type ActivityPeriod, type ActivitySort } from '../../activity/filters.ts'
import { hiddenFieldNames } from '../../content/private-fields.ts'
import { narrowEvent, narrowsTypes, type ActivityScope } from '../../activity/store.ts'
import type { ActivityEvent } from '../../activity/types.ts'
import { ACTIVITY_LIVE, type ActivitySubscriber } from '../../activity/live.ts'
import { MONTH_RE, archiveFile, archiveTargets, archivesFor, runActivityArchive, scopeMatches, searchArchive } from '../../activity/archive.ts'
import { ACTIVITY_DEFAULTS, INSTANCE_ACTIVITY_DEFAULTS, effectiveActivity, instanceActivitySettings, normalizeActivitySettings, setInstanceActivitySettings, storedInstanceActivitySettings } from '../../activity/settings.ts'
import { LOGGING_LIMIT_DEFAULTS, loggingLimits, normalizeLoggingLimits, setLoggingLimits, storedLoggingLimits } from '../../activity/limits.ts' // TES-485
import { analytics } from '../../analytics/index.ts'
import type { Env, Http, Helpers } from './shared.ts'
import { principalRecheck, sseStream } from '../sse.ts'
import { guardRetention } from './retention.ts' // TES-517 (B14)
import { clientDetailsOf } from '../../client-details/record.ts' // TES-700
import { agents } from '../../agent/index.ts' // 0.121 (H): the credential behind an agent event

type Level = 'project' | 'organization' | 'instance'
interface Reader {
  level: Level
  scope: ActivityScope
  pid: string | null
  oid: string | null
  /** May change the settings and run the archive job (project admin, organization administrator, instance admin). */
  manage: boolean
  /** The reader sees a narrowed view (dataset, private dataset or type scope): raw archive files are filtered for them. */
  narrowed: boolean
  principal: Principal
  /** People's email addresses are shown (as on the members list: people, and API tokens with admin). */
  emails: boolean
  /** Client IPs and user agents are shown: readers of the log (activity:read), not every reader of one document. */
  network: boolean
  /** TES-714: the organization's projects a reader limited to some projects sees (an agent credential); null = no limit. */
  projects?: string[] | null
  /** TES-819: content changes only (?view=content, readers of the content without activity:read). */
  contentOnly?: boolean
}

const FORMATS: Record<string, { type: string; ext: string }> = { csv: { type: 'text/csv; charset=utf-8', ext: 'csv' }, ndjson: { type: 'application/x-ndjson', ext: 'ndjson' }, json: { type: 'application/json', ext: 'json' } }
const ACTIVITY_CSV_COLUMNS = ['id', 'ts', 'firstTs', 'count', 'projectId', 'organizationId', 'dataset', 'category', 'action', 'outcome', 'via', 'client', 'requestId',
  'actorKind', 'actorId', 'actorLabel', 'onBehalfOfId', 'onBehalfOfName', 'targetType', 'targetId', 'targetLabel', 'docType', 'revision', 'summary', 'changes', 'documents', 'ip', 'userAgent', 'browser', 'os', 'device', 'country', 'details']
const FACETS: { name: string; col: string; label?: string; people?: boolean; levels?: Level[] }[] = [
  { name: 'category', col: 'category' }, { name: 'action', col: 'action' }, { name: 'via', col: 'via' }, { name: 'outcome', col: 'outcome' }, { name: 'actorKind', col: 'actor_kind' },
  { name: 'actor', col: 'actor_id', label: 'actor_label', people: true }, /* TES-716: and the people agents acted for */ { name: 'client', col: 'client' }, { name: 'dataset', col: 'dataset' }, { name: 'docType', col: 'doc_type' }, { name: 'targetType', col: 'target_type' },
  { name: 'project', col: 'project_id', levels: ['organization', 'instance'] }, { name: 'organization', col: 'organization_id', levels: ['instance'] },
  { name: 'ip', col: 'ip' }, // TES-485: readers of the log only (network); the per-document route has no facets
]

const enc = new TextEncoder()
const keyOf = (p: Principal): string => principalKey(p) ?? 'anonymous'

/** One event as CSV columns (details and documents as JSON; changes space-separated). */
function csvRow(e: ActivityEvent): Record<string, unknown> {
  const { documents, ...rest } = (e.details ?? {}) as Record<string, unknown>
  return {
    id: e.id, ts: e.ts, firstTs: e.firstTs, count: e.count, projectId: e.projectId, organizationId: e.organizationId, dataset: e.dataset, category: e.category, action: e.action,
    outcome: e.outcome, via: e.via, client: e.client, requestId: e.requestId, actorKind: e.actor.kind, actorId: e.actor.id, actorLabel: e.actor.label, onBehalfOfId: e.actor.onBehalfOf?.id ?? '', onBehalfOfName: e.actor.onBehalfOf?.name ?? '', targetType: e.target.type,
    targetId: e.target.id, targetLabel: e.target.label, docType: e.docType, revision: e.revision, summary: e.summary, changes: e.changes?.join(' ') ?? '',
    documents: documents ? JSON.stringify(documents) : '', ip: e.ip, userAgent: e.userAgent,
    // TES-700: client details (device and country of an entry made in a request), while they are kept.
    browser: e.clientDetails?.browser ?? '', os: e.clientDetails?.os ?? '', device: e.clientDetails?.device ?? '', country: e.clientDetails?.country ?? '',
    details: Object.keys(rest).length ? JSON.stringify(rest) : '',
  }
}

/** Sort events in memory (archive search) like the database does. */
function sortEvents(list: ActivityEvent[], sort: ActivitySort, order: 'asc' | 'desc'): ActivityEvent[] {
  const key = (e: ActivityEvent): string | number => sort === 'action' ? e.action : sort === 'actor' ? (e.actor.label ?? '').toLowerCase() : sort === 'category' ? e.category : sort === 'count' ? e.count : e.ts
  const dir = order === 'asc' ? 1 : -1
  return [...list].sort((a, b) => { const x = key(a), y = key(b); const c = x < y ? -1 : x > y ? 1 : a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : a.id < b.id ? -1 : 1; return c * dir })
}

/** An email address inside a stored label or detail. */
const EMAIL_IN = /[^\s@()<>"',;:]+@[^\s@()<>"',;:]+\.[^\s@()<>"',;:]+/
const EMAILS = new RegExp(EMAIL_IN.source, 'g')

/**
 * TES-450 (R3): a deep copy of a stored value with every email address replaced by the person's name (or "Member", or
 * "(email hidden)" for an address without an account). For readers who may not see member emails (API tokens without
 * admin), as on GET …/members.
 */
function hideEmails(app: App): (v: unknown) => unknown {
  const names = new Map<string, string>()
  const nameFor = (email: string) => {
    const key = email.toLowerCase()
    if (!names.has(key)) { const u = app.admin.userByEmail(key); names.set(key, u ? (u.name && !EMAIL_IN.test(u.name) ? u.name : 'Member') : '(email hidden)') }
    return names.get(key)!
  }
  const walk = (v: unknown, depth: number): unknown => {
    if (typeof v === 'string') return v.includes('@') ? v.replace(EMAILS, nameFor) : v
    if (depth > 6 || !v || typeof v !== 'object') return v
    if (Array.isArray(v)) return v.map((x) => walk(x, depth + 1))
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, depth + 1)]))
  }
  return (v) => walk(v, 0)
}

export function registerActivity(http: Http, app: App, h: Helpers) {
  const log = () => app.activity
  const store = () => app.activity.store
  /**
   * People by their current name, with the email next to it (events store the label at the time; a user may rename).
   * Readers that may not see member emails (API tokens without admin, like GET …/members) get names only.
   */
  const people = (rd: Pick<Reader, 'emails' | 'network'>, events: ActivityEvent[]): ActivityEvent[] => withClient(rd, events.map(personFilter(rd)))
  /**
   * TES-700: the device and country client details recorded for each event (readers of the log, like the
   * IP address and the user agent). The entries keep no address of their own: the event's ip is the activity log's.
   */
  const withClient = (rd: Pick<Reader, 'network'>, events: ActivityEvent[]): ActivityEvent[] => {
    if (!rd.network || !events.length) return events
    const found = clientDetailsOf(app, 'activity', events.map((e) => e.id), { withIp: false })
    return found.size ? events.map((e) => (found.has(e.id) ? { ...e, clientDetails: found.get(e.id)! } : e)) : events
  }
  /** One reader's filter for single events (streams: export, live, archive downloads), with its own user cache. */
  function personFilter(rd: Pick<Reader, 'emails' | 'network'>): (e: ActivityEvent) => ActivityEvent {
    const seen = new Map<string, { name: string; email: string } | null>()
    const look = (id: string) => { if (!seen.has(id)) { const u = app.admin.userById(id); seen.set(id, u ? { name: u.name, email: u.email } : null) } return seen.get(id) }
    // TES-450 (R3): a name that is itself an address is not a name for readers without emails.
    const nameOf = (u: { name: string } | null | undefined) => (u?.name && !EMAIL_IN.test(u.name) ? u.name : null)
    const hide = hideEmails(app)
    /**
     * 0.121 (H): the person an agent acted for, by their current name (the stored one when the account is gone, then
     * `removed`), with the email for readers who see member emails. Events recorded before behalf_user_id existed
     * name the person by their address (details.user of an MCP call).
     */
    const behalf = (e: ActivityEvent): ActivityEvent => {
      let b = e.actor.onBehalfOf ?? null
      if (!b && (e.actor.kind === 'agent' || e.actor.kind === 'token') && typeof e.details?.user === 'string') {
        const u = app.admin.userByEmail(e.details.user.toLowerCase())
        if (u) b = { id: u.id, name: null }
      }
      if (!b) return e
      const u = look(b.id)
      const stored = b.name && (rd.emails || !EMAIL_IN.test(b.name)) ? b.name : null
      const name = u ? (rd.emails ? u.name || u.email : nameOf(u) || 'Member') : stored ?? 'Former member'
      return { ...e, actor: { ...e.actor, onBehalfOf: { id: b.id, name, ...(rd.emails && u ? { email: u.email } : {}), ...(u ? {} : { removed: true }) } } }
    }
    return function one(e: ActivityEvent): ActivityEvent {
      e = behalf(e)
      if (!rd.network) e = { ...e, ip: null, userAgent: null }
      // TES-450 (R3): stored labels and details can hold addresses (invitations, members, agents acting for a person).
      if (!rd.emails) e = { ...e, summary: hide(e.summary) as string, target: { ...e.target, label: hide(e.target.label) as string | null }, details: hide(e.details) as ActivityEvent['details'],
        actor: e.actor.kind === 'user' ? e.actor : { ...e.actor, label: hide(e.actor.label) as string | null } }
      if (e.actor.kind !== 'user' || !e.actor.id) return e
      const u = look(e.actor.id)
      // TES-485/TES-493: an administrator acting as another person reads "<admin> as <person>".
      const as = e.actor.as ? (() => { const p = look(e.actor.as!.id); const label = rd.emails ? p?.name || p?.email || e.actor.as!.label : nameOf(p) || (e.actor.as!.label?.includes('@') ? 'Member' : e.actor.as!.label); return { id: e.actor.as!.id, label: label ?? null } })() : null
      const withAs = (label: string | null) => (as ? `${label} as ${as.label}` : label)
      if (rd.emails) return u ? { ...e, actor: { ...e.actor, label: withAs(u.name || u.email), email: u.email, ...(as ? { as } : {}) } } : e
      const label = nameOf(u) || (e.actor.label?.includes('@') ? (u ? 'Member' : 'Former member') : e.actor.label)
      const { email: _e, ...actor } = e.actor as ActivityEvent['actor'] & { email?: string }
      return { ...e, actor: { ...actor, label: as ? withAs(nameOf(u) || 'Member') : label, ...(as ? { as } : {}) } }
    }
  }
  /**
   * 0.121 (H): which credential an agent or token event used, and whether it still exists (the detail only): a personal
   * access token or an OAuth connection (pat_…), a one-project OAuth grant or a project token (tok_…), an organization
   * token (otk_…) or an instance token (itk_…).
   */
  const credentialOf = (e: ActivityEvent): ActivityEvent['actor']['credential'] => {
    const id = e.actor.id
    if (!id) return null
    if (id.startsWith('pat_')) { const c = agents(app).credentials.personal(id); return { type: c ? (c.kind === 'oauth' ? 'oauth_connection' : 'personal_token') : 'personal', exists: !!c } }
    if (id.startsWith('tok_')) {
      const t = e.projectId ? app.admin.tokens(e.projectId).find((x) => x.id === id) : undefined
      return { type: e.actor.onBehalfOf || agents(app).oauth.clientNameForToken(id) ? 'oauth_grant' : 'project_token', exists: !!t }
    }
    if (id.startsWith('otk_')) return { type: 'organization_token' }
    if (id.startsWith('itk_')) return { type: 'instance_token' }
    return null
  }
  /** As on GET …/members: people see member emails; API tokens only with admin. */
  const showsEmails = (a: Access) => a.principal.kind !== 'token' || can(a, 'admin')
  /** TES-716: a person's current name (their email when they have none, for readers who see emails), as the events read. */
  const personName = (rd: Pick<Reader, 'emails'>, id: string): string => {
    const u = app.admin.userById(id)
    if (!u) return 'Former member'
    return rd.emails ? u.name || u.email : u.name && !EMAIL_IN.test(u.name) ? u.name : 'Member'
  }

  /** TES-371: the person who created the API token behind an event (recorded with the event; else the token, if it still exists). */
  const tokenOwner = (rd: Pick<Reader, 'emails'>, e: ActivityEvent): ActivityEvent => {
    if (e.actor.kind !== 'token' && e.actor.kind !== 'agent') return e
    e = { ...e, actor: { ...e.actor, credential: credentialOf(e) } }
    // 0.121 (H): organization and instance tokens too (the recorder keeps the creator of all three kinds).
    if (!e.actor.id?.startsWith('tok_') && typeof e.details?.tokenCreatedBy !== 'string') return e
    let uid = typeof e.details?.tokenCreatedBy === 'string' ? e.details.tokenCreatedBy : null
    if (!uid && e.projectId) uid = app.admin.tokens(e.projectId).find((t) => t.id === e.actor.id)?.createdBy ?? null
    if (!uid) return e
    const u = app.admin.userById(uid)
    return { ...e, actor: { ...e.actor, createdBy: { id: uid, name: u?.name || null, email: rd.emails ? u?.email ?? null : null } } }
  }

  /**
   * C15: the reader's type scope as the log's filters, from the one read rule: the types it reads (null = every type)
   * and the types that can hold private documents whose private content it may not read (WS-S TES-217 R-01).
   */
  const typeScope = (a: Access): Pick<ActivityScope, 'types' | 'hiddenTypes' | 'hiddenDocs' | 'privateFields'> => {
    const ctx = { access: a, project: app.project(a.projectId) }
    return { types: app.content.readableTypes(ctx), hiddenTypes: [...privateTypes(app.schemas.get(a.projectId))].filter((t) => !app.content.canReadType(ctx, t, 'private')),
      ...hiddenDocsOf(a), privateFields: hiddenFieldNames(a, a.datasets ?? app.admin.datasets(a.projectId).map((d) => d.name), app.schemas.get(a.projectId)) }
  }
  /** TES-556: the restricted documents the reader is not invited to, as they are now (cached per generation and rows). */
  const hiddenDocsOf = (a: Access): Pick<ActivityScope, 'hiddenDocs'> => {
    const hidden = app.content.hiddenByDataset({ access: a, project: app.project(a.projectId) })
    return { hiddenDocs: hidden.size ? Object.fromEntries([...hidden].map(([n, ids]) => [n, [...ids]])) : undefined }
  }
  /** Events as this reader may see them: bulk events without the documents outside its type scope (narrowEvent). */
  const seen = (rd: Reader, events: ActivityEvent[]): ActivityEvent[] => (narrowsTypes(rd.scope) ? events.map((e) => narrowEvent(e, rd.scope)) : events)

  /** Private datasets of a project the reader may not read. */
  const hiddenDatasets = (a: Access): string[] => app.admin.datasets(a.projectId).filter((d) => d.visibility === 'private' && !can(a, 'content:read', d.name)).map((d) => d.name)

  const reader = (c: Context<Env>, level: Level): Reader => {
    const principal = c.get('principal')
    if (level === 'project') {
      const a = h.levelCaller(c, level, { project: 'activity:read' }).access!
      const hidden = hiddenDatasets(a)
      const types = typeScope(a)
      const scope: ActivityScope = { projectId: a.projectId, datasets: a.datasets, hiddenDatasets: hidden, ...types }
      return { level, scope, pid: a.projectId, oid: null, manage: can(a, 'admin'), narrowed: !!a.datasets || hidden.length > 0 || narrowsTypes(types), principal, emails: showsEmails(a), network: true }
    }
    if (level === 'organization') {
      const caller = h.levelCaller(c, level, { limited: true }).org!
      // 0.121: an agent credential without admin (read-only in organizations) reads no project's log (activity:read is
      // admin's), so it does not read the organization's log of every project either.
      if (caller.readOnly) throw new SepareError(403, 'forbidden', 'This agent credential cannot read the organization\'s activity log: its permissions do not include admin', { details: { required: 'admin' },
        hint: 'Ask the person to connect with admin for this organization (Account › Connections), or use an organization token; a project\'s log needs activity:read there' })
      // TES-714: a credential limited to some projects reads those projects' events only (not the organization's own
      // events, which may name the others), and cannot change the organization's settings.
      const limit = caller.projects
      // TES-718: a connection with a dataset or type scope in a project does not read that project's events here (this
      // log cannot filter by each project's scope); the project's own log applies the scope.
      const scoped = callerProjectIds(app, caller).filter((pid) => connectionAccess(app, principal, pid).narrowed)
      return { level, scope: { organizationId: caller.organization.id, ...(limit ? { projectIds: limit } : {}), ...(scoped.length ? { excludeProjects: scoped } : {}) }, pid: null, oid: caller.organization.id, manage: !caller.readOnly && !limit,
        narrowed: !!limit || scoped.length > 0, principal, emails: true, network: true, projects: limit }
    }
    h.levelCaller(c, level)
    return { level, scope: {}, pid: null, oid: null, manage: true, narrowed: false, principal, emails: true, network: true }
  }

  /**
   * TES-819: ?view=content on a project's list: the content changes the reader may read, for every reader of the
   * content (content:read; activity:read is not needed). Content events only, within the reader's datasets, types and
   * restricted documents; names instead of emails and no IP addresses unless the reader also has activity:read. The
   * Recent activity section of a digest reads it for editors.
   */
  const contentReader = (c: Context<Env>): Reader => {
    const a = h.access(c, c.req.param('pid')!)
    h.need(a, 'content:read')
    const scope: ActivityScope = { projectId: a.projectId, datasets: a.datasets, hiddenDatasets: hiddenDatasets(a), ...typeScope(a) }
    return { level: 'project', scope, pid: a.projectId, oid: null, manage: false, narrowed: true, principal: c.get('principal'), emails: showsEmails(a) && can(a, 'activity:read'), network: can(a, 'activity:read'), contentOnly: true }
  }
  const listReader = (c: Context<Env>, level: Level): Reader => {
    const view = c.req.query('view')
    if (view === undefined || view === '') return reader(c, level)
    if (view !== 'content' || level !== 'project') throw badRequest('view must be "content" (a project\'s log)', { view }, 'view=content lists the content changes you may read (content:read); leave it out for the whole log (activity:read)')
    return contentReader(c)
  }

  /** Archived months of the reader's level; TES-714: a limited reader only its projects' files. */
  const archiveRows = (rd: Reader, month?: string) => {
    const rows = archivesFor(app, { projectId: rd.pid ?? undefined, organizationId: rd.oid ?? undefined }, month)
    const excluded = rd.scope.excludeProjects ?? [] // TES-718
    const kept = excluded.length ? rows.filter((r) => !r.projectId || !excluded.includes(r.projectId)) : rows
    return rd.projects ? kept.filter((r) => !!r.projectId && rd.projects!.includes(r.projectId)) : kept
  }

  const periodOut = (p: ActivityPeriod) => ({ from: p.from, to: p.to, range: p.label, tz: p.tz, ...(p.compare ? { compare: p.compare } : {}) })

  // ---------------------------------------------------------------------------------------------- list
  /** TES-485: readers who do not see IP addresses cannot filter by them either (no guessing an address by filtering). */
  const dimsOf = (q: Record<string, string>, rd: Reader): ActivityDims => {
    const dims = parseActivityDims(q, { level: rd.level })
    emailSearch(q, rd)
    if (!rd.network && dims.ip) throw new SepareError(403, 'forbidden', 'Filtering by IP address needs activity:read', { details: { required: 'activity:read' }, hint: 'A document\'s activity leaves IP addresses out; read the project activity (GET /v1/projects/:pid/activity) with activity:read' })
    return dims
  }
  /** TES-450 (R3): readers without emails cannot search labels for an address either (no confirming an address by filtering). */
  const emailSearch = (q: Record<string, string>, rd: Pick<Reader, 'emails'>) => {
    if (rd.emails || !Object.entries(q).some(([k, v]) => (k === 'q' || k === 'not.q') && v.includes('@'))) return
    throw new SepareError(403, 'forbidden', 'Searching the activity log for an email address needs admin', { details: { required: 'admin' }, hint: 'Filter by the person\'s id (actor=<user id>), or read the log as a project admin' })
  }
  /** 0.121 (H): ?group=request (one row per request) or none; not with after (tailing) or archive. */
  const groupOf = (q: Record<string, string>): boolean => {
    if (!q.group) return false
    if (q.group !== 'request') throw badRequest('group must be "request"', { group: q.group }, 'group=request shows one row per request, its other events in `folded`; leave it out for every event on its own row')
    return true
  }
  const list = async (c: Context<Env>, rd: Reader) => {
    const q = c.req.query()
    const scope = rd.scope
    const dims = dimsOf(q, rd)
    if (rd.contentOnly) {
      if (q.archive) throw badRequest('view=content reads the live log only', undefined, 'Archived months need activity:read (GET …/activity?archive=YYYY-MM)')
      if (dims.category && (dims.category.not.includes('content') || dims.category.in.some((v) => v !== 'content'))) throw badRequest('view=content lists content events only', { category: q.category }, 'Leave category out, or use category=content')
      dims.category = { in: ['content'], not: [] }
    }
    const period = parsePeriod(q)
    const filters = dimsOut(dims)
    if (q.after !== undefined && q.archive) throw badRequest('after and archive cannot be combined', undefined, 'Tail the live log with after, or search an archived month with archive')
    if (q.group && (q.after !== undefined || q.archive)) throw badRequest('group cannot be combined with after or archive', undefined, 'Group the live log\'s pages; tailing (after) and archive searches list every event on its own row')
    if (q.after !== undefined) {
      const after = parseCursor(q.after) ?? { ts: new Date(0).toISOString(), id: '' }
      const pageSize = Math.min(500, Math.max(1, Number(q.pageSize ?? 100) || 100))
      const events = store().tail(scope, dims, period, after, pageSize)
      return c.json({ events: people(rd, seen(rd, events)), cursor: events.length ? cursorOf(events[events.length - 1]) : cursorOf(after), more: events.length === pageSize, filters, period: periodOut(period) })
    }
    const p = parsePaging(q, { sorts: ACTIVITY_SORTS, sort: 'time' })
    if (q.archive) {
      if (!MONTH_RE.test(q.archive)) throw badRequest('archive must be a month (YYYY-MM)', { archive: q.archive }, 'List the archived months with GET …/activity/archives')
      const files = archiveRows(rd, q.archive)
      if (!files.length) throw new SepareError(404, 'archive_not_found', `No archived activity for ${q.archive}`, { hint: 'List the archived months with GET …/activity/archives; recent months are still in the live log' })
      const r = await searchArchive(app, files, scope, dims, period)
      const sorted = sortEvents(r.events, p.sort as ActivitySort, p.order)
      return c.json({ events: people(rd, seen(rd, sorted.slice(p.offset, p.offset + p.pageSize))), ...pageOut(p, sorted.length), filters, period: periodOut(period),
        archive: { month: q.archive, files: files.map((f) => f.file), scanned: r.scanned, truncated: r.truncated } })
    }
    // 0.121 (H): group=request shows one row per request, the request's other events in `folded`.
    const grouped = groupOf(q)
    const page = grouped ? store().pageByRequest(scope, dims, period, { offset: p.offset, pageSize: p.pageSize, sort: p.sort as ActivitySort, order: p.order })
      : store().page(scope, dims, period, { offset: p.offset, pageSize: p.pageSize, sort: p.sort as ActivitySort, order: p.order })
    const newest = p.sort === 'time' && p.order === 'desc' && p.page === 1 && !grouped ? page.events[0] : store().newest(scope, dims, period)
    const compare = period.compare ? { ...period.compare, total: store().count(scope, dims, period.compare) } : undefined
    const events = people(rd, seen(rd, page.events)).map((e) => { const f = (e as { folded?: ActivityEvent[] }).folded; return f ? { ...e, folded: people(rd, seen(rd, f)) } : e })
    return c.json({ events, ...pageOut(p, page.total), filters, period: periodOut(period), ...(compare ? { compare } : {}), cursor: newest ? cursorOf(newest) : null, ...(grouped ? { group: 'request' } : {}) })
  }

  // ---------------------------------------------------------------------------------------------- detail
  const detail = (c: Context<Env>, rd: Reader) => {
    const e = store().get(c.req.param('id')!)
    if (!e || !scopeMatches(e, rd.scope)) throw new SepareError(404, 'not_found', `Activity event ${c.req.param('id')} not found`, { hint: 'It may be outside your scope, or archived (search archived months with archive=YYYY-MM)' })
    const pid = e.projectId
    const doc = pid && e.dataset && e.target.type === 'document' && e.target.id ? e.target.id : null
    const links: Record<string, unknown> = {}
    if (doc && pid) {
      const ds = app.admin.dataset(pid, e.dataset!)
      const raw = ds ? app.store.load(ds) : null
      links.document = { id: doc, dataset: e.dataset, type: e.docType, exists: !!raw && (raw.has(doc) || raw.has(`drafts.${doc}`)), api: `/p/${pid}/v1/data/doc/${e.dataset}/${doc}` }
      if (e.revision) links.revision = { id: e.revision, api: `/p/${pid}/v1/data/history/${e.dataset}/documents/${doc}?revision=${encodeURIComponent(e.revision)}` }
    }
    if (e.requestId) links.request = { requestId: e.requestId, api: pid ? `/v1/projects/${pid}/analytics/requests?requestId=${encodeURIComponent(e.requestId)}` : `/v1/instance/analytics/requests?requestId=${encodeURIComponent(e.requestId)}` }
    return c.json({ event: tokenOwner(rd, people(rd, seen(rd, [e]))[0]), links })
  }

  // ---------------------------------------------------------------------------------------------- facets
  const facets = (c: Context<Env>, rd: Reader) => {
    const q = c.req.query()
    const dims = dimsOf(q, rd)
    const period = parsePeriod(q)
    let names = FACETS.filter((f) => !f.levels || f.levels.includes(rd.level))
    if (q.dim) {
      names = names.filter((f) => f.name === q.dim)
      if (!names.length) throw badRequest(`Unknown facet "${q.dim}"`, { dim: q.dim }, `Facets: ${FACETS.filter((f) => !f.levels || f.levels.includes(rd.level)).map((f) => f.name).join(', ')}`)
    }
    const limit = Math.min(100, Math.max(1, Number(q.limit ?? (q.dim ? 100 : 20)) || 20))
    const { facets: counts, total } = store().facets(rd.scope, dims, period, names, limit) // TES-508: one pass, the total included
    // TES-716: a person only agents acted for has no label of their own in the log: their current name.
    // TES-716: a person reads by their current name, as in the list ("for Jan Horecny"); a removed account keeps the
    // label its events recorded.
    if (counts.actor) counts.actor = counts.actor.map((f) => (f.kind !== 'user' || !f.value || (f.label && !app.admin.userById(f.value)) ? f : { ...f, label: personName(rd, f.value) }))
    if (!rd.emails && counts.actor) { const hide = hideEmails(app); counts.actor = counts.actor.map((f) => ({ ...f, label: hide(f.label) as string | null })) } // TES-450 (R3)
    return c.json({ facets: counts, total, filters: dimsOut(dims), period: periodOut(period) })
  }

  // ---------------------------------------------------------------------------------------------- export
  const recordExport = (rd: Reader, details: Record<string, unknown>) => {
    log().record({ action: 'activity.exported', category: 'data', projectId: rd.pid, organizationId: rd.oid ?? undefined, actor: rd.principal,
      target: { type: 'activity', id: rd.pid ?? rd.oid ?? 'instance' }, details })
  }
  /** TES-485: the instance may forbid exports and archive downloads (activity.exports); its admins always may. */
  const exportsAllowed = (rd: Reader) => {
    if (rd.level === 'instance' || loggingLimits(app.admin.db).activity.exports) return
    throw new SepareError(403, 'activity_export_disabled', 'Exporting the activity log is turned off on this server', { hint: 'Read the events in the Studio or with GET …/activity; an instance administrator can allow exports in Server admin › Activity › Limits (activity.exports)' })
  }
  const exportResponse = async (c: Context<Env>, rd: Reader) => {
    exportsAllowed(rd)
    const q = c.req.query()
    const format = q.format || 'csv'
    const f = FORMATS[format]
    if (!f) throw new SepareError(400, 'bad_request', 'format must be csv, ndjson or json', { details: { format }, hint: 'csv opens in a spreadsheet; ndjson streams one event per line (the archive format); json is { filters, period, generatedAt, events }' })
    const dims = dimsOf(q, rd)
    const period = parsePeriod(q)
    let items: Iterable<ActivityEvent>
    let rows: number
    if (q.archive) {
      if (!MONTH_RE.test(q.archive)) throw badRequest('archive must be a month (YYYY-MM)', { archive: q.archive })
      const files = archiveRows(rd, q.archive)
      if (!files.length) throw new SepareError(404, 'archive_not_found', `No archived activity for ${q.archive}`, { hint: 'List the archived months with GET …/activity/archives' })
      const r = await searchArchive(app, files, rd.scope, dims, period, 1_000_000)
      items = r.events; rows = r.events.length
    } else {
      rows = store().count(rd.scope, dims, period)
      items = store().iterate(rd.scope, dims, period)
    }
    recordExport(rd, { format, rows, filters: dimsOut(dims), period: periodOut(period), ...(q.archive ? { archiveSearch: q.archive } : {}) })
    const meta = { filters: dimsOut(dims), period: periodOut(period), generatedAt: new Date().toISOString() }
    const it = items[Symbol.iterator]()
    const person = rd.emails ? null : personFilter(rd) // TES-450 (R3): names, not stored addresses
    const out = (e: ActivityEvent) => (person ? person(narrowEvent(e, rd.scope)) : narrowEvent(e, rd.scope))
    let first = true, done = false
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (done) return
        let chunk = ''
        if (first && format === 'json') chunk += `{"filters":${JSON.stringify(meta.filters)},"period":${JSON.stringify(meta.period)},"generatedAt":${JSON.stringify(meta.generatedAt)},"total":${rows},"events":[`
        if (first && format === 'csv') chunk += csvLine(ACTIVITY_CSV_COLUMNS, Object.fromEntries(ACTIVITY_CSV_COLUMNS.map((k) => [k, k])))
        const batch: ActivityEvent[] = []
        for (let i = 0; i < 500; i++) {
          const n = it.next()
          if (n.done) { done = true; break }
          batch.push(out(n.value))
        }
        for (const e of withClient(rd, batch)) { // TES-700: the client details of each batch
          if (format === 'csv') chunk += csvLine(ACTIVITY_CSV_COLUMNS, csvRow(e), { formulaSafe: true })
          else if (format === 'ndjson') chunk += JSON.stringify(e) + '\n'
          else chunk += (first ? '' : ',') + JSON.stringify(e)
          first = false
        }
        if (done && format === 'json') chunk += ']}'
        if (chunk) controller.enqueue(enc.encode(chunk))
        if (done) controller.close()
      },
      cancel() { done = true; try { it.return?.() } catch { /* closed */ } },
    })
    const name = `separe-activity-${rd.pid ?? rd.oid ?? 'instance'}-${new Date().toISOString().slice(0, 16).replace(/[:]/g, '').replace('T', '-')}${q.archive ? `-archive-${q.archive}` : ''}.${f.ext}`
    return new Response(stream, { status: 200, headers: { 'content-type': f.type, 'content-disposition': `attachment; filename="${name}"`, 'cache-control': 'no-store', 'x-activity-total': String(rows) } })
  }

  // ---------------------------------------------------------------------------------------------- archives
  const archiveOut = (base: string) => (a: ReturnType<typeof archivesFor>[number]) => ({
    scope: a.scope, month: a.month, projectId: a.projectId, organizationId: a.organizationId, file: a.file, events: a.events, bytes: a.bytes, sha256: a.sha256,
    targets: a.targets, createdAt: a.createdAt, updatedAt: a.updatedAt, download: `${base}/archives/${a.month}${a.scope !== (a.projectId ?? '') ? `?scope=${encodeURIComponent(a.scope)}` : ''}`,
  })
  const settingsOf = (rd: Reader) => {
    const lim = loggingLimits(app.admin.db)
    if (rd.level === 'project') return effectiveActivity(app.project(rd.pid!).settings.activity, lim)
    if (rd.level === 'organization') return effectiveActivity((app.identity.orgs.get(rd.oid!)?.settings as { activity?: object } | undefined)?.activity, lim)
    return instanceActivitySettings(app.admin.db, lim)
  }
  /** What this level stored (unset keys take the defaults). */
  const storedOf = (rd: Reader): object => {
    if (rd.level === 'project') return app.project(rd.pid!).settings.activity ?? {}
    if (rd.level === 'organization') return (app.identity.orgs.get(rd.oid!)?.settings as { activity?: object } | undefined)?.activity ?? {}
    return storedInstanceActivitySettings(app.admin.db)
  }
  const archives = (c: Context<Env>, rd: Reader, base: string) => {
    const rows = archiveRows(rd)
    return c.json({ archives: rows.map(archiveOut(base)), settings: settingsOf(rd), filtered: rd.narrowed || !rd.emails })
  }
  const download = async (c: Context<Env>, rd: Reader) => {
    exportsAllowed(rd)
    const month = c.req.param('month')!
    if (!MONTH_RE.test(month)) throw badRequest('month must be YYYY-MM', { month })
    const rows = archiveRows(rd, month)
    const wanted = c.req.query('scope') ?? (rd.level === 'project' ? rd.pid! : rd.level === 'organization' ? rd.oid! : 'instance')
    const row = rows.find((r) => r.scope === wanted)
    if (!row) throw new SepareError(404, 'archive_not_found', `No archived activity for ${month}${rows.length ? ` in scope ${wanted}` : ''}`, { details: { scopes: rows.map((r) => r.scope) }, hint: rows.length ? `Pass scope=${rows.map((r) => r.scope).join(' or scope=')}` : 'List the archived months with GET …/activity/archives' })
    const file = archiveFile(app, row)
    recordExport(rd, { archive: month, scope: row.scope, events: row.events, sha256: row.sha256, filtered: rd.narrowed || !rd.emails })
    let body: ReadableStream<Uint8Array>
    const filtered = rd.narrowed || !rd.emails // TES-450 (R3): readers without emails get the month without addresses
    if (!filtered) body = Readable.toWeb(createReadStream(file)) as unknown as ReadableStream<Uint8Array>
    else {
      // Narrowed readers get the month filtered to what they may see (same rules as the live log).
      const scope = rd.scope
      const person = rd.emails ? (e: ActivityEvent) => e : personFilter(rd)
      const lines = async function* () {
        const rl = createInterface({ input: createReadStream(file).pipe(createGunzip()), crlfDelay: Infinity })
        for await (const line of rl) {
          if (!line.trim()) continue
          try { const e = JSON.parse(line) as ActivityEvent; if (scopeMatches(e, scope)) yield JSON.stringify(person(narrowEvent(e, scope))) + '\n' } catch { /* skip */ }
        }
      }
      body = Readable.toWeb(Readable.from(lines()).pipe(createGzip())) as unknown as ReadableStream<Uint8Array>
    }
    return new Response(body, { status: 200, headers: { 'content-type': 'application/gzip', 'content-disposition': `attachment; filename="${row.file}"`, 'cache-control': 'no-store', ...(filtered ? {} : { 'x-archive-sha256': row.sha256 }) } })
  }
  const runArchive = async (c: Context<Env>, rd: Reader) => {
    if (!rd.manage) throw new SepareError(403, 'forbidden', 'Running the archive job needs an admin', { details: { required: rd.level === 'project' ? 'admin' : rd.level === 'organization' ? 'organization:administrator' : 'instance:admin' } })
    const b = await h.body<Record<string, unknown>>(c).catch(() => ({} as Record<string, unknown>))
    const dryRun = h.bool(c.req.query('dryRun')) || b?.dryRun === true
    if (rd.level === 'organization') throw badRequest('Run the archive job for a project (POST /v1/projects/:pid/activity/archive/run) or the whole instance (POST /v1/instance/activity/archive/run)')
    const scope = rd.level === 'project' ? rd.pid! : typeof b?.scope === 'string' ? b.scope : undefined
    return c.json(await runActivityArchive(app, { dryRun, scope }))
  }

  // ---------------------------------------------------------------------------------------------- settings
  // TES-370: backupTargets is where archive files of this level are copied (archiveTargets): a project's backup targets
  // (for its admins only, like GET …/backup/targets), and none for the organization's and the instance's own events.
  const getSettings = async (c: Context<Env>, rd: Reader) => {
    const backupTargets = rd.level === 'project' ? (rd.manage ? await archiveTargets(app, { projectId: rd.pid }) : undefined) : []
    const lim = loggingLimits(app.admin.db)
    // TES-485: `limits` is what the instance allows this level (the Studio disables what is above it).
    const limits = { maxRetentionDays: lim.activity.maxRetentionDays, requiredCategories: lim.activity.requiredCategories, agentReads: lim.activity.agentReads, exports: lim.activity.exports }
    // TES-823: how addresses are kept here, from the client details policy (the one place it is set).
    const ip = { mode: effectiveClientDetails(app, { projectId: rd.pid, organizationId: rd.oid }).ip, follows: 'client_details' as const }
    return c.json({ settings: settingsOf(rd), stored: storedOf(rd), defaults: rd.level === 'instance' ? INSTANCE_ACTIVITY_DEFAULTS : ACTIVITY_DEFAULTS, limits, ip, level: rd.level, canManage: rd.manage, ...(backupTargets ? { backupTargets } : {}) })
  }
  /** PATCH (TES-485) merges the keys it sends into the stored ones; null clears a key (its default again). */
  const patchSettings = async (c: Context<Env>, rd: Reader) => {
    if (!rd.manage) {
      if (rd.projects) throw limitedToProjects(app.identity.orgs.get(rd.oid!)!, rd.projects) // TES-714
      throw new SepareError(403, 'forbidden', 'Changing the activity settings needs an admin', { details: { required: 'admin' } })
    }
    const sent = await h.body(c, { nullable: true }) as unknown
    if (!sent || typeof sent !== 'object' || Array.isArray(sent)) throw badRequest('PATCH takes an object of the settings to change', undefined, 'null for a key puts it back to its default, e.g. { "archiveMonths": null }')
    // TES-517 (B14): a project's retention is set on PATCH …/retention; here a value other than the one in effect is refused.
    if (rd.level === 'project') guardRetention(c, rd.pid!, 'activity', 'retentionDays', (sent as { retentionDays?: unknown }).retentionDays, (settingsOf(rd) as { retentionDays: number }).retentionDays)
    const b = Object.fromEntries(Object.entries({ ...storedOf(rd), ...(sent as object) }).filter(([, v]) => v !== null))
    const next = normalizeActivitySettings(b, { level: rd.level, limits: loggingLimits(app.admin.db) })
    if (rd.level === 'project') {
      if (!can(h.access(c, rd.pid!), 'admin')) throw new SepareError(403, 'forbidden', 'Missing permission: admin', { details: { required: 'admin' } })
      app.admin.updateProject(rd.pid!, { settings: { activity: next ?? undefined } })
    } else if (rd.level === 'organization') {
      orgCaller(app, rd.principal, rd.oid!, 'administrator', { write: true })
      const org = app.identity.orgs.get(rd.oid!)!
      app.identity.orgs.update(org.id, { settings: { ...org.settings, activity: next ?? undefined } as typeof org.settings })
    } else setInstanceActivitySettings(app.admin.db, next)
    log().record({ action: 'activity.settings_updated', category: 'settings', projectId: rd.pid, organizationId: rd.oid ?? undefined, actor: rd.principal,
      target: { type: rd.level, id: rd.pid ?? rd.oid ?? 'instance' }, details: { ...(next ?? { reset: true }) } })
    return getSettings(c, rd)
  }

  // ---------------------------------------------------------------------------------------------- live
  const live = (c: Context<Env>, rd: Reader, level: Level) => {
    const q = c.req.query()
    const dims: ActivityDims = dimsOf(q, rd)
    const person = personFilter(rd) // TES-450 (R3): names, not stored addresses, for readers without emails
    const principal = c.get('principal')
    const hub = log().hub
    const slot = hub.admit(keyOf(principal))
    if (!slot) throw new SepareError(429, 'too_many_connections', `Too many open activity live streams (at most ${ACTIVITY_LIVE.maxPerUser} per user or token)`, {
      details: { limit: ACTIVITY_LIVE.maxPerUser }, hint: 'Close live views you no longer watch, or poll GET …/activity?after=<cursor> instead', headers: { 'Retry-After': '10' } })
    const current = principalRecheck(app, c, (p) => (p.kind === 'user' ? p : null))
    const check = (): boolean => {
      const pr = current()
      if (!pr) return false
      if (level === 'instance') return isSuperadmin(pr, { fresh: (id) => app.admin.userById(id) })
      if (level === 'organization') {
        try {
          // TES-714: the stream ends when the reader's project limit no longer covers what it streams.
          const now = orgCaller(app, pr, rd.oid!, 'administrator', { limited: true }).projects
          return !now || (!!rd.projects && rd.projects.every((pid) => now.includes(pid)))
        } catch { return false }
      }
      const a = app.identity.access(pr, rd.pid!)
      if (!can(a, 'activity:read')) return false
      const before = rd.scope.datasets, now = a.datasets
      return !now || (!!before && before.every((d) => now.includes(d)))
    }
    const after = parseCursor(q.after ?? c.req.header('last-event-id') ?? undefined)
    return sseStream(c, {
      slot, maxAgeMs: ACTIVITY_LIVE.maxAgeMs, check,
      open: (sink) => {
        // TES-556 (security review B1): a document restricted, or a page added below one, after the stream opened is
        // hidden too: the restricted documents are looked up for each event, not once when the stream opens.
        const access = rd.level === 'project' ? h.access(c, rd.pid!) : null
        const scopeNow = (): ActivityScope => (access && app.sharing.any(rd.pid!) ? { ...rd.scope, ...hiddenDocsOf(access) } : rd.scope)
        const sub: ActivitySubscriber = { accepts: (e) => scopeMatches(e, scopeNow()) && eventMatches(e, dims),
          send: (event, data, id) => sink.send(event, event === 'activity' ? person(narrowEvent(data as ActivityEvent, scopeNow())) : data, id), beat: sink.beat, close: sink.close }
        const unsubscribe = hub.subscribe(sub)
        const backlog = after ? store().tail(rd.scope, dims, { from: null, to: null }, after, 500) : []
        const latest = store().newest(rd.scope, dims)
        sink.send('welcome', { type: 'welcome', level, filters: dimsOut(dims), cursor: latest ? cursorOf(latest) : null, heartbeatSeconds: ACTIVITY_LIVE.heartbeatMs / 1000,
          maxStreams: ACTIVITY_LIVE.maxPerUser, at: new Date().toISOString() })
        for (const e of people(rd, seen(rd, backlog))) sink.send('activity', { ...e, change: 'backlog' }, cursorOf(e))
        return unsubscribe
      },
    })
  }

  // ---------------------------------------------------------------------------------------------- per-document (editors)
  http.get('/v1/projects/:pid/activity/documents/:id', async (c) => {
    const a = h.access(c, c.req.param('pid'))
    const project = app.project(a.projectId)
    const ds = app.dataset(project, c.req.query('dataset'))
    h.need(a, 'content:read', ds.name)
    const id = c.req.param('id').replace(/^drafts\./, '')
    const raw = app.store.load(ds)
    const doc = raw.get(`drafts.${id}`) ?? raw.get(id)
    const ctx = { project, ds, access: a }
    if (doc) { if (!app.content.canRead(ctx, doc)) throw documentNotFound(id) }
    else {
      // A deleted document: readable when its type (from its last event) is.
      const last = store().newest({ projectId: project.id, document: { dataset: ds.name, id } })
      if (!last || !app.content.canRead(ctx, { _id: id, _type: last.docType ?? 'unknown' } as never)) throw documentNotFound(id)
      // TES-556: a deleted page below a restricted page: the read rule on its last versions (the Trash keeps them).
      const trashed = app.store.trashItem(ds, id)
      if (trashed && [trashed.published, trashed.draft].some((d) => d && !app.content.canRead(ctx, d))) throw documentNotFound(id)
    }
    // TES-528 (TES-465): emails, IPs and user agents only for readers of the activity log (activity:read); every other
    // reader of the document sees who (by name) and when.
    const rd: Reader = { level: 'project', scope: { projectId: project.id, document: { dataset: ds.name, id }, ...typeScope(a) }, pid: project.id, oid: null, manage: false, narrowed: true, principal: c.get('principal'), emails: showsEmails(a) && can(a, 'activity:read'), network: can(a, 'activity:read') }
    return list(c, rd)
  })

  // ---------------------------------------------------------------------------------------------- logging limits (TES-485)
  // What the instance lets projects and organizations log: GET for instance admins, PUT replaces the limits (null resets).
  // TES-994: requestLog is what the size limit applies to: the logs of all projects. deletesFrom: an upgraded server whose
  // log was above the default limit keeps it until then, or until an admin sets a limit.
  const requestLog = async () => {
    try {
      const c = analytics(app)
      if (!(await c.engine.exists())) return null
      const { bytes, completeSince, limitedBy, deletesFrom } = await c.logReach(null, loggingLimits(app.admin.db).analytics.maxRetentionDays)
      const waits = deletesFrom !== null && deletesFrom > Date.now() && storedLoggingLimits(app.admin.db).analytics?.maxLogGb === undefined
      return { bytes, limitBytes: loggingLimits(app.admin.db).analytics.maxLogGb * 1024 ** 3, ...(limitedBy === 'size' ? { completeSince, limitedBy } : {}), ...(waits ? { deletesFrom: new Date(deletesFrom).toISOString() } : {}) }
    } catch { return null /* the analytics database cannot be read */ }
  }
  const loggingOut = async () => ({ limits: loggingLimits(app.admin.db), stored: storedLoggingLimits(app.admin.db), defaults: LOGGING_LIMIT_DEFAULTS, requestLog: await requestLog() })
  http.get('/v1/instance/logging', async (c) => { h.instanceAdmin(c); c.header('Cache-Control', 'no-store'); return c.json(await loggingOut()) })
  http.put('/v1/instance/logging', async (c) => {
    h.instanceAdmin(c)
    const b = await h.body(c, { nullable: true })
    const next = normalizeLoggingLimits(b)
    setLoggingLimits(app.admin.db, next)
    log().ipModeChanged?.()
    try { analytics(app).invalidate() } catch { /* analytics module off */ }
    log().record({ action: 'instance.logging_limits_updated', category: 'settings', actor: c.get('principal'), target: { type: 'instance', id: 'instance' }, details: { ...(next ?? { reset: true }) } })
    return c.json(await loggingOut())
  })

  // ---------------------------------------------------------------------------------------------- mount
  for (const [base, level] of [['/v1/projects/:pid/activity', 'project'], ['/v1/organizations/:oid/activity', 'organization'], ['/v1/instance/activity', 'instance']] as const) {
    const baseOf = (c: Context<Env>) => base.replace(':pid', c.req.param('pid') ?? '').replace(':oid', c.req.param('oid') ?? '')
    http.get(base, (c) => list(c, listReader(c, level)))
    http.get(`${base}/facets`, (c) => facets(c, reader(c, level)))
    http.get(`${base}/live`, (c) => live(c, reader(c, level), level))
    http.get(`${base}/export`, (c) => exportResponse(c, reader(c, level)))
    http.get(`${base}/archives`, (c) => archives(c, reader(c, level), baseOf(c)))
    http.get(`${base}/archives/:month`, (c) => download(c, reader(c, level)))
    http.post(`${base}/archive/run`, { dryRun: true }, (c) => runArchive(c, reader(c, level)))
    http.get(`${base}/settings`, (c) => getSettings(c, reader(c, level)))
    http.patch(`${base}/settings`, (c) => patchSettings(c, reader(c, level)))
    http.get(`${base}/:id`, (c) => detail(c, reader(c, level)))
  }
}

