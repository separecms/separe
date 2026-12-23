import type { ProjectCtxValue } from '@/lib/project'
import { baseId } from '@/lib/schema'
import { markNew } from '@/lib/new-documents'
import type { TypeDef } from '@/lib/types'
import { newDocAttributes } from '@/components/sites/DeskExtras'
import { newPageAttributes, type PageNode } from '@/components/tree/api'

/** Where a new document made outside its own list goes: a page of a tree after the last one at the top level, as in the tree's own New; the open site. */
export async function newDocumentPlace(p: Pick<ProjectCtxValue, 'papi' | 'ds' | 'defaultLocale' | 'site'>, t: TypeDef): Promise<Record<string, unknown> | undefined> {
  if (!t.tree) return newDocAttributes(p, t)
  const last = t.tree.orderable !== false ? await p.papi.query<number | null>(p.ds, '*[_type == $t && !defined(parent)] | order(order desc)[0].order', { t: t.name }, 'drafts', 'studio.desk.last-page') : null
  return newPageAttributes(t, [{ order: last ?? 0 } as PageNode], null, '', p.defaultLocale, undefined, p.site)
}

/** Create a draft via the `create` action; returns the new base id. TES-583: a person with a write limit gets the values that keep it theirs. */
export async function createDocument(p: Pick<ProjectCtxValue, 'papi' | 'ds' | 'startValues'>, type: string, attributes?: Record<string, unknown>): Promise<string> {
  const r = await p.papi.actions(p.ds, [{ actionType: 'sanity.action.document.create', attributes: { _type: type, ...attributes, ...p.startValues(type) } }])
  const id = baseId(r.results.find((x) => x.operation === 'create')?.id ?? r.results[0].id)
  markNew(id) // TES-884: its editor starts in the title
  return id
}
