// TES-477: visibility inherited down a page tree. A page of a tree type with `perDocumentVisibility` that has no
// `_visibility` of its own takes the one of its nearest ancestor that has; with no such ancestor the type default applies.
//
// The model: `_visibility` on a page means "set on this page" (explicit), its absence means "inherit". What a page
// inherits is resolved when the tree or a visibility changes and stored on the page in the server-managed system field
// `_inheritedVisibility` (absent: nothing to inherit). Reads never walk the tree: `isPrivateDoc()` in
// src/content/visibility.ts stays one pure question about one document, so every read path, every cache and every
// before/after comparison (webhooks, live events, the public ETag, the route index) is right without knowing about
// trees, and a path somebody forgets cannot leak. The cost is paid by the rare write: a page whose inherited visibility
// changes is written again in the same transaction, with history and the usual events, exactly like a page whose own
// switch was flipped.
//
// Versions. A page's published version inherits along the published tree, its draft along the drafts tree (a draft
// that moved under another parent is a pending move). Two rules keep that safe:
//  - a draft is private whenever its published version is: moving a draft out of a private section does not open it
//    to readers without the grant before the move is published;
//  - an ancestor that exists in one version only is used for both trees.
import type { Doc } from '../query/index.ts'
import type { Visibility } from '../forms/types.ts'
import { inheritedVisibility, ownVisibility, privacyOf } from '../content/visibility.ts'
import type { SchemaIndex } from '../schema/builtins.ts'
import { parentOf } from '../taxonomy/hierarchy.ts'
import { baseOf, isDraftId } from '../lib/names.ts'

const DRAFT = 'drafts.'

/**
 * What each document of one tree type inherits, by its stored id (`drafts.` included): `'public'`, `'private'` or
 * undefined (its own choice, or nothing to inherit). `docs` are every stored version of the type; `def` is the type's
 * default. One pass with memoized ancestor chains: linear in the number of pages, whatever the depth.
 */
export function inheritedVisibilities(docs: Iterable<Doc>, def: Visibility): Map<string, Visibility | undefined> {
  const byId = new Map<string, Doc>()
  for (const d of docs) byId.set(d._id, d)
  const of = inheritedResolver((id) => byId.get(id), def)
  const out = new Map<string, Visibility | undefined>()
  for (const d of byId.values()) out.set(d._id, of(d))
  return out
}

/**
 * What one stored version of a page inherits, with `get` (stored id → the version of a page of the same type, in the
 * state being resolved). Ancestor chains are memoized for the life of the returned function: one state only.
 */
function inheritedResolver(get: (id: string) => Doc | undefined, def: Visibility): (d: Doc) => Visibility | undefined {
  const node = { pub: (b: string) => get(b) ?? get(DRAFT + b), draft: (b: string) => get(DRAFT + b) ?? get(b) }
  const memo = { pub: new Map<string, Visibility | undefined>(), draft: new Map<string, Visibility | undefined>() }
  /** The choice that applies at page `b` in one tree: its own, else its parent's (undefined: nobody up the chain chose). */
  const resolve = (tree: 'pub' | 'draft', b: string): Visibility | undefined => {
    const seen = memo[tree]
    const path = new Set<string>()
    let cur: string | null = b
    let found: Visibility | undefined
    while (cur) {
      if (seen.has(cur)) { found = seen.get(cur); break }
      const d = node[tree](cur)
      if (!d || path.has(cur)) break // a missing parent or a (pre-existing, invalid) cycle: nothing to inherit
      path.add(cur)
      const own = ownVisibility(d)
      if (own) { found = own; break }
      cur = parentOf(d)
    }
    for (const p of path) seen.set(p, found)
    return found
  }
  const above = (tree: 'pub' | 'draft', d: Doc): Visibility | undefined => {
    const p = parentOf(d)
    return p && p !== baseOf(d._id) ? resolve(tree, p) : undefined
  }
  return (d) => {
    if (ownVisibility(d)) return undefined
    if (!isDraftId(d._id)) return above('pub', d)
    let v = above('draft', d)
    const pub = get(baseOf(d._id))
    // The draft of a page whose published version is private stays private (a pending move out of a private section).
    if (pub && (v ?? def) !== 'private' && (ownVisibility(pub) ?? above('pub', pub) ?? def) === 'private') v = 'private'
    return v
  }
}

