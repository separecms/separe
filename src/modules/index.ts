// TES-894: the optional modules of the server, one entry each (./define.ts). Order: installs, routes and jobs run in it.
import type { App } from '../server/context.ts'
import { registerTaskSources } from '../agent/task-types.ts'
import { registerDatasetFields } from '../content/dataset-fields.ts'
import { registerSettingsKeys } from '../content/settings-keys.ts'
import { registerFileSections } from '../setup/settings-file-section.ts'
import { registerWidgets } from '../dashboards/registry.ts'
import type { DoctorCheck } from '../setup/doctor.ts'
import type { ModuleDefinition } from './define.ts'
import { agents } from './agents.ts'
import { ai } from './ai.ts'
import { analytics } from './analytics.ts'
import { automations } from './automations.ts'
import { comments } from './comments.ts'
import { feeds } from './feeds.ts'
import { firewall } from './firewall.ts'
import { forms } from './forms.ts'
import { notifications } from './notifications.ts'

export const MODULE_DEFINITIONS: ModuleDefinition[] = [ai, agents, forms, automations, firewall, analytics, comments, feeds, notifications]

/** App start (src/server/context.ts): every module's contributions and hooks, whether it is on or off. */
export function installModules(app: App): void {
  for (const m of MODULE_DEFINITIONS) {
    const adds = m.adds?.() ?? {}
    registerWidgets(adds.widgets ?? [])
    registerDatasetFields(adds.datasetFields ?? [])
    registerTaskSources(adds.tasks ?? [])
    registerSettingsKeys(adds.settings ?? [])
    registerFileSections(adds.fileSections ?? [])
    m.install?.(app)
  }
}

/** The checks the modules add to `separe doctor`: read from the list, since doctor also runs without an App. */
export const moduleDoctorChecks = (): DoctorCheck[] => MODULE_DEFINITIONS.flatMap((m) => m.adds?.().doctorChecks ?? [])
