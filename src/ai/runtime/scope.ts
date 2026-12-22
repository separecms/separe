// TES-551 (M2): the AI run a piece of code works for. The background runner (./runner.ts) runs each tool call of a
// custom agent inside an AI call scope (AsyncLocalStorage, so in-process HTTP dispatches of management tools share
// it). Two things read it:
//
//   - the commit listener of ./writes.ts records every document the call wrote (with its state before the run's first
//     write), so revert_ai_run undoes exactly the run's writes;
//   - the write pipeline (src/content/write.ts) refuses to delete documents inside a run unless a person approved
//     that very call: the fixed floor holds even for a tool that does not say it deletes (a plugin tool, for one).
import { AsyncLocalStorage } from 'node:async_hooks'
import { SepareError } from '../../lib/errors.ts'

export interface AiCallScope {
  runId: string
  /** TES-781: null for a call of the instance-scope assistant (it writes no documents). */
  projectId: string | null
  agentId: string
  /** A person approved this exact call (the floor's checkpoint is passed for it). */
  floorApproved: boolean
  /** Documents the call wrote (filled by the commit listener). */
  writes: number
  /** TES-551 (M3): what the run had read before this call (TES-935: how strict it is): its writes carry the mark (src/ai/provenance.ts). */
  taint?: 'outside' | 'team' | null
  /** TES-772: the step (tool call) of a background run: its writes are recorded per step too (revert per step). */
  seq?: number
}

const store = new AsyncLocalStorage<AiCallScope>()

/** Run `fn` as one tool call of an AI run. */
export function runInAiCall<T>(scope: AiCallScope, fn: () => T): T { return store.run(scope, fn) }
/** The AI run tool call this code runs in, if any. */
export function aiCall(): AiCallScope | null { return store.getStore() ?? null }
/**
 * TES-551 (security review): run `fn` outside any AI call scope. Automations an agent's tool call starts (run_automation,
 * a content trigger of its write) run as their own run-as credential with their own audit trail: their writes are not
 * the run's (no revert entry, no floor approval inherited).
 */
export function outsideAiCall<T>(fn: () => T): T { return store.exit(fn) }

/**
 * TES-551 (security review): services that destroy data outside the content write pipeline (release deletes, asset
 * deletes, the Trash, comments, views) call this: inside an AI run's tool call they refuse unless a person approved
 * that call. Outside a run it does nothing.
 */
/**
 * TES-587 (security review D5): the same checkpoint for a call that makes a private file public (a form upload or a
 * comment attachment copied to the media library).
 */
export function assertNotAiExpose(what: string, details: Record<string, unknown> = {}): void {
  const run = aiCall()
  if (!run || run.floorApproved) return
  throw new SepareError(403, 'ai_floor', `An AI agent cannot ${what} without a person's approval`, { details: { ...details, runId: run.runId, floor: 'exposes_private' },
    hint: 'Making a private file public always waits for a person: the run holds the call in the Inbox (kind ai_call). A private copy (visibility "private") runs at once' })
}

export function assertNotAiDestroy(what: string, details: Record<string, unknown> = {}): void {
  const run = aiCall()
  if (!run || run.floorApproved) return
  throw new SepareError(403, 'ai_floor', `An AI agent cannot ${what} without a person's approval`, { details: { ...details, runId: run.runId, floor: 'delete' },
    hint: 'Deleting always waits for a person: the run holds the call in the Inbox (kind ai_call) and runs it once someone approves it' })
}
