// TES-782: create or edit one of this level's own personas, in a dialog (full screen on a phone) with a live preview of
// how it shows in the chat. Sections: name and description (the id follows the name and is a small editable detail),
// How it answers, effort, the tools it loads first (the server's toolsets with their descriptions) and the suggested
// questions of an empty chat.
//
// How it answers is not a second store of prompt text: it is the always-on instruction "persona-<id>" at this level,
// limited to the persona (appliesTo.personas), saved through the instructions API with its versions and checks. Save
// checks that instruction with a dry run first (a refusal, such as the always-on budget, stops the save with nothing
// changed), then saves the persona, then the instruction (an empty text deletes it). An instruction that is a proposal
// keeps waiting for review; the dialog says so.
import { useEffect, useId, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { AlertCircle, Info, Loader2, Plus, X } from 'lucide-react'
import { toast } from 'sonner'
import { describeError } from '@/lib/api'
import { useUnsavedChangesGuard } from '@/lib/unsaved-guard'
import { instructionKeys, instructionsApi, MAX_BODY, type InstructionInput, type InstructionScope } from '@/lib/instructions'
import {
  EFFORT_OPTIONS, PERSONA_ID_RE, PERSONA_LIMITS, personaIdOf, personaInstructionSlug, personaInstructionTitle, personasApi, personasKey,
  type PersonaDef, type PersonaEffort, type PersonasView,
} from '@/lib/personas'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Checkbox } from '@/components/ui/checkbox'
import { Skeleton } from '@/components/ui/skeleton'
import { Badge } from '@/components/ui/badge'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { ErrorState } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { LevelBadge } from '@/components/ai/instructions/parts'
import { cn } from '@/lib/utils'
import { PERSONA_DIALOG } from './PersonaDetail'
import { LEVEL_NAME, PersonaPreview, Section, isOwnText, usePersonaInstructions, useToolsets } from './parts'

