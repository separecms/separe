// 0.37 (TES-372): AI governance per project and the AI log over MCP (internal/PLAN-0.37.md decisions 4b and 7):
// test_ai (0.38; TES-517: with scope, also the server's LLM), get_ai_usage, list_ai_calls (0.121: with id, one call). The settings are the "ai"
// section of get_settings / update_settings (TES-517).
// Each maps onto one HTTP route of src/server/routes/project-ai.ts and runs in-process as the agent.
import { registerToolProvider, ANN, toolHelpers, type Tool, type ToolContext } from '../registry.ts'
import { registerScopedTools, scopeOf, scopeProp, projectOf, instanceAs, adminAs } from './_scope.ts'
import { moduleEnabled } from '../../modules.ts'
import { callApi } from '../dispatch.ts'
import { enc, int, str } from './_api.ts'
import { SepareError } from '../../lib/errors.ts'
import { filterParams } from '../../lib/filters.ts'

const PERIOD = {
  days: int('The last N days (default 30)', { minimum: 1, maximum: 3650 }),
  from: str('Start (ISO date or time); replaces days'), to: str('End (ISO date or time; a date includes the whole day)'),
}
const FILTERS = {
  ...PERIOD,
  range: str('A period preset instead of days: 24h, 7d, 30d, 90d, 1y, today, yesterday, thisMonth or lastMonth (calendar ones in tz)'),
  tz: str('The time zone of the calendar presets, e.g. Europe/Bratislava (default UTC)'),
  feature: str('action, assistant, translate, automation, plugin (every plugin) or plugin:<name>; comma-separated'),
  model: str('The model that answered (or was asked); comma-separated'), provider: str('The provider kind that answered: anthropic, openai, openrouter, openai-compatible; comma-separated'),
  user: str('A user id, token id or part of the caller\'s name; comma-separated'), agent: str('An AI agent id (the assistant, the actions agent or a custom agent); comma-separated'),
  status: str('ok, error, refused or budget; comma-separated'),
  cost: str('A cost range in US dollars: 0.01.. (at least), ..0.001 (at most) or 0.01..0.1; calls without a known cost are outside every range'),
  latency: str('A latency range in milliseconds: 10000.. (slow calls), ..500 or 1000..5000'),
  q: str('Text in the call\'s metadata: id, feature, caller, model, provider, error, request, conversation or run id (never the prompt or response)'),
  conversation: str('An assistant conversation id'), run: str('An agent run (run_…) or automation run id'),
  exclude: { type: 'object', additionalProperties: { type: ['string', 'array'], items: { type: 'string' } }, description: 'Values to leave out, per dimension: { "status": ["ok"] }, { "feature": "assistant" } (as not.<dim> in the HTTP API)' },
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
  policyFor: (a) => (a.scope === 'instance' ? { group: 'instance', readOnly: true } : undefined),
  description: 'Make one tiny call to each model and report, per model, the time it took and its short answer (results[]). Nothing is saved. Instance admins only (403 forbidden otherwise). ' +
    'scope "project" (default): this project\'s set, or a draft passed as models (validated like the "ai" settings section; null = the server\'s chain). ' +
    'scope "instance": the server\'s LLM in effect: the main model and every fallback of Server admin › AI, and each purpose chain (assistant, translation) under purposes. ' +
    '409 llm_not_configured when no model has a connection; 422 llm_test_failed with a hint when the main model (of the default chain or of a purpose chain) fails; a failing fallback shows ok: false in its result.',
  inputSchema: toolHelpers.obj({ scope: scopeProp(['project', 'instance'], 'Whose models'), models: { type: ['array', 'null'], maxItems: 10, description: 'scope project: a draft set to test instead of the saved one', items: MODEL_ENTRY } }),
  run: (a) => {
    if (scopeOf(env, a, ['project', 'instance']) === 'instance') return callApi(env.app, instanceAs(env), { method: 'POST', path: '/v1/instance/ai/test' })
    return callApi(env.app, adminAs(env), { method: 'POST', path: `/v1/projects/${projectOf(env).project.id}/ai/test`, body: a.models !== undefined ? { models: a.models } : {} })
  },
}] : []))

