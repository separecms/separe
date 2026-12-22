// TES-530: notices to people that the review of every email found missing, and the one way to send them.
// The conventions they follow (subject, one action, opt-out, deduplication, transport): docs/reference/emails.md.
//
//   - approvals waiting in Tasks (an automation's approval step): its assignees; 0.77: one reminder a day before the
//     approval times out
//   - a scheduled publish failed (one document or a release): the person who scheduled it
//   - a token expires within 7 days (personal, organization and server tokens): who created it
//   - the disk of a server host almost full: instance admins, once per episode and host
//   - an organization's storage or monthly API requests at 90% of the quota: its administrators, once per episode
//   - TES-925: projects whose backup by the organization's policy failed or is late: its administrators, once per project
//     until it succeeds again, one email per organization and hour
//   - 0.77: a webhook failing for 24 hours (the project's admins, once per streak), a newer release with security
//     fixes (instance admins, once per release), the site's certificate expiring within 14 days and the site address no
//     longer pointing at the server (install-script servers: instance admins, once per episode and host)
//
// Every notice goes to a person (an active account with a valid address) who has the kind switched on
// (src/email/notifications.ts), carries an idempotency key and the person's one-click unsubscribe link
// (src/email/unsubscribe.ts), and never throws: a notice that cannot be sent is logged in the email log (or the server
// log) and the work that triggered it goes on. A notice with a digest item waits for the person's daily digest when
// they chose one for its kind (src/digest/personal.ts). State that must survive the email log's retention (which streak,
// release or reminder was mailed) lives in the database: columns of the row it is about, or `notice:*` instance settings
// claimed with compare-and-set, so several server processes mail once between them.
import { statfsSync, existsSync } from 'node:fs'
import { hostname } from 'node:os'
import { dirname, resolve } from 'node:path'
import { isIP } from 'node:net'
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import type { Project, Dataset, User } from '../store/types.ts'
import type { EmailMessage } from './mailer.ts'
import { isEmail } from './mailer.ts'
import { deliveryOf, digestSchedule } from './notifications.ts'
import { stmt } from '../store/sqlite/db.ts'
import { agentCallWaitingEmail, approvalWaitingEmail, publishFailedEmail, tokenExpiringEmail, diskLowEmail, quotaNearEmail, organizationBackupsEmail, webhookFailingEmail, approvalReminderEmail, securityReleaseEmail,
  certificateExpiringEmail, domainMovedEmail, securityNoticeEmail, type Manage } from './templates.ts'
import { storageBytes, apiRequestsThisMonth } from '../organizations/usage.ts'
import { optOut } from './unsubscribe.ts'
import { holdForDigest, runDigests, type DigestItem } from '../digest/personal.ts'
import { nextDigestTime } from '../digest/schedule.ts'
import type { ApprovalRequest } from '../agent/credentials.ts'
import { outsideApprovers, outsideInboxUrl } from '../agent/approvals.ts' // TES-890
import { callDeciders } from '../agent/tool-call-tasks.ts' // TES-719
import { organizationBackups } from '../backups/organization.ts' // TES-925
import { taskAddress, tasksView } from '../inbox/paths.ts' // TES-879

const DAY = 864e5

/** The Studio's base URL. */
export const studio = (app: App) => `${app.config.publicUrl.replace(/\/$/, '')}/admin`
/** Where a person turns emails off. */
export const manageUrl = (app: App) => `${studio(app)}/account/notifications`
/** Where a person reviews their sessions (security notices). */
export const sessionsUrl = (app: App) => `${studio(app)}/account/sessions`
/** TES-597: where a person reviews their agent tokens and connected apps. */
export const agentAccessUrl = (app: App) => `${studio(app)}/account/connections`
/**
 * TES-596: a security notice to every active instance admin: someone became an instance admin, or got a credential
 * with the instance scope. It may be the only sign of a stolen session.
 */
export function noticeInstanceAdmins(app: App, event: string, detail: string, /** 2026-12-01: who did it, for the Details block */ by?: string | null): Promise<void> {
  // TES-673: the promise settles when every notice was handed to the transport (the CLI waits for it before it exits).
  return Promise.all(app.admin.listUsers().filter((x) => x.isInstanceAdmin && x.status === 'active').map((a) =>
    app.identity.mailer.send(securityNoticeEmail({ to: a.email, event, detail: `${detail} If you do not know about this change, review the server's users, agent access and your sessions.`, url: sessionsUrl(app),
      details: app.identity.details({ to: a.email, account: null, by: by ?? null }) }))
      .catch((e) => console.error('[separe] instance admin notice', (e as Error).message)))).then(() => undefined)
}
/** A Studio screen of a project in one dataset. */
export const projectUrl = (app: App, projectId: string, dataset: string, path: string) => `${studio(app)}/p/${encodeURIComponent(projectId)}/${encodeURIComponent(dataset)}/${path}`

/** A person who can get mail: an active account with a real address (not the local owner `…@separe` of CLI commands). */
const reachable = (u: User | undefined | null): u is User => !!u && u.status === 'active' && isEmail(u.email) && !u.email.endsWith('@separe')

interface PersonNotice {
  user: User | undefined | null
  kind: string
  /** null = server or organization mail. */
  projectId: string | null
  /** Organization mail: sent through the organization's transport when it has one. */
  organizationId?: string | null
  source: 'notification' | 'system' | 'form' | 'alert'
  ref?: Record<string, unknown>
  /** Unique per project (server mail: per server); the person's id is added. */
  key: string
  /** `manage`: the footer's links (Account › Notifications and the person's unsubscribe link for this kind). */
  message: (to: string, manage: Manage) => EmailMessage
  /** TES-530 (0.77): what the daily digest shows instead, when the person chose it for this kind (DIGEST_KINDS). */
  digest?: DigestItem
  /** The digest's deduplication key, when it is not `<kind>:<key>` (TES-671: the item notices, whose key starts with the kind). */
  digestKey?: string
  /**
   * TES-671: the item's own limit (one email per person and thread in 15 minutes, …), asked right before the email is
   * written, never for a person who gets none or whose notice waits for the digest. It marks the item as emailed in
   * the same statement as the check, so two processes send once. false: this notice stays in the app.
   */
  claim?: () => boolean
}

