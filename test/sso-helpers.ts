// TES-582: an organization with single sign-on against a stand-in provider (test/oidc-stand-in.ts), for test/sso-*.test.ts.
import { signInHarness } from './sign-in-helpers.ts'
import { quickPasswordHash } from './password-helpers.ts'
import { StandIn, network, type Person } from './oidc-stand-in.ts'
import { setProviderFetch, forgetProvider } from '../src/auth/sso/protocol.ts'
import { setTxtLookup } from '../src/auth/sso/domains.ts'
import { encryptSecret } from '../src/lib/secrets.ts'
import type { ProviderSettings } from '../src/auth/sso/store.ts'
import type { ActivityEvent } from '../src/activity/types.ts'
import { base32Decode, totp } from '../src/auth/crypto.ts'

export const PASSWORD = 'person-password-1'
export async function ssoHarness() {
  const key = process.env.SEPARE_SECRET_KEY
  process.env.SEPARE_SECRET_KEY = 'test-secret-key-for-single-sign-on'
  const h = await signInHarness()
  const { app } = h
  const idp = new StandIn()
  const others: StandIn[] = []
  setProviderFetch(network(idp))
  const dns = new Map<string, string[][]>()
  setTxtLookup(async (name) => { const r = dns.get(name); if (!r) throw Object.assign(new Error('queryTxt ENOTFOUND'), { code: 'ENOTFOUND' }); return r })
  const oid = app.admin.project(h.pid)!.organizationId as string

  const organization = (name: string) => app.identity.orgs.create({ name, slug: name.toLowerCase() })
  const project = (organizationId: string, name: string) => { const p = app.admin.createProject({ name, organizationId, datasets: [{ name: 'production', visibility: 'private' }] }); return p.id }
  /** An account with a password; `role`: in the organization. */
  const account = (email: string, o: { in?: Record<string, 'member' | 'developer' | 'administrator'>; instanceAdmin?: boolean } = {}) => {
    const u = app.admin.createUser({ email, name: email.split('@')[0], passwordHash: quickPasswordHash(PASSWORD), status: 'active', isInstanceAdmin: o.instanceAdmin })
    for (const [org, role] of Object.entries(o.in ?? {})) app.identity.orgs.setMember(org, u.id, role)
    return app.admin.userById(u.id)!
  }
  /** Two-factor authentication of an account; returns the code of now (each code counts once, so the clock moves on). */
  const secrets = new Map<string, string>()
  async function secondFactor(b: ReturnType<typeof h.browser>, userId: string) {
    const s = await b.req('POST', '/v1/auth/2fa/setup', { currentPassword: PASSWORD })
    if (s.status !== 200) throw new Error(`2fa setup: ${s.text}`)
    secrets.set(userId, s.json.secret)
    const on = await b.req('POST', '/v1/auth/2fa/enable', { code: codeOf(userId) })
    if (on.status !== 200) throw new Error(`2fa enable: ${on.text}`)
  }
  /** The code of now; the used step is forgotten, so a test may confirm twice in the same half minute. */
  const codeOf = (userId: string) => {
    app.admin.db.prepare('UPDATE user_totp SET last_step = 0 WHERE user_id = ?').run(userId)
    return totp(base32Decode(secrets.get(userId)!))
  }
  const signIn = async (email: string, code?: () => string) => {
    const b = h.browser()
    const r = await b.req('POST', '/v1/auth/login', { email, password: PASSWORD })
    if (r.json.twoFactorRequired) { const two = await b.req('POST', '/v1/auth/login/2fa', { challenge: r.json.challenge, code: code!() }); if (two.status !== 200) throw new Error(two.text) }
    else if (r.status !== 200) throw new Error(`sign in ${email}: ${r.text}`)
    return b
  }

  /** A connection that is on, without the way through the settings (that is test/sso-settings.test.ts). */
  function connect(organizationId = oid, provider = idp, o: { domains?: string[]; joining?: 'open' | 'invited'; required?: boolean; reach?: 'organization' | 'server'; providerMfa?: boolean; emergency?: string[]; preset?: ProviderSettings['provider'] } = {}) {
    if (provider !== idp && !others.includes(provider)) { others.push(provider); setProviderFetch(network(idp, ...others)) }
    const c = app.sso.ofOrganization(organizationId) ?? app.sso.create(organizationId)
    app.sso.update(c.id, { live: { provider: o.preset ?? 'other', issuer: provider.issuer, clientId: provider.clientId, clientSecret: encryptSecret(provider.clientSecret) }, enabled: true, required: !!o.required, reach: o.reach ?? 'organization', providerMfa: !!o.providerMfa,
      join: { joining: o.joining ?? 'open', role: 'member', projects: [], emergency: o.emergency ?? [] } })
    for (const d of o.domains ?? ['acme.test']) app.sso.verifyDomain(app.sso.addDomain(c.id, d).id, 'admin')
    forgetProvider(app, provider.issuer)
    return app.sso.byId(c.id)!
  }
  type Browser = ReturnType<typeof h.browser>
  const fragment = (location: string | null) => Object.fromEntries(new URLSearchParams(location?.split('#')[1] ?? ''))
  /** Go to the provider; returns its address (throws when Separe refused before). */
  async function depart(b: Browser, connectionId: string, query = '') {
    const r = await b.req('GET', `/v1/auth/sso/start?connection=${connectionId}${query}`)
    const to = r.headers.get('location') ?? ''
    if (r.status !== 302 || !to.includes('code_challenge')) throw new Error(`start: ${r.status} ${to || r.text}`)
    return to
  }
  /** Come back with the provider's answer. */
  async function arrive(b: Browser, back: string) {
    const u = new URL(back)
    const r = await b.req('GET', u.pathname + u.search)
    const location = r.headers.get('location')
    return { ...r, location, at: fragment(location), signedIn: r.status === 302 && !location?.includes('/sign-in/sso') && r.cookies.some((c) => /^separe_session=[^;]/.test(c)) }
  }
  /** The whole way; `b` keeps the session. */
  async function sso(connectionId: string, who: Person, o: { browser?: Browser; provider?: StandIn; query?: string } = {}) {
    const b = o.browser ?? h.browser()
    const to = await depart(b, connectionId, o.query)
    const r = await arrive(b, (o.provider ?? idp).authorize(to, who))
    if (r.signedIn) b.csrf = (await b.req('GET', '/v1/auth/me')).json.csrfToken
    return { ...r, browser: b }
  }
  const events: ActivityEvent[] = []
  app.activity.listen((e) => { events.push(e) })
  /** The newest event of an action, as the administrators read it. */
  const logged = (action: string) => events.filter((e) => e.action === action).at(-1)
  const lastRefusal = () => { const e = logged('auth.login_failed'); return e ? { ...e.details, organizationId: e.organizationId } as Record<string, any> : null }
  const cleanup = () => { setProviderFetch(null); setTxtLookup(null); h.cleanup(); if (key === undefined) delete process.env.SEPARE_SECRET_KEY; else process.env.SEPARE_SECRET_KEY = key }
  return { ...h, oid, idp, dns, organization, project, account, secondFactor, codeOf, signIn, connect, depart, arrive, sso, events, logged, lastRefusal, cleanup }
}
