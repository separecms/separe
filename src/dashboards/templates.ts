// TES-817: starting dashboards, one per purpose (./purposes.ts). A template is code: it reads the project's facts (the
// widgets the admin may place here, the shared saved views, the types) and builds a definition (./definition.ts). It
// never places a widget whose requirement fails (a module that is off, a plugin that is not installed, no shared view
// for a View widget): each one it leaves out is listed in `skipped` with the reason.
//
// A project nobody arranged shows the template of its primary purpose, built when it is read (src/dashboards/service.ts),
// so the start fits the project as it grows; an arranged dashboard, or one deployed from code, never changes by
// itself. `general` (no purpose) keeps the built-in default list (the `default` template). More than one purpose
// stacks: the primary template comes first and each other applying purpose adds only its own sections, with no widget
// placed twice.
//
// The gallery (GET /v1/dashboards/project/<id>/templates, MCP list_dashboard_templates) builds every template for the
// project; apply (POST …/templates/<id>/apply, MCP apply_dashboard_template) saves one, replacing or appending.
//
// TES-819 (later): a widget may grow an optional digest(); templates only place widgets and need no change for it.
import type { DashboardDefinition, DashboardItem, DashboardSection } from './definition.ts'
import type { ProjectPurposes, Purpose } from './purposes.ts'
import { stableStringify } from '../lib/json.ts'

/** What a template reads about the project, as the admin building it sees it (the service computes it). */
export interface TemplateFacts {
  purposes: ProjectPurposes
  /** Why the widget cannot be placed here with these settings, or null when it can (known, visible, settings fit). */
  problem(widget: string, settings?: Record<string, unknown>): string | null
  /** May the widget be placed more than once (the catalogue's `repeatable`)? */
  repeatable(widget: string): boolean
  /** The widget's title in the catalogue (its id when unknown). */
  title(widget: string): string
  /** Shared saved views of the dataset that the admin reads, in their order. */
  views: { id: string; name: string; type: string; kind: string; groupBy: string | null }[]
  /** Document types with a slug field (pages of a website). */
  slugTypes: string[]
  /** Form types (private types with form.enabled). */
  formTypes: string[]
  /** The document types the knowledge bases are built from (from `_type == "…"` source filters). */
  knowledgeSourceTypes: string[]
  /** The default list (the widgets on the default dashboard, in order, at their widths). */
  defaultWidgets: { widget: string; width: number }[]
}

/** A widget a template left out, and why. */
export interface SkippedWidget { widget: string; title: string; reason: string }
export interface BuiltTemplate { definition: DashboardDefinition; skipped: SkippedWidget[] }

export interface DashboardTemplate {
  id: string
  scope: 'project'
  title: string
  description: string
  /** The purposes it is the start for (empty: `general`). */
  purposes: (Purpose | 'general')[]
  build(f: TemplateFacts, b: TemplateBuilder): void
}

type Place = { widget: string; width: number; key?: string; title?: string; settings?: Record<string, unknown>; reason?: string }

