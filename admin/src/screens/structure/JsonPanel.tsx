// Settings › Structure, JSON tab: the whole tree as a foldable JSON view (search, copy, download), the raw text (the
// editor while the schema is edited live) and the equivalent builder code. The item selected in the preview is
// highlighted and scrolled into view; every item node can be shown in the preview.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, ChevronUp, Crosshair, Download, Search, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { CopyButton } from '@/components/app/common'
import { highlight } from '@/components/app/CodeEditor'
import { cn } from '@/lib/utils'
import type { Structure } from '@/components/structure/api'
import { ancestorPaths, childPath, isItemPath } from './model'
import { saveBlob } from '@/lib/download'

export type JsonView = 'tree' | 'code' | 'builder'

/** Every node path of a JSON value (containers and scalars), in document order. */
function nodePaths(v: unknown, path = '', out: string[] = []): string[] {
  if (path) out.push(path)
  if (Array.isArray(v)) v.forEach((x, i) => nodePaths(x, childPath(path, i), out))
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) nodePaths(x, childPath(path, k), out)
  return out
}
const isContainer = (v: unknown) => !!v && typeof v === 'object'

const download = (name: string, text: string, type: string) => saveBlob(text, name, type)

export function JsonPanel({ value, text, builder, view, onView, highlightPath, onInspect, editor }: {
  /** The parsed tree (null while the edited text is not valid JSON). */
  value: Structure | null
  /** The pretty text (copied and downloaded). */
  text: string
  builder: string
  view: JsonView
  onView: (v: JsonView) => void
  /** Path of the item selected in the preview. */
  highlightPath: string | null
  onInspect: (path: string) => void
  /** Live schemas: the editor replaces the read-only code view. */
  editor?: ReactNode
}) {
  const all = useMemo(() => (value ? nodePaths(value) : []), [value])
  const containers = useMemo(() => all.filter((pth) => isContainer(get(value, pth))), [all, value])
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(containers.length > 400 ? containers.filter((x) => x.split(/[.[]/).length <= 3) : containers))
  const [query, setQuery] = useState('')
  const [hit, setHit] = useState(0)
  const scroller = useRef<HTMLDivElement>(null)
  // New containers (edits, another version) start open; collapsed ones stay collapsed.
  const seen = useRef(new Set(containers))
  useEffect(() => {
    const fresh = containers.filter((c) => !seen.current.has(c))
    for (const c of fresh) seen.current.add(c)
    if (fresh.length) setExpanded((s) => new Set([...s, ...fresh]))
  }, [containers])

  const q = query.trim().toLowerCase()
  const matches = useMemo(() => {
    if (!q || !value) return []
    return all.filter((pth) => {
      const v = get(value, pth)
      const key = pth.slice(pth.lastIndexOf('.') + 1).replace(/\[\d+\]$/, '')
      return key.toLowerCase().includes(q) || (!isContainer(v) && String(v).toLowerCase().includes(q))
    })
  }, [q, all, value])
  const current = matches.length ? matches[Math.min(hit, matches.length - 1)] : null
  const focus = current ?? highlightPath

  // Open the ancestors of the focused node and scroll it into the middle of the view.
  useEffect(() => {
    if (!focus || view !== 'tree') return
    const anc = ancestorPaths(focus).slice(0, -1)
    setExpanded((s) => (anc.every((a) => s.has(a)) ? s : new Set([...s, ...anc])))
    const t = setTimeout(() => {
      const el = scroller.current?.querySelector<HTMLElement>(`[data-json-path="${CSS.escape(focus)}"]`)
      if (el && scroller.current) {
        const box = scroller.current.getBoundingClientRect()
        const r = el.getBoundingClientRect()
        scroller.current.scrollTo({ top: scroller.current.scrollTop + r.top - box.top - box.height / 3, behavior: 'smooth' })
      }
    }, 30)
    return () => clearTimeout(t)
  }, [focus, view])

  const toggle = (pth: string) => setExpanded((s) => { const n = new Set(s); if (n.has(pth)) n.delete(pth); else n.add(pth); return n })
  const step = (d: number) => matches.length && setHit((h) => (Math.min(h, matches.length - 1) + d + matches.length) % matches.length)
  const onSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') { e.preventDefault(); step(e.shiftKey ? -1 : 1) }
    if (e.key === 'Escape' && query) { e.preventDefault(); e.stopPropagation(); setQuery('') }
  }

  return (
    <div className="flex min-w-0 flex-col overflow-hidden rounded-lg border bg-background" data-testid="structure-json">
      <div className="flex flex-wrap items-center gap-2 border-b bg-muted/30 px-2 py-1.5">
        <ToggleGroup type="single" size="sm" variant="outline" value={view} onValueChange={(v) => v && onView(v as JsonView)} aria-label="JSON view">
          <ToggleGroupItem value="tree" className="h-7 px-2.5 text-xs">Tree</ToggleGroupItem>
          <ToggleGroupItem value="code" className="h-7 px-2.5 text-xs">{editor ? 'Edit' : 'Text'}</ToggleGroupItem>
          <ToggleGroupItem value="builder" className="h-7 px-2.5 text-xs">Builder code</ToggleGroupItem>
        </ToggleGroup>
        {view === 'tree' && (
          <>
            <div className="relative order-last w-full sm:order-none sm:w-56">
              <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input value={query} onChange={(e) => { setQuery(e.target.value); setHit(0) }} onKeyDown={onSearchKey} placeholder="Search the JSON" aria-label="Search the JSON"
                className="h-7 pr-16 pl-7 text-xs" data-testid="structure-json-search" />
              {q && (
                <span className="absolute top-1/2 right-1 flex -translate-y-1/2 items-center">
                  <span className="px-1 text-[11px] text-muted-foreground tabular-nums" aria-live="polite">{matches.length ? `${Math.min(hit, matches.length - 1) + 1}/${matches.length}` : '0'}</span>
                  <button type="button" aria-label="Clear search" className="rounded p-0.5 text-muted-foreground hover:text-foreground" onClick={() => setQuery('')}><X className="size-3.5" /></button>
                </span>
              )}
            </div>
            {q && (
              <span className="flex items-center">
                <Button variant="ghost" size="icon-sm" aria-label="Previous match" disabled={!matches.length} onClick={() => step(-1)}><ChevronUp /></Button>
                <Button variant="ghost" size="icon-sm" aria-label="Next match" disabled={!matches.length} onClick={() => step(1)}><ChevronDown /></Button>
              </span>
            )}
            <Tooltip><TooltipTrigger asChild><Button variant="ghost" size="icon-sm" aria-label="Expand all" onClick={() => setExpanded(new Set(containers))}><ChevronsUpDown /></Button></TooltipTrigger><TooltipContent>Expand all</TooltipContent></Tooltip>
            <Tooltip><TooltipTrigger asChild><Button variant="ghost" size="icon-sm" aria-label="Collapse all" onClick={() => setExpanded(new Set(['items']))}><ChevronsDownUp /></Button></TooltipTrigger><TooltipContent>Collapse all</TooltipContent></Tooltip>
          </>
        )}
        <span className="ml-auto flex items-center gap-1">
          <CopyButton text={view === 'builder' ? builder : text} size="xs" variant="ghost" label={view === 'builder' ? 'Copy code' : 'Copy JSON'} />
          <Button variant="ghost" size="xs" onClick={() => (view === 'builder' ? download('structure.ts', builder, 'text/typescript') : download('separe.structure.json', text, 'application/json'))}>
            <Download />Download
          </Button>
        </span>
      </div>
      {view === 'code' && editor ? <div className="p-2">{editor}</div> : (
        <div ref={scroller} className="max-h-[calc(100dvh-14rem)] min-h-64 overflow-auto p-3 font-mono text-[12.5px] leading-6" data-testid="structure-json-body" tabIndex={0} aria-label="Structure JSON">
          {view === 'builder' ? <pre className="break-words whitespace-pre-wrap [overflow-wrap:anywhere]">{highlight(builder, 'groq')}</pre>
            : view === 'code' ? <pre className="break-words whitespace-pre-wrap [overflow-wrap:anywhere]">{highlight(text, 'json')}</pre>
            : !value ? <p className="font-sans text-sm text-muted-foreground">The JSON is not valid; switch to Edit to fix it.</p>
            : <Node value={value} path="" depth={0} last expanded={expanded} toggle={toggle} q={q} current={current} highlightPath={highlightPath} onInspect={onInspect} />}
        </div>
      )}
    </div>
  )
}

