// TES-582: OpenID Connect with an organization's provider: the authorization code flow with PKCE, state and nonce.
// The checks of the protocol are oauth4webapi's; it is loaded when somebody uses single sign-on. What this file adds:
//   - every request goes through the guarded fetch (src/lib/outbound.ts), with a time and a size limit, never a redirect;
//   - the signature of the ID token is checked against the provider's key set, although it came over TLS;
//   - only asymmetric signatures (ALGORITHMS): never `none`, never a client secret as the key;
//   - every failure becomes one of the reasons an administrator can act on (reasons.ts).
import type { AuthorizationServer, Client, HttpRequestOptions } from 'oauth4webapi'
import type { App } from '../../server/context.ts'
import type { SsoReason } from './reasons.ts'
import type { ProviderSettings } from './store.ts'
import { allowPrivateNetwork, guardedFetch } from '../../lib/outbound.ts'
import { decryptSecret } from '../../lib/secrets.ts'
import { SepareError } from '../../lib/errors.ts'
import { SsoRefusal } from './reasons.ts'
import { GOOGLE_ISSUER, entraTenant, isEntraIssuer, issuerProblem } from './issuer.ts'

type Lib = typeof import('oauth4webapi')
let loaded: Promise<Lib> | null = null
const load = (): Promise<Lib> => (loaded ??= import('oauth4webapi'))

export const ALGORITHMS: ReadonlySet<string> = new Set(['RS256', 'RS384', 'RS512', 'PS256', 'PS384', 'PS512', 'ES256', 'ES384', 'ES512', 'EdDSA', 'Ed25519'])
const TIMEOUT_MS = 10_000
const MAX_BYTES = 1024 * 1024
/** Clocks of the provider and of this server may differ by this much. */
const CLOCK_TOLERANCE_S = 60
const METADATA_MS = 10 * 60e3
/** A provider that does not answer is not asked again at once, however many people try. */
const FAILURE_MS = 20e3
const METADATA_MAX = 200

/** What the provider says about the person, checked as a token, not yet as a member (sign-in.ts does that). */
export interface Claims {
  issuer: string; subject: string
  /** the address to show (the first one) */
  email: string | null
  /** the person's addresses, the one to prefer first; `vouched`: the provider says that it belongs to them */
  addresses: { email: string; vouched: boolean }[]
  /** the Google Workspace of the account */
  hostedDomain: string | null
  name: string | null
}

/**
 * The way back from the provider, one address for each organization (they have one connection each, and the address is
 * known before anything is saved). A provider sends its answer only to an address registered with the app, so the
 * address says whose answer it is: with one for all, a hostile provider could send a person on to another
 * organization's provider with its own `state` and receive that provider's code (the mix-up attack of RFC 9700, 4.4).
 */
export const redirectUri = (app: App, organizationId: string): string => `${app.config.publicUrl.replace(/\/$/, '')}/v1/auth/sso/callback/${encodeURIComponent(organizationId)}`

type Fetch = (url: string, init: RequestInit, policy: { allowPrivate: boolean; denyLinkLocal: boolean }) => Promise<Response>
let send: Fetch = guardedFetch
/** Tests answer as the provider themselves (test/oidc-stand-in.ts); everything around the request stays as it is. */
export function setProviderFetch(fn: Fetch | null): void { send = fn ?? guardedFetch }

/** fetch for the library: no private network unless the server allows it, no redirect, at most MAX_BYTES. */
const fetcher = (app: App) => async (url: string, init: RequestInit): Promise<Response> => {
  const allowPrivate = allowPrivateNetwork(app.config.publicUrl)
  if (!allowPrivate && new URL(url).protocol !== 'https:') throw new SsoRefusal('provider_settings')
  let res: Response
  try {
    res = await send(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) }, { allowPrivate, denyLinkLocal: true })
  } catch (e) { throw new SsoRefusal('provider_unreachable', e instanceof SepareError ? e.code : (e as { code?: unknown }).code) }
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    if (res.body) for await (const part of res.body as unknown as AsyncIterable<Uint8Array>) {
      size += part.byteLength
      if (size > MAX_BYTES) throw new SsoRefusal('provider_settings', 'too_large')
      chunks.push(part)
    }
  } catch (e) { throw e instanceof SsoRefusal ? e : new SsoRefusal('provider_unreachable', (e as { code?: unknown }).code) }
  return new Response(chunks.length ? Buffer.concat(chunks) : null, { status: res.status, statusText: res.statusText, headers: res.headers })
}
const options = (app: App, lib: Lib) => ({ [lib.customFetch]: fetcher(app), [lib.allowInsecureRequests]: allowPrivateNetwork(app.config.publicUrl) }) as HttpRequestOptions<any, any>

// ------------------------------------------------------------------------------------------------ the provider's settings
const metadata = new WeakMap<App, Map<string, { until: number; as: Promise<AuthorizationServer> }>>()
/** Forget what a provider published (a test reads it again). */
export function forgetProvider(app: App, issuer: string): void { metadata.get(app)?.delete(issuer) }

