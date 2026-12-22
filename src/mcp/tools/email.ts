// WS-N: email tools for agents. Thin adapters over the HTTP routes (src/server/routes/email.ts), run in-process as the
// agent (../dispatch.ts), so permissions, the body-access rule for form mail and the audit log are the HTTP ones.
// Groups (policy): email.read (settings, log, suppressions, domain check), email.manage (settings, tests, resend,
// suppressions). Credentials are write-only: no tool returns them.
import { registerToolProvider, ANN, toolHelpers, type Tool, type ToolContext, type ToolHints } from '../registry.ts'
import { apiTool, enc, str, strs, bool, objectArg, pagingProps, pagingQuery } from './_api.ts'
import { SOURCES } from '../../email/store.ts' // TES-530: one list (system and notification too)
import { registerScopedTools, scopeOf, scopeProp, organizationIdProp, projectOf, instanceAs, organizationAs, organizationIdOf, type ScopeEnv } from './_scope.ts'
import { callApi } from '../dispatch.ts'
import { SepareError } from '../../lib/errors.ts'
import { MESSAGE_LEVELS } from '../../email/message-log.ts'
import { CHANNEL_KINDS } from '../../channels/types.ts'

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
// TES-941: with scope "instance", `everywhere: true` reads the message log of the whole server instead
// (src/server/routes/message-log.ts): the emails of every organization and project and the channel messages, with shared
// statuses, more filters and the statistics. An argument and not one more scope: what the instance scope may do
// (src/mcp/server.ts, the agent boundaries, the assistant) holds for it unchanged.
const SCOPES = ['project', 'organization', 'instance'] as const
const logScope = scopeProp(SCOPES, 'project: this project\'s email log; organization: the organization\'s own mail (invitations, tests, notices; administrators); instance: the server\'s account emails and notices (Server admin › Email)')
function logBase(env: ScopeEnv, a: { scope?: unknown; organizationId?: unknown; everywhere?: unknown }) {
  const scope = scopeOf(env, a, SCOPES)
  if (a.everywhere === true && scope !== 'instance') throw new SepareError(400, 'bad_request', 'everywhere works with scope "instance"', { hint: 'Pass scope "instance" too (instance admins)' })
  if (scope === 'instance') return { as: instanceAs(env), path: a.everywhere === true ? '/v1/instance/messages' : '/v1/instance/email/messages' }
  if (scope === 'organization') return { as: organizationAs(env), path: `/v1/organizations/${enc(organizationIdOf(env, a))}/email/messages` }
  const { project, access } = projectOf(env)
  return { as: access.principal, path: `/v1/projects/${enc(project.id)}/email/messages` }
}
const EVERYWHERE_ARGS = ['organizations', 'projects', 'level', 'type', 'range', 'stats'] as const
const everywhereArg = bool('With scope instance: the message log of the whole server, every organization and project, chat, webhook and SMS messages included (Server admin › Message log)')
registerScopedTools((env) => [
  {
    name: 'list_email_messages', toolset: 'email', untrustedOutput: true, title: 'Email log', group: 'email.read', perm: 'email:read', annotations: { title: 'Email log', ...ANN.read },
    policyFor: (a: { scope?: unknown }) => (a.scope === 'instance' ? { group: 'instance', readOnly: true } : undefined),
    description: 'An email log, newest first: recipients, subject, source (automation run, form, alert…), provider, status (queued, sent, captured = dev inbox, failed, suppressed, delivered, bounced, complained), attempts and the error with a hint. ' +
      'Filter by status, source, template (the email\'s template name; the answer\'s templates list them with counts), recipient (an address or a part of one; admins), text (subject or recipient; without admin subject and tag only), runId or documentId. Use get_email_message for one email. ' +
      'scope "organization": the organization\'s own mail (invitations, test emails, quota and token notices), for its administrators; scope "instance": the server\'s account emails and notices (instance admins). Recipients are masked where the body is hidden. ' +
      'scope "instance" with everywhere: true: what happens anywhere on the server; status takes sent (delivered too), waiting, failed (bounced and complained too), skipped and captured, and organizations, projects, level, type and range filter too; ' +
      'stats: true answers the statistics of the same filters: totals, failureRate, a time series, places (projects and organizations, most failures first) and the most frequent errors. Start with stats, then list the failed ones.',
    inputSchema: toolHelpers.obj({ scope: logScope, organizationId: organizationIdProp, everywhere: everywhereArg,
      status: strs('Only these statuses', { enum: [...STATUSES, 'waiting', 'skipped'] }), source: strs('Only these sources', { enum: SOURCES }), q: str('Text in the subject, recipients or tag'), template: strs('Only these templates (tags)'), recipient: str('Recipient address or a part of it (admins)'), runId: str('Emails of this automation run'),
      documentId: str('Emails about this form submission'),
      organizations: strs('everywhere: only these organizations (ids), their projects included'), projects: strs('everywhere: only these projects (ids)'), level: strs('everywhere: whose messages', { enum: MESSAGE_LEVELS }),
      type: strs('everywhere: email, or the kind of a channel', { enum: CHANNEL_KINDS }), range: str('everywhere: the period, e.g. 24h, 7d, 30d, today (default: the whole log)'), stats: bool('everywhere: the statistics instead of the list'),
      ...pagingProps(['time', 'status', 'subject', 'to', 'source'], 20, 200) }),
    run: (a: any) => {
      const b = logBase(env, a)
      const only = EVERYWHERE_ARGS.filter((k) => a[k] !== undefined)
      if (a.everywhere !== true && only.length) throw new SepareError(400, 'bad_request', `${only.join(', ')} ${only.length > 1 ? 'work' : 'works'} with everywhere: true only`, { hint: 'Pass scope "instance" and everywhere: true (instance admins)' })
      if (a.everywhere === true && (a.runId || a.documentId)) throw new SepareError(400, 'bad_request', 'runId and documentId filter one project\'s log', { hint: 'Leave out scope and everywhere to search the project\'s email log' })
      if (a.everywhere === true) {
        const query = { status: a.status?.join(','), source: a.source?.join(','), template: a.template?.join(','), recipient: a.recipient, q: a.q, organization: (a.organizations ?? (a.organizationId ? [a.organizationId] : undefined))?.join(','), project: a.projects?.join(','), level: a.level?.join(','), type: a.type?.join(','), range: a.range }
        return a.stats ? callApi(env.app, b.as, { method: 'GET', path: `${b.path}/stats`, query }) : callApi(env.app, b.as, { method: 'GET', path: b.path, query: { ...query, ...pagingQuery(a), pageSize: a.pageSize ?? 20 } })
      }
      return callApi(env.app, b.as, { method: 'GET', path: b.path, query: { status: a.status?.join(','), source: a.source?.join(','), template: a.template?.join(','), to: a.recipient, q: a.q, runId: a.runId, documentId: a.documentId, ...pagingQuery(a), pageSize: a.pageSize ?? 20 } }) // 0.121 (SIZE-5): one page of 20 by default
    },
  },
  {
    name: 'get_email_message', toolset: 'email', untrustedOutput: true, title: 'One email', group: 'email.read', perm: 'email:read', annotations: { title: 'One email', ...ANN.read },
    policyFor: (a: { scope?: unknown }) => (a.scope === 'instance' ? { group: 'instance', readOnly: true } : undefined),
    description: 'One email of a log with its delivery events and the redacted transcript. The body (text and HTML) is included only when it is stored and you may read the source: form notifications need read access to the submission type, automation emails automations:read; otherwise bodyHidden says why. ' +
      'Unsubscribe links in bodies are redacted. scope and organizationId as for list_email_messages (organization invitations carry sign-in links: their body is never shown to agents). scope "instance" with everywhere: true reads any message of the server, also a channel message (ndl_…): its text, attempts and error; sendAgain is the call that sends it again.',
    inputSchema: toolHelpers.obj({ scope: logScope, organizationId: organizationIdProp, everywhere: everywhereArg, id: str('Email id (eml_…); with everywhere also a channel message (ndl_…)') }, ['id']),
    run: (a: any) => {
      const b = logBase(env, a)
      return callApi(env.app, b.as, { method: 'GET', path: `${b.path}/${enc(a.id)}` })
    },
  },
])
