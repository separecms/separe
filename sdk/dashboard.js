// separe/dashboard: the project dashboard in code (TES-725). `dashboard: defineDashboard({ sections })` in
// separe.config.ts is deployed with the schema (`separe schema deploy`); the server checks it with the same checks as a
// save in the Studio (widget ids against its catalogue, each widget's settings against the widget's JSON schema) and
// the Studio then shows it read-only. docs/guides/dashboards.md#define-the-dashboard-in-code. Zero dependencies.

export class DashboardDefinitionError extends Error {
  constructor(message, path) {
    super(path ? `${path}: ${message}` : message)
    this.name = 'DashboardDefinitionError'
    this.path = path
  }
}

/** The grid has 12 columns on a desktop; a widget takes 3 to 12. */
export const GRID_COLUMNS = 12
export const MIN_WIDTH = 3
/** The limits the server checks too (src/dashboards/definition.ts). */
export const DASHBOARD_LIMITS = Object.freeze({ tabs: 8, roles: 20, sections: 12, widgets: 48, sectionWidgets: 24, title: 80 })

/**
 * The built-in widgets of a project dashboard with the width they take when none is given (the server's catalogue:
 * GET /v1/dashboards/project/<id>/catalog). A plugin's widget is `<plugin>.<name>` and takes 6 columns unless given.
 */
export const PROJECT_WIDGETS = Object.freeze({
  'getting-started': 12, 'publish-blockers': 12, 'recently-edited': 6, 'quick-links': 6, tasks: 6, submissions: 6,
  api: 6, activity: 6, health: 6, backups: 6, 'webhook-deliveries': 6, 'content-stats': 12, upcoming: 6, 'comments-for-you': 6,
  'site-status': 6, knowledge: 12, 'agent-activity': 6, view: 12, query: 6, text: 6,
})

const KEY = /^[A-Za-z0-9][A-Za-z0-9-]{0,39}$/
const WIDGET_ID = /^[a-z][a-z0-9-]{0,47}(\.[a-z][a-z0-9-]{0,47})?$/
const ROLE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
const isPlain = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)
const fail = (message, path) => { throw new DashboardDefinitionError(message, path) }

/** A key from a title or a widget id: lowercase letters, digits and dashes, at most 40 characters. */
function keyFrom(s) {
  const k = String(s).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 36).replace(/-+$/, '')
  return k || 'item'
}

/**
 * One widget placed on the dashboard. `widget('recently-edited', { width: 6, settings: { limit: 6 } })`. The width
 * defaults to the widget's own (PROJECT_WIDGETS; 6 for a plugin's), the key to the widget id.
 */
export function widget(id, options = {}) {
  if (!isPlain(options)) fail('the options of a widget are an object { width?, title?, settings?, key? }', String(id))
  return { ...options, widget: id }
}

/**
 * A section: a heading and its widgets. `section('Blog', [widget('query', { settings: { view: 'all-posts' } })])`.
 * `null` for no heading. The key defaults to one made from the title.
 */
export function section(title, widgets, options = {}) {
  if (!Array.isArray(widgets)) fail('section(title, widgets, options?): widgets must be a list', title ? String(title) : undefined)
  return { ...options, ...(title ? { title } : {}), widgets }
}

/**
 * TES-817: one of several dashboards, shown as a tab. `tab('Editorial', [section(...)], { roles: ['editor'] })`: the
 * roles it is for (built-in role names or custom role ids; left out, everyone). The key defaults to one from the title.
 */
export function tab(title, sections, options = {}) {
  if (!Array.isArray(sections)) fail('tab(title, sections, options?): sections must be a list', title ? String(title) : undefined)
  return { ...options, ...(title ? { title } : {}), sections }
}

/**
 * The dashboard: `defineDashboard({ sections: [...] })` checks the shape, fills in widths and keys, and returns the
 * plain JSON the server stores. Keys stay the same from one deploy to the next (a widget's key is its id, `-2`, `-3`
 * for more of one kind; a section's and a tab's come from its title), so `separe schema diff` shows only what changed.
 * Several dashboards as tabs: `defineDashboard({ tabs: [tab('Editorial', [...sections], { roles: ['editor'] })] })`.
 */
