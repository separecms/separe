// The notifications module (`notifications`, src/modules.ts): admin-defined rules that send chosen activity of the
// instance, an organization or a project to channels outside Separe (chats over webhooks, typed-in email addresses,
// SMS numbers). It never replaces nor depends on a person's own notifications (Account › Notifications).
//
//   1. The activity recorder hears every new entry (app.activity.listen). The listener only queues the entry in memory
//      (cheap); matching runs right after, off the request (setImmediate), so it never slows the write down.
//   2. Each enabled rule whose level contains the entry (rules.ts visibleTo: the level's own activity, private types
//      and datasets only with includePrivate) and whose filter matches (src/activity/match.ts) adds a delivery per
//      channel: at once, or into the burst that waits (batchSeconds, quiet hours). Over the per-hour limit an entry is
//      counted in a skipped row instead.
//   3. The worker (every 2 s, the durable queue of src/lib/queue.ts) sends due deliveries, one channel's in order;
//      failures retry with backoff, permanent ones (4xx, the SMS daily cap) stop at once. After PAUSE_AFTER_FAILURES
//      failed attempts in a row a channel pauses itself (an activity entry, the state "paused" in every list) until an
//      administrator resumes it.
//
// Channels are core (src/channels/registry.ts); this file is their one delivery path: rules, digests (src/digest/targets.ts)
// and the automations' messages all become rows of notification_deliveries. Each part can be paused for a place (./pause.ts).
import type { App } from '../server/context.ts'
import type { Principal } from '../auth/permissions.ts'
import { SepareError } from '../lib/errors.ts'
import { isInstanceAdminPrincipal } from '../content/project-settings.ts'
import { allowPrivateNetwork } from '../lib/outbound.ts'
import { moduleDisabled, moduleEnabled } from '../modules.ts'
import { PAUSE_AFTER_FAILURES, channelState, channelView, checkChannel, renderFor, sendThrough, type ChannelInput } from '../channels/registry.ts'
import type { SendContext } from '../channels/kind.ts'
import type { Attempt, Channel, DeliveryEvent, Owner } from '../channels/types.ts'
import { chat } from '../chat/service.ts' // TES-833: chat app channels
import { privateTypes } from '../content/visibility.ts'
import { matchDims, type ActivityMatch } from '../activity/match.ts'
import type { ActivityDims } from '../activity/filters.ts'
import type { ActivityEvent } from '../activity/types.ts'
import type { ActivityScope } from '../activity/store.ts'
import { studio } from '../email/notices.ts'
import { NotificationStore, LEASE_MS } from './store.ts'
import { privateFieldsOf } from '../schema/private-fields.ts' // TES-954
import { checkRule, matchedEvent, quietUntil, visibleTo, type CheckedRule, type PrivateParts, type RuleInput } from './rules.ts'
import { buildMessage, deliveryEvent, type RenderContext } from './render.ts'
import { pausedError, pauseFor, placeOf, setPause, type Part, type Pause } from './pause.ts'
import type { Delivery, DeliveryStatus, Rule } from './types.ts'
import { hidesReads } from '../sharing/model.ts' // TES-852

/** Entries a delivery keeps by name (a burst counts the rest). */
const MAX_STORED_EVENTS = 20
/** Finished deliveries are kept this long. */
export const DELIVERY_RETENTION_DAYS = 30
/** Test messages per channel in 10 minutes. */
const MAX_TESTS = 10
/** How often a delivery of a paused part looks again whether the pause ended. */
const PAUSED_RECHECK_MS = 5 * 60_000
/** How long the rule cache is trusted (rules changed by another process take effect within it). */
const RULES_TTL_MS = 30_000

const levelName = (o: Pick<Owner, 'level'>) => (o.level === 'instance' ? 'server' : o.level)
export const channelNotFound = (id: string) => new SepareError(404, 'notification_channel_not_found', `No notification channel ${id} at this level`, { details: { id }, hint: 'List the channels of this level: GET …/notification-channels (MCP list_notification_channels)' })
export const ruleNotFound = (id: string) => new SepareError(404, 'notification_rule_not_found', `No notification rule ${id} at this level`, { details: { id }, hint: 'List the rules of this level: GET …/notification-rules (MCP list_notification_rules)' })

/** The start of today (UTC), for the SMS daily cap. */
const dayStart = (now = Date.now()) => `${new Date(now).toISOString().slice(0, 10)}T00:00:00.000Z`
/** The part a delivery belongs to: a digest's (its key), else the rules' (with the automations' messages). */
const partOf = (d: Pick<Delivery, 'batchKey'>): Part => (d.batchKey?.startsWith('digest:') ? 'digests' : 'rules')

const NO_RESTRICTED: ReadonlySet<string> = new Set()
const restrictedIds = new WeakMap<object, ReadonlySet<string>>()

