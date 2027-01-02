// TES-976: the project tokens an organization token, a personal agent token or a connected app created. A token records who created it
// (`origin`) and lives on when its creator is revoked: whoever revokes the creator reads which ones are left (a dry run
// of the DELETE) and can revoke them with it (`?derived=true`). Agents create no tokens themselves; what is found here is
// the run-as credential of an automation an agent enabled, and tokens from before that was so.
import type { Context } from 'hono'
import type { App } from '../server/context.ts'
import type { ApiToken } from '../store/types.ts'
import { can, type Principal } from './permissions.ts'
import { automations } from '../automations/service.ts'
import { badRequest } from '../lib/errors.ts'

/** What a revocation answers about one derived token. */
export interface DerivedToken {
  id: string; label: string; prefix: string; project: { id: string; name: string }; role: string | null; createdAt: string; lastUsedAt: string | null
  /** Enabled automations that run as it: their runs fail without it, until someone enables them again. */
  automations: { id: string; title: string }[]
}
export interface DerivedTokens {
  /** The ones the caller may revoke: in projects where they are an admin. */
  derivedTokens: DerivedToken[]
  /** How many more there are, in projects the caller does not administer. */
  otherDerivedTokens: number
}

/** Every live project token that came from the credential: the ones it created, and the ones those created. */
function cameFrom(app: App, credentialId: string): ApiToken[] {
  const found = new Map<string, ApiToken>()
  for (const queue = [credentialId]; queue.length;) {
    for (const t of app.admin.tokensCreatedBy(queue.shift()!)) if (!found.has(t.id)) { found.set(t.id, t); queue.push(t.id) }
  }
  return [...found.values()]
}

/** What was revoked: `id` is the credential itself (for an app the token behind its grant), which is what a derived token's origin names. */
export interface RevokedCredential { type: 'organization_token' | 'agent_token' | 'oauth_grant'; id: string; label: string }

/**
 * The derived tokens of a credential as `caller` may see and revoke them (the rule of DELETE /v1/projects/:pid/tokens/:id).
 * `within`: only those in projects of this organization, for a credential that loses its part there and lives on elsewhere.
 */
export function derivedTokens(app: App, caller: Principal, credentialId: string, within?: string): DerivedTokens {
  const all = cameFrom(app, credentialId).filter((t) => !within || app.identity.orgs.ofProject(t.projectId) === within)
  const mine = all.filter((t) => can(app.identity.access(caller, t.projectId), 'admin'))
  const running = mine.length ? automations(app).store.enabledWithRunAs() : []
  return {
    derivedTokens: mine.map((t) => ({
      id: t.id, label: t.label, prefix: t.prefix, project: { id: t.projectId, name: app.project(t.projectId).name }, role: t.role ?? null, createdAt: t.createdAt, lastUsedAt: t.lastUsedAt ?? null,
      automations: running.filter((a) => a.projectId === t.projectId && a.runAs === t.id).map((a) => ({ id: a.id, title: a.title })),
    })),
    otherDerivedTokens: all.length - mine.length,
  }
}

/** `?dryRun=true` and `?derived=true` of a revocation. */
export function revocationOptions(c: Context): { dryRun: boolean; derived: boolean } {
  const flag = (name: string) => {
    const v = c.req.query(name)
    if (v !== undefined && v !== 'true' && v !== 'false') throw badRequest(`${name} must be true or false`)
    return v === 'true'
  }
  return { dryRun: flag('dryRun'), derived: flag('derived') }
}

/** Revoke the derived tokens the caller may revoke, each with its own entry in its project's activity log. Call it before the credential itself is revoked: a failure leaves that to try again. */
export function revokeDerivedTokens(app: App, caller: Principal, credential: RevokedCredential, within?: string): DerivedTokens {
  const found = derivedTokens(app, caller, credential.id, within)
  for (const t of found.derivedTokens) {
    app.admin.deleteToken(t.project.id, t.id)
    app.activity.record({ action: 'token.deleted', projectId: t.project.id, actor: caller, target: { type: 'token', id: t.id }, details: { label: t.label, prefix: t.prefix, revokedWith: credential } })
  }
  return found
}
