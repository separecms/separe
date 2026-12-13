// 0.17: one schema owner per project (Sanity's model). "code" (the store default; new projects from the Studio, the API
// and `separe init` start "live", see firstCodeDeploy): the schema and the Structure come from the
// site's separe.config.ts through `separe schema deploy` (POST /v1/projects/:pid/schema/deploy); every live write path
// (Studio, PUT /schema, MCP upsert_type …) answers 409 schema_managed_in_code. "live": an admin took the schema over
// (PUT /v1/projects/:pid/schema/owner, `separe api PUT schema/owner`, MCP set_schema_owner) for a project without a
// repository; then a deploy from code needs an explicit takeover (`--takeover`), so live changes are never lost silently.
import type { AdminStore } from '../store/sqlite/admin-store.ts'
import { SepareError } from '../lib/errors.ts'

export type SchemaOwner = 'code' | 'live'

/** Who writes a schema change: a live edit (Studio, HTTP, MCP), a deploy from code, or the system (restore, seed, setup). */
export type SchemaWriteVia = 'live' | 'code' | 'system'

export function schemaOwner(admin: AdminStore, projectId: string): SchemaOwner {
  return admin.project(projectId)?.settings.schemaOwner === 'live' ? 'live' : 'code'
}

const MANAGED_IN_CODE_HINT = 'Change the schema in the site\'s separe.config.ts and run `separe schema deploy` (dry run: `separe schema diff`); ' +
  'with no separe.config.ts at hand, `separe schema pull --out schema.ts` writes the deployed types as code for a new one (defineConfig({ projectId, schema })). A dry run (dryRun: true) previews a change. ' +
  'A project without a repository can be taken over by an admin: PUT /v1/projects/<project>/schema/owner { "owner": "live" } ' +
  '(dryRun first; from a terminal: `separe api PUT schema/owner --data \'{"owner":"live"}\'`), or the MCP tool set_schema_owner.'

/** 409 for a live write while the code owns the schema. */
function managedInCode(projectId: string, what = 'The schema'): SepareError {
  return new SepareError(409, 'schema_managed_in_code', `${what} of project "${projectId}" is managed in code`, { details: { owner: 'code' }, hint: MANAGED_IN_CODE_HINT })
}

/** 409 for a deploy from code while the schema is edited live. */
function managedLive(projectId: string): SepareError {
  return new SepareError(409, 'schema_managed_live', `The schema of project "${projectId}" is edited live (owner "live"); a deploy would replace the live changes`, {
    details: { owner: 'live' },
    hint: 'Bring the live changes into code first (`separe schema pull --out schema.ts`), check `separe schema diff`, then deploy with --takeover (takeover: true), which sets the owner back to "code".',
  })
}

/**
 * 2026-11-17 (owner, TES-468): projects created in the Studio, over the API or with `separe init` start "live", so a
 * person can model content without a repository. A website that deploys its schema from code takes such a project over
 * on its first deploy without --takeover, as long as nothing was modeled live yet (no schema version, no Structure):
 * there is nothing a deploy could lose.
 */
export function firstCodeDeploy(admin: AdminStore, projectId: string): boolean {
  const p = admin.project(projectId)
  if (!p || p.settings.schemaOwner !== 'live') return false
  return admin.latestSchemaVersion(projectId) === 0 && !(p.settings as { structure?: unknown }).structure
}

/** Throws unless `via` may write the schema (or the Structure) of the project now. */
export function assertSchemaWrite(admin: AdminStore, projectId: string, via: SchemaWriteVia, opts: { takeover?: boolean; what?: string } = {}) {
  if (via === 'system') return
  const owner = schemaOwner(admin, projectId)
  if (via === 'live' && owner === 'code') throw managedInCode(projectId, opts.what)
  if (via === 'code' && owner === 'live' && !opts.takeover && !firstCodeDeploy(admin, projectId)) throw managedLive(projectId)
}
