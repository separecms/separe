// Helpers for CLI commands that open a data directory in-process.
import type { App } from '../server/context.ts'
import { SepareError } from '../lib/errors.ts'

/** What an unknown project id means in a data directory: TES-925, it may be in the trash. */
export function unknownProject(app: App, project: string, otherwise: string): { message: string; hint: string } {
  const t = app.admin.trashedProject(project)
  return t ? { message: `Project ${project} (${t.name}) is deleted`, hint: `Restore it in the Studio first: Server admin › Deleted projects (separe-server project list --deleted lists them)` }
    : { message: `Unknown project ${project}`, hint: otherwise }
}

/** The project a local command works on: --project, or the only project of the data directory. */
export function localProjectId(app: App, project: string | undefined, hint = 'SEPARE_DATA_DIR selects the data directory'): string {
  const all = app.admin.listProjects()
  // TES-450: an unknown --project names the projects of this data directory.
  if (project && app.admin.inTrash(project)) { const u = unknownProject(app, project, ''); throw new SepareError(404, 'not_found', u.message, { hint: u.hint }) }
  if (project && !app.admin.project(project)) throw new SepareError(404, 'not_found', `Project ${project} not found`, { hint: `${all.length ? `Projects: ${all.map((p) => `${p.id} (${p.name})`).join(', ')}` : 'This data directory has no projects'}. ${hint}` })
  if (project) return project
  if (all.length === 1) return all[0].id
  // Ids are random, so each comes with the project's name: "wneoqtu2 (Demo site)".
  if (all.length) throw new SepareError(400, 'bad_request', `This data directory has ${all.length} projects: pass --project <id>`, { hint: `Projects: ${all.map((p) => `${p.id} (${p.name})`).join(', ')}. ${hint}` })
  throw new SepareError(400, 'bad_request', 'No projects in this data directory', { hint: `Create one in the Studio, with separe init --project <name>, or the demo with separe demo. ${hint}` })
}
