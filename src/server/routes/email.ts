// WS-N: email routes. Project settings, the email log, test emails, resend, suppressions, domain
// check, and the provider webhooks for delivery events. 0.121 (HTTP-3): every level's settings are at …/email (project,
// organization, instance) with PATCH merging, and each level's test and log under it.
//
//   GET|PATCH /v1/projects/:pid/email                        email:read | email:manage (credentials are write-only; PATCH
//                                                            takes dryRun and verify: the connection check, TES-692)
//   POST    /v1/projects/:pid/email/events-token             email:manage (the token is shown once)
//   POST    /v1/projects/:pid/email/test                     email:manage { to?, settings? } → 200 { ok, message, transcript, error, steps }
//   POST    /v1/projects/:pid/email/domain-check             email:read { domain?, selector? }
//   GET     /v1/projects/:pid/email/messages[/:id]           email:read (bodies also need read access to the source)
//   POST    /v1/projects/:pid/email/messages/:id/resend      email:manage (+ body access)
//   GET|POST /v1/projects/:pid/email/suppressions, DELETE …/:address
//   POST    /p/:pid/:ver/email/events/:provider              provider webhooks (signature or events token)
//   GET     /v1/instance/email/messages[/:id], POST /v1/instance/email/domain-check   instance admins: account emails
//   POST    /v1/instance/email/messages/:id/resend                    instance admins: send a failed account email again (0.19)
//   GET|PATCH|DELETE /v1/instance/email                      instance admins: the server's transport (0.19, WS-Q); GET
//                                                            is also its status (effective transport, source, 24 h counts)
//   POST    /v1/instance/email/test                          instance admins: a test email through the saved transport
//   GET|PATCH|DELETE /v1/organizations/:oid/email            organization administrators: the organization's transport
//                                                            (0.22, TES-333; src/email/organization.ts)
//   POST    /v1/organizations/:oid/email/test                organization administrators: a test email through the transport in use
//   GET     /v1/organizations/:oid/email/messages[/:id]      organization administrators: the organization's own mail
//                                                            (invitations and notices; TES-530, 0.77)
//   GET     /v1/instance/messages[/stats|/:id]                instance admins: every email and channel message of the server
//                                                            (TES-941; ./message-log.ts, with the body and masking rules of this file)
//   GET|POST /v1/email/unsubscribe/:token                    public: the one-click unsubscribe page and action (TES-530)
import { guardRetention } from './retention.ts' // TES-517 (B14)
import { registerMessageLog, type Reader } from './message-log.ts' // TES-941
import type { Context } from 'hono'
import type { App } from '../context.ts'
import type { Access } from '../../auth/permissions.ts'
import { can } from '../../auth/permissions.ts'
import { SepareError, badRequest } from '../../lib/errors.ts'
import { emailService, type EmailService } from '../../email/service.ts'
import { MESSAGE_STATUSES, MESSAGE_SORTS, SOURCES, type MessageRow, type MessageStatus, type MessageFilter } from '../../email/store.ts'
import { readPaging, pageInfo, type Paging } from '../../lib/paging.ts' // TES-364
import { EVENT_PROVIDERS, maskAddress } from '../../email/settings.ts'
import { privateTypes } from '../../content/visibility.ts'
import { NOTE_TYPE } from '../../notes/model.ts'
import { canReadNote } from '../../notes/access.ts'
import { withDefaults } from '../../email/settings.ts'
import { deliversVia, isEmail } from '../../email/mailer.ts'
import { domainOf } from '../../email/domain.ts'
import { instanceEmailView, putInstanceEmail, resetInstanceEmail } from '../../email/instance.ts'
import { organizationEmailView, putOrganizationEmail, resetOrganizationEmail, type OrganizationEmailProject, organizationTransportsAllowed, setOrganizationTransports } from '../../email/organization.ts'
import { orgCaller } from '../../organizations/access.ts'
import { organizationPrincipal } from './organizations.ts'
import { withDefaults as projectDefaults } from '../../email/settings.ts'
import { queryInt, type Env, type Http, type Helpers } from './shared.ts'
import { isObj } from '../../lib/json.ts'
import { readUnsubscribeToken, unsubscribePage, notificationsUrl, UNSUBSCRIBE_HEADERS, UNSUBSCRIBE_PATH, DEFINED_DIGEST } from '../../email/unsubscribe.ts' // TES-530
import { digests } from '../../digest/service.ts' // TES-819: per-digest unsubscribe
import { redactBody, redactUnsubscribeLinks } from '../../email/redact.ts'
import { noteInstanceTest, passwordSignInEnabled } from '../../auth/sign-in-methods.ts' // TES-537
import { requireStepUp } from '../../auth/step-up.ts' // TES-537
import { securityNoticeEmail } from '../../email/templates.ts'

/** TES-537: 409 sign_in_lockout for an instance transport that delivers nothing while sign-in is by link only. */
const linksNeedEmail = () => new SepareError(409, 'sign_in_lockout', 'Sign-in is by email link only: the server needs a transport that delivers', {
  hint: 'Turn password sign-in on first (Server admin › Sign-in methods), or choose SMTP or an email provider. The way back on the server: separe-server instance on password' })
import { unsubscribeKinds } from '../../email/notifications.ts'
import { RateLimiter, networkKey } from '../../lib/rate-limit.ts'
import { clientIp } from '../../identity/request.ts'

const MAX_EVENT_BODY = 1024 * 1024

/**
 * May this access read the body of a message? Account mail: project admins (invitations). Form mail: read access to the
 * dataset and type, plus the private-type grant (Submissions rule). Automation mail and alerts: automations:read.
 * Analytics alerts: analytics:read. Test and plugin mail: email:read is enough.
 */