export class NotificationService {
  app: App
  store: NotificationStore
  /** The clock (ms); tests move it. */
  now: () => number = () => Date.now()
  /** Tests: allow private addresses (a local receiver) whatever the server's setting. */
  allowPrivate: boolean | null = null
  #rules: { at: number; list: Rule[]; dims: Map<string, ActivityDims> } | null = null
  #pending: ActivityEvent[] = []
  #flushing: Promise<void> | null = null
  #private = new Map<string, { at: number; parts: PrivateParts }>()
  #pruned = 0
  #stop: (() => void) | null = null

  constructor(app: App) {
    this.app = app
    this.store = new NotificationStore(app.admin.db)
  }

  // ================================================================================================ hearing activity
  /** The recorder's listener: cheap, no I/O. */
  hear(e: ActivityEvent) {
    const r = this.#rules
    if (r && !r.list.length && this.now() - r.at < RULES_TTL_MS) return
    if (this.#pending.length > 5000) return // a runaway burst: the rest is dropped rather than held in memory
    this.#pending.push(e)
    if (!this.#flushing) this.#flushing = new Promise<void>((resolve) => setImmediate(() => {
      // The server may have closed its database meanwhile (a shutdown, the end of a test): nothing is left to match.
      try { this.#flush() } catch (err) { if (!/not open|closed/i.test((err as Error).message)) console.error('[separe] notifications', (err as Error).message) } finally { this.#flushing = null; resolve() }
    }))
  }
  /** Tests: wait until heard entries are matched and queued. */
  async settle() { while (this.#flushing) await this.#flushing }

  /** Forget the cached rules (a rule changed in this process). */
  rulesChanged() { this.#rules = null }
  #enabledRules() {
    if (!this.#rules || this.now() - this.#rules.at > RULES_TTL_MS) {
      const list = this.store.enabledRules()
      this.#rules = { at: this.now(), list, dims: new Map(list.map((r) => [r.id, safeDims(r.filters)])) }
    }
    return this.#rules
  }

  /** TES-556: the restricted documents of a dataset (base ids, deleted ones included); not cached here (the sharing service is, per generation). */
  #restrictedOf = (projectId: string, dataset: string): ReadonlySet<string> => {
    try {
      if (!this.app.sharing.any(projectId)) return NO_RESTRICTED
      const ds = this.app.admin.datasets(projectId).find((d) => d.name === dataset)
      if (!ds) return NO_RESTRICTED
      const map = this.app.sharing.restricted(ds)
      let ids = restrictedIds.get(map)
      if (!ids) restrictedIds.set(map, (ids = new Set([...map].filter(([, lists]) => hidesReads(lists)).map(([id]) => id)))) // TES-852: not the locked ones (everyone reads them)
      return ids
    } catch { return NO_RESTRICTED }
  }

  #privateOf = (projectId: string): PrivateParts => {
    const hit = this.#private.get(projectId)
    if (hit && this.now() - hit.at < 10_000) return hit.parts
    let parts: PrivateParts
    try {
      parts = { types: privateTypes(this.app.schemas.get(projectId)), datasets: new Set(this.app.admin.datasets(projectId).filter((d) => d.visibility === 'private').map((d) => d.name)),
        fields: Object.fromEntries([...privateFieldsOf(this.app.schemas.get(projectId))].map(([t, names]) => [t, [...names]])) }
    } catch { parts = { types: new Set(), datasets: new Set() } }
    if (this.#private.size > 500) this.#private.clear()
    this.#private.set(projectId, { at: this.now(), parts })
    return parts
  }

  /** Is the module on at a level (and, for an entry of a project, in that project)? */
  moduleOn(o: Pick<Owner, 'organizationId' | 'projectId'>, entryProject?: string | null): boolean {
    try {
      if (!moduleEnabled(this.app, 'notifications', o.projectId ?? undefined, o.projectId ? undefined : o.organizationId)) return false
      return !entryProject || entryProject === o.projectId || moduleEnabled(this.app, 'notifications', entryProject)
    } catch { return false }
  }

  /** Are the rules paused where this rule is defined, or in the project the entry comes from? */
  #rulesPaused(rule: Rule, entryProject: string | null | undefined): Pause | null {
    return pauseFor(this.app, 'rules', rule, this.now()) ?? (entryProject && entryProject !== rule.projectId ? pauseFor(this.app, 'rules', placeOf(entryProject), this.now()) : null)
  }
  /** Pause or resume one part of a place (./pause.ts), with an activity entry. */
  setPause(o: Owner, body: Record<string, unknown>, actor: Principal) {
    const r = setPause(this.app, o, body, actor.kind === 'user' ? actor.user.id : null)
    if (r.changed) {
      this.app.activity.record({ action: r.pause ? 'notification.paused' : 'notification.resumed', projectId: o.projectId, organizationId: o.organizationId ?? undefined, actor,
        target: { type: 'notification_part', id: r.part, label: r.part }, details: { part: r.part, level: o.level, ...(r.pause?.until ? { until: r.pause.until } : {}) } })
    }
    return r
  }

