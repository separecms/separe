// TES-700: recording and reading client details (the client_details table, migration 033). What a record holds:
// the browser, operating system and device type parsed from the user agent (src/identity/device.ts), the country (a
// trusted proxy's geo header, else SEPARE_GEOIP_DB), the IP address as the settings say (never in full) and, for form
// submissions, the screen size the website sends. The user agent itself is not kept here.
//
// Records are written only while the area is on for the record's level (clientDetailsFor); every write
// and read swallows its errors, so recording never breaks the request that caused it.
//
//   captureClient(app, { kind, ref, area, projectId?, organizationId?, userId?, screen? })   in a request
//   clientDetailsOf(app, kind, refs)                                                         Map ref → ClientDetails
//   runClientRetention(app)                                                                  the daily job
import type { App } from '../server/context.ts'
import { createHmac } from 'node:crypto'
import { currentRequest } from '../identity/request.ts'
import { deviceOf } from '../identity/device.ts'
import { geoip } from '../firewall/geoip.ts'
import { privateIp } from '../lib/ip-privacy.ts'
import { subKey } from '../lib/keys.ts'
import { secretKeyFile } from '../setup/secret-key.ts'
import { runDeferred } from '../store/sqlite/db.ts'
import { nowIso } from '../lib/ids.ts'
import { clientDetailsFor, effectiveClientDetails, type ClientArea, type ClientIpMode } from './settings.ts'
import { notInTrash } from '../store/live-projects.ts' // TES-925: nothing runs for a project in the trash

export type ClientKind = 'submission' | 'activity' | 'session' | 'token'

/** One record as the API returns it. `ip` is left out where agents read it (MCP). */
export interface ClientDetails {
  browser: string | null
  os: string | null
  device: string | null
  /** ISO 3166-1 alpha-2. */
  country: string | null
  /** The address as kept: "h:…" (hashed) or the truncated address ("203.0.113.0", "2001:db8:1::"). */
  ip?: string | null
  /** "<width>x<height>" (form submissions, when the website sends it). */
  screen?: string | null
  /** When it was recorded (the last use for a token). */
  at: string
}

/** A `_screen` value as the forms intake accepts it: "<width>x<height>", each 1–16384, no other characters. */
export const SCREEN_RE = /^([1-9]\d{0,4})x([1-9]\d{0,4})$/
export function parseScreen(v: unknown): string | null | 'invalid' {
  if (v === undefined || v === null || v === '') return null
  const s = Array.isArray(v) ? v[v.length - 1] : v
  if (typeof s !== 'string') return 'invalid'
  const m = SCREEN_RE.exec(s)
  if (!m || Number(m[1]) > 16384 || Number(m[2]) > 16384) return 'invalid'
  return s
}

/** The country of a client: the trusted proxy's geo header (from the request context), else the local GeoIP database. */
export function clientCountry(ip: string | null | undefined, header?: string | null): string | null {
  if (header && /^[A-Z]{2}$/.test(header)) return header
  if (!ip || ip === 'local') return null
  try { const c = geoip()?.country(ip); return c && /^[A-Z]{2}$/.test(c) ? c : null } catch { return null }
}

/** The country of a trusted proxy's geo header for the request being served (null outside a request or without one). */
export function requestCountry(): string | null {
  try { return currentRequest().country?.() ?? null } catch { return null }
}

/**
 * The address as the settings keep it. truncated: an IPv4 /24 or an IPv6 /48 (privateIp "truncate"). hashed: an HMAC
 * keyed with a sub-key of the server secret and scoped per project (or organization, or the instance), so repeat
 * clients match within one scope and the hash cannot be turned back into an address without the key.
 */
