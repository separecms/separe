// 0.34 (N1, TES-365): the activity recorder. Every module records through app.activity.record() (the audit entry
// point since WS-B); the recorder fills in what the caller does not know: the actor from a principal or access, the
// category of the action, the surface (via), client and request id of the current request or MCP tool call, the IP
// under the privacy setting, a summary sentence, and the organization. Secrets never reach a row (redact(), src/lib/redact.ts).
//
// Content events are recorded by the content hook (./content.ts) through recordContent(), which coalesces draft edits:
// consecutive saves of one document by the same actor fold into one "document.edited" event while they keep coming,
// closed after 10 minutes without a save or by any other event on the document (publish, discard, delete, …).
import type { DatabaseSync } from 'node:sqlite'
import type { Access, Principal } from '../auth/permissions.ts'
import { currentRequest } from '../identity/request.ts'
import { ActivityStore } from './store.ts'
import { callScope } from './scope.ts'
import { ActivityHub } from './live.ts'
import { contentSummary, eventSummary } from './summary.ts'
import { categoryOf, type ActivityActor, type ActivityEvent, type Category, type Outcome, type Via } from './types.ts'
import { privateIp, type IpMode } from '../lib/ip-privacy.ts'
import { subKey } from '../lib/keys.ts'
import { redact } from '../lib/redact.ts' // TES-679: one redactor for the activity log and analytics

import type { ActivityAction } from './actions.ts'
export type { ActivityAction }
export interface ActivityInput {
  action: ActivityAction
  projectId?: string | null
  /** The organization (defaults to the project's); organization administrators read their organization's events. */
  organizationId?: string | null
  dataset?: string | null
  target?: { type?: string | null; id?: string | null; label?: string | null }
  details?: Record<string, unknown>
  /** Who acted: a principal, an Access (its `agent` tag marks MCP and automation activity), or an explicit actor. Default: system. */
  actor?: Principal | Access | ActivityActor
  ip?: string | null
  /** TES-470: false records neither the IP address nor the user agent, nor the client named after it (form submissions promise never to store them; TES-743: a caller from outside the organization). */
  clientInfo?: boolean
  category?: Category
  via?: Via
  client?: string | null
  outcome?: Outcome
  docType?: string | null
  revision?: string | null
  summary?: string
  changes?: string[] | null
  ts?: string
}

/**
 * TES-767: a sign-in attempt that names no account (an unknown address, an invalid link, a refused attempt): the
 * activity log is keyed to people and cannot hold it, so only the security log (src/security/log.ts) gets it.
 * `identifier` is what was typed; the security log keeps it only when it is a valid email address.
 */
export interface SignInAttempt {
  action: 'auth.login_failed' | 'auth.magic_link_requested' | 'auth.password.reset_requested'
  result: 'unknown_account' | 'account_disabled' | 'account_inactive' | 'rate_limited' | 'link_invalid' | 'sso_refused'
  method: string
  identifier?: unknown
  locked?: boolean
}
/** TES-767: where sign-in events and firewall bans go besides the activity log (the security log; set by the App). */
export interface SecuritySink {
  /** Every auth.* event (also when its category is not recorded), with the full client address. `id`: the audit row, or null. */
  event(e: Omit<ActivityEvent, 'id'> & { id: string | null }, ip: string | null): void
  attempt(a: SignInAttempt): void
  ban(b: { scope: string; ip: string; reason: string; auto: boolean; createdAt: number; until: number }, change: 'ban' | 'unban'): void
}

/** Who acted, as services take it to record their events: an Access (the usual), a principal, or an explicit actor. */
export type Actor = ActivityInput['actor']

