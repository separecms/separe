// TES-856: the agent boundaries. What agents may do and what stays in the Studio, decided in one table for every write
// route of the HTTP API and every MCP tool (docs/reference/permissions.md#agent-boundaries). Three tiers:
//
//   agent      runs by the caller's role and the agent policy (what admins tune per agent)
//   approval   always waits in the Inbox for a person; no agent policy
//              switches it off. The approved call then runs as the agent (src/mcp/server.ts runApprovedCall)
//   studio     refused to every agent (403 studio_only with the Studio address of the screen); its MCP write tools do
//              not exist. Reads stay open, except the areas marked `reads: false` (the firewall, security traffic,
//              sign-ins, sessions and other people's AI preferences), whose reads are refused too
//
// An agent is every caller that is not a person signed in to the Studio: API tokens of a project, an organization or
// the instance, personal agent tokens and OAuth connections (MCP and the HTTP API), the project's AI agents and the
// Studio assistant (a person's principal with the assistant's tag), and call_api, which is judged by the route it calls.
// The server CLI on the machine is the operator: it uses the services directly and never reaches this table.
//
// Enforced in two places that read this table: the HTTP layer (src/server/http.ts, for tokens over HTTP and every
// in-process dispatch of MCP tools and call_api) and the MCP dispatch (src/mcp/server.ts: the approval tier holds a
// call whatever the policy; a studio call is refused before anything runs; the agent runtime of the assistant and the
// custom agents asks the same functions). test/agent-boundaries.test.ts fails when a write route or a tool has no tier.
import type { App } from '../server/context.ts'
import type { Principal } from './permissions.ts'
import { SepareError } from '../lib/errors.ts'
import { routePathOf, safeDecode } from '../lib/route-path.ts'
import { callScope } from '../activity/scope.ts'
import { aiCall } from '../ai/runtime/scope.ts'
import { DigestStore } from '../digest/store.ts'
import { changesTargets, targetsOf } from '../digest/audience.ts'
import { ownPause, PARTS, type Place } from '../notifications/pause.ts'
import { isObj } from '../lib/json.ts'

export type Tier = 'agent' | 'approval' | 'studio'

/** The Studio screens of the approval and studio tiers, per level (the path under /admin of that level). */
const AREAS = {
  account: { label: 'Account', account: '' },
  brand: { label: 'Brand and names', project: 'settings/general', organization: 'settings/general' },
  'email-transport': { label: 'Email delivery (transport, credentials, sender and branding)', project: 'settings/email', organization: 'settings/email', instance: 'email' },
  'ai-providers': { label: 'AI providers and their keys', project: 'settings/ai/settings', organization: 'settings/ai/connections', instance: 'ai/providers' },
  'ai-governance': { label: 'AI settings (who may use AI, models and budget)', project: 'settings/ai/settings', instance: 'ai/projects' },
  'ai-telemetry': { label: 'AI trace export', instance: 'ai' },
  'chat-connections': { label: 'Chat app', project: 'settings/notifications/chat' },
  'notification-channels': { label: 'Notification channels', project: 'settings/notifications/channels', organization: 'settings/notifications/channels', instance: 'notifications/channels' },
  'digest-targets': { label: 'A digest\'s channel targets and audience role', project: 'settings/notifications/digests', organization: 'settings/notifications/digests', instance: 'notifications/digests' },
  'backup-targets': { label: 'Backup targets', project: 'settings/data/backups', organization: 'settings/backups', instance: 'backups' },
  'social-embeds': { label: 'Social embeds token', project: 'settings/media/embeds', instance: 'site#social-embeds' },
  'automation-secrets': { label: 'Automation secrets', project: 'automations?view=secrets' }, // TES-951
  'plugin-secrets': { label: 'Secret plugin settings', project: 'settings/plugins', instance: 'plugins' },
  tokens: { label: 'API tokens and connections', project: 'settings/api/tokens', organization: 'settings/tokens', instance: 'tokens', account: 'connections' },
  members: { label: 'Members, invitations and roles', project: 'settings/members/members', organization: 'settings/members', instance: 'users' },
  'approval-rules': { label: 'Approvals', project: 'settings/members/approvals', organization: 'settings/approvals', instance: 'approvals' },
  'sign-in': { label: 'Sign-in methods, sessions and two-factor authentication', project: 'settings/members/two-factor', organization: 'settings/two-factor', instance: 'sign-in', account: 'security' },
  'single-sign-on': { label: 'Single sign-on', organization: 'settings/single-sign-on', instance: 'sign-in', account: 'security' }, // TES-582
  organization: { label: 'Organization settings', organization: 'settings/general' },
  transfer: { label: 'Project transfer', project: 'settings/data/transfer' },
  'ai-agents': { label: 'AI agents, their goals and eval cases', project: 'settings/ai/agents', organization: 'settings/ai', instance: 'ai/agents' },
  'ai-instructions': { label: 'AI instructions', project: 'settings/ai/instructions', organization: 'settings/ai', instance: 'ai/instructions' },
  'ai-personas': { label: 'Assistant personas', project: 'settings/ai/personas', organization: 'settings/ai', instance: 'ai/personas' },
  'ai-resume': { label: 'Resuming paused AI agents', project: 'settings/ai/agents', organization: 'settings/ai', instance: 'ai/agents' },
  datasets: { label: 'Deleting a dataset', project: 'settings/data/datasets' },
  'project-delete': { label: 'Deleting a project', project: 'settings/general' },
  'project-trash': { label: 'Restoring deleted projects and deleting them for good', organization: 'settings/deleted-projects', instance: 'deleted-projects' }, // TES-925
  snapshots: { label: 'Restoring and deleting snapshots', project: 'settings/data/backups', organization: 'settings/backups', instance: 'backups' },
  history: { label: 'Pruning revisions', project: 'settings/retention' },
  trash: { label: 'Deleting permanently from the Trash', project: 'trash' },
  'other-files': { label: 'Deleting attachments and orphaned files', project: 'media' },
  'analytics-erase': { label: 'Erasing analytics data', project: 'analytics/settings' },
  'server-backups': { label: 'Restoring and deleting server backups', instance: 'backups' },
  updates: { label: 'Updating the server', instance: 'updates' },
  firewall: { label: 'Firewall', project: 'settings/firewall', instance: 'firewall', reads: false },
  'allowed-addresses': { label: 'Allowed addresses', instance: 'allowed-addresses', reads: false }, // TES-993
  'security-traffic': { label: 'Security traffic and blocking', instance: 'traffic', reads: false },
  'sign-ins': { label: 'Sign-ins and sessions', organization: 'settings/sign-ins', instance: 'traffic/sign-ins', account: 'sessions', reads: false },
  'ai-preferences': { label: 'Other people\'s AI preferences', instance: 'users', reads: false },
  'see-as': { label: 'See as another user', instance: 'users' },
  // Approval tier
  modules: { label: 'Modules and plugins on and off', project: 'settings/plugins', organization: 'settings/modules', instance: 'modules' },
  plugins: { label: 'Installing plugins and their settings', project: 'settings/plugins', instance: 'plugins' },
  integrations: { label: 'Webhooks and CORS origins', project: 'settings/api/webhooks' },
  'mcp-servers': { label: 'MCP servers', project: 'settings/api/mcp-servers' }, // TES-1012
  promote: { label: 'Promoting a dataset', project: 'settings/data/promote' },
  'settings-file': { label: 'Applying a settings file', project: 'settings/general' },
  'copy-to-server': { label: 'Copying a project to another server', project: 'settings/data/transfer' },
  'preview-sharing': { label: 'Who can share preview links', project: 'settings/preview-links/settings' }, // TES-888
  'serve-probe': { label: 'Answering other servers\' checks from outside', instance: 'site' }, // TES-888
  'form-recipients': { label: 'Who gets form submissions by email', project: 'submissions' }, // TES-1032
  'client-details': { label: 'Recording client details', project: 'settings/client-details', organization: 'settings/client-details', instance: 'client-details' }, // TES-888
} satisfies Record<string, { label: string; project?: string; organization?: string; instance?: string; account?: string; reads?: false }>
export type AreaId = keyof typeof AREAS
/** An area's Studio screens; `reads: false` areas refuse agents' reads too. */
export const areaOf = (id: AreaId): { label: string; project?: string; organization?: string; instance?: string; account?: string; reads?: false } => AREAS[id]

