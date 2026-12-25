// TES-551 (M1): the agent runtime loop (design §6.4), extracted from the assistant service. One run = the task (the
// person's message with its context block), then up to limits.maxSteps rounds of model call → tool calls → tool
// results, then the answer. Every model call and every tool call is a step of the run (ai_run_steps), saved before the
// next one starts. Each tool call is decided in code before it runs: the fixed floor and the agent's autonomy
// (src/ai/autonomy.ts), never the model. Tool results are shaped to the tool's limit (structured, never cut mid-JSON)
// and wrapped as data. The caller (the assistant service) owns the thread, the history and what happens with the result.
import type { Ctx } from '../../content/service.ts'
import type { ChatAttachment, ChatMessage, ChatResult, ChatTool, LlmProvider, LlmUsage, SystemSegment } from '../provider.ts'
import type { Tool, ToolRunEnv } from '../../mcp/registry.ts'
import { ProviderError, callErrorFor, modelCallError, publicErrorCode } from '../provider-errors.ts'
import type { AgentLimits } from '../agents.ts'
import { SepareError } from '../../lib/errors.ts'
import { wrapData } from '../assistant/prompt.ts'
import type { Autonomy, FloorReason } from '../autonomy.ts'
import { argsSummary } from '../assistant/tools.ts'
import type { RunStore } from './store.ts'
import { shapeToolResult, type ArtifactTarget } from './results.ts'
import { runInAiCall } from './scope.ts'
import { recordTaint, stricter, taintMark, taintOf, type TaintLevel, type TaintSource } from './taint.ts'
import { ToolOutput } from './output.ts'
import { trackReads } from '../../lib/read-tracker.ts'
import { originJudge } from '../content-origin.ts' // TES-935
import { prefixVersionOf } from './cache.ts'
import { judgeCall } from './decide.ts' // TES-935
import { callRefusal, supportsDryRun } from '../../mcp/server.ts'
import { isEffectFreeDryRun } from '../../mcp/dry-runs.ts'
import type { App } from '../../server/context.ts'
import { isObj } from '../../lib/json.ts'
import { addAnswer, closed, cutCall, EMPTY_ANSWER, endOfTurn, lastMessageNote, leftOf, limitError, noTries, roundsLeftNote, type RunLimit } from './turn-end.ts' // TES-932
import { doingWords } from '../../agent/call-words.ts' // TES-934
import { stepInput, stepOutput, stepTarget } from './step-detail.ts'

import type { HeldCall, StepView, Totals } from '../assistant/store.ts'

/**
 * 2026-11-24 (assistant tools): a call the loop holds for the person present. `stepId` is the step's id in this run
 * (unique, unlike the model's tool-call id), `seq` its step number, `write` whether the call changes something.
 */
export interface HoldRequest {
  tool: Tool; args: Record<string, unknown>; stepId: string; seq: number
  reason: FloorReason | 'policy' | 'write' | 'egress'; group: string; write: boolean; destroys: boolean; egress: boolean
}

export const zeroTotals = (): Totals => ({ inputTokens: 0, outputTokens: 0, cachedTokens: 0, costUsd: 0 })
export function addUsage(a: Totals, u: LlmUsage | undefined) {
  a.inputTokens += u?.inputTokens ?? 0
  a.outputTokens += u?.outputTokens ?? 0
  a.cachedTokens += u?.cachedInputTokens ?? 0
  if (typeof u?.costUsd === 'number') a.costUsd = Math.round((a.costUsd + u.costUsd) * 1e6) / 1e6
}

export type LoopEvent<E> =
  | { type: 'text'; text: string }
  | { type: 'tool'; id: string; name: string; title?: string; args: string; status: 'running' | 'ok' | 'error' | 'held'; summary?: string
    /** TES-934: while it runs, what it does in words (src/agent/call-words.ts doingWords). */
    doing?: string
    /** TES-770: the step's card details (src/ai/runtime/step-detail.ts) and a "Remember this?" card. */
    target?: string; read?: boolean; ms?: number; input?: string; output?: string; memory?: StepView['memory'] }
  | { type: 'extra'; event: E }

