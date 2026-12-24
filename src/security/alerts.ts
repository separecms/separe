// The alert about a spike of failed sign-ins (settings: src/security/settings.ts). The security log says after a write
// that it held failed sign-ins (SecurityLog.flush); at most every ten seconds the failures of the window are counted
// then, on a timer, never on the request path, and nothing runs while nobody fails to sign in. A failure is an
// `auth.login_failed` event, whatever the reason: a wrong password, an unknown account, a locked or rate-limited
// attempt, a wrong two-factor code, a bad sign-in link.
//
//   server        failures on the whole server reach `alertServerFailures`: the server's administrators
//   account       failures against one account reach `alertAccountFailures`: the server's administrators
//   organization  the same account, for each organization it is a member of, counted since it joined and only when that
//                 count reaches the threshold too: the organization's administrators, except those just told above
//
// One notice per scope, then a pause of an hour. The state is one instance setting (`security.sign_in_alerts`), written
// with compare-and-set: a restart sends nothing twice, and of several processes one sends. It also keeps the last
// alerts with who was told, which is what the Inbox lists (Updates): the Inbox's own table holds rows of one project,
// and these notices belong to none. The email is the kinds server.signins and organizations.signins
// (src/email/notifications.ts); the activity events security.sign_in_alert and organization.sign_in_alert reach the
// notification rules. A notice holds counts and the address of an existing account, never what someone typed.
import type { App } from '../server/context.ts'
import { requestContext } from '../identity/request.ts'
import { newId } from '../lib/ids.ts'
import { startNotice, orgAdministrators, studio } from '../email/notices.ts'
import { signInAlertEmail } from '../email/templates.ts'
import { registerInboxSource, type InboxSource, type UpdateNotice } from '../inbox/sources.ts'
import { outsideChanged } from '../inbox/live.ts'
import { stmt } from '../store/sqlite/db.ts'
import type { User } from '../store/types.ts'
import type { Access } from '../auth/permissions.ts'
import type { Failures, SecurityRow, SecurityStore } from './store.ts'
import { securitySettings } from './settings.ts'

/**
 * `checkMs`: the least time between two counts. `pauseMs`: how long a scope stays quiet after a notice. `perHour`: the
 * accounts one level is told about in an hour (an attack on many accounts is the server's alert, not hundreds of
 * emails). `maxAccounts`: accounts counted in one query. `keep`, `keepMs`: the alerts the Inbox lists.
 */
export const ALERTS = { checkMs: 10_000, pauseMs: 3600_000, perHour: 20, maxAccounts: 500, keep: 100, keepMs: 30 * 86_400_000 }
export const SIGN_IN_ALERTS_KEY = 'security.sign_in_alerts'
const KEY = SIGN_IN_ALERTS_KEY

export interface SignInAlert extends Failures {
  id: string; at: string; scope: 'server' | 'account' | 'organization'
  /** The window: how long, and its start. */ minutes: number; from: string
  /** The account the failures were against (scopes account and organization). */ userId?: string
  organizationId?: string
  /** Who was told (user ids), and who has read it in the Inbox and when. */ to: string[]; read?: Record<string, string>
}
interface State { /** Scope key → when it was last told. */ paused: Record<string, string>; recent: SignInAlert[] }

export const isFailedSignIn = (r: Pick<SecurityRow, 'kind' | 'action'>) => r.kind === 'sign_in' && r.action === 'auth.login_failed'

const parse = (raw: string | undefined): State => {
  try { const v = raw ? JSON.parse(raw) as Partial<State> : null; return { paused: { ...v?.paused }, recent: Array.isArray(v?.recent) ? v.recent : [] } } catch { return { paused: {}, recent: [] } }
}
/** Change the state in one step, against other processes too; `change` returns null to leave it. False: it was left. */
function update(app: App, change: (s: State) => State | null): boolean {
  for (let i = 0; i < 10; i++) {
    const raw = app.admin.settings.raw(KEY, { fresh: true })
    const next = change(parse(raw))
    if (!next) return false
    if (app.admin.settings.compareAndSet(KEY, raw ?? null, JSON.stringify(next))) return true
  }
  return false
}

