// TES-817: what a project is for, computed from its facts and never stored. A purpose is a hint: it picks the template a
// project nobody arranged starts from (./templates.ts) and the template the gallery suggests. There is no stored
// "project type" and no picker: the schema, the modules, the plugins and the settings are the facts, and the purpose
// follows them as the project grows (TES-591's use cases add types, views and modules, so they move it by themselves).
//
// Each purpose is scored from signals that cost nothing to read; every signal adds 1 point (knowledge and leads have
// one signal worth 2). A purpose applies at 2 points or more; the primary one has the highest score (ties: knowledge,
// workspace, website, leads). None reaching 2 (an empty new project): `general`, today's default dashboard.
//
//   website    sites or a preview URL · a public type with a slug · the seo or geo plugin · the feeds or analytics
//              module · webhooks (deploy hooks are webhooks)
//   workspace  pages (a type in document mode) · a private default dataset · the notes or calendar module, or a shared
//              board or timeline view · page or database templates (TES-849: template documents of the default dataset)
//   knowledge  the knowledge module with at least one knowledge base (2)
//   leads      the forms module with a form type (2)
//
// The facts are the project's, not the viewer's: two people of one project see the same purpose.
import type { App } from '../server/context.ts'
import type { Dataset, Project } from '../store/types.ts'
import { editorOptions } from '../editor/expand.ts'
import { moduleEnabled } from '../modules.ts'
import { readKnowledgeSettings } from '../knowledge/bases.ts'
import { SavedViewStore, datasetScope } from '../views/store.ts'
import { isTemplate } from '../content/templates.ts'

export const PURPOSES = ['knowledge', 'workspace', 'website', 'leads'] as const
export type Purpose = (typeof PURPOSES)[number]
export type PrimaryPurpose = Purpose | 'general'
/** A purpose applies from this many points. */
export const PURPOSE_THRESHOLD = 2

export interface PurposeScore { id: Purpose; score: number; signals: string[] }
export interface ProjectPurposes {
  /** The purpose with the highest score, or `general` when none reaches the threshold. */
  primary: PrimaryPurpose
  /** The purposes that apply (score 2 or more), the primary first. */
  purposes: PurposeScore[]
}

/** The facts a purpose is computed from (all cheap: settings, the schema, switches, two small tables). */
export interface PurposeFacts {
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
  knowledgeBases: number
  formTypes: number
}

/** The facts of a project, read from the app. */
export function purposeFacts(app: App, project: Project, dataset?: Dataset): PurposeFacts {
  const ds = dataset ?? app.dataset(project)
  const types = app.schemas.get(project.id).documentTypes()
  const on = (m: string) => moduleEnabled(app, m as never, project.id)
  const s = project.settings
  let layouts: string[] = []
  try { layouts = new SavedViewStore(app.admin.db).list('documents', datasetScope(ds.id), null).map((v) => v.layout ?? '') } catch { layouts = [] }
  return {
    sites: (s.sites ?? []).length > 0 || !!s.preview?.url,
    publicSlugType: ds.visibility === 'public' && types.some((t) => t.visibility !== 'private' && (t.fields ?? []).some((f) => f.type === 'slug')),
    plugins: ['seo', 'geo', 'seo-insights'].filter((n) => { try { return app.plugins.isEnabled(project, n) } catch { return false } }),
    modules: ['feeds', 'analytics', 'notes', 'calendar', 'knowledge', 'forms', 'agents', 'comments'].filter(on),
    webhooks: app.admin.hooks(project.id).length,
    pages: types.some((t) => editorOptions(t)?.mode === 'document'),
    privateDataset: ds.visibility === 'private',
    viewLayouts: layouts,
    templates: hasTemplate(app, ds),
    knowledgeBases: on('knowledge') ? readKnowledgeSettings((s as { knowledge?: unknown }).knowledge).bases.length : 0,
    formTypes: types.filter((t) => t.visibility === 'private' && (t as { form?: { enabled?: boolean } }).form?.enabled).length,
  }
}

/** TES-849: does the dataset hold a template? (The documents are in memory; it stops at the first.) */
function hasTemplate(app: App, ds: Dataset): boolean {
  try { for (const d of app.store.load(ds).values()) if (isTemplate(d)) return true } catch { /* an unreadable dataset has none */ }
  return false
}

/** The purposes of a project from its facts (pure: tests call it with made-up facts). */
/** The plugins' names in the signals people read. */
const PLUGIN_NAMES: Record<string, string> = { seo: 'SEO', geo: 'AI visibility' }

export function scorePurposes(f: PurposeFacts): ProjectPurposes {
  const has = (m: string) => f.modules.includes(m)
  const signals: Record<Purpose, string[]> = { knowledge: [], workspace: [], website: [], leads: [] }
  const points: Record<Purpose, number> = { knowledge: 0, workspace: 0, website: 0, leads: 0 }
  const add = (p: Purpose, signal: string, n = 1) => { signals[p].push(signal); points[p] += n }
  if (f.sites) add('website', 'sites')
  if (f.publicSlugType) add('website', 'public pages with a slug')
  const seo = f.plugins.filter((p) => p === 'seo' || p === 'geo')
  if (seo.length) add('website', `${seo.map((p) => PLUGIN_NAMES[p] ?? p).join(' and ')} plugin${seo.length > 1 ? 's' : ''}`)
  const traffic = ['feeds', 'analytics'].filter(has)
  if (traffic.length) add('website', traffic.join(' and '))
  if (f.webhooks) add('website', 'webhooks')
  if (f.pages) add('workspace', 'pages')
  if (f.privateDataset) add('workspace', 'private dataset')
  const work = ['notes', 'calendar'].filter(has)
  const boards = f.viewLayouts.filter((l) => l === 'board' || l === 'timeline')
  if (work.length || boards.length) add('workspace', work.length ? work.join(' and ') : `${boards[0]} views`)
  if (f.templates) add('workspace', 'templates')
  if (has('knowledge') && f.knowledgeBases > 0) add('knowledge', 'knowledge bases', 2)
  if (has('forms') && f.formTypes > 0) add('leads', 'forms', 2)
  const applied = PURPOSES.filter((p) => points[p] >= PURPOSE_THRESHOLD)
    .map((id) => ({ id, score: points[id], signals: signals[id] }))
    .sort((a, b) => b.score - a.score || PURPOSES.indexOf(a.id) - PURPOSES.indexOf(b.id))
  return { primary: applied[0]?.id ?? 'general', purposes: applied }
}

/** The purposes of a project (get_project_context, the template gallery, the default dashboard). */
export function projectPurposes(app: App, project: Project, dataset?: Dataset): ProjectPurposes {
  return scorePurposes(purposeFacts(app, project, dataset))
}
