// TES-773: escalation to a person. A custom agent's background run asks a person a question with the agent-run tool
// escalate_to_person and waits for the answer, instead of guessing or stopping:
//
//   - The question is held like a call (ai_run_approvals, reason "escalation"): it is a request in Tasks and in the
//     Inbox's Needs you (the existing ai_call kind); the run waits (waiting.kind approval) until a person answers or the
//     request expires. Approving with a comment answers it (the comment is the answer); rejecting declines it.
//   - The activity entry ai.agent.escalated names the agent, the run, the question and whom it asks (the run's starter
//     by default, the project's admins, or people with a role); the Inbox and the notification channels route it from
//     there (src/inbox/events.ts). This module records it and decides nothing about approvers.
//   - At most ESCALATIONS_PER_RUN questions per run. A dry run asks too (it writes nothing either way).
import type { App } from '../../server/context.ts'
import type { Tool, ToolContext } from '../../mcp/registry.ts'
import { ANN, registerToolProvider } from '../../mcp/registry.ts'
import { SepareError } from '../../lib/errors.ts'
import { isObj } from '../../lib/json.ts'
import { moduleEnabled } from '../../modules.ts'
import { agentOfProject, type AgentProfile } from '../agents.ts'
import { runApprovals } from './approvals.ts'
import type { Run } from './store.ts'

export const ESCALATE_TOOL = 'escalate_to_person'
export const ESCALATIONS_PER_RUN = 3
export const ESCALATE_TO = ['starter', 'admins', 'editors'] as const
export type EscalateTo = (typeof ESCALATE_TO)[number]

export interface EscalateArgs { question: string; reason: string | null; to: EscalateTo }

/** The tool's arguments, checked (the model's input). */
export function readEscalateArgs(raw: unknown): EscalateArgs {
  const a = isObj(raw) ? raw : {}
  const question = typeof a.question === 'string' ? a.question.trim() : ''
  if (!question || question.length > 2000) throw new SepareError(400, 'bad_request', 'question must be a text of 1 to 2,000 characters', { hint: 'Ask one clear question a person can answer in a sentence' })
  const reason = typeof a.reason === 'string' && a.reason.trim() ? a.reason.trim().slice(0, 300) : null
  const to = (a.to ?? 'starter') as EscalateTo
  if (!(ESCALATE_TO as readonly unknown[]).includes(to)) throw new SepareError(400, 'bad_request', `to must be one of ${ESCALATE_TO.join(', ')}`)
  return { question, reason, to }
}

/** Who the question goes to, in the shape the Inbox reads (src/inbox/events.ts). */
export function escalationRecipients(run: Run, to: EscalateTo): Record<string, unknown> {
  if (to === 'admins') return { roles: ['owner', 'admin'] }
  if (to === 'editors') return { roles: ['owner', 'admin', 'editor'] }
  return run.userId ? { userId: run.userId } : {}
}

/** The record the activity log keeps of an escalation (ai.agent.escalated). */
export function recordEscalation(app: App, run: Run, agent: AgentProfile, a: EscalateArgs, approvalId: string, actor: Parameters<App['activity']['record']>[0]['actor']) {
  app.activity.record({ action: 'ai.agent.escalated', category: 'agents', projectId: run.projectId, dataset: run.dataset ?? undefined, actor, target: { type: 'ai_run', id: run.id, label: agent.name },
    summary: `The ${agent.name} agent asks: ${a.question.slice(0, 160)}`,
    details: { agentId: agent.id, runId: run.id, approvalId, question: a.question, reason: a.reason ?? a.question.slice(0, 200), to: a.to, ...escalationRecipients(run, a.to) } })
}

/** How many questions a run asked so far. */
export const escalationsOf = (app: App, run: Run) => runApprovals(app.admin.db).list(run.projectId, { runId: run.id }).filter((x) => x.reason === 'escalation').length

export const registerEscalateTools = () => registerToolProvider((tc: ToolContext): Tool[] => {
  const p = tc.access.principal
  const selfId = p.kind === 'token' ? p.token.agentId ?? null : null
  if (!selfId || !moduleEnabled(tc.app, 'agents', tc.project.id) || !agentOfProject(tc.app, tc.project.id, selfId)) return []
  return [{
    name: ESCALATE_TOOL, toolset: 'ai', title: 'Ask a person', group: 'escalation', module: 'agents', perm: 'content:read', surfaces: ['agent_run'],
    annotations: { title: 'Ask a person', ...ANN.read },
    description: 'Ask a person a question and wait for the answer, when you cannot decide safely on your own (the task is unclear, two sources disagree, a change could hurt). ' +
      `The run waits until someone answers in the Inbox (their answer comes back as this tool's result) or declines. At most ${ESCALATIONS_PER_RUN} questions per run; ask one clear question with what you found. ` +
      'to: starter (the person who started the run; default), admins or editors.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['question'], properties: {
      question: { type: 'string', maxLength: 2000, description: 'The question, with what the person needs to answer it' },
      reason: { type: 'string', maxLength: 300, description: 'Why you ask (one line)' },
      to: { type: 'string', enum: [...ESCALATE_TO], description: 'Whom to ask (default: starter)' },
    } },
    run: () => { throw new SepareError(400, 'bad_request', `${ESCALATE_TOOL} runs only inside an agent run`, { hint: 'Over MCP you are talking to a person already' }) },
  }]
})
