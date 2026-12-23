// TES-355: the update check. At most once a day (and on an instance admin's "Check now", at most once a minute) the
// server makes one anonymous GET to the npm registry for @separecms/server: the versions, the dist-tags and deprecations.
// No instance id, no version, no cookies, no telemetry; a short timeout; the result is cached in memory and in
// <SEPARE_DATA_DIR>/cache/update-check.json, so restarts and `separe-server doctor` reuse it. Only when a newer version
// exists does it fetch the release notes (the GitHub releases of separecms/separe) for the highlights and the Security
// flag; a source may also carry them itself (`releases`, see below), and then GitHub is not asked.
//
//   SEPARE_UPDATE_CHECK=0   no request at all; the status is "off"
//   SEPARE_UPDATE_URL       another source with the registry's document shape (a mirror, a test server). It may add
//                           `releases: [{ tag_name, body }]` (the GitHub releases shape) with the notes.
//
// Until the packages are public (TES-304) the registry answers 404: that is "no update source", reported quietly
// (status "unavailable"), never an error. It runs when an admin opens Server admin › Updates or the Studio asks for the badge,
// when an agent reads get_instance_status { part: "updates" }, in `separe-server doctor`, and (TES-530, 0.77) from the hourly notices job, which
// emails instance admins about a release with security fixes (src/email/notices.ts); all of them share the cache, so a
// server asks the registry at most once a day.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { env as vars, processEnvironment, type Environment } from '../config.ts'
import { dirname, join } from 'node:path'
import { VERSION } from '../version.ts'
import { SepareError } from '../lib/errors.ts'
import { changeKind, compareVersions, isNewer, isPrerelease, normalizeVersion } from '../lib/semver.ts'
import { parseNotesBody, summarizeNotes, type NotesSections, type NotesSummary } from './notes.ts'

export const DEFAULT_UPDATE_SOURCE = 'https://registry.npmjs.org/@separecms%2fserver'
export const RELEASES_API = 'https://api.github.com/repos/separecms/separe/releases?per_page=50'
export const releaseUrl = (version: string) => `https://github.com/separecms/separe/releases/tag/v${version}`
export const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000
export const REFRESH_INTERVAL_MS = 60 * 1000
/** A cached answer that knows no release as new as this server (it was just upgraded) is asked again after this long. */
export const OUTDATED_INTERVAL_MS = 60 * 60 * 1000
const TIMEOUT_MS = 5000
const MAX_BYTES = 8 * 1024 * 1024
const MAX_VERSIONS = 20

export type UnavailableReason = 'not_found' | 'http_error' | 'network' | 'timeout' | 'malformed' | 'invalid_source'

/** What one check found, independent of the running version (the cache file). */
export interface RawCheck {
  source: string
  checkedAt: string
  ok: boolean
  reason?: UnavailableReason
  status?: number
  latestTag?: string | null
  /** Stable versions with their deprecation message (null when not deprecated) and publish time. */
  versions?: Record<string, { deprecated: string | null; time?: string }>
  notes?: 'ok' | 'unavailable' | 'none'
  releases?: Record<string, NotesSections>
}

export interface UpdateVersion {
  version: string
  kind: 'major' | 'minor' | 'patch' | 'prerelease' | 'none'
  published: string | null
  deprecated: string | null
  url: string
  /** Highlights and counts from the release notes; null when the notes could not be read. */
  notes: NotesSummary | null
}

export interface UpdateCheck {
  enabled: boolean
  current: string
  source: string | null
  /** off: SEPARE_UPDATE_CHECK=0; unavailable: no update source (404, network, timeout, malformed answer); ok: checked. */
  status: 'off' | 'ok' | 'unavailable'
  reason: UnavailableReason | null
  message: string
  checkedAt: string | null
  nextCheckAt: string | null
  latest: string | null
  updateAvailable: boolean
  /** Newer versions up to `latest`, newest first. */
  versions: UpdateVersion[]
  /** Across `versions`: any Security entries, and the highlights. */
  summary: { security: boolean; highlights: string[] } | null
  notes: 'ok' | 'unavailable' | 'none'
  currentDeprecated: string | null
  releaseNotesUrl: string | null
}

