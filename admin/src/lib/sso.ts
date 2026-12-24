// Single sign-on of an organization (src/server/routes/sso.ts): the way to the provider for visitors, the settings for
// administrators, and what the session of somebody who signed in with it opens.
import { ApiError, api } from './api'

/** The Studio page the server sends a browser back to; what it needs is in the fragment. */
export const SSO_PAGE = '/sign-in/sso'
/** The Studio's own address of a page the server names (`/admin/p/x` → `/p/x`). */
export const studioPath = (p: string | null | undefined) => (p && /^\/admin(\/|$)/.test(p) ? p.slice('/admin'.length) || '/' : '/')

const START = /^\/v1\/auth\/sso\/start\?[\w.~%=&-]+$/
export const isSsoStart = (v: unknown): v is string => typeof v === 'string' && START.test(v)
/** The address that leads to the provider and back to `returnTo` (a Studio path). */
export function ssoStart(start: string, o: { returnTo?: string; remember?: boolean; choose?: boolean } = {}): string {
  const q = new URLSearchParams(start.split('?')[1])
  if (o.returnTo && o.returnTo !== '/') q.set('returnTo', `/admin${o.returnTo}`)
  if (o.remember) q.set('remember', '1')
  if (o.choose) q.set('choose', '1')
  return `/v1/auth/sso/start?${q}`
}
/** Leave for the provider. Only ever an address of this server's own start route. */
export const goToSso = (start: string, o?: Parameters<typeof ssoStart>[1]) => { if (isSsoStart(start)) window.location.assign(ssoStart(start, o)) }
export const ssoLookup = (email: string) => api<{ sso: { start: string } | null }>('/v1/auth/sso/lookup', { body: { email } })

/** 403 sso_required: the organization that opens with its provider only, and the way there. */
export function ssoRequired(e: unknown): { organization: string; start: string } | null {
  const d = e instanceof ApiError && e.code === 'sso_required' ? (e.details as { organization?: string; start?: string } | undefined) : undefined
  return d && isSsoStart(d.start) ? { organization: d.organization ?? 'This organization', start: d.start } : null
}
export const ssoLimited = (e: unknown) => e instanceof ApiError && (e.code === 'sso_session_limited' || e.code === 'sso_second_factor_required')

/** GET /v1/auth/me › sso: only for a session that opens less than the whole account. */
export interface SessionSso { only: { id: string; name: string } | null; closed: { id: string; name: string; start: string }[]; adminLeftOut: boolean }

// ------------------------------------------------------------------------------------------------ Organization settings › Single sign-on
export type SsoPreset = 'google' | 'entra' | 'okta' | 'other'
export interface SsoProvider { provider: SsoPreset; issuer: string; clientId: string; clientSecret: { set: true } }
export interface SsoDomain { id: string; domain: string; verified: boolean; verifiedAt: string | null; verifiedBy: 'dns' | 'admin' | null; record: { type: string; name: string; value: string } }
export type SsoStep = 'provider' | 'domain' | 'test' | 'enable'
export interface SsoTest {
  ok: boolean; at: string; by: { id: string; email: string | null }; current: boolean; counts: boolean; reason: string | null; explanation: string | null; providerError: string | null
  reference: string | null; email: string | null; name: string | null; domain: string | null; verifiedDomain: boolean | null; /** false: a first sign-in is confirmed by email */ vouched: boolean | null; sameAccount: boolean | null
}
export interface SsoEmergency { userId: string; email: string | null; name: string | null; ready: boolean; problem: string | null; explanation: string | null }
export interface SsoView {
  organization: { id: string; name: string }; configured: boolean; enabled: boolean; required: boolean
  live: SsoProvider | null; draft: SsoProvider | null; redirectUri: string; startUrl: string
  joining: 'open' | 'invited'; role: 'member' | 'developer'; projects: { projectId: string; role: string }[]
  providerMfa: boolean; reauthDays: number; reach: 'organization' | 'server'
  emergency: SsoEmergency[]; domains: SsoDomain[]; test: SsoTest | null
  people: { connected: number; withoutOtherWay: number }
  steps: { id: SsoStep; done: boolean }[]; next: SsoStep | null
  requireMissing: SsoMissing[]; warnings: { code: string; message: string; hint: string }[]
}
export type SsoMissing = 'enabled' | 'domain' | 'test' | 'emergency'
export interface SsoPerson { userId: string; email: string; name: string; providerEmail: string; connectedAt: string; lastSignInAt: string | null; otherWayIn: boolean }
export interface SsoConnectionRow { id: string; organization: { id: string; name: string; slug: string }; provider: SsoPreset | null; issuer: string | null; enabled: boolean; required: boolean; reach: 'organization' | 'server'; people: number; domains: SsoDomain[]; start: string }

export const ssoKey = (oid: string) => ['organization-sso', oid] as const
const at = (oid: string) => `/v1/organizations/${encodeURIComponent(oid)}/sso`
export const ssoApi = {
  get: (oid: string) => api<SsoView>(at(oid)),
  people: (oid: string) => api<{ people: SsoPerson[] }>(`${at(oid)}/people`),
  disconnect: (oid: string, uid: string) => api(`${at(oid)}/people/${encodeURIComponent(uid)}`, { method: 'DELETE' }),
  provider: (oid: string, body: object) => api<SsoView>(`${at(oid)}/provider`, { method: 'PUT', body }),
  dropDraft: (oid: string) => api<SsoView>(`${at(oid)}/provider/draft`, { method: 'DELETE' }),
  test: (oid: string) => api<{ url: string }>(`${at(oid)}/test`, { method: 'POST', body: {} }),
  enable: (oid: string, body: object) => api<SsoView & { peopleDisconnected?: number }>(`${at(oid)}/enable`, { method: 'POST', body }),
  disable: (oid: string, body: object) => api<SsoView>(`${at(oid)}/disable`, { method: 'POST', body }),
  change: (oid: string, body: object) => api<SsoView>(at(oid), { method: 'PATCH', body }),
  remove: (oid: string, body: object) => api<SsoView>(at(oid), { method: 'DELETE', body }),
  addDomain: (oid: string, domain: string) => api<{ domain: SsoDomain }>(`${at(oid)}/domains`, { method: 'POST', body: { domain } }),
  verifyDomain: (oid: string, id: string) => api<SsoView>(`${at(oid)}/domains/${id}/verify`, { method: 'POST', body: {} }),
  removeDomain: (oid: string, id: string, body: object) => api<SsoView>(`${at(oid)}/domains/${id}`, { method: 'DELETE', body }),
}

// ------------------------------------------------------------------------------------------------ Server admin › Sign-in methods, Account › Security
export const instanceSsoApi = {
  list: () => api<{ connections: SsoConnectionRow[] }>('/v1/instance/sso').then((r) => r.connections),
  change: (id: string, body: object) => api(`/v1/instance/sso/${encodeURIComponent(id)}`, { method: 'PATCH', body }),
  confirmDomain: (id: string, domain: string, body: object) => api(`/v1/instance/sso/${encodeURIComponent(id)}/domains/${encodeURIComponent(domain)}/confirm`, { method: 'POST', body }),
}
export interface OwnSso { connections: { id: string; organization: { id: string; name: string }; provider: SsoPreset | null; email: string; connectedAt: string; lastSignInAt: string | null; enabled: boolean; required: boolean; start: string }[]; otherWayIn: boolean }
export const ownSsoApi = {
  get: () => api<OwnSso>('/v1/auth/sso/account'),
  disconnect: (id: string, body: object) => api(`/v1/auth/sso/account/${encodeURIComponent(id)}`, { method: 'DELETE', body }),
}
