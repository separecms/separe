// 0.18 (WS-O1): organizations, like Sanity's (docs/guides/organizations.md). An organization groups
// projects and members; members hold an organization role (administrator, developer, member) separate from their
// project roles. Organization tokens (tsg_…) are the agents' master token for one organization. The superadmin
// (instance admin) creates organizations, sets quotas and suspends them. Guide: docs/guides/organizations.md.
//
// Isolation: every route resolves the caller with orgCaller(); callers who cannot see an organization get
// 404 organization_not_found, whether it exists or not.
import type { Context } from 'hono'
import type { App } from '../context.ts'
import type { Principal } from '../../auth/permissions.ts'
import { inDatasetScope } from '../../auth/permissions.ts'
import type { Project } from '../../store/types.ts'
import { SepareError, badRequest, notFound, unauthorized } from '../../lib/errors.ts'
import { isEmail } from '../../email/mailer.ts'
import { nowIso } from '../../lib/ids.ts'
import { agents } from '../../agent/index.ts' // TES-446
import { organizationConnections } from '../../agent/reach.ts' // TES-446
import { tx } from '../../store/sqlite/db.ts'
import { checkModuleChanges, moduleStates, setOrganizationModules } from '../../modules.ts'
import { mustSignIn } from '../../identity/service.ts' // TES-537
import { transferAiEffects } from '../../ai/connection.ts' // TES-864
import { PLUGIN_NAME, checkSwitchChanges } from '../../lib/switches.ts'
import { createNewProject, normalizeNewProject, NEXT_STEPS } from '../../setup/project.ts'
import { ORGANIZATION_ROLES, ORGANIZATION_TOKEN_ROLES, SLUG_RE, isOrganizationRole, slugify, joinOrganizationOfProject,
  type Organization, type OrganizationRole, type OrganizationSettings, type OrganizationTokenRole } from '../../organizations/store.ts'
import { knownToOrganization } from '../../organizations/access.ts' // WS-O3 (O3-03)
import { STEP_UP_FIELDS, confirmAdminCredential, confirmAdminRole, fewerApprovals, noticeAdminCredential, noticeAdminRole, noticeTokenCreator, orgRoleAdministers, roleAdministers } from '../../auth/credential-power.ts' // TES-596 (review)
import { studio as studioUrl } from '../../email/notices.ts'
import { organizationBackups } from '../../backups/organization.ts' // TES-925
import { assertCallerLive } from '../../auth/credential-recovery.ts' // TES-597 (review M1)
import { derivedTokens, revocationOptions, revokeDerivedTokens } from '../../auth/derived-tokens.ts' // TES-976
import { assertNotLastEmergency } from '../../auth/sso/emergency.ts' // TES-582
import { twoFactorDue } from '../../auth/two-factor-policy.ts' // TES-835
import { orgCaller, organizationRequired, organizationSuspended, lastAdministrator, transferNotAllowed, organizationsOf, organizationRef, principalOrganization, callerProjectIds, limitedMemberIds, memberCountFor, organizationCounts, type OrgCaller } from '../../organizations/access.ts'
export { organizationsOf, organizationRef, principalOrganization } from '../../organizations/access.ts'
import { checkQuota, normalizeQuotas, usageFor, usageDetail, flushUsage, projectStorageBytes } from '../../organizations/usage.ts'
import { organizationOverview } from '../../organizations/overview.ts' // TES-416
import { pluginState, switchRows, setOrganizationPlugins } from '../../plugins/enablement.ts'
import type { Invitation } from '../../store/sqlite/identity-store.ts'
import { type Env, type Http, type Helpers, noStore } from './shared.ts'
import { handOverEverywhere, handOverView, readHandOver } from '../../identity/handover.ts' // TES-985
import { tokenPage } from './projects.ts'
import { readPaging, MAX_PAGE_SIZE, pageArray } from '../../lib/paging.ts' // TES-364
import { normalizePolicy, describePolicy } from '../../mcp/policy.ts' // 0.20 (WS-V, R-05)
import { bulkOrganizationInvite } from './members-bulk.ts' // feat/org-roles
import { brandSummary, checkBrandPatch, organizationBrand } from '../../branding/brand.ts' // TES-830

/** An organization token arrives on project routes as its per-project token view; organization checks need the token itself. */
export function organizationPrincipal(app: App, p: Principal): Principal {
  if (p.kind === 'token' && p.token.credential === 'organization' && p.token.organizationId) {
    const t = app.identity.orgs.token(p.token.organizationId, p.token.id)
    if (t) return { kind: 'organization', token: t, ...(p.via ? { via: p.via } : {}) }
  }
  return p
}

/** API view of an organization (counts included; TES-714: a caller limited to some projects counts what it may see). */
function organizationOut(app: App, org: Organization, caller?: OrgCaller) {
  const orgs = app.identity.orgs
  const counts = caller?.projects ? { projectCount: caller.projects.length, memberCount: memberCountFor(app, caller) } : { projectCount: orgs.projectCount(org.id), memberCount: orgs.memberCount(org.id) }
  return { id: org.id, name: org.name, slug: org.slug, createdAt: org.createdAt, updatedAt: org.updatedAt, suspended: !!org.suspendedAt, suspendedAt: org.suspendedAt,
    quotas: org.quotas, settings: { defaultRole: org.settings.defaultRole ?? 'member', modules: org.settings.modules ?? {}, plugins: org.settings.plugins ?? {}, personalAgentAccess: org.settings.personalAgentAccess !== false },
    brand: organizationBrand(app, org), // TES-830
    ...counts }
}

/**
 * The organization a new project goes into: `organizationId` when given, else the caller's only organization
 * (400 organization_required when they have several). The caller must be an administrator or developer there.
 */
export function organizationForNewProject(app: App, p: Principal, organizationId: unknown): OrgCaller {
  if (organizationId !== undefined && organizationId !== null && organizationId !== '') {
    if (typeof organizationId !== 'string') throw badRequest('organizationId must be a string')
    return orgCaller(app, p, organizationId, 'developer', { write: true, limited: true }) // TES-714: a new project joins the credential's limit
  }
  const fixed = principalOrganization(p)
  if (fixed) return orgCaller(app, p, fixed, 'developer', { write: true, limited: true })
  if (p.kind === 'anonymous') throw unauthorized()
  if (p.kind !== 'user') throw new SepareError(403, 'forbidden', 'Project tokens cannot create projects', { details: { required: 'organization:developer' }, hint: 'Use an organization token, or a personal agent token of an organization administrator or developer' })
  const all = organizationsOf(app, p)
  // The superadmin "has" every organization; their own organization is the one they are a member of, when there is one.
  const list = p.user.isInstanceAdmin && all.length > 1 && all.some((o) => o.member) ? all.filter((o) => o.member) : all
  if (list.length === 1) return orgCaller(app, p, list[0].organization.id, 'developer', { write: true, limited: true })
  if (!list.length) throw new SepareError(403, 'forbidden', 'You are not a member of an organization', { details: { required: 'organization:developer' }, hint: 'Ask an organization administrator to add you as a developer' })
  throw organizationRequired(list.map((x) => ({ id: x.organization.id, name: x.organization.name })), p.user.isInstanceAdmin && !list.some((o) => o.member))
}

