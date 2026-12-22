// separe/dashboard: the project dashboard in code (TES-725). See docs/guides/dashboards.md#define-the-dashboard-in-code.

/** Grid columns a widget takes on a desktop: 3 (a quarter) to 12 (the whole row); 6 is half. */
export type DashboardWidth = 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12
export type DashboardPeriod = '24h' | '7d' | '30d' | '90d'
export interface QuickLink {
  label: string
  /** A screen of the project (`content/post`, `media`, `calendar`), a Studio path (`/organizations`) or an http(s) address. */
  url: string
}

/**
 * The settings of the built-in project widgets (the server's catalogue: GET /v1/dashboards/project/<id>/catalog lists
 * each one's `settingsSchema`). Settings left out take the widget's defaults.
 */
export interface ProjectWidgetSettings {
  /** The setup checklist (only while steps are open). */
  'getting-started': Record<string, never>
  /** Documents that cannot be published (only while there are some). */
  'publish-blockers': Record<string, never>
  'recently-edited': { /** Only these document types (default: every type the viewer reads). */ types?: string[]; /** 3–20, default 8. */ limit?: number; /** me: only documents the viewer edited last (default anyone). */ by?: 'anyone' | 'me' }
  /** Each placed Quick links widget has its own list (at most 12); without one: Content and Media. */
  'quick-links': { links?: QuickLink[] }
  /** Tasks waiting for the viewer. */
  tasks: { /** 3–15, default 5. */ limit?: number }
  submissions: Record<string, never>
  api: { period?: DashboardPeriod }
  activity: { period?: DashboardPeriod }
  /** Project admins see it. */
  health: Record<string, never>
  /** Project admins see it. */
  backups: Record<string, never>
  /** Project admins see it. */
  'webhook-deliveries': Record<string, never>
  /** Stat tiles per document type (at most 6): documents, published, drafts, created in the period. */
  'content-stats': { types?: string[]; /** Default 30d. */ period?: DashboardPeriod }
  /** Scheduled publishes and planned dates of the next 7 days. */
  upcoming: { /** 3–15, default 6. */ limit?: number }
  /** The viewer's unread mentions and replies (the comments part of the workspace module; people only). */
  'comments-for-you': { /** 3–15, default 5. */ limit?: number }
  /** The websites, the last publish and the last deploy hook delivery. */
  'site-status': Record<string, never>
  /** The agents' background runs and the AI spend against the budget (the agents module). */
  'agent-activity': { /** Default 7d. */ period?: DashboardPeriod }
  /** A shared saved view in its own layout. */
  view: { /** The id of a shared saved view of the dataset. */ view: string }
  /** A shared saved view as a number, a list, a table or a chart. */
  query: {
    view: string
    /** Default number. */
    display?: 'number' | 'list' | 'table' | 'chart'
    /** list and table: 3–20 rows, default 5. */
    limit?: number
    /** chart: the field to group by (default: the chart view's own). */
    by?: string
  }
  /** A note in Markdown (at most 4000 characters). */
  text: { text: string }
  /**
   * A full-width banner that introduces the project; place it first. Buttons link to a project screen (`content/post`),
   * a Studio path (`/organizations`) or an https:// address; other schemes are refused.
   */
  intro: {
    /** At most 60 characters. */ eyebrow?: string
    /** At most 120 characters. */ title: string
    /** Markdown (at most 2000 characters); raw HTML is not shown. */ body?: string
    /** A library image of the project (`image-…` asset id). Viewers who cannot read it see the intro without it. */ image?: string
    /** Default image-right. */ layout?: 'image-right' | 'image-left' | 'none'
    /** Default default; brand tints the banner. */ tone?: 'default' | 'brand'
    /** At most two; the first is the primary button. */ ctas?: { label: string; url: string }[]
  }
}
export type BuiltinWidgetId = keyof ProjectWidgetSettings
/** A plugin's widget: `<plugin>.<name>` (e.g. `seo.score`), with the settings its plugin defines. */
export type PluginWidgetId = `${string}.${string}`
export type DashboardWidgetId = BuiltinWidgetId | PluginWidgetId
export type WidgetSettings<W extends string> = W extends BuiltinWidgetId ? ProjectWidgetSettings[W] : Record<string, unknown>

