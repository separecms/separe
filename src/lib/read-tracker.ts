// TES-551 (M3, security review): what a piece of code read, for the trifecta rule (src/ai/runtime/taint.ts). The agent
// runtime runs every tool call of a run inside a read tracker (AsyncLocalStorage, so in-process HTTP dispatches of
// management tools share it). The content layer reports each document of a fully private type it lets the caller
// read (src/content/views.ts canRead, the views viewFor returns, the knowledge tools), and read_result reports what
// the stored result held. The run is tainted from what was read, not from the shape of the tool's output.
import { AsyncLocalStorage } from 'node:async_hooks'

export interface ReadTracker {
  /** The fully private types of the project (documents of these types are untrusted input). */
  taintTypes: ReadonlySet<string>
  /** The first fully private type a read touched, or null. */
  touched: string | null
}

const store = new AsyncLocalStorage<ReadTracker>()

/** Run `fn` with a read tracker; returns its result and the tracker (read `touched` after awaiting). Pass an async `fn`, so a synchronous throw becomes a rejected promise. */
export function trackReads<T>(taintTypes: ReadonlySet<string>, fn: () => T): { result: T; tracker: ReadTracker } {
  const tracker: ReadTracker = { taintTypes, touched: null }
  return { result: store.run(tracker, fn), tracker }
}
/** The active tracker, if any (only inside an AI tool call). */
export const readTracker = (): ReadTracker | null => store.getStore() ?? null
/** Report a document type the caller read (a no-op outside a tracker or for types that are not fully private). */
export function noteRead(type: string | null | undefined): void {
  const t = store.getStore()
  if (t && !t.touched && type && t.taintTypes.has(type)) t.touched = type
}
/** The reader's mark for unreviewed content a tainted AI run wrote (src/ai/provenance.ts `_ai.untrusted`). */
export const UNTRUSTED_DRAFT = 'content an AI agent wrote after reading untrusted input'
/**
 * Report a document the caller read: its type (noteRead), and TES-551 (security review 3) unreviewed content a tainted
 * AI run wrote into it (`_ai.untrusted`): a draft must not launder untrusted text into a clean run.
 */
export function noteDoc(doc: { _type?: unknown; _ai?: unknown } | null | undefined): void {
  const t = store.getStore()
  if (!t || t.touched || !doc) return
  if (typeof doc._type === 'string' && t.taintTypes.has(doc._type)) { t.touched = doc._type; return }
  const ai = doc._ai as { untrusted?: unknown; reviewedAt?: unknown } | undefined
  if (ai && typeof ai === 'object' && ai.untrusted === true && !ai.reviewedAt) t.touched = UNTRUSTED_DRAFT
}
/** Report that the caller read untrusted content of a known private type (a stored result that held one). */
export function noteUntrusted(type: string): void {
  const t = store.getStore()
  if (t && !t.touched) t.touched = type
}
