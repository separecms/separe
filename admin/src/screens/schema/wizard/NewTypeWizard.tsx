// Schema builder, step one: "Add document type", a wizard for people who find code hard.
//   1. Name: title (the name follows it, checked like the server), description, icon.
//   2. Kind: Collection, Notion-style page, Page tree, One per site, Website form.
//   3. Options: private, translations, featured image, publishing dates, one per site, nesting depth.
//   4. Fields: the kind's starter fields in the type builder's own field list (TES-480): add from the same palette,
//      drag to reorder or nest, open a field for its settings. One way to add fields everywhere.
//   5. Review: the generated defineType (the server's own generator, src/schema/code.ts) and a check by the server.
// Live schema and schema:write: PUT …/schema/types/:name?dryRun=true checks it, "Create type" saves it, and the wizard
// offers to add it to the Content structure. Schema managed in code: the deploy dry run checks it (nothing is written)
// and the wizard ends with the code to paste, the deploy commands and, for admins, the takeover ("Edit in the Studio").
// TES-686: the first step says so (the code outcome, and the takeover for admins); a takeover keeps the draft, and the
// last step then creates the type.
// The draft → type JSON → code logic is src/schema/builder.ts (shared with the tests; agents send the same JSON to MCP
// upsert_type). See internal/schema-builder.md for the full builder that reuses the field editors.
import { useEffect, useMemo, useState, type KeyboardEvent } from 'react'
import { Link, useNavigate } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, ArrowRight, Check, CheckCircle2, CircleAlert, FileCode2, FileText, Inbox, Loader2, Lock, Plus, Unlock } from 'lucide-react'
import { toast } from 'sonner'
import {
  KIND_INFO, buildType, camelName, draftProblems, fieldProblems, fitDraft, newDraft, structureItemFor, typeModule, withFields,
  type BuiltType, type DraftProblem, type TypeDraft, type TypeKind,
} from '@separecms/schema-builder'
import {
  addField, contextOf, draftIssues, duplicateField, fieldsOf, findField, moveFieldTo, newField, openDraft, paletteFor, removeField, replaceField, toTypeDef, updateField,
  type Draft, type Json, type PaletteItem,
} from '@separecms/type-editor'
import { useProject } from '@/lib/project'
import { qk } from '@/lib/queries'
import { ApiError, describeError } from '@/lib/api'
import type { SchemaSaveResult } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { CodeBlock } from '@/components/app/common'
import { structureIcon } from '@/components/structure/icons'
import { structureKeys, type StructureItem } from '@/components/structure/api'
import { cn } from '@/lib/utils'
import { IconPicker } from './IconPicker'
import { KindOptions } from '../kind-options'
import { useOwnerChange } from '../owner'
import { useStructureReach } from '../structure-reach'
import { FieldRows, type RowActions } from '../builder/FieldRows'
import { FieldSettings } from '../builder/FieldSettings'
import { Palette } from '../builder/Palette'
import { toastError } from '@/lib/toast'

const STEPS = ['Name', 'Kind', 'Options', 'Fields', 'Review'] as const
type Check = { status: 'idle' } | { status: 'checking' } | { status: 'ok'; result: SchemaSaveResult } | { status: 'invalid'; issues: DraftProblem[] } | { status: 'error'; message: string }

/** Server issue paths name the type in the whole schema (`types[7].fields[0].type`); keep the part inside the type. */
const localPath = (path: string) => path.replace(/^types\[\d+\]\.?/, '') || 'type'

function OptionRow({ id, title, description, checked, onChange, disabled }: { id: string; title: string; description: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-4 rounded-lg border px-3 py-2.5">
      <div className="min-w-0"><Label htmlFor={id} className="text-sm">{title}</Label><p className="mt-0.5 text-xs text-muted-foreground">{description}</p></div>
      <Switch id={id} checked={checked} disabled={disabled} onCheckedChange={onChange} />
    </div>
  )
}

