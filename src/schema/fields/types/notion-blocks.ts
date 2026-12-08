// TES-722: the basic blocks of a Notion-style document as built-in block types of rich text, like gallery, code and
// table: usable as Portable Text members without defining an object in the schema (`of: [{ type: 'block' },
// { type: 'callout' }, { type: 'divider' }, { type: 'toggle' }, { type: 'tableOfContents' }]`). A schema object type with
// the same name wins over these (registry.ts `fieldTypeIn`), so schemas with their own `callout` or `divider` object keep it.
//   divider          { _type: "divider", _key, style?: "line" | "dots" | "space" }          Markdown: --- (* * * dots, ___ space)
//   callout          { _type: "callout", _key, tone?: "info" | "note" | "success" | "warning", text? }   Markdown: > [!INFO]
//   toggle           { _type: "toggle", _key, title?, body?: Portable Text }                  Markdown: <details><summary>
//   tableOfContents  { _type: "tableOfContents", _key }                                        Markdown: [TOC]
// A toggle's body holds what the rich text around it holds (its other members, without toggles and tables of contents),
// unless the toggle member lists its own `of` (src/taxonomy/expand.ts gives it the siblings).
import { defineFieldType, keyNames, type AnyField, type FieldIssue } from '../registry.ts'
import { isObj } from '../../../lib/json.ts'
import type { FieldDef, MemberDef } from '../../types.ts'

/** The built-in block types of this module (members that are not nested in a toggle's body: toggle, tableOfContents). */
export const NOTION_BLOCK_TYPES = ['divider', 'callout', 'toggle', 'tableOfContents'] as const
/** TES-723: what a toggle's body and a column's body leave out of the members of the text around them (one level of each). */
const NOT_IN_TOGGLE = new Set(['toggle', 'tableOfContents', 'columns'])
const NOT_IN_COLUMN = new Set(['columns', 'tableOfContents'])

const unknownKeys = (value: Record<string, unknown>, known: Set<string>): FieldIssue[] =>
  Object.keys(value).filter((k) => !k.startsWith('_') && !known.has(k)).map((k) => ({ code: 'unknown_field', level: 'warning' as const, at: k, expected: keyNames(known) }))

const memberOnly = (name: string, example: string) => (f: AnyField, ctx: { member: boolean; path: string }) =>
  ctx.member ? [] : [{ path: `${ctx.path}.type`, message: `"${name}" is a block of rich text: put ${example} in a Portable Text field's "of", next to { "type": "block" }` }]

// ------------------------------------------------------------------------------------------------ divider

export const DIVIDER_STYLES = ['line', 'dots', 'space'] as const
const DIVIDER_KEYS = new Set(['style'])

export const dividerType = defineFieldType({
  name: 'divider', title: 'Divider', category: 'content', memberOnly: true,
  description: 'A break between sections of rich text: { _type: "divider", style?: "line" | "dots" | "space" } (a line when style is left out). Markdown: a line "---" ("* * *" dots, "___" space). Only valid as a Portable Text member.',
  checkDef: memberOnly('divider', '{ "type": "divider" }'),
  validate(value, _f, ctx) {
    if (!isObj(value)) return [ctx.mismatch('{"_type":"divider"}', value)]
    const out: FieldIssue[] = []
    if (value.style !== undefined && !(DIVIDER_STYLES as readonly unknown[]).includes(value.style)) out.push({ code: 'not_in_list', level: 'error', at: 'style', received: value.style, hint: `Allowed: ${DIVIDER_STYLES.join(', ')} (or leave it out for a line)` })
    out.push(...unknownKeys(value, DIVIDER_KEYS))
    return out
  },
  normalize(v) {
    if (v === true || v === '---' || v === '') v = {}
    if (typeof v === 'string') v = { style: v }
    if (!isObj(v)) return v
    v._type ??= 'divider'
    if (typeof v.style === 'string') {
      const s = v.style.trim().toLowerCase()
      v.style = s === 'hr' || s === 'rule' || s === 'solid' ? 'line' : s === 'dotted' || s === 'stars' ? 'dots' : s === 'blank' || s === 'gap' || s === 'spacer' ? 'space' : s
      if (v.style === 'line') delete v.style
    }
    return v
  },
  tsType: () => 'SepareDivider',
  agentHint: () => '{"_type":"divider"} between blocks ("style":"dots"|"space" for other breaks); in Markdown a line "---"',
  describe: () => 'divider',
  translatable: () => false,
  groq: 'A divider has no content: render <hr> (style "dots" or "space" for a lighter break).',
  optionsSchema: { type: 'object', properties: {} },
})