/** One model call as the AI log records it (the caller writes the row; the step gets its id). */
export interface ModelCallRecord { started: number; messages: ChatMessage[]; result?: ChatResult; err?: SepareError; toolResults?: unknown[]; stepSeq: number
  /** TES-551 (M3): the prefix version of the call (stable system segments and tool definitions, ./cache.ts). */
  prefixVersion?: string }

export interface LoopInput<E> {
  /** TES-856: the server (the agent boundaries name the Studio screen of a call they refuse). */
  app?: App
  /** The project context the tools run in; null for the instance-scope assistant (TES-781), whose tools take none. */
  ctx: Ctx | null
  runs: RunStore
  runId: string
  provider: LlmProvider
  system: SystemSegment[]
  /** Earlier turns (the last one is marked for the prompt cache). */
  history: ChatMessage[]
  /** The newest user message as the model sees it (the context block first). */
  message: string
  /** TES-770: images and PDFs the person attached to it (the model reads them in this run only). */
  attachments?: ChatAttachment[]
  /** The tools; a function is asked before every model call (2026-11-24: load_tools adds toolsets mid-turn). */
  tools: Tool[] | (() => Tool[])
  /** The runtime env each tool gets (without the step; the loop adds run, seq and key). */
  env: Omit<ToolRunEnv, 'seq' | 'idempotencyKey'>
  /** `maxRunUsd`: what one message may cost (0: only the budgets hold it). */
  limits: Pick<AgentLimits, 'maxSteps' | 'maxToolCalls' | 'maxOutputTokens' | 'maxRunUsd' | 'maxRunMinutes'>
  autonomy: Autonomy
  requireApproval?: string[]
  signal?: AbortSignal
  cacheKey?: string
  /** TES-777: the reasoning effort of every model call (the assistant's persona). */
  effort?: 'low' | 'medium' | 'high'
  /** Before every model call: throws when the budget is spent (the caller logs the refusal). */
  checkBudget(messages: ChatMessage[]): void
  /** Writes the AI log row of a model call; returns its id. */
  record(r: ModelCallRecord): string
  /** Events the tools queued (proposals), yielded after each tool call. */
  drain(): E[]
  /**
   * 2026-11-24 (assistant tools): a call the floor or the autonomy does not let run on its own is held for the person
   * present (an approval card) instead of refused: the result tells the model it waits. Without it such calls are refused.
   */
  hold?(c: HoldRequest): Promise<{ content: string; summary: string; isError?: boolean; held?: HeldCall }>
  /** TES-945: the person said Do it: does this call, which would be held as a plain write, run without its card (../assistant/mode.ts)? */
  acts?(c: HoldRequest): Promise<boolean>
  /** Does a document have a published version (in the call's dataset, or the open one)? For the facts of a discard (callEffects). */
  published?(id: string, dataset?: string): boolean
  /**
   * TES-551 (M3): the run starts tainted (the conversation read untrusted input in an earlier turn), and the fully
   * private types whose documents taint it when a tool returns one (src/ai/runtime/taint.ts).
   */
  taint?: TaintLevel | null
  taintTypes?: ReadonlySet<string>
}

export interface LoopResult {
  /** The assistant messages and tool results of this run, as replayed in later turns (no cache marks). */
  transcript: ChatMessage[]
  answer: string[]
  model: string | null
  totals: Totals
  rounds: number
  steps: StepView[]
  callIds: string[]
  /** What failed, as anyone who sees the run may read it. */
  error: { code: string; message: string; hint?: string } | null
  /** The thrown error behind `error`, to word it for the person who asked (callErrorFor). */
  cause?: unknown
  /** TES-932: the run stopped at a limit (./turn-end.ts): it answered, but did not finish. The person says "continue". */
  stopped: { code: string; message: string; hint?: string; details?: unknown } | null
}

/** The tool definitions a model gets: sorted by name, so the bytes (and the provider's cache) stay stable. */
export const chatTools = (tools: Tool[]): ChatTool[] => [...tools].sort((a, b) => a.name.localeCompare(b.name)).map((t) => ({ name: t.name, description: t.description, parameters: t.inputSchema }))

