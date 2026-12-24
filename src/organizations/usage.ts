// 0.18 (WS-O1): usage of an organization (projects, members, storage, API requests this month) and its quotas.
// API requests to project routes (/v1/projects/:pid/…, /p/:pid/…) are counted in memory and added to
// organization_usage every few seconds (write-behind; a crash loses at most that window).
import type { App } from '../server/context.ts'
import { monthOf, type OrganizationQuotas, type QuotaKey } from './store.ts'
import { quotaExceeded, memberCountFor, limitedMemberIds, type OrgCaller } from './access.ts'
import { stmt } from '../store/sqlite/db.ts' // feat/comment-attachments
import { builtinFileSources } from '../files/registry.ts' // TES-587
import { budgetStates, periodBounds } from '../ai/budget.ts' // TES-831
import { spendByProjectSince } from '../ai/log.ts' // TES-831
import { projectAiSettings } from '../ai/access.ts' // TES-831
import { moduleEnabled } from '../modules.ts' // TES-831
import '../files/sources/index.ts' // TES-587: the built-in file sources register themselves

interface OrganizationUsage { projects: number; members: number; storageBytes: number
  /** null for a caller limited to some projects (TES-714): requests are counted per organization only. */
  apiRequestsThisMonth: number | null
  /** TES-714: `projects` when the numbers cover only the projects a caller is limited to (absent: the whole organization). */
  scope?: 'projects'
  /** storageBytes by where the files come from: `assets` (the media library) and each file source (TES-587: comments, forms, private, …). */
  storageBySource: Record<string, number> }

/**
 * feat/comment-attachments, TES-587: the kinds of stored files that count in the storage quota: the media library
 * (`assets`) and every built-in file source of src/files/registry.ts (comment attachments, form uploads, files of
 * private documents; later discussions and notes). Each lists its files as rows (project, a key unique within the
 * project, bytes); a file is counted once per project and source. A new source counts by implementing `storage` in
 * its registration; nothing here changes.
 */
export const LIBRARY_SOURCE = 'assets'
export type StorageSource = string
export interface StorageRow { source: StorageSource; projectId: string; key: string; size: number }

/** The sources a breakdown always shows (zero when empty): the library and the built-in file sources. */
export function storageSources(): string[] { return [LIBRARY_SOURCE, ...builtinFileSources().map((s) => s.id)] }

/**
 * Every stored file of the organization that counts in the storage quota (fresh from the database). `totalOnly`: for the
 * sum alone, which the quota checks before every upload: the split by source is then not worked out where it takes the
 * history (src/files/sources/private-assets.ts). The sum is the same.
 */
export function storageRows(app: App, organizationId: string, o: { totalOnly?: boolean } = {}): StorageRow[] {
  const out: StorageRow[] = []
  // Library assets: private assets (form uploads, files of private documents) are the file sources' rows below.
  for (const r of app.identity.orgs.assetRows(organizationId)) if (!r.private) out.push({ source: LIBRARY_SOURCE, projectId: r.projectId, key: r.assetId ?? r.id, size: r.size })
  for (const src of builtinFileSources()) {
    if (!src.storage) continue
    for (const r of src.storage(app, organizationId, o)) out.push({ source: (r as { source?: string }).source ?? src.id, projectId: r.projectId, key: r.key, size: r.size })
  }
  return out
}

/** The rows' bytes in total, per project, per source and per project and source, each file once per project and source. */
export function sumStorage(rows: Iterable<StorageRow>): { total: number; byProject: Map<string, number>; bySource: Record<StorageSource, number>; byProjectSource: Map<string, Record<string, number>> } {
  const seen = new Set<string>()
  const byProject = new Map<string, number>()
  const bySource = Object.fromEntries(storageSources().map((s) => [s, 0])) as Record<StorageSource, number>
  const byProjectSource = new Map<string, Record<string, number>>()
  let total = 0
  for (const r of rows) {
    const k = `${r.source}\0${r.projectId}\0${r.key}`
    if (seen.has(k)) continue
    seen.add(k)
    total += r.size
    bySource[r.source] = (bySource[r.source] ?? 0) + r.size
    byProject.set(r.projectId, (byProject.get(r.projectId) ?? 0) + r.size)
    const ps = byProjectSource.get(r.projectId) ?? {}
    ps[r.source] = (ps[r.source] ?? 0) + r.size
    byProjectSource.set(r.projectId, ps)
  }
  return { total, byProject, bySource, byProjectSource }
}

