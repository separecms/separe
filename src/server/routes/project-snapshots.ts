// TES-925: a new project from a snapshot of a project of the organization, also of a deleted one (src/projects/from-snapshot.ts).
//   GET  /v1/organizations/:oid/project-snapshots                          the projects that have snapshots: live, deleted, gone
//   GET  /v1/organizations/:oid/project-snapshots/:source                  the snapshots of one of them, on every target
//   POST /v1/organizations/:oid/project-snapshots/:source/:id/new-project  { target?, name?, dryRun? }
// For administrators of the organization. An agent of one reads and previews (dryRun); making the project is a person's
// in the Studio, as every restore (src/auth/agent-boundaries.ts, and the check here for every caller).
import type { Context } from 'hono'
import type { App } from '../context.ts'
import { dryRunOf, noStore, objectBody, type Env, type Helpers, type Http } from './shared.ts'
import { SepareError, badRequest } from '../../lib/errors.ts'
import { orgCaller } from '../../organizations/access.ts'
import { organizationPrincipal } from './organizations.ts'
import { newProjectFromSnapshot, sourceProject, sourceProjects, sourceSnapshots, type Asker } from '../../projects/from-snapshot.ts'

export function registerProjectSnapshots(http: Http, app: App, h: Helpers) {
  const S = '/v1/organizations/:oid/project-snapshots'

  const asker = (c: Context<Env>, write = false) => {
    const principal = organizationPrincipal(app, c.get('principal'))
    const caller = orgCaller(app, principal, c.req.param('oid')!, 'administrator', { write })
    noStore(c)
    return { principal, caller, by: { organizationId: caller.organization.id, instanceAdmin: caller.superadmin } satisfies Asker }
  }

  http.get(S, async (c) => c.json({ projects: await sourceProjects(app, asker(c).by) }))

  http.get(`${S}/:source`, async (c) => {
    const { by } = asker(c)
    const project = await sourceProject(app, by, c.req.param('source'))
    return c.json({ project, ...await sourceSnapshots(app, by, project) })
  })

  http.post(`${S}/:source/:id/new-project`, { dryRun: true }, async (c) => {
    asker(c) // who may ask, before anything of the request is read
    const { dry, rest } = dryRunOf(c, await objectBody(h, c))
    const { principal, caller, by } = asker(c, !dry)
    if (!dry && (caller.agent || c.get('internal'))) {
      throw new SepareError(403, 'human_required', 'Making a project from a snapshot needs a person signed in to the Studio; agents and tokens can only preview it', {
        hint: 'Send dryRun: true for the preview, and ask an administrator of the organization to run it: Organization settings › Backups' })
    }
    const unknown = Object.keys(rest).filter((k) => k !== 'target' && k !== 'name')
    if (unknown.length) throw badRequest(`Unknown field "${unknown[0]}"`, { unknown }, 'Fields: target, name, dryRun')
    const r = await newProjectFromSnapshot(app, by, { projectId: c.req.param('source'), snapshotId: c.req.param('id'), target: rest.target, name: rest.name, dryRun: dry,
      owner: caller.user, author: caller.user?.id ?? caller.token?.id ?? 'system', actor: principal })
    return c.json(r, dry ? 200 : 201)
  })
}
