// string, text, url, email: text values.
import { defineFieldType, json, type AnyField, type FieldIssue, type ValueCtx } from '../registry.ts'
import { checkSettings } from '../check.ts'
import { EMAIL } from '../../../lib/names.ts'


type ListEntry = string | number | { value: string | number; title?: string }
/** Values of `options.list` (Sanity's way to restrict a string or a number to fixed values). */
export const listValues = (f: AnyField): (string | number)[] =>
  ((f.options?.list as ListEntry[] | undefined) ?? []).map((o) => (typeof o === 'object' && o !== null ? o.value : o))

/** A list value given as its value or (agents often send what they read) its title, case-insensitively. */
export function listValue(f: AnyField, v: string): string | number {
  const list = (f.options?.list as ListEntry[] | undefined) ?? []
  const t = v.trim()
  for (const o of list) {
    const value = typeof o === 'object' && o !== null ? o.value : o
    if (value === t || String(value) === t) return value
  }
  const low = t.toLowerCase()
  for (const o of list) if (typeof o === 'object' && o !== null && typeof o.title === 'string' && o.title.toLowerCase() === low) return o.value
  return v
}

function checkList(value: unknown, f: AnyField, hint = true): FieldIssue[] {
  const list = listValues(f)
  if (!list.length || list.includes(value as string)) return []
  return [{ code: 'not_in_list', level: 'error', received: value, stop: true, ...(hint ? { hint: `Allowed: ${list.join(', ')}` } : {}) }]
}

const textOptions = { placeholder: 'string', prepend: 'string', append: 'string' } as const

function textValidate(value: unknown, f: AnyField, ctx: ValueCtx): FieldIssue[] {
  if (typeof value !== 'string') return [ctx.mismatch('string', value)]
  return checkList(value, f)
}

const listUnion = (f: AnyField) => {
  const list = listValues(f)
  return list.length ? list.map((v) => json(v)).join(' | ') : 'string'
}

const optionsSchema = (extra: Record<string, unknown> = {}) => ({
  type: 'object',
  properties: {
    placeholder: { type: 'string', title: 'Placeholder' },
    list: { type: 'array', title: 'Allowed values ({ value, title } or plain values)', items: { anyOf: [{ type: 'string' }, { type: 'object', properties: { value: { type: 'string' }, title: { type: 'string' } }, required: ['value'] }] } },
    layout: { type: 'string', enum: ['dropdown', 'radio'], title: 'List layout' },
    direction: { type: 'string', enum: ['horizontal', 'vertical'], title: 'Radio direction' },
    ...extra,
  },
})

export const stringType = defineFieldType({
  name: 'string', title: 'String', category: 'basic', primitive: 'string',
  description: 'Single-line text. `options.list` restricts it to fixed values, shown as a dropdown or (`options.layout: "radio"`) radio buttons.',
  checkDef: (f, ctx) => {
    const out = checkSettings(f, ctx.path, textOptions)
    if (f.options?.list !== undefined && !Array.isArray(f.options.list)) out.push({ path: `${ctx.path}.options.list`, message: 'list must be an array of values or { value, title }' })
    return out
  },
  validate: textValidate,
  normalize: (v, f) => (typeof v === 'string' && Array.isArray(f.options?.list) ? listValue(f, v) : v),
  tsType: listUnion,
  agentHint: (f) => (listValues(f).length ? `one of ${listValues(f).map((v) => json(v)).join(', ')}` : 'a string, e.g. "Hello world"'),
  describe: (f) => (listValues(f).length ? listValues(f).map((v) => json(v)).join('|') : 'string'),
  translatable: (f) => listValues(f).length === 0,
  optionsSchema: optionsSchema({ prepend: { type: 'string' }, append: { type: 'string' } }),
})

export const textType = defineFieldType({
  name: 'text', title: 'Text', category: 'basic', primitive: 'string',
  description: 'Multi-line plain text. `options.rows` sets the editor height.',
  checkDef: (f, ctx) => checkSettings(f, ctx.path, { ...textOptions, rows: 'number' }),
  validate: textValidate,
  tsType: listUnion,
  agentHint: () => 'a string; line breaks as "\\n"',
  translatable: () => true,
  optionsSchema: optionsSchema({ rows: { type: 'integer', minimum: 1, title: 'Rows' } }),
})

export const urlType = defineFieldType({
  name: 'url', title: 'URL', category: 'basic', primitive: 'string',
  description: 'A URL. Default schemes: http, https, mailto, tel; `options.allowRelative` accepts paths starting with "/".',
  checkDef: (f, ctx) => checkSettings(f, ctx.path, { scheme: 'string[]', allowRelative: 'boolean', placeholder: 'string' }),
  validate(value, f, ctx) {
    if (typeof value !== 'string') return [ctx.mismatch('string', value)]
    if (f.options?.allowRelative && value.startsWith('/')) return []
    const schemes = (f.options?.scheme as string[] | undefined) ?? ['http', 'https', 'mailto', 'tel']
    try {
      const u = new URL(value)
      if (schemes.includes(u.protocol.replace(/:$/, ''))) return []
    } catch { /* invalid below */ }
    return [{ code: 'invalid_url', level: 'error', received: value, stop: true }]
  },
  normalize: (v) => (typeof v === 'string' ? v.trim() : v),
  tsType: () => 'string',
  agentHint: (f) => `an absolute URL string, e.g. "https://example.com/page"${f.options?.allowRelative ? ' or a path like "/about"' : ''}`,
  optionsSchema: { type: 'object', properties: { scheme: { type: 'array', items: { type: 'string' }, title: 'Allowed schemes' }, allowRelative: { type: 'boolean', title: 'Allow relative paths' }, placeholder: { type: 'string' } } },
})

export const emailType = defineFieldType({
  name: 'email', title: 'Email', category: 'basic', primitive: 'string',
  description: 'An email address.',
  checkDef: (f, ctx) => checkSettings(f, ctx.path, { placeholder: 'string' }),
  validate: (value) => (typeof value === 'string' && EMAIL.test(value) ? [] : [{ code: 'invalid_email', level: 'error', received: value, stop: true }]),
  normalize: (v) => (typeof v === 'string' ? v.trim().replace(/^mailto:/i, '') : v),
  tsType: () => 'string',
  agentHint: () => 'an email address string, e.g. "hello@example.com"',
  optionsSchema: { type: 'object', properties: { placeholder: { type: 'string' } } },
})
