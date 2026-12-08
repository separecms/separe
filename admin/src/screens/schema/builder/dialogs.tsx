// Type builder: the guided steps. Rename a saved field (the server moves its values), remove a field (the server says
// how many documents hold a value first), a new taxonomy (attached to types in the same save) and the AI dialog
// (describe a type, or ask for more fields).
import { useEffect, useId, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, CircleAlert, Loader2, Sparkles } from 'lucide-react'
import { toast } from 'sonner'
import { FIELD_NAME_HINT, camelName, uniqueName, type Json } from '@separecms/type-editor'
import { FIELD_NAME_RE, typeNameProblem } from '@separecms/schema-builder'
import { useProject } from '@/lib/project'
import { qk } from '@/lib/queries'
import { ApiError } from '@/lib/api'
import type { SchemaDef, SchemaSaveResult, TypeDef } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Checkbox } from '@/components/ui/checkbox'
import { Textarea } from '@/components/ui/textarea'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Skeleton } from '@/components/ui/skeleton'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { toastError } from '@/lib/toast'
import { plural } from '@/lib/format'

const message = (e: unknown) => (e instanceof ApiError ? `${e.message}${e.hint ? `. ${e.hint}` : ''}` : e instanceof Error ? e.message : 'Something went wrong')

function Problem({ error }: { error: unknown }) {
  return <Alert variant="destructive"><CircleAlert /><AlertTitle>{error instanceof ApiError ? error.message : 'That did not work'}</AlertTitle>{error instanceof ApiError && error.hint && <AlertDescription>{error.hint}</AlertDescription>}</Alert>
}

// ------------------------------------------------------------------------------------------------ rename

interface RenameDry { datasets: { dataset: string; scanned: number; changed: number }[]; sites?: { type: string; path: string }[]; profiles?: number }

/**
 * Rename a saved field through `rename_field`: a dry run with the document counts, then the move. `field.path` is the
 * field's place in the type ("title", "seo.title", "steps[step].title"); for a reusable group (`group`) the values move
 * in every type that uses or includes it, and the dialog lists those places.
 */
