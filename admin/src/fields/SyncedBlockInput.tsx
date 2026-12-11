// TES-482 (N4): the side sheet of a synced block: pick its original (a document of the member's `to` types, searched by
// title, with how many pages show each), or create a new original by its name. The block stores the id only.
import { useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Loader2, Plus, Repeat2 } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { newKey } from '@/lib/pt'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { ErrorState } from '@/components/app/common'
import { cn } from '@/lib/utils'
import { linksKey } from '@/lib/links'
import type { WidgetProps } from './context'
import { toastError } from '@/lib/toast'
import { SearchField } from '@/components/app/SearchField'

interface SyncedValue { _type?: string; _key?: string; _ref?: string; _weak?: boolean }
interface Original { _id: string; _type: string; title: string | null }

export function SyncedBlockInput({ field, value, onChange, id, readOnly }: WidgetProps<SyncedValue>) {
  const p = useProject()
  const qc = useQueryClient()
  const types: string[] = useMemo(() => ((field?.to ?? []) as { type: string }[]).map((t) => t.type).filter((t) => p.canReadType(t)), [field?.to]) // eslint-disable-line react-hooks/exhaustive-deps
  const [q, setQ] = useState('')
  const [creating, setCreating] = useState(false)
  const current = typeof value?._ref === 'string' ? value._ref : ''
  const list = useQuery({
    queryKey: [...linksKey(p.pid, p.ds), 'synced-originals', types.join(',')], enabled: types.length > 0, staleTime: 10_000,
    // The drafts perspective: each original once, its draft over its published version.
    queryFn: () => p.papi.query<Original[]>(p.ds, '*[_type in $types] | order(_updatedAt desc)[0...200]{ _id, _type, "title": coalesce(title, name) }', { types }, 'drafts', 'studio.editor.synced')
      .then((r) => r.map((o) => ({ ...o, _id: o._id.replace(/^drafts\./, '') }))),
  })
  const shown = (list.data ?? []).filter((o) => !q.trim() || (o.title ?? o._id).toLowerCase().includes(q.trim().toLowerCase()))
  const pick = (ref: string) => onChange({ ...(value ?? {}), _type: 'syncedBlock', _ref: ref, _weak: true })
  const create = async () => {
    const title = q.trim()
    if (!title || !types[0]) return
    setCreating(true)
    try {
      const newId = `synced-${newKey()}`
      await p.papi.actions(p.ds, [{ actionType: 'sanity.action.document.create', publishedId: newId, attributes: { _type: types[0], title } }])
      qc.invalidateQueries({ queryKey: linksKey(p.pid, p.ds) })
      pick(newId)
      toast.success('Original created', { description: 'Write its content in the block, through Edit original.' })
    } catch (e) { toastError(e) } finally { setCreating(false) }
  }
  if (!types.length) return <p className="text-sm text-muted-foreground">This field names no type you may read for synced blocks.</p>
  return (
    <div className="space-y-3" data-testid="synced-block-input">
      <Label htmlFor={id} className="flex items-center gap-2"><Repeat2 className="size-4 text-sky-600" aria-hidden />Original</Label>
      <p className="text-xs text-muted-foreground">The block shows the original's content. Edit the original once and every page that holds it changes.</p>
      <SearchField id={id} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search, or name a new original" disabled={readOnly} data-testid="synced-block-search" />
      {list.error ? <ErrorState size="compact" error={list.error} onRetry={() => list.refetch()} /> : list.isLoading ? (
        <div className="flex justify-center p-4"><Loader2 className="size-4 animate-spin text-muted-foreground" aria-label="Loading originals" /></div>
      ) : (
        <ul className="max-h-80 space-y-1 overflow-y-auto" aria-label="Originals">
          {shown.map((o) => (
            <li key={o._id}>
              <button type="button" disabled={readOnly} onClick={() => pick(o._id)} aria-pressed={o._id === current}
                className={cn('flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none', o._id === current && 'bg-accent')} data-testid="synced-block-option">
                <span className="min-w-0 flex-1 truncate">{o.title || o._id}</span>
                {o._id === current && <Check className="size-4 shrink-0 text-primary" aria-label="Selected" />}
              </button>
            </li>
          ))}
          {!shown.length && <li className="px-2 py-2 text-sm text-muted-foreground">{q.trim() ? 'No original has that name.' : 'No originals yet.'}</li>}
        </ul>
      )}
      {!readOnly && q.trim() && !shown.some((o) => (o.title ?? '').toLowerCase() === q.trim().toLowerCase()) && (
        <Button variant="outline" size="sm" onClick={create} disabled={creating} data-testid="synced-block-create">
          {creating ? <Loader2 className="animate-spin" /> : <Plus />}Create “{q.trim()}”
        </Button>
      )}
    </div>
  )
}