  #flush() {
    const events = this.#pending.splice(0)
    if (!events.length) return
    const rules = this.#enabledRules()
    if (!rules.list.length) return
    const channels = this.store.channelsById([...new Set(rules.list.flatMap((r) => r.channels))])
    for (const e of events) {
      for (const rule of rules.list) {
        try {
          const visible = visibleTo(e, rule, this.#privateOf, this.#restrictedOf)
          const seen = visible && matchedEvent(visible, rule, rules.dims.get(rule.id)!)
          if (!seen) continue
          if (!this.moduleOn(rule, seen.projectId) || this.#rulesPaused(rule, seen.projectId)) continue
          let matched = false
          for (const id of rule.channels) {
            const c = channels.get(id)
            if (!c || !c.enabled || c.pausedAt || !sameLevel(c, rule)) continue
            this.enqueue(rule, c, seen)
            matched = true
          }
          if (matched) this.store.ruleMatched(rule.id)
        } catch (err) { console.error('[separe] notification rule', rule.id, (err as Error).message) }
      }
    }
  }

  /** Add an entry for a channel: a new delivery, into the waiting burst, or counted as over the rule's limit. */
  enqueue(rule: Rule, c: Channel, e: ActivityEvent) {
    const now = this.now()
    const ev = deliveryEvent(e, this.eventUrl(e))
    const key = `${rule.id}|${c.id}`
    const hourAgo = new Date(now - 3600_000).toISOString()
    const grow = (d: Delivery, waiting = true) => {
      const events = d.events.length < MAX_STORED_EVENTS ? [...d.events, ev] : d.events
      return this.store.growDelivery(d.id, events, d.eventCount + 1, this.message(rule, events, d.eventCount + 1), waiting)
    }
    if (rule.maxPerHour !== null && this.store.countSince(rule.id, c.id, hourAgo) >= rule.maxPerHour) {
      const open = this.store.openBatch(key)
      if (open && grow(open)) return
      const skip = this.store.openSkip(`limit:${key}`, hourAgo)
      if (skip && grow(skip, false)) return
      this.store.insertDelivery({ channelId: c.id, ruleId: rule.id, status: 'skipped', batchKey: `limit:${key}`, events: [ev], eventCount: 1, message: this.message(rule, [ev], 1), nextAttemptAt: null,
        error: `rate_limited: the rule sends at most ${rule.maxPerHour} messages an hour to this channel; entries over the limit are counted here and not sent` })
      return
    }
    const quiet = quietUntil(rule.quietHours, now)
    const wait = quiet ?? (rule.batchSeconds > 0 ? now + rule.batchSeconds * 1000 : null)
    if (wait !== null) {
      const open = this.store.openBatch(key)
      if (open && grow(open)) return
    }
    this.store.insertDelivery({ channelId: c.id, ruleId: rule.id, status: 'pending', batchKey: wait !== null ? key : null, events: [ev], eventCount: 1, message: this.message(rule, [ev], 1),
      nextAttemptAt: new Date(wait ?? now).toISOString() })
  }

  /** A rule's message over entries (one entry reads its template; a burst lists them). */
  message(rule: Pick<Rule, 'id' | 'name' | 'template' | 'level' | 'organizationId' | 'projectId'>, events: DeliveryEvent[], count: number) {
    const ctx: RenderContext = count <= 1 && events[0] ? this.#contextOf(events[0].projectId, events[0].organizationId, rule.name) : this.#contextOf(rule.projectId, rule.organizationId, rule.name)
    return buildMessage(events, count, rule.template, { ...ctx, ruleId: rule.id })
  }
  #contextOf(projectId: string | null, organizationId: string | null, rule: string): RenderContext {
    const project = projectId ? this.app.admin.project(projectId)?.name ?? null : null
    const oid = organizationId ?? (projectId ? this.app.admin.project(projectId)?.organizationId ?? null : null)
    const organization = oid ? this.app.identity.orgs.get(oid)?.name ?? null : null
    return { project, organization, rule }
  }

