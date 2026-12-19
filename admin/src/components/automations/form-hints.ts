// TES-857: the form of a plugin step that does not describe its fields. Built-in steps carry form hints in their schema
// (`title`, "x-ui", "x-advanced", "x-labels", "x-multiline"; src/automations/definition/registry.ts); a plugin may add
// the same (docs/reference/plugin-api/routes-and-tools.md#forms-for-plugin-steps). Where it does not, this fills in what
// the schema allows, and never replaces a hint the plugin gave:
//  - labels from the keys, with the usual acronyms ("webhookUrl" → "Webhook URL");
//  - controls by meaning: a document id, document types, a language, a time zone, a dataset, a date and time, long text;
//  - `oneOf` / `anyOf` lists of `const` values (with titles) as a choice;
//  - `const` and `readOnly` fields hidden (nothing to fill in);
//  - an example value from the schema's `examples` as a field's placeholder;
//  - with more than four fields, the optional ones that have a default under "More options".
// It also gives a plugin step a sentence for people when it has no `summary`: the first sentence of its description.
// Pure (no React), so test/automations-form-hints.test.ts runs it under plain Node.
import { sentenceCase } from '../../lib/labels.ts' // relative: test/ imports this file under Node

export interface HintSchema {
  type?: string | string[]; title?: string; description?: string; enum?: unknown[]; const?: unknown; default?: unknown; format?: string; maxLength?: number
  readOnly?: boolean; properties?: Record<string, HintSchema>; required?: string[]; items?: HintSchema; oneOf?: HintSchema[]; anyOf?: HintSchema[]
  additionalProperties?: boolean | HintSchema; examples?: unknown[]
  'x-ui'?: string; 'x-advanced'?: boolean; 'x-labels'?: Record<string, string>; 'x-multiline'?: boolean; 'x-secret'?: boolean; 'x-expr-only'?: boolean; 'x-literal'?: boolean
  [k: string]: unknown
}

const ACRONYMS = new Set(['url', 'uri', 'id', 'ids', 'api', 'html', 'json', 'http', 'https', 'seo', 'sms', 'cc', 'bcc', 'ip', 'uuid', 'csv', 'pdf', 'cta', 'ai', 'utm', 'smtp', 'sku', 'vat'])
/** A key as a label: sentence case, with acronyms in capitals ("webhookUrl" → "Webhook URL", "apiKey" → "API key"). */
export function keyLabel(key: string): string {
  return sentenceCase(key).split(' ').map((w) => (ACRONYMS.has(w.toLowerCase()) ? (w.toLowerCase() === 'ids' ? 'IDs' : w.toUpperCase()) : w)).join(' ')
}

const typeOf = (s: HintSchema) => (Array.isArray(s.type) ? s.type.find((t) => t !== 'null') : s.type)
const LONG_TEXT = /^(text|message|body|content|prompt|description|html|markdown|notes?|comment|summary|instructions)$|(Body|Text|Message|Prompt|Html|Markdown)$/
const DOC_ID = /^(documentId|docId|document)$|DocumentId$/
const DOC_TYPE = /^(documentType|docType)$/
const DOC_TYPES = /^(documentTypes|docTypes)$/
const LOCALE = /^(locale|language|lang)$/
const LOCALES = /^(locales|languages|langs)$/
const TIMEZONE = /^(timezone|timeZone|tz)$/
/** Optional fields with a default go under "More options" only when there are more than this many fields. */
const MANY_FIELDS = 4

/** The `const` options of a oneOf / anyOf list ({ const, title }), or null when it is not one. */
function constOptions(list: HintSchema[] | undefined): { values: unknown[]; labels: Record<string, string> } | null {
  if (!list?.length || !list.every((o) => o && typeof o === 'object' && 'const' in o && (o.const === null || ['string', 'number', 'boolean'].includes(typeof o.const)))) return null
  const labels: Record<string, string> = {}
  for (const o of list) if (typeof o.title === 'string' && o.title.trim()) labels[String(o.const)] = o.title
  return { values: list.map((o) => o.const), labels }
}

