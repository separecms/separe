// TES-777: the assistant's personas at one level (Server admin › AI › Personas, the organization's AI settings,
// Settings › AI › Personas). Every persona this level sees, with its switch and the default; the level's own personas
// are created, edited and deleted here. How a persona answers beyond its description is an instruction limited to it
// (Instructions › Applies to › Personas).
import { useId, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Loader2, Pencil, Plus, Trash2, UserRound } from 'lucide-react'
import { toast } from 'sonner'
import { toastError } from '@/lib/toast'
import { EFFORT_LABEL, SOURCE_LABEL, personasApi, personasKey, usePersonas, type Persona, type PersonaChange, type PersonaDef, type PersonaEffort, type PersonasView as View } from '@/lib/personas'
import type { InstructionScope } from '@/lib/instructions'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { ErrorState } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'

const LEVEL_NAME: Record<InstructionScope['kind'], string> = { instance: 'the server', organization: 'the organization', project: 'the project' }
const OFF_BY: Record<string, string> = { instance: 'Off for the server', organization: 'Off for the organization', project: 'Off here', default: 'Off' }
/** The levels from the most general: a level cannot turn on what one above keeps off. */
const LEVEL_RANK: Record<string, number> = { default: 0, instance: 1, organization: 2, project: 3 }