const FLUSH_MS = 5000
const STORAGE_TTL_MS = 60_000
interface State { pending: Map<string, number>; timer: ReturnType<typeof setTimeout> | null; storage: Map<string, { at: number; bytes: number }> }
const states = new WeakMap<App, State>()
const stateOf = (app: App): State => {
  let s = states.get(app)
  if (!s) states.set(app, (s = { pending: new Map(), timer: null, storage: new Map() }))
  return s
}

/** Count one API request of the organization (in memory; flushed every few seconds). */
export function countApiRequest(app: App, organizationId: string) {
  const s = stateOf(app)
  const key = `${organizationId}|${monthOf()}`
  s.pending.set(key, (s.pending.get(key) ?? 0) + 1)
  if (!s.timer) {
    s.timer = setTimeout(() => flushUsage(app), FLUSH_MS)
    s.timer.unref?.()
  }
}

/**
 * WS-O3 (O3-10): count one request outside the project routes (plugin routes) and refuse it past the monthly quota
 * (429 quota_exceeded). `exempt` = the superadmin, who is never locked out.
 */
export function chargeApiRequest(app: App, organizationId: string | null | undefined, exempt: boolean) {
  if (!organizationId) return
  const limit = app.identity.orgs.get(organizationId)?.quotas.apiRequestsPerMonth
  if (limit !== undefined && limit !== null && !exempt) {
    const used = apiRequestsThisMonth(app, organizationId)
    if (used >= limit) throw quotaExceeded('apiRequestsPerMonth', limit, used, 429)
  }
  countApiRequest(app, organizationId)
}

/** Write the counted requests to the database (also called before usage is read). */
export function flushUsage(app: App) {
  const s = stateOf(app)
  if (s.timer) { clearTimeout(s.timer); s.timer = null }
  const items = [...s.pending]
  s.pending.clear()
  for (const [key, n] of items) {
    const [org, month] = key.split('|')
    try { app.identity.orgs.addApiRequests(org, month, n) } catch { /* the organization was deleted meanwhile */ }
  }
}

/** API requests of the organization this month (stored + not yet flushed). */
export function apiRequestsThisMonth(app: App, organizationId: string): number {
  const month = monthOf()
  return app.identity.orgs.apiRequests(organizationId, month) + (stateOf(app).pending.get(`${organizationId}|${month}`) ?? 0)
}

/**
 * Bytes of the organization's stored files (storageRows: media assets, each counted once per project since blobs are
 * shared by the datasets of a project; feat/comment-attachments: and comment files, sent or pending). Uploads in
 * flight are not included (see reserveStorage). Cached for a minute unless `fresh`; fresh reads come from the database
 * in hosted mode, so commits of other processes count too.
 */
export function storageBytes(app: App, organizationId: string, fresh = false): number {
  const s = stateOf(app)
  const hit = s.storage.get(organizationId)
  if (!fresh && hit && Date.now() - hit.at < STORAGE_TTL_MS) return hit.bytes
  const bytes = sumStorage(storageRows(app, organizationId, { totalOnly: true })).total
  s.storage.set(organizationId, { at: Date.now(), bytes })
  return bytes
}

/** 0.20 (WS-V, R-06): how long a reservation counts when its upload never finishes (a crashed process). */
const RESERVATION_TTL_MS = 15 * 60_000

/** Bytes reserved for an upload in flight: `commit()` once the asset document is stored, `release()` when it fails. */
export interface StorageReservation { readonly bytes: number; commit(): void; release(): void }
const NO_RESERVATION: StorageReservation = { bytes: 0, commit() {}, release() {} }

