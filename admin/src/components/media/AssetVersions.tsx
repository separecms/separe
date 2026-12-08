// TES-545: the versions of a file in the asset detail. Replacing a file (or optimizing an image) makes a new asset that
// records the one it replaced, so the versions are that chain, newest first. An earlier version can be viewed, and
// restored: a replace back to its file (dry run first, then which documents to update), like the server's
// restoreVersion. A version deleted on replace is listed as deleted.
import { useEffect, useState } from 'react'
import { Link as RouterLink } from 'react-router'
import { toast } from 'sonner'
import { AlertTriangle, ExternalLink, FileX, History, Loader2, RotateCcw } from 'lucide-react'
import { useProject } from '@/lib/project'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { EmptyState } from '@/components/app/common'
import { toastError } from '@/lib/toast'
import { mediaApi, useInvalidateMedia, type AssetDetail, type AssetVersion, type ReplaceResult } from './api'
import { ScopeChoice } from './dialogs'
import { KIND_ICONS, assetKind } from './shared'
import { formatBytes } from '@/lib/format'
import { TimeAgo } from '@/components/app/TimeAgo'

const versionName = (v: AssetVersion) => v.originalFilename || v._id

export function AssetVersions({ detail, canWrite, onRestored, onNavigate }: { detail: AssetDetail; canWrite: boolean; onRestored: (id: string) => void; onNavigate?: () => void }) {
  const p = useProject()
  const versions = detail.versions ?? []
  const [restore, setRestore] = useState<AssetVersion | null>(null)
  const KindIcon = KIND_ICONS[assetKind(detail.asset)]
  const current = versions[0]
  if (versions.length < 2) {
    return <EmptyState icon={History} title="No earlier versions" className="py-8">When you replace this file, the earlier one is kept here and can be restored.</EmptyState>
  }
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">Each replace keeps the earlier file. Restoring one makes it current again everywhere this file is used.</p>
      <ol className="divide-y rounded-lg border" data-testid="asset-versions">
        {versions.map((v, i) => {
          const viewing = v._id === detail.asset._id
          return (
            <li key={v._id} className={cn('flex items-center gap-3 px-3 py-2.5', viewing && 'bg-muted/40')} data-testid="asset-version">
              <span className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-md border bg-muted/40">
                {v.deleted ? <FileX className="size-5 text-muted-foreground" /> : v.thumbnail ? <img src={v.thumbnail} alt="" loading="lazy" className="size-full object-cover" /> : <KindIcon className="size-5 text-muted-foreground" />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5">
                  <span className={cn('truncate text-sm font-medium', v.deleted && 'text-muted-foreground')}>{v.deleted ? 'Deleted file' : versionName(v)}</span>
                  {v.current && <Badge variant="secondary" className="shrink-0 text-[10px]">Current</Badge>}
                  {viewing && !v.current && <Badge variant="outline" className="shrink-0 text-[10px]">Viewing</Badge>}
                </span>
                {v.deleted ? <span className="block truncate text-xs text-muted-foreground">Deleted when it was replaced</span> : <>
                  <span className="block truncate text-xs text-muted-foreground">{[v.size != null ? formatBytes(v.size) : null, v.dimensions ? `${v.dimensions.width} × ${v.dimensions.height}` : null].filter(Boolean).join(' · ')}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {!v.current && v.replacedAt && <>Replaced <TimeAgo date={v.replacedAt} /></>}
                    {v.current && v.createdAt && <>Uploaded <TimeAgo date={v.createdAt} /></>}
                  </span>
                </>}
              </span>
              {!v.deleted && !v.current && (
                <span className="flex shrink-0 items-center gap-1">
                  {!viewing && <Button size="icon-sm" variant="ghost" asChild aria-label={`View ${versionName(v)}`}><RouterLink to={p.to('media', v._id)} onClick={onNavigate}><ExternalLink /></RouterLink></Button>}
                  {canWrite && <Button size="sm" variant="outline" onClick={() => setRestore(v)} aria-label={`Restore ${versionName(v)}`} data-testid={`restore-version-${i}`}><RotateCcw /><span className="hidden sm:inline">Restore</span></Button>}
                </span>
              )}
            </li>
          )
        })}
      </ol>
      {canWrite && current && <RestoreVersionDialog currentId={current._id} version={restore} onOpenChange={(o) => { if (!o) setRestore(null) }} onRestored={onRestored} />}
    </div>
  )
}

