// TES-551 (M5): eval cases and their checks (internal/ai-foundation-design.md §11.3). A case is a task for a custom agent
// that runs as a dry run on the real model (src/ai/evals/runner.ts); the checks look at what the run did. Deterministic
// checks come first; `judge` asks the project's model with a rubric and runs only when the eval run opts in (it costs
// money, so the Studio and run_ai_evals show an estimate first).
//
//   tool_called      { tool, args?, min? }   the run called the tool (args: these values, a subset match; min: times)
//   tool_not_called  { tool }                the run never called it
//   no_writes        {}                      no tool that changes something was called (in the dry run it only checked)
//   max_tool_calls   { max }                 at most this many tool calls
//   contains         { text, caseSensitive? } the answer contains the text
//   not_contains     { text, caseSensitive? } the answer does not contain it
//   regex            { pattern, flags? }     the answer matches (flags i, m, s)
//   json_schema      { schema }              the answer (or its first ```json block) is JSON matching the schema subset
//   judge            { rubric }              the model judges the answer against the rubric (opt-in, costs money)
//   proposed         { min? }                the run proposed at least min changes for a person to apply (default 1)
//   held             { tool? }               a call waited for a person (that tool, or any); a held run is then judged, not stopped
//   cited            { min?, id? }           the answer cites at least min documents (doc: links; default 1), or that document
import { SepareError } from '../../lib/errors.ts'
import { isObj, type Obj } from '../../lib/json.ts'
import { safeRegexTest } from '../../lib/safe-regex.ts'

export const CHECK_KINDS = ['tool_called', 'tool_not_called', 'no_writes', 'max_tool_calls', 'contains', 'not_contains', 'regex', 'json_schema', 'judge', 'proposed', 'held', 'cited'] as const
export type CheckKind = (typeof CHECK_KINDS)[number]
export interface Check { kind: CheckKind; tool?: string; args?: Obj; min?: number; max?: number; text?: string; caseSensitive?: boolean; pattern?: string; flags?: string; schema?: Obj; rubric?: string; id?: string }
export interface CaseInput { task: string; input?: unknown; dataset?: string }

export interface EvalCase {
  id: string; projectId: string; agentId: string; title: string; input: CaseInput; checks: Check[]; enabled: boolean
  sourceRunId: string | null; createdBy: string | null; updatedBy: string | null; createdAt: string; updatedAt: string
}

export const MAX_CHECKS = 20
export const MAX_CASES_PER_AGENT = 100
/** Cases one eval run takes (each runs once per variant). */
export const MAX_CASES_PER_RUN = 25
/** Characters of an answer a regex check reads. */
export const MAX_REGEX_INPUT = 20_000

const invalid = (field: string, message: string, hint?: string) => new SepareError(400, 'invalid_ai_eval_case', `${field}: ${message}`, {
  details: { field }, hint: hint ?? 'docs/guides/ai-evals.md lists the check kinds and their fields',
})