type NoticeResult = 'sent' | 'digest' | 'skipped' | 'failed'

const noticeFailed = (n: PersonNotice, e: unknown): 'failed' => {
  console.error(`[separe] ${n.kind} email to ${n.user?.id ?? 'nobody'} failed: ${(e as Error).message}`)
  return 'failed'
}

/**
 * notifyPerson for callers that cannot wait: every decision (who gets mail, the digest, the claim) is made before it
 * returns, and only the result of an email that goes out now comes as a promise (`sent` or `failed`, never rejected).
 */
export function startNotice(app: App, n: PersonNotice): Exclude<NoticeResult, 'sent'> | Promise<'sent' | 'failed'> {
  const u = n.user
  try {
    if (!reachable(u)) return 'skipped'
    const where = deliveryOf(app, u.id, n.kind)
    if (where === 'off') return 'skipped'
    // An item with a deadline waits only when the digest comes well before it (else it goes out now).
    if (where === 'digest' && n.digest && !(n.digest.deadline && Date.parse(n.digest.deadline) < nextDigest(app, u) + DIGEST_MARGIN_MS)) {
      holdForDigest(app, u.id, n.kind, n.projectId, n.digestKey ?? `${n.kind}:${n.key}`, n.digest)
      return 'digest'
    }
    if (n.claim && !n.claim()) return 'skipped'
    const opt = optOut(app, u, n.kind)
    const msg = n.message(u.email, { settings: opt.settings, unsubscribe: opt.unsubscribe })
    return app.email.send({ projectId: n.projectId, source: n.source, ref: { ...(n.ref ?? {}), userId: u.id }, sensitive: false, ...(n.organizationId ? { organizationId: n.organizationId } : {}),
      idempotencyKey: `${n.key}:${u.id}`, message: { ...msg, headers: { ...(msg.headers ?? {}), ...opt.headers } } }).then(() => 'sent' as const, (e) => noticeFailed(n, e))
  } catch (e) {
    return noticeFailed(n, e)
  }
}

/**
 * Send one notice to one person (see the file header). `sent`: logged (also an earlier message with the same key);
 * `digest`: held for the person's daily digest; `skipped`: nobody to send to, the person turned the kind off, or the
 * item's own limit (`claim`) keeps it in the app; `failed`: it could not be logged (try again later).
 */
export async function notifyPerson(app: App, n: PersonNotice): Promise<NoticeResult> { return startNotice(app, n) }

/** How long before a deadline the person's digest must come for an item to wait for it. */
const DIGEST_MARGIN_MS = 6 * 3600e3
const nextDigest = (app: App, u: User) => { const s = digestSchedule(app, u); return nextDigestTime(Date.now(), s.hour, s.timeZone) }

/** May this access read the document `id` of the dataset (its draft or published version)? */
function readsDocument(app: App, project: Project, ds: Dataset, access: Access, id: string): boolean {
  if (!access.perms.has('content:read') || (access.datasets && !access.datasets.includes(ds.name))) return false
  const raw = app.store.load(ds)
  const doc = raw.get(`drafts.${id}`) ?? raw.get(id)
  return !!doc && app.content.canRead({ project, ds, access }, doc)
}

// ------------------------------------------------------------------------------------------------ approvals

/**
 * The people an approval task waits for: active members whose role, custom role, user id or email the assignees name.
 * When none of them is a member (a role nobody has), the project's owners and admins, who may always decide, and when
 * the project has none of those either, the administrators of its organization (they are admin in every project of it).
 */
export function approvers(app: App, projectId: string, assignees: { roles?: string[]; users?: string[] }): User[] {
  const roles = new Set(assignees.roles ?? [])
  const users = new Set((assignees.users ?? []).map((x) => x.toLowerCase()))
  const members = app.admin.members(projectId).filter((m) => m.status === 'active')
  const named = members.filter((m) => {
    if (users.has(m.id.toLowerCase()) || users.has(m.email.toLowerCase()) || roles.has(m.role)) return true
    const custom = app.identity.userAccess(projectId, m)?.customRole
    return !!custom && (roles.has(custom.name) || roles.has(custom.id))
  })
  if (named.length) return named
  const admins = members.filter((m) => m.role === 'owner' || m.role === 'admin')
  if (admins.length) return admins
  const oid = app.identity.orgs.ofProject(projectId)
  return oid ? orgAdministrators(app, oid).filter((u) => app.identity.userAccess(projectId, u)?.perms.has('admin')) : []
}

/**
 * An approval step opened a task: tell the people it waits for (fire and forget; the run goes on waiting). The subject
 * never has the task's title (it often names the document, and the email log shows subjects to everyone with
 * email:read); the body has it only for people who may read the run's document.
 */
export function notifyApproval(app: App, project: Project, ds: Dataset, t: { id: string; automationId: string; title: string; documentId?: string | null; dueAt?: string | null; assignees: { roles?: string[]; users?: string[] } }, automation: string): void {
  const url = projectUrl(app, project.id, ds.name, taskAddress(t.id))
  const brand = app.email.brand(project.id)
  void (async () => {
    await Promise.resolve() // after the step's own writes
    for (const user of approvers(app, project.id, t.assignees).slice(0, 50)) {
      const access = app.identity.userAccess(project.id, user)
      const named = !t.documentId || (!!access && readsDocument(app, project, ds, access, t.documentId))
      await notifyPerson(app, { user, kind: 'tasks.approval', projectId: project.id, source: 'notification', ref: { automationId: t.automationId, taskId: t.id }, key: `approval:${t.id}`,
        message: (to, manage) => approvalWaitingEmail({ to, project: project.name, automation, title: named ? t.title : null, dueAt: t.dueAt ?? null, url, brand, manage }),
        digest: { line: named ? `“${automation}” waits for your decision: ${t.title}` : `“${automation}” waits for your decision`, safeLine: `“${automation}” waits for your decision`, url, dataset: ds.name, documentId: t.documentId ?? null,
          taskId: t.id, deadline: t.dueAt ?? null } })
    }
  })().catch((e) => console.error('[separe] approval emails failed:', (e as Error).message))
}

