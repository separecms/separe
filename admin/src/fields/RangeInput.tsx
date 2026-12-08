// L2 (TES-181): range = slider + number box (min, max, step, prepend, append). Keyboard: arrows, PageUp/Down, Home/End.
import { fieldTitle } from '@/lib/schema'
import { useEffect, useState } from 'react'
import { opt } from '@/lib/fieldtypes'
import { Slider } from '@/components/ui/slider'
import { Button } from '@/components/ui/button'
import { AffixInput } from './primitives'
import type { WidgetProps } from './context'

export function RangeInput({ field, value, onChange, id, readOnly }: WidgetProps<number>) {
  const min = Number(opt(field, 'min') ?? 0)
  const max = Number(opt(field, 'max') ?? 100)
  const step = Number(opt(field, 'step') ?? 1) || 1
  const [text, setText] = useState(value === undefined ? '' : String(value))
  useEffect(() => { if (Number(text) !== value) setText(value === undefined ? '' : String(value)) }, [value])
  const clamp = (n: number) => Math.min(max, Math.max(min, n))
  const decimals = (String(step).split('.')[1] ?? '').length
  const snap = (n: number) => Number(clamp(Math.round((n - min) / step) * step + min).toFixed(decimals))
  const label = fieldTitle(field)
  const pre = opt<string>(field, 'prepend')
  const post = opt<string>(field, 'append')
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <div className="flex min-w-48 flex-1 items-center gap-3">
        <span className="text-xs tabular-nums text-muted-foreground" aria-hidden>{min}</span>
        <Slider min={min} max={max} step={step} disabled={readOnly} thumbLabel={label} value={[value ?? min]} className={value === undefined ? 'opacity-60' : ''}
          onValueChange={([n]) => { onChange(n); setText(String(n)) }} />
        <span className="text-xs tabular-nums text-muted-foreground" aria-hidden>{max}</span>
      </div>
      <AffixInput id={id} type="number" inputMode="decimal" min={min} max={max} step={step} className="w-32 tabular-nums" value={text} readOnly={readOnly} prepend={pre} append={post} aria-label={`${label} value`}
        onChange={(e) => { setText(e.target.value); const n = e.target.valueAsNumber; onChange(e.target.value === '' || Number.isNaN(n) ? undefined : n) }}
        onBlur={() => { if (value !== undefined && snap(value) !== value) { onChange(snap(value)); setText(String(snap(value))) } }} />
      {value !== undefined && !readOnly && <Button type="button" variant="ghost" size="xs" className="text-muted-foreground" onClick={() => onChange(undefined)}>Clear</Button>}
    </div>
  )
}
