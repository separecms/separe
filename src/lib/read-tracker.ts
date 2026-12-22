// TES-551 (M3, security review): what a piece of code read, for the trifecta rule (src/ai/runtime/taint.ts). The agent
// runtime runs every tool call of a run inside a read tracker (AsyncLocalStorage, so in-process HTTP dispatches of
// management tools share it). The content layer reports each document of a fully private type it lets the caller
// read (src/content/views.ts canRead, the views viewFor returns, the knowledge tools), and read_result reports what
// the stored result held. The run is tainted from what was read, not from the shape of the tool's output.
//
// TES-935: two answers, not one. A private document is `team` content when the tracker's judge proves that only project
// members wrote it (src/ai/content-origin.ts); everything else, and everything unknown, is `touched`: text from outside.
import { AsyncLocalStorage } from 'node:async_hooks'

/** TES-935: a document a run read, by its place (never its text: who may see the title is decided when it is shown). */
export interface ReadSource { dataset: string | null; id: string; type: string }
/** The documents, of those given, whose text only project members wrote (by `_id`). Absent: nothing is proven. */
export type OriginJudge = (datasetId: string, docs: readonly ReadDoc[]) => ReadonlySet<string>
/** What the tracker reads of a document. */
export interface ReadDoc { _id?: unknown; _type?: unknown; _rev?: unknown; _ai?: unknown }
/** The dataset a document was read from. */
interface ReadDataset { id: string; name: string }

export interface ReadTracker {
  /** The fully private types of the project (documents of these types are untrusted input unless the judge clears them). */
  taintTypes: ReadonlySet<string>
  /** The first text from outside a read touched (its type, or what it is), or null. */
  touched: string | null
  /** TES-935: the document `touched` is about, when it is one. */
  source: ReadSource | null
  /** TES-935: the private documents of project members it read: base id → the revisions read. */
  team: Map<string, { source: ReadSource; revs: Set<unknown> }>
  /** TES-935: a reader whose documents are all reported (the notes) says so, also when there were none. */
  judged: boolean
  judge?: OriginJudge
}

const store = new AsyncLocalStorage<ReadTracker | null>()

/** Run `fn` with a read tracker; returns its result and the tracker (read `touched` after awaiting). Pass an async `fn`, so a synchronous throw becomes a rejected promise. */
export function trackReads<T>(taintTypes: ReadonlySet<string>, fn: () => T, judge?: OriginJudge): { result: T; tracker: ReadTracker } {
  const tracker: ReadTracker = { taintTypes, touched: null, source: null, team: new Map(), judged: false, ...(judge ? { judge } : {}) }
  return { result: store.run(tracker, fn), tracker }
}
/** The active tracker, if any (only inside an AI tool call). */
export const readTracker = (): ReadTracker | null => store.getStore() ?? null
/**
 * TES-935: run `fn` without the tracker. Only for work whose result holds nothing a document says (counts per type): a
 * scan that counts documents is not a read of their text.
 */
export function untracked<T>(fn: () => T): T { return store.run(null, fn) }

/** The reader's mark for unreviewed content a tainted AI run wrote (src/ai/provenance.ts `_ai.untrusted`). */
export const UNTRUSTED_DRAFT = 'content an AI agent wrote after reading untrusted input'

const baseId = (id: unknown) => String(id ?? '').replace(/^drafts\./, '')
const sourceOf = (d: ReadDoc, ds: ReadDataset | null | undefined): ReadSource => ({ dataset: ds?.name ?? null, id: baseId(d._id), type: String(d._type ?? '') })

/**
 * Report documents the caller read: their types, and TES-551 (security review 3) unreviewed content a tainted AI run
 * wrote into them (`_ai.untrusted`): a draft must not launder untrusted text into a clean run. `ds` is the dataset they
 * were read from; without it nothing about their origin is proven. Stops at the first text from outside.
 */
export function noteDocs(docs: Iterable<ReadDoc | null | undefined>, ds?: ReadDataset | null): void {
  const t = store.getStore()
  if (!t) return
  t.judged = true
  if (t.touched) return
  const touch = (d: ReadDoc, what: string) => { t.touched = what; t.source = sourceOf(d, ds) }
  const team = (d: ReadDoc) => {
    const id = baseId(d._id)
    const e = t.team.get(id) ?? { source: sourceOf(d, ds), revs: new Set<unknown>() }
    e.revs.add(d._rev)
    t.team.set(id, e)
  }
  const open: ReadDoc[] = []
  for (const d of docs) {
    if (!d) continue
    const ai = d._ai as { untrusted?: unknown; internal?: unknown; reviewedAt?: unknown } | undefined
    const mark = ai && typeof ai === 'object' && !ai.reviewedAt ? ai : null
    if (typeof d._type === 'string' && t.taintTypes.has(d._type)) {
      if (!t.judge || !ds) { touch(d, d._type); return }
      if (!t.team.get(baseId(d._id))?.revs.has(d._rev)) open.push(d)
    } else if (mark?.untrusted === true) { touch(d, UNTRUSTED_DRAFT); return } else if (mark?.internal === true) team(d)
  }
  if (!open.length) return
  const cleared = t.judge!(ds!.id, open)
  for (const d of open) {
    if (!cleared.has(String(d._id))) { touch(d, String(d._type)); return }
    team(d)
  }
}
/** Report one document the caller read (noteDocs). */
export const noteDoc = (doc: ReadDoc | null | undefined, ds?: ReadDataset | null): void => { if (store.getStore() && doc) noteDocs([doc], ds) }
/** Report that the caller read untrusted content of a known private type (a stored result that held one). */
export function noteUntrusted(type: string, source: ReadSource | null = null): void {
  const t = store.getStore()
  if (t && !t.touched) { t.touched = type; t.source = source }
}
/** TES-935: report content of project members (a stored result that held some). */
export function noteTeam(source: ReadSource): void {
  const t = store.getStore()
  if (t && !t.team.has(source.id)) t.team.set(source.id, { source, revs: new Set() })
}