/**
 * TES-694: an agent's call outside projects waits at an organization or at the instance (src/agent/approvals.ts): tell
 * the people who may decide it (outsideApprovers: the approval rules of the level included), once per request (fire and
 * forget; the agent goes on waiting). An organization request goes to its administrators through the organization's
 * transport, or to the instance admins when they cannot decide it alone; an instance request to the instance admins. The content rules of the approval email of an automation: the subject and
 * the body name the tool and where it waits, never its arguments. Never held for the digest: an agent waits for it.
 */
export function notifyAgentCallWaiting(app: App, r: ApprovalRequest, tool: string): void {
  if (r.projectId) return notifyProjectCallWaiting(app, r, r.projectId, tool)
  const oid = r.scope === 'organization' ? r.organizationId : null
  const org = oid ? app.identity.orgs.get(oid) : undefined
  const people = outsideApprovers(app, r).filter(reachable)
  const url = outsideInboxUrl(app, r.id)
  void (async () => {
    await Promise.resolve() // after the request is stored
    for (const user of people.slice(0, 50)) {
      await notifyPerson(app, { user, kind: 'tasks.approval', projectId: null, organizationId: oid, source: 'notification', ref: { approvalId: r.id, scope: r.scope, ...(oid ? { organizationId: oid } : {}) }, key: `agent-approval:${r.id}`,
        message: (to, manage) => agentCallWaitingEmail({ to, organization: oid ? org?.name ?? oid : null, agent: r.credential.label || 'An agent', tool, expiresAt: r.expiresAt, url, manage }) })
    }
  })().catch((e) => console.error('[separe] agent approval emails failed:', (e as Error).message))
}

/**
 * TES-719: an agent's call in a project waits in its Tasks: tell the people who may decide it (callDeciders: members and
 * organization administrators who pass the decision's own checks, else the instance admins), once per request, through
 * the project's transport and brand. The same content rules as above; never held for the digest.
 */
function notifyProjectCallWaiting(app: App, r: ApprovalRequest, projectId: string, tool: string): void {
  const project = app.admin.project(projectId)
  if (!project) return
  const dataset = typeof r.args.dataset === 'string' && app.admin.dataset(projectId, r.args.dataset) ? r.args.dataset : project.settings.defaultDataset
  const url = projectUrl(app, projectId, dataset, tasksView('requests'))
  void (async () => {
    await Promise.resolve() // after the request is stored
    const brand = app.email.brand(projectId)
    for (const user of callDeciders(app, r).slice(0, 50)) {
      await notifyPerson(app, { user, kind: 'tasks.approval', projectId, source: 'notification', ref: { approvalId: r.id, scope: 'project' }, key: `agent-approval:${r.id}`,
        message: (to, manage) => agentCallWaitingEmail({ to, organization: null, project: project.name, agent: r.credential.label || 'An agent', tool, expiresAt: r.expiresAt, url, brand, manage }) })
    }
  })().catch((e) => console.error('[separe] agent approval emails failed:', (e as Error).message))
}

// ------------------------------------------------------------------------------------------------ scheduled publishing

/**
 * A scheduled publish failed: tell the person who scheduled it, while they are still a member who reads the dataset.
 * `what` names the release or the document, or answers null when that person may not read the document: the email
 * then says "a document" and leaves the error out (it can quote the document).
 */
export function notifyPublishFailed(app: App, project: Project, ds: Dataset, f: { scheduledBy: string; key: string; action: 'publish' | 'unpublish'; what: (access: Access) => string | null; error: string; path: string }): void {
  const user = app.admin.userById(f.scheduledBy)
  if (!reachable(user)) return
  const access = app.identity.userAccess(project.id, user)
  if (!access || !access.perms.has('content:read') || (access.datasets && !access.datasets.includes(ds.name))) return
  let what: string | null
  try { what = f.what(access) } catch { return }
  const url = projectUrl(app, project.id, ds.name, f.path)
  void notifyPerson(app, { user, kind: 'publishing.failed', projectId: project.id, source: 'notification', ref: { dataset: ds.name }, key: f.key,
    message: (to, manage) => publishFailedEmail({ to, project: project.name, action: f.action, what: what ?? 'a document', error: what === null ? null : f.error, url, brand: app.email.brand(project.id), manage }) })
}

// ------------------------------------------------------------------------------------------------ periodic checks

type Outcome = Awaited<ReturnType<typeof notifyPerson>>

/** The checks of the hourly `notices` job. Each is independent: one failing does not stop the others. */
export async function runNotices(app: App, now = Date.now(), measure: Measure = {}): Promise<void> {
  for (const check of [tokenNotices, diskNotice, quotaNotices, backupNotices, webhookNotices, approvalReminders, securityNotice, siteNotices]) {
    try { await check(app, now, measure) } catch (e) { console.error(`[separe] notices (${check.name}) failed: ${(e as Error).message}`) }
  }
}

interface DiskReading { free: number; total: number; path: string; /** The machine (default: this process's host name). */ host?: string }
/** What the site checks found (src/setup/site-address.ts: the certificate probe and the DNS records). */
export interface SiteReading {
  /** The site address's host name. */
  host: string
  /** This machine (several hosts can share one database; the DNS check compares this one's addresses). */
  machine: string
  /** The certificate's end (ISO), or null when the probe got no certificate (nothing is concluded then). */
  certificateValidTo: string | null
  /** The A and AAAA records; `definitive`: the answer was records or "no such name" (not a timeout or a server failure). */
  dns: { addresses: string[]; definitive: boolean }
  /** SEPARE_SERVER_IPS of this machine. */
  serverIps: string[]
}
/** The newest releases the update check found (src/updates/check.ts), with whether each has security fixes and what they are. */
export interface UpdateReading { current: string; versions: { version: string; security: boolean; fixes?: string[] }[] }
/**
 * What the checks measure; tests pass their own numbers (null: skip the check). Network checks (the update check, the
 * certificate and DNS) run only when given: startNotices passes the real ones, tests inject theirs.
 */
