// TES-587: one file of Other files in a side sheet (?file=<id>): a preview (image, PDF, video, audio, text), its facts,
// where it is used (links to the comment, submission or document), and the actions. The preview loads through the
// file's signed URL; text is fetched and shown as text (never as HTML), only the first 256 KB.
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { Copy, Download, ExternalLink, FileQuestion, Lock, Trash2 } from 'lucide-react'
import { fullDate } from '@/lib/time'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { ErrorState } from '@/components/app/common'
import { KIND_ICONS, KIND_LABELS, checker } from '../shared'
import { STATE_HINTS, useOtherFile, type FileSourceInfo, type OtherFile } from './api'
import { SourceBadge, StateBadge, studioPath } from './OtherFiles'
import { formatBytes } from '@/lib/format'

const TEXT_TYPES = /^(text\/(plain|csv|markdown|vtt)|application\/json)(;|$)/
const TEXT_LIMIT = 256 * 1024

export function FileSheet({ id, onOpenChange, sources, onCopy, onDelete }: {
  id: string | null; onOpenChange: (o: boolean) => void; sources?: FileSourceInfo[]
  onCopy: (f: OtherFile) => void; onDelete: (f: OtherFile) => void
}) {
  const q = useOtherFile(id)
  const f = q.data
  return (
    <Sheet open={!!id} onOpenChange={onOpenChange}>
      <SheetContent className="w-full gap-0 overflow-y-auto p-0 sm:max-w-xl" data-testid="other-file-sheet">
        <SheetHeader className="border-b p-4 pr-12">
          <SheetTitle className="truncate" title={f?.name}>{f?.name ?? 'File'}</SheetTitle>
          <SheetDescription className="flex flex-wrap items-center gap-1.5">
            {f ? <><SourceBadge file={f} sources={sources} /><StateBadge state={f.state} />{f.private && <span className="inline-flex items-center gap-1 text-xs"><Lock className="size-3" aria-hidden />Private</span>}</> : 'Loading…'}
          </SheetDescription>
        </SheetHeader>
        {q.error ? <div className="p-4"><ErrorState size="compact" error={q.error} onRetry={() => q.refetch()} /></div>
          : !f ? <div className="space-y-3 p-4"><Skeleton className="aspect-video w-full" /><Skeleton className="h-4 w-2/3" /><Skeleton className="h-4 w-1/2" /></div>
          : <>
            <div className="p-4"><Preview file={f} /></div>
            <dl className="grid grid-cols-[minmax(7rem,auto)_1fr] gap-x-4 gap-y-2 px-4 pb-4 text-sm">
              <Fact label="Kind">{KIND_LABELS[f.kind]} <span className="font-mono text-xs text-muted-foreground">{f.mimeType}</span></Fact>
              <Fact label="Size">{formatBytes(f.size)}{f.width ? ` · ${f.width} × ${f.height}` : ''}{f.pages ? ` · ${f.pages} ${f.pages === 1 ? 'page' : 'pages'}` : ''}</Fact>
              <Fact label="Uploaded">{f.createdAt ? fullDate(f.createdAt) : '—'}</Fact>
              <Fact label="Uploaded by">{f.uploadedBy?.name ?? '—'}</Fact>
              <Fact label="State">{STATE_HINTS[f.state]}</Fact>
              {/* TES-982: the files of private documents are private in the same sense as a private file of the library. */}
              {f.private && <Fact label="Visibility">Private{f.usedIn[0]?.kind === 'document' ? `, follows the document “${f.usedIn[0].label ?? f.usedIn[0].documentId}”` : ''}</Fact>}
              <Fact label="Dataset"><span className="font-mono text-xs">{f.dataset}</span></Fact>
              <Fact label="Used in">
                {f.usedIn.length ? (
                  <ul className="space-y-1">
                    {f.usedIn.map((u) => (
                      <li key={`${u.kind}:${u.id}:${u.commentId ?? ''}`} className="min-w-0">
                        <span className="text-muted-foreground">{u.kind === 'comment' ? 'Comment on ' : u.kind === 'submission' ? 'Submission of ' : u.kind === 'discussion' ? 'Discussion ' : ''}</span>
                        {u.studioUrl ? <Link to={studioPath(u.studioUrl)} className="inline-flex items-center gap-1 underline-offset-4 hover:underline">{u.label ?? u.documentId ?? 'Open'}<ExternalLink className="size-3" aria-hidden /></Link>
                          : <span>{u.label ?? u.documentId ?? 'Something'}{u.trashed && <span className="text-muted-foreground"> (in the Trash)</span>}</span>}
                      </li>
                    ))}
                  </ul>
                ) : <span className="text-muted-foreground">Nothing</span>}
              </Fact>
            </dl>
            <SheetFooter className="flex-row flex-wrap justify-start gap-2 border-t p-4">
              <Button asChild variant="outline" size="sm"><a href={f.downloadUrl} download={f.name}><Download />Download</a></Button>
              <Button variant="outline" size="sm" onClick={() => onCopy(f)} data-testid="file-copy"><Copy />Copy to library</Button>
              {f.can.delete && <Button variant="outline" size="sm" className="text-destructive hover:text-destructive" onClick={() => onDelete(f)} data-testid="file-delete"><Trash2 />Delete</Button>}
            </SheetFooter>
          </>}
      </SheetContent>
    </Sheet>
  )
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return <><dt className="text-muted-foreground">{label}</dt><dd className="min-w-0 break-words">{children}</dd></>
}