export function NewTypeWizard({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const p = useProject()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const owner = useOwnerChange()
  const live = p.schemaOwner === 'live'
  const canWrite = p.can('schema:write')
  const [step, setStep] = useState(0)
  const [draft, setDraft] = useState<TypeDraft>(() => newDraft('standard'))
  const [nameEdited, setNameEdited] = useState(false)
  // The fields as the person arranged them in the field list (null: the kind's starter fields, untouched).
  const [edited, setEdited] = useState<Draft | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [palette, setPalette] = useState<{ owner: string | null; label?: string } | null>(null)
  const [iconTouched, setIconTouched] = useState(false)
  const [showProblems, setShowProblems] = useState(false)
  const [saving, setSaving] = useState(false)
  const [created, setCreated] = useState<{ name: string; title: string; item: StructureItem } | null>(null)
  const [structureAdded, setStructureAdded] = useState(false)
  useEffect(() => { if (!open) { setStep(0); setDraft(newDraft('standard')); setNameEdited(false); setEdited(null); setSelected(null); setPalette(null); setIconTouched(false); setShowProblems(false); setCreated(null); setStructureAdded(false) } }, [open])

  const types = p.storedSchema.types
  const ctx = useMemo(() => {
    const all = p.schema.types.filter((t) => !t.name.startsWith('separe.'))
    const docs = all.filter((t) => t.type === 'document')
    return { existingTypes: all.map((t) => t.name), documentTypes: docs.map((t) => t.name), privateTypes: docs.filter((t) => t.visibility === 'private').map((t) => t.name) }
  }, [p.schema])
  // The type the options give (with the kind's starter fields), and the builder's view of it: its fields as a draft.
  const base = useMemo<BuiltType | null>(() => { try { return buildType({ ...draft, name: draft.name || 'newType' }, ctx) } catch { return null } }, [draft, ctx])
  const baseFields = base ? JSON.stringify(base.fields) : ''
  const starter = useMemo(() => (base ? openDraft(base as unknown as Json, { isNew: true }) : null), [baseFields]) // eslint-disable-line react-hooks/exhaustive-deps
  const view = useMemo<Draft | null>(() => (base && starter ? { isNew: true, def: { ...(base as unknown as Json), fields: (edited ?? starter).def.fields } as Draft['def'] } : null), [base, starter, edited])
  const bctx = useMemo(() => ({ ...contextOf(p.schema.types as unknown as Json[], draft.name), form: draft.kind === 'form' }), [p.schema, draft.name, draft.kind]) // TES-687
  const items = useMemo(() => paletteFor(bctx, { form: draft.kind === 'form' }), [bctx, draft.kind])
  const fields = useMemo(() => (view ? (toTypeDef(view).fields as Json[]) : []), [view])
  const fieldIssues = useMemo(() => (view ? draftIssues(view, bctx).filter((i) => i.key !== null || i.path === 'fields') : []), [view, bctx])
  const byField = useMemo(() => { const m = new Map<string, string[]>(); for (const i of fieldIssues) if (i.key) m.set(i.key, [...(m.get(i.key) ?? []), i.message]); return m }, [fieldIssues])
  const problems = useMemo<DraftProblem[]>(() => [
    ...draftProblems({ ...draft, fields: draft.fields.length ? draft.fields : newDraft(draft.kind).fields }, { ...ctx, documentTypes: [...ctx.documentTypes, draft.name] }).filter((x) => !x.path.startsWith('fields')),
    ...fieldIssues.map((i) => ({ path: 'fields', message: i.message })),
    ...fieldProblems(draft, fields),
  ], [draft, ctx, fieldIssues, fields])
  const built = useMemo(() => (problems.length || !base ? null : edited ? withFields(draft, base, fields) : base), [problems, base, edited, draft, fields])
  const module = useMemo(() => { try { return base ? typeModule(edited ? withFields(draft, base, fields) : base) : '' } catch (e) { return `// ${(e as Error).message}` } }, [base, edited, draft, fields])
  const stepProblems = (i: number) => problems.filter((x) => i === 0 ? x.path === 'name' || x.path === 'title' : i === 2 ? x.path === 'maxDepth' : i === 3 ? x.path.startsWith('fields') : false)

  const update = (patch: Partial<TypeDraft>) => setDraft((d) => fitDraft({ ...d, ...patch }))
  const setKind = (kind: TypeKind) => {
    // A website form takes other fields than content: its starter fields replace what was arranged.
    if ((kind === 'form') !== (draft.kind === 'form')) { setEdited(null); setSelected(null) }
    setDraft((d) => {
      const fresh = newDraft(kind)
      // The kind's starter fields and options; the name, title and description stay.
      return fitDraft({ ...fresh, name: d.name, title: d.title, description: d.description, icon: iconTouched ? d.icon : fresh.icon })
    })
  }

  // The field list works on the builder's draft; the first change keeps it (the starter fields no longer follow the kind).
  const change = (fn: (d: Draft) => Draft) => { if (view) setEdited(fn(view)) }
  const found = view && selected ? findField(view, selected) : null
  const actions: RowActions = {
    select: setSelected,
    add: (owner, label) => setPalette({ owner, label }),
    duplicate: (key) => change((d) => duplicateField(d, key)),
    remove: (key) => change((d) => removeField(d, key)),
    moveTo: (key, owner, index) => change((d) => moveFieldTo(d, key, owner, index)),
  }
  const pick = (item: PaletteItem) => {
    if (!view) return
    const list = fieldsOf(view, palette?.owner ?? null)
    if (!list) return
    const f = newField(item, list, bctx)
    setEdited(addField(view, palette?.owner ?? null, f))
  }

  // Review: the server checks the type (a dry run: nothing is written).
  const checkKey = built ? JSON.stringify(built) : ''
  const check = useQuery<Check>({
    queryKey: ['schema-wizard-check', p.pid, p.schemaVersion, p.schemaOwner, checkKey],
    enabled: open && step === 4 && !!built && canWrite && !created,
    retry: false, staleTime: 30_000,
    queryFn: async (): Promise<Check> => {
      try {
        const result = live
          ? await p.papi.send<SchemaSaveResult>(`/schema/types/${encodeURIComponent(built!.name)}`, { method: 'PUT', body: built, query: { dryRun: 'true' } })
          : await p.papi.send<SchemaSaveResult>('/schema/deploy', { method: 'POST', body: { schema: { types: [...types.filter((t) => !t.plugin), built] }, dryRun: true } })
        return { status: 'ok', result }
      } catch (e) {
        if (e instanceof ApiError && e.code === 'invalid_schema' && Array.isArray(e.details)) return { status: 'invalid', issues: (e.details as DraftProblem[]).map((x) => ({ path: localPath(x.path), message: x.message, ...(x.hint ? { hint: x.hint } : {}) })) }
        return { status: 'error', message: describeError(e).title }
      }
    },
  })
  const state: Check = !built ? { status: 'idle' } : check.isFetching || check.isPending ? { status: 'checking' } : check.data ?? { status: 'idle' }

  const next = () => {
    if (stepProblems(step).length) { setShowProblems(true); return }
    setShowProblems(false)
    setStep((s) => Math.min(s + 1, STEPS.length - 1))
  }
  /** TES-758: Enter in the Title or the Name goes on, like Next (keyboard flow; not while an input method composes). */
  const enterNext = (e: KeyboardEvent<HTMLInputElement>) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); next() } }
  const create = async () => {
    if (!built) return
    setSaving(true)
    try {
      const r = await p.papi.send<SchemaSaveResult>(`/schema/types/${encodeURIComponent(built.name)}`, { method: 'PUT', body: built })
      toast.success(`${built.title ?? built.name} created · schema version ${r.version}`)
      await Promise.all([qc.invalidateQueries({ queryKey: qk.schema(p.pid) }), qc.invalidateQueries({ queryKey: structureKeys.all(p.pid) })])
      setCreated({ name: built.name, title: String(built.title ?? built.name), item: structureItemFor(built) as unknown as StructureItem })
      navigate(p.to('schema', built.name))
    } catch (e) { toastError(e) } finally { setSaving(false) }
  }

  const KindIcon = structureIcon(draft.icon)
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* Pinned to the top from sm up: the steps differ in height, and a centred dialog would move Next under the pointer. */}
      <DialogContent className="flex max-h-[92svh] flex-col gap-0 p-0 sm:top-[6svh] sm:max-h-[88svh] sm:max-w-3xl sm:translate-y-0" data-testid="new-type-wizard">
        <DialogHeader className="border-b px-5 pt-5 pb-4 text-left">
          <DialogTitle>{created ? 'Type created' : 'Add document type'}</DialogTitle>
          <DialogDescription>{created ? `${created.title} is part of the schema now.` : live ? 'Build a type step by step; the server checks it before anything is saved.' : 'Build a type step by step and get the code for your site: this schema is managed in code.'}</DialogDescription>
          {!created && (
            <ol className="mt-3 flex flex-wrap gap-1" aria-label="Steps">
              {STEPS.map((s, i) => (
                <li key={s}>
                  <button type="button" disabled={i > step} onClick={() => setStep(i)} aria-current={i === step ? 'step' : undefined}
                    className={cn('flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/60 disabled:cursor-default',
                      i === step ? 'border-primary bg-primary text-primary-foreground' : i < step ? 'border-transparent bg-accent text-accent-foreground hover:bg-accent/70' : 'text-muted-foreground')}>
                    {i < step ? <Check className="size-3" aria-hidden /> : <span className="tabular-nums" aria-hidden>{i + 1}</span>}{s}
                  </button>
                </li>
              ))}
            </ol>
          )}
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
          {created ? <Created created={created} added={structureAdded} onAdded={() => setStructureAdded(true)} onClose={() => onOpenChange(false)} /> : <>
            {step === 0 && (
              <div className="space-y-4" data-step="name">
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="wizard-title">Title</Label>
                    <Input id="wizard-title" autoFocus value={draft.title} placeholder="Meeting notes" onKeyDown={enterNext} aria-invalid={showProblems && problems.some((x) => x.path === 'title') || undefined}
                      onChange={(e) => update({ title: e.target.value, ...(nameEdited ? {} : { name: camelName(e.target.value) }) })} />
                    <p className="text-xs text-muted-foreground">What editors see in Content.</p>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="wizard-name">Name</Label>
                    <Input id="wizard-name" value={draft.name} placeholder="meetingNotes" onKeyDown={enterNext} className="font-mono" aria-invalid={showProblems && problems.some((x) => x.path === 'name') || undefined}
                      onChange={(e) => { setNameEdited(true); update({ name: e.target.value.replace(/\s+/g, '') }) }} />
                    <p className="text-xs text-muted-foreground">The <code>_type</code> in the API and in queries. It cannot change later without a migration.</p>
                  </div>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="wizard-description">Description <span className="font-normal text-muted-foreground">(optional)</span></Label>
                  <Textarea id="wizard-description" rows={2} value={draft.description ?? ''} placeholder="What the documents of this type are for" onChange={(e) => update({ description: e.target.value })} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="wizard-icon">Icon</Label>
                  <div><IconPicker id="wizard-icon" value={draft.icon} onChange={(icon) => { setIconTouched(true); update({ icon }) }} /></div>
                </div>
                {showProblems && <Problems list={stepProblems(0)} />}
                {!live && <CodeNotice owner={owner} />}
              </div>
            )}
            {step === 1 && (
              <div data-step="kind"><KindOptions value={draft.kind} onChange={setKind} /></div>
            )}
            {step === 2 && (
              <div className="space-y-2" data-step="options">
                {draft.kind !== 'form' && <OptionRow id="opt-private" title="Private" description="Never returned to the website or public tokens; only members and granted tokens read it." checked={draft.private} onChange={(v) => update({ private: v })} />}
                {draft.kind === 'form' && <Alert><Lock /><AlertTitle>Website forms are private</AlertTitle><AlertDescription>Submissions are only readable by your team; they arrive in the Submissions screen.</AlertDescription></Alert>}
                {draft.kind !== 'form' && (
                  <div className="flex flex-wrap items-start justify-between gap-3 rounded-lg border px-3 py-2.5">
                    <div className="min-w-0 flex-1 basis-56"><Label htmlFor="opt-translation" className="text-sm">Translation</Label><p className="mt-0.5 text-xs text-muted-foreground">
                      {draft.translation === 'field' ? 'One document; text fields hold a value per language.' : draft.translation === 'document' ? 'Each language is its own document, linked to the original.' : 'One language. You can add translations later.'}</p></div>
                    <Select value={draft.translation} onValueChange={(v) => update({ translation: v as TypeDraft['translation'] })}>
                      <SelectTrigger id="opt-translation" className="w-56"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">None</SelectItem>
                        <SelectItem value="field">Per field</SelectItem>
                        <SelectItem value="document" disabled={draft.kind === 'singleton'}>One document per language</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                )}
                {draft.kind !== 'form' && <OptionRow id="opt-featured" title="Featured image" description={fields.some((f) => f.type === 'image') ? `Uses the first image field (${String(fields.find((f) => f.type === 'image')!.name)}) in lists, references and share cards.` : 'Adds an image shown in lists, references and share cards.'} checked={draft.featuredImage} onChange={(v) => update({ featuredImage: v })} />}
                {draft.kind !== 'form' && draft.kind !== 'singleton' && <OptionRow id="opt-dates" title="Publishing dates" description="publishedAt is set on the first publish, updatedAt on every publish." checked={draft.dates} onChange={(v) => update({ dates: v })} />}
                {draft.kind === 'singleton' && <OptionRow id="opt-persite" title="One per website" description={p.project.settings.sites?.length ? 'A document for each website of this project.' : 'Add websites in Settings › Websites to use this.'} checked={!!draft.perSite} onChange={(v) => update({ perSite: v })} />}
                {(draft.kind === 'tree' || draft.kind === 'notion') && (
                  <div className="flex flex-wrap items-start justify-between gap-3 rounded-lg border px-3 py-2.5">
                    <div className="min-w-0 flex-1 basis-56"><Label htmlFor="opt-depth" className="text-sm">Nesting depth</Label><p className="mt-0.5 text-xs text-muted-foreground">How many levels pages may nest (1 to 20; empty: no limit).</p></div>
                    <Input id="opt-depth" type="number" min={1} max={20} className="w-24" value={draft.maxDepth ?? ''} onChange={(e) => update({ maxDepth: e.target.value === '' ? undefined : Number(e.target.value) })} />
                  </div>
                )}
                {showProblems && <Problems list={stepProblems(2)} />}
              </div>
            )}
            {step === 3 && (
              <div className="space-y-3" data-step="fields">
                <p className="text-sm text-muted-foreground">{KIND_INFO[draft.kind].title} starts with these fields. Add more from the palette, drag them into another order or into a group, and open a field to change it. You can do the same later in the type's builder.</p>
                {view && <FieldRows draft={view} ctx={bctx} issues={showProblems ? byField : new Map()} selected={selected} readOnly={false} actions={actions} />}
                {showProblems && <Problems list={stepProblems(3)} />}
              </div>
            )}
            {step === 4 && (
              <div className="space-y-4" data-step="review">
                <div className="flex items-center gap-3 rounded-lg border bg-muted/30 p-3">
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-background" aria-hidden><KindIcon className="size-4" /></span>
                  <div className="min-w-0"><p className="truncate text-sm font-medium">{draft.title || draft.name}</p><p className="text-xs text-muted-foreground"><code className="font-mono">{draft.name}</code> · {KIND_INFO[draft.kind].title} · {built?.fields.length ?? fields.length} fields{draft.private || draft.kind === 'form' ? ' · private' : ''}</p></div>
                </div>
                {problems.length > 0 ? <Problems list={problems} title="Fix these first" />
                  : <ServerCheck state={state} live={live} canWrite={canWrite} />}
                {!live && <CodeSteps name={draft.name} module={module} owner={owner} />}
                {live && <CodeBlock code={module} lang="ts" lineNumbers wrap={false} label="The type as code (separe.config.ts)" className="[&_pre]:max-h-80" testId="wizard-code" />}
              </div>
            )}
          </>}
        </div>

        {/* The field step's palette and the settings of the selected field (the builder's own). */}
        <Palette open={!!palette} onOpenChange={(o) => !o && setPalette(null)} items={items} onPick={pick} into={palette?.label} />
        <Sheet open={!!found && step === 3 && !created} onOpenChange={(o) => !o && setSelected(null)}>
          <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-md" data-testid="wizard-field-settings">
            <SheetHeader className="border-b"><SheetTitle>Field settings</SheetTitle><SheetDescription className="sr-only">Changes apply to the new type at once</SheetDescription></SheetHeader>
            {found && view && <FieldSettings key={found.node._k} draft={view} found={found} ctx={bctx} problems={byField.get(found.node._k) ?? []} readOnly={false}
              canLocalize={p.locales.length > 1 && draft.translation !== 'document' && draft.kind !== 'form'} canRename={false}
              update={(patch) => change((d) => updateField(d, found.node._k, patch))} replace={(json) => change((d) => replaceField(d, found.node._k, json))} rename={() => undefined} />}
          </SheetContent>
        </Sheet>

        {!created && (
          <DialogFooter className="flex-row items-center justify-between gap-2 border-t px-5 py-3 sm:justify-between">
            <Button variant="ghost" onClick={() => (step === 0 ? onOpenChange(false) : setStep(step - 1))}>{step === 0 ? 'Cancel' : <><ArrowLeft />Back</>}</Button>
            {step < STEPS.length - 1
              ? <Button onClick={next}>Next<ArrowRight /></Button>
              : live && canWrite
                ? <Button onClick={create} disabled={!built || saving || state.status === 'invalid' || state.status === 'checking'}>{saving ? <Loader2 className="animate-spin" /> : <Plus />}Create type</Button>
                : <Button variant="outline" onClick={() => onOpenChange(false)}>Done</Button>}
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  )
}

