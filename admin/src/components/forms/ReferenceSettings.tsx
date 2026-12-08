// TES-566: the settings of a website form's reference field ("Linked document"). One component for the Submissions
// form builder (FormBuilder.tsx) and, TES-686, the type builder's field settings of a form type (FieldSettings.tsx).
import { useProject } from '@/lib/project'
import { REFERENCE_MAX_DEFAULT, REFERENCE_MAX_LIMIT, linkableTypes, refTypes, type FormFieldSpec } from '@/lib/forms'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Checkbox } from '@/components/ui/checkbox'

/**
 * A linked document: the public document type(s) the page sends the id of, and whether it sends several. Only types
 * are chosen here: the website fills in the id of the document it shows (a hidden input), never a picker.
 */
export function ReferenceSettings({ row, id, set }: { row: Pick<FormFieldSpec, 'to' | 'multiple' | 'max'>; id: string; set: (patch: Partial<Pick<FormFieldSpec, 'to' | 'multiple' | 'min' | 'max'>>) => void }) {
  const p = useProject()
  const types = linkableTypes(p.schema)
  const picked = refTypes(row.to)
  const stale = picked.filter((n) => !types.some((t) => t.name === n))
  const toggle = (name: string, on: boolean) => set({ to: on ? [...picked, name] : picked.filter((n) => n !== name) })
  const num = (v: string) => (v.trim() === '' ? undefined : Number(v))
  return (
    <div className="mt-2 space-y-3" data-testid="form-reference-settings">
      <fieldset className="space-y-1.5">
        <legend className="text-xs text-muted-foreground">Document types the page can send</legend>
        {types.length === 0 && stale.length === 0
          ? <p className="rounded-md border border-dashed p-2 text-xs text-muted-foreground">No public document types yet. Add one in the schema (a listing, a post, an event), then link it here.</p>
          : (
            <div className="grid max-h-40 gap-1 overflow-y-auto rounded-md border p-2 sm:grid-cols-2">
              {[...types.map((t) => ({ name: t.name, title: t.title ?? t.name })), ...stale.map((n) => ({ name: n, title: `${n} (not public)` }))].map((t) => (
                <label key={t.name} className="flex min-w-0 items-center gap-2 rounded px-1 py-0.5 text-sm">
                  <Checkbox id={`${id}-to-${t.name}`} checked={picked.includes(t.name)} onCheckedChange={(v) => toggle(t.name, v === true)} />
                  <span className="truncate">{t.title}</span>
                  <code className="ml-auto shrink-0 text-[11px] text-muted-foreground max-sm:hidden">{t.name}</code>
                </label>
              ))}
            </div>
          )}
      </fieldset>
      <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
        <label className="flex items-center gap-2 text-sm"><Switch checked={!!row.multiple} onCheckedChange={(v) => set({ multiple: v, ...(v ? {} : { min: undefined, max: undefined }) })} />Several documents</label>
        {row.multiple && (
          <div className="space-y-1">
            <Label htmlFor={`${id}-refmax`} className="text-xs text-muted-foreground">At most</Label>
            <Input id={`${id}-refmax`} type="number" inputMode="numeric" min={1} max={REFERENCE_MAX_LIMIT} className="w-24" placeholder={String(REFERENCE_MAX_DEFAULT)}
              value={row.max ?? ''} onChange={(e) => set({ max: num(e.target.value) })} />
          </div>
        )}
      </div>
      <p className="text-xs text-muted-foreground">Your page sends the id of the document it shows in a hidden input{row.multiple ? ' (one input per id)' : ''}. Separe accepts only published documents of these types that visitors can read.</p>
    </div>
  )
}
