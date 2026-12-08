// 0.44 (TES-420): the JSON tab of every document: the document exactly as the API returns it, for the draft, the
// published version or a release version. A foldable, highlighted tree (arrow keys move, Enter folds) or the raw text,
// search, copy a value or its path, copy all, the API URL that returns it and a link that opens the query in the
// Query tool. Read-only: it fetches with the editor's session, so read scopes and private datasets apply as for any
// API call. Shortcut: Ctrl/⌘+Alt+I (Editor.tsx), like Sanity's Inspect.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Link } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { Braces, ChevronRight, ChevronsDownUp, ChevronsUpDown, Copy, FileJson, Globe, Lock, SquareTerminal, X } from 'lucide-react'
import { useProject } from '@/lib/project'
import { api } from '@/lib/api'
import { playgroundSearch, type Perspective } from '@/lib/playground'
import type { DocInfo, TypeDef } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { CopyButton, EmptyState, ErrorState, copy } from '@/components/app/common'
import { highlight } from '@/components/app/CodeEditor'
import { cn } from '@/lib/utils'
import { SearchField } from '@/components/app/SearchField'

/** The built-in JSON tab's key in the editor's tab row (plugin views are `<plugin>.<name>`, so they cannot clash). */
export const JSON_VIEW = 'json'

type Version = { kind: 'draft' } | { kind: 'published' } | { kind: 'release'; id: string; title: string }
const versionKey = (v: Version) => (v.kind === 'release' ? `release:${v.id}` : v.kind)

export interface DocReleaseEntry { release: { id: string; title?: string; state: string }; action?: string }

/**
 * `info`: the editor's document info (which versions exist); `release`: the release the editor shows, if any;
 * `releases`: the releases that hold this document; `flush`: saves pending edits first, so the JSON is current.
 */
