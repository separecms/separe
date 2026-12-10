// 2026-12-10: the minimized assistant's small parts in the main chunk: the unread badge (one component for the floating
// pill, the docked button and the top bar's Ask button) and the docked button of the editor's bottom bar, next to
// Publish. The bar registers itself (assistantDockStore), so the floating pill never covers it and a docked assistant
// knows where to sit; without a bar on screen the docked assistant is the top bar's Ask button.
import { useEffect, useRef, useState } from 'react'
import { Loader2, Sparkles } from 'lucide-react'
import { useProject } from '@/lib/project'
import { assistantDockStore, assistantLabel, assistantStore, openAssistant, useAssistantStatus } from '@/lib/assistant'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

/** The number of unread replies, on the corner of the button it belongs to (which carries the count in its label). It
 *  pulses once when the number changes (keyed by it), not with reduced motion. Nothing at zero. */
export function CountBadge({ count, className }: { count: number; className?: string }) {
  if (count <= 0) return null
  return (
    <span key={count} data-count-badge aria-hidden data-testid="assistant-unread"
      className={cn('pointer-events-none absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-brand px-1 text-[10px] leading-none font-semibold text-brand-foreground tabular-nums ring-2 ring-background', className)}>
      {count > 9 ? '9+' : count}
    </span>
  )
}

/** The icon of a minimized assistant: a spinner while it answers. */
export function AssistantIcon({ running, className }: { running: boolean; className?: string }) {
  return running ? <Loader2 className={cn('animate-spin text-brand', className)} aria-hidden /> : <Sparkles className={cn('text-brand', className)} aria-hidden />
}

/** In the editor's bottom bar, before Publish: registers the bar, and shows the docked assistant in the last bar on
 *  screen (desk panes can show several editors). */
export function AssistantDockButton() {
  const p = useProject()
  const status = useAssistantStatus(p.pid, p.ds)
  const s = assistantStore.use()
  const bars = assistantDockStore.use()
  const anchor = useRef<HTMLSpanElement>(null)
  const [bar, setBar] = useState<HTMLElement | null>(null)
  useEffect(() => {
    const el = anchor.current?.closest('footer') ?? null
    if (!el) return
    setBar(el)
    assistantDockStore.set((l) => [...l, el])
    return () => assistantDockStore.set((l) => l.filter((x) => x !== el))
  }, [])
  const here = !!status.data?.available && s.open && s.minimized && s.docked && !!bar && bars.at(-1) === bar
  return (
    <span ref={anchor} className="contents">
      {here && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon-sm" className="relative mr-2" aria-label={assistantLabel(`Open ${status.data!.name}`, s.unread, s.running)} onClick={() => openAssistant()} data-testid="assistant-docked" data-assistant-target>
              <AssistantIcon running={s.running} />
              <CountBadge count={s.unread} />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{status.data!.name}{s.unread ? ` · ${s.unread} unread` : ''}</TooltipContent>
        </Tooltip>
      )}
    </span>
  )
}
