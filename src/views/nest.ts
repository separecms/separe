// 0.54 (TES-448): the "Sub-pages" option of a table view of a tree type (`nested: true`). Pure (no imports), so
// test/views-nest.test.ts runs it directly; src/views/service.ts calls it with every page of the type in the view's sort
// order and the ids that match the view's filters.
//
// - Rows follow the page tree: each page under its parent, siblings in the view's sort order.
// - Filters keep the matching pages plus their ancestors; an ancestor that does not match itself is a `context` row
//   (the Studio dims it), so the tree stays readable.
// - A page's sub-pages show when it is expanded. By default only the top level shows (collapsed); with a filter, the
//   ancestors of matches start expanded so every match is visible. `expand` (ids, or "all") and `collapse` (ids)
//   override the default; `collapse` wins.
// - Paging runs over the visible rows (the server pages after nesting), so every page of the answer is full.

export interface NestInput {
  /** Every page of the type in the view's sort order: id and parent id (null at the top). */
  all: { id: string; parent: string | null }[]
  /** Ids that match the view's filters. */
  matches: ReadonlySet<string>
  /** The view has filters (ancestors of matches then start expanded). */
  filtered: boolean
  expand?: readonly string[] | 'all'
  collapse?: readonly string[]
}

export interface NestedRow {
  id: string
  /** Parent among the rows (null at the top). */
  parent: string | null
  depth: number
  /** Sub-pages under this row (matching pages and ancestors of matches). */
  children: number
  expanded: boolean
  /** Shown only as the ancestor of a match. */
  context: boolean
}

export function nestRows(input: NestInput): NestedRow[] {
  const { all, matches, filtered } = input
  const parentOf = new Map(all.map((d) => [d.id, d.parent]))
  // Matches and their ancestors (a missing parent or a cycle ends the walk).
  const keep = new Set<string>()
  const ancestor = new Set<string>()
  for (const d of all) {
    if (!matches.has(d.id)) continue
    keep.add(d.id)
    const seen = new Set([d.id])
    let p = parentOf.get(d.id) ?? null
    while (p && parentOf.has(p) && !seen.has(p)) {
      seen.add(p)
      keep.add(p)
      ancestor.add(p)
      p = parentOf.get(p) ?? null
    }
  }
  // The parent among the kept pages; a parent cycle in broken data is cut at the first page of the type order in it.
  const parentIn = new Map<string, string | null>()
  for (const d of all) { if (keep.has(d.id)) { const p = parentOf.get(d.id) ?? null; parentIn.set(d.id, p && keep.has(p) && p !== d.id ? p : null) } }
  const rank = new Map(all.map((d, i) => [d.id, i]))
  for (const d of all) {
    if (!keep.has(d.id)) continue
    const path: string[] = []
    let cur: string | null = d.id
    while (cur && !path.includes(cur)) { path.push(cur); cur = parentIn.get(cur) ?? null }
    if (!cur) continue
    const cycle = path.slice(path.indexOf(cur))
    parentIn.set(cycle.reduce((x, y) => ((rank.get(x) ?? 0) <= (rank.get(y) ?? 0) ? x : y)), null)
  }
  const kids = new Map<string | null, string[]>()
  for (const d of all) {
    if (!keep.has(d.id)) continue
    const p = parentIn.get(d.id) ?? null
    const list = kids.get(p) ?? []
    list.push(d.id)
    kids.set(p, list)
  }
  const expandAll = input.expand === 'all'
  const expandIds = new Set(Array.isArray(input.expand) ? input.expand : [])
  const collapseIds = new Set(input.collapse ?? [])
  const open = (id: string) => !collapseIds.has(id) && (expandAll || expandIds.has(id) || (filtered && ancestor.has(id)))

  const out: NestedRow[] = []
  const walk = (parent: string | null, depth: number) => {
    for (const id of kids.get(parent) ?? []) {
      const children = (kids.get(id) ?? []).length
      const expanded = children > 0 && open(id)
      out.push({ id, parent, depth, children, expanded, context: !matches.has(id) })
      if (expanded) walk(id, depth + 1)
    }
  }
  walk(null, 0)
  return out
}
