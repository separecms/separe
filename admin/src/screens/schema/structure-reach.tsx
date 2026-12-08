// TES-480: does the project's own Content structure open a type? The default structure lists every type, so only a
// custom one can miss a new type or taxonomy. The "Add document type" wizard and the type builder both offer to add
// the missing item (admins: PUT /structure with the version they read; MCP update_structure does the same for agents).
import { useState } from 'react'
import { Link } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { FolderTree, Loader2, Plus } from 'lucide-react'
import { toast } from 'sonner'
import { structureItemFor } from '@separecms/schema-builder'
import { useProject } from '@/lib/project'
import { Button } from '@/components/ui/button'
import { structureKeys, useStructureState, type StructureItem } from '@/components/structure/api'
import { toastError } from '@/lib/toast'

export interface StructureReach {
  /** Still loading the structure. */
  pending: boolean
  /** The project has its own structure (null: the default one, which lists every type). */
  custom: boolean
  /** The structure opens the type (always true for the default structure). */
  reached: boolean
  busy: boolean
  /** Add an item for the type at the end of the structure. Admins only. */
  add: () => Promise<boolean>
}

/** Whether the Content structure opens `name`, and the action that adds it. */
export function useStructureReach(type: { name: string; title?: unknown; icon?: unknown; singleton?: unknown } | null | undefined): StructureReach {
  const p = useProject()
  const qc = useQueryClient()
  const st = useStructureState(p)
  const [busy, setBusy] = useState(false)
  const [added, setAdded] = useState<string | null>(null)
  const custom = st.data?.source === 'custom' ? st.data.custom ?? st.data.structure : null
  const json = custom ? JSON.stringify(custom) : ''
  // A type item, a list or a document of the type, or "every other type" (documentTypes) reaches it.
  const reached = !type || !custom || added === type.name || json.includes(`"type":"${type.name}"`) || json.includes(`"${type.name}"`) || json.includes('"kind":"documentTypes"')
  const add = async () => {
    if (!custom || !type) return false
    setBusy(true)
    try {
      const item = structureItemFor(type) as unknown as StructureItem
      await p.papi.send('/structure', { method: 'PUT', body: { structure: { ...custom, items: [...custom.items, item] }, ifVersion: st.data?.version } })
      await qc.invalidateQueries({ queryKey: structureKeys.all(p.pid) })
      setAdded(type.name)
      toast.success(`${String(type.title ?? type.name)} added to Content`)
      return true
    } catch (e) { toastError(e); return false } finally { setBusy(false) }
  }
  return { pending: st.isPending, custom: !!custom, reached, busy, add }
}

/** The builder's note for a saved type or taxonomy that the project's own Content structure does not open yet. */
export function StructureNotice({ type }: { type: { name: string; title?: unknown; icon?: unknown; singleton?: unknown } }) {
  const p = useProject()
  const reach = useStructureReach(type)
  if (reach.pending || reach.reached) return null
  const title = String(type.title ?? type.name)
  return (
    <div role="note" data-testid="builder-structure" className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b bg-muted/30 px-4 py-2.5 text-sm sm:px-6">
      <FolderTree className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <p className="min-w-0 flex-1 basis-64 text-muted-foreground"><span className="font-medium text-foreground">{title} is not in Content yet.</span> This project has its own Content structure, and it does not open this type.</p>
      {p.can('admin')
        ? <Button variant="outline" size="sm" disabled={reach.busy} onClick={() => void reach.add()}>{reach.busy ? <Loader2 className="animate-spin" /> : <Plus />}Add to Content</Button>
        : <span className="text-xs text-muted-foreground">Ask an admin to add it in <Link className="underline underline-offset-4" to={p.to('settings', 'structure')}>Settings › Structure</Link>.</span>}
    </div>
  )
}
