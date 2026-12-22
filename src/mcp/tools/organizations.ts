// 0.18 (WS-O1): organization tools. Core: list_organizations. The "organizations" tool set: get_organization (overview: true is the home, TES-416),
// create_organization (superadmin); members, invitations and roles are the scoped tools of ./members.ts,
// (TES-517: the organization's email transport is get_settings / update_settings with scope "organization");
// create_project lives in ./instance.ts. Everything else goes through call_api (/v1/organizations/<id>/…; TES-712: agent
// connections, personal agent access, POST /v1/projects/<id>/transfer).
// Every tool calls the HTTP route in-process as the credential's organization principal, so the route's checks apply.
import type { keptView } from '../../backups/kept.ts'
import { registerGlobalToolProvider, toolHelpers, ANN, type GlobalTool, type GlobalToolContext } from '../registry.ts'
import { callApi } from '../dispatch.ts'
import { SepareError } from '../../lib/errors.ts'
import type { App } from '../../server/context.ts'
import type { McpCredential } from '../credential.ts'
import type { Principal } from '../../auth/permissions.ts'
import type { TrashedProjectView } from '../../projects/trash.ts'
import { studioUrl } from '../../auth/agent-boundaries.ts'
import { organizationsOf } from '../../server/routes/organizations.ts'
import { organizationCounts } from '../../organizations/access.ts' // TES-714
import { str, bool } from './_api.ts'
import { organizationReadOnlyIn } from '../../auth/permissions.ts' // TES-446

/** The principal organization tools act as (null for project tokens). */
const principalOf = (cred: McpCredential): Principal | null => cred.organizationPrincipal() ?? cred.instancePrincipal()

/** Organizations where the credential may create projects (administrator or developer, not suspended, not read-only). */
export function canCreateIn(app: App, cred: McpCredential): { id: string; name: string }[] {
  const p = principalOf(cred)
  if (!p || (p.kind === 'user' && p.organizationReadOnly === true)) return []
  return organizationsOf(app, p).filter((o) => (o.role === 'administrator' || o.role === 'developer') && !o.organization.suspendedAt && !(p.kind === 'user' && organizationReadOnlyIn(p, o.organization.id)))
    .map((o) => ({ id: o.organization.id, name: o.organization.name }))
}

/** TES-925: the projects in the trash of the organizations the credential administers, for list_projects { deleted: true }. Read only: the rest is a person's. */
export async function deletedProjects(app: App, cred: McpCredential): Promise<Record<string, unknown>> {
  const p = principalOf(cred)
  const orgs = p ? organizationsOf(app, p).filter((o) => o.role === 'administrator') : []
  if (!orgs.length) return { deletedProjects: [], deletedHint: 'Only administrators of an organization see its deleted projects; ask one to look in the Studio: Organization settings › Deleted projects' }
  const out: Record<string, unknown>[] = []
  for (const { organization: o } of orgs) {
    if (!app.admin.trashedProjects(o.id).length) continue
    const r = await callApi<{ projects: TrashedProjectView[] }>(app, p!, { method: 'GET', path: `/v1/organizations/${encodeURIComponent(o.id)}/deleted-projects` })
    const studio = studioUrl(app, 'project-trash', { organizationId: o.id })
    for (const x of r.projects) out.push({ id: x.id, name: x.name, organization: x.organization, deletedAt: x.deletedAt, deletedBy: x.deletedBy?.name ?? null, restoreUntil: x.restoreUntil, daysLeft: x.daysLeft, state: x.state, studioUrl: studio })
  }
  return { deletedProjects: out, ...(out.length ? { deletedHint: 'Other tools do not know these projects. An administrator restores one, or deletes it for good, at its studioUrl; agents cannot' } : {}) }
}

const noPrincipal = () => new SepareError(403, 'forbidden', 'Organization tools need an organization token or a personal agent token', { details: { required: 'organization' }, hint: 'Project tokens act in their project only; call_api reaches the project routes' })

/** The organization a call is about: the argument, the credential's own organization, or the only one it can see. */
function organizationArg(app: App, cred: McpCredential, a: { organizationId?: unknown }): string {
  if (typeof a.organizationId === 'string' && a.organizationId) return a.organizationId
  if (cred.organizationId) return cred.organizationId
  const p = principalOf(cred)
  const list = p ? organizationsOf(app, p) : []
  if (list.length === 1) return list[0].organization.id
  throw new SepareError(400, 'organization_required', 'Name the organization: this credential can see several', { details: { organizations: list.map((o) => ({ id: o.organization.id, name: o.organization.name })) }, hint: 'Pass "organizationId" (list_organizations lists them)' })
}
const enc = encodeURIComponent
const orgIdProp = str('Organization id (list_organizations); default: the credential\'s organization, or the only one you can see')