/** The tier of one call, and the area for the approval and studio tiers. */
export interface Boundary { tier: Tier; area?: AreaId }
const AGENT: Boundary = Object.freeze({ tier: 'agent' })
const studio = (area: AreaId): Boundary => ({ tier: 'studio', area })
const approval = (area: AreaId): Boundary => ({ tier: 'approval', area })

type Obj = Record<string, unknown>
const dry = (v: unknown) => isObj(v) && v.dryRun === true
const has = (v: unknown, ...keys: string[]) => isObj(v) && keys.some((k) => v[k] !== undefined)

// ---------------------------------------------------------------- the decisions that depend on a value
/** The email transport, its credentials, the sender and the look of emails (Studio only); the log, sandbox, debug and rate limit stay with agents. */
const EMAIL_TRANSPORT_KEYS = ['provider', 'kind', 'from', 'fromName', 'fromAddress', 'replyTo', 'smtp', 'postmark', 'ses', 'mailgun', 'sendgrid', 'resend', 'brevo', 'secrets', 'password', 'apiKey', 'serverToken', 'secretAccessKey', 'branding', 'domain', 'organizations']
const emailBoundary = (v: unknown): Boundary => (has(v, ...EMAIL_TRANSPORT_KEYS) ? studio('email-transport') : AGENT)
/** A project's name, brand, preview secret and who sees members' emails (Studio only); its other settings stay with agents. */
function projectBoundary(v: unknown, app?: App, pid?: string): Boundary {
  if (!isObj(v)) return AGENT
  if (v.name !== undefined || has(v.settings, 'brand')) return studio('brand')
  if (has(v.settings, 'members')) return studio('members') // TES-865: people's personal data is a person's decision
  if (isObj(v.settings) && has(v.settings.preview, 'secret')) return studio('plugin-secrets')
  const forms = isObj(v.settings) && isObj(v.settings.forms) ? Object.entries(v.settings.forms) : []
  for (const [type, form] of forms) { const b = formRecipientsBoundary(app, pid, type, form); if (b.tier !== 'agent') return b }
  return AGENT
}
/** An organization's name, slug and settings (agent access, the default role, the brand): Studio only. */
const organizationBoundary = (v: unknown): Boundary => (has(v, 'name', 'slug', 'settings') ? studio('organization') : AGENT)
/** A project's AI governance (who may use AI, its models and budget): Studio only; the assistant's name and the knowledge sources stay with agents. */
const projectAiBoundary = (v: unknown): Boundary => (has(v, 'enabled', 'models', 'connection', 'budget', 'roles') ? studio('ai-governance') : AGENT)
/** TES-888: who may share preview links: "nobody" is the safe direction (an agent may); opening sharing up waits for a person. */
const previewSharingBoundary = (v: unknown): Boundary => (isObj(v) && v.share !== undefined && v.share !== 'nobody' ? approval('preview-sharing') : AGENT)
/**
 * TES-1032: an email address that gets a form's submissions from now on waits for a person: a text in a submission could
 * talk an agent into sending the others out. Taking addresses away, and everything else of a form, is agent work.
 */
function formRecipientsBoundary(app: App | undefined, pid: string | undefined, type: string | null, body: unknown): Boundary {
  if (dry(body)) return AGENT
  const addresses = (v: unknown): string[] => {
    const notify = isObj(v) ? v.notify : undefined
    const list = isObj(notify) ? notify.emails : notify
    return Array.isArray(list) ? list.filter((e): e is string => typeof e === 'string').map((e) => e.trim().toLowerCase()).filter(Boolean) : []
  }
  const project = pid ? app?.admin.project(pid) : undefined
  const stored = new Set(addresses(type ? project?.settings.forms?.[type] : undefined))
  const wanted = [body, ...(isObj(body) && Array.isArray(body.forms) ? body.forms : [])].flatMap(addresses)
  return wanted.some((e) => !stored.has(e)) ? approval('form-recipients') : AGENT
}
/** TES-888: client details: turning an area off (false) is the safe direction (an agent may); recording more (true, or null to follow the level above again) waits for a person. */
const clientDetailsBoundary = (v: unknown): Boundary => (isObj(v) && ['forms', 'security'].some((k) => v[k] !== undefined && v[k] !== false) ? approval('client-details') : AGENT)
/** TES-1012: turning an MCP server off is the safe direction (an agent may); making or changing one waits for a person. */
const mcpServerBoundary = (v: unknown): Boundary => (dry(v) || isObj(v) && v.enabled === false && Object.keys(v).every((k) => k === 'enabled' || k === 'id' || k === 'project' || k === 'revision') ? AGENT : approval('mcp-servers'))
/** Pausing AI agents is the safe direction (an agent may); resuming them is a person's decision. */
const pauseBoundary = (v: unknown): Boundary => (isObj(v) && v.paused === true ? AGENT : studio('ai-resume'))
/** A plugin's settings page: its secret options are Studio only, the others wait for approval. */
function pluginSettingsBoundary(app: App | undefined, plugin: string | undefined, values: unknown): Boundary {
  const secrets = (plugin && app?.plugins.plugins.get(plugin)?.secrets) || []
  const keys = isObj(values) ? Object.keys(values) : []
  const sites = isObj(values) && Array.isArray(values.sites) ? values.sites.flatMap((s) => (isObj(s) ? Object.keys(s) : [])) : []
  return [...keys, ...sites].some((k) => secrets.includes(k)) ? studio('plugin-secrets') : approval('plugins')
}

