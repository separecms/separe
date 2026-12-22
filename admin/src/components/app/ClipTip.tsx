// TES-950: the full text of something that is cut with an ellipsis, on hover and on keyboard focus, and only when it is
// cut. ClipText is one line of text; ClipTip wraps an element (a list row) whose `data-clip` parts may be cut.
import { useRef, useState, type ComponentProps, type ReactElement, type ReactNode } from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

const cut = (el: HTMLElement) => [el, ...el.querySelectorAll<HTMLElement>('[data-clip]')].some((x) => x.scrollWidth > x.clientWidth + 1)

export function ClipTip({ content, side = 'bottom', children }: { content: ReactNode; side?: ComponentProps<typeof TooltipContent>['side']; children: ReactElement }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLElement>(null)
  return (
    <Tooltip open={open} onOpenChange={(o) => setOpen(o && !!ref.current && cut(ref.current))}>
      <TooltipTrigger asChild ref={ref as never}>{children}</TooltipTrigger>
      <TooltipContent side={side} align="start" className="max-w-2xs [overflow-wrap:anywhere]">{content}</TooltipContent>
    </Tooltip>
  )
}

/** One line of text that ends in an ellipsis when it does not fit. It takes the focus, so the keyboard reaches the rest. */
export function ClipText({ children, className, ...rest }: Omit<ComponentProps<'span'>, 'children'> & { children: string }) {
  return (
    <ClipTip content={children}>
      <span tabIndex={0} className={cn('block min-w-0 truncate rounded-sm focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none', className)} {...rest}>{children}</span>
    </ClipTip>
  )
}
