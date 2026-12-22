// TES-551 (M3, design §10.3), TES-935: the trifecta rule, one function set for every surface that runs tools for a model
// (the Studio assistant's turns, custom agents' background runs, runs started over MCP, HTTP or by an automation).
// What a run read decides what it may do alone for the rest of its life:
//
//   outside     text from outside: a tool marked `untrustedOutput` (form submissions, comments, discussions, fetched
//               URLs, imports, analytics requests, email, the activity log) or a document of a fully private type whose
//               text is not known to be the members' own (src/ai/content-origin.ts). Sending data out AND publishing
//               wait for a person.
//   team        private content that only project members wrote (a handbook, a note). It is trusted for publishing, not
//               for sending data out: only that waits.
//
//               An assistant turn inherits the taint of its conversation: the text of an earlier turn stays in the
//               history the model reads. A delegated, continued or replayed run inherits it too. It never goes down.
//   sends out   a call that can send data out of Separe: a tool marked `egress` or annotated open-world (it fetches an
//               address or calls an outside service), or a call whose arguments make it one (src/ai/runtime/classify.ts:
//               an attachment by URL, a test email, starting an automation, a public file address).
//   publishes   a call that changes what is live (its policy group, or one of the groups it also counts as, is
//               content.publish).
//
// The rule is src/ai/autonomy.ts floorReason, at every autonomy level: reason `egress_after_untrusted` (outside) or
// `egress_after_internal` (team). The run records the taint (ai_runs.tainted) and one `note` step `tainted` per level
// that names what tainted it. What a tainted run writes carries the taint to its readers (src/ai/provenance.ts).
import type { Tool } from '../../mcp/registry.ts'
import type { RunStore } from './store.ts'
import { noteTeam, noteUntrusted, UNTRUSTED_DRAFT, type ReadSource, type ReadTracker } from '../../lib/read-tracker.ts'

export type TaintLevel = 'outside' | 'team'
/** What tainted a run: the tool (untrustedOutput) or the private type of a document a tool returned. */
export interface TaintSource { tool: string; reason: 'untrusted_output' | 'private_content' | 'conversation' | 'automation_trigger' | 'eval_case' | 'parent_run' | 'child_run' | 'attachment' | /** TES-770: Continue in chat */ 'run_context' | /** TES-772: a replay of a tainted run */ 'replay' | /** TES-932: goes on with a tainted run */ 'continue'; type?: string
  /** TES-935: how strict it is; absent: outside. */
  level?: TaintLevel
  /** TES-935: the document it is about, when it is one (shown to readers who may see it). */
  source?: ReadSource | null
  /** TES-935: what tainted the run or conversation this one inherited it from. */
  from?: TaintSource | null }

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
export function privateTypeIn(types: ReadonlySet<string>, data: unknown, /** TES-935: documents (base ids) known to be the members' own. */ cleared?: { has(id: string): boolean }): string | null {
  if (!types.size) return null
  let budget = 20_000
  let cut = false
  const walk = (v: unknown, depth: number): string | null => {
    if (!v || typeof v !== 'object') return null
    if (--budget < 0 || depth > 8) { cut = true; return null }
    if (Array.isArray(v)) { for (const x of v) { const t = walk(x, depth + 1); if (t) return t } return null }
    const o = v as Record<string, unknown>
    const known = () => { const id = o._id ?? o.id ?? o.documentId; return typeof id === 'string' && !!cleared?.has(id.replace(/^drafts\./, '')) }
    if (typeof o._type === 'string' && types.has(o._type) && !known()) return o._type
    if (typeof o.type === 'string' && types.has(o.type) && !known()) return o.type
    for (const x of Object.values(o)) { const t = walk(x, depth + 1); if (t) return t }
    return null
  }
  return walk(data, 0) ?? (cut ? UNSCANNED : null)
}

/**
 * Does this call taint its run, and how strictly? A tool marked untrustedOutput always does (even when it failed or was
 * held: its marks decide, not its result). TES-935: one marked 'documents' returns documents it reports to the read
 * tracker, so what they are decides; when it reported nothing (it failed, it was held) it counts as text from outside.
 * Otherwise a document of a fully private type does, read or returned (a tool marked modelOnly returns none: only what it
 * read counts).
 */