function get(root: unknown, path: string): unknown {
  let cur: any = root
  for (const m of path.matchAll(/([^.[\]]+)|\[(\d+)\]/g)) { if (cur === null || typeof cur !== 'object') return undefined; cur = cur[m[2] !== undefined ? Number(m[2]) : m[1]] }
  return cur
}

function Mark({ text, q }: { text: string; q: string }) {
  if (!q) return <>{text}</>
  const i = text.toLowerCase().indexOf(q)
  if (i < 0) return <>{text}</>
  return <>{text.slice(0, i)}<mark className="rounded-sm bg-amber-300/70 text-inherit dark:bg-amber-500/40">{text.slice(i, i + q.length)}</mark>{text.slice(i + q.length)}</>
}

function Scalar({ v, q }: { v: unknown; q: string }) {
  if (v === null) return <span className="text-muted-foreground">null</span>
  if (typeof v === 'string') return <span className="text-emerald-700 dark:text-emerald-400"><Mark text={JSON.stringify(v)} q={q} /></span>
  if (typeof v === 'number') return <span className="text-amber-700 dark:text-amber-400"><Mark text={String(v)} q={q} /></span>
  if (typeof v === 'boolean') return <span className="text-violet-700 dark:text-violet-400">{String(v)}</span>
  return <span>{String(v)}</span>
}

