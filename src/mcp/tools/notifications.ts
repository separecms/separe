// The notifications module for agents: channels (chats over webhooks, email addresses, SMS numbers), rules that send
// chosen activity to them, and the delivery log, at the project, an organization or the server. Thin adapters over
// the HTTP routes (src/server/routes/notification-channels.ts), run in-process as the caller, so the routes' checks
// decide (project admin, organization administrator, instance admin). Secrets are write-only: no tool returns them.
import { ANN, toolHelpers, type ToolHints } from '../registry.ts'
import { callApi, type ApiCall } from '../dispatch.ts'
import type { Principal } from '../../auth/permissions.ts'
import { registerScopedTools, scopeOf, scopeProp, projectOf, instanceAs, organizationAs, organizationIdOf, organizationIdProp, type ScopeEnv, type ScopedTool } from './_scope.ts'
import { str, strs, bool, objectArg, enc, int } from './_api.ts'
import { CHANNEL_KINDS, DELIVERY_STATUSES, SMS_PROVIDERS, WEBHOOK_FORMATS } from '../../notifications/types.ts'

const SCOPES = ['project', 'organization', 'instance'] as const
const scopeArg = scopeProp(SCOPES, 'Whose notifications')
const ann = (title: string, a: ToolHints) => ({ title, ...a })
const GROUP = 'admin.integrations'
const policy = (readOnly: boolean) => (a: { scope?: unknown }) =>
  a.scope === 'instance' ? { group: 'instance', readOnly } : a.scope === 'organization' ? { group: 'organizations', readOnly } : undefined

/** The level's path prefix and the principal to call it as. */
function target(env: ScopeEnv, a: { scope?: unknown; organizationId?: unknown }): { base: string; as: Principal } {
  const scope = scopeOf(env, a, SCOPES)
  if (scope === 'project') { const { project, access } = projectOf(env); return { base: `/v1/projects/${enc(project.id)}`, as: access.principal } }
  if (scope === 'organization') return { base: `/v1/organizations/${enc(organizationIdOf(env, a))}`, as: organizationAs(env) }
  return { base: '/v1/instance', as: instanceAs(env) }
}
const run = (env: ScopeEnv, a: Record<string, unknown>, call: (base: string) => ApiCall) => { const t = target(env, a); return callApi(env.app, t.as, call(t.base)) }
const omit = (a: Record<string, unknown>, keys: string[]) => Object.fromEntries(Object.entries(a).filter(([k, v]) => !keys.includes(k) && v !== undefined))
const LEVEL = ['scope', 'organizationId']

const FILTERS = 'filters { action (required: names, prefix.*, or *), docType, dataset, actorKind, actor, project, outcome, via, category }: lists; !value leaves it out.'

