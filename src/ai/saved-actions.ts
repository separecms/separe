// TES-517 (C5), TES-551: saved AI actions ("Actions"; they were "saved instructions", and before 0.70 the AI Assist
// plugin), part of the AI module. A saved action is a prompt saved for a document type, either for one field (target
// "field"), for the whole document ("document": it fills the fields it may write) or for an array of objects
// ("arrayItem": it adds one item). It is private (its author only) or shared (needs content:publish), and lives per
// project and dataset (`ai_actions`).
//
// A run resolves the prompt's placeholders with the caller's read rules, then:
//  - field and document actions run a core AI action (src/agent/actions.ts: generate, or altText on an image field)
//    with the resolved prompt, the context material and the instructions it names;
//  - array item actions ask the project's model for one item and validate the insert with a dry run.
// A dry run returns a proposal (proposalId) that the Studio applies or discards through the agent action route; without
// dryRun the change is written to the draft at once (agents, automations). Every call is governed like other AI calls
// (src/ai/access.ts: ai:use, the project's AI switch, its budget) and logged in the AI log as feature "saved_action".
//
// Placeholders:
//   {{field:title}}  {{field:seo.metaDescription}}  {{field:author->name}}   a field of the document (or a referenced one)
//   {{value}}        the current value of the field the action writes
//   {{document}}     the whole document (the core action always sends it)
//   {{instruction:<slug>}}  an instruction of the project (src/ai/instructions/): its text joins the task's instructions
//   {{locale}}       the language it writes, e.g. "German (de)"
//   {{input}}        what the person (or agent) running it types in
// Values never go into the prompt text: they go into the <context> block that the system prompt marks as data.
// Named instructions are not data: admins wrote them, so they join the system prompt (src/ai/compiler.ts).
import { randomBytes } from 'node:crypto'
import type { App } from '../server/context.ts'
import type { Action, Ctx } from '../content/service.ts'
import type { FieldDef, TypeDef } from '../schema/types.ts'
import type { AgentTag } from '../store/types.ts'
import type { Access } from '../auth/permissions.ts'
import { can, principalKey, assertCan } from '../auth/permissions.ts'
import { actorOf } from '../activity/log.ts'
import { SepareError } from '../lib/errors.ts'
import { isObj, type Obj } from '../lib/json.ts'
import { newId, nowIso } from '../lib/ids.ts'
import { stmt } from '../store/sqlite/db.ts'
import { canReadPrivate, publicSchema } from '../content/visibility.ts'
import { getLocaleConfig } from '../content/i18n.ts'
import { agents } from '../agent/index.ts'
import { aiExcluded, type AgentActionRequest, type AgentActionResult } from '../agent/actions.ts'
import { aiProvider } from './access.ts'
import { compile, namedInstructions, singleShot } from './compiler.ts'
import { promptUser } from './memory.ts' // TES-551 (M4): the person's preferences
import { arrayItemPlatform, localeName } from './platform.ts'
import { assertAgentEnabled, builtinAgent } from './agents.ts'
import type { Instruction } from './instructions/model.ts'
import type { ActivityAction } from '../activity/actions.ts'

export const ACTION_TARGETS = ['field', 'document', 'arrayItem'] as const
export type ActionTarget = (typeof ACTION_TARGETS)[number]
export const ACTION_ICONS = ['Sparkles', 'Pencil', 'FileText', 'Search', 'Globe', 'Image', 'Tag', 'Zap', 'Star', 'Send'] as const
/** Saved actions per project dataset. */
export const MAX_ACTIONS = 200
const MAX_PROMPT = 4000
const MAX_VALUE = 6000
const MAX_INPUT = 2000

export interface SavedAction {
  id: string; projectId: string; dataset: string; owner: string; ownerLabel: string | null; visibility: 'private' | 'shared'
  type: string; path: string; target: ActionTarget; fields: string[] | null; title: string; prompt: string; icon: string
  createdAt: string; updatedAt: string
}

const fail = (status: number, code: string, message: string, o: { hint?: string; details?: unknown } = {}) => new SepareError(status, code, message, o)

// ------------------------------------------------------------------------------------------------ storage

type Row = Record<string, unknown>
const db = (app: App) => app.admin.db
const fromRow = (r: Row): SavedAction => ({
  id: String(r.id), projectId: String(r.project_id), dataset: String(r.dataset), owner: String(r.owner), ownerLabel: (r.owner_label as string | null) ?? null,
  visibility: r.visibility === 'shared' ? 'shared' : 'private', type: String(r.type), path: String(r.path ?? ''), target: (ACTION_TARGETS as readonly unknown[]).includes(r.target) ? r.target as ActionTarget : 'field',
  fields: typeof r.fields === 'string' && r.fields ? JSON.parse(r.fields) as string[] : null, title: String(r.title), prompt: String(r.prompt), icon: String(r.icon),
  createdAt: String(r.created_at), updatedAt: String(r.updated_at),
})
const rowsOf = (app: App, projectId: string, dataset: string): SavedAction[] =>
  (stmt(db(app), 'SELECT * FROM ai_actions WHERE project_id = ? AND dataset = ? ORDER BY type, path, title, id').all(projectId, dataset) as Row[]).map(fromRow)
const rowOf = (app: App, projectId: string, dataset: string, id: string): SavedAction | null => {
  const r = stmt(db(app), 'SELECT * FROM ai_actions WHERE id = ? AND project_id = ? AND dataset = ?').get(id, projectId, dataset) as Row | undefined
  return r ? fromRow(r) : null
}

// ------------------------------------------------------------------------------------------------ who sees what

const ownerKey = (a: Access) => principalKey(a.principal) ?? 'anonymous'
const mine = (a: Access, i: SavedAction) => i.owner === ownerKey(a)
const visible = (a: Access, i: SavedAction) => i.visibility === 'shared' || mine(a, i)
const canShare = (ctx: Ctx) => can(ctx.access, 'content:publish', ctx.ds.name)

