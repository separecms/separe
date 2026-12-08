// 0.54 (TES-443): a picker that is a popover from 640 px up and a bottom sheet below (phones: no popovers that run off
// the screen, big touch targets). The trigger is any element; it gets the open handler and aria-expanded.
import { useRef, useState, type ReactElement, type ReactNode } from 'react'
import { Slot } from 'radix-ui'
import { useMediaQuery } from '@/lib/hooks'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { cn } from '@/lib/utils'

export const usePhone = () => useMediaQuery('(max-width: 639px)')

export function Picker({ open, onOpenChange, trigger, title, description, children, className, align = 'start', returnFocus = true }: {
  open: boolean
  onOpenChange: (o: boolean) => void
  trigger: ReactElement
  /** The sheet's heading on phones (and the popover's accessible name). */
  title: string
  description?: string
  children: ReactNode
  className?: string
  align?: 'start' | 'end' | 'center'
  /** Focus the trigger again on close (false when a pick moves the focus elsewhere, e.g. to a new property). */
  returnFocus?: boolean
}) {
  const onCloseAutoFocus = returnFocus ? undefined : (e: Event) => e.preventDefault()
  const phone = usePhone()
  const triggerRef = useRef<HTMLElement>(null)
  // TES-523: a tap on the trigger opens a new sheet. The last one may still be closing (its exit animation): opened
  // again, it kept its outside-tap handler, which on touch screens waits for the click and closed the sheet in the same
  // tap (Add property did nothing right after a pick), and its overlay came back above the list. A new key replaces it.
  const [generation, setGeneration] = useState(0)
  // A tap on the trigger is never an outside tap.
  const onInteractOutside = (e: Event) => { if (e.target instanceof Node && triggerRef.current?.contains(e.target)) e.preventDefault() }
  if (phone) return (
    <>
      <Slot.Root ref={triggerRef} onClick={() => { if (!open) setGeneration((g) => g + 1); onOpenChange(true) }} aria-expanded={open} aria-haspopup="dialog">{trigger}</Slot.Root>
      <Sheet key={generation} open={open} onOpenChange={onOpenChange}>
        <SheetContent side="bottom" className="max-h-[85dvh] gap-0 rounded-t-xl p-0" onOpenAutoFocus={(e) => e.preventDefault()} onCloseAutoFocus={onCloseAutoFocus} onInteractOutside={onInteractOutside}>
          <SheetHeader className="border-b pb-3"><SheetTitle>{title}</SheetTitle><SheetDescription className={description ? undefined : 'sr-only'}>{description ?? title}</SheetDescription></SheetHeader>
          <div className="min-h-0 flex-1 overflow-y-auto pb-[env(safe-area-inset-bottom)]">{children}</div>
        </SheetContent>
      </Sheet>
    </>
  )
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent align={align} aria-label={title} className={cn('w-72 p-0', className)} onCloseAutoFocus={onCloseAutoFocus}>{children}</PopoverContent>
    </Popover>
  )
}
