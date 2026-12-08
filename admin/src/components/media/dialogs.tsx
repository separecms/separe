// WS-P: usage list, replace-file dialog (dry run → choose scope → confirm) and delete dialog (single or bulk, with
// the referencing documents listed and an explicit "delete anyway").
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link as RouterLink } from 'react-router'
import { AlertTriangle, FileUp, Loader2, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { useQueryClient } from '@tanstack/react-query'
import { movedToTrash, trashApi, trashKey } from '@/lib/trash' // 0.40 (TES-387)
import { useProject } from '@/lib/project'
import { typeIcon } from '@/lib/icons'
import { documentTypes } from '@/lib/schema'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Badge } from '@/components/ui/badge'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { EmptyState } from '@/components/app/common'
import { mediaApi, useInvalidateMedia, type LibraryAsset, type ReplaceResult, type UsageDoc } from './api'
import { assetName } from './shared'
import { ensureThumbnail } from './thumbs'
import { toastError } from '@/lib/toast'
import { formatBytes } from '@/lib/format'

export function UsageList({ docs, compact, onNavigate }: { docs: UsageDoc[]; compact?: boolean; onNavigate?: () => void }) {
  const p = useProject()
  const types = documentTypes(p.schema)
  if (!docs.length) return <EmptyState title="Not used yet" className="py-8">No document references this file. It is safe to delete or replace.</EmptyState>
  return (
    <ul className={cn('divide-y rounded-lg border', compact && 'max-h-56 overflow-y-auto')} data-testid="asset-usage">
      {docs.map((d) => {
        const TIcon = typeIcon(types.find((t) => t.name === d.type))
        return (
          <li key={d.id}>
            <RouterLink to={p.to('content', d.type, d.id)} onClick={onNavigate} className="flex items-center gap-3 px-3 py-2 text-sm outline-none hover:bg-accent focus-visible:bg-accent">
              <TIcon className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1"><span className="block truncate font-medium">{d.title || d.id}</span><span className="block truncate text-xs text-muted-foreground">{d.typeTitle}</span></span>
              <span className="flex shrink-0 gap-1">
                {d.published && <Badge variant="secondary" className="text-[10px]">Published</Badge>}
                {d.draft && <Badge variant="outline" className="text-[10px]">Draft</Badge>}
              </span>
            </RouterLink>
          </li>
        )
      })}
    </ul>
  )
}

/**
 * TES-545: which documents a replace or a restore updates: everywhere now (drafts and published; needs the publish
 * permission when published documents use the file) or in drafts only. Shared by replace and restore.
 */
export function ScopeChoice({ drafts, published, value, onChange }: { drafts: number; published: number; value: 'all' | 'drafts'; onChange: (v: 'all' | 'drafts') => void }) {
  const p = useProject()
  const blocked = !p.can('content:publish') && published > 0
  return (
    <RadioGroup value={value} onValueChange={(v) => onChange(v as 'all' | 'drafts')} className="gap-2" aria-label="Which documents to update">
      <Label className={cn('flex items-start gap-3 rounded-lg border p-3 font-normal', value === 'all' && 'border-primary/50 bg-primary/5', blocked && 'opacity-60')}>
        <RadioGroupItem value="all" disabled={blocked} className="mt-0.5" />
        <span><span className="block font-medium">Everywhere, now</span><span className="block text-xs text-muted-foreground">
          Updates {published} published and {drafts} draft version(s). Published pages change immediately.{blocked ? ' Needs the publish permission.' : ''}</span></span>
      </Label>
      <Label className={cn('flex items-start gap-3 rounded-lg border p-3 font-normal', value === 'drafts' && 'border-primary/50 bg-primary/5')}>
        <RadioGroupItem value="drafts" className="mt-0.5" />
        <span><span className="block font-medium">In drafts</span><span className="block text-xs text-muted-foreground">Creates or updates drafts; each document changes when it is published. The current file stays until then.</span></span>
      </Label>
    </RadioGroup>
  )
}