export function publicView(a: Access, i: SavedAction) {
  return {
    id: i.id, title: i.title, icon: i.icon, prompt: i.prompt, type: i.type, path: i.path, target: i.target, fields: i.fields, visibility: i.visibility,
    mine: mine(a, i), ownerLabel: i.ownerLabel, needsInput: /\{\{\s*input\s*\}\}/.test(i.prompt), createdAt: i.createdAt, updatedAt: i.updatedAt,
  }
}

/** The instruction (shared, or the caller's own private one), or 404 not_found. */
export function getVisible(app: App, ctx: Ctx, id: unknown): SavedAction {
  if (typeof id !== 'string' || !id) throw fail(400, 'bad_request', 'actionId is required', { hint: 'GET /v1/projects/:pid/ai/actions (MCP list_ai_actions) lists the saved actions you can see' })
  const i = rowOf(app, ctx.project.id, ctx.ds.name, id)
  if (!i || !visible(ctx.access, i)) throw fail(404, 'not_found', `Saved action ${id} not found`, { hint: 'GET /v1/projects/:pid/ai/actions (MCP list_ai_actions) lists the saved actions you can see' })
  return i
}

// ------------------------------------------------------------------------------------------------ schema helpers

const TEXT_TYPES = new Set(['string', 'text', 'url', 'email', 'slug'])
const SIMPLE_TYPES = new Set(['string', 'text', 'url', 'email', 'slug', 'number', 'boolean', 'date', 'datetime'])
/** The schema as the caller may see it (no private types for callers who cannot read them). */
function schemaOf(app: App, ctx: Ctx) {
  const idx = app.schemas.get(ctx.project.id)
  return canReadPrivate(ctx.access, ctx.ds.name) && ctx.access.principal.kind !== 'anonymous' ? idx : publicSchema(idx)
}
interface Schema { type(name: string): TypeDef | null }
const schemaApi = (app: App, ctx: Ctx): Schema => {
  const types = schemaOf(app, ctx).expanded.types as TypeDef[]
  return { type: (n) => types.find((t) => t.name === n) ?? null }
}

export const fieldTitle = (f: { title?: string; name: string }) => f.title || String(f.name).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase())
const isPortableText = (f: FieldDef | undefined) => f?.type === 'array' && (f.of ?? []).some((m) => m.type === 'block')
const excluded = (def: unknown) => aiExcluded(def as { options?: Record<string, unknown> } | undefined)

/** A document type the caller may see and instructions may work on (404 / 422 otherwise). */
function docType(s: Schema, name: unknown): TypeDef {
  const t = typeof name === 'string' ? s.type(name) : null
  if (!t || t.type !== 'document') throw fail(404, 'not_found', `Unknown document type "${String(name)}"`, { hint: 'list_types (or get_schema) lists the document types' })
  if (t.name.startsWith('separe.')) throw fail(422, 'ai_excluded', `Instructions do not work on ${t.name} documents`)
  if (excluded(t)) throw fail(422, 'ai_excluded', `AI is turned off for ${t.name} (options.aiAssist.exclude)`, { hint: 'Remove options.aiAssist.exclude from the type to use instructions on it' })
  return t
}

/** The sub-fields of an object-like field (inline object, named object type, image/file with fields). */
function subFields(s: Schema, f: FieldDef | undefined): FieldDef[] | undefined {
  if (!f) return undefined
  if (f.type === 'object' || f.type === 'image' || f.type === 'file') return f.fields ?? []
  const named = s.type(f.type)
  return named?.type === 'object' ? named.fields ?? [] : undefined
}

/** Walk "a.b.c" to a field: { field, chain }. Throws 422 ai_action_unknown_field. */
function fieldAt(s: Schema, type: TypeDef, path: string): { field: FieldDef; chain: FieldDef[] } {
  if (typeof path !== 'string' || !path || /[[\]]/.test(path)) throw fail(422, 'ai_action_unknown_field', `"${path}" is not a field path`, { hint: 'Paths look like "title" or "seo.metaDescription" (no array indexes)' })
  let fields = type.fields ?? []
  const chain: FieldDef[] = []
  const segs = path.split('.')
  for (let i = 0; i < segs.length; i++) {
    const f = fields.find((x) => x.name === segs[i])
    if (!f) throw fail(422, 'ai_action_unknown_field', `${type.name} has no field ${segs.slice(0, i + 1).join('.')}`, { hint: `Fields: ${fields.map((x) => x.name).join(', ')}` })
    chain.push(f)
    if (i < segs.length - 1) {
      const sub = subFields(s, f)
      if (!sub) throw fail(422, 'ai_action_unknown_field', `${segs.slice(0, i + 1).join('.')} has no sub-fields`)
      fields = sub
    }
  }
  return { field: chain[chain.length - 1], chain }
}

/** The object members of an array field (inline objects or named object types), minus excluded members. */
function objectMembers(s: Schema, f: FieldDef): { name: string; title: string; fields: FieldDef[] }[] {
  if (f?.type !== 'array') return []
  const out: { name: string; title: string; fields: FieldDef[] }[] = []
  for (const m of f.of ?? []) {
    if (excluded(m) || m.type === 'block') continue
    if (m.type === 'object') { out.push({ name: m.name ?? 'object', title: m.title ?? m.name ?? 'Item', fields: m.fields ?? [] }); continue }
    const named = s.type(m.type)
    if (named?.type === 'object' && !excluded(named)) out.push({ name: m.name ?? named.name, title: m.title ?? named.title ?? named.name, fields: named.fields ?? [] })
  }
  return out
}

