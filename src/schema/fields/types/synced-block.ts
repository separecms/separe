// TES-482 (N4): synced blocks, as in Notion. A block of rich text that shows the body of another document (the
// "original"), so one piece of content (support contacts, a disclaimer, a call to action) is edited once and shows the
// same in every page that holds it. A block member of a Portable Text field:
//   of: [{ type: 'block' }, { type: 'syncedBlock', to: [{ type: 'snippet' }] }]
// Its value is a weak reference and nothing else: { _type: "syncedBlock", _key, _ref: "<id of the original>", _weak: true }.
// The original is an ordinary document of a type in `to` with a rich-text body (its `editor.body`, else its first
// Portable Text field). Nothing is copied: every reader resolves the original with their own access (GROQ `@->`,
// get_document { format: "text" }, the Studio), so a private original shows nothing to anonymous readers. A synced block may not include
// itself, directly or through other synced blocks (synced_block_cycle), in drafts or published versions; it may lead
// to at most 100 originals (synced_block_limit). Backlinks list the pages that hold one
// (kind "synced"), which is the "Synced in N pages" count.
import { STOP, defineFieldType, json, type AnyField, type FieldIssue } from '../registry.ts'
import { isObj } from '../../../lib/json.ts'
import { checkTargets } from '../check.ts'
import { DOC_URL } from './mention.ts'

const targets = (f: AnyField) => (f.to ?? []).map((t) => t.type)

/** Review: the most originals one synced block may lead to through the synced blocks of other originals (the cycle check walks them all). */
export const SYNCED_MAX_NODES = 100

/** The rich-text field of an original's type: `editor.body`, else the first top-level Portable Text field. */
export function syncedBodyField(type: { fields?: unknown[]; editor?: unknown } | undefined): string | undefined {
  if (!type || !Array.isArray(type.fields)) return undefined
  const isPt = (f: unknown) => isObj(f) && f.type === 'array' && Array.isArray(f.of) && f.of.some((m) => isObj(m) && m.type === 'block')
  const named = isObj(type.editor) && typeof type.editor.body === 'string' ? type.editor.body : undefined
  const f = (named ? type.fields.find((x) => isObj(x) && x.name === named && isPt(x)) : undefined) ?? type.fields.find(isPt)
  return isObj(f) && typeof f.name === 'string' ? f.name : undefined
}

/** Loose input → { _type: "syncedBlock", _ref, _weak: true }: an id, "doc:<id>", { ref }, { _ref }; "drafts." is dropped. */
export function normalizeSynced(v: unknown): unknown {
  if (typeof v === 'string' && v.trim()) {
    const m = DOC_URL.exec(v.trim())
    return { _type: 'syncedBlock', _ref: (m ? m[1] : v.trim()).replace(/^drafts\./, ''), _weak: true }
  }
  if (!isObj(v)) return v
  v._type = 'syncedBlock'
  if (typeof v._ref !== 'string') {
    const r = v.ref ?? v.original ?? v.reference ?? v.id
    const id = typeof r === 'string' ? r : isObj(r) && typeof r._ref === 'string' ? r._ref : undefined
    if (id) { v._ref = id; delete v.ref; delete v.original; delete v.reference; delete v.id }
  }
  if (typeof v._ref === 'string') v._ref = v._ref.replace(/^doc:/, '').replace(/^drafts\./, '')
  v._weak = true
  // Nothing of the original is stored with the block: content and titles are read live, with the reader's access.
  for (const k of ['content', 'body', 'title', 'text']) delete v[k]
  return v
}

/** The `_ref`s of the synced blocks anywhere in a value. */
export function syncedRefs(v: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 32) return out
  if (Array.isArray(v)) for (const x of v) syncedRefs(x, out, depth + 1)
  else if (isObj(v)) {
    if (v._type === 'syncedBlock' && typeof v._ref === 'string') out.push(v._ref.replace(/^drafts\./, ''))
    else for (const [k, x] of Object.entries(v)) if (!k.startsWith('_')) syncedRefs(x, out, depth + 1)
  }
  return out
}

