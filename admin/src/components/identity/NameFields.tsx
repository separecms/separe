// The name in parts, like WordPress's user edit: First name, Middle name (optional), Last name,
// Nickname, and "Display name publicly as" picked from the combinations the parts make. Used by Account › Profile,
// Server admin › Users › a user, and the member page's Quick edit (without the middle name, which it keeps).
import { useEffect, type ReactNode } from 'react'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ApiError } from '@/lib/api'
import { NAME_PART_MAX, nameOptions, type NameDisplay, type NameDraft } from '@/lib/names'
import { cn } from '@/lib/utils'

/** The field a 422 invalid_name points at, with its message and hint. */
export function nameErrorOf(e: unknown): { field: string; message: string } | null {
  if (!(e instanceof ApiError) || e.code !== 'invalid_name') return null
  const field = typeof e.details?.field === 'string' ? e.details.field as string : 'firstName'
  return { field, message: [e.message, e.hint].filter(Boolean).join('. ') }
}

const PARTS = [
  { key: 'firstName', label: 'First name', auto: 'given-name' },
  { key: 'middleName', label: 'Middle name', auto: 'additional-name', optional: true },
  { key: 'lastName', label: 'Last name', auto: 'family-name' },
  { key: 'nickname', label: 'Nickname', auto: 'nickname' },
] as const

export function NameFields({ id, value, onChange, readOnly, withMiddle = true, suggested, error, className, suggestAction }: {
  id: string; value: NameDraft; onChange: (v: NameDraft) => void; readOnly?: boolean
  /** Quick edit leaves the middle name out (and keeps the stored one). */ withMiddle?: boolean
  /** The parts are a suggestion split from a single name: saved only with the form. */ suggested?: boolean
  error?: { field: string; message: string } | null; className?: string
  /** Next to the suggestion note: a way to store the suggested parts as they are. */ suggestAction?: ReactNode
}) {
  const options = nameOptions(value)
  const chosen = options.find((o) => o.display === value.display)
  // A style the parts no longer make falls back to the first combination (the server would refuse it).
  useEffect(() => {
    if (readOnly) return
    if (!chosen && options.length) onChange({ ...value, display: options[0].display })
  }, [options.map((o) => o.display).join(), chosen?.display]) // eslint-disable-line react-hooks/exhaustive-deps
  const err = (field: string) => error?.field === field ? <p role="alert" className="text-xs text-destructive">{error.message}</p> : null
  return (
    <div className={cn('space-y-4', className)} data-testid="name-fields">
      {suggested && !readOnly && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-dashed px-3 py-2" data-testid="name-suggested">
          <p className="min-w-0 flex-1 text-xs text-muted-foreground">The parts are a suggestion split from the name. Check them: nothing is stored until you save.</p>
          {suggestAction}
        </div>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        {PARTS.filter((p) => withMiddle || p.key !== 'middleName').map((p) => (
          <div key={p.key} className="min-w-0 space-y-2">
            <Label htmlFor={`${id}-${p.key}`}>{p.label}{'optional' in p && <span className="font-normal text-muted-foreground"> (optional)</span>}</Label>
            <Input id={`${id}-${p.key}`} value={value[p.key]} onChange={(e) => onChange({ ...value, [p.key]: e.target.value })} maxLength={NAME_PART_MAX} autoComplete={p.auto} readOnly={readOnly}
              aria-invalid={error?.field === p.key || undefined} data-testid={`name-${p.key}`} />
            {err(p.key)}
          </div>
        ))}
        <div className="min-w-0 space-y-2 sm:col-span-2">
          <Label htmlFor={`${id}-display`}>Display name publicly as</Label>
          <Select value={chosen?.display ?? ''} onValueChange={(v) => onChange({ ...value, display: v as NameDisplay })} disabled={readOnly || !options.length}>
            <SelectTrigger id={`${id}-display`} className="w-full sm:max-w-sm" aria-invalid={error?.field === 'display' || undefined} data-testid="name-display">
              <SelectValue placeholder="Fill in a first name, last name or nickname">{chosen ? <span className="truncate">{chosen.name}</span> : undefined}</SelectValue>
            </SelectTrigger>
            <SelectContent>{options.map((o) => <SelectItem key={o.display} value={o.display}><span className="whitespace-nowrap">{o.name}</span></SelectItem>)}</SelectContent>
          </Select>
          {err('display') ?? err('names') ?? <p className="text-xs text-muted-foreground">The name everyone sees: in the Studio, in the activity log and on profiles.</p>}
        </div>
      </div>
    </div>
  )
}
