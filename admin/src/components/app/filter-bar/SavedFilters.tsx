// TES-485: saved filters of the activity log and analytics (saved views of the kinds activity and analytics, /v1/views/:kind). A popover in the filter
// bar lists yours for this log (apply with a click or Enter), saves the current filters under a name and deletes one.
// Each filter is private to whoever saved it; agents use the same filters with MCP (list_views with kind activity or analytics, savedFilter).
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Bookmark, BookmarkPlus, ChevronDown, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { savedFiltersApi, type SavedFilter } from '@/lib/activity'
import { toastError } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { ErrorState } from '@/components/app/StateScreen' // TES-808

export function SavedFilters({ kind, scope, current, onApply }: {
  kind: SavedFilter['kind']
  /** project:<id>, organization:<id> or instance. */
  scope: string
  /** The filters in effect (API parameters, without paging). */
  current: Record<string, string>
  onApply: (query: Record<string, string>) => void
}) {
  const qc = useQueryClient()
  const key = ['saved-filters', kind, scope]
  const list = useQuery({ queryKey: key, queryFn: () => savedFiltersApi.list(kind, scope), staleTime: 30_000 })
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const filters = list.data ?? []
  const same = (f: SavedFilter) => JSON.stringify(Object.entries(f.query).sort()) === JSON.stringify(Object.entries(current).sort())
  const save = async () => {
    const n = name.trim()
    if (!n) return
    setBusy(true)
    try {
      await savedFiltersApi.save(kind, scope, n, current)
      await qc.invalidateQueries({ queryKey: key })
      setName('')
      toast.success(`Saved “${n}”`)
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  const remove = async (f: SavedFilter) => {
    try { await savedFiltersApi.remove(f); await qc.invalidateQueries({ queryKey: key }); toast.success(`Deleted “${f.name}”`) } catch (e) { toastError(e) }
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button size="sm" variant="outline" aria-label="Saved filters" data-testid="saved-filters">
          <Bookmark /><span className="hidden sm:inline">Saved</span><ChevronDown className="size-3.5 opacity-60" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(20rem,calc(100vw-2rem))] p-0">
        <div className="border-b p-3">
          <p className="text-sm font-medium">Saved filters</p>
          <p className="text-xs text-muted-foreground">Only you see them. Agents can use them too.</p>
        </div>
        <ul className="max-h-64 overflow-y-auto p-1" aria-label="Saved filters" data-testid="saved-filters-list">
          {list.isLoading && <li className="px-2 py-1.5 text-xs text-muted-foreground">Loading…</li>}
          {list.error && <li className="p-1"><ErrorState size="compact" framed={false} title="Could not load saved filters" error={list.error} onRetry={() => list.refetch()} /></li>}
          {!list.isLoading && !list.error && !filters.length && <li className="px-2 py-1.5 text-xs text-muted-foreground">None yet. Set filters, then save them below.</li>}
          {filters.map((f) => (
            <li key={f.id} className="flex items-center gap-1">
              <Button type="button" variant="ghost" size="sm" className="h-8 min-w-0 flex-1 justify-start truncate px-2 font-normal" aria-current={same(f) ? 'true' : undefined}
                onClick={() => { onApply(f.query); setOpen(false) }} title={Object.entries(f.query).map(([k, v]) => `${k}=${v}`).join(' · ') || 'No filters'}>
                <span className="truncate">{f.name}</span>{same(f) && <span className="ml-auto text-xs text-muted-foreground">current</span>}
              </Button>
              <Button type="button" variant="ghost" size="icon" className="size-8 shrink-0 text-muted-foreground" aria-label={`Delete saved filter ${f.name}`} onClick={() => remove(f)}><Trash2 className="size-4" /></Button>
            </li>
          ))}
        </ul>
        <form className="flex items-end gap-2 border-t p-3" onSubmit={(e) => { e.preventDefault(); save() }}>
          <div className="grid min-w-0 flex-1 gap-1">
            <Label htmlFor={`saved-filter-name-${kind}`} className="text-xs">Save the current filters as</Label>
            <Input id={`saved-filter-name-${kind}`} value={name} maxLength={80} placeholder="Agent writes this week" className="h-8" onChange={(e) => setName(e.target.value)} />
          </div>
          <Button type="submit" size="sm" disabled={!name.trim() || busy} data-testid="saved-filters-save"><BookmarkPlus />Save</Button>
        </form>
      </PopoverContent>
    </Popover>
  )
}
