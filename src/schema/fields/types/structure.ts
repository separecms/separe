// array and object (Sanity's types; the page builder is an array of named objects).
import { defineFieldType, getFieldType, json, type AnyField, type FieldIssue, type MetaIssue } from '../registry.ts'
import { isObj } from '../../../lib/json.ts'
import { checkEnum, checkSettings } from '../check.ts'
import { listValue, listValues } from './text.ts'
import { markdownToBlocks } from '../../../content/markdown.ts'
import { notionMarkdown } from './notion-blocks.ts' // TES-722
import { checkMemberMeta, itemTypeExtras, normalizeItem } from '../../pagebuilder.ts'
import type { MemberDef } from '../../types.ts'

const memberName = (m: MemberDef) => m.name ?? m.type
/** TES-744: the `_type` of the field's member of a built-in block type (not a schema object of that name), if it has one. */
const builtinMember = (members: MemberDef[], type: string, ctx: { schema: { get(n: string): { type?: string } | undefined } }) => {
  const m = members.find((x) => x.type === type)
  return m && ctx.schema.get(type)?.type !== 'object' ? memberName(m) : undefined
}
/** Values of an array's options.list (predefined strings), or null. */
const listOf = (f: AnyField): (string | number)[] | null => {
  const l = f.options?.list
  return Array.isArray(l) && l.length && (f.of ?? []).every((m) => m.type === 'string' || m.type === 'number') ? listValues(f) : null
}
const primitive = (type: string) => getFieldType(type)?.primitive
/** Types that only make sense as fields, never as array members. */
const FIELD_ONLY: Record<string, string> = {
  message: 'message is only valid as a field',
  user: 'use { "type": "user", "multiple": true } instead of an array of users',
  // TES-482
  mention: 'mention is an inline member of a block: { "type": "block", "of": [{ "type": "mention", "to": [...] }] }',
}

function memberOnlyIssues(f: AnyField, path: string): MetaIssue[] {
  return FIELD_ONLY[f.type] ? [{ path: `${path}.type`, message: FIELD_ONLY[f.type] }] : []
}

const INSERT_MENU_KEYS = new Set(['filter', 'groups', 'views', 'showIcons'])
const INSERT_VIEWS = ['list', 'grid']
const isFn = (v: unknown) => typeof v === 'function'

/**
 * 0.28: Sanity's `options.insertMenu` on an array (the Studio's "+ Insert" menu of Portable Text and other arrays):
 * `filter` (boolean or "auto"), `showIcons`, `groups: [{ name, title?, of?: [member type names] }]` and
 * `views: [{ name: "list" | "grid" }]`. Function-valued options from Sanity schemas (`views[].previewImageUrl`) cannot
 * be stored in a JSON schema: they are ignored here, and JSON drops them on the way to the server anyway.
 */