export function keptIp(app: App, ip: string | null | undefined, mode: ClientIpMode, scope: string): string | null {
  if (!ip) return null
  if (ip === 'local') return 'local'
  if (mode === 'none') return null // TES-823
  if (mode === 'truncated') return privateIp(ip, 'truncate', null)
  const key = subKey('client-details-ip', secretKeyFile(app.config))
  return 'h:' + createHmac('sha256', key).update(`${scope}\n${ip}`).digest('base64url').slice(0, 22)
}

export interface CaptureInput {
  kind: ClientKind
  ref: string
  area: ClientArea
  projectId?: string | null
  organizationId?: string | null
  /** The person the record is about (sessions, personal tokens, a person's activity): erased with their account. */
  userId?: string | null
  screen?: string | null
  /** The client, when not the request being served. */
  client?: { ip: string | null; userAgent: string | null; country?: string | null }
  /** Leave the IP out (activity entries: the activity log keeps the address by its own privacy setting). */
  noIp?: boolean
  /** Leave the device out (sessions: the session row keeps the user agent). */
  countryOnly?: boolean
}

/** Record the client of one record, when the area is on for its level. Never throws. Returns whether it recorded. */
export function captureClient(app: App, x: CaptureInput): boolean {
  try {
    const s = clientDetailsFor(app, x.area, { projectId: x.projectId, organizationId: x.organizationId })
    if (!s) return false
    // The row's project, organization and account must exist (a write that fails its foreign key inside a Postgres
    // transaction would fail the transaction): an event about a deleted project records nothing here.
    if (x.projectId && !app.admin.project(x.projectId)) return false
    if (!x.projectId && x.organizationId && !app.identity?.orgs.get(x.organizationId)) return false
    if (x.userId && !app.admin.userById(x.userId)) x = { ...x, userId: null }
    const r = currentRequest()
    const ip = x.client ? x.client.ip : r.ip
    const ua = x.client ? x.client.userAgent : r.userAgent
    if (!ip && !ua) return false // not made in a request (a job, the CLI)
    let header: string | null = x.client?.country ?? null
    if (!x.client) { try { header = r.country?.() ?? null } catch { /* outside a request */ } }
    const d = ua ? deviceOf(ua) : null
    const country = clientCountry(ip, header)
    if (x.countryOnly && !country) return false // nothing to keep
    const now = new Date()
    const at = now.toISOString()
    const expires = new Date(now.getTime() + s.retentionDays * 864e5).toISOString()
    const scope = x.projectId ? `project:${x.projectId}` : x.organizationId ? `organization:${x.organizationId}` : 'instance'
    const kept = x.noIp || x.countryOnly ? null : keptIp(app, ip, s.ip, scope)
    runDeferred(app.admin.db, `INSERT INTO client_details (kind,ref,project_id,organization_id,user_id,ip,browser,os,device,country,screen,created_at,updated_at,expires_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT (kind, ref) DO UPDATE SET ip = excluded.ip, browser = excluded.browser, os = excluded.os, device = excluded.device, country = excluded.country,
      screen = COALESCE(excluded.screen, client_details.screen), updated_at = excluded.updated_at, expires_at = excluded.expires_at`,
    x.kind, x.ref, x.projectId ?? null, x.projectId ? null : x.organizationId ?? null, x.userId ?? null, kept,
    x.countryOnly ? null : d?.browser ?? null, x.countryOnly ? null : d?.os ?? null, x.countryOnly ? null : d?.type ?? null, country, x.screen ?? null, at, at, expires)
    return true
  } catch (e) {
    console.error('[separe] client details', x.kind, (e as Error).message)
    return false
  }
}

/**
 * The demo seed's client details (the demo has no country database and its records are written with past times): one
 * row as given, when the area is on for the project. The address is kept by the settings' mode.
 */
