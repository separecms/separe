// WS-A (TES-254): the collapsible JSON tree of the Studio (query results, automation runs, history, request and AI call
// bodies). Objects and arrays open two levels deep; long arrays show their first 100 items with a button for more.
// Every toggle is a real button (keyboard and screen readers). `redacted`: the marker of a removed value, highlighted.
import { useState, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { cn } from '@/lib/utils'

const PAGE = 100

export function JsonTree({ value, openDepth = 2, label = 'Result', redacted }: { value: unknown; openDepth?: number; label?: string; redacted?: string }) {
  return <div className="pl-4 font-mono text-[12.5px] leading-5" role="tree" aria-label={label}><Node value={value} depth={0} openDepth={openDepth} redacted={redacted} /></div>
}

function Node({ name, value, depth, openDepth, redacted, last = true }: { name?: ReactNode; value: unknown; depth: number; openDepth: number; redacted?: string; last?: boolean }) {
  const [open, setOpen] = useState(depth < openDepth)
  const [shown, setShown] = useState(PAGE)
  const comma = last ? '' : ','
  const label = name !== undefined ? <><span className="text-sky-700 dark:text-sky-400">{name}</span><span className="text-muted-foreground">: </span></> : null
  if (value === null || typeof value !== 'object') {
    return <div role="treeitem" aria-selected={false} className="break-words [overflow-wrap:anywhere]" style={{ paddingLeft: depth ? 16 : 0 }}>{label}<Scalar value={value} redacted={redacted} />{comma}</div>
  }
  const isArr = Array.isArray(value)
  const entries: [string, unknown][] = isArr ? (value as unknown[]).map((v, i) => [String(i), v]) : Object.entries(value as Record<string, unknown>)
  const [o, c] = isArr ? ['[', ']'] : ['{', '}']
  const summary = isArr ? `${entries.length} item${entries.length === 1 ? '' : 's'}` : `${entries.length} key${entries.length === 1 ? '' : 's'}`
  if (!entries.length) return <div role="treeitem" aria-selected={false} style={{ paddingLeft: depth ? 16 : 0 }}>{label}<span className="text-muted-foreground">{o}{c}</span>{comma}</div>
  return (
    <div role="treeitem" aria-selected={false} aria-expanded={open} style={{ paddingLeft: depth ? 16 : 0 }}>
      <button type="button" onClick={() => setOpen(!open)} className="-ml-4 inline-flex max-w-full items-center rounded-sm text-left hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring" aria-label={`${open ? 'Collapse' : 'Expand'} ${typeof name === 'string' ? name : 'value'} (${summary})`}>
        <ChevronRight className={cn('size-4 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90')} aria-hidden />
        <span className="min-w-0 truncate">{label}<span className="text-muted-foreground">{o}</span>{!open && <span className="text-muted-foreground"> {summary} {c}{comma}</span>}</span>
      </button>
      {open && (
        <div role="group">
          {entries.slice(0, shown).map(([k, v], i) => <Node key={k} name={isArr ? undefined : JSON.stringify(k)} value={v} depth={depth + 1} openDepth={openDepth} redacted={redacted} last={i === Math.min(shown, entries.length) - 1 && shown >= entries.length} />)}
          {entries.length > shown && (
            <div style={{ paddingLeft: 16 }}><button type="button" className="rounded-sm text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring" onClick={() => setShown(shown + PAGE)}>
              Show {Math.min(PAGE, entries.length - shown)} more of {entries.length - shown}
            </button></div>
          )}
          <div className="text-muted-foreground">{c}{comma}</div>
        </div>
      )}
    </div>
  )
}

function Scalar({ value, redacted }: { value: unknown; redacted?: string }) {
  if (value === null) return <span className="text-muted-foreground">null</span>
  if (typeof value === 'string') return <span className={cn('text-emerald-700 dark:text-emerald-400', value === redacted && 'rounded bg-amber-500/15 px-1 text-amber-800 dark:text-amber-300')}>{JSON.stringify(value)}</span>
  if (typeof value === 'number') return <span className="text-amber-700 dark:text-amber-400">{value}</span>
  if (typeof value === 'boolean') return <span className="text-violet-700 dark:text-violet-400">{String(value)}</span>
  return <span>{String(value)}</span>
}
