// Merge one term into another: target picker, delete-or-redirect choice, live dry-run impact, atomic merge.
import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowRight, GitMerge, Info, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Skeleton } from '@/components/ui/skeleton'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { cn } from '@/lib/utils'
import { indexTree, termLabel, type TermNode, type TreeIndex, type taxonomyApi } from '@/components/taxonomy/api'
import { ActionError } from '@/components/app/common'
import { takeDown } from '@/components/reviews/Takedown'
import { takedownsOf } from '@/lib/reviews'
import { useProject } from '@/lib/project'

export function MergeDialog({ source, onOpenChange, idx, terms, tapi, locale, reason, onMerged, remoteSearch }: {
  source: TermNode | null; onOpenChange: (o: boolean) => void; idx: TreeIndex; terms: TermNode[]
  tapi: ReturnType<typeof taxonomyApi>; locale: string; reason?: string; onMerged: (target: string, mode: 'delete' | 'redirect') => void
  /** Large taxonomies: only some levels are loaded, so the picker searches on the server. */
  remoteSearch?: boolean
}) {
  const p = useProject()
  const [target, setTarget] = useState<string | null>(null)
  const [mode, setMode] = useState<'delete' | 'redirect'>('delete')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [query, setQuery] = useState('')
  const [debounced, setDebounced] = useState('')
  useEffect(() => { const h = setTimeout(() => setDebounced(query.trim()), 200); return () => clearTimeout(h) }, [query])
  useEffect(() => { if (source) { setTarget(null); setMode('delete'); setError(null); setQuery('') } }, [source?.id])
  const found = useQuery({ queryKey: ['merge-search', tapi.exportUrl('json'), debounced], enabled: !!remoteSearch && !!source && !!debounced, queryFn: () => tapi.tree({ q: debounced }), staleTime: 10_000 })
  // Remote results carry their ancestors: index them for crumbs and the chosen target.
  const remoteIdx = useMemo(() => (found.data ? indexTree(found.data.terms, { partial: true, known: idx.byId }) : null), [found.data, idx])
  const candidates = useMemo(() => {
    const pool = remoteSearch && debounced ? (found.data?.terms ?? []).filter((t) => t.match) : terms
    return pool.filter((t) => source && t.id !== source.id && !t.mergedInto)
  }, [terms, source, remoteSearch, debounced, found.data])
  const [picked, setPicked] = useState<TermNode | null>(null)
  const crumbs = (id: string) => (remoteIdx?.byId.has(id) ? remoteIdx.crumbs(id, locale) : idx.crumbs(id, locale))
  const preview = useQuery({
    queryKey: ['merge-preview', source?.id, target, mode],
    enabled: !!source && !!target,
    queryFn: () => tapi.merge({ source: source!.id, target: target!, mode, dryRun: true }),
    retry: false,
  })
  const path = (t: TermNode) => [...crumbs(t.id), termLabel(t, locale)].join(' / ')
  const t = target ? idx.byId.get(target) ?? (picked?.id === target ? picked : undefined) : undefined
  const s = preview.data?.summary
  const run = async () => {
    if (!source || !target) return
    setBusy(true); setError(null)
    try { if (await takeDown(p, { title: termLabel(source, locale), noException: true, run: () => tapi.merge({ source: source.id, target, mode }) })) onMerged(target, mode); onOpenChange(false) } catch (e) { setError(e) } finally { setBusy(false) }
  }
  // TES-973: a rule holds the delete of the old term: Merge asks for its review.
  const held = !!takedownsOf(preview.error)
  const err = error ?? (held ? null : preview.error)

  return (
    <Dialog open={!!source} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85svh] flex-col gap-4 sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><GitMerge className="size-4" />Merge “{source ? termLabel(source, locale) : ''}”</DialogTitle>
          <DialogDescription>Every document tagged with it is retagged with the term you pick, drafts included, in one transaction.</DialogDescription>
        </DialogHeader>
        {reason && <Alert><Info /><AlertDescription>{reason}</AlertDescription></Alert>}
        <div className="space-y-1.5">
          <Label className="text-xs">Merge into</Label>
          <Command className="rounded-lg! border p-0" loop shouldFilter={!remoteSearch}>
            <CommandInput placeholder={remoteSearch ? 'Search all terms…' : 'Search terms…'} value={query} onValueChange={setQuery} />
            <CommandList className="max-h-52">
              <CommandEmpty>{found.isFetching ? 'Searching…' : 'No other terms.'}</CommandEmpty>
              <CommandGroup>
                {candidates.map((c) => (
                  <CommandItem key={c.id} value={`${path(c)} ${c.code ?? ''} ${c.id}`} data-checked={c.id === target} onSelect={() => { setTarget(c.id); setPicked(c) }}>
                    <span className="min-w-0 flex-1 truncate"><span className="text-muted-foreground">{crumbs(c.id).map((x) => x + ' / ').join('')}</span>{termLabel(c, locale)}</span>
                    {c.code && <span className="font-mono text-[11px] text-muted-foreground">{c.code}</span>}
                    <span className="text-[11px] text-muted-foreground tabular-nums">{c.usage}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </div>
        <RadioGroup value={mode} onValueChange={(v) => setMode(v as typeof mode)} className="gap-2">
          {([['delete', 'Delete the old term', 'It disappears; its slug and code are free again.'],
            ['redirect', 'Keep it as a redirect', 'It stays as a hidden alias: its old slug and code resolve to the new term (handy for old URLs).']] as const).map(([v, title, hint]) => (
            <Label key={v} className={cn('flex cursor-pointer items-start gap-3 rounded-lg border p-3 font-normal', mode === v && 'border-foreground/30 bg-accent/40')}>
              <RadioGroupItem value={v} className="mt-0.5" /><span><span className="block text-sm font-medium">{title}</span><span className="block text-xs text-muted-foreground">{hint}</span></span>
            </Label>
          ))}
        </RadioGroup>
        {target && (
          <div className="rounded-lg border bg-muted/30 p-3 text-sm" aria-live="polite">
            <div className="mb-2 flex items-center gap-2 font-medium"><span className="truncate">{source ? termLabel(source, locale) : ''}</span><ArrowRight className="size-3.5 shrink-0 text-muted-foreground" /><span className="truncate">{t ? path(t) : target}</span></div>
            {preview.isLoading ? <div className="space-y-1.5"><Skeleton className="h-3.5 w-3/4" /><Skeleton className="h-3.5 w-1/2" /></div>
              : s ? (
                <ul className="space-y-0.5 text-muted-foreground">
                  <li><span className="font-medium text-foreground tabular-nums">{s.documents}</span> document{s.documents === 1 ? '' : 's'} retagged ({s.published} published, {s.drafts} draft{s.drafts === 1 ? '' : 's'})</li>
                  {s.childTerms > 0 && <li><span className="font-medium text-foreground tabular-nums">{s.childTerms}</span> child term{s.childTerms === 1 ? '' : 's'} move under the new term</li>}
                  <li>{s.references} reference{s.references === 1 ? '' : 's'} rewritten in one atomic transaction</li>
                </ul>
              ) : held ? <p className="text-muted-foreground" data-testid="merge-review">The old term is published, and an approval rule holds its delete. Merge requests the review; merge again once it is approved.</p> : null}
          </div>
        )}
        {!!err && <ActionError error={err} />}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={!target || busy || (!!preview.error && !held) || preview.isLoading} onClick={run}>{busy ? <Loader2 className="animate-spin" /> : <GitMerge />}Merge</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
