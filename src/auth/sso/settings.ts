// TES-582: Organization settings › Single sign-on: what may be saved, in which order, and what an administrator sees.
//
// Two rules keep people from locking themselves out:
//   - provider settings are a draft until a test sign-in with exactly those settings went through, by the person who
//     then switches to them (use); the settings in use never change under a running organization;
//   - "Require single sign-on" also needs an administrator who can sign in without it (emergency.ts). Turning the
//     connection off, deleting it or removing its last verified domain takes the requirement away first.
// The routes ask who may do it and for the step-up confirmation (src/server/routes/sso.ts).
import type { App } from '../../server/context.ts'
import type { User } from '../../store/types.ts'
import type { Organization } from '../../organizations/store.ts'
import type { ActivityAction } from '../../activity/actions.ts'
import { PROVIDERS, REAUTH_DAYS, fingerprintOf, type JoinSettings, type LastTest, type Provider, type ProviderSettings, type Reach, type SsoConnection, type SsoDomain } from './store.ts'
import { SepareError } from '../../lib/errors.ts'
import { isObj } from '../../lib/json.ts'
import { allowPrivateNetwork } from '../../lib/outbound.ts'
import { encryptSecret, isEncrypted, isEnvRef, missingKey, secretKeyMaterial } from '../../lib/secrets.ts'
import { emailStatus, magicLinkUsable, passwordSignInEnabled } from '../sign-in-methods.ts'
import { GOOGLE_ISSUER, issuerFrom } from './issuer.ts'
import { checkRecord, domainFrom, domainOf, recordOf } from './domains.ts'
import { discover, forgetProvider, redirectUri } from './protocol.ts'
import { emergencyProblem, readyEmergency } from './emergency.ts'
import { SsoRefusal, isSsoReason, reasonText } from './reasons.ts'
import { startPath } from './reach.ts'
import { tellAdministrators } from './notices.ts'

/** A test proves the settings for this long: a secret can expire, and people change. */
const TEST_COUNTS_MS = 24 * 3600e3
const MAX_DOMAINS = 20
const MAX_PROJECTS = 50
/** Roles that joining may give in a project: never one that manages it. */
const PROJECT_ROLES = ['developer', 'editor', 'contributor', 'viewer']

export type By = Pick<User, 'id' | 'email'> | null
const invalid = (field: string, message: string, hint: string) => new SepareError(422, 'invalid_sso_settings', message, { details: { field }, hint })
const notReady = (missing: string[], message: string, hint: string) => new SepareError(409, 'sso_not_ready', message, { details: { missing }, hint })

function log(app: App, c: SsoConnection, action: ActivityAction, by: By, details: Record<string, unknown> = {}): void {
  app.activity.record({ action, organizationId: c.organizationId, projectId: null, actor: by ? { kind: 'user', id: by.id, label: by.email } : { kind: 'system', id: null, label: null }, target: { type: 'organization', id: c.organizationId }, details })
}
const nameOf = (app: App, c: SsoConnection) => app.identity.orgs.get(c.organizationId)?.name ?? c.organizationId
const verified = (app: App, c: SsoConnection) => app.sso.domains(c.id).filter((d) => d.verifiedAt)
export const connectionFor = (app: App, organizationId: string): SsoConnection => app.sso.ofOrganization(organizationId) ?? app.sso.create(organizationId)
export function existing(app: App, organizationId: string): SsoConnection {
  const c = app.sso.ofOrganization(organizationId)
  if (!c) throw new SepareError(404, 'sso_not_set_up', 'Single sign-on is not set up in this organization', { hint: 'Start with the provider: Organization settings › Single sign-on' })
  return c
}