/** An account that passed the threshold, and its organizations where it did too. */
interface Hit extends Failures { userId: string; organizations: (Failures & { id: string })[] }

export class SignInAlerts {
  readonly app: App
  readonly store: SecurityStore
  #touched = new Set<string>()
  #timer: NodeJS.Timeout | null = null
  #last = 0
  #closed = false

  constructor(app: App, store: SecurityStore) { this.app = app; this.store = store }

  /** Failed sign-ins were written, against these accounts among others: count soon. */
  failed(userIds: string[]) {
    for (const id of userIds) this.#touched.add(id)
    this.#schedule()
  }

  #schedule() {
    if (this.#timer || this.#closed) return
    // Outside the request that caused the write: the alert is the server's own, not that client's.
    this.#timer = requestContext.exit(() => setTimeout(() => {
      this.#timer = null
      try { this.check() } catch (e) { console.error('[separe security] sign-in alert', (e as Error).message) }
    }, Math.max(0, this.#last + ALERTS.checkMs - Date.now())))
    this.#timer.unref()
  }

  /** Count the window and tell who has to know. Returns the new alerts. */
  check(now = Date.now()): SignInAlert[] {
    this.#last = Date.now()
    const s = securitySettings(this.app)
    if (!s.alerts) { this.#touched.clear(); return [] }
    const { paused } = parse(this.app.admin.settings.raw(KEY, { fresh: true }))
    const quiet = (key: string) => isPaused(paused, key, now)
    const from = new Date(now - s.alertMinutes * 60_000).toISOString()
    let server: Failures | null = null
    if (!quiet('server')) {
      const f = this.store.failures(from)
      if (f.failures >= s.alertServerFailures) server = f
    }
    const ids: string[] = []
    for (const id of this.#touched) {
      if (ids.length >= ALERTS.maxAccounts) break
      this.#touched.delete(id)
      if (!quiet(`account:${id}`)) ids.push(id)
    }
    if (this.#touched.size) this.#schedule()
    const hits: Hit[] = this.store.failuresOf(ids, from, s.alertAccountFailures).map((f) => ({ ...f, organizations: this.#organizationsOf(f.userId, from, s.alertAccountFailures) }))
    if (!server && !hits.length) return []
    const alerts = this.#claim({ now, from, minutes: s.alertMinutes, server, hits })
    for (const a of alerts) this.#tell(a)
    if (alerts.length) outsideChanged(this.app)
    return alerts
  }

  /** The organizations a person is a member of now, with the failures since they joined, where those reach the threshold. */
  #organizationsOf(userId: string, from: string, min: number): Hit['organizations'] {
    const rows = stmt(this.app.admin.db, `SELECT m.organization_id AS id, m.created_at AS joined FROM organization_members m JOIN organizations o ON o.id = m.organization_id
      WHERE m.user_id = ? AND o.suspended_at IS NULL`).all(userId) as { id: string; joined: string }[]
    return rows.flatMap((m) => this.store.failuresOf([userId], m.joined > from ? m.joined : from, min).map(({ userId: _u, ...f }) => ({ id: m.id, ...f })))
  }

  /** Take the scopes that are not paused, in one step (another process may have told them a moment ago). */
  #claim(f: { now: number; from: string; minutes: number; server: Failures | null; hits: Hit[] }): SignInAlert[] {
    const at = new Date(f.now).toISOString()
    const admins = this.app.admin.listUsers().filter((u) => u.isInstanceAdmin && u.status === 'active').map((u) => u.id)
    const administrators = new Map<string, string[]>()
    const administratorsOf = (oid: string) => { if (!administrators.has(oid)) administrators.set(oid, orgAdministrators(this.app, oid).map((u) => u.id)); return administrators.get(oid)! }
    const alert = (scope: SignInAlert['scope'], x: Failures, to: string[], more: Partial<SignInAlert> = {}): SignInAlert =>
      ({ id: newId('sal'), at, scope, minutes: f.minutes, from: f.from, failures: x.failures, accounts: x.accounts, addresses: x.addresses, ...more, to })
    let out: SignInAlert[] = []
    const done = update(this.app, (s) => {
      out = []
      const paused = Object.fromEntries(Object.entries(s.paused).filter(([k]) => isPaused(s.paused, k, f.now)))
      /** Pause a scope; false when it was paused, or its level has heard of enough accounts this hour. */
      const take = (key: string, level?: string) => {
        if (paused[key]) return false
        const told = level ? Object.keys(paused).filter((k) => k.startsWith(level)).length : 0
        paused[key] = at
        return told < ALERTS.perHour
      }
      if (f.server && take('server')) out.push(alert('server', f.server, admins))
      for (const h of f.hits) {
        if (paused[`account:${h.userId}`]) continue
        const first = take(`account:${h.userId}`, 'account:')
        const told = first ? admins : []
        if (first) out.push(alert('account', h, told, { userId: h.userId }))
        for (const o of h.organizations) {
          if (!take(`organization:${o.id}:${h.userId}`, `organization:${o.id}:`)) continue
          out.push(alert('organization', o, administratorsOf(o.id).filter((id) => !told.includes(id)), { userId: h.userId, organizationId: o.id }))
        }
      }
      if (Object.keys(paused).length === Object.keys(s.paused).length && !out.length) return null
      const oldest = new Date(f.now - ALERTS.keepMs).toISOString()
      return { paused, recent: [...out.filter((a) => a.to.length), ...s.recent.filter((a) => a.at >= oldest)].slice(0, ALERTS.keep) }
    })
    return done ? out : []
  }

  /** The activity event and the emails of one alert. */
  #tell(a: SignInAlert) {
    const { app } = this
    const org = a.organizationId ? app.identity.orgs.get(a.organizationId) : null
    const account = a.userId ? app.admin.userById(a.userId)?.email ?? null : null
    app.activity.record({
      action: a.scope === 'organization' ? 'organization.sign_in_alert' : 'security.sign_in_alert', organizationId: a.organizationId ?? null, via: 'system', clientInfo: false,
      target: a.userId ? { type: 'user', id: a.userId, label: account } : { type: 'security', id: 'sign_ins' },
      details: { failures: a.failures, minutes: a.minutes, addresses: a.addresses, ...(a.userId ? { account } : { accounts: a.accounts }) },
    })
    for (const id of a.to) {
      void startNotice(app, {
        user: app.admin.userById(id), kind: a.scope === 'organization' ? 'organizations.signins' : 'server.signins', projectId: null, organizationId: a.organizationId ?? null, source: 'system',
        ref: { check: 'sign_ins', ...(a.organizationId ? { organizationId: a.organizationId } : {}) }, key: `sign-in-alert:${a.id}`,
        message: (to, manage) => signInAlertEmail({ to, server: app.config.publicUrl, organization: org?.name ?? null, account, failures: a.failures, minutes: a.minutes, accounts: a.accounts, addresses: a.addresses, url: `${studio(app)}${alertPath(a)}`, manage }),
      })
    }
  }

  close() { this.#closed = true; if (this.#timer) { clearTimeout(this.#timer); this.#timer = null } }
}

const isPaused = (paused: Record<string, string>, key: string, now: number) => { const at = paused[key]; return !!at && now - Date.parse(at) < ALERTS.pauseMs }

/** The Studio's list filtered to an alert's failures (a path outside projects). */
export function alertPath(a: SignInAlert): string {
  const period = { from: a.from, to: new Date(Date.parse(a.at) + 1000).toISOString() }
  return a.scope === 'organization'
    ? `/organizations/${encodeURIComponent(a.organizationId!)}/settings/sign-ins?${new URLSearchParams({ ...period, user: a.userId!, result: 'failed' })}`
    : `/instance/traffic/sign-ins?${new URLSearchParams({ ...period, action: 'auth.login_failed', ...(a.userId ? { user: a.userId } : {}) })}`
}

// ---------------------------------------------------------------------------------------------- the Inbox
/**
 * The alerts a person was told about and may still see in this project's Inbox. Decided with the user of the request
 * (TES-582): a session that left the instance admin's rights out has no alert of the whole server.
 */
function alertsFor(app: App, projectId: string, user: Pick<User, 'id' | 'isInstanceAdmin'>): SignInAlert[] {
  const userId = user.id
  const recent = app.admin.settings.get<State>(KEY)?.recent
  if (!recent?.length) return []
  const mine = recent.filter((a) => a.to.includes(userId))
  if (!mine.length) return []
  const orgs = app.identity.orgs
  const oid = orgs.ofProject(projectId)
  const administrator = !!oid && orgs.role(oid, userId) === 'administrator'
  // The person who has left the organization is not its business any more.
  return mine.filter((a) => (a.scope === 'organization' ? a.organizationId === oid && administrator && !!orgs.role(oid!, a.userId!) : user.isInstanceAdmin))
}

const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`
function toNotice(app: App, a: SignInAlert, userId: string): UpdateNotice {
  const account = a.userId ? app.admin.userById(a.userId)?.email ?? 'a deleted account' : null
  return {
    id: a.id, reason: 'inbox', createdAt: a.at, readAt: a.read?.[userId] ?? null, comment: null, document: null,
    inbox: {
      kind: a.scope === 'organization' ? 'organizations.signins' : 'server.signins', path: alertPath(a), actor: null,
      title: account ? `${a.failures} failed sign-ins against ${account}` : `${a.failures} failed sign-ins on the server`,
      text: `In ${many(a.minutes, 'minute')}, ${account ? '' : `against ${many(a.accounts, 'account')}, `}from ${many(a.addresses, 'address', 'addresses')}`,
    },
  }
}

/** Set or clear when a person read some alerts; how many changed. */
function mark(app: App, userId: string, ids: string[], at: string | null): number {
  const want = new Set(ids)
  const hits = (a: SignInAlert) => want.has(a.id) && a.to.includes(userId) && !!a.read?.[userId] !== !!at
  let n = 0
  const done = update(app, (s) => {
    n = s.recent.filter(hits).length
    if (!n) return null
    return { ...s, recent: s.recent.map((a) => { if (!hits(a)) return a; const { [userId]: _was, ...read } = a.read ?? {}; return { ...a, read: at ? { ...read, [userId]: at } : read } }) }
  })
  return done ? n : 0
}

/** The person behind a request, when they read their own Inbox themselves. */
const reader = (access: Access, userId: string): User | null => { const p = access.principal; return p.kind === 'user' && !p.agent && !p.seeAs && p.user.id === userId ? p.user : null }
/** Those of `ids` (null: all) that the request lists: what a session does not show, it does not mark either. */
function listed(app: App, access: Access, userId: string, ids: string[] | null): string[] {
  const user = reader(access, userId)
  return user ? alertsFor(app, access.projectId, user).filter((a) => !ids || ids.includes(a.id)).map((a) => a.id) : []
}

/** The alerts as a source of the Inbox's Updates: only for the person themselves, not an agent or a "see as" session. */
const SOURCE: InboxSource = {
  id: 'sign-in-alerts', prefix: 'sal_',
  list(app, access, project, userId, o) {
    const user = reader(access, userId)
    if (!user) return []
    return alertsFor(app, project.id, user).filter((a) => !o.unread || !a.read?.[userId]).slice(0, o.limit).map((a) => toNotice(app, a, userId))
  },
  markRead: (app, access, userId, o) => mark(app, userId, listed(app, access, userId, o.all ? null : o.ids ?? []), new Date().toISOString()),
  markUnread: (app, access, userId, ids) => mark(app, userId, listed(app, access, userId, ids), null),
}
/** App start (src/inbox/jobs.ts): the alerts join the Inbox's Updates. */
export function installSignInAlertNotices(): void { registerInboxSource(SOURCE) }
