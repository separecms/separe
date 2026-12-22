// TES-773: standing goals of custom AI agents over MCP (a mode per goal: dry run, propose or act). Every tool maps onto a route of
// src/server/routes/ai-goals.ts (in-process, as the caller): project admins, the agents module on. The writes are in the
// policy group admin.agents, on the fixed floor for agents' own runs: an agent never sets its own goals.
import { registerToolProvider, type Tool, type ToolContext } from '../registry.ts'
import { apiTool, enc, str, strs } from './_api.ts'


export const registerAiGoalTools = () => registerToolProvider((tc: ToolContext): Tool[] => {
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
      name: 'check_ai_goal', toolset: 'ai', untrustedOutput: true, title: 'Check a standing goal now', group: 'admin.agents', module: 'agents', perm: 'admin', ann: 'write',
      description: 'Check a goal now with the agent\'s access: a report of the documents that miss it, the plan (canFix or blocked) and the estimated cost. A dry run: no writes, no model call.',
      props: { agent: str('Agent id or slug'), goal: str('Goal id') }, required: ['agent', 'goal'],
      call: (a) => ({ method: 'POST', path: `${base(a.agent)}/${enc(a.goal)}/check` }),
    }),
    apiTool(tc, {
      name: 'run_ai_goal_fixes', toolset: 'ai', title: 'Run the fixes of a goal as proposals', group: 'admin.agents', module: 'agents', perm: 'admin', ann: 'write',
      description: 'Run the fixes of a goal\'s report: a run of the agent at autonomy suggest, handed the report\'s documents; every change waits in the Inbox as a proposal. Checks as start_ai_run. Once per report.',
      props: { agent: str('Agent id or slug'), goal: str('Goal id'), report: str('Default: the newest'), documents: strs('Only these of the report') },
      required: ['agent', 'goal'],
      call: (a) => ({ method: 'POST', path: `${base(a.agent)}/${enc(a.goal)}/fix`, body: { ...(a.report ? { report: a.report } : {}), ...(a.documents ? { documents: a.documents } : {}) } }),
    }),
  ]
})
