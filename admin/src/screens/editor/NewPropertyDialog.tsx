// 0.54 (TES-443): "+ New property" on a Notion-style page. On a live schema it adds a field to the type
// (PUT /schema/types/:name: every page of the type gets it). TES-650: a page has only its type's fields, so the button
// shows only with schema:write, and the dialog explains when the type's fields are set elsewhere (the schema is managed
// in code, or the type comes from a plugin).
import { useMemo, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Info, Loader2 } from 'lucide-react'
import { Switch } from '@/components/ui/switch'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { qk } from '@/lib/queries'
import { describeError } from '@/lib/api'
import { documentTypes } from '@/lib/schema'
import type { SchemaSaveResult, TypeDef } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { NEW_PROPERTY_TYPES, fieldNameFrom, newPropertyField, withNewProperty, type NewPropertyType } from '@/fields/properties'
import { PrivateIcon, isPrivate } from '@/components/app/Private'

/** "Task" → "Tasks" (the default name of the relation on the other type). */
const plural = (s: string) => (/(s|x|z|ch|sh)$/i.test(s) ? `${s}es` : /[^aeiou]y$/i.test(s) ? `${s.slice(0, -1)}ies` : `${s}s`)

/** Why this person cannot add a schema property here, or null when they can. */
export function schemaPropertyBlock(p: ReturnType<typeof useProject>, typeDef: TypeDef): string | null {
  if (typeDef.plugin) return `The ${typeDef.title ?? typeDef.name} type comes from the ${typeDef.plugin} plugin, so its fields are set by the plugin.`
  if (p.schemaOwner !== 'live') return 'This project’s schema is managed in code (separe.config.ts). A developer adds the field there and deploys it with separe schema deploy.'
  if (!p.can('schema:write')) return 'A property for every page changes the schema, which needs the schema:write permission. Ask a project admin to add it.'
  return null
}

