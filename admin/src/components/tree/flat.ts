// TES-727: the Studio's own trees (the taxonomy manager, the page tree) hold their rows as one flat list in display
// order, each with its depth, parent and ancestor path, and render them with SortableTree. These helpers turn a move
// the tree reports ({ id, parent, index }) into the body of the server's move route and into the list as it looks after
// the move (shown until the server's tree arrives). Pure (no imports), so test/tree-flat.test.ts runs it under Node.

/** A row of a flat tree: `path` holds the ancestor ids (root first), `children` the number of child rows. */
export interface FlatNode { id: string; parent: string | null; depth: number; path: string[]; children: number }

/** The move SortableTree reports: `id` becomes the child of `parent` (null: top level) at `index` among its other children. */
export interface FlatMove { id: string; parent: string | null; index: number }

/** The body of a tree move route: the new parent (left out when it stays) and the sibling to stand before or after. */
export interface MoveBody { id: string; parent?: string | null; before?: string; after?: string }

/** A row's parent as the tree shows it (a top-level row whose parent is missing or unreadable counts as top level). */
export const parentOf = (n: FlatNode): string | null => (n.depth === 0 ? null : n.parent)

/** Child rows per parent id (null: the top level), in display order. */
export function childrenMap<T extends FlatNode>(nodes: T[]): Map<string | null, T[]> {
  const out = new Map<string | null, T[]>()
  for (const n of nodes) {
    const key = parentOf(n)
    const list = out.get(key)
    if (list) list.push(n)
    else out.set(key, [n])
  }
  return out
}

/** A move as the server's move route takes it. The parent is sent only when it changes. */
export function moveBody<T extends FlatNode>(nodes: T[], m: FlatMove): MoveBody {
  const self = nodes.find((n) => n.id === m.id)
  const siblings = nodes.filter((n) => n.id !== m.id && parentOf(n) === m.parent)
  const before = siblings[m.index]
  const after = before ? undefined : siblings[Math.min(m.index, siblings.length) - 1]
  return {
    id: m.id,
    ...(self && parentOf(self) === m.parent ? {} : { parent: m.parent }),
    ...(before ? { before: before.id } : after ? { after: after.id } : {}),
  }
}

/** The list after a move: the row and its subtree at their new place and depth, the child counts of both parents updated. */
export function applyFlatMove<T extends FlatNode>(nodes: T[], m: FlatMove): T[] {
  const moved = nodes.find((n) => n.id === m.id)
  if (!moved) return nodes
  const inside = (n: T) => n.path.includes(m.id)
  const rest = nodes.filter((n) => n.id !== m.id && !inside(n))
  const par = m.parent ? rest.find((n) => n.id === m.parent) : undefined
  if (m.parent && !par) return nodes // the new parent is the row itself, one of its own, or unknown
  const depth = par ? par.depth + 1 : 0
  const path = par ? [...par.path, par.id] : []
  const siblings = rest.filter((n) => parentOf(n) === (par ? par.id : null))
  let at = rest.length
  const before = siblings[m.index]
  if (before) at = rest.indexOf(before)
  else {
    // After the last sibling and its subtree, or right after the parent, or at the end.
    const last = siblings[siblings.length - 1] ?? par
    if (last) { at = rest.indexOf(last) + 1; while (at < rest.length && rest[at].path.includes(last.id)) at++ }
  }
  const cut = moved.path.length
  const placed: T[] = [
    { ...moved, depth, parent: par ? par.id : null, path },
    ...nodes.filter(inside).map((n) => ({ ...n, depth: n.depth - moved.depth + depth, path: [...path, m.id, ...n.path.slice(cut + 1)] })),
  ]
  const out = [...rest.slice(0, at), ...placed, ...rest.slice(at)]
  const from = parentOf(moved)
  if (from === m.parent) return out
  return out.map((n) => (n.id === from ? { ...n, children: Math.max(0, n.children - 1) } : n.id === m.parent ? { ...n, children: n.children + 1 } : n))
}
