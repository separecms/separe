// TES-415: the drag handle on the right edge of a resizable column (desk panes, 0.54 the pages sidebar). Pointer drag,
// ←/→ on the focused handle (16 px a step, Shift: 64 px), Home/End for the limits, double-click resets. An ARIA
// separator with its value and limits, so screen readers announce the width.
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react'
import { cn } from '@/lib/utils'

export function ResizeHandle({ label, value, limits, onChange, onResizing, reset, className, testId }: {
  label: string
  value: number
  limits: readonly [number, number]
  onChange: (v: number) => void
  onResizing?: (on: boolean) => void
  /** Width a double-click restores (default: the middle of the limits). */
  reset?: number
  className?: string
  testId?: string
}) {
  const clamp = (v: number) => Math.round(Math.min(limits[1], Math.max(limits[0], v)))
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    const start = e.clientX
    const el = e.currentTarget
    el.setPointerCapture(e.pointerId)
    onResizing?.(true)
    const move = (ev: PointerEvent) => onChange(clamp(value + ev.clientX - start))
    const up = () => { onResizing?.(false); el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up) }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
  }
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 64 : 16
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); onChange(clamp(value + (e.key === 'ArrowLeft' ? -step : step))) }
    else if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); onChange(e.key === 'Home' ? limits[0] : limits[1]) }
  }
  return (
    <div role="separator" aria-orientation="vertical" aria-label={`Resize ${label}`} aria-valuenow={value} aria-valuemin={limits[0]} aria-valuemax={limits[1]} tabIndex={0} data-testid={testId}
      onPointerDown={onPointerDown} onKeyDown={onKeyDown} onDoubleClick={() => onChange(clamp(reset ?? (limits[0] + limits[1]) / 2))}
      className={cn('absolute inset-y-0 right-0 z-10 w-2 cursor-col-resize touch-none outline-none after:absolute after:inset-y-0 after:right-0 after:w-px after:transition-colors hover:after:bg-ring focus-visible:after:w-0.5 focus-visible:after:bg-ring', className)} />
  )
}
