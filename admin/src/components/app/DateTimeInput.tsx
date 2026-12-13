// TES-821: the Studio's one date and time input. A date is typed or picked on the shadcn calendar, a time is typed;
// both show in the Studio's date format (lib/time.ts: the browser's order of day and month and its 12- or 24-hour
// clock), never as the browser's native mm/dd/yyyy controls. The values stay machine-readable: a day "YYYY-MM-DD", a
// time "HH:mm" (or "HH:mm:ss"), a date and time "YYYY-MM-DDTHH:mm" as wall-clock time, like the native inputs' values.
//
// Typing: the text is read while it is typed (ISO "2026-12-08", "Dec 8, 2026", "8 Dec 2026", numbers in the locale's
// order; "9:30", "930", "9:30 pm"), so a value is there without leaving the field; leaving it shows the value in the
// Studio's format again. Keys: ArrowDown or Alt+ArrowDown on a date opens the calendar (arrows move by day, Enter
// picks, Escape closes); ArrowUp and ArrowDown on a time step it by `step` minutes; Escape in a field restores the
// value it had when it got the focus.
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { CalendarDays } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Calendar } from '@/components/ui/calendar'
import { Input } from '@/components/ui/input'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { dateOnly, formatTimeOfDay, localYmd, parseDay, parseTime, ymdToLocal } from '@/lib/time'

export type DateTimeKind = 'date' | 'time' | 'datetime'

export interface DateTimeInputProps {
  /** date (default), time or datetime. */
  kind?: DateTimeKind
  /** date "YYYY-MM-DD", time "HH:mm" / "HH:mm:ss", datetime "YYYY-MM-DDTHH:mm" (wall-clock); '' or nothing for none. */
  value: string | null | undefined
  /** The new value in the same shape, '' when cleared. */
  onChange: (value: string) => void
  /** The id of the first field (the date, or the time), for a <Label htmlFor>. The time of a datetime gets `${id}-time`. */
  id?: string
  'aria-label'?: string
  'aria-describedby'?: string
  'aria-invalid'?: boolean
  /** The time field's label in a datetime ("Time" by default). */
  timeLabel?: string
  /** The earliest and latest day ("YYYY-MM-DD"). */
  min?: string
  max?: string
  /** A time with seconds. */
  seconds?: boolean
  /** Minutes ArrowUp and ArrowDown move a time by (15 by default). */
  step?: number
  /** The time a datetime takes when only its day is picked ("00:00" by default). */
  defaultTime?: string
  disabled?: boolean
  readOnly?: boolean
  required?: boolean
  autoFocus?: boolean
  /** Borderless, for property rows (fields/properties). */
  quiet?: boolean
  /** The wrapper. */
  className?: string
  /** Each text field (height, text size). */
  inputClassName?: string
  /** The date field's box (its width; w-40 by default). */
  dateClassName?: string
  /** The time field (its width; w-28 by default). */
  timeClassName?: string
  /** On the first field. */
  'data-testid'?: string
  onKeyDown?: (e: KeyboardEvent<HTMLInputElement>) => void
  onBlur?: () => void
}

const QUIET_INPUT = 'h-8 border-0 bg-transparent px-2 shadow-none hover:bg-accent/60 focus-visible:bg-background focus-visible:ring-2 dark:bg-transparent'
const TIME_HINT = formatTimeOfDay('09:00')
const TIME_HINT_SECONDS = formatTimeOfDay('09:00:00')
const DATE_HINT = dateOnly('2026-12-31')