export function actorOf(a: ActivityInput['actor']): ActivityActor {
  if (!a) return { kind: 'system', id: null, label: null }
  if ('principal' in a) {
    let base = actorOf(a.principal)
    // 0.121 (H): a personal credential or OAuth grant acting in a project carries its person in the agent tag (userId).
    const uid = a.agent?.kind === 'token' && a.agent.via !== 'automation' ? a.agent.userId : undefined
    if (uid && base.kind !== 'user' && !base.onBehalfOf) base = { ...base, onBehalfOf: { id: uid, name: null } }
    return (a.agent?.via === 'mcp' || a.agent?.kind === 'llm') && base.kind !== 'user' ? { ...base, kind: 'agent' } : base
  }
  if ('kind' in a && 'label' in a && !('user' in a) && !('token' in a)) return a as ActivityActor
  const p = a as Principal
  const person = (u: { id: string; name?: string | null; email: string }) => ({ id: u.id, name: u.name || u.email })
  // WS-O: an agent credential acting as its user (instance-level MCP tools) is recorded as the agent, for the user (0.121: onBehalfOf).
  if (p.kind === 'user' && p.agent) return { kind: 'agent', id: p.agent.tokenId ?? p.user.id, label: p.agent.label ?? 'Agent', onBehalfOf: person(p.user) }
  if (p.kind === 'user') return { kind: 'user', id: p.user.id, label: p.user.name || p.user.email } // the name reads better in the timeline; read routes add the email
  if (p.kind === 'personal') return { kind: 'agent', id: p.credential.id, label: p.credential.label, onBehalfOf: person(p.user) }
  if (p.kind === 'token') return { kind: p.via === 'mcp' ? 'agent' : 'token', id: p.token.id, label: p.token.label, ...(p.token.userId ? { onBehalfOf: { id: p.token.userId, name: null } } : {}) }
  if (p.kind === 'organization') return { kind: 'token', id: p.token.id, label: p.token.label } // 0.18 (WS-O1)
  if (p.kind === 'instance') return { kind: p.via === 'mcp' ? 'agent' : 'token', id: p.token.id, label: p.token.label } // TES-475
  return { kind: 'anonymous', id: null, label: null }
}

/** TES-371: the user who created the API token behind an event, recorded so the detail can name them after the token is gone. */
function tokenCreator(a: ActivityInput['actor']): string | null {
  if (!a || typeof a !== 'object') return null
  if ('principal' in a) return tokenCreator(a.principal)
  const p = a as Principal
  // An explicit actor ({ kind: 'token', id, label }) has no token object.
  return (p.kind === 'token' || p.kind === 'organization' || p.kind === 'instance') && 'token' in p ? (p.token as { createdBy?: string | null }).createdBy ?? null : null
}

/** The surface an Access or principal tags itself with (automation runs, MCP dispatches), if any. */
function taggedVia(a: ActivityInput['actor']): Via | null {
  if (!a || typeof a !== 'object') return null
  if ('principal' in a) {
    if (a.agent?.via === 'automation') return 'automation'
    if (a.agent?.via === 'mcp') return 'mcp'
    return taggedVia(a.principal)
  }
  if ('kind' in a && (a.kind === 'token' || a.kind === 'organization' || a.kind === 'instance') && 'via' in a) {
    const v = (a as { via?: string }).via
    return v === 'automation' ? 'automation' : v === 'mcp' ? 'mcp' : null
  }
  return null
}


/** A content event as the content hook builds it (one document, or a bulk event with `documents`). */
export interface ContentEventInput extends ActivityInput {
  projectId: string
  dataset: string
  /** Coalesce with the actor's previous save of this document (single-document draft edits). */
  coalesce?: boolean
}

export const COALESCE_IDLE_MS = 10 * 60_000
/** TES-485: recorded whatever a level's categories say (changes to what is logged, exports of the logs), and the alerts about failed sign-ins. */
export const ALWAYS_RECORDED_ACTIONS = new Set(['activity.settings_updated', 'analytics.settings_updated', 'instance.logging_limits_updated', 'activity.exported', 'analytics.exported', 'security.exported', 'instance.security_log_updated',
  'security.sign_in_alert', 'organization.sign_in_alert'])

