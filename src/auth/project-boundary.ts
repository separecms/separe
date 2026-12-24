// TES-743 (F3): what a caller without access to a project learns about it. Organization routes and MCP already answer
// the same for "not yours" and "does not exist" (organization_not_found, project_not_allowed); project routes follow
// the same rule here, with one exception that is public by design: the published content of a public dataset.
//
// The rule (docs/self-hosting/security.md § Projects a caller cannot see):
//  - A caller without access is anyone with no permission in the project: anonymous callers, people of other
//    organizations, tokens of other projects or organizations, credentials whose scope leaves the project out.
//  - A project without a public dataset is invisible to them: every refusal (401, 403, a 404 of something inside it,
//    archived, suspended) is the answer for an unknown id, 404 not_found "Project <id> not found", byte for byte.
//  - TES-902 (the owner's decision, 2026-12-20): people and tokens without access get that answer on every route of
//    every project, management (/v1/projects/:id/…) and delivery (/p/:id/…) alike, even when the project is public.
//  - A project with a public dataset is public to anonymous callers (anyone can read that dataset, so its id is no
//    secret): they keep the route's answer (401 "Authentication required", a bad signature of a file link), except
//    that a private dataset of the delivery API answers like a missing one (404 "Dataset <name> not found").
//  - TES-915: the same holds for a malformed request. A route that looks at the project before it validates the request
//    would answer 400 for a project that exists and 404 for an unknown one, and the other way round when it validates
//    first. So every client error of a caller without access is the answer for an unknown project, for real and unknown
//    ids, whatever the route checked first, and without the headers the route had set by then.
//  - Members of the project with too low a role keep the precise answer (the permission they lack and how to get it).
// Three kinds of routes keep (some of) their own answers, listed below: public form intake, routes that carry their own
// credential, and the reads of a public dataset. test/project-boundary.test.ts walks every registered project route.
import type { App } from '../server/context.ts'
import { userReaches, type Principal } from './permissions.ts'
import { SepareError } from '../lib/errors.ts'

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

/** The one answer of an incoming hook's URL without a matching key: unknown project, automation or key, archived, switched off. */
export const hookNotFound = () => new SepareError(404, 'not_found', 'Not found', { hint: 'Check the hook URL: a rotated key, a disabled automation or one without an incoming trigger answers 404' })

/** Does the project have a dataset anyone may read (its id and those dataset names are public then)? */
export function isPublicProject(app: App, pid: string): boolean {
  return app.admin.datasets(pid).some((d) => d.visibility === 'public')
}

/**
 * Does the principal belong to the project: any permission in it (members, its tokens, organization administrators and
 * tokens, the instance admin), or a token or membership of the project whose permissions are switched off for now (a
 * token of a disabled AI agent, a member whose custom role was emptied)? Those learn why, not "not found". TES-902: a
 * person of the project's organization who is not a member of the project is outside it (the organization's project
 * list does not name it to them either).
 */
export function reachesProject(app: App, p: Principal | undefined, pid: string): boolean {
  if (!p || p.kind === 'anonymous') return false
  if (p.kind === 'token' && p.token.projectId === pid && (!p.token.credential || p.token.credential === 'project')) return true
  if (p.kind === 'user' && app.identity.store.grant(pid, p.user.id) && userReaches(p.user, app.identity.orgs.ofProject(pid))) return true // a member of the project (TES-582: whose session opens it)
  try { return app.identity.access(p, pid).perms.size > 0 } catch { return false }
}

/** Public form intake: a website's visitors post there without a token, so it keeps its own answers. */
const FORM_INTAKE = /^\/p\/[^/]+\/[^/]+\/forms\/[^/]+\/[^/]+\/?$/
/** Incoming automation hooks: the key in the URL is the credential, and every refusal before it matched is hookNotFound(). */
const HOOK = /^\/p\/[^/]+\/[^/]+\/automations\/[^/]+\/hooks\/[^/]+\/?$/
const AFTER_HOOK_KEY = new Set([400, 401, 413, 422, 429])
/**
 * Other routes whose request carries its own credential (a provider's signature, a feed or file link): callers have
 * no other access to the project. A wrong credential is answered like an unknown project; what the route says after it
 * accepted the credential (a malformed event, a rate limit, an expired link) is for its holder.
 */
