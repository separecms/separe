// TES-857: a run's values (a step's input and output, the trigger's data and input) in words for people: labelled rows
// instead of a JSON tree. The labels come from the step or trigger type's schema (`title`, "x-labels" for enum values),
// else from the key ("publishedAt" → "Published at", "linkUrl" → "Link URL"). Documents become links with their titles, dates and links read as
// such, secrets as their names, long text is collapsed by the view, and nested values are indented rows. The view
// (ValueView.tsx) keeps a JSON tab for developers; agents read the same values as JSON over MCP and HTTP, unchanged.
// Pure (no React, no network), so test/automations-value-rows.test.ts runs it under plain Node.
import { keyLabel } from './form-hints.ts' // relative: test/ imports this file under Node

export interface ValueSchema {
  type?: string | string[]; title?: string; description?: string; format?: string; enum?: unknown[]
  properties?: Record<string, ValueSchema>; items?: ValueSchema; additionalProperties?: boolean | ValueSchema; anyOf?: ValueSchema[]; oneOf?: ValueSchema[]
  'x-ui'?: string; 'x-labels'?: Record<string, string>
}

/** What a value is, for the view. */
export type Shown =
  | { kind: 'empty' }
  | { kind: 'bool'; value: boolean }
  | { kind: 'number'; value: number }
  | { kind: 'text'; value: string; long: boolean; raw?: string }
  | { kind: 'date'; value: string }
  | { kind: 'url'; value: string }
  | { kind: 'secret'; name: string }
  /** A document: a whole one (`fields`), or an id or reference whose title the view looks up (`fields` absent). */
  | { kind: 'document'; id: string; type?: string; title?: string; fields?: Row[]; restricted?: boolean }
  /** Who did something (a trigger's `actor`): a person's id, shown by name (the view looks it up), or an agent or token label. */
  | { kind: 'person'; id: string; label?: string; agent?: string }
  /** A list of short values (shown side by side). */
  | { kind: 'list'; items: Shown[]; more: number }
  /** An object: its rows, indented. */
  | { kind: 'group'; rows: Row[] }
  /** A list of objects or documents, one block each. */
  | { kind: 'items'; items: Shown[]; more: number }
  /** Too deep to show as rows: compact JSON. */
  | { kind: 'json'; value: unknown }

export interface Row { key: string; label: string; shown: Shown }

/** Items of a list shown before "and N more". */
export const LIST_LIMIT = 50
/** Nesting shown as rows; deeper values are compact JSON. */
const MAX_DEPTH = 5
/** Text longer than this, or with a line break, starts collapsed. */
export const LONG_TEXT = 160

const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/
const URL_RE = /^https?:\/\/[^\s]+$/
const SECRET = /^\[secret:([A-Za-z0-9_]+)\]$/
/** Fields that hold a document's title, in order (as lib/preview.ts TITLE_FIELDS). */
const TITLE_FIELDS = ['title', 'name', 'label', 'heading', 'siteName', 'headline']
/** Keys that hold a document id wherever they appear. */
const DOC_ID_KEYS = new Set(['documentId', 'docId'])
/** System fields of a document that the rows leave out (the link shows the id and type). */
const DOC_SYSTEM = new Set(['_id', '_type', '_rev', '_redacted'])

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** The schema of an object's key: its property, its additionalProperties, or the first anyOf/oneOf branch that has it. */
function propSchema(schema: ValueSchema | undefined, key: string): ValueSchema | undefined {
  if (!schema) return undefined
  if (schema.properties?.[key]) return schema.properties[key]
  for (const alt of [...(schema.anyOf ?? []), ...(schema.oneOf ?? [])]) { const s = propSchema(alt, key); if (s) return s }
  return typeof schema.additionalProperties === 'object' ? schema.additionalProperties : undefined
}
const itemSchema = (schema: ValueSchema | undefined): ValueSchema | undefined =>
  schema?.items ?? [...(schema?.anyOf ?? []), ...(schema?.oneOf ?? [])].find((s) => s.items)?.items