export function JsonView({ id, typeDef, info, release, releases, flush }: {
  id: string; typeDef: TypeDef; info: DocInfo; release: string | null; releases: DocReleaseEntry[]; flush: () => Promise<boolean>
}) {
  const p = useProject()
  const versions = useMemo<Version[]>(() => [
    ...(info.draft ? [{ kind: 'draft' } as const] : []),
    ...(info.published ? [{ kind: 'published' } as const] : []),
    ...releases.filter((r) => r.release.state === 'active' || r.release.state === 'scheduled' || r.release.id === release)
      .map((r) => ({ kind: 'release', id: r.release.id, title: r.release.title || r.release.id }) as const),
  ], [info.draft, info.published, releases, release])
  const initial = release ? `release:${release}` : info.draft ? 'draft' : 'published'
  const [picked, setPicked] = useState(initial)
  useEffect(() => { setPicked(initial) }, [initial])
  const version: Version = versions.find((v) => versionKey(v) === picked) ?? versions[0] ?? { kind: 'published' }

  // Pending edits are saved before the first fetch, so the JSON is what the API returns right now.
  const [flushed, setFlushed] = useState(false)
  useEffect(() => { let on = true; flush().finally(() => { if (on) setFlushed(true) }); return () => { on = false } }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const base = p.api?.projectHost?.url ?? p.api?.url ?? `${window.location.origin}/p/${p.pid}/v1`
  const docId = version.kind === 'draft' ? `drafts.${id}` : id
  const request = version.kind === 'release'
    ? { path: `/p/${p.pid}/v1/data/query/${encodeURIComponent(p.ds)}`, query: '*[_id == $id][0]', params: { id }, perspective: `release:${version.id}` as Perspective }
    : { path: `/p/${p.pid}/v1/data/doc/${encodeURIComponent(p.ds)}/${encodeURIComponent(docId)}`, query: '*[_id == $id][0]', params: { id: docId }, perspective: 'raw' as Perspective }
  const apiUrl = version.kind === 'release'
    ? `${base}/data/query/${encodeURIComponent(p.ds)}?${new URLSearchParams({ query: request.query, $id: JSON.stringify(id), perspective: request.perspective }).toString()}`
    : `${base}/data/doc/${encodeURIComponent(p.ds)}/${encodeURIComponent(docId)}`
  const queryLink = `${p.to('query')}${playgroundSearch({ query: request.query, params: JSON.stringify(request.params, null, 2), perspective: version.kind === 'published' ? 'published' : request.perspective })}`
  const rev = version.kind === 'draft' ? info.draft?._rev : version.kind === 'published' ? info.published?._rev : info.draft?._rev
  const q = useQuery({
    queryKey: ['json-view', p.pid, p.ds, id, versionKey(version), rev ?? ''],
    enabled: flushed && versions.length > 0,
    queryFn: async () => {
      if (version.kind === 'release') return (await api<{ result: unknown }>(request.path, { body: { query: request.query, params: request.params, perspective: request.perspective }, tag: 'studio.editor.json' })).result ?? null
      return (await api<{ documents: unknown[] }>(request.path, { tag: 'studio.editor.json' })).documents?.[0] ?? null
    },
  })
  const isPublic = version.kind === 'published' && p.dataset?.visibility === 'public' && typeDef.visibility !== 'private'

  const [mode, setMode] = useState<'tree' | 'raw'>('tree')
  const [search, setSearch] = useState('')

  return (
    <div className="mx-auto w-full max-w-4xl space-y-4 px-4 pt-6 pb-24 sm:px-8" data-testid="json-view">
      <div className="space-y-1">
        <h2 className="flex items-center gap-2 text-base font-semibold"><Braces className="size-4" aria-hidden />JSON</h2>
        <p className="text-sm text-muted-foreground">The document exactly as the API returns it. Read-only.</p>
      </div>
      {versions.length === 0 ? <EmptyState icon={FileJson} title="Nothing saved yet" variant="card">The JSON appears once the document is saved.</EmptyState> : <>
        <div className="flex flex-wrap items-center gap-2">
          <Select value={versionKey(version)} onValueChange={setPicked}>
            <SelectTrigger size="sm" className="w-auto min-w-36" aria-label="Version"><SelectValue /></SelectTrigger>
            <SelectContent>
              {versions.map((v) => <SelectItem key={versionKey(v)} value={versionKey(v)}>{v.kind === 'draft' ? 'Draft' : v.kind === 'published' ? 'Published' : `Release: ${v.title}`}</SelectItem>)}
            </SelectContent>
          </Select>
          <ToggleGroup type="single" variant="outline" size="sm" value={mode} onValueChange={(v) => v && setMode(v as 'tree' | 'raw')} aria-label="Display">
            <ToggleGroupItem value="tree" data-testid="json-mode-tree">Tree</ToggleGroupItem>
            <ToggleGroupItem value="raw" data-testid="json-mode-raw">Raw</ToggleGroupItem>
          </ToggleGroup>
          <SearchField className="min-w-0 flex-1 basis-44" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search keys and values" aria-label="Search the JSON" inputClassName="h-8 pr-8" data-testid="json-search">
            {search && <Button type="button" variant="ghost" size="icon-xs" className="absolute top-1/2 right-1.5 -translate-y-1/2" aria-label="Clear the search" onClick={() => setSearch('')}><X /></Button>}
          </SearchField>
          <CopyButton text={q.data === undefined ? '' : JSON.stringify(q.data, null, 2)} label="Copy all" />
        </div>
        <ApiUrl url={apiUrl} queryLink={queryLink} isPublic={isPublic} method={version.kind === 'release' ? 'GET (query)' : 'GET'} />
        {!flushed || q.isLoading ? (
          <div className="space-y-2 rounded-lg border p-4" aria-busy="true" aria-label="Loading the JSON">{[60, 80, 45, 70, 55].map((w, i) => <Skeleton key={i} className="h-4" style={{ width: `${w}%` }} />)}</div>
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : q.data === null || q.data === undefined ? (
          <EmptyState icon={FileJson} title={`No ${version.kind === 'release' ? 'version in this release' : version.kind} yet`} variant="card">Pick another version above.</EmptyState>
        ) : mode === 'tree' ? <JsonTreeView value={q.data} search={search} /> : <RawJson value={q.data} search={search} />}
      </>}
    </div>
  )
}

function ApiUrl({ url, queryLink, isPublic, method }: { url: string; queryLink: string; isPublic: boolean; method: string }) {
  return (
    <div className="space-y-2 rounded-lg border bg-muted/30 p-3" data-testid="json-api-url">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
        <span className="font-medium text-foreground">API</span>
        <span className="rounded bg-background px-1.5 py-0.5 font-mono text-[11px]">{method}</span>
        <span className="inline-flex items-center gap-1">
          {isPublic ? <><Globe className="size-3" aria-hidden />Public: no token needed</> : <><Lock className="size-3" aria-hidden />Needs a token that can read this document</>}
        </span>
      </div>
      <code className="block font-mono text-xs break-all text-foreground">{url}</code>
      <div className="flex flex-wrap gap-2">
        <CopyButton text={url} label="Copy URL" size="xs" />
        <Button variant="outline" size="xs" asChild><Link to={queryLink} data-testid="json-open-query"><SquareTerminal />Open in Query</Link></Button>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------- tree

type Seg = string | number
interface Row { path: string; depth: number; key: Seg | null; value: unknown; kind: 'open' | 'close' | 'leaf' | 'more'; last: boolean; count?: number; parent: string | null }

const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const isContainer = (v: unknown) => !!v && typeof v === 'object'
const CAP = 500

/** A child's path in GROQ form: `seo.metaTitle.en`, `sections[_key=="a1"].heading`, `tags[2]`. */
function childPath(parent: string, key: Seg, item: unknown): string {
  if (typeof key === 'number') return `${parent}[${isObj(item) && typeof item._key === 'string' ? `_key==${JSON.stringify(item._key)}` : key}]`
  if (!IDENT.test(key)) return `${parent}[${JSON.stringify(key)}]`
  return parent ? `${parent}.${key}` : key
}

function entriesOf(v: unknown): [Seg, unknown][] {
  if (Array.isArray(v)) return v.map((x, i) => [i, x])
  return isObj(v) ? Object.entries(v) : []
}

/** Container paths and paths of the nodes whose key or value contains `term` (lower case). */
function index(value: unknown, term: string) {
  const containers: string[] = []
  const matches = new Set<string>()
  const ancestors = new Set<string>()
  const walk = (v: unknown, path: string, key: Seg | null, chain: string[]) => {
    const hit = !!term && ((typeof key === 'string' && key.toLowerCase().includes(term)) || (!isContainer(v) && String(v).toLowerCase().includes(term)))
    if (hit) { matches.add(path); for (const a of chain) ancestors.add(a) }
    if (!isContainer(v)) return
    containers.push(path)
    for (const [k, x] of entriesOf(v)) walk(x, childPath(path, k, x), k, [...chain, path])
  }
  walk(value, '', null, [])
  return { containers, matches, ancestors }
}

function JsonTreeView({ value, search }: { value: unknown; search: string }) {
  const term = search.trim().toLowerCase()
  const idx = useMemo(() => index(value, term), [value, term])
  // Two levels open at first, like the Query tool's result tree.
  const [open, setOpen] = useState<Set<string>>(() => {
    const s = new Set<string>()
    const walk = (v: unknown, path: string, depth: number) => { if (!isContainer(v) || depth > 1) return; s.add(path); for (const [k, x] of entriesOf(v)) walk(x, childPath(path, k, x), depth + 1) }
    walk(value, '', 0)
    return s
  })
  const isOpen = (path: string) => path === '' || open.has(path) || idx.ancestors.has(path)
  const rows = useMemo(() => {
    const out: Row[] = []
    const walk = (v: unknown, path: string, depth: number, key: Seg | null, last: boolean, parent: string | null) => {
      if (!isContainer(v)) { out.push({ path, depth, key, value: v, kind: 'leaf', last, parent }); return }
      const entries = entriesOf(v)
      if (!entries.length || !isOpen(path)) { out.push({ path, depth, key, value: v, kind: 'leaf', last, parent, count: entries.length }); return }
      out.push({ path, depth, key, value: v, kind: 'open', last, parent, count: entries.length })
      entries.slice(0, CAP).forEach(([k, x], i) => walk(x, childPath(path, k, x), depth + 1, k, i === entries.length - 1, path))
      if (entries.length > CAP) out.push({ path: `${path}#more`, depth: depth + 1, key: null, value: entries.length - CAP, kind: 'more', last: true, parent: path })
      out.push({ path: `${path}#close`, depth, key: null, value: v, kind: 'close', last, parent })
    }
    walk(value, '', 0, null, true, null)
    return out
  }, [value, open, idx]) // eslint-disable-line react-hooks/exhaustive-deps
  const focusable = rows.filter((r) => r.kind === 'open' || r.kind === 'leaf')
  const [active, setActive] = useState('')
  const activeRow = focusable.find((r) => r.path === active) ?? focusable[0]
  const listRef = useRef<HTMLDivElement>(null)
  const focusRow = (path: string) => { setActive(path); requestAnimationFrame(() => listRef.current?.querySelector<HTMLElement>(`[data-json-path="${CSS.escape(path)}"]`)?.focus()) }
  const toggle = (path: string, to?: boolean) => setOpen((s) => { const n = new Set(s); if (to ?? !n.has(path)) n.add(path); else n.delete(path); return n })

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!activeRow) return
    const i = focusable.indexOf(activeRow)
    const container = isContainer(activeRow.value) && (activeRow.count ?? 0) > 0
    const expanded = activeRow.kind === 'open'
    if (e.key === 'ArrowDown') { e.preventDefault(); if (focusable[i + 1]) focusRow(focusable[i + 1].path) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); if (focusable[i - 1]) focusRow(focusable[i - 1].path) }
    else if (e.key === 'Home') { e.preventDefault(); focusRow(focusable[0].path) }
    else if (e.key === 'End') { e.preventDefault(); focusRow(focusable[focusable.length - 1].path) }
    else if (e.key === 'ArrowRight' && container) { e.preventDefault(); if (!expanded) toggle(activeRow.path, true); else if (focusable[i + 1]) focusRow(focusable[i + 1].path) }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); if (expanded && activeRow.path !== '') toggle(activeRow.path, false); else if (activeRow.parent !== null) focusRow(activeRow.parent) }
    else if ((e.key === 'Enter' || e.key === ' ') && container && activeRow.path !== '') { e.preventDefault(); toggle(activeRow.path) }
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <Button variant="ghost" size="xs" onClick={() => setOpen(new Set(idx.containers))}><ChevronsUpDown />Expand all</Button>
        <Button variant="ghost" size="xs" onClick={() => setOpen(new Set())}><ChevronsDownUp />Collapse all</Button>
        {term && <span role="status" data-testid="json-matches">{idx.matches.size ? `${idx.matches.size} match${idx.matches.size === 1 ? '' : 'es'}` : 'No matches'}</span>}
      </div>
      {activeRow && <Selection path={activeRow.path} value={activeRow.value} />}
      <div ref={listRef} role="tree" aria-label="Document JSON" onKeyDown={onKeyDown} data-testid="json-tree"
        className="overflow-hidden rounded-lg border bg-card py-2 font-mono text-[12.5px] leading-5">
        {rows.map((r) => <TreeRow key={r.path} row={r} active={r.path === activeRow?.path} match={idx.matches.has(r.path)} term={term}
          onSelect={() => setActive(r.path)} onToggle={() => toggle(r.path)} />)}
      </div>
      <p className="text-xs text-muted-foreground">↑ ↓ move, → ← open and close, Enter folds. The selected value's path and JSON are above the tree.</p>
    </div>
  )
}

