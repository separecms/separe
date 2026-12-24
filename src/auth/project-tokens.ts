// TES-673: the rules of a new project token that do not depend on who asks, the one way: POST /v1/projects/:pid/tokens
// and `separe-server tokens create --project` check the same input, write the same activity entry and tell the
// project's owners and admins about an admin token. What depends on the caller (their own permissions, dataset and
// type scopes, the step-up, the notice to their session) stays in the route.
import type { App } from '../server/context.ts'
import type { ActivityInput } from '../activity/log.ts'
import type { ApiToken, Permission, TokenRole, User, WriteScope } from '../store/types.ts'
import { PERMISSIONS, TOKEN_ROLES } from '../store/types.ts'
import { assertNoIdentity, assertWriteScopeAvailable, parseWriteScope } from './write-scope.ts' // TES-583
import { SepareError, badRequest } from '../lib/errors.ts'
import { ROLE_PERMISSIONS, tokenRolePermissions } from './permissions.ts'
import { adminCapableProjectToken, noticeAdminCredential } from './credential-power.ts'

/** WS-S (TES-211): datasets must be a list of existing names (null or empty: every dataset). */
export function checkTokenDatasets(app: App, projectId: string, datasets: unknown): string[] | null {
  if (datasets === undefined || datasets === null) return null
  if (!Array.isArray(datasets) || datasets.some((d) => typeof d !== 'string')) throw badRequest('datasets must be an array of dataset names or null')
  if (!datasets.length) return null
  const known = new Set(app.admin.datasets(projectId).map((d) => d.name))
  const unknown = datasets.filter((d) => !known.has(d))
  if (unknown.length) throw badRequest(`Unknown dataset(s): ${unknown.join(', ')}`, { datasets: [...known] })
  return [...new Set(datasets as string[])]
}

/** TES-583: the write limit of a project token, new or changed: one that fits its permissions, and nobody is identity(). */
export function checkTokenWriteScope(value: unknown, permissions: Permission[]): WriteScope | null {
  const scope = parseWriteScope(value)
  assertWriteScopeAvailable(scope, permissions)
  assertNoIdentity(scope, 'an API token')
  return scope
}

/**
 * The role or permission list, the datasets and the write limit of a new token. 0.17 (WS-C): a token carries a role (viewer,
 * contributor, editor, developer, admin), like a Sanity robot token; `permissions` is the advanced layer: a custom
 * list (stored as the matching role when it equals one). Neither: the viewer role.
 */
export function checkProjectToken(app: App, projectId: string, b: { role?: unknown; permissions?: unknown; datasets?: unknown; writeScope?: unknown }): { role?: TokenRole; perms: Permission[]; datasets: string[] | null; writeScope: WriteScope | null } {
  if (b.role !== undefined && b.permissions !== undefined) throw new SepareError(400, 'bad_request', 'Send either role or permissions, not both', { hint: `role is one of ${TOKEN_ROLES.join(', ')}; permissions is a custom list for special tokens (e.g. ["content:create"] for forms)` })
  if (b.role !== undefined && !TOKEN_ROLES.includes(b.role as TokenRole)) throw new SepareError(400, 'unknown_role', `Unknown token role "${String(b.role)}"`, { details: { allowed: TOKEN_ROLES }, hint: `Use one of ${TOKEN_ROLES.join(', ')}, or a custom permissions list` })
  const role = b.role as TokenRole | undefined
  const perms = (role ? tokenRolePermissions(role) : b.permissions ?? ROLE_PERMISSIONS.viewer) as Permission[]
  if (!Array.isArray(perms) || !perms.length) throw badRequest('permissions must be a non-empty array', { allowed: PERMISSIONS })
  for (const p of perms) if (!PERMISSIONS.includes(p)) throw badRequest(`Unknown permission ${p}`, { allowed: PERMISSIONS })
  return { ...(role ? { role } : {}), perms, datasets: checkTokenDatasets(app, projectId, b.datasets), writeScope: checkTokenWriteScope(b.writeScope, perms) }
}

/** WS-S (TES-211): a scoped admin token would be project-wide anyway, so it is refused. */
export function assertAdminProjectWide(perms: Permission[], datasets: string[] | null) {
  if (datasets && perms.includes('admin')) throw new SepareError(400, 'bad_request', 'admin is project-wide and cannot be limited to datasets', { hint: 'Use another role, or drop "datasets"' })
}

/**
 * After the token is stored: the `token.created` activity entry and, for a token with admin (TES-596), the security
 * notice to the project's owners and admins (`by`: the person who created it, null for the CLI; `told`: an address
 * that heard about it already). The promise settles when the notices were handed to the mail transport: a route does
 * not wait for it, the CLI does (its process ends right after).
 */
export function announceProjectToken(app: App, o: { projectId: string; token: ApiToken; actor: ActivityInput['actor']; by: User | null; told?: string }): Promise<void> {
  const t = o.token
  app.activity.record({ action: 'token.created', projectId: o.projectId, actor: o.actor, target: { type: 'token', id: t.id }, details: { label: t.label, prefix: t.prefix, permissions: t.permissions, datasets: t.datasets, ...(t.writeScope ? { writeScope: t.writeScope } : {}) } })
  return !adminCapableProjectToken(t.permissions) ? Promise.resolve() : noticeAdminCredential(app, o.by, `the admin API token "${t.label}" in ${app.project(o.projectId).name}`, { projects: [o.projectId] }, o.told)
}