export const syncedBlockType = defineFieldType({
  name: 'syncedBlock', title: 'Synced block', category: 'relational', memberOnly: true,
  description: 'A block of rich text that shows the body of another document, the original, kept in sync like a Notion synced block: { _type: "syncedBlock", _key, _ref: "<id of the original>", _weak: true }. ' +
    'Only valid as a Portable Text member: of: [{ type: "block" }, { type: "syncedBlock", to: [{ type: "<type with a rich-text body>" }] }]. Nothing of the original is stored in the page; readers resolve it with their own access.',
  checkDef(f, ctx) {
    if (!ctx.member) return [{ path: `${ctx.path}.type`, message: '"syncedBlock" is a block of rich text: add { "type": "syncedBlock", "to": [{ "type": "<document type>" }] } to a Portable Text field\'s "of", next to { "type": "block" }' }]
    if (f.name !== undefined) return [{ path: `${ctx.path}.name`, message: '"syncedBlock" takes no name: its blocks are always { "_type": "syncedBlock" }. Remove "name"' }]
    const out = checkTargets(f.to, `${ctx.path}.to`, ctx.documentTypes)
    if (out.length) return out
    ;(f.to ?? []).forEach((t, i) => {
      const def = ctx.typeDefs.get(t.type)
      if (def && !syncedBodyField(def as never)) out.push({ path: `${ctx.path}.to[${i}].type`, message: `"${t.type}" has no rich-text field to sync: give it a Portable Text field (an array with { "type": "block" }), e.g. "body"` })
    })
    return out
  },
  isEmpty: (v) => isObj(v) && (typeof v._ref !== 'string' || !v._ref),
  validate(value, f, ctx) {
    if (!isObj(value)) return [ctx.mismatch('{"_type":"syncedBlock","_ref":"<id>"}', value)]
    if (typeof value._ref !== 'string' || !value._ref) return [{ code: 'required', level: 'error', at: '_ref', stop: true, message: 'Pick the original this block shows', hint: 'Set _ref to the id of a document of the types in "to" (list_synced_block_usages lists them), or create one with create_document' }]
    const out: FieldIssue[] = []
    if (!ctx.reference({ type: 'reference', to: f.to ?? [], weak: true }, value)) return [STOP]
    const self = typeof ctx.document?._id === 'string' ? ctx.document._id.replace(/^drafts\./, '') : undefined
    if (self && ctx.syncedRefs) {
      // Through the originals' own synced blocks (their current versions, drafts included), breadth first.
      // Review: the whole graph, not a few levels: breadth first with a visited set, through the originals' synced
      // blocks in their drafts and their published versions (ctx.syncedRefs gives both), so neither a long chain nor
      // a cycle that a publish would close gets through. Past SYNCED_MAX_NODES originals the block is refused.
      const seen = new Set<string>()
      const queue: { id: string; depth: number }[] = [{ id: value._ref, depth: 0 }]
      for (let q = 0; q < queue.length; q++) {
        const { id, depth } = queue[q]
        if (id === self) { out.push({ code: 'synced_block_cycle', level: 'error', at: '_ref', received: value._ref, message: depth === 0 ? 'A synced block cannot show the document it is in' : `A synced block cannot show itself: "${value._ref}" includes this document through other synced blocks`, hint: 'Pick another original, or remove the synced block that leads back here' }); break }
        if (seen.has(id)) continue
        seen.add(id)
        if (seen.size > SYNCED_MAX_NODES) { out.push({ code: 'synced_block_limit', level: 'error', at: '_ref', received: value._ref, message: `"${value._ref}" leads to more than ${SYNCED_MAX_NODES} originals through their synced blocks`, hint: 'Show fewer originals inside originals: a synced block may lead to at most 100 others' }); break }
        for (const next of ctx.syncedRefs(id) ?? []) if (!seen.has(next)) queue.push({ id: next, depth: depth + 1 })
      }
    }
    for (const k of Object.keys(value)) if (!k.startsWith('_')) out.push({ code: 'unknown_field', level: 'warning', at: k, message: 'A synced block stores only _ref: the content is the original\'s' })
    return out
  },
  normalize: (v) => normalizeSynced(v),
  tsType: (f) => `SepareSyncedBlock<${targets(f).map((t) => json(t)).join(' | ') || 'string'}>`,
  agentHint: (f) => `{"_type":"syncedBlock","_ref":"<id of a ${targets(f).join(' or ') || 'document'}>"} between blocks of rich text (Markdown: a line [syncedBlock: doc:<id>]); the content is the original's: get_document { format: "text" } shows it, edit the original to change it everywhere`,
  describe: (f) => `syncedBlock→${targets(f).join('|')}`,
  translatable: () => false,
  groq: 'Resolve the original in the projection: body[]{ ..., _type == "syncedBlock" => { "synced": @->{ _id, body } } } (use the original type\'s body field). A private original resolves to null for readers who may not see it.',
  fieldKeys: { to: { type: 'array', items: { type: 'object', properties: { type: { type: 'string' } }, required: ['type'] } } },
})