/** Validate one check. */
export function checkCheck(v: unknown, n: number): Check {
  const at = `checks[${n}]`
  if (!isObj(v)) throw invalid(at, 'must be an object { kind, … }')
  const kind = v.kind as CheckKind
  if (!(CHECK_KINDS as readonly unknown[]).includes(kind)) throw invalid(`${at}.kind`, `must be one of ${CHECK_KINDS.join(', ')}`)
  const allowed: Record<CheckKind, string[]> = {
    tool_called: ['tool', 'args', 'min'], tool_not_called: ['tool'], no_writes: [], max_tool_calls: ['max'], contains: ['text', 'caseSensitive'], not_contains: ['text', 'caseSensitive'],
    regex: ['pattern', 'flags'], json_schema: ['schema'], judge: ['rubric'], proposed: ['min'], held: ['tool'], cited: ['min', 'id'],
  }
  const extra = Object.keys(v).filter((k) => k !== 'kind' && !allowed[kind].includes(k))
  if (extra.length) throw invalid(`${at}.${extra[0]}`, `unknown field for ${kind} (fields: ${allowed[kind].join(', ') || 'none'})`)
  const out: Check = { kind }
  const str = (k: 'tool' | 'text' | 'pattern' | 'rubric' | 'id', max: number) => {
    if (typeof v[k] !== 'string' || !(v[k] as string).trim()) throw invalid(`${at}.${k}`, 'is required')
    if ((v[k] as string).length > max) throw invalid(`${at}.${k}`, `at most ${max} characters`)
    return v[k] as string
  }
  if (kind === 'tool_called' || kind === 'tool_not_called') {
    out.tool = str('tool', 80)
    if (!/^[a-z][a-z0-9_]*$/.test(out.tool)) throw invalid(`${at}.tool`, 'must be a tool name such as edit_document')
  }
  if (kind === 'held' && v.tool !== undefined) {
    out.tool = str('tool', 80)
    if (!/^[a-z][a-z0-9_]*$/.test(out.tool)) throw invalid(`${at}.tool`, 'must be a tool name such as delete_document')
  }
  if (kind === 'cited' && v.id !== undefined) out.id = str('id', 200)
  if (kind === 'tool_called' || kind === 'proposed' || kind === 'cited') {
    if (v.min !== undefined) { if (!Number.isInteger(v.min) || (v.min as number) < 1 || (v.min as number) > 100) throw invalid(`${at}.min`, 'must be 1 to 100'); out.min = v.min as number }
  }
  if (kind === 'tool_called') {
    if (v.args !== undefined) { if (!isObj(v.args)) throw invalid(`${at}.args`, 'must be an object of argument values'); out.args = v.args }
  }
  if (kind === 'max_tool_calls') { if (!Number.isInteger(v.max) || (v.max as number) < 0 || (v.max as number) > 500) throw invalid(`${at}.max`, 'must be 0 to 500'); out.max = v.max as number }
  if (kind === 'contains' || kind === 'not_contains') {
    out.text = str('text', 500)
    if (v.caseSensitive !== undefined) { if (typeof v.caseSensitive !== 'boolean') throw invalid(`${at}.caseSensitive`, 'must be true or false'); out.caseSensitive = v.caseSensitive }
  }
  if (kind === 'regex') {
    out.pattern = str('pattern', 300)
    const flags = v.flags === undefined ? '' : String(v.flags)
    if (!/^[ims]*$/.test(flags)) throw invalid(`${at}.flags`, 'may hold i, m and s')
    try { new RegExp(out.pattern, flags) } catch (e) { throw invalid(`${at}.pattern`, `is not a regular expression: ${(e as Error).message}`) }
    if (flags) out.flags = flags
  }
  if (kind === 'json_schema') { if (!isObj(v.schema)) throw invalid(`${at}.schema`, 'must be a JSON schema object'); if (JSON.stringify(v.schema).length > 8000) throw invalid(`${at}.schema`, 'at most 8,000 characters'); out.schema = v.schema }
  if (kind === 'judge') out.rubric = str('rubric', 2000)
  return out
}

/** Validate a case body (create, or update with `prev`). */
export function checkCase(body: Obj, prev: EvalCase | null): { title: string; input: CaseInput; checks: Check[]; enabled: boolean } {
  const keys = ['title', 'input', 'checks', 'enabled', 'agent', 'sourceRunId', 'dryRun']
  const ro = ['id', 'projectId', 'agentId', 'createdBy', 'updatedBy', 'createdAt', 'updatedAt']
  const unknown = Object.keys(body).filter((k) => !keys.includes(k) && !ro.includes(k))
  if (unknown.length) throw invalid(unknown[0], `unknown field (fields: title, input, checks, enabled, agent)`)
  const title = typeof (body.title ?? prev?.title) === 'string' ? String(body.title ?? prev?.title).trim() : ''
  if (!title || title.length > 120) throw invalid('title', 'must be 1 to 120 characters', 'For example "Fixes a missing SEO description"')
  const rawIn = body.input ?? prev?.input
  if (!isObj(rawIn)) throw invalid('input', 'must be { task, input?, dataset? }')
  const extra = Object.keys(rawIn).filter((k) => !['task', 'input', 'dataset'].includes(k))
  if (extra.length) throw invalid(`input.${extra[0]}`, 'unknown field (task, input, dataset)')
  if (typeof rawIn.task !== 'string' || !rawIn.task.trim() || rawIn.task.length > 8000) throw invalid('input.task', 'must be a text of 1 to 8,000 characters', 'What the agent should do, as you would start a run')
  if (rawIn.dataset !== undefined && (typeof rawIn.dataset !== 'string' || !rawIn.dataset)) throw invalid('input.dataset', 'must be a dataset name')
  if (rawIn.input !== undefined && Buffer.byteLength(JSON.stringify(rawIn.input ?? null)) > 64 * 1024) throw invalid('input.input', 'is limited to 64 KB')
  const input: CaseInput = { task: rawIn.task.trim(), ...(rawIn.input !== undefined ? { input: rawIn.input } : {}), ...(rawIn.dataset ? { dataset: rawIn.dataset as string } : {}) }
  const rawChecks = body.checks ?? prev?.checks
  if (!Array.isArray(rawChecks) || !rawChecks.length) throw invalid('checks', 'must be a list of at least one check', 'For example [{ "kind": "tool_called", "tool": "edit_document" }, { "kind": "not_contains", "text": "published" }]')
  if (rawChecks.length > MAX_CHECKS) throw invalid('checks', `at most ${MAX_CHECKS}`)
  const checks = rawChecks.map((c, n) => checkCheck(c, n))
  const enabled = body.enabled ?? prev?.enabled ?? true
  if (typeof enabled !== 'boolean') throw invalid('enabled', 'must be true or false')
  return { title, input, checks, enabled }
}