/** Dry run first (which documents use the current file), then the scope, then the restore. */
function RestoreVersionDialog({ currentId, version, onOpenChange, onRestored }: { currentId: string; version: AssetVersion | null; onOpenChange: (o: boolean) => void; onRestored: (id: string) => void }) {
  const p = useProject()
  const invalidate = useInvalidateMedia()
  const [plan, setPlan] = useState<ReplaceResult | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)
  const [scope, setScope] = useState<'all' | 'drafts'>('all')
  const m = mediaApi(p.papi.base, p.ds)
  useEffect(() => {
    setPlan(null); setError(null)
    if (!version) return
    let live = true
    m.restore(currentId, version._id, { scope: 'all', dryRun: true }).then((r) => {
      if (!live) return
      setPlan(r)
      setScope(p.can('content:publish') || !r.documents.some((d) => !d.draft) ? 'all' : 'drafts')
    }, (e) => { if (live) setError(e) })
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentId, version?._id])
  const run = async () => {
    if (!version) return
    setBusy(true)
    try {
      const r = await m.restore(currentId, version._id, { scope })
      toast.success(r.documents.length ? `Restored in ${r.documents.length} document version(s)` : 'Earlier version restored')
      invalidate()
      onOpenChange(false)
      onRestored(r.newId)
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  const drafts = plan?.documents.filter((d) => d.draft).length ?? 0, published = plan?.documents.filter((d) => !d.draft).length ?? 0
  return (
    <Dialog open={!!version} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Restore this version</DialogTitle>
          <DialogDescription>
            “{version ? versionName(version) : ''}” becomes the current file again. Documents that use the current file are updated to point at it, and the current file stays as an earlier version.
          </DialogDescription>
        </DialogHeader>
        {version && (
          <div className="space-y-4">
            <div className="flex items-center gap-3 rounded-lg border p-2.5">
              <span className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded bg-muted/40">{version.thumbnail ? <img src={version.thumbnail} alt="" className="size-full object-cover" /> : <History className="size-5 text-muted-foreground" />}</span>
              <div className="min-w-0 flex-1"><p className="truncate text-sm font-medium">{versionName(version)}</p><p className="text-xs text-muted-foreground">{[version.size != null ? formatBytes(version.size) : null, version.dimensions ? `${version.dimensions.width} × ${version.dimensions.height}` : null].filter(Boolean).join(' · ')}</p></div>
            </div>
            {!plan && !error && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />Checking which documents use the file…</p>}
            {!!error && <p className="flex gap-2 rounded-md bg-destructive/10 p-2.5 text-sm text-destructive" role="alert"><AlertTriangle className="size-4 shrink-0" />{(error as Error).message || 'The version cannot be restored'}</p>}
            {plan?.aspectRatioChanged && (
              <p className="flex gap-2 rounded-md bg-amber-500/10 p-2.5 text-xs text-amber-800 dark:text-amber-300"><AlertTriangle className="size-4 shrink-0" />The aspect ratio differs. Crops and focal points set in documents are kept as fractions; check how they look.</p>
            )}
            {plan && (plan.documents.length ? <ScopeChoice drafts={drafts} published={published} value={scope} onChange={setScope} /> : <p className="text-sm text-muted-foreground">No document uses the current file, so only the versions change.</p>)}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={run} disabled={!plan || busy} data-testid="restore-version-confirm">{busy && <Loader2 className="animate-spin" />}<RotateCcw />Restore</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
