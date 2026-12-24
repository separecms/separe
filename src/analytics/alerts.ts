// WS-A (TES-253): analytics alerts. Per-project rules (settings.analytics.alerts) watch the error rate, the p95 latency
// or the number of 5xx responses over a window of the minute rollups. Rules are evaluated after a flush (at most every
// ANALYTICS_TUNING.alertMs) and by a timer in quiet periods, never on the request path. A rule that crosses its
// threshold "fires" (one notification, then nothing until it resolves; a new firing within the cooldown is recorded
// but not sent again) and "resolves" when the value drops below the threshold. Notifications go through the project's
// email pipeline (WS-N) and the project's webhooks (signed and retried by the webhook outbox, operation alert.fired / alert.resolved).
import type { Collector } from './collector.ts'
import type { Project } from '../store/types.ts'
import { ALERT_DEFAULTS, effectiveAnalytics, type AlertMetric, type AlertRule, type AlertSettings } from './settings.ts'
import type { AlertEventRow, AlertStateRow, Range } from './reads.ts'
import { analyticsAlertEmail } from '../email/templates.ts'
import { emailEach } from '../channels/email.ts'

export type AlertState = 'ok' | 'firing' | 'disabled' | 'unknown'
export interface AlertStatus {
  id: string; label: string; metric: AlertMetric; threshold: number; windowMinutes: number; minRequests: number; cooldownMinutes: number
  group: string | null; dataset: string | null; enabled: boolean
  /** ok, firing, disabled (rule turned off) or unknown (not evaluated yet). */
  state: AlertState
  /** The last measured value (null: too few requests in the window). */
  value: number | null
  since: string | null; checkedAt: string | null; notifiedAt: string | null
}
export interface AlertEvent {
  id: number; time: string; project: string; projectName?: string | null; rule: string; label: string; metric: AlertMetric; kind: 'fired' | 'resolved'
  value: number | null; threshold: number; windowMinutes: number
  /** Where the notification went: { email, emailFailed, webhooks } or { suppressed: "cooldown" }; null when there was nothing to send. */
  notified: Record<string, unknown> | null
}
interface NotifyResult { email: { to: string; ok: boolean; error?: string }[]; webhooks: { id: string; queued: boolean; reason?: string }[] }

const METRIC_LABEL: Record<AlertMetric, string> = { error_rate: 'Error rate', p95: 'p95 latency', server_errors: 'Server errors (5xx)' }
const ruleLabel = (r: Pick<AlertRule, 'label' | 'metric' | 'threshold'>) => r.label || `${METRIC_LABEL[r.metric]} ≥ ${formatValue(r.metric, r.threshold)}`
function formatValue(metric: AlertMetric, v: number | null): string {
  if (v === null) return 'n/a'
  if (metric === 'error_rate') return `${Math.round(v * 1000) / 10}%`
  if (metric === 'p95') return `${Math.round(v)} ms`
  return String(Math.round(v))
}
const withDefaults = (r: AlertRule) => ({ windowMinutes: r.windowMinutes ?? ALERT_DEFAULTS.windowMinutes, minRequests: r.minRequests ?? ALERT_DEFAULTS.minRequests, cooldownMinutes: r.cooldownMinutes ?? ALERT_DEFAULTS.cooldownMinutes })
const iso = (t: number | null | undefined) => (t ? new Date(t).toISOString() : null)

export class Alerts {
  readonly #c: Collector
  #last = 0
  #running: Promise<unknown> | null = null
  #warned = false

