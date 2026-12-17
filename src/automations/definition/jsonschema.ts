// TES-281 (WS-M): a small JSON Schema 2020-12 validator for the subset the automation registry uses, with no
// dependencies. It checks step `with` blocks, trigger objects and run inputs (manual/incoming/mcp `input` schemas).
//
// Supported keywords: type, enum, const, properties, required, additionalProperties (boolean or schema),
// patternProperties, items, minItems, maxItems, uniqueItems, minLength, maxLength, pattern, format (date-time, date,
// email, uri, duration), minimum, maximum, exclusiveMinimum, exclusiveMaximum, anyOf, oneOf, allOf, not, $ref (local
// "#/$defs/…"), $defs. Unknown keywords (title, description, examples, default, x-*) are ignored.
//
// Automation extensions (only when `opts.values` is set): wherever the schema accepts a value, `{ "expr": "<GROQ>" }`
// is accepted too (unless the node says "x-literal": true; "x-expr-only": true accepts only expressions), and
// `{ "secret": "NAME" }` where the node says "x-secret": true. Expressions are evaluated at run time, so their result is not checked here.
import { EMAIL } from '../../lib/names.ts'
import { hasPlaceholders } from './values.ts'

export type JsonSchema = Record<string, unknown>
export interface SchemaIssue { path: string; code: string; message: string; hint?: string }
interface SchemaOptions {
  /** Accept Expr and SecretRef values (step `with` blocks). */
  values?: boolean
  /** TES-857: inside an "x-literal" list or object: its items take fixed values too. */
  literal?: boolean
  /** Root schema for $ref resolution (defaults to the schema itself). */
  root?: JsonSchema
  /** Stop after this many issues (default 50). */
  maxIssues?: number
}

export const isExpr = (v: unknown): v is { expr: string } =>
  !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 1 && typeof (v as { expr?: unknown }).expr === 'string'
export const isSecretRef = (v: unknown): v is { secret: string } =>
  !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 1 && typeof (v as { secret?: unknown }).secret === 'string'

const typeOf = (v: unknown): string => v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v
const fits = (v: unknown, t: string) => { const a = typeOf(v); return a === t || (t === 'number' && a === 'integer') }
const join = (base: string, key: string | number) => typeof key === 'number' ? `${base}[${key}]` : base ? `${base}.${key}` : key

const DURATION = /^-?P(?!$)(\d+Y)?(\d+M)?(\d+W)?(\d+D)?(T(?=\d)(\d+H)?(\d+M)?(\d+(\.\d+)?S)?)?$/
const FORMATS: Record<string, (s: string) => boolean> = {
  'date-time': (s) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(s) && !Number.isNaN(Date.parse(s)),
  date: (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)),
  email: (s) => s.length <= 254 && EMAIL.test(s),
  uri: (s) => { try { return !!new URL(s).protocol } catch { return false } },
  duration: (s) => DURATION.test(s),
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b || Array.isArray(a) !== Array.isArray(b)) return false
  const ka = Object.keys(a), kb = Object.keys(b)
  return ka.length === kb.length && ka.every((k) => deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
}

function resolveRef(ref: string, root: JsonSchema): JsonSchema {
  if (!ref.startsWith('#/')) throw new Error(`Only local $ref is supported: ${ref}`)
  let cur: unknown = root
  for (const part of ref.slice(2).split('/')) cur = (cur as Record<string, unknown>)?.[part.replace(/~1/g, '/').replace(/~0/g, '~')]
  if (!cur || typeof cur !== 'object') throw new Error(`Unresolved $ref ${ref}`)
  return cur as JsonSchema
}

/** Validate `value` against `schema`. Returns an empty list when it is valid. */
export function validateSchema(value: unknown, schema: JsonSchema, path = '', opts: SchemaOptions = {}): SchemaIssue[] {
  const out: SchemaIssue[] = []
  const root = opts.root ?? schema
  const max = opts.maxIssues ?? 50
  check(value, schema, path, out, root, opts, max, 0)
  return out
}

/** 0.121: the field's own description as the hint of a type or value error (what the field is for and takes). */
const about = (s: JsonSchema | undefined): { hint?: string } => (s && typeof s.description === 'string' && s.description ? { hint: s.description } : {})

