// A new project: a name and the name of its first dataset (default "production", public). Shared by POST /v1/projects,
// MCP create_project, POST /v1/auth/setup (the first project) and `separe init --project`. Everything else (content
// types, forms, CORS origins, preview URL, team, more datasets, languages) is set afterwards with the existing routes
// and tools; NEXT_STEPS names them. Guide: docs/guides/projects.md#new-projects.
import type { App } from '../server/context.ts'
import type { Project, User } from '../store/types.ts'
import { SepareError } from '../lib/errors.ts'
import { DATASET_NAME } from '../lib/names.ts'

export interface NewProject { name: string; dataset: string }

const ALLOWED = ['name', 'dataset']

/** What to do after create_project, with the MCP tool for each step (create_project's hint, get_project_context). */
export const NEXT_STEPS = [
  'Model the content the website needs. A new project is edited live: upsert_type { types: [...] } sets up all document types in one call, references among them in any order (get_schema { format: "field-types" } lists the field types). With a website repository, write defineType code in its separe.config.ts and run separe schema deploy instead; the first deploy makes the schema managed in code',
  'Add the website\'s forms with the fields its form elements have: defineForm in separe.config.ts and deploy (create_form on a live schema); notifications and origins with update_form',
  'Set the draft preview URL and languages: update_settings { section: "project", value: { settings: { preview } } } and { section: "i18n" }',
  'Allow the website\'s origin and add datasets: call_api POST /v1/projects/<project>/cors (waits for a person\'s approval), POST …/datasets (describe_api lists the routes); a person invites the team in the Studio',
]

/** Validate the input of a new project. Unknown keys are refused with a hint that names the tool to use instead. */
export function normalizeNewProject(input: Record<string, unknown>): NewProject {
  const unknown = Object.keys(input).filter((k) => !ALLOWED.includes(k))
  if (unknown.length) {
    throw new SepareError(400, 'bad_request', `Unknown input: ${unknown.join(', ')}. A new project takes a name and, optionally, the name of its first dataset`, {
      details: { unknown, allowed: ALLOWED },
      hint: 'Create the project with { "name": "…" }, then: the content model (separe schema deploy, or upsert_type on a live schema), create_form (forms), update_settings (preview, languages), call_api for CORS (waits for approval) and datasets; the team is invited in the Studio',
    })
  }
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  if (!name) throw new SepareError(400, 'bad_request', 'name is required', { hint: 'The project name, e.g. "Acme website"' })
  if (name.length > 120) throw new SepareError(400, 'bad_request', 'name is longer than 120 characters', { hint: 'Use a shorter project name' })
  const dataset = input.dataset === undefined || input.dataset === null || input.dataset === '' ? 'production' : String(input.dataset)
  if (!DATASET_NAME.test(dataset)) throw new SepareError(400, 'invalid_dataset', `"${dataset}" is not a dataset name`, { hint: 'Lowercase letters, digits, "-" and "_", e.g. production' })
  return { name, dataset }
}

/**
 * Create an empty project owned by `owner` (none for organization tokens), with one public dataset that is also the
 * default. 0.18 (WS-O1): in `organizationId` (callers check the role and the quota first; default: the default organization).
 */
export function createNewProject(app: App, input: NewProject, owner: User | null, organizationId?: string): Project {
  // 2026-11-17 (owner, TES-468): editable in the Studio from the start ("live"); the first schema deploy from code
  // takes it over (src/schema/owner.ts firstCodeDeploy).
  const p = app.admin.createProject({ name: input.name, ...(owner ? { ownerId: owner.id } : {}), ...(organizationId ? { organizationId } : {}), settings: { defaultDataset: input.dataset, schemaOwner: 'live' }, datasets: [{ name: input.dataset, visibility: 'public' }] })
  return app.project(p.id)
}

export function isTimeZone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || !tz) return false
  try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true } catch { return false }
}

/** 400 invalid_time_zone unless `tz` is an IANA time zone (PATCH /v1/projects/:pid settings.timeZone). */
export function checkTimeZone(tz: unknown): void {
  if (!isTimeZone(tz)) throw new SepareError(400, 'invalid_time_zone', `"${String(tz)}" is not a time zone`, { hint: 'Use an IANA name such as Europe/Bratislava, America/New_York or UTC' })
}