export function taintOf(tool: Pick<Tool, 'name' | 'untrustedOutput' | 'modelOnly'>, data: unknown, privateTypes: ReadonlySet<string>, read: ReadTracker | null = null): TaintSource | null {
  if (tool.untrustedOutput === true || (tool.untrustedOutput === 'documents' && !read?.judged)) return { tool: tool.name, reason: 'untrusted_output' }
  // What the call read (the read tracker), then what its output shows.
  if (read?.touched) return { tool: tool.name, reason: 'private_content', type: read.touched, ...(read.source ? { source: read.source } : {}) }
  const type = data === undefined || tool.modelOnly ? null : privateTypeIn(privateTypes, data, read?.team)
  if (type) return { tool: tool.name, reason: 'private_content', type }
  const first = read?.team.size ? read.team.values().next().value! : null
  return first ? { tool: tool.name, reason: 'private_content', level: 'team', type: first.source.type, source: first.source } : null
}

const TEAM_MARK = 'team:'
/** The mark a stored result carries (read_result reports it again): the private type or the untrusted tool, or the members' document. */
export const taintMark = (t: TaintSource | null): string | null => (!t ? null
  : t.level === 'team' ? `${TEAM_MARK}${JSON.stringify(t.source ?? { dataset: null, id: '', type: t.type ?? '' })}`
  : t.reason === 'private_content' ? t.type ?? UNSCANNED : `untrusted output of ${t.tool}`)
/** Report a stored result's mark to the read tracker, as the call that stored it did. */
export function noteMark(mark: string): void {
  if (!mark.startsWith(TEAM_MARK)) return noteUntrusted(mark)
  try { noteTeam(JSON.parse(mark.slice(TEAM_MARK.length)) as ReadSource) } catch { noteUntrusted(UNSCANNED) }
}

/** The facts the floor reads (src/ai/autonomy.ts). */
export const runFacts = (t: TaintLevel | null | undefined): { tainted: boolean; internal: boolean } => ({ tainted: t === 'outside', internal: t === 'team' })
/** The stricter of two levels. */
export const stricter = (a: TaintLevel | null | undefined, b: TaintLevel | null | undefined): TaintLevel | null => (a === 'outside' || b === 'outside' ? 'outside' : a ?? b ?? null)

/** Hand the taint of a run or a conversation on to a run that starts from it. */
export function inheritTaint(runs: RunStore, runId: string, level: TaintLevel | null, o: { tool: string; reason: TaintSource['reason']; of: { runId: string } | { threadId: string } }): void {
  if (!level) return
  const from = runs.taintSource(o.of)
  recordTaint(runs, runId, { tool: o.tool, reason: o.reason, level, ...(from ? { from: from.from ?? from } : {}) })
}

/** Mark a run tainted and record why, as a `note` step of the run (once per level; it never goes down). */
export function recordTaint(runs: RunStore, runId: string, source: TaintSource): void {
  const level = source.level ?? 'outside'
  const now = runs.get(runId)?.taint
  if (now === 'outside' || now === level) return
  runs.markTainted(runId, level)
  const what = source.type ?? UNSCANNED
  const input = level === 'team' ? 'private content of project members' : 'untrusted input'
  const why = source.reason === 'private_content' ? (what === UNSCANNED || what === UNTRUSTED_DRAFT || what.startsWith('untrusted output') || what.startsWith('a user profile') ? `${source.tool}: ${what}` : `${source.tool}: a ${what} document (private type${level === 'team' ? ', written by project members' : ''})`)
    : source.reason === 'parent_run' ? `started by run ${source.tool}, which had read ${input}`
    : source.reason === 'child_run' ? `the report of delegated run ${source.tool}, which had read ${input}`
    : source.reason === 'automation_trigger' ? `started by an automation (trigger ${source.tool})`
    : source.reason === 'eval_case' ? `an eval case made from run ${source.tool} (its task may carry untrusted text)`
    : source.reason === 'attachment' ? `the person attached ${source.tool} (a file is untrusted input)` // TES-770
    : source.reason === 'run_context' ? `the chat is about ${source.tool}, which had read ${input}` // TES-770
    : source.reason === 'replay' ? `a replay of run ${source.tool}, which had read ${input}` // TES-772
    : source.reason === 'continue' ? `it goes on with run ${source.tool}, which had read ${input}`
    : source.reason === 'conversation' ? `an earlier turn of the conversation read ${input}` : `${source.tool}: untrusted output`
  const step = runs.startStep(runId, 'note', 'tainted', why)
  runs.finishStep(runId, step.seq, { status: 'ok', detail: { taint: source } })
}
