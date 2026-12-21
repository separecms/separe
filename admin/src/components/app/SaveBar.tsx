// TES-674: the one Save and Reset row of a form that is saved by hand (settings pages, account cards, the asset
// details). It says when there are unsaved changes, keeps them from being lost by accident (useUnsavedChangesGuard:
// an in-app link asks in the Studio's dialog, closing the tab asks in the browser's) and saves on ⌘S / Ctrl+S.
//   variant "bar" (default): sticky at the bottom of the page, so Save stays in reach on a long form and on a phone.
//   variant "inline": the same controls in a card's footer or at the end of a short form (small buttons).
// Without `onSave` the Save button submits the form the bar sits in (so `required` and friends still apply).
import { useRef, type ComponentProps, type ReactNode } from 'react'
import { Loader2, RotateCcw, Save } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { useUnsavedChangesGuard } from '@/lib/unsaved-guard'
import { useShortcut } from '@/lib/hooks'
import { TONE_DOT } from '@/lib/tone'
import { modKey } from './common'

/** "Unsaved changes", said the same way wherever it is not a SaveBar's own (an editor's header, a toolbar): the dot and the words. */
export function UnsavedStatus({ children = 'Unsaved changes', className, ...rest }: ComponentProps<'span'>) {
  return (
    <span role="status" {...rest} className={cn('flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground', className)}>
      <span className={cn('size-1.5 shrink-0 rounded-full', TONE_DOT.warn)} aria-hidden /><span className="min-w-0">{children}</span>
    </span>
  )
}

export interface SaveBarProps {
  dirty: boolean
  saving?: boolean
  /** Saves. Left out: the Save button (and the shortcut) submits the enclosing form. */
  onSave?: () => void
  /** Drops the changes. Left out: no Reset button. */
  onReset?: () => void
  /** The Save button's text. */
  label?: string
  resetLabel?: string
  /** Replaces "Unsaved changes" while dirty (which fields changed, how many problems are left). */
  status?: ReactNode
  /** The form cannot be saved as it is (a validation problem): Save is off, the guard stays. */
  disabled?: boolean
  variant?: 'bar' | 'inline'
  /** The leave question, or false when the screen guards its changes itself. */
  guard?: boolean | string
  /** ⌘S / Ctrl+S saves while dirty. Off where a screen has several unrelated forms open at once. */
  shortcut?: boolean
  className?: string
  testId?: string
  saveTestId?: string
  resetTestId?: string
}

export function SaveBar({ dirty, saving = false, onSave, onReset, label = 'Save', resetLabel = 'Reset', status, disabled = false, variant = 'bar', guard = true, shortcut = true, className, testId, saveTestId, resetTestId }: SaveBarProps) {
  const ref = useRef<HTMLDivElement>(null)
  useUnsavedChangesGuard(dirty && guard !== false, typeof guard === 'string' ? guard : undefined)
  const can = dirty && !saving && !disabled
  const live = useRef({ can, onSave })
  live.current = { can, onSave }
  useShortcut('form.save', (e) => { // TES-786: the registry's ⌘S
    const el = ref.current
    // Under an open dialog the page is inert: the shortcut belongs to the dialog.
    if (!el || el.closest('[inert], [aria-hidden="true"]')) return
    e.preventDefault()
    if (!live.current.can) return
    if (live.current.onSave) live.current.onSave()
    else el.closest('form')?.requestSubmit()
  }, shortcut && dirty)
  const inline = variant === 'inline'
  const size = inline ? 'sm' : 'default'
  return (
    <div ref={ref} data-testid={testId} data-dirty={dirty || undefined}
      className={cn('flex min-w-0 flex-wrap items-center justify-end gap-2',
        inline ? 'flex-1' : 'sticky bottom-0 z-10 -mx-1 border-t bg-background/95 px-1 py-3 backdrop-blur', className)}>
      {/* Words say what is unsaved; anything else (a problem, a button) stands on its own, without the dot. */}
      {dirty && (status === undefined || typeof status === 'string'
        ? <UnsavedStatus className={cn('mr-auto', !inline && 'text-sm')}>{status}</UnsavedStatus>
        : <span className={cn('mr-auto min-w-0 text-muted-foreground', inline ? 'text-xs' : 'text-sm')} role="status">{status}</span>)}
      {dirty && onReset && <Button type="button" variant="ghost" size={size} onClick={onReset} disabled={saving} data-testid={resetTestId}><RotateCcw />{resetLabel}</Button>}
      <Button type={onSave ? 'button' : 'submit'} size={size} onClick={onSave} disabled={!can} data-testid={saveTestId} title={shortcut ? `${label} (${modKey === '⌘' ? '⌘S' : 'Ctrl+S'})` : undefined}>
        {saving ? <Loader2 className="animate-spin" /> : <Save />}{label}
      </Button>
    </div>
  )
}