// ------------------------------------------------------------------------------------------------ the provider
/** Save provider settings as a draft. They are used after a test (use()). */
export async function saveProvider(app: App, organizationId: string, b: Record<string, unknown>, by: By): Promise<SsoConnection> {
  const provider = b.provider as Provider
  if (!PROVIDERS.includes(provider)) throw invalid('provider', 'Choose a provider', `One of: ${PROVIDERS.join(', ')}`)
  const issuer = issuerFrom(provider, provider === 'entra' ? b.tenant ?? b.issuer : b.issuer, allowPrivateNetwork(app.config.publicUrl))
  const clientId = typeof b.clientId === 'string' ? b.clientId.trim() : ''
  if (!clientId || clientId.length > 300 || /\s/.test(clientId)) throw invalid('clientId', 'The client ID is missing or not valid', 'Copy it from the app at your provider')
  const now = app.sso.ofOrganization(organizationId)
  const before = now?.draft ?? now?.live ?? null
  const same = (i: string) => i.replace(/\/$/, '') === issuer.replace(/\/$/, '')
  let clientSecret: string
  if (b.clientSecret === undefined || b.clientSecret === null || b.clientSecret === '') {
    if (!before) throw invalid('clientSecret', 'The client secret is missing', 'Make one in the app at your provider')
    // The stored secret goes to nobody but the provider it was entered for.
    if (!same(before.issuer)) throw invalid('clientSecret', 'Enter the client secret again', 'The provider changed. Separe never sends a stored secret to another address')
    clientSecret = before.clientSecret
  } else {
    if (typeof b.clientSecret !== 'string' || b.clientSecret.length > 2000) throw invalid('clientSecret', 'The client secret is not valid', 'Copy it from the app at your provider')
    const plain = b.clientSecret.trim()
    if (!plain || isEnvRef(plain) || isEncrypted(plain)) throw invalid('clientSecret', 'Enter the client secret itself', 'References such as env:NAME do not work here')
    if (!secretKeyMaterial()) throw missingKey()
    clientSecret = encryptSecret(plain)
  }
  // Ask the provider now: a typing mistake in the address shows here, not on the first Monday morning.
  let exact: string
  try { forgetProvider(app, issuer); exact = (await discover(app, issuer)).issuer } catch (e) {
    if (!(e instanceof SsoRefusal)) throw e
    throw new SepareError(422, 'invalid_sso_settings', `${reasonText(e.reason)}`, { details: { field: 'issuer', reason: e.reason, ...(e.detail ? { providerError: e.detail } : {}) },
      hint: `Separe reads ${issuer}/.well-known/openid-configuration. Open it in a browser: it has to answer from the network of this server, too` })
  }
  const c = connectionFor(app, organizationId)
  const next: ProviderSettings = { provider, issuer: exact, clientId, clientSecret }
  const draft = c.live && fingerprintOf(c.live) === fingerprintOf(next) ? null : next
  app.sso.update(c.id, { draft })
  const fields = (['provider', 'issuer', 'clientId', 'clientSecret'] as const).filter((k) => before?.[k] !== next[k])
  if (fields.length) log(app, c, 'organization.sso_updated', by, { fields, draft: !!draft, provider, issuer: exact })
  return app.sso.byId(c.id)!
}
/** Forget settings that were never used. */
export function dropDraft(app: App, c: SsoConnection, by: By): void {
  if (!c.draft) return
  app.sso.update(c.id, { draft: null })
  log(app, c, 'organization.sso_updated', by, { fields: ['draft'] })
}

/** Did this person sign in with exactly these settings in a test, a short time ago? */
export const testedBy = (c: SsoConnection, s: ProviderSettings | null, userId: string): boolean =>
  !!s && !!c.lastTest?.ok && c.lastTest.by === userId && c.lastTest.fingerprint === fingerprintOf(s) && Date.now() - Date.parse(c.lastTest.at) < TEST_COUNTS_MS
const testMissing = () => notReady(['test'], 'Test the connection first', 'Sign in with "Test the connection". It has to be you, with exactly these settings, within the last 24 hours')