export interface CheckOptions {
  env?: NodeJS.ProcessEnv
  /** Where the cache file lives (SEPARE_DATA_DIR); without it the result is cached in memory only. */
  dataDir?: string
  current?: string
  fetch?: typeof fetch
  now?: () => number
  /** Per request (default 5 s; tests use less). */
  timeoutMs?: number
}

export const updateCheckEnabled = (env: Environment = processEnvironment()) => vars.bool('SEPARE_UPDATE_CHECK', env)
export const updateSource = (env: Environment = processEnvironment()) => vars.raw('SEPARE_UPDATE_URL', env) ?? DEFAULT_UPDATE_SOURCE

const memory = new Map<string, RawCheck>()
const inflight = new Map<string, Promise<RawCheck>>()
const cacheFile = (dataDir: string) => join(dataDir, 'cache', 'update-check.json')

function readCache(key: string, dataDir: string | undefined, source: string): RawCheck | null {
  const m = memory.get(key)
  if (m && m.source === source) return m
  if (!dataDir) return null
  try {
    const raw = JSON.parse(readFileSync(cacheFile(dataDir), 'utf8')) as RawCheck
    if (raw && raw.source === source && typeof raw.checkedAt === 'string') { memory.set(key, raw); return raw }
  } catch { /* no cache yet */ }
  return null
}

function writeCache(key: string, dataDir: string | undefined, raw: RawCheck) {
  memory.set(key, raw)
  if (!dataDir) return
  try {
    if (!existsSync(dataDir)) return // never create the data directory (separe doctor runs before setup)
    const file = cacheFile(dataDir)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(`${file}.tmp`, JSON.stringify(raw))
    renameSync(`${file}.tmp`, file)
  } catch { /* a read-only data directory: memory only */ }
}

