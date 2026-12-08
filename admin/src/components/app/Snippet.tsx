// TES-432: a search snippet with its matched words marked (the text is rendered as text, never as HTML).
import { snippetParts } from '@/lib/search'
import { cn } from '@/lib/utils'

export function Snippet({ snippet, className }: { snippet: string; className?: string }) {
  return (
    <span className={cn('truncate', className)} data-testid="search-snippet">
      {snippetParts(snippet).map((p, i) => (p.mark ? <mark key={i} className="rounded-[3px] bg-brand/20 px-px text-foreground">{p.text}</mark> : <span key={i}>{p.text}</span>))}
    </span>
  )
}