export function NewPropertyDialog({ open, onOpenChange, typeDef, onCreated }: {
  open: boolean
  onOpenChange: (o: boolean) => void
  typeDef: TypeDef
  /** A schema field was added: the page shows it. */
  onCreated: (name: string) => void
}) {
  const p = useProject()
  const qc = useQueryClient()
  const block = schemaPropertyBlock(p, typeDef)
  const [title, setTitle] = useState('')
  const [type, setType] = useState<NewPropertyType>('string')
  const [choices, setChoices] = useState('')
  const targets = useMemo(() => documentTypes(p.schema).filter((t) => !t.singleton), [p.schema])
  const [to, setTo] = useState(typeDef.name)
  // TES-482: "Show on <target>": the relation also shows on the target type, as an inverse field with this name.
  const [showOn, setShowOn] = useState(false)
  const [inverseTitle, setInverseTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const typeTitle = typeDef.title ?? typeDef.name
  const stored = p.storedSchema.types.find((t) => t.name === typeDef.name)
  const taken = [...typeDef.fields.map((f) => f.name), ...(stored?.fields ?? []).map((f) => f.name)]
  const name = fieldNameFrom(title || 'property', taken)
  const schemaMode = !block
  const target = targets.find((t) => t.name === to)
  const targetTitle = target?.title ?? to
  const inverseLabel = inverseTitle.trim() || plural(typeTitle)
  const targetStored = p.storedSchema.types.find((t) => t.name === to)
  const inverseTaken = [...(target?.fields ?? []).map((f) => f.name), ...(targetStored?.fields ?? []).map((f) => f.name), ...(to === typeDef.name ? [name] : [])]
  const inverseName = fieldNameFrom(inverseLabel, inverseTaken)
  const canShowOn = !!target && !target.form
  const reset = () => { setTitle(''); setType('string'); setChoices(''); setError(null); setTo(typeDef.name); setShowOn(false); setInverseTitle('') }
  const close = (o: boolean) => { onOpenChange(o); if (!o) reset() }

  const submit = async () => {
    const t = title.trim()
    if (!t) { setError('Give the property a name.'); return }
    if (!schemaMode) return
    if (!stored) { setError('This type is not in the stored schema.'); return }
    setBusy(true); setError(null)
    try {
      const field = newPropertyField({ title: t, type, name, choices: choices.split(/[\n,]/), to, inverse: type === 'reference' && showOn && canShowOn ? { name: inverseName, title: inverseLabel } : null })
      const def = withNewProperty(stored, field)
      const r = await p.papi.send<SchemaSaveResult>(`/schema/types/${encodeURIComponent(typeDef.name)}`, { method: 'PUT', body: { definition: def } })
      if (!r.saved) throw new Error(r.warnings?.[0]?.message ?? 'The schema was not saved.')
      await qc.invalidateQueries({ queryKey: qk.schema(p.pid) })
      toast.success(`“${t}” added to every ${typeTitle}`, { description: `Field ${name} · schema version ${r.version}` })
      onCreated(name)
      close(false)
    } catch (e) { const d = describeError(e); setError(d.description ? `${d.title}: ${d.description}` : d.title) } finally { setBusy(false) }
  }

  const choiceType = type === 'select' || type === 'multiSelect'
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="sm:max-w-md" data-testid="new-property-dialog">
        <DialogHeader>
          <DialogTitle>New property for every {typeTitle}</DialogTitle>
          <DialogDescription>Adds a field to the type: every page shows it, and the API and agents see it in the schema.</DialogDescription>
        </DialogHeader>
        {block && (
          <div className="flex gap-2.5 rounded-lg border bg-muted/40 p-3 text-sm" role="note" data-testid="new-property-blocked">
            <Info className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <p>{block}</p>
          </div>
        )}
        {schemaMode && (
          <form id="new-property-form" className="space-y-4" onSubmit={(e) => { e.preventDefault(); submit() }}>
            <div className="space-y-2">
              <Label htmlFor="new-property-name">Name</Label>
              <Input id="new-property-name" autoFocus value={title} onChange={(e) => { setTitle(e.target.value); setError(null) }} placeholder="e.g. Due date" maxLength={60} aria-invalid={!!error || undefined} />
              {title.trim() && <p className="text-xs text-muted-foreground">Field name in the API: <code className="font-mono">{name}</code></p>}
            </div>
            <div className="space-y-2">
              <Label htmlFor="new-property-type">Type</Label>
              <Select value={type} onValueChange={(v) => setType(v as NewPropertyType)}>
                <SelectTrigger id="new-property-type" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>{NEW_PROPERTY_TYPES.map((t) => <SelectItem key={t.type} value={t.type}>{t.title}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            {choiceType && (
              <div className="space-y-2">
                <Label htmlFor="new-property-options">Options</Label>
                <Textarea id="new-property-options" rows={3} value={choices} onChange={(e) => setChoices(e.target.value)} placeholder={'One per line, e.g.\nIdea\nIn progress\nDone'} />
              </div>
            )}
            {type === 'reference' && (
              <div className="space-y-2">
                <Label htmlFor="new-property-target">Links to</Label>
                <Select value={to} onValueChange={setTo}>
                  <SelectTrigger id="new-property-target" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>{targets.map((t) => <SelectItem key={t.name} value={t.name}>{t.title ?? t.name}{isPrivate(t) && <PrivateIcon inline />}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            )}
            {type === 'reference' && canShowOn && (
              <div className="space-y-3 rounded-lg border p-3" data-testid="new-property-inverse">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 space-y-0.5">
                    <Label htmlFor="new-property-show-on">Show on {targetTitle}</Label>
                    <p className="text-xs text-muted-foreground">Every {targetTitle.toLowerCase()} lists the {plural(typeTitle).toLowerCase()} that link to it. Nothing extra is stored.</p>
                  </div>
                  <Switch id="new-property-show-on" checked={showOn} onCheckedChange={setShowOn} />
                </div>
                {showOn && (
                  <div className="space-y-2">
                    <Label htmlFor="new-property-inverse-name">Name on {targetTitle}</Label>
                    <Input id="new-property-inverse-name" value={inverseTitle} onChange={(e) => setInverseTitle(e.target.value)} placeholder={plural(typeTitle)} maxLength={60} />
                    <p className="text-xs text-muted-foreground">Field name in the API: <code className="font-mono">{inverseName}</code></p>
                  </div>
                )}
              </div>
            )}
            {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
          </form>
        )}
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" onClick={() => close(false)}>{schemaMode ? 'Cancel' : 'Close'}</Button>
          {schemaMode && <Button type="submit" form="new-property-form" disabled={busy}>{busy && <Loader2 className="animate-spin" />}Add property</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
