// The dashboard editor's model: plain functions over the definition being edited (tabs of sections of placed widgets),
// the limits the server keeps, the one "Saved view" entry for the View and Query widgets, and the words for widths
// and roles. No React here; ../DashboardEditor.tsx holds the state.
import type { CatalogWidget, DashboardLayout, DefinitionItem, DefinitionSection, DefinitionTab } from '@/lib/dashboards'
import type { JsonSchema } from '../WidgetSettingsForm'

export const LIMITS = { tabs: 8, sections: 12, widgets: 48, sectionWidgets: 24 } // the server's (src/dashboards/definition.ts)
export const CATEGORY: Record<string, string> = { editorial: 'Content', marketing: 'Marketing', technical: 'Technical' }
export const CATEGORY_ORDER = ['editorial', 'marketing', 'technical'] as const

/**
 * TES-825: the View widget (a saved view in its own layout) and the Query widget (the same view as a number, a list, a
 * table or a chart) are one "Saved view" entry here: its "Show as" has "Its own layout" first, which stores the View
 * widget; any other choice stores the Query widget. The stored definition and the agent paths keep both ids.
 */
export const SAVED_VIEW = new Set(['view', 'query'])
const LAYOUT = 'layout'
export const SAVED_VIEW_ABOUT = 'A shared saved view in its own layout, or its documents as a number, a list, a table or a chart.'
export const widgetTitle = (def: CatalogWidget) => (SAVED_VIEW.has(def.id) ? 'Saved view' : def.title)
/** The settings schema the dialog draws: for a saved view, the Query widget's with "Its own layout" added to Show as. */
export function dialogSchema(def: CatalogWidget | undefined, byId: Map<string, CatalogWidget>): JsonSchema | null {
  const query = byId.get('query')?.settingsSchema as JsonSchema | undefined
  if (!def || !SAVED_VIEW.has(def.id) || !query?.properties?.display) return (def?.settingsSchema ?? null) as JsonSchema | null
  const display = query.properties.display
  return { ...query, properties: { ...query.properties, display: { ...display, enum: [LAYOUT, ...(display.enum ?? [])], default: LAYOUT,
    description: 'Its own layout: the view as it is set up (table, board, calendar, map…); a number, a list, a table of its columns or a chart grouped by a field' } } }
}
/** The settings as the dialog shows them, and what they store: the widget id follows Show as. */
export const toDialog = (item: DefinitionItem) => (item.widget === 'view' ? { ...item.settings, display: LAYOUT }
  : item.widget === 'query' && item.settings?.view ? { display: 'number', ...item.settings } : { ...item.settings }) // the Query widget's own default
export function fromDialog(item: DefinitionItem, settings: Record<string, unknown>): Pick<DefinitionItem, 'widget' | 'settings'> {
  if (!SAVED_VIEW.has(item.widget)) return { widget: item.widget, settings }
  const display = settings.display ?? LAYOUT
  if (display === LAYOUT) return { widget: 'view', settings: { view: settings.view } }
  return { widget: 'query', settings }
}

/** The next free key of a kind (`t2`, `s3`, `w12`), as the server assigns them. */
export function nextKey(prefix: 't' | 's' | 'w', used: Set<string>): string {
  let n = 1
  while (used.has(`${prefix}${n}`)) n++
  used.add(`${prefix}${n}`)
  return `${prefix}${n}`
}
/** Keys are unique across the whole definition: every tab's, section's and widget's. */
export const keysOf = (tabs: DefinitionTab[]) => new Set(tabs.flatMap((t) => [t.key, ...t.sections.flatMap((s) => [s.key, ...s.widgets.map((w) => w.key)])]))

const cleanSections = (sections: DefinitionSection[]): DefinitionSection[] => sections.map((s) => ({
  key: s.key, ...(s.title?.trim() ? { title: s.title.trim() } : {}),
  widgets: s.widgets.map((w) => ({ key: w.key, widget: w.widget, width: w.width, ...(w.title?.trim() ? { title: w.title.trim() } : {}), ...(w.settings && Object.keys(w.settings).length ? { settings: w.settings } : {}) })),
}))
/** The definition as the server takes it: empty titles and settings left out; one plain tab as `{ sections }`. */
export function clean(tabs: DefinitionTab[]): DashboardLayout {
  if (tabs.length === 1 && !tabs[0].title?.trim() && !tabs[0].roles?.length) return { sections: cleanSections(tabs[0].sections) }
  return { tabs: tabs.map((t) => ({ key: t.key, ...(t.title?.trim() ? { title: t.title.trim() } : {}), ...(t.roles?.length ? { roles: t.roles } : {}), sections: cleanSections(t.sections) })) }
}
export const tabName = (t: DefinitionTab, i: number) => t.title?.trim() || (i === 0 ? 'Dashboard' : `Tab ${i + 1}`)
export const sectionName = (s: DefinitionSection, i: number) => s.title?.trim() || `Section ${i + 1}`

