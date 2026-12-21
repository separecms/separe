// TES-925: creating and changing a stored target, once for project targets (../service.ts) and organization targets
// (src/backups/organization.ts): the name, the kind's rules for the caller (prepareTarget) and one construction of the
// target to check its configuration. The caller stores the result.
import { SepareError } from '../../lib/errors.ts'
import { failedTest, type TestResult } from './types.ts'
import { buildTarget, checkTargetName, kindSpec, prepareTarget, type BackupTarget, type BuildOptions, type SaveContext, type TargetRecord } from './index.ts'

export interface TargetInput { name?: string; kind?: string; encrypt?: boolean; config?: Record<string, unknown> }

/** Constructs the target once to validate its configuration (env-referenced secrets may be set later). */
function validate(rec: TargetRecord, build: BuildOptions) {
  try { buildTarget(rec, build) } catch (e) { if ((e as SepareError).code !== 'secret_env_missing') throw e }
}

export function newTarget(input: TargetInput, ctx: SaveContext, build: BuildOptions, taken: (name: string) => boolean) {
  const kind = String(input.kind ?? '')
  kindSpec(kind)
  const name = checkTargetName(input.name)
  if (taken(name)) throw new SepareError(409, 'target_exists', `A target named "${name}" exists`)
  const { config, secrets } = prepareTarget(kind, input.config ?? {}, ctx)
  const t = { name, kind, config, secrets, encrypt: !!input.encrypt }
  validate({ id: 'new', projectId: ctx.projectId, ...t, createdAt: '', updatedAt: '' }, build)
  return t
}

export function changedTarget(prev: TargetRecord, input: TargetInput, ctx: SaveContext, build: BuildOptions, taken: (name: string) => boolean) {
  const { config, secrets } = prepareTarget(prev.kind, input.config ?? {}, ctx, prev)
  const next = { name: input.name?.trim() ? checkTargetName(input.name) : prev.name, config, secrets, encrypt: input.encrypt ?? prev.encrypt }
  if (next.name !== prev.name && taken(next.name)) throw new SepareError(409, 'target_exists', `A target named "${next.name}" exists`)
  validate({ ...prev, ...next }, build)
  return next
}

/** A connection test of what `open` returns; a target that cannot be opened is a failed test. */
export async function testOf(open: () => BackupTarget): Promise<TestResult> {
  try { return await open().test() } catch (e) { return failedTest(e) }
}
