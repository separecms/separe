import type { ProjectCtxValue } from '@/lib/project'
import { baseId } from '@/lib/schema'
import { markNew } from '@/lib/new-documents'

/** Create a draft via the `create` action; returns the new base id. */
export async function createDocument(p: Pick<ProjectCtxValue, 'papi' | 'ds'>, type: string, attributes?: Record<string, unknown>): Promise<string> {
  const r = await p.papi.actions(p.ds, [{ actionType: 'sanity.action.document.create', attributes: { _type: type, ...attributes } }])
  const id = baseId(r.results.find((x) => x.operation === 'create')?.id ?? r.results[0].id)
  markNew(id) // TES-884: its editor starts in the title
  return id
}
