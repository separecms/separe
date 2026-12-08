// TES-725: the stored definition of a project dashboard. A project admin arranges the dashboard as sections of placed
// widgets; the definition is kept in the project settings (`settings.dashboard`), so it travels with archives,
// snapshots and copies of the project, and changes only through its own route (PUT/DELETE
// /v1/dashboards/project/<id>/definition, src/server/routes/dashboards.ts). Without one, the project shows the default
// dashboard: every widget of the scope that is on it by default (`inDefault`), in the built-in order.
//
//   { sections: [{ key, title?, widgets: [{ key, widget, width, title?, settings? }] }], updatedAt, updatedBy }
//
// This file checks the shape (no App needed: archive imports and snapshot restores run it too); the service checks the
// widgets against the catalogue and their settings against each widget's JSON schema (./service.ts).
import { SepareError } from '../lib/errors.ts'
import { isObj, UNSAFE_KEYS } from '../lib/json.ts'
import { GRID_COLUMNS, MIN_WIDTH } from './types.ts'
import { QUICK_LINK_URL, type QuickLink } from './settings.ts'

/** One widget placed on the dashboard. */
export interface DashboardItem {
  /** Unique in the definition: letters, digits and dashes. */
  key: string
  /** The widget id (`recently-edited`, `view`, a plugin's `<plugin>.<name>`). */
  widget: string
  /** Grid columns, MIN_WIDTH to GRID_COLUMNS. */
  width: number
  /** A heading of its own instead of the widget's title. */
  title?: string
  /** The widget's settings (its JSON schema); left-out keys take the schema's defaults. */
  settings?: Record<string, unknown>
}
export interface DashboardSection { key: string; title?: string; widgets: DashboardItem[] }
export interface DashboardDefinition { sections: DashboardSection[] }
/**
 * TES-725 (0.135): who arranges the dashboard. "live" (the default): project admins in the Studio, over HTTP and MCP.
 * "code": the site's separe.config.ts (`dashboard: defineDashboard(...)`) deployed with `separe schema deploy`; the
 * live write paths answer 409 dashboard_managed_in_code until an admin hands it back (PUT …/owner { owner: "live" }).
 */
export type DashboardOwner = 'code' | 'live'
/**
 * What `settings.dashboard` holds: the definition with who saved it last, and `owner: "code"` when it was deployed
 * from code (a deploy of `dashboard: null` stores only the owner: the default dashboard, managed in code). Projects
 * saved before TES-725 may hold only `quickLinks` (the links the Quick links widget showed); the default dashboard
 * keeps showing them.
 */
export interface StoredDashboard extends Partial<DashboardDefinition> { updatedAt?: string; updatedBy?: string | null; quickLinks?: QuickLink[]; owner?: 'code' }

/** The owner of a project's dashboard (src/dashboards/service.ts enforces it). */
export function dashboardOwner(settings: { dashboard?: StoredDashboard | null }): DashboardOwner {
  return settings.dashboard?.owner === 'code' ? 'code' : 'live'
}

export const DASHBOARD_LIMITS = { sections: 12, widgets: 48, sectionWidgets: 24, title: 80, settingsBytes: 8_000 } as const
export const ITEM_KEY = /^[A-Za-z0-9][A-Za-z0-9-]{0,39}$/
const WIDGET_ID = /^[a-z][a-z0-9-]{0,47}(\.[a-z][a-z0-9-]{0,47})?$/

const EXAMPLE = '{ "sections": [{ "title": "Editorial", "widgets": [{ "widget": "recently-edited", "width": 6 }, { "widget": "view", "width": 6, "settings": { "view": "all-posts" } }] }] }'
export const invalidDashboard = (path: string, message: string, hint?: string) => new SepareError(400, 'invalid_dashboard', `${path ? `${path}: ` : ''}${message}`, {
  details: { path }, hint: hint ?? `A dashboard is ${EXAMPLE}. Widths are ${MIN_WIDTH} to ${GRID_COLUMNS} grid columns; GET …/catalog lists the widgets`,
})

