// TES-482: the web between pages. `mention` is an inline member of a Portable Text block (`{ type: "block", of: [{ type:
// "mention", to }] }`): { _type: "mention", _key, _ref, _weak: true, block? }, a weak reference that stores no title (the
// title is read live, through the reader's own access). `inverse` is the computed other side of a reference field: the
// expanded schema adds it to each target type (src/schema/inverse.ts); it stores nothing.
// Internal links are an annotation of `block` (src/schema/fields/types/richtext.ts, options.links).
// TES-482 (N3): a mention of a person: { _type: "mention", _key, user: "<user id>" }, allowed by `people: true` on the
// mention member (`to` is then optional: without it only people can be mentioned). It stores the user id only, never
// a name or an email; readers get the current name (src/content/people.ts), anonymous readers no id at all
// (src/content/visibility.ts publicView). Saving text that adds one notifies the person (src/workspace/mentions.ts).
import { STOP, defineFieldType, json, type AnyField, type FieldIssue, type ValueCtx } from '../registry.ts'
import { isObj } from '../../../lib/json.ts'
import { checkSettings, checkTargets } from '../check.ts'

const targets = (f: AnyField) => (f.to ?? []).map((t) => t.type)

/** A block key as mentions and internal links carry it (`block`): what `_key` values look like. */
export const BLOCK_KEY = /^[A-Za-z0-9_-]{1,64}$/