export function checkInsertMenu(f: AnyField, path: string, members: string[]): MetaIssue[] {
  const menu = f.options?.insertMenu
  if (menu === undefined) return []
  const p = `${path}.options.insertMenu`
  if (!isObj(menu)) return [{ path: p, message: 'insertMenu must be an object { filter?, groups?, views?, showIcons? }' }]
  const out: MetaIssue[] = []
  for (const [k, v] of Object.entries(menu)) if (!INSERT_MENU_KEYS.has(k) && !isFn(v)) out.push({ path: `${p}.${k}`, message: `Unknown insertMenu key "${k}" (use filter, groups, views, showIcons)` })
  if (menu.filter !== undefined && typeof menu.filter !== 'boolean' && menu.filter !== 'auto') out.push({ path: `${p}.filter`, message: 'filter must be true, false or "auto"' })
  if (menu.showIcons !== undefined && typeof menu.showIcons !== 'boolean') out.push({ path: `${p}.showIcons`, message: 'showIcons must be true or false' })
  if (menu.groups !== undefined) {
    if (!Array.isArray(menu.groups)) out.push({ path: `${p}.groups`, message: 'groups must be an array of { name, title?, of? }' })
    else {
      const names = new Set<string>()
      menu.groups.forEach((g: unknown, i: number) => {
        const gp = `${p}.groups[${i}]`
        if (!isObj(g)) return out.push({ path: gp, message: 'A group is { name, title?, of?: [member type names] }' })
        for (const [k, v] of Object.entries(g)) if (!['name', 'title', 'of'].includes(k) && !isFn(v)) out.push({ path: `${gp}.${k}`, message: `Unknown group key "${k}" (use name, title, of)` })
        if (typeof g.name !== 'string' || !g.name.trim()) out.push({ path: `${gp}.name`, message: 'A group needs a name' })
        else if (names.has(g.name)) out.push({ path: `${gp}.name`, message: `Duplicate group "${g.name}"` })
        else names.add(g.name)
        if (g.title !== undefined && typeof g.title !== 'string') out.push({ path: `${gp}.title`, message: 'title must be a string' })
        if (g.of !== undefined) {
          if (!Array.isArray(g.of) || !g.of.every((x) => typeof x === 'string')) out.push({ path: `${gp}.of`, message: 'of must be an array of member type names' })
          else g.of.forEach((t: string, j: number) => {
            if (!members.includes(t)) out.push({ path: `${gp}.of[${j}]`, message: `"${t}" is not a member of this array (members: ${members.join(', ')})` })
          })
        }
      })
    }
  }
  if (menu.views !== undefined) {
    if (!Array.isArray(menu.views) || menu.views.length === 0) out.push({ path: `${p}.views`, message: 'views must be a non-empty array of { name: "list" } or { name: "grid" }' })
    else {
      const seen = new Set<string>()
      menu.views.forEach((v: unknown, i: number) => {
        const vp = `${p}.views[${i}]`
        if (!isObj(v)) return out.push({ path: vp, message: 'A view is { name: "list" } or { name: "grid" }' })
        for (const [k, x] of Object.entries(v)) if (k !== 'name' && !isFn(x)) out.push({ path: `${vp}.${k}`, message: k === 'previewImageUrl' ? 'previewImageUrl is a function in Sanity and cannot be stored in a schema; give the member a preview.image, or set insertMenu.image in a Studio plugin\'s portableTextBlocks' : `Unknown view key "${k}"` })
        if (!INSERT_VIEWS.includes(v.name as string)) out.push({ path: `${vp}.name`, message: 'name must be "list" or "grid"' })
        else if (seen.has(v.name as string)) out.push({ path: `${vp}.name`, message: `Duplicate view "${v.name}"` })
        else seen.add(v.name as string)
      })
    }
  }
  return out
}

