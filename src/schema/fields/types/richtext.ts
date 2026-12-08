// block (a Portable Text member of an array, as in Sanity) and message.
// TES-482: a block's `of` lists its inline members (`mention`, inline objects) and `options.links` its link kinds:
// `{ internal: { to, filter?, filterParams? }, external?: false }`. An internal link is the annotation
// { _type: "link", _key, kind: "internal", reference: { _type: "reference", _ref, _weak: true }, block? }; an external
// one stays { _type: "link", href }. Default: external on, internal off.
import { defineFieldType, type AnyField, type FieldIssue, type MetaIssue } from '../registry.ts'
import { isObj } from '../../../lib/json.ts'
import { checkEnum, checkSettings, checkTargets } from '../check.ts'
import { DOC_URL, checkBlockAnchor, normalizeMention } from './mention.ts'
import type { MemberDef } from '../../types.ts'

const DEFAULT_STYLES = ['normal', 'h1', 'h2', 'h3', 'h4', 'blockquote']
/** TES-722: the list kinds of a block member without `options.lists`: bullets, numbers and to-do items. */
export const DEFAULT_LISTS = ['bullet', 'number', 'todo']
/** The list kinds a block member allows (`options.lists`, else bullets, numbers and to-dos). */
export const blockLists = (f: AnyField | undefined): string[] => (Array.isArray(f?.options?.lists) ? (f!.options!.lists as string[]) : DEFAULT_LISTS)
/** TES-723: a toggle heading: a heading (h1 to h6, not a list item) with `toggle: true`. It folds the blocks after it up to the next heading of the same or a higher level. */
export const isToggleHeading = (b: Record<string, unknown>): boolean => b.toggle === true && typeof b.style === 'string' && /^h[1-6]$/.test(b.style) && !b.listItem
/** Words agents use for a to-do item. */
const LIST_ALIASES: Record<string, string> = { todo: 'todo', 'to-do': 'todo', task: 'todo', check: 'todo', checkbox: 'todo', checklist: 'todo', bullet: 'bullet', bulleted: 'bullet', ul: 'bullet', number: 'number', numbered: 'number', ol: 'number' }

export interface BlockLinks { external: boolean; internal: { to: { type: string }[]; filter?: string; filterParams?: Record<string, unknown> } | null }

/** The link kinds of a block member (`options.links`), with the defaults resolved. */
export function blockLinks(f: AnyField | undefined): BlockLinks {
  const l = isObj(f?.options?.links) ? (f!.options!.links as Record<string, unknown>) : {}
  const i = l.internal
  const internal = i === true ? { to: [] } : isObj(i) ? { to: Array.isArray(i.to) ? (i.to as { type: string }[]).filter((t) => isObj(t) && typeof t.type === 'string') : [],
    ...(typeof i.filter === 'string' ? { filter: i.filter } : {}), ...(isObj(i.filterParams) ? { filterParams: i.filterParams } : {}) } : null
  return { external: l.external !== false, internal }
}

/** The `mention` member of a block member, when it has one. */
export const mentionMember = (f: AnyField | undefined): MemberDef | undefined => (Array.isArray(f?.of) ? f!.of!.find((m) => isObj(m) && m.type === 'mention' && !m.name) : undefined)

/** The block member of a Portable Text field, when it has one. */
export const blockMember = (f: AnyField | undefined): MemberDef | undefined => (Array.isArray(f?.of) ? f!.of!.find((m) => isObj(m) && m.type === 'block') : undefined)

function checkLinks(f: AnyField, path: string, documentTypes: Set<string>): MetaIssue[] {
  const links = f.options?.links
  if (links === undefined) return []
  const p = `${path}.options.links`
  const shape = 'links must be an object: { "internal"?: { "to": [{ "type": "<document type>" }], "filter"?: "<GROQ-lite>" } | true | false, "external"?: true | false }'
  if (!isObj(links)) return [{ path: p, message: shape }]
  const out: MetaIssue[] = []
  for (const k of Object.keys(links)) if (k !== 'internal' && k !== 'external') out.push({ path: `${p}.${k}`, message: `Unknown links key "${k}" (internal, external)` })
  if (links.external !== undefined && typeof links.external !== 'boolean') out.push({ path: `${p}.external`, message: 'external must be true or false (false turns URL links off)' })
  const i = links.internal
  if (i !== undefined && typeof i !== 'boolean') {
    if (!isObj(i)) out.push({ path: `${p}.internal`, message: shape })
    else {
      for (const k of Object.keys(i)) if (!['to', 'filter', 'filterParams'].includes(k)) out.push({ path: `${p}.internal.${k}`, message: `Unknown key "${k}" (to, filter, filterParams)` })
      out.push(...checkTargets(i.to, `${p}.internal.to`, documentTypes, false))
      if (i.filter !== undefined && typeof i.filter !== 'string') out.push({ path: `${p}.internal.filter`, message: 'filter must be a GROQ-lite filter string' })
      if (i.filterParams !== undefined && !isObj(i.filterParams)) out.push({ path: `${p}.internal.filterParams`, message: 'filterParams must be an object' })
    }
  }
  if (links.external === false && (i === undefined || i === false)) out.push({ path: p, message: 'links turns external links off and has no internal links: the editor would have no link at all. Set internal, or leave external on' })
  return out
}

