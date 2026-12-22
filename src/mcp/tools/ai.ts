// 0.37 (TES-372): AI governance per project and the AI log over MCP (internal/PLAN-0.37.md decisions 4b and 7):
// test_ai (0.38; TES-517: with scope, also the server's LLM), get_ai_usage, list_ai_calls (0.121: with id, one call). The settings are the "ai"
// section of get_settings / update_settings (TES-517).
// Each maps onto one HTTP route of src/server/routes/project-ai.ts and runs in-process as the agent.
import { registerToolProvider, ANN, toolHelpers, type Tool, type ToolContext } from '../registry.ts'
import { registerScopedTools, scopeOf, scopeProp, projectOf, instanceAs, adminAs, organizationAs, organizationIdOf, organizationIdProp } from './_scope.ts'
import { moduleEnabled } from '../../modules.ts'
import { callApi } from '../dispatch.ts'
import { enc, int, str } from './_api.ts'
import { SepareError } from '../../lib/errors.ts'
import { filterParams } from '../../lib/filters.ts'

const PERIOD = {
  days: int('Last N days (default 30)', { minimum: 1, maximum: 3650 }),
  from: str('Start, ISO'), to: str('End, ISO (a date: the whole day)'),
}
// Comma-separated values are OR (the tools' descriptions say so once).
const FILTERS = {
  ...PERIOD,
  range: str('Preset instead of days: 24h, 7d, 30d, 90d, 1y, today, yesterday, thisMonth, lastMonth'), tz: str('Time zone of the calendar presets (default UTC)'),
  feature: str('action, assistant, translate, automation, plugin or plugin:<name>'), model: str('Model id'),
  provider: str('anthropic, openai, openrouter, openai-compatible'), user: str('User or token id, or part of a name'), agent: str('Agent id'),
  status: str('ok, error, refused, budget'), cost: str('USD range: 0.05.. (at least), ..0.001, 0.01..0.1'), latency: str('Milliseconds range: 10000.. (slow)'),
  q: str('Text in the metadata (ids, caller, model, error), never the prompt'), conversation: str('Conversation id'), run: str('Agent or automation run id'),
  exclude: { type: 'object', additionalProperties: { type: ['string', 'array'], items: { type: 'string' } }, description: 'Values to leave out per dimension, { "status": ["ok"] }' },
}
/** The dimensions an agent may exclude (the project's tools: no project dimension). */
const EXCLUDE_DIMS = ['feature', 'model', 'provider', 'user', 'agent', 'status', 'cost', 'latency']
/** The query of the filters: the flat ones as they are, `exclude` as not.<dim>. */
const filterQuery = (a: Record<string, unknown>, keys: string[]) => ({ ...query(a, keys.filter((k) => k !== 'exclude')), ...filterParams({ exclude: a.exclude }, EXCLUDE_DIMS) })
/** One model of a project's set (src/ai/settings.ts ProjectAiModel). */
const MODEL_ENTRY = { type: 'object', additionalProperties: false, required: ['provider', 'model'], properties: {
  provider: { type: 'string', description: 'A connection id of Server admin › AI (effective.connections)' },
  model: { type: 'string', maxLength: 200, description: 'Any model id the connection serves, e.g. anthropic/claude-sonnet-5-5 on OpenRouter' },
  vision: { type: ['boolean', 'null'], description: 'Accepts images; null = as the provider says (Anthropic: yes; OpenRouter: its catalog)' },
  priceInput: { type: ['number', 'null'], minimum: 0, description: 'USD per million input tokens (null: the provider\'s report)' },
  priceOutput: { type: ['number', 'null'], minimum: 0, description: 'USD per million output tokens' },
} }
const query = (a: Record<string, unknown>, keys: string[]) => Object.fromEntries(keys.filter((k) => a[k] !== undefined && a[k] !== null && a[k] !== '').map((k) => [k, String(a[k])]))

