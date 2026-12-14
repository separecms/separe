// TES-281: run logs as a viewer may see them. Secrets are never stored (inputs serialize SecretValue as
// "[secret:NAME]"); here documents of types the viewer cannot read (type scopes, private types such as form
// submissions) are reduced to { _id, _type, _redacted: true } wherever they appear in a run's scope, inputs and outputs.
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import type { Project } from '../store/types.ts'
import { isObj } from '../lib/json.ts'

export function redactorFor(app: App, project: Project, access: Access): (v: unknown) => unknown {
  const ds = app.admin.datasets(project.id)[0]
  const ctx = { project, ds: ds!, access }
  const cache = new Map<string, boolean>()
  // TES-556: restricted documents the viewer is not invited to, in any dataset of the project (a run log does not say
  // which dataset a document came from, so an id hidden in one is hidden everywhere).
  const hiddenIds = new Set<string>()
  for (const ids of app.content.hiddenByDataset({ project, access }).values()) for (const id of ids) hiddenIds.add(id)
  const hidden = (id: unknown) => typeof id === 'string' && hiddenIds.size > 0 && hiddenIds.has(id.replace(/^drafts\./, ''))
  const readable = (type: string) => {
    let r = cache.get(type)
    if (r === undefined) cache.set(type, (r = app.content.canReadType(ctx, type)))
    return r
  }
  const walk = (v: unknown, depth: number): unknown => {
    if (depth > 64) return null
    if (Array.isArray(v)) return v.map((x) => walk(x, depth + 1))
    if (!isObj(v)) return v
    if (typeof v._type === 'string' && (!readable(v._type) || hidden(v._id))) return { ...(typeof v._id === 'string' ? { _id: v._id } : {}), _type: v._type, _redacted: true }
    const out: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v)) out[k] = walk(x, depth + 1)
    return out
  }
  return (v) => walk(v, 0)
}
