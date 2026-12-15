// TES-281: run logs as a viewer may see them. Secrets are never stored (inputs serialize SecretValue as
// "[secret:NAME]"); here documents of types the viewer cannot read (type scopes, private types such as form
// submissions) are reduced to { _id, _type, _redacted: true } wherever they appear in a run's scope, inputs and outputs.
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import type { Project } from '../store/types.ts'
import { isObj } from '../lib/json.ts'
import { documentTitle } from '../schema/title.ts'

/** A run log as `access` may see it; `hiddenDoc`: is this id one of the viewer's hidden restricted documents? */
export interface Redactor { (v: unknown): unknown; hiddenDoc(id: unknown): boolean }

/** TES-850: what a restricted document's title is replaced with in the text of a run log. */
export const RESTRICTED_TEXT = '[restricted document]'

export function redactorFor(app: App, project: Project, access: Access): Redactor {
  const ds = app.admin.datasets(project.id)[0]
  const ctx = { project, ds: ds!, access }
  const cache = new Map<string, boolean>()
  // TES-556: restricted documents the viewer is not invited to, in any dataset of the project (a run log does not say
  // which dataset a document came from, so an id hidden in one is hidden everywhere).
  const hiddenIds = new Set<string>()
  for (const ids of app.content.hiddenByDataset({ project, access }).values()) for (const id of ids) hiddenIds.add(id)
  const hidden = (id: unknown) => typeof id === 'string' && hiddenIds.size > 0 && hiddenIds.has(id.replace(/^drafts\./, ''))
  // TES-850: and their titles wherever a step wrote them as text (a message, a subject, a summary), longest first.
  const titles: string[] = []
  if (hiddenIds.size) {
    const schema = app.schemas.get(project.id)
    const locale = project.settings.i18n.defaultLanguage
    const seen = new Set<string>()
    for (const [name, ids] of app.content.hiddenByDataset({ project, access })) {
      const d = app.admin.dataset(project.id, name)
      if (!d) continue
      const raw = app.store.load(d)
      for (const id of ids) {
        for (const doc of [raw.get(`drafts.${id}`), raw.get(id)]) {
          const t = doc ? documentTitle(schema.get(doc._type), doc, locale).trim() : ''
          if (t.length >= 3 && !seen.has(t)) { seen.add(t); titles.push(t) }
        }
      }
    }
    titles.sort((a, b) => b.length - a.length)
  }
  const text = (s: string): string => {
    let out = s
    for (const t of titles) if (out.includes(t)) out = out.split(t).join(RESTRICTED_TEXT)
    return out
  }
  const readable = (type: string) => {
    let r = cache.get(type)
    if (r === undefined) cache.set(type, (r = app.content.canReadType(ctx, type)))
    return r
  }
  const walk = (v: unknown, depth: number): unknown => {
    if (depth > 64) return null
    if (Array.isArray(v)) return v.map((x) => walk(x, depth + 1))
    if (typeof v === 'string') return titles.length ? text(v) : v
    if (!isObj(v)) return v
    if (typeof v._type === 'string' && (!readable(v._type) || hidden(v._id))) return { ...(typeof v._id === 'string' ? { _id: v._id } : {}), _type: v._type, _redacted: true }
    const out: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v)) out[k] = walk(x, depth + 1)
    return out
  }
  const out = ((v: unknown) => walk(v, 0)) as Redactor
  out.hiddenDoc = hidden
  return out
}
