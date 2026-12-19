// TES-009: the Presentation tool's document panel. The open document's editor (the same editor as in Content, with
// the clicked field focused), or the documents on the current page.
import { lazy, Suspense } from 'react'
import { Link } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { ArrowUpRight, ChevronLeft, FileQuestion, MousePointerClick, X } from 'lucide-react'
import { useProject } from '@/lib/project'
import { typeIcon } from '@/lib/icons'
import { titleSelectExpr, display } from '@/lib/preview'
import { fieldLabel, type PageDoc } from '@/lib/presentation'
import type { TypeDef } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState, ErrorState } from '@/components/app/common'

const Editor = lazy(() => import('@/screens/editor/Editor').then((m) => ({ default: m.Editor })))

export function DocumentPanel({ open, focusRequest, pageDocs, connected, onOpen, onClose }: {
  open: { id: string; type: string | null; typeDef?: TypeDef } | null
  focusRequest: { path: string; n: number } | null
  pageDocs: PageDoc[]
  connected: boolean
  onOpen: (d: PageDoc) => void
  onClose: () => void
}) {
  const p = useProject()
  if (open) {
    const t = open.typeDef
    return (
      <div className="flex h-full min-h-0 flex-col">
        <div className="flex items-center gap-1 border-b px-2 py-1.5">
          <Button variant="ghost" size="sm" onClick={onClose} className="text-muted-foreground"><ChevronLeft />On this page{pageDocs.length ? ` (${pageDocs.length})` : ''}</Button>
          {focusRequest && <span className="ml-1 min-w-0 truncate rounded-md bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary" title={focusRequest.path}>{fieldLabel(focusRequest.path)}</span>}
          <div className="ml-auto flex items-center">
            {t && <Tooltip><TooltipTrigger asChild><Button variant="ghost" size="icon-sm" asChild><Link to={p.to('content', t.name, open.id)} aria-label="Open in the editor"><ArrowUpRight /></Link></Button></TooltipTrigger><TooltipContent>Open in the editor (leaves Presentation)</TooltipContent></Tooltip>}
            <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label="Close document" title="Close"><X /></Button>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-hidden">
          {!t || !p.canReadType(t.name)
            ? <EmptyState className="h-full" icon={FileQuestion} title={t ? 'You cannot open this document' : 'Unknown document type'}>
                {t ? `Your role cannot read ${t.title ?? t.name} documents.` : `“${open.type ?? 'unknown'}” is not in this project's schema. The site may be showing content from another project or dataset.`}
              </EmptyState>
            : <Suspense fallback={<div className="space-y-3 p-4"><Skeleton className="h-6 w-2/3" /><Skeleton className="h-9 w-full" /><Skeleton className="h-40 w-full" /></div>}>
                <Editor key={`${p.ds}:${open.id}`} typeDef={t} id={open.id} focusRequest={focusRequest} />
              </Suspense>}
        </div>
      </div>
    )
  }
  return <PageDocuments docs={pageDocs} connected={connected} onOpen={onOpen} />
}

function PageDocuments({ docs, connected, onOpen }: { docs: PageDoc[]; connected: boolean; onOpen: (d: PageDoc) => void }) {
  const p = useProject()
  const ids = docs.map((d) => d.id)
  const types = p.schema.types.filter((t) => docs.some((d) => d.type === t.name))
  const titlesQ = useQuery({
    queryKey: ['presentation-titles', p.pid, p.ds, ids.join(',')], enabled: ids.length > 0, staleTime: 10_000,
    queryFn: () => p.papi.query<{ _id: string; title: unknown }[]>(p.ds, `*[_id in $ids]{_id, "title": ${titleSelectExpr(types)}}`, { ids, lang: p.defaultLocale }, 'drafts'),
  })
  const titleOf = (id: string) => display(titlesQ.data?.find((x) => x._id === id)?.title, p.defaultLocale) || id
  if (!docs.length) {
    return (
      <EmptyState className="h-full" icon={MousePointerClick} title={connected ? 'Click something in the preview' : 'Waiting for the page'}>
        {connected ? 'Outlined text and images open their document and field here. Hold Alt (Option) to use links and buttons on the page.'
          : 'When the page runs the visual-editing overlay, the documents it shows are listed here.'}
      </EmptyState>
    )
  }
  return (
    <div className="flex h-full min-h-0 flex-col">
      <h2 className="border-b px-4 py-2.5 text-sm font-medium">On this page <span className="text-muted-foreground">· {docs.length}</span></h2>
      {titlesQ.error && <ErrorState size="compact" className="m-3" error={titlesQ.error} onRetry={() => titlesQ.refetch()} />}
      <ul className="min-h-0 flex-1 overflow-y-auto p-2">
        {docs.map((d) => {
          const t = p.schema.types.find((x) => x.name === d.type)
          const Icon = typeIcon(t)
          return (
            <li key={d.id}>
              <button type="button" onClick={() => onOpen(d)} className="flex w-full items-center gap-3 rounded-md px-2 py-2 text-left text-sm hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-md border bg-muted/50 text-muted-foreground"><Icon className="size-4" /></span>
                <span className="min-w-0 flex-1">
                  {titlesQ.isLoading ? <Skeleton className="h-4 w-32" /> : <span className="block truncate font-medium">{titleOf(d.id)}</span>}
                  <span className="block truncate text-xs text-muted-foreground">{t?.title ?? d.type}</span>
                </span>
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
