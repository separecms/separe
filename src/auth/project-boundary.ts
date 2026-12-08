// TES-743 (F3): what a caller without access to a project learns about it. Organization routes and MCP already answer
// the same for "not yours" and "does not exist" (organization_not_found, project_not_allowed); project routes follow
// the same rule here, with one exception that is public by design: the published content of a public dataset.
//
// The rule (docs/self-hosting/security.md § Projects a caller cannot see):
//  - A caller without access is anyone with no permission in the project: anonymous callers, people of other
//    organizations, tokens of other projects or organizations, credentials whose scope leaves the project out.
//  - A project without a public dataset is invisible to them: every refusal (401, 403, a 404 of something inside it,
//    archived, suspended) is the answer for an unknown id, 404 not_found "Project <id> not found", byte for byte.
//  - A project with a public dataset is public (anyone can read that dataset, so its id is no secret):
//    - management API (/v1/projects/:id/…): anonymous callers keep the route's answer (401 "Authentication required",
//      a bad signature of a file link); signed-in callers and tokens without access get the 404 of an unknown project;
//    - delivery API (/p/:id/…): a private dataset answers like a missing one (404 "Dataset <name> not found"), and
//      other refusals become a 403 that names no role, permission or draft of the project (anonymous: the route's 401).
//  - Members of the project with too low a role keep the precise answer (the permission they lack and how to get it).
// Public form intake (/p/:id/:ver/forms/…) keeps its own answers: a website's visitors post there without a token.
import type { App } from '../server/context.ts'
import type { Principal } from './permissions.ts'
import { SepareError } from '../lib/errors.ts'
import { knownToOrganization } from '../organizations/access.ts'

/** The answer for a project the caller cannot see, whether it exists or not. */
export const projectNotFound = (pid: string) => new SepareError(404, 'not_found', `Project ${pid} not found`, {
  details: { project: pid },
  hint: 'Check the project id: GET /v1/projects (MCP list_projects) lists the projects you can use. A project you have no access to answers like an unknown one: sign in, or send a token of that project',
})

/** The answer for a dataset the caller cannot see: unknown, or private without a credential that reads it. */
export const datasetNotFound = (pid: string, name: string | undefined) => new SepareError(404, 'not_found', `Dataset "${name ?? ''}" not found`, {
  details: { dataset: name ?? '' },
  hint: `Check the name: GET /v1/projects/${pid} (MCP get_project_context) lists the datasets you can use. A private dataset answers like an unknown one without a credential that reads it: send Authorization: Bearer <token> with content:read on it`,
})

/** A caller outside a public project (a token or a person of another project or organization) that tried more than a public read. */
export const noProjectAccess = (pid: string) => new SepareError(403, 'forbidden', `This credential has no access to project ${pid}`, {
  hint: 'Published content of public datasets is readable without a token; anything else needs a token of this project or a member\'s session. GET /v1/projects lists the projects this credential can use',
})

/** Does the project have a dataset anyone may read (its id and those dataset names are public then)? */
export function isPublicProject(app: App, pid: string): boolean {
  return app.admin.datasets(pid).some((d) => d.visibility === 'public')
}

/**
 * Does the principal belong to the project: any permission in it (members, its tokens, organization administrators and
 * tokens, the instance admin), or a token or membership of the project whose permissions are switched off for now (a
 * token of a disabled AI agent, a member whose custom role was emptied)? Those learn why, not "not found".
 */
export function reachesProject(app: App, p: Principal | undefined, pid: string): boolean {
  if (!p || p.kind === 'anonymous') return false
  if (p.kind === 'token' && p.token.projectId === pid && (!p.token.credential || p.token.credential === 'project')) return true
  // A member of the project, or of its organization (whose project list names it anyway).
  if (p.kind === 'user' && (app.identity.store.grant(pid, p.user.id) || knownToOrganization(app, app.admin.project(pid)?.organizationId, p.user.id))) return true
  try { return app.identity.access(p, pid).perms.size > 0 } catch { return false }
}

const FORM_INTAKE = /^\/p\/[^/]+\/[^/]+\/forms\/[^/]+\/[^/]+\/?$/
const MANAGEMENT = /^\/v1\/projects\/([^/]+)(?:\/|$)/
const DELIVERY = /^\/p\/([^/]+)\/[^/]+(?:\/|$)/
/** The dataset of a delivery path whose route names one (data, assets, search, preview and calendar routes). */
const DATASET_IN_PATH = /^\/p\/[^/]+\/[^/]+\/(?:data\/[a-z-]+|assets|search|preview|calendar)\/([^/?]+)/
const safeDecode = (s: string) => { try { return decodeURIComponent(s) } catch { return s } }

/** Errors that say something about the project or what is in it (the others, such as module_disabled or a 400, do not depend on it). */
const revealing = (err: SepareError) => err.status === 401 || err.status === 403 || (err.status === 404 && err.code === 'not_found')
  || err.code === 'project_archived' || err.code === 'organization_suspended'

/**
 * The answer a refused request of a caller without access to the project gets instead of the route's own error, or
 * null when the route's error stands (insiders, public paths, errors that do not depend on the project). Called by
 * the HTTP error handler for every error on a project route, so every route follows the rule.
 */
export function boundaryAnswer(app: App, p: Principal | undefined, path: string, err: SepareError, dataset?: string): SepareError | null {
  // No principal yet: the request was refused while its credential was checked (a bad token, an agent policy), the
  // same answer whether the project exists or not.
  if (!p || !revealing(err) || FORM_INTAKE.test(path)) return null
  const management = MANAGEMENT.exec(path)
  const delivery = management ? null : DELIVERY.exec(path)
  const pid = management ? safeDecode(management[1]) : delivery ? safeDecode(delivery[1]) : null
  if (!pid || !app.admin.project(pid) || reachesProject(app, p, pid)) return null
  const anonymous = !p || p.kind === 'anonymous'
  if (!isPublicProject(app, pid)) return projectNotFound(pid)
  if (management) return anonymous ? null : projectNotFound(pid)
  // The delivery API of a public project.
  const inPath = DATASET_IN_PATH.exec(path)?.[1]
  const name = dataset ?? (inPath ? safeDecode(inPath) : undefined)
  if (name && app.admin.dataset(pid, name)?.visibility !== 'public') return datasetNotFound(pid, name)
  if (anonymous) return null
  if (err.status === 401 || err.status === 403) return noProjectAccess(pid)
  if (err.code === 'organization_suspended') return new SepareError(423, 'organization_suspended', 'This project is read-only for now', { hint: 'Try again later' })
  return null
}