/** Turn single sign-on on, or switch to the tested draft. */
export function use(app: App, c: SsoConnection, by: User): { peopleDisconnected: number } {
  const s = c.draft ?? c.live
  if (!s) throw notReady(['provider'], 'Enter the settings of your provider first', 'Organization settings › Single sign-on › Provider')
  if (!verified(app, c).length) throw notReady(['domain'], 'Verify a domain first', 'Single sign-on lets in addresses at your verified domains only')
  if (!testedBy(c, s, by.id)) throw testMissing()
  if (c.required && c.draft && !c.lastTest!.sameAccount) throw notReady(['test'], 'The test signed in somebody else', 'While single sign-on is required, test new settings with your own account, so that you do not lock yourself out')
  const old = c.live
  // Another provider, and at most providers another app too, names the same people differently: they connect again.
  const stable = !!old && old.issuer === s.issuer && (old.clientId === s.clientId || s.issuer === GOOGLE_ISSUER || s.provider === 'okta')
  const disconnected = old && !stable ? app.sso.identities(c.id).length : 0
  app.sso.update(c.id, { live: s, draft: null, enabled: true })
  if (old && !stable) { app.sso.dropIdentities(c.id); app.sso.endSessions(c.id) }
  const settings = c.enabled && !!c.draft
  if (!c.enabled || c.draft) {
    log(app, c, 'organization.sso_enabled', by, { ...(settings ? { settings: true } : {}), provider: s.provider, issuer: s.issuer })
    tellAdministrators(app, c.organizationId, settings ? `${by.email} changed the single sign-on settings of ${nameOf(app, c)}` : `${by.email} turned single sign-on on for ${nameOf(app, c)}`,
      `People with an address at ${verified(app, c).map((d) => d.domain).join(', ')} can now sign in with ${new URL(s.issuer).host}.`, { by })
  }
  return { peopleDisconnected: disconnected }
}

/** Turn it off: nobody signs in with the provider, nothing requires it, and the sessions it made end. */
export function turnOff(app: App, c: SsoConnection, by: By, via?: 'cli' | 'instance'): { sessionsEnded: number } {
  stopRequiring(app, c, by, 'single sign-on was turned off')
  app.sso.update(c.id, { enabled: false })
  const sessionsEnded = app.sso.endSessions(c.id)
  if (c.enabled) {
    log(app, c, 'organization.sso_disabled', by, { sessionsEnded, ...(via ? { via } : {}) })
    tellAdministrators(app, c.organizationId, `Single sign-on of ${nameOf(app, c)} was turned off`, `${by ? by.email : 'Somebody with access to the server'} turned it off. People sign in with their password or a link by email until it is on again.`, { by: by ? app.admin.userById(by.id) : null })
  }
  return { sessionsEnded }
}
export function stopRequiring(app: App, c: SsoConnection, by: By, because?: string): boolean {
  if (!app.sso.byId(c.id)?.required) return false
  app.sso.update(c.id, { required: false })
  log(app, c, 'organization.sso_required', by, { required: false, ...(because ? { because } : {}) })
  tellAdministrators(app, c.organizationId, `${nameOf(app, c)} no longer requires single sign-on`, `${by ? by.email : 'Somebody with access to the server'} changed it${because ? ` (${because})` : ''}. Members can sign in the way they did before.`, { by: by ? app.admin.userById(by.id) : null })
  return true
}
export function deleteConnection(app: App, c: SsoConnection, by: By): void {
  turnOff(app, c, by)
  app.sso.remove(c.id)
  log(app, c, 'organization.sso_deleted', by)
}

