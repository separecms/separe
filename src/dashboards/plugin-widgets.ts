// TES-518 (milestone 3): the dashboard widgets of plugins (`dashboardWidgets` on definePlugin). They follow the
// contract of the built-in ones (./types.ts): a plugin widget is `<plugin>.<name>` on the dashboards of its scope,
// shows only where the plugin is on (and its own `visible` says so), and its `data(ctx, settings)` is what agents read
// with get_widget_data. The Studio draws it with the plugin's `studio.dashboardWidgets` entry of the same name.
// TES-725: a widget declares its width in grid columns (`width`, 3 to 12); `size: 'half' | 'full'` is read as 6 or 12.
// TES-819: `digest(ctx, settings, period)` makes it a digest section too: what happened in the period, as blocks
// (src/digest/blocks.ts), checked and bounded by the server like the built-in sections.
// docs/reference/plugin-api/context.md#dashboard-widgets
import { isObj } from '../lib/json.ts'
import { DASHBOARD_SCOPES, GRID_COLUMNS, MIN_WIDTH, SIZE_WIDTHS, WIDGET_CATEGORIES, type DashboardScope, type JsonSchema, type WidgetAccess, type WidgetCategory } from './types.ts'

const NAME = /^[a-z][a-z0-9-]{0,47}$/
const MAX_WIDGETS = 20

/** A plugin's widget after the load check. */
export interface PluginWidget {
  name: string
  scope: DashboardScope
  title: string
  description: string
  category: WidgetCategory
  /** Grid columns (MIN_WIDTH to GRID_COLUMNS). */
  width: number
  settings?: JsonSchema
  visible?: (access: WidgetAccess, info: Record<string, unknown>) => unknown
  data?: (ctx: any, settings: Record<string, unknown>) => unknown
  /** TES-819: the widget as a digest section ({ empty, blocks, note?, link? }) for the period { from, to, ms }. */
  digest?: (ctx: any, settings: Record<string, unknown>, period: { from: string; to: string; ms: number }) => unknown
}

/** Check `dashboardWidgets` of a definition: `{ widgets }`, or `{ error }` for the load error. */
export function normalizePluginWidgets(v: unknown): { widgets: PluginWidget[] } | { error: string } {
  if (v === undefined) return { widgets: [] }
  if (!Array.isArray(v)) return { error: 'dashboardWidgets must be a list of widgets [{ name, scope, title, description, category, width?, settings?, visible?, data?, digest? }]' }
  if (v.length > MAX_WIDGETS) return { error: `at most ${MAX_WIDGETS} dashboard widgets` }
  const out: PluginWidget[] = []
  const seen = new Set<string>()
  for (const [i, w] of v.entries()) {
    const at = `dashboardWidgets[${i}]`
    if (!isObj(w)) return { error: `${at} must be an object` }
    if (typeof w.name !== 'string' || !NAME.test(w.name)) return { error: `${at}.name must match ${NAME}` }
    if (!(DASHBOARD_SCOPES as readonly unknown[]).includes(w.scope)) return { error: `${at}.scope must be ${DASHBOARD_SCOPES.join(', ')}` }
    const key = `${w.scope}:${w.name}`
    if (seen.has(key)) return { error: `${at}: the ${w.scope} widget "${w.name}" is declared twice` }
    seen.add(key)
    for (const k of ['title', 'description'] as const) {
      if (typeof w[k] !== 'string' || !(w[k] as string).trim() || (w[k] as string).length > (k === 'title' ? 60 : 300)) return { error: `${at}.${k} must be text of 1 to ${k === 'title' ? 60 : 300} characters` }
    }
    if (!(WIDGET_CATEGORIES as readonly unknown[]).includes(w.category)) return { error: `${at}.category must be ${WIDGET_CATEGORIES.join(', ')}` }
    if (w.width !== undefined && (typeof w.width !== 'number' || !Number.isInteger(w.width) || w.width < MIN_WIDTH || w.width > GRID_COLUMNS)) return { error: `${at}.width must be a whole number of grid columns from ${MIN_WIDTH} to ${GRID_COLUMNS} (6 is half the row)` }
    if (w.size !== undefined && !Object.hasOwn(SIZE_WIDTHS, w.size as string)) return { error: `${at}.size must be half or full (or give width: ${MIN_WIDTH} to ${GRID_COLUMNS} grid columns)` }
    if (w.settings !== undefined && (!isObj(w.settings) || w.settings.type !== 'object' || (w.settings.properties !== undefined && !isObj(w.settings.properties)))) {
      return { error: `${at}.settings must be a JSON schema of type object, e.g. { type: 'object', properties: { period: { type: 'string', enum: ['7d', '30d'], default: '7d' } } }` }
    }
    for (const k of ['visible', 'data', 'digest'] as const) if (w[k] !== undefined && typeof w[k] !== 'function') return { error: `${at}.${k} must be a function` }
    out.push({
      name: w.name, scope: w.scope as DashboardScope, title: (w.title as string).trim(), description: (w.description as string).trim(), category: w.category as WidgetCategory,
      width: (w.width as number | undefined) ?? SIZE_WIDTHS[(w.size as keyof typeof SIZE_WIDTHS | undefined) ?? 'half'], ...(w.settings ? { settings: w.settings as JsonSchema } : {}),
      ...(w.visible ? { visible: w.visible as PluginWidget['visible'] } : {}), ...(w.data ? { data: w.data as PluginWidget['data'] } : {}),
      ...(w.digest ? { digest: w.digest as PluginWidget['digest'] } : {}),
    })
  }
  return { widgets: out }
}
