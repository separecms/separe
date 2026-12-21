// The way back in a toolbar or a pane's header: an arrow with its label as a tooltip, or the arrow with words. A page
// goes back with BackLink over its title (components/app/layout.tsx).
import type { ComponentProps, MouseEventHandler, ReactNode } from 'react'
import { Link, type To } from 'react-router'
import { ArrowLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

/**
 * `to` makes it a link, otherwise `onClick` does the step back. Without `children` it is an icon button named by `label`.
 * With them, `label` is only needed when the visible words are not enough; `tooltip` adds more (a shortcut).
 */
export function BackButton({ to, onClick, label, tooltip, children, ...rest }: Omit<ComponentProps<typeof Button>, 'onClick' | 'asChild' | 'size' | 'variant'> & {
  to?: To; onClick?: MouseEventHandler<HTMLElement>; label?: string; tooltip?: ReactNode
}) {
  const name = label ?? (children ? undefined : 'Back')
  const body = <><ArrowLeft />{children}</>
  const button = (
    <Button type={to === undefined ? 'button' : undefined} variant="ghost" size={children ? 'sm' : 'icon-sm'} aria-label={name} asChild={to !== undefined} onClick={to === undefined ? onClick : undefined} {...rest}>
      {to === undefined ? body : <Link to={to} onClick={onClick}>{body}</Link>}
    </Button>
  )
  const tip = tooltip ?? (children ? undefined : name)
  return tip ? <Tooltip><TooltipTrigger asChild>{button}</TooltipTrigger><TooltipContent>{tip}</TooltipContent></Tooltip> : button
}
