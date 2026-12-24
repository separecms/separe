// TES-885: the search above the menu of Settings and of Server admin (TES-779): its matches replace the menu while there
// is a query. Every match is two lines, the place and where it sits, and the last row hands the words to ⌘K, which also
// searches documents, tools and the docs. Enter opens the first match, the arrow keys move through them, Escape clears.
import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { ArrowUpRight, Search } from 'lucide-react'
import { Link, useNavigate } from 'react-router'
import { cn } from '@/lib/utils'
import { rank } from '@/lib/nav-rules'
import type { Place } from '@/lib/settings-index'
import { Marked } from './Marked'
import { SearchField } from './SearchField'
import { ShortcutKeys } from './ShortcutKeys'
import { openPalette } from './CommandPalette'

const LIMIT = 10
/** At most this many places outside the hub, so they never crowd out its own. */
const OUTSIDE = 3
const ROW = 'flex w-full items-start gap-2.5 rounded-md px-2.5 py-1.5 text-left text-sm outline-none hover:bg-accent/60 focus-visible:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring/50'

export function HubSearch({ places, outside = [], hub, placeholder, label, noun, testId, className, children }: {
  places: Place[]
  /** Places outside the hub that people look for here (a project's tools, their own account): they rank with the others and say where they are. */
  outside?: Place[]
  /** The hub's name: it opens every trail and is left out of it. */
  hub: string
  placeholder: string; label: string
  /** What it finds: "No setting matches …". */
  noun: string
  testId: string; className?: string
  /** The menu. */
  children: ReactNode
}) {
  const navigate = useNavigate()
  const [query, setQuery] = useState('')
  const root = useRef<HTMLDivElement>(null)
  const q = query.trim()
  const extra = new Set(q ? rank(outside, q, OUTSIDE) : [])
  // The hub's own come first where they match as well.
  const hits = q ? rank([...places, ...extra], q, LIMIT) : []
  const everything = () => { openPalette(q); setQuery('') }
  const move = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && query) { e.preventDefault(); setQuery(''); root.current?.querySelector('input')?.focus(); return }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    const stops = [...(root.current?.querySelectorAll<HTMLElement>('input, [data-hub-result]') ?? [])]
    const next = stops[stops.indexOf(document.activeElement as HTMLElement) + (e.key === 'ArrowDown' ? 1 : -1)]
    if (next) { e.preventDefault(); next.focus() }
  }
  const trailOf = (x: Place) => (extra.has(x) ? x.trail : x.trail === hub ? undefined : x.trail?.replace(`${hub} › `, ''))
  return (
    <>
      <div ref={root} role="search" className={cn('flex flex-col gap-1', className)} onKeyDown={move}>
        <SearchField type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={placeholder} aria-label={label} inputClassName="h-8 text-sm" data-testid={testId}
          onKeyDown={(e) => { if (e.key === 'Enter' && q) { e.preventDefault(); if (hits[0]) { navigate(hits[0].to); setQuery('') } else everything() } }} />
        {q && (
          <>
            {hits.length > 0 ? (
              <ul aria-label={`Matching ${noun}s`} className="flex flex-col gap-0.5" data-testid={`${testId}-results`}>
                {hits.map((x) => {
                  const trail = trailOf(x)
                  return (
                    <li key={x.key}>
                      <Link to={x.to} onClick={() => setQuery('')} title={x.hint} className={ROW} data-hub-result="" data-place={x.key}>
                        <x.icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
                        <span className="min-w-0 flex-1">
                          <span className="block font-medium [overflow-wrap:anywhere]"><Marked text={x.label} q={q} /></span>
                          {trail && <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">{trail}</span>}
                        </span>
                        {extra.has(x) && <ArrowUpRight className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />}
                      </Link>
                    </li>
                  )
                })}
              </ul>
            ) : <p className="px-2.5 py-1.5 text-sm text-muted-foreground" role="status">No {noun} matches “{q}”.</p>}
            <button type="button" onClick={everything} className={cn(ROW, hits.length > 0 && 'mt-1')} aria-label={`Search everything for “${q}”`} title={`Search everything for “${q}”`} data-hub-result="" data-testid={`${testId}-everything`}>
              <Search className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0 flex-1 truncate">Search all</span>
              <ShortcutKeys id="palette" className="mt-0.5" />
            </button>
          </>
        )}
      </div>
      {!q && children}
    </>
  )
}
