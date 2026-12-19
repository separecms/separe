// TES-819: the digests module (`digests`, src/modules.ts): digests an administrator defines for a project, an
// organization or the server itself (instance admins), sent by email on a schedule. Docs: docs/guides/digests.md.
//
//   1. A definition (./definition.ts) names sections, recipients and a schedule. Its sections are dashboard widgets
//      with a digest adapter (src/dashboards/types.ts `digest`): one catalogue for dashboards and digests.
//   2. At each run (the `digest-runs` job, every 5 minutes) the digest is rendered for every recipient with their own
//      access, as the dashboard is: a section the person may not see is left out, a section with nothing to tell is
//      left out, and a recipient whose every section is empty gets nothing (`skipped_empty`). Each person's period runs
//      from their last digest of this definition to the run, at most 31 days, so a skipped digest loses nothing.
//   3. Mail goes through the email pipeline: a project digest through the project's transport and branding (inherit
//      falls back to the server's), an organization digest through the organization's transport; idempotency key
//      `digest:<id>:<user>:<cutoff>`, so a run that died and runs again mails nobody twice. Each recipient has a
//      one-click unsubscribe link for this digest; an administrator cannot subscribe them again (only they can).
//   4. Every run and recipient is recorded (digest_runs, digest_deliveries; 90 days) for the digest's history.
//   5. A daily, weekly or monthly digest reaches a person who set their own time zone (Account › Notifications) at its
//      hour in their zone: the digest is due at the next send time of any recipient's zone, and a run mails the people
//      whose own send time came since the last scheduled run (recipientZone, ./definition.ts).
//   6. A pause (./pause.ts) holds every digest of a project, an organization or the server at once.
//   7. TES-819 (4): an optional AI summary opens each copy, one model call per distinct copy (./summary.ts).
//   8. TES-819 (5): a digest also goes to notification channels of its place (and a project digest to chat spaces),
//      rendered as its audience role (./targets.ts); each target is a delivery of the run.
// The personal daily digest (./personal.ts) is core and never depends on this module.
import type { App } from '../server/context.ts'
import type { Access, Principal } from '../auth/permissions.ts'
import { inDatasetScope, isSuperadmin } from '../auth/permissions.ts'
import type { User } from '../store/types.ts'
import { SepareError } from '../lib/errors.ts'
import { nowIso } from '../lib/ids.ts'
import { Dashboards, effectiveSettings, type DashboardPlace } from '../dashboards/service.ts'
import type { DashboardWidgetDef, DigestPeriod, WidgetContext } from '../dashboards/types.ts'
import { checkJsonSchema } from '../automations/jsonschema.ts'
import { orgCaller, type OrgCaller } from '../organizations/access.ts'
import { ORGANIZATION_ROLES } from '../organizations/store.ts'
import { BUILTIN_ROLES } from '../identity/service.ts'
import { moduleEnabled } from '../modules.ts'
import { isEmail } from '../email/mailer.ts'
import { definedDigestEmail, type Brand } from '../email/templates.ts'
import { optOut } from '../email/unsubscribe.ts'
import { isTimeZone, ownTimeZone } from '../email/notifications.ts'
import { DigestStore, type DigestDelivery, type DeliveryStatus, type StoredDigest } from './store.ts'
import { DIGEST_LIMITS, checkDefinition, recipientZone, scheduleLabel, type CheckContext, type DigestOwner } from './definition.ts'
import { ownPause, pauseFor, setPause, type DigestPause } from './pause.ts'
import { MAX_PERIOD_MS, lookback, nextRun, nextRuns, type DigestSchedule } from './schedule.ts'
import { digestMarkdown, normalizeSection, type DigestSectionView } from './blocks.ts'
import { organizationBrand } from '../branding/brand.ts' // TES-830: an organization digest carries the organization's brand
import { PREVIEW_SUMMARY, SummaryRun, summarySection, type SummaryResult } from './summary.ts' // TES-819 (4)
import { NOT_FOR_TARGETS, audiencePlace, checkTargets, deliverToTarget, targetMessage, targetViews } from './targets.ts' // TES-819 (5)
import { audienceOf, isTargetKey, targetFromKey, targetKey, targetsOf } from './audience.ts'

/** Runs and deliveries are kept this long. */
export const DIGEST_RETENTION_DAYS = 90
/** How long one process holds a due digest while it renders and sends it. */
const LEASE_MS = 15 * 60_000
const DAY = 864e5

export type SectionOutcome = 'shown' | 'empty' | 'hidden' | 'unavailable' | 'error'
export type RecipientState = 'ok' | 'opted_out' | 'unreachable'
export interface Recipient { user: User; state: RecipientState }
interface Rendered {
  sections: { key: string; source: string; title: string; outcome: SectionOutcome; error?: string }[]
  views: DigestSectionView[]
  /** Something to tell (a shown section that is not a note). */
  worth: boolean
}

const notFound = (id: string) => new SepareError(404, 'digest_not_found', `There is no digest "${String(id).slice(0, 64)}" here`, {
  details: { id: String(id).slice(0, 64) }, hint: 'list_digests (GET …/digests) lists the digests of a project or organization',
})
/** A person who can get mail: an active account with a real address (not the local owner `…@separe` of CLI commands). */
const reachable = (u: User) => u.status === 'active' && isEmail(u.email) && !u.email.endsWith('@separe')
const iso = (t: number) => new Date(t).toISOString()
/** The roles an instance digest names: the instance admins. */
const INSTANCE_ROLES = ['admin'] as const

export class Digests {
  app: App
  store: DigestStore
  #lastPrune = 0
  constructor(app: App) { this.app = app; this.store = new DigestStore(app.admin.db) }

  // ------------------------------------------------------------------------------------------------ places

