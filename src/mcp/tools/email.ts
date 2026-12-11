// WS-N: email tools for agents. Thin adapters over the HTTP routes (src/server/routes/email.ts), run in-process as the
// agent (../dispatch.ts), so permissions, the body-access rule for form mail and the audit log are the HTTP ones.
// Groups (policy): email.read (settings, log, suppressions, domain check), email.manage (settings, tests, resend,
// suppressions). Credentials are write-only: no tool returns them.
import { registerToolProvider, ANN, toolHelpers, type Tool, type ToolContext, type ToolHints } from '../registry.ts'
import { apiTool, enc, str, strs, bool, objectArg, pagingProps, pagingQuery } from './_api.ts'
import { SOURCES } from '../../email/store.ts' // TES-530: one list (system and notification too)
import { registerScopedTools, scopeOf, scopeProp, organizationIdProp, projectOf, instanceAs, organizationAs, organizationIdOf, type ScopeEnv } from './_scope.ts'
import { callApi } from '../dispatch.ts'

const SEND: ToolHints = { ...ANN.destructiveWrite, openWorldHint: true }
const STATUSES = ['queued', 'sent', 'captured', 'failed', 'suppressed', 'delivered', 'bounced', 'complained']

registerToolProvider((tc: ToolContext): Tool[] => {
  const t = (d: Parameters<typeof apiTool>[1]): Tool => apiTool(tc, d)
  const base = (pid: string) => `/v1/projects/${enc(pid)}/email`
  return [
    t({ name: 'send_test_email', toolset: 'email', egress: true, title: 'Send a test email', group: 'email.manage', perm: 'email:manage', ann: SEND, confirm: true,
      description: 'Send the fixed test message through the project\'s email settings now. Returns ok, the logged message, error { message, hint } and steps: each { id, title, status: ok | warn | fail | skipped, message, hint } (SMTP: connect, greeting, tls, auth, sender, recipients, message; a provider: key, sender, message). ' +
        'Report the failing step\'s message and hint rather than the redacted transcript (also returned). Pass settings to test changes before saving them (same shape as update_settings section email). ' +
        'It really sends an email: ask the user for the address. Without the admin permission only to your own address or a project member\'s. Needs confirm: true.',
      props: { recipient: str('Recipient address (ask the user)'), settings: objectArg('Unsaved settings to test (optional)') }, required: ['recipient'],
      call: (a, pid) => ({ method: 'POST', path: `${base(pid)}/test`, body: { to: a.recipient, ...(a.settings ? { settings: a.settings } : {}) } }) }),
    // TES-517: one tool with a flag (was add_email_suppression and remove_email_suppression).
    t({ name: 'set_email_suppression', toolset: 'email', title: 'Suppress or allow an address', group: 'email.manage', perm: 'admin', ann: 'destructive', confirmFor: (a) => a.suppressed === false,
      description: 'Project admins only (everyone else sees the list masked). suppressed: true stops sending to an address (for example when someone asked not to get emails). suppressed: false removes it from the suppression list so the project sends to it again: ' +
        'only do this when the address works again (a hard bounce usually means it does not exist); it needs confirm: true.',
      props: { address: str('Email address'), suppressed: bool('true: stop sending to it; false: send to it again'), detail: str('Why (optional, when suppressing)') }, required: ['address', 'suppressed'],
      call: (a, pid) => (a.suppressed
        ? { method: 'POST', path: `${base(pid)}/suppressions`, body: { address: a.address, detail: a.detail } }
        : { method: 'DELETE', path: `${base(pid)}/suppressions/${enc(a.address)}` }) }),
  ]
})

// TES-530 (0.77): the email log of a project, of an organization (its own mail: invitations, tests, notices; for its
// administrators) or of the server (Server admin › Email: account mail and server notices; instance admins). One tool with
// `scope` (TES-517), each scope through its HTTP route and that route's checks.
const SCOPES = ['project', 'organization', 'instance'] as const
const logScope = scopeProp(SCOPES, 'project: this project\'s email log; organization: the organization\'s own mail (invitations, tests, notices; administrators); instance: the server\'s account emails and notices (Server admin › Email)')
function logBase(env: ScopeEnv, a: { scope?: unknown; organizationId?: unknown }) {
  const scope = scopeOf(env, a, SCOPES)
  if (scope === 'instance') return { as: instanceAs(env), path: '/v1/instance/email/messages' }
  if (scope === 'organization') return { as: organizationAs(env), path: `/v1/organizations/${enc(organizationIdOf(env, a))}/email/messages` }
  const { project, access } = projectOf(env)
  return { as: access.principal, path: `/v1/projects/${enc(project.id)}/email/messages` }
}
registerScopedTools((env) => [
  {
    name: 'list_email_messages', toolset: 'email', untrustedOutput: true, title: 'Email log', group: 'email.read', perm: 'email:read', annotations: { title: 'Email log', ...ANN.read },
    policyFor: (a: { scope?: unknown }) => (a.scope === 'instance' ? { group: 'instance', readOnly: true } : undefined),
    description: 'An email log, newest first: recipients, subject, source (automation run, form, alert…), provider, status (queued, sent, captured = dev inbox, failed, suppressed, delivered, bounced, complained), attempts and the error with a hint. ' +
      'Filter by status, source, template (the email\'s template name; the answer\'s templates list them with counts), recipient (an address or a part of one; admins), text (subject or recipient; without admin subject and tag only), runId or documentId. Use get_email_message for one email. ' +
      'scope "organization": the organization\'s own mail (invitations, test emails, quota and token notices), for its administrators; scope "instance": the server\'s account emails and notices (instance admins). Recipients are masked where the body is hidden.',
    inputSchema: toolHelpers.obj({ scope: logScope, organizationId: organizationIdProp,
      status: strs('Only these statuses', { enum: STATUSES }), source: strs('Only these sources', { enum: SOURCES }), q: str('Text in the subject, recipients or tag'), template: strs('Only these templates (tags)'), recipient: str('Recipient address or a part of it (admins)'), runId: str('Emails of this automation run'),
      documentId: str('Emails about this form submission'), ...pagingProps(['time', 'status', 'subject', 'to', 'source'], 20, 200) }),
    run: (a: any) => {
      const b = logBase(env, a)
      return callApi(env.app, b.as, { method: 'GET', path: b.path, query: { status: a.status?.join(','), source: a.source?.join(','), template: a.template?.join(','), to: a.recipient, q: a.q, runId: a.runId, documentId: a.documentId, ...pagingQuery(a), pageSize: a.pageSize ?? 20 } }) // 0.121 (SIZE-5): one page of 20 by default
    },
  },
  {
    name: 'get_email_message', toolset: 'email', untrustedOutput: true, title: 'One email', group: 'email.read', perm: 'email:read', annotations: { title: 'One email', ...ANN.read },
    policyFor: (a: { scope?: unknown }) => (a.scope === 'instance' ? { group: 'instance', readOnly: true } : undefined),
    description: 'One email of a log with its delivery events and the redacted transcript. The body (text and HTML) is included only when it is stored and you may read the source: form notifications need read access to the submission type, automation emails automations:read; otherwise bodyHidden says why. ' +
      'Unsubscribe links in bodies are redacted. scope and organizationId as for list_email_messages (organization invitations carry sign-in links: their body is never shown to agents).',
    inputSchema: toolHelpers.obj({ scope: logScope, organizationId: organizationIdProp, id: str('Email id (eml_…)') }, ['id']),
    run: (a: any) => {
      const b = logBase(env, a)
      return callApi(env.app, b.as, { method: 'GET', path: `${b.path}/${enc(a.id)}` })
    },
  },
])