// ------------------------------------------------------------------------------------------------ callout

export const CALLOUT_TONES = ['info', 'note', 'success', 'warning'] as const
const CALLOUT_KEYS = new Set(['tone', 'text'])
/** GitHub and Obsidian alert names (and common words) → a tone. */
const TONE_ALIASES: Record<string, string> = {
  info: 'info', information: 'info', important: 'info', note: 'note', tip: 'success', hint: 'success', success: 'success', check: 'success', done: 'success',
  warning: 'warning', warn: 'warning', caution: 'warning', danger: 'warning', error: 'warning', attention: 'warning',
}
export const calloutTone = (s: string): string | undefined => TONE_ALIASES[s.trim().toLowerCase()]

export const calloutType = defineFieldType({
  name: 'callout', title: 'Callout', category: 'content', memberOnly: true,
  description: 'A highlighted note in rich text: { _type: "callout", tone?: "info" | "note" | "success" | "warning", text: string } (plain text; line breaks are kept; tone "info" when left out). Markdown: a GitHub-style alert, "> [!INFO]" then "> text" lines ([!NOTE], [!SUCCESS], [!WARNING]; [!TIP] and [!CAUTION] are read too). Only valid as a Portable Text member.',
  checkDef: memberOnly('callout', '{ "type": "callout" }'),
  isEmpty: (v) => isObj(v) && (typeof v.text !== 'string' || !v.text.trim()),
  validate(value, _f, ctx) {
    if (!isObj(value)) return [ctx.mismatch('{"_type":"callout","tone":"info","text":"…"}', value)]
    const out: FieldIssue[] = []
    if (value.tone !== undefined && !(CALLOUT_TONES as readonly unknown[]).includes(value.tone)) out.push({ code: 'not_in_list', level: 'error', at: 'tone', received: value.tone, hint: `Tones: ${CALLOUT_TONES.join(', ')}` })
    if (value.text !== undefined && typeof value.text !== 'string') out.push({ code: 'type_mismatch', level: 'error', at: 'text', received: value.text, message: 'text must be a string (plain text; line breaks are kept)' })
    out.push(...unknownKeys(value, CALLOUT_KEYS))
    return out
  },
  normalize(v) {
    if (typeof v === 'string') v = { text: v }
    if (!isObj(v)) return v
    v._type ??= 'callout'
    if (v.text === undefined && typeof v.body === 'string') { v.text = v.body; delete v.body }
    if (typeof v.tone === 'string') v.tone = calloutTone(v.tone) ?? v.tone
    return v
  },
  tsType: () => 'SepareCallout',
  agentHint: () => '{"_type":"callout","tone":"info"|"note"|"success"|"warning","text":"…"} (plain text); in Markdown "> [!INFO]" followed by "> text" lines',
  describe: () => 'callout',
  translatable: () => true,
  groq: 'tone is info (the default), note, success or warning; text is plain text with line breaks.',
  optionsSchema: { type: 'object', properties: {} },
})

// ------------------------------------------------------------------------------------------------ toggle

const TOGGLE_KEYS = new Set(['title', 'body'])
/** The members a toggle's body holds: its own `of`, else text only (the schema expansion gives it the siblings'). */
export const toggleBodyMembers = (f: AnyField): MemberDef[] => (Array.isArray(f.of) && f.of.length ? f.of : [{ type: 'block' }])
const bodyDef = (f: AnyField): FieldDef => ({ name: 'body', type: 'array', of: toggleBodyMembers(f) })

/**
 * TES-722: the members of a rich-text field with each toggle member given its body's members: the field's other members
 * without toggles, columns and tables of contents (one level of toggles). A toggle member with its own `of` keeps it.
 * TES-723: each columns member likewise gets what a column holds: the members (toggles with their bodies included)
 * without columns and tables of contents.
 */
