// TES-415: which desk panes stay open, which collapse to strips and how much room the editor gets. Pure (no React, no
// imports), so test/desk-panes.test.ts runs it under node. The rules (docs/guides/studio/lists-and-views.md § Panes):
//
// - The editor (the flexible column) aims for EDITOR_TARGET: the form is max-w-3xl (768 px) plus room for a scrollbar,
//   plus a plugin side panel when one is docked next to the form. Older panes collapse first until it has that room.
// - The pane next to the editor collapses last: only when keeping it would leave the editor under EDITOR_KEEP.
// - A pane the user collapsed stays collapsed; the pane the user expanded stays open (the others collapse around it),
//   and takes room from the editor down to EDITOR_MIN at most.
// - TES-350: a pane that collapsed for lack of room stays collapsed while a document is open, until the desk is wider
//   than when it collapsed, so narrowing a list never re-opens an older pane under the cursor.
// - 0.54 (TES-447): a flexible column with `focus` (a Notion-style pages home, which has its own sidebar) collapses
//   every older pane to a strip, except the one the user expanded. Not remembered: leaving it restores the panes.
// - TES-793: `fold` panes (the structure left of a type list) fold into the breadcrumb instead: no pane of
//   their own, so the editor or the wide list gets their room. All of them share one strip at the left edge (the way
//   back to them, like the app sidebar's collapsed rail); it shows the nearest folded pane. While one of them is open
//   (expanded) there is no strip: its own Collapse folds it back, so the strip never swaps one pane for another. A crumb opens one (`expanded`); a folded pane that
//   does not fit then folds again rather than becoming a strip. Strips are left for the list next to the editor, and
//   only when it does not fit.
// - The desk never scrolls sideways: when even the strips do not fit, the oldest strips fold into one "more" strip;
//   below that the desk shows one pane at a time.

export const PANE_STRIP = 44
export const EDITOR_TARGET = 784
export const EDITOR_KEEP = 600
export const EDITOR_MIN = 480
export const EMPTY_MIN = 320
export const PANE_MIN = 200

export interface PlanPane { key: string; width: number }

export interface PlanInput {
  /** The desk's width in px (0 before it is measured). */
  width: number
  /** The panes left of the flexible column, oldest first, at their preferred widths. */
  panes: PlanPane[]
  /** A document is open (or opening) in the flexible column. */
  doc: boolean
  /** Room the editor needs on top of its target (a docked plugin side panel). */
  extra?: number
  userCollapsed?: ReadonlySet<string>
  expanded?: string | null
  /** TES-350: pane key → desk width it collapsed at. */
  sticky?: ReadonlyMap<string, number>
  /** The flexible column wants the room: every pane but the expanded one starts collapsed. */
  focus?: boolean
  /** TES-793: panes that fold into the breadcrumb (no strip) unless expanded. */
  fold?: ReadonlySet<string>
}

export interface PanePlan {
  /** 'single': not even one strip and the editor's minimum fit; show the flexible column alone. */
  mode: 'columns' | 'single'
  /** Panes shown as strips (hidden ones are collapsed too). */
  collapsed: Set<string>
  /** The oldest collapsed panes, folded into one "more" strip. */
  hidden: string[]
  /** Rendered width of every open pane (the expanded pane may be narrower than its preferred width). */
  widths: Record<string, number>
  /** Width left for the flexible column. */
  flex: number
  /** TES-793: folded panes (collapsed too): not drawn, no strip of their own. */
  folded: string[]
  /** TES-793: the folded panes' one strip at the left edge: the nearest folded pane, or null (none folded, or one open). */
  foldStrip: string | null
  /** Whether that width was automatically collapsed (not by the user): the keys to remember for TES-350. */
  auto: Set<string>
}

export function planPanes(input: PlanInput): PanePlan {
  const { width, panes, doc, extra = 0, userCollapsed = new Set<string>(), expanded = null, sticky = new Map<string, number>(), focus = false, fold = new Set<string>() } = input
  const widths: Record<string, number> = Object.fromEntries(panes.map((p) => [p.key, p.width]))
  const collapsed = new Set<string>()
  const auto = new Set<string>()
  const hidden: string[] = []
  const folded: string[] = []
  const foldOpen = !!expanded && fold.has(expanded)
  const foldStrip = () => (foldOpen && !folded.includes(expanded!) ? null : [...panes].reverse().find((p) => folded.includes(p.key))?.key ?? null)
  const used = () => panes.reduce((n, p) => n + (hidden.includes(p.key) || folded.includes(p.key) ? 0 : collapsed.has(p.key) ? PANE_STRIP : widths[p.key]), 0) + (hidden.length ? PANE_STRIP : 0) + (foldStrip() ? PANE_STRIP : 0)
  const avail = () => width - used()
  const plan = (mode: PanePlan['mode']): PanePlan => ({ mode, collapsed, hidden, folded, foldStrip: foldStrip(), widths, flex: Math.max(0, avail()), auto })
  // Folded panes fold from the first paint; a collapsed folded pane never becomes a strip.
  const foldAll = () => { for (const p of panes) if (fold.has(p.key) && collapsed.has(p.key) && !folded.includes(p.key)) folded.push(p.key) }
  for (const p of panes) if (fold.has(p.key) && p.key !== expanded) collapsed.add(p.key)
  foldAll()
  // A focused column collapses the older panes from the first paint (before the desk is measured), so nothing shifts.
  if (width <= 0) { if (focus) for (const p of panes) if (p.key !== expanded) collapsed.add(p.key); foldAll(); return plan('columns') }

  const target = doc ? EDITOR_TARGET + extra : EMPTY_MIN
  const keep = doc ? EDITOR_KEEP + extra : EMPTY_MIN
  const floor = doc ? EDITOR_MIN : EMPTY_MIN
  const collapse = (key: string, byRoom = true) => { collapsed.add(key); if (byRoom) auto.add(key) }

  for (const p of panes) {
    if (p.key === expanded) continue
    if (userCollapsed.has(p.key) || focus) collapse(p.key, false)
    else if (doc && (sticky.get(p.key) ?? -1) >= width) collapse(p.key)
  }
  // Oldest first, until the editor has its target; the pane next to it only when the editor would get less than `keep`.
  const neighbour = panes.at(-1)
  for (const p of panes.slice(0, -1)) {
    if (avail() >= target) break
    if (p.key !== expanded && !collapsed.has(p.key)) collapse(p.key)
  }
  if (neighbour && neighbour.key !== expanded && !collapsed.has(neighbour.key) && avail() < keep) collapse(neighbour.key)
  // Still no room for the editor's minimum: the expanded pane narrows down to PANE_MIN, the oldest strips fold into one,
  // and only then does the expanded pane collapse too.
  const open = expanded && widths[expanded] !== undefined && !collapsed.has(expanded) ? expanded : null
  if (open && avail() < floor) widths[open] = Math.max(PANE_MIN, widths[open] - (floor - avail()))
  const foldStrips = () => {
    foldAll()
    for (const p of panes) {
      if (avail() >= floor) break
      if (!collapsed.has(p.key) || hidden.includes(p.key) || folded.includes(p.key)) continue // an open (expanded) pane is never folded away
      const strips = panes.filter((x) => collapsed.has(x.key) && !hidden.includes(x.key) && !folded.includes(x.key)).length
      if (strips + (hidden.length ? 1 : 0) < 2) break
      hidden.push(p.key)
    }
  }
  foldStrips()
  if (open && avail() < floor) { collapse(open); foldStrips() }
  foldAll()
  return plan(avail() >= floor || !panes.length ? 'columns' : 'single')
}
