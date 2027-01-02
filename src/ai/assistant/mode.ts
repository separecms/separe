// TES-945: "Ask" or "Do it", the switch of one conversation. In Ask (the default) every change waits for the person's
// click. In Do it the assistant makes the changes a person asked for without one: additions to the content model, drafts
// and new terms. The server decides call by call, from the change itself, never from what the model says or read:
//
//   who     only the person signed in to the Studio, in their own conversation. Not an agent, a token, a connected MCP
//           client, a team chat or "see as", and there is no tool that changes the switch.
//   what    a closed list (SAFE_CHANGES, and calls that only write drafts or terms). Everything else keeps its card:
//           deleting, removing or converting fields, renames, changes that make stored content invalid or hide it, who
//           sees a field, publishing, settings, and everything that reaches outside Separe.
//   when    never after the conversation read text from outside (src/ai/runtime/taint.ts), and never past an approval
//           rule, the assistant's own ask-first list or the agent boundaries.
//
// The switch raises nobody's permissions: a change is made with the person's own access, checked as for their click.
import type { App } from '../../server/context.ts'
import type { Access } from '../../auth/permissions.ts'
import type { AgentProfile } from '../agents.ts'
import type { SchemaCard, SchemaPlan } from '../schema-change.ts'
import type { HoldRequest } from '../runtime/loop.ts'
import type { TaintLevel } from '../runtime/taint.ts'
import { isObj } from '../../lib/json.ts'
import { SepareError } from '../../lib/errors.ts'
import { isPerson } from '../provenance.ts'
import { holdingRules, matches, projectPlace, rulesAt, type TaskFacts } from '../../inbox/rules.ts'
import { toolBoundary } from '../../auth/agent-boundaries.ts'
import { needsConfirm } from '../../mcp/server.ts'
import { schemaApplyBlock } from '../schema-change.ts'

export const ASSISTANT_MODES = ['ask', 'do'] as const
export type AssistantMode = (typeof ASSISTANT_MODES)[number]

/** Schema changes that leave every stored value as it is, valid and visible. A new kind of change asks until it is listed. */
const SAFE_CHANGES = new Set(['type_added', 'field_added', 'type_metadata_changed', 'metadata_changed', 'list_options_added', 'reference_target_added', 'member_type_added', 'field_required_removed'])

/** The mode of a request, checked: 400 for anything else. */
export function readMode(v: unknown): AssistantMode | null {
  if (v === undefined || v === null) return null
  if (!(ASSISTANT_MODES as readonly unknown[]).includes(v)) throw new SepareError(400, 'bad_request', 'mode must be "ask" or "do"', { hint: 'ask: every change waits for your click; do: the assistant makes safe changes itself' })
  return v as AssistantMode
}

/** May this caller let the assistant act without a click? Only the person signed in, in the Studio. */
export const mayDoIt = (access: Pick<Access, 'principal'>, via?: string | null): boolean => isPerson(access) && !via

/** 403 when someone else than the person in the Studio turns Do it on (turning it off is always fine). */
export function assertMode(access: Pick<Access, 'principal'>, mode: AssistantMode, via?: string | null): void {
  if (mode === 'ask' || mayDoIt(access, via)) return
  throw new SepareError(403, 'assistant_mode_person_only', 'Only the person signed in to the Studio lets the assistant make changes without a click', {
    hint: 'Turn on "Do it" in the assistant\'s panel in the Studio. Agents, tokens, connected clients, team chats and "see as" always ask' })
}

/** Why a change still asks in Do it: a stable reason and a sentence for the card and the model. */
export interface Asks { reason: 'outside_text' | 'permission' | 'problems' | 'destructive' | 'invalid_content' | 'rename' | 'rule' | 'code' | 'failed'; text: string }
const asks = (reason: Asks['reason'], text: string): Asks => ({ reason, text })
/** For a change the server refused when the assistant made it. */
export const failedAsks = (message: string): Asks => asks('failed', message)
const OUTSIDE = asks('outside_text', 'It asks because this conversation read text from outside.')
const RULE = asks('rule', 'It asks because an approval rule of this project covers it.')

export interface DoItContext { app: App; access: Access; agent: Pick<AgentProfile, 'requireApproval'>; dataset: string; taint: TaintLevel | null }