/** The provider's published settings (its OpenID Connect discovery document), checked and kept for ten minutes. */
export async function discover(app: App, issuer: string): Promise<AuthorizationServer> {
  if (issuerProblem(issuer, allowPrivateNetwork(app.config.publicUrl))) throw new SsoRefusal('provider_settings', 'issuer')
  let cache = metadata.get(app)
  if (!cache) metadata.set(app, cache = new Map())
  const hit = cache.get(issuer)
  if (hit && Date.now() < hit.until) return hit.as
  if (cache.size >= METADATA_MAX) cache.delete(cache.keys().next().value!)
  const entry = { until: Date.now() + METADATA_MS, as: read(app, issuer) }
  cache.set(issuer, entry)
  entry.as.catch(() => { entry.until = Date.now() + FAILURE_MS })
  return entry.as
}
async function read(app: App, issuer: string): Promise<AuthorizationServer> {
  const lib = await load()
  const url = new URL(issuer)
  let as: AuthorizationServer
  try {
    const res = await lib.discoveryRequest(url, options(app, lib))
    if (res.status !== 200) throw new SsoRefusal(res.status >= 500 ? 'provider_unreachable' : 'provider_settings', `http_${res.status}`)
    as = await lib.processDiscoveryResponse(url, res)
  } catch (e) { throw e instanceof SsoRefusal ? e : new SsoRefusal('provider_settings', codeOf(e)) }
  // processDiscoveryResponse compares URLs; the token's `iss` is compared as text later, so the text has to match now.
  if (as.issuer !== issuer && as.issuer.replace(/\/$/, '') !== issuer.replace(/\/$/, '')) throw new SsoRefusal('provider_settings', 'issuer')
  const insecure = allowPrivateNetwork(app.config.publicUrl)
  for (const k of ['authorization_endpoint', 'token_endpoint', 'jwks_uri'] as const) {
    let u: URL
    try { u = new URL(String(as[k])) } catch { throw new SsoRefusal('provider_settings', k) }
    if (u.protocol !== 'https:' && !(insecure && u.protocol === 'http:')) throw new SsoRefusal('provider_settings', k)
  }
  const published = as.id_token_signing_alg_values_supported
  const algorithms = (Array.isArray(published) ? published : ['RS256']).filter((a) => ALGORITHMS.has(a))
  if (!algorithms.length) throw new SsoRefusal('algorithm')
  return { ...as, id_token_signing_alg_values_supported: algorithms } // the object also carries the library's cache of the key set
}

const clientOf = (lib: Lib, s: ProviderSettings): Client => ({ client_id: s.clientId, [lib.clockTolerance]: CLOCK_TOLERANCE_S })

// ------------------------------------------------------------------------------------------------ there
export interface Going { url: string; state: string; nonce: string; verifier: string }
/** The address at the provider, and the secrets that prove the answer belongs to this sign-in. */
export async function authorizationUrl(app: App, s: ProviderSettings, o: { organizationId: string; domains: string[]; choose: boolean }): Promise<Going> {
  const lib = await load()
  const as = await discover(app, s.issuer)
  const state = lib.generateRandomState(), nonce = lib.generateRandomNonce(), verifier = lib.generateRandomCodeVerifier()
  const url = new URL(as.authorization_endpoint!)
  const set = (k: string, v: string) => url.searchParams.set(k, v)
  set('client_id', s.clientId)
  set('redirect_uri', redirectUri(app, o.organizationId))
  set('response_type', 'code')
  set('scope', 'openid email profile')
  set('state', state)
  set('nonce', nonce)
  set('code_challenge', await lib.calculatePKCECodeChallenge(verifier))
  set('code_challenge_method', 'S256')
  // Hints only: Google offers the accounts of the workspace first. What counts is the token (sign-in.ts).
  if (s.issuer === GOOGLE_ISSUER && o.domains.length === 1) set('hd', o.domains[0])
  if (o.choose && (s.issuer === GOOGLE_ISSUER || isEntraIssuer(s.issuer))) set('prompt', 'select_account')
  return { url: url.href, state, nonce, verifier }
}

