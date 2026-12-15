// TES-281 (0.10, WS-K): failure alerts of automations (settings.alerts). One alert row per automation
// (000_baseline.sql, Postgres counterpart too):
//  - The engine calls onRunFinished(engine, run) when a run reaches a terminal status. Dry runs and cancelled runs do
//    not count. failed and timed_out add one to the streak; succeeded ends it.
//  - The alert opens on the afterFailures-th failed run in a row (default 1) and notifies once: an email through the
//    project's email pipeline (WS-N) to the project members named by notify.roles / notify.users (unless notify.email is false), and a
//    POST of { automation, run, error, failures } to `webhook`, signed like project webhooks (separe-signature, HMAC
//    of the project automation secret ALERTS_WEBHOOK_SECRET) and sent through the outbound SSRF guard.
//  - It stays open (or acknowledged, once someone acknowledges it) and sends nothing more until a run succeeds, which
//    resolves it. The next streak can open it again.
// Automations without settings.alerts and without an alert row cost one cheap lookup of the cached definition.
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import { can, assertCan } from '../auth/permissions.ts'
import type { Project, User } from '../store/types.ts'
import type { AutomationDefinition, AutomationSettings, ValidationIssue } from './definition/types.ts'
import { SepareError, notFound } from '../lib/errors.ts'
import { stmt } from '../store/sqlite/db.ts'
import { outboundRequest, allowPrivateNetwork } from '../lib/outbound.ts'
import { signBody } from '../webhooks/worker.ts'
import { isEmail } from '../email/mailer.ts'
import { automationAlertEmail, automationPausedEmail } from '../email/templates.ts'
import { wantsEmail } from '../email/notifications.ts' // TES-530
import { manageUrl, studio } from '../email/notices.ts'
import { optOut } from '../email/unsubscribe.ts' // TES-530 (0.77): one-click unsubscribe
import { assertSecretHosts } from './secrets.ts'
import type { RunRow } from './store.ts'
import type { AutomationEngine } from './engine.ts'

/** The automation secret that signs alert webhooks. */
const ALERT_SECRET = 'ALERTS_WEBHOOK_SECRET'
export type AlertState = 'open' | 'acknowledged' | 'resolved'
const STATES: AlertState[] = ['open', 'acknowledged', 'resolved']
type Alerts = NonNullable<AutomationSettings['alerts']>

interface AlertNotified {
  at: string
  email: { to: string; ok: boolean; error?: string }[]
  webhook: { ok: boolean; status?: number; error?: string } | null
}
/** GET /v1/projects/:pid/automation-alerts */
export interface AutomationAlert {
  automationId: string
  title: string
  state: AlertState
  /** When the alert opened. */
  since: string
  /** Failed runs in a row (so far, while open). */
  failures: number
  lastRunId: string | null
  error: { code: string; message: string; stepId?: string } | null
  lastFailureAt: string | null
  acknowledgedBy: string | null
  acknowledgedAt: string | null
  resolvedAt: string | null
  resolvedRunId: string | null
  notified: AlertNotified | null
}

interface Row {
  projectId: string; automationId: string; state: 'ok' | AlertState; streak: number; failures: number; openedAt: string | null
  lastRunId: string | null; lastError: AutomationAlert['error']; lastFailureAt: string | null; acknowledgedBy: string | null; acknowledgedAt: string | null
  resolvedAt: string | null; resolvedRunId: string | null; notified: AlertNotified | null; updatedAt: string
}
type R = Record<string, any>
const json = <T>(s: unknown): T | null => (typeof s === 'string' && s ? JSON.parse(s) as T : null)
const toRow = (r: R): Row => ({
  projectId: r.project_id, automationId: r.automation_id, state: r.state, streak: Number(r.streak ?? 0), failures: Number(r.failures ?? 0), openedAt: r.opened_at ?? null,
  lastRunId: r.last_run_id ?? null, lastError: json(r.last_error), lastFailureAt: r.last_failure_at ?? null, acknowledgedBy: r.acknowledged_by ?? null,
  acknowledgedAt: r.acknowledged_at ?? null, resolvedAt: r.resolved_at ?? null, resolvedRunId: r.resolved_run_id ?? null, notified: json(r.notified), updatedAt: r.updated_at,
})

