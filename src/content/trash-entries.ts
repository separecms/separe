// 0.40 (T, TES-387): which documents a write moves to the Trash. Used by the write pipeline (ContentService) and by
// systemCommit (media assets); kept free of service imports so both can use it. A document goes to the Trash when the
// write leaves neither its draft nor its published version and at least one of them existed before. Private types
// (form submissions) and private assets never do: their deletes are erasures.
import type { Doc } from '../query/index.ts'
import type { TrashChild, TrashEntry } from '../store/types.ts'
import type { SchemaIndex } from '../schema/builtins.ts'
import { ASSET_TYPES } from '../schema/builtins.ts'
import { isPrivateType } from './visibility.ts'
import { isNoteType } from '../notes/model.ts' // TES-586
import { documentTitle } from '../schema/title.ts'
import { parentOf } from '../taxonomy/hierarchy.ts'
import { baseOf } from '../lib/names.ts'


/** The display title stored with a Trash entry: the document's title, an asset's title or file name. */
export function trashTitle(schema: SchemaIndex, doc: Doc, locale: string): string | null {
  if (ASSET_TYPES.has(doc._type)) {
    const t = typeof doc.title === 'string' && doc.title.trim() ? doc.title : typeof doc.originalFilename === 'string' ? doc.originalFilename : ''
    return t || null
  }
  return documentTitle(schema.get(doc._type), doc, locale) || null
}

/**
 * 0.43 (TES-389): the child pages this write moved away from a deleted tree page (the tree service's
 * `children: "reparent"`, or a client that moved them in the same request): where they went and their order before.
 */
function movedChildren(base: string, type: string, upserts: Doc[], before: (id: string) => Doc | undefined): TrashChild[] {
  const out = new Map<string, TrashChild>()
  for (const u of upserts) {
    if (u._type !== type) continue
    const prev = before(u._id)
    if (!prev || parentOf(prev) !== base || parentOf(u) === base) continue
    const id = baseOf(u._id)
    // The published version's order wins when both versions moved.
    if (out.has(id) && u._id !== id) continue
    out.set(id, { id, parent: parentOf(u), order: typeof prev.order === 'number' ? prev.order : null })
  }
  return [...out.values()]
}

/**
 * @param before the committed state (raw documents)
 * @param exists whether an id exists after the write
 * @param upserts the documents this write saves (0.43: re-parented child pages are recorded with a deleted tree page)
 */
export function trashEntries(o: { schema: SchemaIndex; locale: string; deletes: string[]; before: (id: string) => Doc | undefined; exists: (id: string) => boolean; upserts?: Doc[] }): TrashEntry[] {
  const out: TrashEntry[] = []
  const seen = new Set<string>()
  for (const id of o.deletes) {
    const base = baseOf(id)
    if (seen.has(base)) continue
    seen.add(base)
    if (o.exists(base) || o.exists(`drafts.${base}`)) continue
    const published = o.before(base) ?? null
    const draft = o.before(`drafts.${base}`) ?? null
    const ref = draft ?? published
    if (!ref) continue
    // TES-586: notes and notebooks are private but do go to the Trash (only the notes routes list and restore them).
    if (ASSET_TYPES.has(ref._type) ? ref.private === true : isPrivateType(o.schema.get(ref._type)) && !isNoteType(ref._type)) continue
    const children = o.upserts?.length && o.schema.get(ref._type)?.tree ? movedChildren(base, ref._type, o.upserts, o.before) : []
    out.push({ id: base, type: ref._type, title: trashTitle(o.schema, ref, o.locale), published, draft, ...(children.length ? { children } : {}) })
  }
  return out
}
