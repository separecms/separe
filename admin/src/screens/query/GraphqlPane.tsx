// TES-756: the GraphQL side of the Query screen (module `graphql`): the operation, its variables, a picker of the queries
// the schema has, and the schema itself. QueryPlayground.tsx runs it and shows the result, as it does for GROQ.
import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { FileCode2, ListPlus, Search, TriangleAlert } from 'lucide-react'
import { api } from '@/lib/api'
import { useProject } from '@/lib/project'
import { useHighlighter } from '@/lib/highlight'
import { addToQuery, definitions, queryFields, starterQuery, type GraphqlSchema } from '@/lib/graphql'
import { Button } from '@/components/ui/button'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { CodeBlock, CopyButton, EmptyState, ErrorState } from '@/components/app/common'
import { CodeEditor } from '@/components/app/CodeEditor'
import { cn } from '@/lib/utils'

export function GraphqlPane({ query, onQuery, variables, onVariables, variablesError, onRun }: {
  query: string; onQuery: (v: string) => void; variables: string; onVariables: (v: string) => void; variablesError: string | null; onRun: () => void
}) {
  const p = useProject()
  // Not kept: the schema follows the content model and what this person may read.
  const q = useQuery({ queryKey: ['graphql-schema', p.pid, p.ds], queryFn: () => api<GraphqlSchema>(`${p.papi.base}/data/graphql/${encodeURIComponent(p.ds)}/schema?format=json`), staleTime: 30_000 })
  const defs = useMemo(() => definitions(q.data?.sdl ?? '').filter((d) => d.kind !== 'schema'), [q.data])
  const offered = useMemo(() => queryFields(defs), [defs])
  const [picking, setPicking] = useState(false)
  const [schemaOpen, setSchemaOpen] = useState(false)
  // The first time: a query of this project that works.
  useEffect(() => { if (!query && offered.length) onQuery(starterQuery(offered)) }, [offered]) // eslint-disable-line react-hooks/exhaustive-deps
  const hl = useHighlighter('graphql')
  const highlighter = (text: string) => (hl.status === 'ready' ? <span dangerouslySetInnerHTML={{ __html: hl.html(text) }} /> : text)
  return (
    <>
      <div className="space-y-1.5">
        <div className="flex min-h-6 items-center justify-between gap-2">
          <Label htmlFor="pg-graphql">GraphQL query</Label>
          <div className="flex items-center gap-1">
            <Popover open={picking} onOpenChange={setPicking}>
              <PopoverTrigger asChild><Button variant="ghost" size="xs" disabled={!offered.length}><ListPlus />Queries</Button></PopoverTrigger>
              <PopoverContent align="end" className="w-[min(24rem,calc(100vw-2rem))] p-0">
                <Command>
                  <CommandInput placeholder="Search queries…" />
                  <CommandList className="max-h-80">
                    <CommandEmpty>No query matches.</CommandEmpty>
                    <CommandGroup>
                      {offered.map((f) => (
                        <CommandItem key={f.name} value={`${f.name} ${f.description}`} onSelect={() => { onQuery(addToQuery(query, f.query, offered)); setPicking(false) }} className="flex-col items-start gap-0.5 [&>svg:last-child]:hidden">
                          <code className="max-w-full truncate font-mono text-xs">{f.name}</code>
                          <span className="text-xs text-muted-foreground">{f.description}</span>
                        </CommandItem>
                      ))}
                    </CommandGroup>
                  </CommandList>
                </Command>
              </PopoverContent>
            </Popover>
            <Button variant="ghost" size="xs" onClick={() => setSchemaOpen(true)}><FileCode2 />Schema</Button>
          </div>
        </div>
        {q.error && !q.data && <ErrorState size="compact" error={q.error} onRetry={() => q.refetch()} />}
        <CodeEditor id="pg-graphql" label="GraphQL query" value={query} onChange={onQuery} onRun={onRun} minHeight={240} highlighter={highlighter} placeholder={'{\n  allPost(limit: 10) {\n    title\n  }\n}'} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="pg-variables">Variables <span className="font-normal text-muted-foreground">(JSON)</span></Label>
        <CodeEditor id="pg-variables" lang="json" label="Query variables as JSON" value={variables} onChange={onVariables} onRun={onRun} minHeight={72} invalid={!!variablesError} placeholder='{ "slug": "hello-world" }' describedBy="pg-variables-help" />
        <p id="pg-variables-help" className={cn('text-xs', variablesError ? 'text-destructive' : 'text-muted-foreground')} role={variablesError ? 'alert' : undefined}>
          {variablesError ?? 'Values for the variables the query declares, such as query ($slug: String!).'}
        </p>
      </div>
      <SchemaSheet open={schemaOpen} onOpenChange={setSchemaOpen} query={q} definitions={defs} />
    </>
  )
}