/**
 * TES-819 (owner, 2026-12-17): where a digest goes besides people (notification channels) and the role
 * its copy is rendered as are Studio only. A write that adds, changes or removes them (its dry run too) is refused to
 * agents; a write that leaves them as stored is agent work, and so is everything else of a digest. Deleting a digest
 * that has targets removes them, so it is the Studio's too. Without the app (no stored digest to compare), naming
 * targets or the role at all counts as a change.
 */
function digestBoundary(app: App | undefined, place: { pid?: string; oid?: string }, id: string | null, body: unknown, deleting = false): Boundary {
  const stored = id && app ? new DigestStore(app.admin.db).get(id) : null
  // Another place's digest is the route's 404: a project's (pid), an organization's (oid) or the server's (neither).
  const mine = (d: NonNullable<typeof stored>) => (place.pid ? d.level === 'project' && d.projectId === place.pid : place.oid ? d.level === 'organization' && d.organizationId === place.oid : d.level === 'instance')
  const prev = stored && mine(stored) ? stored : null
  if (deleting) return targetsOf(prev?.definition).length ? studio('digest-targets') : AGENT
  if (id && !app) return has(body, 'targets', 'audienceRole') ? studio('digest-targets') : AGENT
  return changesTargets(prev?.definition ?? null, body) ? studio('digest-targets') : AGENT
}

/**
 * TES-889: pausing a part of the notifications module, and lifting a pause, is agent work. Changing a pause an upgrade
 * left (the part was off here as a module of its own; an end time would lift it too) needs a person's approval, as
 * turning a module on does.
 */
function partPauseBoundary(app: App | undefined, place: Place, body: unknown): Boundary {
  if (!app) return approval('modules')
  return PARTS.some((p) => isObj(body) && p === body.part && ownPause(app, p, place)?.reason === 'upgrade') ? approval('modules') : AGENT
}

// ---------------------------------------------------------------- routes
type Methods = 'W' | '*' | string
/** A route rule: methods ('W': every write method, '*': reads too), the path (":x" one segment, "/**" this path or below) and the tier. */
type RouteRule = [Methods, string, Boundary | ((c: { body: unknown; params: Record<string, string>; app?: App }) => Boundary)]
const W = 'POST PUT PATCH DELETE'
const A = AGENT
const P = '/v1/projects/:pid'
const O = '/v1/organizations/:oid'
const I = '/v1/instance'
const C = '/p/:pid/:ver'

/**
 * Every write route, first match wins. Reads are open to agents unless a rule names GET ('*': the no-reads areas).
 * A new route needs a rule here (test/agent-boundaries.test.ts lists the ones without).
 */
