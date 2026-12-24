// TES-582: single sign-on, the rows (152_single_sign_on.sql): the connection of an organization, its domains, whose
// identity belongs to which account, sign-ins on their way and links that wait for a confirmation. No rule lives here:
// settings.ts decides what may be saved, sign-in.ts whose account an identity is, reach.ts what a session opens.
import type { DatabaseSync } from 'node:sqlite'
import { stmt, tx } from '../../store/sqlite/db.ts'
import { readCache } from '../../store/read-cache.ts'
import { newId, nowIso, randomSecret, sha256 } from '../../lib/ids.ts'

type Row = Record<string, any>

export const PROVIDERS = ['google', 'entra', 'okta', 'other'] as const
export type Provider = (typeof PROVIDERS)[number]
/** What a sign-in needs from the provider. `clientSecret` is sealed (src/lib/secrets.ts) and never leaves the server. */
export interface ProviderSettings { provider: Provider; issuer: string; clientId: string; clientSecret: string }
export type JoinRole = 'member' | 'developer'
export interface JoinSettings {
  /** open: whoever the provider signs in joins; invited: only people with an invitation */
  joining: 'open' | 'invited'
  role: JoinRole
  /** roles in projects of the organization that new people get, too */
  projects: { projectId: string; role: string }[]
  /** administrators who may still sign in the old way while single sign-on is required */
  emergency: string[]
}
/** What a test sign-in answered. `fingerprint` names the settings it used. */
export interface LastTest { fingerprint: string; ok: boolean; at: string; by: string; reason: string | null; detail: string | null; reference: string | null; email: string | null; name: string | null; domain: string | null; verifiedDomain: boolean; /** the provider vouches for the address (false: a first sign-in is confirmed by email) */ vouched: boolean | null; sameAccount: boolean }
export type Reach = 'organization' | 'server'

export interface SsoConnection {
  id: string; organizationId: string
  live: ProviderSettings | null; draft: ProviderSettings | null
  join: JoinSettings
  enabled: boolean; required: boolean; providerMfa: boolean
  reauthDays: number; reach: Reach
  lastTest: LastTest | null
  createdAt: string; updatedAt: string
}
export interface SsoDomain { id: string; connectionId: string; domain: string; token: string; verifiedAt: string | null; verifiedBy: 'dns' | 'admin' | null; createdAt: string }
export interface SsoIdentity { id: string; connectionId: string; issuer: string; subject: string; userId: string; email: string; createdAt: string; lastSignInAt: string | null }
export interface SsoAttempt {
  id: string; purpose: 'sign_in' | 'test'; connectionId: string; browserHash: string; nonce: string; verifier: string; fingerprint: string
  returnTo: string | null; remember: boolean; userId: string | null; sessionHash: string | null; createdAt: string; expiresAt: string; usedAt: string | null
}
/** `sign_in`: the browser has the ticket and `userId` signs in the old way; `mail`: the ticket was mailed to `email`. */
export type LinkKind = 'sign_in' | 'mail'
export interface SsoLink {
  /** the settings of the provider the identity came from (fingerprintOf) */
  fingerprint: string; id: string; kind: LinkKind; connectionId: string; browserHash: string; issuer: string; subject: string; email: string; userId: string | null; name: string | null; remember: boolean; returnTo: string | null; createdAt: string; expiresAt: string; usedAt: string | null }

export const ATTEMPT_TTL_MS = 10 * 60e3
export const LINK_TTL_MS = 10 * 60e3
/** A mail may take a while. */
export const MAIL_TTL_MS = 15 * 60e3
export const REAUTH_DAYS = { default: 30, min: 1, max: 90 } as const

const parse = <T>(v: unknown): T | null => { try { return typeof v === 'string' && v ? JSON.parse(v) as T : null } catch { return null } }
export const joinDefaults: JoinSettings = { joining: 'invited', role: 'member', projects: [], emergency: [] }
const toConnection = (r: Row): SsoConnection => ({
  id: r.id, organizationId: r.organization_id, live: parse<ProviderSettings>(r.live), draft: parse<ProviderSettings>(r.draft),
  join: { ...joinDefaults, ...parse<Partial<JoinSettings>>(r.settings) },
  enabled: !!r.enabled, required: !!r.required, providerMfa: !!r.provider_mfa, reauthDays: Number(r.reauth_days), reach: r.reach === 'server' ? 'server' : 'organization',
  lastTest: parse<LastTest>(r.last_test), createdAt: r.created_at, updatedAt: r.updated_at,
})
const toDomain = (r: Row): SsoDomain => ({ id: r.id, connectionId: r.connection_id, domain: r.domain, token: r.token, verifiedAt: r.verified_at ?? null, verifiedBy: r.verified_by ?? null, createdAt: r.created_at })
const toIdentity = (r: Row): SsoIdentity => ({ id: r.id, connectionId: r.connection_id, issuer: r.issuer, subject: r.subject, userId: r.user_id, email: r.email, createdAt: r.created_at, lastSignInAt: r.last_sign_in_at ?? null })