/** One field with the hints its key and schema allow (the plugin's own hints win). */
export function fieldHints(key: string, s: HintSchema, example?: unknown): HintSchema {
  if (!s || typeof s !== 'object') return s
  const out: HintSchema = { ...s }
  if (!out.title) out.title = keyLabel(key)
  if (out['x-ui']) return withNested(out)
  if ('const' in s || s.readOnly === true) { out['x-ui'] = 'hidden'; return out }
  const opts = constOptions(s.oneOf) ?? constOptions(s.anyOf)
  if (opts && !s.enum) {
    out.enum = opts.values
    if (Object.keys(opts.labels).length) out['x-labels'] = { ...opts.labels, ...s['x-labels'] }
    delete out.oneOf; delete out.anyOf
    if (!out.type) out.type = typeof opts.values.find((v) => v !== null) === 'number' ? 'number' : 'string'
  }
  const t = typeOf(out)
  const plain = !out.enum && !out['x-secret'] && !out['x-expr-only']
  if (t === 'string' && plain) {
    if (out.format === 'date-time') out['x-ui'] = 'datetime'
    else if (DOC_ID.test(key) && !out.format) out['x-ui'] = 'document'
    else if (DOC_TYPE.test(key)) out['x-ui'] = 'type'
    else if (LOCALE.test(key)) out['x-ui'] = 'locale'
    else if (TIMEZONE.test(key)) out['x-ui'] = 'timezone'
    else if (key === 'dataset') out['x-ui'] = 'dataset'
    else if (!out.format && out['x-multiline'] === undefined && (out.maxLength === undefined || out.maxLength >= 500) && LONG_TEXT.test(key)) out['x-multiline'] = true
  }
  if (t === 'array' && plain && out.items && typeOf(out.items) === 'string' && !out.items.enum) {
    if (DOC_TYPES.test(key)) out['x-ui'] = 'types'
    else if (LOCALES.test(key)) out['x-ui'] = 'locales'
  }
  if (example !== undefined && out.examples === undefined && isPlainExample(example)) out.examples = [example]
  return withNested(out)
}

/** A literal example value (not an expression, a secret or a placeholder) is a fair placeholder. */
const isPlainExample = (v: unknown) => (typeof v === 'string' && !v.includes('{{') && v.length <= 120) || typeof v === 'number'

/** Hints for the fields of a nested object, and of the objects in a list. */
function withNested(s: HintSchema): HintSchema {
  const t = typeOf(s)
  if (t === 'object' && s.properties) return { ...s, properties: hintProperties(s.properties, s.required, undefined, false) }
  if (t === 'array' && s.items && typeof s.items === 'object' && s.items.properties) return { ...s, items: { ...s.items, properties: hintProperties(s.items.properties, s.items.required, undefined, false) } }
  return s
}

function hintProperties(props: Record<string, HintSchema>, required: string[] | undefined, example: Record<string, unknown> | undefined, top: boolean): Record<string, HintSchema> {
  const out: Record<string, HintSchema> = {}
  for (const [k, v] of Object.entries(props)) out[k] = fieldHints(k, v, example?.[k])
  // Many fields, none marked by the plugin: the optional ones that work as they are (they have a default) wait under More options.
  const req = new Set(required ?? [])
  const visible = Object.entries(out).filter(([, v]) => v['x-ui'] !== 'hidden')
  if (top && visible.length > MANY_FIELDS && !Object.values(props).some((v) => v && v['x-advanced'] !== undefined)) {
    const tweaks = visible.filter(([k, v]) => !req.has(k) && v.default !== undefined).map(([k]) => k)
    if (tweaks.length && tweaks.length < visible.length) for (const k of tweaks) out[k] = { ...out[k], 'x-advanced': true }
  }
  return out
}

/** A plugin step's `with` schema with form hints filled in where the plugin gave none. */
export function pluginFormSchema<T extends object>(input: T): T {
  const schema = input as HintSchema
  if (!schema || typeof schema !== 'object' || !schema.properties) return input
  const example = Array.isArray(schema.examples) && schema.examples[0] && typeof schema.examples[0] === 'object' ? schema.examples[0] as Record<string, unknown> : undefined
  return { ...schema, properties: hintProperties(schema.properties, schema.required, example, true) } as T
}

/**
 * A step type in one sentence for people: its `summary`, else (a plugin step) the first sentence of its description,
 * without the "(plugin: …)" the server appends and without a sentence of JSON.
 */
export function stepSummary(meta: { summary?: string; description?: string } | undefined): string | undefined {
  if (!meta) return undefined
  if (meta.summary?.trim()) return meta.summary.trim()
  const d = (meta.description ?? '').replace(/\s*\(plugin: [^)]*\)\s*$/, '').trim()
  if (!d) return undefined
  const first = d.match(/^.+?[.!?](?=\s|$)/)?.[0] ?? d
  return /[{}$`]/.test(first) ? undefined : first
}
