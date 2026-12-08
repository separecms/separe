// TES-417 (0.44): project hosts, like Sanity's <projectId>.api.sanity.io. With a base domain (the
// setting in Server admin › Site address), https://<projectId>.<base>/v1/… is the project API, served exactly as
// /p/<projectId>/v1/… (also vYYYY-MM-DD).
//
// - The rewrite: src/server/http.ts routes with Hono's getPath, which turns the host into the path before routing. So
//   access checks, CORS, rate limits, the firewall, analytics, the request log and caching see /p/<projectId>/v1/….
// - What a project host serves: the project API (/v1/… and /vYYYY-MM-DD/…) and the public asset URLs of its own project
//   (/images|files|thumbs/<projectId>/…, anonymous, like the media host). Everything else (the Studio, /mcp, sign-in, the
//   instance API) answers 404 with a hint pointing to the site address. Unknown project ids answer 404 too.
// - Credentials: bearer tokens and anonymous access only. Session cookies are never read there and never set.
// - Certificates: Caddy's on-demand ask approves <existing projectId>.<base> only (never arbitrary labels, which would
//   spend Let's Encrypt's rate limits). A DNS-challenge wildcard certificate works too (docs/self-hosting/project-hosts.md).
// - One source: the stored setting (key instance.base_domain), set in Server admin › Site address, over MCP or with the CLI.
// HTTP: PUT /v1/instance/site-address/base-domain · MCP: call_api · CLI: separe-server site-address base-domain
import { resolve4, resolve6 } from 'node:dns/promises'
import { isIP } from 'node:net'
import type { App } from '../server/context.ts'
import { SepareError } from '../lib/errors.ts'
import { nowIso, randomSecret } from '../lib/ids.ts'
import { baseDomainProblem, cleanBaseDomain, mediaOnlyHosts } from '../config.ts'
import { hostOf, serverIps } from './site-address.ts'
import { instanceSettings } from '../store/settings.ts'

export const BASE_DOMAIN_KEY = 'instance.base_domain'
/** The API version segment a project host serves: /v1/… or /vYYYY-MM-DD/…. */
export const PROJECT_HOST_PATH = /^\/v(?:1|\d{4}-\d{2}-\d{2})(?:\/|$)/
/** Public asset paths of a project: /images|files|thumbs/<projectId>/<dataset>/<file> (signed private files are not). */
export const PROJECT_HOST_MEDIA = /^\/(?:images|files|thumbs)\/(?!private\/)([^/]+)\/[^/]+\/[^/]+$/
/** A DNS label: what a project id must look like to have a host. Ids with "_" (allowed in ids) have none. */
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

export interface StoredBaseDomain { domain: string | null; updatedAt: string; updatedBy: string | null }
export type BaseDomainSource = 'stored' | 'none'

type Db = App['admin']['db']
export function readBaseDomain(db: Db): StoredBaseDomain | null {
  return storedBaseDomainFrom(instanceSettings(db).get(BASE_DOMAIN_KEY))
}
/** The stored value as a base domain (the doctor reads it without an App: settingFromRows). */
export function storedBaseDomainFrom(value: unknown): StoredBaseDomain | null {
  const v = value as StoredBaseDomain | null | undefined
  return v && typeof v === 'object' ? { domain: typeof v.domain === 'string' ? v.domain : null, updatedAt: v.updatedAt ?? '', updatedBy: v.updatedBy ?? null } : null
}
const writeBaseDomain = (db: Db, v: StoredBaseDomain) => instanceSettings(db).set(BASE_DOMAIN_KEY, v)

/** Accepts "api.example.com", "https://api.example.com", "*.api.example.com"; returns the host name or throws 422 invalid_base_domain. */
export function normalizeBaseDomain(input: unknown): string {
  if (typeof input !== 'string' || !cleanBaseDomain(input)) throw new SepareError(422, 'invalid_base_domain', 'baseDomain must be a domain such as api.example.com, or null (or "off") to turn project hosts off', { hint: 'For example { "baseDomain": "api.example.com" }' })
  const d = cleanBaseDomain(input)!
  const problem = baseDomainProblem(d)
  if (problem) throw new SepareError(422, 'invalid_base_domain', `${problem}`, { hint: 'Use a domain whose subdomains point at this server, such as api.example.com (DNS: a wildcard record *.api.example.com)' })
  return d
}

