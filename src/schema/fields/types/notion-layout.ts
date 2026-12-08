// TES-723: more of Notion's blocks as built-in block types of rich text, like the basic blocks of TES-722
// (notion-blocks.ts): usable as Portable Text members without an object in the schema. A schema object type with the
// same name wins over these (registry.ts `fieldTypeIn`), so schemas with their own `button` object keep it.
//   columns     { _type: "columns", _key, columns: [{ _type: "column", _key, body?: Portable Text }] }   2 to 4 columns
//               Markdown: <div class="columns"><div class="column"> … </div> … </div>
//   equation    { _type: "equation", _key, latex: string }                                            Markdown: $$ … $$
//   button      { _type: "button", _key, label?, link?: link value, style?: "secondary" | "outline" }  Markdown: [button: Label](url)
//   breadcrumb  { _type: "breadcrumb", _key }  (stores nothing: the page's place in its page tree)    Markdown: [breadcrumb]
// A column's body holds what the rich text around it holds (its other members, without columns and tables of contents),
// unless the columns member lists its own `of` (withContainerBodies in notion-blocks.ts gives it the siblings).
// Toggle headings are a property of a heading block ({ style: "h2", toggle: true }, richtext.ts), not a type.
import { defineFieldType, keyNames, type AnyField, type FieldIssue } from '../registry.ts'
import { isObj } from '../../../lib/json.ts'
import type { FieldDef, MemberDef } from '../../types.ts'

const unknownKeys = (value: Record<string, unknown>, known: Set<string>, at = ''): FieldIssue[] =>
  Object.keys(value).filter((k) => !k.startsWith('_') && !known.has(k)).map((k) => ({ code: 'unknown_field', level: 'warning' as const, at: at ? `${at}.${k}` : k, expected: keyNames(known) }))

const memberOnly = (name: string, example: string) => (_f: AnyField, ctx: { member: boolean; path: string }) =>
  ctx.member ? [] : [{ path: `${ctx.path}.type`, message: `"${name}" is a block of rich text: put ${example} in a Portable Text field's "of", next to { "type": "block" }` }]

// ------------------------------------------------------------------------------------------------ columns

export const COLUMNS_MIN = 2
export const COLUMNS_MAX = 4
const COLUMNS_KEYS = new Set(['columns'])
const COLUMN_KEYS = new Set(['body'])
/** The members a column's body holds: the member's own `of`, else text only (the schema expansion gives it the siblings'). */
export const columnBodyMembers = (f: AnyField): MemberDef[] => (Array.isArray(f.of) && f.of.length ? f.of : [{ type: 'block' }])
const columnBodyDef = (f: AnyField): FieldDef => ({ name: 'body', type: 'array', of: columnBodyMembers(f) })