export const ROUTE_RULES: RouteRule[] = [
  // ---- protocol endpoints: MCP, OAuth, public intake (anonymous callers are never agents)
  [W, '/mcp', A], [W, '/mcp/:address', A],
  [W, '/oauth/register', A], [W, '/oauth/token', A], [W, '/oauth/revoke', A],
  [W, '/v1/oauth/requests/:id/**', studio('account')], // a person consents to an app; an agent never approves its own access
  [W, '/v1/reach-probe', A],
  [W, '/v1/email/unsubscribe/:token', A],
  [W, '/v1/search', A],
  // ---- the account of a person (their sign-in, sessions, two-factor, agent tokens, AI preferences)
  ['PATCH', '/v1/auth/notifications', A], // the person's email notifications (call_api reaches them)
  ['DELETE', '/v1/auth/ai/instructions/:id', A], // the person's own AI preferences (delete_my_ai_preference)
  ['*', '/v1/auth/sign-ins', studio('sign-ins')], ['*', '/v1/auth/sessions/**', studio('sign-ins')],
  [W, '/v1/auth/agent-tokens/**', studio('tokens')], [W, '/v1/auth/agent-grants/**', studio('tokens')],
  [W, '/v1/auth/**', studio('account')],
  [W, '/v1/see-as', studio('see-as')],
  [W, '/v1/profiles/**', A], // profiles (update_profile)
  [W, '/v1/calendar/feeds/:id', A],
  [W, '/v1/views/**', A], [W, '/v1/dashboards/**', A],
  [W, '/v1/ai/assistant/**', A], // a person's conversations with the assistant (the assistant itself refuses agents)
  // ---- instance: people, access, security
  ['*', `${I}/users/:id/sign-ins`, studio('sign-ins')], ['*', `${I}/users/:id/sessions/**`, studio('sign-ins')],
  ['*', `${I}/users/:id/ai/preferences`, studio('ai-preferences')],
  [W, `${I}/users/**`, studio('members')], [W, `${I}/invitations/**`, studio('members')],
  [W, `${I}/sessions`, studio('sign-in')], [W, `${I}/sign-in-methods`, studio('sign-in')], [W, `${I}/two-factor/**`, studio('sign-in')],
  [W, `${I}/tokens/**`, studio('tokens')],
  ['*', `${I}/allowed-addresses/**`, studio('allowed-addresses')], // TES-993
  ['*', `${I}/firewall/**`, studio('firewall')], ['*', `${I}/security/**`, studio('security-traffic')],
  [W, `${I}/approval-rules`, studio('approval-rules')], [W, '/v1/inbox/tasks/:id/decide', A], // an agent only withdraws its own request (the route refuses it the rest)
  [W, `${I}/sso/**`, studio('single-sign-on')], // TES-582
  [W, `${I}/updates/start`, studio('updates')],
  [W, `${I}/deleted-projects`, studio('project-trash')], // TES-925: how long a deleted project can be restored
  [W, `${I}/modules`, approval('modules')], [W, `${I}/plugins`, approval('modules')],
  [W, `${I}/plugins/:name/install`, approval('plugins')], [W, `${I}/plugins/:name/uninstall`, approval('plugins')], [W, `${I}/plugins/:name/test`, A],
  [W, `${I}/plugins/:name/settings/:page`, ({ body, params, app }) => pluginSettingsBoundary(app, params.name, isObj(body) ? body.values : undefined)],
  // AI of the server: the providers and their keys, instructions, personas, the trace export, the kill switch
  ['POST', `${I}/ai/test`, A], ['POST', `${I}/ai/models`, A],
  [W, `${I}/ai/instructions/**`, studio('ai-instructions')], [W, `${I}/ai/personas`, studio('ai-personas')],
  [W, `${I}/ai/telemetry/**`, studio('ai-telemetry')],
  ['PUT', `${I}/ai/agents/pause`, ({ body }) => pauseBoundary(body)],
  [W, `${I}/ai`, studio('ai-providers')],
  ['DELETE', `${I}/email`, studio('email-transport')], [W, `${I}/email`, ({ body }) => emailBoundary(body)], [W, `${I}/email/**`, A],
  [W, `${I}/notification-channels/**`, studio('notification-channels')], [W, `${I}/notification-rules/**`, A], [W, `${I}/notification-deliveries/**`, A],
  ['PUT', `${I}/notification-pauses`, ({ body, app }) => partPauseBoundary(app, { level: 'instance', projectId: null, organizationId: null }, body)],
  [W, `${I}/backups/targets/**`, studio('backup-targets')],
  ['DELETE', `${I}/backups/archives/:id`, studio('server-backups')], [W, `${I}/backups/archives/:id/restore/**`, studio('server-backups')], [W, `${I}/backups/restore/**`, studio('server-backups')],
  [W, `${I}/backups/kept/**`, studio('snapshots')], // TES-925: the snapshots of projects deleted for good
  [W, `${I}/backups/**`, A],
  [W, `${I}/embed/settings`, studio('social-embeds')],
  // the other instance settings
  // a digest's channel targets (TES-819), as a project digest's below
  ['POST', `${I}/digests`, ({ body, app }) => digestBoundary(app, {}, null, body)],
  ['PATCH', `${I}/digests/:id`, ({ body, params, app }) => digestBoundary(app, {}, params.id, body)],
  ['DELETE', `${I}/digests/:id`, ({ params, app }) => digestBoundary(app, {}, params.id, undefined, true)],
  [W, `${I}/site-address/serve-probe`, approval('serve-probe')], // TES-888: a public endpoint of this server
  ['PATCH', `${I}/client-details`, ({ body }) => clientDetailsBoundary(body)], // TES-888
  ...each(A, I, 'activity/**', 'client-details', 'database/**', 'digests/**', 'file-moves/**', 'geocode', 'logging', 'search-engines', 'setup', 'site-address/**'),
  // ---- organizations
  [W, '/v1/organizations', A], // create_organization
  ['PATCH', O, ({ body }) => organizationBoundary(body)],
  ['DELETE', O, studio('organization')],
  [W, `${O}/deleted-projects/**`, studio('project-trash')], // TES-925
  ['POST', `${O}/project-snapshots/:source/:id/new-project`, ({ body }) => (dry(body) ? AGENT : studio('snapshots'))], // TES-925
  [W, `${O}/members/**`, studio('members')], [W, `${O}/invitations/**`, studio('members')], [W, `${O}/roles/**`, studio('members')],
  [W, `${O}/tokens/**`, studio('tokens')], [W, `${O}/agent-connections/**`, studio('tokens')],
  [W, `${O}/sso/**`, studio('single-sign-on')], // TES-582
  [W, `${O}/two-factor/**`, studio('sign-in')], ['*', `${O}/sign-ins`, studio('sign-ins')],
  [W, `${O}/brand/**`, studio('brand')],
  ['DELETE', `${O}/email`, studio('email-transport')], [W, `${O}/email`, ({ body }) => emailBoundary(body)], [W, `${O}/email/**`, A],
  [W, `${O}/backups/kept/**`, studio('snapshots')], // TES-925: the snapshots of projects deleted for good
  [W, `${O}/backups/**`, studio('backup-targets')], // TES-925: the policy, its targets and its runs
  [W, `${O}/notification-channels/**`, studio('notification-channels')],
  ['PUT', `${O}/notification-pauses`, ({ body, params, app }) => partPauseBoundary(app, { level: 'organization', projectId: null, organizationId: params.oid }, body)],
  ['POST', `${O}/ai/test`, A], ['POST', `${O}/ai/models`, A], [W, `${O}/ai`, studio('ai-providers')], // TES-864
  [W, `${O}/ai/instructions/**`, studio('ai-instructions')], [W, `${O}/ai/personas`, studio('ai-personas')], [W, `${O}/ai/agent-templates/**`, studio('ai-agents')],
  ['PUT', `${O}/ai/agents/pause`, ({ body }) => pauseBoundary(body)],
  [W, `${O}/approval-rules`, studio('approval-rules')],
  [W, `${O}/modules`, approval('modules')], [W, `${O}/plugins`, approval('modules')],
  ['POST', `${O}/digests`, ({ body, params, app }) => digestBoundary(app, { oid: params.oid }, null, body)],
  ['PATCH', `${O}/digests/:id`, ({ body, params, app }) => digestBoundary(app, { oid: params.oid }, params.id, body)],
  ['DELETE', `${O}/digests/:id`, ({ params, app }) => digestBoundary(app, { oid: params.oid }, params.id, undefined, true)],
  ['PATCH', `${O}/client-details`, ({ body }) => clientDetailsBoundary(body)], // TES-888
  ...each(A, O, 'projects', 'activity/**', 'client-details', 'digests/**', 'notification-rules/**', 'notification-deliveries/**'),
  // ---- projects: identity, access, transfers and deletion
  ['PATCH', P, ({ body, params, app }) => projectBoundary(body, app, params.pid)],
  ['DELETE', P, studio('project-delete')],
  [W, `${P}/brand/**`, studio('brand')],
  // TES-1012: custom MCP servers: an agent proposes one and turns one off; their tokens, connections and deleting one are a person's.
  ['POST', `${P}/mcp-servers/preview`, A], [W, `${P}/mcp-servers/:id/tokens/**`, studio('tokens')], [W, `${P}/mcp-servers/:id/connections/**`, studio('tokens')],
  ['DELETE', `${P}/mcp-servers/:id`, studio('mcp-servers')], ['POST PATCH', `${P}/mcp-servers/**`, ({ body }) => mcpServerBoundary(body)],
  [W, `${P}/tokens/**`, studio('tokens')], [W, `${P}/oauth/grants/**`, studio('tokens')],
  [W, `${P}/members/**`, studio('members')], [W, `${P}/hand-over`, studio('members')], [W, `${P}/invitations/**`, studio('members')], [W, `${P}/roles/**`, studio('members')],
  [W, `${P}/two-factor/**`, studio('sign-in')], [W, `${P}/approval-rules`, studio('approval-rules')],
  [W, `${P}/transfer`, studio('transfer')],
  [W, `${P}/settings-file`, approval('settings-file')], [W, `${P}/copy-to-server`, approval('copy-to-server')],
  [W, `${P}/cors/**`, approval('integrations')], [W, `${P}/hooks/**`, approval('integrations')],
  [W, `${P}/modules`, approval('modules')], [W, `${P}/plugins`, approval('modules')],
  [W, `${P}/plugins/:name/settings/:page`, ({ body, params, app }) => pluginSettingsBoundary(app, params.name, isObj(body) ? body.values : undefined)],
  // secrets and connections
  ['DELETE', `${P}/email`, studio('email-transport')], [W, `${P}/email`, ({ body }) => emailBoundary(body)],
  [W, `${P}/notification-channels/**`, studio('notification-channels')],
  ['PUT', `${P}/notification-pauses`, ({ body, params, app }) => partPauseBoundary(app, { level: 'project', projectId: params.pid, organizationId: null }, body)],
  [W, `${P}/chat-connections/**`, studio('chat-connections')],
  [W, `${P}/backup/targets/**`, studio('backup-targets')],
  [W, `${P}/embed/settings`, studio('social-embeds')],
  [W, `${P}/automation-secrets/**`, studio('automation-secrets')], // names and hosts stay readable
  // AI governance: agents, their goals and eval cases, instructions, personas, AI settings, the kill switch
  ['PUT', `${P}/ai/agents/pause`, ({ body }) => pauseBoundary(body)],
  ['POST', `${P}/ai/agents/:id/goals/:goal/check`, A], ['POST', `${P}/ai/agents/:id/goals/try`, A], ['POST', `${P}/ai/agents/:id/goals/:goal/fix`, A],
  [W, `${P}/ai/agents/**`, studio('ai-agents')], [W, `${P}/ai/recipes/**`, studio('ai-agents')],
  ['POST', `${P}/ai/instructions/propose`, A],
  [W, `${P}/ai/instructions/**`, studio('ai-instructions')], [W, `${P}/ai/personas`, studio('ai-personas')],
  ['POST', `${P}/ai/evals/run`, A], ['POST', `${P}/ai/evals/runs/:id/cancel`, A], [W, `${P}/ai/evals/cases/**`, studio('ai-agents')],
  ['PATCH', `${P}/ai`, ({ body }) => projectAiBoundary(body)],
  // irreversible operations
  ['DELETE', `${P}/datasets/:name`, studio('datasets')],
  [W, `${P}/datasets/:name/promote`, approval('promote')],
  // A restore's dry run reads; the receiving half of "copy to another server" (copy: true, sent by the server a person
  // or an approval started the copy on, with this server's token) runs; any other restore is a person's.
  [W, `${P}/snapshots/:id/restore`, ({ body }) => (dry(body) || (isObj(body) && body.copy === true) ? AGENT : studio('snapshots'))], ['DELETE', `${P}/snapshots/:id`, studio('snapshots')], [W, `${P}/snapshots/prune`, studio('snapshots')],
  [W, `${P}/history/prune`, studio('history')],
  ['DELETE', `${P}/analytics`, studio('analytics-erase')],
  [W, `${P}/files/delete`, ({ body }) => (dry(body) ? AGENT : studio('other-files'))],
  [W, `${P}/files/orphans/cleanup`, ({ body }) => (dry(body) ? AGENT : studio('other-files'))],
  [W, `${C}/trash/:dataset/purge`, studio('trash')],
  // the firewall: no reads either, except what a website's firewall helper sends and reads with its token
  ['POST', `${P}/firewall/report`, A], ['GET', `${P}/firewall/snapshot`, A],
  ['*', `${P}/firewall/**`, studio('firewall')],
  // a digest's channel targets (TES-819); the rest of a digest is agent work below
  ['POST', `${P}/digests`, ({ body, params, app }) => digestBoundary(app, { pid: params.pid }, null, body)],
  ['PATCH', `${P}/digests/:id`, ({ body, params, app }) => digestBoundary(app, { pid: params.pid }, params.id, body)],
  ['DELETE', `${P}/digests/:id`, ({ params, app }) => digestBoundary(app, { pid: params.pid }, params.id, undefined, true)],
  ['PATCH', `${P}/preview-links/settings`, ({ body }) => previewSharingBoundary(body)], // TES-888
  ['PATCH', `${P}/client-details`, ({ body }) => clientDetailsBoundary(body)], // TES-888
  ['POST', `${P}/forms`, ({ body, params, app }) => formRecipientsBoundary(app, params.pid, null, body)], // TES-1032
  ['PATCH', `${P}/forms/:type`, ({ body, params, app }) => formRecipientsBoundary(app, params.pid, params.type, body)],
  // ---- everything else of a project is agent work: content, schema, data, settings, automations, email, media, …
  // Content, schema, data, settings, automations, email, media, collaboration and AI work: agents (role and policy).
  ...each(A, P, 'activity/**', 'analytics/**', 'archive', 'automation-alerts/**', 'automation-runs/**', 'automations/**', 'backup/schedules/**',
    'backup/store/**', 'cache/**', 'calendar/**', 'client-details', 'comments/**', 'datasets', 'datasets/:name', 'datasets/:name/copy', 'datasets/:name/operation-freeze/**',
    'datasets/:name/views/**', 'datasets/:name/templates/**', 'datasets/:name/types/**', 'digests/**', 'discussions/**', 'email/**', 'embed/resolve', 'embeds/**', 'export',
    'feeds', 'files/zip', 'files/copy-to-library', 'files/orphans/scan', 'forms/**', 'i18n/**', 'inbox/**', 'media/**', 'migrate/**',
    'notification-rules/**', 'notification-deliveries/**', 'onboarding', 'plugins/:name/jobs/**', 'plugins/:name/settings/:page/preview', 'preview-links/**', 'profiles/**',
    'redirect-settings', 'redirects/**', 'retention', 'routes/**', 'schema/**', 'search/**', 'sites', 'snapshots', 'snapshots/rescan', 'snapshots/:id/copy', 'structure/**',
    'tasks/**', 'translation/**', 'type-locks/**',
    'ai/test', 'ai/actions/**', 'ai/prompt/**', 'ai/runs/**', 'ai/feedback'),
  ...each(A, C, 'access/**', 'agent/**', 'ai/assistant/**', 'assets/**', 'automations/**', 'calendar/**', 'chat/**', 'comments/**', 'data/**', 'email/**', 'forms/**',
    'i18n/**', 'import/**', 'notes/**', 'preview/**', 'releases/**', 'routes/**', 'schedules/**', 'search/**', 'structure/**', 'taxonomies/**', 'trash/:dataset/restore', 'tree/**'),
  [W, '/v1/projects', A], // create_project
  // Settings of a plugin saved through its own routes are plugin settings; a dry run changes nothing.
  ['PUT', '/plugins/seo/:pid/cards/settings', ({ body }) => (dry(body) ? AGENT : approval('plugins'))],
  ['PUT', '/plugins/seo/:pid/cards/templates/:name', ({ body }) => (dry(body) ? AGENT : approval('plugins'))],
  ['DELETE', '/plugins/seo/:pid/cards/templates/:name', approval('plugins')],
  ['POST', '/plugins/seo/:pid/cards/fonts/google', ({ body }) => (dry(body) ? AGENT : approval('plugins'))],
  ['PUT', '/plugins/seo/:pid/llms/config', ({ body }) => (dry(body) ? AGENT : approval('plugins'))],
  ['POST', '/plugins/seo/:pid/llms/history/:id/restore', ({ body }) => (dry(body) ? AGENT : approval('plugins'))],
  [W, '/plugins/:name/:pid/**', A], // plugin routes (each checks its own permission)
]

