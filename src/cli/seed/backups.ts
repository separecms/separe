// TES-925: the backup policy of the demo organization (Organization settings › Backups): the use-case projects are
// backed up by one weekly policy on the server disk, each with its first backup. The Demo site is left out, with the
// reason, so it shows what a project sets up for itself (its snapshots, its schedule).
import type { App } from '../../server/context.ts'
import { organizationBackups } from '../../backups/organization.ts'
import { dataops } from '../../dataops/service.ts'

export const DEMO_BACKUP_POLICY = { enabled: true, cron: '0 3 * * 0', targets: ['local'], retention: { keepLast: 2, keepWeekly: 4 } }
export const DEMO_LEFT_OUT_REASON = 'Shows what a project sets up for itself: its own schedule and snapshots.'

/**
 * Sets the policy where the organization has none. A policy that exists, on or off, was set by a person (or by an
 * earlier run) and stays as it is: `kept`. A dry run only says which of the two it would be.
 */
export async function seedOrganizationBackups(app: App, o: { organizationId: string; demoProjectId: string; ownerId: string; dryRun?: boolean }): Promise<'set' | 'kept'> {
  const policy = organizationBackups(app)
  if (policy.store.policy(o.organizationId)) return 'kept'
  if (o.dryRun) return 'set'
  const { plan } = policy.save(o.organizationId, { ...DEMO_BACKUP_POLICY, leftOut: [{ projectId: o.demoProjectId, reason: DEMO_LEFT_OUT_REASON }] }, o.ownerId)
  // Their first backups, as "Run now" makes them, so the overview has something to show.
  for (const p of plan.covered) await policy.run(p.id, dataops(app).snapshots)
  return 'set'
}