/** `headed`: its own heading and text (a section of a longer page); without it the page's header says what it is. */
export function PersonasView({ scope, canWrite, headed }: { scope: InstructionScope; canWrite: boolean; headed?: boolean }) {
  const q = usePersonas(scope)
  const qc = useQueryClient()
  const [busy, setBusy] = useState<string | null>(null)
  const [editing, setEditing] = useState<PersonaDef | 'new' | null>(null)
  const v = q.data
  const save = async (key: string, change: PersonaChange, done?: string) => {
    setBusy(key)
    try {
      const r = await personasApi(scope).set(change)
      qc.setQueryData(personasKey(scope), r)
      void qc.invalidateQueries({ queryKey: ['assistant-status'] }) // the chat's picker
      if (done) toast.success(done)
      return true
    } catch (e) { toastError(e); return false } finally { setBusy(null) }
  }
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  if (!v) return <div className="space-y-3" aria-busy="true" aria-label="Loading the personas"><Skeleton className="h-16 rounded-xl" /><Skeleton className="h-48 rounded-xl" /></div>
  const own = v.stored.list
  const enabled = v.personas.filter((p) => p.enabled)
  return (
    <section className="space-y-4" data-testid="personas" aria-label={headed ? undefined : 'Personas'} aria-labelledby={headed ? 'personas-title' : undefined}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          {headed && <h2 id="personas-title" className="text-base font-semibold">Personas</h2>}
          <p className={headed ? 'mt-1 max-w-2xl text-sm text-muted-foreground' : 'max-w-2xl text-sm text-muted-foreground'}>{headed ? 'How the assistant answers: people pick one under the message box (“Answer as”). A persona never changes what the assistant may do. ' : ''}Switched off here, a persona is off for {LEVEL_NAME[scope.kind]}{scope.kind === 'project' ? '' : ' and below'}.</p>
        </div>
        {canWrite && <Button size="sm" onClick={() => setEditing('new')} data-testid="persona-new"><Plus />New persona</Button>}
      </div>

      <div className="flex flex-wrap items-center gap-3 rounded-xl border bg-card p-4">
        <Label htmlFor="persona-default" className="shrink-0">Default</Label>
        <Select value={v.stored.default ?? '__inherit'} disabled={!canWrite || !!busy} onValueChange={(x) => void save('default', { default: x === '__inherit' ? null : x }, 'Default saved')}>
          <SelectTrigger id="persona-default" className="w-full sm:w-64" data-testid="persona-default"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="__inherit">{scope.kind === 'instance' ? 'Separe (built-in)' : `As above (${v.personas.find((p) => p.id === v.default)?.name ?? v.default})`}</SelectItem>
            {enabled.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">For a new conversation of someone who never picked one. Each person's last choice wins.</p>
      </div>

      <ul className="divide-y rounded-xl border bg-card">
        {v.personas.map((p) => (
          <PersonaRow key={p.id} p={p} isDefault={p.id === v.default} own={scope.kind === p.source} canWrite={canWrite} busy={busy === p.id}
            offAbove={!p.enabled && LEVEL_RANK[p.switchSource] > 0 && LEVEL_RANK[p.switchSource] < LEVEL_RANK[scope.kind]}
            onToggle={(on) => void save(p.id, { enabled: { [p.id]: on ? null : false } })}
            onEdit={() => setEditing(own.find((x) => x.id === p.id) ?? null)}
            onDelete={async () => {
              if (!(await confirmDialog({ title: `Delete the persona ${p.name}?`, description: 'Conversations that used it go on with the default. Instructions limited to it stay; they apply to no one until you change them.', confirmLabel: 'Delete', destructive: true }))) return
              await save(p.id, { personas: own.filter((x) => x.id !== p.id) }, 'Persona deleted')
            }} />
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">To shape how a persona answers, add an instruction in Instructions and limit it to the persona (Where › Personas).</p>
      {editing && <PersonaSheet key={editing === 'new' ? 'new' : editing.id} initial={editing === 'new' ? null : editing} view={v} onClose={() => setEditing(null)}
        onSave={async (def) => {
          const list = editing === 'new' ? [...own, def] : own.map((x) => (x.id === def.id ? def : x))
          if (await save('sheet', { personas: list }, editing === 'new' ? 'Persona created' : 'Persona saved')) setEditing(null)
        }} saving={busy === 'sheet'} />}
    </section>
  )
}

function PersonaRow({ p, isDefault, own, canWrite, busy, offAbove, onToggle, onEdit, onDelete }: { p: Persona; isDefault: boolean; own: boolean; canWrite: boolean; busy: boolean; offAbove: boolean; onToggle: (on: boolean) => void; onEdit: () => void; onDelete: () => void }) {
  // A level turns off what the levels above leave on (off above: the switch is locked here); Separe is always on.
  const locked = p.id === 'separe' || offAbove
  return (
    <li className="flex flex-wrap items-center gap-3 p-3 sm:flex-nowrap" data-testid="persona-row" data-persona={p.id} data-enabled={p.enabled}>
      <div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-brand/10 text-brand"><UserRound className="size-4" aria-hidden /></div>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-sm font-medium">{p.name}</span>
          <Badge variant="outline" className="h-5 text-[11px] font-normal">{p.plugin ? `Plugin ${p.plugin}` : SOURCE_LABEL[p.source]}</Badge>
          {isDefault && <Badge className="h-5 text-[11px]" data-testid="persona-is-default">Default</Badge>}
          {p.effort && <Badge variant="secondary" className="h-5 text-[11px] font-normal">{EFFORT_LABEL[p.effort]}</Badge>}
        </div>
        <p className="truncate text-xs text-muted-foreground">{p.description || 'No description'}{!p.enabled ? ` · ${OFF_BY[p.switchSource]}` : ''}</p>
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-1">
        {own && canWrite && <Button variant="ghost" size="icon-sm" aria-label={`Edit ${p.name}`} onClick={onEdit} data-testid="persona-edit"><Pencil /></Button>}
        {own && canWrite && <Button variant="ghost" size="icon-sm" aria-label={`Delete ${p.name}`} onClick={onDelete} data-testid="persona-delete"><Trash2 /></Button>}
        {busy && <Loader2 className="size-4 animate-spin text-muted-foreground" aria-label="Saving" />}
        <Switch checked={p.enabled} disabled={!canWrite || busy || locked} onCheckedChange={onToggle} aria-label={`${p.name}: ${p.enabled ? 'on' : 'off'}`}
          title={p.id === 'separe' ? 'Separe is always on: there is always a working default' : offAbove ? `${OFF_BY[p.switchSource]}: switch it on there` : undefined} data-testid="persona-switch" />
      </div>
    </li>
  )
}

const EFFORTS: PersonaEffort[] = ['low', 'medium', 'high']
const slugOf = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/^[^a-z]+/, '').slice(0, 40)

function PersonaSheet({ initial, view, onClose, onSave, saving }: { initial: PersonaDef | null; view: View; onClose: () => void; onSave: (d: PersonaDef) => void; saving: boolean }) {
  const id = useId()
  const [name, setName] = useState(initial?.name ?? '')
  const [pid, setPid] = useState(initial?.id ?? '')
  const [description, setDescription] = useState(initial?.description ?? '')
  const [effort, setEffort] = useState<PersonaEffort | ''>(initial?.effort ?? '')
  const [toolsets, setToolsets] = useState((initial?.toolsets ?? []).join(', '))
  const [starters, setStarters] = useState((initial?.starters ?? []).join('\n'))
  const finalId = initial ? initial.id : pid || slugOf(name)
  const taken = !initial && view.personas.some((p) => p.id === finalId)
  const valid = !!name.trim() && /^[a-z][a-z0-9-]{1,39}$/.test(finalId) && !taken
  const def: PersonaDef = { id: finalId, name: name.trim(), description: description.trim(),
    ...(effort ? { effort } : {}), ...(toolsets.trim() ? { toolsets: toolsets.split(',').map((x) => x.trim()).filter(Boolean) } : {}),
    ...(starters.trim() ? { starters: starters.split('\n').map((x) => x.trim()).filter(Boolean) } : {}) }
  return (
    <Sheet open onOpenChange={(o) => { if (!o) onClose() }}>
      <SheetContent className="flex w-full flex-col gap-0 sm:max-w-lg" data-testid="persona-sheet">
        <SheetHeader className="border-b">
          <SheetTitle>{initial ? `Edit ${initial.name}` : 'New persona'}</SheetTitle>
          <SheetDescription>How the assistant answers when someone picks it. It never changes what the assistant may do.</SheetDescription>
        </SheetHeader>
        <form id={`${id}-form`} className="grid flex-1 content-start gap-4 overflow-y-auto p-4" onSubmit={(e) => { e.preventDefault(); if (valid) onSave(def) }}>
          <Field label="Name" htmlFor={`${id}-name`}><Input id={`${id}-name`} value={name} maxLength={40} onChange={(e) => setName(e.target.value)} placeholder="e.g. SEO writer" data-testid="persona-name" autoFocus /></Field>
          <Field label="Id" htmlFor={`${id}-id`} hint={taken ? <span className="text-destructive">This id is already a persona here.</span> : 'Instructions name the persona by its id (appliesTo.personas).'}>
            <Input id={`${id}-id`} value={finalId} disabled={!!initial} onChange={(e) => setPid(e.target.value)} className="font-mono text-xs" data-testid="persona-id" />
          </Field>
          <Field label="Description" htmlFor={`${id}-description`} hint="One line in the picker. Without an instruction of its own, the assistant follows this too.">
            <Textarea id={`${id}-description`} rows={2} maxLength={160} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="e.g. Writes articles to a brief, with headings and a meta description" data-testid="persona-description" />
          </Field>
          <Field label="Effort" htmlFor={`${id}-effort`} hint="How hard the model thinks, where the model supports it.">
            <Select value={effort || '__default'} onValueChange={(x) => setEffort(x === '__default' ? '' : x as PersonaEffort)}>
              <SelectTrigger id={`${id}-effort`} className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="__default">The model's default</SelectItem>
                {EFFORTS.map((x) => <SelectItem key={x} value={x}>{EFFORT_LABEL[x]}</SelectItem>)}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Toolsets" htmlFor={`${id}-toolsets`} hint="Loaded from the first message, separated by commas (e.g. schema, media).">
            <Input id={`${id}-toolsets`} value={toolsets} onChange={(e) => setToolsets(e.target.value)} className="font-mono text-xs" data-testid="persona-toolsets" />
          </Field>
          <Field label="Starters" htmlFor={`${id}-starters`} hint="Suggestions in an empty chat, one per line (at most 6).">
            <Textarea id={`${id}-starters`} rows={3} value={starters} onChange={(e) => setStarters(e.target.value)} data-testid="persona-starters" />
          </Field>
        </form>
        <SheetFooter className="flex-row justify-end gap-2 border-t">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" form={`${id}-form`} disabled={!valid || saving} data-testid="persona-save">{saving && <Loader2 className="animate-spin" />}{initial ? 'Save' : 'Create'}</Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}

function Field({ label, htmlFor, hint, children }: { label: string; htmlFor: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="grid min-w-0 gap-1.5">
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  )
}