  constructor(c: Collector) { this.#c = c }

  /** Evaluate unless that happened less than opts.alertMs ago (or is still running). Never throws. */
  maybeEvaluate(now = Date.now()) {
    if (this.#running || now - this.#last < this.#c.opts.alertMs) return
    this.#last = now
    this.#running = this.evaluate(now)
      .catch((e) => {
        if (this.#warned || (e as { code?: string }).code === 'analytics_unavailable') return // the engine reports an outage
        this.#warned = true
        console.error('[separe] analytics alerts failed (further errors are not logged):', (e as Error).message)
      })
      .finally(() => { this.#running = null })
  }

  /** The value a rule watches, over its window ending at `now`; null when the window has too few requests. */
  async measure(project: string, rule: AlertRule, now = Date.now()): Promise<number | null> {
    const { windowMinutes, minRequests } = withDefaults(rule)
    const t = await this.#c.engine.read('alertWindow', { f: { project, scope: null, dataset: rule.dataset, group: rule.group }, r: { from: now - windowMinutes * 60_000, to: now } })
    if (rule.metric === 'server_errors') return t.s5
    if (t.requests < Math.max(1, minRequests)) return null
    return rule.metric === 'error_rate' ? (t.s4 + t.s5) / t.requests : t.p95
  }

  /** Evaluate every project's rules now; resolves when notifications were handed to the mailer and the webhook outbox. */
  async evaluate(now = Date.now()): Promise<AlertEvent[]> {
    const engine = this.#c.engine
    const events: AlertEvent[] = []
    const sends: Promise<unknown>[] = []
    for (const project of this.#c.app.admin.listProjects()) {
      const s = effectiveAnalytics(project.settings.analytics)
      const rules = s.alerts.rules
      const states = new Map((await engine.read('alertStates', { project: project.id })).map((r) => [r.rule, r]))
      if (!rules.length) { if (states.size) await engine.keepAlertStates(project.id, []); continue }
      for (const rule of rules) {
        if (rule.enabled === false) continue
        const { windowMinutes, cooldownMinutes } = withDefaults(rule)
        const value = await this.measure(project.id, rule, now)
        const breached = value !== null && value >= rule.threshold
        const prev = states.get(rule.id)
        const firing = prev?.state === 'firing'
        const base = { ts: now, project: project.id, rule: rule.id, label: ruleLabel(rule), metric: rule.metric, value, threshold: rule.threshold, window: windowMinutes }
        if (breached && !firing) {
          const send = !prev?.notified || now - prev.notified >= cooldownMinutes * 60_000
          const id = await engine.addAlertEvent({ ...base, kind: 'fired', notified: send ? null : JSON.stringify({ suppressed: 'cooldown' }) })
          await engine.setAlertState({ project: project.id, rule: rule.id, state: 'firing', since: now, value, checked: now, notified: send ? now : prev?.notified ?? null })
          const ev = toEvent({ id, ...base, kind: 'fired', notified: null })
          events.push(ev)
          if (send) sends.push(this.#send(project, s.alerts, ev))
        } else if (!breached && firing) {
          // A resolution is sent when the firing was (cooldown-suppressed firings resolve quietly).
          const send = !!prev!.notified && prev!.notified >= prev!.since
          const id = await engine.addAlertEvent({ ...base, kind: 'resolved', notified: null })
          await engine.setAlertState({ project: project.id, rule: rule.id, state: 'ok', since: now, value, checked: now, notified: prev!.notified })
          const ev = toEvent({ id, ...base, kind: 'resolved', notified: null })
          events.push(ev)
          if (send) sends.push(this.#send(project, s.alerts, ev))
        } else {
          await engine.setAlertState({ project: project.id, rule: rule.id, state: firing ? 'firing' : 'ok', since: prev?.since ?? now, value, checked: now, notified: prev?.notified ?? null })
        }
      }
      if ([...states.keys()].some((k) => !rules.some((r) => r.id === k))) await engine.keepAlertStates(project.id, rules.map((r) => r.id))
    }
    await Promise.all(sends)
    return events
  }

  /** Rules of a project with their current state. */
  async status(project: Project): Promise<AlertStatus[]> {
    const s = effectiveAnalytics(project.settings.analytics)
    let states = new Map<string, AlertStateRow>()
    try { states = new Map((await this.#c.read('alertStates', { project: project.id })).map((r) => [r.rule, r])) } catch { /* unreadable file: rules without state */ }
    return s.alerts.rules.map((r) => {
      const d = withDefaults(r)
      const st = states.get(r.id)
      const enabled = r.enabled !== false
      return {
        id: r.id, label: ruleLabel(r), metric: r.metric, threshold: r.threshold, ...d, group: r.group ?? null, dataset: r.dataset ?? null, enabled,
        state: !enabled ? 'disabled' : st ? st.state : 'unknown', value: st?.value ?? null,
        since: enabled ? iso(st?.since) : null, checkedAt: iso(st?.checked), notifiedAt: iso(st?.notified),
      }
    })
  }

  /** Recent fired / resolved events (one project, or every project when null). */
  async events(project: string | null, opts: { since?: number; limit?: number } = {}): Promise<AlertEvent[]> {
    return (await this.#c.read('alertEvents', { project, ...opts })).map(toEvent)
  }

  /** Send a test notification to the configured channels (nothing is recorded as an alert). */
  async test(project: Project): Promise<NotifyResult> {
    const s = effectiveAnalytics(project.settings.analytics)
    const ev: AlertEvent = { id: 0, time: new Date().toISOString(), project: project.id, rule: 'test', label: 'Test alert', metric: 'error_rate', kind: 'fired', value: null, threshold: 0, windowMinutes: 0, notified: null }
    return this.#notify(project, s.alerts, ev, true)
  }

  async #send(project: Project, channels: AlertSettings, ev: AlertEvent) {
    const r = await this.#notify(project, channels, ev)
    const notified = { email: r.email.filter((x) => x.ok).length, emailFailed: r.email.filter((x) => !x.ok).length, webhooks: r.webhooks.filter((x) => x.queued).length }
    // TES-460: during heavy maintenance of analytics.db the note waits for the end of the run (checked every 5 s, up to an hour).
    const write = (tries: number) => {
      if (this.#c.writesPaused() && tries < 720) { setTimeout(() => write(tries + 1), 5000).unref(); return }
      if (!this.#c.closed) void (async () => this.#c.engine.setAlertNotified(ev.id, JSON.stringify(notified)))().catch(() => { /* closed meanwhile */ })
    }
    write(0)
  }

  async #notify(project: Project, channels: AlertSettings, ev: AlertEvent, test = false): Promise<NotifyResult> {
    const app = this.#c.app
    const studio = `${app.config.publicUrl.replace(/\/$/, '')}/admin/p/${project.id}/${project.settings.defaultDataset}/analytics/settings/alerts`
    // TES-450: the built-in layout (HTML and text) like every other email.
    const message = (to: string) => analyticsAlertEmail({ to, project: project.name, projectId: project.id, kind: test ? 'test' : ev.kind as 'fired' | 'resolved', label: ev.label, rule: ev.rule,
      measure: `${METRIC_LABEL[ev.metric]} over the last ${ev.windowMinutes} min: ${formatValue(ev.metric, ev.value)} (threshold ${formatValue(ev.metric, ev.threshold)})`, time: ev.time, url: studio, brand: app.email.brand(project.id) })
    // WS-N: the project's email pipeline (settings, log, retries).
    const out: NotifyResult = { webhooks: [], email: await emailEach(app.email, channels.email ?? [], { projectId: project.id, source: 'analytics', ref: { rule: ev.rule, alertId: ev.id }, message,
      ...(test ? {} : { key: (to: string) => `analytics:${ev.id}:${ev.kind}:${to.toLowerCase()}` }) }) }
    const body = JSON.stringify({ _operation: test ? 'alert.test' : `alert.${ev.kind}`, alert: { project: project.id, projectName: project.name, rule: ev.rule, label: ev.label, metric: ev.metric, value: ev.value, threshold: ev.threshold, windowMinutes: ev.windowMinutes, kind: test ? 'test' : ev.kind, time: ev.time, url: studio } })
    for (const id of channels.webhooks ?? []) {
      const hook = app.admin.hook(project.id, id)
      if (!hook) { out.webhooks.push({ id, queued: false, reason: 'not_found' }); continue }
      if (!hook.enabled) { out.webhooks.push({ id, queued: false, reason: 'disabled' }); continue }
      try {
        app.admin.enqueueDelivery({ webhookId: id, transactionId: test ? `alert_test_${Date.now()}` : `alert_${ev.id}`, documentId: '', operation: test ? 'alert.test' : `alert.${ev.kind}`, body })
        out.webhooks.push({ id, queued: true })
      } catch (e) { out.webhooks.push({ id, queued: false, reason: (e as Error).message }) }
    }
    return out
  }
}

function toEvent(r: AlertEventRow): AlertEvent {
  let notified: Record<string, unknown> | null = null
  if (r.notified) { try { notified = JSON.parse(r.notified) } catch { /* keep null */ } }
  return { id: r.id, time: new Date(r.ts).toISOString(), project: r.project, rule: r.rule, label: r.label ?? r.rule, metric: r.metric as AlertMetric, kind: r.kind as 'fired' | 'resolved', value: r.value, threshold: r.threshold, windowMinutes: r.window, notified }
}

/** WS-A (TES-253): alerts firing now and the fired / resolved events of the range (one project, or all when null). */
export async function alertSummary(c: Collector, project: string | null, r: Range, scope: string[] | null = null, limit = 10): Promise<{ firing: (AlertStatus & { project: string; projectName: string })[]; recent: AlertEvent[] }> {
  if (project === '') return { firing: [], recent: [] }
  try {
    const projects = project === null ? c.app.admin.listProjects() : [c.app.admin.project(project)].filter((p) => !!p)
    const names = new Map(projects.map((p) => [p.id, p.name]))
    // Dataset-scoped readers only see rules limited to one of their datasets (other rules count traffic they cannot read).
    const visibleRules = scope && project !== null ? new Set(alertVisibleRules(c, project, scope)) : null
    const states = await Promise.all(projects.map((p) => c.alerts.status(p)))
    const firing = projects.flatMap((p, i) => states[i].filter((x) => x.state === 'firing' && (!visibleRules || visibleRules.has(x.id))).map((x) => ({ ...x, project: p.id, projectName: p.name })))
    const recent = (await c.alerts.events(project, { since: r.from, limit: visibleRules ? 500 : limit })).filter((e) => !visibleRules || visibleRules.has(e.rule)).slice(0, limit)
      .map((e) => (project === null ? { ...e, projectName: names.get(e.project) ?? null } : e))
    return { firing, recent }
  } catch {
    return { firing: [], recent: [] }
  }
}

/** Ids of the rules a dataset-scoped reader may see: those limited to one of the reader's datasets. */
export function alertVisibleRules(c: Collector, project: string, scope: string[]): string[] {
  const p = c.app.admin.project(project)
  return (p?.settings.analytics?.alerts?.rules ?? []).filter((r) => r.dataset && scope.includes(r.dataset)).map((r) => r.id)
}