registerGlobalToolProvider(({ app, credential: cred, catalog }: GlobalToolContext): GlobalTool[] => {
  const as = () => { const p = principalOf(cred); if (!p) throw noPrincipal(); return p }
  const list: GlobalTool[] = [{
    name: 'list_organizations', toolset: 'organizations', title: 'List my organizations', group: 'context', annotations: { title: 'List my organizations', ...ANN.read },
    description: 'Organizations this credential can see: id, name, your organization role (administrator, developer, member; null when you only belong to some of its projects), project and member counts, and whether it is suspended (its projects are read-only). ' +
      'Projects belong to exactly one organization; create_project and the organization tools take its id as "organizationId".',
    inputSchema: toolHelpers.obj({}),
    run: () => {
      const p = principalOf(cred)
      const orgs = app.identity.orgs
      if (!p) {
        // A project token: the organization of its project, without a role.
        const ids = [...new Set(cred.projects().map((x) => x.organizationId))]
        return { organizations: ids.map((oid) => orgs.get(oid)).filter((o) => !!o).map((o) => ({ id: o!.id, name: o!.name, slug: o!.slug, role: null, suspended: !!o!.suspendedAt })) }
      }
      // TES-446: an account connection lists every organization it reaches; the ones that revoked it or turned off
      // personal agent access are listed apart (out of reach, with the reason).
      const off = (cred.organizations?.() ?? []).filter((o) => o.status !== 'active')
      return {
        organizations: organizationsOf(app, p).map(({ organization: o, role }) => ({ id: o.id, name: o.name, slug: o.slug, role, ...organizationCounts(app, p, o.id), suspended: !!o.suspendedAt })), // TES-714: within a project limit
        scope: cred.organizationId ? { organizationId: cred.organizationId } : null,
        ...(off.length ? { unavailable: off.map((o) => ({ id: o.id, name: o.name, reason: o.status === 'revoked' ? 'agent_access_revoked' : 'personal_agent_access_disabled' })) } : {}),
        canCreateProjectsIn: canCreateIn(app, cred),
      }
    },
  }]
  if (!principalOf(cred) && !catalog) return list
  list.push(
    {
      // 0.121: one read of an organization (get_organization_overview and get_organization_usage were the same data in parts).
      name: 'get_organization', toolset: 'organizations', title: 'Organization', group: 'context', annotations: { title: 'Organization', ...ANN.read },
      description: 'One organization: name, slug, your role, settings (default role, modules, plugins), whether it is suspended, quotas (organization.quotas; missing = no limit) and usage (projects, members, storage, API requests this month; past a quota: 409 or 429 quota_exceeded) and module states. ' +
        'overview: true returns the organization home instead ("what needs attention"): what you may do (can), projects with health and setup progress, members and pending invitations, your open tasks and new form submissions per project. Its activity: list_activity { scope: "organization" }. ' +
        'usage: true adds usageDetail: per project its storage by source and (administrators) its AI spend this month and budget, members by role, API requests per month for the last 12 months. ' +
        'backups: true returns the backup policy instead (administrators; changed in the Studio) and every project\'s status, last success, next run and error, and keptSnapshots: what projects deleted for good left on the targets, with sizes and dates. ' +
        'A connection limited to some projects gets only their counts, usage, home and backups (limitedTo).',
      inputSchema: toolHelpers.obj({ organizationId: orgIdProp, overview: bool('The organization home: projects with health and setup, members, tasks, submissions'),
        backups: bool('The backup policy and its state'),
        usage: bool('The usage in detail: storage and AI spend per project, members by role, API requests per month') }),
      run: async (a) => {
        const base = `/v1/organizations/${enc(organizationArg(app, cred, a))}`
        if (a.backups === true) { // TES-925
          const r = await callApi<Record<string, unknown>>(app, as(), { method: 'GET', path: `${base}/backups` })
          if (!(r.kept as { projects: number } | undefined)?.projects) return r
          const { projects } = await callApi<ReturnType<typeof keptView>>(app, as(), { method: 'GET', path: `${base}/backups/kept` })
          return { ...r, keptSnapshots: projects.map((p) => ({ ...p, targets: p.targets.map(({ snapshots, ...t }) => ({ ...t, snapshots: snapshots.length })) })) }
        }
        if (a.overview !== true) return callApi(app, as(), { method: 'GET', path: base, ...(a.usage === true ? { query: { usage: 'detail' } } : {}) })
        // TES-416: the organization home's data; the activity it shows is list_activity's (thousands of tokens here).
        const { activity, ...home } = await callApi<Record<string, unknown>>(app, as(), { method: 'GET', path: `${base}/overview` })
        const { events, scope: activityScope } = (activity ?? {}) as { events?: unknown[]; scope?: string }
        return { ...home, activity: { scope: activityScope ?? 'none', ...(Array.isArray(events) ? { newest: events.length } : {}), hint: 'list_activity { scope: "organization" } reads it' } }
      },
    },
  )
  if (cred.instancePrincipal() || catalog) {
    list.push({
      name: 'create_organization', toolset: 'organizations', title: 'Create an organization', group: 'organizations', perm: 'admin', annotations: { title: 'Create an organization', ...ANN.write },
      description: 'Create an organization (the superadmin only): a name, an optional slug, and optionally the email of its first administrator (an existing account is added, a new address is invited). Quotas are optional: { projects, members, storageBytes, apiRequestsPerMonth } (none = no limit).',
      inputSchema: toolHelpers.obj({ name: str('Organization name'), slug: str('URL-friendly id (default: from the name)'), administratorEmail: str('Email of its first administrator'),
        quotas: { type: 'object', description: 'Optional limits: projects, members, storageBytes, apiRequestsPerMonth (whole numbers)', additionalProperties: { type: 'integer', minimum: 0 } } }, ['name']),
      run: async (a) => {
        const p = cred.instancePrincipal()
        if (!p) throw new SepareError(403, 'forbidden', 'Only the instance admin (superadmin) creates organizations', { details: { required: 'instance:admin' } })
        const { inviteUrl: _u, ...rest } = await callApi(app, p, { method: 'POST', path: '/v1/organizations', body: Object.fromEntries(Object.entries(a).filter(([k, v]) => !k.startsWith('_') && v !== undefined)) })
        return rest
      },
    })
  }
  return list
})
