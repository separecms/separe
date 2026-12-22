// The use cases: what a project is for. One table for everything that starts from it: the starter schemas of `init`
// (src/setup/templates.ts) and the starting dashboards (src/dashboards/templates.ts) each name the use case they are for.
//
// The use case of a project is computed from its facts and never stored: there is no "project type" and no picker. The
// schema, the modules, the plugins and the settings are the facts, and the use case follows them as the project grows
// (TES-591 adds types, views and modules, so it moves the use case by itself). It is a hint: it picks the dashboard a
// project nobody arranged starts from and the template the gallery suggests.
//
// Each use case is scored from signals that cost nothing to read; every signal adds 1 point (leads has one signal
// worth 2). One applies at 2 points or more; the primary one has the highest score (ties: workspace, website, leads).
// None reaching 2 (an empty new project): `general`, the built-in dashboard.
//
//   website    sites or a preview URL · a public type with a slug · the seo plugin · the feeds or analytics
//              module · webhooks (deploy hooks are webhooks)
//   workspace  pages (a type in document mode) · a private default dataset · the notes part, or a shared
//              board or timeline view · page or database templates (TES-849: template documents of the default dataset)
//   leads      the forms module with a form type (2)
//
// The facts are the project's, not the viewer's: two people of one project see the same use case.
import type { App } from './server/context.ts'
import type { Dataset, Project } from './store/types.ts'
import { editorOptions } from './editor/expand.ts'
import { moduleEnabled } from './modules.ts'
import { SavedViewStore, datasetScope } from './views/store.ts'
import { isTemplate } from './content/templates.ts'

/** Every use case: its title, and what a project of it looks like ("This project looks like …"). In the order of ties. */
export const USE_CASES = {
  workspace: { title: 'Workspace', looksLike: 'a workspace' },
  website: { title: 'Website', looksLike: 'a website' },
  leads: { title: 'Forms and leads', looksLike: 'forms and leads' },
  general: { title: 'General', looksLike: 'nothing in particular yet' },
} as const
export type UseCase = keyof typeof USE_CASES
/** The use cases a project is scored for (`general` is what is left). */
type Scored = Exclude<UseCase, 'general'>
const SCORED = ['workspace', 'website', 'leads'] as const satisfies readonly Scored[]
/** A use case applies from this many points. */
export const USE_CASE_THRESHOLD = 2

export interface UseCaseMatch { id: Scored; score: number; signals: string[] }
export interface ProjectUseCases {
  /** The use case with the highest score, or `general` when none reaches the threshold. */
  primary: UseCase
  /** How the Studio says it: "a website". */
  looksLike: string
  /** The use cases that apply (score 2 or more), the primary first. */
  matches: UseCaseMatch[]
}

/** The facts a use case is computed from (all cheap: settings, the schema, switches, two small tables). */
export interface UseCaseFacts {
  sites: boolean
  publicSlugType: boolean
  plugins: string[]
  modules: string[]
  webhooks: number
  pages: boolean
  privateDataset: boolean
  /** Layouts of the shared saved views of the default dataset. */
  viewLayouts: string[]
  /** TES-849: the default dataset holds a page or database template (a `_template` document). */
  templates: boolean
  formTypes: number
}

/** The facts of a project, read from the app. */
export function useCaseFacts(app: App, project: Project, dataset?: Dataset): UseCaseFacts {
  const ds = dataset ?? app.dataset(project)
  const types = app.schemas.get(project.id).documentTypes()
  const on = (m: string) => moduleEnabled(app, m as never, project.id)
  const s = project.settings
  let layouts: string[] = []
  try { layouts = new SavedViewStore(app.admin.db).list('documents', datasetScope(ds.id), null).map((v) => v.layout ?? '') } catch { layouts = [] }
  return {
    sites: (s.sites ?? []).length > 0 || !!s.preview?.url,
    publicSlugType: ds.visibility === 'public' && types.some((t) => t.visibility !== 'private' && (t.fields ?? []).some((f) => f.type === 'slug')),
    plugins: ['seo', 'seo-insights'].filter((n) => { try { return app.plugins.isEnabled(project, n) } catch { return false } }),
    modules: ['feeds', 'analytics', 'workspace.notes', 'forms', 'agents', 'workspace.comments'].filter(on),
    webhooks: app.admin.hooks(project.id).length,
    pages: types.some((t) => editorOptions(t)?.mode === 'document'),
    privateDataset: ds.visibility === 'private',
    viewLayouts: layouts,
    templates: hasTemplate(app, ds),
    formTypes: types.filter((t) => t.visibility === 'private' && (t as { form?: { enabled?: boolean } }).form?.enabled).length,
  }
}

/** TES-849: does the dataset hold a template? (The documents are in memory; it stops at the first.) */
function hasTemplate(app: App, ds: Dataset): boolean {
  try { for (const d of app.store.load(ds).values()) if (isTemplate(d)) return true } catch { /* an unreadable dataset has none */ }
  return false
}

/** The use cases of a project from its facts (pure: tests call it with made-up facts). */
export function scoreUseCases(f: UseCaseFacts): ProjectUseCases {
  const has = (m: string) => f.modules.includes(m)
  const signals: Record<Scored, string[]> = { workspace: [], website: [], leads: [] }
  const points: Record<Scored, number> = { workspace: 0, website: 0, leads: 0 }
  const add = (p: Scored, signal: string, n = 1) => { signals[p].push(signal); points[p] += n }
  if (f.sites) add('website', 'sites')
  if (f.publicSlugType) add('website', 'public pages with a slug')
  if (f.plugins.includes('seo')) add('website', 'SEO plugin')
  const traffic = ['feeds', 'analytics'].filter(has)
  if (traffic.length) add('website', traffic.join(' and '))
  if (f.webhooks) add('website', 'webhooks')
  if (f.pages) add('workspace', 'pages')
  if (f.privateDataset) add('workspace', 'private dataset')
  const work = has('workspace.notes') ? ['notes'] : []
  const boards = f.viewLayouts.filter((l) => l === 'board' || l === 'timeline')
  if (work.length || boards.length) add('workspace', work.length ? work.join(' and ') : `${boards[0]} views`)
  if (f.templates) add('workspace', 'templates')
  if (has('forms') && f.formTypes > 0) add('leads', 'forms', 2)
  const matches = SCORED.filter((p) => points[p] >= USE_CASE_THRESHOLD)
    .map((id) => ({ id, score: points[id], signals: signals[id] }))
    .sort((a, b) => b.score - a.score || SCORED.indexOf(a.id) - SCORED.indexOf(b.id))
  const primary = matches[0]?.id ?? 'general'
  return { primary, looksLike: USE_CASES[primary].looksLike, matches }
}

/** The use cases of a project (get_project_context, the template gallery, the default dashboard). */
export function projectUseCases(app: App, project: Project, dataset?: Dataset): ProjectUseCases {
  return scoreUseCases(useCaseFacts(app, project, dataset))
}
