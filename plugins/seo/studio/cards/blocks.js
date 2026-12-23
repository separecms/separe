// The blocks of a template as the builder edits them: what each is called, where it may stand, and the flat list that is
// dragged. Pure: the layout that is stored has the same blocks in its three lists.
export const ZONES = [['top', 'Top'], ['middle', 'Middle'], ['bottom', 'Bottom']]
const MAX = { top: 3, middle: 6, bottom: 3 }

export const BLOCKS = {
  title: { label: 'Title', help: 'The title of the page', middle: true, once: true, start: { size: 'm', lines: 3 } },
  subtitle: { label: 'Description', help: 'The description of the page', middle: true, once: true, start: { lines: 2 } },
  field: { label: 'Field', help: 'A price, a place or any other field of the page' },
  eyebrow: { label: 'Small line', help: 'What kind of page it is, in the accent colour' },
  text: { label: 'Your own text', help: 'The same words on every card', start: { text: '' } },
  author: { label: 'Author', help: 'Who wrote the page' },
  date: { label: 'Date', help: 'When it was published' },
  logo: { label: 'Logo', help: 'From the look of the cards' },
  siteName: { label: 'Website name', help: 'From the look of the cards' },
  siteAddress: { label: 'Website address', help: 'Such as example.com' },
  line: { label: 'Short line', help: 'A stroke in the accent colour' },
}

let last = 0
const row = (block) => ({ id: `b${++last}`, block })

/** The layout as one list: a heading for each zone, its blocks after it. */
export const toRows = (layout) => ZONES.flatMap(([zone]) => [{ id: `zone-${zone}`, zone }, ...(layout[zone] ?? []).map(row)])

/** The three lists of a layout from the rows. */
export function toZones(rows) {
  const out = { top: [], middle: [], bottom: [] }
  let zone = 'top'
  for (const r of rows) { if (r.zone) zone = r.zone; else out[zone].push(r.block) }
  return out
}

const zoneAt = (rows, index) => { for (let i = index - 1; i >= 0; i--) if (rows[i].zone) return rows[i].zone; return 'top' }
const nameOf = Object.fromEntries(ZONES)

/** Why a block cannot stand in a zone of these rows, or ''. */
export function whyNot(rows, kind, zone) {
  const b = BLOCKS[kind], list = toZones(rows)[zone]
  if (b.middle && zone !== 'middle') return `The ${b.label.toLowerCase()} needs more than one line, so it stands in the middle.`
  if (b.once && list.some((x) => x.block === kind)) return `The ${b.label.toLowerCase()} is on the card already.`
  if (list.length >= MAX[zone]) return zone === 'middle' ? `At most ${MAX.middle} blocks fit in the middle.` : `At most ${MAX[zone]} blocks fit in one row.`
  return ''
}

/** Move a row to `index` among the others: `{ rows }`, or `{ why }` when it cannot stand there. */
export function moveRow(rows, id, index) {
  const moved = rows.find((r) => r.id === id)
  if (!moved || moved.zone) return { rows }
  const others = rows.filter((r) => r.id !== id)
  const at = Math.max(1, Math.min(index, others.length)) // never above the first heading
  const zone = zoneAt(others, at)
  const why = whyNot(others, moved.block.block, zone)
  return why ? { rows, why } : { rows: [...others.slice(0, at), moved, ...others.slice(at)], zone: nameOf[zone] }
}

/** Add a block at the end of a zone: `{ rows, id }`. */
export function addRow(rows, kind, zone) {
  const added = row({ block: kind, ...(BLOCKS[kind].start ?? {}) })
  const from = rows.findIndex((r) => r.zone === zone)
  let at = from + 1
  while (at < rows.length && !rows[at].zone) at++
  return { rows: [...rows.slice(0, at), added, ...rows.slice(at)], id: added.id }
}

/** What is still to fill in, in words, or ''. */
export const missingIn = (block) => (block.block === 'field' && !block.field ? 'Choose a field' : block.block === 'text' && !block.text?.trim() ? 'Write the text' : '')
/** The blocks a preview can draw while others are still being filled in. */
export const ready = (zones) => Object.fromEntries(Object.entries(zones).map(([z, list]) => [z, list.filter((b) => !missingIn(b))]))
