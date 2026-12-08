// TES-281: a small JSON Schema check for automation inputs (manual, mcp and incoming triggers) and ai.extract output.
// Covers the keywords those schemas use: type, properties, required, additionalProperties, items, enum, const,
// minimum/maximum, minLength/maxLength, minItems/maxItems, pattern, format (date, date-time, email, uri).
import { isObj } from '../lib/json.ts'
import { safeRegexTest } from '../lib/safe-regex.ts' // TES-463

export interface SchemaIssue { path: string; message: string }

const typeOf = (v: unknown): string => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v)

export function checkJsonSchema(schema: unknown, value: unknown, path = '', out: SchemaIssue[] = [], depth = 0): SchemaIssue[] {
  if (!isObj(schema) || depth > 32 || out.length >= 50) return out
  const s = schema as Record<string, any>
  const at = path || '(root)'
  if (s.type !== undefined) {
    const types: string[] = Array.isArray(s.type) ? s.type : [s.type]
    const t = typeOf(value)
    if (!types.some((x) => x === t || (x === 'number' && t === 'integer'))) { out.push({ path: at, message: `must be ${types.join(' or ')}, got ${t}` }); return out }
  }
  if (Array.isArray(s.enum) && !s.enum.some((e: unknown) => JSON.stringify(e) === JSON.stringify(value))) out.push({ path: at, message: `must be one of ${s.enum.map((e: unknown) => JSON.stringify(e)).join(', ')}` })
  if ('const' in s && JSON.stringify(s.const) !== JSON.stringify(value)) out.push({ path: at, message: `must be ${JSON.stringify(s.const)}` })
  if (typeof value === 'number') {
    if (typeof s.minimum === 'number' && value < s.minimum) out.push({ path: at, message: `must be ≥ ${s.minimum}` })
    if (typeof s.maximum === 'number' && value > s.maximum) out.push({ path: at, message: `must be ≤ ${s.maximum}` })
  }
  if (typeof value === 'string') {
    if (typeof s.minLength === 'number' && value.length < s.minLength) out.push({ path: at, message: `must have at least ${s.minLength} characters` })
    if (typeof s.maxLength === 'number' && value.length > s.maxLength) out.push({ path: at, message: `must have at most ${s.maxLength} characters` })
    if (typeof s.pattern === 'string') { // TES-463: time-limited; an invalid pattern is ignored
      const r = safeRegexTest(s.pattern, value, 'u')
      if (r === 'timeout') out.push({ path: at, message: `regex_timeout: the pattern ${s.pattern} took too long on this value; simplify it` })
      else if (r === false) out.push({ path: at, message: `must match ${s.pattern}` })
    }
    const f = s.format
    if (f === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(value)) out.push({ path: at, message: 'must be a date (YYYY-MM-DD)' })
    if (f === 'date-time' && !Number.isFinite(Date.parse(value))) out.push({ path: at, message: 'must be an ISO date-time' })
    if (f === 'email' && !/^[^\s@]+@[^\s@]+$/.test(value)) out.push({ path: at, message: 'must be an email address' })
    if (f === 'uri' && !/^[a-z][a-z0-9+.-]*:/i.test(value)) out.push({ path: at, message: 'must be a URI' })
  }
  if (Array.isArray(value)) {
    if (typeof s.minItems === 'number' && value.length < s.minItems) out.push({ path: at, message: `must have at least ${s.minItems} items` })
    if (typeof s.maxItems === 'number' && value.length > s.maxItems) out.push({ path: at, message: `must have at most ${s.maxItems} items` })
    if (isObj(s.items)) value.forEach((v, i) => checkJsonSchema(s.items, v, `${path}[${i}]`, out, depth + 1))
  }
  if (isObj(value)) {
    const props = isObj(s.properties) ? s.properties as Record<string, unknown> : {}
    for (const r of Array.isArray(s.required) ? s.required : []) if (value[r] === undefined) out.push({ path: path ? `${path}.${r}` : r, message: 'is required' })
    for (const [k, v] of Object.entries(value)) {
      const p = path ? `${path}.${k}` : k
      if (props[k]) checkJsonSchema(props[k], v, p, out, depth + 1)
      else if (s.additionalProperties === false) out.push({ path: p, message: 'is not allowed' })
      else if (isObj(s.additionalProperties)) checkJsonSchema(s.additionalProperties, v, p, out, depth + 1)
    }
  }
  return out
}