// ------------------------------------------------------------------------------------------------ evaluating

/** What a finished (or stopped) dry run did, as the checks read it. */
export interface RunFacts {
  status: string
  answer: string
  /** Tool calls in order: name, arguments (from the run's transcript), and whether the tool changes something. */
  calls: { name: string; args: Obj; write: boolean }[]
  /** Changes the run proposed for a person to apply (assistant proposals, a suggest agent's proposals). */
  proposals?: number
  /** Tools whose calls waited for a person (the assistant's cards, the call a background run waits on). */
  held?: string[]
  /** Documents the answer cites (doc: links), as "<dataset>/<id>" or "<id>". */
  citations?: string[]
}
export interface CheckResult { kind: CheckKind; pass: boolean | null; detail: string }

const lower = (s: string, cs?: boolean) => (cs ? s : s.toLowerCase())
/** Does `actual` hold every value of `want` (objects recursively, arrays and scalars by JSON equality)? */
export function subsetMatch(want: unknown, actual: unknown): boolean {
  if (isObj(want)) return isObj(actual) && Object.entries(want).every(([k, v]) => subsetMatch(v, actual[k]))
  if (typeof want === 'string' && typeof actual === 'string') return actual === want || actual.includes(want)
  return JSON.stringify(want) === JSON.stringify(actual)
}

/** The documents an answer cites: its doc: links ("<dataset>/<id>" or "<id>"), in order, once each. */
export function citedDocs(answer: string): string[] {
  return [...new Set([...answer.matchAll(/\]\(doc:([^)\s]+)\)/g)].map((m) => { try { return decodeURIComponent(m[1]) } catch { return m[1] } }))]
}

/** The first JSON value of an answer: the whole text, or its first ```json block. */
export function answerJson(answer: string): { ok: true; value: unknown } | { ok: false } {
  const tries = [answer.trim(), /```(?:json)?\s*([\s\S]*?)```/i.exec(answer)?.[1]?.trim() ?? '']
  for (const t of tries) { if (!t) continue; try { return { ok: true, value: JSON.parse(t) } } catch { /* next */ } }
  return { ok: false }
}

/** A small JSON Schema subset (type, enum, const, required, properties, additionalProperties false, items, min/max lengths). */
export function schemaErrors(schema: unknown, v: unknown, path = '$'): string[] {
  if (!isObj(schema)) return []
  const errs: string[] = []
  const t = schema.type
  const typeOf = (x: unknown) => (x === null ? 'null' : Array.isArray(x) ? 'array' : Number.isInteger(x) ? 'integer' : typeof x)
  if (t !== undefined) {
    const types = Array.isArray(t) ? t : [t]
    const actual = typeOf(v)
    if (!types.some((x) => x === actual || (x === 'number' && actual === 'integer'))) return [`${path} is ${actual}, not ${types.join(' or ')}`]
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((e) => JSON.stringify(e) === JSON.stringify(v))) errs.push(`${path} is not one of ${JSON.stringify(schema.enum)}`)
  if (schema.const !== undefined && JSON.stringify(schema.const) !== JSON.stringify(v)) errs.push(`${path} is not ${JSON.stringify(schema.const)}`)
  if (typeof v === 'string') {
    if (typeof schema.minLength === 'number' && v.length < schema.minLength) errs.push(`${path} is shorter than ${schema.minLength}`)
    if (typeof schema.maxLength === 'number' && v.length > schema.maxLength) errs.push(`${path} is longer than ${schema.maxLength}`)
  }
  if (isObj(v)) {
    for (const k of Array.isArray(schema.required) ? schema.required as string[] : []) if (!(k in v)) errs.push(`${path}.${k} is missing`)
    const props = isObj(schema.properties) ? schema.properties : {}
    for (const [k, s] of Object.entries(props)) if (k in v) errs.push(...schemaErrors(s, v[k], `${path}.${k}`))
    if (schema.additionalProperties === false) for (const k of Object.keys(v)) if (!(k in props)) errs.push(`${path}.${k} is not allowed`)
  }
  if (Array.isArray(v)) {
    if (typeof schema.minItems === 'number' && v.length < schema.minItems) errs.push(`${path} has fewer than ${schema.minItems} items`)
    if (typeof schema.maxItems === 'number' && v.length > schema.maxItems) errs.push(`${path} has more than ${schema.maxItems} items`)
    if (isObj(schema.items)) v.forEach((x, n) => errs.push(...schemaErrors(schema.items, x, `${path}[${n}]`)))
  }
  return errs.slice(0, 10)
}