function Problems({ list, title }: { list: DraftProblem[]; title?: string }) {
  if (!list.length) return null
  return (
    <Alert variant="destructive" data-testid="wizard-problems">
      <CircleAlert />
      <AlertTitle>{title ?? (list.length === 1 ? 'One thing to fix' : `${list.length} things to fix`)}</AlertTitle>
      <AlertDescription><ul className="mt-1 list-disc space-y-0.5 pl-4">{list.map((x, i) => <li key={i}>{x.message}{x.hint && <span className="block opacity-80">{x.hint}</span>}</li>)}</ul></AlertDescription>
    </Alert>
  )
}

function ServerCheck({ state, live, canWrite }: { state: Check; live: boolean; canWrite: boolean }) {
  if (!canWrite) return <p className="text-xs text-muted-foreground">The server checks the type when it is deployed (you need the schema:write permission to check it here).</p>
  if (state.status === 'checking' || state.status === 'idle') return <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" aria-hidden />The server is checking the type…</p>
  if (state.status === 'error') return <Alert variant="destructive"><CircleAlert /><AlertTitle>Could not check the type</AlertTitle><AlertDescription>{state.message}</AlertDescription></Alert>
  if (state.status === 'invalid') return <Problems list={state.issues} title="The server refuses this type" />
  const w = state.result.warnings ?? []
  return (
    <div role="status" className="flex items-start gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-3 text-sm" data-testid="wizard-check-ok">
      <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden />
      <div className="min-w-0">
        <p className="font-medium">The server accepts this type</p>
        <p className="text-xs text-muted-foreground">{live ? 'Checked with a dry run; nothing is saved until you create it.' : <>Checked like <code>separe schema deploy</code> would (a dry run; nothing is written).</>}</p>
        {w.map((x, i) => <p key={i} className="mt-1 text-xs text-amber-700 dark:text-amber-300">{x.message}</p>)}
      </div>
    </div>
  )
}

