// TES-412: "Sync structure…" of a translatable page tree. Each language has its own tree; this copies the parents and
// order of one language onto the translations in the others. It always shows the dry run first: which pages move,
// which are skipped (their source's parent is not translated yet), then applies on request.
import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowRight, CheckCircle2, Loader2, TriangleAlert } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { describeError } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import type { treeApi } from './api'
import { toastError } from '@/lib/toast'

export function SyncStructureDialog({ open, onOpenChange, type, tapi, lang, onDone }: {
  open: boolean; onOpenChange: (o: boolean) => void; type: string; tapi: ReturnType<typeof treeApi>
  /** The language the tree view shows (preselected as the target when it is not the default). */
  lang: string
  onDone: () => Promise<unknown> | void
}) {
  const p = useProject()
  const [from, setFrom] = useState(p.defaultLocale)
  const others = p.locales.filter((l) => l.id !== from)
  const [to, setTo] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!open) return
    setFrom(p.defaultLocale)
    setTo(lang !== p.defaultLocale ? [lang] : p.locales.map((l) => l.id).filter((l) => l !== p.defaultLocale))
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  const targets = to.filter((l) => l !== from)
  const preview = useQuery({
    queryKey: ['sync-structure', p.pid, p.ds, type, from, targets.join(',')],
    enabled: open && targets.length > 0,
    queryFn: () => tapi.syncStructure({ from, to: targets, dryRun: true }),
    retry: false, gcTime: 0,
  })
  const r = preview.data
  const ids = useMemo(() => [...new Set((r?.changes ?? []).slice(0, 50).flatMap((c) => [c.id, c.parent?.to ?? '']).concat((r?.skips ?? []).slice(0, 20).flatMap((s) => [s.id, s.parent])).filter(Boolean))], [r])
  const titles = useQuery({
    queryKey: ['sync-structure-titles', p.pid, p.ds, ids.join(',')], enabled: ids.length > 0,
    queryFn: () => p.papi.query<{ _id: string; title?: string }[]>(p.ds, '*[_id in $ids]{_id, "title": coalesce(title, name, label, heading)}', { ids }, 'drafts', 'studio.tree.sync-titles'),
  })
  const name = (id: string | null | undefined) => (id ? titles.data?.find((d) => d._id === id)?.title || id : 'Top level')
  const apply = async () => {
    setBusy(true)
    try {
      const done = await tapi.syncStructure({ from, to: targets })
      toast.success(`Structure synced from ${from.toUpperCase()}`, { description: `${done.changed} page${done.changed === 1 ? '' : 's'} moved or reordered${done.skipped ? ` · ${done.skipped} skipped` : ''}` })
      await onDone()
      onOpenChange(false)
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg" data-testid="sync-structure-dialog">
        <DialogHeader>
          <DialogTitle>Sync the page structure</DialogTitle>
          <DialogDescription>Each language has its own page tree. This moves the translations so they follow the source language: same parents, same order. Pages without a source are left alone.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="grid gap-2 sm:grid-cols-[8rem_1fr] sm:items-center">
            <Label htmlFor="sync-from">Copy from</Label>
            <Select value={from} onValueChange={setFrom}>
              <SelectTrigger id="sync-from" className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>{p.locales.map((l) => <SelectItem key={l.id} value={l.id}><span className="w-7 font-mono text-xs font-semibold uppercase">{l.id}</span>{l.title}</SelectItem>)}</SelectContent>
            </Select>
            <span className="text-sm font-medium">Onto</span>
            <div className="flex flex-wrap gap-x-4 gap-y-2" role="group" aria-label="Target languages">
              {others.map((l) => (
                <label key={l.id} className="flex items-center gap-2 text-sm">
                  <Checkbox checked={to.includes(l.id)} onCheckedChange={(v) => setTo((cur) => (v === true ? [...cur, l.id] : cur.filter((x) => x !== l.id)))} aria-label={l.title} />
                  <span className="font-mono text-xs font-semibold uppercase">{l.id}</span><span className="text-muted-foreground">{l.title}</span>
                </label>
              ))}
            </div>
          </div>
          <div className="rounded-lg border" aria-live="polite">
            {!targets.length ? <p className="p-3 text-sm text-muted-foreground">Pick at least one language.</p>
              : preview.isLoading ? <div className="space-y-2 p-3" aria-busy="true"><Skeleton className="h-4 w-1/2" /><Skeleton className="h-4 w-3/4" /></div>
              : preview.error ? <p className="flex items-start gap-2 p-3 text-sm text-destructive" role="alert"><TriangleAlert className="mt-0.5 size-4 shrink-0" />{describeError(preview.error).title}</p>
              : r && r.changed === 0 && r.skipped === 0 ? <p className="flex items-center gap-2 p-3 text-sm text-muted-foreground" data-testid="sync-in-sync"><CheckCircle2 className="size-4 text-emerald-600" />Already in sync.</p>
              : r && (
                <div className="divide-y text-sm">
                  <p className="p-3 font-medium" data-testid="sync-summary">{r.changed} page{r.changed === 1 ? '' : 's'} will move or reorder{r.skipped ? ` · ${r.skipped} skipped` : ''}</p>
                  {r.changes.length > 0 && (
                    <ul className="max-h-48 space-y-1 overflow-y-auto p-3" aria-label="Changes">
                      {r.changes.slice(0, 50).map((c) => (
                        <li key={`${c.lang}:${c.id}`} className="flex min-w-0 items-center gap-1.5">
                          <span className="font-mono text-[11px] uppercase text-muted-foreground">{c.lang}</span>
                          <span className="min-w-0 truncate">{name(c.id)}</span>
                          {c.parent ? <><ArrowRight className="size-3 shrink-0 text-muted-foreground" aria-label="moves under" /><span className="min-w-0 truncate text-muted-foreground">{name(c.parent.to)}</span></>
                            : <span className="shrink-0 text-xs text-muted-foreground">reorder</span>}
                        </li>
                      ))}
                      {r.changes.length > 50 && <li className="text-xs text-muted-foreground">and {r.changed - 50} more</li>}
                    </ul>
                  )}
                  {r.skips.length > 0 && (
                    <ul className="max-h-32 space-y-1 overflow-y-auto p-3 text-xs text-muted-foreground" aria-label="Skipped">
                      {r.skips.slice(0, 20).map((s) => <li key={`${s.lang}:${s.id}`}><span className="font-mono uppercase">{s.lang}</span> {name(s.id)} stays: {name(s.parent)} has no {s.lang.toUpperCase()} translation</li>)}
                    </ul>
                  )}
                </div>
              )}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={apply} disabled={busy || !r || r.changed === 0} data-testid="sync-apply">{busy && <Loader2 className="animate-spin" />}Sync {r?.changed ? `${r.changed} page${r.changed === 1 ? '' : 's'}` : 'structure'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
