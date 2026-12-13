// TES-773: standing goals of custom AI agents over MCP (dry run only). Every tool maps onto a route of
// src/server/routes/ai-goals.ts (in-process, as the caller): project admins, the agents module on. The writes are in the
// policy group admin.agents, on the fixed floor for agents' own runs: an agent never sets its own goals.
import { registerToolProvider, type Tool, type ToolContext } from '../registry.ts'
import { apiTool, enc, str, bool, strs } from './_api.ts'
import { GOAL_CHECK_KINDS, GOAL_EVENTS } from '../../ai/goals/service.ts'

const goalFields = {
  title: str('The goal in plain words, 1 to 200 characters ("Every product has a description and alt texts")', { maxLength: 200 }),
  check: {
    type: 'object', additionalProperties: false,
    description: `What finds the documents that miss the goal, in code (no model): kind ${GOAL_CHECK_KINDS.join(' | ')}. ` +
      'query: filter is a GROQ-lite filter true for a document that misses it ("!defined(description)"); validation: documents with validation errors; references: documents that reference a missing document or asset; ' +
      'translations: translation groups with an outdated or missing translation. types narrows it to document types.',
    properties: { kind: { type: 'string', enum: [...GOAL_CHECK_KINDS] }, filter: { type: 'string', maxLength: 2000 }, types: { type: 'array', items: { type: 'string' } } }, required: ['kind'],
  },
  fix: str('How the agent fixes one document, at most 2,000 characters (part of the fix run\'s task)', { maxLength: 2000 }),
  dataset: str('The dataset it checks (default: the project\'s default dataset)'),
  schedule: { type: ['object', 'null'], description: 'When it is checked: { cron, timezone? } or { everyMinutes } (at least 60), as an automation schedule; null for events and on demand only',
    properties: { cron: { type: 'string' }, everyMinutes: { type: 'integer', minimum: 60 }, timezone: { type: 'string' } }, additionalProperties: false },
  events: strs(`Events that check it soon after (at most once per 15 minutes): ${GOAL_EVENTS.join(', ')}`, { enum: [...GOAL_EVENTS] }),
  enabled: bool('On: checked on its schedule and events while the agent is on (default false: only on demand)'),
}

registerToolProvider((tc: ToolContext): Tool[] => {
  const pid = tc.project.id
  const base = (agent: string) => `/v1/projects/${pid}/ai/agents/${enc(agent)}/goals`
  return [
    apiTool(tc, {
      name: 'list_ai_goals', toolset: 'ai', untrustedOutput: true, title: 'List standing goals', group: 'ai', module: 'agents', perm: 'admin', ann: 'read',
      description: 'The standing goals of a custom agent (project admins): each goal\'s title, check, schedule, events, whether it is on, its next check and its newest report (missing, examined, a sample of documents, the plan and the cost estimate). ' +
        'goal: one goal with its newest reports. report (with goal): one report with every document it kept (id, type, title, why). Goals are dry run: a check only reports; run_ai_goal_fixes runs the fixes as proposals.',
      props: { agent: str('The custom agent (id or slug)'), goal: str('One goal (goal_…)'), report: str('One report of the goal (grep_…)') }, required: ['agent'],
      call: (a) => ({ method: 'GET', path: a.goal ? (a.report ? `${base(a.agent)}/${enc(a.goal)}/reports/${enc(a.report)}` : `${base(a.agent)}/${enc(a.goal)}`) : base(a.agent) }),
    }),
    apiTool(tc, {
      name: 'upsert_ai_goal', toolset: 'ai', title: 'Create or change a standing goal', group: 'admin.agents', module: 'agents', perm: 'admin', ann: 'update',
      description: 'Give a custom agent a standing goal (leave goal out) or change one (goal: its id). A goal is a plain statement with a check that finds the documents missing it; it is checked on its schedule, after its events and on demand (check_ai_goal), and each check writes a report, never content. ' +
        'New goals are off (enabled false). At most 10 goals per agent (422 ai_goal_limit). An agent\'s own credential cannot call this (403 self_modification). dryRun: true checks the fields and saves nothing.',
      props: { agent: str('The custom agent (id or slug)'), goal: str('The goal to change; leave out to create one'), ...goalFields, dryRun: bool('Check and return the result without saving') },
      required: ['agent'],
      call: (a) => {
        const { agent, goal, ...body } = a
        return goal ? { method: 'PUT', path: `${base(agent)}/${enc(goal)}`, body } : { method: 'POST', path: base(agent), body }
      },
    }),
    apiTool(tc, {
      name: 'delete_ai_goal', toolset: 'ai', title: 'Delete a standing goal', group: 'admin.agents', module: 'agents', perm: 'admin', ann: 'destructive', confirm: true,
      description: 'Delete a standing goal and its reports. Runs it started stay. dryRun: true shows what would go.',
      props: { agent: str('The custom agent (id or slug)'), goal: str('The goal id'), dryRun: bool('Show what would be deleted') }, required: ['agent', 'goal'],
      call: (a) => ({ method: 'DELETE', path: `${base(a.agent)}/${enc(a.goal)}`, query: { dryRun: a.dryRun ? 'true' : undefined } }),
    }),
    apiTool(tc, {
      name: 'check_ai_goal', toolset: 'ai', untrustedOutput: true, title: 'Check a standing goal now', group: 'admin.agents', module: 'agents', perm: 'admin', ann: 'write',
      description: 'Check a goal now, a dry run: its check runs with the agent\'s access and writes a report: which documents miss the goal (missing of examined, documents with why), what the agent would do (plan: autonomy suggest, the documents of one run, canFix or blocked with the reason) and its estimated cost (estimate.usd, maxUsd; null without model prices). ' +
        'No content is written and no model is called. Works while the goal is off; at most once per 10 seconds per goal (429 ai_goal_check_rate_limited).',
      props: { agent: str('The custom agent (id or slug)'), goal: str('The goal id') }, required: ['agent', 'goal'],
      call: (a) => ({ method: 'POST', path: `${base(a.agent)}/${enc(a.goal)}/check` }),
    }),
    apiTool(tc, {
      name: 'run_ai_goal_fixes', toolset: 'ai', title: 'Run the fixes of a goal as proposals', group: 'admin.agents', module: 'agents', perm: 'admin', ann: 'write',
      description: 'Run the fixes of a goal\'s report as proposals: a background run of the agent at autonomy suggest, handed the report\'s documents (the first run\'s worth, or documents among them). Every change waits in Tasks as a proposal; nothing is written until a person applies it. ' +
        'The run\'s checks hold as for start_ai_run (ai:use, the agent within your access, its budget and runs per day, kill switches). 409 ai_goal_not_checked (check first), ai_goal_nothing_to_fix, ai_goal_fix_started (that report\'s fixes already ran). Follow the run with list_ai_runs { id }.',
      props: { agent: str('The custom agent (id or slug)'), goal: str('The goal id'), report: str('A report of the goal (default: the newest)'), documents: { type: 'array', items: { type: 'string' }, description: 'Only these documents of the report' } },
      required: ['agent', 'goal'],
      call: (a) => ({ method: 'POST', path: `${base(a.agent)}/${enc(a.goal)}/fix`, body: { ...(a.report ? { report: a.report } : {}), ...(a.documents ? { documents: a.documents } : {}) } }),
    }),
  ]
})