/**
 * 0.20 (WS-V, R-06): reserve `bytes` of the organization's storage quota before an upload writes anything. The check
 * and the reservation run in one write transaction (BEGIN IMMEDIATE, an advisory lock on Postgres), so parallel
 * uploads, also in other processes, never pass the quota together: committed assets + reservations + `bytes` must fit.
 * Throws 409 quota_exceeded. Without a storageBytes quota nothing is reserved.
 *
 * The caller commits the asset first and then calls `commit()`, so the bytes are counted twice for a moment and never
 * not at all; `release()` drops the reservation after a failure. Both are idempotent.
 */
export function reserveStorage(app: App, organizationId: string | null | undefined, bytes: number): StorageReservation {
  if (!organizationId || !(bytes > 0)) return NO_RESERVATION
  const orgs = app.identity.orgs
  const limit = orgs.get(organizationId)?.quotas.storageBytes
  if (limit === undefined || limit === null) return NO_RESERVATION
  const id = orgs.transaction(() => {
    orgs.pruneStorageReservations()
    const usage = storageBytes(app, organizationId, true) + orgs.reservedStorage(organizationId)
    if (usage + bytes > limit) throw quotaExceeded('storageBytes', limit, usage, 409, bytes)
    return orgs.addStorageReservation(organizationId, bytes, RESERVATION_TTL_MS)
  })
  let open = true
  const drop = () => {
    if (!open) return
    open = false
    try { orgs.removeStorageReservation(id) } catch (e) { console.error('[separe] storage reservation release failed:', (e as Error).message) } // it lapses at expires_at
    stateOf(app).storage.delete(organizationId)
  }
  return { bytes, commit: drop, release: drop }
}

/** Bytes of one project's assets (each asset once; blobs are shared by the datasets of a project) and comment files. */
export function projectStorageBytes(app: App, projectId: string): number {
  const all: Record<string, unknown>[] = []
  for (const ds of app.admin.datasets(projectId)) {
    try { for (const d of app.store.load(ds).values()) all.push(d as Record<string, unknown>) } catch { /* dataset not loadable */ }
  }
  return assetBytes(all) + projectCommentFileBytes(app, projectId)
}

/** feat/comment-attachments: the bytes of a project's comment files (each stored file once). */
function projectCommentFileBytes(app: App, projectId: string): number {
  const r = stmt(app.admin.db, 'SELECT COALESCE(SUM(size), 0) AS n FROM (SELECT MAX(size) AS size FROM comment_attachments WHERE project_id = ? GROUP BY file) t').get(projectId) as { n: unknown } | undefined
  return Number(r?.n ?? 0)
}

/** Bytes of the asset documents among `docs`, each asset once. */
export function assetBytes(docs: Iterable<Record<string, unknown>>): number {
  let bytes = 0
  const seen = new Set<string>()
  for (const d of docs) {
    if (typeof d._type !== 'string' || !d._type.startsWith('separe.') || !d._type.endsWith('Asset')) continue
    const key = String(d.assetId ?? d._id)
    if (seen.has(key)) continue
    seen.add(key)
    bytes += typeof d.size === 'number' && Number.isFinite(d.size) ? d.size : 0
  }
  return bytes
}

/**
 * WS-O3 (O3-08): the storage quota for a bulk write (archive import, snapshot restore) that replaces the documents of
 * some datasets: the project's assets afterwards, minus today's, must fit (dry runs report it too).
 */
export function checkStorageAfterReplace(app: App, projectId: string, replaced: Map<string, Iterable<Record<string, unknown>>>) {
  const project = app.admin.project(projectId)
  if (!project) return
  const limit = app.identity.orgs.get(project.organizationId)?.quotas.storageBytes
  if (limit === undefined || limit === null) return
  const after: Record<string, unknown>[] = []
  for (const ds of app.admin.datasets(projectId)) if (!replaced.has(ds.name)) { try { for (const d of app.store.load(ds).values()) after.push(d as Record<string, unknown>) } catch { /* skip */ } }
  for (const docs of replaced.values()) for (const d of docs) after.push(d)
  const delta = assetBytes(after) - projectStorageBytes(app, projectId)
  if (delta > 0) checkQuota(app, project.organizationId, 'storageBytes', delta)
}