// ------------------------------------------------------------------------------------------------ and back
/** Exchange the answer of the provider for the person's checked claims. */
export async function redeem(app: App, s: ProviderSettings, params: URLSearchParams, a: { organizationId: string; state: string; nonce: string; verifier: string }): Promise<Claims> {
  const lib = await load()
  const as = await discover(app, s.issuer)
  const client = clientOf(lib, s)
  const o = options(app, lib)
  const step = async <T>(fallback: SsoReason, fn: () => T | Promise<T>): Promise<T> => { try { return await fn() } catch (e) { throw refusalOf(e, fallback) } }

  const answer = await step('provider_error', () => lib.validateAuthResponse(as, client, params, a.state))
  let secret: string
  try { secret = decryptSecret(s.clientSecret) } catch { throw new SsoRefusal('client_refused', 'secret_unreadable') }
  const methods = as.token_endpoint_auth_methods_supported
  const auth = methods?.includes('client_secret_post') ? lib.ClientSecretPost(secret) : lib.ClientSecretBasic(secret)
  const res = await step('provider_error', () => lib.authorizationCodeGrantRequest(as, client, auth, answer, redirectUri(app, a.organizationId), a.verifier, o))
  if (res.status >= 500) throw new SsoRefusal('provider_error', `http_${res.status}`)
  const tokens = await step('id_token', () => lib.processAuthorizationCodeResponse(as, client, res, { expectedNonce: a.nonce, requireIdToken: true }))
  await step('signature', () => lib.validateApplicationLevelSignature(as, res, o))
  const id = lib.getValidatedIdTokenClaims(tokens)
  if (!id) throw new SsoRefusal('id_token')
  const entra = isEntraIssuer(s.issuer)
  let more: Record<string, unknown> = id, source: Record<string, unknown> = id
  if (typeof id.email !== 'string' && !(entra && typeof id.preferred_username === 'string') && as.userinfo_endpoint) {
    const info = await step('provider_error', async () => lib.processUserInfoResponse(as, client, id.sub, await lib.userInfoRequest(as, client, tokens.access_token, o)))
    more = { ...info, ...id }
    source = info // `email_verified` is about the address next to it, so both come from one place
  }
  const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : null)
  const email = text(source.email, 254)
  const addresses = email ? [{ email, vouched: yes(source.email_verified) || (entra && yes(source.xms_edov)) }] : []
  const userName = entra ? text(id.preferred_username, 254) : null
  if (userName) addresses.unshift({ email: userName, vouched: isEntraMember(id, s.issuer, userName) })
  return {
    issuer: id.iss, subject: id.sub, email: addresses[0]?.email ?? null, addresses,
    hostedDomain: text(more.hd, 253),
    name: text(more.name, 200) ?? text([more.given_name, more.family_name].filter((x) => typeof x === 'string').join(' '), 200),
  }
}

const yes = (v: unknown): boolean => v === true || v === 1 || v === 'true' || v === '1'
/**
 * Microsoft sends no `email_verified`, and `email` is a field of the profile that proves nothing (only `xms_edov`, the
 * optional claim "the domain owner has been verified", says more). `preferred_username` is the user name: for a member
 * of the tenant its domain has to be one that the tenant verified, and only administrators change it. A guest brings the
 * name of another place, so theirs does not count: `acct` is 1, `idp` names somebody else, or the name has #EXT#.
 * https://learn.microsoft.com/en-us/entra/identity-platform/id-token-claims-reference
 */
function isEntraMember(id: Record<string, unknown>, issuer: string, userName: string): boolean {
  const tenant = entraTenant(issuer)
  const home = [issuer, `https://sts.windows.net/${tenant}/`].map((x) => x.toLowerCase())
  return !!tenant && (id.acct === undefined || id.acct === 0 || id.acct === '0') && (id.idp === undefined || (typeof id.idp === 'string' && home.includes(id.idp.toLowerCase()))) && !/#ext#/i.test(userName)
}

const codeOf = (e: unknown): string | undefined => { const c = (e as { code?: unknown })?.code; return typeof c === 'string' ? c.replace(/^OAUTH_/, '').toLowerCase() : undefined }

/** The reason behind an error of the library. */
function refusalOf(e: unknown, fallback: SsoReason): SsoRefusal {
  if (e instanceof SsoRefusal) return e
  const x = e as { name?: string; error?: unknown; code?: unknown; cause?: { claim?: unknown; header?: unknown; claims?: unknown } }
  if (x?.cause instanceof SsoRefusal) return x.cause
  if (x?.code === 'OAUTH_AUTHORIZATION_RESPONSE_ERROR') {
    return new SsoRefusal(['access_denied', 'consent_required', 'interaction_required', 'login_required'].includes(String(x.error)) ? 'provider_denied' : 'provider_error', x.error)
  }
  if (x?.code === 'OAUTH_RESPONSE_BODY_ERROR') {
    return new SsoRefusal(x.error === 'invalid_client' || x.error === 'unauthorized_client' ? 'client_refused' : x.error === 'invalid_grant' ? 'code_refused' : 'provider_error', x.error)
  }
  if (x?.code === 'OAUTH_WWW_AUTHENTICATE_CHALLENGE') return new SsoRefusal('client_refused', 'invalid_client')
  if (x?.code === 'OAUTH_JWT_TIMESTAMP_CHECK_FAILED') return new SsoRefusal('token_expired')
  if (x?.code === 'OAUTH_JWT_CLAIM_COMPARISON_FAILED') {
    const claim = x.cause?.claim
    return new SsoRefusal(claim === 'iss' ? 'issuer' : claim === 'aud' || claim === 'azp' ? 'audience' : claim === 'nonce' ? 'nonce' : 'id_token', typeof claim === 'string' ? claim : undefined)
  }
  if (x?.code === 'OAUTH_KEY_SELECTION_FAILED') return new SsoRefusal('signature', 'unknown_key')
  if (x?.code === 'OAUTH_UNSUPPORTED_OPERATION') return new SsoRefusal('algorithm')
  if (x?.code === 'OAUTH_INVALID_RESPONSE' && x.cause && typeof x.cause === 'object' && 'header' in x.cause) return new SsoRefusal('algorithm')
  return new SsoRefusal(fallback, codeOf(e))
}