// ------------------------------------------------------------------------------------------------ joining, emergency, Require
export interface Patch { join: JoinSettings; providerMfa: boolean; reauthDays: number; required: boolean; changed: string[] }
/** Read PATCH /v1/organizations/<id>/sso; says which fields change (the route asks for a confirmation of those that matter). */
export function readPatch(app: App, c: SsoConnection, b: Record<string, unknown>): Patch {
  const known = ['joining', 'role', 'projects', 'emergency', 'providerMfa', 'reauthDays', 'required', 'currentPassword', 'code', 'recoveryCode']
  const unknown = Object.keys(b).filter((k) => !known.includes(k))
  if (unknown.length) throw invalid(unknown[0], `Unknown field "${unknown[0]}"`, `Fields: ${known.slice(0, 7).join(', ')}`)
  const join: JoinSettings = { ...c.join }
  if (b.joining !== undefined) {
    if (b.joining !== 'open' && b.joining !== 'invited') throw invalid('joining', 'Who may join is "open" or "invited"', 'open: everybody your provider lets in; invited: only people with an invitation')
    join.joining = b.joining
  }
  if (b.role !== undefined) {
    if (b.role !== 'member' && b.role !== 'developer') throw invalid('role', 'New people join as member or developer', 'Make somebody administrator by hand afterwards')
    join.role = b.role
  }
  if (b.projects !== undefined) {
    if (!Array.isArray(b.projects) || b.projects.length > MAX_PROJECTS) throw invalid('projects', 'projects is a list of { projectId, role }', `At most ${MAX_PROJECTS}`)
    const own = new Set(app.identity.orgs.projectIds(c.organizationId))
    const seen = new Set<string>()
    join.projects = b.projects.map((p) => {
      const projectId = isObj(p) ? String(p.projectId ?? '') : '', role = isObj(p) ? String(p.role ?? '') : ''
      if (!own.has(projectId) || seen.has(projectId)) throw invalid('projects', 'A project is unknown here or listed twice', 'Only projects of this organization')
      if (!PROJECT_ROLES.includes(role)) throw invalid('projects', `"${role}" is not a role for new people`, `One of: ${PROJECT_ROLES.join(', ')}. Make somebody admin of a project by hand`)
      seen.add(projectId)
      return { projectId, role }
    })
  }
  if (b.emergency !== undefined) {
    if (!Array.isArray(b.emergency) || b.emergency.length > 20 || b.emergency.some((x) => typeof x !== 'string')) throw invalid('emergency', 'emergency is a list of user ids', 'At most 20 administrators of the organization')
    join.emergency = [...new Set(b.emergency as string[])]
    for (const id of join.emergency.filter((x) => !c.join.emergency.includes(x))) {
      const problem = emergencyProblem(app, c.organizationId, id)
      if (problem) throw invalid('emergency', EMERGENCY_TEXT[problem], 'An emergency administrator is an administrator of the organization with two-factor authentication and a sign-in of their own')
    }
  }
  const flag = (k: 'providerMfa' | 'required') => {
    if (b[k] === undefined) return c[k]
    if (typeof b[k] !== 'boolean') throw invalid(k, `${k} is true or false`, 'Send true or false')
    return b[k] as boolean
  }
  const providerMfa = flag('providerMfa'), required = flag('required')
  let reauthDays = c.reauthDays
  if (b.reauthDays !== undefined) {
    if (!Number.isInteger(b.reauthDays) || (b.reauthDays as number) < REAUTH_DAYS.min || (b.reauthDays as number) > REAUTH_DAYS.max) throw invalid('reauthDays', `Signing in again is due after ${REAUTH_DAYS.min} to ${REAUTH_DAYS.max} days`, `The default is ${REAUTH_DAYS.default}`)
    reauthDays = b.reauthDays as number
  }
  const differs = (a: unknown, z: unknown) => JSON.stringify(a) !== JSON.stringify(z)
  const changed = [...(['joining', 'role', 'projects', 'emergency'] as const).filter((k) => differs(join[k], c.join[k])),
    ...(providerMfa !== c.providerMfa ? ['providerMfa'] : []), ...(reauthDays !== c.reauthDays ? ['reauthDays'] : []), ...(required !== c.required ? ['required'] : [])]
  return { join, providerMfa, reauthDays, required, changed }
}
export const EMERGENCY_TEXT: Record<NonNullable<ReturnType<typeof emergencyProblem>>, string> = {
  unknown: 'This person has no account', not_administrator: 'This person is no administrator of the organization', inactive: 'This account is not active',
  two_factor: 'This person has no two-factor authentication', no_sign_in: 'This person has no other way to sign in: no password, and this server sends no sign-in links',
}