/** The label of a key: the schema's title, else the key in sentence case. */
export const labelOf = (key: string, schema?: ValueSchema): string => schema?.title?.trim() || keyLabel(key) || key

/** A localized value ({ en: "…", de: "…" }) or a plain string, as text. */
function textOf(v: unknown): string | undefined {
  if (typeof v === 'string') return v.trim() ? v : undefined
  if (isObj(v)) for (const x of Object.values(v)) if (typeof x === 'string' && x.trim()) return x
  return undefined
}
/** Portable Text (blocks) as plain text, paragraphs on their own lines. */
function blocksText(v: unknown[]): string | null {
  if (!v.length || !v.every((b) => isObj(b) && typeof b._type === 'string')) return null
  if (!v.some((b) => (b as { _type: string })._type === 'block')) return null
  return v.filter((b) => (b as { _type: string })._type === 'block')
    .map((b) => (((b as { children?: unknown }).children as { text?: unknown }[] | undefined) ?? []).map((s) => (typeof s?.text === 'string' ? s.text : '')).join(''))
    .join('\n\n')
}
const isDocument = (v: Record<string, unknown>) => typeof v._id === 'string' && typeof v._type === 'string' && v._type !== 'reference' && v._type !== 'block'
const isReference = (v: Record<string, unknown>) => typeof v._ref === 'string' && (v._type === 'reference' || v._type === undefined)
/** A string field the schema names a document id. */
const docIdField = (key: string | undefined, schema?: ValueSchema) =>
  schema?.['x-ui'] === 'document' || (!!key && DOC_ID_KEYS.has(key)) || /^document id\b/i.test(schema?.description ?? '') || /^document id$/i.test(schema?.title ?? '')
/** An actor (`{ id: "usr_…", kind?, label?, agent? }`) as a person: shown by name, not as rows of ids. */
function personOf(v: Record<string, unknown>): Shown | null {
  const id = typeof v.id === 'string' ? v.id : ''
  if (!/^usr_[A-Za-z0-9]+$/.test(id) || !Object.keys(v).every((k) => ['id', 'kind', 'label', 'agent', 'automation'].includes(k))) return null
  if (v.kind !== undefined && v.kind !== 'user') return null
  return { kind: 'person', id, ...(typeof v.label === 'string' && v.label ? { label: v.label } : {}), ...(typeof v.agent === 'string' && v.agent ? { agent: v.agent } : {}) }
}

const isShort = (s: Shown) => s.kind === 'person' || s.kind === 'empty' || s.kind === 'bool' || s.kind === 'number' || s.kind === 'date' || s.kind === 'secret' || (s.kind === 'text' && !s.long) || s.kind === 'document' && !s.fields

/** What a value is, for the view. `key` is its key in the parent object (it can say "a document id"). */
export function describeValue(value: unknown, schema?: ValueSchema, key?: string, depth = 0): Shown {
  if (value === undefined || value === null || value === '') return { kind: 'empty' }
  if (typeof value === 'boolean') return { kind: 'bool', value }
  if (typeof value === 'number') return { kind: 'number', value }
  if (typeof value === 'string') {
    const secret = SECRET.exec(value)
    if (secret) return { kind: 'secret', name: secret[1] }
    const word = schema?.['x-labels']?.[value]
    if (word) return { kind: 'text', value: word, long: false, raw: value }
    if (docIdField(key, schema) && /^[A-Za-z0-9._-]{1,200}$/.test(value) && !value.includes(' ')) return { kind: 'document', id: value.replace(/^drafts\./, '') }
    if (ISO_DATE.test(value) && !Number.isNaN(Date.parse(value))) return { kind: 'date', value }
    if (URL_RE.test(value)) return { kind: 'url', value }
    return { kind: 'text', value, long: value.length > LONG_TEXT || value.includes('\n') }
  }
  if (depth >= MAX_DEPTH) return { kind: 'json', value }
  if (Array.isArray(value)) {
    if (!value.length) return { kind: 'empty' }
    const text = blocksText(value)
    if (text !== null) return { kind: 'text', value: text, long: text.length > LONG_TEXT || text.includes('\n') }
    const s = itemSchema(schema)
    const shown = value.slice(0, LIST_LIMIT).map((v) => describeValue(v, s, undefined, depth + 1))
    const more = Math.max(0, value.length - LIST_LIMIT)
    return shown.every(isShort) ? { kind: 'list', items: shown, more } : { kind: 'items', items: shown, more }
  }
  if (isObj(value)) {
    const person = personOf(value)
    if (person) return person
    if (isReference(value)) return { kind: 'document', id: String(value._ref).replace(/^drafts\./, '') }
    if (isDocument(value)) {
      const id = String(value._id).replace(/^drafts\./, '')
      if (value._redacted === true) return { kind: 'document', id, type: String(value._type), restricted: true, fields: [] }
      const title = TITLE_FIELDS.map((f) => textOf(value[f])).find(Boolean)
      return { kind: 'document', id, type: String(value._type), title, fields: rowsOf(value, schema, depth + 1, DOC_SYSTEM) }
    }
    const keys = Object.keys(value)
    if (!keys.length) return { kind: 'empty' }
    return { kind: 'group', rows: rowsOf(value, schema, depth + 1) }
  }
  return { kind: 'text', value: String(value), long: false }
}

