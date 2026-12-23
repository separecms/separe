// The demo organization's use-case projects: next to the Demo site (the full feature showcase, which
// examples/next-site mirrors), one project per use case separe.dev communicates, each with the schema and the content a
// real customer of that kind would have. A prospect opens the project that matches their site and sees what Separe does
// for it today. The schemas follow the use-case pages of the website (separe-web, app/(site)/use-cases/cases/*.ts):
// the type and field names those pages show are the names here.
//
// `seedUseCases` creates them (src/cli/seed.ts, after the Demo site's team exists); `separe-server demo --organization
// <name> --refresh` brings them current (src/cli/seed-refresh.ts finds each by its name in the organization).
import type { App } from '../../../server/context.ts'
import type { User } from '../../../store/types.ts'
import { onlyModules, setProjectModules } from '../../../modules.ts'
import { DEMO_TEAM } from '../people.ts'
import { useCaseKit, type PersonKey, type UseCase } from './kit.ts'
import { seedPins } from '../pins.ts'
import { recordDemoProject } from '../made.ts'
import { company } from './company.ts'
import { blog } from './blog.ts'
import { docs } from './docs.ts'
import { wiki } from './wiki.ts'
import { agentKnowledge } from './agent-knowledge.ts'
import { careers } from './careers.ts'
import { shop } from './shop.ts'
import { realEstate } from './real-estate.ts'

export type { UseCase } from './kit.ts'

/** The use-case projects, in the order the organization lists them. */
export const USE_CASES: readonly UseCase[] = [company, blog, docs, wiki, agentKnowledge, careers, shop, realEstate]

export interface SeededUseCase { key: string; name: string; projectId: string; private: boolean; /** The owner's pinned tools (targets). */ pins: string[] }

/**
 * Creates every use-case project in the organization, owned by `owner`, with the demo people who work in it. `only`
 * limits it to some keys (the refresh adds the ones an organization lacks). Returns what it created.
 */
export async function seedUseCases(app: App, opts: { organizationId: string; owner: User; only?: readonly string[]; now?: number; /** TES-922: of the plain demo: remember which projects it made (../made.ts). */ record?: boolean }): Promise<SeededUseCase[]> {
  const people: Partial<Record<PersonKey, User>> = {}
  for (const p of DEMO_TEAM) { const u = app.admin.userByEmail(p.email); if (u) people[p.key as PersonKey] = u }
  if (!app.plugins.plugins.size) await app.plugins.loadFromEnv()
  const out: SeededUseCase[] = []
  for (const uc of USE_CASES) {
    if (opts.only && !opts.only.includes(uc.key)) continue
    const project = app.admin.createProject({ name: uc.name, ownerId: opts.owner.id, organizationId: opts.organizationId,
      datasets: [{ name: 'production', visibility: uc.private ? 'private' : 'public' }] })
    if (uc.settings) app.admin.updateProject(project.id, { settings: uc.settings as never })
    // Only the modules it uses; the rest off in this project (the instance may have every module on for the Demo site).
    setProjectModules(app, project.id, onlyModules(uc.modules))
    for (const name of uc.plugins ?? []) if (app.plugins.switchNames().includes(name) && app.plugins.instanceEnabled(name)) app.plugins.switchProject(project.id, { [name]: true })
    for (const [name, options] of Object.entries(uc.pluginOptions ?? {})) if (app.plugins.plugins.has(name) && app.plugins.instanceEnabled(name)) app.plugins.configure(project.id, name, { options })
    const store = app.identity.store
    for (const [k, role] of Object.entries(uc.members)) { const u = people[k as PersonKey]; if (u && u.id !== opts.owner.id) store.setMember(project.id, u.id, role!, null) }
    await uc.seed(useCaseKit(app, app.project(project.id), opts.owner, people, opts.now))
    const pins = seedPins(app, app.project(project.id), opts.owner, uc.pins) // TES-779: the owner's pinned tools of this project (../pins.ts)
    if (opts.record) recordDemoProject(app, project.id, uc.key)
    out.push({ key: uc.key, name: uc.name, projectId: project.id, private: uc.private, pins })
  }
  return out
}
