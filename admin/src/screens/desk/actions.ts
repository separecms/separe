import type { ProjectCtxValue } from '@/lib/project'
import { baseId } from '@/lib/schema'

/** Create a draft via the `create` action; returns the new base id. */
export async function createDocument(p: Pick<ProjectCtxValue, 'papi' | 'ds'>, type: string, attributes?: Record<string, unknown>): Promise<string> {
  const r = await p.papi.actions(p.ds, [{ actionType: 'sanity.action.document.create', attributes: { _type: type, ...attributes } }])
  return baseId(r.results.find((x) => x.operation === 'create')?.id ?? r.results[0].id)
}
