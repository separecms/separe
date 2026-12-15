// TES-835: required two-factor authentication in the Demo site. The project requires it of its admins (Priya and
// Jonas) with the longest grace period, so the demo logins keep working: Priya and Jonas see the prompt "Set up
// two-factor authentication" after sign-in and the days left in the top bar, and Settings › Members shows them with
// "2FA required, … days left" (and under the filter Two-factor: off). Nobody else is covered: the owner, the editors
// and the instance admin sign in as always. TES-846: the policy is the demo's (`demo: true`): its grace period starts
// again every 30 days, so however long the demo runs, Priya and Jonas have 60 to 90 days left and are never locked out.
import type { App } from '../../server/context.ts'
import type { User } from '../../store/types.ts'
import { GRACE_MAX_DAYS, nextPolicy, peopleOf, storePolicy } from '../../auth/two-factor-policy.ts'

/** The project role the demo policy covers, for the docs and the tests. */
export const DEMO_TWO_FACTOR_ROLES = ['admin'] as const

export function seedTwoFactorPolicy(app: App, projectId: string, owner: Pick<User, 'id' | 'email' | 'name'>): { covered: number } {
  const project = app.project(projectId)
  const policy = { ...nextPolicy('project', null, { required: true, roles: [...DEMO_TWO_FACTOR_ROLES], graceDays: GRACE_MAX_DAYS }, owner.id)!, demo: true as const }
  storePolicy(app, 'project', projectId, policy)
  const { counts } = peopleOf(app, 'project', projectId, policy)
  // The policy's effect in the activity log, as the Studio and MCP record it.
  app.activity.record({ action: 'auth.2fa.policy_updated', projectId, organizationId: project.organizationId ?? null,
    actor: { kind: 'user', id: owner.id, label: owner.name || owner.email, email: owner.email },
    target: { type: 'project', id: projectId, label: project.name },
    details: { level: 'project', required: true, roles: policy.roles, graceDays: policy.graceDays, affected: counts.coveredOff, before: null } })
  return { covered: counts.coveredOff }
}
