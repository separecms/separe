// TES-935: what happens to one tool call of an agent, in one place. The background runner and the assistant's loop
// decide every call with it, and the list "Can / Asks first / Cannot" (src/ai/abilities.ts) asks it about the usual
// calls, so what a person reads is what is enforced. The rule itself is src/ai/autonomy.ts decideCall; this gathers the
// facts of the call for it: the tool's marks, its policy group, the agent boundaries and what the arguments do.
import type { App } from '../../server/context.ts'
import type { Tool } from '../../mcp/registry.ts'
import { callAnnotations, callFacts } from '../../mcp/server.ts'
import { covers } from '../../mcp/policy.ts'
import { holdingRules, projectPlace } from '../../inbox/rules.ts' // TES-890
import { toolBoundary } from '../../auth/agent-boundaries.ts'
import { decideCall, type Autonomy, type CallDecision, type TrustLevel } from '../autonomy.ts'
import { callEffects } from './classify.ts'
import { publishes, runFacts, sendsOut, type TaintLevel } from './taint.ts'

/** The settings a call is decided by: the agent's, with the starter's ask-first list united into requireApproval. */
export interface CallRules { /** The project whose approval rules hold for the call (with those of its organization and the server). */ projectId?: string | null; autonomy: Autonomy; requireApproval?: readonly string[]; trust?: Readonly<Record<string, TrustLevel>> | null; /** tools.deny */ deny?: readonly string[]; taint?: TaintLevel | null }

export interface CallVerdict {
  decision: CallDecision
  facts: ReturnType<typeof callFacts>
  effects: ReturnType<typeof callEffects>
  /** The call reaches outside Separe (its marks and its arguments). */
  egress: boolean
  /** The entry of tools.deny that covers this call, or null: a denied group also holds for a tool that acts in it only with these arguments. */
  denied: string | null
}

/** The first entry of a deny list (tool names and policy groups) that covers a tool or call. */
export const deniedBy = (deny: readonly string[] | undefined, t: { name: string; group: string; readOnly: boolean; also?: string[] }): string | null => deny?.find((e) => covers(e, t)) ?? null

export function judgeCall(app: App | undefined, tool: Tool, args: Record<string, unknown>, rules: CallRules, published: (id: string) => boolean): CallVerdict {
  const facts = callFacts(tool, args)
  const effects = callEffects(published, tool.name, args)
  const egress = sendsOut(tool, effects)
  // TES-890: an approval rule that holds agents' calls works like an entry of the ask-first list (it only adds).
  const held = !!app && !!rules.projectId && holdingRules(app, projectPlace(rules.projectId), 'agent',
    { ...facts, readOnly: facts.readOnly && !egress, args }, { boundary: false, kind: 'ai_call' }).length > 0
  const decision = decideCall(rules.autonomy, {
    approval: toolBoundary(tool.name, args, app, rules.projectId).tier === 'approval', name: tool.name, group: facts.group, annotations: callAnnotations(tool, facts), also: facts.also, egress,
    untrustedOutput: tool.untrustedOutput, proposes: tool.proposes, destroys: effects.destroys, exposes: effects.exposes, publishes: publishes(facts), launches: effects.launches,
  }, runFacts(rules.taint), [...(rules.requireApproval ?? []), ...(held ? [tool.name] : [])], { trust: rules.trust })
  return { decision, facts, effects, egress, denied: deniedBy(rules.deny, { name: tool.name, group: facts.group, readOnly: facts.readOnly, also: facts.also }) }
}

/** A tool that asks for confirm: true waits for a person in a background run (nobody else can confirm it there). */
export function runDecision(tool: Tool, args: Record<string, unknown>, v: Pick<CallVerdict, 'decision' | 'facts'>): CallDecision {
  if (v.decision.kind === 'run' && !v.facts.readOnly && (tool.confirm || tool.confirmFor?.(args))) return { kind: 'approval', floor: null }
  return v.decision
}
