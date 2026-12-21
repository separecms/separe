// TES-551 (M3, design §10.3): the trifecta rule, one function set for every surface that runs tools for a model (the
// Studio assistant's turns, custom agents' background runs, runs started over MCP, HTTP or by an automation).
//
//   untrusted   a tool marked `untrustedOutput` (form submissions, outsiders' comments, notes and discussions of other
//               people, fetched URLs, imports, analytics requests, email, the activity log) or a result that holds a
//               document of a fully private type (form submissions, handbooks) taints the run for the rest of its life.
//               An assistant turn inherits the taint of its conversation: untrusted text of an earlier turn stays in
//               the history the model reads.
//   sends out   a call that can send data out of Separe: a tool marked `egress` or annotated open-world (it fetches an
//               address or calls an outside service), or a call whose arguments make it one (src/ai/runtime/classify.ts:
//               an attachment by URL, a test email, starting an automation, a public file address).
//   publishes   a call that changes what is live (its policy group, or one of the groups it also counts as, is
//               content.publish): publishing is a way out too.
//
// The rule (src/ai/autonomy.ts floorReason): in a tainted run, a call that sends out or publishes always waits for a
// person, at every autonomy level, with reason `egress_after_untrusted`. The run records the taint (ai_runs.tainted)
// and one `note` step `tainted` that names what tainted it.
import type { Tool } from '../../mcp/registry.ts'
import type { RunStore } from './store.ts'
import { UNTRUSTED_DRAFT } from '../../lib/read-tracker.ts'

/** What tainted a run: the tool (untrustedOutput) or the private type of a document a tool returned. */
export interface TaintSource { tool: string; reason: 'untrusted_output' | 'private_content' | 'conversation' | 'automation_trigger' | 'eval_case' | 'parent_run' | 'child_run' | 'attachment' | /** TES-770: Continue in chat */ 'run_context' | /** TES-772: a replay of a tainted run */ 'replay' | /** TES-932: goes on with a tainted run */ 'continue'; type?: string }

/** Does this call send data out of Separe (the tool's marks and the call's own effects)? */
export function sendsOut(tool: Pick<Tool, 'egress' | 'annotations'>, effects: { egress?: boolean; exposes?: boolean }): boolean {
  return !!tool.egress || tool.annotations?.openWorldHint === true || !!effects.egress || !!effects.exposes
}

/** Does this call change what is live (its policy facts)? */
export function publishes(facts: { group: string; readOnly: boolean; also?: string[] }): boolean {
  return !facts.readOnly && (facts.group === 'content.publish' || !!facts.also?.includes('content.publish'))
}

/** What privateTypeIn answers when it could not look at the whole result: fail closed. */
export const UNSCANNED = '(a result too large to check)'

/**
 * A second check on the output (the read tracker is the first, src/lib/read-tracker.ts): does a tool result hold a
 * document of one of `types` (`_type` or `type` at any depth up to 8)? A result too large to check (more than 20,000
 * values or deeper) counts as holding one (UNSCANNED): it fails closed.
 */
export function privateTypeIn(types: ReadonlySet<string>, data: unknown): string | null {
  if (!types.size) return null
  let budget = 20_000
  let cut = false
  const walk = (v: unknown, depth: number): string | null => {
    if (!v || typeof v !== 'object') return null
    if (--budget < 0 || depth > 8) { cut = true; return null }
    if (Array.isArray(v)) { for (const x of v) { const t = walk(x, depth + 1); if (t) return t } return null }
    const o = v as Record<string, unknown>
    if (typeof o._type === 'string' && types.has(o._type)) return o._type
    if (typeof o.type === 'string' && types.has(o.type)) return o.type
    for (const x of Object.values(o)) { const t = walk(x, depth + 1); if (t) return t }
    return null
  }
  return walk(data, 0) ?? (cut ? UNSCANNED : null)
}

/**
 * Does this call taint its run? A tool marked untrustedOutput always does (even when it failed or was held: its marks
 * decide, not its result); otherwise a result with a document of a fully private type does.
 */
export function taintOf(tool: Pick<Tool, 'name' | 'untrustedOutput'>, data: unknown, privateTypes: ReadonlySet<string>, touched: string | null = null): TaintSource | null {
  if (tool.untrustedOutput) return { tool: tool.name, reason: 'untrusted_output' }
  // What the call read (the read tracker), then what its output shows.
  const type = touched ?? (data === undefined ? null : privateTypeIn(privateTypes, data))
  return type ? { tool: tool.name, reason: 'private_content', type } : null
}
/** The mark a stored result carries (read_result reports it again): the private type, or the untrusted tool. */
export const taintMark = (t: TaintSource | null): string | null => (!t ? null : t.reason === 'private_content' ? t.type ?? UNSCANNED : `untrusted output of ${t.tool}`)

/** Mark a run tainted and record why, as a `note` step of the run (once per run). */
export function recordTaint(runs: RunStore, runId: string, source: TaintSource): void {
  if (runs.get(runId)?.tainted) return
  runs.markTainted(runId)
  const what = source.type ?? UNSCANNED
  const why = source.reason === 'private_content' ? (what === UNSCANNED || what === UNTRUSTED_DRAFT || what.startsWith('untrusted output') || what.startsWith('a user profile') ? `${source.tool}: ${what}` : `${source.tool}: a ${what} document (private type)`)
    : source.reason === 'parent_run' ? `started by run ${source.tool}, which had read untrusted input`
    : source.reason === 'child_run' ? `the report of delegated run ${source.tool}, which had read untrusted input`
    : source.reason === 'automation_trigger' ? `started by an automation (trigger ${source.tool})`
    : source.reason === 'eval_case' ? `an eval case made from run ${source.tool} (its task may carry untrusted text)`
    : source.reason === 'attachment' ? `the person attached ${source.tool} (a file is untrusted input)` // TES-770
    : source.reason === 'run_context' ? `the chat is about ${source.tool}, which had read untrusted input` // TES-770
    : source.reason === 'replay' ? `a replay of run ${source.tool}, which had read untrusted input` // TES-772
    : source.reason === 'continue' ? `it goes on with run ${source.tool}, which had read untrusted input`
    : source.reason === 'conversation' ? 'an earlier turn of the conversation read untrusted input' : `${source.tool}: untrusted output`
  const step = runs.startStep(runId, 'note', 'tainted', why)
  runs.finishStep(runId, step.seq, { status: 'ok' })
}
