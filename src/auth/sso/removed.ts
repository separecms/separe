// TES-582: people who were removed from an organization do not come back by signing in with its provider; they need an
// invitation, or an administrator who adds them again. Only hashes are kept (of the email address and of the identities
// at a provider), so a removal outlives the account without keeping personal data.
//
// Written by the stores that end a membership (src/organizations/store.ts, src/store/sqlite/admin-store.ts) and cleared
// by those that give one, whether or not the organization has single sign-on: it may get it later.
import type { DatabaseSync } from 'node:sqlite'
import { stmt } from '../../store/sqlite/db.ts'
import { nowIso, sha256 } from '../../lib/ids.ts'

const emailKey = (email: string) => sha256(`sso|email|${email.trim().toLowerCase()}`)
const subjectKey = (issuer: string, subject: string) => sha256(`sso|subject|${issuer}|${subject}`)

function keysOf(db: DatabaseSync, userId: string): string[] {
  const u = stmt(db, 'SELECT email FROM users WHERE id = ?').get(userId) as { email: string } | undefined
  const ids = stmt(db, 'SELECT issuer, subject FROM sso_identities WHERE user_id = ?').all(userId) as { issuer: string; subject: string }[]
  return [...(u ? [emailKey(u.email)] : []), ...ids.map((i) => subjectKey(i.issuer, i.subject))]
}

/** The person was taken out of the organization: remember it, and take their connection to its provider with its sessions. */
export function noteRemoved(db: DatabaseSync, organizationId: string, userId: string): void {
  for (const k of keysOf(db, userId)) {
    stmt(db, 'INSERT INTO sso_removed (organization_id, key_hash, removed_at) VALUES (?,?,?) ON CONFLICT (organization_id, key_hash) DO UPDATE SET removed_at = excluded.removed_at').run(organizationId, k, nowIso())
  }
  const own = 'SELECT id FROM sso_connections WHERE organization_id = ?'
  stmt(db, `DELETE FROM sessions WHERE user_id = ? AND sso_connection_id IN (${own})`).run(userId, organizationId)
  stmt(db, `DELETE FROM sso_identities WHERE user_id = ? AND connection_id IN (${own})`).run(userId, organizationId)
}
/** The person was let in again (an invitation, an administrator). */
export function forgetRemoved(db: DatabaseSync, organizationId: string, userId: string): void {
  for (const k of keysOf(db, userId)) stmt(db, 'DELETE FROM sso_removed WHERE organization_id = ? AND key_hash = ?').run(organizationId, k)
}
/** Was the person behind this identity taken out of the organization? */
export function wasRemoved(db: DatabaseSync, organizationId: string, who: { emails: string[]; issuer: string; subject: string }): boolean {
  const row = stmt(db, 'SELECT 1 AS x FROM sso_removed WHERE organization_id = ? AND key_hash = ?')
  return [...who.emails.map(emailKey), subjectKey(who.issuer, who.subject)].some((k) => !!row.get(organizationId, k))
}
/** Drop the rows of one identity (it joined again under another account). */
export function forgetIdentity(db: DatabaseSync, organizationId: string, who: { emails: string[]; issuer: string; subject: string }): void {
  for (const k of [...who.emails.map(emailKey), subjectKey(who.issuer, who.subject)]) stmt(db, 'DELETE FROM sso_removed WHERE organization_id = ? AND key_hash = ?').run(organizationId, k)
}