registerScopedTools((env): ScopedTool[] => [
  {
    name: 'list_notification_channels', toolset: 'automations', module: 'notifications', title: 'List notification channels', group: GROUP, perm: 'admin', annotations: ann('List notification channels', ANN.read), policyFor: policy(true),
    description: 'Channels of a level (scope): id, name, kind (webhook | email | sms | chat), config, target (a URL by its host only), secrets (set or not), state (active | failing | paused | off), lastError, usedBy (rules).',
    inputSchema: toolHelpers.obj({ scope: scopeArg, organizationId: organizationIdProp }),
    run: (a: any) => run(env, a, (base) => ({ method: 'GET', path: `${base}/notification-channels` })),
  },
  {
    name: 'upsert_notification_channel', toolset: 'automations', module: 'notifications', title: 'Create or change a notification channel', group: GROUP, perm: 'admin', egress: true, annotations: ann('Create or change a notification channel', { ...ANN.update, openWorldHint: true }), policyFor: policy(false),
    sensitiveArgs: ['url', 'authToken', 'apiSecret', 'token'],
    description: 'Create (no id) or change (id; absent fields kept) a channel. webhook: format + url (a chat\'s incoming webhook; json is signed and answers signingSecret once). email: addresses. sms: provider twilio (accountSid, authToken) | vonage (apiKey, apiSecret) | http (url, token), numbers in E.164, sender, dailyCap. chat (a project, the chat module): connectionId + space (spaces/<id>). ' +
      'Secrets are never returned. paused: false resumes. dryRun checks only. Then test_notification_channel. Guide: guides/notification-channels.',
    inputSchema: toolHelpers.obj({
      scope: scopeArg, organizationId: organizationIdProp, id: str('Channel to change'), name: str('Name'), kind: str('Kind (fixed)', { enum: [...CHANNEL_KINDS] }), format: str('Webhook format', { enum: [...WEBHOOK_FORMATS] }),
      url: str('Webhook or SMS gateway URL (secret)'), addresses: strs('Email addresses'), provider: str('SMS connector', { enum: [...SMS_PROVIDERS] }), numbers: strs('E.164 numbers'), sender: str('SMS sender'),
      dailyCap: { type: 'integer', minimum: 1, maximum: 1000, description: 'SMS a day' }, accountSid: str('Twilio Account SID'), authToken: str('Twilio auth token'), apiKey: str('Vonage API key'), apiSecret: str('Vonage API secret'),
      token: str('SMS gateway bearer token'), rotateSecret: bool('New signing secret'), threads: bool('Google Chat: reply in threads (default true)'), connectionId: str('chat: connection'), space: str('chat: spaces/<id>'), enabled: bool('Off with false'), paused: bool('false resumes'), dryRun: bool('Check only'),
    }),
    run: (a: any) => run(env, a, (base) => (a.id
      ? { method: 'PATCH', path: `${base}/notification-channels/${enc(a.id)}`, body: omit(a, [...LEVEL, 'id']) }
      : { method: 'POST', path: `${base}/notification-channels`, body: omit(a, LEVEL) })),
  },
  {
    name: 'delete_notification_channel', toolset: 'automations', module: 'notifications', title: 'Delete a notification channel', group: GROUP, perm: 'admin', confirm: true, annotations: ann('Delete a notification channel', ANN.destructive), policyFor: policy(false),
    description: 'Delete a channel and its delivery log; rules lose it (rulesChanged). Needs confirm: true.',
    inputSchema: toolHelpers.obj({ scope: scopeArg, organizationId: organizationIdProp, id: str('Channel id'), confirm: toolHelpers.confirm }, ['id']),
    run: (a: any) => run(env, a, (base) => ({ method: 'DELETE', path: `${base}/notification-channels/${enc(a.id)}` })),
  },
  {
    name: 'test_notification_channel', toolset: 'automations', module: 'notifications', title: 'Send a test message to a channel', group: GROUP, perm: 'admin', egress: true, annotations: ann('Send a test message to a channel', { ...ANN.write, openWorldHint: true }), policyFor: policy(false),
    description: 'Send a "Separe test: …" message now; answers ok, status, response, error. At most 10 per channel in 10 minutes.',
    inputSchema: toolHelpers.obj({ scope: scopeArg, organizationId: organizationIdProp, id: str('Channel id') }, ['id']),
    run: (a: any) => run(env, a, (base) => ({ method: 'POST', path: `${base}/notification-channels/${enc(a.id)}/test` })),
  },
  {
    name: 'list_notification_rules', toolset: 'automations', module: 'notifications', title: 'List notification rules', group: GROUP, perm: 'admin', annotations: ann('List notification rules', ANN.read), policyFor: policy(true),
    description: 'Rules of a level: filters, channels, template, batchSeconds, maxPerHour, quietHours, includePrivate, lastMatchedAt. actions: true answers the catalog of actions a rule can name (by area, with default messages and placeholders).',
    inputSchema: toolHelpers.obj({ scope: scopeArg, organizationId: organizationIdProp, actions: bool('The action catalog') }),
    run: (a: any) => run(env, a, (base) => ({ method: 'GET', path: `${base}/notification-rules${a.actions ? '/actions' : ''}` })),
  },
  {
    name: 'upsert_notification_rule', toolset: 'automations', module: 'notifications', title: 'Create or change a notification rule', group: GROUP, perm: 'admin', annotations: ann('Create or change a notification rule', ANN.update), policyFor: policy(false),
    description: 'Create (no id) or change (id) a rule: which activity of this level goes to which of its channels. ' + FILTERS + ' ' +
      'Sends only what the level\'s admins read; private types stay out unless includePrivate. dryRun: true saves nothing and answers preview (matches among the last 50 entries, each channel\'s message): preview first.',
    inputSchema: toolHelpers.obj({
      scope: scopeArg, organizationId: organizationIdProp, id: str('Rule to change'), name: str('Name'), enabled: bool('Off with false'), filters: objectArg('What to send'), channels: strs('Channel ids of this level'),
      template: { type: ['object', 'null'], description: '{ title, text } with {summary} {actor} {where} {url} …' }, batchSeconds: { type: 'integer', minimum: 0, maximum: 3600, description: 'Burst window' },
      maxPerHour: { type: ['integer', 'null'], minimum: 1, maximum: 1000, description: 'Per channel' }, quietHours: { type: ['object', 'null'], description: '{ from: "22:00", to: "07:00", timeZone }' },
      includePrivate: bool('Private types too'), dryRun: bool('Preview only'),
    }),
    run: (a: any) => run(env, a, (base) => (a.id
      ? { method: 'PATCH', path: `${base}/notification-rules/${enc(a.id)}`, body: omit(a, [...LEVEL, 'id']) }
      : { method: 'POST', path: `${base}/notification-rules`, body: omit(a, LEVEL) })),
  },
  {
    name: 'delete_notification_rule', toolset: 'automations', module: 'notifications', title: 'Delete a notification rule', group: GROUP, perm: 'admin', confirm: true, annotations: ann('Delete a notification rule', ANN.destructive), policyFor: policy(false),
    description: 'Delete a rule (its channels stay; enabled: false pauses it instead). Needs confirm: true.',
    inputSchema: toolHelpers.obj({ scope: scopeArg, organizationId: organizationIdProp, id: str('Rule id'), confirm: toolHelpers.confirm }, ['id']),
    run: (a: any) => run(env, a, (base) => ({ method: 'DELETE', path: `${base}/notification-rules/${enc(a.id)}` })),
  },
  {
    name: 'list_notification_deliveries', toolset: 'automations', module: 'notifications', untrustedOutput: true, title: 'Notification delivery log', group: GROUP, perm: 'admin', annotations: ann('Notification delivery log', ANN.read), policyFor: policy(true),
    description: 'Delivery log, newest first: status (pending | sent | failed | skipped), message, eventCount, attempts, lastStatus, lastError. Retry: call_api POST …/notification-deliveries/<id>/retry.',
    inputSchema: toolHelpers.obj({ scope: scopeArg, organizationId: organizationIdProp, channel: str('Channel id'), rule: str('Rule id'), status: strs('Statuses', { enum: [...DELIVERY_STATUSES] }), page: int('Page, from 1', { minimum: 1 }), pageSize: int('Rows per page (default 20, max 200)', { minimum: 1, maximum: 200 }) }),
    run: (a: any) => run(env, a, (base) => ({ method: 'GET', path: `${base}/notification-deliveries`, query: { channel: a.channel, rule: a.rule, status: a.status?.join(','), page: a.page, pageSize: a.pageSize ?? 20 } })),
  },
])