/** What kind of target a field is: text, value (numbers, objects, string lists), image, items (array of objects) or null. */
function fieldKind(s: Schema, f: FieldDef | undefined): 'text' | 'value' | 'image' | 'items' | null {
  if (!f || f.readOnly === true || f.hidden === true) return null
  if (TEXT_TYPES.has(f.type) || isPortableText(f)) return 'text'
  if (f.type === 'image') return 'image'
  if (SIMPLE_TYPES.has(f.type)) return 'value'
  if (f.type === 'array') {
    if ((f.of ?? []).length && (f.of ?? []).every((m) => m.type === 'string' && !m.name)) return 'value'
    return objectMembers(s, f).length ? 'items' : null
  }
  return subFields(s, f) ? 'value' : null
}

/** Top-level fields a document instruction may write. */
function writableFields(s: Schema, type: TypeDef): FieldDef[] {
  return (type.fields ?? []).filter((f) => !excluded(f) && !(f as { deprecated?: unknown }).deprecated && ['text', 'value'].includes(fieldKind(s, f) ?? '') && (SIMPLE_TYPES.has(f.type) || isPortableText(f) || f.type === 'array'))
}

// ------------------------------------------------------------------------------------------------ placeholders

const TOKEN = /\{\{\s*([a-z]+)(?::\s*([^}]*?))?\s*\}\}/g
const KINDS = new Set(['field', 'instruction', 'document', 'value', 'locale', 'input'])
const FIELD_PATH = /^[A-Za-z_][\w]*(\.[A-Za-z_][\w]*)*(->[A-Za-z_][\w]*(\.[A-Za-z_][\w]*)*){0,3}$/
const PLACEHOLDERS = 'Placeholders: {{field:<path>}}, {{value}}, {{document}}, {{instruction:<slug>}}, {{locale}}, {{input}}'