export function PersonaEditor({ scope, view, initial, onClose, onSaved }: {
  scope: InstructionScope
  view: PersonasView
  /** null: a new persona. */
  initial: PersonaDef | null
  onClose: () => void
  /** After a save: the persona's id (the list opens its detail). */
  onSaved: (id: string) => void
}) {
  const uid = useId()
  const fid = (x: string) => `${uid}-${x}`
  const qc = useQueryClient()
  const ins = usePersonaInstructions(scope, true)
  const catalog = useToolsets(true)
  const [name, setName] = useState(initial?.name ?? '')
  const [customId, setCustomId] = useState<string | null>(null)
  const [editId, setEditId] = useState(false)
  const [description, setDescription] = useState(initial?.description ?? '')
  const [effort, setEffort] = useState<PersonaEffort | ''>(initial?.effort ?? '')
  const [toolsets, setToolsets] = useState<string[]>(initial?.toolsets ?? [])
  const [starters, setStarters] = useState<string[]>(initial ? initial.starters ?? [] : [''])
  const [how, setHow] = useState<string | null>(initial ? null : '') // null: the saved text is loading
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<unknown>(null)

  const id = initial ? initial.id : customId ?? personaIdOf(name)
  const ownText = initial ? ins.ownOf(initial.id) : undefined
  // The saved text arrives with the instruction list.
  useEffect(() => { if (how === null && ins.q.data) setHow(ownText?.body ?? '') }, [ins.q.data]) // eslint-disable-line react-hooks/exhaustive-deps
  const others = PERSONA_ID_RE.test(id) ? ins.limitedTo(id).filter((i) => !isOwnText(i, id, scope)) : []

  const cleanStarters = starters.map((s) => s.trim()).filter(Boolean)
  const def: PersonaDef = { id, name: name.trim(), description: description.trim(), ...(initial?.icon ? { icon: initial.icon } : {}),
    ...(effort ? { effort } : {}), ...(toolsets.length ? { toolsets } : {}), ...(cleanStarters.length ? { starters: cleanStarters } : {}) }
  const taken = !initial && view.personas.some((p) => p.id === id)
  const idProblem = !initial && name.trim() && !PERSONA_ID_RE.test(id) ? 'Use 2 to 40 lowercase letters, digits and hyphens, starting with a letter.' : taken ? 'Another persona here has this id.' : null
  const howText = how ?? ''
  const valid = !!def.name && PERSONA_ID_RE.test(id) && !taken && howText.length <= MAX_BODY && how !== null

  const snapshot = (x: { name: string; description: string; effort: string; toolsets: string[]; starters: string[]; how: string }) => JSON.stringify(x)
  const start = useRef(snapshot({ name: initial?.name ?? '', description: initial?.description ?? '', effort: initial?.effort ?? '', toolsets: initial?.toolsets ?? [], starters: initial?.starters ?? [], how: '' }))
  const startHow = ownText?.body ?? ''
  const dirty = snapshot({ name, description, effort, toolsets, starters: cleanStarters, how: '' }) !== start.current || (how !== null && howText.trim() !== startHow.trim())
  useUnsavedChangesGuard(dirty && !saving, 'This persona has changes that are not saved. Leave without saving?')
  const close = async () => {
    if (dirty && !(await confirmDialog({ title: 'Discard your changes?', description: 'The changes to this persona are not saved.', confirmLabel: 'Discard', destructive: true }))) return
    onClose()
  }

  const save = async () => {
    if (!valid || saving) return
    setSaving(true); setError(null)
    const api = instructionsApi(scope)
    const text = howText.trim()
    const title = personaInstructionTitle(def.name)
    const changeText = text ? text !== startHow.trim() || ownText?.title !== title : !!ownText
    const input = (ownText ? { title, body: text } : {
      ...(scope.kind === 'project' ? { level: 'project' as const } : {}), slug: personaInstructionSlug(id), title, description: '', body: text,
      activation: 'always' as const, appliesTo: { personas: [id] }, replaces: null, enabled: true,
    }) as InstructionInput
    try {
      // The instruction is checked first: a refusal stops the save before anything changes.
      if (changeText && text) await api.save(input, ownText?.id ?? null, true)
      const own = view.stored.list
      const r = await personasApi(scope).set({ personas: initial ? own.map((x) => (x.id === id ? def : x)) : [...own, def] })
      qc.setQueryData(personasKey(scope), r)
      void qc.invalidateQueries({ queryKey: ['assistant-status'] }) // the chat's picker
    } catch (e) { setError(e); setSaving(false); return }
    let pending = false
    try {
      if (changeText && text) pending = (await api.save(input, ownText?.id ?? null)).instruction.status === 'pending'
      else if (changeText && ownText) await api.remove(ownText.id)
    } catch (e) {
      // The persona is saved; only its text is not (rare: the dry run passed a moment ago).
      const d = describeError(e)
      toast.error(`${def.name} is saved, but How it answers is not`, { description: d.description ? `${d.title} — ${d.description}` : d.title })
    } finally { if (changeText) void qc.invalidateQueries({ queryKey: instructionKeys.scope(scope) }) }
    setSaving(false)
    toast.success(initial ? 'Persona saved' : 'Persona created', pending ? { description: 'How it answers is a proposal: it applies once an admin accepts it in Instructions.' } : undefined)
    onSaved(id)
  }

  const err = error ? describeError(error) : null
  const preview = <PersonaPreview name={name} description={description} starters={cleanStarters} />
  return (
    <Dialog open onOpenChange={(o) => { if (!o) void close() }}>
      <DialogContent className={cn(PERSONA_DIALOG, 'sm:max-w-2xl lg:max-w-4xl')} showCloseButton={false} data-testid="persona-editor"
        onEscapeKeyDown={(e) => { if (dirty) { e.preventDefault(); void close() } }} onInteractOutside={(e) => { if (dirty) { e.preventDefault(); void close() } }}>
        <header className="flex shrink-0 items-start gap-3 border-b px-4 py-4 sm:px-6">
          <div className="min-w-0 flex-1 space-y-1">
            <DialogTitle className="text-base font-semibold">{initial ? `Edit ${initial.name}` : 'New persona'}</DialogTitle>
            <DialogDescription>A persona sets how the assistant answers when someone picks it in the chat. It never changes what the assistant may do.</DialogDescription>
          </div>
          <Button variant="ghost" size="icon-sm" aria-label="Close" onClick={() => void close()}><X /></Button>
        </header>

        <form id={fid('form')} className="relative min-h-0 flex-1 overflow-y-auto" onSubmit={(e) => { e.preventDefault(); void save() }}>
          <div className="grid gap-6 px-4 py-5 sm:px-6 lg:grid-cols-[minmax(0,1fr)_17rem]">
            <div className="min-w-0 space-y-7">
              <Section title="Name and description" id={fid('basics')}>
                <div className="grid gap-1.5">
                  <Label htmlFor={fid('name')}>Name</Label>
                  <Input id={fid('name')} value={name} maxLength={PERSONA_LIMITS.name} onChange={(e) => setName(e.target.value)} placeholder="e.g. SEO writer" autoFocus data-testid="persona-name" aria-describedby={fid('id-line')} />
                  <div id={fid('id-line')} className="space-y-1.5 text-xs text-muted-foreground">
                    {editId && !initial ? (
                      <div className="flex items-center gap-2">
                        <Label htmlFor={fid('id')} className="shrink-0 text-xs font-normal text-muted-foreground">Id</Label>
                        <Input id={fid('id')} value={id} onChange={(e) => setCustomId(e.target.value.toLowerCase())} className="h-7 font-mono text-xs" aria-invalid={!!idProblem} data-testid="persona-id-input" />
                        <Button type="button" variant="ghost" size="sm" className="h-7" onClick={() => { setCustomId(null); setEditId(false) }}>From the name</Button>
                      </div>
                    ) : (
                      <p className="flex flex-wrap items-center gap-x-1.5">
                        <span>Id:</span><code className="font-mono text-foreground" data-testid="persona-id">{id || '…'}</code>
                        {!initial && <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs" onClick={() => setEditId(true)} data-testid="persona-id-edit">Change</Button>}
                      </p>
                    )}
                    {idProblem ? <p className="text-destructive" role="alert">{idProblem}</p>
                      : <p>{initial ? 'The id cannot change.' : 'Made from the name.'} Instructions and the API name the persona by its id.</p>}
                  </div>
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor={fid('description')}>Description</Label>
                  <Textarea id={fid('description')} rows={2} maxLength={PERSONA_LIMITS.description} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="e.g. Writes posts to a brief, with a focus keyword" data-testid="persona-description" aria-describedby={fid('description-hint')} />
                  <p id={fid('description-hint')} className="flex justify-between gap-3 text-xs text-muted-foreground"><span>One line under its name in the picker. The assistant reads it too.</span><span className="tabular-nums">{description.length}/{PERSONA_LIMITS.description}</span></p>
                </div>
              </Section>

              <Section title="How it answers" id={fid('how')} hint="Tone, length, structure, what to always or never do. The assistant follows this only while the persona is picked.">
                {how === null ? (ins.q.error ? <ErrorState size="compact" error={ins.q.error} onRetry={() => ins.q.refetch()} /> : <Skeleton className="h-32 rounded-md" />) : (
                  <div className="grid gap-1.5">
                    <Label htmlFor={fid('how-text')} className="sr-only">How it answers</Label>
                    <Textarea id={fid('how-text')} rows={6} value={howText} onChange={(e) => setHow(e.target.value)} aria-describedby={fid('how-hint')} aria-invalid={howText.length > MAX_BODY}
                      placeholder={'e.g. Start from a brief: the reader, the focus keyword and the one thing to remember.\nUse the focus keyword in the title and the first paragraph.\nEnd with a suggested SEO description.'} data-testid="persona-how" />
                    <p id={fid('how-hint')} className="flex justify-between gap-3 text-xs text-muted-foreground">
                      <span>Saved as the instruction “{personaInstructionTitle(name.trim() || 'this persona')}” of {LEVEL_NAME[scope.kind]}, with its versions in Instructions.{!howText.trim() && ownText ? ' Empty: the instruction is deleted.' : ''}</span>
                      <span className={cn('tabular-nums', howText.length > MAX_BODY && 'text-destructive')}>{howText.length}/{MAX_BODY}</span>
                    </p>
                    {ownText?.status === 'pending' && (
                      <Alert data-testid="persona-how-pending"><Info /><AlertTitle>This text is a proposal</AlertTitle><AlertDescription>An agent proposed it. It applies once an admin accepts it in Instructions › Proposed; saving here keeps it waiting.</AlertDescription></Alert>
                    )}
                    {ownText && !ownText.enabled && <p className="text-xs text-muted-foreground">This instruction is off in Instructions; switch it on there to use it.</p>}
                  </div>
                )}
                {others.length > 0 && (
                  <div className="space-y-1.5" data-testid="persona-editor-instructions">
                    <p className="text-xs font-medium text-muted-foreground">Also limited to it</p>
                    <ul className="divide-y rounded-lg border">
                      {others.map((i) => (
                        <li key={i.id} className="flex flex-wrap items-center gap-1.5 px-3 py-2 text-sm">
                          <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{i.title}</span><LevelBadge level={i.level} />
                          <span className="w-full truncate text-xs text-muted-foreground">{i.body.replace(/\s+/g, ' ')}</span>
                        </li>
                      ))}
                    </ul>
                    <p className="text-xs text-muted-foreground">Change these in Instructions.</p>
                  </div>
                )}
              </Section>

              <Section title="Effort" id={fid('effort')} hint="How long the model thinks before it answers. Only models that support it use this (Anthropic).">
                <RadioGroup value={effort || 'default'} onValueChange={(v) => setEffort(v === 'default' ? '' : v as PersonaEffort)} className="grid gap-2 sm:grid-cols-2" aria-labelledby={fid('effort')} data-testid="persona-effort">
                  {EFFORT_OPTIONS.map((o) => {
                    const v = o.value || 'default'
                    return (
                      <Label key={v} htmlFor={fid(`effort-${v}`)} className="flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 font-normal has-[[data-state=checked]]:border-primary/60 has-[[data-state=checked]]:bg-primary/5">
                        <RadioGroupItem id={fid(`effort-${v}`)} value={v} className="mt-0.5" data-testid={`persona-effort-${v}`} />
                        <span className="min-w-0 space-y-0.5"><span className="block text-sm font-medium">{o.label}</span><span className="block text-xs text-muted-foreground">{o.hint}</span></span>
                      </Label>
                    )
                  })}
                </RadioGroup>
              </Section>

              <Section title="Tools" id={fid('tools')} hint={`Loaded with the first message, so answers that need them start faster. They never widen what the assistant may do: it keeps the access of the person who asks. At most ${PERSONA_LIMITS.toolsets}.`}>
                <ToolsetPicker catalog={catalog} value={toolsets} onChange={setToolsets} fid={fid} />
              </Section>

              <Section title="Suggested questions" id={fid('starters')} hint={`The clickable suggestions in an empty chat while this persona is picked. At most ${PERSONA_LIMITS.starters}.`}>
                <ol className="space-y-2" data-testid="persona-starters">
                  {starters.map((s, i) => (
                    <li key={i} className="flex items-center gap-2">
                      <Label htmlFor={fid(`starter-${i}`)} className="sr-only">Question {i + 1}</Label>
                      <Input id={fid(`starter-${i}`)} value={s} maxLength={PERSONA_LIMITS.starter} onChange={(e) => setStarters(starters.map((x, j) => (j === i ? e.target.value : x)))}
                        placeholder={i === 0 ? 'e.g. Write a post about our spring collection' : 'Another question'} data-testid="persona-starter" />
                      <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove question ${i + 1}`} onClick={() => setStarters(starters.filter((_, j) => j !== i))} data-testid="persona-starter-remove"><X /></Button>
                    </li>
                  ))}
                </ol>
                <Button type="button" variant="outline" size="sm" disabled={starters.length >= PERSONA_LIMITS.starters} onClick={() => setStarters([...starters, ''])} data-testid="persona-starter-add">
                  <Plus />{starters.length >= PERSONA_LIMITS.starters ? `${PERSONA_LIMITS.starters} questions at most` : 'Add a question'}
                </Button>
              </Section>
            </div>

            <aside className="min-w-0 space-y-2 lg:sticky lg:top-0 lg:self-start" aria-labelledby={fid('preview')}>
              <h3 id={fid('preview')} className="text-sm font-semibold">Preview</h3>
              <p className="text-xs text-muted-foreground">How it shows in the chat.</p>
              {preview}
            </aside>
          </div>
        </form>

        <footer className="shrink-0 space-y-2 border-t px-4 py-3 sm:px-6">
          {err && (
            <Alert variant="destructive" data-testid="persona-editor-error"><AlertCircle /><AlertTitle>{err.title}</AlertTitle>{err.description && <AlertDescription>{err.description}. Nothing was saved.</AlertDescription>}</Alert>
          )}
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => void close()}>Cancel</Button>
            <Button type="submit" form={fid('form')} disabled={!valid || saving} data-testid="persona-save">{saving && <Loader2 className="animate-spin" />}{initial ? 'Save changes' : 'Create persona'}</Button>
          </div>
        </footer>
      </DialogContent>
    </Dialog>
  )
}

function ToolsetPicker({ catalog, value, onChange, fid }: { catalog: ReturnType<typeof useToolsets>; value: string[]; onChange: (v: string[]) => void; fid: (x: string) => string }) {
  if (catalog.error) return <ErrorState size="compact" error={catalog.error} onRetry={() => catalog.refetch()} />
  if (!catalog.data) return <div className="grid gap-2 sm:grid-cols-2" aria-busy="true" aria-label="Loading the toolsets">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-16 rounded-lg" />)}</div>
  const unknown = value.filter((v) => !catalog.data!.some((t) => t.name === v))
  const items = [...catalog.data, ...unknown.map((name) => ({ name, title: name, description: 'Not a toolset on this server: it loads nothing. Uncheck it.', plugin: undefined }))]
  const full = value.length >= PERSONA_LIMITS.toolsets
  return (
    <div className="space-y-2">
      <ul className="grid gap-2 sm:grid-cols-2" data-testid="persona-toolsets">
        {items.map((t) => {
          const on = value.includes(t.name)
          const id = fid(`toolset-${t.name}`)
          return (
            <li key={t.name}>
              <Label htmlFor={id} className={cn('flex h-full cursor-pointer items-start gap-2.5 rounded-lg border p-3 font-normal has-[[data-state=checked]]:border-primary/60 has-[[data-state=checked]]:bg-primary/5', !on && full && 'cursor-not-allowed opacity-60')}>
                <Checkbox id={id} checked={on} disabled={!on && full} onCheckedChange={(c) => onChange(c ? [...value, t.name] : value.filter((x) => x !== t.name))} className="mt-0.5" data-testid="persona-toolset" data-toolset={t.name} />
                <span className="min-w-0 space-y-0.5">
                  <span className="flex flex-wrap items-center gap-1.5 text-sm font-medium">{t.title}{t.plugin && <Badge variant="outline" className="h-4 px-1 text-[10px] font-normal">Plugin</Badge>}</span>
                  <span className="line-clamp-2 block text-xs text-muted-foreground" title={t.description}>{t.description}</span>
                </span>
              </Label>
            </li>
          )
        })}
      </ul>
      <p className="text-xs text-muted-foreground" aria-live="polite">{value.length ? `${value.length} selected.` : 'None selected: it starts with the core tools and loads more when a question needs them.'}</p>
    </div>
  )
}

