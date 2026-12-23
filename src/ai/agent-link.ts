// TES-551 (M2 leftover, design §13.1 `api_tokens + agent_id`): an external credential linked to a custom agent. A
// project API token (or the token behind a one-project OAuth grant) with `agentId` (api_tokens.acts_as_agent_id)
// acts as that agent when an outside agent (Claude Code, a script, an MCP client) uses it:
//
//   - its access is the token's and the agent's together: permissions and datasets intersected, the agent's type
//     scope applied as well (Access.extraTypes); nothing widens it;
//   - its writes carry the agent (AgentTag agentId, agentName), so history, revert lists and the activity log name it;
//   - the agent's kill switches apply: the agents module, a pause at any level, the agent turned off, its owner's
//     access (an agent whose owner lost access is paused): 403 with the agent's error and hint;
//   - over MCP, the agent's tools (toolsets, allow, deny; never decide_task; TES-711: a call_api limited to reads and the
//     groups of its toolsets) and its requireApproval
//     (united with the token's own policy) apply.
//
// Linking needs admin (PATCH /v1/projects/:pid/tokens/:id { agentId }, a person in the Studio); the link goes with the agent
// (ON DELETE SET NULL). The agent's own credential (api_tokens.agent_id) is never linked; it has no usable secret.
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import { joinWriteScopes } from '../auth/write-scope.ts' // TES-583
import type { ApiToken } from '../store/types.ts'
import { intersectScope } from '../auth/permissions.ts'
import { SepareError } from '../lib/errors.ts'
import { stmt } from '../store/sqlite/db.ts'
import { requireModule } from '../modules.ts'
import { agentOfProject, type AgentProfile } from './agents.ts'
import { agentAccess, ownerProblem, pauseAgent } from './custom-agents.ts'
import { agentsStopped } from './kill.ts'
import { agentDisabled, credentialMissing } from './runtime/runner.ts'

/** The agent a token acts as (custom agents only), or null. */
export function linkedAgent(app: App, token: Pick<ApiToken, 'projectId' | 'actsAsAgentId'>): AgentProfile | null {
  if (!token.actsAsAgentId) return null
  const a = agentOfProject(app, token.projectId, token.actsAsAgentId)
  return a?.kind === 'custom' ? a : null
}

/**
 * Why a linked token cannot act now (the agent is gone, off, paused, without its credential or owner), as the error to
 * answer with; null when it can, or when the token is not linked.
 */
export function agentLinkProblem(app: App, token: Pick<ApiToken, 'projectId' | 'actsAsAgentId'>): SepareError | null {
  if (!token.actsAsAgentId) return null
  const agent = linkedAgent(app, token)
  if (!agent) return new SepareError(403, 'ai_agent_not_found', 'The AI agent this token acts as no longer exists', { details: { agent: token.actsAsAgentId }, hint: 'A project admin links the token to another agent or removes the link (PATCH /v1/projects/<project>/tokens/<token> { "agentId": null })' })
  const stopped = agentsStopped(app, token.projectId)
  if (stopped) return stopped
  if (!agent.enabled) return agentDisabled(agent)
  const acc = agentAccess(app, agent)
  if (!acc) return credentialMissing(agent)
  const op = ownerProblem(app, agent, acc)
  if (op) { pauseAgent(app, agent, op); return agentDisabled({ ...agent, paused: { ...op, at: new Date().toISOString() } }) }
  return null
}

/** The access of a linked token: the token's and the agent's together, tagged with the agent. Throws the link's problem. */
export function linkedAccess(app: App, access: Access): Access {
  const p = access.principal
  if (p.kind !== 'token' || !p.token.actsAsAgentId || p.token.projectId !== access.projectId) return access
  const problem = agentLinkProblem(app, p.token)
  if (problem) throw problem
  const agent = linkedAgent(app, p.token)!
  const acc = agentAccess(app, agent)!
  return {
    ...access,
    perms: new Set([...access.perms].filter((x) => acc.perms.has(x))),
    datasets: intersectScope(access.datasets, acc.datasets),
    extraTypes: [...(access.extraTypes ?? []), acc.types, ...(acc.userTypes ? [acc.userTypes] : [])],
    writeScopes: joinWriteScopes(access.writeScopes, acc.writeScopes), // TES-583
    ...(access.agent ? { agent: { ...access.agent, agentId: agent.id, agentName: agent.name } } : {}),
  }
}

/** Link a token to an agent (or unlink it with null). The caller checked admin and the token. */
export function setTokenAgent(app: App, projectId: string, tokenId: string, agentId: string | null): AgentProfile | null {
  let agent: AgentProfile | null = null
  if (agentId !== null) {
    requireModule(app, 'agents', projectId)
    agent = agentOfProject(app, projectId, agentId)
    if (!agent || agent.kind !== 'custom') {
      throw new SepareError(404, 'ai_agent_not_found', `No custom agent ${JSON.stringify(agentId)} in this project`, { hint: `GET /v1/projects/${projectId}/ai/agents lists them (MCP list_ai_agents); a token acts as a custom agent only` })
    }
  }
  stmt(app.admin.db, 'UPDATE api_tokens SET acts_as_agent_id = ? WHERE project_id = ? AND id = ?').run(agent?.id ?? null, projectId, tokenId)
  return agent
}