  /** Is the module on where this digest lives? */
  moduleOn(o: Pick<DigestOwner, 'level' | 'projectId' | 'organizationId'>): boolean {
    return o.level === 'project' ? moduleEnabled(this.app, 'digests', o.projectId!) : o.level === 'organization' ? moduleEnabled(this.app, 'digests', undefined, o.organizationId) : moduleEnabled(this.app, 'digests')
  }
  /** The name of the place (the email's subject and heading line). */
  placeName(o: DigestOwner): string {
    if (o.level === 'instance') { try { return `the server ${new URL(this.app.config.publicUrl).host}` } catch { return 'the server' } }
    return o.level === 'project' ? this.app.admin.project(o.projectId!)?.name ?? 'a project' : this.app.identity.orgs.get(o.organizationId!)?.name ?? 'an organization'
  }
  /** The pause that holds this digest now (its place's, its organization's or the server's), or null. */
  paused(o: Pick<DigestOwner, 'level' | 'projectId' | 'organizationId'>): DigestPause | null { return pauseFor(this.app, o) }
  #studio() { return `${this.app.config.publicUrl.replace(/\/$/, '')}/admin` }
  /** The Studio's page of the place, and of the digest. */
  placeUrl(o: DigestOwner, dataset?: string | null): string {
    if (o.level === 'instance') return `${this.#studio()}/instance`
    if (o.level === 'organization') return `${this.#studio()}/organizations/${encodeURIComponent(o.organizationId!)}`
    const project = this.app.admin.project(o.projectId!)
    const ds = dataset ?? project?.settings.defaultDataset ?? 'production'
    return `${this.#studio()}/p/${encodeURIComponent(o.projectId!)}/${encodeURIComponent(ds)}`
  }
  digestUrl(d: StoredDigest): string {
    if (d.level === 'instance') return `${this.placeUrl(d)}/digests/${encodeURIComponent(d.id)}`
    return d.level === 'organization' ? `${this.placeUrl(d)}/settings/digests/${encodeURIComponent(d.id)}` : `${this.placeUrl(d, d.definition.dataset)}/settings/digests/${encodeURIComponent(d.id)}`
  }

  /** The dashboard place a project access renders in (null: it cannot read the digest's dataset). */
  projectPlace(projectId: string, dataset: string | null, access: Access, person: string | null): DashboardPlace | null {
    const project = this.app.admin.project(projectId)
    if (!project || project.archivedAt) return null
    let ds
    try { ds = this.app.dataset(project, dataset ?? undefined) } catch { return null }
    if (!inDatasetScope(access, ds.name)) return null
    return { scope: 'project', id: project.id, principal: access.principal, person, superadmin: isSuperadmin(access.principal), project, projectAccess: access, dataset: ds }
  }
  /** The dashboard place an organization caller renders in. */
  organizationPlace(caller: OrgCaller, principal: Principal): DashboardPlace {
    return { scope: 'organization', id: caller.organization.id, principal, person: caller.user?.id ?? null, superadmin: caller.superadmin, organization: caller }
  }
  /** The instance dashboard place of an instance admin (the server's own digests). */
  instancePlace(principal: Principal, user: User | null): DashboardPlace {
    return { scope: 'instance', id: null, principal, person: user?.id ?? null, superadmin: true }
  }
  /** Where a person's digest renders: their own access (null: they are no longer a member, or no longer an instance admin). */
  placeFor(d: StoredDigest, user: User): DashboardPlace | null {
    if (d.level === 'instance') return user.isInstanceAdmin && user.status === 'active' ? this.instancePlace({ kind: 'user', user }, user) : null
    if (d.level === 'project') {
      const access = this.app.identity.userAccess(d.projectId!, user)
      return access ? this.projectPlace(d.projectId!, d.definition.dataset, access, user.id) : null
    }
    const principal: Principal = { kind: 'user', user }
    try { return this.organizationPlace(orgCaller(this.app, principal, d.organizationId!, 'read', { limited: true }), principal) } catch { return null }
  }

  // ------------------------------------------------------------------------------------------------ sources

  /** The widgets of a scope that can be a digest section. */
  sourceDefs(level: DigestOwner['level']): DashboardWidgetDef[] {
    return new Dashboards(this.app).known(level).filter((w) => typeof w.digest === 'function')
  }
  /** The catalogue for an administrator: each source, its settings schema, and whether they could see it themselves. */
  sources(level: DigestOwner['level'], place: DashboardPlace) {
    const dash = new Dashboards(this.app)
    const ctx = dash.context(place)
    return this.sourceDefs(level).map((w) => ({
      id: w.id, title: w.title, description: w.description, category: w.category, plugin: w.plugin ?? null,
      settingsSchema: w.settings ?? null, repeatable: !!w.repeatable || w.id === 'text', visibleToYou: visibleInDigest(w, ctx),
    }))
  }

  // ------------------------------------------------------------------------------------------------ definitions

