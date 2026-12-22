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