export function defineDashboard(input) {
  if (!isPlain(input)) fail('defineDashboard expects { sections: [...] } or { tabs: [...] }')
  const extra = Object.keys(input).filter((k) => k !== 'sections' && k !== 'tabs')
  if (extra.length) fail(`unknown key "${extra[0]}" (allowed: sections, tabs)`)
  if (input.sections !== undefined && input.tabs !== undefined) fail('give sections (one dashboard) or tabs (several), not both', 'tabs')
  const used = new Set()
  const take = (k, path) => {
    if (used.has(k)) fail(`the key "${k}" is used twice (keys are unique across tabs, sections and widgets)`, path)
    used.add(k)
  }
  const free = (base) => { let k = base; for (let n = 2; used.has(k); n++) k = `${base}-${n}`; used.add(k); return k }
  const text = (v, path) => {
    if (v === undefined || v === null || v === '') return undefined
    if (typeof v !== 'string' || !v.trim() || v.trim().length > DASHBOARD_LIMITS.title) fail(`must be text of 1 to ${DASHBOARD_LIMITS.title} characters`, path)
    return v.trim()
  }
  // The keys written in code first, so the ones filled in never take them.
  const shapeSections = (sections, path) => {
    if (!Array.isArray(sections) || !sections.length || sections.length > DASHBOARD_LIMITS.sections) fail(`must be a list of 1 to ${DASHBOARD_LIMITS.sections} sections`, path)
    let total = 0
    return sections.map((s, i) => {
      const at = `${path}[${i}]`
      if (!isPlain(s)) fail('must be { title?, widgets: [...] } (or section(title, widgets))', at)
      const bad = Object.keys(s).find((k) => !['key', 'title', 'widgets'].includes(k))
      if (bad) fail(`unknown key "${bad}" (allowed: key, title, widgets)`, at)
      if (s.key !== undefined) { if (typeof s.key !== 'string' || !KEY.test(s.key)) fail('a key is 1–40 letters, digits or dashes', `${at}.key`); take(s.key, `${at}.key`) }
      const widgets = s.widgets ?? []
      if (!Array.isArray(widgets) || widgets.length > DASHBOARD_LIMITS.sectionWidgets) fail(`must be a list of at most ${DASHBOARD_LIMITS.sectionWidgets} widgets`, `${at}.widgets`)
      total += widgets.length
      if (total > DASHBOARD_LIMITS.widgets) fail(`a dashboard holds at most ${DASHBOARD_LIMITS.widgets} widgets`, `${at}.widgets`)
      return {
        key: s.key, title: text(s.title, `${at}.title`),
        widgets: widgets.map((w, j) => {
          const wat = `${at}.widgets[${j}]`
          if (!isPlain(w)) fail('must be { widget, width?, title?, settings? } (or widget(id, options))', wat)
          const unknown = Object.keys(w).find((k) => !['key', 'widget', 'width', 'title', 'settings'].includes(k))
          if (unknown) fail(`unknown key "${unknown}" (allowed: key, widget, width, title, settings)`, wat)
          if (typeof w.widget !== 'string' || !WIDGET_ID.test(w.widget)) fail('must be a widget id such as "recently-edited" or a plugin\'s "seo.score"', `${wat}.widget`)
          if (w.key !== undefined) { if (typeof w.key !== 'string' || !KEY.test(w.key)) fail('a key is 1–40 letters, digits or dashes', `${wat}.key`); take(w.key, `${wat}.key`) }
          const width = w.width ?? PROJECT_WIDGETS[w.widget] ?? 6
          if (typeof width !== 'number' || !Number.isInteger(width) || width < MIN_WIDTH || width > GRID_COLUMNS) fail(`must be a whole number of grid columns from ${MIN_WIDTH} to ${GRID_COLUMNS} (6 is half the row)`, `${wat}.width`)
          if (w.settings !== undefined && w.settings !== null && !isPlain(w.settings)) fail('must be an object of the widget\'s settings', `${wat}.settings`)
          const title = text(w.title, `${wat}.title`)
          const settings = isPlain(w.settings) && Object.keys(w.settings).length ? JSON.parse(JSON.stringify(w.settings)) : undefined
          return { key: w.key, widget: w.widget, width, ...(title ? { title } : {}), ...(settings ? { settings } : {}) }
        }),
      }
    })
  }
  const fill = (shaped) => {
    for (const s of shaped) for (const w of s.widgets) w.key ??= free(keyFrom(w.widget))
    for (const [i, s] of shaped.entries()) s.key ??= free(s.title ? keyFrom(s.title) : `s${i + 1}`)
    return shaped.map((s) => ({ key: s.key, ...(s.title ? { title: s.title } : {}), widgets: s.widgets.map(({ key, ...w }) => ({ key, ...w })) }))
  }
  if (input.tabs === undefined) return { sections: fill(shapeSections(input.sections, 'sections')) }
  const tabs = input.tabs
  if (!Array.isArray(tabs) || !tabs.length || tabs.length > DASHBOARD_LIMITS.tabs) fail(`must be a list of 1 to ${DASHBOARD_LIMITS.tabs} tabs`, 'tabs')
  const shaped = tabs.map((t, i) => {
    const at = `tabs[${i}]`
    if (!isPlain(t)) fail('must be { title, roles?, sections: [...] } (or tab(title, sections, options))', at)
    const bad = Object.keys(t).find((k) => !['key', 'title', 'roles', 'sections'].includes(k))
    if (bad) fail(`unknown key "${bad}" (allowed: key, title, roles, sections)`, at)
    if (t.key !== undefined) { if (typeof t.key !== 'string' || !KEY.test(t.key)) fail('a key is 1–40 letters, digits or dashes', `${at}.key`); take(t.key, `${at}.key`) }
    const title = text(t.title, `${at}.title`)
    if (!title && tabs.length > 1) fail('each tab of several needs a title', `${at}.title`)
    if (t.roles !== undefined && (!Array.isArray(t.roles) || t.roles.length > DASHBOARD_LIMITS.roles || t.roles.some((r) => typeof r !== 'string' || !ROLE.test(r)))) {
      fail(`must be a list of at most ${DASHBOARD_LIMITS.roles} role names (owner, admin, developer, editor, contributor, viewer) or custom role ids`, `${at}.roles`)
    }
    return { key: t.key, title, roles: t.roles?.length ? [...new Set(t.roles)] : undefined, sections: shapeSections(t.sections, `${at}.sections`) }
  })
  const out = shaped.map((t) => ({ t, sections: fill(t.sections) }))
  return { tabs: out.map(({ t, sections }, i) => ({ key: t.key ?? free(t.title ? keyFrom(t.title) : `t${i + 1}`), ...(t.title ? { title: t.title } : {}), ...(t.roles ? { roles: t.roles } : {}), sections })) }
}