/** Which settings a test proved: any change of provider, issuer, client or secret gives another one. */
export const fingerprintOf = (s: ProviderSettings): string => sha256(JSON.stringify([s.provider, s.issuer, s.clientId, s.clientSecret]))

export class SsoStore {
  db: DatabaseSync
  constructor(db: DatabaseSync) { this.db = db }
  #get(sql: string, ...p: any[]): Row | undefined { return stmt(this.db, sql).get(...p) as Row | undefined }
  #all(sql: string, ...p: any[]): Row[] { return stmt(this.db, sql).all(...p) as Row[] }
  #run(sql: string, ...p: any[]) { return stmt(this.db, sql).run(...p) }

  // ---------------------------------------------------------------- connections (cached: read for every session)
  connections(): readonly SsoConnection[] {
    return readCache(this.db).get('sso:connections', () => this.#all('SELECT * FROM sso_connections ORDER BY created_at').map(toConnection))
  }
  byId(id: string): SsoConnection | undefined { return this.connections().find((c) => c.id === id) }
  ofOrganization(organizationId: string): SsoConnection | undefined { return this.connections().find((c) => c.organizationId === organizationId) }
  create(organizationId: string): SsoConnection {
    const id = newId('sso'); const now = nowIso()
    this.#run('INSERT INTO sso_connections (id,organization_id,settings,reauth_days,created_at,updated_at) VALUES (?,?,?,?,?,?)', id, organizationId, JSON.stringify(joinDefaults), REAUTH_DAYS.default, now, now)
    return this.byId(id)!
  }
  update(id: string, p: Partial<Pick<SsoConnection, 'live' | 'draft' | 'join' | 'enabled' | 'required' | 'providerMfa' | 'reauthDays' | 'reach' | 'lastTest'>>): void {
    const set: string[] = []; const args: any[] = []
    const put = (col: string, v: unknown) => { set.push(`${col} = ?`); args.push(v) }
    const json = (v: unknown) => (v ? JSON.stringify(v) : null)
    if ('live' in p) put('live', json(p.live))
    if ('draft' in p) put('draft', json(p.draft))
    if (p.join) put('settings', JSON.stringify(p.join))
    if (p.enabled !== undefined) put('enabled', p.enabled ? 1 : 0)
    if (p.required !== undefined) put('required', p.required ? 1 : 0)
    if (p.providerMfa !== undefined) put('provider_mfa', p.providerMfa ? 1 : 0)
    if (p.reauthDays !== undefined) put('reauth_days', p.reauthDays)
    if (p.reach !== undefined) put('reach', p.reach)
    if ('lastTest' in p) put('last_test', json(p.lastTest))
    put('updated_at', nowIso())
    this.#run(`UPDATE sso_connections SET ${set.join(', ')} WHERE id = ?`, ...args, id)
  }
  remove(id: string): void { tx(this.db, () => { this.endSessions(id); this.#run('DELETE FROM sso_connections WHERE id = ?', id) }) }
  /** End the sessions a connection made (all, or one person's). */
  endSessions(connectionId: string, userId?: string): number {
    return Number((userId ? this.#run('DELETE FROM sessions WHERE sso_connection_id = ? AND user_id = ?', connectionId, userId) : this.#run('DELETE FROM sessions WHERE sso_connection_id = ?', connectionId)).changes)
  }

  // ---------------------------------------------------------------- domains (cached)
  allDomains(): readonly SsoDomain[] { return readCache(this.db).get('sso:domains', () => this.#all('SELECT * FROM sso_domains ORDER BY created_at, domain').map(toDomain)) }
  domains(connectionId: string): SsoDomain[] { return this.allDomains().filter((d) => d.connectionId === connectionId) }
  verifiedDomain(domain: string): SsoDomain | undefined { return this.allDomains().find((d) => d.verifiedAt && d.domain === domain) }
  addDomain(connectionId: string, domain: string): SsoDomain {
    const id = newId('sdo')
    this.#run('INSERT INTO sso_domains (id,connection_id,domain,token,created_at) VALUES (?,?,?,?,?)', id, connectionId, domain, randomSecret(24), nowIso())
    return this.allDomains().find((d) => d.id === id)!
  }
  /** False when another organization's domain was verified first (the unique index decides). */
  verifyDomain(id: string, by: 'dns' | 'admin'): boolean {
    const d = this.allDomains().find((x) => x.id === id)
    if (!d || this.verifiedDomain(d.domain)) return !!d?.verifiedAt
    try { return Number(this.#run('UPDATE sso_domains SET verified_at = ?, verified_by = ? WHERE id = ? AND verified_at IS NULL', nowIso(), by, id).changes) === 1 } catch (e) {
      if (this.verifiedDomain(d.domain)) return false
      throw e
    }
  }
  removeDomain(id: string): void { this.#run('DELETE FROM sso_domains WHERE id = ?', id) }

  // ---------------------------------------------------------------- identities (cached per person)
  identity(connectionId: string, issuer: string, subject: string): SsoIdentity | undefined {
    const r = this.#get('SELECT * FROM sso_identities WHERE connection_id = ? AND issuer = ? AND subject = ?', connectionId, issuer, subject)
    return r && toIdentity(r)
  }
  identitiesOf(userId: string): readonly SsoIdentity[] {
    return readCache(this.db).get(`sso:identities:${userId}`, () => this.#all('SELECT * FROM sso_identities WHERE user_id = ? ORDER BY created_at', userId).map(toIdentity))
  }
  identityIn(connectionId: string, userId: string): SsoIdentity | undefined { return this.identitiesOf(userId).find((i) => i.connectionId === connectionId) }
  identities(connectionId: string): SsoIdentity[] { return this.#all('SELECT * FROM sso_identities WHERE connection_id = ? ORDER BY email', connectionId).map(toIdentity) }
  link(i: { connectionId: string; issuer: string; subject: string; userId: string; email: string }): void {
    this.#run('INSERT INTO sso_identities (id,connection_id,issuer,subject,user_id,email,created_at) VALUES (?,?,?,?,?,?,?)', newId('sid'), i.connectionId, i.issuer, i.subject, i.userId, i.email, nowIso())
  }
  /** The address the provider names now (shown to people, never used to find the account). */
  addressOf(id: string, email: string): void { this.#run('UPDATE sso_identities SET email = ? WHERE id = ? AND email <> ?', email, id, email) }
  /** A finished sign-in (after the second factor, when there is one): their agents work until this is too long ago. */
  signedIn(connectionId: string, userId: string): void { this.#run('UPDATE sso_identities SET last_sign_in_at = ? WHERE connection_id = ? AND user_id = ?', nowIso(), connectionId, userId) }
  /** Take a person's identity away, with the sessions it made. */
  unlink(connectionId: string, userId: string): boolean {
    return tx(this.db, () => { this.endSessions(connectionId, userId); return Number(this.#run('DELETE FROM sso_identities WHERE connection_id = ? AND user_id = ?', connectionId, userId).changes) > 0 })
  }
  dropIdentities(connectionId: string): void { this.#run('DELETE FROM sso_identities WHERE connection_id = ?', connectionId) }

  // ---------------------------------------------------------------- sign-ins on their way
  /** Returns the state (sent to the provider once, kept as a hash). `verifier` is sealed by the caller. */
  addAttempt(a: { purpose: 'sign_in' | 'test'; connectionId: string; state: string; browser: string; nonce: string; verifier: string; fingerprint: string; returnTo: string | null; remember: boolean; userId?: string | null; sessionHash?: string | null; ipHash: string }): void {
    const now = Date.now()
    this.#run(`INSERT INTO sso_sign_ins (id,purpose,connection_id,state_hash,browser_hash,nonce,verifier,fingerprint,return_to,remember,user_id,session_hash,ip_hash,created_at,expires_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      newId('ssa'), a.purpose, a.connectionId, sha256(a.state), sha256(a.browser), a.nonce, a.verifier, a.fingerprint, a.returnTo, a.remember ? 1 : 0, a.userId ?? null, a.sessionHash ?? null, a.ipHash, new Date(now).toISOString(), new Date(now + ATTEMPT_TTL_MS).toISOString())
  }
  attempt(state: string): SsoAttempt | undefined {
    const r = this.#get('SELECT * FROM sso_sign_ins WHERE state_hash = ?', sha256(state))
    return r && { id: r.id, purpose: r.purpose, connectionId: r.connection_id, browserHash: r.browser_hash, nonce: r.nonce, verifier: r.verifier, fingerprint: r.fingerprint, returnTo: r.return_to ?? null, remember: !!r.remember,
      userId: r.user_id ?? null, sessionHash: r.session_hash ?? null, createdAt: r.created_at, expiresAt: r.expires_at, usedAt: r.used_at ?? null }
  }
  /** Use an attempt up; false when somebody was faster. */
  useAttempt(id: string): boolean { return Number(this.#run('UPDATE sso_sign_ins SET used_at = ? WHERE id = ? AND used_at IS NULL', nowIso(), id).changes) === 1 }
  /** Seconds until this network may start another sign-in, 0 for now. */
  attemptWait(ipHash: string, windows: readonly { limit: number; windowMs: number }[], now = Date.now()): number {
    let wait = 0
    for (const w of windows) {
      const rows = this.#all('SELECT created_at FROM sso_sign_ins WHERE ip_hash = ? AND created_at > ? ORDER BY created_at DESC LIMIT ?', ipHash, new Date(now - w.windowMs).toISOString(), w.limit)
      if (rows.length >= w.limit) wait = Math.max(wait, Math.max(1, Math.ceil((Date.parse(rows[w.limit - 1].created_at) + w.windowMs - now) / 1000)))
    }
    return wait
  }

  // ---------------------------------------------------------------- identities that wait for a proof
  /** Returns the ticket (kept as a hash). */
  addLink(l: { kind: LinkKind; connectionId: string; fingerprint: string; browser: string; issuer: string; subject: string; email: string; userId: string | null; name: string | null; remember: boolean; returnTo: string | null }): string {
    const ticket = randomSecret(32); const now = Date.now()
    this.#run('INSERT INTO sso_links (id,kind,connection_id,fingerprint,token_hash,browser_hash,issuer,subject,email,user_id,name,remember,return_to,created_at,expires_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      newId('ssl'), l.kind, l.connectionId, l.fingerprint, sha256(ticket), sha256(l.browser), l.issuer, l.subject, l.email, l.userId, l.name, l.remember ? 1 : 0, l.returnTo, new Date(now).toISOString(), new Date(now + (l.kind === 'mail' ? MAIL_TTL_MS : LINK_TTL_MS)).toISOString())
    return ticket
  }
  linkByTicket(ticket: string): SsoLink | undefined {
    const r = this.#get('SELECT * FROM sso_links WHERE token_hash = ?', sha256(ticket))
    return r && { id: r.id, kind: r.kind, connectionId: r.connection_id, fingerprint: r.fingerprint, browserHash: r.browser_hash, issuer: r.issuer, subject: r.subject, email: r.email, userId: r.user_id ?? null, name: r.name ?? null, remember: !!r.remember, returnTo: r.return_to ?? null, createdAt: r.created_at, expiresAt: r.expires_at, usedAt: r.used_at ?? null }
  }
  useLink(id: string): boolean { return Number(this.#run('UPDATE sso_links SET used_at = ? WHERE id = ? AND used_at IS NULL', nowIso(), id).changes) === 1 }

  /** Were as many links mailed to this address, or for this person of the provider, as the limits allow? */
  mailsSpent(l: { connectionId: string; issuer: string; subject: string; email: string }, limits: Record<'address' | 'person', readonly { limit: number; windowMs: number }[]>, now = Date.now()): boolean {
    const spent = (windows: readonly { limit: number; windowMs: number }[], where: string, ...args: string[]) => windows.some((w) =>
      Number(this.#get(`SELECT COUNT(*) AS n FROM sso_links WHERE kind = 'mail' AND created_at > ? AND ${where}`, new Date(now - w.windowMs).toISOString(), ...args)!.n) >= w.limit)
    return spent(limits.address, 'email = ?', l.email) || spent(limits.person, 'connection_id = ? AND issuer = ? AND subject = ?', l.connectionId, l.issuer, l.subject)
  }

  /** Delete sign-ins and links past the longest rate window (hourly, with the session cleanup). */
  prune(now = Date.now()): number {
    const cut = new Date(now - 25 * 3600e3).toISOString()
    return Number(this.#run('DELETE FROM sso_sign_ins WHERE created_at < ?', cut).changes) + Number(this.#run('DELETE FROM sso_links WHERE created_at < ?', cut).changes)
  }
}