export function DateTimeInput(p: DateTimeInputProps) {
  const kind = p.kind ?? 'date'
  const value = p.value ?? ''
  const day = kind === 'time' ? '' : value.slice(0, 10)
  const time = kind === 'time' ? value : kind === 'datetime' ? value.slice(11, p.seconds ? 19 : 16) : ''
  const join = (d: string, t: string) => (kind === 'datetime' ? (d ? `${d}T${t || p.defaultTime || (p.seconds ? '00:00:00' : '00:00')}` : '') : d)
  const auto = useId()
  const id = p.id ?? auto
  if (kind === 'time') return <TimeField {...p} id={id} value={time} onChange={p.onChange} label={p['aria-label']} testId={p['data-testid']} className={p.className} />
  return (
    <div className={cn('flex min-w-0 items-center gap-1.5', p.className)}>
      <DayField {...p} id={id} value={day} label={p['aria-label']} testId={p['data-testid']}
        onChange={(d) => p.onChange(join(d, time))} onDateTime={kind === 'datetime' ? (d, t) => p.onChange(`${d}T${t}`) : undefined} />
      {kind === 'datetime' && <TimeField {...p} id={`${id}-time`} value={time} label={p.timeLabel ?? 'Time'} testId={p['data-testid'] ? `${p['data-testid']}-time` : undefined}
        onChange={(t) => { if (day) p.onChange(t ? `${day}T${t}` : join(day, '')) }} disabled={p.disabled || (!day && !p.readOnly)} className={undefined} />}
    </div>
  )
}

interface FieldProps extends DateTimeInputProps { id: string; value: string; onChange: (v: string) => void; label?: string; testId?: string }

/** The text field's own state: the typed text while it has the focus, the formatted value otherwise. */
function useTyped(value: string, show: (v: string) => string) {
  const [text, setText] = useState(() => show(value))
  const [focused, setFocused] = useState(false)
  const start = useRef(value)
  useEffect(() => { if (!focused) setText(show(value)) }, [value, focused]) // eslint-disable-line react-hooks/exhaustive-deps
  return { text, setText, focused, setFocused, start }
}

function DayField(p: FieldProps & { onDateTime?: (day: string, time: string) => void }) {
  const t = useTyped(p.value, (v) => dateOnly(v))
  const [open, setOpen] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => { if (p.autoFocus) input.current?.focus() }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const inRange = (d: string) => (!p.min || d >= p.min.slice(0, 10)) && (!p.max || d <= p.max.slice(0, 10))
  const read = (text: string): string | null => { const d = parseDay(text); return d && inRange(d) ? d : null }
  const bad = t.focused && t.text.trim() !== '' && read(t.text) === null && !/^\d{4}-\d{2}-\d{2}[T ]\d{1,2}:\d{2}/.test(t.text.trim())
  const editable = !p.disabled && !p.readOnly
  const pick = (d: Date | undefined) => {
    if (!d) return
    const v = localYmd(d)
    if (!inRange(v)) return
    p.onChange(v)
    t.setText(dateOnly(v))
    setOpen(false)
    input.current?.focus()
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <div className={cn('relative min-w-0', p.quiet ? 'w-auto' : 'w-40', p.dateClassName)}>
          <Input ref={input} id={p.id} type="text" inputMode="text" autoComplete="off" spellCheck={false} value={t.text} placeholder={p.quiet ? 'Empty' : DATE_HINT}
            aria-label={p.label} aria-describedby={p['aria-describedby']} aria-invalid={bad || p['aria-invalid'] || undefined} aria-haspopup="dialog" aria-expanded={open}
            disabled={p.disabled} readOnly={p.readOnly} required={p.required} data-testid={p.testId}
            className={cn('pr-8 tabular-nums', p.quiet && QUIET_INPUT, p.inputClassName)}
            onFocus={() => { t.setFocused(true); t.start.current = p.value }}
            onBlur={() => { t.setFocused(false); p.onBlur?.() }}
            onChange={(e) => {
              const text = e.target.value
              t.setText(text)
              if (!text.trim()) return p.onChange('')
              const both = /^(\d{4}-\d{2}-\d{2})[T ](\d{1,2}:\d{2}(?::\d{2})?)/.exec(text.trim())
              if (both && p.onDateTime) { const d = read(both[1]), tm = parseTime(both[2], p.seconds); if (d && tm) p.onDateTime(d, tm); return }
              const d = read(text)
              if (d) p.onChange(d)
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'ArrowDown' && editable) { e.preventDefault(); setOpen(true); return }
              if (e.key === 'Escape' && t.start.current !== p.value && !open) { e.preventDefault(); e.stopPropagation(); p.onChange(t.start.current); t.setText(dateOnly(t.start.current)) }
              p.onKeyDown?.(e)
            }} />
          {editable && (
            <button type="button" tabIndex={-1} aria-label={`Choose ${p.label ? p.label.toLowerCase() : 'a date'} on a calendar`} title="Calendar"
              onClick={() => setOpen((o) => !o)} data-testid={p.testId ? `${p.testId}-calendar` : undefined}
              className="absolute top-1/2 right-1 flex size-6 -translate-y-1/2 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none">
              <CalendarDays className="size-3.5" aria-hidden />
            </button>
          )}
        </div>
      </PopoverAnchor>
      <PopoverContent align="start" className="w-auto p-0" onOpenAutoFocus={(e) => e.preventDefault()} onCloseAutoFocus={(e) => { e.preventDefault(); input.current?.focus() }}>
        <Calendar mode="single" autoFocus captionLayout="dropdown" selected={ymdToLocal(p.value)} defaultMonth={ymdToLocal(p.value) ?? ymdToLocal(p.max && p.max < localYmd(new Date()) ? p.max : p.min && p.min > localYmd(new Date()) ? p.min : undefined)}
          startMonth={new Date(1900, 0)} endMonth={new Date(2100, 11)}
          disabled={[...(p.min ? [{ before: ymdToLocal(p.min)! }] : []), ...(p.max ? [{ after: ymdToLocal(p.max)! }] : [])]}
          onSelect={pick} />
      </PopoverContent>
    </Popover>
  )
}