export function withContainerBodies<T extends { type: string; name?: string; of?: unknown }>(of: T[], isObjectType: (name: string) => boolean = () => false): T[] {
  const bare = (m: T, type: string) => m?.type === type && !m.name && !isObjectType(type) && !Array.isArray(m.of)
  let out = of
  if (out.some((m) => bare(m, 'toggle'))) {
    const body = out.filter((m) => !(NOT_IN_TOGGLE.has(m?.type) && !m.name))
    out = out.map((m) => (bare(m, 'toggle') ? { ...m, of: body } : m))
  }
  if (out.some((m) => bare(m, 'columns'))) {
    const body = out.filter((m) => !(NOT_IN_COLUMN.has(m?.type) && !m.name))
    out = out.map((m) => (bare(m, 'columns') ? { ...m, of: body } : m))
  }
  return out
}

export const toggleType = defineFieldType({
  name: 'toggle', title: 'Toggle', category: 'content', memberOnly: true,
  description: 'A collapsible section of rich text (a Notion toggle): { _type: "toggle", title: string, body?: Portable Text }. The body holds what the rich text around it holds (text, images, code …, not other toggles), or the member\'s own "of". Markdown: <details><summary>Title</summary> … </details>. Only valid as a Portable Text member.',
  checkDef(f, ctx) {
    const out = memberOnly('toggle', '{ "type": "toggle" }')(f, ctx)
    if (f.of !== undefined) {
      if (!Array.isArray(f.of)) out.push({ path: `${ctx.path}.of`, message: 'of must be an array of the members the toggle\'s body holds, e.g. [{ "type": "block" }, { "type": "image" }]' })
      else if (!f.of.some((m) => isObj(m) && m.type === 'block')) out.push({ path: `${ctx.path}.of`, message: 'A toggle\'s body is rich text: its "of" needs { "type": "block" }' })
      else f.of.forEach((m, i) => { if (isObj(m)) ctx.checkMember(m as MemberDef, `${ctx.path}.of[${i}]`) })
    }
    return out
  },
  isEmpty: (v) => isObj(v) && (typeof v.title !== 'string' || !v.title.trim()) && (!Array.isArray(v.body) || !v.body.length),
  validate(value, f, ctx) {
    if (!isObj(value)) return [ctx.mismatch('{"_type":"toggle","title":"…","body":[…]}', value)]
    const out: FieldIssue[] = []
    if (value.title !== undefined && typeof value.title !== 'string') out.push({ code: 'type_mismatch', level: 'error', at: 'title', received: value.title, message: 'title must be a string' })
    if (value.body !== undefined) {
      if (!Array.isArray(value.body)) out.push({ code: 'type_mismatch', level: 'error', at: 'body', message: 'body must be Portable Text (an array of blocks)', hint: 'Send "body" as Portable Text, or as a Markdown string' })
      else ctx.value(bodyDef(f), value.body, 'body')
    }
    out.push(...unknownKeys(value, TOGGLE_KEYS))
    return out
  },
  normalize(v, f, ctx) {
    if (typeof v === 'string') v = { title: v }
    if (!isObj(v)) return v
    v._type ??= 'toggle'
    if (v.title === undefined && typeof v.summary === 'string') { v.title = v.summary; delete v.summary }
    if (v.body === undefined && (typeof v.content === 'string' || Array.isArray(v.content))) { v.body = v.content; delete v.content }
    if (typeof v.body === 'string' || Array.isArray(v.body)) {
      const body = ctx.value(bodyDef(f), v.body)
      if (Array.isArray(body) && body.length) v.body = body
      else delete v.body
    }
    return v
  },
  tsType: (f, ctx) => `SepareToggle<${ctx.ts(bodyDef(f))}>`,
  agentHint: () => '{"_type":"toggle","title":"…","body":"Markdown or Portable Text"}; in Markdown <details><summary>Title</summary> then the body, then </details>',
  describe: (f) => `toggle{${toggleBodyMembers(f).map((m) => m.name ?? m.type).join(',')}}`,
  translatable: () => true,
  groq: 'title is the line that shows; body is Portable Text (project it like the field around it: body[]{...}). Render <details><summary>title</summary>…</details>.',
  optionsSchema: { type: 'object', properties: {} },
  fieldKeys: { of: { type: 'array', description: 'What the body holds (default: the members of the rich text around it, without toggles)' } },
})

// ------------------------------------------------------------------------------------------------ table of contents

