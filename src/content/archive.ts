// WS-G (TES-209): archived projects are read-only. Every write path asks here: content writes through the gate in
// ./gate.ts (the write pipeline, dry runs included so agents learn it before they try, and the store commit, the backstop
// for imports, forms, uploads, jobs), schema saves, and the HTTP guard for the other project routes (src/server/http.ts).
// Reads and delivery keep working.
import { SepareError } from '../lib/errors.ts'
import { projectNotFound } from '../auth/project-boundary.ts' // TES-925
import { organizationSuspended } from '../organizations/access.ts' // 0.18 (WS-O1)

interface ArchiveLookup {
  /** TES-925: true while the project is in the trash: every write is refused as for an unknown project (work that was under way). */
  inTrash?(projectId: string): boolean
  isArchived(projectId: string): boolean
  /** 0.18 (WS-O1): the project's organization while it is suspended (its projects are read-only), else null. */
  suspendedOrganization?(projectId: string): { id: string; name: string } | null
}

export function projectArchived(projectId: string): SepareError {
  return new SepareError(409, 'project_archived', `Project ${projectId} is archived and read-only`, {
    details: { projectId },
    hint: `Unarchive it first: POST /v1/projects/${projectId}/archive { "archived": false }, the MCP tool set_project_archived { archived: false }, or Settings › General in the Studio. Reads and the delivery API keep working while it is archived.`,
  })
}

export function assertWritable(admin: ArchiveLookup, projectId: string): void {
  if (admin.inTrash?.(projectId)) throw projectNotFound(projectId)
  if (admin.isArchived(projectId)) throw projectArchived(projectId)
  const suspended = admin.suspendedOrganization?.(projectId)
  if (suspended) throw organizationSuspended(suspended) // 0.18 (WS-O1): 423 organization_suspended
}

/**
 * HTTP requests that may change an archived project anyway: lifecycle (archive, unarchive, delete), taking access away
 * (revoking tokens, removing members, revoking invitations, disconnecting apps, rejecting approval requests), and
 * POSTs that only read (queries, validation, structure resolution, cache purge).
 */
const ALLOWED: [method: string, path: RegExp][] = [
  ['POST', /^\/v1\/projects\/[^/]+\/(archive|unarchive|transfer)$/], // 0.18: transfer checks suspension itself
  ['DELETE', /^\/v1\/projects\/[^/]+$/],
  ['DELETE', /^\/v1\/projects\/[^/]+\/(tokens|members|invitations|oauth\/grants)\/[^/]+$/],
  // Rejecting or cancelling an agent's tool call takes work away; decideTask refuses every other decision itself.
  ['POST', /^\/v1\/projects\/[^/]+\/tasks\/(?:[^/]+\/)?decide$/],
  ['POST', /^\/v1\/projects\/[^/]+\/cache\/invalidate$/],
  ['POST', /^\/p\/[^/]+\/[^/]+\/data\/(query|validate)\//],
  ['POST', /^\/p\/[^/]+\/[^/]+\/structure\/[^/]+\/resolve$/],
  // TES-281: automations: validating reads; disabling and cancelling take work away; incoming hooks answer with the
  // generic 404 themselves (a 409 would tell a caller without the key that the project exists). The switch (PATCH) passes:
  // enabling refuses an archived project in the service (assertWritable), disabling is allowed.
  ['POST', /^\/v1\/projects\/[^/]+\/automations\/validate$/],
  ['PATCH', /^\/v1\/projects\/[^/]+\/automations\/[^/]+$/],
  ['POST', /^\/v1\/projects\/[^/]+\/automation-runs\/[^/]+\/cancel$/],
  ['POST', /^\/p\/[^/]+\/[^/]+\/automations\/[^/]+\/hooks\/[^/]+$/],
  // WS-O3: bounces and complaints from the email provider keep being recorded, so nobody is mailed again at a dead
  // or complaining address once the project is writable again (the route checks the provider's signature).
  ['POST', /^\/p\/[^/]+\/[^/]+\/email\/events\/[^/]+$/],
]

/** True when an HTTP request would change project state and is not one of the exceptions above. */
export function blockedWhileArchived(method: string, path: string): boolean {
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return false
  return !ALLOWED.some(([m, re]) => m === method && re.test(path))
}