export interface Measure {
  disk?: () => DiskReading | null
  usage?: { storageBytes?: (organizationId: string) => number; apiRequests?: (organizationId: string) => number }
  updates?: () => Promise<UpdateReading | null>
  site?: () => Promise<SiteReading | null>
}

/** Free space of the disk that holds the data directory on this host. */
function measureDisk(app: App): DiskReading | null {
  let dir = resolve(app.config.dataDir)
  while (!existsSync(dir) && dirname(dir) !== dir) dir = dirname(dir)
  const s = statfsSync(dir)
  const total = Number(s.blocks) * Number(s.bsize)
  return total ? { free: Number(s.bavail) * Number(s.bsize), total, path: dir, host: hostname() } : null
}

/** Does a certificate with these names (subjectAltName) cover the host? A wildcard covers one label. */
export function certificateCovers(names: string[], host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '')
  return names.some((raw) => {
    const n = raw.toLowerCase()
    if (n === h) return true
    if (!n.startsWith('*.')) return false
    const rest = n.slice(1) // ".example.com"
    return h.endsWith(rest) && h.length > rest.length && !h.slice(0, h.length - rest.length).includes('.')
  })
}

/** The real network readings of the job (tests inject theirs; the gating is tested with this one). */
export async function realMeasure(app: App): Promise<Measure> {
  const { checkForUpdates } = await import('../updates/check.ts')
  const site = await import('../setup/site-address.ts')
  const { resolve4, resolve6 } = await import('node:dns/promises')
  return {
    // The update check's own cache (a day) and switch (SEPARE_UPDATE_CHECK=0): at most one request a day.
    updates: async () => {
      const c = await checkForUpdates({ dataDir: app.config.dataDir })
      return c.status === 'ok' ? { current: c.current, versions: c.versions.map((v) => ({ version: v.version, security: (v.notes?.security ?? 0) > 0, fixes: v.notes?.fixes ?? [] })) } : null
    },
    site: async () => {
      const view = site.siteAddressView(app)
      const host = view.host
      // Install-script servers only: Caddy in front and the server's addresses known; a domain, not an IP or a local name.
      if (!view.tls.onDemand || !view.serverIps.length || !host || isIP(host) || host === 'localhost' || host.endsWith('.localhost')) return null
      const cert = await site.probeCertificate(host, 443, 15_000)
      const lookup = async (f: (h: string) => Promise<string[]>) => {
        try { return { list: await f(host), definitive: true } } catch (e) { const code = (e as { code?: string }).code; return { list: [] as string[], definitive: code === 'ENOTFOUND' || code === 'ENODATA' } }
      }
      const [a, aaaa] = await Promise.all([lookup(resolve4), lookup(resolve6)])
      // Only the site's own certificate counts (a default or another site's one says nothing about this one).
      return { host, machine: hostname(), certificateValidTo: certificateCovers(cert.names, host) ? cert.validTo : null, dns: { addresses: [...a.list, ...aaaa.list], definitive: a.definitive && aaaa.definitive }, serverIps: view.serverIps }
    },
  }
}

/**
 * The hourly `notices` job (tokens, disk, quotas, webhooks, approval reminders, security releases, the site's
 * certificate and address) and the `digests` job every 15 minutes (src/digest/personal.ts).
 */
export function startNotices(app: App, intervalMs = 3600_000): () => void {
  const stopNotices = app.jobs.every('notices', { intervalMs, firstMs: 5 * 60_000, run: async () => runNotices(app, Date.now(), await realMeasure(app)) })
  const stopDigests = app.jobs.every('digests', { intervalMs: 15 * 60_000, firstMs: 2 * 60_000, run: () => runDigests(app) })
  return () => { stopNotices(); stopDigests() }
}

/**
 * Tokens that expire in the next 7 days and still work: one email per token and expiry date. A token made to live 7
 * days or less is left out: its expiry is no news to the person who just chose it.
 */
async function tokenNotices(app: App, now: number, _measure: Measure): Promise<void> {
  const db = app.admin.db
  const from = new Date(now).toISOString(), to = new Date(now + 7 * DAY).toISOString()
  const longLived = (r: Record<string, string>) => Date.parse(r.created_at) < Date.parse(r.expires_at) - 7 * DAY
  const admins = () => app.admin.listUsers().filter((u) => u.isInstanceAdmin && reachable(u))
  // Personal agent tokens (Account › Connections): their owner.
  for (const r of (stmt(db, "SELECT id, user_id, label, created_at, expires_at FROM personal_tokens WHERE kind = 'pat' AND expires_at IS NOT NULL AND expires_at > ? AND expires_at <= ? ORDER BY expires_at LIMIT 500").all(from, to) as Record<string, string>[]).filter(longLived)) {
    await notifyPerson(app, { user: app.admin.userById(r.user_id), kind: 'tokens.expiring', projectId: null, source: 'system', ref: { tokenId: r.id }, key: `token-expiring:${r.id}:${r.expires_at}`,
      message: (addr, manage) => tokenExpiringEmail({ to: addr, label: r.label, what: 'personal agent token', place: 'your account', expiresAt: r.expires_at, url: `${studio(app)}/account/connections`, manage }) })
  }
  // Server tokens (Server admin › Security › API): who created it while an instance admin, else every instance admin.
  for (const r of (stmt(db, 'SELECT id, label, created_by, created_at, expires_at FROM instance_tokens WHERE revoked_at IS NULL AND expires_at > ? AND expires_at <= ? ORDER BY expires_at LIMIT 500').all(from, to) as Record<string, string>[]).filter(longLived)) {
    const creator = r.created_by ? app.admin.userById(r.created_by) : undefined
    for (const user of creator?.isInstanceAdmin && reachable(creator) ? [creator] : admins()) {
      await notifyPerson(app, { user, kind: 'tokens.expiring', projectId: null, source: 'system', ref: { tokenId: r.id }, key: `token-expiring:${r.id}:${r.expires_at}`,
        message: (addr, manage) => tokenExpiringEmail({ to: addr, label: r.label, what: 'server token', place: hostOf(app.config.publicUrl), expiresAt: r.expires_at, url: `${studio(app)}/instance/tokens`, manage }) })
    }
  }
  // Organization tokens: who created it while an administrator there, else the organization's administrators.
  for (const r of (stmt(db, 'SELECT id, organization_id, label, created_by, created_at, expires_at FROM organization_tokens WHERE expires_at IS NOT NULL AND expires_at > ? AND expires_at <= ? ORDER BY expires_at LIMIT 500').all(from, to) as Record<string, string>[]).filter(longLived)) {
    const org = app.identity.orgs.get(r.organization_id)
    if (!org || org.suspendedAt) continue // a suspended organization sends no mail
    const people = orgAdministrators(app, org.id)
    const creator = people.find((u) => u.id === r.created_by)
    for (const user of creator ? [creator] : people) {
      await notifyPerson(app, { user, kind: 'tokens.expiring', projectId: null, organizationId: org.id, source: 'system', ref: { tokenId: r.id, organizationId: org.id }, key: `token-expiring:${r.id}:${r.expires_at}`,
        message: (addr, manage) => tokenExpiringEmail({ to: addr, label: r.label, what: 'organization token', place: org.name, expiresAt: r.expires_at, url: `${studio(app)}/organizations/${encodeURIComponent(org.id)}/settings/tokens`, manage }) })
    }
  }
}