/** At start and every 10 s (with the site address): the stored setting replaces the configured value. */
export function applyBaseDomain(app: App): boolean {
  const stored = readBaseDomain(app.admin.db)
  if (!stored) return false
  const next = stored.domain ?? undefined
  if (next === app.config.baseDomain) return false
  app.config.baseDomain = next
  return true
}

/**
 * The project id a Host header names, when it is `<label>.<base>` and not the site address or a media host (those win).
 * Only the label's shape is checked here, not whether the project exists. Null when project hosts are off.
 */
export function projectHostLabel(app: App, host: string | null | undefined, base = app.config.baseDomain): string | null {
  if (!base || !host || host.charCodeAt(0) === 91 /* [ IPv6 */) return null
  const colon = host.indexOf(':')
  const name = (colon >= 0 ? host.slice(0, colon) : host).toLowerCase()
  if (name.length <= base.length + 1 || !name.endsWith(base) || name.charCodeAt(name.length - base.length - 1) !== 46 /* . */) return null
  const label = name.slice(0, name.length - base.length - 1)
  if (!LABEL.test(label)) return null
  if (name === hostOf(app.config.publicUrl) || mediaOnlyHosts(app.config).includes(name)) return null
  return label
}

/** The origin of a project's host (`https://<projectId>.<base>`, scheme and port of the site address), or null. */
export function projectHostOrigin(app: App, projectId: string, base = app.config.baseDomain): string | null {
  if (!base || !LABEL.test(projectId)) return null
  return hostPattern(app, base).replace('<projectId>', projectId)
}
/** `https://<projectId>.<base>` with the site address's scheme and port (one proxy serves both). */
function hostPattern(app: App, base: string): string {
  let proto = 'https:', port = ''
  try { const u = new URL(app.config.publicUrl); proto = u.protocol; port = u.port ? `:${u.port}` : '' } catch { /* default */ }
  return `${proto}//<projectId>.${base}${port}`
}

export interface ProjectApiInfo {
  /** The project API on the site address: `<site address>/p/<projectId>/v1`. Always works. */
  url: string
  /** The project host, when a base domain is set and the project id is a DNS label. */
  projectHost: { origin: string; url: string; sdk: { apiHost: string; useProjectHostname: true } } | null
}
/** Where a project's API answers (GET /v1/projects/:pid `api`, MCP get_project_context, llms.txt). */
export function projectApi(app: App, projectId: string): ProjectApiInfo {
  const origin = projectHostOrigin(app, projectId)
  const base = app.config.baseDomain
  return {
    url: `${app.config.publicUrl}/p/${projectId}/v1`,
    projectHost: origin && base ? { origin, url: `${origin}/v1`, sdk: { apiHost: origin.replace(`//${projectId}.`, '//'), useProjectHostname: true } } : null,
  }
}

/** Caddy's on-demand ask: `<existing projectId>.<base>` (the base read from the database, so CLI changes count at once). */
export function approvedProjectHost(app: App, name: string): boolean {
  const base = readBaseDomain(app.admin.db)?.domain ?? app.config.baseDomain
  if (!base || baseDomainProblem(base)) return false
  const label = projectHostLabel(app, name, base)
  return !!label && !!app.admin.project(label)
}

// ------------------------------------------------------------------------------------------------ the view
export interface BaseDomainView {
  /** The base domain in effect, or null (project hosts off). */
  domain: string | null
  source: BaseDomainSource
  /** `https://<projectId>.<domain>`: the pattern of every project's API host. */
  pattern: string | null
  /** The DNS record to create: `*.<domain>`. */
  wildcard: string | null
  updatedAt: string | null
  updatedBy: string | null
}

export function baseDomainView(app: App): BaseDomainView {
  const stored = readBaseDomain(app.admin.db)
  const domain = app.config.baseDomain ?? null
  const source: BaseDomainSource = stored?.domain ? 'stored' : 'none'
  return {
    domain, source,
    pattern: domain ? hostPattern(app, domain) : null,
    wildcard: domain ? `*.${domain}` : null,
    updatedAt: stored?.updatedAt || null,
    updatedBy: stored?.updatedBy ?? null,
  }
}

// ------------------------------------------------------------------------------------------------ the DNS check
export interface BaseDomainCheck {
  domain: string
  /** The name looked up: a random label under the domain, so only a wildcard record answers. */
  probe: string
  ok: boolean
  /** The wildcard record exists (the probe name resolves). */
  wildcard: boolean
  a: string[]
  aaaa: string[]
  /** The addresses point at this server (null: this server's addresses are unknown). */
  matches: boolean | null
  serverIps: string[]
  message: string
  hint: string | null
}
export interface BaseDomainDeps { resolve4?: (h: string) => Promise<string[]>; resolve6?: (h: string) => Promise<string[]> }

