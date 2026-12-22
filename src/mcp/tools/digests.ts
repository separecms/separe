// TES-819: digests for agents (the notifications module): digests a project or organization administrator (or an instance admin, for
// the server) defines (sections from the dashboard widgets, recipients, a schedule), their preview, a test to yourself,
// a send with dryRun and the history. Pausing every digest of a place is a route (PUT …/notification-pauses) agents reach
// with call_api: one PUT adds nothing a tool would (CONTRIBUTING § Agent tools: the budget); list_digests shows it.
// Thin adapters over the HTTP routes (src/server/routes/digests.ts), run in-process as the caller, so the routes'
// checks decide (project admin, organization administrator). Guide: guides/digests.
// TES-819: a digest's channel targets and audience role are Studio only (src/auth/agent-boundaries.ts): upsert_digest
// does not offer them, and a call that changes them answers 403 studio_only; reading them is open.
import { ANN, toolHelpers, type ToolHints } from '../registry.ts'
import { callApi, type ApiCall } from '../dispatch.ts'
import type { Principal } from '../../auth/permissions.ts'
import { registerScopedTools, scopeOf, scopeProp, projectOf, organizationAs, organizationIdOf, organizationIdProp, instanceAs, type ScopeEnv, type ScopedTool } from './_scope.ts'
import { str, bool, enc, int } from './_api.ts'
import { RECIPIENT_MODES } from '../../digest/definition.ts'
import { SCHEDULE_PRESETS } from '../../digest/schedule.ts'

const SCOPES = ['project', 'organization', 'instance'] as const
const scopeArg = scopeProp(SCOPES, 'Whose digests')
const ann = (title: string, a: ToolHints) => ({ title, ...a })
const GROUP = 'admin.integrations'
const policy = (readOnly: boolean) => (a: { scope?: unknown }) => (a.scope === 'organization' ? { group: 'organizations', readOnly } : a.scope === 'instance' ? { group: 'instance', readOnly } : undefined)
const common = { toolset: 'email', module: 'notifications', group: GROUP, perm: 'admin' } as const

function target(env: ScopeEnv, a: { scope?: unknown; organizationId?: unknown }): { base: string; as: Principal } {
  const scope = scopeOf(env, a, SCOPES)
  if (scope === 'project') { const { project, access } = projectOf(env); return { base: `/v1/projects/${enc(project.id)}`, as: access.principal } }
  if (scope === 'instance') return { base: '/v1/instance', as: instanceAs(env) }
  return { base: `/v1/organizations/${enc(organizationIdOf(env, a))}`, as: organizationAs(env) }
}
const run = (env: ScopeEnv, a: Record<string, unknown>, call: (base: string) => ApiCall) => { const t = target(env, a); return callApi(env.app, t.as, call(t.base)) }
const LEVEL = ['scope', 'organizationId']
const omit = (a: Record<string, unknown>, keys: string[]) => Object.fromEntries(Object.entries(a).filter(([k, v]) => !keys.includes(k) && v !== undefined))

const SECTIONS = {
  type: 'array', maxItems: 12,
  description: 'Each { source (list_digest_sources), title?, settings? (its settingsSchema) }. Empty sections are left out; text is a note only.',
  items: { type: 'object', properties: { source: { type: 'string' }, title: { type: 'string' }, settings: { type: 'object' }, key: { type: 'string' } }, required: ['source'] },
}
const RECIPIENTS = {
  type: 'object',
  description: 'assigned: the people (user ids) and roles named; subscribe: members opt in (roles limit who may). Roles: project built-in or custom ids; organization administrator, developer, member; instance admin. An unsubscribe is final for administrators.',
  properties: { mode: { type: 'string', enum: [...RECIPIENT_MODES] }, people: { type: 'array', items: { type: 'string' } }, roles: { type: 'array', items: { type: 'string' } } },
}
const SCHEDULE = {
  type: 'object',
  description: 'daily | weekly (weekday 0-6, 0 Sunday) | monthly (monthDay) at hour, or custom cron (max 4 runs a day); timeZone; quietWeekdays; recipientZones (default true: a person with their own time zone gets a preset digest at its hour in their zone).',
  properties: { preset: { type: 'string', enum: [...SCHEDULE_PRESETS] }, hour: { type: 'integer', minimum: 0, maximum: 23 }, weekday: { type: 'integer', minimum: 0, maximum: 6 }, monthDay: { type: 'integer', minimum: 1, maximum: 28 }, cron: { type: 'string' }, timeZone: { type: 'string' }, quietWeekdays: { type: 'array', items: { type: 'integer', minimum: 0, maximum: 6 } }, recipientZones: { type: 'boolean' } },
}