/** Active administrators of an organization who can get mail. */
export function orgAdministrators(app: App, organizationId: string): User[] {
  return app.identity.orgs.members(organizationId).filter((m) => m.role === 'administrator' && m.status === 'active').map((m) => app.admin.userById(m.userId)).filter(reachable)
}

function hostOf(url: string): string { try { return new URL(url).host || url } catch { return url } }
const gib = (n: number) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : `${Math.round(n / 1024 ** 2)} MB`)
const pct = (n: number) => `${n < 10 ? n.toFixed(1) : Math.round(n)}%`

/**
 * One condition that comes and goes (a disk, a quota): `low` opens an episode and mails once; the episode ends when
 * `clear` holds. The episode lives in the instance settings (`notice:<name>`), claimed with compare-and-set so that two
 * server processes mail once between them. When a message could not be logged, the episode keeps `retry` and the next
 * check sends again (with the same keys, so the people who got it get nothing twice).
 */
async function episode(app: App, name: string, state: 'low' | 'clear' | 'between', now: number, send: (since: string) => Promise<boolean>): Promise<void> {
  const key = `notice:${name}`
  // TES-530 (0.77): a condition that flaps (clears and comes back within hours) mails at most once a day: the time of
  // the last email of this condition is kept apart from the episode, which a clear deletes.
  const sentKey = `notice-sent:${name}`
  const sent = () => app.admin.settings.setRaw(sentKey, new Date(now).toISOString())
  const cur = app.admin.settings.raw(key, { fresh: true }) ?? null
  if (state === 'clear') { if (cur !== null) app.admin.settings.delete(key); return }
  if (cur !== null) {
    let open: { since?: string; retry?: boolean } = {}
    try { open = JSON.parse(cur) } catch { /* rewritten below */ }
    if (state !== 'low' || !open.retry || !open.since) return
    const again = JSON.stringify({ since: open.since, retry: 'sending' })
    if (!app.admin.settings.compareAndSet(key, cur, again)) return
    const ok = await send(open.since)
    if (ok) sent()
    app.admin.settings.compareAndSet(key, again, JSON.stringify(ok ? { since: open.since } : { since: open.since, retry: true }))
    return
  }
  if (state !== 'low') return
  const since = new Date(now).toISOString()
  const claimed = JSON.stringify({ since })
  if (!app.admin.settings.compareAndSet(key, null, claimed)) return
  const last = Date.parse(app.admin.settings.raw(sentKey, { fresh: true }) ?? '')
  if (Number.isFinite(last) && now - last < EPISODE_COOL_DOWN_MS) return // the episode is open, quietly
  if (await send(since)) sent()
  else app.admin.settings.compareAndSet(key, claimed, JSON.stringify({ since, retry: true }))
}
/** At most one email a day for one condition, however often it clears and comes back. */
const EPISODE_COOL_DOWN_MS = DAY

/** Every recipient's notice was logged (or skipped on purpose). */
async function all(results: Promise<Outcome>[]): Promise<boolean> {
  return (await Promise.all(results)).every((r) => r !== 'failed')
}

/**
 * The disk of the data directory on this host: the doctor's warning (under 2 GB or 10% free) opens an episode; 3 GB
 * and 12% free close it. Each host and directory has its own episode: several hosts on one database each measure their
 * own disk.
 */
async function diskNotice(app: App, now: number, measure: Measure): Promise<void> {
  const d = (measure.disk ?? (() => measureDisk(app)))()
  if (!d) return
  const { free, total, path: dir } = d
  const host = d.host ?? hostname()
  const p = (free / total) * 100
  const state = free < 2 * 1024 ** 3 || p < 10 ? 'low' : free >= 3 * 1024 ** 3 && p >= 12 ? 'clear' : 'between'
  await episode(app, `disk:${host}:${dir}`, state, now, async (since) => {
    const results: Promise<Outcome>[] = []
    for (const user of app.admin.listUsers().filter((u) => u.isInstanceAdmin)) {
      results.push(notifyPerson(app, { user, kind: 'server.alerts', projectId: null, source: 'system', ref: { check: 'disk', host }, key: `disk-low:${host}:${dir}:${since}`,
        message: (to, manage) => diskLowEmail({ to, server: app.config.publicUrl, host, free: gib(free), total: gib(total), percent: pct(p), path: dir, url: `${studio(app)}/instance/database`, manage }) }))
    }
    return all(results)
  })
}

