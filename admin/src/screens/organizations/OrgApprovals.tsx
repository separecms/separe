// TES-694: Organization settings › Approvals (administrators; instance admins too). Agent calls that act on the
// organization outside projects (create a project, invite people, change the organization) and that the agent's
// connection holds for a person ("Ask me before admin changes"). API: GET /v1/organizations/:oid/approvals,
// POST …/approvals/:id/decide. Calls inside a project wait in that project's Tasks.
import { SettingsHeader } from '@/screens/settings/shared'
import { OutsideApprovals } from '@/components/agent/OutsideApprovals'
import { useOrg } from './context'

export function OrgApprovals() {
  const { oid, org, suspended } = useOrg()
  return (
    <div className="space-y-4" data-testid="org-approvals">
      <SettingsHeader title="Approvals" description={`Agent calls that act on ${org.name}, not inside one project, and wait for an administrator. Approving runs the call with the agent's own access. Calls inside a project wait in that project's Tasks.`} />
      <OutsideApprovals level={{ scope: 'organization', organizationId: oid }} readOnly={suspended} />
    </div>
  )
}
