// TES-779: the demo's pins. The person who opens the Studio (the demo admin, or the instance admin who owns a demo made
// with `demo --organization`) finds a few tools of More pinned to the sidebar of every demo project, a different few in
// each (the Demo site's below, each use case's in its `pins`), so the Pinned group shows from the first sign-in.
//
// A pin is written through the pins service (src/views/pins.ts) as that person, like the Studio's pin button. A tool
// that is off in the project (its module or plugin off, no preview, one language, no form) is left out: its pin would
// show nothing. A pin the person has already is left as it is (its label and place); `--refresh` adds the missing ones.
import type { App } from '../../server/context.ts'
import type { Project, User } from '../../store/types.ts'
import { Pins, PIN_LIMIT } from '../../views/pins.ts'
import { can, resolveAccess, type Principal } from '../../auth/permissions.ts'
import { moduleEnabled, type ModuleName } from '../../modules.ts'
import { isFormType } from '../../schema/type-options.ts'
import { forbidden } from '../../lib/errors.ts'

/** A built-in tool of the sidebar (admin/src/lib/tools.ts) or a plugin's (`<plugin>/<tool>`). */
export type DemoPinTool = 'calendar' | 'presentation' | 'translations' | 'trash' | 'submissions' | 'notes' | 'discussions' | 'automations'
  | 'analytics' | 'email' | 'schema' | 'query' | 'seo/seo'

/**
 * The tools the demo pins: the label the Studio's pin button gives them, and when the Studio shows them (as
 * admin/src/lib/tools.ts decides: the module, the preview, the languages, a form type; the owner has every permission).
 */
const TOOLS: Record<DemoPinTool, { label: string; on: (app: App, project: Project) => boolean }> = {
  calendar: { label: 'Calendar', on: () => true },
  presentation: { label: 'Presentation', on: (_, p) => !!(p.settings.preview?.url || p.settings.sites?.some((s) => s.previewUrl)) },
  translations: { label: 'Translations', on: (_, p) => (p.settings.i18n?.languages?.length ?? 0) > 1 },
  trash: { label: 'Trash', on: () => true },
  submissions: { label: 'Submissions', on: (app, p) => moduleEnabled(app, 'forms', p.id) && app.schemas.get(p.id).def.types.some(isFormType) },
  notes: { label: 'Notes', on: moduleOn('workspace.notes') },
  discussions: { label: 'Discussions', on: moduleOn('workspace.discussions') },
  automations: { label: 'Automations', on: moduleOn('automations') },
  analytics: { label: 'Analytics', on: moduleOn('analytics') },
  email: { label: 'Email log', on: () => true },
  schema: { label: 'Schema', on: () => true },
  query: { label: 'Query', on: () => true },
  'seo/seo': { label: 'SEO', on: plugin('seo.search', 'seo') },
}

/** The Demo site's pins: its live preview, its German translations and the form submissions waiting for the team. */
export const DEMO_SITE_PINS: readonly DemoPinTool[] = ['presentation', 'translations', 'submissions']

function moduleOn(m: ModuleName) { return (app: App, p: Project) => moduleEnabled(app, m, p.id) }
function plugin(name: string, tool: string) {
  return (app: App, p: Project) => {
    const lp = app.plugins.plugins.get(name.split('.')[0])
    const tools = (lp?.manifest?.provides as { studio?: { tools?: unknown } } | undefined)?.studio?.tools
    return !!lp && app.plugins.instanceEnabled(name) && app.plugins.isEnabled(p, name) && !app.plugins.offByModule(p, lp) && Array.isArray(tools) && tools.includes(tool)
  }
}

/** Is the tool on in the project, so a pin of it shows in the sidebar? */
export const demoPinToolOn = (app: App, project: Project, tool: DemoPinTool): boolean => TOOLS[tool].on(app, app.project(project.id))

/**
 * Pins the tools that are on in the project for `person`, in the order given, after the pins they have. A tool pinned
 * already stays as it is; nothing is added past the limit. Returns the targets added (or, with dryRun, that would be).
 */
export function seedPins(app: App, project: Project, person: User, tools: readonly DemoPinTool[], opts: { dryRun?: boolean } = {}): string[] {
  const principal: Principal = { kind: 'user', user: person }
  const caller = {
    principal,
    access: (pid: string) => resolveAccess(principal, pid, () => 'owner'),
    need: (a: ReturnType<typeof resolveAccess>, perm: string, dataset?: string) => { if (!can(a, perm as never, dataset)) throw forbidden(perm) },
    instanceAdmin: () => {},
  }
  const scope = `project:${project.id}`
  const svc = new Pins(app)
  const have = svc.list(caller, scope).views
  const pinned = new Set(have.map((v) => v.target))
  const added: string[] = []
  for (const tool of tools) {
    const target = `tool:${tool}`
    if (pinned.has(target) || !demoPinToolOn(app, project, tool) || have.length + added.length >= PIN_LIMIT) continue
    if (!opts.dryRun) svc.save(caller, undefined, { target, label: TOOLS[tool].label }, { scope })
    added.push(target)
  }
  return added
}