/** The rows of an object: each key with its label and what its value is. */
export function rowsOf(value: Record<string, unknown>, schema?: ValueSchema, depth = 0, skip?: Set<string>): Row[] {
  return Object.entries(value).filter(([k]) => !skip?.has(k)).map(([k, v]) => {
    const s = propSchema(schema, k)
    return { key: k, label: labelOf(k, s), shown: describeValue(v, s, k, depth) }
  })
}

/** A value as rows when it is an object, else one unlabelled value (the view's top level). */
export function describeTop(value: unknown, schema?: ValueSchema, skip?: string[]): { rows: Row[] } | { shown: Shown } {
  if (isObj(value) && !isDocument(value) && !isReference(value) && Object.keys(value).length) return { rows: rowsOf(value, schema, 0, skip?.length ? new Set(skip) : undefined) }
  return { shown: describeValue(value, schema) }
}

/** Keys a document carries for the system, never a change a person made. */
const SYSTEM_KEYS = new Set(['_id', '_type', '_rev', '_createdAt', '_updatedAt', '_redacted'])
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** One field of a document that a change touched: its value before and after (undefined when it was not set). */
export interface FieldChange { key: string; before: unknown; after: unknown }

/**
 * TES-857: what a content change changed, field by field, from the trigger's `before` and `after` documents (a run's
 * page shows it instead of two copies of the document). Null when neither side is a document; system keys are left out.
 */
export function changedFields(before: unknown, after: unknown): FieldChange[] | null {
  if (!isObj(before) && !isObj(after)) return null
  const b = isObj(before) ? before : {}
  const a = isObj(after) ? after : {}
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => !SYSTEM_KEYS.has(k))
  return keys.filter((k) => !same(b[k], a[k])).map((k) => ({ key: k, before: b[k], after: a[k] }))
}

/**
 * TES-857: a run's duration bar: where a step starts in the run and how long it takes, as percentages of the run
 * (a sliver at least, so a step of 0 ms still shows). Null without the times or for a run of no length.
 */
export function spanOf(step: { startedAt?: string; finishedAt?: string; durationMs?: number }, runStart: number, runTotal: number): { left: number; width: number } | null {
  if (!step.startedAt || !(runTotal > 0)) return null
  const start = Date.parse(step.startedAt) - runStart
  const ms = step.durationMs ?? (step.finishedAt ? Date.parse(step.finishedAt) - Date.parse(step.startedAt) : runTotal - start)
  const clamp = (n: number) => Math.min(100, Math.max(0, n))
  const left = clamp((start / runTotal) * 100)
  return { left, width: Math.max(1.5, Math.min(100 - left, (Math.max(0, ms) / runTotal) * 100)) }
}
