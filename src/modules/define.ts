// TES-894: an optional module as one declaration: what it adds to the server. The composition root loops over the list
// in ./index.ts and names no module; the core's lists (dashboard widgets, the dataset page, …) name none either.
// Removing a module is removing its entry there.
//
// The name, the texts and the default of a module are in src/modules.ts (MODULE_INFO): a table without imports, which
// scripts, the CLI and the type ModuleName read without loading the server.
import type { App } from '../server/context.ts'
import type { ModuleName } from '../modules.ts'
import type { DashboardWidgetDef } from '../dashboards/types.ts'
import type { DatasetField } from '../content/dataset-fields.ts'

export interface ModuleDefinition {
  name: ModuleName
  /** Its dashboard widgets (src/dashboards/registry.ts); each one's `visible` asks for the module. */
  widgets?: readonly DashboardWidgetDef[]
  /** What it adds to a dataset's page (src/content/dataset-detail.ts). */
  datasetFields?: readonly DatasetField[]
  /** When an App is made, on or off: listeners, hooks, contributions to the core's registries. Nothing is looked up yet. */
  install?(app: App): void
}

export const defineModule = (m: ModuleDefinition): ModuleDefinition => m