export const columnsType = defineFieldType({
  name: 'columns', title: 'Columns', category: 'content', memberOnly: true,
  description: 'Two to four columns side by side in rich text (they stack on narrow screens): { _type: "columns", columns: [{ _type: "column", body: Portable Text }, …] }. Each column\'s body holds what the rich text around it holds (text, images, toggles …, not other columns or a table of contents), or the member\'s own "of". Markdown: <div class="columns"> with one <div class="column"> per column, blank lines around the Markdown inside. Only valid as a Portable Text member.',
  checkDef(f, ctx) {
    const out = memberOnly('columns', '{ "type": "columns" }')(f, ctx)
    if (f.of !== undefined) {
      if (!Array.isArray(f.of)) out.push({ path: `${ctx.path}.of`, message: 'of must be an array of the members a column holds, e.g. [{ "type": "block" }, { "type": "image" }]' })
      else if (!f.of.some((m) => isObj(m) && m.type === 'block')) out.push({ path: `${ctx.path}.of`, message: 'A column\'s body is rich text: its "of" needs { "type": "block" }' })
      else f.of.forEach((m, i) => { if (isObj(m)) ctx.checkMember(m as MemberDef, `${ctx.path}.of[${i}]`) })
    }
    return out
  },
  isEmpty: (v) => isObj(v) && (!Array.isArray(v.columns) || v.columns.every((c) => !isObj(c) || !Array.isArray(c.body) || !c.body.length)),
  validate(value, f, ctx) {
    if (!isObj(value)) return [ctx.mismatch('{"_type":"columns","columns":[{"_type":"column","body":[…]},{"_type":"column","body":[…]}]}', value)]
    const out: FieldIssue[] = []
    if (!Array.isArray(value.columns)) {
      out.push({ code: 'type_mismatch', level: 'error', at: 'columns', message: `columns must be an array of ${COLUMNS_MIN} to ${COLUMNS_MAX} columns`, hint: 'Send "columns": [{ "body": "Markdown" }, { "body": "Markdown" }]' })
      return out
    }
    const n = value.columns.length
    if (n < COLUMNS_MIN) out.push({ code: 'min', level: 'error', at: 'columns', received: n, message: `Columns need at least ${COLUMNS_MIN} columns, got ${n}`, hint: 'Add a column, or write the text without the columns block' })
    if (n > COLUMNS_MAX) out.push({ code: 'max', level: 'error', at: 'columns', received: n, message: `Columns hold at most ${COLUMNS_MAX} columns, got ${n}`, hint: `Merge columns, or use two columns blocks one after the other` })
    value.columns.forEach((c, i) => {
      const at = isObj(c) && typeof c._key === 'string' ? `columns[_key=="${c._key}"]` : `columns[${i}]`
      if (!isObj(c)) { out.push({ code: 'type_mismatch', level: 'error', at, message: 'A column is { "_type": "column", "body": Portable Text }' }); return }
      if (c.body !== undefined) {
        if (!Array.isArray(c.body)) out.push({ code: 'type_mismatch', level: 'error', at: `${at}.body`, message: 'body must be Portable Text (an array of blocks)', hint: 'Send "body" as Portable Text, or as a Markdown string' })
        else ctx.value(columnBodyDef(f), c.body, `${at}.body`)
      }
      out.push(...unknownKeys(c, COLUMN_KEYS, at))
    })
    out.push(...unknownKeys(value, COLUMNS_KEYS))
    return out
  },
  normalize(v, f, ctx) {
    if (Array.isArray(v)) v = { columns: v }
    if (!isObj(v)) return v
    v._type ??= 'columns'
    if (!Array.isArray(v.columns) && Array.isArray(v.items)) { v.columns = v.items; delete v.items }
    if (Array.isArray(v.columns)) {
      v.columns = v.columns.map((c) => {
        // A column given as its body alone: Markdown or Portable Text.
        const col = typeof c === 'string' || Array.isArray(c) ? { body: c } : c
        if (!isObj(col)) return col
        col._type = 'column'
        if (col.body === undefined && (typeof col.content === 'string' || Array.isArray(col.content))) { col.body = col.content; delete col.content }
        if (typeof col.body === 'string' || Array.isArray(col.body)) {
          const body = ctx.value(columnBodyDef(f), col.body)
          if (Array.isArray(body) && body.length) col.body = body
          else delete col.body
        }
        return col
      })
    }
    return v
  },
  tsType: (f, ctx) => `SepareColumns<${ctx.ts(columnBodyDef(f))}>`,
  agentHint: () => '{"_type":"columns","columns":[{"body":"Markdown or Portable Text"},{"body":"…"}]} (2 to 4 columns); in Markdown <div class="columns"> with a <div class="column"> per column',
  describe: (f) => `columns{${columnBodyMembers(f).map((m) => m.name ?? m.type).join(',')}}`,
  translatable: () => true,
  groq: 'columns[] are the columns; each body is Portable Text (project it like the field around it: columns[]{..., body[]{...}}). Render them side by side, stacked on narrow screens.',
  optionsSchema: { type: 'object', properties: {} },
  fieldKeys: { of: { type: 'array', description: 'What a column holds (default: the members of the rich text around it, without columns and tables of contents)' } },
})

// ------------------------------------------------------------------------------------------------ equation

/** The longest LaTeX source an equation keeps. */
export const EQUATION_MAX = 10_000
const EQUATION_KEYS = new Set(['latex'])

