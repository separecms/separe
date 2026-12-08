// WS-O (TES-200): API tokens and their agent policies over MCP (the secret is shown once; policies never exceed the
// caller's). 0.17: datasets, members, invitations, roles, CORS, webhooks and the audit log go through call_api.
// TES-517: the same tools manage instance tokens (TES-475) with scope "instance" (they were list_instance_tokens,
// create_instance_token and revoke_instance_token), and list_tokens { id } returns one token (it was get_token_policy).
import { ANN, toolHelpers } from '../registry.ts'
import { callApi } from '../dispatch.ts'
import { enc, str, int, strs, policyArg, PERMISSION_ENUM, pagingProps, pagingQuery } from './_api.ts'
import { SepareError } from '../../lib/errors.ts'
import { INSTANCE_TOKEN_MAX_DAYS } from '../../identity/instance-tokens.ts'
import { registerScopedTools, scopeOf, scopeProp, projectOf, instanceAs, type ScopeEnv } from './_scope.ts'

const SCOPES = ['project', 'instance'] as const
const T = '/v1/instance/tokens'
const scope = scopeProp(SCOPES, 'project: the project\'s API tokens (tok_…); instance: instance tokens (tsi_…, service credentials for the whole server)')
/** C15: the type scope argument of create_token and update_token (src/auth/permissions.ts TypeScope). */
const typesArg = {
  type: 'object', additionalProperties: false,
  description: 'Type scope: { read, write }. read: null = every type, private content included; a list = those types (all of their documents); "*" in read = every other type without its private content (the default, ["*"]). write: null = every type, or a list; writes stay within read. Instance tokens: read only.',
  properties: {
    read: { type: ['array', 'null'], items: { type: 'string' }, description: 'Types it reads, e.g. ["*", "lead"] (everything public plus the private type lead) or ["post", "author"]; null = everything' },
    write: { type: ['array', 'null'], items: { type: 'string' }, description: 'Types it writes (write-only form tokens: the private types it may create); null = every type' },
  },
}
/** TES-528: an agent never creates an instance token (the route refuses it too). */
const instanceTokenHumanRequired = () => new SepareError(403, 'human_required', 'Creating an instance token needs a person signed in to the Studio; agents cannot do this', {
  hint: `Ask an instance admin to create it under Server admin › Security › Tokens (access read or ops, an expiry of 1 to ${INSTANCE_TOKEN_MAX_DAYS} days). Agents may still list and revoke instance tokens (list_tokens and revoke_token with scope "instance")` })
const policyGroup = (readOnly: boolean) => (a: { scope?: unknown }) => ({ group: a.scope === 'instance' ? 'instance' : 'admin.tokens', readOnly })
const projectBase = (env: ScopeEnv) => { const { project, access } = projectOf(env); return { p: (path: string) => `/v1/projects/${project.id}${path}`, as: access.principal } }