function check(v: unknown, s: JsonSchema, path: string, out: SchemaIssue[], root: JsonSchema, opts: SchemaOptions, max: number, depth: number): void {
  if (out.length >= max) return
  if (depth > 64) { out.push({ path, code: 'invalid_value', message: 'Value is nested too deeply' }); return }
  if (s === true as unknown) return
  if (s === false as unknown) { out.push({ path, code: 'unknown_field', message: `${path || 'value'} is not allowed here` }); return }
  if (typeof s.$ref === 'string') return check(v, resolveRef(s.$ref, root), path, out, root, opts, max, depth + 1)
  if (opts.values && s['x-literal'] === true && !opts.literal) opts = { ...opts, literal: true }
  if (opts.values) {
    if (isExpr(v)) {
      if (s['x-literal'] === true) out.push({ path, code: 'expr_not_allowed', message: `${path} takes a literal value, not an expression`, hint: 'Write the value itself; expressions are not evaluated in this field' })
      return
    }
    if (s['x-expr-only'] === true && !isSecretRef(v)) {
      out.push({ path, code: 'expr_required', message: `${path} must be an expression: { "expr": "<GROQ>" }`, hint: 'Wrap the value: { "expr": "…" }' })
      return
    }
    // TES-857: text with {{ … }} placeholders is resolved at run time, like an expression.
    if (typeof v === 'string' && hasPlaceholders(v)) {
      if (s['x-literal'] === true || opts.literal) out.push({ path, code: 'value_not_allowed', message: `${path} takes a fixed value; values from the trigger or earlier steps ({{ … }}) are not filled in here`, hint: 'Write the value itself' })
      return
    }
    if (isSecretRef(v)) {
      if (s['x-secret'] !== true) out.push({ path, code: 'secret_not_allowed', message: `${path} cannot hold a secret`, hint: 'Secrets are allowed only in fields marked "accepts secrets" (URLs, headers, signing keys); list_automation_step_types shows them' })
      return
    }
  }
  if (s.type !== undefined) {
    const types = Array.isArray(s.type) ? s.type as string[] : [s.type as string]
    if (!types.some((t) => fits(v, t))) {
      out.push({ path, code: 'invalid_type', message: `${path || 'value'} must be ${types.join(' or ')}, got ${typeOf(v)}`, ...about(s) })
      return
    }
  }
  if (s.const !== undefined && !deepEqual(v, s.const)) out.push({ path, code: 'invalid_value', message: `${path || 'value'} must be ${JSON.stringify(s.const)}`, ...about(s) })
  if (Array.isArray(s.enum) && !s.enum.some((e) => deepEqual(e, v))) out.push({ path, code: 'invalid_value', message: `${path || 'value'} must be one of ${s.enum.map((e) => JSON.stringify(e)).join(', ')}, got ${JSON.stringify(v)?.slice(0, 80)}`, ...about(s) })
  if (typeof v === 'string') {
    if (typeof s.minLength === 'number' && v.length < s.minLength) out.push({ path, code: 'invalid_value', message: s.minLength === 1 ? `${path} must not be empty` : `${path} must be at least ${s.minLength} characters` })
    if (typeof s.maxLength === 'number' && v.length > s.maxLength) out.push({ path, code: 'invalid_value', message: `${path} must be at most ${s.maxLength} characters` })
    if (typeof s.pattern === 'string' && !new RegExp(s.pattern, 'u').test(v)) out.push({ path, code: 'invalid_value', message: `${path} does not match ${s.pattern}` })
    if (typeof s.format === 'string' && FORMATS[s.format] && !FORMATS[s.format](v)) out.push({ path, code: 'invalid_value', message: `${path} must be a valid ${s.format}${s.format === 'duration' ? ' (ISO 8601, e.g. PT2H, P1D, -P1D)' : ''}` })
  }
  if (typeof v === 'number') {
    if (typeof s.minimum === 'number' && v < s.minimum) out.push({ path, code: 'invalid_value', message: `${path} must be ≥ ${s.minimum}` })
    if (typeof s.maximum === 'number' && v > s.maximum) out.push({ path, code: 'invalid_value', message: `${path} must be ≤ ${s.maximum}` })
    if (typeof s.exclusiveMinimum === 'number' && v <= s.exclusiveMinimum) out.push({ path, code: 'invalid_value', message: `${path} must be > ${s.exclusiveMinimum}` })
    if (typeof s.exclusiveMaximum === 'number' && v >= s.exclusiveMaximum) out.push({ path, code: 'invalid_value', message: `${path} must be < ${s.exclusiveMaximum}` })
  }
  if (Array.isArray(v)) {
    if (typeof s.minItems === 'number' && v.length < s.minItems) out.push({ path, code: 'invalid_value', message: `${path} needs at least ${s.minItems} item${s.minItems === 1 ? '' : 's'}` })
    if (typeof s.maxItems === 'number' && v.length > s.maxItems) out.push({ path, code: 'invalid_value', message: `${path} allows at most ${s.maxItems} items` })
    if (s.uniqueItems === true && new Set(v.map((x) => JSON.stringify(x))).size !== v.length) out.push({ path, code: 'invalid_value', message: `${path} must not repeat items` })
    if (s.items && typeof s.items === 'object') v.forEach((x, i) => check(x, s.items as JsonSchema, join(path, i), out, root, opts, max, depth + 1))
  }
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const o = v as Record<string, unknown>
    const n = Object.keys(o).filter((k) => o[k] !== undefined).length
    if (typeof s.minProperties === 'number' && n < s.minProperties) out.push({ path, code: s.minProperties === 1 ? 'missing_field' : 'invalid_value', message: `${path || 'value'} needs at least ${s.minProperties} field${s.minProperties === 1 ? '' : 's'}`, hint: Object.keys((s.properties ?? {}) as object).length ? `Fields: ${Object.keys(s.properties as object).join(', ')}` : undefined })
    if (typeof s.maxProperties === 'number' && n > s.maxProperties) out.push({ path, code: 'invalid_value', message: `${path || 'value'} allows at most ${s.maxProperties} field${s.maxProperties === 1 ? '' : 's'}`, hint: s.maxProperties === 1 ? `Give exactly one of: ${Object.keys((s.properties ?? {}) as object).join(', ')}` : undefined })
    if (s.propertyNames && typeof s.propertyNames === 'object') for (const k of Object.keys(o)) check(k, s.propertyNames as JsonSchema, join(path, k), out, root, { ...opts, values: false }, max, depth + 1)
    const props = (s.properties ?? {}) as Record<string, JsonSchema>
    for (const r of (s.required ?? []) as string[]) if (o[r] === undefined) out.push({ path: join(path, r), code: 'missing_field', message: `${join(path, r)} is required` })
    const pattern = s.patternProperties as Record<string, JsonSchema> | undefined
    for (const [k, x] of Object.entries(o)) {
      if (x === undefined) continue
      if (props[k]) { check(x, props[k], join(path, k), out, root, opts, max, depth + 1); continue }
      const pp = pattern && Object.entries(pattern).find(([re]) => new RegExp(re, 'u').test(k))
      if (pp) { check(x, pp[1], join(path, k), out, root, opts, max, depth + 1); continue }
      if (s.additionalProperties === false) {
        const known = Object.keys(props)
        out.push({ path: join(path, k), code: 'unknown_field', message: `${join(path, k)} is not a known field`, hint: known.length ? `Known fields: ${known.join(', ')}` : undefined })
      } else if (s.additionalProperties && typeof s.additionalProperties === 'object') check(x, s.additionalProperties as JsonSchema, join(path, k), out, root, opts, max, depth + 1)
    }
  }
  if (Array.isArray(s.allOf)) for (const sub of s.allOf as JsonSchema[]) check(v, sub, path, out, root, opts, max, depth + 1)
  if (Array.isArray(s.anyOf) || Array.isArray(s.oneOf)) {
    const alts = (s.anyOf ?? s.oneOf) as JsonSchema[]
    const results = alts.map((sub) => { const o: SchemaIssue[] = []; check(v, sub, path, o, root, opts, max, depth + 1); return o })
    const passing = results.filter((r) => !r.length).length
    if (Array.isArray(s.anyOf) ? passing === 0 : passing !== 1) {
      if (passing > 1) out.push({ path, code: 'invalid_value', message: `${path || 'value'} matches more than one alternative` })
      else {
        // Report the alternative that came closest (fewest issues), so the message is about the likely intent.
        const best = results.reduce((a, b) => (b.length < a.length ? b : a))
        if (best.length && best.length <= 3) out.push(...best)
        else out.push({ path, code: 'invalid_value', message: `${path || 'value'} does not match any allowed shape` })
      }
    }
  }
  if (s.not && typeof s.not === 'object') {
    const o: SchemaIssue[] = []
    check(v, s.not as JsonSchema, path, o, root, opts, max, depth + 1)
    if (!o.length) out.push({ path, code: 'invalid_value', message: `${path || 'value'} is not allowed` })
  }
}