/** Looks up a random name under the domain: only a wildcard record (`*.<domain>`) answers it. Never throws for DNS failures. */
export async function checkBaseDomain(publicUrl: string | null, input: string, deps: BaseDomainDeps = {}): Promise<BaseDomainCheck> {
  const domain = normalizeBaseDomain(input)
  const probe = `separe-check-${randomSecret(6).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) || 'x'}.${domain}`
  const r4 = deps.resolve4 ?? resolve4, r6 = deps.resolve6 ?? resolve6
  if (domain === 'localhost' || domain.endsWith('.localhost')) {
    return { domain, probe, ok: true, wildcard: true, a: ['127.0.0.1'], aaaa: [], matches: null, serverIps: [], message: `${domain} is local: every name under it is this machine`, hint: null }
  }
  const [a, aaaa] = await Promise.all([r4(probe).catch(() => [] as string[]), r6(probe).catch(() => [] as string[])])
  const ips = new Set(serverIps())
  const site = publicUrl ? hostOf(publicUrl) : ''
  if (site && !isIP(site) && site !== 'localhost') for (const ip of [...await r4(site).catch(() => []), ...await r6(site).catch(() => [])]) ips.add(ip)
  else if (site && isIP(site)) ips.add(site)
  const known = [...ips]
  const wildcard = a.length + aaaa.length > 0
  const matches = !wildcard || !known.length ? null : [...a, ...aaaa].some((x) => ips.has(x))
  const ok = wildcard && matches !== false
  const hint = !wildcard ? `Create a wildcard DNS record *.${domain} (A${known.some((i) => isIP(i) === 6) ? ' and AAAA' : ''}) pointing at ${known.join(', ') || "this server's IP address"}, wait a few minutes, and check again`
    : matches === false ? `Point *.${domain} at ${known.join(', ')} (it resolves to ${[...a, ...aaaa].join(', ')})` : null
  return {
    domain, probe, ok, wildcard, a, aaaa, matches, serverIps: known,
    message: !wildcard ? `*.${domain} has no DNS record (${probe} does not resolve)` : matches === false ? `*.${domain} points at another server` : `*.${domain} resolves to ${[...a, ...aaaa].join(', ')}${matches ? ' (this server)' : ''}`,
    hint,
  }
}

// ------------------------------------------------------------------------------------------------ the change
export interface BaseDomainChange {
  dryRun: boolean
  changed: boolean
  from: string | null
  to: string | null
  /** The wildcard DNS lookup (null when turning project hosts off). A failed check is reported, not refused: DNS may come later. */
  check: BaseDomainCheck | null
  warnings: string[]
}

/** Set (or with null, clear) the base domain. The DNS check is informative: the setting is stored either way. */
export async function setBaseDomain(app: App, input: unknown, o: { dryRun?: boolean; by?: string | null; deps?: BaseDomainDeps } = {}): Promise<BaseDomainChange> {
  const to = input === null || input === '' || input === 'off' ? null : normalizeBaseDomain(input)
  const from = app.config.baseDomain ?? null
  const warnings: string[] = []
  const site = hostOf(app.config.publicUrl)
  if (to && (site === to || site.endsWith(`.${to}`))) warnings.push(`The site address ${site} is under ${to}: it keeps serving the Studio and the instance API, so a project with the id "${site.slice(0, -to.length - 1)}" has no project host`)
  const odd = to ? app.admin.listProjects().filter((p) => !LABEL.test(p.id)).map((p) => p.id) : []
  if (odd.length) warnings.push(`These project ids are not valid host names and have no project host: ${odd.slice(0, 10).join(', ')}${odd.length > 10 ? ', …' : ''}`)
  const check = to ? await checkBaseDomain(app.config.publicUrl, to, o.deps) : null
  if (check && !check.ok && check.hint) warnings.push(`${check.message}. ${check.hint}`)
  if (o.dryRun || to === from) return { dryRun: !!o.dryRun, changed: false, from, to, check, warnings }
  writeBaseDomain(app.admin.db, { domain: to, updatedAt: nowIso(), updatedBy: o.by ?? null })
  applyBaseDomain(app)
  return { dryRun: false, changed: true, from, to, check, warnings }
}
