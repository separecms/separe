// TES-911: the one walker of relations. A relation is any place where a document points at another one: a reference
// field (single, a list, inside objects, a taxonomy term, a person of a byline, a link field, a point of an image), a
// mention or an internal link in rich text, a synced block, a relation property of a note's own, or the page tree's
// parent. They are stored in different shapes; this file is the only one that tells them apart. Backlinks
// (src/content/backlinks.ts) and the relation graph (src/content/graph.ts) both read documents through it, so a new way
// to point at a document is added here once.
//
// It reads one document as it is handed over and says nothing about access: callers pass documents of their own view
// and look the targets up in it.
import type { Doc } from '../query/index.ts'
import type { TypeDef } from '../schema/types.ts'
import { isObj } from '../lib/json.ts'
import { baseOf } from '../lib/names.ts'
import { editorOptions } from '../editor/expand.ts'

/** TES-482 (N4): `synced`: a synced block that shows the target (the target is its original). */
export type RelationKind = 'field' | 'mention' | 'link' | 'extra' | 'parent' | 'synced'
export const RELATION_KINDS: readonly RelationKind[] = ['field', 'mention', 'link', 'extra', 'parent', 'synced']

/** A Portable Text block with the child (a mention) or the mark (a link) that points at the target. */
export interface RelationText { block: { children: unknown[] }; child?: number; mark?: string }

/** One place a document points at another. */
export interface Relation {
  /** The published id of the document it points at. */
  target: string
  kind: RelationKind
  /** The top-level field that holds it (`extraProperties` for a note's own property). */
  field: string
  /** The field's title; extra: the property's name. */
  title: string
  /** A reference inside an inline object of a text block (backlinks do not list these). */
  inline?: true
  /** With `detail`: mention, link: the `_key` of the block it is in; synced: the synced block's own `_key`. */
  block?: string
  /** With `detail`: mention, link, synced: its keyed path (works in patch set/unset). */
  path?: string
  /** mention, link: the block of the target it points at, when it names one. */
  targetBlock?: string
  /** With `detail`: mention, link: where it stands in the text, for a snippet. */
  text?: RelationText
}

const MAX_DEPTH = 32

const isBlock = (v: unknown): v is { _key?: string; children: unknown[]; markDefs?: unknown[] } => isObj(v) && v._type === 'block' && Array.isArray(v.children)
const refOf = (v: unknown): string | null => (isObj(v) && typeof v._ref === 'string' && v._ref ? baseOf(v._ref) : null)
const keyOf = (v: unknown): string | undefined => (isObj(v) && typeof v._key === 'string' ? v._key : undefined)
const step = (v: unknown, i: number) => { const k = keyOf(v); return k === undefined ? `[${i}]` : `[_key==${JSON.stringify(k)}]` }

/**
 * Every relation of `doc`, in document order. `detail` adds the block, the path and the text of relations in rich text
 * (backlinks show them; the graph does not pay for them).
 */
export function eachRelation(doc: Doc, type: TypeDef | undefined, visit: (r: Relation) => void, opts: { detail?: boolean } = {}): void {
  const detail = opts.detail === true
  const noteProperties = !!editorOptions(type)?.noteProperties
  for (const name in doc) {
    const value = doc[name]
    if (name.startsWith('_') || value === null || typeof value !== 'object') continue
    const title = type?.fields?.find((f) => f.name === name)?.title ?? name
    // The page tree's parent: structure, not a link.
    if (name === 'parent' && type?.tree && refOf(value)) { visit({ target: refOf(value)!, kind: 'parent', field: name, title }); continue }
    // Relation properties of a note's own (the note type's extraProperties).
    if (name === 'extraProperties' && noteProperties && Array.isArray(value)) {
      for (const p of value) {
        if (!isObj(p) || !Array.isArray(p.value)) continue
        for (const target of new Set(p.value.map(refOf))) if (target) visit({ target, kind: 'extra', field: name, title: typeof p.name === 'string' ? p.name : '' })
      }
      continue
    }
    const emit = (r: Pick<Relation, 'target' | 'kind'> & Partial<Relation>, inline: boolean) => visit({ field: name, title, ...r, ...(inline ? { inline: true as const } : {}) })
    const walk = (v: unknown, path: string, depth: number, inline: boolean): void => {
      if (depth > MAX_DEPTH || v === null || typeof v !== 'object') return
      if (Array.isArray(v)) { v.forEach((x, i) => walk(x, detail ? `${path}${step(x, i)}` : '', depth + 1, inline)); return }
      const o = v as Record<string, unknown>
      if (isBlock(o)) {
        const block = keyOf(o)
        const place = (at: string, text: Omit<RelationText, 'block'>) => (detail ? { ...(block ? { block } : {}), path: `${path}.${at}`, text: { block: o, ...text } } : {})
        o.children.forEach((c, i) => {
          if (!isObj(c)) return
          if (c._type !== 'mention') { if (c._type !== 'span') walk(c, detail ? `${path}.children${step(c, i)}` : '', depth + 1, true); return }
          const target = refOf(c)
          if (target) emit({ target, kind: 'mention', ...place(`children${step(c, i)}`, { child: i }), ...(typeof c.block === 'string' ? { targetBlock: c.block } : {}) }, inline)
        })
        ;(Array.isArray(o.markDefs) ? o.markDefs : []).forEach((d, i) => {
          if (!isObj(d)) return
          const target = refOf(d.reference)
          if (target) emit({ target, kind: 'link', ...place(`markDefs${step(d, i)}`, { mark: keyOf(d) }), ...(typeof d.block === 'string' ? { targetBlock: d.block } : {}) }, inline)
        })
        return
      }
      const target = refOf(o)
      if (target && o._type === 'syncedBlock') { emit({ target, kind: 'synced', ...(detail ? { ...(keyOf(o) !== undefined ? { block: keyOf(o) } : {}), path } : {}) }, inline); return } // TES-482 (N4)
      if (target) emit({ target, kind: 'field' }, inline)
      for (const k in o) if (k !== '_ref') walk(o[k], detail ? `${path}.${k}` : '', depth + 1, inline)
    }
    walk(value, name, 0, false)
  }
}