/** Organization quotas that grow on their own: storage and this month's API requests; 90% opens an episode, under 80% closes it. */
async function quotaNotices(app: App, now: number, measure: Measure): Promise<void> {
  for (const org of app.identity.orgs.list()) {
    if (org.suspendedAt) continue
    const q = org.quotas ?? {}
    const checks: { id: string; label: string; effect: string; limit: number | null | undefined; used: () => number; fmt: (n: number) => string }[] = [
      { id: 'storageBytes', label: 'storage', effect: 'new uploads are refused', limit: q.storageBytes, used: () => (measure.usage?.storageBytes ?? ((id: string) => storageBytes(app, id, true)))(org.id), fmt: gib },
      { id: 'apiRequestsPerMonth', label: 'monthly API request', effect: 'API requests of its projects are refused until the next month', limit: q.apiRequestsPerMonth, used: () => (measure.usage?.apiRequests ?? ((id: string) => apiRequestsThisMonth(app, id)))(org.id), fmt: (n) => n.toLocaleString('en') },
    ]
    for (const c of checks) {
      if (!c.limit || c.limit <= 0) { await episode(app, `quota:${org.id}:${c.id}`, 'clear', now, async () => true); continue }
      const used = c.used()
      const ratio = used / c.limit
      await episode(app, `quota:${org.id}:${c.id}`, ratio >= 0.9 ? 'low' : ratio < 0.8 ? 'clear' : 'between', now, async (since) => {
        const results: Promise<Outcome>[] = []
        for (const user of orgAdministrators(app, org.id)) {
          results.push(notifyPerson(app, { user, kind: 'organizations.quota', projectId: null, organizationId: org.id, source: 'system', ref: { organizationId: org.id, quota: c.id }, key: `quota:${org.id}:${c.id}:${since}`,
            message: (to, manage) => quotaNearEmail({ to, organization: org.name, quota: c.label, effect: c.effect, used: c.fmt(used), limit: c.fmt(c.limit!), percent: pct(ratio * 100), url: `${studio(app)}/organizations/${encodeURIComponent(org.id)}/settings/usage`, manage }) }))
        }
        return all(results)
      })
    }
  }
}

/** One email per organization in this time (the job runs hourly in every server process). */
const BACKUP_NOTICE_GAP_MS = 50 * 60_000
/** The projects an email names; the rest are counted. */
const BACKUP_NOTICE_PROJECTS = 10

/**
 * TES-925: projects whose backup by the organization's policy failed or is late and nobody was told about yet. The
 * claim on the policy's row lets one process send; the projects are marked once the emails are logged, and a success
 * clears the mark. The activity event reaches the notification rules and channels of the organization.
 */
async function backupNotices(app: App, now: number, _measure: Measure): Promise<void> {
  const backups = organizationBackups(app)
  for (const policy of backups.store.policies()) {
    if (!policy.enabled || (policy.lastAlertAt && now - Date.parse(policy.lastAlertAt) < BACKUP_NOTICE_GAP_MS)) continue
    const org = app.identity.orgs.get(policy.organizationId)
    if (!org || org.suspendedAt) continue // a suspended organization sends no mail
    const fresh = backups.problems(org.id, new Date(now)).filter((p) => !p.told)
    const at = new Date(now).toISOString()
    if (!fresh.length || !backups.store.claimAlert(org.id, policy.lastAlertAt, at)) continue
    const projects = fresh.slice(0, BACKUP_NOTICE_PROJECTS).map((p) => ({ name: p.name, status: p.status as 'failing' | 'late', lastSuccess: p.lastSuccessAt ? `${p.lastSuccessAt.slice(0, 16).replace('T', ' ')} UTC` : null, error: p.error }))
    const ok = await all(orgAdministrators(app, org.id).map((user) => notifyPerson(app, { user, kind: 'organizations.backups', projectId: null, organizationId: org.id, source: 'system', ref: { organizationId: org.id }, key: `organization-backups:${org.id}:${at}`,
      message: (to, manage) => organizationBackupsEmail({ to, organization: org.name, projects, more: fresh.length - projects.length, url: `${studio(app)}/organizations/${encodeURIComponent(org.id)}/settings/backups`, manage }) })))
    if (!ok) continue // tried again in an hour
    backups.markAlerted(fresh.map((p) => p.id), at)
    app.activity.record({ action: 'organization.backup.failed', organizationId: org.id, target: { type: 'organization', id: org.id }, details: { name: org.name, projects: fresh.length, failing: fresh.filter((p) => p.status === 'failing').map((p) => p.id), late: fresh.filter((p) => p.status === 'late').map((p) => p.id) } })
  }
}

// ------------------------------------------------------------------------------------------------ 0.77: more checks

/**
 * The people who administer a project: its active owners and admins; when it has none, its organization's
 * administrators (they are admin in every project of it). Only people whose access still has `admin`.
 */
function projectAdmins(app: App, projectId: string): User[] {
  const admin = (u: User) => reachable(u) && !!app.identity.userAccess(projectId, u)?.perms.has('admin')
  const members = app.admin.members(projectId).filter((m) => m.status === 'active' && (m.role === 'owner' || m.role === 'admin')).filter(admin)
  if (members.length) return members
  // Nobody of the project can be reached (no owner or admin, or none with a working address): its organization's.
  const oid = app.identity.orgs.ofProject(projectId)
  return oid ? orgAdministrators(app, oid).filter(admin) : []
}
/** Projects whose organization is not suspended (a SQL condition on `p`, so a LIMIT never fills with skipped rows). */
const NOT_SUSPENDED = 'NOT EXISTS (SELECT 1 FROM organizations so WHERE so.id = p.organization_id AND so.suspended_at IS NOT NULL)'

/**
 * Webhooks that have failed for 24 hours (src/store/sqlite/admin-store.ts finishDelivery): at least two failed attempts,
 * the last one a day or more after the first of the streak (failing_span_at), and no success since (a success ends the
 * streak). One email per streak to the project's admins. Claimed on the row (failing_notified = failing_since), so two
 * processes mail once and the email log's retention does not matter; a streak whose emails could not be logged is
 * released and tried again. A webhook an admin switched off is left alone; one Separe switched off after 50 failures
 * is reported. Rows that cannot be mailed are filtered in SQL, so the LIMIT never starves the others.
 */
