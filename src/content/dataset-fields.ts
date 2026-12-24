// TES-894: the fields the optional modules add to a dataset's page (GET /v1/projects/:pid/datasets/:name,
// src/content/dataset-detail.ts): one entry per field, read for the caller. The core's own fields are in that file.
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import type { Dataset } from '../store/types.ts'

export interface DatasetField {
  field: string
  /** The value for this caller, or why there is none (listed under `unavailable`). */
  read(app: App, a: Access, ds: Dataset): Promise<{ value: unknown } | { unavailable: string }>
}

const fields: DatasetField[] = []
/** Add fields (once per name; they are process-wide, each call names its App). */
export function registerDatasetFields(list: readonly DatasetField[]): void {
  for (const f of list) if (!fields.some((x) => x.field === f.field)) fields.push(f)
}
export const datasetFields = (): readonly DatasetField[] => fields
