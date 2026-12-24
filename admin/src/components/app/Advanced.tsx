// TES-944: rare options of a form, folded away under "Advanced". `inUse`: the thing on screen already uses one of them,
// so the section starts open and nothing that has an effect is hidden; `force` keeps it open while something in it
// needs a fix; an address that names something in it (#<id>) opens it. The content stays mounted: a value typed there survives a fold.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { useHashInside } from '@/lib/hash-target'
import { cn } from '@/lib/utils'

export function Advanced({ inUse = false, force = false, title = 'Advanced', hint, card = false, children, className, testId = 'advanced' }: {
  inUse?: boolean; force?: boolean; title?: string
  /** What is inside, in a few words, next to the title. */
  hint?: string
  /** It stands among cards, not inside one: their background and inner padding. */
  card?: boolean
  children: ReactNode; className?: string; testId?: string
}) {
  const [wanted, setWanted] = useState(inUse)
  useEffect(() => { if (inUse) setWanted(true) }, [inUse])
  const root = useRef<HTMLDivElement>(null)
  const named = useHashInside(root)
  useEffect(() => { if (named) setWanted(true) }, [named])
  const open = wanted || force
  return (
    // The browser refuses to submit a form with an invalid control: open, so it can show which one.
    <Collapsible ref={root} open={open} onOpenChange={setWanted} onInvalidCapture={() => setWanted(true)} className={cn('rounded-xl border', card && 'bg-card', className)} data-testid={testId} data-open={open || undefined}>
      <CollapsibleTrigger className={cn('flex w-full items-center gap-2 rounded-xl py-3 text-left outline-none hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring/50', card ? 'px-5' : 'px-4')} data-testid={`${testId}-toggle`}>
        <ChevronRight className={cn('size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none', open && 'rotate-90')} aria-hidden />
        <span className="shrink-0 text-sm font-medium">{title}</span>
        {hint && <span className="min-w-0 truncate text-xs text-muted-foreground">{hint}</span>}
      </CollapsibleTrigger>
      <CollapsibleContent forceMount hidden={!open}><div className={cn('grid gap-6 border-t', card ? 'p-5' : 'p-4')}>{children}</div></CollapsibleContent>
    </Collapsible>
  )
}
