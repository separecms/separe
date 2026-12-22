// TES-894: the optional modules of the server, one entry each (./define.ts). Order: installs, routes and jobs run in it.
import type { App } from '../server/context.ts'
import { registerTaskSources } from '../agent/task-types.ts'
import { registerDatasetFields } from '../content/dataset-fields.ts'
import { registerWidgets } from '../dashboards/registry.ts'
import type { ModuleDefinition } from './define.ts'
import { agents } from './agents.ts'
import { ai } from './ai.ts'
import { analytics } from './analytics.ts'
import { automations } from './automations.ts'
import { comments } from './comments.ts'
import { forms } from './forms.ts'

export const MODULE_DEFINITIONS: ModuleDefinition[] = [ai, agents, forms, automations, analytics, comments]

/** App start (src/server/context.ts): every module's contributions and hooks, whether it is on or off. */
export function installModules(app: App): void {
  for (const m of MODULE_DEFINITIONS) {
    const adds = m.adds?.() ?? {}
    registerWidgets(adds.widgets ?? [])
    registerDatasetFields(adds.datasetFields ?? [])
    registerTaskSources(adds.tasks ?? [])
    m.install?.(app)
  }
}
