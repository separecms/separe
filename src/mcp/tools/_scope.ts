// TES-517: one tool with a `scope` argument instead of project / organization / instance twins (settings, firewall,
// tokens, test_ai, user roles). A scoped tool is a project tool: it acts in the project by default, and with
// scope "instance" or "organization" it runs the instance or organization route as the credential's instance or
// organization principal, so the route's own checks decide. Each scoped tool also exists without a project (a global
// tool marked `scoped`): a credential that reaches no project (a fresh server, an organization token of an empty
// organization, an `ops` instance token) lists and calls that one, where the scope defaults to "instance" or
// "organization"; and a credential with several projects calls it when the call names no project and its scope is
// "instance" or "organization" (src/mcp/server.ts runTool), so instance settings never need a project argument.
import { registerToolProvider, registerGlobalToolProvider, type Tool, type GlobalTool } from '../registry.ts'
import type { App } from '../../server/context.ts'
import type { Access, Principal } from '../../auth/permissions.ts'
import type { Project } from '../../store/types.ts'
import type { Ctx } from '../../content/service.ts'
import { opsPrincipalOf, type McpCredential } from '../credential.ts'
import { organizationsOf } from '../../server/routes/organizations.ts'
import { SepareError } from '../../lib/errors.ts'

export type Scope = 'project' | 'organization' | 'instance'
/** Where a scoped tool runs: always the app; the project and its access unless the credential reaches no project. */
export interface ScopeEnv { app: App; credential?: McpCredential; project?: Project; access?: Access
  /** TES-830: the call's content context (its dataset) when it runs in a project. */
  ctx?: Ctx }
export interface ScopedTool extends Omit<Tool, 'run'> { run: (args: any, env: ScopeEnv) => unknown | Promise<unknown> }

/** The `scope` argument: the scopes the tool knows, the project first (the default while the credential has one). */
export const scopeProp = (scopes: readonly Scope[], what: string) => ({
  type: 'string', enum: [...scopes],
  description: `${what}: ${scopes.join(' | ')} (default ${scopes[0]}${scopes.includes('instance') ? '; instance needs an instance admin\'s personal agent token' : ''})`,
})
export const organizationIdProp = { type: 'string', description: 'Organization id for scope "organization" (list_organizations); default: the project\'s organization, or the credential\'s only one' }

/** The scope of a call: the argument, else the project, else (no project) the instance or the organization. */
export function scopeOf(env: ScopeEnv, a: { scope?: unknown }, scopes: readonly Scope[] = ['project', 'organization', 'instance']): Scope {
  const s = a.scope === undefined || a.scope === null || a.scope === '' ? undefined : String(a.scope)
  if (s !== undefined) {
    if (!(scopes as readonly string[]).includes(s)) throw new SepareError(400, 'bad_request', `scope must be ${scopes.join(', ')}`, { details: { scope: s, scopes } })
    return s as Scope
  }
  if (env.project && scopes.includes('project')) return 'project'
  if (scopes.includes('instance') && (env.credential?.instancePrincipal() || (env.credential && opsPrincipalOf(env.credential)))) return 'instance'
  return scopes.includes('organization') ? 'organization' : scopes[0]
}

const noInstance = () => new SepareError(403, 'forbidden', 'The instance scope needs a personal agent token of an instance admin (with admin permission and no organization scope)', { details: { required: 'instance:admin' }, hint: 'Create one under Account → Connections, or ask an instance admin' })
const noOrganization = () => new SepareError(403, 'forbidden', 'The organization scope needs an organization token or a personal agent token', { details: { required: 'organization' }, hint: 'Project tokens act in their project only; call_api reaches the project routes' })
const noProject = () => new SepareError(400, 'project_required', 'This credential reaches no project: the project scope is not available', { hint: 'Pass scope "instance" or "organization", or create a project first (create_project)' })

/** The project of a project-scoped call. */
export function projectOf(env: ScopeEnv): { project: Project; access: Access } {
  if (!env.project || !env.access) throw noProject()
  return { project: env.project, access: env.access }
}
/** A signed-in instance admin calling without an agent credential (the Studio catalog, embedders). */
const adminUser = (env: ScopeEnv): Principal | null => {
  const p = env.access?.principal
  return p?.kind === 'user' && p.user.isInstanceAdmin ? p : null
}
/** The principal of an instance-scoped call; `read` also accepts an `ops` instance token (status reads). */
export function instanceAs(env: ScopeEnv, read = false): Principal {
  const p = env.credential?.instancePrincipal() ?? (read && env.credential ? opsPrincipalOf(env.credential) : null) ?? adminUser(env)
  if (!p) throw noInstance()
  return p
}
/** The instance principal when the credential has one, else the caller in the project (routes with instance-only fields). */
export const adminAs = (env: ScopeEnv): Principal => env.credential?.instancePrincipal() ?? projectOf(env).access.principal
/** The principal of an organization-scoped call. */
export function organizationAs(env: ScopeEnv): Principal {
  const p = env.credential?.organizationPrincipal() ?? env.credential?.instancePrincipal() ?? (env.access?.principal.kind === 'user' ? env.access.principal : null)
  if (!p) throw noOrganization()
  return p
}
/** The organization of an organization-scoped call: the argument, the project's, the credential's, or the only one it sees. */
export function organizationIdOf(env: ScopeEnv, a: { organizationId?: unknown }): string {
  if (typeof a.organizationId === 'string' && a.organizationId) return a.organizationId
  if (env.project) return env.project.organizationId
  if (env.credential?.organizationId) return env.credential.organizationId
  const list = organizationsOf(env.app, organizationAs(env))
  if (list.length === 1) return list[0].organization.id
  throw new SepareError(400, 'organization_required', 'Name the organization: this credential can see several', { details: { organizations: list.map((o) => ({ id: o.organization.id, name: o.organization.name })) }, hint: 'Pass "organizationId" (list_organizations lists them)' })
}

/**
 * Register scoped tools: as project tools, and as global tools for credentials that reach no project. `build` runs per
 * request; it returns the tools for the environment (leave out project-only tools when `env.project` is missing).
 */
export function registerScopedTools(build: (env: ScopeEnv) => ScopedTool[]) {
  registerToolProvider((tc): Tool[] => {
    const env: ScopeEnv = { app: tc.app, credential: tc.credential, project: tc.project, access: tc.access }
    return build(env).map((t) => ({ ...t, run: (a, ctx) => t.run(a, ctx ? { ...env, ctx } : env) }))
  })
  registerGlobalToolProvider(({ app, credential, catalog }): GlobalTool[] => {
    if (catalog) return []
    const env: ScopeEnv = { app, credential }
    return build(env).map((t) => ({ ...t, scoped: true, run: (a) => t.run(a, env) }))
  })
}