/**
 * TES-686: on a schema managed in code the first step says what the wizard ends with: the code to add to the site, and
 * for an admin the other way (edit the schema in the Studio and create the type here; the draft is kept).
 */
function CodeNotice({ owner }: { owner: ReturnType<typeof useOwnerChange> }) {
  return (
    <div className="space-y-2 rounded-lg border bg-muted/30 p-3 text-sm" data-testid="wizard-code-notice">
      <p className="flex items-center gap-2 font-medium"><Lock className="size-4 shrink-0 text-muted-foreground" aria-hidden />This schema is managed in code</p>
      <ul className="space-y-2 text-xs text-muted-foreground">
        <li className="flex items-start gap-2"><FileCode2 className="mt-px size-3.5 shrink-0" aria-hidden /><span>You will get the code to add to your site. Nothing is saved here.</span></li>
        {owner.allowed && (
          <li className="flex items-start gap-2" data-testid="wizard-code-notice-takeover">
            <Unlock className="mt-px size-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 space-y-1.5"><span className="block">No repository? Edit the schema in the Studio and create the type here. What you entered stays.</span><TakeoverButton owner={owner} /></span>
          </li>
        )}
      </ul>
    </div>
  )
}

function TakeoverButton({ owner }: { owner: ReturnType<typeof useOwnerChange> }) {
  return <Button size="sm" variant="outline" disabled={owner.busy} onClick={() => void owner.change('live')}>{owner.busy ? <Loader2 className="animate-spin" /> : <Unlock />}Edit in the Studio</Button>
}

