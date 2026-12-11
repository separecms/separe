// TES-517 (C5), TES-551 (W-G2): the saved AI actions ("Actions") of a document type (they were the AI Assist plugin's
// panel, then "saved instructions"): pick the whole document or a field, see the actions there, run, write, edit or
// delete one. Opened from "Save an action…" / "Manage actions…" in the ✨ menus. Placeholders are inserted with a
// picker; the instructions a prompt can name come from Settings › AI › Instructions.
import { useMemo, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Check, FileText, Globe, ImageIcon, Loader2, Pencil, Play, Plus, Search, Send, Sparkles, Star, Tag, Trash2, Zap, type LucideIcon } from 'lucide-react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { describeError } from '@/lib/api'
import { toastError } from '@/lib/toast'
import { fieldTitle, isPortableText } from '@/lib/schema'
import type { FieldDef, SchemaDef, TypeDef } from '@/lib/types'
import { ACTION_ICONS, actionKeys, actionsApi, useActions, type AiAction, type ActionTarget, type NamedInstruction } from '@/lib/ai-actions'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Switch } from '@/components/ui/switch'
import { Checkbox } from '@/components/ui/checkbox'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { EmptyState, ErrorState } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { cn } from '@/lib/utils'

export const ACTION_ICON: Record<string, LucideIcon> = { Sparkles, Pencil, FileText, Search, Globe, Image: ImageIcon, Tag, Zap, Star, Send }
export const actionIcon = (name: string | undefined) => ACTION_ICON[name ?? ''] ?? Sparkles

const SIMPLE = new Set(['string', 'text', 'url', 'email', 'slug', 'number', 'boolean', 'date', 'datetime'])
const excluded = (def: unknown) => (def as { options?: { aiAssist?: { exclude?: unknown } } } | undefined)?.options?.aiAssist?.exclude === true

function subFields(schema: SchemaDef | undefined, f: FieldDef): FieldDef[] | null {
  if (f.type === 'object' || f.type === 'image' || f.type === 'file') return f.fields ?? []
  const named = schema?.types.find((t) => t.name === f.type)
  return named?.type === 'object' && !excluded(named) ? named.fields ?? [] : null
}
const objectMembers = (schema: SchemaDef | undefined, f: FieldDef) => f.type !== 'array' ? [] : (f.of ?? []).filter((m) => !excluded(m) && m.type !== 'block')
  .map((m) => (m.type === 'object' ? m : schema?.types.find((t) => t.name === m.type && t.type === 'object'))).filter(Boolean)
/** What an action on this field targets: field, arrayItem, or null when it cannot be written. */
export function targetKind(schema: SchemaDef | undefined, f: FieldDef): ActionTarget | null {
  if (f.readOnly === true || f.hidden === true || excluded(f)) return null
  if (SIMPLE.has(f.type) || isPortableText(f) || f.type === 'image') return 'field'
  if (f.type === 'array') return (f.of ?? []).every((m) => m.type === 'string' && !m.name) ? 'field' : objectMembers(schema, f).length ? 'arrayItem' : null
  return subFields(schema, f) ? 'field' : null
}
export interface ActionTargetOption { path: string; label: string; kind: ActionTarget | 'document'; field?: FieldDef }
/** Where actions can sit: the document, top-level fields and the fields of objects one level down (seo.metaDescription). */
export function actionTargets(schema: SchemaDef | undefined, typeDef: TypeDef): ActionTargetOption[] {
  const out: ActionTargetOption[] = [{ path: '', label: 'Whole document', kind: 'document' }]
  for (const f of typeDef.fields ?? []) {
    if (excluded(f) || f.hidden === true) continue
    const k = targetKind(schema, f)
    if (k) out.push({ path: f.name, label: fieldTitle(f), kind: k, field: f })
    const sub = f.type !== 'image' && f.type !== 'array' ? subFields(schema, f) : null
    for (const s of sub ?? []) {
      const sk = targetKind(schema, s)
      if (sk && s.type !== 'object') out.push({ path: `${f.name}.${s.name}`, label: `${fieldTitle(f)} › ${fieldTitle(s)}`, kind: sk, field: s })
    }
  }
  return out
}
function placeholderFields(schema: SchemaDef | undefined, typeDef: TypeDef) {
  const out: { token: string; label: string }[] = []
  for (const f of typeDef.fields ?? []) {
    if (excluded(f)) continue
    out.push({ token: `{{field:${f.name}}}`, label: fieldTitle(f) })
    const sub = f.type !== 'array' ? subFields(schema, f) : null
    for (const s of sub ?? []) if (!excluded(s) && SIMPLE.has(s.type)) out.push({ token: `{{field:${f.name}.${s.name}}}`, label: `${fieldTitle(f)} › ${fieldTitle(s)}` })
    if (f.type === 'reference') {
      const t = schema?.types.find((x) => x.name === f.to?.[0]?.type)
      for (const s of t?.fields ?? []) if (!excluded(s) && ['string', 'text'].includes(s.type)) out.push({ token: `{{field:${f.name}->${s.name}}}`, label: `${fieldTitle(f)} → ${fieldTitle(s)}` })
    }
  }
  return out
}

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
  typeDef: TypeDef
  /** The field path to show first ('' = the document). */
  path: string
  /** Run an action on the open document (the ✨ review dialog); null when the person cannot run here. */
  onRun: ((action: AiAction) => void) | null
}