const mark = <T extends ChatMessage>(m: T): T => ({ ...m, cache: true })

/**
 * The error code of a failed model call for its step, as anyone who sees the run may read it. Only a SepareError's string code counts: a cancelled request
 * throws a DOMException AbortError, whose `code` is the number 20.
 */
export function errorCodeOf(e: unknown): string {
  if (e instanceof ProviderError) return publicErrorCode(e)!
  const code = (e as { code?: unknown } | null)?.code
  if (typeof code === 'string' && code) return code
  return (e as { name?: unknown } | null)?.name === 'AbortError' ? 'aborted' : 'error'
}
const plain = (m: ChatMessage): ChatMessage => { const { cache: _c, ...rest } = m as ChatMessage & { cache?: boolean }; return rest as ChatMessage }

/** Run the loop. Yields text and tool events; returns what the run produced (errors after the start end up in `error`). */
export async function* runLoop<E>(i: LoopInput<E>): AsyncGenerator<LoopEvent<E>, LoopResult> {
  const begun = Date.now()
  const transcript: ChatMessage[] = []
  const steps: StepView[] = []
  const callIds: string[] = []
  const totals = zeroTotals()
  const answer: string[] = []
  const toolsNow = () => (typeof i.tools === 'function' ? i.tools() : i.tools)
  let defs = chatTools(toolsNow())
  let byName = new Map(toolsNow().map((t) => [t.name, t]))
  const history = i.history.length ? [...i.history.slice(0, -1), mark(i.history[i.history.length - 1])] : []
  let model: string | null = null
  let error: LoopResult['error'] = null
  let cause: unknown
  let toolCalls = 0, rounds = 0
  let level = i.taint ?? null
  // TES-932: turns that did not finish, the limit the run hit first, and whether the model was told that the end is near.
  const tries = noTries()
  let hit: { limit: RunLimit; max: number } | null = null
  let joins = false, near = false, over = false, extras = false

  /** The request: history (marked at its end), the task, this run's rounds (the newest tool result marked). */
  const messagesNow = (): ChatMessage[] => {
    const tail = transcript.length && transcript[transcript.length - 1].role === 'tool' ? [...transcript.slice(0, -1), mark(transcript[transcript.length - 1])] : transcript
    const note = over ? null : roundsLeftNote(rounds, i.limits.maxSteps)
    if (note) near = true
    return [...history, { role: 'user', content: i.message, ...(i.attachments?.length ? { attachments: i.attachments } : {}) }, ...tail, ...(note ? [{ role: 'user' as const, content: note }] : [])]
  }
  /** TES-551 (M3): where a long result of step `seq` is stored (only when the model can read it back with read_result). */
  const artifacts = (seq: number): ArtifactTarget => ({ runs: i.runs, runId: i.runId, projectId: i.ctx?.project.id ?? '', seq, readable: !!i.ctx && byName.has('read_result') })
  /** One model call, streamed; a step of the run. */
  async function* call(): AsyncGenerator<LoopEvent<E>, { result: ChatResult; text: string; seq: number; started: number; messages: ChatMessage[]; prefixVersion: string }> {
    if (i.signal?.aborted) throw new SepareError(499, 'client_closed', 'The request was cancelled')
    const messages = messagesNow()
    i.checkBudget(messages)
    if (typeof i.tools === 'function') { const list = i.tools(); defs = chatTools(list); byName = new Map(list.map((t) => [t.name, t])) }
    const step = i.runs.startStep(i.runId, 'model', i.provider.model)
    const started = Date.now()
    const prefixVersion = prefixVersionOf(i.system, defs)
    let result: ChatResult | undefined
    let text = ''
    try {
      for await (const ev of i.provider.chat!({ system: i.system, messages, tools: defs, maxTokens: i.limits.maxOutputTokens, signal: i.signal, cacheKey: i.cacheKey, ...(tries.cut ? { effort: 'low' as const } : i.effort ? { effort: i.effort } : {}) })) {
        if (ev.type === 'text') {
          // The text of a new round is a new paragraph, as in the stored answer (addAnswer).
          if (!text && ev.text && answer.length && !joins) yield { type: 'text', text: '\n\n' }
          text += ev.text
          yield { type: 'text', text: ev.text }
        }
        else if (ev.type === 'done') result = ev.result
      }
    } catch (e) {
      const id = i.record({ started, messages, err: e as SepareError, stepSeq: step.seq, prefixVersion })
      callIds.push(id)
      i.runs.finishStep(i.runId, step.seq, { status: 'error', callId: id, error: errorCodeOf(e) })
      throw errorCodeOf(e) === 'aborted' ? e : modelCallError(e)
    }
    if (!result) { i.runs.finishStep(i.runId, step.seq, { status: 'error', error: 'agent_provider_error' }); throw new ProviderError('agent_provider_error', { message: 'The AI provider ended without an answer' }) }
    addUsage(totals, result.usage)
    i.runs.addUsage(i.runId, result.usage)
    model = result.model
    return { result, text, seq: step.seq, started, messages, prefixVersion }
  }
  const finishModel = (c: { result: ChatResult; seq: number; started: number; messages: ChatMessage[]; prefixVersion: string }, toolResults?: unknown[]) => {
    const id = i.record({ started: c.started, messages: c.messages, result: c.result, toolResults, stepSeq: c.seq, prefixVersion: c.prefixVersion })
    callIds.push(id)
    i.runs.finishStep(i.runId, c.seq, { status: c.result.stopReason === 'refusal' ? 'error' : 'ok', callId: id, name: c.result.model, ...(c.result.stopReason === 'refusal' ? { error: 'agent_refused' } : {}) })
  }

  try {
    for (;;) {
      const c = yield* call()
      addAnswer(answer, c.text, joins)
      joins = false
      // What the person has besides an answer: changes, proposals and cards that wait for a click.
      const worked = extras || steps.some((x) => x.status !== 'error' && (x.held || x.memory || (x.status === 'ok' && !x.read)))
      const end = endOfTurn(c.result, { tries, maxOutputTokens: i.limits.maxOutputTokens, last: over, worked })
      if (end.kind !== 'tools') finishModel(c)
      if (end.kind === 'refused') { transcript.push(plain(c.result.message)); throw new SepareError(422, 'agent_refused', 'The model declined this request', { hint: 'Rephrase the request' }) }
      if (end.kind === 'empty') throw new SepareError(502, EMPTY_ANSWER.code, 'The model returned an empty answer, twice', { hint: 'Ask again, or pick another model' })
      if (end.kind === 'again') {
        if (end.message) transcript.push(end.message)
        transcript.push({ role: 'user', content: end.prompt })
        joins = end.joins
        continue
      }
      if (end.kind !== 'tools') {
        // The end. Calls of a model that may not call tools any more (or whose message was cut) are dropped from the transcript.
        transcript.push(over || end.kind === 'cut' ? closed(c.result.message) : plain(c.result.message))
        if (end.kind === 'cut') hit ??= { limit: 'output_tokens', max: i.limits.maxOutputTokens }
        break
      }
      transcript.push(plain(c.result.message))
      const calls = end.calls
      rounds++
      const toolResults: unknown[] = []
      for (const tc of calls) {
        // A step id unique in the run: providers that number tool calls per message repeat ids across rounds.
        const view: StepView = { id: steps.some((x) => x.id === tc.id) ? `${tc.id}~${steps.length}` : tc.id, tool: tc.name, ...(byName.get(tc.name)?.title ? { title: byName.get(tc.name)!.title } : {}), args: argsSummary(tc.arguments ?? {}), status: 'running' }
        steps.push(view)
        // TES-770: what the step's card shows: the documents it cited (the target), whether it only read, its time.
        const started = Date.now()
        const cited: string[] = []
        const stepEnv = { ...i.env, cite: (c: Parameters<NonNullable<ToolRunEnv['cite']>>[0]) => { cited.push(c.title); i.env.cite?.(c) },
          suggestMemory: i.env.suggestMemory ? (m: Parameters<NonNullable<ToolRunEnv['suggestMemory']>>[0]) => { const card = i.env.suggestMemory!(m); view.memory = card; return card } : undefined }
        const step = i.runs.startStep(i.runId, 'tool', tc.name, view.args)
        yield { type: 'tool', id: view.id, name: view.tool, ...(view.title ? { title: view.title } : {}), args: view.args, status: 'running', doing: doingWords({ name: tc.name, title: view.title }, isObj(tc.arguments) ? tc.arguments : {}) }
        let out: { content: string; summary: string; isError?: boolean; chars: number; held?: boolean; ref?: string; data?: unknown; taint?: TaintSource | null }
        let taint: TaintSource | null = null
        let refused: SepareError | null = null
        const tool = byName.get(tc.name)
        const fail = (code: string, message: string, summary: string) => ({ content: wrapData(`tool:${tc.name}`, JSON.stringify({ error: code, message })), summary, isError: true, chars: 0 })
        if (tc.cut) out = cutCall(tc.name, i.limits.maxOutputTokens)
        else if (++toolCalls > i.limits.maxToolCalls) { hit ??= { limit: 'tool_calls', max: i.limits.maxToolCalls }; out = { content: '{"error":"ai_run_limit","message":"Too many tool calls in this turn; answer with what you have"}', summary: 'Skipped: tool call limit', isError: true, chars: 0 } }
        else if (tc.invalidArguments !== undefined) out = { content: '{"error":"invalid_arguments","message":"The arguments were not valid JSON"}', summary: 'Invalid arguments', isError: true, chars: 0 }
        else if (!tool) out = fail('unknown_tool', `Unknown tool ${tc.name}`, `unknown_tool: Unknown tool ${tc.name}`)
        else if ((refused = callRefusal(tool, tc.arguments, i.app, i.ctx?.project.id))) out = refusedOut(tc.name, refused) // TES-711: before any hold
        else {
          // Decided in code, never by the model: the floor holds at every autonomy level. The facts are the call's
          // (2026-11-24: a call-dependent tool reads when its arguments only read).
          const args = isObj(tc.arguments) ? tc.arguments as Record<string, unknown> : {}
          const { decision: d, facts, effects, egress } = judgeCall(i.app, tool, args, { projectId: i.ctx?.project.id, autonomy: i.autonomy, requireApproval: i.requireApproval, taint: level },
            i.published ? (id) => i.published!(id, typeof args.dataset === 'string' ? args.dataset : undefined) : () => true)
          if (facts.readOnly) view.read = true
          // With a person present (the assistant): every call that can send data out or fetch an address waits for the
          // click, read or not, tainted or not (untrusted text of an earlier turn stays in the history). TES-933: a dry run
          // runs without the click, past the floor and an ask-first list too, but only of a tool on the closed list of
          // src/mcp/dry-runs.ts: its dry run has no effect whatever its arguments say. Every other dry run waits.
          const dry = !!i.ctx && !egress && supportsDryRun(tool) && isEffectFreeDryRun(tool.name, args)
          const request = (reason: HoldRequest['reason']): HoldRequest => ({ tool, args, stepId: view.id, seq: step.seq, reason, group: facts.group, write: !facts.readOnly, destroys: effects.destroys, egress })
          const hold = async (reason: HoldRequest['reason']) => {
            const r = await i.hold!(request(reason))
            if (r.held) view.held = r.held
            return { ...r, chars: 0, held: !!r.held }
          }
          if (i.hold && args.dryRun === true && !supportsDryRun(tool)) out = fail('dry_run_unsupported', `${tool.name} has no dry run; call it without dryRun`, 'Not run: no dry run')
          else if (i.hold && egress && !tool.proposes) out = await hold(d.kind === 'approval' && d.floor ? d.floor : 'egress')
          else if (i.hold && dry) out = dryRunDone(tool.name, d.kind === 'run', await runInAiCall({ runId: i.runId, projectId: i.ctx!.project.id, agentId: i.env.agent.id, floorApproved: false, writes: 0, taint: level, seq: step.seq }, // as the call itself runs, so it refuses the same
            () => runTool(tool, tc.arguments, i.ctx, { ...stepEnv, seq: step.seq, idempotencyKey: `${i.runId}:${step.seq}` }, artifacts(step.seq), i.taintTypes ?? new Set(), i.app)))
          else if (d.kind === 'propose' && i.hold && i.ctx && i.acts && await i.acts(request('write'))) out = await runInAiCall({ runId: i.runId, projectId: i.ctx.project.id, agentId: i.env.agent.id, floorApproved: false, writes: 0, taint: level, seq: step.seq },
            () => runTool(tool, tc.arguments, i.ctx, { ...stepEnv, seq: step.seq, idempotencyKey: `${i.runId}:${step.seq}` }, artifacts(step.seq), i.taintTypes ?? new Set(), i.app))
          else if (d.kind !== 'run' && i.hold) out = await hold(d.kind === 'approval' ? d.floor ?? 'policy' : 'write')
          else if (d.kind === 'approval') out = fail('approval_required', `${tool.name} needs a person's approval${d.floor ? ` (${d.floor.replace(/_/g, ' ')})` : ''}; this agent cannot ask for it here. Tell the person what to do instead.`, `Held: ${d.floor ?? 'approval'}`)
          else if (d.kind === 'propose') out = fail('proposal_only', `This agent proposes changes and does not run ${tool.name}; propose the change instead.`, 'Not run: proposals only')
          else out = await runTool(tool, tc.arguments, i.ctx, { ...stepEnv, seq: step.seq, idempotencyKey: `${i.runId}:${step.seq}` }, artifacts(step.seq), i.taintTypes ?? new Set(), i.app)
          // TES-551 (M3): an untrusted tool taints the run whatever happened to the call; a result with a document of a
          // fully private type does too. Later calls that send data out or publish wait for a person.
          if (level !== 'outside') taint = out.taint !== undefined ? out.taint : taintOf(tool, undefined, i.taintTypes ?? new Set())
        }
        view.status = out.isError ? 'error' : out.held ? 'held' : 'ok'
        view.summary = out.summary
        view.ms = Date.now() - started
        const target = stepTarget(cited, tc.arguments)
        if (target) view.target = target
        view.input = stepInput(tool, tc.arguments)
        if (!out.held) view.output = stepOutput(out.content)
        i.runs.finishStep(i.runId, step.seq, { status: out.isError ? 'error' : out.held ? 'held' : 'ok', resultChars: out.chars || out.content.length, resultRef: out.ref ?? null, ...(out.isError ? { error: out.summary.slice(0, 200) } : {}),
          detail: { summary: out.summary, target: view.target, read: view.read } }) // TES-772: the run timeline
        if (taint) { level = stricter(level, taint.level ?? 'outside'); recordTaint(i.runs, i.runId, taint) }
        transcript.push({ role: 'tool', toolCallId: tc.id, name: tc.name, content: out.content, ...(out.isError ? { isError: true } : {}) })
        toolResults.push({ toolCallId: tc.id, name: tc.name, content: out.content, isError: !!out.isError })
        for (const ev of i.drain()) { extras = true; yield { type: 'extra', event: ev } }
        const { id: _i, tool: _t, title: _ti, args: _a, status: _s, summary: _su, held: _h, toolsets: _ts, ...detail } = view
        yield { type: 'tool', id: view.id, name: view.tool, ...(view.title ? { title: view.title } : {}), args: view.args, status: view.status, summary: view.summary, ...detail }
      }
      finishModel(c, toolResults)
      // Past a limit: one last message that must answer (tools stay declared so the history is valid for every provider).
      const spent = i.limits.maxRunUsd > 0 && totals.costUsd >= i.limits.maxRunUsd
      // TES-1000: an answer that builds for long ends in time to report, instead of when the connection does.
      const late = i.limits.maxRunMinutes > 0 && Date.now() - begun >= i.limits.maxRunMinutes * 60_000
      const reached: 'steps' | 'tool_calls' | 'cost' | 'minutes' | null = rounds >= i.limits.maxSteps ? 'steps' : hit?.limit === 'tool_calls' ? 'tool_calls' : spent ? 'cost' : late ? 'minutes' : null
      if (reached) {
        over = near = true
        const max: number = reached === 'steps' ? i.limits.maxSteps : reached === 'cost' ? i.limits.maxRunUsd : reached === 'minutes' ? i.limits.maxRunMinutes : i.limits.maxToolCalls
        hit ??= { limit: reached, max }
        transcript.push({ role: 'user', content: lastMessageNote(reached, max) })
      }
    }
  } catch (e) {
    cause = e
    error = errorCodeOf(e) === 'aborted'
      ? { code: 'aborted', message: 'The reply was stopped before it finished', hint: 'Send the message again to get a full answer' }
      : callErrorFor(e, null, `agent run ${i.runId}`)
  }
  // TES-932: a run that hit a limit, or whose model says that work is left because it is near one, did not finish.
  const left = near ? leftOf(answer.at(-1) ?? '') : null
  if (!hit && left) hit = { limit: 'steps', max: i.limits.maxSteps }
  const stopped = !error && hit ? { ...limitError(hit.limit, hit.max, left), hint: 'Say "continue" in the conversation to go on' } : null
  if (stopped) {
    const note = `${answer.length ? '\n\n' : ''}_(${stopped.message}. Say "continue" to go on.)_`
    answer.push(note.trim())
    yield { type: 'text', text: note }
  }
  return { transcript, answer, model, totals, rounds, steps, callIds, error, cause, stopped }
}

