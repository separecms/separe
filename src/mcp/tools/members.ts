// feat/org-roles: members, roles and invitations for agents. FAM-9 (0.121): one set of scoped tools for the project
// (default) and its organization (scope "organization"): list_members, update_members, invite_members, list_roles,
// upsert_role and delete_role. They replace update_organization_members, invite_organization_member, list_org_roles,
// upsert_org_role and delete_org_role, and give project custom roles their write tools. They call the HTTP routes
// in-process (src/server/routes/identity.ts, members-bulk.ts, organizations.ts), so the same rules apply: admin in the
// project (or administrator in the organization), only owners make owners, a project keeps an owner, owner and admin
// are given by people, and a scoped credential never invites or changes roles. Instance users: call_api GET /v1/instance/users, set_user_role.
import { ANN, toolHelpers } from '../registry.ts'
import { callApi } from '../dispatch.ts'
import { SepareError } from '../../lib/errors.ts'
import { ORGANIZATION_ROLES } from '../../organizations/store.ts'
import { bool, enc, str, strs, pagingProps, pagingQuery } from './_api.ts'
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
const orgOnly = (a: Obj, keys: string[]) => {
  const used = keys.filter((k) => a[k] !== undefined)
  if (used.length) throw new SepareError(400, 'invalid_arguments', `${used.join(', ')} go${used.length > 1 ? '' : 'es'} with scope "organization"`, { hint: 'Pass scope: "organization" for the organization\'s projects, or leave them out for this project' })
}

