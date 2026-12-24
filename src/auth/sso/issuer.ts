// TES-582: which providers a connection may name. The rules follow the issuer, never the preset an administrator chose:
// "Other" with the address of Google or Microsoft gets the rules of Google and Microsoft.
import { SepareError } from '../../lib/errors.ts'
import type { Provider } from './store.ts'

export const GOOGLE_ISSUER = 'https://accounts.google.com'
const ENTRA_HOSTS = ['login.microsoftonline.com', 'login.microsoftonline.us', 'login.partner.microsoftonline.cn']
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** The tenant of personal Microsoft accounts (outlook.com, hotmail.com): anybody can have one. */
const CONSUMERS = '9188040d-6c67-4c5b-b112-36a304b66dad'

const hostOf = (issuer: string): string => { try { return new URL(issuer).hostname.toLowerCase() } catch { return '' } }
/** Microsoft's sign-in in any cloud, its old address (sts.windows.net) and Entra External ID included. */
export const isEntraIssuer = (issuer: string): boolean => { const h = hostOf(issuer); return ENTRA_HOSTS.includes(h) || h === 'sts.windows.net' || h.endsWith('.ciamlogin.com') }

/** The Directory (tenant) ID in the issuer of a Microsoft tenant. */
export const entraTenant = (issuer: string): string | null => (isEntraIssuer(issuer) ? /^https:\/\/[^/]+\/([^/]+)\/v2\.0$/.exec(issuer)?.[1].toLowerCase() ?? null : null)

/** Why an issuer cannot be used, or null. Asked when it is saved and again before every use. */
export function issuerProblem(issuer: string, insecure: boolean): { message: string; hint: string } | null {
  let u: URL
  try { u = new URL(issuer) } catch { return { message: 'The issuer address is not a web address', hint: 'It looks like https://id.example.com and is in the documentation of your provider' } }
  if (u.protocol !== 'https:' && !(insecure && u.protocol === 'http:')) return { message: 'The issuer address must start with https://', hint: 'Copy it from the settings of your provider' }
  if (u.search || u.hash || u.username || u.password) return { message: 'The issuer address must not have a query, a fragment or a password', hint: 'Copy only the address of the issuer, such as https://id.example.com' }
  const host = u.hostname.toLowerCase()
  if (host === 'accounts.google.com' && issuer !== GOOGLE_ISSUER) return { message: `The issuer of Google is ${GOOGLE_ISSUER}`, hint: 'Choose Google Workspace as the provider' }
  if (isEntraIssuer(issuer)) {
    if (!ENTRA_HOSTS.includes(host)) return { message: 'This is not the issuer address of a Microsoft Entra ID tenant', hint: 'Choose Microsoft Entra ID as the provider and enter the Directory (tenant) ID' }
    const m = /^\/([^/]+)\/v2\.0$/.exec(u.pathname)
    if (!m || !GUID.test(m[1])) return { message: 'Separe needs the address of your own Microsoft tenant, with its Directory (tenant) ID', hint: 'The shared addresses (common, organizations, consumers) let accounts of every company in. The Directory (tenant) ID is on the Overview page of the app registration' }
    if (m[1].toLowerCase() === CONSUMERS) return { message: 'This is the tenant of personal Microsoft accounts, which anybody can have', hint: 'Enter the Directory (tenant) ID of your organization' }
  }
  return null
}

/** The issuer an administrator means: the preset's own address, a tenant ID, or an address with too much copied. */
export function issuerFrom(provider: Provider, given: unknown, insecure: boolean): string {
  const invalid = (message: string, hint: string) => new SepareError(422, 'invalid_sso_settings', message, { details: { field: 'issuer' }, hint })
  if (provider === 'google') return GOOGLE_ISSUER
  if (typeof given !== 'string' || !given.trim() || given.length > 500) {
    throw invalid(provider === 'entra' ? 'The Directory (tenant) ID is missing' : 'The issuer address is missing', provider === 'entra' ? 'It is on the Overview page of the app registration in the Microsoft Entra admin center' : 'It looks like https://example.okta.com and is in the settings of your provider')
  }
  let v = given.trim()
  if (provider === 'entra' && !v.includes('/')) {
    if (!GUID.test(v)) throw invalid('This is not a Directory (tenant) ID', 'It looks like 11111111-2222-3333-4444-555555555555 and is on the Overview page of the app registration')
    v = `https://login.microsoftonline.com/${v.toLowerCase()}/v2.0`
  }
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(v)) v = `https://${v}`
  v = v.replace(/\/\.well-known\/openid-configuration\/?$/, '')
  if (/^https?:\/\/[^/]+\/$/i.test(v)) v = v.slice(0, -1)
  const bad = issuerProblem(v, insecure)
  if (bad) throw invalid(bad.message, bad.hint)
  if (provider === 'entra' && !isEntraIssuer(v)) throw invalid('This is not the address of a Microsoft Entra ID tenant', 'Enter the Directory (tenant) ID, or choose Other as the provider')
  return v
}