export class ActivityLog {
  store: ActivityStore
  hub = new ActivityHub()
  /** The organization of a project (set by Identity). */
  organizationOf?: (projectId: string) => string | null
  /** The IP privacy mode of a project (its analytics setting) or, for null, of the instance (set by the App). */
  ipMode?: (projectId: string | null, organizationId?: string | null) => IpMode
  /**
   * TES-666: the key of the "hash" IP mode, a sub-key of the instance secret (SEPARE_SECRET_KEY, else the server's
   * secret.key file: set by the App, which knows where the file is). Never a constant: without either, a random key
   * of this process, so a hash cannot be turned back into an address by trying all of them.
   */
  ipKey: () => string = () => subKey('ip-daily').toString('base64url')
  /** TES-377: forget the cached instance IP mode (after the instance activity settings change). */
  ipModeChanged?: () => void
  /** TES-485: does this level record events of this category (settings.activity.categories)? Set by the App; unset records all. */
  categoryEnabled?: (projectId: string | null, organizationId: string | null, category: Category) => boolean
  /** The plugin whose code is writing right now (set by the App from the plugin runtime). */
  pluginOrigin?: () => string | null
  /** Called after each new event (tests, embedders); errors are swallowed. */
  onEntry?: (e: ActivityEvent) => void
  /** Listeners of new events (listen()): the notifications module, person notifications. */
  #listeners = new Set<(e: ActivityEvent) => void>()
  /** 0.121 (H): a person's name (else email) by user id, for the person an agent acted for (set by the App). */
  userLabel?: (id: string) => string | null
  /** TES-700: records the client of a new event made in a request (client details; set by the App). */
  clientHook?: (e: ActivityEvent) => void
  /** TES-767: the security log (src/security/log.ts). */
  security?: SecuritySink
  /** Documents whose edit event a later event closed: "<project>|<dataset>|<id>" → time (bulk events have no target). */
  #closed = new Map<string, string>()
  #last = 0
  /** Strictly increasing event times in this process (events of one millisecond keep their order in the log). */
  #now(): string { const t = Math.max(Date.now(), this.#last + 1); this.#last = t; return new Date(t).toISOString() }

  constructor(db: DatabaseSync) { this.store = new ActivityStore(db) }

