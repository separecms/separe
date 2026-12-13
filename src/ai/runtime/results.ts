// TES-551 (M3, design §9.3): a tool result as the model reads it, for every surface that runs tools (the assistant's
// loop, custom agents' runs). The result is shaped to the tool's limit (structured truncation, ./truncate.ts) and
// wrapped as data. A result over the limit is also stored whole as a run artifact (ai_run_artifacts) when the model was
// offered read_result: the model gets the head and the ref, and pages through the rest with read_result { ref, offset }.
// Only its own run (an assistant conversation: its own turns) reads an artifact (src/ai/assistant/tools.ts read_result).
import type { Tool } from '../../mcp/registry.ts'
import { DEFAULT_MAX_RESULT_CHARS } from '../../mcp/registry.ts'
import { wrapData } from '../assistant/prompt.ts'
import { shapeResult } from './truncate.ts'
import { ToolOutput } from './output.ts'
import type { RunStore } from './store.ts'

/** Characters read_result returns per page (the model asks for the next offset). */
export const READ_RESULT_PAGE = 8_000

export interface ShapedResult {
  /** What the model reads (wrapped as data). */
  content: string
  /** One line for the step log and the Studio. */
  summary: string
  /** Characters of the whole result. */
  chars: number
  /** The stored artifact, when the result was over the limit and stored. */
  ref?: string
  /** The tool's data (taint checks read it). */
  data: unknown
}

/** Where a long result can be stored: the run, the step, and whether the model can read it back (read_result offered). */
export interface ArtifactTarget { runs: RunStore; runId: string; projectId: string; seq: number; readable: boolean
  /** What made the result untrusted (taint.ts taintMark): stored with it, so read_result taints its reader. */
  taint?: string | null }

/** Lists a result may hold, named by their key in its one-line summary ("4 documents"). */
const LIST_KEYS = ['documents', 'results', 'items', 'rows', 'hits', 'runs', 'assets', 'types', 'entries', 'tasks']
const OP_VERB: Record<string, string> = { create: 'Created', createOrReplace: 'Saved', createIfNotExists: 'Created', update: 'Updated', patch: 'Updated', delete: 'Deleted', publish: 'Published', unpublish: 'Unpublished', discard: 'Discarded' }
const plural = (n: number, word: string) => `${n.toLocaleString('en')} ${n === 1 ? word.replace(/s$/, '') : word}`
/**
 * TES-772: a one-line summary of a tool's plain result for the run timeline (a ToolOutput brings its own): how many
 * items, documents or rows came back, or the id of the document it returned. 'Result' when nothing fits.
 */
export function resultSummary(data: unknown): string {
  if (Array.isArray(data)) return plural(data.length, 'items')
  if (!data || typeof data !== 'object') return typeof data === 'string' ? (data.length > 60 ? `${data.slice(0, 59)}…` : data || 'Result') : 'Result'
  const o = data as Record<string, unknown>
  // A write's results ({ id, operation } each): "Created drafts.ab12", "3 changes".
  const ops = Array.isArray(o.results) && o.results.length && o.results.every((x) => x && typeof x === 'object' && typeof (x as { operation?: unknown }).operation === 'string') ? o.results as { id?: unknown; operation: string }[] : null
  if (ops) {
    const dry = o.dryRun === true ? 'Checked: ' : ''
    if (ops.length > 1) return `${dry}${plural(ops.length, 'changes')}`
    const verb = OP_VERB[ops[0].operation] ?? ops[0].operation
    return `${dry}${dry ? verb.toLowerCase() : verb}${typeof ops[0].id === 'string' ? ` ${ops[0].id}` : ''}`
  }
  for (const k of LIST_KEYS) if (Array.isArray(o[k])) return typeof o.total === 'number' && o.total > (o[k] as unknown[]).length ? `${plural((o[k] as unknown[]).length, k)} of ${o.total.toLocaleString('en')}` : plural((o[k] as unknown[]).length, k)
  if (Array.isArray(o.result)) return plural(o.result.length, 'rows')
  const doc = o.document && typeof o.document === 'object' ? o.document as Record<string, unknown> : o
  if (typeof doc._id === 'string') return `${typeof doc._type === 'string' ? `${doc._type} ` : ''}${doc._id}`
  if (o.dryRun === true) return 'Checked (dry run)'
  if (o.ok === true) return 'Done'
  return 'Result'
}

const full = (data: unknown) => (typeof data === 'string' ? data : JSON.stringify(data, null, 1) ?? 'null')

/** Shape one tool result for the model; store it whole when it is over the tool's limit and the model can read it back. */
export function shapeToolResult(tool: Pick<Tool, 'name' | 'maxResultChars'>, r: unknown, store?: ArtifactTarget): ShapedResult {
  const data = r instanceof ToolOutput ? r.data : r
  const shaped = shapeResult(data, tool.maxResultChars ?? DEFAULT_MAX_RESULT_CHARS)
  const summary = r instanceof ToolOutput ? r.summary : `${resultSummary(data)}${shaped.truncated ? ' (shortened)' : ''}`
  if (!shaped.truncated || !store?.readable) return { content: wrapData(`tool:${tool.name}`, shaped.text), summary, chars: shaped.chars, data }
  const a = store.runs.saveArtifact({ runId: store.runId, projectId: store.projectId, seq: store.seq, tool: tool.name, content: full(data), taint: store.taint ?? null })
  const note = `[Separe] This result is shortened. The whole result (${a.chars} characters) is stored as "${a.id}": read_result { "ref": "${a.id}", "offset": 0 } returns it in pages of ${READ_RESULT_PAGE} characters. Ask for less (a narrower query, a projection) when you need only part of it.`
  return { content: `${wrapData(`tool:${tool.name}`, shaped.text)}\n${note}`, summary: `${summary} · stored as ${a.id}`, chars: shaped.chars, ref: a.id, data }
}