const COLS = ['state', 'streak', 'failures', 'opened_at', 'last_run_id', 'last_error', 'last_failure_at', 'acknowledged_by', 'acknowledged_at', 'resolved_at', 'resolved_run_id', 'notified', 'updated_at'] as const
const values = (r: Row) => [r.state, r.streak, r.failures, r.openedAt, r.lastRunId, r.lastError ? JSON.stringify(r.lastError) : null, r.lastFailureAt, r.acknowledgedBy, r.acknowledgedAt, r.resolvedAt, r.resolvedRunId,
  r.notified ? JSON.stringify(r.notified) : null, r.updatedAt]

/** SQL for automation_alerts (the admin database, like the other automation tables). */
class AlertStore {
  app: App
  constructor(app: App) { this.app = app }
  get #db() { return this.app.admin.db }
  get(projectId: string, automationId: string): Row | undefined {
    const r = stmt(this.#db, 'SELECT * FROM automation_alerts WHERE project_id = ? AND automation_id = ?').get(projectId, automationId) as R | undefined
    return r && toRow(r)
  }
  list(projectId: string, states: AlertState[]): Row[] {
    const marks = states.map(() => '?').join(',')
    return (stmt(this.#db, `SELECT * FROM automation_alerts WHERE project_id = ? AND state IN (${marks}) ORDER BY opened_at DESC, automation_id`).all(projectId, ...states) as R[]).map(toRow)
  }
  put(r: Row) {
    const exists = stmt(this.#db, 'SELECT 1 AS x FROM automation_alerts WHERE project_id = ? AND automation_id = ?').get(r.projectId, r.automationId)
    if (exists) stmt(this.#db, `UPDATE automation_alerts SET ${COLS.map((c) => `${c} = ?`).join(', ')} WHERE project_id = ? AND automation_id = ?`).run(...values(r) as never[], r.projectId, r.automationId)
    else stmt(this.#db, `INSERT INTO automation_alerts (project_id, automation_id, ${COLS.join(', ')}) VALUES (?, ?, ${COLS.map(() => '?').join(', ')})`).run(r.projectId, r.automationId, ...values(r) as never[])
  }
  setNotified(projectId: string, automationId: string, openedAt: string, notified: AlertNotified) {
    stmt(this.#db, 'UPDATE automation_alerts SET notified = ? WHERE project_id = ? AND automation_id = ? AND opened_at = ?').run(JSON.stringify(notified), projectId, automationId, openedAt)
  }
}

const active = (r: Row | undefined): r is Row & { state: 'open' | 'acknowledged' } => !!r && (r.state === 'open' || r.state === 'acknowledged')
const out = (r: Row, title: string): AutomationAlert => ({
  automationId: r.automationId, title, state: r.state as AlertState, since: r.openedAt ?? r.updatedAt, failures: r.failures, lastRunId: r.lastRunId, error: r.lastError,
  lastFailureAt: r.lastFailureAt, acknowledgedBy: r.acknowledgedBy, acknowledgedAt: r.acknowledgedAt, resolvedAt: r.resolvedAt, resolvedRunId: r.resolvedRunId, notified: r.notified,
})

/**
 * Members who get the alert email: members whose role is in notify.roles, or whose id (or email) is in notify.users.
 * TES-530: only members who can open the run (automations:read; the email carries its error) and who did not turn
 * automation alerts off (Account › Notifications).
 */
export function alertRecipients(app: App, project: Project, alerts: Alerts | undefined): string[] {
  const n = alerts?.notify
  if (!n || n.email === false) return []
  const roles = new Set((n.roles ?? []).map(String))
  const users = new Set((n.users ?? []).map((u) => String(u).toLowerCase()))
  if (!roles.size && !users.size) return []
  const to = new Set<string>()
  for (const m of app.admin.members(project.id)) {
    if (m.status !== 'active' || !isEmail(m.email)) continue
    if (!(roles.has(m.role) || users.has(m.id.toLowerCase()) || users.has(m.email.toLowerCase()))) continue
    if (readsAutomations(app, project.id, m) && wantsEmail(app, m.id, 'automations.alert')) to.add(m.email)
  }
  return [...to].slice(0, 50)
}
const readsAutomations = (app: App, projectId: string, user: User) => { const a = app.identity.userAccess(projectId, user); return !!a && can(a, 'automations:read') }
/** TES-530 (0.77): the footer links and unsubscribe headers for the member with this address (automation alerts). */
function personalOptOut(app: App, projectId: string, address: string): { manage: string | { settings: string; unsubscribe: string }; headers: Record<string, string> } {
  const member = app.admin.members(projectId).find((m) => m.email.toLowerCase() === address.toLowerCase())
  if (!member) return { manage: manageUrl(app), headers: {} }
  const o = optOut(app, member, 'automations.alert')
  return { manage: { settings: o.settings, unsubscribe: o.unsubscribe }, headers: o.headers }
}

/** Validation of settings.alerts that needs the server: members, roles, the signing secret. Warnings only. */
export function alertIssues(app: App, project: Project, def: AutomationDefinition, hasSecret: (name: string) => boolean): ValidationIssue[] {
  const a = def?.settings?.alerts
  if (!a || typeof a !== 'object') return []
  const issues: ValidationIssue[] = []
  const warn = (path: string, code: string, message: string, hint?: string) => issues.push({ path, code, message, ...(hint ? { hint } : {}), level: 'warning' })
  const members = app.admin.members(project.id)
  for (const [i, u] of (Array.isArray(a.notify?.users) ? a.notify!.users : []).entries()) {
    const k = String(u).toLowerCase()
    const m = members.find((x) => x.id.toLowerCase() === k || x.email.toLowerCase() === k)
    if (!m) warn(`settings.alerts.notify.users[${i}]`, 'unknown_member', `${String(u)} is not a member of this project; they get no alert email`, 'Use the user id or email of a project member (GET /v1/projects/:pid/members)')
    else if (!readsAutomations(app, project.id, m)) warn(`settings.alerts.notify.users[${i}]`, 'member_cannot_read_automations', `${String(u)} cannot open automations (no automations:read); they get no alert email`, 'Name a member whose role includes automations:read (owner, admin, developer, editor)')
  }
  for (const [i, r] of (Array.isArray(a.notify?.roles) ? a.notify!.roles : []).entries()) {
    if (!members.some((m) => m.role === r)) warn(`settings.alerts.notify.roles[${i}]`, 'no_members_in_role', `No member of this project has the role ${String(r)}`, 'Roles: owner, admin, editor, viewer (or a custom role)')
  }
  if (typeof a.webhook === 'string' && a.webhook && !hasSecret(ALERT_SECRET)) {
    warn('settings.alerts.webhook', 'alert_secret_missing', `The alert webhook is signed with the automation secret ${ALERT_SECRET}, which is not set; the webhook is not sent without it`, `PUT /v1/projects/${project.id}/automation-secrets/${ALERT_SECRET} { "value": "<at least 16 random characters>" }`)
  }
  return issues
}

// ------------------------------------------------------------------------------------------------ the engine hook

const services = new WeakMap<App, AutomationAlerts>()
/** The app's alert service. */
export function automationAlerts(app: App): AutomationAlerts {
  let s = services.get(app)
  if (!s) services.set(app, (s = new AutomationAlerts(app)))
  return s
}

/** Called by the engine when a run reached a terminal status. Never throws; notifications are sent in the background. */
export function onRunFinished(engine: AutomationEngine, run: RunRow): void {
  if (run.dryRun || run.status === 'cancelled') return
  try { automationAlerts(engine.app).record(engine, run) } catch (e) { console.error(`[separe] automation alert ${run.projectId}/${run.automationId}:`, (e as Error).message) }
  recordFailure(engine, run)
}

/**
 * TES-774: a real run that ended failed (after its step retries: the engine finishes a run only when no retry is left)
 * or timed out is the activity entry `automation.run.failed`, whatever settings.alerts says. The Notifications module
 * sends it to chat, email or SMS when a rule names it; settings.alerts stays the per-automation email and webhook.
 */
function recordFailure(engine: AutomationEngine, r: RunRow) {
  if (r.status !== 'failed' && r.status !== 'timed_out') return
  try {
    const title = engine.store.automation(r.projectId, r.automationId)?.title ?? null
    engine.app.activity.record({ action: 'automation.run.failed', projectId: r.projectId, dataset: r.dataset, target: { type: 'automation', id: r.automationId, label: title }, outcome: 'failed',
      details: { automationId: r.automationId, runId: r.id, stepId: r.error?.stepId ?? null, errorCode: r.error?.code ?? null, status: r.status, title, message: r.error?.message ?? null } })
  } catch (e) { console.error(`[separe] automation failure entry ${r.projectId}/${r.id}:`, (e as Error).message) }
}

/**
 * The members who got the alert email for this failed run (TES-845, owner 2026-12-15): the alert's recipients when this
 * run opened the alert (an open alert sends nothing more), else nobody. The Inbox leaves them out of its own email
 * about the same failure; their Inbox row stays.
 */
export function alertEmailedFor(engine: AutomationEngine, projectId: string, automationId: string, runId: string): Set<string> {
  const row = automationAlerts(engine.app).store.get(projectId, automationId)
  if (!active(row) || row.lastRunId !== runId || row.openedAt !== row.lastFailureAt) return new Set()
  const project = engine.app.admin.project(projectId)
  const run = engine.store.run(runId)
  const a = engine.store.automation(projectId, automationId)
  if (!project || !run || !a) return new Set()
  const settings = engine.definition(projectId, automationId, run.version, a.createdAt)?.settings?.alerts
  const to = new Set(alertRecipients(engine.app, project, settings).map((e) => e.toLowerCase()))
  return new Set(engine.app.admin.members(projectId).filter((m) => to.has(m.email.toLowerCase())).map((m) => m.id))
}

/** The `alert` field of an Automation (GET): the open or acknowledged alert, else null. */
export const alertSummary = (app: App, projectId: string, automationId: string) => automationAlerts(app).summary(projectId, automationId)
/** Automation.alert (TES-301: error, lastRunId, lastFailureAt and the acknowledgement as well). */
type AlertSummary = Pick<AutomationAlert, 'since' | 'failures' | 'error' | 'lastRunId' | 'lastFailureAt' | 'acknowledgedBy' | 'acknowledgedAt'> & { state: 'open' | 'acknowledged' }

interface AlertCtx { access: Access; project?: Project; projectId?: string }

class AutomationAlerts {
  app: App
  store: AlertStore
  #pending = new Set<Promise<unknown>>()
  constructor(app: App) { this.app = app; this.store = new AlertStore(app) }

  /** Count the run into the automation's streak; open, update or resolve the alert. */
  record(engine: AutomationEngine, run: RunRow): void {
    const failed = run.status === 'failed' || run.status === 'timed_out'
    if (!failed && run.status !== 'succeeded') return
    const row = this.store.get(run.projectId, run.automationId)
    if (!row && !failed) return // a success with nothing to resolve: one indexed lookup
    const a = engine.store.automation(run.projectId, run.automationId)
    if (!a) return
    const def = engine.definition(run.projectId, run.automationId, run.version, a.createdAt)
    const settings = def?.settings?.alerts
    if (!row && (!settings || !failed)) return // nothing to track: no alerts configured and nothing open
    const now = run.finishedAt ?? new Date(engine.now()).toISOString()
    let opened: Row | null = null
    engine.store.transaction(() => {
      const cur: Row = this.store.get(run.projectId, run.automationId) ?? {
        projectId: run.projectId, automationId: run.automationId, state: 'ok', streak: 0, failures: 0, openedAt: null, lastRunId: null, lastError: null, lastFailureAt: null,
        acknowledgedBy: null, acknowledgedAt: null, resolvedAt: null, resolvedRunId: null, notified: null, updatedAt: now,
      }
      if (failed && cur.lastRunId === run.id) return // counted already (two workers finishing the same run)
      const next: Row = { ...cur, updatedAt: now }
      if (failed) {
        next.streak = cur.streak + 1
        next.lastRunId = run.id
        next.lastFailureAt = now
        next.lastError = run.error ? { code: run.error.code, message: String(run.error.message).slice(0, 1000), ...(run.error.stepId ? { stepId: run.error.stepId } : {}) } : { code: run.status, message: `The run ${run.status === 'timed_out' ? 'timed out' : 'failed'}` }
        if (active(cur)) next.failures = next.streak
        else if (settings && next.streak >= Math.max(1, Math.min(100, Number(settings.afterFailures ?? 1) || 1))) {
          Object.assign(next, { state: 'open', failures: next.streak, openedAt: now, acknowledgedBy: null, acknowledgedAt: null, resolvedAt: null, resolvedRunId: null, notified: null })
          opened = next
        }
      } else {
        next.streak = 0
        if (active(cur)) Object.assign(next, { state: 'resolved', resolvedAt: now, resolvedRunId: run.id })
      }
      this.store.put(next)
    })
    if (opened && settings) this.#track(this.notify(engine, run, opened, settings))
  }

  /**
   * TES-450: an automation was paused (its run-as owner lost access): open its alert with the reason and email every
   * active project owner and admin, whatever settings.alerts says.
   */
  paused(project: Project, automationId: string, title: string, problem: { code: string; message: string; at: string }): void {
    const cur = this.store.get(project.id, automationId)
    const next: Row = {
      projectId: project.id, automationId, state: 'open', streak: cur?.streak ?? 0, failures: cur?.failures ?? 0, openedAt: problem.at, lastRunId: cur?.lastRunId ?? null,
      lastError: { code: problem.code, message: problem.message }, lastFailureAt: problem.at, acknowledgedBy: null, acknowledgedAt: null, resolvedAt: null, resolvedRunId: null, notified: null, updatedAt: problem.at,
    }
    this.store.put(next)
    const app = this.app
    const url = this.studioUrl(project, automationId)
    const to = [...new Set(app.admin.members(project.id).filter((m) => m.status === 'active' && (m.role === 'owner' || m.role === 'admin') && isEmail(m.email) && wantsEmail(app, m.id, 'automations.alert')).map((m) => m.email))].slice(0, 50)
    const brand = app.email.brand(project.id)
    this.#track((async () => {
      const result: AlertNotified = { at: new Date().toISOString(), email: [], webhook: null }
      for (const addr of to) {
        try {
          const o = personalOptOut(app, project.id, addr)
          const msg = automationPausedEmail({ to: addr, project: project.name, automation: title, reason: problem.message, url, brand, manage: o.manage })
          const r = await app.email.send({ projectId: project.id, source: 'alert', ref: { automationId }, idempotencyKey: `paused:${project.id}:${automationId}:${problem.at}:${addr.toLowerCase()}`,
            message: { ...msg, headers: { ...(msg.headers ?? {}), ...o.headers } } })
          const ok = r.status === 'sent' || r.status === 'captured' || r.status === 'queued'
          result.email.push({ to: addr, ok, ...(ok ? {} : { error: r.error?.message ?? r.status }) })
        } catch (e) { result.email.push({ to: addr, ok: false, error: (e as Error).message }) }
      }
      try { this.store.setNotified(project.id, automationId, problem.at, result) } catch { /* database closed */ }
    })())
  }

  #track(p: Promise<unknown>) {
    const q = p.catch((e) => console.error('[separe] automation alert notification failed:', (e as Error).message))
    this.#pending.add(q)
    void q.finally(() => this.#pending.delete(q))
  }
  /** Tests and shutdown: wait for notifications in flight. */
  async idle() { while (this.#pending.size) await Promise.allSettled([...this.#pending]) }

  studioUrl(project: Project, automationId: string, run?: { id: string; dataset?: string | null }) {
    // TES-530: an alert links to the failed run, in the run's dataset.
    const ds = run?.dataset && this.app.admin.dataset(project.id, run.dataset) ? run.dataset : project.settings.defaultDataset
    return `${studio(this.app)}/p/${project.id}/${encodeURIComponent(ds)}/automations/${encodeURIComponent(automationId)}${run ? `/runs/${encodeURIComponent(run.id)}` : ''}`
  }

  /** Send the notifications of an alert that just opened; the result is stored on the alert (notified). */
  async notify(engine: AutomationEngine, run: RunRow, alert: Row, settings: Alerts): Promise<AlertNotified> {
    const app = this.app
    const project = app.project(run.projectId)
    const title = engine.store.automation(project.id, run.automationId)?.title ?? run.automationId
    const url = this.studioUrl(project, run.automationId)
    const runUrl = this.studioUrl(project, run.automationId, run) // TES-530: the email opens the failed run
    const brand = app.email.brand(project.id)
    const error = alert.lastError ?? { code: 'failed', message: 'The run failed' }
    const result: AlertNotified = { at: new Date().toISOString(), email: [], webhook: null }
    for (const to of alertRecipients(app, project, settings)) {
      // WS-N: through the project's email pipeline (settings, log with source "alert"); a queued retry counts as sent.
      try {
        const o = personalOptOut(app, project.id, to)
        const msg = automationAlertEmail({ to, project: project.name, automation: title, failures: alert.failures, error: `${error.code}: ${error.message}`, runId: run.id, url: runUrl, brand, manage: o.manage })
        const r = await app.email.send({ projectId: project.id, source: 'alert', ref: { automationId: run.automationId, runId: run.id },
          message: { ...msg, headers: { ...(msg.headers ?? {}), ...o.headers } }, idempotencyKey: `alert:${run.id}:${to.toLowerCase()}` })
        const ok = r.status === 'sent' || r.status === 'captured' || r.status === 'queued'
        result.email.push({ to, ok, ...(ok ? {} : { error: r.error?.message ?? r.status }) })
      } catch (e) { result.email.push({ to, ok: false, error: (e as Error).message }) }
    }
    if (typeof settings.webhook === 'string' && settings.webhook) result.webhook = await this.#webhook(engine, project, run, alert, title, url, settings.webhook)
    try { this.store.setNotified(project.id, run.automationId, alert.openedAt!, result) } catch { /* database closed */ }
    return result
  }

  async #webhook(engine: AutomationEngine, project: Project, run: RunRow, alert: Row, title: string, url: string, target: string): Promise<AlertNotified['webhook']> {
    const svc = engine
    if (!svc.secrets.has(project.id, ALERT_SECRET)) return { ok: false, error: `secret_missing: set the automation secret ${ALERT_SECRET} to sign alert webhooks` }
    let secret: string
    try { secret = svc.secrets.reveal(project.id, ALERT_SECRET) } catch (e) { return { ok: false, error: (e as SepareError).code ?? 'secret_unreadable' } }
    // TES-450: the signing secret goes only to the hosts it allows (signatures of chosen payloads are forgeries).
    try { assertSecretHosts([{ name: ALERT_SECRET, value: secret, hosts: svc.secrets.hosts(project.id, ALERT_SECRET) }], target, 'settings.alerts.webhook') } catch (e) { return { ok: false, error: `${(e as SepareError).code}: ${(e as SepareError).message}` } }
    const body = JSON.stringify({
      _operation: 'automation.alert',
      project: { id: project.id, name: project.name },
      automation: { id: run.automationId, title, url },
      run: { id: run.id, status: run.status, version: run.version, trigger: run.triggerType, startedAt: run.startedAt, finishedAt: run.finishedAt },
      error: alert.lastError,
      failures: alert.failures,
      since: alert.openedAt,
    })
    const headers = {
      'content-type': 'application/json', 'user-agent': 'Separe-Webhooks/1', 'idempotency-key': `alert:${project.id}:${run.automationId}:${alert.openedAt}`,
      'separe-project-id': project.id, 'separe-automation-id': run.automationId, 'separe-run-id': run.id, 'separe-signature': signBody(secret, body),
    }
    try {
      const res = await outboundRequest(target, { method: 'POST', headers, body, timeoutMs: 10_000, maxBytes: 64 * 1024, maxRedirects: 0, allowPrivate: allowPrivateNetwork(this.app.config.publicUrl) })
      return res.status >= 200 && res.status < 300 ? { ok: true, status: res.status } : { ok: false, status: res.status, error: `HTTP ${res.status}` }
    } catch (e) {
      return { ok: false, error: e instanceof SepareError ? `${e.code}: ${e.message}` : (e as Error).message }
    }
  }

  // ---------------------------------------------------------------- API (routes and MCP)
  #ctx(ctx: AlertCtx, perm: 'automations:read' | 'automations:write'): Project {
    if (!ctx?.access) throw new SepareError(500, 'internal_error', 'AutomationAlerts needs { access }')
    const project = ctx.project ?? this.app.project(ctx.projectId ?? ctx.access.projectId)
    if (ctx.access.projectId !== project.id) throw notFound(`Project ${project.id}`)
    assertCan(ctx.access, perm)
    return project
  }

  /** Alerts of a project, newest first. Default: open and acknowledged. */
  list(ctx: AlertCtx, filter: { state?: AlertState[] } = {}): AutomationAlert[] {
    const project = this.#ctx(ctx, 'automations:read')
    const states = filter.state?.length ? filter.state : ['open', 'acknowledged'] as AlertState[]
    for (const s of states) if (!STATES.includes(s)) throw new SepareError(400, 'bad_request', `state must be one of ${STATES.join(', ')}`)
    const titles = new Map(this.#titles(project.id))
    return this.store.list(project.id, states).map((r) => out(r, titles.get(r.automationId) ?? r.automationId))
  }
  #titles(projectId: string): [string, string][] {
    return (stmt(this.app.admin.db, 'SELECT id, title FROM automations WHERE project_id = ?').all(projectId) as R[]).map((r) => [r.id, r.title])
  }

  /** Acknowledge an open alert (someone is on it). Acknowledging again is a no-op; a resolved or absent alert is 409/404. */
  acknowledge(ctx: AlertCtx, automationId: string): AutomationAlert {
    const project = this.#ctx(ctx, 'automations:write')
    const title = this.#titles(project.id).find(([id]) => id === automationId)?.[1]
    if (!title) throw new SepareError(404, 'not_found', `Automation ${automationId} not found`, { hint: 'list_automations (GET …/automation-alerts) shows the open alerts with their automation ids' })
    const r = this.store.get(project.id, automationId)
    if (!active(r)) throw new SepareError(409, 'no_open_alert', `Automation ${automationId} has no open alert`, { hint: r?.state === 'resolved' ? 'It was resolved by a successful run' : 'Alerts open after settings.alerts.afterFailures failed runs in a row' })
    if (r.state === 'acknowledged') return out(r, title)
    const now = new Date().toISOString()
    const next: Row = { ...r, state: 'acknowledged', acknowledgedBy: ctx.access.author, acknowledgedAt: now, updatedAt: now }
    this.store.put(next)
    this.app.activity.record({ action: 'automation.alert_acknowledged', projectId: project.id, actor: ctx.access, target: { type: 'automation', id: automationId }, details: { since: r.openedAt, failures: r.failures } })
    return out(next, title)
  }

  /** The `alert` field of an Automation (GET): the open or acknowledged alert, else null. */
  /** Automation.alert: the open or acknowledged alert. TES-301: with the last error and its run, so lists can show what failed. */
  summary(projectId: string, automationId: string): AlertSummary | null {
    const r = this.store.get(projectId, automationId)
    return active(r) ? {
      state: r.state, since: r.openedAt ?? r.updatedAt, failures: r.failures, error: r.lastError, lastRunId: r.lastRunId, lastFailureAt: r.lastFailureAt,
      acknowledgedBy: r.acknowledgedBy, acknowledgedAt: r.acknowledgedAt,
    } : null
  }
}
