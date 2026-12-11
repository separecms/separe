// TT, TES-517 C13: the Export and Import dialogs for selected documents and media. Both use the one Separe archive
// (.tar.gz, the dataset export with a selection: POST /v1/projects/:pid/export). Import: pick or drop the archive →
// dry-run plan → options → Import → summary with links (POST /p/:pid/v1/import/:dataset, through the write pipeline).
// TES-622: the one import of the Studio (also Settings › Export / Import): Separe and Sanity exports and NDJSON; admins
// may also apply the archive's schema and settings.
import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { Link } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, Download, FileArchive, FileText, Image as ImageIcon, Loader2, Upload } from 'lucide-react'
import { toast } from 'sonner'
import { useProject, type ProjectCtxValue } from '@/lib/project'
import { ApiError, api, getCsrf, studioHeaders } from '@/lib/api'
import { qk } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Skeleton } from '@/components/ui/skeleton'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { ErrorState } from '@/components/app/common'
import { itemsStore, type ItemsDialog } from './store'
import { saveResponse } from '@/lib/download'
import { formatBytes } from '@/lib/format'
import { TONE_CLASS } from '@/lib/tone'

type Status = 'create' | 'update' | 'unchanged' | 'skip' | 'error'
interface PlanItem { kind: 'document' | 'asset'; id: string; targetId: string; type: string; title: string | null; status: Status; reason?: string; message?: string; existing?: boolean; issues?: { path: string; code: string; level: string; message: string }[] }
interface ImportResult {
  dryRun: boolean; format: 'separe' | 'sanity' | 'ndjson'; dataset: string; conflict: Conflict; as: As
  source: { projectId: string; dataset: string } | null
  schema: { applied: 'applied' | 'unchanged' | 'none' }; settings: boolean; safetySnapshot?: string; renamedIds?: Record<string, string>
  counts: Record<Status, number>; items: PlanItem[]; missingReferences: { from: string; to: string; asset: boolean }[]; warnings: string[]
}
interface ImportOptions { dryRun: boolean; conflict: Conflict; as: As; schema: boolean; settings: boolean }
type Conflict = 'skip' | 'overwrite' | 'newIds'
type As = 'draft' | 'published' | 'archive'

/** Downloads the archive of a selection (a POST, so a blob link instead of a plain <a href>; long id lists fit a body). */
async function downloadArchive(p: ProjectCtxValue, ids: string[], opts: { references: 'none' | 'direct'; drafts: boolean; assets: boolean; comments: boolean }) {
  const res = await fetch(`${p.papi.inst}/export`, {
    method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-csrf-token': getCsrf(), ...studioHeaders('', 'studio.items.export') },
    body: JSON.stringify({ dataset: p.ds, ids, references: opts.references, drafts: opts.drafts, assets: opts.assets, ...(opts.comments ? { comments: true } : {}) }),
  })
  if (!res.ok) {
    const e = await res.json().catch(() => null)
    throw new ApiError(res.status, e?.error ?? { message: `Export failed (${res.status})` })
  }
  await saveResponse(res, 'export.tar.gz')
}

const importArchive = (p: ProjectCtxValue, file: Blob, opts: ImportOptions) =>
  api<ImportResult>(`${p.papi.base}/import/${encodeURIComponent(p.ds)}`, {
    method: 'POST', raw: true, body: file, headers: { 'content-type': file.type || 'application/gzip' },
    query: { dryRun: opts.dryRun ? 1 : undefined, conflict: opts.conflict, as: opts.as, schema: opts.schema ? 1 : undefined, settings: opts.settings ? 1 : undefined },
  })

export default function ItemsDialogs() {
  const d = itemsStore.use()
  const close = () => itemsStore.set(null)
  return (
    <>
      <ExportDialog state={d?.mode === 'export' ? d : null} onClose={close} />
      <ImportDialog open={d?.mode === 'import'} onClose={close} />
    </>
  )
}

