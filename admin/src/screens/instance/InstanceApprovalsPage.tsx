// TES-694: Server admin › Approvals (instance admins). Agent calls that act on the server outside projects (create an
// organization, users, modules, firewall, backups) and that the agent's connection holds for a person ("Ask me before
// admin changes"). API: GET /v1/instance/approvals, POST /v1/instance/approvals/:id/decide. An organization's calls
// wait in its own Approvals; a project's in its Tasks.
import { PageHeader } from '@/components/app/layout'
import { OutsideApprovals } from '@/components/agent/OutsideApprovals'

export function InstanceApprovalsPanel() {
  return (
    <div className="space-y-4" data-testid="instance-approvals">
      <PageHeader title="Approvals" description="Agent calls that act on the whole server and wait for an instance admin. Approving runs the call with the agent's own access. An organization's calls wait in its Approvals, a project's in its Tasks." />
      <OutsideApprovals level={{ scope: 'instance' }} />
    </div>
  )
}
