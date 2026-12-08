// TES-551 (M3, design §9.4): token-aware compaction. The context budget of a model call is counted in tokens against
// the model's context window (from the model catalog), not in a fixed number of characters. When the request would
// pass COMPACT_AT of the window, the history is compacted in two steps:
//
//   1. clear old tool results (cheap, no model call): tool results older than the last two turns (assistant) or
//      rounds (agent runs) become a one-line placeholder that names the tool and the size and says to call it again;
//   2. when that is not enough, the summary call that exists (src/ai/assistant/service.ts), stored and reused.
//
// Each compaction is a `compaction` step of the run (clear_tool_results, summary). Tokens are estimated from
// characters (CHARS_PER_TOKEN, conservative for JSON and non-English text); the provider's own count is not known
// before the call.
import type { ChatMessage } from '../provider.ts'
import { listedContextLength } from '../models.ts'

/** Compact when the request would pass this share of the model's context window. */
export const COMPACT_AT = 0.6
/** The window of a model the catalog does not know (small local models get compacted early, which is safe). */
export const DEFAULT_CONTEXT_WINDOW = 64_000
/** Characters per token for the estimate (JSON tool results and non-English text run below 4). */
export const CHARS_PER_TOKEN = 3.5
/** The history never gets less than this many characters, however small the window (one turn must fit). */
export const MIN_HISTORY_CHARS = 8_000
/** Turns (assistant) or rounds (agent runs) whose tool results stay in full. */
export const KEEP_TOOL_RESULTS = 2

/**
 * Context windows of model families the catalog knows without a model list (the provider's listing wins when the
 * server has one: OpenRouter publishes context_length). Conservative: the smallest window of the family.
 */
const CATALOG: [RegExp, number][] = [
  [/claude/i, 200_000],
  [/gemini/i, 1_000_000],
  [/gpt-4\.1/i, 1_000_000],
  [/gpt-5/i, 272_000],
  [/gpt-4o|gpt-4-turbo|\bo[134](-mini)?\b/i, 128_000],
  [/llama-?3|llama-?4/i, 128_000],
  [/mistral-large|mistral-medium|codestral/i, 128_000],
  [/deepseek/i, 64_000],
  [/qwen/i, 32_000],
  [/mistral|mixtral/i, 32_000],
]

/** The context window (tokens) of a model id ("claude-sonnet-5-5", "anthropic/claude-…", "gpt-4o", "llama3.1:8b"). */
export function contextWindowOf(model: string | null | undefined): number {
  if (!model) return DEFAULT_CONTEXT_WINDOW
  const listed = listedContextLength(model)
  if (listed) return listed
  for (const [re, n] of CATALOG) if (re.test(model)) return n
  return DEFAULT_CONTEXT_WINDOW
}

export const charsOfTokens = (tokens: number) => Math.floor(tokens * CHARS_PER_TOKEN)

/**
 * Characters the history may take in one request: COMPACT_AT of the window, less what every request carries anyway
 * (the system prompt, the tool definitions, the newest message), at least MIN_HISTORY_CHARS.
 */
export function historyBudgetChars(model: string | null | undefined, fixedChars: number): number {
  return Math.max(MIN_HISTORY_CHARS, charsOfTokens(Math.floor(contextWindowOf(model) * COMPACT_AT)) - fixedChars)
}

/** The placeholder of a cleared tool result. */
export const clearedText = (tool: string, chars: number) => `(result of ${tool}, ${chars.toLocaleString('en')} characters, cleared to keep the conversation short; call the tool again if you need it)`
const CLEARED = /^\(result of [\w.-]+, [\d,]+ characters, cleared/

/** A tool result message with its content replaced by the placeholder (already cleared ones stay as they are). */
export function clearToolResult(m: ChatMessage): ChatMessage {
  if (m.role !== 'tool' || CLEARED.test(m.content)) return m
  return { ...m, content: clearedText(m.name, m.content.length) }
}
/** How many tool results in `messages` hold more than a placeholder. */
export const liveToolResults = (messages: readonly ChatMessage[]) => messages.filter((m) => m.role === 'tool' && !CLEARED.test(m.content)).length