function bodyReadable(a: Access, r: Pick<MessageRow, 'source' | 'ref' | 'sensitive'>, readsSubmissions: (dataset: string, type: string) => boolean = () => false, readsNote: (dataset: string, id: string) => boolean = () => false): { ok: boolean; reason?: string } {
  if (r.sensitive) return can(a, 'admin') ? { ok: true } : { ok: false, reason: 'Account emails (invitations) carry sign-in links: only project admins see their body' }
  const ref = (r.ref ?? {}) as Record<string, unknown>
  const source = r.source === 'resend' && typeof ref.source === 'string' ? ref.source : r.source
  // A notice about a note (its changes, reminders, comments or mentions) names the note in its body: a personal note
  // is its author's alone, so the body also needs read access to the note (project admins included).
  if (source === 'notification' && ref.type === NOTE_TYPE) {
    if (!can(a, 'admin')) return { ok: false, reason: 'Only project admins see the body of this email' }
    const ds = typeof ref.dataset === 'string' ? ref.dataset : ''
    const id = typeof ref.documentId === 'string' ? ref.documentId : ''
    return ds && id && readsNote(ds, id) ? { ok: true } : { ok: false, reason: 'Note emails name the note: reading them needs read access to the note (a personal note is its author\'s alone)' }
  }
  switch (source) {
    case 'form': {
      const ds = typeof ref.dataset === 'string' ? ref.dataset : undefined
      const type = typeof ref.type === 'string' ? ref.type : undefined
      if (!ds || !type) return can(a, 'admin') ? { ok: true } : { ok: false, reason: 'Form notifications need read access to the submission' }
      return readsSubmissions(ds, type) ? { ok: true } : { ok: false, reason: `Form notifications contain the submission: reading them needs read access to ${type} submissions in ${ds}` }
    }
    case 'automation': case 'alert': return can(a, 'automations:read') ? { ok: true } : { ok: false, reason: 'Automation emails need automations:read' }
    case 'analytics': return can(a, 'analytics:read') ? { ok: true } : { ok: false, reason: 'Analytics alerts need analytics:read' }
    case 'test': case 'plugin': return { ok: true }
    default: return can(a, 'admin') ? { ok: true } : { ok: false, reason: 'Only project admins see the body of this email' }
  }
}

/** TES-941: the person a digest was written for (null: unknown), undefined for every other email. The tag also finds one that was sent again. */
function digestPerson(r: Pick<MessageRow, 'source' | 'ref' | 'tag'>): string | null | undefined {
  const ref = (r.ref ?? {}) as Record<string, unknown>
  const source = r.source === 'resend' && typeof ref.source === 'string' ? ref.source : r.source
  const personal = r.tag === 'notifications.digest' || (source === 'notification' && ref.digest !== undefined)
  if (personal || (source === 'digest' && ref.userId !== undefined)) return typeof ref.userId === 'string' ? ref.userId : null
  return undefined
}

function filterOf(c: Context<Env>, projectId: string | null): MessageFilter & { paging: Paging } {
  const q = c.req.query()
  const list = (v: string | undefined) => v?.split(',').map((s) => s.trim()).filter(Boolean)
  const status = list(q.status)
  for (const s of status ?? []) if (!MESSAGE_STATUSES.includes(s as MessageStatus)) throw badRequest(`status must be one of ${MESSAGE_STATUSES.join(', ')}`)
  const source = list(q.source)
  for (const s of source ?? []) if (!(SOURCES as readonly string[]).includes(s)) throw badRequest(`source must be one of ${SOURCES.join(', ')}`)
  const ref = q.runId ? { key: 'runId', value: q.runId } : q.documentId ? { key: 'documentId', value: q.documentId } : q.automationId ? { key: 'automationId', value: q.automationId } : undefined
  // TES-799: template (the message's tag; several, comma-separated) and to (an address or a part of one; admins).
  const template = list(q.template)
  if (template && (template.length > 20 || template.some((t) => t.length > 100))) throw new SepareError(400, 'bad_request', 'template must list up to 20 template names of up to 100 characters', { hint: 'The answer\'s templates list the names in this log, e.g. template=submission-assigned' })
  if (q.to && q.to.length > 254) throw new SepareError(400, 'bad_request', 'to must be an email address or a part of one (up to 254 characters)', { hint: 'For example to=@example.com' })
  const f: MessageFilter = { projectId, status: status as MessageStatus[] | undefined, source, q: q.q || undefined, to: q.to || undefined, ref, ...(template?.length ? { template } : {}) }
  // TES-364: page / pageSize / sort / order page the log (with `total`).
  const p = readPaging(q, { sorts: MESSAGE_SORTS, defaultSort: 'time', maxPageSize: 200 })
  return { ...f, limit: p.pageSize, offset: p.offset, sort: p.sort, order: p.order, paging: p }
}

/** TES-604: replaces a message's recipient addresses in a text with their masked form (j***@example.com). */
function hideAddresses(m: { to: string[]; originalTo?: string[] | null; replyTo?: string | null }): (s: string) => string {
  const list = [...new Set([...m.to, ...(m.originalTo ?? []), ...(m.replyTo ? [m.replyTo] : [])].map((x) => x.trim()).filter((x) => x.includes('@') && !x.includes('***')))]
  if (!list.length) return (s) => s
  const re = new RegExp(list.map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'gi')
  return (s) => s.replace(re, (x) => maskAddress(x))
}

/** The email log answer: the page of messages with the paging fields. */
function messagesAnswer(list: { messages: unknown[]; total?: number }, f: { paging: Paging }) {
  return { messages: list.messages, ...pageInfo(f.paging, list.total ?? 0) }
}