export function RenameDialog({ type, group, field, taken, onOpenChange, onRenamed }: {
  type: string; group?: boolean; field: { name: string; title: string; path: string } | null; taken: string[]; onOpenChange: (o: boolean) => void; onRenamed: (fromPath: string, to: string) => void
}) {
  const p = useProject()
  const qc = useQueryClient()
  const id = useId()
  const [to, setTo] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { setTo(field?.name ?? '') }, [field?.name, field?.path])
  const problem = !field || to === field.name ? null : !FIELD_NAME_RE.test(to) ? FIELD_NAME_HINT : taken.includes(to) ? `Another field is named "${to}"` : null
  const ready = !!field && !!to && to !== field.name && !problem
  const dry = useQuery({
    queryKey: ['rename-dry', p.pid, type, field?.path, to], enabled: ready, retry: false, staleTime: 0, gcTime: 0,
    queryFn: () => p.papi.send<RenameDry>('/migrate/rename-field', { method: 'POST', body: { type, from: field!.path, to, dryRun: true } }),
  })
  const docs = dry.data?.datasets.reduce((n, d) => n + d.changed, 0) ?? 0
  const withDocs = dry.data?.datasets.filter((d) => d.changed > 0) ?? []
  const sites = dry.data?.sites ?? []
  const people = dry.data?.profiles ?? 0 // the profile type: values on people's profiles
  const nested = !!field && field.path !== field.name
  const run = async () => {
    if (!field) return
    setBusy(true)
    try {
      await p.papi.send('/migrate/rename-field', { method: 'POST', body: { type, from: field.path, to } })
      onRenamed(field.path, to)
      await qc.invalidateQueries({ queryKey: qk.schema(p.pid) })
      for (const k of ['docs', 'issues', 'overview']) qc.invalidateQueries({ queryKey: [k, p.pid] })
      toast.success(`Renamed ${field.name} to ${to}`, { description: docs ? `${plural(docs, 'document')} updated. A snapshot was taken first.` : 'No document had a value.' })
      onOpenChange(false)
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <Dialog open={!!field} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent className="sm:max-w-md" data-testid="rename-dialog">
        <DialogHeader>
          <DialogTitle>Rename “{field?.title}”</DialogTitle>
          <DialogDescription>The name is the key in the API. Renaming changes the schema and moves the values in every document, in every dataset{group ? ', of every type that uses this group' : ''}. It happens right away, separately from your other changes.</DialogDescription>
        </DialogHeader>
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (ready && dry.data && !busy) void run() }}>
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-to`}>New name</Label>
            <Input id={`${id}-to`} autoFocus value={to} className="font-mono text-sm" aria-invalid={!!problem || undefined} onChange={(e) => setTo(e.target.value.replace(/\s+/g, ''))} />
            {nested && <p className="text-xs text-muted-foreground">Where it is: <code>{field?.path}</code></p>}
            {problem && <p role="alert" className="text-xs text-destructive">{problem}</p>}
          </div>
          {ready && (dry.isError ? <Problem error={dry.error} />
            : dry.data ? (
              <div role="status" data-testid="rename-impact" className="rounded-lg border bg-muted/30 p-3 text-sm">
                <p className="font-medium">{docs ? `${plural(docs, 'document')} will be updated` : 'No document has a value in this field'}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {docs ? <>{withDocs.map((d) => `${d.dataset}: ${d.changed}`).join(' · ')}. A snapshot of the datasets is taken first, so the rename can be undone from Backups.</> : people ? null : 'Only the schema changes.'}
                  {' '}Website code and queries that read <code>{field?.name}</code> need the new name.
                </p>
                {people > 0 && <p className="mt-1 text-xs text-muted-foreground" data-testid="rename-profiles">{plural(people, 'profile')} {people === 1 ? 'holds' : 'hold'} a value in this field. The values move too; snapshots do not cover profiles.</p>}
                {group && (sites.length > 0
                  ? <p className="mt-1 text-xs text-muted-foreground" data-testid="rename-sites">Used in: {sites.slice(0, 8).map((s, i) => <span key={`${s.type}.${s.path}`}>{i ? ', ' : ''}<code>{s.type}.{s.path}</code></span>)}{sites.length > 8 ? ` and ${sites.length - 8} more` : ''}.</p>
                  : <p className="mt-1 text-xs text-muted-foreground" data-testid="rename-sites">No type uses this group yet.</p>)}
              </div>
            ) : <Skeleton className="h-16" />)}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>Cancel</Button>
            <Button type="submit" disabled={!ready || !dry.data || busy}>{busy && <Loader2 className="animate-spin" />}Rename field</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

// ------------------------------------------------------------------------------------------------ remove

/** Remove a saved field: the server's dry run of the saved type without it says how many documents hold a value. */
export function RemoveDialog({ type, field, candidate, onOpenChange, onConfirm }: {
  type: string; field: { title: string; path: string } | null
  /** The saved type without the field (null: the field is nested where the server cannot count). */
  candidate: Json | null; onOpenChange: (o: boolean) => void; onConfirm: () => void
}) {
  const p = useProject()
  const dry = useQuery({
    queryKey: ['remove-dry', p.pid, type, field?.path, p.schemaVersion], enabled: !!field && !!candidate, retry: false, staleTime: 0, gcTime: 0,
    queryFn: () => p.papi.send<SchemaSaveResult>(`/schema/types/${type}`, { method: 'PUT', query: { dryRun: true }, body: candidate }),
  })
  const warning = dry.data?.warnings?.find((w) => w.code === 'fields_removed_with_data')
  const count = warning?.counts?.[`${type}.${field?.path}`] ?? Object.values(warning?.counts ?? {}).reduce((a, b) => a + b, 0)
  const failing = Object.values(dry.data?.impact ?? {}).reduce((n, i) => n + i.wouldFail, 0)
  return (
    <Dialog open={!!field} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md" data-testid="remove-dialog">
        <DialogHeader>
          <DialogTitle>Remove “{field?.title}”?</DialogTitle>
          <DialogDescription>The field leaves the form and the schema when you save. You can undo this until then.</DialogDescription>
        </DialogHeader>
        {!candidate ? <p className="rounded-lg border bg-muted/30 p-3 text-sm text-muted-foreground">Documents that hold a value keep it, but it is no longer part of the schema. The review before saving counts them.</p>
          : dry.isError ? <Problem error={dry.error} />
          : !dry.data ? <Skeleton className="h-20" />
          : count > 0 ? (
            <Alert className="border-amber-500/40 text-amber-800 dark:text-amber-300 [&>svg]:text-amber-600" data-testid="remove-impact">
              <AlertTriangle />
              <AlertTitle>{plural(count, 'document has', 'documents have')} a value in this field</AlertTitle>
              <AlertDescription>The values are kept in the documents and stay readable in queries, but editors no longer see them and the schema no longer describes them. To keep the content under another name, cancel and use Rename instead.{failing > 0 && ` ${plural(failing, 'document')} would fail validation afterwards.`}</AlertDescription>
            </Alert>
          ) : <p role="status" data-testid="remove-impact" className="rounded-lg border bg-muted/30 p-3 text-sm">No document has a value in this field. Nothing is lost.</p>}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button variant="destructive" disabled={!!candidate && dry.isPending} onClick={() => { onConfirm(); onOpenChange(false) }}>Remove field</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ------------------------------------------------------------------------------------------------ new taxonomy

/** A new taxonomy in a few clicks, attached to the chosen types as a field in the same save (PUT /schema, dry run first). */
export function NewTaxonomyDialog({ open, onOpenChange, onCreated }: { open: boolean; onOpenChange: (o: boolean) => void; onCreated: (name: string) => void }) {
  const p = useProject()
  const qc = useQueryClient()
  const id = useId()
  const [title, setTitle] = useState('')
  const [name, setName] = useState('')
  const [nameEdited, setNameEdited] = useState(false)
  const [hierarchical, setHierarchical] = useState(false)
  const [attach, setAttach] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  useEffect(() => { if (open) { setTitle(''); setName(''); setNameEdited(false); setHierarchical(false); setAttach([]); setError(null) } }, [open])
  const stored = p.storedSchema.types
  const targets = stored.filter((t) => t.type === 'document' && !t.taxonomy && !t.form && !t.plugin)
  const nameIssue = name ? typeNameProblem(name, p.schema.types.map((t) => t.name)) : null
  const ready = !!title.trim() && !!name && !nameIssue
  const create = async () => {
    setBusy(true); setError(null)
    try {
      const tax = { name, type: 'document', title: title.trim(), icon: 'tags', taxonomy: hierarchical ? { hierarchical: true } : {}, fields: [] } as unknown as TypeDef
      const types = stored.map((t) => {
        if (!attach.includes(t.name)) return t
        const field = { name: uniqueName(t.fields as unknown as Json[], camelName(title) || name), title: title.trim(), type: 'array', of: [{ type: 'reference', to: [{ type: name }] }] }
        return { ...t, fields: [...t.fields, field] } as TypeDef
      })
      const next: SchemaDef = { types: [...types, tax] }
      const dry = await p.papi.putSchema(next, { dryRun: true })
      if (dry.forceRequired) throw new Error('Adding the taxonomy would make existing documents fail validation. Create it without attaching it to types, then add the field in the builder.')
      await p.papi.putSchema(next)
      await qc.invalidateQueries({ queryKey: qk.schema(p.pid) })
      toast.success(`Taxonomy ${title.trim()} created`, { description: attach.length ? `Added as a field to ${plural(attach.length, 'type')}. Add its terms in Content.` : 'Add its terms in Content, then use it as a field in a type.' })
      onOpenChange(false)
      onCreated(name)
    } catch (e) { setError(e) } finally { setBusy(false) }
  }
  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent className="flex max-h-[90svh] flex-col sm:max-w-lg" data-testid="new-taxonomy">
        <DialogHeader>
          <DialogTitle>New taxonomy</DialogTitle>
          <DialogDescription>A taxonomy is a list of terms that classify content: categories, regions, product lines. Editors pick terms in a field; the terms are managed in Content.</DialogDescription>
        </DialogHeader>
        <form className="min-h-0 flex-1 space-y-4 overflow-y-auto" onSubmit={(e) => { e.preventDefault(); if (ready && !busy) void create() }}>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5"><Label htmlFor={`${id}-title`}>Title</Label><Input id={`${id}-title`} autoFocus value={title} placeholder="Category" onChange={(e) => { setTitle(e.target.value); if (!nameEdited) setName(camelName(e.target.value)) }} /></div>
            <div className="space-y-1.5"><Label htmlFor={`${id}-name`}>Name</Label><Input id={`${id}-name`} value={name} placeholder="category" className="font-mono text-xs" aria-invalid={!!nameIssue || undefined} onChange={(e) => { setNameEdited(true); setName(e.target.value.replace(/\s+/g, '')) }} />
              {nameIssue && <p role="alert" className="text-xs text-destructive">{nameIssue}</p>}</div>
          </div>
          <div className="flex items-start justify-between gap-3 rounded-lg border p-3">
            <div><Label htmlFor={`${id}-hier`}>Terms nest under each other</Label><p className="mt-0.5 text-xs text-muted-foreground">A hierarchy, like Europe › Slovakia › Bratislava. Off: a flat list, like tags.</p></div>
            <Switch id={`${id}-hier`} checked={hierarchical} onCheckedChange={setHierarchical} />
          </div>
          <div className="space-y-1.5">
            <Label id={`${id}-attach`}>Use it in</Label>
            <p className="text-xs text-muted-foreground">Each chosen type gets a field where editors pick several terms. You can change or add this later in the builder.</p>
            <div role="group" aria-labelledby={`${id}-attach`} className="max-h-44 space-y-0.5 overflow-y-auto rounded-lg border p-1">
              {targets.map((t) => (
                <label key={t.name} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-accent">
                  <Checkbox checked={attach.includes(t.name)} onCheckedChange={(c) => setAttach((a) => (c ? [...a, t.name] : a.filter((x) => x !== t.name)))} />
                  <span className="min-w-0 flex-1 truncate">{t.title ?? t.name}</span><code className="font-mono text-[11px] text-muted-foreground">{t.name}</code>
                </label>
              ))}
              {!targets.length && <p className="p-2 text-sm text-muted-foreground">No document types yet. Create the taxonomy now and add it to a type later.</p>}
            </div>
          </div>
          {error != null && (error instanceof ApiError && Array.isArray(error.details)
            ? <Alert variant="destructive"><CircleAlert /><AlertTitle>The schema check found a problem</AlertTitle><AlertDescription><ul>{(error.details as { path: string; message: string }[]).map((d, i) => <li key={i}>{d.message}</li>)}</ul></AlertDescription></Alert>
            : <Alert variant="destructive"><CircleAlert /><AlertTitle>{message(error)}</AlertTitle></Alert>)}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>Cancel</Button>
            <Button type="submit" disabled={!ready || busy}>{busy && <Loader2 className="animate-spin" />}Create taxonomy</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

// ------------------------------------------------------------------------------------------------ AI

export interface TypeProposal {
  definition: Json; mode: 'new' | 'fields'; added: string[]; skipped: string[]; notes: string
  problems: { path: string; message: string }[]; dryRun: SchemaSaveResult | null; owner: 'code' | 'live'; code: string; model: string | null
}

const EXAMPLES = ['Events with a date, a venue, speakers and a ticket link', 'A product with a price, photos, a category and technical details', 'Team members with a photo, a role, a short bio and social links']
const MORE = ['An SEO title and description', 'A reading time and a difficulty level', 'A list of frequently asked questions']

/** Describe a type in words (or, with `type`, ask for more fields). The proposal opens in the builder; nothing is saved here. */
export function AiDialog({ open, onOpenChange, type, onProposal }: { open: boolean; onOpenChange: (o: boolean) => void; type?: { name: string; title: string }; onProposal: (r: TypeProposal) => void }) {
  const p = useProject()
  const id = useId()
  const [prompt, setPrompt] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  useEffect(() => { if (open) { setPrompt(''); setError(null) } }, [open])
  const ask = async () => {
    setBusy(true); setError(null)
    try {
      const r = await p.papi.send<TypeProposal>('/schema/propose', { method: 'POST', body: { prompt: prompt.trim(), ...(type ? { type: type.name } : {}) } })
      onOpenChange(false)
      onProposal(r)
    } catch (e) { setError(e) } finally { setBusy(false) }
  }
  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent className="sm:max-w-lg" data-testid="ai-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Sparkles className="size-4 text-primary" aria-hidden />{type ? `Suggest fields for ${type.title}` : 'Describe a type'}</DialogTitle>
          <DialogDescription>{type
            ? 'Say what is missing. The suggested fields appear in the builder, marked, for you to accept, change or discard.'
            : 'Say what the content is and what editors fill in. The proposed type opens in the builder for you to review. Nothing is saved until you save it.'}</DialogDescription>
        </DialogHeader>
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (prompt.trim() && !busy) void ask() }}>
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-prompt`}>{type ? 'What should be added?' : 'What is the content?'}</Label>
            <Textarea id={`${id}-prompt`} autoFocus rows={4} maxLength={4000} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder={(type ? MORE : EXAMPLES)[0]}
              onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && prompt.trim() && !busy) { e.preventDefault(); void ask() } }} />
          </div>
          <div className="flex flex-wrap gap-1.5" aria-label="Examples">
            {(type ? MORE : EXAMPLES).map((x) => <Button key={x} type="button" variant="outline" size="xs" className="h-auto max-w-full py-1 text-left whitespace-normal" onClick={() => setPrompt(x)}>{x}</Button>)}
          </div>
          {error != null && <div data-testid="ai-error"><Problem error={error} /></div>}
          <p className="text-xs text-muted-foreground">Your description and the names of this schema's types go to the project's AI model. The call counts toward the AI budget and is logged.</p>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>Cancel</Button>
            <Button type="submit" disabled={!prompt.trim() || busy}>{busy ? <Loader2 className="animate-spin" /> : <Sparkles />}{busy ? 'Thinking…' : type ? 'Suggest fields' : 'Propose a type'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