/** Create a project in the caller's organization (quota checked); the creating user becomes its owner. */
export function createProjectIn(app: App, caller: OrgCaller, input: Record<string, unknown>, actor: Principal): Project {
  const { organizationId: _o, ...rest } = input
  const spec = normalizeNewProject(rest)
  checkQuota(app, caller.organization.id, 'projects')
  const project = createNewProject(app, spec, caller.user, caller.organization.id)
  app.activity.record({ action: 'project.created', projectId: project.id, organizationId: caller.organization.id, actor, target: { type: 'project', id: project.id }, details: { name: project.name } })
  // TES-714: a connection limited to some projects keeps the project it created (create_project, call_api alike).
  if (caller.projects && actor.kind === 'user' && actor.agent?.tokenId) agents(app).credentials.addProject(actor.agent.tokenId, project.id, caller.organization.id)
  return project
}

const nameOf = (v: unknown, what = 'name'): string => {
  const s = typeof v === 'string' ? v.trim() : ''
  if (!s) throw badRequest(`${what} is required`)
  if (s.length > 120) throw badRequest(`${what} is longer than 120 characters`)
  return s
}
const slugOf = (v: unknown): string => {
  const s = String(v ?? '').trim().toLowerCase()
  if (!SLUG_RE.test(s)) throw new SepareError(400, 'bad_request', `"${s}" is not a valid slug`, { hint: 'Lowercase letters, digits and dashes, 1 to 64 characters, e.g. "acme-agency"' })
  return s
}

/**
 * TES-677: the organization's switches have their own routes (the body of the instance and project routes);
 * PATCH /v1/organizations/:oid (and the settings of a new organization) refuse them with the call in the hint.
 */
const ORG_OWN_ROUTE: Record<string, (oid: string) => string> = {
  plugins: (oid) => `PATCH /v1/organizations/${oid}/plugins { "plugins": { "<plugin>": false } } (true or null follows the server again; MCP update_settings { scope: "organization", section: "plugins" })`,
  modules: (oid) => `PATCH /v1/organizations/${oid}/modules { "modules": { "<module>": false } } (true or null follows the server again; MCP update_settings { scope: "organization", section: "modules" })`,
}