/** Where a widget is: its section's index and its own. */
export function findWidget(sections: DefinitionSection[], key: string): { si: number; wi: number } | null {
  for (let si = 0; si < sections.length; si++) {
    const wi = sections[si].widgets.findIndex((w) => w.key === key)
    if (wi >= 0) return { si, wi }
  }
  return null
}

/** One step up or down in the dashboard's order: past a section's first or last widget into the section before or after. */
export function stepWidget(d: DefinitionSection[], key: string, by: -1 | 1): DefinitionSection[] {
  const at = findWidget(d, key)
  if (!at) return d
  const list = d[at.si].widgets
  const to = at.wi + by
  if (to >= 0 && to < list.length) {
    const [w] = list.splice(at.wi, 1)
    list.splice(to, 0, w)
    return d
  }
  // Past the edge: the next section that exists, at its near end.
  const si = at.si + by
  if (si < 0 || si >= d.length) return d
  const [w] = list.splice(at.wi, 1)
  if (by < 0) d[si].widgets.push(w); else d[si].widgets.unshift(w)
  return d
}

/** A widget into another section, at `index` (its end when left out). */
export function moveToSection(d: DefinitionSection[], key: string, section: string, index?: number): DefinitionSection[] {
  const at = findWidget(d, key)
  const target = d.findIndex((s) => s.key === section)
  if (!at || target < 0) return d
  const [w] = d[at.si].widgets.splice(at.wi, 1)
  const list = d[target].widgets
  list.splice(index === undefined ? list.length : Math.max(0, Math.min(index, list.length)), 0, w)
  return d
}

/** The defaults of a widget's settings schema (what the server fills in), so a preview draws as the dashboard will. */
export function defaultsOf(schema: JsonSchema | null): Record<string, unknown> {
  return Object.fromEntries(Object.entries(schema?.properties ?? {}).flatMap(([k, v]) => ((v as { default?: unknown }).default !== undefined ? [[k, (v as { default?: unknown }).default]] : [])))
}

/** What a placed widget shows, in a few words (its view, its display, its links), for a tile without a preview. */
export function summary(item: DefinitionItem, viewName: (id: string) => string): string | null {
  const s = item.settings ?? {}
  const parts: string[] = []
  if (typeof s.view === 'string') parts.push(viewName(s.view))
  if (typeof s.display === 'string') parts.push(`as ${s.display === 'number' ? 'a number' : `a ${s.display}`}`)
  else if (item.widget === 'view') parts.push('in its own layout')
  if (Array.isArray(s.links)) parts.push(`${s.links.length} link${s.links.length === 1 ? '' : 's'}`)
  if (typeof s.text === 'string') parts.push(s.text.replace(/[#*_>`[\]()-]/g, '').trim().slice(0, 60))
  if (s.by === 'me') parts.push('edited by you')
  if (Array.isArray(s.types) && s.types.length) parts.push(`${s.types.length} type${s.types.length === 1 ? '' : 's'}`)
  return parts.join(' ') || null
}

// ------------------------------------------------------------------------------------------------ roles

export const PROJECT_ROLE_LABEL: Record<string, string> = { owner: 'Owners', admin: 'Admins', developer: 'Developers', editor: 'Editors', contributor: 'Contributors', viewer: 'Viewers' }
/** K3: the roles an organization dashboard's tab names. */
export const ORG_ROLE_LABEL: Record<string, string> = { administrator: 'Administrators', developer: 'Developers', member: 'Members' }
/** Owners and admins (administrators of an organization) see every tab, so the tab dialog does not offer them. */
export const SEES_ALL = new Set(['owner', 'admin', 'administrator'])

/** "Owners, admins and developers": a list of labels in words. */
export function listWords(labels: string[]): string {
  if (labels.length <= 1) return labels[0] ?? ''
  return `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`
}

/** Who sees a widget, from the catalogue's built-in roles, for "Seen by …". */
export function audienceText(roles: string[] | null | undefined, org: boolean): string | null {
  if (!roles) return null
  const all = org ? ORG_ROLE_LABEL : PROJECT_ROLE_LABEL
  if (!roles.length) return 'roles with the permission it needs'
  if (roles.length === Object.keys(all).length) return `everyone in the ${org ? 'organization' : 'project'}`
  return listWords(roles.map((r) => (all[r] ?? r).toLowerCase()))
}
