// TES-587: the dialogs of Other files. Copy to library: a new asset per file (the files stay), private by default when
// the file is private (the dialog says what that means), with a folder and, for one image, alt text. Delete: a dry run
// first, then the confirmation lists what goes, what each source does with it and what is refused.
import { useEffect, useState } from 'react'
import { AlertTriangle, Folder, Inbox, Loader2, Lock, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { cn } from '@/lib/utils'
import { toastError } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Skeleton } from '@/components/ui/skeleton'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { FolderCommand, useFolderIndex } from '../folders'
import { ROOT_FOLDER, useInvalidateMedia } from '../api'
import { filesApi, useInvalidateOtherFiles, type DeleteResult, type FileSourceInfo, type OtherFile } from './api'
import { formatBytes } from '@/lib/format'

export function CopyToLibraryDialog({ files, onOpenChange }: { files: OtherFile[] | null; onOpenChange: (o: boolean) => void }) {
  const p = useProject()
  const invalidateMedia = useInvalidateMedia()
  const invalidate = useInvalidateOtherFiles()
  const anyPrivate = !!files?.some((f) => f.private)
  const [visibility, setVisibility] = useState<'private' | 'library'>('private')
  const [folder, setFolder] = useState('')
  const [altText, setAltText] = useState('')
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const [folderOpen, setFolderOpen] = useState(false)
  const { index } = useFolderIndex(!!files)
  useEffect(() => { if (files) { setVisibility(anyPrivate ? 'private' : 'library'); setFolder(''); setAltText(''); setTitle('') } }, [files]) // eslint-disable-line react-hooks/exhaustive-deps
  const one = files?.length === 1 ? files[0] : null
  const image = one && (one.kind === 'image' || one.kind === 'vector')
  const folderName = folder === '' || folder === ROOT_FOLDER ? 'No folder (top level)' : index.byId.get(folder)?.path ?? 'Folder'
  const submit = async () => {
    if (!files?.length) return
    setBusy(true)
    let done = 0
    try {
      for (const f of files) {
        await filesApi(p.pid).copy({ id: f.id, visibility, ...(folder && folder !== ROOT_FOLDER ? { folder } : {}), ...(one && altText.trim() ? { altText: altText.trim() } : {}), ...(one && title.trim() ? { title: title.trim() } : {}) })
        done++
      }
      toast.success(visibility === 'private' ? `Copied ${done} ${done === 1 ? 'file' : 'files'} as private ${done === 1 ? 'asset' : 'assets'}` : `Copied ${done} ${done === 1 ? 'file' : 'files'} to the media library`)
      invalidateMedia(); invalidate()
      onOpenChange(false)
    } catch (e) { toastError(e); if (done) { invalidateMedia(); invalidate() } } finally { setBusy(false) }
  }
  return (
    <Dialog open={!!files} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg" data-testid="copy-to-library-dialog">
        <form onSubmit={(e) => { e.preventDefault(); submit() }} className="space-y-5">
          <DialogHeader>
            <DialogTitle>Copy to library</DialogTitle>
            <DialogDescription>{one ? <>A new asset made from <span className="font-medium text-foreground">{one.name}</span>.</> : <>A new asset from each of {files?.length ?? 0} files.</>} The original stays where it is used.</DialogDescription>
          </DialogHeader>
          <RadioGroup value={visibility} onValueChange={(v) => setVisibility(v as 'private' | 'library')} className="gap-2" aria-label="Visibility of the new asset">
            <Label htmlFor="copy-private" className={cn('flex cursor-pointer items-start gap-3 rounded-lg border p-3 font-normal', visibility === 'private' && 'border-primary bg-primary/5')}>
              <RadioGroupItem value="private" id="copy-private" className="mt-0.5" />
              <span className="space-y-0.5"><span className="flex items-center gap-1.5 font-medium"><Lock className="size-3.5" aria-hidden />Private asset{anyPrivate && <span className="text-xs font-normal text-muted-foreground">(recommended)</span>}</span>
                <span className="block text-xs text-muted-foreground">Only signed URLs reach it, and it can be used in private documents. It does not show in the library grid.</span></span>
            </Label>
            <Label htmlFor="copy-library" className={cn('flex cursor-pointer items-start gap-3 rounded-lg border p-3 font-normal', visibility === 'library' && 'border-primary bg-primary/5')}>
              <RadioGroupItem value="library" id="copy-library" className="mt-0.5" />
              <span className="space-y-0.5"><span className="font-medium">Media library</span>
                <span className="block text-xs text-muted-foreground">An ordinary library asset for use in content, with a public address{p.dataset?.visibility === 'private' ? ' (signed, since this dataset is private)' : ''}.</span></span>
            </Label>
          </RadioGroup>
          {anyPrivate && visibility === 'library' && (
            <Alert><AlertTriangle /><AlertTitle>This makes a private file public</AlertTitle><AlertDescription>
              {files?.some((f) => f.source === 'forms') ? 'Form uploads come from website visitors and may hold personal data. ' : ''}Anyone with the address can open the copy. Make sure that is intended.
            </AlertDescription></Alert>
          )}
          <div className="space-y-2">
            <Label>Folder</Label>
            <Popover open={folderOpen} onOpenChange={setFolderOpen}>
              <PopoverTrigger asChild>
                <Button type="button" variant="outline" className="w-full justify-start gap-2 font-normal" data-testid="copy-folder">{folder && folder !== ROOT_FOLDER ? <Folder /> : <Inbox />}<span className="truncate">{folderName}</span></Button>
              </PopoverTrigger>
              <PopoverContent align="start" className="w-[min(22rem,calc(100vw-2rem))] p-0" collisionPadding={16}>
                <FolderCommand index={index} value={folder || ROOT_FOLDER} onPick={(f) => { setFolder(f === ROOT_FOLDER ? '' : f); setFolderOpen(false) }} />
              </PopoverContent>
            </Popover>
          </div>
          {one && (
            <div className="space-y-2">
              <Label htmlFor="copy-title">Title <span className="font-normal text-muted-foreground">(optional)</span></Label>
              <Input id="copy-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={one.name} maxLength={300} />
            </div>
          )}
          {image && (
            <div className="space-y-2">
              <Label htmlFor="copy-alt">Alt text</Label>
              <Textarea id="copy-alt" value={altText} onChange={(e) => setAltText(e.target.value)} placeholder="What the image shows, for people who cannot see it" rows={2} maxLength={1000} />
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={busy} data-testid="copy-submit">{busy && <Loader2 className="animate-spin" />}{files && files.length > 1 ? `Copy ${files.length} files` : 'Copy'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function DeleteFilesDialog({ files, sources, onOpenChange, onDeleted }: { files: OtherFile[] | null; sources?: FileSourceInfo[]; onOpenChange: (o: boolean) => void; onDeleted: (ids: string[]) => void }) {
  const p = useProject()
  const invalidate = useInvalidateOtherFiles()
  const [plan, setPlan] = useState<DeleteResult | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    setPlan(null); setError(null)
    if (!files?.length) return
    let live = true
    filesApi(p.pid).delete(files.map((f) => f.id), true).then((r) => { if (live) setPlan(r) }).catch((e) => { if (live) setError(e) })
    return () => { live = false }
  }, [files, p.pid])
  const name = (id: string | null) => files?.find((f) => f.id === id)?.name ?? 'A file'
  const rules = [...new Set(plan?.deleted.map((d) => d.source) ?? [])].map((s) => sources?.find((x) => x.id === s)).filter((s): s is FileSourceInfo => !!s && !!s.deleteRule)
  const run = async () => {
    if (!files) return
    setBusy(true)
    try {
      const r = await filesApi(p.pid).delete(plan ? plan.deleted.map((d) => d.id) : files.map((f) => f.id))
      toast.success(`Deleted ${r.deleted.length} ${r.deleted.length === 1 ? 'file' : 'files'} (${formatBytes(r.bytes)})`)
      onDeleted(r.deleted.map((d) => d.id))
      invalidate()
      onOpenChange(false)
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <Dialog open={!!files} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg" data-testid="delete-files-dialog">
        <DialogHeader>
          <DialogTitle>{files?.length === 1 ? `Delete “${files[0].name}”?` : `Delete ${files?.length ?? 0} files?`}</DialogTitle>
          <DialogDescription>Deleting cannot be undone. It is recorded in the activity log.</DialogDescription>
        </DialogHeader>
        {error ? <Alert variant="destructive"><AlertTriangle /><AlertTitle>Could not check the files</AlertTitle><AlertDescription>{(error as Error).message}</AlertDescription></Alert>
          : !plan ? <div className="space-y-2" aria-busy="true"><Skeleton className="h-4 w-3/4" /><Skeleton className="h-4 w-1/2" /></div>
          : <div className="space-y-3 text-sm">
              <p><span className="font-medium tabular-nums">{plan.deleted.length}</span> {plan.deleted.length === 1 ? 'file goes' : 'files go'} ({formatBytes(plan.bytes)}).</p>
              {rules.length > 0 && <ul className="space-y-1.5">{rules.map((s) => <li key={s.id} className="rounded-md bg-muted/50 px-3 py-2 text-xs"><span className="font-medium">{s.label}:</span> {s.deleteRule}</li>)}</ul>}
              {plan.skipped.length > 0 && (
                <Alert><AlertTriangle /><AlertTitle>{plan.skipped.length} {plan.skipped.length === 1 ? 'file stays' : 'files stay'}</AlertTitle>
                  <AlertDescription><ul className="mt-1 space-y-0.5">{plan.skipped.slice(0, 8).map((s, i) => <li key={`${s.id}:${i}`}><span className="font-medium">{name(s.id)}</span>: {s.reason}</li>)}</ul></AlertDescription>
                </Alert>
              )}
            </div>}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button variant="destructive" onClick={run} disabled={busy || !plan || !plan.deleted.length} data-testid="delete-files-confirm">{busy ? <Loader2 className="animate-spin" /> : <Trash2 />}Delete{plan && plan.deleted.length > 1 ? ` ${plan.deleted.length} files` : ''}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