function CodeSteps({ name, module, owner }: { name: string; module: string; owner: ReturnType<typeof useOwnerChange> }) {
  return (
    <div className="space-y-4" data-testid="wizard-code-steps">
      <Alert>
        <Lock />
        <AlertTitle>Managed in code</AlertTitle>
        <AlertDescription>This schema comes from your site's <code>separe.config.ts</code>. The wizard does not change it: add the code below and deploy it.</AlertDescription>
      </Alert>
      {owner.allowed && (
        <div className="rounded-lg border border-dashed p-3 text-sm" data-testid="wizard-takeover">
          <p className="font-medium">No repository for this project?</p>
          <p className="mt-0.5 text-xs text-muted-foreground">Edit the schema in the Studio instead and create the type here. A later deploy from code then needs <code>--takeover</code>.</p>
          <div className="mt-2"><TakeoverButton owner={owner} /></div>
        </div>
      )}
      <ol className="space-y-4">
        <li className="space-y-2"><p className="text-sm"><span className="font-medium">1.</span> Save the type in your site, for example in <code>schema/{name || 'type'}.ts</code>:</p>
          <CodeBlock code={module} lang="ts" lineNumbers wrap={false} label={`schema/${name || 'type'}.ts`} className="[&_pre]:max-h-72" testId="wizard-code" /></li>
        <li className="space-y-2"><p className="text-sm"><span className="font-medium">2.</span> Add it to <code>schema</code> in <code>separe.config.ts</code>:</p>
          <CodeBlock lang="ts" label="separe.config.ts" code={`import { ${name || 'type'} } from './schema/${name || 'type'}'\n\nexport default defineConfig({\n  // …\n  schema: [/* your other types */, ${name || 'type'}],\n})`} /></li>
        <li className="space-y-2"><p className="text-sm"><span className="font-medium">3.</span> Preview the change and deploy it:</p>
          <CodeBlock lang="bash" label="Terminal" code={'npx separe schema diff     # what changes; nothing is saved\nnpx separe schema deploy   # apply it'} /></li>
      </ol>
    </div>
  )
}

