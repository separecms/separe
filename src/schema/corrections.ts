// TES-567: the corrections and updates log of a document type, a type option like the featured image.
//   options: { corrections: true }                adds a built-in array field `corrections` of `correction` items
//   options: { corrections: { field: "log" } }    the same, under another field name
// An item is `{ _key, _type: "correction", date (datetime), kind ("correction" | "update" | "clarification"), text }`,
// newest first. The field is ordinary content: stored on the document, versioned, readable in GROQ and by websites. It
// keeps one log per document: a document-level translation has its own (translate mode "ignore": a new translation
// starts with none, translation sync and translation jobs leave it alone); in a type with field-level translation the
// log is shared by every language, like the type's other built-in fields (the featured image, the publishing dates).
// The expanded schema (src/taxonomy/expand.ts calls expandCorrections) carries the built-in field and the option in its
// normalized form `{ field }`, so the Studio, the SEO and GEO plugins, typegen and the digest read one shape.
// Writes: the action `addCorrection` (src/content/actions.ts; HTTP separe.action.document.correction, MCP add_correction).
// The Studio asks "What changed?" when a published document of the type is published again. Docs:
// docs/guides/drafts-and-publishing.md#corrections-and-updates, docs/reference/schema/types.md#corrections.
import type { FieldDef, TypeDef } from './types.ts'
import type { MetaIssue } from './fields/index.ts'
import { isObj } from '../lib/json.ts'
import { FIELD_NAME } from '../lib/names.ts'
import { newKey } from '../lib/ids.ts'
import { SepareError } from '../lib/errors.ts'

/** The name of the built-in field `options.corrections: true` adds. */
export const CORRECTIONS_FIELD = 'corrections'
/** The `_type` of an item. */
export const CORRECTION_TYPE = 'correction'
/** The kinds of an item: a factual error fixed, new information added, or wording made clearer. */
export const CORRECTION_KINDS = ['correction', 'update', 'clarification'] as const
export type CorrectionKind = (typeof CORRECTION_KINDS)[number]
/** The longest note, in characters: a note says what changed in a sentence or two. */
export const CORRECTION_TEXT_MAX = 500

export interface Correction { _key: string; _type: typeof CORRECTION_TYPE; date: string; kind: CorrectionKind; text: string }

const isForm = (t: { form?: unknown }) => t.form !== undefined && t.form !== null && t.form !== false

/** The option in one shape (null when off or not a document type): the name of the built-in field. */
export function correctionsOption(t: Pick<TypeDef, 'type' | 'options'> | undefined): { field: string } | null {
  const o = isObj(t?.options) ? t!.options!.corrections : undefined
  if (t?.type !== 'document' || isForm(t as { form?: unknown }) || o === undefined || o === false || o === null) return null
  if (o === true) return { field: CORRECTIONS_FIELD }
  if (!isObj(o)) return null
  return { field: typeof o.field === 'string' && FIELD_NAME.test(o.field) ? o.field : CORRECTIONS_FIELD }
}

/** The corrections field of a type (expanded or as written), or null when the type keeps no log. */
export function correctionsField(t: TypeDef | undefined): string | null {
  return correctionsOption(t)?.field ?? null
}

/** The built-in field: newest first, one note per item. */
function builtInField(name: string, group: string | undefined): FieldDef {
  return {
    name, type: 'array', title: 'Corrections and updates',
    description: 'Notes for readers about what changed after publishing, newest first. Write what was wrong or what is new, in a sentence or two.',
    options: { translate: 'ignore' },
    ...(group ? { group } : {}),
    of: [{
      type: 'object', name: CORRECTION_TYPE, title: 'Correction',
      fields: [
        { name: 'date', type: 'datetime', title: 'Date', validation: { required: true } },
        { name: 'kind', type: 'string', title: 'Kind', initialValue: 'correction',
          options: { layout: 'radio', direction: 'horizontal', list: [{ value: 'correction', title: 'Correction' }, { value: 'update', title: 'Update' }, { value: 'clarification', title: 'Clarification' }] },
          validation: { required: true } },
        { name: 'text', type: 'text', title: 'What changed', options: { rows: 2 }, validation: { required: true, max: CORRECTION_TEXT_MAX } },
      ],
    }],
  } as FieldDef
}

/** A type with its corrections log expanded: the built-in field added (in the default tab), the option normalized to `{ field }`. */
export function expandCorrections(t: TypeDef): TypeDef {
  const o = correctionsOption(t)
  if (!o) return t
  const fields = Array.isArray(t.fields) ? t.fields : []
  const options = { ...t.options, corrections: { field: o.field } }
  if (fields.some((f) => f?.name === o.field)) return { ...t, options } // refused by meta-validation
  const groups = Array.isArray(t.groups) ? t.groups : []
  const group = (groups.find((g) => g?.default) ?? groups[0])?.name
  return { ...t, options, fields: [...fields, builtInField(o.field, group)] }
}

