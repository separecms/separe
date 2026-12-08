// The search box of lists, pickers and toolbars: an Input with the search icon at its start. Behaviour (debounce,
// Escape to clear, the "/" shortcut) stays with the screen; the filter bar's debounced box is filter-bar's SearchInput.
import type { ComponentProps, ReactNode } from 'react'
import { Search } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'

/**
 * `className` sizes the wrapper (width, flex basis); `inputClassName` goes to the Input (height, right padding for
 * `children`, which sit after the Input: a clear button, a shortcut hint). Every other prop is the Input's.
 */
export function SearchField({ className, inputClassName, children, ...props }: Omit<ComponentProps<typeof Input>, 'className'> & {
  className?: string; inputClassName?: string; children?: ReactNode
}) {
  return (
    <div className={cn('relative', className)}>
      <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
      <Input {...props} className={cn('pl-8', inputClassName)} />
      {children}
    </div>
  )
}
