// Validators the plugin's types use: `menus.locations` (the menu's locations are declared by its sites),
// `menus.depth` (a menu nests no deeper than the Levels setting) and `menus.item` (an item has a label, or links to a
// page whose title it uses).
import { labelText, locationsFor, maxDepthOf } from '../studio/lib/menus.js'

const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)

export const validators = {
  /** On `menu.locations`: every name is a location one of the menu's sites declares (a warning: it shows nowhere). */
  locations(value, { options, document }) {
    if (!Array.isArray(value) || !value.length) return true
    const sites = Array.isArray(document?._sites) && document._sites.length ? document._sites : [null]
    const declared = new Set(sites.flatMap((s) => locationsFor(options, s).map((l) => l.name)))
    const issues = []
    const seen = new Set()
    for (const name of value) {
      if (typeof name !== 'string') continue
      if (seen.has(name)) issues.push({ message: `"${name}" is listed twice`, level: 'warning' })
      else if (!declared.has(name)) {
        const known = [...declared]
        issues.push({ message: `"${name}" is not a menu location of ${sites[0] === null ? 'the website' : sites.length === 1 ? `the site ${sites[0]}` : 'these sites'}, so the menu shows nowhere there${known.length ? ` (locations: ${known.join(', ')})` : ''}`, level: 'warning' })
      }
      seen.add(name)
    }
    return issues.length ? issues : true
  },

  /**
   * On `menuItem.children`: the sub-items of an item at the deepest allowed level are one level too many. Reported once,
   * on the first list that is too deep, so a deep branch is one issue.
   */
  depth(value, { options, path }) {
    if (!Array.isArray(value) || !value.length) return true
    const level = (String(path ?? '').match(/\.children(?=\[|$)/g) ?? []).length + 1
    const max = maxDepthOf(options)
    if (level !== max + 1) return true
    return `Menus nest at most ${max} level${max === 1 ? '' : 's'} deep (Settings › Modules & plugins › Menus › Levels): move these sub-items up a level`
  },

  /** On `menuItem`: an item without a label needs a link to a page (its title is the label). Reported on the label. */
  item(value) {
    if (!isObj(value) || labelText(value.label)) return true
    const link = isObj(value.link) && value.link.kind ? value.link : null
    if (link?.kind === 'internal' && link.reference?._ref) return true
    return [{ path: 'label', message: link ? 'Give the item a label: only a link to a page can use the page\'s title' : 'Give the item a label, or link it to a page' }]
  },
}
