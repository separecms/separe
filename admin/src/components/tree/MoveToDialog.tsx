// 0.37 (K1, TES-375): "Move to…": the keyboard and screen-reader alternative to dragging a page. A searchable list of
// the pages it can move under (not itself or its own subtree, and not where the type's maxDepth would be exceeded),
// plus the top level. TES-411: in a large tree (only some levels loaded) the list searches all pages on the server.
import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { CornerDownRight, FileText, Home, Loader2 } from 'lucide-react'
import { Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import type { PageIndex, PageNode, treeApi } from './api'

/** Levels below a page, itself included (1 = no children). */
export function subtreeHeight(nodes: PageNode[], id: string, depth: number): number {
  return nodes.reduce((h, n) => (n.path.includes(id) ? Math.max(h, n.depth - depth + 1) : h), 1)
}

export function MoveToDialog({ page, nodes, idx, maxDepth, remote, words, onOpenChange, onMove }: {
  page: PageNode | null; nodes: PageNode[]; idx: PageIndex; maxDepth: number | null
  /** Large trees: search on the server (in this language), resolving crumbs with every page the client knows. */
  remote?: { tapi: ReturnType<typeof treeApi>; lang?: string; site?: string | null; known: Map<string, PageNode> }
  /** Other words than "Move …": the dialog's title and description, and the heading above the pages. */
  words?: { title: string; description: string; heading: string; placeholder: string }
  onOpenChange: (open: boolean) => void; onMove: (parent: string | null) => void
}) {
  const [query, setQuery] = useState('')
  const [debounced, setDebounced] = useState('')
  useEffect(() => { const h = setTimeout(() => setDebounced(query.trim()), 200); return () => clearTimeout(h) }, [query])
  useEffect(() => { if (page) { setQuery(''); setDebounced('') } }, [page?.id])
  const found = useQuery({
    queryKey: ['move-to-search', page?.id, remote?.lang, remote?.site, debounced],
    enabled: !!remote && !!page && !!debounced,
    queryFn: () => remote!.tapi.tree({ q: debounced, limit: 100, ...(remote!.lang ? { lang: remote!.lang } : {}), ...(remote!.site ? { site: remote!.site } : {}) }),
    staleTime: 10_000,
  })
  const pool = remote && debounced ? (found.data?.nodes ?? []).filter((n) => n.match) : nodes
  const targets = useMemo(() => {
    if (!page) return []
    const height = subtreeHeight(nodes, page.id, page.depth)
    return pool.filter((n) => n.id !== page.id && !n.path.includes(page.id) && !(maxDepth && n.depth + 1 + height > maxDepth))
  }, [page, pool, nodes, maxDepth])
  const title = (id: string) => idx.byId.get(id)?.title ?? remote?.known.get(id)?.title ?? found.data?.nodes.find((n) => n.id === id)?.title ?? id
  const crumb = (n: PageNode) => n.path.map(title).join(' › ')
  return (
    <CommandDialog open={!!page} onOpenChange={onOpenChange} title={words?.title ?? `Move “${page?.title ?? ''}”`} description={words?.description ?? 'Pick the page to move it under, or the top level. Its child pages move with it.'}
      className="top-2 max-w-[calc(100%-1rem)] gap-0 sm:top-[12vh] sm:max-w-[560px]">
      <Command loop shouldFilter={!remote} className="rounded-xl!">
        <CommandInput placeholder={words?.placeholder ?? `Move “${page?.title ?? ''}” under…`} aria-label="Find a page" value={query} onValueChange={setQuery} />
        <CommandList>
          {remote && found.isFetching ? <div className="flex justify-center p-4"><Loader2 className="size-4 animate-spin text-muted-foreground" /><span className="sr-only">Searching…</span></div>
            : <CommandEmpty>{remote && !debounced ? 'Type to search all pages.' : 'No page matches.'}</CommandEmpty>}
          <CommandGroup heading={remote && !debounced ? 'Loaded pages · type to search all' : words?.heading ?? 'Move to'}>
            {page && (page.parent || page.depth > 0) && (
              <CommandItem value="__top__ top level" onSelect={() => onMove(null)} data-testid="move-to-top"><Home />Top level</CommandItem>
            )}
            {targets.map((n) => (
              <CommandItem key={n.id} value={`${n.title} ${crumb(n)} ${n.id}`} disabled={n.id === page?.parent} onSelect={() => onMove(n.id)}>
                {n.depth > 0 ? <CornerDownRight className="text-muted-foreground" /> : <FileText />}
                <span className="min-w-0 flex-1 truncate">{n.title}</span>
                {n.path.length > 0 && <span className="max-w-[45%] truncate text-xs text-muted-foreground">{crumb(n)}</span>}
                {n.id === page?.parent && <span className="shrink-0 text-xs text-muted-foreground">current</span>}
              </CommandItem>
            ))}
          </CommandGroup>
        </CommandList>
      </Command>
    </CommandDialog>
  )
}