/** What "Require single sign-on" still needs before `by` may turn it on. */
export function requireMissing(app: App, c: SsoConnection, by: string): string[] {
  return [...(c.enabled ? [] : ['enabled']), ...(verified(app, c).length ? [] : ['domain']),
    ...(testedBy(c, c.live, by) && c.lastTest!.sameAccount ? [] : ['test']), ...(readyEmergency(app, c).length ? [] : ['emergency'])]
}
const MISSING_TEXT: Record<string, string> = {
  enabled: 'turn single sign-on on', domain: 'verify a domain', test: 'test the connection with your own account (within the last 24 hours)',
  emergency: 'choose an emergency administrator who has two-factor authentication',
}
export function savePatch(app: App, c: SsoConnection, p: Patch, by: User): SsoConnection {
  const next = { ...c, join: p.join }
  if (p.required && !c.required) {
    const missing = requireMissing(app, next, by.id)
    if (missing.length) throw notReady(missing, 'Single sign-on cannot be required yet', `First: ${missing.map((m) => MISSING_TEXT[m]).join('; ')}`)
  } else if (p.required && p.changed.includes('emergency') && !readyEmergency(app, next).length) {
    throw new SepareError(409, 'sso_last_emergency', 'Somebody has to be able to sign in without single sign-on', { details: { organizationId: c.organizationId }, hint: 'Keep at least one administrator with two-factor authentication, or stop requiring single sign-on' })
  }
  const fields = p.changed.filter((k) => k !== 'required')
  app.sso.update(c.id, { join: p.join, providerMfa: p.providerMfa, reauthDays: p.reauthDays })
  if (fields.length) log(app, c, 'organization.sso_updated', by, { fields })
  if (c.required && !p.required) stopRequiring(app, c, by)
  if (!c.required && p.required) {
    app.sso.update(c.id, { required: true })
    log(app, c, 'organization.sso_required', by, { required: true })
    tellAdministrators(app, c.organizationId, `${nameOf(app, c)} now requires single sign-on`,
      `${by.email} turned it on. ${nameOf(app, c)} opens only after a sign-in at ${new URL(c.live!.issuer).host}. Agents and apps that people connected work there again after their person signed in that way once.`, { by })
  }
  return app.sso.byId(c.id)!
}

// ------------------------------------------------------------------------------------------------ domains
export function addDomain(app: App, organizationId: string, v: unknown, by: By): SsoDomain {
  const domain = domainFrom(v)
  const c = connectionFor(app, organizationId)
  const have = app.sso.domains(c.id)
  const known = have.find((d) => d.domain === domain)
  if (known) return known
  if (have.length >= MAX_DOMAINS) throw invalid('domain', `At most ${MAX_DOMAINS} domains`, 'Remove one you do not need')
  const d = app.sso.addDomain(c.id, domain)
  log(app, c, 'organization.sso_domain_added', by, { domain })
  return d
}
export function domainIn(app: App, c: SsoConnection, id: string): SsoDomain {
  const d = app.sso.domains(c.id).find((x) => x.id === id)
  if (!d) throw new SepareError(404, 'not_found', 'Domain not found', { hint: 'GET /v1/organizations/<id>/sso lists the domains' })
  return d
}
const taken = (domain: string) => new SepareError(409, 'sso_domain_taken', `${domain} is verified for another organization on this server`, { hint: 'A domain belongs to one organization per server. Its administrators remove it there first, or ask an instance admin' })
export async function verifyDomain(app: App, c: SsoConnection, d: SsoDomain, by: By): Promise<void> {
  if (d.verifiedAt) return
  const r = await checkRecord(d)
  if (!r.ok) {
    throw new SepareError(422, 'sso_domain_not_verified', r.error ? `The DNS of ${d.domain} did not answer` : r.found ? `The TXT record of ${d.domain} has another value` : `The TXT record of ${d.domain} is not there yet`, {
      details: { record: recordOf(d), found: r.found, ...(r.error ? { dns: r.error } : {}) },
      hint: r.error ? 'Try again in a few minutes' : 'A new record can take up to an hour to show. Some DNS services add the domain to the name themselves: enter only _separe-sso there' })
  }
  if (!app.sso.verifyDomain(d.id, 'dns')) throw taken(d.domain)
  log(app, c, 'organization.sso_domain_verified', by, { domain: d.domain, by: 'dns' })
}
/** An instance admin vouches for a domain (an internal name, or one company on its own server). */
export function confirmDomain(app: App, c: SsoConnection, d: SsoDomain, by: User): void {
  if (d.verifiedAt) return
  if (!app.sso.verifyDomain(d.id, 'admin')) throw taken(d.domain)
  log(app, c, 'organization.sso_domain_verified', by, { domain: d.domain, by: 'admin' })
  tellAdministrators(app, c.organizationId, `${d.domain} was confirmed for the single sign-on of ${nameOf(app, c)}`, `${by.email}, an instance admin, confirmed it without a DNS record. People with an address at ${d.domain} can sign in with your provider.`, { by })
}
export function removeDomain(app: App, c: SsoConnection, d: SsoDomain, by: By): void {
  if (d.verifiedAt && verified(app, c).length === 1) stopRequiring(app, c, by, 'its last verified domain was removed')
  app.sso.removeDomain(d.id)
  if (d.verifiedAt) for (const i of app.sso.identities(c.id)) if (domainOf(i.email) === d.domain) app.sso.endSessions(c.id, i.userId)
  log(app, c, 'organization.sso_domain_removed', by, { domain: d.domain })
}