const SHAPE = 'options.corrections must be true, false or { "field"?: "<name of the built-in field>" }'

/** Meta-validation of `options.corrections` (path: `types[i]`). */
export function checkCorrections(t: TypeDef, path: string): MetaIssue[] {
  const o = isObj(t.options) ? t.options.corrections : undefined
  if (o === undefined || o === false) return []
  const p = `${path}.options.corrections`
  if (t.type !== 'document') return [{ path: p, code: 'invalid_type_option', message: 'options.corrections applies to document types only', hint: 'Set it on the document type whose documents readers see, e.g. a post or an article' }]
  if (isForm(t as { form?: unknown })) return [{ path: p, code: 'invalid_type_option', message: 'Form types cannot keep a corrections log: they collect submissions', hint: 'Remove options.corrections from the form type' }]
  if (o !== true && !isObj(o)) return [{ path: p, code: 'invalid_type_option', message: SHAPE, hint: 'Use options: { corrections: true } for a built-in field named "corrections"' }]
  const out: MetaIssue[] = []
  if (isObj(o)) {
    for (const k of Object.keys(o)) if (k !== 'field') out.push({ path: `${p}.${k}`, code: 'invalid_type_option', message: `Unknown corrections key "${k}" (field)`, hint: SHAPE })
    if (o.field !== undefined && (typeof o.field !== 'string' || !FIELD_NAME.test(o.field))) {
      out.push({ path: `${p}.field`, code: 'invalid_field_name', message: 'field must be a field name (letters, digits and "_", starting with a letter)', hint: 'Leave it out for the built-in field "corrections"' })
    }
    if (out.length) return out
  }
  const name = correctionsOption(t)!.field
  const fields = Array.isArray(t.fields) ? t.fields : []
  const i = fields.findIndex((f) => isObj(f) && f.name === name)
  if (i >= 0) {
    out.push({ path: `${path}.fields[${i}].name`, code: 'duplicate_field_name',
      message: `options.corrections adds a built-in field named "${name}", which this type already has`,
      hint: `Rename your field, or name the built-in field with options: { corrections: { field: "<another name>" } }` })
  }
  return out
}

/** The error for a type that keeps no corrections log (the add_correction tool, the correction action). */
export function correctionsNotEnabled(type: string): SepareError {
  return new SepareError(422, 'corrections_not_enabled', `Documents of type "${type}" have no corrections log`, {
    details: { type },
    hint: `Turn it on in the schema with options: { corrections: true } on the type "${type}" (upsert_type, or Schema › ${type} › Publishing in the Studio), then add the correction again`,
  })
}

/** A new item, checked: the kind, a text of at most CORRECTION_TEXT_MAX characters and an ISO date (default: now). */
export function newCorrection(input: { kind?: unknown; text?: unknown; date?: unknown }, now = new Date().toISOString()): Correction {
  const kind = input.kind ?? 'correction'
  if (typeof kind !== 'string' || !(CORRECTION_KINDS as readonly string[]).includes(kind)) {
    throw new SepareError(400, 'invalid_correction', `kind must be one of ${CORRECTION_KINDS.join(', ')}`, { details: { field: 'kind' }, hint: '"correction": a factual error was fixed; "update": new information was added; "clarification": wording was made clearer' })
  }
  const text = typeof input.text === 'string' ? input.text.trim() : ''
  if (!text) throw new SepareError(400, 'invalid_correction', 'text is required: what changed, for readers', { details: { field: 'text' }, hint: 'For example "An earlier version gave the wrong date for the launch; it is 3 March."' })
  if (text.length > CORRECTION_TEXT_MAX) throw new SepareError(400, 'invalid_correction', `text is ${text.length} characters; at most ${CORRECTION_TEXT_MAX}`, { details: { field: 'text', max: CORRECTION_TEXT_MAX }, hint: 'Say what changed in a sentence or two' })
  let date = now
  if (input.date !== undefined && input.date !== null && input.date !== '') {
    const at = typeof input.date === 'string' ? Date.parse(input.date) : NaN
    if (!Number.isFinite(at)) throw new SepareError(400, 'invalid_correction', 'date must be an ISO date and time, e.g. 2026-03-03T09:00:00Z', { details: { field: 'date' }, hint: 'Leave it out for the time of the request' })
    date = new Date(at).toISOString()
  }
  return { _key: newKey(), _type: CORRECTION_TYPE, date, kind: kind as CorrectionKind, text }
}

/** The items of a stored log that have a date, newest first (other values are left out). */
export function correctionsOf(value: unknown): Correction[] {
  if (!Array.isArray(value)) return []
  return value.filter((c): c is Correction => isObj(c) && typeof c.date === 'string' && Number.isFinite(Date.parse(c.date)) && typeof c.text === 'string')
    .sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
}