/** One placed widget. */
export interface DashboardWidget<W extends DashboardWidgetId = DashboardWidgetId> {
  /** Unique across the dashboard: 1–40 letters, digits or dashes. Default: the widget id (`-2`, `-3` for more of one kind). */
  key?: string
  widget: W
  /** Default: the widget's own width (6 for a plugin's). */
  width?: DashboardWidth
  /** A heading of its own instead of the widget's title (at most 80 characters). */
  title?: string
  settings?: WidgetSettings<W>
}
/** Any placed widget, with its settings typed by its id. */
export type DashboardWidgetItem = { [W in BuiltinWidgetId]: DashboardWidget<W> }[BuiltinWidgetId] | DashboardWidget<PluginWidgetId>

export interface DashboardSection {
  /** Default: made from the title (or s1, s2, …). */
  key?: string
  /** The section's heading (at most 80 characters); none for a section without one. */
  title?: string
  widgets: DashboardWidgetItem[]
}

/** One of several dashboards, shown as a tab (TES-817). */
export interface DashboardTab {
  /** Default: made from the title (or t1, t2, …). */
  key?: string
  /** The tab's name (at most 80 characters); required when there are several tabs. */
  title?: string
  /** The roles it shows to: built-in role names (owner, admin, developer, editor, contributor, viewer) or custom role ids. Left out: everyone. Admins see every tab. */
  roles?: string[]
  sections: DashboardSection[]
}

type StoredSection = { key: string; title?: string; widgets: { key: string; widget: string; width: number; title?: string; settings?: Record<string, unknown> }[] }
/** What defineDashboard returns: the JSON the server stores, with every key and width filled in. */
export interface Dashboard {
  sections: StoredSection[]
}
/** What defineDashboard({ tabs }) returns. */
export interface TabbedDashboard {
  tabs: { key: string; title?: string; roles?: string[]; sections: StoredSection[] }[]
}

export class DashboardDefinitionError extends Error {
  /** Where in the definition, e.g. `sections[1].widgets[0].width`. */
  path?: string
}

export const GRID_COLUMNS: 12
export const MIN_WIDTH: 3
export const DASHBOARD_LIMITS: { readonly tabs: 8; readonly roles: 20; readonly sections: 12; readonly widgets: 48; readonly sectionWidgets: 24; readonly title: 80 }
/** The built-in project widgets and the width each takes when none is given. */
export const PROJECT_WIDGETS: Readonly<Record<BuiltinWidgetId, number>>

type WidgetOptions<W extends DashboardWidgetId> = Omit<DashboardWidget<W>, 'widget'>
/** Settings without a default (View, Query, Text) make `settings` required. */
type NeedsSettings<W extends DashboardWidgetId> = W extends BuiltinWidgetId ? ({} extends ProjectWidgetSettings[W] ? false : true) : false

/** One placed widget: `widget('query', { width: 3, title: 'Posts', settings: { view: 'all-posts' } })`. */
export function widget<W extends DashboardWidgetId>(id: W, ...options: NeedsSettings<W> extends true ? [WidgetOptions<W> & { settings: WidgetSettings<W> }] : [WidgetOptions<W>?]): DashboardWidget<W>
/** A section: `section('Blog', [widget('recently-edited'), …])`; `null` for one without a heading. */
export function section(title: string | null, widgets: DashboardWidgetItem[], options?: { key?: string }): DashboardSection

/**
 * The project dashboard for separe.config.ts (`dashboard: defineDashboard({ sections })`), deployed with
 * `separe schema deploy`. Checks the shape, fills in widths and keys, and returns the JSON the server stores.
 */
export function defineDashboard(input: { sections: DashboardSection[] } | Dashboard): Dashboard
/** Several dashboards as tabs, each for the roles it names: `defineDashboard({ tabs: [tab('Editorial', [...], { roles: ['editor'] })] })`. */
export function defineDashboard(input: { tabs: DashboardTab[] } | TabbedDashboard): TabbedDashboard
/** A tab: `tab('Editorial', [section(…)], { roles: ['editor', 'contributor'] })`. */
export function tab(title: string | null, sections: DashboardSection[], options?: { key?: string; roles?: string[] }): DashboardTab
