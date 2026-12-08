// TES-684: the padlock of a locked document type (the type_locks module), next to the type wherever types are listed for
// navigation (Content's structure, the document list header, the Schema list). A keyhole padlock, so it reads apart
// from the privacy mark, a crossed-out eye (components/app/Private.tsx). Like that one: a tooltip keyboard users reach when it stands
// alone, and decorative (`inline`) inside a link, button or menu item, whose accessible name it then extends.
import { LockKeyhole } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useOptionalProject } from '@/lib/project'
import { lockSourceText, unlockEndsAt, untilText } from '@/lib/type-locks'
import { cn } from '@/lib/utils'

export const LOCK_HINT = 'Locked: documents of this type are read-only'

/** The padlock of `type` while it is locked (nothing otherwise, also while the module is off). */
export function TypeLockIcon({ type, inline, className }: { type: string | undefined; inline?: boolean; className?: string }) {
  const p = useOptionalProject()
  if (!p || !type || !p.typeLocked(type)) return null
  const l = p.typeLock(type)
  const hint = l ? `${LOCK_HINT}. ${lockSourceText(l)}` : LOCK_HINT
  const icon = <LockKeyhole className="size-3.5" aria-hidden />
  const cls = cn('inline-flex size-3.5 shrink-0 items-center justify-center text-amber-700 dark:text-amber-400', className)
  // TES-748: the Studio's tooltip on hover (a native title shows too late to be noticed); still no focus stop.
  if (inline) return (
    <Tooltip>
      <TooltipTrigger asChild><span className={cls} data-testid="type-lock-icon" data-type={type}>{icon}<span className="sr-only">(locked)</span></span></TooltipTrigger>
      <TooltipContent className="max-w-64">{hint}</TooltipContent>
    </Tooltip>
  )
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span role="img" tabIndex={0} aria-label={hint} data-testid="type-lock-icon" data-type={type}
          className={cn(cls, 'rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/60')}>{icon}</span>
      </TooltipTrigger>
      <TooltipContent className="max-w-64">{hint}</TooltipContent>
    </Tooltip>
  )
}

/** "Unlocked until 15:00" while a temporary unlock runs (a small muted label), else nothing. */
export function TemporaryUnlockLabel({ type, className }: { type: string; className?: string }) {
  const p = useOptionalProject()
  const until = p ? unlockEndsAt(p.typeLock(type)) : null
  if (!until) return null
  return <span className={cn('text-xs text-muted-foreground', className)} data-testid="type-unlocked-until">Unlocked until {untilText(until)}</span>
}