registerToolProvider((tc: ToolContext) => {
  const pid = tc.project.id
  const base = `/v1/projects/${pid}/ai`
  const tools: Tool[] = [
    {
      name: 'get_ai_usage', toolset: 'ai', title: 'AI usage', group: 'ai', module: 'ai', perm: 'analytics:read', annotations: { title: 'AI usage', ...ANN.read },
      description: 'AI calls, tokens (in, out, cached) and cost in USD of this project: total, byDay, byModel, byFeature (action, assistant, translate, automation, plugin:<name>), byUser, byConversation, and budget { period, start, resetsAt, spentUsd, calls, limitUsd (null = unlimited), remainingUsd, over } for the budget\'s current period. ' +
        'Costs come from the provider (OpenRouter) or the model prices in Server admin › AI; calls without either count tokens only. ' +
        'compare: "previous" adds previous { from, to, total }: the totals of the period of the same length before, under the same filters. A period of 72 hours or less also has byHour. ' +
        'by: "agent" returns cost and prompt-cache use per agent instead (the assistant, the actions agent, custom agents; calls without an agent by feature): calls, failed calls, tokens in, out and cached, cacheRatio (the share of input tokens served from the provider\'s cache), cost in USD, runs and the average cost of a run; only the period filters (days, from, to) apply. ' +
        'Needs admin or analytics:read.',
      inputSchema: toolHelpers.obj({ by: str('agent: the usage per agent instead of the totals', { enum: ['agent'] }), compare: str('previous: also the totals of the period before', { enum: ['previous'] }), ...FILTERS }),
      run: (a) => {
        if (a.by === 'agent') return callApi(tc.app, tc.access.principal, { method: 'GET', path: `${base}/usage/agents`, query: query(a, Object.keys(PERIOD)) })
        if (a.by !== undefined && a.by !== null) throw new SepareError(400, 'bad_request', `by must be "agent", not ${JSON.stringify(a.by)}`, { hint: 'Leave by out for the totals, or send by: "agent"' })
        return callApi(tc.app, tc.access.principal, { method: 'GET', path: `${base}/usage`, query: { ...filterQuery(a, Object.keys(FILTERS)), ...query(a, ['compare']) } })
      },
    },
    {
      // 0.121: id reads one call with its body.
      name: 'list_ai_calls', toolset: 'ai', untrustedOutput: true, title: 'List AI calls', group: 'ai', module: 'ai', perm: 'activity:read', annotations: { title: 'List AI calls', ...ANN.read },
      description: 'The AI log of this project, newest first: each LLM call with who made it (principal), feature, conversation, automation run, provider, connection, model requested and answered (fallback), tokens, cost, latency, status (ok | error | refused | budget) and error code. ' +
        'Refused calls (AI off, role not allowed) and calls over the budget are listed too. Needs admin or activity:read. ' +
        'Filters combine (AND); comma-separated values are OR; exclude leaves values out. sort: time (default), cost, latency or tokens; order: desc (default) or asc. ' +
        'id (aic_…): that call with its body (project and instance admins only; recorded as ai.log_viewed): the request (system prompt, messages, tool definitions, the answer\'s JSON schema) and the response (output, tool calls, stop reason, usage; or the error), capped at 256 KB (truncated: true), never with keys.',
      inputSchema: toolHelpers.obj({ id: str('One call (aic_…) with its body (admins)'), ...FILTERS, sort: str('time (default), cost, latency or tokens', { enum: ['time', 'cost', 'latency', 'tokens'] }), order: str('desc (default) or asc', { enum: ['desc', 'asc'] }),
        page: int('Page from 1', { minimum: 1 }), pageSize: int('Rows per page (default 50, max 500)', { minimum: 1, maximum: 500 }) }),
      run: (a) => (typeof a.id === 'string' && a.id ? callApi(tc.app, tc.access.principal, { method: 'GET', path: `${base}/calls/${enc(a.id)}` })
        : callApi(tc.app, tc.access.principal, { method: 'GET', path: `${base}/calls`, query: { ...filterQuery(a, Object.keys(FILTERS)), ...query(a, ['sort', 'order', 'page', 'pageSize']) } })),
    },
  ]
  return tools
})