/** The selected node: its path and value, each with a copy button. */
function Selection({ path, value }: { path: string; value: unknown }) {
  const text = JSON.stringify(value, null, 2) ?? 'undefined'
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-xs" data-testid="json-selection">
      <span className="text-muted-foreground">Selected</span>
      <code className="min-w-0 flex-1 basis-40 font-mono break-all">{path || '(the document)'}</code>
      <span className="flex gap-1">
        <Tooltip><TooltipTrigger asChild><Button variant="ghost" size="xs" disabled={!path} onClick={() => copy(path, 'Path copied')}><Copy />Path</Button></TooltipTrigger><TooltipContent>Copy the path (GROQ form)</TooltipContent></Tooltip>
        <Tooltip><TooltipTrigger asChild><Button variant="ghost" size="xs" onClick={() => copy(text, 'Value copied')}><Copy />Value</Button></TooltipTrigger><TooltipContent>Copy the value as JSON</TooltipContent></Tooltip>
      </span>
    </div>
  )
}

function TreeRow({ row, active, match, term, onSelect, onToggle }: { row: Row; active: boolean; match: boolean; term: string; onSelect: () => void; onToggle: () => void }) {
  const pad = { paddingLeft: `${0.75 + row.depth * 1}rem` }
  const comma = row.last ? '' : ','
  if (row.kind === 'close') return <div role="none" className="pr-3 text-muted-foreground" style={pad}>{Array.isArray(row.value) ? ']' : '}'}{comma}</div>
  if (row.kind === 'more') return <div role="none" className="pr-3 text-xs text-muted-foreground italic" style={pad}>… {row.value as number} more (switch to Raw to see all)</div>
  const container = isContainer(row.value)
  const n = row.count ?? 0
  const [o, c] = Array.isArray(row.value) ? ['[', ']'] : ['{', '}']
  const expandable = container && n > 0 && row.path !== ''
  const label = row.key === null ? null : typeof row.key === 'number'
    ? <span className="text-muted-foreground">{row.key}: </span>
    : <><span className="text-sky-700 dark:text-sky-400"><Mark text={JSON.stringify(row.key)} term={term} /></span><span className="text-muted-foreground">: </span></>
  return (
    <div role="treeitem" aria-level={row.depth + 1} aria-selected={active} aria-expanded={expandable ? row.kind === 'open' : undefined}
      tabIndex={active ? 0 : -1} data-json-path={row.path} onClick={onSelect} onFocus={onSelect}
      className={cn('relative cursor-default pr-3 break-words [overflow-wrap:anywhere] outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset',
        active ? 'bg-accent' : 'hover:bg-muted/60', match && 'bg-amber-100/70 dark:bg-amber-500/15')} style={pad}>
      {expandable && (
        <button type="button" tabIndex={-1} aria-hidden onClick={(e) => { e.stopPropagation(); onSelect(); onToggle() }}
          className="absolute top-0.5 -ml-4 rounded-sm text-muted-foreground hover:text-foreground" style={{ left: `${0.75 + row.depth * 1}rem` }}>
          <ChevronRight className={cn('size-4 transition-transform motion-reduce:transition-none', row.kind === 'open' && 'rotate-90')} />
        </button>
      )}
      {label}
      {!container ? <><Scalar value={row.value} term={term} />{comma}</>
        : row.kind === 'open' ? <span className="text-muted-foreground">{o}</span>
          : <span className="text-muted-foreground">{o}{n ? <> {n} {Array.isArray(row.value) ? (n === 1 ? 'item' : 'items') : (n === 1 ? 'key' : 'keys')} </> : ''}{c}{comma}</span>}
    </div>
  )
}