/** `doc:<id>` and `doc:<id>#<block>`: how Markdown names a document (agents write and read it). */
export const DOC_URL = /^doc:([A-Za-z0-9_][A-Za-z0-9_.-]*)(?:#([A-Za-z0-9_-]{1,64}))?$/

/** TES-482 (N3): `user:<id>`: how Markdown names a person in a mention (agents write and read it). */
export const USER_URL = /^user:([A-Za-z0-9_][A-Za-z0-9_.-]{0,127})$/
/** TES-482 (N3): what a user id in a person mention looks like (`usr_…`; the same characters as USER_URL). */
export const USER_ID = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/

/** TES-482 (N3): a person mention: `{ _type: "mention", user }` (anonymous readers get `user: null`). */
export const isPersonMention = (v: unknown): boolean => isObj(v) && v._type === 'mention' && v._ref === undefined && 'user' in v

/** TES-482 (N3): does the mention member take people (`people: true`)? */
export const takesPeople = (f: AnyField | undefined): boolean => (f as { people?: unknown } | undefined)?.people === true
/** TES-482 (N3): does the mention member take documents? A member with `people: true` and no `to` takes only people. */
export const takesDocuments = (f: AnyField | undefined): boolean => !!f && (!takesPeople(f) || (Array.isArray(f.to) && f.to.length > 0))

/**
 * Loose input → { _type: "mention", _ref, _weak: true, block? }. A plain id string and "drafts." ids are accepted.
 * TES-482 (N3): "user:<id>", { user: "<id>" } and { user: { id } } → { _type: "mention", user }; a name or an email
 * sent along is dropped (a person mention stores the id only).
 */
export function normalizeMention(v: unknown): unknown {
  if (typeof v === 'string' && v.trim()) {
    const u = USER_URL.exec(v.trim())
    if (u) return { _type: 'mention', user: u[1] }
    const m = DOC_URL.exec(v.trim())
    return { _type: 'mention', _ref: (m ? m[1] : v.trim()).replace(/^drafts\./, ''), _weak: true, ...(m?.[2] ? { block: m[2] } : {}) }
  }
  if (!isObj(v)) return v
  v._type = 'mention'
  if (v._ref === undefined && v.user !== undefined) {
    const u = v.user
    v.user = typeof u === 'string' ? u.trim().replace(/^user:/, '') : isObj(u) && typeof u.id === 'string' ? u.id : isObj(u) && typeof u._ref === 'string' ? u._ref : u
    for (const k of ['name', 'title', 'text', 'email', 'avatar', '_weak', 'block']) delete v[k]
    return v
  }
  if (typeof v._ref !== 'string') {
    const r = v.ref ?? v.reference ?? v._id ?? v.id
    const id = typeof r === 'string' ? r : isObj(r) && typeof r._ref === 'string' ? r._ref : undefined
    if (id) { v._ref = id; delete v.ref; delete v.reference; delete v._id; delete v.id }
  }
  if (typeof v._ref === 'string') v._ref = v._ref.replace(/^doc:/, '').replace(/^drafts\./, '')
  v._weak = true
  if (typeof v.block === 'string') v.block = v.block.replace(/^#/, '')
  if (v.block === '' || v.block === null) delete v.block
  // A mention never stores a title: it would go stale on rename and leak a private document's title.
  delete v.title; delete v.text
  return v
}

/** `block` of a mention or an internal link: a key of a block in the target (a warning when it is not there). */
export function checkBlockAnchor(value: Record<string, unknown>, ref: unknown, ctx: ValueCtx, at: string): FieldIssue[] {
  const block = value.block
  if (block === undefined) return []
  if (typeof block !== 'string' || !BLOCK_KEY.test(block)) return [{ code: 'type_mismatch', level: 'error', at, received: block, message: 'block must be the _key of a block in the target document' }]
  if (typeof ref === 'string' && ctx.blockExists?.(ref, block) === false) {
    return [{ code: 'block_missing', level: 'warning', at, received: block,
      hint: `Read the target's blocks (get_document ${ref}) and use the _key of one, or remove "block" to link the whole document` }]
  }
  return []
}

/** How an agent finds who may be mentioned (the hint of every person mention issue). */
export const MENTIONABLE_HINT = 'Mention a person who may read this document: list_mentionable_people (GET /p/<project>/v1/mentions/<dataset>/people?documentId=<id>) lists them with their user ids'

/** TES-482 (N3): a person mention: the user id, and whether that person may read this document (warnings only). */
function validatePerson(value: Record<string, unknown>, ctx: ValueCtx): FieldIssue[] {
  const id = value.user
  if (typeof id !== 'string' || !id) {
    return [{ code: 'type_mismatch', level: 'error', at: 'user', received: id, stop: true, message: 'A person mention needs "user": the id of a project member', hint: MENTIONABLE_HINT }]
  }
  // Review: an id has the shape of a user id (letters, digits, "_", "." and "-"), so Markdown and URLs never carry markup.
  if (!USER_ID.test(id)) {
    return [{ code: 'type_mismatch', level: 'error', at: 'user', received: id.slice(0, 140), stop: true, message: '"user" is not a user id (letters, digits, "_", "." and "-", at most 128 characters)', hint: MENTIONABLE_HINT }]
  }
  const extra = Object.keys(value).filter((k) => k !== '_type' && k !== '_key' && k !== 'user')
  if (extra.length) {
    return [{ code: 'type_mismatch', level: 'error', at: extra[0], received: extra[0], stop: true, message: `A person mention stores only "user" (not ${extra.map((k) => `"${k}"`).join(', ')})`,
      hint: 'Remove them: the name is read when the text is shown, and an email is never stored' }]
  }
  // Warnings, never errors: a person may lose access later and the text must stay valid. Nobody is notified for them.
  const seen = ctx.mentionable?.(id)
  if (seen === 'missing') return [{ code: 'user_missing', level: 'warning', at: 'user', received: id, message: `User "${id}" is not a member of this project, so nobody is notified`, hint: MENTIONABLE_HINT }]
  if (seen === 'no_access') return [{ code: 'mention_no_access', level: 'warning', at: 'user', received: id, message: `User "${id}" cannot read this document, so they are not notified`, hint: MENTIONABLE_HINT }]
  return []
}

export const mentionType = defineFieldType({
  name: 'mention', title: 'Mention', category: 'relational', memberOnly: true,
  description: 'An inline mention inside rich text. Of a document: { _type: "mention", _ref: "<published id>", _weak: true, block? }, of the types in `to`; no title is stored (read it with @->title). ' +
    'With people: true, also of a person: { _type: "mention", user: "<user id>" } (without `to`, only people). Only valid in a block member\'s "of".',
  checkDef(f, ctx) {
    if (!ctx.member) return [{ path: `${ctx.path}.type`, message: '"mention" is only valid inside a Portable Text block: { "type": "block", "of": [{ "type": "mention", "to": [{ "type": "<document type>" }] }] }' }]
    const people = (f as { people?: unknown }).people
    const out = people !== undefined && typeof people !== 'boolean' ? [{ path: `${ctx.path}.people`, message: 'people must be true or false (true: people can be mentioned too)' }] : []
    return [...out, ...checkTargets(f.to, `${ctx.path}.to`, ctx.documentTypes, people !== true), ...checkSettings(f, ctx.path, { filter: 'string', filterParams: 'object' })]
  },
  validate(value, f, ctx) {
    const v = value as Record<string, unknown>
    if (isPersonMention(v)) {
      if (!takesPeople(f)) {
        return [{ code: 'unknown_member_type', level: 'error', stop: true, received: 'mention', message: 'People cannot be mentioned in this field',
          hint: 'Add "people": true to the mention member ({ "type": "mention", "people": true }), or turn on editor.mentions on a Notion-style type' }]
      }
      return validatePerson(v, ctx)
    }
    if (!takesDocuments(f)) {
      return [{ code: 'unknown_member_type', level: 'error', stop: true, received: 'mention', message: 'Only people can be mentioned in this field',
        hint: 'Write { "_type": "mention", "user": "<user id>" }, or add "to": [{ "type": "<document type>" }] to the mention member to mention documents' }]
    }
    if (!ctx.reference({ type: 'reference', to: f.to ?? [], weak: true }, value)) return [STOP]
    return checkBlockAnchor(v, v._ref, ctx, 'block')
  },
  normalize: (v) => normalizeMention(v),
  tsType: (f) => [takesDocuments(f) ? `SepareMention<${targets(f).map((t) => json(t)).join(' | ') || 'string'}>` : '', takesPeople(f) ? 'SeparePersonMention' : ''].filter(Boolean).join(' | '),
  agentHint: (f) => `${[takesDocuments(f) ? `{"_type":"mention","_ref":"<id of a ${targets(f).join(' or ') || 'document'}>"} (Markdown @[Title](doc:<id>))` : '',
    takesPeople(f) ? '{"_type":"mention","user":"<user id>"} (Markdown @[Name](user:<id>); list_mentionable_people lists who may be mentioned)' : ''].filter(Boolean).join(' or ')} inside a block's children`,
  describe: (f) => [takesDocuments(f) ? `mention→${targets(f).join('|')}` : '', takesPeople(f) ? 'mention→people' : ''].filter(Boolean).join(', '),
  groq: 'Resolve inside the block: children[]{..., _type == "mention" => { "title": @->title, "href": separe::url(_ref, $lang) }}. A person mention holds only `user`, a user id (null for anonymous readers); GROQ does not resolve it.',
  optionsSchema: { type: 'object', properties: { filter: { type: 'string', title: 'GROQ-lite filter for the picker' }, filterParams: { type: 'object' } } },
  fieldKeys: { to: { type: 'array', items: { type: 'object', properties: { type: { type: 'string' } }, required: ['type'] } },
    people: { type: 'boolean', description: 'People can be mentioned too: { _type: "mention", user: "<user id>" } (without `to`: only people)' } },
})

export const inverseType = defineFieldType({
  name: 'inverse', title: 'Inverse relation', category: 'relational', noValue: true,
  description: 'The other side of a reference field, computed at read time (nothing is stored). Declared with `inverse: { name, title? }` on the reference field; the resolved schema adds it to each target type with `from` and `groq`.',
  // Only the expanded schema carries inverse fields; meta-validation checks the schema as written.
  checkDef: (_f, ctx) => [{ path: `${ctx.path}.type`, message: 'An inverse field is not declared by itself: add "inverse": { "name": "<field name>", "title"?: "…" } to the reference field on the other type' }],
  tsType: () => 'never',
  agentHint: () => 'no value (computed from the other type\'s reference field; do not write it). Change the relation by editing the reference field on the other document',
  describe: (f) => `←${f.from ? `${f.from.type}.${f.from.path}` : '?'} (inverse, computed)`,
  groq: 'Not stored: query it with the field\'s `groq` expression from the schema, e.g. "tasks": *[_type == "task" && project._ref == ^._id].',
})
