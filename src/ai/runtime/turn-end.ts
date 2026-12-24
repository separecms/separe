// TES-932: how a model's turn ends, one answer for both loops (./loop.ts, the assistant; ./runner.ts, background runs):
//
//   - endOfTurn() reads a model result: tools to run, an answer, or a turn that did not finish. A turn the output limit
//     cut (reasoning counts toward it) or an empty answer is asked for once more; the second time in a row the run stops.
//     The last tool call of a cut message never runs: its arguments may be incomplete (a cut call often parses as {}).
//   - The limits a run can stop at, each with the agent setting behind it: limitError() is what the run ends with,
//     stopOf() reads it back for every view (HTTP, MCP, the run page, lists, emails, goals, delegations).
//   - What the model reads near the end: how many rounds are left (roundsLeftNote) and that the limit is reached.
//
// The loops keep their own way of running steps (in memory, or durable under a lease); only this part is shared.
import { wrapData } from '../assistant/prompt.ts'
import type { AgentLimits } from '../agents.ts'
import type { ChatAssistantMessage, ChatResult, ChatToolCall } from '../provider.ts'

/** The limits that stop a run before its work is done. */
export type RunLimit = 'output_tokens' | 'steps' | 'tool_calls' | 'writes' | 'minutes' | 'cost'
/** The agent setting (limits.*) behind each limit, and how a person reads it. */
const LIMITS: Record<RunLimit, { setting: keyof AgentLimits; name: string; amount: (max: number) => string }> = {
  output_tokens: { setting: 'maxOutputTokens', name: 'output limit', amount: (n) => `${n.toLocaleString('en')} tokens per model call` },
  steps: { setting: 'maxSteps', name: 'step limit', amount: (n) => `${n} round${n === 1 ? '' : 's'} of tool calls` },
  tool_calls: { setting: 'maxToolCalls', name: 'tool call limit', amount: (n) => `${n} tool call${n === 1 ? '' : 's'}` },
  writes: { setting: 'maxWritesPerRun', name: 'change limit', amount: (n) => `${n} change${n === 1 ? '' : 's'}` },
  minutes: { setting: 'maxRunMinutes', name: 'time limit', amount: (n) => `${n} minute${n === 1 ? '' : 's'} of work` },
  cost: { setting: 'maxRunUsd', name: 'budget', amount: (n) => `${n.toFixed(2)} USD` },
}

/** Which limit stopped a run, as every view shows it. `setting`: the agent's setting that raises it (limits.maxSteps). */
export interface RunStop { limit: RunLimit; max: number | null; setting: string | null; /** what the agent says is left ("Not finished: …"), when it said it */ left: string | null }
type EndError = { code: string; message: string; hint?: string; details?: unknown }

const CONTINUE_HINT = 'Continue the run: it goes on with what it knows and a fresh allowance (Continue on its page, POST …/ai/runs/<id>/continue, or update_ai_run { action: "continue" })'
export const continueHint = (limit: RunLimit) => `${CONTINUE_HINT}. If this happens often, a project admin raises limits.${LIMITS[limit].setting} of the agent`

/** What a run that stopped at a limit ends with. The message says that the work is not done, never what the model claims. */
export function limitError(limit: RunLimit, max: number, left: string | null = null): Required<EndError> {
  const l = LIMITS[limit]
  return { code: 'ai_run_limit', message: `Stopped at the ${l.name} (${l.amount(max)}) before the task was finished`, hint: continueHint(limit), details: { limit, max, setting: `limits.${l.setting}`, ...(left ? { left } : {}) } }
}

/** The limit a finished run stopped at, or null (it finished, or ended for another reason). Reads the run's own error. */
export function stopOf(run: { status: string; error: { code: string; details?: unknown } | null }): RunStop | null {
  if (run.status !== 'failed' && run.status !== 'timed_out') return null
  const d = (run.error?.details ?? {}) as { limit?: unknown; max?: unknown; scope?: unknown; limitUsd?: unknown; left?: unknown }
  if (run.error?.code === 'ai_run_limit' && typeof d.limit === 'string' && d.limit in LIMITS) {
    const limit = d.limit as RunLimit
    return { limit, max: typeof d.max === 'number' ? d.max : null, setting: `limits.${LIMITS[limit].setting}`, left: typeof d.left === 'string' ? d.left : null }
  }
  // The run's own budget is a setting of the agent; the budget of the agent's period or of the project is another person's decision.
  if (run.error?.code === 'ai_budget_exceeded') return { limit: 'cost', max: typeof d.limitUsd === 'number' ? d.limitUsd : null, setting: d.scope === 'run' ? 'limits.maxRunUsd' : d.scope === 'agent' ? 'budget' : null, left: null }
  return null
}
/** "Stopped at the step limit", for one-line reports, emails and a delegation's summary. */
export const stopLine = (s: RunStop) => (s.limit === 'cost' && s.setting === 'budget' ? 'Stopped: the agent\'s budget is spent' : s.limit === 'cost' && !s.setting ? 'Stopped: the project\'s AI budget is spent' : `Stopped at the ${LIMITS[s.limit].name}`)

// ------------------------------------------------------------------------------------------------ the end of a turn

/** Consecutive model calls that did not finish (cut off, or empty), kept by the loop and saved with a run's state. */
export interface TurnTries { cut: number; empty: number }
export const noTries = (): TurnTries => ({ cut: 0, empty: 0 })