/** LaTeX without the display delimiters people paste with it ($$ … $$, \[ … \]). */
export function bareLatex(s: string): string {
  const t = s.trim()
  const m = /^\$\$([\s\S]*)\$\$$/.exec(t) ?? /^\\\[([\s\S]*)\\\]$/.exec(t)
  return (m ? m[1] : t).trim()
}

export const equationType = defineFieldType({
  name: 'equation', title: 'Equation', category: 'content', memberOnly: true,
  description: 'A block equation in rich text: { _type: "equation", latex: string } (LaTeX source, without $$; KaTeX\'s syntax). Websites render the source (separe/portable-text toHTML writes <div class="equation" data-latex> for KaTeX or MathJax to enhance). Markdown: $$ on a line, the LaTeX, $$ on a line. Only valid as a Portable Text member.',
  checkDef: memberOnly('equation', '{ "type": "equation" }'),
  isEmpty: (v) => isObj(v) && (typeof v.latex !== 'string' || !v.latex.trim()),
  validate(value, _f, ctx) {
    if (!isObj(value)) return [ctx.mismatch('{"_type":"equation","latex":"E = mc^2"}', value)]
    const out: FieldIssue[] = []
    if (value.latex !== undefined && typeof value.latex !== 'string') out.push({ code: 'type_mismatch', level: 'error', at: 'latex', received: value.latex, message: 'latex must be a string (the LaTeX source, without $$)' })
    else if (typeof value.latex === 'string' && value.latex.length > EQUATION_MAX) out.push({ code: 'max', level: 'error', at: 'latex', received: value.latex.length, message: `An equation holds at most ${EQUATION_MAX} characters of LaTeX` })
    out.push(...unknownKeys(value, EQUATION_KEYS))
    return out
  },
  normalize(v) {
    if (typeof v === 'string') v = { latex: v }
    if (!isObj(v)) return v
    v._type ??= 'equation'
    if (v.latex === undefined) {
      const alt = ['tex', 'math', 'expression', 'formula', 'code'].find((k) => typeof v[k] === 'string')
      if (alt) { v.latex = v[alt]; delete v[alt]; if (alt === 'code') delete v.language }
    }
    if (typeof v.latex === 'string') v.latex = bareLatex(v.latex)
    return v
  },
  tsType: () => 'SepareEquation',
  agentHint: () => '{"_type":"equation","latex":"E = mc^2"} (LaTeX without $$); in Markdown $$ on a line, the LaTeX, $$ on a line',
  describe: () => 'equation',
  translatable: () => false,
  groq: 'latex is the LaTeX source (no $$). Render it with KaTeX or MathJax in display mode; without them show the source.',
  optionsSchema: { type: 'object', properties: {} },
})

// ------------------------------------------------------------------------------------------------ button

export const BUTTON_STYLES = ['primary', 'secondary', 'outline'] as const
const BUTTON_KEYS = new Set(['label', 'link', 'style'])
const STYLE_ALIASES: Record<string, string> = { primary: 'primary', default: 'primary', solid: 'primary', filled: 'primary', main: 'primary', secondary: 'secondary', muted: 'secondary', outline: 'outline', outlined: 'outline', ghost: 'outline', border: 'outline' }
const LINK_DEF: FieldDef = { name: 'link', type: 'link' }