const OWN_CREDENTIAL = /^\/p\/[^/]+\/[^/]+\/(?:email\/events\/|chat\/[^/]+\/events$|calendar-feed\/|comments\/[^/]+\/attachments\/)|^\/v1\/projects\/[^/]+\/discussions\/attachments\//
/** Delivery routes that read the published content of a public dataset for anyone, with or without a credential. */
const PUBLIC_READ = /^\/p\/[^/]+\/[^/]+\/(?:data\/(?:query|graphql|doc|live)\/|search\/|sites$|routes\/|feeds\/|i18n\/dictionary$|profiles\/)/
const MANAGEMENT = /^\/v1\/projects\/([^/]+)(?:\/|$)/
const DELIVERY = /^\/p\/([^/]+)\/[^/]+(?:\/|$)/
/** The dataset of a delivery path whose route names one (data, assets, search, preview and calendar routes). */
const DATASET_IN_PATH = /^\/p\/[^/]+\/[^/]+\/(?:data\/[a-z-]+|assets|search|preview|calendar)\/([^/?]+)/
const safeDecode = (s: string) => { try { return decodeURIComponent(s) } catch { return s } }

/** Refusals and missing things: they say something about the project or what is in it on every route. */
const refusal = (err: SepareError) => err.status === 401 || err.status === 403 || (err.status === 404 && err.code === 'not_found')
  || err.code === 'project_archived' || err.code === 'organization_suspended'

/**
 * The answer a refused or malformed request of a caller without access to the project gets instead of the route's own
 * error, or null when the route's error stands (insiders, public paths, server errors). Called by the HTTP error handler
 * for every error on a project route, so every route follows the rule.
 */
export function boundaryAnswer(app: App, p: Principal | undefined, method: string, path: string, err: SepareError, dataset?: string): SepareError | null {
  // No principal yet: the request was refused while its credential was checked (a bad token, an agent policy), the
  // same answer whether the project exists or not. A 5xx is the server's state (maintenance), not the project's. TES-902:
  // form intake is the POST (and its preflight) only; the submissions list at …/forms/<dataset>/submissions has the same
  // shape and is a read like any other.
  if (!p || err.status >= 500 || ((method === 'POST' || method === 'OPTIONS') && FORM_INTAKE.test(path))) return null
  if (OWN_CREDENTIAL.test(path) && !refusal(err) && err.status !== 404) return null
  const management = MANAGEMENT.exec(path)
  const delivery = management ? null : DELIVERY.exec(path)
  const pid = management ? safeDecode(management[1]) : delivery ? safeDecode(delivery[1]) : null
  if (!pid || reachesProject(app, p, pid)) return null
  if (HOOK.test(path)) return AFTER_HOOK_KEY.has(err.status) ? null : hookNotFound()
  if (!app.admin.project(pid) || !isPublicProject(app, pid)) return projectNotFound(pid)
  const inPath = delivery ? DATASET_IN_PATH.exec(path)?.[1] : undefined
  const name = delivery ? dataset ?? (inPath ? safeDecode(inPath) : undefined) : undefined
  const hidden = !!name && app.admin.dataset(pid, name)?.visibility !== 'public'
  // TES-902: people and tokens outside the project get the answer of an unknown project on every route, public or not.
  // Only a mistake in a read that would have worked (a query with a syntax error on a public dataset) is named.
  if (p.kind !== 'anonymous') return PUBLIC_READ.test(path) && !hidden && !refusal(err) ? null : projectNotFound(pid)
  // An anonymous caller of a public project: a private dataset of the delivery API is a missing one, for a malformed
  // request too; any other refusal stands (401 "Authentication required" says nothing about the project).
  return hidden ? datasetNotFound(pid, name) : null
}