export function seedClientDetails(app: App, x: { kind: ClientKind; ref: string; area: ClientArea; projectId?: string | null; userId?: string | null; at: string
  ip?: string | null; browser: string | null; os: string | null; device: string | null; country: string | null; screen?: string | null }): boolean {
  const s = clientDetailsFor(app, x.area, { projectId: x.projectId })
  if (!s) return false
  const expires = new Date(Date.parse(x.at) + s.retentionDays * 864e5).toISOString()
  const kept = x.ip ? keptIp(app, x.ip, s.ip, x.projectId ? `project:${x.projectId}` : 'instance') : null
  app.admin.db.prepare(`INSERT INTO client_details (kind,ref,project_id,organization_id,user_id,ip,browser,os,device,country,screen,created_at,updated_at,expires_at) VALUES (?,?,?,NULL,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT (kind, ref) DO UPDATE SET ip = excluded.ip, browser = excluded.browser, os = excluded.os, device = excluded.device, country = excluded.country, screen = excluded.screen,
    created_at = excluded.created_at, updated_at = excluded.updated_at, expires_at = excluded.expires_at`).run(x.kind, x.ref, x.projectId ?? null, x.userId ?? null, kept, x.browser, x.os, x.device, x.country, x.screen ?? null, x.at, x.at, expires)
  return true
}

type Row = { ref: string; ip: string | null; browser: string | null; os: string | null; device: string | null; country: string | null; screen: string | null; updated_at: string }
const toDetails = (r: Row, withIp: boolean): ClientDetails => ({
  browser: r.browser, os: r.os, device: r.device, country: r.country, ...(withIp ? { ip: r.ip } : {}), ...(r.screen ? { screen: r.screen } : {}), at: r.updated_at,
})

/**
 * The client details of these records (ref → details). Expired rows the job has not deleted yet are left out.
 * `withIp: false` leaves the address out (what agents read over MCP).
 */
export function clientDetailsOf(app: App, kind: ClientKind, refs: readonly string[], o: { withIp?: boolean } = {}): Map<string, ClientDetails> {
  const out = new Map<string, ClientDetails>()
  const list = [...new Set(refs.filter(Boolean))]
  if (!list.length) return out
  try {
    const now = nowIso()
    for (let i = 0; i < list.length; i += 500) {
      const part = list.slice(i, i + 500)
      const rows = app.admin.db.prepare(`SELECT ref, ip, browser, os, device, country, screen, updated_at FROM client_details WHERE kind = ? AND expires_at > ? AND ref IN (${part.map(() => '?').join(',')})`)
        .all(kind, now, ...part) as Row[]
      for (const r of rows) out.set(r.ref, toDetails(r, o.withIp !== false))
    }
  } catch { /* the table is unreadable: no details */ }
  return out
}

/** Delete the details of these records (erasure of a submission, a revoked token). Never throws. */
export function eraseClientDetails(app: App, kind: ClientKind, refs: readonly string[]): number {
  if (!refs.length) return 0
  try {
    let n = 0
    for (let i = 0; i < refs.length; i += 500) {
      const part = refs.slice(i, i + 500)
      n += Number(app.admin.db.prepare(`DELETE FROM client_details WHERE kind = ? AND ref IN (${part.map(() => '?').join(',')})`).run(kind, ...part).changes)
    }
    return n
  } catch { return 0 }
}

/** The submission ref of a document: "<dataset id>:<document id without drafts.>". */
export const submissionRef = (datasetId: string, docId: string) => `${datasetId}:${docId.replace(/^drafts\./, '')}`

/**
 * The daily retention job: delete rows past their expiry, and rows whose session or token is gone (they would never
 * be shown again). Rows of a deleted project, organization or account go with it (foreign keys). Returns the count.
 */
