// TES-518, TES-640: the contract of a dashboard widget, built-in or from a plugin; docs/reference/plugin-api/context.md#dashboard-widgets
// documents the plugin side.
//
// A widget is defined once on the server: its id, scope, title, description, category, size, the JSON schema of the
// parameters its data takes (`settings`, with defaults), who may see it (`visible`) and its data provider (`data`),
// which returns what the Studio card shows so agents read the same (MCP get_widget_data). The Studio draws it with the
// component registered under the same id (admin/src/components/dashboard/registry.tsx, or a plugin's
// `studio.dashboardWidgets`).
//
// TES-725: a project's dashboard may be a stored definition (sections of placed widgets, ./definition.ts) that a project
// admin arranges; without one, and on the organization and instance dashboards, the dashboard shows every widget of its
// scope the viewer may see that is on the default dashboard (`inDefault`), the built-in ones in their order and then
// the plugins' ones.
import type { App } from '../server/context.ts'
import type { Access, Principal } from '../auth/permissions.ts'
import type { Dataset, Project } from '../store/types.ts'
import type { OrgCaller } from '../organizations/access.ts'
import type { ApiCall } from '../mcp/dispatch.ts'
import type { DigestSectionOut } from '../digest/blocks.ts'

/**
 * TES-819: the period a digest section covers for one recipient: from their last digest of the definition (or one
 * schedule interval back on the first run) to the run's time, at most 31 days.
 */
export interface DigestPeriod { from: string; to: string; /** its length in milliseconds */ ms: number }

export const DASHBOARD_SCOPES = ['instance', 'organization', 'project'] as const
export type DashboardScope = (typeof DASHBOARD_SCOPES)[number]
export const WIDGET_CATEGORIES = ['technical', 'marketing', 'editorial'] as const
export type WidgetCategory = (typeof WIDGET_CATEGORIES)[number]
/**
 * TES-725: the grid of a dashboard has 12 columns on a desktop; a widget takes 3 to 12 of them (a quarter to the whole
 * row). Tablets show widgets of up to 6 columns side by side, phones one column.
 */
export const GRID_COLUMNS = 12
export const MIN_WIDTH = 3
/** The sizes plugins declared before widths: half is 6 columns, full 12. */
export const SIZE_WIDTHS = { half: 6, full: 12 } as const
export type JsonSchema = Record<string, unknown>

/** What `visible` asks about the viewer, the same for every scope. */
export interface WidgetAccess {
  scope: DashboardScope
  principal: Principal
  /** The person looking (a user id), or null for tokens that act for nobody. */
  person: string | null
  superadmin: boolean
  /** Project: the project role; organization: the organization role (administrator, developer, member); instance: null. */
  role: string | null
  /**
   * Project: a project permission (`content:read`, `analytics:read`, `admin`, …). Organization: `admin` is the
   * administrator role, `activity:read` some project's activity, `content:read` some project. Instance: `admin`.
   */
  can(permission: string): boolean
  /** Is the optional module on here (src/modules.ts)? */
  moduleOn(name: string): boolean
  /** Is the plugin on here (the three-level switch)? */
  pluginOn(name: string): boolean
}

/** Where a widget runs: the dashboard, the viewer, and an HTTP call as the viewer (the route's own checks apply). */
export interface WidgetContext {
  app: App
  scope: DashboardScope
  /** The organization or project id; null for the instance. */
  id: string | null
  access: WidgetAccess
  /** Project scope. */
  project: Project | null
  projectAccess: Access | null
  /** Project scope: the dataset the data is read from (the request's `dataset`, else the project's default). */
  dataset: Dataset | null
  /** Organization scope. */
  organization: OrgCaller | null
  /** Run a GET route of the HTTP API in-process as the viewer (any other method: 403 widget_call_read_only). */
  call<T = any>(req: ApiCall): Promise<T>
  /** A value computed once per request (several widgets of one dashboard share the organization overview). */
  memo<T>(key: string, fn: () => T): T
}

export interface DashboardWidgetDef {
  /** Unique in its scope. Built-in ids are kebab-case; a plugin's are `<plugin>.<name>`. */
  id: string
  scope: DashboardScope
  /** TES-894: a module's widget: the built-in widget it stands before in the catalogue and on the default dashboard. */
  before?: string
  /** Its name (the card may draw its own heading). */
  title: string
  /** One sentence for people and agents. */
  description: string
  category: WidgetCategory
  /** TES-725: its width on the default dashboard and when it is added, in grid columns (MIN_WIDTH to GRID_COLUMNS). */
  width: number
  /**
   * TES-725: on the default dashboard (default true). The generic widgets (View, Query, Text) need settings first, so
   * they are only in the catalogue.
   */
  inDefault?: boolean
  /** TES-725: may be placed more than once on a dashboard (default false: once). */
  repeatable?: boolean
  /**
   * JSON schema (type object) of the parameters its data takes: period, types, … The dashboard uses the `default`
   * values; get_widget_data { settings } reads other ones (a report for another period).
   */
  settings?: JsonSchema
  /** The plugin it comes from. */
  plugin?: string
  /** Permissions, modules, plugins: false keeps it off the dashboard for this viewer (and get_widget_data answers 403). */
  visible?(access: WidgetAccess, ctx: WidgetContext): boolean
  /**
   * TES-725: what the JSON schema cannot check about a placed widget's settings (the saved view a View widget names
   * exists here, a link is safe), as the admin saving the dashboard: a message, or null when they fit.
   */
  check?(ctx: WidgetContext, settings: Record<string, unknown>): string | null
  /**
   * TES-817: the fewest columns the placed widget needs with these settings (a View widget of a board, calendar or
   * timeline: 8). The dashboard shows it at least that wide, and a saved definition is widened to it.
   */
  minWidth?(ctx: WidgetContext, settings: Record<string, unknown>): number
  /**
   * TES-819: the widget as a section of a digest (src/digest/): what happened in `period`, for the viewer, as email-safe
   * blocks (src/digest/blocks.ts). It runs with the recipient's own access, after `visible`; `empty` when there is
   * nothing to tell (a digest whose every section is empty is not sent). A widget without it is not a digest source.
   */
  digest?(ctx: WidgetContext, settings: Record<string, unknown>, period: DigestPeriod): DigestSectionOut | Promise<DigestSectionOut>
  /**
   * TES-819: who may get the widget as a digest section, when that differs from the dashboard (`visible`): the Recent
   * activity section reaches readers without activity:read with the content changes they may read.
   */
  digestVisible?(access: WidgetAccess, ctx: WidgetContext): boolean
  /** What the card shows, for agents (get_widget_data). A widget without data returns its configuration. */
  data?(ctx: WidgetContext, settings: Record<string, unknown>): unknown | Promise<unknown>
  /** Plugin widgets: the plugin's Studio module draws it. */
  studio?: { entry: string; version: string } | null
}