export const buttonType = defineFieldType({
  name: 'button', title: 'Button', category: 'content', memberOnly: true,
  description: 'A call-to-action button in rich text: { _type: "button", label: string, link: a link value ({ kind: "internal", reference: { _ref } } or { kind: "external", href }), style?: "primary" | "secondary" | "outline" (primary when left out) }. Read its URL with separe::href(link). Markdown: a line [button: Label](https://…) ([button secondary: Label](doc:<id>) for a style and a link to a document). Only valid as a Portable Text member.',
  checkDef: memberOnly('button', '{ "type": "button" }'),
  isEmpty: (v) => isObj(v) && (typeof v.label !== 'string' || !v.label.trim()) && !isObj(v.link),
  validate(value, _f, ctx) {
    if (!isObj(value)) return [ctx.mismatch('{"_type":"button","label":"Get started","link":{"kind":"external","href":"https://…"}}', value)]
    const out: FieldIssue[] = []
    if (value.label !== undefined && typeof value.label !== 'string') out.push({ code: 'type_mismatch', level: 'error', at: 'label', received: value.label, message: 'label must be a string' })
    if (value.style !== undefined && !(BUTTON_STYLES as readonly unknown[]).includes(value.style)) out.push({ code: 'not_in_list', level: 'error', at: 'style', received: value.style, hint: `Allowed: ${BUTTON_STYLES.join(', ')} (or leave it out for primary)` })
    if (value.link !== undefined) ctx.value(LINK_DEF, value.link, 'link')
    out.push(...unknownKeys(value, BUTTON_KEYS))
    return out
  },
  normalize(v, _f, ctx) {
    if (!isObj(v)) return v
    v._type ??= 'button'
    if (v.label === undefined) {
      const alt = ['text', 'title'].find((k) => typeof v[k] === 'string')
      if (alt) { v.label = v[alt]; delete v[alt] }
    }
    if (v.link === undefined) {
      const alt = ['href', 'url'].find((k) => typeof v[k] === 'string')
      if (alt) { v.link = v[alt]; delete v[alt] }
    }
    if (v.link !== undefined) {
      const link = ctx.value(LINK_DEF, v.link)
      if (link === undefined) delete v.link
      else v.link = link
    }
    if (v.style === undefined && typeof v.variant === 'string') { v.style = v.variant; delete v.variant }
    if (typeof v.style === 'string') {
      v.style = STYLE_ALIASES[v.style.trim().toLowerCase()] ?? v.style
      if (v.style === 'primary') delete v.style
    }
    return v
  },
  tsType: () => 'SepareButton',
  agentHint: () => '{"_type":"button","label":"…","link":"https://… or a link value","style":"secondary"|"outline"} (primary when style is left out); in Markdown a line [button: Label](url)',
  describe: () => 'button',
  translatable: () => true,
  groq: 'label is the text; read the URL with separe::href(link, $lang): body[]{..., _type == "button" => {..., "href": separe::href(link, $lang)}}. style is primary (when unset), secondary or outline.',
  optionsSchema: { type: 'object', properties: {} },
})

// ------------------------------------------------------------------------------------------------ breadcrumb

export const breadcrumbType = defineFieldType({
  name: 'breadcrumb', title: 'Breadcrumb', category: 'content', memberOnly: true,
  description: 'The page\'s place in its page tree, as a breadcrumb: { _type: "breadcrumb" }. It stores nothing: the trail is read when the page is shown (the Studio; on a website, project separe::ancestors(^._id)). Markdown: a line [breadcrumb]. Only valid as a Portable Text member.',
  checkDef: memberOnly('breadcrumb', '{ "type": "breadcrumb" }'),
  validate(value, _f, ctx) {
    if (!isObj(value)) return [ctx.mismatch('{"_type":"breadcrumb"}', value)]
    return unknownKeys(value, new Set())
  },
  normalize(v) {
    if (v === true || (typeof v === 'string' && /^\[?breadcrumbs?\]?$/i.test(v.trim()))) v = {}
    if (!isObj(v)) return v
    v._type ??= 'breadcrumb'
    // What a query projected (the trail, the page's title) is never stored.
    for (const k of ['trail', 'current']) delete v[k]
    return v
  },
  tsType: () => 'SepareBreadcrumb',
  agentHint: () => '{"_type":"breadcrumb"} where the page\'s trail goes (it stores nothing); in Markdown a line [breadcrumb]',
  describe: () => 'breadcrumb',
  translatable: () => false,
  groq: 'Stores nothing: project the trail, body[]{..., _type == "breadcrumb" => {..., "trail": separe::ancestors(^._id){_id, title, "href": separe::url(_id)}, "current": ^.title}}.',
  optionsSchema: { type: 'object', properties: {} },
})
