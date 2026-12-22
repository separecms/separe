// TES-894: an optional module as one declaration: what it adds to the server. The composition root loops over the list
// in ./index.ts and names no module; the core's lists (dashboard widgets, task kinds, the dataset page, …) name none
// either. Removing a module is removing its entry there.
//
// The name, the texts and the default of a module are in src/modules.ts (MODULE_INFO): a table without imports, which
// scripts, the CLI and the type ModuleName read without loading the server.
import type { App } from '../server/context.ts'
import type { ModuleName } from '../modules.ts'
import type { DashboardWidgetDef } from '../dashboards/types.ts'
import type { DatasetField } from '../content/dataset-fields.ts'
import type { SettingsKey } from '../content/settings-keys.ts'
import type { SettingsFileSection } from '../setup/settings-file-section.ts'
import type { DoctorCheck } from '../setup/doctor.ts'
import type { TaskSource } from '../agent/task-types.ts'

/** What a module adds to the core's registries. Each registry asks the module's switch itself when it is read. */
export interface ModuleContributions {
  /** Its dashboard widgets (src/dashboards/registry.ts); each one's `visible` asks for the module. */
  widgets?: readonly DashboardWidgetDef[]
  /** What it adds to a dataset's page (src/content/dataset-fields.ts). */
  datasetFields?: readonly DatasetField[]
  /** Its kinds of tasks in the Inbox (src/agent/task-types.ts); `list` is empty while the module is off. */
  tasks?: readonly TaskSource[]
  /** Its checks of `separe doctor` (src/setup/doctor.ts), which run on or off, with and without a server. */
  doctorChecks?: readonly DoctorCheck[]
  /** Its keys of project.settings: how a value is checked and what changes it (src/content/settings-keys.ts). */
  settings?: readonly SettingsKey[]
  /** Its sections of a project's settings file (src/setup/settings-file-section.ts). */
  fileSections?: readonly SettingsFileSection[]
}

export interface ModuleDefinition {
  name: ModuleName
  /** Read when an App is made, never while the files load: the features import each other. */
  adds?(): ModuleContributions
  /** When an App is made, on or off: listeners and hooks. Nothing is looked up yet. */
  install?(app: App): void
}

export const defineModule = (m: ModuleDefinition): ModuleDefinition => m
