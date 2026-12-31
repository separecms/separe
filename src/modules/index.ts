// TES-894: the optional modules of the server, one entry each (./define.ts). Order: installs, routes and jobs run in it.
import type { Hono } from 'hono'
import type { App } from '../server/context.ts'
import type { Helpers, Http } from '../server/routes/shared.ts'
import { registerTaskSources } from '../agent/task-types.ts'
import { registerDatasetFields } from '../content/dataset-fields.ts'
import { registerMediaTraffic } from '../media/traffic.ts'
import { registerSettingsKeys } from '../content/settings-keys.ts'
import { registerFileSections } from '../setup/settings-file-section.ts'
import { registerWidgets } from '../dashboards/registry.ts'
import type { DoctorCheck } from '../setup/doctor.ts'
import type { ModuleDefinition } from './define.ts'
import { agents } from './agents.ts'
import { ai } from './ai.ts'
import { analytics } from './analytics.ts'
import { automations } from './automations.ts'
import { craft } from './craft.ts'
import { mcpServersModule } from './mcp-servers.ts'
import { feeds } from './feeds.ts'
import { firewall } from './firewall.ts'
import { forms } from './forms.ts'
import { graphql } from './graphql.ts'
import { notifications } from './notifications.ts'
import { profiles } from './profiles.ts'
import { translation } from './translation.ts'
import { workspace } from './workspace.ts'

export const MODULE_DEFINITIONS: ModuleDefinition[] = [
  notifications, feeds, graphql, mcpServersModule, forms, profiles, workspace, ai, agents, craft, automations, firewall, translation, analytics,
]
/** Every module and every part of one (a part has its own switch, routes and jobs). */
const definitions = (): ModuleDefinition[] => MODULE_DEFINITIONS.flatMap((m) => [m, ...(m.parts ?? [])])

/** Tool providers are process-wide (each call names its App), and tests create many Apps. */
const registered = new WeakSet<() => void>()
function once(register: () => void) {
  if (registered.has(register)) return
  registered.add(register)
  register()
}

/** App start (src/server/context.ts): every module's contributions and hooks, whether it is on or off. */
export function installModules(app: App): void {
  for (const m of definitions()) {
    const adds = m.adds?.() ?? {}
    registerWidgets(adds.widgets ?? [])
    registerDatasetFields(adds.datasetFields ?? [])
    if (adds.mediaTraffic) registerMediaTraffic(adds.mediaTraffic)
    registerTaskSources(adds.tasks ?? [])
    registerSettingsKeys(adds.settings ?? [])
    registerFileSections(adds.fileSections ?? [])
    for (const register of adds.tools ?? []) once(register)
    m.install?.(app)
  }
}

/** The checks the modules add to `separe doctor`: read from the list, since doctor also runs without an App. */
export const moduleDoctorChecks = (): DoctorCheck[] => definitions().flatMap((m) => m.adds?.().doctorChecks ?? [])

/** createHttpApp: the modules' middleware, around everything that follows. */
export function installModuleMiddleware(app: App, http: Hono<any>): void {
  for (const m of definitions()) m.middleware?.(app, http)
}

/** createHttpApp: every module's routes, with the module as a fact of each (src/server/route-facts.ts). */
export function registerModuleRoutes(core: Http, app: App, h: Helpers): void {
  for (const m of definitions()) {
    const http = core.scope({ module: m.name, ...(m.openedBy ? { openedBy: [...m.openedBy] } : {}) })
    for (const register of m.routes ?? []) register(http, app, h)
  }
}

/** The server's start (src/main.ts startJobs). */
export function startModuleJobs(app: App): void {
  for (const m of definitions()) m.jobs?.(app)
}

/** The server's stop. Resolves when every module has written what it still held. */
export async function stopModules(app: App): Promise<void> {
  await Promise.all(definitions().map((m) => m.stop?.(app)))
}
