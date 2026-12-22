// TES-925: the backup policy of an organization (Organization › Settings › Backups): the policy, its targets, the
// overview of every project, the history and "Run now". Administrators of the organization and instance admins; agents
// read (MCP: get_organization { backups: true }), and what changes backups is a person's (src/auth/agent-boundaries.ts,
// 'backup-targets'). The rules are in src/backups/organization.ts. Guide: docs/guides/organization-backups.md.
import type { Context } from 'hono'
import type { Env, Http, Helpers } from './shared.ts'
import type { App } from '../context.ts'
import { env } from '../../config.ts'
import { SepareError, notFound } from '../../lib/errors.ts'
import { dataops } from '../../dataops/service.ts'
import { organizationBackups, type PolicyInput } from '../../backups/organization.ts'
import { deleteKept, keptProjects, keptSummary, keptView } from '../../backups/kept.ts'
import { projectBackupsDisabled, projectPolicy } from '../../backups/policy.ts'
import { serverBackups } from '../../backups/service.ts'
import { historyFilter } from './backups.ts'
import { callerProjectIds, type OrgCaller } from '../../organizations/access.ts'

export function registerOrganizationBackups(http: Http, app: App, h: Helpers) {
  const B = '/v1/organizations/:oid/backups'
  const svc = () => organizationBackups(app)
  const caller = (c: Context<Env>, write = false): OrgCaller => {
    c.header('Cache-Control', 'private, no-store')
    return h.levelCaller(c, 'organization', { write, limited: !write }).org!
  }
  const by = (o: OrgCaller) => o.user?.id ?? (o.token ? `token:${o.token.label}` : null)
  const record = (c: Context<Env>, o: OrgCaller, action: string, target: { type: string; id: string }, details: object) =>
    app.activity.record({ action, organizationId: o.organization.id, actor: c.get('principal'), target, details } as Parameters<App['activity']['record']>[0])

  // The policy (its targets by name) and every project with its last success, next run and failure, problems first.
  http.get(B, (c) => {
    const o = caller(c)
    const ids = o.projects ? callerProjectIds(app, o) : null // TES-714: a connection limited to some projects sees those
    const policy = svc().view(o.organization.id)
    return c.json({ policy: ids ? { ...policy, leftOut: policy.leftOut.filter((x) => ids.includes(x.projectId)) } : policy, suspended: !!o.organization.suspendedAt, ...svc().overview(o.organization.id, { projectIds: ids }), ...(ids ? {} : { kept: keptSummary(keptProjects(app, o.organization.id)) }) })
  })
  // PATCH: only the fields given change. dryRun: what it would cover, pause and release; nothing is saved.
  http.patch(B, { dryRun: true }, async (c) => {
    const o = caller(c, true)
    const b = await h.body<PolicyInput & { dryRun?: boolean }>(c)
    const before = svc().store.policy(o.organization.id)?.enabled ?? false
    const { dryRun, ...input } = b
    const r = svc().save(o.organization.id, input, by(o), dryRun === true || h.bool(c.req.query('dryRun')))
    if (!r.dryRun) {
      record(c, o, 'organization.backup.policy', { type: 'organization', id: o.organization.id }, { fields: Object.keys(input), enabled: r.policy.enabled, turnedOn: r.policy.enabled && !before, projects: r.plan.covered.length, leftOut: r.plan.leftOut.length })
    }
    return c.json(r)
  })

  // ---------------------------------------------------------------- the snapshots of projects deleted for good (src/backups/kept.ts)
  http.get(`${B}/kept`, (c) => {
    c.header('Cache-Control', 'private, no-store')
    const o = h.levelCaller(c, 'organization', { limited: false }).org!
    return c.json(keptView(app, o.organization.id))
  })
  // ?confirm=<the project's name>[&target=<id>][&forget=true][&dryRun=true]: before their date; a person's.
  http.delete(`${B}/kept/:projectId`, { dryRun: true }, async (c) => {
    const o = caller(c, true)
    assertPerson(c)
    return c.json(await deleteKept(app, keptRequest(c, h, o.organization.id)))
  })

  // ---------------------------------------------------------------- targets
  http.get(`${B}/kinds`, (c) => { caller(c); return c.json({ kinds: svc().kinds(), secretKeyConfigured: env.isSet('SEPARE_SECRET_KEY') }) })
  // Their configuration (never a secret): whoever sets the organization's backups, not a connection limited to some projects.
  http.get(`${B}/targets`, (c) => {
    c.header('Cache-Control', 'private, no-store')
    const o = h.levelCaller(c, 'organization', { limited: false }).org!
    const names = new Set(svc().store.policy(o.organization.id)?.targets ?? [])
    return c.json({ targets: svc().listTargets(o.organization.id).map((t) => ({ ...t, inPolicy: names.has(t.id) })), secretKeyConfigured: env.isSet('SEPARE_SECRET_KEY') })
  })
  // Settings that reach the host itself (directories, rclone remotes, env: references) are the instance admin's, as for projects.
  const actor = (o: OrgCaller) => ({ instanceAdmin: o.superadmin })
  http.post(`${B}/targets`, async (c) => {
    const o = caller(c, true)
    const target = svc().createTarget(o.organization.id, await h.body(c), actor(o))
    record(c, o, 'organization.backup.target.created', { type: 'backup_target', id: target.id }, { name: target.name, kind: target.kind })
    return c.json({ target }, 201)
  })
  http.patch(`${B}/targets/:id`, async (c) => {
    const o = caller(c, true)
    const target = svc().updateTarget(o.organization.id, c.req.param('id'), await h.body(c), actor(o))
    record(c, o, 'organization.backup.target.updated', { type: 'backup_target', id: target.id }, { name: target.name, kind: target.kind })
    return c.json({ target })
  })
  http.delete(`${B}/targets/:id`, (c) => {
    const o = caller(c, true)
    const t = svc().deleteTarget(o.organization.id, c.req.param('id'))
    record(c, o, 'organization.backup.target.deleted', { type: 'backup_target', id: t.id }, { name: t.name, kind: t.kind })
    return c.json({ ok: true })
  })
  http.post(`${B}/targets/:id/test`, async (c) => { const o = caller(c, true); return c.json(await dataops(app).testOrganizationTarget(o.organization.id, c.req.param('id'))) })

  // ---------------------------------------------------------------- runs
  // One project's backup now, as the schedule makes it (every target, then the retention): to check a repaired target.
  http.post(`${B}/run`, async (c) => {
    const o = caller(c, true)
    const { projectId } = await h.body<{ projectId?: unknown }>(c)
    const project = typeof projectId === 'string' ? app.admin.project(projectId) : undefined
    if (!project || project.organizationId !== o.organization.id) throw notFound(`Project ${String(projectId ?? '')} in this organization`)
    const off = projectPolicy(app, project.id)
    if (off) throw projectBackupsDisabled(project.id, off)
    svc().sync()
    const state = await svc().run(project.id, dataops(app).snapshots)
    if (!state) throw new SepareError(409, 'project_not_covered', `The backup policy does not cover "${project.name}"`, { hint: 'Turn the policy on, or take the project off the list of projects left out' })
    return c.json({ projectId: project.id, ok: state.lastStatus === 'ok', error: state.lastError, snapshotId: state.lastSnapshotId, lastSuccessAt: state.lastSuccessAt, nextRunAt: state.nextRunAt })
  })
  // Every backup of the organization's projects (the policy's, their own and the server's safety snapshots), newest first.
  http.get(`${B}/history`, (c) => {
    const o = caller(c)
    const q = c.req.query()
    const ids = callerProjectIds(app, o)
    if (q.project && !ids.includes(q.project)) throw notFound(`Project ${q.project} in this organization`)
    return c.json(serverBackups(app).history({ ...historyFilter(q), kind: 'project', projectIds: ids }))
  })
}

/** Deleting backups needs a person signed in to the Studio (the snapshots a deleted project left, here and in ./backups.ts). */
export function assertPerson(c: Context<Env>) {
  const p = c.get('principal')
  if (c.get('internal') || p.kind !== 'user' || p.agent) throw new SepareError(403, 'human_required', 'Deleting snapshots needs a person signed in to the Studio; agents and tokens cannot do this', { hint: 'Read them with GET /v1/organizations/<id>/backups/kept, and ask an administrator of the organization: Organization settings › Backups' })
}
export const keptRequest = (c: Context<Env>, h: Helpers, organizationId: string | null): Parameters<typeof deleteKept>[1] => ({
  organizationId, projectId: c.req.param('projectId')!, target: c.req.query('target'), confirm: c.req.query('confirm'), forget: h.bool(c.req.query('forget')), dryRun: h.bool(c.req.query('dryRun')), actor: c.get('principal'),
})