export const tableOfContentsType = defineFieldType({
  name: 'tableOfContents', title: 'Table of contents', category: 'content', memberOnly: true,
  description: 'A table of contents of the rich text it sits in: { _type: "tableOfContents" }. It stores nothing: the headings are listed when the text is shown (the Studio, separe/portable-text toHTML, which gives headings their _key as id). Markdown: a line [TOC]. Only valid as a Portable Text member.',
  checkDef: memberOnly('tableOfContents', '{ "type": "tableOfContents" }'),
  validate(value, _f, ctx) {
    if (!isObj(value)) return [ctx.mismatch('{"_type":"tableOfContents"}', value)]
    return unknownKeys(value, new Set())
  },
  normalize(v) {
    if (v === true || (typeof v === 'string' && /^\[?toc\]?$/i.test(v.trim()))) v = {}
    if (!isObj(v)) return v
    v._type ??= 'tableOfContents'
    return v
  },
  tsType: () => 'SepareTableOfContents',
  agentHint: () => '{"_type":"tableOfContents"} where the list of headings goes (it stores nothing); in Markdown a line [TOC]',
  describe: () => 'tableOfContents',
  translatable: () => false,
  groq: 'Stores nothing: list the headings of the same field (body[style in ["h1","h2","h3","h4"]]{_key, style, "text": pt::text(@)}) and link each to #<_key>.',
  optionsSchema: { type: 'object', properties: {} },
})

// ------------------------------------------------------------------------------------------------ Markdown

type TypeLookup = { get(name: string): { type?: string; fields?: FieldDef[] } | undefined }
/** The fields of a member named `name` that is an object (an inline object member, or a schema object type). */
function objectFields(members: MemberDef[], name: string, schema: TypeLookup): FieldDef[] | null | undefined {
  const m = members.find((x) => (x.name ?? x.type) === name)
  if (!m) return undefined
  if (m.type === 'object') return m.fields ?? []
  const named = schema.get(m.type)
  return named?.type === 'object' ? named.fields ?? [] : null // null: the built-in type
}

/**
 * TES-722: which Notion blocks Markdown turns into blocks in a rich-text field (markdownToBlocks options): to-do items
 * where its block member allows them, and each block where the field has it: the built-in type, or (callouts and
 * dividers) an object of the same name with the built-in shape (`tone` and `text`; `style`), as the demo's are.
 */
/** The tones a schema object named callout allows (its tone field's list), or true for any (the built-in block). */
function calloutTones(fields: ReturnType<typeof objectFields>): true | string[] {
  const list = fields?.find((x) => x?.name === 'tone')?.options?.list
  if (!Array.isArray(list)) return true
  const values = list.map((o) => (o && typeof o === 'object' ? (o as { value?: unknown }).value : o)).filter((v): v is string => typeof v === 'string')
  return values.length ? values : true
}

export function notionMarkdown(members: MemberDef[], ctx: { schema: TypeLookup }): { todo: boolean; divider: boolean; callout: boolean | string[]; toggle: boolean; tableOfContents: boolean; columns: boolean; equation: boolean; button: boolean; breadcrumb: boolean } {
  const block = members.find((m) => m.type === 'block')
  const lists = Array.isArray(block?.options?.lists) ? (block!.options!.lists as string[]) : ['todo']
  const fits = (name: string, keys: string[], needs?: string) => {
    const f = objectFields(members, name, ctx.schema)
    if (f === undefined) return false
    if (f === null) return true
    return f.every((x) => keys.includes(x?.name)) && (!needs || f.some((x) => x?.name === needs))
  }
  return {
    todo: !!block && lists.includes('todo'),
    divider: fits('divider', ['style']),
    callout: fits('callout', ['tone', 'text'], 'text') && calloutTones(objectFields(members, 'callout', ctx.schema)),
    toggle: objectFields(members, 'toggle', ctx.schema) === null,
    tableOfContents: objectFields(members, 'tableOfContents', ctx.schema) === null,
    // TES-723: the built-in types only (a schema object of the same name has its own shape).
    columns: objectFields(members, 'columns', ctx.schema) === null,
    equation: objectFields(members, 'equation', ctx.schema) === null,
    button: objectFields(members, 'button', ctx.schema) === null,
    breadcrumb: objectFields(members, 'breadcrumb', ctx.schema) === null,
  }
}