registerScopedTools((env): ScopedTool[] => [
  {
    name: 'list_members', toolset: 'admin', title: 'List members', group: 'admin.members', perm: 'admin', annotations: { title: 'List members', ...ANN.read }, policyFor: policy(() => true),
    description: 'The members: user id, email, name (names: the parts, when set), role (the built-in role; "viewer" is the fallback of a custom role), roleId and roleName (a custom role), roleSource, two-factor, when they joined, and with the profiles module on profilePublic (the profile is public on the websites; profile: "public" or "private" filters by it). ' +
      'scope "organization": the organization\'s members with their organization role and projects, and its pending invitations (administrators see everyone). Use the user ids with update_members. Paged (pageSize default 100).',
    inputSchema: toolHelpers.obj({ scope, organizationId: organizationIdProp, ...pagingProps(['name', 'email', 'role', 'joined', 'profile'], 100),
      role: str(`Only members with this role (total counts them). ${ROLE_HELP} A built-in role matches members without a custom role.`), q: str('Name or email contains'),
      profile: { type: 'string', enum: ['public', 'private'], description: 'This project, the profiles module on: only members whose profile is public (or not) on the websites' } }),
    run: (a) => {
      const b = baseOf(env, a)
      if (b.org && a.profile !== undefined) throw new SepareError(400, 'invalid_arguments', 'profile goes with the project\'s members', { hint: 'Leave out scope: "organization" to filter a project\'s members by profile' })
      return callApi(env.app, b.as, { method: 'GET', path: `${b.base}/members`, query: { ...pagingQuery(a), ...(a.role ? { role: a.role } : {}), ...(a.q ? { q: a.q } : {}), ...(a.profile ? { profile: a.profile } : {}) } }).then(withoutInviteLinks)
    },
  },
  {
    name: 'update_members', toolset: 'admin', title: 'Change the role of several members', group: 'admin.members', perm: 'admin', annotations: { title: 'Change the role of several members', ...ANN.destructive },
    confirmFor: (a) => a.remove === true && a.dryRun !== true, policyFor: policy((a) => a.dryRun === true),
    description: 'Give several people one role, or remove them (remove: true; needs confirm: true). Call with dryRun: true first: each person gets an action (change, add, remove, unchanged, skip), from and to, and the problems that would block it. ' +
      'Project: all or nothing (403 forbidden when only an owner may do it, 409 last_owner, 404 not_member); people outside the project are added only when they belong to its organization. ' +
      'scope "organization" with projectIds (a list or "all"): the role in those projects of the organization, all or nothing per project (results[] per project); the role is a built-in or organization role. ' +
      `Only an owner gives or takes owner; a project keeps one owner; owner and admin are given by people (403 human_required; a dry run still shows the plan). ${ROLE_HELP}`,
    inputSchema: toolHelpers.obj({ scope, organizationId: organizationIdProp, userIds: strs('User ids (list_members); at most 500'), role: str(ROLE_HELP), remove: bool('Remove them instead of setting a role'),
      projectIds: { type: ['array', 'string'], items: { type: 'string' }, description: 'scope organization: project ids of the organization, or "all"' }, dryRun: bool('Report what would change without changing anything') }, ['userIds']),
    run: (a) => {
      const b = baseOf(env, a)
      if (b.org && a.projectIds === undefined) throw new SepareError(400, 'invalid_arguments', 'update_members with scope "organization" needs projectIds', { hint: 'Pass projectIds: ["<project id>", …] or "all" (the organization\'s projects where the role applies)' })
      if (!b.org) orgOnly(a, ['projectIds'])
      return callApi(env.app, b.as, { method: 'PATCH', path: `${b.base}/members`, body: { userIds: a.userIds, ...(b.org ? { projectIds: a.projectIds } : {}), ...(a.remove === true ? { remove: true } : { role: a.role }), ...(a.dryRun === true ? { dryRun: true } : {}) } })
    },
  },
  {
    name: 'invite_members', toolset: 'admin', egress: true, title: 'Invite people', group: 'admin.members', perm: 'admin', annotations: { title: 'Invite people', ...ANN.write }, policyFor: policy((a) => a.dryRun === true),
    description: 'Invite up to 100 email addresses with one role. Call with dryRun: true first: each address gets a status (invite, add, member, invited, invalid, disabled, rate_limited with retryAfter). Then call without dryRun: one invitation email per new address (someone already in the organization is added at once), one activity entry each. ' +
      `Project: role ${ROLE_HELP} (default editor). scope "organization": role is the organization role (developer or member, default member), and projectIds (a list or "all") with projectRole (default editor) gives them a role in those projects too. ` +
      'Owner, admin and the organization administrator role are given by people (403 human_required). Needs admin (a credential limited to datasets or types never invites). Invite links are never shown to agents. The members quota applies.',
    inputSchema: toolHelpers.obj({ scope, organizationId: organizationIdProp, emails: strs('Email addresses (or one string with addresses separated by commas or new lines)'), role: str('The role (see the description)'),
      projectIds: { type: ['array', 'string'], items: { type: 'string' }, description: 'scope organization: project ids (or "all") where they also get projectRole' },
      projectRole: str('scope organization, with projectIds: the role in those projects (built-in except owner, or an organization role; default editor)'), dryRun: bool('Report what would happen without sending anything') }, ['emails']),
    run: async (a) => {
      const b = baseOf(env, a)
      if (!b.org) orgOnly(a, ['projectIds', 'projectRole'])
      if (b.org && a.role !== undefined && !(ORGANIZATION_ROLES as readonly string[]).includes(a.role)) throw new SepareError(400, 'invalid_arguments', `role must be an organization role: ${ORGANIZATION_ROLES.join(', ')}`, { hint: 'A project role goes in projectRole, with projectIds' })
      const body = { emails: a.emails, ...(a.role ? { role: a.role } : {}), ...(b.org && a.projectIds !== undefined ? { projectIds: a.projectIds } : {}), ...(b.org && a.projectRole ? { projectRole: a.projectRole } : {}), ...(a.dryRun === true ? { dryRun: true } : {}) }
      return withoutInviteLinks(await callApi(env.app, b.as, { method: 'POST', path: `${b.base}/${b.org ? 'members' : 'invitations'}`, body }))
    },
  },
  {
    name: 'list_roles', toolset: 'admin', title: 'List roles', group: 'admin.members', perm: 'content:read', annotations: { title: 'List roles', ...ANN.read }, policyFor: policy(() => true),
    description: 'Every role a member can have. Project: builtin (owner … viewer with their permissions), roles (the project\'s own custom roles: permissions, datasets, type scope, members) and organizationRoles (roles of the organization, offered in all its projects). ' +
      'scope "organization": the organization\'s custom roles (orl_…) with permissions, type scope and how many members, projects and invitations use each, the built-in roles and the permissions a custom role may grant.',
    inputSchema: toolHelpers.obj({ scope, organizationId: organizationIdProp }),
    run: (a) => { const b = baseOf(env, a); return callApi(env.app, b.as, { method: 'GET', path: `${b.base}/roles` }) },
  },
  {
    name: 'upsert_role', toolset: 'admin', title: 'Create or change a custom role', group: 'admin.members', perm: 'admin', annotations: { title: 'Create or change a custom role', ...ANN.update }, policyFor: policy(() => false),
    description: 'Create a custom role (without id) or change one (with id; a field left out keeps its value): name, description, permissions (never admin; list_roles lists the allowed ones) and a type scope types: { read, write } (null = every type). ' +
      'Project roles (rol_…) may also limit datasets. scope "organization": a role offered in every project of the organization (orl_…; no dataset scope; administrators only); a change applies everywhere at once. A scoped role never creates tokens or invites people.',
    inputSchema: toolHelpers.obj({ scope, organizationId: organizationIdProp, id: str('Role id (rol_… or orl_…) to change; leave out to create'), name: str('Role name (unique where it lives)'), description: str('What the role is for'),
      permissions: strs('Permissions, e.g. ["content:read", "content:write", "content:publish", "assets:write"]'),
      datasets: { type: ['array', 'null'], items: { type: 'string' }, description: 'Project roles: only these datasets (null = all)' },
      types: { type: 'object', additionalProperties: false, description: 'Type scope { read, write }: lists of type names, "*" in read for every other type without its private content, null = every type', properties: { read: { type: ['array', 'null'], items: { type: 'string' } }, write: { type: ['array', 'null'], items: { type: 'string' } } } } }),
    run: (a) => {
      const b = baseOf(env, a)
      const body = Object.fromEntries(['name', 'description', 'permissions', 'types', ...(b.org ? [] : ['datasets'])].filter((k) => a[k] !== undefined).map((k) => [k, a[k]]))
      return a.id ? callApi(env.app, b.as, { method: 'PATCH', path: `${b.base}/roles/${enc(String(a.id))}`, body }) : callApi(env.app, b.as, { method: 'POST', path: `${b.base}/roles`, body })
    },
  },
  {
    name: 'delete_role', toolset: 'admin', title: 'Delete a custom role', group: 'admin.members', perm: 'admin', confirm: true, annotations: { title: 'Delete a custom role', ...ANN.destructive }, policyFor: policy(() => false),
    description: 'Delete a custom role of the project or (scope "organization") of the organization. While it is assigned the delete is refused with 409 role_in_use, listing the people (and projects); pass reassign (a built-in role except owner, or another custom role) to move them first. Needs confirm: true.',
    inputSchema: toolHelpers.obj({ scope, organizationId: organizationIdProp, id: str('Role id (rol_… or orl_…)'), reassign: str('Move its members and invitations to this role first') }, ['id']),
    run: (a) => { const b = baseOf(env, a); return callApi(env.app, b.as, { method: 'DELETE', path: `${b.base}/roles/${enc(String(a.id))}`, ...(a.reassign ? { query: { reassign: a.reassign } } : {}) }) },
  },
])
