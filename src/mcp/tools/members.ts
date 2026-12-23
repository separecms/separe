// feat/org-roles: members, roles and invitations for agents. FAM-9 (0.121): one set of scoped tools for the project
// (default) and its organization (scope "organization"): list_members and list_roles. TES-856: changing members,
// invitations and roles is Studio only (src/auth/agent-boundaries.ts). They call the HTTP routes in-process
// (src/server/routes/identity.ts, organizations.ts), so the same read rules apply. Instance users: call_api GET /v1/instance/users.
import { ANN, toolHelpers } from '../registry.ts'
import { callApi } from '../dispatch.ts'
import { SepareError } from '../../lib/errors.ts'
import { enc, str, pagingProps, pagingQuery } from './_api.ts'
import { registerScopedTools, scopeOf, scopeProp, organizationIdProp, projectOf, organizationAs, organizationIdOf, type ScopeEnv, type ScopedTool } from './_scope.ts'
import type { Principal } from '../../auth/permissions.ts'

/** Invite links are bearer secrets: agents never get them (a person copies the link in the Studio). */
function withoutInviteLinks(x: unknown): unknown {
  if (Array.isArray(x)) return x.map(withoutInviteLinks)
  if (!x || typeof x !== 'object') return x
  const { inviteUrl, ...rest } = x as Record<string, unknown>
  const inner = Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, withoutInviteLinks(v)]))
  return inviteUrl ? { ...inner, note: 'Invite links are not shown to agents; an admin can copy the link in the Studio.' } : inner
}

const ROLE_HELP = 'A built-in role (owner, admin, developer, editor, contributor, viewer), a custom role of the project (rol_… or its name) or a role of its organization (orl_… or its name); list_roles lists them.'
const SCOPES = ['project', 'organization'] as const
const scope = scopeProp(SCOPES, 'project: this project\'s members and roles; organization: its organization\'s (administrators)')
type Obj = Record<string, any>

/** Where a call runs: the route base and the principal, by scope. */
function baseOf(env: ScopeEnv, a: Obj): { org: boolean; base: string; as: Principal } {
  if (scopeOf(env, a, SCOPES) === 'organization') return { org: true, base: `/v1/organizations/${enc(organizationIdOf(env, a))}`, as: organizationAs(env) }
  const { project, access } = projectOf(env)
  if (a.organizationId !== undefined) throw new SepareError(400, 'invalid_arguments', 'organizationId goes with scope "organization"', { hint: 'Pass scope: "organization", or leave organizationId out for the project' })
  return { org: false, base: `/v1/projects/${project.id}`, as: access.principal }
}
const policy = (readOnly: (a: Obj) => boolean) => (a: Obj) => ({ group: a.scope === 'organization' ? 'organizations' : 'admin.members', readOnly: readOnly(a) })

registerScopedTools((env): ScopedTool[] => [
  {
    name: 'list_members', toolset: 'admin', title: 'List members', group: 'admin.members', perm: 'admin', annotations: { title: 'List members', ...ANN.read }, policyFor: policy(() => true),
    description: 'The members: user id, email, name (names: the parts, when set), role (the built-in role; "viewer" is the fallback of a custom role), roleId and roleName (a custom role), roleSource, two-factor, when they joined, and with the profiles module on profilePublic (public on the websites). ' +
      'scope "organization": the organization\'s members with their organization role and projects, and its pending invitations (administrators see everyone). leaves: what one member would leave (plans, documents, automations). Changing members is Studio only. Paged (pageSize default 100).',
    inputSchema: toolHelpers.obj({ scope, organizationId: organizationIdProp, ...pagingProps(['name', 'email', 'role', 'joined', 'profile'], 100),
      role: str(`Only members with this role (total counts them). ${ROLE_HELP} A built-in role matches members without a custom role.`), q: str('Name or email contains'),
      profile: { type: 'string', enum: ['public', 'private'], description: 'This project, the profiles module on: only members whose profile is public (or not) on the websites' },
      leaves: str('User id: what they would leave in the project') }),
    run: (a) => {
      const b = baseOf(env, a)
      if (a.leaves !== undefined) {
        if (b.org) throw new SepareError(400, 'invalid_arguments', 'leaves goes with the project\'s members', { hint: 'Leave out scope: "organization"' })
        return callApi(env.app, b.as, { method: 'GET', path: `${b.base}/hand-over`, query: { users: String(a.leaves) } })
      }
      if (b.org && a.profile !== undefined) throw new SepareError(400, 'invalid_arguments', 'profile goes with the project\'s members', { hint: 'Leave out scope: "organization" to filter a project\'s members by profile' })
      return callApi(env.app, b.as, { method: 'GET', path: `${b.base}/members`, query: { ...pagingQuery(a), ...(a.role ? { role: a.role } : {}), ...(a.q ? { q: a.q } : {}), ...(a.profile ? { profile: a.profile } : {}) } }).then(withoutInviteLinks)
    },
  },
  {
    name: 'list_roles', toolset: 'admin', title: 'List roles', group: 'admin.members', perm: 'content:read', annotations: { title: 'List roles', ...ANN.read }, policyFor: policy(() => true),
    description: 'Every role a member can have. Project: builtin (owner … viewer with their permissions), roles (the project\'s own custom roles: permissions, datasets, type scope, members) and organizationRoles (roles of the organization, offered in all its projects). ' +
      'scope "organization": the organization\'s custom roles (orl_…) with permissions, type scope and how many members, projects and invitations use each, the built-in roles and the permissions a custom role may grant.',
    inputSchema: toolHelpers.obj({ scope, organizationId: organizationIdProp }),
    run: (a) => { const b = baseOf(env, a); return callApi(env.app, b.as, { method: 'GET', path: `${b.base}/roles` }) },
  },
])
