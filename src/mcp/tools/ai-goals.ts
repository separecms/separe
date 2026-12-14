// TES-773: standing goals of custom AI agents over MCP (a mode per goal: dry run, propose or act). Every tool maps onto a route of
// src/server/routes/ai-goals.ts (in-process, as the caller): project admins, the agents module on. The writes are in the
// policy group admin.agents, on the fixed floor for agents' own runs: an agent never sets its own goals.
import { registerToolProvider, type Tool, type ToolContext } from '../registry.ts'
import { apiTool, enc, str, bool, strs } from './_api.ts'
import { GOAL_CHECK_KINDS, GOAL_EVENTS, GOAL_MODES } from '../../ai/goals/service.ts'

const goalFields = {
  title: str('The goal in plain words', { maxLength: 200 }),
  check: {
    type: 'object', additionalProperties: false,
    description: 'Finds the documents that miss it. query: filter is GROQ, true for a miss ("!defined(description)"); validation, references (missing targets), translations (outdated or missing). types narrows it',
    properties: { kind: { type: 'string', enum: [...GOAL_CHECK_KINDS] }, filter: { type: 'string' }, types: { type: 'array', items: { type: 'string' } } }, required: ['kind'],
  },
  fix: str('How to fix one document (part of the fix run\'s task)', { maxLength: 2000 }),
  dataset: str('Default: the default dataset'),
  schedule: { type: ['object', 'null'], description: '{ cron, timezone? } or { everyMinutes } (60 or more); null: none' },
  events: strs('Check it soon after these (form.submitted: a new submission of a form type of check.types; goal.issues_found: another goal of the project found documents)', { enum: [...GOAL_EVENTS] }),
  mode: str('What an automatic check does when documents miss the goal: dry_run (only the report; default), propose (also starts the fixes as proposals) or act (also starts them at the agent\'s own autonomy). propose and act start runs as you (needs ai:use)', { enum: [...GOAL_MODES] }),
  enabled: bool('Checked on its schedule and events (default false: on demand only)'),
}

registerToolProvider((tc: ToolContext): Tool[] => {
  const pid = tc.project.id
  const base = (agent: string) => `/v1/projects/${pid}/ai/agents/${enc(agent)}/goals`
  return [
    apiTool(tc, {
      name: 'list_ai_goals', toolset: 'ai', untrustedOutput: true, title: 'List standing goals', group: 'ai', module: 'agents', perm: 'admin', ann: 'read',
      description: 'A custom agent\'s standing goals, each with its newest report (missing of examined, a sample, plan, cost estimate). goal: one goal and its reports; goal and report: one report with all its documents.',
      props: { agent: str('Agent id or slug'), goal: str('Goal id'), report: str('Report id') }, required: ['agent'],
      call: (a) => ({ method: 'GET', path: a.goal ? (a.report ? `${base(a.agent)}/${enc(a.goal)}/reports/${enc(a.report)}` : `${base(a.agent)}/${enc(a.goal)}`) : base(a.agent) }),
    }),
    apiTool(tc, {
      name: 'upsert_ai_goal', toolset: 'ai', title: 'Create or change a standing goal', group: 'admin.agents', module: 'agents', perm: 'admin', ann: 'update',
      description: 'Create a standing goal of a custom agent (no goal) or change one: a statement and a check that finds the documents missing it. Checks write reports; mode propose or act also starts the fixes after a scheduled or event check (one fix run at a time). New goals are off and dry_run; at most 10 per agent.',
      props: { agent: str('Agent id or slug'), goal: str('Goal id to change'), ...goalFields, dryRun: bool('Check only') },
      required: ['agent'],
      call: (a) => {
        const { agent, goal, ...body } = a
        return goal ? { method: 'PUT', path: `${base(agent)}/${enc(goal)}`, body } : { method: 'POST', path: base(agent), body }
      },
    }),
    apiTool(tc, {
      name: 'delete_ai_goal', toolset: 'ai', title: 'Delete a standing goal', group: 'admin.agents', module: 'agents', perm: 'admin', ann: 'destructive', confirm: true,
      description: 'Delete a standing goal and its reports.',
      props: { agent: str('Agent id or slug'), goal: str('Goal id'), dryRun: bool('Check only') }, required: ['agent', 'goal'],
      call: (a) => ({ method: 'DELETE', path: `${base(a.agent)}/${enc(a.goal)}`, query: { dryRun: a.dryRun ? 'true' : undefined } }),
    }),
    apiTool(tc, {
      name: 'check_ai_goal', toolset: 'ai', untrustedOutput: true, title: 'Check a standing goal now', group: 'admin.agents', module: 'agents', perm: 'admin', ann: 'write',
      description: 'Check a goal now with the agent\'s access: a report of the documents that miss it, the plan (canFix or blocked) and the estimated cost. A dry run: no writes, no model call.',
      props: { agent: str('Agent id or slug'), goal: str('Goal id') }, required: ['agent', 'goal'],
      call: (a) => ({ method: 'POST', path: `${base(a.agent)}/${enc(a.goal)}/check` }),
    }),
    apiTool(tc, {
      name: 'run_ai_goal_fixes', toolset: 'ai', title: 'Run the fixes of a goal as proposals', group: 'admin.agents', module: 'agents', perm: 'admin', ann: 'write',
      description: 'Run the fixes of a goal\'s report: a run of the agent at autonomy suggest, handed the report\'s documents; every change waits in Tasks as a proposal. Checks as start_ai_run. Once per report.',
      props: { agent: str('Agent id or slug'), goal: str('Goal id'), report: str('Default: the newest'), documents: strs('Only these of the report') },
      required: ['agent', 'goal'],
      call: (a) => ({ method: 'POST', path: `${base(a.agent)}/${enc(a.goal)}/fix`, body: { ...(a.report ? { report: a.report } : {}), ...(a.documents ? { documents: a.documents } : {}) } }),
    }),
  ]
})