const title = (v: unknown, path: string): string | undefined => {
  if (v === undefined || v === null || v === '') return undefined
  if (typeof v !== 'string' || !v.trim() || v.trim().length > DASHBOARD_LIMITS.title) throw invalidDashboard(path, `must be text of 1 to ${DASHBOARD_LIMITS.title} characters`)
  return v.trim()
}
const keyOf = (v: unknown, path: string): string | undefined => {
  if (v === undefined || v === null || v === '') return undefined
  if (typeof v !== 'string' || !ITEM_KEY.test(v)) throw invalidDashboard(path, 'a key is 1–40 letters, digits or dashes', 'Leave key out and the server assigns one')
  return v
}

/**
 * The shape of a definition: sections with titles, items with a widget id, a width in range, a title and settings (an
 * object). Keys left out are assigned (s1, s2, … and w1, w2, …); a key used twice is refused. The widgets themselves
 * and their settings are checked by the service.
 */
export function checkDefinitionShape(v: unknown): DashboardDefinition {
  if (!isObj(v)) throw invalidDashboard('', 'the definition must be an object { sections: [...] }')
  const extra = Object.keys(v).filter((k) => !['sections', 'updatedAt', 'updatedBy', 'dryRun'].includes(k))
  if (extra[0] === 'owner') throw invalidDashboard('owner', 'the owner is not part of the definition', 'Change it with PUT /v1/dashboards/project/<project>/owner { "owner": "code" | "live" }')
  if (extra.length) throw invalidDashboard(extra[0], `unknown key (allowed: sections)`)
  const sections = v.sections
  if (!Array.isArray(sections) || !sections.length || sections.length > DASHBOARD_LIMITS.sections) throw invalidDashboard('sections', `must be a list of 1 to ${DASHBOARD_LIMITS.sections} sections`)
  const keys = new Set<string>()
  const taken = (k: string | undefined, path: string) => {
    if (!k) return
    if (keys.has(k)) throw invalidDashboard(path, `the key "${k}" is used twice`, 'Each section and widget has its own key; leave keys out and the server assigns them')
    keys.add(k)
  }
  let total = 0
  const shaped = sections.map((s, i): { key?: string; title?: string; widgets: (Omit<DashboardItem, 'key'> & { key?: string })[] } => {
    const at = `sections[${i}]`
    if (!isObj(s)) throw invalidDashboard(at, 'must be { title?, widgets: [...] }')
    const bad = Object.keys(s).filter((k) => !['key', 'title', 'widgets'].includes(k))
    if (bad.length) throw invalidDashboard(`${at}.${bad[0]}`, 'unknown key (allowed: key, title, widgets)')
    const key = keyOf(s.key, `${at}.key`)
    taken(key, `${at}.key`)
    const widgets = s.widgets ?? []
    if (!Array.isArray(widgets) || widgets.length > DASHBOARD_LIMITS.sectionWidgets) throw invalidDashboard(`${at}.widgets`, `must be a list of at most ${DASHBOARD_LIMITS.sectionWidgets} widgets`)
    total += widgets.length
    if (total > DASHBOARD_LIMITS.widgets) throw invalidDashboard(`${at}.widgets`, `a dashboard holds at most ${DASHBOARD_LIMITS.widgets} widgets`)
    return {
      key, title: title(s.title, `${at}.title`),
      widgets: widgets.map((w, j) => {
        const wat = `${at}.widgets[${j}]`
        if (!isObj(w)) throw invalidDashboard(wat, 'must be { widget, width, title?, settings? }')
        const unknown = Object.keys(w).filter((k) => !['key', 'widget', 'width', 'title', 'settings'].includes(k))
        if (unknown.length) throw invalidDashboard(`${wat}.${unknown[0]}`, 'unknown key (allowed: key, widget, width, title, settings)')
        const wkey = keyOf(w.key, `${wat}.key`)
        taken(wkey, `${wat}.key`)
        if (typeof w.widget !== 'string' || !WIDGET_ID.test(w.widget)) throw invalidDashboard(`${wat}.widget`, 'must be a widget id such as "recently-edited" or "seo.score"')
        if (typeof w.width !== 'number' || !Number.isInteger(w.width) || w.width < MIN_WIDTH || w.width > GRID_COLUMNS) {
          throw invalidDashboard(`${wat}.width`, `must be a whole number of grid columns from ${MIN_WIDTH} to ${GRID_COLUMNS} (6 is half the row, 12 the whole row)`)
        }
        let settings: Record<string, unknown> | undefined
        if (w.settings !== undefined && w.settings !== null) {
          if (!isObj(w.settings) || Object.keys(w.settings).some((k) => UNSAFE_KEYS.has(k))) throw invalidDashboard(`${wat}.settings`, 'must be an object of the widget\'s settings')
          if (JSON.stringify(w.settings).length > DASHBOARD_LIMITS.settingsBytes) throw invalidDashboard(`${wat}.settings`, `must be at most ${DASHBOARD_LIMITS.settingsBytes} characters as JSON`)
          if (Object.keys(w.settings).length) settings = w.settings
        }
        return { key: wkey, widget: w.widget, width: w.width, ...(title(w.title, `${wat}.title`) ? { title: title(w.title, `${wat}.title`) } : {}), ...(settings ? { settings } : {}) }
      }),
    }
  })
  // Assign the keys left out: the next free s<n> and w<n>.
  const next = (prefix: string) => { let n = 1; while (keys.has(`${prefix}${n}`)) n++; keys.add(`${prefix}${n}`); return `${prefix}${n}` }
  return {
    sections: shaped.map((s) => ({
      key: s.key ?? next('s'), ...(s.title ? { title: s.title } : {}),
      widgets: s.widgets.map((w) => ({ ...w, key: w.key ?? next('w') }) as DashboardItem),
    })),
  }
}

