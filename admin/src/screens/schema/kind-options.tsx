// The kinds of document type as cards to pick from (KIND_INFO: title, description, icon, example), shared by the Add
// document type wizard's Kind step and the type builder's Kind section (TES-686). A kind that cannot be reached is shown
// disabled with its reason.
import { KIND_INFO, TYPE_KINDS, type TypeKind } from '@separecms/schema-builder'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { structureIcon } from '@/components/structure/icons'
import { cn } from '@/lib/utils'

export function KindOptions({ value, onChange, unavailable = {}, idPrefix = 'kind', className, testId }: {
  value: TypeKind
  onChange: (kind: TypeKind) => void
  /** Kinds that cannot be picked, with the reason shown under them. */
  unavailable?: Partial<Record<TypeKind, string>>
  idPrefix?: string
  className?: string
  testId?: string
}) {
  return (
    <RadioGroup value={value} onValueChange={(v) => onChange(v as TypeKind)} className={cn('grid gap-2 sm:grid-cols-2', className)} aria-label="Kind of type" data-testid={testId}>
      {TYPE_KINDS.map((k) => {
        const I = structureIcon(KIND_INFO[k].icon)
        const why = unavailable[k]
        return (
          <Label key={k} htmlFor={`${idPrefix}-${k}`} data-kind={k} data-unavailable={why ? true : undefined}
            className={cn('flex items-start gap-3 rounded-lg border p-3 font-normal transition-colors', why ? 'cursor-not-allowed opacity-70' : 'cursor-pointer hover:bg-accent/40', value === k && 'border-primary bg-accent/40 ring-1 ring-primary')}>
            <RadioGroupItem id={`${idPrefix}-${k}`} value={k} disabled={!!why} className="mt-1" aria-describedby={why ? `${idPrefix}-${k}-why` : undefined} />
            <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground" aria-hidden><I className="size-4" /></span>
            <span className="min-w-0 space-y-0.5">
              <span className="block text-sm font-medium">{KIND_INFO[k].title}</span>
              <span className="block text-xs text-muted-foreground">{KIND_INFO[k].description}</span>
              {why ? <span id={`${idPrefix}-${k}-why`} className="block text-xs text-muted-foreground/80">{why}</span> : <span className="block text-xs text-muted-foreground/80">{KIND_INFO[k].example}</span>}
            </span>
          </Label>
        )
      })}
    </RadioGroup>
  )
}