export function registerOrganizations(http: Http, app: App, h: Helpers) {
  const { body, bool } = h
  const orgs = app.identity.orgs
  const id = app.identity
  const P = (c: Context<Env>) => organizationPrincipal(app, c.get('principal'))
  const inviteOut = (i: Invitation) => ({ id: i.id, email: i.email, role: i.organizationRole, status: i.status, invitedBy: i.invitedByName, createdAt: i.createdAt, expiresAt: i.expiresAt, lastSentAt: i.lastSentAt })
  /** Invite links go to people only when no email leaves the server (log transport) or sending failed; never to agents. */
  const linkFor = (caller: OrgCaller, r: { inviteUrl: string; emailSent: boolean }) => (!caller.agent && (!id.mailer.delivers || !r.emailSent) ? r.inviteUrl : undefined)
  const human = (caller: OrgCaller, what: string) => {
    if (caller.agent) throw new SepareError(403, 'human_required', `${what} needs a person signed in to the Studio; agents cannot do this`, { hint: 'Ask an organization administrator' })
  }
  const settingsPatch = (org: Organization, raw: unknown, caller: OrgCaller): OrganizationSettings => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw badRequest('settings must be an object: { defaultRole?, personalAgentAccess?, brand? }')
    const s = raw as Record<string, unknown>
    // TES-677: the switches have their own routes (the same body at the instance, the organization and the project).
    for (const [k, hint] of Object.entries(ORG_OWN_ROUTE)) if (k in s) throw new SepareError(400, 'bad_request', `settings.${k} cannot be changed here`, { details: { section: k }, hint: hint(org.id) })
    const allowed = ['defaultRole', 'personalAgentAccess', 'brand']
    const extra = Object.keys(s).filter((k) => !allowed.includes(k))
    if (extra.length) throw badRequest(`Unknown organization settings: ${extra.join(', ')}`, { allowed })
    const next: OrganizationSettings = { ...org.settings }
    if ('personalAgentAccess' in s) {
      // TES-446: false turns off every personal agent token and OAuth connection in the organization's projects. Turning it
      // back on needs a person (an agent cannot reopen access for agents).
      if (typeof s.personalAgentAccess !== 'boolean') throw badRequest('settings.personalAgentAccess must be true or false')
      if (s.personalAgentAccess && org.settings.personalAgentAccess === false) human(caller, 'Allowing personal agent access')
      if (s.personalAgentAccess) delete next.personalAgentAccess
      else next.personalAgentAccess = false
    }
    if ('brand' in s) { // TES-830: the display name; the images are files on their own route
      const brand = checkBrandPatch(org.settings.brand, s.brand, `PATCH /v1/organizations/${org.id} { "settings": { "brand": { "name": "Acme" } } } sets the display name (null clears it); images: PUT /v1/organizations/${org.id}/brand/<logo | logoDark | mark> with the image as the body, DELETE to clear (a person in the Studio: agents get 403 studio_only)`)
      if (brand) next.brand = brand; else delete next.brand
    }
    if ('defaultRole' in s) {
      if (s.defaultRole === null) delete next.defaultRole
      // WS-O3 (O3-14): not administrator: anyone a project admin adds to a project would become admin of every project.
      else if (s.defaultRole === 'administrator') throw new SepareError(400, 'bad_request', 'settings.defaultRole cannot be administrator', { hint: 'Use developer, member or none; make people administrator one by one (PATCH /v1/organizations/<id>/members/<userId>)' })
      else if (s.defaultRole === 'none' || isOrganizationRole(s.defaultRole)) next.defaultRole = s.defaultRole
      else throw badRequest('settings.defaultRole must be developer, member or none')
    }
    return next
  }

  // ---------------------------------------------------------------- organizations
  http.get('/v1/organizations', (c) => {
    const p = P(c)
    if (p.kind === 'anonymous') throw unauthorized()
    c.header('Cache-Control', 'private, no-store')
    const organizations = organizationsOf(app, p).map(({ organization: o, role, member }) => ({
      id: o.id, name: o.name, slug: o.slug, role, member, ...organizationCounts(app, p, o.id), suspended: !!o.suspendedAt, // TES-714: within a project limit
      brand: brandSummary(app, { scope: 'organization', organization: o }), // TES-830: the switcher shows the mark
    }))
    // TES-364: `q` (name or slug), page / pageSize / sort (name, slug, projects, members) / order.
    const q = c.req.query()
    const pg = readPaging(q, { sorts: ['name', 'slug', 'projects', 'members'] as const, defaultSort: 'name', defaultOrder: 'asc', defaultPageSize: MAX_PAGE_SIZE })
    const text = q.q?.trim().toLowerCase()
    const { rows, ...info } = pageArray(text ? organizations.filter((o) => o.name.toLowerCase().includes(text) || o.slug.toLowerCase().includes(text)) : organizations, pg,
      { name: (o) => o.name, slug: (o) => o.slug, projects: (o) => o.projectCount, members: (o) => o.memberCount })
    return c.json({ organizations: rows, ...info })
  })

  /** 409 slug_taken with a free variant (`<slug>-2`, `-3`, …) in `details.suggestion` and the hint. */
  const slugTaken = (slug: string, selfId?: string) => {
    const base = slug.replace(/-\d+$/, '')
    let suggestion = ''
    for (let i = 2; i < 1000 && !suggestion; i++) { const s = `${base}-${i}`; const o = orgs.bySlug(s); if (!o || o.id === selfId) suggestion = s }
    return new SepareError(409, 'slug_taken', `An organization with the slug "${slug}" exists`, { details: { slug, suggestion }, hint: `Pick another slug, for example "${suggestion}"` })
  }
  http.post('/v1/organizations', async (c) => {
    const p = P(c)
    if (p.kind !== 'user' || !p.user.isInstanceAdmin || p.organizationScope) throw new SepareError(p.kind === 'anonymous' ? 401 : 403, p.kind === 'anonymous' ? 'unauthorized' : 'forbidden', 'Only the instance admin (superadmin) creates organizations', { details: { required: 'instance:admin' } })
    const b = await body(c)
    const extra = Object.keys(b).filter((k) => !['name', 'slug', 'administratorEmail', 'quotas', 'settings', ...STEP_UP_FIELDS].includes(k)) // TES-596: the step-up's own fields
    if (extra.length) throw badRequest(`Unknown input: ${extra.join(', ')}`, { allowed: ['name', 'slug', 'administratorEmail', 'quotas', 'settings'] })
    const name = nameOf(b.name)
    const slug = b.slug === undefined || b.slug === null || b.slug === '' ? slugify(name) : slugOf(b.slug)
    if (orgs.bySlug(slug)) throw slugTaken(slug)
    let quotas = {}
    try { if (b.quotas !== undefined) quotas = normalizeQuotas(b.quotas, {}) } catch (e) { throw badRequest((e as Error).message) }
    const email = b.administratorEmail === undefined || b.administratorEmail === null || b.administratorEmail === '' ? null : String(b.administratorEmail).trim().toLowerCase()
    if (email !== null && !isEmail(email)) throw badRequest('administratorEmail must be an email address')
    if (email !== null && app.admin.userByEmail(email)?.status === 'disabled') throw new SepareError(409, 'account_disabled', `${email} is disabled`, { hint: 'An instance admin enables the account first (Server admin › Users), or name another administrator' }) // TES-537
    if (email !== null) await confirmAdminRole(c, app, h, b, 'Naming the administrator of a new organization') // TES-596 (third review)
    const org = orgs.create({ name, slug, quotas })
    if (b.settings !== undefined) {
      const caller: OrgCaller = { organization: org, role: 'administrator', superadmin: true, user: p.user, token: null, readOnly: false, agent: !!p.agent, projects: null }
      orgs.update(org.id, { settings: settingsPatch(org, b.settings, caller) })
    }
    app.activity.record({ action: 'organization.created', organizationId: org.id, actor: p, target: { type: 'organization', id: org.id }, details: { name, slug } })
    let administrator: unknown = null
    let invitation: unknown = null
    let inviteUrl: string | undefined
    if (email) {
      const u = app.admin.userByEmail(email)
      if (u && mustSignIn(u)) { // TES-537 (review): an existing account, password or not
        orgs.setMember(org.id, u.id, 'administrator')
        app.activity.record({ action: 'organization.member.added', organizationId: org.id, actor: p, target: { type: 'user', id: u.id }, details: { email, role: 'administrator' } })
        administrator = { userId: u.id, email: u.email, name: u.name, role: 'administrator' }
      } else {
        const r = await id.inviteToOrganization({ organizationId: org.id, email, role: 'administrator', inviter: p.user, actor: p })
        invitation = inviteOut(r.invitation)
        inviteUrl = !p.agent && (!id.mailer.delivers || !r.emailSent) ? r.inviteUrl : undefined
      }
    }
    if (email !== null) noticeAdminRole(app, p.user, `${email} the administrator role of the new organization ${name}`, { instance: true })
    return c.json({ organization: organizationOut(app, orgs.get(org.id)!), administrator, invitation, ...(inviteUrl ? { inviteUrl } : {}) }, 201)
  })

  http.get('/v1/organizations/:oid', (c) => {
    const caller = orgCaller(app, P(c), c.req.param('oid'), 'read', { limited: true }) // TES-714: counts and usage of its projects
    c.header('Cache-Control', 'private, no-store')
    flushUsage(app)
    const org = caller.organization
    // TES-831: ?usage=detail adds the usage page's parts (per project storage and AI spend, members by role, a year of requests).
    const detail = c.req.query('usage') === 'detail' ? usageDetail(app, caller) : null
    return c.json({ organization: organizationOut(app, org, caller), role: caller.role, superadmin: caller.superadmin, usage: detail?.usage ?? usageFor(app, caller),
      ...(detail ? { usageDetail: detail.detail } : {}),
      modules: moduleStates(app, undefined, org.id), ...(caller.projects ? { limitedTo: caller.projects } : {}) })
  })

  // TES-416: the organization home in one read (any caller who can see the organization; each part follows their access).
  http.get('/v1/organizations/:oid/overview', (c) => {
    const caller = orgCaller(app, P(c), c.req.param('oid'), 'read', { limited: true }) // TES-714: filtered in organizationOverview
    c.header('Cache-Control', 'private, no-store')
    return c.json(organizationOverview(app, caller, c.get('principal')))
  })

  http.patch('/v1/organizations/:oid', async (c) => {
    const p = P(c)
    const b = await body(c)
    const known = ['name', 'slug', 'settings', 'quotas', 'suspended']
    const extra = Object.keys(b).filter((k) => !known.includes(k))
    if (extra.length) throw badRequest(`Unknown input: ${extra.join(', ')}`, { allowed: known })
    const superOnly = 'quotas' in b || 'suspended' in b
    // Developers edit the name (TES-743: the slug is the superadmin's); settings need an administrator; quotas and suspension the superadmin.
    const caller = orgCaller(app, p, c.req.param('oid'), superOnly ? 'superadmin' : 'settings' in b ? 'administrator' : 'developer', { write: !('suspended' in b) })
    if (superOnly && caller.agent && 'suspended' in b) human(caller, 'Suspending an organization')
    const org = caller.organization
    const patch: Parameters<typeof orgs.update>[1] = {}
    if ('name' in b) patch.name = nameOf(b.name)
    if ('slug' in b) {
      patch.slug = slugOf(b.slug)
      // TES-743 (F2): slugs are unique on the server, so "taken" would tell an organization's people which other
      // organizations (clients of the same agency) exist. Only the instance admin, who sees every organization anyway,
      // changes a slug; others may send the current one (a form that saves every field).
      if (patch.slug !== org.slug && !caller.superadmin) {
        throw new SepareError(403, 'forbidden', 'Only the instance admin (superadmin) changes an organization\'s slug', {
          details: { required: 'instance:admin' },
          hint: 'Slugs are unique on the server. Ask the instance admin to change it; you can rename the organization (PATCH /v1/organizations/<id> { "name": … })',
        })
      }
      const other = orgs.bySlug(patch.slug)
      if (other && other.id !== org.id) throw slugTaken(patch.slug, org.id)
    }
    if ('settings' in b) patch.settings = settingsPatch(org, b.settings, caller)
    if ('quotas' in b) { try { patch.quotas = normalizeQuotas(b.quotas ?? {}, b.quotas === null ? {} : org.quotas) } catch (e) { throw badRequest((e as Error).message) } }
    if ('suspended' in b) {
      if (typeof b.suspended !== 'boolean') throw badRequest('suspended must be true or false')
      if (b.suspended !== !!org.suspendedAt) patch.suspended = b.suspended ? { at: nowIso(), by: caller.user?.id ?? null } : { at: null, by: null }
    }
    orgs.update(org.id, patch)
    const changed = Object.keys(b)
    app.activity.record({ action: patch.suspended ? (patch.suspended.at ? 'organization.suspended' : 'organization.unsuspended') : 'organization.updated', organizationId: org.id, actor: p,
      target: { type: 'organization', id: org.id }, details: { fields: changed, ...(patch.quotas ? { quotas: patch.quotas } : {}) } })
    return c.json({ organization: organizationOut(app, orgs.get(org.id)!) })
  })

  http.delete('/v1/organizations/:oid', (c) => {
    const p = P(c)
    const caller = orgCaller(app, p, c.req.param('oid'), 'superadmin')
    human(caller, 'Deleting an organization')
    const n = orgs.projectCount(caller.organization.id)
    if (n > 0) throw new SepareError(409, 'organization_not_empty', `The organization still has ${n} project(s)`, { details: { projects: n }, hint: 'Transfer its projects to another organization (POST /v1/projects/<id>/transfer) or delete them first' })
    if (app.admin.unfinishedProjects().some((x) => x.organizationId === caller.organization.id)) throw new SepareError(409, 'organization_not_empty', 'A project is being made in the organization from a snapshot', { hint: 'Try again when it is done. One that was interrupted is removed within the hour' })
    // TES-925: the projects in its trash would go with it, or stay without an organization: a person decides about each first.
    const deleted = app.admin.trashedProjects(caller.organization.id)
    if (deleted.length) throw new SepareError(409, 'organization_has_deleted_projects', `The organization still has ${deleted.length} deleted project${deleted.length === 1 ? '' : 's'} that can be restored`, { details: { projects: deleted.map((x) => ({ id: x.id, name: x.name })) }, hint: 'Delete them for good first, or restore and transfer them: Organization settings › Deleted projects' })
    orgs.delete(caller.organization.id)
    app.activity.record({ action: 'organization.deleted', organizationId: caller.organization.id, actor: p, target: { type: 'organization', id: caller.organization.id }, details: { name: caller.organization.name } })
    return c.body(null, 204)
  })

  // ---------------------------------------------------------------- members and invitations
  http.get('/v1/organizations/:oid/members', (c) => {
    const caller = orgCaller(app, P(c), c.req.param('oid'), 'read', { limited: true })
    c.header('Cache-Control', 'private, no-store')
    const oid = caller.organization.id
    const all = orgs.members(oid)
    // Multi-tenant privacy: administrators see everyone; others the people they share a project with and (TES-865, owner
    // 2026-12-19) the organization's administrators, so a member knows whom to ask (by name: no email, no account status).
    // TES-714: a credential limited to some projects sees the members of those projects, and no invitations (they may name others).
    const mine = limitedMemberIds(app, caller)
    const admin = caller.role === 'administrator'
    const everyone = admin && !mine
    const peers = !admin && caller.user ? orgs.peers(oid, caller.user.id) : null
    const admins = new Set(admin ? [] : all.filter((m) => m.role === 'administrator').map((m) => m.userId))
    const shown = (uid: string) => everyone || ((admin || !!peers?.has(uid) || admins.has(uid)) && (!mine || mine.has(uid)))
    // TES-835: administrators see who has two-factor authentication (and who must set it up by when); twoFactor=on|off filters.
    const tf = c.req.query('twoFactor')?.trim()
    if (tf && tf !== 'on' && tf !== 'off') throw badRequest(`Unknown twoFactor filter "${tf}"`, { allowed: ['on', 'off'] }, 'twoFactor=on or twoFactor=off')
    if (tf && !admin) throw new SepareError(403, 'forbidden', 'Only organization administrators see who has two-factor authentication', { hint: 'Leave twoFactor out' })
    // TES-861, TES-865: the account's status and the emails for administrators only. A project's settings decide who sees
    // emails in that project's members list (src/identity/member-view.ts); the organization's list has no such setting.
    const emails = admin
    const members = all.filter((m) => shown(m.userId) && (!tf || m.twoFactor === (tf === 'on')))
      .map((m) => ({ userId: m.userId, ...(emails ? { email: m.email } : {}), name: m.name, role: m.role, joinedAt: m.joinedAt, ...(admin ? { status: m.status, twoFactor: m.twoFactor, ...twoFactorDue(app, m) } : {}) }))
    const out = { invitations: everyone ? id.store.organizationInvitations(oid, 'pending').map(inviteOut) : [], visibility: everyone ? 'all' : mine ? 'limited-projects' : 'shared-projects' }
    // TES-364: `q` (name or email), page / pageSize / sort (name, email, role, joined) / order.
    const q = c.req.query()
    const pg = readPaging(q, { sorts: ['name', 'email', 'role', 'joined'] as const, defaultSort: 'name', defaultOrder: 'asc', defaultPageSize: MAX_PAGE_SIZE })
    const text = q.q?.trim().toLowerCase()
    // Search and sort use only what the caller sees (no finding an address by searching for it).
    const mail = (m: (typeof members)[number]) => ('email' in m ? m.email ?? '' : '')
    const { rows, ...info } = pageArray(text ? members.filter((m) => mail(m).toLowerCase().includes(text) || (m.name ?? '').toLowerCase().includes(text)) : members, pg,
      { name: (m) => m.name || mail(m), email: mail, role: (m) => m.role, joined: (m) => m.joinedAt })
    return c.json({ members: rows, ...out, ...info })
  })

  http.post('/v1/organizations/:oid/members', { dryRun: true }, async (c) => {
    const p = P(c)
    const caller = orgCaller(app, p, c.req.param('oid'), 'administrator', { write: true })
    const oid = caller.organization.id
    const b = await body(c)
    // feat/org-roles: several addresses (optionally with project roles). A dry run of one address takes the same path, so
    // `dryRun` is never ignored (an MCP dry run skips the approval and the confirmation: it must change nothing).
    const dryOne = b.emails === undefined && (b.dryRun === true || bool(c.req.query('dryRun')))
    if (b.emails !== undefined || dryOne) return bulkOrganizationInvite(app, h, c, caller, dryOne ? { ...b, emails: [String(b.email ?? '')] } : b, (what) => human(caller, what), inviteOut, (r) => linkFor(caller, r))
    const role: OrganizationRole = b.role === undefined ? 'member' : b.role
    if (!isOrganizationRole(role)) throw badRequest(`role must be one of ${ORGANIZATION_ROLES.join(', ')}`)
    if (role === 'administrator') human(caller, 'Making someone an organization administrator') // WS-O3 (O3-07)
    const email = String(b.email ?? '').trim().toLowerCase()
    if (!isEmail(email)) throw badRequest('A valid email is required')
    if (orgRoleAdministers(role)) await confirmAdminRole(c, app, h, b, 'Giving the administrator role') // TES-596 (third review)
    const notice = () => { if (orgRoleAdministers(role)) noticeAdminRole(app, caller.user, `${email} the administrator role of ${caller.organization.name}`, { organizations: [oid] }) }
    const u = app.admin.userByEmail(email)
    // WS-O3 (O3-03): accounts the organization does not know yet get an invitation, exactly like unknown addresses,
    // so the answer tells nothing about accounts elsewhere on the instance; the superadmin adds directly.
    if (u && mustSignIn(u) && (caller.superadmin || knownToOrganization(app, oid, u.id))) { // TES-537 (review): password or not
      const cur = orgs.role(oid, u.id)
      if (u.status === 'disabled') throw new SepareError(409, 'account_disabled', `${email} is disabled`, { hint: 'An instance admin enables the account first (Server admin › Users)' }) // TES-537
      if (cur) throw new SepareError(409, 'already_member', `${email} is already a member of this organization (${cur})`, { hint: 'Change the role with PATCH /v1/organizations/<id>/members/<userId>' })
      checkQuota(app, oid, 'members')
      orgs.setMember(oid, u.id, role)
      app.activity.record({ action: 'organization.member.added', organizationId: oid, actor: p, target: { type: 'user', id: u.id }, details: { email, role } })
      notice()
      return c.json({ member: { userId: u.id, email: u.email, name: u.name, role }, invitation: null }, 201)
    }
    checkQuota(app, oid, 'members')
    const r = await id.inviteToOrganization({ organizationId: oid, email, role, inviter: caller.user, actor: p })
    notice()
    const url = linkFor(caller, r)
    return c.json({ member: null, invitation: inviteOut(r.invitation), ...(url ? { inviteUrl: url } : {}), emailSent: r.emailSent, emailError: r.emailError,
      ...(caller.agent ? { note: 'Invite links are not shown to agents; an organization administrator can copy the link in the Studio.' } : {}) }, 201)
  })

  http.patch('/v1/organizations/:oid/members/:userId', async (c) => {
    const p = P(c)
    const caller = orgCaller(app, p, c.req.param('oid'), 'administrator', { write: true })
    const oid = caller.organization.id
    const uid = c.req.param('userId')
    const cur = orgs.role(oid, uid)
    if (!cur) throw notFound('Member', 'GET /v1/organizations/<id>/members lists the members with their user ids')
    const b = await body(c)
    if (!isOrganizationRole(b.role)) throw badRequest(`role must be one of ${ORGANIZATION_ROLES.join(', ')}`)
    // WS-O3 (O3-07): the administrator role is granted and taken away by people only. An administrator can create
    // organization tokens (people only), so an agent that could make an address it controls administrator would get around that rule.
    if ((b.role === 'administrator') !== (cur === 'administrator')) human(caller, 'Granting or removing the organization administrator role')
    if (cur === 'administrator' && b.role !== 'administrator' && orgs.administratorCount(oid) <= 1) throw lastAdministrator()
    if (cur === 'administrator' && b.role !== 'administrator') assertNotLastEmergency(app, { id: uid }, oid) // TES-582
    const powerful = orgRoleAdministers(b.role) && !orgRoleAdministers(cur) // TES-596 (third review)
    if (powerful) await confirmAdminRole(c, app, h, b, 'Giving the administrator role')
    orgs.setMember(oid, uid, b.role)
    if (powerful) noticeAdminRole(app, caller.user, `${app.admin.userById(uid)?.email ?? uid} the administrator role of ${caller.organization.name}`, { organizations: [oid] })
    if (cur !== b.role) app.activity.record({ action: 'organization.member.role_changed', organizationId: oid, actor: p, target: { type: 'user', id: uid }, details: { email: app.admin.userById(uid)?.email, from: cur, to: b.role } })
    const m = orgs.members(oid).find((x) => x.userId === uid)!
    return c.json({ member: { userId: m.userId, email: m.email, name: m.name, role: m.role } })
  })

  /** TES-985: the organization's projects a person reaches, with the caller's access there. */
  const placesOf = (p: Principal, oid: string, uid: string) => orgs.projectIds(oid).filter((pid) => id.grantFor(pid, uid, oid)).map((pid) => id.access(p, pid))
  http.get('/v1/organizations/:oid/members/:userId/hand-over', (c) => {
    const p = P(c)
    const uid = c.req.param('userId')
    const self = p.kind === 'user' && !p.agent && p.user.id === uid
    const oid = orgCaller(app, p, c.req.param('oid'), self ? 'read' : 'administrator').organization.id
    if (!orgs.role(oid, uid)) throw notFound('Member', 'GET /v1/organizations/<id>/members lists the members with their user ids')
    noStore(c)
    return c.json(handOverView(app, placesOf(p, oid, uid), [uid]))
  })
  http.delete('/v1/organizations/:oid/members/:userId', { whileReadOnly: true, dryRun: true }, async (c) => {
    const p = P(c)
    const uid = c.req.param('userId')
    const b = await body(c)
    const over = readHandOver(b.handOver)
    const dryRun = b.dryRun === true || bool(c.req.query('dryRun'))
    // Members may leave on their own; removing someone else needs an administrator.
    const self = p.kind === 'user' && !p.agent && p.user.id === uid
    const caller = orgCaller(app, p, c.req.param('oid'), self ? 'read' : 'administrator', { write: 'removes' })
    const oid = caller.organization.id
    /** Everything that keeps the person in; asked again after a hand-over, when the members may have changed. */
    const assertRemovable = (): OrganizationRole => {
      const cur = orgs.role(oid, uid)
      if (!cur) throw notFound('Member', 'GET /v1/organizations/<id>/members lists the members with their user ids')
      if (cur === 'administrator' && !self) human(caller, 'Removing an organization administrator') // WS-O3 (O3-07)
      if (cur === 'administrator' && orgs.administratorCount(oid) <= 1) throw lastAdministrator()
      assertNotLastEmergency(app, { id: uid }, oid) // TES-582
      // TES-603: leaving the organization ends the person's project memberships there, owner roles included. As in
      // PATCH …/members (src/identity/bulk-members.ts), a project keeps one owner, and only an owner removes an owner.
      const owned = id.store.userProjects(uid).filter((x) => x.organizationId === oid && x.role === 'owner' && !x.roleId)
      const sole = owned.filter((x) => id.store.ownerCount(x.id) <= 1)
      if (sole.length) {
        const who = app.admin.userById(uid)?.email ?? uid
        throw new SepareError(409, 'sole_owner', `${self ? 'You are' : `${who} is`} the only owner of ${sole.length} project(s) in this organization`, { details: { projects: sole.map((x) => ({ id: x.id, name: x.name })) },
          hint: 'Make someone else owner of those projects first (PATCH /v1/projects/<id>/members/<userId> { "role": "owner" }), then remove the member' })
      }
      if (owned.length && !self) {
        human(caller, 'Removing a project owner from the organization')
        const mine = new Set(caller.user ? id.store.userProjects(caller.user.id).filter((x) => x.role === 'owner' && !x.roleId).map((x) => x.id) : [])
        const notMine = caller.superadmin ? [] : owned.filter((x) => !mine.has(x.id))
        if (notMine.length) throw new SepareError(403, 'forbidden', 'Only an owner can remove an owner', { details: { projects: notMine.map((x) => ({ id: x.id, name: x.name })) },
          hint: 'Ask an owner of those projects, or an instance admin, to remove them; or ask them to leave the organization themselves' })
      }
      return cur
    }
    const cur = assertRemovable()
    const handed = over ? { handedOver: await handOverEverywhere(app, (pid) => id.access(p, pid), placesOf(p, oid, uid).map((a) => a.projectId), uid, over, { dryRun }) } : null
    if (dryRun) return c.json({ dryRun: true, ...handed })
    if (over) assertRemovable()
    const projects = orgs.removeMember(oid, uid)
    app.activity.record({ action: 'organization.member.removed', organizationId: oid, actor: p, target: { type: 'user', id: uid }, details: { email: app.admin.userById(uid)?.email, role: cur, projectMembershipsRemoved: projects } })
    return handed ? c.json({ ok: true, ...handed }) : c.body(null, 204)
  })

  http.post('/v1/organizations/:oid/invitations/:id/resend', async (c) => {
    const p = P(c)
    const caller = orgCaller(app, p, c.req.param('oid'), 'administrator', { write: true })
    const inv = id.store.invitation(c.req.param('id'))
    if (!inv || inv.organizationId !== caller.organization.id || inv.projectId) throw notFound('Invitation', 'GET /v1/organizations/<id>/members lists members and pending invitations with their ids')
    // TES-596 (third review): a new link of an invitation that gives administrator (or owner or admin in projects).
    if (orgRoleAdministers(inv.organizationRole) || inv.projectGrants.some((g) => roleAdministers(g))) await confirmAdminRole(c, app, h, await body(c), 'A new link of an invitation with an administrator role')
    const r = await id.resend(inv, null, caller.user, p)
    const url = linkFor(caller, r)
    return c.json({ invitation: inviteOut(r.invitation), ...(url ? { inviteUrl: url } : {}), emailSent: r.emailSent, emailError: r.emailError })
  })
  http.delete('/v1/organizations/:oid/invitations/:id', { whileReadOnly: true }, (c) => {
    const p = P(c)
    const caller = orgCaller(app, p, c.req.param('oid'), 'administrator', { write: 'removes' })
    const inv = id.store.invitation(c.req.param('id'))
    if (!inv || inv.organizationId !== caller.organization.id || inv.projectId) throw notFound('Invitation', 'GET /v1/organizations/<id>/members lists members and pending invitations with their ids')
    if (inv.status !== 'pending') throw new SepareError(409, 'invitation_closed', `Invitation is ${inv.status}`)
    id.store.revokeInvitation(inv.id)
    app.activity.record({ action: 'organization.invite.revoked', organizationId: caller.organization.id, actor: p, target: { type: 'invitation', id: inv.id }, details: { email: inv.email } })
    return c.body(null, 204)
  })

  // ---------------------------------------------------------------- projects
  http.get('/v1/organizations/:oid/projects', (c) => {
    const caller = orgCaller(app, P(c), c.req.param('oid'), 'read', { limited: true })
    c.header('Cache-Control', 'private, no-store')
    const oid = caller.organization.id
    const ids = callerProjectIds(app, caller) // TES-714: within a credential's project limit
    const archived = c.req.query('archived') ?? 'exclude'
    const projects = ids.map((pid) => app.admin.project(pid)).filter((x): x is Project => !!x)
      .filter((x) => archived === 'include' || (archived === 'only') === !!x.archivedAt)
      .map((x) => {
        const a = id.access(c.get('principal'), x.id)
        return { id: x.id, name: x.name, createdAt: x.createdAt, archivedAt: x.archivedAt ?? null, organizationId: oid, role: a.customRole?.name ?? a.role ?? null,
          datasets: app.admin.datasets(x.id).map((d) => d.name).filter((n) => inDatasetScope(a, n)) } // TES-450 (R3): as GET …/datasets
      })
    // TES-364: `q` (name or id), page / pageSize / sort (name, created) / order.
    const q = c.req.query()
    const pg = readPaging(q, { sorts: ['name', 'created'] as const, defaultSort: 'name', defaultOrder: 'asc', defaultPageSize: MAX_PAGE_SIZE })
    const text = q.q?.trim().toLowerCase()
    const { rows, ...info } = pageArray(text ? projects.filter((x) => x.name.toLowerCase().includes(text) || x.id.toLowerCase().includes(text)) : projects, pg, { name: (x) => x.name, created: (x) => x.createdAt })
    return c.json({ projects: rows, ...info })
  })

  http.post('/v1/organizations/:oid/projects', async (c) => {
    const p = P(c)
    const caller = orgCaller(app, p, c.req.param('oid'), 'developer', { write: true, limited: true }) // TES-714: the new project joins the limit (createProjectIn)
    const project = createProjectIn(app, caller, await body(c), p)
    return c.json({ project: { ...project, organization: organizationRef(app, caller.organization.id) }, hint: `Next: ${NEXT_STEPS.join('; ')}` }, 201)
  })

  // A project moves to another organization with its content, members and project tokens. The caller needs the
  // administrator role in the source and administrator or developer in the target (or is the superadmin).
  // whileReadOnly: the transfer checks suspension itself.
  http.post('/v1/projects/:pid/transfer', { dryRun: true, whileReadOnly: true }, async (c) => {
    const p = organizationPrincipal(app, c.get('principal'))
    if (p.kind === 'anonymous') throw unauthorized()
    const project = app.admin.project(c.req.param('pid'))
    if (!project) throw notFound(`Project ${c.req.param('pid')}`)
    const b = await body(c)
    const dryRun = bool(c.req.query('dryRun')) || b.dryRun === true
    const target = typeof b.organizationId === 'string' ? b.organizationId : ''
    if (!target) throw badRequest('organizationId (the target organization) is required', { example: { organizationId: 'org_…', dryRun: true } })
    // TES-749 (F10): a token of this very project knows the project; it learns that transfers are not for it.
    if (p.kind === 'token' && p.token.projectId === project.id && (!p.token.credential || p.token.credential === 'project')) throw transferNotAllowed('Project tokens cannot transfer projects: a transfer needs a person or an organization token')
    let src: OrgCaller
    try { src = orgCaller(app, p, project.organizationId, 'read', { limited: true }) } catch {
      // Callers who cannot see the project's organization learn nothing about the project either.
      throw notFound(`Project ${project.id}`)
    }
    // TES-714: a credential limited to some projects moves only those (the others do not exist for it).
    if (src.projects && !src.projects.includes(project.id)) throw notFound(`Project ${project.id}`)
    if (!(src.superadmin || src.role === 'administrator')) throw transferNotAllowed("You need the administrator role in the project's organization")
    const dst = orgCaller(app, p, target, 'read', { limited: true }) // TES-714: moving a project in is like creating one
    if (!(dst.superadmin || dst.role === 'administrator' || dst.role === 'developer')) throw transferNotAllowed('You need the administrator or developer role in the target organization')
    if (src.readOnly || dst.readOnly) throw new SepareError(403, 'forbidden', 'This agent credential cannot change organizations (its permissions do not include admin)', { details: { required: 'admin' } })
    if (dst.organization.id === src.organization.id) throw new SepareError(400, 'bad_request', `The project is already in "${dst.organization.name}"`, { hint: 'Pick another organization' })
    if (!src.superadmin) {
      if (src.organization.suspendedAt) throw organizationSuspended(src.organization)
      if (dst.organization.suspendedAt) throw organizationSuspended(dst.organization)
    }
    const joining = orgs.projectUsersOutside(project.id, dst.organization.id)
    const stored = dst.organization.settings.defaultRole ?? 'member'
    const defaultRole = stored === 'administrator' ? 'developer' : stored // WS-O3 (O3-14)
    const newMembers = defaultRole === 'none' ? 0 : joining.length
    checkQuota(app, dst.organization.id, 'projects')
    if (newMembers) checkQuota(app, dst.organization.id, 'members', newMembers)
    checkQuota(app, dst.organization.id, 'storageBytes', projectStorageBytes(app, project.id)) // WS-O3 (O3-08): the project's assets count in the target
    const scoped = (app.admin.db.prepare('SELECT COUNT(*) AS n FROM personal_token_organizations WHERE organization_id = ? AND revoked_at IS NULL').get(src.organization.id) as { n: number }).n // TES-446: credential parts in the source organization
    // WS-O3 (O3-06): project tokens move with the project and keep working (websites must not break), so the people
    // transferring see which ones exist and who created them, and are told to rotate any the source keeps a copy of.
    const projectTokens = app.admin.tokens(project.id)
      .map((t) => ({ id: t.id, label: t.label, prefix: t.prefix, role: t.role ?? null, createdBy: t.createdBy ? app.admin.userById(t.createdBy)?.email ?? t.createdBy : null, lastUsedAt: t.lastUsedAt ?? null }))
    // feat/org-roles: members with a role of the source organization keep their membership with the fallback role
    // (viewer): an organization role never travels to another organization.
    const orgRoleMembers = id.store.members(project.id).filter((m) => m.roleSource === 'organization')
    // TES-742: counted nouns in the effects read as English ("1 project token keeps", "2 agent credentials").
    const n = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`
    const summary = {
      project: { id: project.id, name: project.name },
      from: { id: src.organization.id, name: src.organization.name }, to: { id: dst.organization.id, name: dst.organization.name },
      membersJoining: joining.map((uid) => app.admin.userById(uid)?.email ?? uid), joinRole: defaultRole, projectTokens,
      organizationRoleMembers: orgRoleMembers.map((m) => ({ userId: m.id, email: m.email, role: m.roleName })),
      effects: [
        'Content, datasets, assets, members and project tokens move with the project.',
        ...(projectTokens.length ? [`${n(projectTokens.length, 'project token')} ${projectTokens.length === 1 ? 'keeps' : 'keep'} working after the transfer. Revoke and recreate any that people or agents of "${src.organization.name}" still hold (DELETE /v1/projects/${project.id}/tokens/<id>).`] : []),
        `Administrators of "${src.organization.name}" lose their access through the organization; administrators of "${dst.organization.name}" gain it.`,
        `Organization tokens of "${src.organization.name}"${scoped ? ` and ${n(scoped, 'agent credential')} scoped to it` : ''} no longer reach the project.`,
        ...(orgRoleMembers.length ? [`${n(orgRoleMembers.length, 'member')} with a role of "${src.organization.name}" ${orgRoleMembers.length === 1 ? 'becomes' : 'become'} viewer: organization roles stay in their organization. Give them a role in "${dst.organization.name}" afterwards.`] : []),
        ...organizationBackups(app).transferEffects(project.id, dst.organization.id), // TES-925
        ...transferAiEffects(app, project.id, dst.organization.id), // TES-864
        ...(joining.length ? [defaultRole === 'none' ? `${n(joining.length, 'project member')} ${joining.length === 1 ? 'stays' : 'stay'} outside "${dst.organization.name}" (its default role is none).` : `${n(joining.length, 'project member')} ${joining.length === 1 ? 'joins' : 'join'} "${dst.organization.name}" as ${defaultRole}.`] : []),
      ],
    }
    if (dryRun) return c.json({ dryRun: true, changed: false, ...summary })
    tx(app.admin.db, () => {
      orgs.setProjectOrganization(project.id, dst.organization.id)
      for (const uid of joining) joinOrganizationOfProject(app.admin.db, project.id, uid)
      for (const m of orgRoleMembers) id.store.setMember(project.id, m.id, 'viewer', null, null)
      app.admin.db.prepare("UPDATE invitations SET role = 'viewer', org_role_id = NULL WHERE project_id = ? AND org_role_id IS NOT NULL AND status = 'pending'").run(project.id)
    })
    for (const oid of [src.organization.id, dst.organization.id]) {
      app.activity.record({ action: 'project.transferred', projectId: project.id, organizationId: oid, actor: p, target: { type: 'project', id: project.id },
        details: { name: project.name, from: src.organization.id, to: dst.organization.id, membersJoining: joining.length } })
    }
    for (const m of orgRoleMembers) app.activity.record({ action: 'member.role_changed', projectId: project.id, actor: p, target: { type: 'user', id: m.id }, details: { email: m.email, from: m.roleName, to: 'viewer', via: 'project_transfer' } })
    return c.json({ dryRun: false, changed: true, ...summary })
  })

  // ---------------------------------------------------------------- organization tokens
  // 0.20 (WS-V, R-05): tokens carry an optional agent policy (which MCP tools wait for a person), like project tokens.
  // TES-532: and an optional rate limit (requests per minute, REST and MCP), like project and instance tokens.
  const rateLimitOf = (v: unknown): number | null => {
    if (v === null) return null
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > 100_000) throw badRequest('rateLimit must be an integer between 1 and 100000 (requests per minute) or null (unlimited)')
    return v
  }
  const tokenOut = (t: ReturnType<typeof orgs.tokens>[number]) => ({ ...t, policySummary: describePolicy(t.agentPolicy), createdByEmail: t.createdBy ? app.admin.userById(t.createdBy)?.email ?? null : null })
  http.get('/v1/organizations/:oid/tokens', (c) => {
    const caller = orgCaller(app, P(c), c.req.param('oid'), 'administrator')
    c.header('Cache-Control', 'private, no-store')
    return c.json({ ...tokenPage(c.req.query(), orgs.tokens(caller.organization.id).map(tokenOut)), roles: ORGANIZATION_TOKEN_ROLES }) // TES-364: paging
  })
  http.post('/v1/organizations/:oid/tokens', async (c) => {
    const p = P(c)
    const caller = orgCaller(app, p, c.req.param('oid'), 'administrator', { write: true })
    human(caller, 'Creating an organization token')
    const b = await body(c)
    const role: OrganizationTokenRole = b.role ?? 'developer'
    if (!(ORGANIZATION_TOKEN_ROLES as readonly string[]).includes(role)) throw new SepareError(400, 'unknown_role', `Unknown organization token role "${String(b.role)}"`, { details: { allowed: ORGANIZATION_TOKEN_ROLES }, hint: 'administrator (admin of every project and the organization) or developer (creates projects; developer in every project)' })
    const label = String(b.label ?? '').trim() || 'Organization token'
    let expiresAt: string | null = null
    if (b.expiresInDays !== undefined && b.expiresInDays !== null) {
      if (!Number.isInteger(b.expiresInDays) || b.expiresInDays < 1 || b.expiresInDays > 3650) throw badRequest('expiresInDays must be an integer between 1 and 3650, or null (never)')
      expiresAt = new Date(Date.now() + b.expiresInDays * 864e5).toISOString()
    }
    const agentPolicy = b.policy === undefined || b.policy === null ? null : normalizePolicy(b.policy)
    const rateLimit = b.rateLimit === undefined ? null : rateLimitOf(b.rateLimit)
    // TES-596 (review): an administrator token administers the organization and every project in it: confirmed, and told.
    const capable = orgRoleAdministers(role)
    if (capable) await confirmAdminCredential(c, app, h, b, 'An organization token with the administrator role')
    assertCallerLive(c, app) // TES-597 (review M1): no await from here to the insert
    const { token, secret } = orgs.createToken({ organizationId: caller.organization.id, label, role, createdBy: caller.user?.id ?? null, expiresAt, agentPolicy, rateLimit })
    app.activity.record({ action: 'organization.token.created', organizationId: caller.organization.id, actor: p, target: { type: 'organization_token', id: token.id }, details: { label, role, prefix: token.prefix, ...(token.agentPolicy ? { policy: token.agentPolicy } : {}), ...(token.rateLimit ? { rateLimit: token.rateLimit } : {}) } })
    // TES-597 (review M2): the person whose session made it hears about it (once), the administrators of an administrator token too.
    const told = noticeTokenCreator(c, app, `An organization token "${label}" was created in ${caller.organization.name}`, `The organization token "${label}" (${token.prefix}…, ${role}) was created in ${caller.organization.name} from your session.`,
      `${studioUrl(app)}/organizations/${encodeURIComponent(caller.organization.id)}/settings/tokens`)
    if (capable) noticeAdminCredential(app, caller.user, `the administrator organization token "${label}" in ${caller.organization.name}`, { organizations: [caller.organization.id] }, told)
    return c.json({ token: tokenOut(token), secret, mcp: app.mcpSnippet(secret) }, 201)
  })
  http.patch('/v1/organizations/:oid/tokens/:id', async (c) => {
    const p = P(c)
    const caller = orgCaller(app, p, c.req.param('oid'), 'administrator', { write: true })
    human(caller, 'Changing an organization token')
    const t = orgs.token(caller.organization.id, c.req.param('id'))
    if (!t) throw notFound('Organization token', 'GET /v1/organizations/<id>/tokens lists them')
    const b = await body(c)
    const unknown = Object.keys(b).filter((k) => k !== 'policy' && k !== 'rateLimit' && !STEP_UP_FIELDS.includes(k)) // TES-596: the step-up's own fields
    if (unknown.length || !('policy' in b || 'rateLimit' in b)) throw new SepareError(400, 'bad_request', unknown.length ? `Unknown fields: ${unknown.join(', ')}` : 'Send { "policy": { "requireApproval": [...] } } (null for none) and/or { "rateLimit": <requests per minute> } (null for unlimited)', { details: { allowed: ['policy', 'rateLimit'] }, hint: 'Only the agent policy and the rate limit change; revoke and create a new token for another role or label' })
    const patch = {
      ...('policy' in b ? { policy: b.policy === null ? null : normalizePolicy(b.policy) } : {}),
      ...('rateLimit' in b ? { rateLimit: rateLimitOf(b.rateLimit) } : {}),
    }
    // TES-596 (review): fewer approvals on an administrator token is a wider credential.
    const widens = orgRoleAdministers(t.role) && 'policy' in patch && fewerApprovals(t.agentPolicy, patch.policy)
    if (widens) await confirmAdminCredential(c, app, h, b, 'Fewer approvals for an administrator organization token')
    orgs.updateToken(caller.organization.id, t.id, patch)
    if (widens) noticeAdminCredential(app, caller.user, `fewer approvals for the administrator organization token "${t.label}" in ${caller.organization.name}`, { organizations: [caller.organization.id] })
    const saved = orgs.token(caller.organization.id, t.id)!
    app.activity.record({ action: 'organization.token.updated', organizationId: caller.organization.id, actor: p, target: { type: 'organization_token', id: t.id }, details: { label: t.label, prefix: t.prefix, policy: saved.agentPolicy, rateLimit: saved.rateLimit } })
    return c.json({ token: tokenOut(saved) })
  })
  // TES-976: ?dryRun=true answers the live project tokens it created; ?derived=true revokes them with it.
  http.delete('/v1/organizations/:oid/tokens/:id', { whileReadOnly: true, dryRun: true }, (c) => {
    const p = P(c)
    const caller = orgCaller(app, p, c.req.param('oid'), 'administrator', { write: 'removes' })
    human(caller, 'Revoking an organization token')
    const t = orgs.token(caller.organization.id, c.req.param('id'))
    if (!t) throw notFound('Organization token', 'GET /v1/organizations/<id>/tokens lists them')
    const { dryRun, derived } = revocationOptions(c)
    if (dryRun) return c.json({ dryRun: true, ...derivedTokens(app, p, t.id) })
    const revoked = derived ? revokeDerivedTokens(app, p, { type: 'organization_token', id: t.id, label: t.label }) : null
    orgs.deleteToken(caller.organization.id, t.id)
    app.activity.record({ action: 'organization.token.deleted', organizationId: caller.organization.id, actor: p, target: { type: 'organization_token', id: t.id }, details: { label: t.label, prefix: t.prefix, ...(revoked ? { derivedTokens: revoked.derivedTokens.map((x) => x.id) } : {}) } })
    return revoked ? c.json({ ok: true, ...revoked }) : c.body(null, 204)
  })

  // ---------------------------------------------------------------- TES-446: agent connections that reach the organization
  // Administrators see every personal agent token and OAuth connection of people that reaches the organization's
  // projects, and revoke its part here (the rest of a cross-organization connection keeps working elsewhere).
  http.get('/v1/organizations/:oid/agent-connections', (c) => {
    const caller = orgCaller(app, P(c), c.req.param('oid'), 'administrator')
    c.header('Cache-Control', 'private, no-store')
    const svc = agents(app)
    const list = organizationConnections(app, caller.organization.id, svc.credentials, svc.oauth)
    return c.json({ connections: list, personalAgentAccess: caller.organization.settings.personalAgentAccess !== false })
  })
  const alreadyRevoked = () => new SepareError(409, 'already_revoked', 'This connection is already revoked in this organization', { hint: 'Nothing to do; the person can connect again if your organization allows personal agent access' })
  http.delete('/v1/organizations/:oid/agent-connections/:id', { whileReadOnly: true, dryRun: true }, (c) => {
    const p = P(c)
    const caller = orgCaller(app, p, c.req.param('oid'), 'administrator', { write: 'removes' })
    const svc = agents(app)
    const cid = c.req.param('id')
    const conn = organizationConnections(app, caller.organization.id, svc.credentials, svc.oauth).find((x) => x.id === cid)
    if (!conn) throw new SepareError(404, 'not_found', 'Agent connection not found in this organization', { hint: `GET /v1/organizations/${caller.organization.id}/agent-connections lists them` })
    // TES-976: the project tokens it left behind in this organization; the ones elsewhere are none of its business.
    const oid = caller.organization.id
    const credential = conn.kind === 'project_grant' ? svc.oauth.userGrants(conn.user.id).find((g) => g.id === conn.id)?.tokenId ?? conn.id : conn.id
    const { dryRun, derived } = revocationOptions(c)
    if (dryRun) return c.json({ dryRun: true, ...derivedTokens(app, p, credential, oid) })
    if (conn.status === 'revoked') throw alreadyRevoked()
    const revoked = derived ? revokeDerivedTokens(app, p, { type: conn.kind === 'personal_token' ? 'agent_token' : 'oauth_grant', id: credential, label: conn.client ?? conn.label }, oid) : null
    // A one-project OAuth grant lives entirely in this organization: it is disconnected. A personal credential loses its
    // part here only; elsewhere it keeps working.
    if (conn.kind === 'project_grant') svc.oauth.revokeGrant(conn.id)
    else if (!svc.credentials.revokePart(conn.id, caller.organization.id, caller.user?.id ?? null)) throw alreadyRevoked()
    app.activity.record({ action: 'agent_connection.revoked', organizationId: caller.organization.id, actor: p, target: { type: conn.kind === 'project_grant' ? 'oauth_grant' : 'agent_token', id: conn.id },
      details: { kind: conn.kind, label: conn.label, client: conn.client, user: conn.user.email, ...(revoked ? { derivedTokens: revoked.derivedTokens.map((t) => t.id) } : {}) } })
    return c.json({ ok: true, ...revoked, connection: { ...conn, status: 'revoked' as const, revokedAt: nowIso() } })
  })

  // ---------------------------------------------------------------- modules, audit
  // 0.121: usage and quotas are part of GET /v1/organizations/:oid (organization.quotas, usage); its own route is gone.
  // TES-517 (B12): the organization's switches. Body: { modules | plugins: { "<name>": false } } turns a name off for the
  // organization's projects; true or null inherits the instance again. The answer lists every name with the level that decided.
  const pluginStates = (oid: string) => [...app.plugins.plugins.values()].flatMap(switchRows).map((r) => ({ ...r, ...pluginState(app, r.name, { organizationId: oid }) }))
  http.patch('/v1/organizations/:oid/modules', async (c) => {
    const p = P(c)
    const caller = orgCaller(app, p, c.req.param('oid'), 'administrator', { write: true })
    const changes = checkModuleChanges((await body(c)).modules)
    const stored = setOrganizationModules(app, caller.organization.id, changes)
    app.activity.record({ action: 'organization.modules', organizationId: caller.organization.id, actor: p, target: { type: 'organization', id: caller.organization.id }, details: { changes } })
    return c.json({ modules: moduleStates(app, undefined, caller.organization.id), stored: stored ?? {} })
  })
  http.patch('/v1/organizations/:oid/plugins', async (c) => {
    const p = P(c)
    const caller = orgCaller(app, p, c.req.param('oid'), 'administrator', { write: true })
    const changes = checkSwitchChanges((await body(c)).plugins, PLUGIN_NAME, 'plugins')
    const stored = setOrganizationPlugins(app, caller.organization.id, changes)
    app.activity.record({ action: 'organization.plugins', organizationId: caller.organization.id, actor: p, target: { type: 'organization', id: caller.organization.id }, details: { changes } })
    return c.json({ plugins: pluginStates(caller.organization.id), stored: stored ?? {} })
  })
}