/** The stored definition of a project, or null when it shows the default dashboard. */
export function storedDefinition(settings: { dashboard?: StoredDashboard | null }): (DashboardDefinition & { updatedAt: string | null; updatedBy: string | null }) | null {
  const d = settings.dashboard
  if (!d || !Array.isArray(d.sections) || !d.sections.length) return null
  return { sections: d.sections, updatedAt: d.updatedAt ?? null, updatedBy: d.updatedBy ?? null }
}

/**
 * settings.dashboard as the settings validator sees it (archive imports, snapshot restores, settings files): a
 * definition of the right shape, or the Quick links of a project saved before TES-725. null clears it.
 */
export function checkStoredDashboard(v: unknown): StoredDashboard | null | undefined {
  if (v === undefined) return undefined
  if (v === null) return null
  if (!isObj(v)) throw invalidDashboard('settings.dashboard', 'must be an object { sections: [...] }')
  if (v.owner !== undefined && v.owner !== 'code' && v.owner !== 'live') throw invalidDashboard('settings.dashboard.owner', 'must be "code" or "live"')
  const meta = { ...(typeof v.updatedAt === 'string' ? { updatedAt: v.updatedAt } : {}), ...(typeof v.updatedBy === 'string' ? { updatedBy: v.updatedBy } : {}), ...(v.owner === 'code' ? { owner: 'code' as const } : {}) }
  // TES-725 (0.135): the default dashboard, managed in code (a deploy of `dashboard: null`).
  if (v.sections === undefined && v.owner === 'code' && !Array.isArray(v.quickLinks)) return meta
  if (v.sections === undefined && Array.isArray(v.quickLinks)) {
    const links = v.quickLinks.filter((l): l is QuickLink => isObj(l) && typeof l.label === 'string' && typeof l.url === 'string' && QUICK_LINK_URL.test(l.url)).slice(0, 12)
    return { quickLinks: links.map((l) => ({ label: l.label.slice(0, 60), url: l.url.slice(0, 500) })), ...(v.owner === 'code' ? { owner: 'code' as const } : {}) }
  }
  const def = checkDefinitionShape({ sections: v.sections })
  return { ...def, ...meta }
}
