// TES-482 (N2): the preview of a rollup or formula before the type is saved (the type builder's "Preview"; agents
// reach the route through call_api). The draft type takes the place of the saved one, its computed field is checked and compiled
// like at save, and the value is computed on one document through the caller's own query path (ContentService.query),
// so the preview shows only what the caller may read. Nothing is written.
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import type { TypeDef } from './types.ts'
import { can, inDatasetScope } from '../auth/permissions.ts'
import { SepareError } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'
import { SchemaIndex } from './builtins.ts'
import { checkSchema } from './meta.ts'
import { isComputedType } from './computed.ts'
import { documentTitle } from './title.ts'

export interface ComputedPreview {
  field: string
  type: string
  /** The compiled expression (null when the field does not compile; `issues` says why). */
  groq: string | null
  returns: string | null
  issues: { path: string; code?: string; message: string; hint?: string }[]
  dataset: string
  /** The document the value was computed on (null: the type has no document the caller may read). */
  sample: { _id: string; title: string } | null
  value: unknown
}

/** How many recent documents the preview looks at for a sample with a value. */
const SAMPLES = 25
const telling = (v: unknown) => v !== null && v !== undefined && v !== '' && v !== 0 && v !== false && !(Array.isArray(v) && !v.length)

const bad = (message: string, hint: string) => new SepareError(400, 'bad_request', message, { hint })
const HINT = '{ "definition": { "name": "project", "type": "document", "fields": [...] }, "field": "openTasks", "dataset"?: "<dataset, default the project\'s default>", "id"?: "<document id>" }'

export function previewComputed(app: App, access: Access, input: { definition?: unknown; field?: unknown; dataset?: unknown; id?: unknown }): ComputedPreview {
  const def = input.definition
  if (!isObj(def) || typeof def.name !== 'string' || !Array.isArray(def.fields)) throw bad('definition must be the type definition with its fields (as upsert_type takes it)', HINT)
  if (typeof input.field !== 'string' || !input.field) throw bad('field must name the rollup or formula to preview', HINT)
  const t = def as unknown as TypeDef
  const index = t.fields.findIndex((f) => isObj(f) && f.name === input.field)
  const f = t.fields[index]
  if (!f || !isComputedType(f.type)) throw bad(`"${String(input.field).slice(0, 64)}" is not a rollup or formula of ${t.name}`, `Fields of ${t.name} that can be previewed: ${t.fields.filter((x) => isObj(x) && isComputedType(x.type)).map((x) => x.name).join(', ') || 'none'}`)
  const project = app.project(access.projectId)
  const current = app.schemas.get(project.id)
  const types = current.def.types.some((x) => x.name === t.name) ? current.def.types.map((x) => (x.name === t.name ? t : x)) : [...current.def.types, t]
  const at = types.findIndex((x) => x.name === t.name)
  const prefix = `types[${at}].fields[${index}]`
  const issues = checkSchema({ types }).filter((i) => i.path === prefix || i.path.startsWith(`${prefix}.`))
    .map((i) => ({ path: i.path.slice(`types[${at}].`.length), message: i.message, ...(i.code ? { code: i.code } : {}), ...(i.hint ? { hint: i.hint } : {}) }))
  let compiled: { groq?: string; returns?: string } = {}
  try { compiled = (new SchemaIndex({ types }, current.version).get(t.name)?.fields ?? []).find((x) => x.name === f.name) ?? {} } catch { /* reported in issues */ }
  const groq = typeof compiled.groq === 'string' ? compiled.groq : null
  const dsName = typeof input.dataset === 'string' && input.dataset ? input.dataset : project.settings.defaultDataset
  const ds = app.admin.dataset(project.id, dsName)
  if (!ds || !inDatasetScope(access, ds.name) || !can(access, 'content:read', ds.name)) throw new SepareError(404, 'not_found', `Dataset ${dsName.slice(0, 64)} not found`, { hint: `dataset is a dataset you can read (default the project's default dataset, ${project.settings.defaultDataset})` })
  const ctx = { project, ds, access }
  let sample: ComputedPreview['sample'] = null
  let value: unknown = null
  const known = current.get(t.name)
  if (groq && known?.type === 'document' && app.content.canReadType(ctx, t.name)) {
    const id = typeof input.id === 'string' && input.id ? input.id.replace(/^drafts\./, '') : null
    // Without an id: of the 25 most recently edited documents, the first whose value says something (not empty, 0 or
    // false), else the most recent one.
    const q = id ? `*[_type == $type && _id == $id][0]{..., "__v": ${groq}}` : `*[_type == $type && _template != true] | order(_updatedAt desc)[0...${SAMPLES}]{..., "__v": ${groq}}`
    const result = app.content.query(ctx, q, { type: t.name, ...(id ? { id } : {}) }, 'drafts', { maxLength: 100_000 }).result as Record<string, unknown> | Record<string, unknown>[] | null
    const row = Array.isArray(result) ? result.find((r) => telling(r.__v)) ?? result[0] ?? null : result
    if (id && !row) throw new SepareError(404, 'not_found', `Document ${id.slice(0, 80)} not found`, { hint: `id is a ${t.name} document you can read; leave it out to use the most recently edited one` })
    if (row && typeof row._id === 'string') {
      sample = { _id: row._id, title: documentTitle(known, row as never, project.settings.i18n.defaultLanguage) || row._id }
      value = row.__v ?? null
    }
  }
  return { field: f.name, type: t.name, groq, returns: typeof compiled.returns === 'string' ? compiled.returns : null, issues, dataset: ds.name, sample, value }
}