// ------------------------------------------------------------------------------------------------ Server admin
export function setReach(app: App, c: SsoConnection, reach: Reach, by: User): void {
  if (reach === c.reach) return
  app.sso.update(c.id, { reach })
  // A session that is about to open more starts again: it asks for the person's own second factor then.
  if (reach === 'server') app.sso.endSessions(c.id)
  log(app, c, 'organization.sso_reach_updated', by, { reach })
  tellAdministrators(app, c.organizationId, `The single sign-on of ${nameOf(app, c)} now opens ${reach === 'server' ? 'the whole server' : 'this organization only'}`, `${by.email}, an instance admin, changed it.`, { by })
}

// ------------------------------------------------------------------------------------------------ people
export function unlinkPerson(app: App, c: SsoConnection, userId: string, by: By): boolean {
  if (!app.sso.unlink(c.id, userId)) return false
  const email = app.admin.userById(userId)?.email ?? null
  app.activity.record({ action: 'organization.sso_unlinked', organizationId: c.organizationId, projectId: null, actor: by ? { kind: 'user', id: by.id, label: by.email } : { kind: 'system', id: null, label: null }, target: { type: 'user', id: userId }, details: { email } })
  return true
}
/** Can the person sign in without the provider? */
export function otherWayIn(app: App, userId: string): boolean {
  const u = app.admin.userById(userId)
  return !!u && (magicLinkUsable(app) || (passwordSignInEnabled(app) && !!app.admin.userByEmail(u.email)?.passwordHash))
}
export const peopleOf = (app: App, c: SsoConnection) => app.sso.identities(c.id).flatMap((i) => {
  const u = app.admin.userById(i.userId)
  return u ? [{ userId: u.id, email: u.email, name: u.name, providerEmail: i.email, connectedAt: i.createdAt, lastSignInAt: i.lastSignInAt, otherWayIn: otherWayIn(app, u.id) }] : []
})

// ------------------------------------------------------------------------------------------------ what an administrator sees
const settingsView = (s: ProviderSettings | null) => (s ? { provider: s.provider, issuer: s.issuer, clientId: s.clientId, clientSecret: { set: true } } : null)
export function testView(app: App, t: LastTest | null, c: SsoConnection) {
  if (!t) return null
  const s = c.draft ?? c.live
  return { ok: t.ok, at: t.at, by: { id: t.by, email: app.admin.userById(t.by)?.email ?? null }, current: !!s && t.fingerprint === fingerprintOf(s), counts: testedBy(c, s, t.by),
    reason: t.reason, explanation: isSsoReason(t.reason) ? reasonText(t.reason) : null, providerError: t.detail, reference: t.reference,
    email: t.email, name: t.name, domain: t.domain, verifiedDomain: t.verifiedDomain, vouched: t.vouched, sameAccount: t.sameAccount }
}
export const domainView = (d: SsoDomain) => ({ id: d.id, domain: d.domain, verified: !!d.verifiedAt, verifiedAt: d.verifiedAt, verifiedBy: d.verifiedBy, record: recordOf(d) })