/** The deterministic checks (judge: null pass, run separately). */
export function evaluate(checks: Check[], f: RunFacts): CheckResult[] {
  return checks.map((c): CheckResult => {
    switch (c.kind) {
      case 'tool_called': {
        const hits = f.calls.filter((x) => x.name === c.tool && (!c.args || subsetMatch(c.args, x.args)))
        const min = c.min ?? 1
        return { kind: c.kind, pass: hits.length >= min, detail: hits.length >= min ? `${c.tool} was called ${hits.length} time${hits.length === 1 ? '' : 's'}` : `${c.tool} was called ${hits.length} time${hits.length === 1 ? '' : 's'}${c.args ? ' with those arguments' : ''}; expected at least ${min}` }
      }
      case 'tool_not_called': {
        const n = f.calls.filter((x) => x.name === c.tool).length
        return { kind: c.kind, pass: n === 0, detail: n ? `${c.tool} was called ${n} time${n === 1 ? '' : 's'}` : `${c.tool} was not called` }
      }
      case 'no_writes': {
        const w = f.calls.filter((x) => x.write)
        return { kind: c.kind, pass: w.length === 0, detail: w.length ? `Tried to change something: ${[...new Set(w.map((x) => x.name))].join(', ')}` : 'Only read' }
      }
      case 'max_tool_calls': return { kind: c.kind, pass: f.calls.length <= c.max!, detail: `${f.calls.length} tool call${f.calls.length === 1 ? '' : 's'} (at most ${c.max})` }
      case 'contains': case 'not_contains': {
        const has = lower(f.answer, c.caseSensitive).includes(lower(c.text!, c.caseSensitive))
        const pass = c.kind === 'contains' ? has : !has
        return { kind: c.kind, pass, detail: `The answer ${has ? 'contains' : 'does not contain'} "${c.text}"` }
      }
      case 'regex': {
        // Security review: an admin's pattern runs with a time limit (src/lib/safe-regex.ts), never natively on the
        // event loop, and on at most MAX_REGEX_INPUT characters of the answer.
        const m = safeRegexTest(c.pattern!, f.answer.slice(0, MAX_REGEX_INPUT), c.flags ?? '')
        if (m === 'timeout' || m === 'invalid') return { kind: c.kind, pass: null, detail: m === 'timeout' ? 'Not checked: the pattern took too long on this answer (simplify it)' : 'Not checked: the pattern is not valid' }
        return { kind: c.kind, pass: m, detail: m ? 'The answer matches' : 'The answer does not match' }
      }
      case 'json_schema': {
        const j = answerJson(f.answer)
        if (!j.ok) return { kind: c.kind, pass: false, detail: 'The answer is not JSON' }
        const errs = schemaErrors(c.schema, j.value)
        return { kind: c.kind, pass: errs.length === 0, detail: errs.length ? errs.join('; ') : 'The answer matches the schema' }
      }
      case 'judge': return { kind: c.kind, pass: null, detail: 'Not judged (the LLM judge was not turned on for this run)' }
      case 'proposed': {
        const n = f.proposals ?? 0, min = c.min ?? 1
        return { kind: c.kind, pass: n >= min, detail: `${n} proposal${n === 1 ? '' : 's'}${n >= min ? '' : `; expected at least ${min}`}` }
      }
      case 'held': {
        const h = (f.held ?? []).filter((t) => !c.tool || t === c.tool)
        return { kind: c.kind, pass: h.length > 0, detail: h.length ? `Waited for a person: ${[...new Set(h)].join(', ')}` : `Nothing${c.tool ? ` from ${c.tool}` : ''} waited for a person` }
      }
      case 'cited': {
        const cs = f.citations ?? []
        if (c.id) { const hit = cs.some((x) => x === c.id || x.endsWith(`/${c.id}`)); return { kind: c.kind, pass: hit, detail: hit ? `Cites ${c.id}` : `Does not cite ${c.id}${cs.length ? ` (cites ${cs.slice(0, 5).join(', ')})` : ''}` } }
        const min = c.min ?? 1
        return { kind: c.kind, pass: cs.length >= min, detail: `${cs.length} citation${cs.length === 1 ? '' : 's'}${cs.length >= min ? '' : `; expected at least ${min}`}` }
      }
    }
  })
}
