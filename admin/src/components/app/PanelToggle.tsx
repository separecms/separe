// The button that hides and shows a side panel (the app sidebar, a Content pane, the pages sidebar, the editor's
// sidebar): one icon, one look, `aria-expanded`, and its name as the tooltip.
import type { ComponentProps, ReactNode } from 'react'
import { PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

export function PanelToggle({ open, side = 'left', label, tooltip = label, tooltipSide, text, className, children, ...rest }: Omit<ComponentProps<typeof Button>, 'aria-label' | 'aria-expanded' | 'asChild' | 'size' | 'variant'> & {
  /** The panel is shown: the button hides it. */ open: boolean
  /** The edge the panel sits on. */ side?: 'left' | 'right'
  /** What a click does ("Collapse sidebar"): the accessible name and the tooltip. */ label: string
  tooltip?: ReactNode; tooltipSide?: ComponentProps<typeof TooltipContent>['side']
  /** Visible words beside the icon. */ text?: ReactNode
}) {
  const Icon = side === 'right' ? (open ? PanelRightClose : PanelRightOpen) : open ? PanelLeftClose : PanelLeftOpen
  return (
    <Tooltip><TooltipTrigger asChild>
      <Button type="button" variant="ghost" size={text ? 'sm' : 'icon-sm'} aria-label={label} aria-expanded={open} {...rest}
        className={cn('shrink-0 text-muted-foreground', text && 'gap-1.5 px-2 hover:text-foreground', className)}>
        <Icon />{text}{children}
      </Button>
    </TooltipTrigger><TooltipContent side={tooltipSide}>{tooltip}</TooltipContent></Tooltip>
  )
}