// TES-517: one test tool with scope (was test_project_ai for the project and test_ai for the server).
registerScopedTools((env) => (moduleEnabled(env.app, 'ai', env.project?.id) ? [{
  name: 'test_ai', toolset: 'ai', title: 'Test the AI models', group: 'ai', perm: 'admin', module: 'ai', annotations: { title: 'Test the AI models', ...ANN.read, openWorldHint: true },
  policyFor: (a) => (a.scope === 'instance' ? { group: 'instance', readOnly: true } : a.scope === 'organization' ? { group: 'organizations', readOnly: true } : undefined),
  description: 'Make one tiny call to each model and report, per model, the time it took and its short answer (results[]). Nothing is saved. Instance admins only (403 forbidden otherwise); scope "organization" also the organization\'s administrators. ' +
    'scope "project" (default): this project\'s set, or a draft passed as models (validated like the "ai" settings section; null = the server\'s chain). ' +
    'scope "instance": the server\'s LLM in effect: the main model and every fallback of Server admin › AI, and each purpose chain (assistant, translation) under purposes. ' +
    'scope "organization": the organization\'s AI connection (Organization settings › AI). ' +
    '409 llm_not_configured when no model has a connection; 422 llm_test_failed with a hint when the main model (of the default chain or of a purpose chain) fails; a failing fallback shows ok: false in its result.',
  inputSchema: toolHelpers.obj({ scope: scopeProp(['project', 'organization', 'instance'], 'Whose models'), organizationId: organizationIdProp, models: { type: ['array', 'null'], maxItems: 10, description: 'scope project: a draft set to test instead of the saved one', items: MODEL_ENTRY } }),
  run: (a) => {
    const scope = scopeOf(env, a, ['project', 'organization', 'instance'])
    if (scope === 'organization') return callApi(env.app, organizationAs(env), { method: 'POST', path: `/v1/organizations/${enc(organizationIdOf(env, a))}/ai/test` })
    if (scope === 'instance') return callApi(env.app, instanceAs(env), { method: 'POST', path: '/v1/instance/ai/test' })
    return callApi(env.app, adminAs(env), { method: 'POST', path: `/v1/projects/${projectOf(env).project.id}/ai/test`, body: a.models !== undefined ? { models: a.models } : {} })
  },
}] : []))

registerToolProvider((tc: ToolContext) => {
  const pid = tc.project.id
  const base = `/v1/projects/${pid}/ai`
  const tools: Tool[] = [
    {
      name: 'get_ai_usage', toolset: 'ai', title: 'AI usage', group: 'ai', module: 'ai', perm: 'analytics:read', annotations: { title: 'AI usage', ...ANN.read },
      description: 'AI calls, tokens (in, out, cached) and cost in USD of this project: total, byDay, byModel, byFeature, byUser, byConversation, and budget { period, resetsAt, spentUsd, limitUsd (null = unlimited), remainingUsd, over }. ' +
        'Costs come from the provider or the model prices in Server admin › AI; otherwise tokens only. ' +
        'Filters as in list_ai_calls. compare: "previous" adds previous { from, to, total }, the period of the same length before. 72 hours or less adds byHour. ' +
        'by: "agent": per agent instead (calls without one by feature): calls, failed, tokens, cacheRatio, cost, runs, average cost of a run; only days, from and to apply. ' +
        'Needs admin or analytics:read.',
      inputSchema: toolHelpers.obj({ by: str('agent: the usage per agent instead of the totals', { enum: ['agent'] }), compare: str('previous: the period before too', { enum: ['previous'] }), ...FILTERS }),
      run: (a) => {
        if (a.by === 'agent') return callApi(tc.app, tc.access.principal, { method: 'GET', path: `${base}/usage/agents`, query: query(a, Object.keys(PERIOD)) })
        if (a.by !== undefined && a.by !== null) throw new SepareError(400, 'bad_request', `by must be "agent", not ${JSON.stringify(a.by)}`, { hint: 'Leave by out for the totals, or send by: "agent"' })
        return callApi(tc.app, tc.access.principal, { method: 'GET', path: `${base}/usage`, query: { ...filterQuery(a, Object.keys(FILTERS)), ...query(a, ['compare']) } })
      },
    },
    {
      // 0.121: id reads one call with its body.
      name: 'list_ai_calls', toolset: 'ai', untrustedOutput: true, title: 'List AI calls', group: 'ai', module: 'ai', perm: 'activity:read', annotations: { title: 'List AI calls', ...ANN.read },
      description: 'The AI log of this project, newest first: each LLM call with its principal, feature, conversation, run, provider, models requested and answered (fallback), tokens, cost, latency, status (ok | error | refused | budget) and error. ' +
        'Refused and over-budget calls too. Needs admin or activity:read. Filters combine (AND); comma-separated values are OR. ' +
        'id (aic_…): that call with its request and response, capped at 256 KB (truncated: true), never with keys (admins; recorded as ai.log_viewed).',
      inputSchema: toolHelpers.obj({ id: str('One call (aic_…) with its body (admins)'), ...FILTERS, sort: str('Default time', { enum: ['time', 'cost', 'latency', 'tokens'] }), order: str('Default desc', { enum: ['desc', 'asc'] }),
        page: int('Page from 1', { minimum: 1 }), pageSize: int('Rows per page (default 50, max 500)', { minimum: 1, maximum: 500 }) }),
      run: (a) => (typeof a.id === 'string' && a.id ? callApi(tc.app, tc.access.principal, { method: 'GET', path: `${base}/calls/${enc(a.id)}` })
        : callApi(tc.app, tc.access.principal, { method: 'GET', path: `${base}/calls`, query: { ...filterQuery(a, Object.keys(FILTERS)), ...query(a, ['sort', 'order', 'page', 'pageSize']) } })),
    },
  ]
  return tools
})