/** Prompt hygiene: material cannot open or close the prompt's blocks. */
const neutralize = (s: unknown) => String(s ?? '').replace(/<(\/?)(context|document|instruction|source|field|ai_context|user_input|item_fields|fields_to_write|content_type)\b/gi, '‹$1$2')
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…(truncated)` : s)

interface Placeholder { raw: string; kind: string; arg: string }
function parsePlaceholders(prompt: string): Placeholder[] {
  const out: Placeholder[] = []
  for (const m of String(prompt ?? '').matchAll(TOKEN)) {
    const kind = m[1]
    const arg = (m[2] ?? '').trim()
    if (!KINDS.has(kind)) throw fail(400, 'ai_action_placeholder_invalid', `Unknown placeholder ${m[0]}`, { hint: PLACEHOLDERS })
    if ((kind === 'field' || kind === 'instruction') && !arg) throw fail(400, 'ai_action_placeholder_invalid', `${m[0]} needs an argument, e.g. {{${kind}:${kind === 'field' ? 'title' : 'brand-voice'}}}`, { hint: PLACEHOLDERS })
    if (kind === 'field' && !FIELD_PATH.test(arg)) throw fail(400, 'ai_action_placeholder_invalid', `${m[0]}: "${arg}" is not a field path`, { hint: 'e.g. {{field:title}}, {{field:seo.metaTitle}}, {{field:author->name}}' })
    out.push({ raw: m[0], kind, arg })
  }
  return out
}

const denied = (what: string, hint?: string) => fail(403, 'ai_action_placeholder_denied', what, { hint: hint ?? 'Placeholders only read what you may read; ask an admin, or change the instruction' })
/** The instructions a prompt names, resolved for the action surface (400 for a slug no instruction of the project has). */
function namedOf(app: App, ctx: Ctx, prompt: string): Instruction[] {
  const slugs = parsePlaceholders(prompt).filter((p) => p.kind === 'instruction').map((p) => p.arg)
  if (!slugs.length) return []
  const agent = builtinAgent(app, ctx.project.id, 'actions')
  const { found, missing } = namedInstructions(app, ctx.project, ctx.ds.name, agent.id, slugs, 'action')
  if (missing.length) {
    throw fail(400, 'ai_action_placeholder_invalid', `{{instruction:${missing[0]}}}: no instruction "${missing[0]}" applies to AI actions in this project`, {
      hint: 'GET /v1/projects/<project>/ai/instructions (MCP list_ai_instructions) lists the instructions and their slugs; an instruction reaches actions unless its appliesTo.surfaces leaves out "action"',
    })
  }
  return found
}

/** A document with the caller's read rules (draft first), or null. */
function readDoc(app: App, ctx: Ctx, id: unknown): Obj | null {
  const base = String(id ?? '').replace(/^drafts\./, '')
  if (!base) return null
  const [draft, published] = app.content.documentsFor(ctx, [`drafts.${base}`, base]) as (Obj | null)[]
  return draft ?? published ?? null
}

/** Check (at save time) that a {{field:…}} path exists in the type and is allowed. */
function checkFieldPath(s: Schema, type: TypeDef, arg: string) {
  const parts = arg.split('->')
  let types = [type]
  for (let i = 0; i < parts.length; i++) {
    let last: FieldDef | null = null
    const errors: unknown[] = []
    for (const t of types) {
      try {
        const { field, chain } = fieldAt(s, t, parts[i])
        if (chain.some(excluded)) throw denied(`{{field:${arg}}} reads a field AI may not use (options.aiAssist.exclude)`)
        last = field
        break
      } catch (e) { errors.push(e) }
    }
    if (!last) throw (errors.find((e) => (e as SepareError).code === 'ai_action_placeholder_denied') ?? errors[0])
    if (i < parts.length - 1) {
      if (last.type !== 'reference') throw fail(400, 'ai_action_placeholder_invalid', `{{field:${arg}}}: ${parts[i]} is not a reference (use -> only after reference fields)`)
      const to = ((last as { to?: unknown[] }).to ?? []).map((x) => (typeof x === 'string' ? x : (x as { type?: string })?.type)).filter((x): x is string => !!x)
      types = to.map((n) => s.type(n)).filter((x): x is TypeDef => !!x)
      if (!types.length) throw denied(`{{field:${arg}}} follows a reference to a type you cannot read`)
    }
  }
}

/** Plain text of a value for the model (Portable Text as paragraphs, slugs as strings, objects as JSON). */
function plain(field: FieldDef | undefined, v: unknown): string {
  if (v === undefined || v === null || v === '') return ''
  if (isPortableText(field) && Array.isArray(v)) {
    return v.map((b) => (isObj(b) && b._type === 'block' ? ((b.children as Obj[] | undefined) ?? []).map((c) => (isObj(c) ? String(c.text ?? '') : '')).join('') : '')).filter(Boolean).join('\n\n')
  }
  if (field?.type === 'slug' && isObj(v)) return String(v.current ?? '')
  if (typeof v === 'string') return v
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  return JSON.stringify(v, (k, x) => (k === '_key' || k === '_type' ? undefined : x))
}

/** One "a.b" segment list from a type and a value: { field, value }. */
function walk(s: Schema, type: TypeDef, value: unknown, path: string, locale: string, defaultLocale: string, label: string) {
  const { field, chain } = fieldAt(s, type, path)
  if (chain.some(excluded)) throw denied(`${label} reads a field AI may not use (options.aiAssist.exclude)`)
  let v: unknown = value
  for (const f of chain) {
    v = isObj(v) ? v[f.name] : undefined
    if (f.localized && isObj(v)) v = v[locale] ?? v[defaultLocale]
  }
  return { field, value: v }
}

/** One {{field:…}} value, following references with the caller's read rules. */
function fieldValue(app: App, ctx: Ctx, s: Schema, type: TypeDef, doc: Obj, arg: string, locale: string, defaultLocale: string) {
  const parts = arg.split('->')
  let t = type
  let d: Obj = doc
  let out: { field: FieldDef; value: unknown } | null = null
  for (let i = 0; i < parts.length; i++) {
    const r = walk(s, t, d, parts[i], locale, defaultLocale, `{{field:${arg}}}`)
    out = r
    if (i < parts.length - 1) {
      if (r.field.type !== 'reference') throw fail(400, 'ai_action_placeholder_invalid', `{{field:${arg}}}: ${parts[i]} is not a reference`)
      const ref = isObj(r.value) ? r.value._ref : null
      if (!ref) return { field: r.field, value: undefined }
      const target = readDoc(app, ctx, ref)
      const tt = target ? s.type(String(target._type)) : null
      if (!target || !tt) throw denied(`{{field:${arg}}} follows a reference to a document you cannot read`)
      t = tt
      d = target
    }
  }
  return out!
}

/** Validate every placeholder of a prompt against a type and the project's instructions (save time). */
function checkPrompt(app: App, ctx: Ctx, s: Schema, prompt: string, type: TypeDef) {
  for (const p of parsePlaceholders(prompt)) if (p.kind === 'field') checkFieldPath(s, type, p.arg)
  namedOf(app, ctx, prompt)
}

interface Resolved { instruction: string; context: string; named: Instruction[]; used: { fields: string[]; instructions: string[]; input: boolean } }

/** Resolve a prompt for one run: the task text (placeholders replaced by names), the context material and the named instructions. */
function resolvePrompt(app: App, ctx: Ctx, s: Schema, o: { prompt: string; type: TypeDef; doc: Obj; locale: string; defaultLocale: string; input?: unknown; target: { path: string; field: FieldDef; value: unknown } | null }): Resolved {
  const ph = parsePlaceholders(o.prompt)
  const blocks: string[] = []
  const named = namedOf(app, ctx, o.prompt)
  const used = { fields: [] as string[], instructions: named.map((i) => i.slug), input: false }
  let text = String(o.prompt)
  for (const p of ph) {
    let rep = ''
    if (p.kind === 'field') {
      const { field, value } = fieldValue(app, ctx, s, o.type, o.doc, p.arg, o.locale, o.defaultLocale)
      const label = fieldTitle(field)
      rep = `[field: ${label}]`
      used.fields.push(p.arg)
      blocks.push(`<field name="${label}" path="${p.arg}">\n${clip(neutralize(plain(field, value)), MAX_VALUE) || '(empty)'}\n</field>`)
    } else if (p.kind === 'value') {
      if (!o.target) rep = '[the current value]'
      else {
        rep = `[current value of ${fieldTitle(o.target.field)}]`
        blocks.push(`<field name="current value of ${fieldTitle(o.target.field)}" path="${o.target.path}">\n${clip(neutralize(plain(o.target.field, o.target.value)), MAX_VALUE) || '(empty)'}\n</field>`)
      }
    } else if (p.kind === 'document') {
      rep = 'the whole document (see <document>)'
    } else if (p.kind === 'locale') {
      rep = localeName(o.locale)
    } else if (p.kind === 'input') {
      const v = typeof o.input === 'string' ? o.input.trim() : ''
      if (!v) throw fail(400, 'ai_action_input_required', 'This saved action asks for input', { hint: 'Pass input: the text the action asks for' })
      rep = neutralize(v.slice(0, MAX_INPUT))
      used.input = true
    } else if (p.kind === 'instruction') {
      const i = named.find((x) => x.slug === p.arg)
      rep = `[instruction: ${neutralize(i?.title ?? p.arg)}]`
    }
    text = text.split(p.raw).join(rep)
  }
  return { instruction: text.trim(), context: blocks.join('\n'), named, used }
}

// ------------------------------------------------------------------------------------------------ list, save, delete

/** Saved actions for a type (and field path; '' = the document menu), or every visible one without a type. */
export function listActions(app: App, ctx: Ctx, q: { type?: string; path?: string } = {}) {
  const all = rowsOf(app, ctx.project.id, ctx.ds.name).filter((i) => visible(ctx.access, i))
  let list = all
  if (q.type) {
    const t = docType(schemaApi(app, ctx), q.type)
    list = all.filter((i) => i.type === t.name && (q.path === undefined || i.path === (q.path ?? '')))
  }
  return {
    dataset: ctx.ds.name, ...(q.type ? { type: q.type, ...(q.path !== undefined ? { path: q.path } : {}) } : {}),
    actions: list.map((i) => publicView(ctx.access, i)),
    canWrite: can(ctx.access, 'content:write', ctx.ds.name), canShare: canShare(ctx),
  }
}

/** Check and normalize an instruction body (create or update). */
function checked(app: App, ctx: Ctx, body: Obj, prev: SavedAction | null) {
  const s = schemaApi(app, ctx)
  const b: Obj = { ...(prev ?? {}), ...body }
  const title = typeof b.title === 'string' ? b.title.trim() : ''
  if (!title || title.length > 80) throw fail(400, 'bad_request', 'title must be 1–80 characters', { hint: 'A short name for the menu, e.g. "Write an excerpt"' })
  const prompt = typeof b.prompt === 'string' ? b.prompt.trim() : ''
  if (!prompt || prompt.length > MAX_PROMPT) throw fail(400, 'bad_request', `prompt must be 1–${MAX_PROMPT} characters`, { hint: 'Describe the task; reference fields with {{field:<path>}}' })
  const type = docType(s, b.type)
  const path = typeof b.path === 'string' ? b.path.trim() : ''
  const target = (b.target ?? (path ? 'field' : 'document')) as ActionTarget
  if (!(ACTION_TARGETS as readonly unknown[]).includes(target)) throw fail(400, 'bad_request', `target must be one of ${ACTION_TARGETS.join(', ')}`, { hint: 'field (with path), document, or arrayItem (with the path of an array of objects)' })
  let fields: string[] | null = null
  if (target === 'document') {
    if (path) throw fail(400, 'bad_request', 'A document action has no path', { hint: 'Use target "field" for one field' })
    const writable = writableFields(s, type).map((f) => f.name)
    if (!writable.length) throw fail(422, 'ai_excluded', `${type.name} has no fields a saved action can write`)
    if (b.fields !== undefined && b.fields !== null) {
      if (!Array.isArray(b.fields) || !b.fields.length || !b.fields.every((f) => typeof f === 'string')) throw fail(400, 'bad_request', 'fields must be a list of top-level field names', { hint: 'Leave fields out for every writable field' })
      const bad = (b.fields as string[]).filter((f) => !writable.includes(f))
      if (bad.length) throw fail(422, 'ai_excluded', `A saved action cannot write ${bad.join(', ')}`, { hint: `Writable: ${writable.join(', ')}` })
      fields = [...new Set(b.fields as string[])]
    }
  } else {
    if (!path) throw fail(400, 'bad_request', `A ${target} action needs the field path`, { hint: 'e.g. "title", "seo.metaDescription" or the array field for arrayItem' })
    const { field, chain } = fieldAt(s, type, path)
    if (chain.some(excluded)) throw fail(422, 'ai_excluded', `${path} is excluded from AI (options.aiAssist.exclude)`)
    const kind = fieldKind(s, field)
    if (target === 'arrayItem' && kind !== 'items') throw fail(422, 'ai_action_unsupported_field', `${path} is not an array of objects`, { hint: 'arrayItem instructions add one item to an array of objects' })
    if (target === 'field' && (!kind || kind === 'items')) {
      throw fail(422, 'ai_action_unsupported_field', `A saved action cannot write ${path} (${field.type})`, { hint: kind === 'items' ? 'Use target "arrayItem" to add items to this array' : 'Supported: text, numbers, booleans, dates, slugs, Portable Text, string lists, objects and image alt text' })
    }
  }
  checkPrompt(app, ctx, s, prompt, type)
  const visibility: 'private' | 'shared' = b.visibility === 'shared' ? 'shared' : 'private'
  const icon = (ACTION_ICONS as readonly unknown[]).includes(b.icon) ? String(b.icon) : 'Sparkles'
  return { title, prompt, type: type.name, path: target === 'document' ? '' : path, target, fields, visibility, icon }
}

/**
 * TES-770 ("Save as action"): the document types a saved action can work on for this caller, with the top-level
 * fields it can write (a field action's targets), for a draft's model and its checks.
 */
export function actionTypes(app: App, ctx: Ctx): { name: string; title: string; fields: { name: string; title: string; type: string }[] }[] {
  const s = schemaApi(app, ctx)
  const out: { name: string; title: string; fields: { name: string; title: string; type: string }[] }[] = []
  for (const t of schemaOf(app, ctx).expanded.types as TypeDef[]) {
    if (t.type !== 'document' || t.name.startsWith('separe.') || excluded(t) || !app.content.canReadType(ctx, t.name)) continue
    const fields = (t.fields ?? []).filter((f) => !excluded(f) && ['text', 'value', 'image'].includes(fieldKind(s, f) ?? ''))
    if (!writableFields(s, t).length && !fields.length) continue
    out.push({ name: t.name, title: t.title || t.name, fields: fields.map((f) => ({ name: f.name, title: fieldTitle(f), type: f.type })) })
  }
  return out
}

/** TES-770: a drafted action checked like a save (the same rules and errors), without saving it. */
export function checkAction(app: App, ctx: Ctx, body: Obj) {
  return checked(app, ctx, body, null)
}

const record = (app: App, ctx: Ctx, action: ActivityAction, i: Pick<SavedAction, 'id' | 'title'>, details: Obj) =>
  app.activity.record({ action, projectId: ctx.project.id, dataset: ctx.ds.name, actor: ctx.access, target: { type: 'aiAction', id: i.id, label: i.title }, details })

/** Create (no id) or update an instruction. Private: content:write. Shared, or someone else's shared one: content:publish. */
export function saveAction(app: App, ctx: Ctx, body: Obj, id: string | null) {
  assertCan(ctx.access, 'content:write', ctx.ds.name)
  const prev = id ? rowOf(app, ctx.project.id, ctx.ds.name, id) : null
  if (id && (!prev || !visible(ctx.access, prev))) throw fail(404, 'not_found', `Saved action ${id} not found`, { hint: 'GET /v1/projects/:pid/ai/actions lists the saved actions you can see' })
  if (prev && !mine(ctx.access, prev) && !canShare(ctx)) throw fail(403, 'forbidden', 'Only its author or someone with content:publish can change a shared saved action', { details: { required: 'content:publish' } })
  const { id: _i, owner: _o, ownerLabel: _l, createdAt: _c, updatedAt: _u, mine: _m, needsInput: _n, dataset: _d, ...input } = body
  const next = checked(app, ctx, input, prev)
  if (next.visibility === 'shared' && !canShare(ctx) && prev?.visibility !== 'shared') {
    throw fail(403, 'forbidden', 'Sharing a saved action with everyone needs content:publish', { details: { required: 'content:publish' }, hint: 'Save it as private (visibility "private")' })
  }
  if (!prev) {
    const n = (stmt(db(app), 'SELECT COUNT(*) AS n FROM ai_actions WHERE project_id = ? AND dataset = ?').get(ctx.project.id, ctx.ds.name) as Row | undefined)?.n
    if (Number(n ?? 0) >= MAX_ACTIONS) throw fail(409, 'ai_action_limit', `A dataset holds at most ${MAX_ACTIONS} saved actions`, { hint: 'Delete saved actions nobody uses' })
  }
  const now = nowIso()
  const doc: SavedAction = {
    ...next, id: prev?.id ?? newId('act'), projectId: ctx.project.id, dataset: ctx.ds.name, owner: prev?.owner ?? ownerKey(ctx.access),
    ownerLabel: prev?.ownerLabel ?? actorOf(ctx.access.principal).label, createdAt: prev?.createdAt ?? now, updatedAt: now,
  }
  const fieldsJson = doc.fields ? JSON.stringify(doc.fields) : null
  if (prev) {
    stmt(db(app), 'UPDATE ai_actions SET visibility = ?, type = ?, path = ?, target = ?, fields = ?, title = ?, prompt = ?, icon = ?, updated_at = ? WHERE id = ?')
      .run(doc.visibility, doc.type, doc.path, doc.target, fieldsJson, doc.title, doc.prompt, doc.icon, doc.updatedAt, doc.id)
  } else {
    stmt(db(app), 'INSERT INTO ai_actions (id, project_id, dataset, owner, owner_label, visibility, type, path, target, fields, title, prompt, icon, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(doc.id, doc.projectId, doc.dataset, doc.owner, doc.ownerLabel, doc.visibility, doc.type, doc.path, doc.target, fieldsJson, doc.title, doc.prompt, doc.icon, doc.createdAt, doc.updatedAt)
  }
  // The prompt's length only, never its text.
  record(app, ctx, prev ? 'ai.action_updated' : 'ai.action_created', doc, { type: doc.type, path: doc.path, target: doc.target, visibility: doc.visibility, promptChars: doc.prompt.length })
  return publicView(ctx.access, doc)
}

export function deleteAction(app: App, ctx: Ctx, id: string) {
  assertCan(ctx.access, 'content:write', ctx.ds.name)
  const prev = rowOf(app, ctx.project.id, ctx.ds.name, id)
  if (!prev || !visible(ctx.access, prev)) throw fail(404, 'not_found', `Saved action ${id} not found`, { hint: 'GET /v1/projects/:pid/ai/actions lists the saved actions you can see' })
  if (!mine(ctx.access, prev) && !canShare(ctx)) throw fail(403, 'forbidden', 'Only its author or someone with content:publish can delete a shared saved action', { details: { required: 'content:publish' } })
  stmt(db(app), 'DELETE FROM ai_actions WHERE id = ?').run(id)
  record(app, ctx, 'ai.action_deleted', prev, { type: prev.type, path: prev.path })
  return { deleted: true, id }
}

// ------------------------------------------------------------------------------------------------ running

const getAt = (doc: unknown, path: string) => path.split('.').reduce<unknown>((v, k) => (isObj(v) ? v[k] : undefined), doc)

/** The document for the model: readable fields only (excluded ones dropped), Portable Text as text. */
function readable(type: TypeDef, doc: Obj): Obj {
  const out: Obj = {}
  for (const f of type.fields ?? []) {
    if (excluded(f) || doc[f.name] === undefined) continue
    const v = doc[f.name]
    out[f.name] = f.localized && isObj(v) ? Object.fromEntries(Object.entries(v).map(([l, x]) => [l, plain(f, x)])) : isPortableText(f) || f.type === 'slug' ? plain(f, v) : v
  }
  return out
}

const ITEM_TYPES: Record<string, 'string' | 'number' | 'boolean'> = { string: 'string', text: 'string', url: 'string', email: 'string', number: 'number', boolean: 'boolean', date: 'string', datetime: 'string' }

export interface RunInput { actionId?: unknown; documentId?: unknown; locale?: unknown; input?: unknown; dryRun?: unknown }
export interface Prepared { result: AgentActionResult & { proposalId?: string }; actions: Action[]; savedAction: { id: string; title: string }; tag: AgentTag }

const viaOf = (a: Access) => a.agent?.via ?? (a.principal.kind === 'user' ? 'studio' : 'api')

/** One new item for an array of objects: the model writes its simple fields; the insert is validated with a dry run. */
async function arrayItem(app: App, ctx: Ctx, s: Schema, o: { type: TypeDef; doc: Obj; docId: string; path: string; field: FieldDef; resolved: Resolved; locale: string; ins: SavedAction }) {
  if (o.field.localized) throw fail(422, 'ai_action_unsupported_field', 'Array item instructions do not work on localized arrays yet')
  const member = objectMembers(s, o.field)[0]
  const fields = member.fields.filter((f) => !excluded(f) && f.hidden !== true && f.readOnly !== true && ITEM_TYPES[f.type])
  if (!fields.length) throw fail(422, 'ai_action_unsupported_field', `${member.title} has no fields a saved action can write`, { hint: 'Item fields a saved action writes: string, text, url, email, number, boolean, date, datetime' })
  const listOf = (f: FieldDef) => ((f.options as { list?: unknown[] } | undefined)?.list ?? []).map((x) => (isObj(x) ? String(x.value) : String(x)))
  const properties = Object.fromEntries(fields.map((f) => [f.name, { type: ITEM_TYPES[f.type], description: `${fieldTitle(f)}${f.description ? ` — ${String(f.description).slice(0, 200)}` : ''}${f.type === 'date' ? ' (YYYY-MM-DD)' : f.type === 'datetime' ? ' (ISO date-time)' : ''}${listOf(f).length ? ` — one of ${listOf(f).join(', ')}` : ''}` }]))
  const jsonSchema = { type: 'object', additionalProperties: false, required: Object.keys(properties), properties }
  // TES-551: the compiled prompt of the action surface (the platform rules of an array item, the instructions).
  const { system, logDetails } = singleShot(compile({ app, project: ctx.project, surface: 'action', dataset: ctx.ds.name, agent: builtinAgent(app, ctx.project.id, 'actions'),
    platform: { text: arrayItemPlatform({ projectName: ctx.project.name, locale: o.locale }) }, task: { type: o.type.name, field: o.path, locale: o.locale }, named: o.resolved.named, user: promptUser(ctx.access) }))
  const items = Array.isArray(getAt(o.doc, o.path)) ? getAt(o.doc, o.path) as unknown[] : []
  const input = `<content_type name="${o.type.name}">${o.type.title ?? ''}</content_type>\n<document id="${o.docId}">\n${clip(neutralize(JSON.stringify(readable(o.type, o.doc), null, 1)), 24_000)}\n</document>\n` +
    `${o.resolved.context ? `<context>\n${clip(o.resolved.context, 24_000)}\n</context>\n` : ''}<instruction>\nAdd one new "${member.title}" item to the list "${fieldTitle(o.field)}" (it has ${items.length} item(s)). ${neutralize(o.resolved.instruction)}\n</instruction>`
  const provider = aiProvider(app, ctx.access, 'saved_action', { dataset: ctx.ds.name, details: { actionId: o.ins.id, target: 'arrayItem', documentId: o.docId } })
  const r = await provider.complete({ system, logDetails, input, jsonSchema, maxTokens: 2000 })
  const out = isObj(r.output) ? r.output : null
  if (!out) throw fail(502, 'agent_output_invalid', 'The model did not return an item')
  const _key = randomBytes(6).toString('hex')
  const item: Obj = { _key, _type: member.name }
  for (const f of fields) {
    const v = out[f.name]
    if (v === undefined || v === null) continue
    item[f.name] = ITEM_TYPES[f.type] === 'number' ? Number(v) : ITEM_TYPES[f.type] === 'boolean' ? !!v : String(v).trim()
  }
  const action: Action = { actionType: 'edit', id: o.docId, patch: { insert: { after: `${o.path}[-1]`, items: [item] } } } as Action
  const tag: AgentTag = { ...(ctx.access.agent ?? {}), kind: 'llm', action: 'saved_action', provider: r.provider ?? provider.name, model: r.model ?? provider.model, via: viaOf(ctx.access),
    ...(ctx.access.principal.kind === 'user' ? { userId: ctx.access.principal.user.id } : {}) }
  const dry = app.content.actions(ctx, [action], { dryRun: true, strict: false, agent: tag })
  const v = dry.validation.find((x) => String(x.id).replace(/^drafts\./, '') === o.docId)
  const errs = ((v?.errors ?? []) as { path?: string }[]).filter((e) => String(e.path ?? '').startsWith(`${o.path}[`))
  if (errs.length) throw fail(422, 'agent_output_invalid', `The generated item does not pass validation (${errs.length} issue${errs.length === 1 ? '' : 's'})`, { details: errs.slice(0, 10), hint: 'Adjust the instruction (e.g. length limits), or add the item by hand' })
  const { _key: _k, _type: _t, ...shown } = item
  const result: AgentActionResult = {
    action: 'generate', dryRun: true, documentId: o.docId, documents: [{ id: o.docId, type: o.type.name, created: false, patch: { set: {} } }],
    changes: [{ documentId: o.docId, path: `${o.path}[_key=="${_key}"]`, label: `${fieldTitle(o.field)} · new ${member.title}`, before: null, after: shown }],
    validation: { valid: v?.valid ?? true, errors: (v?.errors ?? []) as AgentActionResult['validation']['errors'], warnings: (v?.warnings ?? []) as AgentActionResult['validation']['warnings'] },
    provider: tag.provider ?? provider.name, model: tag.model ?? provider.model, usage: r.usage ?? {},
  }
  return { result, actions: [action], tag }
}

/**
 * Prepare a run: resolve the instruction, ask the model, and keep the change as a proposal (`result.proposalId`).
 * `actions` are the writes the proposal holds (the automation step writes them with its own transaction id).
 */
export async function prepareRun(app: App, ctx: Ctx, input: RunInput, opts: { /** false: automations (they have their own limits) */ slot?: boolean } = {}): Promise<Prepared> {
  if (ctx.access.principal.kind === 'anonymous') throw fail(401, 'unauthorized', 'Running a saved action needs a signed-in caller')
  assertCan(ctx.access, 'content:write', ctx.ds.name)
  assertAgentEnabled(app, ctx.project.id, 'actions') // TES-551: the actions agent's kill switch, before any model call
  const s = schemaApi(app, ctx)
  const ins = getVisible(app, ctx, input.actionId)
  const doc = readDoc(app, ctx, input.documentId)
  if (!doc) throw fail(404, 'not_found', `Document ${String(input.documentId)} not found`, { hint: 'Pass the document id (without drafts.)' })
  const docId = String(doc._id).replace(/^drafts\./, '')
  const type = docType(s, doc._type)
  if (ins.type !== type.name) throw fail(422, 'ai_action_wrong_type', `SavedAction "${ins.title}" is for ${ins.type} documents, not ${type.name}`, { hint: 'list_ai_actions with the document type lists the ones that apply' })
  const { locales, defaultLocale } = getLocaleConfig(ctx.project.settings)
  const locale = typeof input.locale === 'string' && input.locale ? input.locale : typeof doc._lang === 'string' ? doc._lang : defaultLocale
  if (locales.length && !locales.includes(locale)) throw fail(400, 'bad_request', `Unknown locale ${locale}`, { hint: `Locales: ${locales.join(', ')}` })

  let target: { path: string; field: FieldDef; value: unknown } | null = null
  if (ins.path) {
    const { field, chain } = fieldAt(s, type, ins.path)
    if (chain.some(excluded)) throw fail(422, 'ai_excluded', `${ins.path} is excluded from AI (options.aiAssist.exclude)`)
    if (!fieldKind(s, field)) throw fail(422, 'ai_action_unsupported_field', `A saved action cannot write ${ins.path}`)
    const raw = getAt(doc, ins.path)
    target = { path: ins.path, field, value: field.localized && isObj(raw) ? raw[locale] : raw }
  }
  const resolved = resolvePrompt(app, ctx, s, { prompt: ins.prompt, type, doc, locale, defaultLocale, input: input.input, target })
  const svc = agents(app)
  if (opts.slot !== false) svc.takeActionSlot(ctx.access) // the caller's agent-action budget (HTTP, MCP and automations share it)
  const auditBase = { actionId: ins.id, target: ins.target, documentId: docId, type: type.name, path: ins.path, locale, dryRun: input.dryRun === true, promptChars: resolved.instruction.length, fields: resolved.used.fields, instructions: resolved.used.instructions, input: resolved.used.input }
  try {
    let p: Prepared
    if (ins.target === 'arrayItem') {
      const r = await arrayItem(app, ctx, s, { type, doc, docId, path: ins.path, field: target!.field, resolved, locale, ins })
      const proposalId = svc.actions.propose(ctx, r.actions, r.result, r.tag)
      p = { result: { ...r.result, proposalId }, actions: r.actions, savedAction: { id: ins.id, title: ins.title }, tag: r.tag }
    } else {
      const base = { documentId: docId, locale, instruction: resolved.instruction, ...(resolved.context ? { context: resolved.context } : {}), dryRun: true }
      const req: AgentActionRequest = ins.target === 'document' ? { ...base, action: 'generate', paths: ins.fields ?? writableFields(s, type).map((f) => f.name) }
        : target?.field.type === 'image' ? { ...base, action: 'altText', path: ins.path }
        : { ...base, action: 'generate', paths: [ins.path] }
      const tag: Partial<AgentTag> = { via: viaOf(ctx.access) }
      const r = await svc.actions.run(ctx, req, tag, null, { feature: 'saved_action', named: resolved.named })
      const actions: Action[] = r.documents.map((d) => (d.created
        ? { actionType: 'create', type: d.type, id: d.id, attributes: d.attributes ?? d.patch.set }
        : { actionType: 'edit', id: d.id, patch: { set: d.patch.set } }) as Action)
      p = { result: r, actions, savedAction: { id: ins.id, title: ins.title }, tag: { ...(ctx.access.agent ?? {}), kind: 'llm', action: r.action, provider: r.provider, model: r.model, via: viaOf(ctx.access) } }
    }
    app.activity.record({ action: 'ai.action_run', projectId: ctx.project.id, dataset: ctx.ds.name, actor: ctx.access, target: { type: 'document', id: docId },
      details: { ...auditBase, outcome: 'ok', model: p.result.model, usage: p.result.usage, changes: p.result.changes.length } })
    return p
  } catch (e) {
    app.activity.record({ action: 'ai.action_run', projectId: ctx.project.id, dataset: ctx.ds.name, actor: ctx.access, target: { type: 'document', id: docId },
      details: { ...auditBase, outcome: 'error', error: (e as SepareError)?.code ?? 'error' } })
    throw e
  }
}

/**
 * Run an instruction on a document. `dryRun` returns the change and a `proposalId` to apply or discard (POST
 * /p/:pid/v1/agent/action/:dataset { apply | discard }); without it the change is written to the draft at once.
 */
export async function runAction(app: App, ctx: Ctx, input: RunInput) {
  const p = await prepareRun(app, ctx, input)
  const dryRun = input.dryRun === true
  let transactionId: string | null = null
  if (!dryRun && p.result.proposalId) {
    const applied = agents(app).actions.apply(ctx, p.result.proposalId)
    transactionId = applied.result?.transactionId || null // '' when the change matched what the draft holds: nothing was written
  }
  const { proposalId, result: _w, dryRun: _d, ...rest } = p.result
  return { savedAction: p.savedAction, dryRun, written: !!transactionId, transactionId, ...rest, ...(dryRun && proposalId ? { proposalId } : {}) }
}
