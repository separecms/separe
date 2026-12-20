// TES-396 (0.42): the site address (GET/PUT /v1/instance/site-address, POST …/check) and the first-run wizard's progress
// (GET/PATCH /v1/instance/setup). Used by the setup wizard and Server admin › Site address.
import { useQuery } from '@tanstack/react-query'
import { api } from '@/lib/api'

export interface SiteAddressView {
  url: string
  host: string
  source: 'env' | 'stored' | 'default'
  locked: boolean
  lockHint: string | null
  previous: { url: string; until: string; redirecting: boolean } | null
  pending: { url: string; since: string } | null
  mediaUrl: string | null
  mediaHosts: string[]
  serverIps: string[]
  tls: { onDemand: boolean; staging: boolean }
  updatedAt: string | null
  updatedBy: string | null
  /** TES-417: the base domain of project hosts (https://<projectId>.<domain>/v1). */
  projectHosts?: BaseDomainView
  /** TES-399: the probe of Check from outside ("" = off). */
  reachProbe?: ReachProbeView
  /** TES-888: whether this server answers POST /v1/reach-probe for other Separe servers (off by default). */
  serveProbe?: ServeProbeView
}

/** TES-399: the reachability probe Check from outside asks (PUT …/reach-probe). */
export interface ReachProbeView { url: string; enabled: boolean; source: 'default' | 'stored'; defaultUrl: string; updatedAt: string | null; updatedBy: string | null }
export type ReachError = 'no_address' | 'not_public' | 'dns' | 'timeout' | 'refused' | 'unreachable' | 'reset' | 'redirect_refused' | 'tls' | 'too_large' | 'bad_response' | 'probe_no_ipv6' | 'rate_limited' | 'failed'
/** One family of a Check from outside: ok null = not tested (no record of that family). */
export interface OutsideFamily { family: 4 | 6; ok: boolean | null; status: number | null; tokenMatched: boolean; error: ReachError | null; ms: number; title: string; hint: string | null }
export interface OutsideCheck { url: string; host: string; probe: string; ok: boolean; message: string; results: OutsideFamily[]; checkedAt: string }
export interface ServeProbeView { enabled: boolean; updatedAt: string | null; updatedBy: string | null }
export interface ReachProbeChange { changed: boolean; from: string; to: string; reachProbe: ReachProbeView; siteAddress: SiteAddressView }

export interface BaseDomainView { domain: string | null; source: 'stored' | 'none'; pattern: string | null; wildcard: string | null; updatedAt: string | null; updatedBy: string | null }
export interface BaseDomainCheck { domain: string; probe: string; ok: boolean; wildcard: boolean; a: string[]; aaaa: string[]; matches: boolean | null; serverIps: string[]; message: string; hint: string | null }
export interface BaseDomainChange { dryRun: boolean; changed: boolean; from: string | null; to: string | null; check: BaseDomainCheck | null; warnings: string[]; siteAddress: SiteAddressView }

export type CheckCause = 'no_dns' | 'wrong_a' | 'stale_aaaa' | 'cloudflare' | 'firewall' | 'refused' | 'other_server' | 'unreachable'
export interface CheckAttempt {
  family: 4 | 6; address: string | null; ok: boolean; status?: number; ms: number; error?: string; tested: boolean
  /** TES-440: port 80 redirected to HTTPS on the same host; the redirect was followed once. */
  redirect?: { to: string; status?: number; ok: boolean; trusted?: boolean; error?: string }
}
export interface SiteAddressCheck {
  url: string
  host: string
  ok: boolean
  cause: CheckCause | null
  message: string
  hint: string | null
  dns: { a: string[]; aaaa: string[]; serverIps: string[]; matches: boolean | null; skipped?: string }
  roundTrip: { url: string; attempts: CheckAttempt[] }
  /** TES-440: the token came back over HTTPS after a redirect: a proxy in front holds the certificate. */
  tlsByProxy?: boolean
  warnings: string[]
}
export interface Affect { id: string; title: string; impact: string; count?: number; items?: string[] }
export interface CertificateResult { ok: boolean; trusted: boolean; staging: boolean; issuer: string | null; validTo: string | null; names: string[]; ms: number; error?: string }
export interface ChangeResult {
  dryRun: boolean
  changed: boolean
  from: string
  to: string
  graceDays: number
  previous: { url: string; until: string } | null
  affects: Affect[]
  checks: SiteAddressCheck | null
  certificate: CertificateResult | null
  assets: { rewritten: number } | null
  siteAddress: SiteAddressView
  /** TES-398: a one-time sign-in for the new address (a signed-in person's change only): open `url` within 10 minutes. */
  handoff?: { ticket: string; url: string; expiresAt: string } | null
}
export interface ChangeOptions { graceDays?: number; skipChecks?: boolean; skipCertificate?: boolean }
/** Site address guard: a signed-in person confirms a change with the password (and the two-factor code when it is on). */
export interface Reauth { currentPassword?: string; code?: string }

