// TES-694 (0.122): the agent path of approvals without a project (src/agent/approvals.ts). A call that the connection's
// policy holds and that acts outside every project answers status "approval_required" with an approval id; the agent
// follows it here. An agent sees only its own requests (people decide in the Studio: Server admin › Approvals,
// Organization settings › Approvals) and may withdraw a pending one. Listed for credentials that act at an organization
// or at the instance (organization tokens, personal agent tokens, OAuth connections); list_approvals is also listed
// on the default URL for a credential without projects (src/mcp/toolsets.ts STARTER_TOOLS). Policy group "reviews", like
// list_tasks and decide_task.
import { registerGlobalToolProvider, toolHelpers, ANN, type GlobalTool } from '../registry.ts'
import { str } from './_api.ts'
import { decideApprovalOutside, getApprovalOutside, listApprovalsOutside, APPROVAL_VIEWS, type ApprovalViewer } from '../../agent/approvals.ts'

registerGlobalToolProvider(({ app, credential: cred, catalog }): GlobalTool[] => {
  if (!catalog && !cred.organizationPrincipal() && !cred.instancePrincipal()) return []
  const viewer = (): ApprovalViewer => ({ kind: 'agent', credentialId: cred.id })
  return [
    {
      name: 'list_approvals', toolset: 'collaboration', title: 'My calls waiting for approval outside projects', group: 'reviews', untrustedOutput: true, annotations: { title: 'My calls waiting for approval outside projects', ...ANN.read },
      description: 'Your calls that wait for a person\'s approval outside projects: a held call that acts at an organization (create_project, members, organization settings) waits in its Organization settings › Approvals, one that acts at the server (users, modules, firewall, backups) in Server admin › Approvals. ' +
        'Each has id, status (pending, approved, rejected, failed, cancelled, expired), scope (organization or instance), organization, tool, summary, expiresAt, url (where people decide it) and, once approved, result (failed: result.error). ' +
        'id: one request. Default: open (pending). Calls in a project wait in its Tasks instead (list_tasks). Agents never decide these; tell the user where to decide, or withdraw your own request with decide_approval { decision: "cancel" }.',
      inputSchema: toolHelpers.obj({ id: str('One request (apr_…) from the "approval_required" answer'), status: str('open (default), closed or all', { enum: [...APPROVAL_VIEWS] }) }),
      run: (a) => (typeof a.id === 'string' && a.id ? { approval: getApprovalOutside(app, a.id, viewer()) } : listApprovalsOutside(app, undefined, viewer(), { view: a.status ?? 'open' })),
    },
    {
      name: 'decide_approval', toolset: 'collaboration', title: 'Withdraw my call waiting for approval', group: 'reviews', annotations: { title: 'Withdraw my call waiting for approval', ...ANN.destructiveWrite },
      // It changes nothing but the agent's own request (withdrawing it; approve and reject are refused): a policy never
      // holds it, or the refusal itself would wait for a person.
      policyFor: () => ({ group: 'reviews', readOnly: true }),
      description: 'Withdraw one of your own calls that waits for approval outside projects (decision "cancel"; an id from list_approvals). ' +
        'Approving or rejecting needs a person signed in to the Studio (403 human_required with the page to open): an agent never decides a held call, not even its own.',
      inputSchema: toolHelpers.obj({ id: str('Request id (apr_…) from list_approvals'), decision: str('cancel (approve and reject need a person in the Studio)', { enum: ['cancel', 'approve', 'reject'] }) }, ['id', 'decision']),
      run: (a) => decideApprovalOutside(app, String(a.id), viewer(), { decision: a.decision }, null),
    },
  ]
})