async function webhookNotices(app: App, now: number, _measure: Measure): Promise<void> {
  const db = app.admin.db
  const rows = stmt(db, `SELECT w.id, w.project_id, w.name, w.enabled, w.consecutive_failures, w.failing_since, ds.name AS dataset FROM webhooks w JOIN projects p ON p.id = w.project_id
    LEFT JOIN datasets ds ON ds.id = w.dataset_id
    WHERE w.failing_span_at IS NOT NULL AND w.failing_span_at <= ? AND w.last_failed_at >= w.failing_span_at AND w.consecutive_failures >= 2
      AND (w.failing_notified IS NULL OR w.failing_notified <> w.failing_since)
      AND (w.enabled = 1 OR w.consecutive_failures >= 50) AND p.archived_at IS NULL AND p.deleted_at IS NULL AND ${NOT_SUSPENDED} ORDER BY w.failing_since LIMIT 200`).all(new Date(now).toISOString()) as Record<string, any>[]
  for (const w of rows) {
    const claimed = Number(stmt(db, 'UPDATE webhooks SET failing_notified = failing_since WHERE id = ? AND failing_since = ? AND (failing_notified IS NULL OR failing_notified <> failing_since)').run(w.id, w.failing_since).changes)
    if (!claimed) continue
    const project = app.admin.project(w.project_id)!
    const last = stmt(db, 'SELECT last_status FROM webhook_deliveries WHERE webhook_id = ? AND attempts > 0 ORDER BY COALESCE(completed_at, created_at) DESC LIMIT 1').get(w.id) as { last_status?: number | null } | undefined
    const dataset = String(w.dataset ?? 'production')
    const url = projectUrl(app, project.id, dataset, `settings/api/webhooks?hook=${encodeURIComponent(w.id)}`)
    const brand = app.email.brand(project.id)
    const results: Promise<Outcome>[] = []
    for (const user of projectAdmins(app, project.id).slice(0, 50)) {
      results.push(notifyPerson(app, { user, kind: 'webhooks.failing', projectId: project.id, source: 'notification', ref: { webhookId: w.id, dataset }, key: `webhook-failing:${w.id}:${w.failing_since}`,
        message: (to, manage) => webhookFailingEmail({ to, project: project.name, webhook: String(w.name), dataset, since: w.failing_since, failures: Number(w.consecutive_failures), lastStatus: last?.last_status ? Number(last.last_status) : null,
          disabled: !Number(w.enabled), url, brand, manage }) }))
    }
    if (!(await all(results))) stmt(db, 'UPDATE webhooks SET failing_notified = NULL WHERE id = ? AND failing_notified = ?').run(w.id, w.failing_since)
  }
}

/**
 * Approvals that time out within a day: one reminder to the people they wait for (the "Approval waiting" recipients,
 * the title only for readers of the run's document). Only approvals that waited at least two days in all (a shorter
 * one got its first email recently), only while still open (checked again right before each email), never held for
 * the digest. Claimed on the task (reminded_at).
 */
async function approvalReminders(app: App, now: number, _measure: Measure): Promise<void> {
  const db = app.admin.db
  const rows = stmt(db, `SELECT t.id, t.project_id, t.automation_id, t.title, t.document_id, t.assignees, t.due_at, t.created_at, r.dataset, a.title AS automation
    FROM automation_tasks t JOIN automation_runs r ON r.id = t.run_id JOIN projects p ON p.id = t.project_id
    LEFT JOIN automations a ON a.project_id = t.project_id AND a.id = t.automation_id
    WHERE t.status = 'open' AND t.reminded_at IS NULL AND t.due_at IS NOT NULL AND t.due_at > ? AND t.due_at <= ? AND r.status = 'waiting' AND p.archived_at IS NULL AND p.deleted_at IS NULL AND ${NOT_SUSPENDED}
    ORDER BY t.due_at LIMIT 200`).all(new Date(now).toISOString(), new Date(now + DAY).toISOString()) as Record<string, any>[]
  for (const t of rows) {
    const at = new Date(now).toISOString()
    // Claimed first: a task that gets no reminder (too short, its dataset gone) is settled too and not read again.
    if (!Number(stmt(db, "UPDATE automation_tasks SET reminded_at = ? WHERE id = ? AND status = 'open' AND reminded_at IS NULL").run(at, t.id).changes)) continue
    if (Date.parse(t.due_at) - Date.parse(t.created_at) < 2 * DAY) continue
    const project = app.admin.project(t.project_id)!
    const ds = app.admin.datasets(project.id).find((d) => d.name === t.dataset)
    if (!ds) continue
    let assignees: { roles?: string[]; users?: string[] } = {}
    try { assignees = JSON.parse(t.assignees) } catch { /* nobody named: the owners and admins */ }
    const url = projectUrl(app, project.id, ds.name, taskAddress(t.id))
    const brand = app.email.brand(project.id)
    const automation = String(t.automation ?? t.automation_id)
    const results: Outcome[] = []
    for (const user of approvers(app, project.id, assignees).slice(0, 50)) {
      const open = stmt(db, 'SELECT status FROM automation_tasks WHERE id = ?').get(t.id) as { status?: string } | undefined
      if (open?.status !== 'open') break // decided meanwhile: nobody else is reminded
      const access = app.identity.userAccess(project.id, user)
      const named = !t.document_id || (!!access && readsDocument(app, project, ds, access, t.document_id))
      results.push(await notifyPerson(app, { user, kind: 'tasks.approval', projectId: project.id, source: 'notification', ref: { automationId: t.automation_id, taskId: t.id, reminder: true }, key: `approval-reminder:${t.id}`,
        message: (to, manage) => approvalReminderEmail({ to, project: project.name, automation, title: named ? t.title : null, dueAt: t.due_at, url, brand, manage }) }))
    }
    if (results.some((r) => r === 'failed')) stmt(db, 'UPDATE automation_tasks SET reminded_at = NULL WHERE id = ? AND reminded_at = ?').run(t.id, at)
  }
}

