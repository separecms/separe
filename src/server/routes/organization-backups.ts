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
import { projectBackupsDisabled, projectPolicy } from '../../backups/policy.ts'
import { serverBackups } from '../../backups/service.ts'
import { historyPaging, type RunStatus } from '../../backups/store.ts'
import { callerProjectIds, type OrgCaller } from '../../organizations/access.ts'

const STATUSES = ['ok', 'error', 'skipped']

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
    return c.json({ policy: ids ? { ...policy, leftOut: policy.leftOut.filter((x) => ids.includes(x.projectId)) } : policy, suspended: !!o.organization.suspendedAt, ...svc().overview(o.organization.id, { projectIds: ids }) })
  })
  // PATCH: only the fields given change. dryRun: what it would cover, pause and release; nothing is saved.
  http.patch(B, async (c) => {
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
    if (q.status && !STATUSES.includes(q.status)) throw new SepareError(400, 'bad_request', `status must be one of ${STATUSES.join(', ')}`)
    const ids = callerProjectIds(app, o)
    if (q.projectId && !ids.includes(q.projectId)) throw notFound(`Project ${q.projectId} in this organization`)
    return c.json(serverBackups(app).history({ kind: 'project', projectIds: q.projectId ? [q.projectId] : ids, status: (q.status || undefined) as RunStatus | undefined, source: q.source || undefined, paging: historyPaging(q) }))
  })
}
