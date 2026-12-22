// TES-911: where the points of the relation map go: a force layout (d3-force) without its timer. Points of one group
// (a type) start together and are drawn to a place of their own, so types read as areas; the document in the middle of
// a neighbourhood stays there. The start is computed and d3's random source is seeded, so the same data gives the same map.
import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type Simulation, type SimulationLinkDatum, type SimulationNodeDatum } from 'd3-force'

export interface MapPoint {
  id: string
  /** Points of one group sit together. */
  group: string
  label: string
  /** A second line under the name (the map by type). */
  sub?: string
  r: number
  colour: string
  /** An outline instead of a filled point (a document that was never published). */
  hollow?: boolean
  /** The more, the sooner its name shows. */
  weight: number
}
export interface MapLine { from: string; to: string; width: number; arrow?: boolean }
export interface Placed extends SimulationNodeDatum, MapPoint { x: number; y: number }
export interface Layout { points: Placed[]; byId: Map<string, Placed>; step: (ms: number) => boolean }

const GOLDEN = Math.PI * (3 - Math.sqrt(5))

/**
 * Places the points. `before`: the places of an earlier layout; points in it start there and the map only settles.
 * `step(ms)` works for about that long and says whether it is done.
 */
export function layoutOf(points: MapPoint[], lines: MapLine[], opts: { centre?: string; roomy?: boolean; before?: Map<string, { x: number; y: number }> } = {}): Layout {
  const groups = new Map<string, number>()
  for (const p of points) groups.set(p.group, (groups.get(p.group) ?? 0) + 1)
  // Each group's place: around a circle that has room for all of them, largest first.
  const spacing = opts.roomy ? 90 : 20
  const single = groups.size < 2 || !!opts.centre || !!opts.roomy
  const ring = single ? 0 : spacing * Math.sqrt(points.length) * 0.75
  const place = new Map([...groups].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([g], i, all) => {
    const angle = (i / all.length) * 2 * Math.PI - Math.PI / 2
    return [g, { x: Math.cos(angle) * ring, y: Math.sin(angle) * ring, n: 0 }]
  }))
  let known = 0
  const placed = points.map((p): Placed => {
    const was = opts.before?.get(p.id)
    if (was) known++
    const c = place.get(p.group)!
    const i = c.n++
    const d = spacing * Math.sqrt(i + 0.5) * 0.6
    const node: Placed = { ...p, x: was?.x ?? c.x + Math.cos(i * GOLDEN) * d, y: was?.y ?? c.y + Math.sin(i * GOLDEN) * d }
    if (p.id === opts.centre) { node.x = node.fx = 0; node.y = node.fy = 0 }
    return node
  })
  const byId = new Map(placed.map((p) => [p.id, p]))
  const links = lines.filter((l) => l.from !== l.to && byId.has(l.from) && byId.has(l.to)).map((l): SimulationLinkDatum<Placed> => ({ source: byId.get(l.from)!, target: byId.get(l.to)! }))
  const pull = opts.roomy ? 0.13 : opts.centre ? 0.05 : single ? 0.06 : 0.13
  // Lines draw their ends together, the less the more lines an end has, and not so hard that a type falls apart.
  const ends = new Map<Placed, number>()
  for (const l of links) for (const e of [l.source, l.target] as Placed[]) ends.set(e, (ends.get(e) ?? 0) + 1)
  const hold = (l: SimulationLinkDatum<Placed>) => (opts.centre || opts.roomy ? 1 : 0.4) / Math.min(ends.get(l.source as Placed)!, ends.get(l.target as Placed)!)
  const sim: Simulation<Placed, SimulationLinkDatum<Placed>> = forceSimulation<Placed>(placed).stop()
    .force('charge', forceManyBody<Placed>().strength(opts.roomy ? -700 : opts.centre ? -190 : -60).theta(1).distanceMax(420))
    .force('links', forceLink<Placed, SimulationLinkDatum<Placed>>(links).distance(opts.roomy ? 140 : opts.centre ? 70 : 34).strength(hold))
    .force('apart', forceCollide<Placed>((p) => p.r + (opts.roomy ? 40 : 3)))
    .force('x', forceX<Placed>((p) => place.get(p.group)!.x).strength(pull))
    .force('y', forceY<Placed>((p) => place.get(p.group)!.y).strength(pull))
    .alphaDecay(points.length > 600 ? 0.045 : 0.03).alphaMin(0.01)
  if (known === points.length) sim.alpha(0.05); else if (known > points.length / 2) sim.alpha(0.3)
  return { points: placed, byId, step: (ms) => {
    const end = performance.now() + ms
    while (sim.alpha() >= sim.alphaMin() && performance.now() < end) sim.tick()
    return sim.alpha() < sim.alphaMin()
  } }
}