export type TurnEnd =
  | { kind: 'refused' }
  /** Run these calls; one marked `cut` gets cutCall() as its result instead. */
  | { kind: 'tools'; calls: ChatToolCall[] }
  | { kind: 'answer' }
  /** Ask once more with `prompt` (at low effort); `message` goes into the transcript first when there is one. */
  | { kind: 'again'; prompt: string; message: ChatAssistantMessage | null; /** the next text continues this one */ joins: boolean }
  /** The output limit cut two calls in a row. */
  | { kind: 'cut' }
  /** Two empty answers in a row, and the run has nothing else to show. */
  | { kind: 'empty' }

/**
 * What a model result asks the loop to do. `last`: the loop allows no further tool call (its limit is reached): calls
 * are dropped. `worked`: the run changed, proposed or handed something to a person, so an empty answer hides no failure.
 */
export function endOfTurn(result: ChatResult, o: { tries: TurnTries; maxOutputTokens: number; last?: boolean; worked: boolean }): TurnEnd {
  if (result.stopReason === 'refusal') return { kind: 'refused' }
  const cut = result.stopReason === 'max_tokens'
  o.tries.cut = cut ? o.tries.cut + 1 : 0
  const calls = o.last ? [] : result.message.toolCalls ?? []
  const text = result.message.content.trim()
  if (cut) {
    if (o.tries.cut > 1) return { kind: 'cut' }
    if (calls.length) return { kind: 'tools', calls: calls.map((c, i) => (i === calls.length - 1 ? { ...c, cut: true as const } : c)) }
    const limit = `${o.maxOutputTokens.toLocaleString('en')} tokens`
    const next = o.last ? 'Do not call tools.' : 'If work is left, make the next tool call instead.'
    return { kind: 'again', joins: !!text, message: text ? closed(result.message) : null, prompt: text
      ? `[Separe] Your message was cut off at the output limit of ${limit}. Go on exactly where it stopped, without repeating anything, and finish it briefly. ${next}`
      : `[Separe] You used the whole output limit of ${limit} without writing anything (reasoning counts toward it). Reason as little as you can and write your answer now. ${next}` }
  }
  if (calls.length) { o.tries.empty = 0; return { kind: 'tools', calls } }
  if (text || o.worked) return { kind: 'answer' }
  if (++o.tries.empty > 1) return { kind: 'empty' }
  return { kind: 'again', joins: false, message: null, prompt: `[Separe] Your last message was empty. Write your answer now: what you found or did, and what is left. ${o.last ? 'Do not call tools.' : 'If work is left, make the next tool call instead.'}` }
}

/** An assistant message as plain text: no tool calls (none were answered) and no provider blocks (a cut thinking block is not valid input). */
export const closed = (m: ChatAssistantMessage): ChatAssistantMessage => ({ role: 'assistant', content: m.content })
export const EMPTY_ANSWER = { code: 'agent_output_invalid', message: 'The model returned an empty answer, twice, and nothing was changed', hint: 'Run it again with a clearer task or another model; the AI log keeps what the model returned' }

/** The result of a call the output limit cut: it did not run, and the model reads how to make it again. */
export const cutCall = (tool: string, maxOutputTokens: number) => ({
  content: wrapData(`tool:${tool}`, JSON.stringify({ error: 'output_cut', message: `Not run: your message was cut off at the output limit of ${maxOutputTokens.toLocaleString('en')} tokens inside this call, so its arguments may be incomplete. Reason less and make the call again; split a large change into several smaller calls.` })),
  summary: 'Not run: cut off at the output limit', isError: true, chars: 0,
})
/** Add a model's text to the answer: a continuation of a cut text joins it without a break. */
export function addAnswer(answer: string[], text: string, joins: boolean) {
  if (!text) return
  if (joins && answer.length) answer[answer.length - 1] += text
  else answer.push(text)
}

// ------------------------------------------------------------------------------------------------ what the model reads near the end

/** The last rounds, kept for writing the result: from here the model hears how many are left. */
export const RESERVED_ROUNDS = 3
/** The note with a request near the step limit (never stored: the count changes every round), or null. */
export function roundsLeftNote(round: number, maxSteps: number): string | null {
  const left = maxSteps - round
  if (round === 0 || left <= 0 || left > Math.min(RESERVED_ROUNDS, Math.ceil(maxSteps / 4))) return null
  return `[Separe] ${left === 1 ? 'This is the last round' : `${left} rounds`} with tools${left === 1 ? '' : ' are left'}, kept for the result. Stop exploring: write what you have now (save or propose the finished parts), then answer. ${LEFT_RULE}`
}
/** How the model says that work is left, so the run does not count as finished; leftOf() reads it. */
const LEFT_RULE = 'If any part of the task is not done, end your answer with a line "Not finished: " and what is left; a person can continue the run.'
/** What the answer says is left, from a line that starts with "Not finished:", or null. Read only after the model was asked for that line. */
export function leftOf(answer: string): string | null {
  const m = /^[\s>*_#-]*not finished[*_]*:[*_]*\s*([\s\S]+)$/im.exec(answer)
  return m ? m[1].replace(/\s+/g, ' ').trim().slice(0, 500) || null : null
}
/** What the model reads when the limit is reached: one last message, without tools. */
export const lastMessageNote = (limit: 'steps' | 'tool_calls' | 'cost' | 'minutes', max: number) =>
  `[Separe] The ${LIMITS[limit].name} of ${LIMITS[limit].amount(max)} is reached. Answer now with what you have, without calling tools: what is done (with document ids). ${LEFT_RULE}`