/**
 * TES-509: the pages at and below `roots` (base ids) whose stored `_inheritedVisibility` is out of date, as they must
 * be stored (copies). A write that creates, deletes or moves pages, or changes a page's own switch, can change what
 * those pages and their descendants inherit, and nothing else: it resolves them instead of the whole type (about 13 ms
 * per write at 50,000 pages). `get` is the state after the write (stored id → a version of a page of the type);
 * `children` names the stored ids (either version) whose parent is a base id. Equal to `staleInherited` over the whole
 * type when the rest of the type was consistent (test/visibility-inherit.test.ts checks it on random trees).
 */
export function staleInheritedBelow(roots: Iterable<string>, get: (id: string) => Doc | undefined, children: (base: string) => Iterable<string>, def: Visibility): Doc[] {
  const of = inheritedResolver(get, def)
  const seen = new Set<string>()
  const queue = [...roots]
  const out: Doc[] = []
  while (queue.length) {
    const b = queue.pop()!
    if (seen.has(b)) continue
    seen.add(b)
    for (const id of [b, DRAFT + b]) {
      const d = get(id)
      if (!d) continue
      const next = withInherited(d, of(d))
      if (next !== d) out.push(next)
    }
    for (const c of children(b)) queue.push(baseOf(c))
  }
  return out
}

/** `d` with `_inheritedVisibility` set to `v` (removed when undefined); `d` itself when it already says so. */
export function withInherited<T extends Doc>(d: T, v: Visibility | undefined): T {
  if (inheritedVisibility(d) === v && (v !== undefined || !('_inheritedVisibility' in d))) return d
  const next = { ...d } as Doc
  if (v) next._inheritedVisibility = v
  else delete next._inheritedVisibility
  return next as T
}

/**
 * The documents of one tree type whose stored `_inheritedVisibility` is out of date, as they must be stored (copies).
 * Empty when the type is consistent, which is the common case: callers run it after every write that could matter.
 */
export function staleInherited(docs: Iterable<Doc>, def: Visibility): Doc[] {
  const list = [...docs]
  const want = inheritedVisibilities(list, def)
  const out: Doc[] = []
  for (const d of list) {
    const next = withInherited(d, want.get(d._id))
    if (next !== d) out.push(next)
  }
  return out
}

/**
 * The ancestor a page inherits its visibility from: the nearest one with its own `_visibility`, looked up through
 * `get` (base id → the version the reader sees). null when the page inherits nothing, or the ancestor is out of reach.
 */
export function inheritedFrom(d: Doc, get: (id: string) => Doc | undefined): string | null {
  const seen = new Set<string>([baseOf(d._id)])
  let cur = parentOf(d)
  while (cur && !seen.has(cur)) {
    seen.add(cur)
    const p = get(cur)
    if (!p || p._type !== d._type) return null
    if (ownVisibility(p)) return cur
    cur = parentOf(p)
  }
  return null
}

/**
 * Every document of a dataset whose stored `_inheritedVisibility` is out of date, as it must be stored (copies): pages
 * of tree types with per-document visibility, and leftovers on documents of types that no longer inherit.
 */
export function staleInheritedIn(schema: SchemaIndex, docs: Iterable<Doc>): Doc[] {
  const p = privacyOf(schema)
  if (!p.perDocument.size) return []
  const out: Doc[] = []
  const byType = new Map<string, Doc[]>()
  for (const d of docs) {
    if (!p.perDocument.has(d._type)) continue
    if (!p.inheriting.has(d._type)) { if ('_inheritedVisibility' in d) out.push(withInherited(d, undefined)); continue }
    const list = byType.get(d._type)
    if (list) list.push(d)
    else byType.set(d._type, [d])
  }
  for (const [t, list] of byType) out.push(...staleInherited(list, p.perDocument.get(t)!))
  return out
}

/**
 * 0.63 review: what a version of a page that is not stored in the dataset (a release version) inherits: the choice of
 * its nearest ancestor that has one, through `get` (base id → the page as the version's readers see the tree).
 */
export function versionInherited(d: Doc, get: (id: string) => Doc | undefined): Visibility | undefined {
  const from = inheritedFrom(d, get)
  return from ? ownVisibility(get(from)!) : undefined
}

/** Bring a whole document set (an import, a restore, a promotion) in line, in place. Returns how many documents changed. */
export function reinherit(schema: SchemaIndex, docs: Map<string, Doc>): number {
  const stale = staleInheritedIn(schema, docs.values())
  for (const d of stale) docs.set(d._id, d)
  return stale.length
}