export type StepId = 'provider' | 'domain' | 'test' | 'enable'
/** GET /v1/organizations/<id>/sso. `viewer`: the signed-in administrator (whether their own test counts). */
export function ssoView(app: App, org: Pick<Organization, 'id' | 'slug' | 'name'>, viewer: string | null) {
  const c = app.sso.ofOrganization(org.id)
  const base = app.config.publicUrl.replace(/\/$/, '')
  const domains = c ? app.sso.domains(c.id) : []
  const s = c ? c.draft ?? c.live : null
  const done: Record<StepId, boolean> = {
    provider: !!s, domain: domains.some((d) => d.verifiedAt), test: !!c && !!s && !!c.lastTest?.ok && c.lastTest.fingerprint === fingerprintOf(s), enable: !!c?.enabled && !c.draft,
  }
  const order: StepId[] = ['provider', 'domain', 'test', 'enable']
  const people = c ? peopleOf(app, c) : []
  const emergency = (c?.join.emergency ?? []).map((id) => {
    const u = app.admin.userById(id), problem = emergencyProblem(app, org.id, id)
    return { userId: id, email: u?.email ?? null, name: u?.name ?? null, ready: !problem, problem, explanation: problem ? EMERGENCY_TEXT[problem] : null }
  })
  const warnings = [
    ...(!secretKeyMaterial() ? [{ code: 'secret_key_missing', message: 'This server has no secret key, so it cannot store a client secret', hint: 'Whoever runs the server sets SEPARE_SECRET_KEY and restarts it' }] : []),
    ...(c?.required && !emergency.some((e) => e.ready) ? [{ code: 'no_emergency', message: 'Nobody can sign in without single sign-on', hint: 'If your provider fails, the organization stays closed. Choose an administrator with two-factor authentication' }] : []),
    ...(c?.enabled && !domains.some((d) => d.verifiedAt) ? [{ code: 'no_domain', message: 'No domain is verified, so nobody can sign in with your provider', hint: 'Verify a domain' }] : []),
    ...(c?.enabled && !c.draft && c.lastTest && !c.lastTest.ok && c.lastTest.fingerprint === fingerprintOf(c.live!) ? [{ code: 'test_failed', message: 'The last test failed', hint: 'People may not be able to sign in. Look at what the test says' }] : []),
    ...(s && c?.lastTest?.ok && c.lastTest.vouched === false && c.lastTest.fingerprint === fingerprintOf(s) && emailStatus(app).problem ? [{ code: 'address_unproven', message: 'New people cannot sign in: your provider does not say that an address is verified, and this server cannot send them a link to confirm it', hint: 'Let the provider send the claim email_verified in the ID token, or ask whoever runs the server to set up email sending (Server admin › Email)' }] : []),
  ]
  return {
    organization: { id: org.id, name: org.name }, configured: !!s, enabled: !!c?.enabled, required: !!c?.required,
    live: settingsView(c?.live ?? null), draft: settingsView(c?.draft ?? null),
    redirectUri: redirectUri(app, org.id), startUrl: `${base}/v1/auth/sso/start?organization=${encodeURIComponent(org.slug)}`,
    joining: c?.join.joining ?? 'invited', role: c?.join.role ?? 'member', projects: c?.join.projects ?? [], providerMfa: !!c?.providerMfa, reauthDays: c?.reauthDays ?? REAUTH_DAYS.default,
    reach: c?.reach ?? 'organization', emergency, domains: domains.map(domainView),
    test: c ? testView(app, c.lastTest, c) : null,
    people: { connected: people.length, withoutOtherWay: people.filter((p) => !p.otherWayIn).length },
    steps: order.map((id) => ({ id, done: done[id] })), next: order.find((id) => !done[id]) ?? null,
    requireMissing: c && !c.required ? requireMissing(app, c, viewer ?? '') : [], warnings,
  }
}
/** Server admin › Single sign-on: every connection of the server. */
export function instanceView(app: App) {
  return app.sso.connections().flatMap((c) => {
    const org = app.identity.orgs.get(c.organizationId)
    const s = c.live ?? c.draft
    return org ? [{ id: c.id, organization: { id: org.id, name: org.name, slug: org.slug }, provider: s?.provider ?? null, issuer: s?.issuer ?? null, enabled: c.enabled, required: c.required, reach: c.reach,
      people: app.sso.identities(c.id).length, domains: app.sso.domains(c.id).map(domainView), start: startPath(c) }] : []
  })
}
