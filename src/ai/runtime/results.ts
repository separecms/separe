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

const full = (data: unknown) => (typeof data === 'string' ? data : JSON.stringify(data, null, 1) ?? 'null')

/** Shape one tool result for the model; store it whole when it is over the tool's limit and the model can read it back. */
export function shapeToolResult(tool: Pick<Tool, 'name' | 'maxResultChars'>, r: unknown, store?: ArtifactTarget): ShapedResult {
  const data = r instanceof ToolOutput ? r.data : r
  const shaped = shapeResult(data, tool.maxResultChars ?? DEFAULT_MAX_RESULT_CHARS)
  const summary = r instanceof ToolOutput ? r.summary : shaped.truncated ? 'Result (shortened)' : 'Result'
  if (!shaped.truncated || !store?.readable) return { content: wrapData(`tool:${tool.name}`, shaped.text), summary, chars: shaped.chars, data }
  const a = store.runs.saveArtifact({ runId: store.runId, projectId: store.projectId, seq: store.seq, tool: tool.name, content: full(data), taint: store.taint ?? null })
  const note = `[Separe] This result is shortened. The whole result (${a.chars} characters) is stored as "${a.id}": read_result { "ref": "${a.id}", "offset": 0 } returns it in pages of ${READ_RESULT_PAGE} characters. Ask for less (a narrower query, a projection) when you need only part of it.`
  return { content: `${wrapData(`tool:${tool.name}`, shaped.text)}\n${note}`, summary: `${summary} · stored as ${a.id}`, chars: shaped.chars, ref: a.id, data }
}