function Node({ name, value, path, depth, last, expanded, toggle, q, current, highlightPath, onInspect }: {
  name?: string; value: unknown; path: string; depth: number; last: boolean; expanded: Set<string>; toggle: (p: string) => void
  q: string; current: string | null; highlightPath: string | null; onInspect: (p: string) => void
}) {
  const comma = last ? '' : ','
  const label = name !== undefined ? <><span className="text-sky-700 dark:text-sky-400">"<Mark text={name} q={q} />"</span><span className="text-muted-foreground">: </span></> : null
  const isHit = current === path
  const isSel = highlightPath === path
  const rowCls = cn('relative rounded-sm', isHit && 'bg-amber-200/60 dark:bg-amber-500/25', isSel && 'bg-primary/10 ring-1 ring-primary/40')
  const pad = { paddingLeft: depth ? 16 : 0 }
  if (!isContainer(value)) {
    return <div data-json-path={path} className={cn(rowCls, 'break-words [overflow-wrap:anywhere]')} style={pad}>{label}<Scalar v={value} q={q} />{comma}</div>
  }
  const arr = Array.isArray(value)
  const entries: [string | number, unknown][] = arr ? (value as unknown[]).map((v, i) => [i, v]) : Object.entries(value as Record<string, unknown>)
  const [o, c] = arr ? ['[', ']'] : ['{', '}']
  if (!entries.length) return <div data-json-path={path} className={rowCls} style={pad}>{label}<span className="text-muted-foreground">{o}{c}</span>{comma}</div>
  const open = !path || expanded.has(path)
  const item = isItemPath(path)
  const summary = arr ? `${entries.length} item${entries.length === 1 ? '' : 's'}` : item ? itemSummary(value as Record<string, unknown>) : `${entries.length} key${entries.length === 1 ? '' : 's'}`
  return (
    <div style={pad} data-json-node={path || 'root'} data-selected={isSel || undefined} className={cn(isSel && 'rounded-sm bg-primary/10 ring-1 ring-primary/40')}>
      <div data-json-path={path} className={cn('relative rounded-sm', isHit && 'bg-amber-200/60 dark:bg-amber-500/25', 'group flex items-center')}>
        {path ? (
          <button type="button" onClick={() => toggle(path)} aria-expanded={open} aria-label={`${open ? 'Collapse' : 'Expand'} ${path}`}
            className="-ml-4 inline-flex min-w-0 items-center rounded-sm text-left outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50">
            <ChevronRight className={cn('size-4 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90')} aria-hidden />
            <span className="min-w-0 truncate">{label}<span className="text-muted-foreground">{o}</span>{!open && <span className="text-muted-foreground"> {summary} {c}{comma}</span>}</span>
          </button>
        ) : <span className="text-muted-foreground">{o}</span>}
        {item && (
          <button type="button" onClick={() => onInspect(path)} aria-label={`Show ${path} in the preview`} title="Show in the preview"
            className="ml-2 inline-flex shrink-0 items-center gap-1 rounded px-1 font-sans text-[11px] text-muted-foreground opacity-0 outline-none group-hover:opacity-100 hover:bg-muted hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/50 [@media(hover:none)]:opacity-60">
            <Crosshair className="size-3" />Preview
          </button>
        )}
      </div>
      {open && (
        <>
          {entries.map(([k, v], i) => (
            <Node key={k} name={arr ? undefined : String(k)} value={v} path={childPath(path, k)} depth={depth + 1} last={i === entries.length - 1}
              expanded={expanded} toggle={toggle} q={q} current={current} highlightPath={highlightPath} onInspect={onInspect} />
          ))}
          <div className="text-muted-foreground">{c}{comma}</div>
        </>
      )}
    </div>
  )
}

/** Folded item: its kind and title or type, so a collapsed tree still reads like the desk. */
function itemSummary(v: Record<string, unknown>): string {
  const name = typeof v.title === 'string' ? v.title : typeof v.type === 'string' ? v.type : typeof v.id === 'string' ? v.id : ''
  return `${String(v.kind ?? 'item')}${name ? ` · ${name}` : ''} …`
}