/** TES-711: a call its tool refused before any decision (src/mcp/server.ts callRefusal), as the model reads it: code, message and hint. */
export function refusedOut(name: string, e: SepareError): { content: string; summary: string; isError: true; chars: number } {
  return { content: wrapData(`tool:${name}`, JSON.stringify({ error: e.code, message: e.message, ...(e.hint ? { hint: e.hint } : {}) })), summary: `${e.code}: ${e.message}`.slice(0, 200), isError: true, chars: 0 }
}

/**
 * A dry run the assistant made without the person's click: it changed nothing and leaves nothing to click, so the
 * model reads that (outside the tool's data, as Separe's note) and does not tell the person a card waits for them.
 * The step says it was a dry run.
 */
export function dryRunDone<T extends { content: string; summary: string; isError?: boolean }>(name: string, runsDirectly: boolean, out: T): T {
  if (out.isError) return out
  const next = runsDirectly ? `call ${name} again with the same arguments and without dryRun to make the change` : `call ${name} again with the same arguments and without dryRun: the person then sees one card (with this check on it) and runs it with a click, or cancels it`
  return { ...out, content: `${out.content}\n[Separe] This was a dry run: nothing changed, and nothing waits for the person's click. If the check is fine and the person wants it, ${next}. Never say a card or a Run button waits before that call.`, summary: `Dry run: ${out.summary}` }
}