export const arrayType = defineFieldType({
  name: 'array', title: 'Array', category: 'advanced',
  description: 'A list of primitive values or of objects (each item carries _type and _key). Members are listed in `of`.',
  checkDef(f, ctx) {
    const out: MetaIssue[] = []
    if (!Array.isArray(f.of) || f.of.length === 0) return [{ path: `${ctx.path}.of`, code: 'array_missing_of', message: 'Arrays need "of": [ member types ]', hint: 'e.g. "of": [{ "type": "string" }] for tags, [{ "type": "reference", "to": [{ "type": "<document type>" }] }] for several references, [{ "type": "block" }] for rich text, [{ "type": "object", "name": "item", "fields": [...] }] for rows' }]
    const prim = f.of.filter((m) => !!primitive(m?.type))
    if (prim.length && prim.length !== f.of.length) out.push({ path: `${ctx.path}.of`, message: 'Arrays cannot mix primitive and object members' })
    const names = new Set<string>()
    f.of.forEach((m, i) => {
      const mp = `${ctx.path}.of[${i}]`
      if (!isObj(m)) return out.push({ path: mp, message: 'Member must be an object' })
      if (m.type === 'array') out.push({ path: mp, message: 'Arrays of arrays are not supported; wrap the inner array in an object' })
      if (!ctx.objectTypes.has(m.type)) out.push(...memberOnlyIssues(m, mp)) // a schema object type of that name wins
      if (m.type === 'object' && !m.name) out.push({ path: `${mp}.name`, message: 'Inline object members need a "name" (it becomes their _type)' })
      const n = memberName(m)
      if (names.has(n)) out.push({ path: mp, message: `Duplicate member type "${n}"; give members distinct names` })
      names.add(n)
      ctx.checkMember(m, mp)
      const objectLike = m.type === 'object' || ctx.objectTypes.has(m.type)
      const fields = m.type === 'object' ? m.fields : ctx.typeDefs.get(m.type)?.fields
      out.push(...checkMemberMeta(m, mp, fields, objectLike)) // WS-G: preview / presets
    })
    // TES-522: a linked view is a block of rich text: the array needs a `block` member too.
    const linked = f.of.findIndex((m) => isObj(m) && m.type === 'databaseView' && !ctx.objectTypes.has('databaseView'))
    if (linked >= 0 && !f.of.some((m) => isObj(m) && m.type === 'block')) out.push({ path: `${ctx.path}.of[${linked}].type`, message: '"databaseView" is a block of rich text: the array needs { "type": "block" } too, e.g. of: [{ "type": "block" }, { "type": "databaseView" }]' })
    // TES-482 (N4): so is a synced block.
    const syncedAt = f.of.findIndex((m) => isObj(m) && m.type === 'syncedBlock' && !ctx.objectTypes.has('syncedBlock'))
    if (syncedAt >= 0 && !f.of.some((m) => isObj(m) && m.type === 'block')) out.push({ path: `${ctx.path}.of[${syncedAt}].type`, message: '"syncedBlock" is a block of rich text: the array needs { "type": "block" } too, e.g. of: [{ "type": "block" }, { "type": "syncedBlock", "to": [{ "type": "snippet" }] }]' })
    out.push(...checkInsertMenu(f, ctx.path, f.of.filter(isObj).map(memberName))) // 0.28
    // 0.44 (TES-424): the primary item is a top-level sibling field (src/schema/primary.ts checks the rest per type).
    const primary = f.options?.primary
    if (primary !== undefined && primary !== false && !/^types\[\d+\]\.fields\[\d+\]$/.test(ctx.path)) out.push({ path: `${ctx.path}.options.primary`, message: 'primary applies to top-level arrays of document types, not to arrays inside objects or array items' })
    return out
  },
  validate: (value, f, ctx) => {
    if (!Array.isArray(value)) return [ctx.mismatch('array', value)]
    ctx.items(f.of ?? [], value)
    // Sanity: an array of strings with options.list is a set of predefined values (checkboxes).
    const list = listOf(f)
    if (!list) return
    const out: FieldIssue[] = []
    value.forEach((v, i) => { if (!list.includes(v as string | number)) out.push({ code: 'not_in_list', level: 'error', at: `[${i}]`, received: v, hint: `Allowed: ${list.join(', ')}` }) })
    return out
  },
  normalize(v, f, ctx) {
    const members = f.of ?? []
    // An array of predefined strings: list titles become values (agents often send what they read).
    const list = listOf(f)
    if (list && typeof v === 'string') v = v.split(',').map((x) => x.trim()).filter(Boolean)
    if (list && Array.isArray(v)) v = v.map((x) => (typeof x === 'string' ? listValue(f, x) : x))
    const hasBlock = members.some((m) => m.type === 'block')
    // TES-522: the Markdown line of a linked view is the block only where the field takes linked views (else text).
    const md = { linkedViews: members.some((m) => m.type === 'databaseView' && !m.name) && ctx.schema.get('databaseView')?.type !== 'object',
      syncedBlocks: members.some((m) => m.type === 'syncedBlock' && !m.name), ...notionMarkdown(members, ctx), // TES-482 (N4); TES-722
      code: builtinMember(members, 'code', ctx), table: builtinMember(members, 'table', ctx) } // TES-744: fenced code and pipe tables
    if (typeof v === 'string' && hasBlock) return markdownToBlocks(v, md)
    if (!Array.isArray(v)) return v
    const objMembers = members.filter((m) => !primitive(m.type))
    const out: unknown[] = []
    for (const el of v) {
      if (typeof el === 'string' && hasBlock && !members.some((m) => primitive(m.type) === 'string')) { out.push(...markdownToBlocks(el, md)); continue }
      let member: MemberDef | undefined
      if (isObj(el)) {
        member = members.find((m) => memberName(m) === el._type)
        if (!member && el._type === undefined) {
          if (objMembers.length === 1) member = objMembers[0]
          else if (typeof el._ref === 'string') member = members.find((m) => m.type === 'reference')
          else if (isObj(el.asset)) member = members.find((m) => m.type === 'image' || m.type === 'file')
          else if (Array.isArray(el.children)) member = members.find((m) => m.type === 'block')
          if (member) el._type = memberName(member)
        }
      } else if (typeof el === 'string' && objMembers.length === 1 && members.length === 1) {
        member = members[0] // a reference id, an asset id (galleries), a URL (embeds) …
      } else if (el !== null && typeof el !== 'object') {
        // TES-445: a primitive item goes through its member type's normalize ("sk" in an array of country → "SK").
        const prim = members.filter((m) => primitive(m.type) === typeof el)
        if (prim.length === 1) member = prim[0]
      }
      if (!member) { out.push(el); continue }
      const nv = ctx.value(member, el)
      if (isObj(nv)) {
        if (member.type === 'reference') nv._type = 'reference'
        else if (typeof el === 'string' || !nv._type) nv._type = memberName(member)
        if (member.type !== 'block') normalizeItem(nv) // WS-G: visibility keys
      }
      out.push(nv)
    }
    // WS-H: a terms field holds each term once.
    if (f.taxonomy) {
      const seen = new Set<string>()
      return out.filter((el) => !isObj(el) || typeof el._ref !== 'string' || (seen.has(el._ref) ? false : (seen.add(el._ref), true)))
    }
    return out
  },
  fromForm: (s) => (s === '' ? undefined : [s]),
  tsType(f, ctx) {
    const list = listOf(f)
    if (list) return `Array<${list.map((v) => json(v)).join(' | ')}>`
    const members = (f.of ?? []).map((m) => {
      const base = ctx.ts(m)
      if (primitive(m.type)) return base
      return m.type === 'block' ? base : `(${base} & { _type: ${json(memberName(m))}; _key: string${itemTypeExtras(f, ctx.types)} })`
    })
    return `Array<${members.join(' | ') || 'unknown'}>`
  },
  agentHint: (f) => {
    const of = f.of ?? []
    if (of.some((m) => m.type === 'block')) return 'Portable Text, or a Markdown string (converted on write)'
    if (of.length && of.every((m) => primitive(m.type))) return `an array of ${of.map((m) => m.type).join(' or ')} values`
    if (!of.length) return 'an array of the member types in "of"; object items carry "_type", "_key" is filled in automatically'
    return `an array of objects, each with "_type" (${of.map((m) => json(memberName(m))).join(', ')}); "_key" is filled in automatically`
  },
  describe(f, ctx) {
    const of = f.of ?? []
    if (of.some((m) => m.type === 'block')) {
      // TES-391: unnamed built-in blocks say what their options allow (video(+youtube|…), code(typescript|sh)).
      const custom = of.filter((m) => m.type !== 'block').map((m) => m.name ?? ctx.describe(m))
      // TES-482: what the text may mention and link (Markdown: @[Title](doc:<id>), [text](doc:<id>)).
      const block = of.find((m) => m.type === 'block')
      const mention = (block?.of ?? []).find((m) => m.type === 'mention')
      const internal = block?.options?.links && typeof block.options.links === 'object' ? (block.options.links as { internal?: unknown }).internal : undefined
      const linkTo = internal && typeof internal === 'object' && Array.isArray((internal as { to?: unknown }).to) ? ((internal as { to: { type: string }[] }).to).map((t) => t.type) : []
      const short = (types: string[]) => (types.length > 6 ? `${types.slice(0, 6).join(', ')}, +${types.length - 6}` : types.join(', ') || 'any type')
      // TES-482 (N3): `people: true` mentions people too (Markdown @[Name](user:<id>)); without `to`, only people.
      const docTo = mention && (mention.people !== true || mention.to?.length) ? ` [mentions → ${short((mention.to ?? []).map((t) => t.type))}]` : ''
      const web = `${docTo}${mention?.people === true ? ' [mentions → people]' : ''}${internal ? ` [links → ${short(linkTo)}]` : ''}`
      return `portableText${custom.length ? `(block|${custom.join('|')})` : ''}${web}`
    }
    if (of.length === 1 && !of[0].name) return `${ctx.describe(of[0])}[]`
    return `array(${of.map((m) => (m.name ? `${m.name}:${ctx.describe(m)}` : ctx.describe(m))).join('|')})`
  },
  translatable: (f, ctx) => (f.of ?? []).some((m) => m.type === 'block' || ctx.isTranslatable(m)),
  optionsSchema: { type: 'object', properties: {
    layout: { type: 'string', enum: ['list', 'tags', 'grid'], title: 'Layout: tags (strings), grid (e.g. an image gallery with multi-upload)' },
    list: { type: 'array', title: 'Predefined values for an array of strings (checkboxes)' },
    visibility: { type: 'boolean', title: 'Section visibility controls (page builder)' },
    insertMenu: { type: 'object', title: 'The Studio\'s insert menu (Sanity\'s insertMenu): filter, groups, views, showIcons', properties: {
      filter: { anyOf: [{ type: 'boolean' }, { const: 'auto' }] },
      showIcons: { type: 'boolean' },
      groups: { type: 'array', items: { type: 'object', required: ['name'], properties: { name: { type: 'string' }, title: { type: 'string' }, of: { type: 'array', items: { type: 'string' } } } } },
      views: { type: 'array', items: { type: 'object', required: ['name'], properties: { name: { type: 'string', enum: ['list', 'grid'] } } } },
    } },
  } },
  fieldKeys: { of: { type: 'array', description: 'Member types' } },
})