const SHOWN = 30

function SchemaSheet({ open, onOpenChange, query, definitions: defs }: { open: boolean; onOpenChange: (o: boolean) => void; query: { data?: GraphqlSchema; error: unknown; isLoading: boolean; refetch: () => unknown }; definitions: ReturnType<typeof definitions> }) {
  const [search, setSearch] = useState('')
  const [limit, setLimit] = useState(SHOWN)
  const found = useMemo(() => {
    const needle = search.trim().toLowerCase()
    if (!needle) return [...defs.filter((d) => d.name === 'Query'), ...defs.filter((d) => d.name !== 'Query')]
    // A type by its name first, then the types that mention the words.
    const named = defs.filter((d) => d.name.toLowerCase().includes(needle))
    return [...named, ...defs.filter((d) => !named.includes(d) && d.text.toLowerCase().includes(needle))]
  }, [defs, search])
  const left = query.data?.warnings ?? []
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="flex flex-col gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-2xl" data-testid="graphql-schema">
        <SheetHeader className="border-b">
          <SheetTitle>GraphQL schema</SheetTitle>
          <SheetDescription>Made from the content types you can read. It changes when the schema is deployed.</SheetDescription>
        </SheetHeader>
        {query.isLoading ? <div className="space-y-3 p-4">{[1, 2, 3].map((i) => <Skeleton key={i} className="h-24" />)}</div>
          : query.error || !query.data ? <div className="p-4"><ErrorState size="compact" error={query.error} onRetry={() => query.refetch()} /></div>
          : (
            <>
              <div className="flex items-center gap-2 border-b p-4">
                <div className="relative min-w-0 flex-1">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
                  <Input value={search} onChange={(e) => { setSearch(e.target.value); setLimit(SHOWN) }} placeholder="Search types and fields" aria-label="Search types and fields" className="pl-8" />
                </div>
                <CopyButton text={query.data.sdl} label="Copy schema" />
              </div>
              <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
                {left.length > 0 && !search && (
                  <div className="rounded-lg border p-3 text-sm" role="note">
                    <p className="flex items-center gap-2 font-medium"><TriangleAlert className="size-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />{left.length === 1 ? 'One part of the content model is left out' : `${left.length} parts of the content model are left out`}</p>
                    <ul className="mt-2 space-y-1 text-xs text-muted-foreground">{left.map((w) => <li key={w.message}>{w.message}</li>)}</ul>
                  </div>
                )}
                {found.length ? found.slice(0, limit).map((d) => <CodeBlock key={`${d.kind} ${d.name}`} label={`${d.name} (${d.kind})`} lang="graphql" code={d.text} className="[&_pre]:max-h-none" />)
                  : <EmptyState icon={Search} title={defs.length ? 'No type matches' : 'No types yet'}>{defs.length ? 'Try the name of a type or a field.' : 'Add a document type to the schema first.'}</EmptyState>}
                {found.length > limit && <div className="text-center"><Button variant="ghost" size="sm" onClick={() => setLimit(limit + 100)}>Show more ({found.length - limit} left)</Button></div>}
              </div>
            </>
          )}
      </SheetContent>
    </Sheet>
  )
}