/**
 * Run one registry tool for the model: its result shaped to its limit and wrapped as data (stored whole as a run
 * artifact when it is longer and the model has read_result), or its error as data.
 */
async function runTool(tool: Tool, args: Record<string, unknown>, ctx: Ctx | null, env: ToolRunEnv, store: ArtifactTarget, types: ReadonlySet<string>, app: App | undefined): Promise<{ content: string; summary: string; isError?: boolean; chars: number; ref?: string; data?: unknown; taint: TaintSource | null }> {
  // TES-551 (M3, security review): the call runs inside a read tracker, so the run is tainted by what it read.
  // TES-781: the instance-scope tools (src/ai/assistant/instance.ts) run without a project context.
  const { result, tracker } = trackReads(types, async () => tool.run(args, ctx as Ctx, env), ctx && app ? originJudge(app, ctx.project.id) : undefined)
  try {
    const r = await result
    const taint = taintOf(tool, r instanceof ToolOutput ? r.data : r, types, tracker)
    return { ...shapeToolResult(tool, r, { ...store, taint: taintMark(taint) }), taint }
  } catch (e) {
    const se = e as SepareError
    const err = { error: publicErrorCode(se) ?? 'tool_failed', message: se.message ?? String(e), ...(se.hint ? { hint: se.hint } : {}) }
    return { content: wrapData(`tool:${tool.name}`, JSON.stringify(err)), summary: `${err.error}: ${err.message}`.slice(0, 200), isError: true, chars: 0, taint: taintOf(tool, undefined, types, tracker) }
  }
}