  /**
   * Hear every new event (not the coalesced updates of an edit), after it is stored. A listener must be cheap (a
   * lookup in memory); I/O goes into a queue or runs later. It never breaks recording: errors are swallowed.
   * Returns the function that stops listening.
   */
  listen(fn: (e: ActivityEvent) => void): () => void {
    this.#listeners.add(fn)
    return () => { this.#listeners.delete(fn) }
  }

  /** Record an event. Recording never breaks the request that caused it; returns the event id (null on failure). */
  record(e: ActivityInput): string | null {
    try {
      const ev = this.#build(e)
      const sec = this.security && ev.action.startsWith('auth.') ? this.security : null
      if (!this.#wanted(ev)) {
        if (sec) this.#secure(sec, { ...ev, id: null }, e)
        return null
      }
      const scope = callScope()
      if (scope) scope.events++
      const id = this.store.insert(ev)
      this.#emit({ ...ev, id } as ActivityEvent, 'created')
      if (sec) this.#secure(sec, { ...ev, id }, e)
      return id
    } catch (err) {
      console.error('[separe activity] failed to record', e.action, (err as Error).message)
      return null
    }
  }

  /** Record a content event; single-document draft edits coalesce (see the file comment). */
  recordContent(e: ContentEventInput): string | null {
    try {
      const ev = this.#build(e)
      if (!this.#wanted(ev)) return null
      const key = `${e.projectId}|${e.dataset}|${ev.target.id ?? ''}`
      if (e.coalesce && ev.target.id) {
        const prev = this.store.latestFor(e.projectId, e.dataset, ev.target.id)
        const closed = this.#closed.get(key)
        if (prev && prev.action === ev.action && prev.outcome === 'success' && prev.actor.kind === ev.actor.kind && prev.actor.id === ev.actor.id && prev.via === ev.via
          && Date.parse(ev.ts) - Date.parse(prev.ts) < COALESCE_IDLE_MS && Date.parse(ev.ts) >= Date.parse(prev.ts) && !(closed && closed >= prev.ts)) {
          const changes = [...new Set([...(prev.changes ?? []), ...(ev.changes ?? [])])].slice(0, 100)
          const count = prev.count + 1
          const firstTs = prev.firstTs ?? prev.ts
          const summary = contentSummary({ action: ev.action, label: ev.target.label ?? prev.target.label, type: ev.docType, id: ev.target.id, tool: (ev.details?.tool as string | undefined) ?? null })
          const details = { ...(prev.details ?? {}), ...(ev.details ?? {}), saves: count }
          this.store.coalesce(prev.id, { ts: ev.ts, firstTs, count, changes, revision: ev.revision, label: ev.target.label ?? prev.target.label, summary, details, requestId: ev.requestId })
          this.#emit({ ...prev, ts: ev.ts, firstTs, count, changes, revision: ev.revision, target: { ...prev.target, label: ev.target.label ?? prev.target.label }, summary, details, requestId: ev.requestId }, 'updated')
          return prev.id
        }
      }
      const id = this.store.insert(ev)
      this.#emit({ ...ev, id } as ActivityEvent, 'created')
      return id
    } catch (err) {
      console.error('[separe activity] failed to record', e.action, (err as Error).message)
      return null
    }
  }

  #secure(sec: SecuritySink, ev: Omit<ActivityEvent, 'id'> & { id: string | null }, e: ActivityInput) {
    try { sec.event(ev, e.clientInfo === false ? null : e.ip ?? currentRequest().ip) } catch (err) { console.error('[separe security] failed to record', ev.action, (err as Error).message) }
  }

  /** TES-767: a sign-in attempt that names no account (the security log only; never throws, never waits). */
  attempt(a: SignInAttempt) {
    try { this.security?.attempt(a) } catch (err) { console.error('[separe security] failed to record', a.action, (err as Error).message) }
  }

  /** Any non-edit event on these documents closes their open edit events. */
  closeEdits(projectId: string, dataset: string, ids: string[], ts = this.#now()) {
    if (this.#closed.size > 20_000) this.#closed.clear()
    for (const id of ids) this.#closed.set(`${projectId}|${dataset}|${id}`, ts)
  }

  #privateIp(ip: string | null, mode: IpMode): string | null {
    return privateIp(ip, mode, mode === 'hash' ? this.ipKey() : null)
  }

  /** TES-377: an address as the activity log would store it for this project (null: the instance), e.g. a session's IP shown to an admin. */
  maskIp(ip: string | null, projectId: string | null = null): string | null {
    try { return this.#privateIp(ip, this.ipMode?.(projectId) ?? 'truncate') } catch { return null }
  }

  /**
   * Is the event's category recorded at its level? Changes to what is logged, and exports of the log, are always
   * recorded, so turning a category off is itself in the log. (Errors record: a broken setting never hides events.)
   */
  #wanted(ev: Pick<ActivityEvent, 'projectId' | 'organizationId' | 'category' | 'action'>): boolean {
    if (ALWAYS_RECORDED_ACTIONS.has(ev.action)) return true
    try { return !this.categoryEnabled || this.categoryEnabled(ev.projectId, ev.organizationId, ev.category) } catch { return true }
  }

  #build(e: ActivityInput): Omit<ActivityEvent, 'id'> {
    const req = currentRequest()
    const meta = req.meta?.() ?? null
    const scope = callScope()
    let actor = actorOf(e.actor)
    // TES-493: in "See as another user" the routes act as the target; the log names who really acted, and as whom.
    const seeAs = req.seeAs && actor.kind === 'user' && actor.id === req.seeAs.user.id ? req.seeAs : null
    if (seeAs) actor = { kind: 'user', id: seeAs.admin.id, label: `${seeAs.admin.label} as ${seeAs.user.label}`, as: { id: seeAs.user.id, label: seeAs.user.label } }
    const via: Via = e.via ?? (scope ? 'mcp' : null) ?? taggedVia(e.actor) ?? (this.pluginOrigin?.() ? 'plugin' : null) ?? meta?.via ?? 'system'
    const organizationId = e.organizationId ?? (e.projectId ? this.organizationOf?.(e.projectId) ?? null : null)
    const ipRaw = e.clientInfo === false ? null : e.ip ?? req.ip
    let ip: string | null = null
    try { ip = this.#privateIp(ipRaw, this.ipMode?.(e.projectId ?? null, organizationId) ?? 'truncate') } catch { ip = null } // TES-838: an organization's events follow its policy
    const details = e.details ? (redact(e.details) as Record<string, unknown>) : {}
    if (scope && details.tool === undefined) {
      details.tool = scope.tool
      details.credential = { kind: scope.credential.kind, id: scope.credential.id, label: scope.credential.label }
      if (scope.args && details.args === undefined) details.args = redact(scope.args)
    }
    if (seeAs) details.seeAs = { session: seeAs.id, admin: seeAs.admin, user: seeAs.user }
    // TES-485: the person an administrator acted as, also for an explicit actor with `as` (a refused request in the mode).
    if (actor.as?.id && details.asUser === undefined) details.asUser = { id: actor.as.id, label: actor.as.label }
    // 0.121 (H): the person an agent acted for, with the name at the time (the event outlives the account).
    if (actor.onBehalfOf?.id) {
      let name = actor.onBehalfOf.name
      if (!name) { try { name = this.userLabel?.(actor.onBehalfOf.id) ?? null } catch { name = null } }
      actor = { ...actor, onBehalfOf: { id: actor.onBehalfOf.id, name } }
      if (details.onBehalfOf === undefined) details.onBehalfOf = { id: actor.onBehalfOf!.id, name }
    }
    const creator = tokenCreator(e.actor)
    if (creator && details.tokenCreatedBy === undefined) details.tokenCreatedBy = creator
    const plugin = via === 'plugin' ? this.pluginOrigin?.() : null
    if (plugin && details.plugin === undefined) details.plugin = plugin
    const target = { type: e.target?.type ?? null, id: e.target?.id ?? null, label: e.target?.label ?? null }
    const category = e.category ?? categoryOf(e.action)
    return {
      ts: e.ts ?? this.#now(), firstTs: null, count: 1, projectId: e.projectId ?? null, organizationId, dataset: e.dataset ?? null, category, action: e.action,
      outcome: e.outcome ?? (/(^|[._])(failed|login_failed)$/.test(e.action) ? 'failed' : 'success'), via,
      client: e.client ?? (e.clientInfo === false ? null : scope?.client ?? meta?.client ?? null), requestId: meta?.requestId ?? null,
      actor, target, docType: e.docType ?? null, revision: e.revision ?? null, changes: e.changes ?? null,
      summary: e.summary ?? eventSummary(e.action, details, target),
      ip, userAgent: e.clientInfo === false ? null : req.userAgent, details: Object.keys(details).length ? details : null,
    }
  }

  #emit(e: ActivityEvent, kind: 'created' | 'updated') {
    if (this.hub.size) { try { this.hub.publish(e, kind) } catch { /* live never breaks recording */ } }
    if (kind === 'created' && this.clientHook && (e.ip || e.userAgent)) { try { this.clientHook(e) } catch { /* never breaks recording */ } }
    if (kind === 'created' && this.onEntry) { try { this.onEntry(e) } catch { /* ignore */ } }
    if (kind === 'created') for (const fn of this.#listeners) { try { fn(e) } catch { /* never breaks recording */ } }
  }
}