export function registerEmail(http: Http, app: App, h: Helpers) {
  const svc = () => emailService(app)
  const ctxFor = (c: Context<Env>, perm: 'email:read' | 'email:manage'): Access => {
    const a = h.access(c, c.req.param('pid')!)
    h.need(a, perm)
    c.header('Cache-Control', 'private, no-store')
    return a
  }
  const json = async (c: Context<Env>): Promise<Record<string, unknown>> => {
    const b = await h.body(c)
    return isObj(b) ? b : {}
  }
  // C15: Submissions rule through the one read rule (a type that can hold private documents: its private content).
  const readsWith = (a: Access) => (dataset: string, t: string): boolean => {
    const ds = app.admin.datasets(a.projectId).find((d) => d.name === dataset)
    if (!ds) return false
    const priv = privateTypes(app.schemas.get(a.projectId))
    return app.content.canReadType({ access: a, project: app.project(a.projectId), ds }, t, priv.has(t) ? 'private' : 'any')
  }
  /** May this access read the note (notes.updated, notes.reminder and notices about a note)? A deleted note: no. */
  const readsNoteWith = (a: Access) => (dataset: string, id: string): boolean => {
    const ds = app.admin.datasets(a.projectId).find((d) => d.name === dataset)
    const doc = ds ? app.store.load(ds).get(id) : undefined
    return !!ds && !!doc && canReadNote(app, { project: app.project(a.projectId), ds, access: a }, doc)
  }
  /** TES-450: a message whose body the caller may not read shows masked recipients (j***@example.com),
   *  like log.maskRecipients: automation mail to the people who submitted a form must not reach every email:read holder. */
  const shown = (a: Access, r: MessageRow | ReturnType<EmailService['messageView']>) => {
    const view = 'body' in r ? svc().messageView(r as MessageRow) : r
    if (bodyReadable(a, view, readsWith(a), readsNoteWith(a)).ok) return view
    return masked(view)
  }
  /** A message view with its recipients masked, also inside the provider's error text and hint (TES-604). The subject and the tag are content and stay as they are. */
  const masked = <V extends ReturnType<EmailService['messageView']>>(view: V) => {
    const hide = hideAddresses(view)
    return { ...view, to: view.to.map(maskAddress), originalTo: view.originalTo?.map(maskAddress) ?? null, replyTo: view.replyTo ? maskAddress(view.replyTo) : null,
      error: view.error ? { ...view.error, ...(typeof view.error.message === 'string' ? { message: hide(view.error.message) } : {}), ...(typeof (view.error as { hint?: unknown }).hint === 'string' ? { hint: hide((view.error as { hint: string }).hint) } : {}) } : view.error,
      recipientsHidden: true as const }
  }
  const userEmail = (c: Context<Env>) => { const p = c.get('principal'); return p.kind === 'user' ? p.user.email : undefined }
  /**
   * 0.19 (WS-Q): the body of mail that belongs to no project (Server admin › Email, an organization's log). Account emails
   * carry sign-in links: shown only when nothing was delivered (the dev inbox, the server log), not the kept body of a
   * failed email (which exists so it can be sent again); TES-530: and never to an agent. TES-941: a digest to a person
   * names what they follow, their private notes included: its body is theirs alone.
   */
  const serverBodyRule = (who: Reader) => (r: Pick<MessageRow, 'sensitive' | 'provider' | 'source' | 'ref' | 'tag'>): { ok: boolean; reason?: string } => {
    if (r.sensitive) {
      if (who.agent) return { ok: false, reason: 'Account emails carry sign-in links: agents never see their body' }
      return ['capture', 'log', 'memory'].includes(r.provider) ? { ok: true } : { ok: false, reason: 'Account emails carry sign-in links: their body is shown only in the dev inbox' }
    }
    const person = digestPerson(r)
    if (person !== undefined && (who.agent || !who.userId || person !== who.userId)) return { ok: false, reason: 'A digest names what its person follows, their private notes too: only that person reads its body' }
    return { ok: true }
  }
  /** Is the caller an agent (a token, or a person's agent credential)? */
  const isAgent = (c: Context<Env>) => { const p = c.get('principal'); return p.kind !== 'user' || !!p.agent }
  const reader = (c: Context<Env>): Reader => { const p = c.get('principal'); return { agent: isAgent(c), userId: p.kind === 'user' ? p.user.id : null } }
  /**
   * One email of a log. `a`: the project log's rules; null: mail of no project (serverBodyRule). TES-530: the body as
   * the log shows it never has the recipient's unsubscribe link (text, HTML or headers: redactBody). `body`: the decision
   * about the body when the log has its own (the message log of the server: both rules).
   */
  const detail = (a: Access | null, r: MessageRow, o: Partial<Reader> & { message?: unknown; body?: { ok: boolean; reason?: string } } = {}) => {
    const access = o.body ?? (a ? bodyReadable(a, r, readsWith(a), readsNoteWith(a)) : serverBodyRule({ agent: o.agent !== false, userId: o.userId ?? null })(r))
    const message = o.message ?? (a ? shown(a, r) : svc().messageView(r))
    // TES-604: masked recipients stay masked in the delivery events and the SMTP transcript too.
    const hide = (message as { recipientsHidden?: boolean }).recipientsHidden ? hideAddresses(r) : null
    const events = svc().store.events(r.id)
    return {
      message,
      events: hide ? events.map((e) => ({ ...e, recipient: e.recipient ? maskAddress(e.recipient) : null, detail: e.detail ? hide(e.detail) : e.detail })) : events,
      transcript: (r.transcript ?? []).map((line) => (hide ? hide(redactUnsubscribeLinks(line)) : redactUnsubscribeLinks(line))),
      body: access.ok && r.body ? redactBody(r.body) : null,
      ...(access.ok ? {} : { bodyHidden: access.reason }),
      ...(!r.body ? { bodyNotStored: true } : {}),
    }
  }

  // TES-715 (HTTP-3): the email routes of the three levels, set below and mounted from one table at the end (like
  // activity.ts): the settings (GET and PATCH; DELETE where the level has a transport of its own to remove), a test
  // email, the sender domain check, the log and one email of it, and sending a failed email again. Each handler keeps
  // its level's permission and rules. A project has no DELETE (its settings choose inherit instead), and an
  // organization's log has no resend (its mail is invitations, sent again from Members, and notices).
  type Handler = (c: Context<Env>) => Response | Promise<Response>
  interface EmailLevel { get: Handler; patch: Handler; delete?: Handler; test: Handler; domainCheck: Handler; messages: Handler; message: Handler; resend?: Handler }
  const projectEmail = {} as EmailLevel
  const organizationEmail = {} as EmailLevel
  const instanceEmail = {} as EmailLevel

  const flag = (v: unknown, name: string): boolean => {
    if (v === undefined || v === null) return false
    if (typeof v !== 'boolean') throw badRequest(`${name} must be true or false`)
    return v
  }

  // ---------------------------------------------------------------- settings
  projectEmail.get = (c) => {
    const a = ctxFor(c, 'email:read')
    return c.json(svc().settingsView(a.projectId))
  }
  projectEmail.patch = async (c) => { // 0.17: PATCH merges (one rule for every settings section)
    const a = ctxFor(c, 'email:manage')
    // TES-692: verify checks the transport the change leads to (connects, never sends; a failed check saves nothing);
    // dryRun validates and checks without saving. Both like PATCH /v1/instance/email and /v1/organizations/:oid/email.
    const { dryRun, verify, ...b } = await json(c)
    // TES-517 (B14): the log's retention is set on PATCH …/retention.
    const sent = b && typeof b === 'object' && b.log && typeof b.log === 'object' ? (b.log as { retentionDays?: unknown }).retentionDays : undefined
    guardRetention(c, a.projectId, 'email', 'log.retentionDays', sent, svc().config(a.projectId).settings.log.retentionDays)
    return c.json(await svc().saveSettings(a.projectId, b, a, { dryRun: flag(dryRun, 'dryRun') || c.req.query('dryRun') === 'true', verify: flag(verify, 'verify') }))
  }
  http.post('/v1/projects/:pid/email/events-token', (c) => {
    const a = ctxFor(c, 'email:manage')
    return c.json(svc().rotateEventsToken(a.projectId, a))
  })

  // ---------------------------------------------------------------- test and domain check
  projectEmail.test = async (c) => {
    const a = ctxFor(c, 'email:manage')
    const b = await json(c)
    // TES-604 (review): a test answers whether its recipient is suppressed, so without admin (who sees the suppression
    // list unmasked) it goes only to the caller's own address or a project member's: a guessed address is refused
    // before the list is looked at, whether it is listed or not.
    if (!can(a, 'admin')) {
      const own = userEmail(c)
      const allowed = new Set([...(own ? [own] : []), ...app.admin.members(a.projectId).map((m) => m.email)].map((x) => x.trim().toLowerCase()))
      const to = b.to === undefined || b.to === null || b.to === '' ? [] : Array.isArray(b.to) ? b.to : [b.to]
      if (to.some((x) => typeof x !== 'string' || !allowed.has(x.trim().toLowerCase()))) {
        throw new SepareError(403, 'forbidden', 'Without admin, test emails go to your own address or a project member\'s', { details: { required: 'admin' }, hint: 'Leave out "to" to send the test to yourself, use a project member\'s address, or ask a project admin' })
      }
    }
    // 200 either way: the test ran; `ok`, `error` and the transcript say how the send went.
    return c.json(await svc().test(a.projectId, { to: b.to, draft: b.settings }, a, userEmail(c)))
  }
  projectEmail.domainCheck = async (c) => {
    const a = ctxFor(c, 'email:read')
    const b = await json(c)
    return c.json(await svc().domainCheck(a.projectId, { domain: b.domain, selector: b.selector }))
  }

  // ---------------------------------------------------------------- log
  projectEmail.messages = (c) => {
    const a = ctxFor(c, 'email:read')
    const f = filterOf(c, a.projectId)
    // TES-450: finding a message by its recipient's address would reveal the masked recipients; project admins only.
    // TES-604: so would a fragment of one in `q` (it searches subjects and tags only) or the order of sort=to.
    if (!can(a, 'admin')) {
      if (f.to || f.q?.includes('@') || c.req.query('sort') === 'to') throw new SepareError(403, 'forbidden', 'Searching or sorting the email log by recipient address needs admin', { hint: 'Search by subject or tag, or ask a project admin' })
      f.searchRecipients = false
    }
    const list = svc().list(f)
    return c.json({ ...messagesAnswer({ ...list, messages: list.messages.map((m) => shown(a, m)) }, f), counts: svc().store.counts(a.projectId, new Date(Date.now() - 30 * 864e5).toISOString()), templates: svc().store.templateCounts(a.projectId, new Date(Date.now() - 30 * 864e5).toISOString()) })
  }
  projectEmail.message = (c) => {
    const a = ctxFor(c, 'email:read')
    const r = svc().store.message(c.req.param('id')!)
    if (!r || r.projectId !== a.projectId) throw new SepareError(404, 'not_found', 'Email not found', { hint: 'GET /v1/projects/:pid/email/messages lists the log (rows expire after log.retentionDays)' })
    return c.json(detail(a, r))
  }
  projectEmail.resend = async (c) => {
    const a = ctxFor(c, 'email:manage')
    const r = svc().store.message(c.req.param('id')!)
    if (!r || r.projectId !== a.projectId) throw new SepareError(404, 'not_found', 'Email not found', { hint: 'list_email_messages (GET …/email/messages) lists the log; rows expire after log.retentionDays' })
    const access = bodyReadable(a, r, readsWith(a), readsNoteWith(a))
    if (!access.ok) throw new SepareError(403, 'forbidden', `You cannot resend this email: ${access.reason}`, { hint: 'Ask someone with read access to the source of the email' })
    const out = await svc().resend(a.projectId, r.id, a)
    return c.json({ message: svc().messageView(svc().store.message(out.id)!) }, out.status === 'failed' ? 502 : 200)
  }

  // ---------------------------------------------------------------- suppressions
  http.get('/v1/projects/:pid/email/suppressions', (c) => {
    const a = ctxFor(c, 'email:read')
    const q = c.req.query('q') || undefined
    const limit = queryInt(c.req.query('limit'), { def: 200, max: 1000 })
    if (can(a, 'admin')) return c.json({ suppressions: svc().store.suppressions(a.projectId, { q, limit }) })
    // TES-604: the addresses come from the people the project mailed (form submitters among them). Like the log's
    // recipients, they are masked for everyone but project admins, and a search matches only the domain they show.
    if (q?.includes('@')) throw new SepareError(403, 'forbidden', 'Searching suppressed addresses by address needs admin', { hint: 'Search by domain (example.com), or ask a project admin' })
    const rows = svc().store.suppressions(a.projectId, { q, limit, domainOnly: true })
    return c.json({ suppressions: rows.map((s) => {
      const hide = hideAddresses({ to: [s.address] })
      return { ...s, address: maskAddress(s.address), detail: s.detail ? hide(s.detail) : s.detail, masked: true }
    }), masked: true })
  })
  // TES-604 (review): adding or removing an address by hand needs who sees the list unmasked (project admins). For
  // anyone else, the answer or the list's row count afterwards would tell whether a guessed address was listed.
  const suppressionWriter = (c: Context<Env>): Access => {
    const a = ctxFor(c, 'email:manage')
    if (!can(a, 'admin')) throw new SepareError(403, 'forbidden', 'Adding or removing suppressed addresses needs admin', { details: { required: 'admin' }, hint: 'Suppressed addresses are masked without admin; ask a project admin to add or remove the address' })
    return a
  }
  http.post('/v1/projects/:pid/email/suppressions', async (c) => {
    const a = suppressionWriter(c)
    const b = await json(c)
    const r = svc().addSuppression(a.projectId, b.address, b.detail, a)
    return c.json(r, r.created ? 201 : 200)
  })
  http.delete('/v1/projects/:pid/email/suppressions/:address', (c) => {
    const a = suppressionWriter(c)
    // The path parameter is already decoded: decoding it again broke addresses with "%" (a%b@x.test answered 400).
    return c.json(svc().removeSuppression(a.projectId, c.req.param('address'), a))
  })

  // ---------------------------------------------------------------- provider webhooks (public)
  // whileReadOnly (WS-O3): bounces and complaints keep being recorded, so nobody is mailed again at a dead address later.
  http.post('/p/:pid/:ver/email/events/:provider', { whileReadOnly: true, fromAnywhere: true }, async (c) => {
    const provider = c.req.param('provider')
    if (!(EVENT_PROVIDERS as readonly string[]).includes(provider)) throw new SepareError(404, 'not_found', 'Not found', { hint: `Providers: ${EVENT_PROVIDERS.join(', ')}` })
    const declared = Number(c.req.header('content-length'))
    if (Number.isFinite(declared) && declared > MAX_EVENT_BODY) throw new SepareError(413, 'payload_too_large', 'Event bodies are limited to 1 MB', { hint: 'Set the provider to send events one by one or in smaller batches' })
    const rawBody = await c.req.text()
    if (rawBody.length > MAX_EVENT_BODY) throw new SepareError(413, 'payload_too_large', 'Event bodies are limited to 1 MB', { hint: 'Set the provider to send events one by one or in smaller batches' })
    const r = await svc().ingest(c.req.param('pid'), provider, { header: (n) => c.req.header(n), rawBody, query: c.req.query() })
    c.header('Cache-Control', 'no-store')
    return c.json({ ok: true, ...r })
  })

  // ---------------------------------------------------------------- instance (account emails)
  instanceEmail.messages = (c) => {
    h.instanceAdmin(c)
    c.header('Cache-Control', 'private, no-store')
    const f = filterOf(c, null)
    return c.json({ ...messagesAnswer(svc().list(f), f), counts: svc().store.counts(null, new Date(Date.now() - 30 * 864e5).toISOString()), templates: svc().store.templateCounts(null, new Date(Date.now() - 30 * 864e5).toISOString()) })
  }
  instanceEmail.message = (c) => {
    h.instanceAdmin(c)
    c.header('Cache-Control', 'private, no-store')
    const r = svc().store.message(c.req.param('id')!)
    if (!r || r.projectId !== null) throw new SepareError(404, 'not_found', 'Email not found', { hint: 'Project emails are under /v1/projects/:pid/email/messages' })
    return c.json(detail(null, r, reader(c)))
  }
  instanceEmail.resend = async (c) => {
    h.instanceAdmin(c)
    c.header('Cache-Control', 'private, no-store')
    const out = await svc().resendInstance(c.req.param('id')!)
    app.activity.record({ action: 'email.resent', actor: c.get('principal'), target: { type: 'email', id: c.req.param('id')! }, details: { newId: out.id, status: out.status } })
    return c.json({ message: svc().messageView(svc().store.message(out.id)!) }, out.status === 'failed' ? 502 : 200)
  }

  // ---------------------------------------------------------------- instance transport (0.19, WS-Q)
  /** The settings view with the last 24 hours of account emails by status; TES-655: whether organizations may use their own transport. */
  const instanceView = () => ({ ...instanceEmailView(app), organizations: organizationTransportsAllowed(app), log: svc().store.counts(null, new Date(Date.now() - 864e5).toISOString()) })
  instanceEmail.get = (c) => {
    h.instanceAdmin(c)
    c.header('Cache-Control', 'private, no-store')
    return c.json(instanceView())
  }
  /**
   * TES-537 (second review): before the server's email transport changes, every active instance admin hears about it
   * through the transport that is still in place, so a change by someone else cannot go unnoticed.
   */
  const noticeEmailChange = async (me: { email: string }) => {
    const admins = app.admin.listUsers().filter((u) => u.isInstanceAdmin && u.status === 'active')
    await Promise.all(admins.map((u) => app.identity.mailer.send(securityNoticeEmail({ to: u.email, event: 'The server\'s email settings changed',
      detail: `${me.email} changed how this server sends email (Server admin › Email). If you did not expect this, sign in, check Server admin › Email and your sessions, and change your password.`,
      url: `${app.config.publicUrl.replace(/\/$/, '')}/admin/instance/email`,
      // The details of the change; device and address only for the admin who made it (as the other admin notices).
      details: app.identity.details({ to: u.email, by: me.email, request: u.email === me.email }) }), { source: 'system' }).catch(() => null)))
  }
  instanceEmail.patch = async (c) => { // TES-517: PATCH merges (fields left out keep their value)
    const me = h.instanceAdmin(c)
    c.header('Cache-Control', 'private, no-store')
    const { dryRun, verify, testTo, currentPassword, code, recoveryCode, organizations, ...patch } = await json(c)
    const dry = flag(dryRun, 'dryRun') || c.req.query('dryRun') === 'true'
    // TES-655: organizations: false turns organization transports off for the whole server (only that, or with a transport change).
    if (organizations !== undefined && typeof organizations !== 'boolean') throw new SepareError(400, 'bad_request', 'organizations must be true or false', { hint: '{ "organizations": false } makes every organization use the server\'s transport; true lets them set their own again' })
    const transportChange = Object.keys(patch).length > 0 || organizations === undefined
    if (testTo !== undefined && testTo !== null && !isEmail(testTo)) throw new SepareError(422, 'invalid_email', 'testTo must be an email address', { hint: '{ "testTo": "you@example.com" } sends the test email there' })
    // TES-537: while sign-in is by link only, the server keeps a transport that delivers (else nobody gets a link).
    if (!passwordSignInEnabled(app) && typeof patch.kind === 'string' && !deliversVia(patch.kind)) throw linksNeedEmail()
    // TES-537 (review): and a change is saved only after the server checked the transport works (verify: true).
    if (transportChange && !passwordSignInEnabled(app) && !dry && flag(verify, 'verify') !== true) throw new SepareError(409, 'sign_in_lockout', 'Sign-in is by email link only: check the new email settings before they are saved', {
      hint: 'Send verify: true with the change (Separe connects to the server or provider first), or turn password sign-in on first (Server admin › Sign-in methods). The way back on the server: separe-server instance on password' })
    if (!dry) {
      // TES-537 (second review): the server's email decides where sign-in and confirmation links go. A person confirms
      // with the password or a code (never a link, which this very change could redirect); agents with confirm: true.
      await requireStepUp(c, app, h, me, { currentPassword, code, recoveryCode }, { noLink: true, agents: 'allow' })
      if (transportChange) await putInstanceEmail(app, patch, { dryRun: true, verify: false, by: me.id }) // invalid settings fail here, before the notice
      await noticeEmailChange(me)
      if (typeof organizations === 'boolean' && organizations !== organizationTransportsAllowed(app)) {
        setOrganizationTransports(app, organizations)
        app.activity.record({ action: 'instance.email_updated', actor: c.get('principal'), target: { type: 'email', id: 'instance' }, details: { organizations } })
      }
    }
    if (!transportChange) return c.json({ ...instanceView(), ...(dry ? { dryRun: true, preview: { organizations } } : {}), verify: null, test: null })
    const r = await putInstanceEmail(app, patch, { dryRun: dry, verify: flag(verify, 'verify'), by: me.id })
    if (r.saved) {
      app.activity.record({ action: 'instance.email_updated', actor: c.get('principal'), target: { type: 'email', id: 'instance' },
        details: { kind: r.settings.kind, fields: r.fields, credentials: Object.keys(r.secrets).map((k) => `${k}:${r.secrets[k] === null ? 'removed' : 'set'}`), verified: !!r.verify } })
    }
    let test = null
    if (typeof testTo === 'string') {
      // Saved: through the mailer (now the new transport). Dry run: through the unsaved transport; logged either way.
      const resolved = r.saved ? undefined : { scope: 'instance' as const, level: 'server' as const, provider: r.settings.kind, transport: r.transport, from: r.from, replyTo: r.replyTo, settings: withDefaults(null) }
      test = await svc().test(null, { to: testTo, ...(resolved ? { resolved } : {}) }, null)
      app.activity.record({ action: 'email.test_sent', actor: c.get('principal'), target: { type: 'email', id: test.message.id }, details: { provider: test.message.provider, status: test.message.status, dryRun: dry } })
      if (r.saved && !dry && test.message.status === 'sent') noteInstanceTest(app, test.message.id, testTo) // TES-537: the saved transport delivers (to an instance admin)
    }
    return c.json({ ...instanceView(), ...(dry ? { dryRun: true, preview: { settings: r.settings, from: r.from, replyTo: r.replyTo } } : {}), verify: r.verify, test })
  }
  // The saved transport, through the email service: the answer is the one a save with testTo gives ({ ok, message,
  // transcript, error, steps }), so the Studio and agents read a failure's reason and hint, not only "502".
  instanceEmail.test = async (c) => {
    const me = h.instanceAdmin(c)
    c.header('Cache-Control', 'private, no-store')
    const b = await json(c)
    const test = await svc().test(null, { to: b.to ?? undefined }, null, me.email)
    const to = test.message.to[0]
    if (test.ok) app.activity.record({ action: 'email.test_sent', projectId: null, actor: c.get('principal'), target: { type: 'email', id: test.message.id }, details: { scope: 'instance', ok: true, provider: test.message.provider, status: test.message.status } })
    if (test.ok && test.message.status === 'sent') noteInstanceTest(app, test.message.id, to) // TES-537: the saved transport delivers (the links-only check)
    return c.json(test) // 200 either way, as at the other levels: the test ran; `ok`, `error` and `steps` say how the send went
  }
  instanceEmail.delete = async (c) => {
    const me = h.instanceAdmin(c)
    c.header('Cache-Control', 'private, no-store')
    if (!passwordSignInEnabled(app)) throw linksNeedEmail() // TES-537: the default (dev inbox or server log) delivers nothing
    await requireStepUp(c, app, h, me, await json(c).catch(() => ({})), { noLink: true, agents: 'allow' }) // TES-537 (second review)
    await noticeEmailChange(me)
    resetInstanceEmail(app)
    app.activity.record({ action: 'instance.email_reset', actor: c.get('principal'), target: { type: 'email', id: 'instance' } })
    return c.json(instanceView())
  }

  // ---------------------------------------------------------------- organization transport (0.22, TES-333)
  // Organization administrators (people or agents: the administrator organization token, or a personal agent token of
  // an administrator). Writes refuse suspended organizations (423) and read-only agent credentials; outsiders get 404.
  const orgView = (oid: string) => {
    const orgs = app.identity.orgs
    const projects: OrganizationEmailProject[] = orgs.projectIds(oid).map((pid) => app.admin.project(pid)).filter((p) => !!p && !p.archivedAt).map((p) => {
      const provider = projectDefaults(svc().store.settings(p!.id)?.settings).provider
      const level = provider === 'inherit' ? svc().inheritance(p!.id).level : 'project'
      return { id: p!.id, name: p!.name, provider, uses: level === 'organization' ? 'organization' : level === 'server' ? 'server' : 'project' }
    })
    return organizationEmailView(app, oid, { projects, log: svc().store.organizationCounts(oid, new Date(Date.now() - 864e5).toISOString()) })
  }
  organizationEmail.get = (c) => {
    const caller = orgCaller(app, organizationPrincipal(app, c.get('principal')), c.req.param('oid')!, 'administrator')
    c.header('Cache-Control', 'private, no-store')
    return c.json(orgView(caller.organization.id))
  }
  organizationEmail.patch = async (c) => { // TES-517: PATCH merges
    const p = organizationPrincipal(app, c.get('principal'))
    const caller = orgCaller(app, p, c.req.param('oid')!, 'administrator', { write: true })
    c.header('Cache-Control', 'private, no-store')
    const oid = caller.organization.id
    const { dryRun, verify, testTo, ...patch } = await json(c)
    const dry = flag(dryRun, 'dryRun') || c.req.query('dryRun') === 'true'
    if (testTo !== undefined && testTo !== null && !isEmail(testTo)) throw new SepareError(422, 'invalid_email', 'testTo must be an email address', { hint: '{ "testTo": "you@example.com" } sends the test email there' })
    const r = await putOrganizationEmail(app, oid, patch, { dryRun: dry, verify: flag(verify, 'verify'), by: caller.user?.id ?? caller.token?.id ?? null })
    if (r.saved) {
      app.activity.record({ action: 'organization.email_updated', organizationId: oid, actor: p, target: { type: 'email', id: oid },
        details: { kind: r.settings.kind, fields: r.fields, credentials: Object.keys(r.secrets).map((k) => `${k}:${r.secrets[k] === null ? 'removed' : 'set'}`), verified: !!r.verify } })
    }
    let test = null
    if (typeof testTo === 'string') {
      // Saved: through the stored transport. Dry run: through the unsaved one. Logged with the organization either way.
      const resolved = r.saved ? undefined : { scope: 'instance' as const, level: 'organization' as const, organizationId: oid, provider: r.settings.kind, transport: r.transport, from: r.from, replyTo: r.replyTo, settings: projectDefaults(null) }
      test = await svc().test(null, { to: testTo, organizationId: oid, ...(resolved ? { resolved } : {}) }, null)
      app.activity.record({ action: 'email.test_sent', organizationId: oid, actor: p, target: { type: 'email', id: test.message.id }, details: { provider: test.message.provider, status: test.message.status, dryRun: dry } })
    }
    return c.json({ ...orgView(oid), ...(dry ? { dryRun: true, preview: { settings: r.settings, from: r.from, replyTo: r.replyTo } } : {}), verify: r.verify, test })
  }
  organizationEmail.delete = (c) => {
    const p = organizationPrincipal(app, c.get('principal'))
    const caller = orgCaller(app, p, c.req.param('oid')!, 'administrator', { write: true })
    c.header('Cache-Control', 'private, no-store')
    // Removing is always allowed (also while organization transports are locked): the projects go back to the server's.
    if (resetOrganizationEmail(app, caller.organization.id)) {
      app.activity.record({ action: 'organization.email_reset', organizationId: caller.organization.id, actor: p, target: { type: 'email', id: caller.organization.id } })
    }
    return c.json(orgView(caller.organization.id))
  }

  // A test email through the transport the organization uses now: its own, or the server's while it has none (or
  // organization transports are off). Nothing is saved. The conversation with the server's transport stays with
  // instance admins: an organization administrator gets the result without it.
  organizationEmail.test = async (c) => {
    const p = organizationPrincipal(app, c.get('principal'))
    const caller = orgCaller(app, p, c.req.param('oid')!, 'administrator', { write: true })
    c.header('Cache-Control', 'private, no-store')
    const oid = caller.organization.id
    const { to } = await json(c)
    if (to !== undefined && to !== null && !isEmail(to)) throw new SepareError(422, 'invalid_email', 'to must be an email address', { hint: '{ "to": "you@example.com" } sends the test email there' })
    const test = await svc().test(null, { to: to ?? undefined, organizationId: oid }, null, caller.user?.email)
    const view = orgView(oid)
    const through = view.source === 'stored' && !view.locked ? 'organization' as const : 'server' as const
    app.activity.record({ action: 'email.test_sent', organizationId: oid, actor: p, target: { type: 'email', id: test.message.id }, details: { provider: test.message.provider, status: test.message.status, through } })
    const own = through === 'organization' || !!caller.user?.isInstanceAdmin
    // TES-692: the steps of the server's transport name its host: an organization administrator gets the outcome only.
    const steps = own ? test.steps : [{ id: 'send', title: 'Test email', status: test.ok ? 'ok' as const : 'fail' as const, message: test.ok ? 'The server\'s transport took the test email.' : test.error?.message ?? 'The test email was not sent', ...(!test.ok && test.error?.hint ? { hint: test.error.hint } : {}) }]
    return c.json({ ...test, transcript: own ? test.transcript : [], steps, through })
  }

  // ---------------------------------------------------------------- organization email log (TES-530, 0.77)
  // The organization's own mail: its invitations and test emails, the notices about it (quota, its tokens expiring).
  // Its projects' mail stays in each project's log. Administrators only (people and agents). The project log's rules:
  // a body only for who may read it (account mail with sign-in links: people only, never agents), and recipients
  // masked when the body is hidden.
  const orgReadable = (agent: boolean, r: { sensitive: boolean }): { ok: boolean; reason?: string } =>
    r.sensitive && agent ? { ok: false, reason: 'Invitations carry sign-in links: agents never see their body' } : { ok: true }
  const orgShown = (agent: boolean, r: MessageRow | ReturnType<EmailService['messageView']>) => {
    const view = 'body' in r ? svc().messageView(r as MessageRow) : r
    if (orgReadable(agent, view).ok) return view
    return masked(view)
  }
  organizationEmail.messages = (c) => {
    const caller = orgCaller(app, organizationPrincipal(app, c.get('principal')), c.req.param('oid')!, 'administrator')
    c.header('Cache-Control', 'private, no-store')
    const oid = caller.organization.id
    const f = { ...filterOf(c, null), organizationId: oid }
    // TES-604: agents see the recipients of invitations masked, so they do not search or sort by recipient either.
    if (caller.agent) {
      if (f.to || f.q?.includes('@') || c.req.query('sort') === 'to') throw new SepareError(403, 'forbidden', 'Agents cannot search or sort the organization\'s email log by recipient address', { hint: 'Search by subject or tag, or ask an administrator to look it up in the Studio' })
      f.searchRecipients = false
    }
    const list = svc().list(f)
    return c.json({ ...messagesAnswer({ ...list, messages: list.messages.map((m) => orgShown(!!caller.agent, m)) }, f), counts: svc().store.organizationLogCounts(oid, new Date(Date.now() - 30 * 864e5).toISOString()), templates: svc().store.templateCounts(null, new Date(Date.now() - 30 * 864e5).toISOString(), oid) })
  }
  organizationEmail.message = (c) => {
    const caller = orgCaller(app, organizationPrincipal(app, c.get('principal')), c.req.param('oid')!, 'administrator')
    c.header('Cache-Control', 'private, no-store')
    const r = svc().store.message(c.req.param('id')!)
    if (!r || r.projectId !== null || r.organizationId !== caller.organization.id) throw new SepareError(404, 'not_found', 'Email not found', { hint: 'GET /v1/organizations/:oid/email/messages lists the organization\'s mail; project mail is in the project\'s log' })
    // The server log's rule for the body (an invitation's only in the dev inbox, never to an agent); recipients are
    // masked only for agents (administrators manage the people they invite).
    return c.json(detail(null, r, { agent: !!caller.agent, userId: caller.user?.id ?? null, message: orgShown(!!caller.agent, r) }))
  }

  // ---------------------------------------------------------------- one-click unsubscribe (TES-530, 0.77; public)
  // GET shows a page with a button and changes nothing (mail scanners fetch links); POST (the button, or the mail app's
  // RFC 8058 one-click request with List-Unsubscribe=One-Click) turns the kind off. The signed token is the authority:
  // no session, no CSRF token (src/server/http.ts exempts the path), and the same answer for a wrong token on GET and POST.
  // Only links that do not work count (guessing): a valid link always works, also from an address over the limit (mail
  // apps send many one-click requests from a few addresses). The count is per server process (src/lib/rate-limit.ts):
  // with several processes, a guesser gets that many tries per process; a signature of 256 bits is not guessed anyway.
  const invalidLinks = new RateLimiter([{ limit: 30, windowMs: 60_000 }])
  const page = (c: Context<Env>, status: 200 | 404 | 429, html: string) => c.body(html, status, UNSUBSCRIBE_HEADERS)
  /** The link's person and kind; or why not: `limited` (too many links that did not work) or `invalid`. */
  const unsubscribeTarget = (c: Context<Env>) => {
    const token = c.req.param('token') ?? ''
    const t = readUnsubscribeToken(app, token)
    const user = t ? app.admin.userById(t.userId) : undefined
    if (t && user) return { ok: true as const, ...t, user, token }
    const ip = networkKey(clientIp(c)) // TES-598: IPv6 by /64
    if (!invalidLinks.allowed(ip)) return { ok: false as const, limited: true }
    invalidLinks.hit(ip)
    return { ok: false as const, limited: false }
  }
  http.get(`${UNSUBSCRIBE_PATH}:token`, { fromAnywhere: true }, (c) => {
    const t = unsubscribeTarget(c)
    if (!t.ok) return page(c, t.limited ? 429 : 404, unsubscribePage({ state: 'invalid', settings: notificationsUrl(app) }))
    const digestName = DEFINED_DIGEST.test(t.kind) ? digests(app).store.get(t.kind.slice('digest:'.length))?.definition.name ?? null : null
    return page(c, 200, unsubscribePage({ state: 'confirm', kind: t.kind, action: `${UNSUBSCRIBE_PATH}${t.token}`, settings: notificationsUrl(app), digestName }))
  })
  http.post(`${UNSUBSCRIBE_PATH}:token`, { fromAnywhere: true }, async (c) => {
    const html = (c.req.header('accept') ?? '').includes('text/html')
    const t = unsubscribeTarget(c)
    if (!t.ok) {
      if (html) return page(c, t.limited ? 429 : 404, unsubscribePage({ state: 'invalid', settings: notificationsUrl(app) }))
      if (t.limited) throw new SepareError(429, 'rate_limited', 'Too many unsubscribe links that do not work from this address; try again in a minute', { headers: { 'Retry-After': '60' }, hint: 'Copy the whole link from the email' })
      throw new SepareError(404, 'invalid_unsubscribe_link', 'This unsubscribe link is not valid', { hint: 'Copy the whole link from the email, or change your emails in Account › Notifications' })
    }
    const form = await c.req.text().catch(() => '')
    const oneClick = /(^|&|\r?\n|")List-Unsubscribe"?(\s*=\s*|\r?\n\r?\n)One-Click/i.test(form)
    // TES-819: one digest an administrator defined: the person's own choice, which no administrator can undo.
    if (DEFINED_DIGEST.test(t.kind)) {
      const id = t.kind.slice('digest:'.length)
      let changed = false
      let name: string | null = null
      try { const r = digests(app).choose(t.user, id, false, 'email'); changed = r.changed; name = r.digest.definition.name } catch { /* a deleted digest sends nothing more */ }
      if (html) return page(c, 200, unsubscribePage({ state: 'done', kind: t.kind, settings: notificationsUrl(app), already: !changed, digestName: name }))
      c.header('Cache-Control', 'no-store')
      return c.json({ unsubscribed: true, kind: t.kind, kinds: changed ? [t.kind] : [] })
    }
    const kinds = unsubscribeKinds(app, t.user, t.kind)
    if (kinds.length) {
      app.activity.record({ action: 'user.unsubscribed', via: 'api', actor: { kind: 'user', id: t.user.id, label: t.user.email }, target: { type: 'user', id: t.user.id },
        details: { kind: t.kind, kinds, oneClick } })
    }
    if (html) return page(c, 200, unsubscribePage({ state: 'done', kind: t.kind, settings: notificationsUrl(app), already: !kinds.length }))
    c.header('Cache-Control', 'no-store')
    return c.json({ unsubscribed: true, kind: t.kind, kinds })
  })

  instanceEmail.domainCheck = async (c) => {
    h.instanceAdmin(c)
    c.header('Cache-Control', 'private, no-store')
    const b = await json(c)
    return c.json(await svc().domainCheck(null, { domain: b.domain, selector: b.selector }))
  }
  // TES-715 (HTTP-3): the organization's sender domain: the From of the transport its mail goes through now.
  organizationEmail.domainCheck = async (c) => {
    const caller = orgCaller(app, organizationPrincipal(app, c.get('principal')), c.req.param('oid')!, 'administrator')
    c.header('Cache-Control', 'private, no-store')
    const b = await json(c)
    const view = orgView(caller.organization.id)
    const own = view.effective.level === 'organization'
    return c.json(await svc().domainCheck(null, { domain: b.domain || domainOf(view.effective.from) || undefined, selector: b.selector }, own ? { provider: view.settings.kind } : {}))
  }

  // ---------------------------------------------------------------- mount (TES-715, HTTP-3)
  // The same routes at …/email of each level, like activity.ts's: a level leaves out only what does not apply to it.
  for (const [base, l] of [['/v1/projects/:pid/email', projectEmail], ['/v1/organizations/:oid/email', organizationEmail], ['/v1/instance/email', instanceEmail]] as const) {
    http.get(base, l.get)
    http.patch(base, { dryRun: true }, l.patch)
    if (l.delete) http.delete(base, l.delete)
    http.post(`${base}/test`, l.test)
    http.post(`${base}/domain-check`, l.domainCheck)
    http.get(`${base}/messages`, l.messages)
    http.get(`${base}/messages/:id`, l.message)
    if (l.resend) http.post(`${base}/messages/:id/resend`, l.resend)
  }

  // TES-941: the message log of the whole server reads emails with the rules above.
  registerMessageLog(http, app, h, { reader, projectBody: (a, r) => bodyReadable(a, r, readsWith(a), readsNoteWith(a)), serverBody: serverBodyRule, masked, detail })
}