/**
 * Does an approval rule, the assistant's ask-first list or a boundary cover this change? A proposal is judged as the
 * tool a person's agent would call for it, and as the task it would be in the Inbox.
 */
function ruled(c: DoItContext, tool: { name: string; group: string; args: Record<string, unknown> }, facts: TaskFacts): boolean {
  const place = projectPlace(c.access.projectId)
  const boundary = toolBoundary(tool.name, tool.args, c.app, c.access.projectId).tier !== 'agent'
  if (holdingRules(c.app, place, 'agent', { ...tool, readOnly: false }, { boundary, policy: { requireApproval: c.agent.requireApproval } as never, kind: 'ai_call' }).length) return true
  return rulesAt(c.app, place).some((r) => !r.review && matches(r, facts))
}

/** Why a proposed schema change asks although the switch says Do it; null: the server applies it. */
export function schemaAsks(c: DoItContext, plan: SchemaPlan, card: SchemaCard): Asks | null {
  if (c.taint === 'outside') return OUTSIDE
  if (card.owner === 'code') return asks('code', 'The content model is managed in code: the code has to be deployed.')
  if (card.problems.length) return asks('problems', 'The server\'s check found problems.')
  if (schemaApplyBlock(c.access, plan)) return asks('permission', card.apply.who)
  if (plan.renames.length) return asks('rename', 'It asks because it renames a field, which moves stored values.')
  const changes = card.types.flatMap((t) => t.changes)
  if (plan.destructive || changes.some((x) => x.destructive)) return asks('destructive', 'It asks because it removes, converts or hides stored content.')
  if (plan.forceRequired || changes.some((x) => x.breaking || !SAFE_CHANGES.has(x.kind))) return asks('invalid_content', 'It asks because it changes the rules stored content has to follow.')
  const types = card.types.map((t) => t.name)
  if (ruled(c, { name: 'upsert_type', group: 'schema', args: { types: plan.types } }, { kind: 'ai_proposal', actions: ['schema'], risks: ['high'], types, dataset: null, anyDataset: true })) return RULE
  return null
}

/** Why a proposed document change asks in Do it; null: it is written to the draft. */
export function documentAsks(c: DoItContext, type: string, created: boolean, valid: boolean, actions: readonly unknown[]): Asks | null {
  if (c.taint === 'outside') return OUTSIDE
  if (!valid) return asks('problems', 'The server\'s check found problems.')
  if (actions.some((a) => clears(isObj(a) ? a.patch : null))) return asks('destructive', 'It asks because it clears values.')
  if (ruled(c, { name: created ? 'create_document' : 'edit_document', group: 'content.write', args: { type, dataset: c.dataset } }, { kind: 'ai_proposal', actions: ['content'], risks: ['medium'], types: [type], dataset: c.dataset })) return RULE
  return null
}

/** Does an edit take values away (unset, or set to nothing)? */
const clears = (patch: unknown): boolean => isObj(patch) && ((Array.isArray(patch.unset) && patch.unset.length > 0)
  || (isObj(patch.set) && Object.values(patch.set).some((v) => v === null || v === '' || (Array.isArray(v) && !v.length)))
  || (isObj(patch.insert) && patch.insert.replace !== undefined))

/**
 * Does a call run without its card in Do it? Only a call the loop would hold as a plain write (never one the floor, a
 * rule or the ask-first list holds) that writes drafts without clearing values, or adds new
 * terms (`changesTerms`: its dry run changes terms that exist).
 */
export async function callRuns(c: Pick<DoItContext, 'taint'>, h: HoldRequest, changesTerms: () => Promise<boolean>): Promise<boolean> {
  if (c.taint === 'outside' || h.reason !== 'write' || h.egress || h.destroys || needsConfirm(h.tool, h.args)) return false
  if (h.tool.name === 'upsert_terms') return !(await changesTerms())
  return DRAFT_TOOLS.has(h.tool.name) && h.group === 'content.write' && !clears(h.args)
}
/** Tools that write drafts and nothing else. A tool that is not listed keeps its card. */
const DRAFT_TOOLS = new Set(['create_document', 'edit_document'])