export function AiActionsDialog({ open, onOpenChange, typeDef, path: initial, onRun }: Props) {
  const p = useProject()
  const qc = useQueryClient()
  const options = useMemo(() => actionTargets(p.schema, typeDef), [p.schema, typeDef])
  const [path, setPath] = useState(initial)
  const [editing, setEditing] = useState<Partial<AiAction> | null>(null)
  const [lastInitial, setLastInitial] = useState(initial)
  if (initial !== lastInitial) { setLastInitial(initial); setPath(initial); setEditing(null) }
  const target = options.find((o) => o.path === path) ?? options[0]
  const list = useActions(p.pid, p.ds, typeDef.name, open)
  const here = (list.data?.actions ?? []).filter((i) => i.path === target.path)
  const remove = async (ins: AiAction) => {
    if (!(await confirmDialog({ title: `Delete “${ins.title}”?`, description: ins.visibility === 'shared' ? 'Everyone in the project loses this action.' : 'Only you used it.', confirmLabel: 'Delete', destructive: true }))) return
    try {
      await actionsApi(p.pid, p.ds).remove(ins.id)
      await qc.invalidateQueries({ queryKey: actionKeys.all(p.pid, p.ds) })
      toast.success('Action deleted')
    } catch (e) { toastError(e) }
  }
  const canShare = !!list.data?.canShare
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) setEditing(null); onOpenChange(o) }}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-xl" data-testid="ai-actions">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Sparkles className="size-4 text-brand" aria-hidden />Actions</DialogTitle>
          <DialogDescription>AI actions saved for {typeDef.title ?? typeDef.name} documents. They show in the ✨ menu of the field or the document, and every run is a suggestion you review.</DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="ai-action-target">Action for</Label>
          <Select value={target.path || '__doc'} onValueChange={(x) => { setPath(x === '__doc' ? '' : x); setEditing(null) }}>
            <SelectTrigger id="ai-action-target" className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>{options.map((o) => <SelectItem key={o.path || '__doc'} value={o.path || '__doc'}>{o.label}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        {editing ? (
          <ActionEditor key={editing.id ?? 'new'} draft={editing} typeDef={typeDef} target={target} instructions={list.data?.instructions ?? []} canShare={canShare} onDone={() => setEditing(null)} />
        ) : list.isLoading ? (
          <div className="space-y-2" aria-busy="true">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-12 w-full" />)}</div>
        ) : list.error ? (
          <ErrorState error={list.error} onRetry={() => list.refetch()} />
        ) : (
          <div className="space-y-4">
            {here.length === 0 ? (
              <EmptyState icon={Sparkles} title="No actions yet" size="compact">
                {target.path ? `Save one for ${target.label}: it shows in the field's ✨ menu.` : 'Save one for the whole document: it shows in the ✨ menu at the top of the editor.'}
              </EmptyState>
            ) : (
              <ul className="divide-y rounded-lg border" aria-label="Actions">
                {here.map((ins) => {
                  const Icon = actionIcon(ins.icon)
                  const mayEdit = ins.mine || canShare
                  return (
                    <li key={ins.id} className="flex min-w-0 items-center gap-2.5 px-3 py-2" data-testid="ai-action">
                      <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-medium">{ins.title}</div>
                        <div className="mt-0.5 flex flex-wrap gap-1">
                          <Badge variant="secondary" className="h-5 px-1.5 text-[11px] font-normal">{ins.visibility === 'shared' ? 'Shared' : 'Only you'}</Badge>
                          {ins.needsInput && <Badge variant="outline" className="h-5 px-1.5 text-[11px] font-normal">asks for input</Badge>}
                          {ins.target === 'arrayItem' && <Badge variant="outline" className="h-5 px-1.5 text-[11px] font-normal">adds an item</Badge>}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center">
                        {onRun && <IconButton label={`Run ${ins.title}`} onClick={() => { onOpenChange(false); onRun(ins) }}><Play /></IconButton>}
                        {mayEdit && <IconButton label={`Edit ${ins.title}`} onClick={() => setEditing(ins)}><Pencil /></IconButton>}
                        {mayEdit && <IconButton label={`Delete ${ins.title}`} onClick={() => remove(ins)}><Trash2 /></IconButton>}
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
            <Button variant="outline" className="w-full" onClick={() => setEditing({})} disabled={!list.data?.canWrite} data-testid="ai-action-new"><Plus />New action</Button>
            <div className="space-y-1.5 border-t pt-3">
              <p className="text-xs font-medium text-muted-foreground">Instructions</p>
              {(list.data?.instructions ?? []).length === 0
                ? <p className="text-xs text-muted-foreground">Brand voice, house rules and reference notes. Always-on ones join every run; a prompt names the others with {'{{instruction:<slug>}}'}.</p>
                : <ul className="flex flex-wrap gap-1.5">{list.data!.instructions.map((c) => <li key={c.slug}><Badge variant="outline" className="h-6 gap-1 font-normal">{c.title}{c.activation === 'always' && <span className="text-muted-foreground">(every run)</span>}</Badge></li>)}</ul>}
              <Link to={p.to('settings', 'ai', 'instructions')} className="text-xs underline underline-offset-2" onClick={() => onOpenChange(false)}>Instructions in Settings › AI</Link>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <Tooltip><TooltipTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={label} onClick={onClick}>{children}</Button></TooltipTrigger><TooltipContent>{label.split(' ')[0]}</TooltipContent></Tooltip>
  )
}

function PlaceholderPicker({ groups, onPick }: { groups: { label: string; items: { token: string; label: string }[] }[]; onPick: (token: string) => void }) {
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild><Button type="button" variant="outline" size="sm" aria-label="Insert a placeholder"><Plus />Insert</Button></PopoverTrigger>
      <PopoverContent align="end" className="max-h-80 w-72 max-w-[calc(100vw-2rem)] overflow-y-auto p-1">
        {groups.filter((g) => g.items.length).map((g) => (
          <div key={g.label} role="group" aria-label={g.label} className="py-1">
            <div className="px-2 py-1 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">{g.label}</div>
            {g.items.map((it) => (
              <button key={it.token} type="button" className="flex w-full min-w-0 flex-col items-start rounded-sm px-2 py-1.5 text-left text-sm outline-none hover:bg-accent focus-visible:bg-accent" onClick={() => { onPick(it.token); setOpen(false) }}>
                <span className="w-full truncate">{it.label}</span><code className="w-full truncate font-mono text-[11px] text-muted-foreground">{it.token}</code>
              </button>
            ))}
          </div>
        ))}
      </PopoverContent>
    </Popover>
  )
}

export function ActionEditor({ draft, typeDef, target, instructions, canShare, onDone }: { draft: Partial<AiAction>; typeDef: TypeDef; target: ActionTargetOption; instructions: NamedInstruction[]; canShare: boolean; onDone: () => void }) {
  const p = useProject()
  const qc = useQueryClient()
  const [v, setV] = useState({ title: draft.title ?? '', prompt: draft.prompt ?? '', icon: draft.icon ?? 'Sparkles', visibility: draft.visibility ?? 'private' as 'private' | 'shared', fields: draft.fields ?? null as string[] | null })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const ref = useRef<HTMLTextAreaElement>(null)
  const doc = target.kind === 'document'
  const writable = useMemo(() => (doc ? (typeDef.fields ?? []).filter((f) => !excluded(f) && !f.deprecated && targetKind(p.schema, f) === 'field' && (SIMPLE.has(f.type) || isPortableText(f) || f.type === 'array')) : []), [typeDef, p.schema, doc])
  const groups = [
    { label: 'This field', items: target.path ? [{ token: '{{value}}', label: `Current value of ${target.label}` }] : [] },
    { label: 'Document fields', items: placeholderFields(p.schema, typeDef) },
    { label: 'Document', items: [{ token: '{{document}}', label: 'The whole document' }, { token: '{{locale}}', label: 'The language it writes' }, { token: '{{input}}', label: 'Input when it runs' }] },
    { label: 'Instructions', items: instructions.map((c) => ({ token: `{{instruction:${c.slug}}}`, label: c.title })) },
  ]
  const insert = (token: string) => {
    const el = ref.current
    const at = el?.selectionStart ?? v.prompt.length
    const end = el?.selectionEnd ?? at
    setV({ ...v, prompt: v.prompt.slice(0, at) + token + v.prompt.slice(end) })
    requestAnimationFrame(() => { if (el) { el.focus(); el.setSelectionRange(at + token.length, at + token.length) } })
  }
  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true); setError(null)
    const body = { title: v.title, prompt: v.prompt, icon: v.icon, visibility: v.visibility, type: typeDef.name, ...(target.path ? { path: target.path } : {}), target: (doc ? 'document' : target.kind) as ActionTarget, ...(doc ? { fields: v.fields } : {}) }
    try {
      const a = actionsApi(p.pid, p.ds)
      if (draft.id) await a.update(draft.id, body); else await a.create(body)
      await qc.invalidateQueries({ queryKey: actionKeys.all(p.pid, p.ds) })
      toast.success(draft.id ? 'Action saved' : 'Action created')
      onDone()
    } catch (err) { setError(err) } finally { setBusy(false) }
  }
  const fieldOn = (n: string) => !v.fields || v.fields.includes(n)
  const toggleField = (n: string, on: boolean) => {
    const all = writable.map((f) => f.name)
    const cur = v.fields ?? all
    const next = on ? [...new Set([...cur, n])] : cur.filter((x) => x !== n)
    setV({ ...v, fields: next.length === all.length ? null : next })
  }
  return (
    <form className="space-y-4" onSubmit={save} aria-label={draft.id ? 'Edit action' : 'New action'}>
      <div className="space-y-1.5"><Label htmlFor="ai-action-title">Name</Label><Input id="ai-action-title" value={v.title} maxLength={80} required autoFocus placeholder="e.g. Punchy headline" onChange={(e) => setV({ ...v, title: e.target.value })} /></div>
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2"><Label htmlFor="ai-action-prompt">Prompt</Label><PlaceholderPicker groups={groups} onPick={insert} /></div>
        <Textarea id="ai-action-prompt" ref={ref} rows={6} value={v.prompt} maxLength={4000} required onChange={(e) => setV({ ...v, prompt: e.target.value })}
          placeholder={doc ? 'e.g. Fill in the post from {{field:title}}. Follow {{instruction:brand-voice}}.' : 'e.g. Rewrite {{value}} as a headline of at most 60 characters.'} />
        <p className="text-xs text-muted-foreground">Field values go to the model as data next to the prompt, read with your permissions. Named instructions join the AI's instructions.</p>
      </div>
      {doc && writable.length > 0 && (
        <fieldset className="space-y-1.5">
          <legend className="text-sm font-medium">Fields it may write</legend>
          <div className="grid gap-1.5 sm:grid-cols-2">
            {writable.map((f) => <label key={f.name} className="flex min-w-0 items-center gap-2 text-sm"><Checkbox checked={fieldOn(f.name)} onCheckedChange={(on) => toggleField(f.name, on === true)} /><span className="truncate">{fieldTitle(f)}</span></label>)}
          </div>
        </fieldset>
      )}
      <div className="space-y-1.5">
        <span className="text-sm font-medium" id="ai-action-icon">Icon</span>
        <div className="flex flex-wrap gap-1" role="radiogroup" aria-labelledby="ai-action-icon">
          {ACTION_ICONS.map((n) => { const I = actionIcon(n); return (
            <button key={n} type="button" role="radio" aria-checked={v.icon === n} aria-label={n} onClick={() => setV({ ...v, icon: n })}
              className={cn('flex size-8 items-center justify-center rounded-md border outline-none focus-visible:ring-3 focus-visible:ring-ring/50', v.icon === n ? 'border-primary bg-accent' : 'hover:bg-accent')}><I className="size-4" /></button>
          ) })}
        </div>
      </div>
      <label className="flex items-start gap-3">
        <Switch checked={v.visibility === 'shared'} disabled={!canShare && v.visibility !== 'shared'} onCheckedChange={(on) => setV({ ...v, visibility: on ? 'shared' : 'private' })} aria-label="Visible to everyone in the project" />
        <span className="text-sm"><span className="block font-medium">Visible to everyone</span><span className="text-xs text-muted-foreground">{canShare ? 'Off: only you see and run it.' : 'Sharing needs the publish permission.'}</span></span>
      </label>
      {error != null && <Alert variant="destructive"><AlertTitle>{describeError(error).title}</AlertTitle>{describeError(error).description && <AlertDescription>{describeError(error).description}</AlertDescription>}</Alert>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onDone} disabled={busy}>Cancel</Button>
        <Button type="submit" disabled={busy || !v.title.trim() || !v.prompt.trim()} data-testid="ai-action-save">{busy ? <Loader2 className="animate-spin" /> : <Check />}{draft.id ? 'Save' : 'Create'}</Button>
      </div>
    </form>
  )
}