const objectOptionsSchema = { type: 'object', properties: { layout: { type: 'string', enum: ['block', 'row', 'table'], default: 'block' }, collapsible: { type: 'boolean' }, collapsed: { type: 'boolean' }, columns: { type: 'integer', minimum: 1, maximum: 4 } } }
const checkObjectOptions = (f: AnyField, path: string) => [...checkEnum(f, path, 'layout', ['block', 'row', 'table']), ...checkSettings(f, path, { collapsible: 'boolean', collapsed: 'boolean', columns: 'number' })]

export const objectType = defineFieldType({
  name: 'object', title: 'Group', category: 'layout',
  description: 'A group of fields stored as one object. options.layout (block, row, table), collapsible, collapsed and columns control the editor.',
  checkDef(f, ctx) {
    if (!Array.isArray(f.fields) || f.fields.length === 0) return [{ path: `${ctx.path}.fields`, message: 'Objects need at least one field' }]
    ctx.checkFields(f.fields, `${ctx.path}.fields`)
    return checkObjectOptions(f, ctx.path)
  },
  validate(value, f, ctx) {
    if (!isObj(value)) return [ctx.mismatch('object', value)]
    ctx.fields(f.fields ?? [], value)
  },
  normalize(v, f, ctx) {
    if (isObj(v) && f.fields) ctx.fields(f.fields, v)
    return v
  },
  fromForm: (s) => { try { return JSON.parse(s) } catch { return s } },
  tsType: (f, ctx) => ctx.objectLiteral(f.fields ?? []),
  agentHint: (f) => `an object with ${(f.fields ?? []).map((x) => x.name).join(', ') || 'its fields'}`,
  describe: (f) => `{${(f.fields ?? []).map((x) => x.name).join(',')}}`,
  translatable: (f, ctx) => (f.fields ?? []).some((x) => ctx.isTranslatable(x)),
  optionsSchema: objectOptionsSchema,
  fieldKeys: { fields: { type: 'array', description: 'The grouped fields' }, fieldsets: { type: 'array' } },
})