/** TES-517 (B15): the wizard has one server step; the rest of the setup is the checklist. */
export type WizardStepId = 'site'
/** One item of the server's Getting started checklist (the shape of a project's checklist item). */
export interface SetupChecklistItem { id: 'site_address' | 'email' | 'project' | 'backups'; title: string; description: string; done: boolean; detail: string; href: string; docs: string; tools: string[] }
export interface SetupChecklist { items: SetupChecklistItem[]; done: number; total: number; complete: boolean; dismissed: boolean; dismissedAt: string | null }
export interface WizardView {
  active: boolean
  startedAt: string | null
  completedAt: string | null
  steps: { id: WizardStepId; status: 'todo' | 'done' | 'skipped'; summary: string }[]
  checklist: SetupChecklist
}

export const siteAddressKey = ['instance-site-address'] as const
export const setupKey = ['instance-setup'] as const

export const siteAddressApi = {
  get: () => api<SiteAddressView>('/v1/instance/site-address'),
  check: (url: string) => api<SiteAddressCheck>('/v1/instance/site-address/check', { method: 'POST', body: { url } }),
  change: (url: string, o: ChangeOptions & Reauth & { dryRun?: boolean } = {}) => api<ChangeResult>('/v1/instance/site-address', { method: 'PUT', body: { url, ...o } }),
  endRedirect: (r: Reauth = {}) => api<SiteAddressView>('/v1/instance/site-address/previous', { method: 'DELETE', body: r }),
  /** TES-399: Check from outside (the probe on the internet fetches the check token); url defaults to the current address. */
  checkOutside: (url?: string) => api<OutsideCheck>('/v1/instance/site-address/check-outside', { method: 'POST', body: url ? { url } : {} }),
  /** TES-399: the probe URL; "" turns Check from outside off, "default" the default. */
  reachProbe: (url: string, r: Reauth = {}) => api<ReachProbeChange>('/v1/instance/site-address/reach-probe', { method: 'PUT', body: { url, ...r } }),
  serveProbe: (enabled: boolean) => api<{ changed: boolean; serveProbe: ServeProbeView; siteAddress: SiteAddressView }>('/v1/instance/site-address/serve-probe', { method: 'PUT', body: { enabled } }), // TES-888
  /** TES-417: set the base domain of project hosts (null turns them off); dryRun checks the wildcard DNS record. */
  baseDomain: (baseDomain: string | null, dryRun = false, r: Reauth = {}) => api<BaseDomainChange>('/v1/instance/site-address/base-domain', { method: 'PUT', body: { baseDomain, dryRun, ...r } }),
}
export const setupApi = {
  get: () => api<WizardView>('/v1/instance/setup'),
  update: (body: { steps?: Partial<Record<WizardStepId, 'done' | 'skipped' | 'todo'>>; completed?: boolean; /** hide the checklist card for me */ dismissed?: boolean }) => api<WizardView>('/v1/instance/setup', { method: 'PATCH', body }),
}

export const useSiteAddress = (enabled = true) => useQuery({ queryKey: siteAddressKey, queryFn: siteAddressApi.get, enabled, staleTime: 5_000 })
export const useSetupStatus = (enabled = true) => useQuery({ queryKey: setupKey, queryFn: setupApi.get, enabled, staleTime: 0 })

/** What a failed check means, in a title the person can act on (the server's hint has the details). */
export const CAUSE_TITLE: Record<CheckCause, string> = {
  no_dns: 'No DNS record yet',
  wrong_a: 'The domain points at another server',
  stale_aaaa: 'An IPv6 (AAAA) record points elsewhere',
  cloudflare: 'The Cloudflare proxy is in the way',
  firewall: 'A firewall blocks port 80',
  refused: 'Nothing answers on port 80',
  other_server: 'Another web server answers',
  unreachable: 'The address cannot be reached',
}

/** "cms.example.com" → "https://cms.example.com" (as the server normalizes it), for display before a check. */
export function toOrigin(input: string): string {
  const s = input.trim().replace(/\/+$/, '')
  if (!s) return ''
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`
}
