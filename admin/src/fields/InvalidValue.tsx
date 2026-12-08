// TES-514: a field whose stored value does not fit the schema (as Sanity's "Invalid property value"). A value of the
// wrong type takes the place of the input, which could not show it: the notice says what is stored and what the field
// expects, shows the value and offers Reset value (unset: an ordinary edit of the draft). A value outside the field's
// options or a reference to a missing document keeps its input and gets the notice above it.
import { CircleAlert, Undo2 } from 'lucide-react'
import { KIND_INFO, valuePreview, type IntegrityIssue } from '@/lib/integrity'
import { Button } from '@/components/ui/button'

export function InvalidValue({ issue, label, readOnly, onReset }: { issue: IntegrityIssue; /** The field's title, for the button's accessible name. */ label: string; readOnly?: boolean; onReset: () => void }) {
  const structured = typeof issue.value === 'object' && issue.value !== null
  return (
    <div role="group" aria-label={`Invalid value of ${label}`} className="space-y-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3" data-testid="invalid-field-value" data-kind={issue.kind}>
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <CircleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
        <div className="min-w-0 flex-1 basis-48">
          <p className="text-sm font-medium">Invalid value</p>
          <p className="mt-0.5 text-xs text-muted-foreground">{issue.kind === 'wrong_type' ? `The stored value does not fit this field. ${issue.message}.` : `${KIND_INFO[issue.kind].label}: ${issue.message}.`}</p>
        </div>
        {!readOnly && <Button type="button" variant="outline" size="xs" onClick={onReset} data-testid="invalid-field-reset" aria-label={`Reset value of ${label}`}><Undo2 />Reset value</Button>}
      </div>
      {issue.value !== undefined && (
        <pre className="max-h-32 overflow-auto rounded-md border bg-background/70 px-2 py-1.5 font-mono text-xs leading-relaxed break-all whitespace-pre-wrap text-foreground/90">{valuePreview(issue.value, structured)}{issue.valueTruncated ? '\n… (cut)' : ''}</pre>
      )}
    </div>
  )
}
