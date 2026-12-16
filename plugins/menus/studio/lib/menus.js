// The Menus plugin's shared logic: plain functions without imports, so the server, the Studio and the tests use the
// same code. Menu items nest: { _key, _type: 'menuItem', label?, link?, children? }.

/** A location name as the website asks for it: `header`, `footer-legal`. */
export const LOCATION_NAME = /^[a-z][a-z0-9-]{0,31}$/

/** The default number of levels a menu may have. */
export const DEFAULT_DEPTH = 3

const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * The locations a site declares: its own list (Settings › Modules & plugins › Menus › Per website), else the
 * project's. Each is `{ name, title, description? }`; entries without a valid name are left out.
 */
export function locationsFor(options, site) {
  const own = site && Array.isArray(options?.sites) ? options.sites.find((s) => s?.site === site)?.locations : undefined
  const list = Array.isArray(own) && own.length ? own : Array.isArray(options?.locations) ? options.locations : []
  const seen = new Set()
  const out = []
  for (const l of list) {
    if (!isObj(l) || typeof l.name !== 'string' || !LOCATION_NAME.test(l.name) || seen.has(l.name)) continue
    seen.add(l.name)
    out.push({ name: l.name, title: typeof l.title === 'string' && l.title ? l.title : l.name, ...(typeof l.description === 'string' && l.description ? { description: l.description } : {}) })
  }
  return out
}

/** The levels a menu may have (the plugin's `maxDepth` option, 1 to 6). */
export const maxDepthOf = (options) => {
  const n = Number(options?.maxDepth)
  return Number.isInteger(n) && n >= 1 && n <= 6 ? n : DEFAULT_DEPTH
}

const childrenOf = (item) => (Array.isArray(item?.children) ? item.children : [])

/** Calls `fn(item, { depth, path, parent })` for every item, depth first; `path` is the item's path in the document. */
export function walkItems(items, fn, depth = 1, path = 'items', parent = null) {
  ;(Array.isArray(items) ? items : []).forEach((item, i) => {
    const at = `${path}[${i}]`
    fn(item, { depth, path: at, parent, index: i })
    walkItems(childrenOf(item), fn, depth + 1, `${at}.children`, item)
  })
}

/** How many levels the items use (0: none). */
export function depthOf(items) {
  let max = 0
  walkItems(items, (_, { depth }) => { if (depth > max) max = depth })
  return max
}

/** The number of items at every level. */
export function countItems(items) {
  let n = 0
  walkItems(items, () => { n++ })
  return n
}

/** The item with that `_key`, or null. */
export function findItem(items, key) {
  let found = null
  walkItems(items, (item) => { if (!found && item?._key === key) found = item })
  return found
}

/** The items without the one with `key` (and its children). Returns `[items, removed]`. */
function without(items, key) {
  let removed = null
  const out = []
  for (const item of Array.isArray(items) ? items : []) {
    if (item?._key === key) { removed = item; continue }
    const kids = childrenOf(item)
    if (kids.length) {
      const [rest, r] = without(kids, key)
      if (r) { removed = r; out.push({ ...item, children: rest }); continue }
    }
    out.push(item)
  }
  return [out, removed]
}

/** Inserts `item` into `parent`'s children (null: the top level) at `index`. */
function insert(items, parent, index, item) {
  if (parent === null) { const out = [...items]; out.splice(Math.max(0, Math.min(index, out.length)), 0, item); return out }
  return items.map((x) => {
    if (x?._key === parent) { const kids = [...childrenOf(x)]; kids.splice(Math.max(0, Math.min(index, kids.length)), 0, item); return { ...x, children: kids } }
    const kids = childrenOf(x)
    return kids.length ? { ...x, children: insert(kids, parent, index, item) } : x
  })
}

/**
 * The items after moving the item `key` (with its children) into `parent` (null: the top level) at `index` among the
 * parent's other children. Unchanged when the key is unknown or the parent is the item itself or below it.
 */
export function moveItem(items, key, parent, index) {
  if (parent === key) return items
  const moving = findItem(items, key)
  if (!moving || (parent !== null && findItem(childrenOf(moving), parent))) return items
  const [rest] = without(items, key)
  if (parent !== null && !findItem(rest, parent)) return items
  return insert(rest, parent, index, moving)
}

/** The items with the item `key` replaced by `fn(item)` (null removes it, with its children). */
export function updateItem(items, key, fn) {
  const out = []
  for (const item of Array.isArray(items) ? items : []) {
    if (item?._key === key) { const next = fn(item); if (next) out.push(next); continue }
    const kids = childrenOf(item)
    out.push(kids.length ? { ...item, children: updateItem(kids, key, fn) } : item)
  }
  return out
}

/**
 * Which of the menus that claim a location shows on `site`: a menu limited to fewer sites wins over one for every
 * site (so a site can override a shared menu), then the newest. `menus`: `{ _id, _sites?, _updatedAt }`.
 * Returns `{ menu, others }`: `others` are the menus it wins over on the same footing (a conflict to resolve).
 */
export function pickMenu(menus, site) {
  const on = (m) => !site || !Array.isArray(m._sites) || m._sites.includes(site)
  const width = (m) => (Array.isArray(m._sites) ? m._sites.length : Infinity)
  const list = (Array.isArray(menus) ? menus : []).filter(on).sort((a, b) => width(a) - width(b) || String(b._updatedAt ?? '').localeCompare(String(a._updatedAt ?? '')))
  if (!list.length) return { menu: null, others: [] }
  return { menu: list[0], others: list.slice(1).filter((m) => width(m) === width(list[0])) }
}

/** A localized or plain label as text (the given language, else the first value). */
export function labelText(label, lang) {
  if (typeof label === 'string') return label
  if (!isObj(label)) return ''
  if (lang && typeof label[lang] === 'string' && label[lang].trim()) return label[lang]
  const first = Object.entries(label).find(([k, v]) => !k.startsWith('_') && typeof v === 'string' && v.trim())
  return first ? first[1] : ''
}

/** What an item links to, in words: "About (page)", "https://…", "Email hello@…", or "" for a heading without a link. */
export function linkSummary(link) {
  if (!isObj(link)) return ''
  switch (link.kind) {
    case 'internal': return link.reference?._ref ? `→ ${link.reference._ref}${link.anchor ? `#${link.anchor}` : ''}` : ''
    case 'external': return link.href ?? ''
    case 'email': return link.href ? `Email ${link.href}` : ''
    case 'phone': return link.href ? `Phone ${link.href}` : ''
    case 'anchor': return link.anchor ? `#${link.anchor}` : ''
    case 'file': return link.reference?._ref ? 'File' : ''
  }
  return ''
}