  // ================================================================================================ links
  #studio() { return studio(this.app) }
  /** The Separe mark the Studio serves, for chat card headers; none on a local server (a chat cannot fetch it). */
  #imageUrl(): string | null {
    const s = this.#studio()
    return allowPrivateNetwork(s) ? null : `${s}/brand/icon-192.png`
  }
  /** An entry's page in the Studio. */
  eventUrl(e: Pick<ActivityEvent, 'id' | 'projectId' | 'organizationId' | 'dataset'>): string {
    const s = this.#studio()
    if (e.projectId) {
      const ds = e.dataset || this.app.admin.project(e.projectId)?.settings.defaultDataset || 'production'
      return `${s}/p/${encodeURIComponent(e.projectId)}/${encodeURIComponent(ds)}/activity/${encodeURIComponent(e.id)}`
    }
    if (e.organizationId) return `${s}/organizations/${encodeURIComponent(e.organizationId)}/settings/activity/${encodeURIComponent(e.id)}`
    return `${s}/instance/activity/${encodeURIComponent(e.id)}`
  }
  /** The level's Notifications page in the Studio. */
  manageUrl(o: Pick<Owner, 'organizationId' | 'projectId'>): string {
    const s = this.#studio()
    if (o.projectId) {
      const ds = this.app.admin.project(o.projectId)?.settings.defaultDataset || 'production'
      return `${s}/p/${encodeURIComponent(o.projectId)}/${encodeURIComponent(ds)}/settings/notifications`
    }
    if (o.organizationId) return `${s}/organizations/${encodeURIComponent(o.organizationId)}/settings/notifications`
    return `${s}/instance/notifications`
  }
  /** The level's name: the project, the organization, “the server”. */
  levelLabel(o: Pick<Owner, 'organizationId' | 'projectId'>): string {
    if (o.projectId) return this.app.admin.project(o.projectId)?.name ?? o.projectId
    if (o.organizationId) return this.app.identity.orgs.get(o.organizationId)?.name ?? o.organizationId
    return 'the server'
  }

  // ================================================================================================ the worker
  start() {
    this.#stop = this.app.jobs.every('notification-deliveries', { intervalMs: 2000, firstMs: 3000, module: 'notifications', run: () => this.tick() })
    return this.#stop
  }

  /** One pass: the due deliveries, each channel's in order, channels side by side. Returns how many were tried. */
  async tick(): Promise<number> {
    const now = this.now()
    if (now - this.#pruned > 3600_000) { this.#pruned = now; this.store.prune(new Date(now - DELIVERY_RETENTION_DAYS * 864e5).toISOString()) }
    const due = this.store.due(now, 20).filter((d) => this.store.claim(d.id, now))
    const byChannel = new Map<string, Delivery[]>()
    for (const d of due) byChannel.set(d.channelId, [...(byChannel.get(d.channelId) ?? []), d])
    await Promise.all([...byChannel.values()].map(async (list) => {
      for (const d of list) { try { await this.deliver(d) } catch (e) { console.error('[separe] notification delivery', (e as Error).message) } }
    }))
    return due.length
  }

  /** One attempt of a delivery this process holds. */
  async deliver(d: Delivery): Promise<Attempt> {
    const c = this.store.channel(d.channelId)
    if (!c) { this.store.finish(d.id, { status: 'failed', nextAttemptAt: null, error: 'The channel was deleted' }); return { ok: false, error: 'The channel was deleted' } }
    const rule = d.ruleId ? this.store.rule(d.ruleId) : null
    const paused = d.test ? null : pauseFor(this.app, partOf(d), c, this.now())
    if (paused) { this.store.postpone(d.id, new Date(Math.min(this.now() + PAUSED_RECHECK_MS, paused.until ? Date.parse(paused.until) : Infinity)).toISOString()); return { ok: false, error: 'paused' } }
    // Quiet hours that began after the delivery was queued: it waits for their end (without an attempt).
    const quiet = !d.test && rule ? quietUntil(rule.quietHours, this.now()) : null
    if (quiet) { this.store.postpone(d.id, new Date(quiet).toISOString()); return { ok: false, error: 'quiet hours' } }
    const a = await sendThrough(this.#sendContext(c), c, { ...d, rule: rule ? { id: rule.id, name: rule.name } : null })
    if (a.progress) this.store.setProgress(d.id, a.progress, a.units ?? d.units)
    if (a.ok) {
      this.store.finish(d.id, { status: 'sent', nextAttemptAt: null, httpStatus: a.status, response: a.response })
      if (!d.test) this.store.channelSent(c.id)
      return a
    }
    if (a.skipped) { this.store.finish(d.id, { status: 'skipped', nextAttemptAt: null, httpStatus: a.status, error: a.error, response: a.response }); return a }
    const f = this.store.queue.failure(d.attempts, this.now(), !!a.permanent || d.test)
    this.store.finish(d.id, { status: f.gaveUp ? 'failed' : 'pending', nextAttemptAt: f.nextAttemptAt, httpStatus: a.status, error: a.error, response: a.response })
    if (!d.test) {
      const streak = this.store.channelFailed(c.id, a.error ?? 'failed')
      if (streak >= PAUSE_AFTER_FAILURES) this.#pause(c, `Paused after ${streak} failed attempts in a row. Last error: ${a.error ?? 'failed'}`)
    }
    return a
  }
  #pause(c: Channel, reason: string) {
    if (!this.store.pauseChannel(c.id, reason)) return
    this.app.activity.record({ action: 'notification.channel_paused', projectId: c.projectId, organizationId: c.organizationId ?? undefined, actor: { kind: 'system', id: null, label: 'Notifications' },
      outcome: 'failed', target: { type: 'notification_channel', id: c.id, label: c.name }, details: { name: c.name, kind: c.kind, reason: reason.slice(0, 300) } })
  }

  #sendContext(c: Channel): SendContext {
    return {
      app: this.app, manageUrl: this.manageUrl(c), where: this.levelLabel(c),
      smsToday: (id: string) => this.store.unitsSince(id, dayStart(this.now())),
      allowPrivate: this.allowPrivate ?? allowPrivateNetwork(this.app.config.publicUrl),
      imageUrl: this.#imageUrl(),
      postAsApp: (projectId, connectionId, space, message, threadKey) => chat(this.app).sendToSpace(projectId, connectionId, space, { raw: message }, threadKey),
    }
  }

  // ================================================================================================ channels
  channels(o: Pick<Owner, 'organizationId' | 'projectId'>) {
    const rules = this.store.rules(o)
    const today = dayStart(this.now())
    return this.store.channels(o).map((c) => channelView(c, { usedBy: rules.filter((r) => r.channels.includes(c.id)).map((r) => ({ id: r.id, name: r.name })), ...(c.kind === 'sms' ? { smsToday: this.store.unitsSince(c.id, today) } : {}) }))
  }
  channelOf(o: Owner, id: string): Channel {
    const c = this.store.channel(id)
    if (!c || !sameLevel(c, o)) throw channelNotFound(id)
    return c
  }

  /** Create or change a channel. Returns the view, the signing secret when one was made (shown once) and warnings. */
  upsertChannel(o: Owner, id: string | null, body: ChannelInput, actor: Principal, dryRun = false) {
    const prev = id ? this.channelOf(o, id) : null
    const c = checkChannel(body, prev, { allowHttp: this.allowPrivate ?? allowPrivateNetwork(this.app.config.publicUrl), envRefs: isInstanceAdminPrincipal(actor as never) })
    if (c.config.connectionId) {
      // TES-833: a channel that posts as a chat app belongs to a project and names one of its chat connections.
      if (o.level !== 'project' || !o.projectId) throw new SepareError(422, 'invalid_notification_channel', 'A channel that posts as a chat app belongs to a project', { hint: 'Add it in the project\'s Settings › Notifications; for the server and organizations send url, the space\'s incoming webhook' })
      const conn = chat(this.app).store.connection(c.config.connectionId!)
      if (!conn || conn.projectId !== o.projectId) throw new SepareError(422, 'invalid_notification_channel', `Chat connection ${c.config.connectionId} not found in this project`, { hint: 'GET /v1/projects/<pid>/chat-connections lists them (call_api over MCP)' })
      if (conn.platform !== 'google_chat') throw new SepareError(422, 'invalid_notification_channel', `The chat connection "${conn.name}" is not a Google Chat app`, { hint: 'A google_chat channel posts through a Google Chat connection; for Slack and Teams add a channel with the incoming webhook URL' })
    }
    const draft: Channel = { ...(prev ?? { id: 'nch_dry_run', ...o, pausedAt: null, pausedReason: null, consecutiveFailures: 0, lastSentAt: null, lastFailedAt: null, lastError: null, createdBy: null, createdAt: '', updatedAt: '' }),
      name: c.name, kind: c.kind, enabled: c.enabled, config: c.config, secrets: c.secrets, ...(c.resume ? { pausedAt: null, pausedReason: null, consecutiveFailures: 0 } : {}) }
    if (dryRun) return { channel: channelView(draft), warnings: c.warnings, dryRun: true }
    let cid = id
    if (prev) this.store.updateChannel(prev.id, { name: c.name, config: c.config, secrets: c.secrets, enabled: c.enabled, resume: c.resume })
    else cid = this.store.insertChannel({ organizationId: o.organizationId, projectId: o.projectId, name: c.name, kind: c.kind, config: c.config, secrets: c.secrets, enabled: c.enabled, createdBy: actorId(actor) })
    const saved = this.store.channel(cid!)!
    this.app.activity.record({ action: prev ? 'notification.channel_updated' : 'notification.channel_created', projectId: o.projectId, organizationId: o.organizationId ?? undefined, actor,
      target: { type: 'notification_channel', id: saved.id, label: saved.name }, details: { name: saved.name, kind: saved.kind, ...(saved.config.provider ? { provider: saved.config.provider } : {}),
        ...(prev ? { fields: Object.keys(body).filter((k) => k !== 'dryRun') } : {}), ...(c.resume && prev?.pausedAt ? { resumed: true } : {}) } })
    this.rulesChanged()
    return { channel: this.channels(o).find((x) => x.id === saved.id)!, warnings: c.warnings, ...(c.newSigningSecret ? { signingSecret: c.newSigningSecret } : {}) }
  }

  /** Delete a channel; the rules that sent to it lose it (named in the answer). */
  deleteChannel(o: Owner, id: string, actor: Principal) {
    const c = this.channelOf(o, id)
    const users = this.store.rulesUsing(c.id)
    for (const r of users) this.store.updateRule(r.id, { ...r, channels: r.channels.filter((x) => x !== c.id) })
    this.store.deleteChannel(c.id)
    this.app.activity.record({ action: 'notification.channel_deleted', projectId: o.projectId, organizationId: o.organizationId ?? undefined, actor,
      target: { type: 'notification_channel', id: c.id, label: c.name }, details: { name: c.name, kind: c.kind, rules: users.length } })
    this.rulesChanged()
    return { deleted: true, id: c.id, rulesChanged: users.map((r) => ({ id: r.id, name: r.name, channelsLeft: r.channels.length - 1 })) }
  }

  /**
   * TES-857: an automation's message to one of the project's channels (the Post to a channel step): queued like a rule's
   * delivery, so the worker sends it with retries. `key` makes a retried step post once.
   */
  postFromAutomation(projectId: string, channelId: string, m: { title: string; text?: string | null; url?: string | null; automation: string }, key: string): { deliveryId: string; channel: string } {
    const o: Owner = { level: 'project', organizationId: null, projectId }
    if (!moduleEnabled(this.app, 'notifications', projectId)) throw moduleDisabled('notifications')
    const paused = pauseFor(this.app, 'rules', o, this.now())
    if (paused) throw pausedError(paused, 'project')
    const c = this.channelOf(o, channelId)
    if (!c.enabled || c.pausedAt) throw new SepareError(409, 'channel_disabled', `The channel “${c.name}” is turned off or paused`, { hint: 'Turn it on in Settings › Notifications › Channels' })
    const batchKey = `automation:${key}`.slice(0, 300)
    const had = this.store.byBatchKey(batchKey)
    if (had) return { deliveryId: had.id, channel: c.id }
    const place = this.#contextOf(projectId, null, '')
    const message = { title: m.title.slice(0, 300), text: m.text?.slice(0, 4000) ?? '', url: m.url ?? '', lines: [], more: 0, subtitle: [place.project, m.automation].filter(Boolean).join(' · '), facts: [], thread: null }
    const id = this.store.insertDelivery({ channelId: c.id, ruleId: null, status: 'pending', batchKey, events: [], eventCount: 0, message, nextAttemptAt: new Date(this.now()).toISOString() })
    return { deliveryId: id, channel: c.id }
  }

  /** Send a test message to a channel now (one attempt, logged as a test). */
  async testChannel(o: Owner, id: string, actor: Principal, who: string | null) {
    const c = this.channelOf(o, id)
    if (this.store.testsSince(c.id, new Date(this.now() - 600_000).toISOString()) >= MAX_TESTS) throw new SepareError(429, 'rate_limited', `At most ${MAX_TESTS} test messages per channel in 10 minutes`, { hint: 'Wait a few minutes; the delivery log shows the earlier tests' })
    const where = this.levelLabel(o)
    const place = this.#contextOf(o.projectId, o.organizationId, '')
    const message = { title: `Separe test: notifications to “${c.name}” work`, text: `A test message from ${where}. Rules of this ${levelName(o)} that name this channel send here.`, url: this.manageUrl(o), lines: [], more: 0,
      subtitle: [place.project, place.organization].filter(Boolean).join(' · ') || 'The server', facts: who ? [{ label: 'Sent by', value: who }] : [], thread: null }
    const did = this.store.insertDelivery({ channelId: c.id, ruleId: null, status: 'pending', batchKey: null, events: [], eventCount: 0, message, test: true, nextAttemptAt: new Date(this.now()).toISOString(), leaseUntil: this.now() + LEASE_MS })
    const a = await this.deliver(this.store.delivery(did)!)
    this.app.activity.record({ action: 'notification.channel_tested', projectId: o.projectId, organizationId: o.organizationId ?? undefined, actor, outcome: a.ok ? 'success' : 'failed',
      target: { type: 'notification_channel', id: c.id, label: c.name }, details: { name: c.name, kind: c.kind, ok: a.ok, ...(a.status ? { status: a.status } : {}) } })
    return { ok: a.ok, status: a.status ?? null, response: a.response ?? null, error: a.error ?? null, delivery: this.deliveryView(this.store.delivery(did)!) }
  }

  // ================================================================================================ rules
  rules(o: Pick<Owner, 'organizationId' | 'projectId'>) {
    const names = new Map(this.store.channels(o).map((c) => [c.id, { id: c.id, name: c.name, kind: c.kind, state: channelState(c) }]))
    return this.store.rules(o).map((r) => ruleView(r, names))
  }
  ruleOf(o: Owner, id: string): Rule {
    const r = this.store.rule(id)
    if (!r || !sameLevel(r, o)) throw ruleNotFound(id)
    return r
  }

  /** Create or change a rule; `dryRun` saves nothing and answers the preview (what it would have sent of the recent activity). */
  /**
   * TES-847: the projects a rule of this level may name in filters.project: an organization's own projects, every
   * project of the server; none for a project's rule (it hears its own project only).
   */
  projectChoices(o: Owner): { id: string; name: string }[] {
    if (o.level === 'project') return []
    const all = this.app.admin.listProjects()
    const own = o.level === 'organization' ? new Set(this.app.identity.orgs.projectIds(o.organizationId!)) : null
    return all.filter((p) => !own || own.has(p.id)).map((p) => ({ id: p.id, name: p.name }))
  }

  upsertRule(o: Owner, id: string | null, body: RuleInput, actor: Principal, dryRun = false) {
    const prev = id ? this.ruleOf(o, id) : null
    const channels = new Map(this.store.channels(o).map((c) => [c.id, c]))
    const r = checkRule(body, prev, o.level, (cid) => channels.has(cid))
    // TES-847: a rule names only projects its level administers (an organization's rule its own projects).
    const named = [...(r.filters.project ?? []), ...(r.filters['not.project'] ?? [])]
    if (named.length) {
      const ok = new Set(this.projectChoices(o).map((p) => p.id))
      const unknown = [...new Set(named.filter((pid) => !ok.has(pid)))]
      if (unknown.length) {
        throw new SepareError(422, 'invalid_notification_rule', `filters.project names ${unknown.length === 1 ? 'a project' : 'projects'} outside this ${o.level}: ${unknown.join(', ')}`, {
          details: { unknown }, hint: `Name projects of this ${o.level}; GET …/notification-rules/actions lists them under projects` })
      }
    }
    if (dryRun) return { rule: ruleView({ ...(prev ?? draftRule(o)), ...r }, new Map([...channels.values()].map((c) => [c.id, { id: c.id, name: c.name, kind: c.kind, state: channelState(c) }]))), preview: this.preview(o, r, channels), dryRun: true }
    let rid = id
    if (prev) this.store.updateRule(prev.id, r)
    else rid = this.store.insertRule({ ...r, level: o.level, organizationId: o.organizationId, projectId: o.projectId, createdBy: actorId(actor) } as never)
    const saved = this.store.rule(rid!)!
    this.app.activity.record({ action: prev ? 'notification.rule_updated' : 'notification.rule_created', projectId: o.projectId, organizationId: o.organizationId ?? undefined, actor,
      target: { type: 'notification_rule', id: saved.id, label: saved.name }, details: { name: saved.name, actions: (saved.filters.action ?? []).slice(0, 10), channels: saved.channels.length, enabled: saved.enabled,
        ...(prev ? { fields: Object.keys(body).filter((k) => k !== 'dryRun') } : {}) } })
    this.rulesChanged()
    return { rule: this.rules(o).find((x) => x.id === saved.id)! }
  }

  deleteRule(o: Owner, id: string, actor: Principal) {
    const r = this.ruleOf(o, id)
    this.store.deleteRule(r.id)
    this.app.activity.record({ action: 'notification.rule_deleted', projectId: o.projectId, organizationId: o.organizationId ?? undefined, actor,
      target: { type: 'notification_rule', id: r.id, label: r.name }, details: { name: r.name } })
    this.rulesChanged()
    return { deleted: true, id: r.id }
  }

  /**
   * The preview of a rule: which of the level's last `limit` activity entries it would have sent (the same visibility
   * and filter as delivery), and the message of the newest of them as each of its channels would carry it.
   */
  preview(o: Owner, r: CheckedRule, channels?: Map<string, Channel>, limit = 50) {
    const scope: ActivityScope = o.projectId ? { projectId: o.projectId } : o.organizationId ? { organizationId: o.organizationId } : {}
    const recent = this.app.activity.store.latest(scope, limit)
    const dims = safeDims(r.filters)
    const rule = { ...draftRule(o), ...r }
    const matched = recent.flatMap((e) => { const seen = visibleTo(e, rule, this.#privateOf, this.#restrictedOf); return (seen && matchedEvent(seen, rule, dims)) ?? [] })
    const first = matched[0]
    const ev = first ? deliveryEvent(first, this.eventUrl(first)) : null
    const message = ev ? this.message(rule, [ev], 1) : null
    const byId = channels ?? new Map(this.store.channels(o).map((c) => [c.id, c]))
    return {
      checked: recent.length,
      matched: matched.length,
      entries: matched.slice(0, limit).map((e) => ({ id: e.id, ts: e.ts, action: e.action, summary: deliveryEvent(e, null).summary, actor: deliveryEvent(e, null).actor, url: this.eventUrl(e) })),
      message,
      channels: message ? r.channels.map((id) => byId.get(id)).filter((c): c is Channel => !!c).map((c) => ({
        id: c.id, name: c.name, kind: c.kind,
        ...renderFor(c, message, { id: 'ndl_PREVIEW0000000000000', test: false, rule: { id: 'nrl_preview', name: r.name }, count: 1, events: ev ? [ev] : [], imageUrl: null, publicUrl: this.app.config.publicUrl }),
      })) : [],
      ...(r.quietHours && quietUntil(r.quietHours, this.now()) ? { quietUntil: new Date(quietUntil(r.quietHours, this.now())!).toISOString() } : {}),
    }
  }

  // ================================================================================================ deliveries
  deliveries(o: Pick<Owner, 'organizationId' | 'projectId'>, f: { channelId?: string; ruleId?: string; status?: DeliveryStatus[]; page?: number; pageSize?: number } = {}) {
    const pageSize = Math.min(Math.max(f.pageSize ?? 50, 1), 200), page = Math.max(f.page ?? 1, 1)
    const r = this.store.deliveries(o, { ...f, offset: (page - 1) * pageSize, limit: pageSize })
    return { deliveries: r.items.map((d) => this.deliveryView(d)), page, pageSize, total: r.total, pages: Math.max(1, Math.ceil(r.total / pageSize)) }
  }
  deliveryView(d: Delivery) {
    const { progress: _p, batchKey: _b, ...rest } = d
    return rest
  }
  retryDelivery(o: Owner, id: string, actor: Principal) {
    const d = this.store.delivery(id)
    if (!d || !sameLevel(this.channelOf(o, d.channelId), o)) throw new SepareError(404, 'not_found', `No delivery ${id} at this level`, { hint: 'List the deliveries: GET …/notification-deliveries' })
    if (d.status !== 'failed' && d.status !== 'pending') throw new SepareError(409, 'conflict', `The delivery is ${d.status}: only failed or waiting deliveries are sent again`, { hint: 'Send a test to check the channel instead' })
    if (!this.store.retry(id)) throw new SepareError(409, 'conflict', 'The delivery is being sent right now', { hint: 'Wait a moment and look at the delivery log' })
    this.app.activity.record({ action: 'notification.delivery_retried', projectId: o.projectId, organizationId: o.organizationId ?? undefined, actor, target: { type: 'notification_delivery', id, label: null }, details: { channel: d.channelId } })
    return { retried: true, id }
  }
}

const sameLevel = (a: Pick<Owner, 'organizationId' | 'projectId'>, b: Pick<Owner, 'organizationId' | 'projectId'>) =>
  (a.projectId ?? null) === (b.projectId ?? null) && (a.projectId ? true : (a.organizationId ?? null) === (b.organizationId ?? null))
const actorId = (p: Principal): string | null => (p.kind === 'user' ? p.user.id : 'token' in p && p.token ? (p.token as { id?: string }).id ?? null : null)
const safeDims = (m: ActivityMatch): ActivityDims => { try { return matchDims(m) } catch { return { action: { in: ['(none)'], not: [] } } } }
const draftRule = (o: Owner): Rule => ({ id: 'nrl_dry_run', ...o, name: '', enabled: true, filters: {}, channels: [], template: null, batchSeconds: 0, maxPerHour: null, quietHours: null, includePrivate: false, lastMatchedAt: null, createdBy: null, createdAt: '', updatedAt: '' })

export function ruleView(r: Rule, channels: Map<string, { id: string; name: string; kind: string; state: string }>) {
  return {
    id: r.id, level: r.level, organizationId: r.organizationId, projectId: r.projectId, name: r.name, enabled: r.enabled, filters: r.filters,
    channels: r.channels.map((id) => channels.get(id) ?? { id, name: id, kind: 'unknown', state: 'missing' }), template: r.template, batchSeconds: r.batchSeconds, maxPerHour: r.maxPerHour,
    quietHours: r.quietHours, includePrivate: r.includePrivate, lastMatchedAt: r.lastMatchedAt, createdAt: r.createdAt, updatedAt: r.updatedAt,
  }
}

const services = new WeakMap<App, NotificationService>()
export function notifications(app: App): NotificationService {
  let s = services.get(app)
  if (!s) { s = new NotificationService(app); services.set(app, s) }
  return s
}

/** Listen to the activity recorder (the App calls it once; the worker starts in src/main.ts). */
export function installNotifications(app: App) {
  app.activity.listen((e) => notifications(app).hear(e))
}
