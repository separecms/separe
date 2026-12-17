// 0.34 (N1, TES-365): an MCP tool call is one activity event, however many documents it touches. The MCP server runs
// each call inside a call scope (AsyncLocalStorage, so in-process HTTP dispatches of call_api share it); the content
// hook collects the call's documents into the scope instead of recording them, and the server records one event when
// the call ends (src/mcp/server.ts). Events other modules record during the call (schema saves, tokens, …) are
// recorded as usual, tagged via "mcp" with the tool, client and credential.
import { AsyncLocalStorage } from 'node:async_hooks'
import type { ActivityDocument } from './types.ts'

export interface CollectedWrite {
  projectId: string
  organizationId: string | null
  dataset: string
  transactionId: string
  documents: (ActivityDocument & { category: 'content' | 'media' })[]
}

export interface CallScope {
  tool: string
  client: string | null
  credential: { kind: string; id: string; label: string }
  /** The call's arguments, sensitive ones masked (added to the events other modules record during the call). */
  args?: Record<string, unknown>
  /** Content written by the call (one entry per transaction). */
  writes: CollectedWrite[]
  /** Events other modules recorded during the call. */
  events: number
  /** Set when the call has finished: later commits (detached work) are recorded on their own. */
  closed: boolean
  /** TES-856: a person approved this call (Tasks or Approvals): the approval tier of the agent boundaries lets it through. */
  approved?: boolean
}

const store = new AsyncLocalStorage<CallScope>()

/** Run `fn` as one MCP tool call. */
export function runInCallScope<T>(scope: CallScope, fn: () => T): T { return store.run(scope, fn) }
/** The MCP tool call this code runs in, if any (and still open). */
export function callScope(): CallScope | null { const s = store.getStore(); return s && !s.closed ? s : null }
