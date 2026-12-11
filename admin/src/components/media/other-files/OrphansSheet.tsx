// TES-587: the orphans report in a side sheet: private stored files nothing references any more. Scanning runs in the
// background (the sheet polls while it waits); cleaning up asks first, with a dry run, and re-checks every file.
import { useState } from 'react'
import { Eraser, Loader2, RefreshCw, ShieldCheck } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { ago, fullDate } from '@/lib/time'
import { toastError } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { ErrorState } from '@/components/app/common'
import { EmptyState } from '@/components/app/layout'
import { confirmDialog } from '@/components/app/confirm'
import { filesApi, useInvalidateOtherFiles, useOrphans } from './api'
import { formatBytes } from '@/lib/format'

export function OrphansSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const p = useProject()
  const q = useOrphans(open)
  const invalidate = useInvalidateOtherFiles()
  const [busy, setBusy] = useState<'scan' | 'clean' | null>(null)
  const s = q.data
  const r = s?.report
  const waiting = s?.status === 'queued' || s?.status === 'running'
  const scan = async () => {
    setBusy('scan')
    try { await filesApi(p.pid).scan(); await q.refetch() } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  const clean = async () => {
    setBusy('clean')
    try {
      const dry = await filesApi(p.pid).cleanup(true)
      if (!dry.deleted.length) { toast.info('Nothing to clean up: every file is in use again or too recent'); await q.refetch(); return }
      const ok = await confirmDialog({
        title: `Delete ${dry.deleted.length} orphaned ${dry.deleted.length === 1 ? 'file' : 'files'}?`, destructive: true, confirmLabel: `Delete ${formatBytes(dry.bytes)}`,
        description: <>Nothing in this project uses {dry.deleted.length === 1 ? 'it' : 'them'}. Each file is checked again just before it goes{dry.kept.length ? `; ${dry.kept.length} will be kept` : ''}. This cannot be undone and is recorded in the activity log.</>,
      })
      if (!ok) return
      const done = await filesApi(p.pid).cleanup(false)
      toast.success(`Deleted ${done.deleted.length} orphaned ${done.deleted.length === 1 ? 'file' : 'files'} (${formatBytes(done.bytes)})`)
      invalidate()
    } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full gap-0 overflow-y-auto p-0 sm:max-w-lg" data-testid="orphans-sheet">
        <SheetHeader className="border-b p-4 pr-12">
          <SheetTitle>Orphaned files</SheetTitle>
          <SheetDescription>Private stored files of this project that nothing uses any more: uploads whose form was refused, leftovers of failed writes. Library files are never included.</SheetDescription>
        </SheetHeader>
        <div className="space-y-4 p-4">
          {q.error ? <ErrorState size="compact" error={q.error} onRetry={() => q.refetch()} />
            : !s ? <div className="space-y-2"><Skeleton className="h-16" /><Skeleton className="h-24" /></div>
            : s.status === 'unsupported' ? <Alert><AlertTitle>Not available on this storage</AlertTitle><AlertDescription>The media storage cannot list its files, so orphans cannot be found.</AlertDescription></Alert>
            : <>
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-sm">
                <div className="min-w-0">
                  <p className="font-medium">{waiting ? 'Scanning in the background…' : s.status === 'never' ? 'Not scanned yet' : s.status === 'failed' ? 'The last scan failed' : `Scanned ${ago(s.finishedAt)}`}</p>
                  <p className="text-xs text-muted-foreground">{s.finishedAt ? fullDate(s.finishedAt) : 'A scan also runs once a day.'}{r ? ` · ${r.blobs.toLocaleString('en')} private files, ${formatBytes(r.bytes)}` : ''}</p>
                </div>
                <Button size="sm" variant="outline" onClick={scan} disabled={waiting || busy !== null} data-testid="orphans-scan">{waiting || busy === 'scan' ? <Loader2 className="animate-spin" /> : <RefreshCw />}Scan now</Button>
              </div>
              {s.status === 'failed' && s.error && <Alert variant="destructive"><AlertTitle>Scan failed</AlertTitle><AlertDescription>{s.error}</AlertDescription></Alert>}
              {r && (r.orphanCount === 0
                ? <EmptyState icon={ShieldCheck} title="No orphaned files" size="compact">Every private file of this project is used by a comment, a submission or a document.</EmptyState>
                : <div className="space-y-3">
                    <p className="text-sm"><span className="font-medium tabular-nums">{r.orphanCount}</span> {r.orphanCount === 1 ? 'file' : 'files'} nothing uses, <span className="font-medium tabular-nums">{formatBytes(r.orphanBytes)}</span>.</p>
                    <ul className="divide-y rounded-lg border text-sm" data-testid="orphans-list">
                      {r.orphans.slice(0, 100).map((o) => (
                        <li key={o.key} className="flex items-center justify-between gap-3 px-3 py-2">
                          <span className="min-w-0"><span className="block truncate font-mono text-xs" title={o.key}>{o.key.split('/').slice(2).join('/')}</span>
                            <span className="text-xs text-muted-foreground">{o.group === 'comments' ? 'Comment attachment' : 'Form upload or private file'}{o.modifiedAt ? ` · written ${ago(o.modifiedAt)}` : ''}</span></span>
                          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{formatBytes(o.size)}</span>
                        </li>
                      ))}
                    </ul>
                    {r.orphans.length > 100 && <p className="text-xs text-muted-foreground">And {r.orphans.length - 100} more.</p>}
                    <Button variant="destructive" onClick={clean} disabled={busy !== null || waiting} data-testid="orphans-clean">{busy === 'clean' ? <Loader2 className="animate-spin" /> : <Eraser />}Clean up {formatBytes(r.orphanBytes)}</Button>
                  </div>)}
              {r && (r.kept.recent + r.kept.unknownAge + r.kept.unknownName + r.kept.inTrash + (r.kept.elsewhere ?? 0)) > 0 && (
                <p className="text-xs text-muted-foreground">Kept to be safe: {[r.kept.recent && `${r.kept.recent} written in the last ${r.minAgeHours} hours`, r.kept.inTrash && `${r.kept.inTrash} named in the Trash`, r.kept.elsewhere && `${r.kept.elsewhere} named in history, a release or a document`, r.kept.unknownAge && `${r.kept.unknownAge} without a time`, r.kept.unknownName && `${r.kept.unknownName} with names Separe does not write`].filter(Boolean).join(', ')}.</p>
              )}
            </>}
        </div>
      </SheetContent>
    </Sheet>
  )
}