registerScopedTools((env) => [
  {
    name: 'list_tokens', toolset: 'admin', title: 'List API tokens', group: 'admin.tokens', perm: 'admin', annotations: { title: 'List API tokens', ...ANN.read }, policyFor: policyGroup(true),
    description: 'API tokens of the project with permissions, dataset scope, type scope (`types: { read, write }`), rate limit, agent policy (the tools that wait for a person\'s approval), OAuth origin and `origin` (who created it: a person or an agent credential). With id: that one token. ' +
      'scope "instance" (instance admins only): every instance token of this server, newest first, with scope (read: the content of every project in reach; ops: health, metrics, analytics summaries, database statistics, backup status, updates), ' +
      'status (active, expired, revoked), expiresAt, organizations (null = all), types (what it reads), allowedIps, rateLimit, who created it, lastUsedAt and lastUsedIp. Secrets are never shown again after creation.',
    inputSchema: toolHelpers.obj({ scope, id: str('Only this token (tok_… or, with scope instance, itk_…)'), ...pagingProps(['created', 'label', 'role', 'lastUsed'], 500) }),
    run: (a) => {
      if (scopeOf(env, a, SCOPES) === 'instance') return callApi(env.app, instanceAs(env), { method: 'GET', path: a.id ? `${T}/${enc(String(a.id))}` : T })
      const { p, as } = projectBase(env)
      return a.id ? callApi(env.app, as, { method: 'GET', path: p(`/tokens/${enc(String(a.id))}`) }) : callApi(env.app, as, { method: 'GET', path: p('/tokens'), query: pagingQuery(a) })
    },
  },
  {
    name: 'create_token', toolset: 'admin', title: 'Create API token', group: 'admin.tokens', perm: 'admin', annotations: { title: 'Create API token', ...ANN.write }, policyFor: policyGroup(false),
    description: 'Create a project API token with a role, like a Sanity robot token: viewer (read, e.g. a website), contributor (drafts and assets, no publishing: the usual agent token), editor (also publishes), developer (also schema and the optional modules), admin. ' +
      '"permissions" is the advanced alternative for special tokens, e.g. ["content:create"] with types.write naming the form types for a form intake token. ' +
      'types: { read, write } is the type scope; the default reads every type but no private content (read: ["*"]), so name a private type (form submissions, a private handbook, private pages) in read only when the consumer needs it. The role, datasets and types can never exceed yours, and an agent policy you set stays inside your own. The secret is returned ONCE: hand it to the user, do not store it in content. ' +
      'A token with admin (role admin, or "admin" in permissions) is created by a person in the Studio only: 403 human_required (it would outlive this session). ' +
      'Instance tokens (tsi_…) are created by people only: scope "instance" answers 403 human_required; ask an instance admin to create one under Server admin › Security › Tokens. list_tokens and revoke_token still take scope "instance".',
    inputSchema: toolHelpers.obj({ scope, label: str('What the token is for'),
      role: str('Project token: role (default viewer)', { enum: ['viewer', 'contributor', 'editor', 'developer', 'admin'] }), permissions: strs('Project token, advanced: a custom permission list instead of a role', { enum: PERMISSION_ENUM }), datasets: strs('Project token: limit to these datasets (default: all you can access)'),
      types: typesArg, rateLimit: int('Requests per minute (default: instance default)', { minimum: 1, maximum: 100000 }), policy: policyArg,
      agentId: str('Project token: act as this custom agent (id or slug): its access, tools, approvals and kill switches apply') }),
    run: (a) => {
      const { scope: _s, ...rest } = a
      // TES-528 (TES-498): instance tokens are people-only, like organization tokens.
      if (a.scope === 'instance') throw instanceTokenHumanRequired()
      scopeOf(env, a, SCOPES)
      if (!a.label) throw new SepareError(400, 'bad_request', 'create_token needs a label', { hint: 'label: what the token is for, e.g. "Website (read)"' })
      const { p, as } = projectBase(env)
      return callApi(env.app, as, { method: 'POST', path: p('/tokens'), body: rest })
    },
  },
  ...(env.project ? [{
    name: 'update_token', toolset: 'admin', title: 'Change token limits and policy', group: 'admin.tokens', perm: 'admin', annotations: { title: 'Change token limits and policy', ...ANN.update },
    description: 'Change a project token\'s rate limit, type scope (types: { read, write }; a key left out keeps its list), agent policy and/or the custom agent it acts as (agentId; null removes the link). You cannot change the token you are using, a type scope never exceeds yours, and a policy you set always keeps your own approvals.',
    inputSchema: toolHelpers.obj({ id: str('Token id (tok_…)'), rateLimit: { type: ['integer', 'null'], description: 'Requests per minute; null = instance default' },
      types: typesArg, policy: policyArg, agentId: { type: ['string', 'null'], description: 'Act as this custom agent (id or slug); null removes the link' } }, ['id']),
    run: async (a: any) => {
      const { p, as } = projectBase(env)
      const gov = { ...(a.rateLimit !== undefined ? { rateLimit: a.rateLimit } : {}), ...(a.types !== undefined ? { types: a.types } : {}), ...(a.agentId !== undefined ? { agentId: a.agentId } : {}) }
      if (!Object.keys(gov).length && a.policy === undefined) throw new SepareError(400, 'bad_request', 'Pass rateLimit, types, policy and/or agentId')
      await callApi(env.app, as, { method: 'PATCH', path: p(`/tokens/${enc(a.id)}`), body: { ...gov, ...(a.policy !== undefined ? { policy: a.policy } : {}) } })
      // 0.121: the token as list_tokens { id } shows it (the paged list could leave it out).
      return callApi(env.app, as, { method: 'GET', path: p(`/tokens/${enc(a.id)}`) })
    },
  }] : []),
  {
    name: 'revoke_token', toolset: 'admin', title: 'Revoke API token', group: 'admin.tokens', perm: 'admin', confirm: true, annotations: { title: 'Revoke API token', ...ANN.destructive }, policyFor: policyGroup(false),
    description: 'Delete a project API token; clients using it get 401 at once. Revoking an OAuth-backed token disconnects that app. ' +
      'scope "instance" (instance admins only) revokes an instance token: every request with it fails with 401 invalid_token and it stays in the list as revoked. Cannot be undone; pass confirm: true.',
    inputSchema: toolHelpers.obj({ scope, id: str('Token id (tok_…; with scope instance itk_…, from list_tokens)') }, ['id']),
    run: (a) => {
      if (scopeOf(env, a, SCOPES) === 'instance') return callApi(env.app, instanceAs(env), { method: 'DELETE', path: `${T}/${enc(String(a.id))}` })
      const { p, as } = projectBase(env)
      return callApi(env.app, as, { method: 'DELETE', path: p(`/tokens/${enc(String(a.id))}`) })
    },
  },
])