/** TES-587: one project's stored bytes by source (the library and each file source), as the organization's quota counts them. */
export function projectStorage(app: App, projectId: string): { total: number; bySource: Record<string, number> } {
  const oid = app.identity.orgs.ofProject(projectId)
  const empty = Object.fromEntries(storageSources().map((s) => [s, 0]))
  if (!oid) return { total: 0, bySource: empty }
  const per = sumStorage(storageRows(app, oid)).byProjectSource.get(projectId) ?? {}
  const bySource = { ...empty, ...per }
  return { total: Object.values(bySource).reduce((a, b) => a + b, 0), bySource }
}

export function usageOf(app: App, organizationId: string): OrganizationUsage {
  const orgs = app.identity.orgs
  const storage = sumStorage(storageRows(app, organizationId))
  return { projects: orgs.projectCount(organizationId), members: orgs.memberCount(organizationId), storageBytes: storage.total, storageBySource: storage.bySource, apiRequestsThisMonth: apiRequestsThisMonth(app, organizationId) }
}

/**
 * TES-714: the usage a caller may see: the whole organization's, or for a caller limited to some projects only those
 * projects (their storage, the members it may see) and no request count (it is kept per organization).
 */
export function usageFor(app: App, caller: OrgCaller, rows?: StorageRow[]): OrganizationUsage {
  if (!caller.projects && !rows) return usageOf(app, caller.organization.id)
  const mine = caller.projects ? new Set(caller.projects) : null
  const all = rows ?? storageRows(app, caller.organization.id)
  const storage = sumStorage(mine ? all.filter((r) => mine.has(r.projectId)) : all)
  if (!mine) return { projects: app.identity.orgs.projectCount(caller.organization.id), members: app.identity.orgs.memberCount(caller.organization.id), storageBytes: storage.total, storageBySource: storage.bySource, apiRequestsThisMonth: apiRequestsThisMonth(app, caller.organization.id) }
  return { projects: mine.size, members: memberCountFor(app, caller), storageBytes: storage.total, storageBySource: storage.bySource, apiRequestsThisMonth: null, scope: 'projects' }
}

/** TES-831: how many months of API requests the usage detail returns (this month and the 11 before it). */
export const USAGE_MONTHS = 12

/** The `count` months up to and including `now`'s month, oldest first (YYYY-MM, UTC as monthOf counts them). */
export function lastMonths(count: number, now = new Date()): string[] {
  const out: string[] = []
  for (let i = count - 1; i >= 0; i--) out.push(monthOf(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1))))
  return out
}

/**
 * TES-831: the organization's usage page (GET /v1/organizations/:oid?usage=detail, MCP get_organization
 * { usage: true }): the totals of usageFor (`usage`), and in `detail` per project its storage by source and, where the AI module is on, its
 * AI spend in its budget period; members by role; API requests per month. Follows the caller like usageFor: a caller
 * limited to some projects sees those projects and no request history; AI spend and pending invitations are for the
 * organization's administrators and the superadmin.
 */
