// TES-925: the trash of projects (src/projects/trash.ts). The delete itself is DELETE /v1/projects/:pid (./projects.ts).
//   GET    /v1/organizations/:oid/deleted-projects                the organization's deleted projects (its administrators)
//   POST   /v1/organizations/:oid/deleted-projects/:id/restore    { dryRun? }: bring one back
//   DELETE /v1/organizations/:oid/deleted-projects/:id?confirm=<name>[&snapshots=delete]   for good
//   GET    /v1/instance/deleted-projects                          every organization's, and the setting (instance admins)
//   PATCH  /v1/instance/deleted-projects                          { days, dryRun? }
// Agents and tokens may read the lists as far as they administer the organization; restoring, deleting for good and the
// setting are a person's in the Studio (src/auth/agent-boundaries.ts, and the check here for every caller).
import type { Context } from 'hono'
import type { App } from '../context.ts'
import { dryRunOf, noStore, objectBody, type Env, type Helpers, type Http } from './shared.ts'
import { SepareError, badRequest } from '../../lib/errors.ts'
import { projectNotFound } from '../../auth/project-boundary.ts'
import { orgCaller, type OrgCaller } from '../../organizations/access.ts'
import { organizationPrincipal } from './organizations.ts'
import { projectTrashSettings, purgeProject, restoreProject, setProjectTrashDays, trashedProjectView } from '../../projects/trash.ts'

export function registerDeletedProjects(http: Http, app: App, h: Helpers) {
  const O = '/v1/organizations/:oid/deleted-projects'
  const I = '/v1/instance/deleted-projects'

  /** The administrator who acts, and the deleted project of their organization. */
  const place = (c: Context<Env>, what: string) => {
    const principal = organizationPrincipal(app, c.get('principal'))
    const caller: OrgCaller = orgCaller(app, principal, c.req.param('oid')!, 'administrator', { write: true })
    if (caller.agent || c.get('internal')) throw new SepareError(403, 'human_required', `${what} needs a person signed in to the Studio; agents and tokens cannot do this`, { hint: 'Ask an administrator of the organization: Organization settings › Deleted projects' })
    const p = app.admin.trashedProject(c.req.param('id')!)
    if (!p || p.unfinished || p.organizationId !== caller.organization.id) throw projectNotFound(c.req.param('id')!)
    return { principal, project: p }
  }

  http.get(O, (c) => {
    const caller = orgCaller(app, organizationPrincipal(app, c.get('principal')), c.req.param('oid'), 'administrator')
    noStore(c)
    return c.json({ days: projectTrashSettings(app).days, projects: app.admin.trashedProjects(caller.organization.id).map((p) => trashedProjectView(app, p)) })
  })

  http.post(`${O}/:id/restore`, { dryRun: true }, async (c) => {
    const { principal, project } = place(c, 'Restoring a project')
    const { dry } = dryRunOf(c, await objectBody(h, c))
    noStore(c)
    return c.json(await restoreProject(app, project.id, { actor: principal, dryRun: dry }))
  })

  http.delete(`${O}/:id`, async (c) => {
    const { principal, project } = place(c, 'Deleting a project for good')
    if (c.req.query('confirm') !== project.name) throw badRequest('Pass ?confirm=<the name of the project> to delete it for good', undefined, 'This cannot be undone')
    noStore(c)
    return c.json({ ok: true, ...(await purgeProject(app, project.id, { actor: principal, snapshots: snapshotsToo(c) })) })
  })

  http.get(I, (c) => {
    h.instanceAdmin(c); noStore(c)
    return c.json({ settings: projectTrashSettings(app), projects: app.admin.trashedProjects().map((p) => trashedProjectView(app, p)) })
  })

  http.patch(I, { dryRun: true }, async (c) => {
    h.instanceAdmin(c); noStore(c)
    const { dry, rest } = dryRunOf(c, await objectBody(h, c))
    const from = projectTrashSettings(app).days
    const settings = setProjectTrashDays(app, rest.days, { dryRun: dry })
    if (!dry && settings.days !== from) app.activity.record({ action: 'instance.project_trash_updated', actor: c.get('principal'), target: { type: 'instance', id: 'project-trash' }, details: { days: settings.days, from } })
    return c.json({ settings, ...(dry ? { dryRun: true } : {}) })
  })
}

/** ?snapshots=delete: the project's snapshots go too (default: they stay where they are). */
export function snapshotsToo(c: Context<Env>): boolean {
  const v = c.req.query('snapshots')
  if (v !== undefined && v !== 'delete' && v !== 'keep') throw badRequest('snapshots must be keep or delete', { snapshots: v })
  return v === 'delete'
}
