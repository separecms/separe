// 0.54 (TES-443): shared pieces of the inputs' compact presentation (`variant="property"`, see WidgetProps): the quiet
// look (text until hovered or focused, Notion style), Enter to commit and Escape to restore, focus on mount, the small
// clear button and the picker trigger.
import { useEffect, useRef, type ComponentProps, type KeyboardEvent, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { optionTone } from './model'

/** The resting look of every compact input: text-like, a quiet hover, a ring on focus, a red ring when invalid. */
export const QUIET = 'min-h-8 w-full min-w-0 rounded-md border-0 bg-transparent px-2 py-1 text-sm shadow-none outline-none transition-colors placeholder:text-muted-foreground/60 hover:bg-accent/60 focus-visible:bg-background focus-visible:ring-2 focus-visible:ring-ring/50 read-only:hover:bg-transparent aria-invalid:ring-2 aria-invalid:ring-destructive/40 dark:bg-transparent'

/**
 * Enter commits (blurs the input), Escape restores the value it had when it got the focus. In long text Shift+Enter is
 * a new line. Escape does not reach the editor (it would close a sheet or writing mode).
 */
export function useCommitKeys(value: unknown, onChange: (v: any) => void, multiline = false) {
  const start = useRef<unknown>(value)
  return {
    onFocus: () => { start.current = value },
    onKeyDown: (e: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (e.nativeEvent.isComposing) return
      if (e.key === 'Enter' && !(multiline && e.shiftKey)) { e.preventDefault(); e.currentTarget.blur() }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (start.current !== value) onChange(start.current); e.currentTarget.blur() }
    },
  }
}

/**
 * A ref that focuses its element once on mount when `autoFocus` is set. TES-724: not when the element had the focus
 * already. On a busy machine the frame came after the person (the mobile e2e test) had focused the input, typed and
 * pressed Enter, and pulled the focus back into the input they had left.
 */
export function useAutoFocusRef<T extends HTMLElement>(autoFocus: boolean | undefined) {
  const ref = useRef<T>(null)
  useEffect(() => {
    const el = ref.current
    if (!autoFocus || !el) return
    let focused = document.activeElement === el
    const onFocus = () => { focused = true }
    el.addEventListener('focus', onFocus)
    const frame = requestAnimationFrame(() => { el.removeEventListener('focus', onFocus); if (!focused) el.focus() })
    return () => { cancelAnimationFrame(frame); el.removeEventListener('focus', onFocus) }
  }, [autoFocus])
  return ref
}

/** A small action next to a compact input, shown on hover of its row (always on touch screens). */
export function RowAction({ label, onClick, children, className }: { label: string; onClick: () => void; children?: ReactNode; className?: string }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick}
      className={cn('ml-0.5 flex size-7 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity group-hover/row:opacity-100 group-hover/quiet:opacity-100 hover:bg-accent hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none [@media(hover:none)]:opacity-100', className)}>
      {children ?? <X className="size-3.5" />}
    </button>
  )
}

/** The trigger of a compact picker: the value as pills or chips, "Empty" without one. */
export function PickerButton({ invalid, className, children, ...rest }: ComponentProps<'button'> & { invalid?: boolean }) {
  return (
    <button type="button" aria-invalid={invalid || undefined} {...rest} className={cn(QUIET, 'flex flex-wrap items-center gap-1 text-left disabled:pointer-events-none', className)}>{children}</button>
  )
}

export const EmptyText = ({ children = 'Empty' }: { children?: ReactNode }) => <span className="text-muted-foreground/60">{children}</span>

const TONES = [
  'bg-slate-100 text-slate-800 dark:bg-slate-800 dark:text-slate-100',
  'bg-amber-100 text-amber-900 dark:bg-amber-900/50 dark:text-amber-100',
  'bg-emerald-100 text-emerald-900 dark:bg-emerald-900/50 dark:text-emerald-100',
  'bg-sky-100 text-sky-900 dark:bg-sky-900/50 dark:text-sky-100',
  'bg-violet-100 text-violet-900 dark:bg-violet-900/50 dark:text-violet-100',
  'bg-rose-100 text-rose-900 dark:bg-rose-900/50 dark:text-rose-100',
  'bg-orange-100 text-orange-900 dark:bg-orange-900/50 dark:text-orange-100',
  'bg-teal-100 text-teal-900 dark:bg-teal-900/50 dark:text-teal-100',
]

/** A faint wash of an option's colour, for the board column of that option (the same order as TONES). */
const WASHES = ['bg-slate-500/8', 'bg-amber-500/8', 'bg-emerald-500/8', 'bg-sky-500/8', 'bg-violet-500/8', 'bg-rose-500/8', 'bg-orange-500/8', 'bg-teal-500/8']
export const optionWash = (value: unknown) => WASHES[optionTone(value)]

/** A select option as a soft coloured pill (the same value has the same colour everywhere). */
export function OptionPill({ value, title, className, children }: { value: unknown; title?: string; className?: string; children?: ReactNode }) {
  return (
    <span data-testid="option-pill" className={cn('inline-flex h-6 max-w-full min-w-0 items-center gap-1 rounded-md px-2 text-[13px] leading-none', TONES[optionTone(value)], className)}>
      <span className="truncate">{title ?? String(value)}</span>{children}
    </span>
  )
}

/** A neutral chip (tags, people). */
export function Chip({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cn('inline-flex h-6 max-w-full min-w-0 items-center gap-1 rounded-md bg-muted px-2 text-[13px] leading-none text-foreground', className)}>{children}</span>
}