async function getJson(f: typeof fetch, url: string, headers: Record<string, string>, timeoutMs: number): Promise<{ ok: true; json: unknown } | { ok: false; reason: UnavailableReason; status?: number }> {
  let res: Response
  try {
    res = await f(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) })
  } catch (e) {
    const name = (e as Error)?.name
    return { ok: false, reason: name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network' }
  }
  if (res.status === 404) { await res.body?.cancel().catch(() => {}); return { ok: false, reason: 'not_found', status: 404 } }
  if (!res.ok) { await res.body?.cancel().catch(() => {}); return { ok: false, reason: 'http_error', status: res.status } }
  try {
    const text = await res.text()
    if (text.length > MAX_BYTES) return { ok: false, reason: 'malformed' }
    return { ok: true, json: JSON.parse(text) }
  } catch (e) {
    const name = (e as Error)?.name
    return { ok: false, reason: name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'malformed' }
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** The registry document → stable versions, deprecations and the latest tag. Null when it is not one. */
export function parsePackument(doc: unknown): Pick<RawCheck, 'latestTag' | 'versions'> | null {
  if (!isObj(doc) || !isObj(doc.versions)) return null
  const time = isObj(doc.time) ? doc.time : {}
  const versions: NonNullable<RawCheck['versions']> = {}
  for (const [key, meta] of Object.entries(doc.versions)) {
    const v = normalizeVersion(key)
    if (!v || isPrerelease(v)) continue
    const dep = isObj(meta) && typeof meta.deprecated === 'string' && meta.deprecated ? meta.deprecated.slice(0, 500) : null
    versions[v] = { deprecated: dep, ...(typeof time[key] === 'string' ? { time: time[key] as string } : {}) }
  }
  const tags = isObj(doc['dist-tags']) ? doc['dist-tags'] : {}
  return { latestTag: normalizeVersion(tags.latest), versions }
}

/** GitHub releases (`[{ tag_name, body, draft }]`) → notes per version. */
export function parseReleases(list: unknown): Record<string, NotesSections> | null {
  if (!Array.isArray(list)) return null
  const out: Record<string, NotesSections> = {}
  for (const r of list.slice(0, 100)) {
    if (!isObj(r) || r.draft === true) continue
    const v = normalizeVersion(r.tag_name)
    if (v && typeof r.body === 'string') out[v] = parseNotesBody(r.body.slice(0, 200_000))
  }
  return out
}

async function fetchRaw(source: string, current: string, f: typeof fetch, now: number, timeoutMs: number): Promise<RawCheck> {
  const checkedAt = new Date(now).toISOString()
  let url: URL
  try { url = new URL(source); if (!/^https?:$/.test(url.protocol)) throw new Error('scheme') } catch { return { source, checkedAt, ok: false, reason: 'invalid_source' } }
  const r = await getJson(f, url.href, { accept: 'application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8' }, timeoutMs)
  if (!r.ok) return { source, checkedAt, ok: false, reason: r.reason, ...(r.status ? { status: r.status } : {}) }
  const parsed = parsePackument(r.json)
  if (!parsed) return { source, checkedAt, ok: false, reason: 'malformed' }
  const raw: RawCheck = { source, checkedAt, ok: true, ...parsed, notes: 'none' }
  // Notes only when there is something newer: from the source itself, else (default source only) GitHub.
  if (Object.keys(parsed.versions ?? {}).some((v) => isNewer(v, current))) {
    const own = isObj(r.json) ? parseReleases(r.json.releases) : null
    if (own) { raw.releases = own; raw.notes = 'ok' }
    else if (source === DEFAULT_UPDATE_SOURCE) {
      const g = await getJson(f, RELEASES_API, { accept: 'application/vnd.github+json', 'user-agent': 'separe-update-check' }, timeoutMs)
      const rel = g.ok ? parseReleases(g.json) : null
      if (rel) { raw.releases = rel; raw.notes = 'ok' } else raw.notes = 'unavailable'
    } else raw.notes = 'unavailable'
  }
  return raw
}

const REASON_TEXT: Record<UnavailableReason, string> = {
  not_found: 'the package is not on the registry (yet)',
  http_error: 'the registry answered with an error',
  network: 'the registry could not be reached',
  timeout: 'the registry did not answer in time',
  malformed: 'the registry\'s answer was not a package document',
  invalid_source: 'SEPARE_UPDATE_URL is not an http(s) URL',
}

/** The view of a raw check for the running version. */
export function viewOf(raw: RawCheck | null, opts: { current: string; enabled: boolean; source: string }): UpdateCheck {
  const { current, enabled, source } = opts
  const base = { enabled, current, source: enabled ? source : null, checkedAt: raw?.checkedAt ?? null, latest: null, updateAvailable: false, versions: [], summary: null, notes: 'none' as const, currentDeprecated: null, releaseNotesUrl: null }
  if (!enabled) return { ...base, checkedAt: null, nextCheckAt: null, status: 'off', reason: null, message: 'The update check is off (SEPARE_UPDATE_CHECK=0).' }
  const nextCheckAt = raw ? new Date(Date.parse(raw.checkedAt) + CHECK_INTERVAL_MS).toISOString() : null
  if (!raw) return { ...base, nextCheckAt, status: 'unavailable', reason: null, message: 'Not checked yet.' }
  if (!raw.ok) return { ...base, nextCheckAt, status: 'unavailable', reason: raw.reason ?? 'network', message: `No update source: ${REASON_TEXT[raw.reason ?? 'network']}${raw.status && raw.reason === 'http_error' ? ` (HTTP ${raw.status})` : ''}.` }
  // TES-472: 0.0.0 is a name reservation on npm (published before the first release), not a release to compare with.
  const all = Object.fromEntries(Object.entries(raw.versions ?? {}).filter(([v]) => v !== '0.0.0'))
  const stable = Object.keys(all).sort(compareVersions)
  const usable = stable.filter((v) => !all[v].deprecated)
  const tag = raw.latestTag && all[raw.latestTag] && !all[raw.latestTag].deprecated ? raw.latestTag : null
  const latest = tag ?? usable[usable.length - 1] ?? null
  const versions: UpdateVersion[] = latest ? stable.filter((v) => isNewer(v, current) && compareVersions(v, latest) <= 0).reverse().slice(0, MAX_VERSIONS).map((v) => {
    const sections = raw.releases?.[v]
    return { version: v, kind: changeKind(current, v), published: all[v].time ?? null, deprecated: all[v].deprecated, url: releaseUrl(v), notes: sections ? summarizeNotes([sections]) : null }
  }) : []
  const updateAvailable = !!latest && isNewer(latest, current)
  const withNotes = versions.map((v) => raw.releases?.[v.version]).filter((s): s is NotesSections => !!s)
  const span = withNotes.length ? summarizeNotes(withNotes) : null
  const message = updateAvailable ? `Separe ${latest} is available (this server runs ${current}).`
    : latest && compareVersions(current, latest) > 0 ? `This server runs ${current}, newer than the latest release ${latest}.`
    : latest ? `Separe ${current} is the latest version.` : 'No Separe release is on the registry yet, so there is nothing to compare this server with. Releases show up here once they are published.'
  return {
    ...base, nextCheckAt, status: 'ok', reason: null, message, latest, updateAvailable, versions,
    summary: updateAvailable ? { security: !!span?.security, highlights: span?.highlights ?? [] } : null,
    notes: updateAvailable ? raw.notes ?? 'none' : 'none',
    currentDeprecated: all[current]?.deprecated ?? null,
    releaseNotesUrl: updateAvailable ? releaseUrl(latest!) : null,
  }
}

/**
 * The update check: the cached result while it is younger than a day (an hour when this server is newer than its latest
 * release), else one request (two with release notes).
 * `refresh` checks now; it is refused with 429 rate_limited within a minute of the last check. `cachedOnly` reads the
 * cache and never makes a request.
 */
export async function checkForUpdates(opts: CheckOptions & { refresh?: boolean; cachedOnly?: boolean } = {}): Promise<UpdateCheck> {
  const env = opts.env ?? processEnvironment()
  const current = opts.current ?? VERSION
  const enabled = updateCheckEnabled(env)
  const source = updateSource(env)
  if (!enabled) return viewOf(null, { current, enabled, source })
  const now = (opts.now ?? Date.now)()
  const key = opts.dataDir ?? ''
  const cached = readCache(key, opts.dataDir, source)
  const age = cached ? now - Date.parse(cached.checkedAt) : Infinity
  if (opts.refresh && age < REFRESH_INTERVAL_MS) {
    const wait = Math.ceil((REFRESH_INTERVAL_MS - age) / 1000)
    throw new SepareError(429, 'rate_limited', `The update check ran ${Math.max(0, Math.round(age / 1000))} s ago; check again in ${wait} s`, { details: { checkedAt: cached!.checkedAt, retryAfter: wait }, hint: 'Read the cached result without refresh, or wait a minute', headers: { 'Retry-After': String(wait) } })
  }
  // W-N (TES-518): `cachedOnly` never asks the update source (the instance dashboard's Updates widget): the cached
  // result however old, or "Not checked yet".
  if (opts.cachedOnly) return viewOf(cached, { current, enabled, source })
  let raw = cached
  const outdated = !!cached?.ok && !!cached.latestTag && isNewer(current, cached.latestTag)
  if (!cached || opts.refresh || age >= (outdated ? OUTDATED_INTERVAL_MS : CHECK_INTERVAL_MS) || age < 0) {
    let p = inflight.get(key)
    if (!p) {
      p = fetchRaw(source, current, opts.fetch ?? fetch, now, opts.timeoutMs ?? TIMEOUT_MS).then((r) => { writeCache(key, opts.dataDir, r); return r }).finally(() => inflight.delete(key))
      inflight.set(key, p)
    }
    raw = await p
  }
  return viewOf(raw, { current, enabled, source })
}

/** Tests: forget the in-memory cache. */
export function resetUpdateCache() { memory.clear(); inflight.clear() }