function Scalar({ value, term }: { value: unknown; term: string }) {
  if (value === null) return <span className="text-muted-foreground">null</span>
  if (typeof value === 'string') return <span className="text-emerald-700 dark:text-emerald-400"><Mark text={JSON.stringify(value)} term={term} /></span>
  if (typeof value === 'number') return <span className="text-amber-700 dark:text-amber-400"><Mark text={String(value)} term={term} /></span>
  if (typeof value === 'boolean') return <span className="text-violet-700 dark:text-violet-400"><Mark text={String(value)} term={term} /></span>
  return <span>{String(value)}</span>
}

/** `text` with the search term marked. */
function Mark({ text, term }: { text: string; term: string }): ReactNode {
  if (!term) return text
  const lower = text.toLowerCase()
  const out: ReactNode[] = []
  let at = 0
  for (let i = lower.indexOf(term); i !== -1; i = lower.indexOf(term, at)) {
    if (i > at) out.push(text.slice(at, i))
    out.push(<mark key={i} className="rounded-sm bg-amber-300/70 text-inherit dark:bg-amber-400/40">{text.slice(i, i + term.length)}</mark>)
    at = i + term.length
  }
  out.push(text.slice(at))
  return out
}

// ---------------------------------------------------------------- raw

function RawJson({ value, search }: { value: unknown; search: string }) {
  const term = search.trim().toLowerCase()
  const lines = useMemo(() => (JSON.stringify(value, null, 2) ?? '').split('\n'), [value])
  const hits = term ? lines.filter((l) => l.toLowerCase().includes(term)).length : 0
  return (
    <div className="space-y-2">
      {term && <p className="text-xs text-muted-foreground" role="status" data-testid="json-matches">{hits ? `${hits} matching line${hits === 1 ? '' : 's'}` : 'No matches'}</p>}
      <pre className="overflow-hidden rounded-lg border bg-card py-2 font-mono text-[12.5px] leading-5 whitespace-pre-wrap" data-testid="json-raw" tabIndex={0} aria-label="Document JSON (raw)">
        {lines.map((l, i) => (
          <div key={i} className={cn('px-3 break-words [overflow-wrap:anywhere]', term && l.toLowerCase().includes(term) && 'bg-amber-100/70 dark:bg-amber-500/15')}>{highlight(l, 'json')}</div>
        ))}
      </pre>
    </div>
  )
}