export function runClientRetention(app: App, now = Date.now()): number {
  const db = app.admin.db
  let n = 0
  const run = (sql: string, ...args: (string | number)[]) => { try { n += Number(db.prepare(sql).run(...args).changes) } catch (e) { console.error('[separe] client details retention', (e as Error).message) } }
  run('DELETE FROM client_details WHERE expires_at <= ?', new Date(now).toISOString())
  // A shorter retention set since a row was written applies at once: each scope's rows by its retention in effect.
  let scopes: { project_id: string | null; organization_id: string | null }[] = []
  try { scopes = db.prepare(`SELECT DISTINCT project_id, organization_id FROM client_details WHERE ${notInTrash()}`).all() as typeof scopes } catch { /* none */ }
  for (const sc of scopes) {
    let days: number
    try { days = effectiveClientDetails(app, { projectId: sc.project_id, organizationId: sc.organization_id }).retentionDays } catch { continue }
    const cutoff = new Date(now - days * 864e5).toISOString()
    if (sc.project_id) run('DELETE FROM client_details WHERE project_id = ? AND updated_at < ?', sc.project_id, cutoff)
    else if (sc.organization_id) run('DELETE FROM client_details WHERE project_id IS NULL AND organization_id = ? AND updated_at < ?', sc.organization_id, cutoff)
    else run('DELETE FROM client_details WHERE project_id IS NULL AND organization_id IS NULL AND updated_at < ?', cutoff)
  }
  run("DELETE FROM client_details WHERE kind = 'session' AND ref NOT IN (SELECT substr(id_hash, 1, 24) FROM sessions)")
  run("DELETE FROM client_details WHERE kind = 'token' AND ref LIKE 'api:%' AND substr(ref, 5) NOT IN (SELECT id FROM api_tokens)")
  run("DELETE FROM client_details WHERE kind = 'token' AND ref LIKE 'personal:%' AND substr(ref, 10) NOT IN (SELECT id FROM personal_tokens)")
  return n
}

/** Daily, first run a few minutes after boot. Runs whether the areas are on or not: switching one off keeps nothing longer. */
export function startClientRetentionJob(app: App, intervalMs = 24 * 3600e3): () => void {
  return app.jobs.every('client-details-retention', { intervalMs, firstMs: 3 * 60_000, run: () => { runClientRetention(app) } })
}

/** Submissions (documents) with their client details as `_client` (not stored in the document; added when read). */
export function submissionsWithClient<T extends { _id: string }>(app: App, datasetId: string, docs: T[], o: { withIp?: boolean } = {}): (T & { _client?: ClientDetails })[] {
  if (!docs.length) return docs
  const found = clientDetailsOf(app, 'submission', docs.map((d) => submissionRef(datasetId, String(d._id))), o)
  if (!found.size) return docs
  return docs.map((d) => { const x = found.get(submissionRef(datasetId, String(d._id))); return x ? { ...d, _client: x } : d })
}

const usedAt = new Map<string, { at: number; client: string }>()
/**
 * The client of a token's use, next to its last-used time: project tokens (OAuth connections to one project included,
 * which run on a project token) at the project's level, personal tokens and multi-project OAuth connections at the
 * account's (the instance's settings). At most once a minute per token unless the client changes. Never throws.
 */
export function noteTokenUse(app: App, p: { kind: string; token?: { id: string; projectId?: string }; credential?: { id: string }; user?: { id: string } }, client: { ip: string | null; userAgent: string | null; country?: string | null }) {
  try {
    let ref: string, projectId: string | null = null, userId: string | null = null
    if (p.kind === 'token' && p.token?.id.startsWith('tok_') && p.token.projectId) { ref = `api:${p.token.id}`; projectId = p.token.projectId }
    else if (p.kind === 'personal' && p.credential && p.user) { ref = `personal:${p.credential.id}`; userId = p.user.id }
    else return
    const key = `${client.ip ?? ''}|${client.userAgent ?? ''}`
    const last = usedAt.get(ref)
    if (last && Date.now() - last.at < 60e3 && last.client === key) return
    if (usedAt.size > 10_000) usedAt.clear()
    usedAt.set(ref, { at: Date.now(), client: key })
    captureClient(app, { kind: 'token', ref, area: 'security', projectId, userId, client })
  } catch { /* never breaks the request */ }
}