  #checkContext(o: DigestOwner, place: DashboardPlace): CheckContext {
    const app = this.app
    const defs = new Map(this.sourceDefs(o.level).map((w) => [w.id, w]))
    const ctx = new Dashboards(app).context(place)
    const project = o.projectId ? app.project(o.projectId) : null
    return {
      level: o.level,
      sources: [...defs.keys()],
      settingsProblem: (source, settings) => {
        const w = defs.get(source)!
        const issues = w.settings ? checkJsonSchema(w.settings, settings) : Object.keys(settings).length ? [{ path: '', message: 'takes no settings' }] : []
        if (issues.length) return `${issues[0].path} ${issues[0].message}`.trim()
        try { return w.check ? w.check(ctx, effectiveSettings(w, settings)) : null } catch (e) { return e instanceof SepareError ? e.message : 'its settings cannot be checked' }
      },
      // Custom roles by id or name (the Studio's role picker names them), the project's and its organization's.
      roles: o.level === 'project' ? [...BUILTIN_ROLES, ...[...app.identity.store.roles(o.projectId!), ...(project?.organizationId ? app.identity.store.orgRoles(project.organizationId) : [])].flatMap((r) => [r.id, r.name])]
        : o.level === 'organization' ? [...ORGANIZATION_ROLES] : [...INSTANCE_ROLES],
      isMember: (uid) => (o.level === 'project' ? !!app.identity.grantFor(o.projectId!, uid) : o.level === 'organization' ? app.identity.orgs.role(o.organizationId!, uid) !== undefined : !!app.admin.userById(uid)?.isInstanceAdmin),
      datasets: project ? app.admin.datasets(project.id).map((d) => d.name) : [],
      defaultTimeZone: isTimeZone(project?.settings.timeZone) ? project!.settings.timeZone as string : 'UTC',
    }
  }

  /** The digests of a project or organization. */
  list(o: DigestOwner) { return this.store.list(o).map((d) => this.view(d)) }

  /** One digest of this place, or 404. */
  get(o: DigestOwner, id: string): StoredDigest {
    const d = this.store.get(id)
    if (!d || d.level !== o.level || (o.level === 'project' ? d.projectId !== o.projectId : o.level === 'organization' ? d.organizationId !== o.organizationId : false)) throw notFound(id)
    return d
  }

  view(d: StoredDigest) {
    const def = d.definition
    const last = this.store.lastRun(d.id)
    return {
      id: d.id, level: d.level, projectId: d.projectId, organizationId: d.organizationId, name: def.name, description: def.description, enabled: def.enabled,
      dataset: def.dataset, sections: def.sections, recipients: def.recipients, schedule: def.schedule, scheduleLabel: scheduleLabel(def.schedule), skipWhenEmpty: def.skipWhenEmpty,
      aiSummary: { enabled: def.aiSummary?.enabled === true }, targets: targetViews(this.app, d, def), audienceRole: d.level === 'instance' ? null : audienceOf(def), // TES-819 (4, 5)
      nextRunAt: def.enabled ? d.nextRunAt : null, revision: d.revision, createdAt: d.createdAt, updatedAt: d.updatedAt, paused: !!this.paused(d),
      lastRun: last ? { id: last.id, kind: last.kind, startedAt: last.startedAt, finishedAt: last.finishedAt, recipients: last.recipients, sent: last.sent, skipped: last.skipped, failed: last.failed, aiCalls: last.aiCalls, aiUsd: last.aiUsd } : null,
    }
  }

  /** Create (id null) or change a digest; dryRun checks it and answers the caller's preview and the next runs. */
  async upsert(o: DigestOwner, id: string | null, body: unknown, caller: { place: DashboardPlace; principal: Principal; user: User | null }, dryRun: boolean) {
    const prev = id ? this.get(o, id) : null
    if (!prev && this.store.count(o) >= DIGEST_LIMITS.perOwner) {
      throw new SepareError(409, 'digest_limit_reached', `A ${o.level} has at most ${DIGEST_LIMITS.perOwner} digests`, { details: { limit: DIGEST_LIMITS.perOwner }, hint: 'Delete a digest you no longer send, or add sections to an existing one' })
    }
    const def = checkDefinition(body, prev?.definition ?? null, this.#checkContext(o, caller.place))
    checkTargets(this.app, o, def, prev?.definition ?? null) // TES-819 (5)
    const now = Date.now()
    const draft: StoredDigest = { id: prev?.id ?? 'new', ...o, definition: def, revision: (prev?.revision ?? 0) + 1, nextRunAt: null, createdBy: prev?.createdBy ?? null, createdAt: prev?.createdAt ?? nowIso(), updatedAt: nowIso() }
    const next = def.enabled ? this.nextRunAt(draft, now) : null
    const nextAt = next === null ? null : iso(next)
    draft.nextRunAt = nextAt
    if (dryRun) {
      const preview = await this.preview(draft, caller, {}).catch(() => null)
      const upcoming = def.enabled ? this.upcoming(draft, now) : []
      return { dryRun: true, digest: { ...this.view(draft), id: prev?.id ?? null }, nextRuns: upcoming.map((x) => x.at), upcoming, preview }
    }
    let saved: StoredDigest
    if (prev) { this.store.update(prev.id, def, nextAt); saved = this.store.get(prev.id)! } else saved = this.store.get(this.store.insert(o, def, nextAt, caller.user?.id ?? null))!
    const fields = prev && body && typeof body === 'object' ? Object.keys(body).filter((k) => k !== 'dryRun') : undefined
    this.app.activity.record({ action: prev ? 'digest.updated' : 'digest.created', projectId: o.projectId ?? undefined, organizationId: o.organizationId ?? undefined, actor: caller.principal,
      target: { type: 'digest', id: saved.id, label: def.name }, details: { name: def.name, sections: def.sections.map((s) => s.source), mode: def.recipients.mode, schedule: scheduleLabel(def.schedule), ...(fields ? { fields } : {}),
        ...(targetsOf(def).length ? { targets: targetsOf(def).map(targetKey), audienceRole: audienceOf(def) } : {}), ...(def.aiSummary?.enabled ? { aiSummary: true } : {}) } })
    const upcoming = def.enabled ? this.upcoming(saved, now) : []
    return { digest: this.view(saved), nextRuns: upcoming.map((x) => x.at), upcoming }
  }

  remove(o: DigestOwner, id: string, principal: Principal) {
    const d = this.get(o, id)
    this.store.delete(d.id)
    this.app.activity.record({ action: 'digest.deleted', projectId: o.projectId ?? undefined, organizationId: o.organizationId ?? undefined, actor: principal,
      target: { type: 'digest', id: d.id, label: d.definition.name }, details: { name: d.definition.name } })
    return { deleted: true, id: d.id }
  }

  /** The pause of this place (its own; `effective` adds one from a level above it, which only that level lifts). */
  pauseState(o: DigestOwner) {
    const id = o.level === 'project' ? o.projectId : o.level === 'organization' ? o.organizationId : null
    return { own: ownPause(this.app, o.level, id), effective: this.paused(o) }
  }
  /** Pause or resume every digest of this place at once (PUT …/digests/pause; agents reach it with call_api). */
  pause(o: DigestOwner, body: Record<string, unknown>, principal: Principal) {
    const r = setPause(this.app, o, body, principal.kind === 'user' ? principal.user.id : null)
    if (r.changed) {
      this.app.activity.record({ action: r.pause ? 'digest.paused' : 'digest.resumed', projectId: o.projectId ?? undefined, organizationId: o.organizationId ?? undefined, actor: principal,
        target: { type: 'digests', id: o.projectId ?? o.organizationId ?? 'instance', label: this.placeName(o) }, details: { level: o.level, ...(r.pause?.until ? { until: r.pause.until } : {}) } })
    }
    return { changed: r.changed, pause: this.pauseState(o) }
  }

  /** A definition from a body that is not saved (the editor's live preview). */
  draft(o: DigestOwner, body: unknown, place: DashboardPlace): StoredDigest {
    const def = checkDefinition(body, null, this.#checkContext(o, place))
    checkTargets(this.app, o, def, null) // TES-819 (5)
    return { id: 'preview', ...o, definition: def, revision: 0, nextRunAt: null, createdBy: null, createdAt: nowIso(), updatedAt: nowIso() }
  }

  // ------------------------------------------------------------------------------------------------ recipients

  /** Who gets the digest now: resolved at every run from the members, the named people and roles, and the subscriptions. */
  recipients(d: StoredDigest): Recipient[] {
    const app = this.app
    const r = d.definition.recipients
    const subs = this.store.subscriptions(d.id)
    const roles = new Set(r.roles)
    const people = new Set(r.people)
    const out = new Map<string, Recipient>()
    const consider = (user: User | undefined, keys: (string | null | undefined)[]) => {
      if (!user || out.has(user.id) || user.status === 'disabled') return
      const named = people.has(user.id) || keys.some((k) => k && roles.has(k))
      const sub = subs.get(user.id)
      if (r.mode === 'assigned' ? !named : sub !== 'subscribed' || (roles.size > 0 && !keys.some((k) => k && roles.has(k)))) return
      out.set(user.id, { user, state: r.mode === 'assigned' && sub === 'unsubscribed' ? 'opted_out' : reachable(user) ? 'ok' : 'unreachable' })
    }
    if (d.level === 'project') {
      for (const m of app.admin.members(d.projectId!)) {
        const a = app.identity.userAccess(d.projectId!, m)
        if (a) consider(m, [a.role, a.customRole?.id, a.customRole?.name])
      }
      const oid = app.admin.project(d.projectId!)?.organizationId
      // Administrators of the project's organization are admins of every project in it (Identity.grantFor).
      if (oid) for (const m of app.identity.orgs.members(oid)) if (m.role === 'administrator') consider(app.admin.userById(m.userId), ['admin'])
    } else if (d.level === 'organization') {
      for (const m of app.identity.orgs.members(d.organizationId!)) consider(app.admin.userById(m.userId), [m.role])
    } else {
      for (const u of app.admin.listUsers()) if (u.isInstanceAdmin) consider(u, ['admin'])
    }
    return [...out.values()].slice(0, DIGEST_LIMITS.recipients)
  }

  /** May this person subscribe to the digest (subscribe mode), or subscribe again after they unsubscribed (assigned)? */
  #canChoose(d: StoredDigest, user: User): boolean {
    if (!this.moduleOn(d) || !d.definition.enabled || !this.placeFor(d, user)) return false
    const r = d.definition.recipients
    if (r.mode === 'assigned') return this.recipients({ ...d, definition: { ...d.definition, recipients: r } }).some((x) => x.user.id === user.id) || this.#namedEvenIfOptedOut(d, user)
    if (!r.roles.length) return true
    const keys = d.level === 'project'
      ? (() => { const a = this.app.identity.userAccess(d.projectId!, user); return [a?.role, a?.customRole?.id, a?.customRole?.name] })()
      : d.level === 'organization' ? [this.app.identity.orgs.role(d.organizationId!, user.id)] : [user.isInstanceAdmin ? 'admin' : null]
    return keys.some((k) => k && r.roles.includes(k))
  }
  #namedEvenIfOptedOut(d: StoredDigest, user: User): boolean {
    // recipients() lists an opted-out person of an assigned digest with the state opted_out, so they are found above;
    // this covers nothing more but keeps the intent explicit for readers.
    return d.definition.recipients.people.includes(user.id)
  }

  // ------------------------------------------------------------------------------------------------ rendering

  /** Render the sections in a place for a period. */
  async render(d: StoredDigest, place: DashboardPlace, period: DigestPeriod, o: { forTarget?: boolean } = {}): Promise<Rendered> {
    const dash = new Dashboards(this.app)
    const ctx = dash.context(place)
    const defs = new Map(dash.known(place.scope).map((w) => [w.id, w]))
    const out: Rendered = { sections: [], views: [], worth: false }
    for (const s of d.definition.sections) {
      const w = defs.get(s.source)
      const title = s.title ?? w?.title ?? s.source
      if (!w?.digest) { out.sections.push({ key: s.key, source: s.source, title, outcome: 'unavailable' }); continue }
      // TES-819 (5): a channel's copy never carries personal data (form submissions).
      if (!visibleInDigest(w, ctx) || (o.forTarget && NOT_FOR_TARGETS.has(w.id))) { out.sections.push({ key: s.key, source: s.source, title, outcome: 'hidden' }); continue }
      let section
      try { section = normalizeSection(await w.digest(ctx, effectiveSettings(w, s.settings), period)) } catch (e) {
        // A section that fails (a route it reads answers 403 for this person, a plugin throws) is left out.
        out.sections.push({ key: s.key, source: s.source, title, outcome: e instanceof SepareError && e.status === 403 ? 'hidden' : 'error', ...(e instanceof SepareError && e.status === 403 ? {} : { error: String((e as Error).message ?? e).slice(0, 200) }) })
        continue
      }
      out.sections.push({ key: s.key, source: s.source, title, outcome: section.empty ? 'empty' : 'shown' })
      if (section.empty) continue
      out.views.push({ title, blocks: section.blocks, link: section.link ?? null })
      if (!section.note) out.worth = true
    }
    return out
  }

  // ------------------------------------------------------------------------------------------------ time zones

  /** The time zone a person set for themselves (Account › Notifications), or null. */
  ownZone(user: User): string | null { return ownTimeZone(this.app, user.id) }
  /** The zone a person's copy follows (their own for a daily, weekly or monthly digest that follows recipients' zones). */
  zoneFor(d: StoredDigest, user: User | null): string { return recipientZone(d.definition.schedule, user ? this.ownZone(user) : null) }
  #in(s: DigestSchedule, timeZone: string): DigestSchedule { return timeZone === s.timeZone ? s : { ...s, timeZone } }
  /** Does the schedule follow recipients' zones (so each run mails only the people whose send time came)? */
  #followsZones(d: StoredDigest): boolean { return recipientZone(d.definition.schedule, '-') !== d.definition.schedule.timeZone }
  /** The next run after `after`: the digest's own next time, or a recipient's own one in their zone, whichever comes first. */
  nextRunAt(d: StoredDigest, after: number): number | null {
    const s = d.definition.schedule
    let best: number | null = null
    for (const z of this.#zones(d).keys()) { const t = nextRun(this.#in(s, z), after); if (t !== null && (best === null || t < best)) best = t }
    return best
  }
  /**
   * The zones the digest runs in, each with the people it mails then (those who can get it now): each recipient's own
   * zone when the schedule follows them, and the digest's own zone for the people without one and for the channels.
   * The digest's own zone is left out when nobody follows it (everyone set a zone of their own, and no channel): a run
   * at that hour would mail nobody at their own time.
   */
  #zones(d: StoredDigest): Map<string, number> {
    const s = d.definition.schedule
    const out = new Map<string, number>()
    const recipients = this.recipients(d)
    if (this.#followsZones(d)) for (const r of recipients) { const z = this.zoneFor(d, r.user); out.set(z, (out.get(z) ?? 0) + (r.state === 'ok' ? 1 : 0)) }
    else out.set(s.timeZone, recipients.filter((r) => r.state === 'ok').length)
    if (!out.size || targetsOf(d.definition).length) out.set(s.timeZone, out.get(s.timeZone) ?? 0)
    return out
  }
  /**
   * TES-819: the next `n` runs after `after`, each in the zone whose send time it is, as the editor lists them
   * ("Mon 22 Dec, 08:00 Europe/Bratislava"): the digest's own zone (people without a zone of their own, and the
   * channels), and each recipient's own zone when the schedule follows them. `recipients` counts who gets that run.
   */
  upcoming(d: StoredDigest, after: number, n = 3): { at: string; timeZone: string; local: string; recipients: number; channels: number }[] {
    const s = d.definition.schedule
    const channels = targetsOf(d.definition).length
    const all = [...this.#zones(d)].flatMap(([z, count]) => nextRuns(this.#in(s, z), after, n).map((at) => ({ at, timeZone: z, recipients: count, channels: z === s.timeZone ? channels : 0 })))
    all.sort((a, b) => a.at.localeCompare(b.at) || a.timeZone.localeCompare(b.timeZone))
    return all.slice(0, n).map((x) => ({ ...x, local: localTime(x.at, x.timeZone) }))
  }

  /**
   * At a scheduled run: is `at` this person's own send time? The digest runs at every recipient zone's time (nextRunAt
   * is the earliest of them), so each person is mailed at their own time and once per slot; someone whose zone changed
   * since the run was planned is mailed at their next own time.
   */
  #due(d: StoredDigest, user: User | null, at: number): boolean {
    if (!this.#followsZones(d)) return true
    return nextRun(this.#in(d.definition.schedule, this.zoneFor(d, user)), at - 1) === at
  }

  /**
   * The period of a recipient at `to`: from their last sent digest, else one interval back (in their zone); at most 31
   * days. A target (TES-819 (5), `target` its key) follows the digest's own zone, from its own last sent copy.
   */
  periodFor(d: StoredDigest, user: User | null, to: number, target?: string): DigestPeriod {
    const id = target ?? user?.id
    const last = id && d.id !== 'preview' && d.id !== 'new' ? this.store.lastSent(d.id, id) : null
    const back = () => to - lookback(this.#in(d.definition.schedule, this.zoneFor(d, user)), to)
    let from = last ? Date.parse(last) : back()
    if (!(from < to)) from = back()
    from = Math.max(from, to - MAX_PERIOD_MS)
    return { from: iso(from), to: iso(to), ms: to - from }
  }

  /** "from 9 Dec, 08:00 to 16 Dec 2026, 08:00 (Europe/Bratislava)": the period as the email and the editor say it. */
  periodText(p: Pick<DigestPeriod, 'from' | 'to'>, tz: string): string {
    const f = (t: string, year: boolean) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : {}), hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(t))
    return `from ${f(p.from, false)} to ${f(p.to, true)} (${tz})`
  }

  /** The email of a rendering for one person. */
  /**
   * The email brand: a project's is its email branding with the project's brand (else its organization's) where that
   * has no name or logo (app.email.brand); an organization's is the organization's brand.
   */
  #brand(d: StoredDigest): Brand | undefined {
    if (d.level === 'instance') return undefined // the server's own email branding (app.email.send without a project)
    if (d.level === 'project') return this.app.email.brand(d.projectId!)
    const org = d.organizationId ? this.app.identity.orgs.get(d.organizationId) : undefined
    if (!org) return undefined
    const b = organizationBrand(this.app, org).effective
    return { name: b.name, logoUrl: b.logo?.png ?? b.mark?.png ?? null }
  }

  message(d: StoredDigest, r: Rendered, period: DigestPeriod, to: string, user: User | null, test = false, summary: Pick<SummaryResult, 'text' | 'line'> | null = null) {
    const def = d.definition
    const tz = this.zoneFor(d, user)
    const views = [...summarySection(summary), ...r.views] // TES-819 (4): the summary, or its plain line, opens the copy
    const why = def.recipients.mode === 'subscribe' ? `You receive this because you subscribed to it in Account › Notifications.`
      : d.level === 'instance' ? 'You receive this because you are an instance admin of this server and an instance admin added you or the instance admins to this digest.'
        : `You receive this because an administrator of ${this.placeName(d)} added you or your role to this digest.`
    const opt = user && !test && d.id !== 'preview' && d.id !== 'new' ? optOut(this.app, user, `digest:${d.id}`) : null
    const msg = definedDigestEmail({
      to, name: def.name, place: this.placeName(d), period: this.periodText(period, tz), sections: views, updates: updatesOf(r.views), url: this.placeUrl(d, def.dataset),
      brand: this.#brand(d), why, test, ...(opt ? { manage: { settings: opt.settings, unsubscribe: opt.unsubscribe } } : {}),
    })
    return { msg: opt ? { ...msg, headers: { ...(msg.headers ?? {}), ...opt.headers } } : msg, markdown: digestMarkdown({ heading: def.name, intro: `${this.placeName(d)}, ${this.periodText(period, tz)}.`, sections: views }), timeZone: tz }
  }

  /** TES-819 (5): a target's message (the audience role's rendering, in the digest's own time zone). */
  targetMessage(d: StoredDigest, r: Rendered, period: DigestPeriod, summary: Pick<SummaryResult, 'text' | 'line'> | null) {
    return targetMessage({ name: d.definition.name, place: this.placeName(d), period: this.periodText(period, this.zoneFor(d, null)), url: this.placeUrl(d, d.definition.dataset),
      summary: summary?.text ?? summary?.line ?? null, views: r.views, screen: d.level === 'project' ? 'Settings › Digests' : d.level === 'organization' ? 'Organization settings › Digests' : 'Server admin › Digests' })
  }

  /** TES-819 (5): what the targets get: the audience role's rendering, its Markdown and the message the channels get. */
  async audiencePreview(d: StoredDigest, at: number) {
    const targets = targetsOf(d.definition)
    if (!targets.length) return null
    const role = audienceOf(d.definition)
    const place = audiencePlace(this.app, d, role)
    if (!place) return { role: d.level === 'instance' ? null : role, available: false, sections: [], markdown: '', empty: true }
    const period = this.periodFor(d, null, at)
    const r = await this.render(d, place, period, { forTarget: true })
    const msg = this.targetMessage(d, r, period, d.definition.aiSummary?.enabled ? { text: null, line: PREVIEW_SUMMARY } : null)
    return { role: d.level === 'instance' ? null : role, available: true, sections: r.sections, markdown: msg.markdown ?? '', empty: !r.worth, wouldSend: r.worth || !d.definition.skipWhenEmpty }
  }

  /**
   * Preview: the digest as the caller would get it, or (`as`, administrators) as one recipient sees it (recorded as
   * digest.previewed). The answer has the email (subject, HTML, text, Markdown), each section's outcome, the period and
   * every recipient with their state.
   */
  async preview(d: StoredDigest, caller: { place: DashboardPlace; principal: Principal; user: User | null }, o: { as?: string | null; at?: number | null }) {
    const at = o.at ?? Date.now()
    let place = caller.place
    let who: User | null = caller.user
    const recipients = this.recipients(d)
    if (o.as) {
      const r = recipients.find((x) => x.user.id === o.as)
      if (!r) throw new SepareError(400, 'digest_recipient_not_member', `${String(o.as).slice(0, 64)} does not get this digest`, { details: { as: String(o.as).slice(0, 64) }, hint: 'Preview as one of the digest\'s recipients (they are listed in the preview\'s recipients)' })
      const p = this.placeFor(d, r.user)
      if (!p) throw new SepareError(400, 'digest_recipient_not_member', `${r.user.email} cannot read this ${d.level} now`, { hint: 'They lost their access; the digest leaves them out' })
      place = p
      who = r.user
      if (d.id !== 'preview' && d.id !== 'new') {
        this.app.activity.record({ action: 'digest.previewed', projectId: d.projectId ?? undefined, organizationId: d.organizationId ?? undefined, actor: caller.principal,
          target: { type: 'digest', id: d.id, label: d.definition.name }, details: { name: d.definition.name, as: r.user.id } })
      }
    }
    const period = this.periodFor(d, who, at)
    const r = await this.render(d, place, period)
    // TES-819 (4): a preview never calls the model; it shows where the summary goes.
    const summary = d.definition.aiSummary?.enabled ? { text: null, line: PREVIEW_SUMMARY } : null
    const { msg, markdown, timeZone } = this.message(d, r, period, who?.email && isEmail(who.email) ? who.email : 'recipient@example.com', who, false, summary)
    const pause = this.paused(d)
    const audience = await this.audiencePreview(d, at)
    return {
      subject: msg.subject, html: msg.html ?? '', text: msg.text, markdown,
      // The period in the zone this copy follows (the digest's, or the person's own): the editor shows it as the email does.
      period: { from: period.from, to: period.to, timeZone, text: this.periodText(period, timeZone) },
      ...(pause ? { paused: pause } : {}),
      ...(audience ? { audience } : {}),
      as: who ? { id: who.id, name: who.name ?? null, email: who.email } : null,
      sections: r.sections, empty: !r.worth, wouldSend: r.worth || !d.definition.skipWhenEmpty,
      recipients: recipients.map((x) => ({ id: x.user.id, name: x.user.name ?? null, email: x.user.email, state: x.state })),
    }
  }

  // ------------------------------------------------------------------------------------------------ sending

  /** A test: the caller's own rendering, to the caller only, with [Test] in the subject and no unsubscribe link. */
  async test(d: StoredDigest, caller: { place: DashboardPlace; principal: Principal; user: User | null }) {
    const user = caller.user
    if (!user || !reachable(user)) throw new SepareError(400, 'bad_request', 'A test digest goes to your own address: this credential acts for nobody with one', { hint: 'Send the test from the Studio, or with a personal agent token of a person with a real email address' })
    const period = this.periodFor(d, null, Date.now())
    const r = await this.render(d, caller.place, period)
    const summaries = new SummaryRun(this.app, d) // TES-819 (4): a test writes the summary as a run would
    const summary = await summaries.for(r.views)
    const { msg } = this.message(d, r, period, user.email, user, true, summary)
    const sent = await this.app.email.send({ projectId: d.level === 'project' ? d.projectId : null, ...(d.level === 'organization' ? { organizationId: d.organizationId } : {}), source: 'digest', sensitive: false,
      ref: { digestId: d.id, test: true, userId: user.id }, message: msg })
    this.app.activity.record({ action: 'digest.test_sent', projectId: d.projectId ?? undefined, organizationId: d.organizationId ?? undefined, actor: caller.principal,
      target: { type: 'digest', id: d.id, label: d.definition.name }, details: { name: d.definition.name } })
    return { sent: true, to: user.email, messageId: sent.id, status: sent.status, sections: r.sections, ...(summary ? { summary: summary.outcome } : {}) }
  }

  /**
   * Send now (`manual`) or a scheduled run: one run per cut-off (a second process gets null). dryRun answers what
   * each recipient would get, without sending or recording a run.
   */
  async send(d: StoredDigest, o: { at?: number; kind: 'scheduled' | 'manual'; principal?: Principal | null; dryRun?: boolean }) {
    const at = o.at ?? Date.now()
    const pause = this.paused(d)
    if (pause && o.kind === 'manual' && !o.dryRun) {
      throw new SepareError(409, 'digests_paused', `The digests of ${pause.level === 'instance' ? 'this server' : pause.level === d.level ? `this ${d.level}` : `its ${pause.level}`} are paused${pause.until ? ` until ${pause.until}` : ''}`, {
        details: { pause }, hint: pause.level === d.level ? 'Resume them first (PUT …/digests/pause { "paused": false }), or send yourself a test' : `An administrator of the ${pause.level} resumes them; a test to yourself still works` })
    }
    let recipients = this.recipients(d)
    let targetsDue = true
    if (o.kind === 'scheduled') {
      // Each person at their own send time (their zone): a run mails the people whose time it is. A run at nobody's own
      // time (planned before someone changed their zone, or moved by hand) mails everyone, as without recipient zones.
      const due = recipients.filter((r) => this.#due(d, r.user, at))
      if (due.length) recipients = due
      // TES-819 (5): channels and chat spaces get theirs at the digest's own time (or with everyone, as above).
      targetsDue = this.#due(d, null, at) || !due.length
    }
    if (o.dryRun) {
      const out: { id: string; name: string | null; email: string; outcome: 'would_send' | DeliveryStatus }[] = []
      for (const r of recipients) {
        if (r.state !== 'ok') { out.push({ id: r.user.id, name: r.user.name ?? null, email: r.user.email, outcome: r.state }); continue }
        const place = this.placeFor(d, r.user)
        const rendered = place ? await this.render(d, place, this.periodFor(d, r.user, at)) : null
        out.push({ id: r.user.id, name: r.user.name ?? null, email: r.user.email, outcome: !rendered ? 'unreachable' : rendered.worth || !d.definition.skipWhenEmpty ? 'would_send' : 'skipped_empty' })
      }
      // TES-819 (5): the targets, rendered as the audience role.
      const targets: { key: string; name: string | null; outcome: 'would_send' | DeliveryStatus }[] = []
      for (const t of targetsDue ? targetViews(this.app, d, d.definition) : []) {
        const place = t.name === null ? null : audiencePlace(this.app, d)
        const rendered = place ? await this.render(d, place, this.periodFor(d, null, at, t.key), { forTarget: true }) : null
        targets.push({ key: t.key, name: t.name, outcome: !rendered ? 'unreachable' : rendered.worth || !d.definition.skipWhenEmpty ? 'would_send' : 'skipped_empty' })
      }
      return { dryRun: true, recipients: out, ...(targets.length ? { targets } : {}), wouldSend: [...out, ...targets].filter((x) => x.outcome === 'would_send').length, ...(pause ? { paused: pause } : {}) }
    }
    const cutoff = iso(at)
    const by = o.principal?.kind === 'user' ? o.principal.user.id : null
    const run = this.store.startRun(d.id, cutoff, o.kind, by)
    if (!run) return null
    const targets = targetsDue ? targetsOf(d.definition) : []
    const counts = { recipients: recipients.length + targets.length, sent: 0, skipped: 0, failed: 0 }
    const summaries = new SummaryRun(this.app, d) // TES-819 (4): one model call per distinct copy in this run
    for (const r of recipients) {
      const period = this.periodFor(d, r.user, at)
      const row = (status: DeliveryStatus, extra: Partial<DigestDelivery> = {}) => this.store.addDelivery({ runId: run.id, digestId: d.id, userId: r.user.id, periodFrom: period.from, periodTo: period.to, status, emailMessageId: null, error: null, ...extra })
      if (r.state !== 'ok') { counts.skipped++; row(r.state); continue }
      try {
        const place = this.placeFor(d, r.user)
        if (!place) { counts.skipped++; row('unreachable'); continue }
        const rendered = await this.render(d, place, period)
        if (!rendered.worth && d.definition.skipWhenEmpty) { counts.skipped++; row('skipped_empty'); continue }
        const summary = await summaries.for(rendered.views)
        const { msg } = this.message(d, rendered, period, r.user.email, r.user, false, summary)
        const sent = await this.app.email.send({ projectId: d.level === 'project' ? d.projectId : null, ...(d.level === 'organization' ? { organizationId: d.organizationId } : {}),
          source: 'digest', sensitive: false, idempotencyKey: `digest:${d.id}:${r.user.id}:${cutoff}`, ref: { digestId: d.id, runId: run.id, userId: r.user.id }, message: msg })
        counts.sent++
        row('sent', { emailMessageId: sent.id, summary: summary?.outcome ?? null })
      } catch (e) {
        counts.failed++
        row('failed', { error: String((e as Error).message ?? e).slice(0, 300) })
      }
    }
    // TES-819 (5): each target gets the audience role's copy through its channel; its outcome is a delivery of the run.
    for (const t of targets) {
      const key = targetKey(t)
      const period = this.periodFor(d, null, at, key)
      const row = (status: DeliveryStatus, extra: Partial<DigestDelivery> = {}) => this.store.addDelivery({ runId: run.id, digestId: d.id, userId: key, target: key, periodFrom: period.from, periodTo: period.to, status, emailMessageId: null, error: null, ...extra })
      try {
        const place = audiencePlace(this.app, d)
        if (!place) { counts.skipped++; row('unreachable', { error: d.level === 'project' ? 'The digest\'s dataset is private or gone: a channel gets no copy' : d.level === 'organization' ? 'The organization is gone: a channel gets no copy' : 'The server has no active instance admin to render the copy as' }); continue }
        const rendered = await this.render(d, place, period, { forTarget: true })
        if (!rendered.worth && d.definition.skipWhenEmpty) { counts.skipped++; row('skipped_empty'); continue }
        const summary = await summaries.for(rendered.views)
        const res = await deliverToTarget(this.app, d, t, this.targetMessage(d, rendered, period, summary))
        if (res.ok) { counts.sent++; row('sent', { emailMessageId: res.ref, summary: summary?.outcome ?? null }) } else { counts.failed++; row('failed', { error: res.error, summary: summary?.outcome ?? null }) }
      } catch (e) {
        counts.failed++
        row('failed', { error: String((e as Error).message ?? e).slice(0, 300) })
      }
    }
    this.store.finishRun(run.id, { ...counts, aiCalls: summaries.calls, aiUsd: summaries.usd })
    this.app.activity.record({ action: 'digest.sent', projectId: d.projectId ?? undefined, organizationId: d.organizationId ?? undefined,
      actor: o.principal ?? { kind: 'system', id: null, label: 'Digests' }, outcome: counts.failed ? 'failed' : 'success',
      target: { type: 'digest', id: d.id, label: d.definition.name }, details: { name: d.definition.name, kind: o.kind, ...counts, ...(summaries.calls ? { aiCalls: summaries.calls } : {}) } })
    return { run: this.store.run(run.id)!, deliveries: this.store.deliveries([run.id]) }
  }

  /** The history: runs, newest first, each with its deliveries (names of the people). */
  history(d: StoredDigest, page = 1, pageSize = 20) {
    const { runs, total } = this.store.runs(d.id, pageSize, (page - 1) * pageSize)
    const deliveries = this.store.deliveries(runs.map((r) => r.id))
    const people = new Map<string, { name: string | null; email: string } | null>()
    const who = (id: string) => { if (!people.has(id)) { const u = this.app.admin.userById(id); people.set(id, u ? { name: u.name ?? null, email: u.email } : null) } return people.get(id) }
    // TES-819 (5): a target's delivery names its channel or chat space (null name: it was deleted since).
    const names = new Map(targetViews(this.app, d, d.definition).map((t) => [t.key, t]))
    const targetOf = (key: string) => {
      if (!names.has(key)) { const t = targetFromKey(key); const v = t ? targetViews(this.app, d, { targets: [t] })[0] : undefined; if (v) names.set(key, v) }
      const v = names.get(key)
      return { key, kind: v?.kind ?? (key.startsWith('chat:') ? 'chat' : 'channel'), name: v?.name ?? null, detail: v?.detail ?? null }
    }
    return {
      runs: runs.map((r) => ({ ...r, deliveries: deliveries.filter((x) => x.runId === r.id).map((x) => (x.target || isTargetKey(x.userId) ? { ...x, user: null, target: targetOf(x.target ?? x.userId) } : { ...x, user: who(x.userId) })) })),
      total, page, pageSize,
    }
  }

  // ------------------------------------------------------------------------------------------------ the scheduler

  /** Run the digests that are due (the `digest-runs` job). Returns how many runs sent. */
  async tick(now = Date.now()): Promise<number> {
    if (now - this.#lastPrune > 3600e3) { this.#lastPrune = now; this.store.prune(iso(now - DIGEST_RETENTION_DAYS * DAY)) }
    let runs = 0
    for (const d of this.store.due(iso(now), now)) {
      if (!this.store.lease(d.id, now, now + LEASE_MS)) continue
      const at = Date.parse(d.nextRunAt!)
      try {
        // While the module is off where the digest lives, or its digests are paused, its runs are skipped (the period
        // rolls into the next one).
        if (this.moduleOn(d) && d.definition.enabled && !this.paused(d) && await this.send(d, { at, kind: 'scheduled' })) runs++
      } catch (e) {
        console.error(`[separe] digest ${d.id} failed: ${(e as Error).message}`)
      } finally {
        const next = d.definition.enabled ? this.nextRunAt(d, Math.max(now, at)) : null
        this.store.scheduled(d.id, next === null ? null : iso(next))
      }
    }
    return runs
  }

  // ------------------------------------------------------------------------------------------------ a person's side

  /** The digests a person gets, or could subscribe to (Account › Notifications, GET /v1/auth/digests). */
  mine(user: User) {
    const app = this.app
    const projects = app.admin.projectsForUser(user.id).filter((p) => !p.archivedAt).map((p) => p.id)
    const orgs = app.identity.orgs.forUser(user.id).filter((o) => o.role).map((o) => o.organization.id)
    const subs = this.store.subscriptionsOf(user.id)
    const out = []
    for (const d of [...this.store.forPlaces(projects, orgs), ...(user.isInstanceAdmin ? this.store.instanceDigests() : [])]) {
      if (!this.moduleOn(d) || !this.placeFor(d, user)) continue
      const mode = d.definition.recipients.mode
      const mine = this.recipients(d).find((r) => r.user.id === user.id)
      const receives = !!mine && mine.state === 'ok'
      const offered = mode === 'subscribe' ? this.#canChoose(d, user) : !!mine
      if (!offered) continue
      out.push({
        id: d.id, name: d.definition.name, description: d.definition.description, level: d.level, mode,
        place: { id: d.level === 'project' ? d.projectId : d.level === 'organization' ? d.organizationId : null, name: this.placeName(d) },
        schedule: scheduleLabel(d.definition.schedule), receives, state: subs.get(d.id) ?? null,
        ...(mine && mine.state === 'unreachable' ? { problem: 'Your account has no address digests can be sent to' } : {}),
      })
    }
    return { digests: out }
  }

  /** A person's own choice: subscribe (or subscribe again) or unsubscribe. Only they can make it; an administrator cannot. */
  choose(user: User, id: string, subscribed: boolean, via: 'api' | 'email' = 'api'): { changed: boolean; digest: StoredDigest } {
    const d = this.store.get(id)
    if (!d) throw notFound(id)
    // Unsubscribing always works for someone who gets it (an email link); subscribing only where they may.
    if (subscribed ? !this.#canChoose(d, user) : !this.placeFor(d, user) && !this.store.subscriptions(d.id).has(user.id) && via !== 'email') throw notFound(id)
    const changed = this.store.setSubscription(d.id, user.id, subscribed ? 'subscribed' : 'unsubscribed')
    if (changed) {
      this.app.activity.record({ action: subscribed ? 'digest.subscribed' : 'digest.unsubscribed', projectId: d.projectId ?? undefined, organizationId: d.organizationId ?? undefined, via: 'api',
        actor: { kind: 'user', id: user.id, label: user.email }, target: { type: 'digest', id: d.id, label: d.definition.name }, details: { name: d.definition.name, ...(via === 'email' ? { oneClick: true } : {}) } })
    }
    return { changed, digest: d }
  }
}

/** "Mon 22 Dec, 08:00": a run's time on the clock of its zone (the editor adds the zone's name). */
function localTime(at: string, tz: string): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(at))
}

/** The items the sections list (the subject's "12 updates"); 0 when they only have counts, rows or text. */
function updatesOf(views: DigestSectionView[]): number {
  let n = 0
  for (const v of views) for (const b of v.blocks) if (b.kind === 'list') n += b.items.length + (b.more ?? 0)
  return n
}

/** May the recipient see this section: the widget's `digestVisible` when it has one (a digest can say less than the card), else `visible`. */
function visibleInDigest(w: DashboardWidgetDef, ctx: WidgetContext): boolean {
  const check = w.digestVisible ?? w.visible
  if (!check) return true
  try { return !!check(ctx.access, ctx) } catch { return false }
}

const instances = new WeakMap<App, Digests>()
/** The digests service of an app. */
export function digests(app: App): Digests {
  let s = instances.get(app)
  if (!s) { s = new Digests(app); instances.set(app, s) }
  return s
}

/** Start the `digest-runs` job (every 5 minutes): the defined digests that are due. */
export function startDigests(app: App): () => void {
  return app.jobs.every('digest-runs', { intervalMs: 5 * 60_000, firstMs: 3 * 60_000, module: 'digests', run: () => digests(app).tick() })
}