/** Rules of one tier for several paths under a base. */
function each(b: Boundary, base: string, ...paths: string[]): RouteRule[] { return paths.map((p) => [W, `${base}/${p}`, b]) }

/** One compiled rule. */
interface Compiled { methods: Set<string> | null; re: RegExp; keys: string[]; boundary: RouteRule[2] }
let compiled: Compiled[] | null = null
function compile(): Compiled[] {
  return compiled ??= ROUTE_RULES.map(([m, pattern, boundary]) => {
    const keys: string[] = []
    const below = pattern.endsWith('/**')
    const base = below ? pattern.slice(0, -3) : pattern
    const body = base.split('/').map((seg) => (seg.startsWith(':') ? (keys.push(seg.slice(1)), '([^/]+)') : seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('/')
    const methods = m === '*' ? null : new Set((m === 'W' ? W : m).split(' '))
    return { methods, re: new RegExp(`^${body}${below ? '(?:/.*)?' : ''}/?$`), keys, boundary }
  })
}

/** The rule of a request, with its path parameters, or null (a read nobody restricts, or a path no rule names). */
export function routeRule(method: string, path: string): { boundary: RouteRule[2]; params: Record<string, string> } | null {
  const m = method.toUpperCase()
  for (const r of compile()) {
    if (r.methods && !r.methods.has(m)) continue // a write rule never answers a read; '*' rules cover reads too
    const hit = r.re.exec(path)
    if (!hit) continue
    return { boundary: r.boundary, params: Object.fromEntries(r.keys.map((k, i) => [k, safeDecode(hit[i + 1])])) }
  }
  return null
}

/** The boundary of a route call (method, concrete path and body), or null when no rule names it (a read, or no such route). */
export function routeBoundary(app: App | undefined, method: string, path: string, body?: unknown): (Boundary & { params: Record<string, string> }) | null {
  const rule = routeRule(method, path)
  if (!rule) return null
  const b = typeof rule.boundary === 'function' ? rule.boundary({ body, params: rule.params, app }) : rule.boundary
  return { ...b, params: rule.params }
}

// ---------------------------------------------------------------- tools
type ToolRule = Boundary | ((args: Obj, app?: App) => Boundary)

/** update_settings: the tier per scope and section, every section listed (the values that decide are the same as their routes'). */
const SETTINGS_SECTIONS: Record<string, Record<string, ToolRule>> = {
  project: {
    project: (a) => projectBoundary(a.value), brand: studio('brand'), email: (a) => emailBoundary(a.value), ai: (a) => projectAiBoundary(a.value),
    'ai.personas': studio('ai-personas'), twoFactor: studio('sign-in'), approvals: studio('approval-rules'), embeds: studio('social-embeds'),
    cors: approval('integrations'), modules: approval('modules'), plugins: approval('modules'), previewLinks: (a) => previewSharingBoundary(a.value),
    clientDetails: (a) => clientDetailsBoundary(a.value),
    sites: AGENT, i18n: AGENT, redirects: AGENT, history: AGENT, retention: AGENT, map: AGENT, dashboard: AGENT, translation: AGENT, analytics: AGENT, activity: AGENT,
    backups: AGENT, feeds: AGENT,
    notificationPauses: AGENT, // TES-893: a pause an upgrade left is refused by its route (partPauseBoundary); call_api holds it for a person
  },
  organization: {
    brand: studio('brand'), email: (a) => emailBoundary(a.value), ai: studio('ai-providers'), 'ai.personas': studio('ai-personas'), twoFactor: studio('sign-in'), sso: studio('single-sign-on'),
    approvals: studio('approval-rules'), modules: approval('modules'), plugins: approval('modules'), clientDetails: (a) => clientDetailsBoundary(a.value),
    activity: AGENT, dashboard: AGENT, notificationPauses: AGENT,
  },
  instance: {
    ai: studio('ai-providers'), 'ai.personas': studio('ai-personas'), email: (a) => emailBoundary(a.value), sessions: studio('sign-in'), signin: studio('sign-in'), sso: studio('single-sign-on'),
    twoFactor: studio('sign-in'), approvals: studio('approval-rules'), security: studio('security-traffic'), embeds: studio('social-embeds'), modules: approval('modules'), plugins: approval('modules'),
    clientDetails: (a) => clientDetailsBoundary(a.value), logging: AGENT, backups: AGENT, geocode: AGENT, searchEngines: AGENT, notificationPauses: AGENT,
  },
}
/** TES-894: a section without a tier stops the server from starting (createHttpApp, src/server/http.ts). */
export const hasSettingsTier = (scope: string, section: string): boolean => !!SETTINGS_SECTIONS[scope]?.[section]
function settingsBoundary(a: Obj): Boundary {
  const scope = a.scope === 'instance' || a.scope === 'organization' ? a.scope : 'project'
  const r = SETTINGS_SECTIONS[scope][String(a.section ?? '')]
  return !r ? AGENT : typeof r === 'function' ? r(a) : r
}

/**
 * Tools whose tier depends on the call. call_api is judged by the route it calls (so a tool that is not offered cannot
 * come back through it); call_tool by the tool it runs (each through this table again).
 */
const BY_CALL: Record<string, (args: Obj, app?: App) => Boundary> = {
  update_settings: settingsBoundary,
  update_plugin_settings: (a, app) => pluginSettingsBoundary(app, typeof a.plugin === 'string' ? a.plugin : undefined, a.values),
  set_ai_agents_paused: (a) => pauseBoundary(a),
  upsert_mcp_server: (a) => mcpServerBoundary(a), // TES-1012
  create_form: (a, app) => formRecipientsBoundary(app, typeof a.project === 'string' ? a.project : undefined, null, a), // TES-1032
  update_form: (a, app) => formRecipientsBoundary(app, typeof a.project === 'string' ? a.project : undefined, typeof a.type === 'string' ? a.type : null, a),
  call_api: (a, app) => {
    const path = routePathOf(a.path)
    const method = typeof a.method === 'string' ? a.method.toUpperCase() : 'GET'
    // call_api's own dryRun reaches the route in the body too (src/mcp/api.ts dispatch), as a declared dry run.
    const body = a.dryRun === true && (a.body === undefined || isObj(a.body)) ? { ...(isObj(a.body) ? a.body : {}), dryRun: true } : a.body
    return routeBoundary(app, method, path, body) ?? AGENT
  },
}

/** Tools that always wait for a person, whatever the agent policy (their dry runs do not). */
const APPROVAL_TOOLS: Record<string, AreaId> = {
  promote_dataset: 'promote', import_project_settings: 'settings-file',
  // the bundled plugins' configuration tools are plugin settings
  seo_card_types: 'plugins', seo_card_font: 'plugins', seo_card_template: 'plugins', seo_configure: 'plugins', seo_llms_txt_update: 'plugins',
}

/**
 * Every other MCP tool (and the tools of the agent runtime): the agent tier. A Studio-only area has no write tool; its
 * reads are here unless it is a no-reads area. A new tool goes into one of these lists (test/agent-boundaries.test.ts).
 */
export const AGENT_TOOLS: ReadonlySet<string> = new Set([
  // orientation and the escape hatches (call_tool runs a tool through this table again)
  'whoami', 'list_projects', 'get_project_context', 'describe_api', 'search_docs', 'read_docs', 'call_tool', 'list_organizations', 'get_organization',
  // content
  'query', 'get_document', 'get_document_urls', 'get_history', 'get_revision_diff', 'get_schema', 'get_settings', 'search_documents', 'search_everywhere', 'validate_documents',
  'wait_for_changes', 'resolve_route', 'check_preview', 'decode_stega', 'geocode_address', 'create_document', 'edit_document', 'discard_draft', 'mutate', 'restore_revision',
  'run_document_actions', 'publish', 'unpublish', 'delete_document', 'add_correction', 'resolve_embed', 'update_redirects', 'list_redirects', 'get_profile', 'list_profiles',
  'update_profile', 'list_calendar', 'reschedule_calendar_entry', 'create_preview_link', 'update_preview_link', 'list_preview_links', 'revoke_preview_links',
  // pages, views, templates, terms, passages
  'get_page_tree', 'move_page', 'sync_page_structure', 'get_backlinks', 'get_passages', 'list_synced_block_usages', 'add_synced_block', 'unsync_block', 'list_terms', 'upsert_terms',
  'merge_terms', 'list_views', 'query_view', 'upsert_view', 'delete_view', 'export_csv', 'list_templates', 'create_template',
  // data
  'export_dataset', 'get_dataset', 'check_data_integrity', 'clean_up_document_data', 'list_deleted_documents', 'restore_deleted_document', 'upsert_documents', 'run_bulk_action',
  'import_archive', 'import_notion', 'copy_dataset', 'update_dataset', 'create_snapshot', 'list_snapshots', 'get_snapshot',
  // releases
  'list_releases', 'get_release', 'validate_release', 'draft_release_summary', 'create_release', 'add_to_release', 'list_schedules', 'schedule_document', 'cancel_schedule',
  // media
  'list_assets', 'get_asset', 'get_media_stats', 'list_asset_folders', 'list_similar_assets', 'upload_asset', 'update_assets', 'update_asset_folder', 'delete_assets', 'replace_asset',
  'transcribe_asset', 'list_other_files', 'copy_file_to_library', 'clean_up_orphaned_files',
  // schema and structure
  'upsert_type', 'delete_type', 'add_field_member', 'rename_field', 'set_schema_owner', 'set_type_locked', 'get_structure', 'update_structure',
  // i18n
  'get_translation_status', 'get_translation_work', 'submit_translations', 'start_translation_job', 'list_translation_jobs', 'list_translation_reviews', 'review_translation',
  'copy_locale_values', 'set_translation_sync', 'get_dictionary', 'set_dictionary_entries', 'register_dictionary_keys',
  // collaboration and Tasks
  'list_comments', 'add_comment', 'edit_comment', 'delete_comment', 'react_to_comment', 'resolve_comment', 'list_mentionable_people', 'list_notes',
  'get_note', 'write_note', 'update_note', 'delete_note', 'set_note_reminder', 'list_discussions', 'get_discussion', 'start_discussion', 'reply_to_discussion', 'update_discussion',
  'get_document_access', 'share_document', 'unshare_document', 'list_tasks', 'decide_task', 'list_inbox', 'update_inbox',
  // forms
  'get_form', 'list_submissions', 'add_submission_note', 'update_submission_status', 'send_test_submission',
  // automations and notification rules
  'list_automations', 'get_automation', 'list_automation_runs', 'get_automation_run', 'list_automation_step_types', 'list_automation_templates', 'get_automation_version_diff',
  'upsert_automation', 'test_automation', 'create_automation_from_template', 'restore_automation_version', 'set_automation_enabled', 'rotate_automation_hook_key',
  'run_automation', 'retry_automation_run', 'cancel_automation_run', 'list_notification_channels', 'list_notification_rules', 'list_notification_deliveries',
  'upsert_notification_rule', 'delete_notification_rule',
  // email and digests
  'list_email_messages', 'get_email_message', 'send_test_email', 'set_email_suppression', 'list_digests', 'list_digest_sources', 'preview_digest', 'upsert_digest', 'send_digest', 'delete_digest',
  // analytics, activity, dashboards
  'get_analytics_overview', 'get_analytics_usage', 'list_analytics_alerts', 'list_analytics_queries', 'list_analytics_requests', 'query_analytics', 'list_activity',
  'get_activity_event', 'get_dashboard', 'get_widget_data', 'list_dashboard_templates', 'apply_dashboard_template',
  // AI: reading the configuration, using AI, runs, proposals
  'list_ai_agents', 'list_ai_instructions', 'preview_ai_prompt', 'test_ai', 'get_ai_usage', 'list_ai_calls', 'list_ai_feedback', 'add_ai_feedback', 'propose_instruction',
  'list_my_ai_preferences', 'delete_my_ai_preference', 'list_ai_goals', 'check_ai_goal', 'run_ai_goal_fixes', 'list_ai_eval_cases', 'get_ai_eval_run', 'run_ai_evals',
  'list_ai_runs', 'start_ai_run', 'update_ai_run', 'cancel_ai_run', 'revert_ai_run', 'replay_ai_run', 'ask_assistant', 'list_ai_actions', 'upsert_ai_action', 'delete_ai_action',
  'draft_ai_action', 'run_ai_action', 'run_agent_action',
  // administration that stays with agents: members and tokens are read only here
  'list_members', 'list_roles', 'list_tokens', 'list_mcp_servers', 'set_project_archived', 'create_project', 'create_organization', 'refresh_search_index', 'get_plugin_settings', 'get_plugin',
  'list_plugin_catalog', 'apply_dashboard_template',
  // the server (instance admins' credentials)
  'get_instance_status', 'get_server_backups', 'preview_server_backup_retention', 'run_server_backup', 'verify_server_backup', 'list_ai_models',
  // the bundled plugins' tools
  'seo_ai_audit', 'seo_crawler_hits', 'seo_llms_txt', 'seo_llms_txt_check', 'seo_ai_page', 'seo_robots', 'menus_location', 'menus_overview', 'seo_card_preview', 'seo_card_templates', 'seo_card_regenerate',
  'seo_audit', 'seo_meta', 'seo_settings_check', 'seo_sitemap_check', 'seo_insights_document', 'seo_insights_links', 'seo_insights_opportunities', 'seo_insights_site',
  'seo_insights_test_connection', 'seo_insights_sync', 'ai_assets_edit_image', 'ai_assets_generate_image', 'ai_assets_status',
])

/** Is the tool's tier decided in this table (the coverage test asks)? */
export const toolHasTier = (name: string): boolean => AGENT_TOOLS.has(name) || name in APPROVAL_TOOLS || name in BY_CALL

/**
 * The boundary of one tool call. Without arguments (listing) a call-dependent tool counts as an agent tool. A tool that
 * is not in the table (a third-party plugin's tool, the agent runtime's own) runs by role and policy. `projectId`: the
 * project of a call that names none (the default of the MCP address, the project of an agent's run).
 */
export function toolBoundary(name: string, args?: Obj, app?: App, projectId?: string | null): Boundary {
  if (name in APPROVAL_TOOLS) return approval(APPROVAL_TOOLS[name])
  const f = BY_CALL[name]
  return args && f ? f(projectId && args.project === undefined ? { ...args, project: projectId } : args, app) : AGENT
}

// ---------------------------------------------------------------- callers and approvals
/**
 * Is this caller an agent: anything but a person signed in to the Studio? Tokens of every kind, personal agent
 * credentials and OAuth connections, and a person's principal an agent acts through (an MCP connection, the assistant).
 */
export function isAgentCaller(p: Principal | null | undefined): boolean {
  if (!p || p.kind === 'anonymous') return false
  return p.kind !== 'user' || !!p.agent
}

/**
 * Did a person approve the call this code runs for? An MCP call a person approved in the Inbox (the call
 * scope), or an AI run's held call a person approved (the AI call scope). In-process dispatches share both scopes.
 */
export function personApproved(): boolean {
  return !!callScope()?.approved || !!aiCall()?.floorApproved
}

// ---------------------------------------------------------------- the refusal
/** Where a Studio-only change is made: the level's screen of the area (ids from the route or the tool call). */
export function studioUrl(app: App, area: AreaId, ids: { projectId?: string | null; organizationId?: string | null; instance?: boolean; account?: boolean }): string {
  const a = areaOf(area)
  const base = `${app.config.publicUrl.replace(/\/$/, '')}/admin`
  const enc = encodeURIComponent
  if (ids.projectId && a.project !== undefined) {
    const ds = app.admin.project(ids.projectId)?.settings?.defaultDataset ?? 'production'
    return `${base}/p/${enc(ids.projectId)}/${enc(ds)}${a.project ? `/${a.project}` : ''}`
  }
  if (ids.organizationId && a.organization !== undefined) return `${base}/organizations/${enc(ids.organizationId)}/${a.organization}`
  if (ids.account && a.account !== undefined) return `${base}/account${a.account ? `/${a.account}` : ''}`
  if (a.instance !== undefined) return `${base}/instance${a.instance ? `/${a.instance}` : ''}`
  if (a.account !== undefined) return `${base}/account${a.account ? `/${a.account}` : ''}`
  if (a.organization !== undefined && ids.organizationId) return `${base}/organizations/${enc(ids.organizationId)}/${a.organization}`
  return base
}

/** 403 studio_only: what an agent hears for a Studio-only change, or a read of a no-reads area. */
export function studioOnly(app: App, area: AreaId, ids: Parameters<typeof studioUrl>[2], o: { read?: boolean; what?: string } = {}): SepareError {
  const a = areaOf(area)
  const url = studioUrl(app, area, ids)
  const what = o.what ?? a.label
  return new SepareError(403, 'studio_only', o.read
    ? `${what}: agents cannot read this area; it is open only to people signed in to the Studio`
    : `${what}: agents cannot change this; a person makes this change in the Studio`, {
    details: { area, url },
    hint: `Tell the user what you wanted to change and why, and give them the link: ${url}. Agents (MCP, API tokens, AI agents, the assistant) never make this change; docs: https://separe.dev/docs/reference/permissions#agent-boundaries`,
  })
}

/** The ids of a route for studioUrl: its project, organization, the instance or the account. */
export function routeIds(path: string, params: Record<string, string>): Parameters<typeof studioUrl>[2] {
  return { projectId: params.pid ?? null, organizationId: params.oid ?? null, instance: path.startsWith('/v1/instance'), account: path.startsWith('/v1/auth') }
}

/** The ids of a tool call for studioUrl: call_api's route, or the scope the call acts at (update_settings and the like). */
export function toolIds(name: string, args: Obj, projectId: string | null, organizationId: string | null): Parameters<typeof studioUrl>[2] {
  if (name === 'call_api' && typeof args.path === 'string') {
    const path = routePathOf(args.path.split('?')[0])
    return routeIds(path, routeRule(typeof args.method === 'string' ? args.method : 'GET', path)?.params ?? {})
  }
  if (args.scope === 'instance') return { instance: true }
  if (args.scope === 'organization') return { organizationId: typeof args.organizationId === 'string' ? args.organizationId : typeof args.organization === 'string' ? args.organization : organizationId }
  return { projectId, organizationId }
}