export function ReplaceAssetDialog({ asset, usage, open, onOpenChange, onReplaced }: { asset: LibraryAsset; usage: UsageDoc[]; open: boolean; onOpenChange: (o: boolean) => void; onReplaced: (newId: string) => void }) {
  const p = useProject()
  const invalidate = useInvalidateMedia()
  const input = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File | null>(null)
  const [plan, setPlan] = useState<ReplaceResult | null>(null)
  const [busy, setBusy] = useState(false)
  const canPublish = p.can('content:publish')
  const hasPublished = usage.some((u) => u.published)
  const [scope, setScope] = useState<'all' | 'drafts'>(canPublish || !hasPublished ? 'all' : 'drafts')
  const [deleteOld, setDeleteOld] = useState(false) // TES-545: kept by default, so the old file is a version to restore
  const image = asset._type === 'separe.imageAsset'
  const preview = useMemo(() => (file && file.type.startsWith('image/') ? URL.createObjectURL(file) : null), [file])
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview) }, [preview])
  useEffect(() => { if (!open) { setFile(null); setPlan(null) } }, [open])
  const m = mediaApi(p.papi.base, p.ds)
  const choose = async (f: File | undefined) => {
    if (!f) return
    setFile(f); setPlan(null); setBusy(true)
    try { setPlan(await m.replace(asset._id, f, { scope, dryRun: true })) } catch (e) { toastError(e); setFile(null) } finally { setBusy(false) }
  }
  const run = async () => {
    if (!file) return
    setBusy(true)
    try {
      const r = await m.replace(asset._id, file, { scope, deleteOld })
      toast.success(r.documents.length ? `Replaced in ${r.documents.length} document version(s)` : 'File replaced')
      if (r.asset) ensureThumbnail(p.papi.base, p.ds, r.asset).then(() => invalidate())
      invalidate()
      onOpenChange(false)
      onReplaced(r.newId)
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  const drafts = usage.filter((u) => u.draft).length, published = usage.filter((u) => u.published).length
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Replace file</DialogTitle>
          <DialogDescription>
            Files are stored by their content, so the new file gets a new id and URL. Its title, alt text, tags and credits are copied, and documents that use “{assetName(asset)}” are updated to point at it.
          </DialogDescription>
        </DialogHeader>
        <input ref={input} type="file" hidden accept={image ? 'image/*' : undefined} onChange={(e) => { choose(e.target.files?.[0]); e.target.value = '' }} data-testid="replace-file-input" />
        {!file ? (
          <button type="button" onClick={() => input.current?.click()}
            onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault() }} onDrop={(e) => { e.preventDefault(); choose(e.dataTransfer.files?.[0]) }}
            className="flex flex-col items-center gap-2 rounded-xl border-2 border-dashed px-4 py-10 text-center transition-colors outline-none hover:border-foreground/30 hover:bg-muted/40 focus-visible:ring-3 focus-visible:ring-ring/50">
            <FileUp className="size-6 text-muted-foreground" />
            <span className="text-sm font-medium">Choose or drop the new {image ? 'image' : 'file'}</span>
            <span className="text-xs text-muted-foreground">{image ? 'Any image type; ' : ''}Up to the upload size limit</span>
          </button>
        ) : (
          <div className="space-y-4">
            <div className="flex items-center gap-3 rounded-lg border p-2.5">
              {preview ? <img src={preview} alt="" className="size-12 rounded object-cover" /> : <FileUp className="size-6 text-muted-foreground" />}
              <div className="min-w-0 flex-1"><p className="truncate text-sm font-medium">{file.name}</p><p className="text-xs text-muted-foreground">{formatBytes(file.size)}</p></div>
              <Button size="sm" variant="ghost" onClick={() => input.current?.click()} disabled={busy}>Change</Button>
            </div>
            {busy && !plan && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />Checking…</p>}
            {plan?.aspectRatioChanged && (
              <p className="flex gap-2 rounded-md bg-amber-500/10 p-2.5 text-xs text-amber-800 dark:text-amber-300"><AlertTriangle className="size-4 shrink-0" />The aspect ratio differs. Crops and focal points set in documents are kept as fractions; check how they look.</p>
            )}
            {usage.length > 0 && <ScopeChoice drafts={drafts} published={published} value={scope} onChange={setScope} />}
            <Label className="flex items-start gap-2.5 font-normal">
              <Checkbox checked={deleteOld} onCheckedChange={(v) => setDeleteOld(v === true)} className="mt-0.5" />
              <span className="text-sm">Delete the old file when nothing uses it any more<span className="block text-xs text-muted-foreground">Kept, it stays in Versions and can be restored. Keep it too if its URL is linked from outside the CMS.</span></span>
            </Label>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={run} disabled={!file || !plan || busy}>{busy && plan && <Loader2 className="animate-spin" />}Replace{usage.length ? ` in ${usage.length} document${usage.length === 1 ? '' : 's'}` : ''}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Delete one or many assets. Used assets are listed and skipped unless "delete anyway" is checked. */
/** TES-545: `versions`, the earlier versions of a single file in use, which are deleted with it. */
export function DeleteAssetsDialog({ assets, usage, versions = 0, open, onOpenChange, onDeleted }: { assets: LibraryAsset[]; usage?: UsageDoc[]; versions?: number; open: boolean; onOpenChange: (o: boolean) => void; onDeleted: (ids: string[]) => void }) {
  const p = useProject()
  const qc = useQueryClient()
  const invalidate = useInvalidateMedia()
  const [force, setForce] = useState(false)
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (!open) setForce(false) }, [open])
  const used = assets.filter((a) => a.usageCount > 0)
  const single = assets.length === 1 ? assets[0] : null
  const run = async () => {
    setBusy(true)
    try {
      const m = mediaApi(p.papi.base, p.ds)
      const r = await m.bulk({ action: 'delete', ids: assets.map((a) => a._id), force })
      const deleted = r.deleted ?? []
      // 0.40 (TES-387): deleted files go to the Trash (not private files); the toast offers Undo.
      const trashed = assets.some((x) => deleted.includes(x._id) && !(x as { private?: boolean }).private)
      if (deleted.length && trashed) {
        if (deleted.length === 1) movedToTrash({ pid: p.pid, ds: p.ds, id: deleted[0], title: assetName(assets.find((x) => x._id === deleted[0])!), what: 'File', qc, onRestored: invalidate })
        else toast.success(`${deleted.length} files moved to Trash`, { duration: 8000, action: { label: 'Undo', onClick: async () => {
          try { const u = await trashApi(p.pid, p.ds).restoreMany(deleted); toast.success(`${u.restored} file${u.restored === 1 ? '' : 's'} restored`); invalidate(); qc.invalidateQueries({ queryKey: trashKey(p.pid, p.ds) }) } catch (e) { toastError(e) }
        } } })
      } else if (deleted.length) toast.success(deleted.length === 1 ? 'Asset deleted' : `${deleted.length} assets deleted`)
      const gone = r.deletedVersions?.length ?? 0
      if (gone) toast.info(`${gone} earlier version${gone === 1 ? '' : 's'} deleted too`, { description: 'Deleting a file deletes the earlier versions in its Versions tab.' })
      if (r.blocked?.length) {
        // TES-532: documents you may not read or edit block a delete even with "Delete anyway".
        const theirs = r.blocked.filter((b) => b.outsideScope || b.notWritable?.length).length
        toast.warning(`${r.blocked.length} in use, kept`, { description: theirs ? `${theirs} ${theirs === 1 ? 'is' : 'are'} used by documents you may not edit. Ask someone who may edit them, such as a project admin.` : 'Remove them from their documents first, or delete anyway.' })
      }
      invalidate()
      onOpenChange(false)
      onDeleted(deleted)
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  const deletable = force ? assets.length : assets.length - used.length
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{single ? 'Delete this file?' : `Delete ${assets.length} files?`}</DialogTitle>
          <DialogDescription>{single ? <>“{assetName(single)}” moves to the Trash, and its URL stops working until you restore it.</> : 'They move to the Trash, and their URLs stop working until you restore them.'}</DialogDescription>
          {versions > 0 && <p className="text-sm text-muted-foreground" data-testid="delete-versions-note">Its {versions} earlier version{versions === 1 ? '' : 's'} {versions === 1 ? 'is' : 'are'} deleted too.</p>}
        </DialogHeader>
        {used.length > 0 && (
          <div className="space-y-3">
            <p className="flex gap-2 rounded-md bg-amber-500/10 p-2.5 text-sm text-amber-800 dark:text-amber-300">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" />
              {single ? `Used by ${single.usageCount} document${single.usageCount === 1 ? '' : 's'}.` : `${used.length} of these files are used by documents.`} Deleting {single ? 'it' : 'them'} leaves empty image or file fields there.
            </p>
            {single && usage && <UsageList docs={usage} compact onNavigate={() => onOpenChange(false)} />}
            {!single && <ul className="max-h-40 space-y-1 overflow-y-auto text-sm">{used.map((a) => <li key={a._id} className="flex justify-between gap-2"><span className="truncate">{assetName(a)}</span><span className="shrink-0 text-xs text-muted-foreground">{a.usageCount} doc{a.usageCount === 1 ? '' : 's'}</span></li>)}</ul>}
            <Label className="flex items-center gap-2.5 font-normal"><Checkbox checked={force} onCheckedChange={(v) => setForce(v === true)} />Delete anyway</Label>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button variant="destructive" onClick={run} disabled={busy || deletable === 0}>{busy ? <Loader2 className="animate-spin" /> : <Trash2 />}{deletable === assets.length ? (single ? 'Delete' : `Delete ${assets.length}`) : `Delete ${deletable} unused`}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