export const registerDigestTools = () => registerScopedTools((env): ScopedTool[] => [
  {
    name: 'list_digest_sources', ...common, title: 'List digest sources', annotations: ann('List digest sources', ANN.read), policyFor: policy(true),
    description: 'The sections a digest can have: dashboard widgets with a digest view (id, title, description, settingsSchema, visibleToYou). A recipient sees a section only where they could see the widget. It also has targets (the place\'s notification channels; set in the Studio only) and aiSummary (whether a summary can be written now).',
    inputSchema: toolHelpers.obj({ scope: scopeArg, organizationId: organizationIdProp }),
    run: (a: any) => run(env, a, (base) => ({ method: 'GET', path: `${base}/digest-sources` })),
  },
  {
    name: 'list_digests', ...common, title: 'List digests', annotations: ann('List digests', ANN.read), policyFor: policy(true),
    description: 'Digests of a project, organization or (instance) the server: name, enabled, sections, recipients, schedule, aiSummary, targets (channels, read only), audienceRole, nextRunAt, lastRun, paused (every digest of a place: call_api PUT …/notification-pauses { part: "digests", paused, until? }). id: one digest; with runs: true its history (each run with every recipient\'s and target\'s outcome, and the summary\'s).',
    inputSchema: toolHelpers.obj({ scope: scopeArg, organizationId: organizationIdProp, id: str('One digest'), runs: bool('The history of id'), page: int('History page, from 1', { minimum: 1 }), pageSize: int('Runs per page (default 20, max 100)', { minimum: 1, maximum: 100 }) }),
    run: (a: any) => run(env, a, (base) => (a.id
      ? (a.runs ? { method: 'GET', path: `${base}/digests/${enc(a.id)}/runs`, query: { page: a.page, pageSize: a.pageSize } } : { method: 'GET', path: `${base}/digests/${enc(a.id)}` })
      : { method: 'GET', path: `${base}/digests` })),
  },
  {
    name: 'upsert_digest', ...common, title: 'Create or change a digest', annotations: ann('Create or change a digest', ANN.update), policyFor: policy(false),
    description: 'Create (no id) or change (id; absent fields kept) a digest. dryRun: true saves nothing and answers the preview and the next 3 runs (upcoming: each in its time zone): preview first. aiSummary { enabled } opens each copy with an AI summary (a project\'s AI budget pays; an organization\'s or the server\'s digest uses the server\'s models, no budget). Channel targets and the audience role are set in the Studio only: leave them out. Limits: 20 digests, 12 sections, 500 recipients. Guide: guides/digests.',
    inputSchema: toolHelpers.obj({
      scope: scopeArg, organizationId: organizationIdProp, id: str('Digest to change'), name: str('Name (the email subject starts with it)'), description: str('One line shown in Account › Notifications'),
      dataset: str('Project digests: the dataset sections read (default the project\'s)'), sections: SECTIONS, recipients: RECIPIENTS, schedule: SCHEDULE,
      skipWhenEmpty: bool('Skip a recipient with nothing new (default true)'), enabled: bool('Off with false'), dryRun: bool('Preview only'),
      aiSummary: { type: 'object', description: '{ enabled: true } opens each copy with 2 to 4 sentences by an AI model (off by default; one call per distinct copy): the project\'s model and budget, or the server\'s models above projects', properties: { enabled: { type: 'boolean' } }, required: ['enabled'] },
    }),
    run: (a: any) => run(env, a, (base) => (a.id
      ? { method: 'PATCH', path: `${base}/digests/${enc(a.id)}`, body: omit(a, [...LEVEL, 'id']) }
      : { method: 'POST', path: `${base}/digests`, body: omit(a, LEVEL) })),
  },
  {
    name: 'delete_digest', ...common, title: 'Delete a digest', confirm: true, annotations: ann('Delete a digest', ANN.destructive), policyFor: policy(false),
    description: 'Delete a digest with its history and subscriptions (enabled: false pauses it instead). Needs confirm: true.',
    inputSchema: toolHelpers.obj({ scope: scopeArg, organizationId: organizationIdProp, id: str('Digest id'), confirm: toolHelpers.confirm }, ['id']),
    run: (a: any) => run(env, a, (base) => ({ method: 'DELETE', path: `${base}/digests/${enc(a.id)}` })),
  },
  {
    name: 'preview_digest', ...common, title: 'Preview a digest', untrustedOutput: true, annotations: ann('Preview a digest', ANN.read), policyFor: policy(true),
    description: 'The digest\'s email as you get it now (subject, html, markdown, each section\'s outcome) and the recipients. as: a recipient\'s user id renders it with their access (recorded). Sends nothing.',
    inputSchema: toolHelpers.obj({ scope: scopeArg, organizationId: organizationIdProp, id: str('Digest id'), as: str('A recipient\'s user id') }, ['id']),
    run: (a: any) => run(env, a, (base) => ({ method: 'POST', path: `${base}/digests/${enc(a.id)}/preview`, body: a.as ? { as: a.as } : {} })),
  },
  {
    name: 'send_digest', ...common, title: 'Send a digest', egress: true, confirmFor: (a: { test?: unknown; dryRun?: unknown }) => !a.test && !a.dryRun, annotations: ann('Send a digest', { ...ANN.destructiveWrite, openWorldHint: true }), policyFor: policy(false),
    description: 'test: true mails your own rendering to you only. Otherwise sends it now to every recipient (their own access; empty ones skipped) and to its channel targets; needs confirm: true. dryRun: each recipient\'s and target\'s outcome, nothing sent.',
    inputSchema: toolHelpers.obj({ scope: scopeArg, organizationId: organizationIdProp, id: str('Digest id'), test: bool('Only to you'), dryRun: bool('Who would get it'), confirm: toolHelpers.confirm }, ['id']),
    run: (a: any) => run(env, a, (base) => (a.test
      ? { method: 'POST', path: `${base}/digests/${enc(a.id)}/test` }
      : { method: 'POST', path: `${base}/digests/${enc(a.id)}/send`, body: { dryRun: !!a.dryRun } })),
  },
])
