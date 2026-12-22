// TES-933: the dry run Separe makes itself before a person decides a held call, so the person decides once, on the one
// card of the real call ("Checked: 1 document, no errors"). Only for the tools of the closed list in src/mcp/dry-runs.ts,
// whose dry run has no effect; for every other tool there is no check and the card says nothing about one. The dry run
// runs as whoever would run the call. What is kept is small and structured: which documents have which problems. The
// card's text is made when it is read, for the person who reads it (src/agent/call-preview.ts).
import { EFFECT_FREE_DRY_RUNS } from '../mcp/dry-runs.ts'
import type { Tool } from '../mcp/registry.ts'
import { ToolOutput } from '../ai/runtime/output.ts'
import { SepareError } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'

export interface CallProblem { id?: string; path?: string; message: string }
export interface CallCheck {
  ok: boolean
  /** Documents the call would write (0 for a schema change). */
  documents: number
  problems: CallProblem[]
  /** Problems beyond the ones kept. */
  more?: number
  /** The whole call was refused; `related`: the documents in the way (what still refers to a document). */
  refused?: { code: string; message: string; related?: string[] }
}

const MAX_PROBLEMS = 5
const text = (v: unknown) => String(v ?? '').slice(0, 300)
const rows = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isObj) : [])

/** What a dry run's result says, in the shapes of the tools on the closed list. */
export function readCheck(data: unknown): CallCheck {
  const r = isObj(data) ? data : {}
  const problems: CallProblem[] = []
  const add = (id: unknown, errors: Record<string, unknown>[]) => {
    for (const e of errors) problems.push({ ...(typeof id === 'string' ? { id } : {}), ...(typeof e.path === 'string' && e.path ? { path: e.path.slice(0, 200) } : {}), message: text(e.message ?? e.code ?? 'Invalid') })
  }
  // Document writes: one validation per document.
  for (const v of rows(r.validation)) if (v.valid === false) add(v.id, rows(v.errors).length ? rows(v.errors) : [{ message: 'Not valid' }])
  // Bulk actions and upserts: one row per document, with why it is left out.
  for (const x of Array.isArray(r.rows) ? rows(r.rows) : rows(r.results)) {
    if (x.status === 'skipped' || x.status === 'error' || x.action === 'error') add(x.id, rows(x.errors).length ? rows(x.errors) : [{ message: x.message ?? x.code }])
  }
  // Release versions: a release's own check, or one validation per version.
  for (const rel of [...rows(r.releases), ...(isObj(r.release) ? [r] : [])]) {
    if (isObj(rel.error)) problems.push({ message: text(rel.error.message ?? rel.error.code) })
    for (const x of rows(rel.documents)) {
      const v = isObj(x.validation) ? x.validation : x
      if (v.valid === false) add(x.id, rows(v.errors).length ? rows(v.errors) : [{ message: 'Not valid' }])
    }
  }
  // A schema change that stored documents would fail.
  if (r.forceRequired === true) problems.push({ message: 'Stored documents would not fit the new schema' })
  const written = [...rows(r.results), ...rows(r.rows), ...(isObj(r.release) ? rows(r.documents) : []), ...rows(r.releases).flatMap((x) => rows(x.documents))]
  const ids = new Set(written.filter((x) => x.operation !== 'none').map((x) => String(x.id ?? '').replace(/^drafts\./, '')).filter(Boolean))
  return { documents: ids.size, ...kept(problems) }
}
const kept = (problems: CallProblem[]) => ({ ok: !problems.length, problems: problems.slice(0, MAX_PROBLEMS), ...(problems.length > MAX_PROBLEMS ? { more: problems.length - MAX_PROBLEMS } : {}) })

/**
 * The check of a held call: `run` makes the dry run as the principal the call would run as. Null when the tool's dry run
 * may have an effect (then nothing runs before the click), or when the call is a dry run itself.
 */
export async function checkCall(tool: Pick<Tool, 'name' | 'inputSchema'>, args: Record<string, unknown>, run: (args: Record<string, unknown>) => unknown): Promise<CallCheck | null> {
  if (!EFFECT_FREE_DRY_RUNS.has(tool.name) || !(tool.inputSchema as { properties?: Record<string, unknown> }).properties?.dryRun || args.dryRun === true) return null
  try {
    const r = await run({ ...structuredClone(args), dryRun: true })
    return readCheck(r instanceof ToolOutput ? r.data : r)
  } catch (e) {
    // An error that is not ours is not explained on a card.
    const se = e instanceof SepareError ? e : null
    if (se?.code === 'validation_failed' && Array.isArray(se.details)) {
      const problems = rows(se.details).map((x): CallProblem => ({ ...(typeof x.documentId === 'string' ? { id: x.documentId } : {}), ...(typeof x.path === 'string' && x.path ? { path: x.path.slice(0, 200) } : {}), message: text(x.message) }))
      if (problems.length) return { documents: new Set(problems.map((x) => x.id)).size, ...kept(problems) }
    }
    const related = isObj(se?.details) && Array.isArray(se.details.referencedBy) ? se.details.referencedBy.filter((x): x is string => typeof x === 'string').slice(0, MAX_PROBLEMS) : []
    return { ok: false, documents: 0, problems: [], refused: { code: se?.code ?? 'check_failed', message: se ? text(se.message) : 'The check could not run', ...(related.length ? { related } : {}) } }
  }
}
