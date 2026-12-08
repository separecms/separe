// Desk navigation context: where the editor and document list link to inside the structure (pane path, breadcrumbs).
// Without a provider (editor/list rendered outside the desk) it falls back to the legacy /content/<type>/<id> URLs,
// which the desk redirects to the type's place in the structure.
import { createContext, useContext, type ComponentType } from 'react'
import { useProject } from '@/lib/project'
import type { TypeDef } from '@/lib/types'

export interface DeskCrumb { title: string; href: string; icon?: string }
export interface DeskNav {
  /** The list the open document belongs to (mobile back, "Back to list", after delete). */
  listHref: string
  /** Open another document in the same list (after duplicate). */
  docHref: (id: string, type?: string) => string
  /** Pane titles from the desk root to the list, for the editor breadcrumbs. */
  crumbs?: DeskCrumb[]
  /** 0.54: the icon of a page in the trail (Notion-style pages show their emoji). */
  pageIcon?: (id: string) => ComponentType<{ className?: string }> | null
}

export const DeskNavCtx = createContext<DeskNav | null>(null)

export function useDeskNav(typeDef: TypeDef): DeskNav {
  const ctx = useContext(DeskNavCtx)
  const p = useProject()
  if (ctx) return ctx
  return {
    listHref: typeDef.singleton ? p.to('content') : p.to('content', typeDef.name),
    docHref: (id, type) => p.to('content', type ?? typeDef.name, id),
  }
}
