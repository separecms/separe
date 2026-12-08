// Drag-and-drop projection shared by the taxonomy tree manager (WS-H) and the page tree view (0.37, K1): where a
// dragged row lands (dnd-kit sortable-tree approach): the vertical slot from `over`, the depth from the x offset.
import { arrayMove } from '@dnd-kit/sortable'

export const INDENT = 20

export interface TreeRow { id: string; depth: number; parent: string | null }
export interface Projection { depth: number; parent: string | null; index: number }

/** `indent`: px per level of the list being dragged in (the Notion-style sidebar indents 12 px). */
export function projectDrop<T extends TreeRow>(items: T[], activeId: string, overId: string, offset: number, maxDepth: number, indent = INDENT): Projection {
  const from = items.findIndex((x) => x.id === activeId), to = items.findIndex((x) => x.id === overId)
  const moved = arrayMove(items, from, to)
  const active = items[from]
  const prev = moved[to - 1], next = moved[to + 1]
  const wanted = active.depth + Math.round(offset / indent)
  const max = Math.min(prev ? prev.depth + 1 : 0, maxDepth)
  const min = next ? Math.min(next.depth, max) : 0
  const depth = Math.max(min, Math.min(max, wanted))
  let parent: string | null = null
  if (depth > 0 && prev) {
    if (depth === prev.depth) parent = prev.parent
    else if (depth > prev.depth) parent = prev.id
    else parent = moved.slice(0, to).reverse().find((x) => x.depth === depth)?.parent ?? null
  }
  return { depth, parent, index: to }
}

/** After a drop: the sibling to place the row before (or after), from the projected list. */
export function dropNeighbours<T extends TreeRow>(items: T[], activeId: string, p: Projection): { before?: string; after?: string; unchanged: boolean } {
  const moved = arrayMove(items, items.findIndex((x) => x.id === activeId), p.index)
  const at = moved.findIndex((x) => x.id === activeId)
  const sib = (dir: 1 | -1) => { for (let i = at + dir; i >= 0 && i < moved.length; i += dir) { const x = moved[i]; if (x.depth < p.depth) return undefined; if (x.depth === p.depth && x.id !== activeId) return x } }
  const next = sib(1), prev = sib(-1)
  const t = items.find((x) => x.id === activeId)!
  const unchanged = p.parent === (t.depth === 0 ? null : t.parent) && at === items.findIndex((x) => x.id === activeId)
  return { ...(next ? { before: next.id } : prev ? { after: prev.id } : {}), unchanged }
}