/** Collects the sections of a template: each widget is checked, and left out with its reason when it cannot be placed. */
export class TemplateBuilder {
  sections: DashboardSection[] = []
  skipped: SkippedWidget[] = []
  #f: TemplateFacts
  #keys = new Set<string>()
  constructor(f: TemplateFacts) { this.#f = f }

  #key(base: string): string {
    let k = base
    for (let n = 2; this.#keys.has(k); n++) k = `${base}-${n}`
    this.#keys.add(k)
    return k
  }

  /** Leave a widget out (a requirement the facts show fails before the widget is even asked). */
  skip(widget: string, reason: string) { const t = this.#f.title(widget); this.skipped.push({ widget, title: t === widget ? PLUGIN_WIDGET_TITLES[widget] ?? widget : t, reason }) }

  /** A section of widgets; the ones that cannot be placed are skipped, a section left empty is dropped. */
  section(key: string, title: string | undefined, places: (Place | null)[]) {
    const widgets: DashboardItem[] = []
    for (const p of places) {
      if (!p) continue
      const problem = this.#f.problem(p.widget, p.settings)
      if (problem) { this.skip(p.widget, p.reason ?? problem); continue }
      widgets.push({ key: this.#key(p.key ?? p.widget), widget: p.widget, width: p.width, ...(p.title ? { title: p.title } : {}), ...(p.settings ? { settings: p.settings } : {}) })
    }
    if (widgets.length) this.sections.push({ key: this.#key(key), ...(title ? { title } : {}), widgets })
  }
}

/** The titles of the built-in plugins' widgets, for a template that leaves one out while its plugin is off. */
const PLUGIN_WIDGET_TITLES: Record<string, string> = { 'seo.score': 'SEO score', 'seo-insights.search': 'Search insights', 'geo.ai-visibility': 'AI visibility' }

const REASONS: Record<string, string> = {
  knowledge: 'the Knowledge module is off, or the project has no knowledge base',
  'agent-activity': 'the Agents module is off',
  'comments-for-you': 'the Comments module is off',
  upcoming: 'the Calendar module is off',
  submissions: 'the Forms module is off',
  api: 'the Analytics module is off',
}
/** The reason a known widget is usually missing (a plugin's: its plugin). */
const reason = (widget: string) => REASONS[widget] ?? (widget.includes('.') ? `the ${widget.split('.')[0]} plugin is off or not installed` : undefined)
const w = (widget: string, width: number, o: Omit<Place, 'widget' | 'width'> = {}): Place => ({ widget, width, ...o, reason: o.reason ?? reason(widget) })

/** Board, timeline and calendar views need the room (the View widget's minimum for them is 8 columns). */
const WIDE_LAYOUTS = new Set(['board', 'timeline', 'calendar'])

export const PROJECT_TEMPLATES: DashboardTemplate[] = [
  {
    id: 'website', scope: 'project', title: 'Website', purposes: ['website'],
    description: 'For a public website: what waits today, the content at a glance, the site, its SEO and deploys, and the team.',
    build(f, b) {
      b.section('today', 'Today', [w('tasks', 6), w('recently-edited', 6, { key: 'recent' }), w('upcoming', 6), w('publish-blockers', 12, { key: 'blockers' }), w('getting-started', 12, { key: 'setup' })])
      const pages = f.views.filter((v) => f.slugTypes.includes(v.type)).slice(0, 2)
      if (!pages.length) b.skip('query', 'no shared saved view of a type with a slug')
      b.section('content', 'Content', [w('content-stats', 12, { key: 'stats' }), ...pages.map((v) => w('query', 6, { key: `count-${v.id}`.slice(0, 40), title: v.name, settings: { view: v.id, display: 'number' } }))])
      b.section('website', 'Website', [w('site-status', 6, { key: 'site' }), w('api', 6), w('seo.score', 6, { key: 'seo' }), w('seo-insights.search', 6, { key: 'search' }), w('geo.ai-visibility', 6, { key: 'ai-visibility' }), w('webhook-deliveries', 6, { key: 'deliveries' })])
      b.section('team', 'Team', [w('activity', 6), w('health', 6), w('backups', 6)])
    },
  },
  {
    id: 'workspace', scope: 'project', title: 'Workspace', purposes: ['workspace'],
    description: 'For private internal work: your tasks and pages, mentions and dates, the team\'s board and a note on what the space is for.',
    build(f, b) {
      b.section('today', 'Today', [w('tasks', 6), w('recently-edited', 6, { key: 'mine', title: 'Your pages', settings: { by: 'me' } }), w('comments-for-you', 6, { key: 'comments' }), w('upcoming', 6)])
      const board = f.views.find((v) => WIDE_LAYOUTS.has(v.kind))
      if (!board) b.skip('view', 'no shared board, timeline or calendar view')
      b.section('work', 'Work', [
        board ? w('view', 12, { key: 'board', title: board.name, settings: { view: board.id } }) : null,
        w('recently-edited', 6, { key: 'recent' }),
        w('text', 6, { key: 'note', title: 'About this space', settings: { text: 'What this space is for, who works here and where to start. A project admin edits this note in Edit dashboard.' } }),
      ])
      b.section('team', 'Team', [w('activity', 12)])
    },
  },
  {
    id: 'knowledge', scope: 'project', title: 'Knowledge base', purposes: ['knowledge'],
    description: 'For knowledge bases agents read: the bases with stale and missing sources, the agents\' runs, and the source documents.',
    build(f, b) {
      b.section('knowledge', 'Knowledge', [w('knowledge', 12), w('agent-activity', 6, { key: 'agents' }), w('tasks', 6)])
      const types = f.knowledgeSourceTypes.slice(0, 50)
      b.section('sources', 'Sources', [w('recently-edited', 6, { key: 'sources', title: 'Source documents', ...(types.length ? { settings: { types } } : {}) }), w('activity', 6)])
    },
  },
  {
    id: 'leads', scope: 'project', title: 'Forms and leads', purposes: ['leads'],
    description: 'For forms and leads: new submissions with their trend, tasks, the forms by status and the webhooks that pass them on.',
    build(f, b) {
      b.section('inbox', 'Inbox', [w('submissions', 6), w('tasks', 6)])
      const view = f.views.find((v) => f.formTypes.includes(v.type))
      if (!view) b.skip('query', 'no shared saved view of a form type')
      const chart = view && (view.groupBy || view.kind === 'chart') ? { view: view.id, display: 'chart' } : view ? { view: view.id, display: 'number' } : null
      b.section('forms', 'Forms', [chart && view ? w('query', 6, { key: 'by-status', title: view.name, settings: chart }) : null, w('webhook-deliveries', 6, { key: 'deliveries' })])
    },
  },
  {
    id: 'default', scope: 'project', title: 'Default', purposes: ['general'],
    description: 'The built-in dashboard: every widget your role allows, in one grid, for a project that does not fit a purpose yet.',
    build(f, b) { b.section('main', undefined, f.defaultWidgets.map((x) => ({ widget: x.widget, width: x.width, key: x.widget }))) },
  },
]

export const templateById = (id: string) => PROJECT_TEMPLATES.find((t) => t.id === id)
/** The template of a purpose (`general`: the default one). */
export const templateOf = (p: string) => PROJECT_TEMPLATES.find((t) => (t.purposes as string[]).includes(p)) ?? templateById('default')!

/** One template built for the project, alone. */
export function buildTemplate(t: DashboardTemplate, f: TemplateFacts): BuiltTemplate {
  const b = new TemplateBuilder(f)
  t.build(f, b)
  return { definition: { sections: b.sections }, skipped: b.skipped }
}

/**
 * The template of the primary purpose with the other applying purposes stacked below it: each adds only its own
 * sections, with no widget placed twice, and the built-in dashboard's plugin widgets the template does not place come
 * last (section Plugins). This is the dashboard of a project nobody arranged, and the suggested template.
 */
export function buildRecommended(f: TemplateFacts): BuiltTemplate & { template: string; includes: string[] } {
  const primary = templateOf(f.purposes.primary)
  const out = buildTemplate(primary, f)
  const includes: string[] = []
  for (const p of f.purposes.purposes.slice(1)) {
    const t = templateOf(p.id)
    if (t.id === primary.id || includes.includes(t.id)) continue
    const next = buildTemplate(t, f)
    const before = out.definition.sections.reduce((n, s) => n + s.widgets.length, 0)
    out.definition = appendSections(out.definition, next.definition, f.repeatable)
    if (out.definition.sections.reduce((n, s) => n + s.widgets.length, 0) > before) includes.push(t.id)
    out.skipped.push(...next.skipped.filter((s) => !out.skipped.some((x) => x.widget === s.widget)))
  }
  // The plugins' widgets of the built-in dashboard follow, as they do there (a plugin's widget shows wherever it is on).
  const placed = new Set(out.definition.sections.flatMap((s) => s.widgets.map((x) => x.widget)))
  const plugins = f.defaultWidgets.filter((d) => d.widget.includes('.') && !placed.has(d.widget) && f.problem(d.widget) === null)
  if (plugins.length) {
    out.definition = appendSections(out.definition, { sections: [{ key: 'plugins', title: 'Plugins', widgets: plugins.map((d) => ({ key: d.widget.replace(/[^a-z0-9-]/gi, '-').slice(0, 40), widget: d.widget, width: d.width })) }] }, f.repeatable)
  }
  return { ...out, template: primary.id, includes }
}

/**
 * `extra`'s sections after `base`'s, without the widgets `base` already places (the same non-repeatable widget, or the
 * same widget with the same settings); keys that clash get `-2`, `-3`. Sections left empty are dropped, and a section
 * whose title `base` already has adds its widgets to that one. `repeatable`
 * says which widgets may be placed twice (the catalogue's flag).
 */
export function appendSections(base: DashboardDefinition, extra: DashboardDefinition, repeatable: (widget: string) => boolean): DashboardDefinition {
  const keys = new Set(base.sections.flatMap((s) => [s.key, ...s.widgets.map((x) => x.key)]))
  const placed = base.sections.flatMap((s) => s.widgets)
  const free = (k: string) => { let n = k; for (let i = 2; keys.has(n); i++) n = `${k.slice(0, 36)}-${i}`; keys.add(n); return n }
  const same = (a: DashboardItem, x: DashboardItem) => a.widget === x.widget && (!repeatable(x.widget) || stableStringify(a.settings ?? {}) === stableStringify(x.settings ?? {}))
  const sections: DashboardSection[] = base.sections.map((s) => ({ ...s, widgets: [...s.widgets] }))
  const titled = (t: string | undefined) => (t ? sections.find((s) => s.title?.toLowerCase() === t.toLowerCase()) : undefined)
  for (const s of extra.sections) {
    const widgets = s.widgets.filter((x) => !placed.some((a) => same(a, x))).map((x) => { const item = { ...x, key: free(x.key) }; placed.push(item); return item })
    if (!widgets.length) continue
    // TES-817: a section of the same title (two purposes' "Today") takes the widgets instead of a second one
    const into = titled(s.title)
    if (into) into.widgets.push(...widgets)
    else sections.push({ key: free(s.key), ...(s.title ? { title: s.title } : {}), widgets })
  }
  return { sections }
}