/**
 * The update check found newer releases with security fixes: one email to every instance admin, once per release
 * (`notice:security:<version>`, claimed with compare-and-set; released again when no email could be logged). One
 * email names the newest of the new ones and lists the others.
 */
async function securityNotice(app: App, now: number, measure: Measure): Promise<void> {
  if (!measure.updates) return
  const u = await measure.updates()
  if (!u) return
  const fresh = u.versions.filter((v) => v.security).map((v) => v.version)
  const claimed: { version: string; key: string; value: string }[] = []
  for (const version of fresh) {
    const key = `notice:security:${version}`
    const value = JSON.stringify({ at: new Date(now).toISOString() })
    if (app.admin.settings.raw(key, { fresh: true }) === undefined && app.admin.settings.compareAndSet(key, null, value)) claimed.push({ version, key, value })
  }
  if (!claimed.length) return
  const newest = claimed[0].version // versions are newest first
  const admins = app.admin.listUsers().filter((x) => x.isInstanceAdmin && reachable(x))
  const release = () => { for (const c of claimed) if (app.admin.settings.raw(c.key, { fresh: true }) === c.value) app.admin.settings.delete(c.key) }
  if (!admins.length) { release(); return } // nobody to tell yet (no admin with a working address): try again later
  const results: Promise<Outcome>[] = []
  for (const user of admins) {
    results.push(notifyPerson(app, { user, kind: 'server.security', projectId: null, source: 'system', ref: { check: 'security-release', version: newest }, key: `security-release:${newest}`,
      message: (to, manage) => securityReleaseEmail({ to, server: app.config.publicUrl, current: u.current, version: newest, versions: claimed.map((c) => c.version), fixes: u.versions.filter((v) => claimed.some((c) => c.version === v.version)).map((v) => ({ version: v.version, fixes: v.fixes ?? [] })), url: `${studio(app)}/instance/updates`, manage }) }))
  }
  if (!(await all(results))) release()
}

/** One spelling per address (IPv6 compressed and lower case, without brackets), so 2001:DB8:0::7 is 2001:db8::7. */
export function canonicalIp(ip: string): string {
  const bare = ip.trim().replace(/^\[|\]$/g, '')
  if (isIP(bare) !== 6) return bare
  try { return new URL(`http://[${bare}]/`).hostname.replace(/^\[|\]$/g, '') } catch { return bare.toLowerCase() }
}

const CERT_WARN_MS = 14 * DAY
const CERT_CLEAR_MS = 21 * DAY
/** A DNS answer that does not point here must hold this long (two hourly checks) before it counts: no mail for a blip. */
const DNS_CONFIRM_MS = 50 * 60_000

/**
 * Install-script servers (Caddy and SEPARE_SERVER_IPS): the site's certificate expiring within 14 days (the episode ends
 * once it is valid for 21 days again), and the site address no longer resolving to this machine's addresses. Each is
 * an episode per host: the certificate per site host (every machine sees the same one), the address per site host and
 * machine (each compares its own addresses). The address counts as moved only after it pointed here once (a site
 * behind a proxy such as Cloudflare never matched) and two checks in a row saw it elsewhere.
 */
async function siteNotices(app: App, now: number, measure: Measure): Promise<void> {
  if (!measure.site) return
  const r = await measure.site()
  if (!r) return
  const admins = () => app.admin.listUsers().filter((u) => u.isInstanceAdmin)
  const url = `${studio(app)}/instance/site`
  const left = r.certificateValidTo ? Date.parse(r.certificateValidTo) - now : null
  const cert = left === null || Number.isNaN(left) ? 'between' : left < CERT_WARN_MS ? 'low' : left >= CERT_CLEAR_MS ? 'clear' : 'between'
  await episode(app, `tls:${r.host}`, cert, now, async (since) => {
    const days = Math.max(0, Math.ceil((left ?? 0) / DAY))
    const results: Promise<Outcome>[] = admins().map((user) => notifyPerson(app, { user, kind: 'server.alerts', projectId: null, source: 'system', ref: { check: 'certificate', host: r.host }, key: `certificate:${r.host}:${since}`,
      message: (to, manage) => certificateExpiringEmail({ to, host: r.host, validTo: r.certificateValidTo!, days, url, manage }) }))
    return all(results)
  })

  const stateKey = `notice:dns-state:${r.host}:${r.machine}`
  let st: { matchedAt?: string; mismatchSince?: string } = {}
  try { st = JSON.parse(app.admin.settings.raw(stateKey, { fresh: true }) ?? '{}') } catch { st = {} }
  const ips = new Set(r.serverIps.map(canonicalIp))
  const matches = r.dns.addresses.some((a) => ips.has(canonicalIp(a)))
  let dns: 'low' | 'clear' | 'between' = 'between'
  if (matches) {
    if (!st.matchedAt || st.mismatchSince) app.admin.settings.set(stateKey, { matchedAt: new Date(now).toISOString() })
    dns = 'clear'
  } else if (r.dns.definitive && st.matchedAt) {
    if (!st.mismatchSince) app.admin.settings.set(stateKey, { ...st, mismatchSince: new Date(now).toISOString() })
    else if (now - Date.parse(st.mismatchSince) >= DNS_CONFIRM_MS) dns = 'low'
  }
  await episode(app, `dns:${r.host}:${r.machine}`, dns, now, async (since) => {
    const results: Promise<Outcome>[] = admins().map((user) => notifyPerson(app, { user, kind: 'server.alerts', projectId: null, source: 'system', ref: { check: 'domain', host: r.host, machine: r.machine }, key: `domain:${r.host}:${r.machine}:${since}`,
      message: (to, manage) => domainMovedEmail({ to, host: r.host, machine: r.machine, addresses: r.dns.addresses, serverIps: r.serverIps, url, manage }) }))
    return all(results)
  })
}