function Preview({ file: f }: { file: OtherFile }) {
  const box = `flex min-h-48 items-center justify-center overflow-hidden rounded-lg border ${checker}`
  if (f.kind === 'image' || f.kind === 'vector') return <div className={box}><img src={f.url} alt={f.name} className="max-h-[60svh] max-w-full object-contain" /></div>
  if (f.mimeType === 'application/pdf') return <iframe src={`${f.url}#view=FitH`} title={`PDF: ${f.name}`} className="h-[60svh] w-full rounded-lg border bg-white" />
  if (f.kind === 'video') return <video src={f.url} controls preload="metadata" className="max-h-[60svh] w-full rounded-lg border bg-black" />
  if (f.kind === 'audio') return <audio src={f.url} controls preload="metadata" className="w-full" />
  if (TEXT_TYPES.test(f.mimeType)) return <TextPreview file={f} />
  const Icon = KIND_ICONS[f.kind] ?? FileQuestion
  return (
    <div className={`${box} flex-col gap-2 p-6 text-center text-sm text-muted-foreground`}>
      <Icon className="size-8" aria-hidden />
      <p>No preview for this kind of file.</p>
      <Button asChild size="sm" variant="outline"><a href={f.downloadUrl} download={f.name}><Download />Download</a></Button>
    </div>
  )
}

function TextPreview({ file }: { file: OtherFile }) {
  const [text, setText] = useState<string | null>(null)
  const [error, setError] = useState<unknown>(null)
  useEffect(() => {
    let live = true
    setText(null); setError(null)
    fetch(file.url, { headers: { range: `bytes=0-${TEXT_LIMIT - 1}` } })
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
      .then((t) => { if (live) setText(t) }).catch((e: unknown) => { if (live) setError(e) })
    return () => { live = false }
  }, [file.url])
  if (error) return <ErrorState size="compact" title="The text could not be loaded" description="Download the file instead." error={error} />
  if (text === null) return <Skeleton className="h-48 w-full" />
  return (
    <pre className="max-h-[60svh] overflow-auto rounded-lg border bg-muted/40 p-3 font-mono text-xs whitespace-pre-wrap" data-testid="text-preview">
      {text}{file.size > TEXT_LIMIT && <span className="text-muted-foreground">{'\n'}… (first {TEXT_LIMIT / 1024} KB of {formatBytes(file.size)})</span>}
    </pre>
  )
}