// ---------------------------------------------------------------- export

function ExportDialog({ state, onClose }: { state: Extract<ItemsDialog, { mode: 'export' }> | null; onClose: () => void }) {
  const p = useProject()
  const last = useRef(state)
  if (state) last.current = state
  const s = state ?? last.current
  const [refs, setRefs] = useState(false)
  const [assets, setAssets] = useState(true)
  const [publishedOnly, setPublishedOnly] = useState(false)
  const [withComments, setWithComments] = useState(false) // feat/comment-attachments: off by default (private)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  useEffect(() => { if (state) setError(null) }, [state])
  if (!s) return null
  const run = async () => {
    setBusy(true); setError(null)
    try {
      await downloadArchive(p, s.ids, { references: refs ? 'direct' : 'none', drafts: !publishedOnly, assets, comments: s.documents && p.moduleOn('comments') && withComments })
      toast.success(`Exported ${s.label}`, { description: 'Import the archive in any project with Import.' })
      onClose()
    } catch (e) { setError(e) } finally { setBusy(false) }
  }
  return (
    <Dialog open={!!state} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="sm:max-w-md" data-testid="items-export-dialog">
        <DialogHeader>
          <DialogTitle>Export {s.label}</DialogTitle>
          <DialogDescription>One archive (.tar.gz) with {s.documents ? 'the documents, the media they use' : 'the files'} and their metadata. Load it into this or another project with Import.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          {s.documents && <Option id="items-refs" label="Include referenced documents" checked={refs} onChange={setRefs}>Authors, categories and other documents these point to (one level).</Option>}
          {s.documents && <Option id="items-published" label="Published versions only" checked={publishedOnly} onChange={setPublishedOnly}>Off: drafts too. An import takes the draft when there is one.</Option>}
          <Option id="items-files" label="Include the files" checked={assets} onChange={setAssets}>Off: a smaller archive without the media files. It imports into a project that has the same files.</Option>
          {s.documents && p.moduleOn('comments') && <Option id="items-comments" label="Include comments" checked={withComments} onChange={setWithComments}>The documents' comment threads, with their files and reactions. Importing the archive into a project puts them back.</Option>}
          {s.documents && p.moduleOn('comments') && withComments && (
            <p className="flex items-start gap-1.5 rounded-md bg-amber-500/10 px-2.5 py-2 text-xs text-amber-800 dark:text-amber-300" role="note" data-testid="items-export-comments-warning">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />Comments are private: the archive holds their text, files and authors' names. Share it only with people who may read them.
            </p>
          )}
        </div>
        {error ? <ErrorState size="compact" error={error} /> : null}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={run} disabled={busy} data-testid="items-export-download">{busy ? <Loader2 className="animate-spin" /> : <Download />}Download archive</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function Option({ id, label, checked, onChange, children }: { id: string; label: string; checked: boolean; onChange: (v: boolean) => void; children: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0 space-y-0.5">
        <Label htmlFor={id}>{label}</Label>
        <p className="text-xs text-muted-foreground">{children}</p>
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </div>
  )
}

// ---------------------------------------------------------------- import

const STATUS: Record<Status, { label: string; done: string; cls: string }> = {
  create: { label: 'New', done: 'Created', cls: TONE_CLASS.ok },
  update: { label: 'Update', done: 'Updated', cls: TONE_CLASS.info },
  unchanged: { label: 'Unchanged', done: 'Unchanged', cls: TONE_CLASS.plain },
  skip: { label: 'Skip', done: 'Skipped', cls: TONE_CLASS.warn },
  error: { label: 'Error', done: 'Not imported', cls: TONE_CLASS.bad },
}

function ImportDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const p = useProject()
  const qc = useQueryClient()
  const [file, setFile] = useState<File | null>(null)
  const [conflict, setConflict] = useState<Conflict>('skip')
  const [as, setAs] = useState<As>('draft')
  const [schema, setSchema] = useState(false)
  const [settings, setSettings] = useState(false)
  const [plan, setPlan] = useState<ImportResult | null>(null)
  const [result, setResult] = useState<ImportResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [importing, setImporting] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [drag, setDrag] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const seq = useRef(0)
  const canPublish = p.can('content:publish')
  const admin = p.can('admin')

  useEffect(() => {
    if (open) return
    const t = setTimeout(() => { setFile(null); setPlan(null); setResult(null); setError(null); setConflict('skip'); setAs('draft'); setSchema(false); setSettings(false) }, 200)
    return () => clearTimeout(t)
  }, [open])

  const analyse = async (f: File, o: Omit<ImportOptions, 'dryRun'>) => {
    const n = ++seq.current
    setLoading(true); setError(null)
    try {
      const r = await importArchive(p, f, { ...o, dryRun: true })
      if (n === seq.current) setPlan(r)
    } catch (e) {
      if (n === seq.current) { setError(e); setPlan(null) }
    } finally { if (n === seq.current) setLoading(false) }
  }
  const pick = (f: File | undefined | null) => {
    if (!f) return
    setFile(f); setResult(null)
    analyse(f, { conflict, as, schema, settings })
  }
  const setOption = (o: Partial<Omit<ImportOptions, 'dryRun'>>) => {
    const next = { conflict, as, schema, settings, ...o }
    setConflict(next.conflict); setAs(next.as); setSchema(next.schema); setSettings(next.settings)
    if (file) analyse(file, next)
  }
  const run = async () => {
    if (!file) return
    setImporting(true); setError(null)
    try {
      const r = await importArchive(p, file, { dryRun: false, conflict, as, schema, settings })
      setResult(r)
      if (r.schema.applied === 'applied' || r.settings) qc.invalidateQueries() // the schema or the settings changed: everything
      else for (const key of [['docs', p.pid, p.ds], ['structure', p.pid, p.ds], qk.assets(p.pid, p.ds), qk.overview(p.pid, p.ds), qk.issues(p.pid, p.ds)]) qc.invalidateQueries({ queryKey: key })
      const written = r.counts.create + r.counts.update
      toast.success(written ? `Imported ${written} item${written === 1 ? '' : 's'}` : 'Nothing to import')
    } catch (e) { setError(e) } finally { setImporting(false) }
  }
  const onDrop = (e: DragEvent) => { e.preventDefault(); setDrag(false); pick(e.dataTransfer.files?.[0]) }
  const shown = result ?? plan
  const writable = plan ? plan.counts.create + plan.counts.update : 0

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !importing) onClose() }}>
      <DialogContent className="flex max-h-[calc(100svh-2rem)] flex-col gap-4 sm:max-w-2xl" data-testid="items-import-dialog">
        <DialogHeader>
          <DialogTitle>{result ? 'Import finished' : 'Import'}</DialogTitle>
          <DialogDescription>
            {result ? `Into the ${result.dataset} dataset, ${result.as === 'draft' ? 'as drafts' : result.as === 'archive' ? 'as the archive has them' : 'as published documents'}.`
              : `Into the ${p.ds} dataset: documents and media from an export of this or another project (.tar.gz), a Sanity export or NDJSON. You see what will happen before anything is written.`}
          </DialogDescription>
        </DialogHeader>

        <div className="-mx-6 min-h-0 flex-1 space-y-4 overflow-y-auto px-6">
          {!result && (
            <div onDragOver={(e) => { e.preventDefault(); setDrag(true) }} onDragLeave={() => setDrag(false)} onDrop={onDrop}
              className={cn('flex flex-wrap items-center gap-3 rounded-lg border border-dashed p-3 transition-colors', drag && 'border-foreground/40 bg-accent/50', !file && 'flex-col justify-center py-8 text-center')}>
              <FileArchive className={cn('shrink-0 text-muted-foreground', file ? 'size-5' : 'size-7')} aria-hidden />
              {file ? (
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium" data-testid="items-import-file">{file.name}</p>
                  <p className="text-xs text-muted-foreground">{formatBytes(file.size)}{plan?.source?.projectId ? ` · from project ${plan.source.projectId}${plan.source.dataset ? ` / ${plan.source.dataset}` : ''}` : ''}</p>
                </div>
              ) : <p className="text-sm text-muted-foreground">Drop an export archive (.tar.gz or .ndjson) here, or</p>}
              <Button type="button" size="sm" variant={file ? 'ghost' : 'outline'} onClick={() => input.current?.click()}><Upload />{file ? 'Change' : 'Choose file'}</Button>
              <input ref={input} type="file" accept=".gz,.tgz,.tar,.ndjson,application/gzip" hidden data-testid="items-import-input" onChange={(e) => { pick(e.target.files?.[0]); e.target.value = '' }} />
            </div>
          )}

          {!result && file && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="items-conflict">When an id exists here</Label>
                <Select value={conflict} onValueChange={(v) => setOption({ conflict: v as Conflict })}>
                  <SelectTrigger id="items-conflict" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="skip">Keep the existing item</SelectItem>
                    <SelectItem value="overwrite">Overwrite it (a safety snapshot is taken first)</SelectItem>
                    <SelectItem value="newIds">Import as copies (new ids)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="items-as">Import documents as</Label>
                <Select value={as} onValueChange={(v) => setOption({ as: v as As })}>
                  <SelectTrigger id="items-as" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="draft">Drafts (review, then publish)</SelectItem>
                    <SelectItem value="published" disabled={!canPublish}>Published{canPublish ? '' : ' (needs publish permission)'}</SelectItem>
                    <SelectItem value="archive" disabled={!canPublish}>As in the archive (published and drafts){canPublish ? '' : ' (needs publish permission)'}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {admin && <>
                <label className="flex items-start gap-2 text-sm"><Switch checked={schema} onCheckedChange={(v) => setOption({ schema: v })} data-testid="items-import-schema" className="mt-0.5" />
                  <span>Apply the archive's schema<span className="block text-xs text-muted-foreground">Its types replace this project's before the documents are imported.</span></span></label>
                <label className="flex items-start gap-2 text-sm"><Switch checked={settings} onCheckedChange={(v) => setOption({ settings: v })} data-testid="items-import-settings" className="mt-0.5" />
                  <span>Apply its settings<span className="block text-xs text-muted-foreground">Locales, sites and custom roles of a project export.</span></span></label>
              </>}
            </div>
          )}

          {error ? <ErrorState size="compact" error={error} onRetry={file && !result ? () => analyse(file, { conflict, as, schema, settings }) : undefined} /> : null}
          {loading && !plan && <div className="space-y-2" aria-busy="true" aria-label="Checking the file">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-10" />)}</div>}
          {shown && <Plan result={shown} done={!!result} loading={loading} onNavigate={onClose} />}
        </div>

        <DialogFooter>
          {result ? <Button onClick={onClose}>Close</Button> : <>
            <Button variant="outline" onClick={onClose} disabled={importing}>Cancel</Button>
            <Button onClick={run} disabled={!plan || loading || importing || !writable} data-testid="items-import-run">
              {importing ? <Loader2 className="animate-spin" /> : <Upload />}{writable ? `Import ${writable} item${writable === 1 ? '' : 's'}` : 'Import'}
            </Button>
          </>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function Plan({ result, done, loading, onNavigate }: { result: ImportResult; done: boolean; loading: boolean; onNavigate: () => void }) {
  const p = useProject()
  const order: Status[] = ['create', 'update', 'unchanged', 'skip', 'error']
  const items = [...result.items].sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status))
  const blocked = result.as !== 'draft' && result.counts.error > 0
  return (
    <div className={cn('space-y-3', loading && 'opacity-60 transition-opacity')} data-testid="items-plan" aria-busy={loading || undefined}>
      <ul className="flex flex-wrap gap-1.5" aria-label="Summary">
        {order.filter((s) => result.counts[s]).map((s) => (
          <li key={s} className={cn('rounded-md border px-2 py-0.5 text-xs font-medium tabular-nums', STATUS[s].cls)}>{result.counts[s]} {(done ? STATUS[s].done : STATUS[s].label).toLowerCase()}</li>
        ))}
      </ul>
      {(result.warnings.length > 0 || blocked) && (
        <div role="status" className="space-y-1 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 text-xs">
          {result.warnings.map((w) => <p key={w} className="flex gap-2"><AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-600" aria-hidden />{w}</p>)}
          {blocked && !done && <p className="flex gap-2"><AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-600" aria-hidden />Invalid documents are left out of a published import. Import as drafts to fix them in the editor.</p>}
          {result.missingReferences.slice(0, 5).map((m) => <p key={`${m.from}>${m.to}`} className="pl-5.5 break-all text-muted-foreground">{m.from} → {m.to} (missing)</p>)}
        </div>
      )}
      <ul className="divide-y rounded-lg border" aria-label="Items">
        {items.map((i) => {
          const Icon = i.kind === 'asset' ? (i.type === 'separe.imageAsset' ? ImageIcon : FileText) : FileText
          const href = i.kind === 'asset' ? p.to('media', i.targetId) : p.to('content', i.type, i.targetId)
          const linked = done && (i.status === 'create' || i.status === 'update' || i.status === 'unchanged')
          const name = i.title || i.id
          return (
            <li key={`${i.kind}:${i.id}`} className="flex items-start gap-3 px-3 py-2" data-testid="items-plan-row">
              <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
              <div className="min-w-0 flex-1">
                {linked ? <Link to={href} onClick={onNavigate} className="block truncate font-medium underline-offset-4 hover:underline">{name}</Link>
                  : <p className="truncate font-medium">{name}</p>}
                <p className="truncate text-xs text-muted-foreground">{i.kind === 'asset' ? (i.existing ? 'Already in the library' : 'Media file') : i.type}{i.targetId !== i.id ? ` · new id ${i.targetId}` : ''}</p>
                {i.message && <p className="text-xs text-muted-foreground">{i.message}</p>}
                {i.issues?.slice(0, 3).map((x, k) => <p key={k} className={cn('text-xs break-words', x.level === 'error' ? 'text-destructive' : 'text-amber-700 dark:text-amber-400')}>{x.path ? `${x.path}: ` : ''}{x.message}</p>)}
              </div>
              <span className={cn('shrink-0 rounded-md border px-1.5 py-0.5 text-[11px] font-medium', STATUS[i.status].cls)}>{done ? STATUS[i.status].done : STATUS[i.status].label}</span>
            </li>
          )
        })}
      </ul>
      {!done && <p className="text-xs text-muted-foreground">{describeTarget(result)}</p>}
    </div>
  )
}

function describeTarget(r: ImportResult): string {
  const files = r.items.filter((i) => i.kind === 'asset' && i.status === 'create').length
  const source = r.format === 'sanity' ? `A Sanity export${r.renamedIds && Object.keys(r.renamedIds).length ? ` (${Object.keys(r.renamedIds).length} ids made valid; references follow)` : ''}. ` : r.format === 'ndjson' ? 'NDJSON. ' : ''
  const first = [r.schema.applied === 'applied' ? 'the archive\'s schema' : '', r.settings ? 'its settings' : ''].filter(Boolean).join(' and ')
  return `${source}${first ? `First ${first} ${r.schema.applied === 'applied' && r.settings ? 'are' : 'is'} applied. ` : ''}Documents are written in one step (one history entry each)${files ? `; ${files === 1 ? 'the new file goes' : `${files} new files go`} through this project's media settings (resize, metadata, limits)` : ''}.`
}

