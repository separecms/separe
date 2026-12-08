// WS-I: "Form submission (write-only)" token preset: content:create + a type picker of private types.
import { EmptyState } from '@/components/app/common'
import { useProject } from '@/lib/project'
import { isFormType, isPrivateType } from '@/lib/forms'
import { Checkbox } from '@/components/ui/checkbox'

export function WriteOnlyTypes({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const p = useProject()
  const types = p.schema.types.filter((t) => t.type === 'document' && isPrivateType(t))
  if (!types.length) {
    return <EmptyState variant="card" size="compact" title="No forms yet.">Create one first under Submissions › Create a form; then this token can send its submissions.</EmptyState>
  }
  return (
    <fieldset className="space-y-2">
      <legend className="mb-1 text-sm font-medium">May create</legend>
      {types.map((t) => (
        <label key={t.name} className="flex cursor-pointer items-center gap-3 rounded-lg border p-3 has-[[data-state=checked]]:border-foreground/30 has-[[data-state=checked]]:bg-muted/40">
          <Checkbox checked={value.includes(t.name)} onCheckedChange={(v) => onChange(v === true ? [...new Set([...value, t.name])] : value.filter((x) => x !== t.name))} />
          <span className="flex-1 text-sm"><span className="font-medium">{t.title ?? t.name}</span> <code className="text-xs text-muted-foreground">{t.name}</code></span>
          {isFormType(t) && <span className="text-xs text-muted-foreground">form</span>}
        </label>
      ))}
      <p className="text-xs text-muted-foreground">The token can create documents of these private types through the forms endpoint or <code>create</code> mutations. It cannot read, change or delete anything, not even what it wrote. Keep it in a server environment variable (e.g. <code>SEPARE_FORMS_TOKEN</code>), never in browser code.</p>
    </fieldset>
  )
}
