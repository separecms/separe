// ⌘K palette: jump to any place in a custom desk structure ("Submissions › New").
import { useMemo } from 'react'
import { useProject } from '@/lib/project'
import { namedType } from '@/lib/schema'
import { typeIcon } from '@/lib/icons'
import { useStructureState, type StructureItem } from './api'
import { itemIcon } from './StructurePane'
import { itemPathId } from './model'

interface Entry { key: string; path: string[]; trail: string[]; item: StructureItem }

/** Does the member's type scope allow this item? Mirrors the server's desk resolve (the C15 type scope). */
function itemReadable(it: StructureItem, canRead: (type: string) => boolean): boolean {
  const types = [it.type, ...(it.types ?? []), it.source?.distinct?.type, it.source?.taxonomy].filter((t): t is string => !!t)
  return types.length === 0 || types.some(canRead)
}

function flatten(items: StructureItem[], path: string[], trail: string[], out: Entry[], canRead: (type: string) => boolean, depth = 0) {
  if (depth > 10) return
  for (const it of items) {
    if (!it || it.kind === 'divider' || it.kind === 'documentTypes' || it.kind === 'link' || it.kind === 'tool') continue
    if (it.kind === 'dynamic' && it.display !== 'folder') continue
    if (!itemReadable(it, canRead)) continue
    const id = itemPathId(it)
    if (!id) continue
    const title = it.title || id
    const entry = { key: [...path, id].join('/'), path: [...path, id], trail, item: it }
    if (it.kind === 'group') {
      // A folder is offered only when something inside it is readable (the desk hides empty folders too).
      const inner: Entry[] = []
      flatten(it.children ?? [], [...path, id], [...trail, title], inner, canRead, depth + 1)
      if (inner.length) out.push(entry, ...inner)
      continue
    }
    out.push(entry)
  }
}

/** A place in the custom desk structure, as a palette destination. */
export interface StructureDestination { key: string; label: string; trail: string[]; icon: ReturnType<typeof itemIcon>; to: string; /** 0.54: a place of a private type */ private: boolean }

/** TES-341: the places of a custom desk structure the person may read ("Submissions › New"), for the palette's search. */
export function useStructureDestinations(open: boolean): StructureDestination[] {
  const p = useProject()
  const q = useStructureState(p, open)
  return useMemo(() => {
    if (!q.data || q.data.source !== 'custom') return []
    const out: Entry[] = []
    flatten(q.data.structure.items, [], [], out, p.canReadType)
    return out.map((e) => ({
      key: e.key,
      label: e.item.title || namedType(p.schema, e.item.type ?? '')?.title || e.path.at(-1)!,
      trail: e.trail,
      icon: itemIcon({ icon: e.item.icon, kind: e.item.kind as any, opens: null, type: e.item.type }, (t) => typeIcon(namedType(p.schema, t))),
      to: p.to('content', ...e.path),
      private: !!e.item.type && namedType(p.schema, e.item.type)?.visibility === 'private',
    }))
  }, [q.data, p.canReadType, p.schema, p.to])
}