/** After saving: where the type shows up, and adding it to a custom Content structure. */
function Created({ created, added, onAdded, onClose }: { created: { name: string; title: string; item: StructureItem }; added: boolean; onAdded: () => void; onClose: () => void }) {
  const p = useProject()
  const t = p.schema.types.find((x) => x.name === created.name)
  const isForm = !!t?.form
  const reach = useStructureReach({ name: created.name, title: created.item.title, icon: created.item.icon, singleton: created.item.kind === 'document' })
  const custom = reach.custom
  const reached = reach.reached
  const busy = reach.busy
  const st = { isPending: reach.pending }
  const addToStructure = async () => { if (await reach.add()) onAdded() }
  return (
    <div className="space-y-4" data-testid="wizard-created">
      <div className="flex items-start gap-3 rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-4">
        <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden />
        <div className="min-w-0 space-y-1 text-sm">
          <p className="font-medium">{created.title} (<code className="font-mono">{created.name}</code>) is saved.</p>
          <p className="text-muted-foreground">{isForm ? 'Submissions arrive in the Submissions screen. Set up notifications and allowed websites in its form settings.'
            : st.isPending ? 'Checking the Content structure…'
            : !custom ? 'It is in Content already: the default structure lists every type.'
            : reached || added ? 'It is in the Content structure.'
            : 'This project has its own Content structure, which does not open the new type yet.'}</p>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        {!isForm && custom && !reached && !added && (p.can('admin')
          ? <Button onClick={addToStructure} disabled={busy}>{busy ? <Loader2 className="animate-spin" /> : <Plus />}Add to Content</Button>
          : <p className="text-xs text-muted-foreground">Ask an admin to add it in Settings › Structure.</p>)}
        {isForm ? <Button variant="outline" asChild><Link to={p.to('submissions')}><Inbox />Open Submissions</Link></Button>
          : <Button variant="outline" asChild><Link to={p.to('content', created.name)} onClick={onClose}><FileText />Open in Content</Link></Button>}
        <Button variant="ghost" onClick={onClose}>Close</Button>
      </div>
    </div>
  )
}
