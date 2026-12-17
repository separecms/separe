// WS-O (TES-200): API tokens and their agent policies over MCP (the secret is shown once; policies never exceed the
// caller's). 0.17: datasets, members, invitations, roles, CORS, webhooks and the audit log go through call_api.
// TES-517: the same tools manage instance tokens (TES-475) with scope "instance" (they were list_instance_tokens,
// create_instance_token and revoke_instance_token), and list_tokens { id } returns one token (it was get_token_policy).
import { ANN, toolHelpers } from '../registry.ts'
import { callApi } from '../dispatch.ts'
import { enc, str, pagingProps, pagingQuery } from './_api.ts'
import { registerScopedTools, scopeOf, scopeProp, projectOf, instanceAs, type ScopeEnv } from './_scope.ts'

const SCOPES = ['project', 'instance'] as const
const T = '/v1/instance/tokens'
const scope = scopeProp(SCOPES, 'project: the project\'s API tokens (tok_…); instance: instance tokens (tsi_…, service credentials for the whole server)')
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
])
