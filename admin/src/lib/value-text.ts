// TES-933: a stored value as a person reads it, for the before and after of a change: a slug's text, a list of words,
// an object as "Label: value" lines. Only system fields (_key, _type) and text formatting are left out, never cut.
// TES-950: with a `reader` (lib/value-diff.ts makes one from the schema) the labels are the fields' titles and a value
// reads as the editor shows it (an option's title, a date).
import { sentenceCase } from './labels.ts'

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const plain = (v: unknown) => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'

export interface ValueReader {
  /** This value as the editor shows it; null: no special reading. */
  text: (v: unknown) => string | null
  /** The title and the reader of a key of an object value; the reader of an item of a list. */
  key: (k: string) => { title: string; reader?: ValueReader } | undefined
  item: (v: unknown) => ValueReader | undefined
  /** The title of a document or a file, when the reader of the diff may see it; else its id shows. */
  ref?: (id: string) => string | undefined
}

/** The value as text; '' when it is empty. */
export function valueText(v: unknown, indent = '', reader?: ValueReader): string {
  if (v === null || v === undefined || v === '') return ''
  const read = reader?.text(v)
  if (typeof read === 'string') return read
  if (typeof v === 'boolean') return v ? 'Yes' : 'No'
  if (!isObject(v) && !Array.isArray(v)) return String(v)
  if (Array.isArray(v)) {
    if (v.every(plain)) return v.map((x) => valueText(x, '', reader?.item(x))).join(', ')
    return v.map((x) => `${indent}- ${valueText(x, `${indent}  `, reader?.item(x)).trimStart()}`).join('\n')
  }
  if (v._type === 'block' && Array.isArray(v.children)) return v.children.map((c) => (isObject(c) && typeof c.text === 'string' ? c.text : '')).join('')
  if (typeof v.current === 'string' && Object.keys(v).every((k) => k === 'current' || k === '_type')) return v.current
  const asset = isObject(v.asset) ? v.asset._ref : undefined
  const lines = Object.entries(v).filter(([k, x]) => !k.startsWith('_') && k !== 'asset' && x !== null && x !== undefined && x !== '')
    .map(([k, x]) => { const f = reader?.key(k); const t = valueText(x, `${indent}  `, f?.reader); return `${indent}${f?.title ?? sentenceCase(k)}: ${t.includes('\n') ? `\n${t}` : t.trim()}` })
  const ref = typeof v._ref === 'string' ? v._ref : typeof asset === 'string' ? asset : null
  if (ref) { const id = ref.replace(/^drafts\./, ''); lines.unshift(`${indent}${reader?.ref?.(id) ?? id}`) }
  return lines.join('\n') || (typeof v._type === 'string' ? v._type : '')
}
