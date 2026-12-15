// TES-432: a search snippet with its matched words marked (the text is rendered as text, never as HTML). TES-849:
// `focus` starts it near its first match (a one-line snippet is cut at its end, so a late match would be cut off).
import { focusParts, snippetParts } from '@/lib/search'
import { cn } from '@/lib/utils'

export function Snippet({ snippet, focus = false, className }: { snippet: string; focus?: boolean; className?: string }) {
  const parts = snippetParts(snippet)
  return (
    <span className={cn('truncate', className)} data-testid="search-snippet">
      {(focus ? focusParts(parts) : parts).map((p, i) => (p.mark ? <mark key={i} className="rounded-[3px] bg-brand/20 px-px text-foreground">{p.text}</mark> : <span key={i}>{p.text}</span>))}
    </span>
  )
}
