// Small meta-validation helpers for field type modules: typed settings with precise paths.
import { setting, type AnyField, type MetaIssue } from './registry.ts'
import { distance } from '../../search/text.ts' // TES-686: near misses in schema issues

type Kind = 'string' | 'number' | 'boolean' | 'string[]' | 'object'

const KIND_TEXT: Record<Kind, string> = { string: 'a string', number: 'a number', boolean: 'true or false', 'string[]': 'an array of strings', object: 'an object' }

function is(v: unknown, kind: Kind): boolean {
  switch (kind) {
    case 'string': return typeof v === 'string'
    case 'number': return typeof v === 'number' && Number.isFinite(v)
    case 'boolean': return typeof v === 'boolean'
    case 'string[]': return Array.isArray(v) && v.every((x) => typeof x === 'string')
    case 'object': return typeof v === 'object' && v !== null && !Array.isArray(v)
  }
}

/** Where a setting was written (field level or `options`), for error paths. */
export function settingPath(f: AnyField, key: string, path: string): string {
  return (f as unknown as Record<string, unknown>)[key] !== undefined ? `${path}.${key}` : `${path}.options.${key}`
}

/** Checks that each named setting (if present) has the expected kind. */
export function checkSettings(f: AnyField, path: string, spec: Record<string, Kind>): MetaIssue[] {
  const out: MetaIssue[] = []
  for (const [key, kind] of Object.entries(spec)) {
    const v = setting(f, key)
    if (v !== undefined && !is(v, kind)) out.push({ path: settingPath(f, key, path), message: `${key} must be ${KIND_TEXT[kind]}` })
  }
  return out
}

/** Checks that a setting (if present) is one of `values`. */
export function checkEnum(f: AnyField, path: string, key: string, values: readonly string[]): MetaIssue[] {
  const v = setting(f, key)
  if (v === undefined || values.includes(v as string)) return []
  return [{ path: settingPath(f, key, path), message: `${key} must be one of: ${values.join(', ')}` }]
}

/** `min` / `max` item counts: non-negative integers, min ≤ max. */
export function checkCounts(f: AnyField, path: string): MetaIssue[] {
  const out: MetaIssue[] = []
  for (const k of ['min', 'max']) {
    const v = setting(f, k)
    if (v !== undefined && (typeof v !== 'number' || !Number.isInteger(v) || v < 0)) out.push({ path: settingPath(f, k, path), message: `${k} must be a whole number ≥ 0` })
  }
  const min = setting<number>(f, 'min'), max = setting<number>(f, 'max')
  if (typeof min === 'number' && typeof max === 'number' && min > max) out.push({ path: settingPath(f, 'min', path), message: 'min must not be greater than max' })
  return out
}

/**
 * TES-686: the name a near miss most likely means ("strng" → "string", "Post" → "post"): the same word in other case,
 * else one within two edits (one for short names). Undefined when nothing is close.
 */
export function closestName(word: string, names: Iterable<string>): string | undefined {
  const w = word.toLowerCase()
  let best: { n: string; d: number } | undefined
  for (const n of names) {
    if (n.toLowerCase() === w) return n
    const d = distance(w, n.toLowerCase(), 2)
    if (d <= (n.length <= 4 ? 1 : 2) && (!best || d < best.d)) best = { n, d }
  }
  return best?.n
}

/** TES-686: the hint for a missing or unknown `to`: the closest document type, else the list of them. */
export function targetHint(documentTypes: Set<string>, near?: string): string {
  const list = [...documentTypes].filter((t) => !t.startsWith('separe.'))
  const close = near ? closestName(near, list) : undefined
  if (close) return `Did you mean "${close}"? Use "to": [{ "type": "${close}" }]`
  return list.length ? `Document types of this schema: ${list.slice(0, 20).join(', ')}${list.length > 20 ? ', …' : ''}` : 'Add the document type it points to first'
}

/** `to: [{ type }]` naming document types of the schema. */
export function checkTargets(to: unknown, path: string, documentTypes: Set<string>, required = true): MetaIssue[] {
  if (to === undefined && !required) return []
  if (!Array.isArray(to) || to.length === 0) return [{ path, code: 'reference_missing_to', message: 'Needs "to": [{ "type": "<document type>" }]', hint: targetHint(documentTypes) }]
  const out: MetaIssue[] = []
  to.forEach((t, i) => {
    const name = (t as { type?: unknown })?.type
    if (typeof name !== 'string' || (!documentTypes.has(name) && !name.startsWith('separe.'))) {
      // TES-876: the type may simply not exist yet: create it in the same call, so an agent need not guess the order.
      const create = typeof name === 'string' && name ? `Or create the document type "${name}" in the same call (upsert_type { types: [...] }, PATCH /v1/projects/<project>/schema { types }), or create it first` : ''
      out.push({ path: `${path}[${i}].type`, code: 'unknown_reference_target', message: `"${String(name)}" is not a document type in this schema`, hint: [targetHint(documentTypes, typeof name === 'string' ? name : undefined), create].filter(Boolean).join('. ') })
    }
  })
  return out
}
