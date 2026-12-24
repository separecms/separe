// The typed words of a search, marked in a result's label (⌘K, the searches of Settings and Server admin).
import { highlightParts } from '@/lib/palette'

export function Marked({ text, q }: { text: string; q: string }) {
  if (!q) return <>{text}</>
  return <>{highlightParts(text, q).map((s, i) => (i % 2 ? <mark key={i} className="rounded-[3px] bg-brand/20 px-px text-foreground">{s}</mark> : s))}</>
}