export function usageDetail(app: App, caller: OrgCaller) {
  const oid = caller.organization.id
  const orgs = app.identity.orgs
  const rows = storageRows(app, oid)
  const usage = usageFor(app, caller, rows)
  const limited = !!caller.projects
  const admin = (caller.role === 'administrator' || caller.superadmin) && !limited
  const ids = caller.projects ?? orgs.projectIds(oid)
  const perProject = sumStorage(rows).byProjectSource
  const aiProjects = admin ? ids.filter((pid) => moduleEnabled(app, 'ai', pid)) : []
  const budgets = budgetStates(app, new Map(aiProjects.map((pid) => [pid, projectAiSettings(app, pid).budget ?? null])))
  const month = periodBounds('month')
  const monthSpend = admin ? spendByProjectSince(app, month.start) : new Map<string, { usd: number; calls: number }>()
  const aiOf = (pid: string) => {
    if (!aiProjects.includes(pid)) return null
    const m = monthSpend.get(pid) ?? { usd: 0, calls: 0 }
    const b = budgets.get(pid)
    return { monthUsd: m.usd, monthCalls: m.calls, budget: b && b.limitUsd !== null ? { limitUsd: b.limitUsd, period: b.period, spentUsd: b.spentUsd, over: b.over, resetsAt: b.resetsAt } : null }
  }
  const projects = ids.map((pid) => app.admin.project(pid)).filter((p) => !!p).map((p) => {
    const bySource = { ...Object.fromEntries(storageSources().map((s) => [s, 0])), ...(perProject.get(p!.id) ?? {}) }
    return {
      id: p!.id, name: p!.name, archived: !!p!.archivedAt,
      storageBytes: Object.values(bySource).reduce((n, b) => n + b, 0), storageBySource: bySource,
      ...(admin ? { ai: aiOf(p!.id) } : {}),
    }
  }).sort((x, y) => y.storageBytes - x.storageBytes || x.name.localeCompare(y.name))
  const visible = limitedMemberIds(app, caller)
  const roles = { administrator: 0, developer: 0, member: 0 } as Record<string, number>
  for (const m of orgs.members(oid)) if (!visible || visible.has(m.userId)) roles[m.role] = (roles[m.role] ?? 0) + 1
  let apiRequestsByMonth: { month: string; requests: number }[] | null = null
  if (!limited) {
    flushUsage(app)
    const months = lastMonths(USAGE_MONTHS)
    const stored = new Map(orgs.apiRequestsSince(oid, months[0]).map((r) => [r.month, r.requests]))
    apiRequestsByMonth = months.map((month) => ({ month, requests: stored.get(month) ?? 0 }))
  }
  return {
    usage,
    detail: {
      members: { byRole: roles, pendingInvitations: admin ? app.identity.store.organizationInvitations(oid, 'pending').length : null },
      projects, apiRequestsByMonth,
      ai: admin ? { month: month.start.slice(0, 7), projects: aiProjects.length, monthUsd: Math.round(aiProjects.reduce((n, pid) => n + (monthSpend.get(pid)?.usd ?? 0), 0) * 1e6) / 1e6, monthCalls: aiProjects.reduce((n, pid) => n + (monthSpend.get(pid)?.calls ?? 0), 0) } : null,
    },
  }
}

/** Throws 409 quota_exceeded when adding `adding` to the current usage would pass the quota (none set = no limit). */
export function checkQuota(app: App, organizationId: string, quota: Exclude<QuotaKey, 'apiRequestsPerMonth'>, adding = 1) {
  const limit = app.identity.orgs.get(organizationId)?.quotas[quota]
  if (limit === undefined || limit === null) return
  const orgs = app.identity.orgs
  // 0.20 (WS-V, R-06): storage counts the uploads in flight too (reserveStorage).
  const usage = quota === 'projects' ? orgs.projectCount(organizationId) : quota === 'members' ? orgs.memberCount(organizationId)
    : storageBytes(app, organizationId, true) + orgs.reservedStorage(organizationId)
  if (usage + adding > limit) throw quotaExceeded(quota, limit, usage, 409, adding)
}

/** Validate a quotas object from the API: non-negative integers or null (= no limit). */
export function normalizeQuotas(input: unknown, current: OrganizationQuotas): OrganizationQuotas {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('quotas must be an object')
  const out: OrganizationQuotas = { ...current }
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (!['projects', 'members', 'storageBytes', 'apiRequestsPerMonth'].includes(k)) throw new TypeError(`Unknown quota "${k}" (projects, members, storageBytes, apiRequestsPerMonth)`)
    if (v === null) { delete out[k as QuotaKey]; continue }
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw new TypeError(`quotas.${k} must be a whole number of at least 0, or null for no limit`)
    out[k as QuotaKey] = v
  }
  return out
}

/**
 * The members quota when someone joins a project of the organization: a user (or an invited address) who is not yet
 * an organization member would become one (unless the organization's default role is "none").
 */
export function checkProjectJoin(app: App, projectId: string, userId: string | null) {
  const orgs = app.identity.orgs
  const oid = orgs.ofProject(projectId)
  const org = oid ? orgs.get(oid) : undefined
  if (!org || org.quotas.members === undefined || (org.settings.defaultRole ?? 'member') === 'none') return
  if (userId && orgs.role(org.id, userId)) return
  checkQuota(app, org.id, 'members')
}