function TimeField(p: FieldProps) {
  const t = useTyped(p.value, (v) => formatTimeOfDay(v))
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => { if (p.autoFocus && p.kind === 'time') input.current?.focus() }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const bad = t.focused && t.text.trim() !== '' && parseTime(t.text, p.seconds) === null
  const stepBy = (dir: 1 | -1) => {
    const cur = parseTime(t.text, p.seconds) ?? p.value
    const [h, m, s] = (cur || '00:00').split(':').map(Number)
    const step = p.step ?? 15
    const total = ((((h * 60 + m) + dir * step) % 1440) + 1440) % 1440
    const snapped = dir > 0 ? total - (total % step) : total + ((step - (total % step)) % step)
    const mins = snapped % 1440
    const v = `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}${p.seconds ? `:${String(s || 0).padStart(2, '0')}` : ''}`
    p.onChange(v)
    t.setText(formatTimeOfDay(v))
  }
  return (
    <Input ref={input} id={p.id} type="text" inputMode="text" autoComplete="off" spellCheck={false} value={t.text} placeholder={p.quiet ? 'Empty' : p.seconds ? TIME_HINT_SECONDS : TIME_HINT}
      aria-label={p.label} aria-describedby={p['aria-describedby']} aria-invalid={bad || p['aria-invalid'] || undefined}
      disabled={p.disabled} readOnly={p.readOnly} required={p.required} data-testid={p.testId}
      className={cn('w-28 tabular-nums', p.quiet && QUIET_INPUT, p.inputClassName, p.timeClassName, p.className)}
      onFocus={() => { t.setFocused(true); t.start.current = p.value }}
      onBlur={() => { t.setFocused(false); p.onBlur?.() }}
      onChange={(e) => {
        const text = e.target.value
        t.setText(text)
        if (!text.trim()) return p.onChange('')
        const v = parseTime(text, p.seconds)
        if (v) p.onChange(v)
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return
        if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !p.readOnly && !p.disabled) { e.preventDefault(); stepBy(e.key === 'ArrowUp' ? 1 : -1); return }
        if (e.key === 'Escape' && t.start.current !== p.value) { e.preventDefault(); e.stopPropagation(); p.onChange(t.start.current); t.setText(formatTimeOfDay(t.start.current)) }
        p.onKeyDown?.(e)
      }} />
  )
}
