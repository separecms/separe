// TES-890: the document types and the dataset an agent's call acts on, for approval rules limited to some types or
// datasets (./rules.ts). Most content tools name documents by id only, so their types are read from the dataset. A call
// this module cannot place (another tool, an unknown id, a mutation) counts as acting on every type: a rule for one
// type must not be passed by a call that does not say what it changes.
import type { App } from '../server/context.ts'
import { isObj } from '../lib/json.ts'

export interface CallTargets { types: string[]; /** Not every type is known: a rule for any type covers the call. */ anyType: boolean; dataset: string | null; /** The schema: it holds in every dataset, so a rule for any dataset covers the call. */ anyDataset?: boolean }

const WRITES_CONTENT = /^(content\.(write|publish)|media)(\.|$)/
/** The types a schema call changes, from its arguments; null when it does not name every one (a schema through call_api, a whole deploy). */
function schemaTypesOf(tool: string, a: Record<string, unknown>): string[] | null {
  const names = tool === 'upsert_type' ? [...list(a.types), ...list(a.definition)].map((d) => (isObj(d) ? d.name : null)) : tool === 'delete_type' ? [a.name]
    : tool === 'rename_field' || tool === 'add_field_member' ? [a.type] : []
  return names.length && names.every((n): n is string => typeof n === 'string' && !!n) ? names : null
}
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined ? [] : [v])
const base = (id: unknown) => (typeof id === 'string' && id ? id.replace(/^(drafts|versions\.[^.]+)\./, '') : null)

/** The ids a call changes, for the tools whose arguments say all of them; null when they do not. */
function idsOf(tool: string, a: Record<string, unknown>): { id: string | null; dataset?: string }[] | null {
  if (['publish', 'unpublish', 'discard_draft', 'delete_document', 'edit_document'].includes(tool)) return [...list(a.ids), ...list(a.id)].map((id) => ({ id: base(id) }))
  if (tool === 'schedule_document') return list(a.documentId).map((id) => ({ id: base(id) }))
  if (tool === 'run_document_actions') {
    return list(a.actions).flatMap((x) => {
      const ids = isObj(x) ? [x.publishedId, x.draftId, x.versionId, x.id].filter((v) => v !== undefined) : []
      return (ids.length ? ids : [null]).map((id) => ({ id: base(id) })) // an action without a document (a release) can change any
    })
  }
  if (tool === 'decide_task') return [...list(a.ids), ...list(a.id)].map((t) => { const m = /^review:([^:]+):(.+)$/.exec(String(t)); return { id: m ? base(m[2]) : null, ...(m ? { dataset: m[1] } : {}) } })
  return null
}

export function callTargets(app: App, projectId: string | null, tool: string, groups: readonly string[], args: Record<string, unknown> | null): CallTargets {
  const a = args ?? {}
  const project = projectId ? app.admin.project(projectId) : undefined
  if (groups.some((g) => /^schema(\.|$)/.test(g))) {
    const types = schemaTypesOf(tool, a)
    return { types: types ?? [], anyType: !types, dataset: null, anyDataset: true }
  }
  const named = typeof a.type === 'string' && a.type ? [a.type] : []
  const ids = args && project ? idsOf(tool, a) : null
  // Drafts of several datasets in one decision: no single dataset to judge by, so a rule for any of them covers it.
  if (ids?.some((x) => x.dataset !== ids[0].dataset)) return { types: named, anyType: true, dataset: null }
  const own = ids?.[0]?.dataset
  // call_api names its dataset in the path: unknown here.
  const dataset = own ?? (tool === 'call_api' ? null : typeof a.dataset === 'string' && a.dataset ? a.dataset : project?.settings.defaultDataset ?? null)
  const unknown = { types: named, anyType: groups.some((g) => WRITES_CONTENT.test(g)), dataset }
  if (tool === 'create_document' && named.length) return { types: named, anyType: false, dataset }
  if (!ids?.length) return unknown
  const types = new Set<string>()
  for (const x of ids) {
    const ds = project && app.admin.dataset(project.id, x.dataset ?? dataset ?? '')
    const raw = ds ? app.store.load(ds) : null
    const doc = x.id && raw ? raw.get(`drafts.${x.id}`) ?? raw.get(x.id) : undefined
    if (!doc) return unknown
    types.add(doc._type)
  }
  return { types: [...types], anyType: false, dataset }
}