/** An internal link annotation: `kind: "internal"`, or any link that carries a reference. */
export const isInternalLink = (d: unknown): boolean => isObj(d) && d._type === 'link' && (d.kind === 'internal' || d.reference !== undefined)

/** Loose link annotations → the stored shapes ("doc:<id>#<block>" hrefs, `_ref`, `reference: "<id>"`, "drafts." ids). */
function normalizeLinkDef(d: Record<string, unknown>) {
  const doc = typeof d.href === 'string' ? DOC_URL.exec(d.href.trim()) : null
  if (doc) { d.reference = doc[1]; if (doc[2]) d.block = doc[2]; delete d.href }
  if (d.reference === undefined && (typeof d._ref === 'string' || typeof d.internal === 'string' || isObj(d.internal))) { d.reference = d._ref ?? d.internal; delete d._ref; delete d.internal }
  if (d.reference === undefined) return
  if (typeof d.reference === 'string') d.reference = { _type: 'reference', _ref: d.reference }
  if (isObj(d.reference)) {
    const r = d.reference
    r._type = 'reference'
    if (typeof r._ref !== 'string' && typeof r._id === 'string') { r._ref = r._id; delete r._id }
    if (typeof r._ref === 'string') r._ref = r._ref.replace(/^doc:/, '').replace(/^drafts\./, '')
    r._weak = true // internal links never block an unpublish or a delete
  }
  d._type = 'link'
  d.kind = 'internal'
  if (typeof d.block === 'string') d.block = d.block.replace(/^#/, '')
  if (d.block === '' || d.block === null) delete d.block
  delete d.title // never a stored title of the target
}

export const blockType = defineFieldType({
  name: 'block', title: 'Portable Text block', category: 'content', memberOnly: true,
  description: 'A Portable Text block; only valid as an array member: rich text is { type: "array", of: [{ type: "block" }, …object types] }. Its own "of" lists inline members ({ type: "mention", to }); options.links turns on links to documents ({ internal: { to } }); options.lists the list kinds (default bullet, number and todo: a to-do item is { listItem: "todo", checked: true | false }, Markdown "- [ ] text" and "- [x] text"). A heading with toggle: true is a toggle heading: it folds the blocks after it up to the next heading of its level or higher (Markdown: <details><summary><h2>Title</h2></summary> … </details>).',
  checkDef(f, ctx) {
    if (!ctx.member) return [{ path: `${ctx.path}.type`, message: '"block" is only valid as an array member: { "type": "array", "of": [{ "type": "block" }] }' }]
    const out = [...checkSettings(f, ctx.path, { styles: 'string[]', lists: 'string[]' }), ...checkLinks(f, ctx.path, ctx.documentTypes)]
    // `marks` and `annotations` were accepted and never read; link kinds are set with options.links.
    const own = f as unknown as Record<string, unknown>
    for (const k of ['marks', 'annotations']) {
      if (own[k] === undefined && f.options?.[k] === undefined) continue
      out.push({ path: `${ctx.path}${own[k] !== undefined ? '' : '.options'}.${k}`, message: `${k} is not a block setting (it was never read). Remove it; link kinds are set with options.links: { "internal": { "to": [{ "type": "<document type>" }] }, "external"?: false }` })
    }
    if (f.of !== undefined) {
      if (!Array.isArray(f.of)) out.push({ path: `${ctx.path}.of`, message: 'of must be an array of inline members, e.g. [{ "type": "mention", "to": [{ "type": "post" }] }]' })
      else {
        const names = new Set<string>()
        f.of.forEach((m, i) => {
          const mp = `${ctx.path}.of[${i}]`
          if (!isObj(m)) return out.push({ path: mp, message: 'Member must be an object' })
          if (m.type === 'block' || m.type === 'array') return out.push({ path: `${mp}.type`, message: `"${m.type}" cannot be an inline member of a block` })
          // TES-522: a linked view sits between blocks, never inside a line of text.
          if (m.type === 'databaseView' && !ctx.objectTypes.has('databaseView')) return out.push({ path: `${mp}.type`, message: '"databaseView" is a block between paragraphs, not an inline member: put { "type": "databaseView" } in the rich text field\'s "of", next to { "type": "block" }' })
          if (m.type === 'object' && !m.name) out.push({ path: `${mp}.name`, message: 'Inline object members need a "name" (it becomes their _type)' })
          const n = m.name ?? m.type
          if (names.has(n)) out.push({ path: mp, message: `Duplicate inline member "${n}"` })
          names.add(n)
          ctx.checkMember(m, mp)
        })
      }
    }
    return out
  },
  validate(value, f, ctx) {
    if (!isObj(value) || value._type !== 'block' || !Array.isArray(value.children)) {
      return [ctx.mismatch('Portable Text block {_type:"block", children:[{_type:"span", text}]}', value)]
    }
    const out: FieldIssue[] = []
    const styles = (f.options?.styles as string[] | undefined) ?? DEFAULT_STYLES
    if (value.style !== undefined && !styles.includes(String(value.style))) out.push({ code: 'not_in_list', level: 'error', at: 'style', received: value.style, hint: `Styles: ${styles.join(', ')}` })
    // TES-722: the list kind (to-do items carry `checked`).
    const lists = blockLists(f)
    if (value.listItem !== undefined && !lists.includes(String(value.listItem))) out.push({ code: 'not_in_list', level: 'error', at: 'listItem', received: value.listItem, hint: `Lists in this field: ${lists.join(', ') || 'none'}` })
    if (value.checked !== undefined) {
      if (typeof value.checked !== 'boolean') out.push({ code: 'type_mismatch', level: 'error', at: 'checked', received: value.checked, message: 'checked must be true or false' })
      else if (value.listItem !== 'todo') out.push({ code: 'unknown_field', level: 'warning', at: 'checked', message: 'checked belongs to to-do items: set "listItem": "todo", or remove it', expected: ['listItem'] })
    }
    // TES-723: a toggle heading folds what follows it, up to the next heading of the same or a higher level.
    if (value.toggle !== undefined) {
      if (typeof value.toggle !== 'boolean') out.push({ code: 'type_mismatch', level: 'error', at: 'toggle', received: value.toggle, message: 'toggle must be true or false (true: a toggle heading)' })
      else if (!isToggleHeading({ ...value, toggle: true })) out.push({ code: 'unknown_field', level: 'warning', at: 'toggle', message: 'toggle belongs to headings (style h1 to h6): set a heading style, or remove it', expected: ['style'] })
    }
    const mention = mentionMember(f)
    value.children.forEach((s, i) => {
      const key = isObj(s) && typeof s._key === 'string' ? s._key : undefined
      const at = key ? `children[_key=="${key}"]` : `children[${i}]`
      if (!isObj(s) || (s._type === 'span' && typeof s.text !== 'string')) {
        out.push({ code: 'type_mismatch', level: 'error', at, message: `Expected {_type:"span", text:string, marks:[]}, got ${Array.isArray(s) ? 'array' : s === null ? 'null' : typeof s}` })
      } else if (s._type === 'mention') {
        // TES-482: a weak reference to one of the member's target types; (N3) or a person, with `people: true`.
        if (mention) ctx.value(mention, s, at)
        else out.push({ code: 'unknown_member_type', level: 'error', at, received: 'mention', message: 'Mentions are not allowed in this field',
          hint: 'Add { "type": "mention", "to": [{ "type": "<document type>" }] } (documents) or { "type": "mention", "people": true } (people) to the block member\'s "of" (or editor.mentions on a Notion-style type), or write a link instead' })
      }
    })
    const links = blockLinks(f)
    ;(Array.isArray(value.markDefs) ? value.markDefs : []).forEach((d, i) => {
      if (!isObj(d) || d._type !== 'link') return
      const at = typeof d._key === 'string' ? `markDefs[_key=="${d._key}"]` : `markDefs[${i}]`
      if (isInternalLink(d)) {
        if (!links.internal) {
          // A warning, not an error: content written before options.links existed may hold such links (the GEO plugin
          // resolved them), and a published document must stay valid. The Studio does not offer them in this field.
          out.push({ code: 'link_kind_not_allowed', level: 'warning', at, received: 'internal', message: 'Links to documents are not turned on for this field (the Studio cannot edit this link)',
            hint: 'Turn them on with options.links: { "internal": { "to": [{ "type": "<document type>" }] } } on the block member (or editor.mentions on a Notion-style type), or link a URL' })
          ctx.reference({ type: 'reference', to: [], weak: true }, d.reference, `${at}.reference`)
        } else if (ctx.reference({ type: 'reference', to: links.internal.to, weak: true }, d.reference, `${at}.reference`)) {
          out.push(...checkBlockAnchor(d, (d.reference as { _ref?: unknown })._ref, ctx, `${at}.block`))
        }
      } else if (!links.external && typeof d.href === 'string' && d.href) {
        out.push({ code: 'link_kind_not_allowed', level: 'error', at, received: 'external', message: 'URL links are not allowed in this field (options.links.external is false)',
          hint: 'Link a document instead: { "_type": "link", "kind": "internal", "reference": { "_ref": "<id>" } }, in Markdown [text](doc:<id>)' })
      }
    })
    return out
  },
  normalize(v) {
    if (isObj(v)) {
      v._type = 'block'
      v.style ??= 'normal'
      // TES-722: to-do items ("todo", or a task, a checkbox …); `checked` alone makes one.
      if (typeof v.listItem === 'string') v.listItem = LIST_ALIASES[v.listItem.trim().toLowerCase()] ?? v.listItem
      if (v.checked === 'true' || v.checked === 'false') v.checked = v.checked === 'true'
      if (typeof v.checked === 'boolean' && v.listItem === undefined) v.listItem = 'todo'
      if (v.listItem === 'todo' && v.level === undefined) v.level = 1
      if (v.listItem !== 'todo' && typeof v.checked === 'boolean') delete v.checked // left over from a to-do turned into another kind
      // TES-723: a toggle heading ("toggle": true on a heading); false, or a block that is not a heading (any more), has none.
      if (v.toggle === 'true' || v.toggle === 'false') v.toggle = v.toggle === 'true'
      if (v.toggle === false || (v.toggle === true && !isToggleHeading(v))) delete v.toggle
      v.markDefs ??= []
      if (Array.isArray(v.children)) {
        for (const c of v.children) {
          if (!isObj(c)) continue
          c._type ??= typeof c._ref === 'string' || typeof c.user === 'string' ? 'mention' : 'span' // TES-482 (N3): { user } is a person mention
          if (c._type === 'mention') normalizeMention(c)
          else if (c._type === 'span') c.marks ??= []
        }
      }
      if (Array.isArray(v.markDefs)) for (const d of v.markDefs) if (isObj(d) && (d._type === 'link' || d._type === undefined)) normalizeLinkDef(d)
    }
    return v
  },
  tsType: () => 'PortableTextBlock',
  agentHint: () => '{"_type":"block","style":"normal","children":[{"_type":"span","text":"…"}]}; a list item adds "listItem":"bullet"|"number"|"todo" and "level":1, a to-do item "checked":true|false; a toggle heading is a heading with "toggle":true',
  translatable: () => true,
  optionsSchema: { type: 'object', properties: { styles: { type: 'array', items: { type: 'string' } }, lists: { type: 'array', items: { type: 'string' } },
    links: { type: 'object', title: 'Link kinds: internal (links to documents) and external (URLs)', properties: {
      internal: { anyOf: [{ type: 'boolean' }, { type: 'object', properties: { to: { type: 'array', items: { type: 'object', properties: { type: { type: 'string' } }, required: ['type'] } }, filter: { type: 'string' }, filterParams: { type: 'object' } } }] },
      external: { type: 'boolean', default: true } } } } },
  fieldKeys: { of: { type: 'array', description: 'Inline members: { type: "mention", to } and inline objects' } },
})

export const messageType = defineFieldType({
  name: 'message', title: 'Message', category: 'layout', noValue: true,
  description: 'A note for editors (Markdown in `description`); stores no value.',
  checkDef: (f, ctx) => [...checkEnum(f, ctx.path, 'tone', ['info', 'warning', 'success']),
    ...(typeof f.description === 'string' && f.description.trim() ? [] : [{ path: `${ctx.path}.description`, message: 'A message field needs a description (the Markdown shown to editors)' }])],
  tsType: () => 'never',
  agentHint: () => 'no value (an editor note; do not write it)',
  describe: () => 'note',
  optionsSchema: { type: 'object', properties: { tone: { type: 'string', enum: ['info', 'warning', 'success'], default: 'info' } } },
})
