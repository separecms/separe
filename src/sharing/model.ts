// TES-556: restricted documents, the model. A document can be shared with chosen people only (like a Notion page). The
// rows live in two tables (migration 080): `restricted_documents` restricts a document by its base id, and
// `document_access` lists its people with a level. Both belong to the document, not to a version: drafts, the
// published version, release versions, revisions and the Trash are restricted alike, and restoring an old revision
// never brings back an old list.
//
// The rules (docs/guides/access-control/document-sharing.md):
//  - A restricted document is private (src/content/visibility.ts isPrivateDoc): it never reaches a website, an anonymous
//    reader, a feed or a sitemap. Restricting needs a type that can hold private documents, and sets `_visibility:
//    "private"` on types with per-document visibility; the write pipeline refuses to make it public while restricted.
//  - Among the project's members it is read only by its people (any level) and by project admins (admins, owners,
//    organization administrators, the instance admin, admin tokens and the server's own work). Tokens without a person
//    never read it; an agent credential acting for a person reads what that person reads.
//  - Pages below a restricted page (tree types) are restricted to the same people, unless they have their own list;
//    the nearest restricted page up the tree decides. A page explicitly set public stops the inheritance (making a
//    page public below a restricted one needs `full` on it).
//  - Levels: view (read, and read its discussions), comment (also comment), edit (also write and, with the role's
//    permission, publish), full (also change who has access). The level never adds a permission the role lacks.
//
// This file is pure: the read rule is a function of the rows and the documents, so the content views, the write
// pipeline and every reader ask the same question (src/sharing/service.ts wires it to the store).
import type { Doc } from '../query/index.ts'
import { parentOf } from '../taxonomy/hierarchy.ts'
import { ownVisibility } from '../content/visibility.ts'
import { baseOf, isDraftId } from '../lib/names.ts'

export const ACCESS_LEVELS = ['view', 'comment', 'edit', 'full'] as const
export type AccessLevel = (typeof ACCESS_LEVELS)[number]

export const isAccessLevel = (v: unknown): v is AccessLevel => typeof v === 'string' && (ACCESS_LEVELS as readonly string[]).includes(v)
/** Is `have` at least `need`? */
export const atLeast = (have: AccessLevel | null | undefined, need: AccessLevel): boolean => !!have && ACCESS_LEVELS.indexOf(have) >= ACCESS_LEVELS.indexOf(need)
/** The lower of two levels. */
export const lowerOf = (a: AccessLevel, b: AccessLevel): AccessLevel => (ACCESS_LEVELS.indexOf(a) <= ACCESS_LEVELS.indexOf(b) ? a : b)

/** One restricted document's list: the people (user id → level). The document id is the base id. */
export interface AccessList { id: string; people: ReadonlyMap<string, AccessLevel> }

/** The rows of one dataset: restricted base id → its list. */
export type DatasetAccess = ReadonlyMap<string, AccessList>

const DRAFT = 'drafts.'

/**
 * The lists that apply to each document of a dataset that has restricted documents, by base id: its own list, or the
 * lists it inherits down page trees (its published version's and its draft's tree, both apply: a draft that moved out
 * of a restricted section is not opened by the move before it is published). A document absent from the result is not
 * restricted. `docs` are every stored version; `inherits(type)`: pages of that type inherit (tree types).
 */
export function restrictedIn(docs: Iterable<Doc>, rows: DatasetAccess, inherits: (type: string) => boolean): Map<string, AccessList[]> {
  const out = new Map<string, AccessList[]>()
  if (!rows.size) return out
  const byId = new Map<string, Doc>()
  const tree: Doc[] = []
  for (const d of docs) {
    byId.set(d._id, d)
    if (inherits(d._type)) tree.push(d)
  }
  for (const id of rows.keys()) out.set(id, [rows.get(id)!])
  const walk = listWalker((id) => byId.get(id), rows)
  for (const d of tree) {
    const base = baseOf(d._id)
    if (rows.has(base)) continue
    const l = walk(d)
    if (!l) continue
    const have = out.get(base)
    if (!have) out.set(base, [l])
    else if (!have.includes(l)) have.push(l)
  }
  return out
}

/**
 * The list one stored version inherits along its own tree (published versions along the published tree, drafts along
 * the drafts tree; an ancestor that exists in one version only is used for both): the nearest ancestor with a list of
 * its own, never past a page explicitly set public, nor past a page of another type. Memoized per state.
 */
export function listWalker(get: (id: string) => Doc | undefined, rows: DatasetAccess): (d: Doc) => AccessList | null {
  const memo = { pub: new Map<string, AccessList | null>(), draft: new Map<string, AccessList | null>() }
  const node = { pub: (b: string) => get(b) ?? get(DRAFT + b), draft: (b: string) => get(DRAFT + b) ?? get(b) }
  const resolve = (kind: 'pub' | 'draft', start: string, type: string): AccessList | null => {
    const seen = memo[kind]
    const path: string[] = []
    let cur: string | null = start
    let found: AccessList | null = null
    while (cur) {
      if (seen.has(`${type}|${cur}`)) { found = seen.get(`${type}|${cur}`)!; break }
      if (path.includes(cur)) break // a (pre-existing, invalid) cycle
      const own = rows.get(cur)
      if (own) { found = own; break }
      const p = node[kind](cur)
      if (!p || p._type !== type || ownVisibility(p) === 'public') break
      path.push(cur)
      cur = parentOf(p)
    }
    for (const p of path) seen.set(`${type}|${p}`, found)
    return found
  }
  return (d) => {
    if (rows.has(baseOf(d._id))) return rows.get(baseOf(d._id))!
    if (ownVisibility(d) === 'public') return null
    const p = parentOf(d)
    if (!p || p === baseOf(d._id)) return null
    return resolve(isDraftId(d._id) ? 'draft' : 'pub', p, d._type)
  }
}

/** The lists one base id is held to, in a state given by `get` (the write pipeline's working state). */
export function listsOf(base: string, get: (id: string) => Doc | undefined, rows: DatasetAccess, inherits: (type: string) => boolean): AccessList[] {
  const own = rows.get(base)
  if (own) return [own]
  const walk = listWalker(get, rows)
  const out: AccessList[] = []
  for (const id of [base, DRAFT + base]) {
    const d = get(id)
    if (!d || !inherits(d._type)) continue
    const l = walk(d)
    if (l && !out.includes(l)) out.push(l)
  }
  return out
}

/** A stable key of a set of lists (the write pipeline compares a document's lists before and after a write). */
export const listsKey = (lists: readonly AccessList[]): string => lists.map((l) => l.id).sort().join(',')

/**
 * The level a person has on a document held to `lists` (every list must name them; the lowest level wins). null:
 * no access. Callers handle admins and the server's own work before asking.
 */
export function levelIn(lists: readonly AccessList[], person: string | null): AccessLevel | null {
  if (!lists.length) return 'full'
  if (!person) return null
  let level: AccessLevel = 'full'
  for (const l of lists) {
    const x = l.people.get(person)
    if (!x) return null
    level = lowerOf(level, x)
  }
  return level
}
