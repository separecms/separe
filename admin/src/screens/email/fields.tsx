// The small form parts of the email screens (a project's Settings › Email, Server admin › Email, Organization settings ›
// Email, the AI provider editors): a labelled field and a write-only credential input. Their own module, so the
// screens and the shared transport panels (TransportForm, TransportTest) import them without importing each other.
import type { ReactNode } from 'react'
import type { SecretState } from '@/lib/email'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { noAutofill } from '@/lib/autofill'

export const Field = ({ label, children, hint, className }: { label: string; children: ReactNode; hint?: ReactNode; className?: string }) => (
  <label className={cn('block min-w-0 space-y-1.5 text-sm', className)}><span className="text-muted-foreground">{label}</span>{children}{hint && <span className="block text-xs text-muted-foreground">{hint}</span>}</label>
)

/** A write-only credential: never shown; typing replaces it, Remove clears it. */
export function SecretInput({ name, label, state, value, onChange, disabled, hint }: { name: string; label: string; state?: SecretState; value: string | null | undefined; onChange: (v: string | null | undefined) => void; disabled?: boolean; hint?: ReactNode }) {
  const removing = value === null
  return (
    <Field label={label} hint={hint}>
      <div className="flex gap-2">
        <Input type="password" {...noAutofill(true)} name={name} disabled={disabled || removing} value={typeof value === 'string' ? value : ''} onChange={(e) => onChange(e.target.value || undefined)}
          placeholder={removing ? 'Will be removed on save' : state?.set ? `Saved${state.hint ? ` (${state.hint})` : ''}; type to replace` : 'Not set'} data-secret={name} />
        {state?.set && !disabled && (removing
          ? <Button type="button" variant="ghost" size="sm" onClick={() => onChange(undefined)}>Keep</Button>
          : <Button type="button" variant="ghost" size="sm" onClick={() => onChange(null)}>Remove</Button>)}
      </div>
    </Field>
  )
}
