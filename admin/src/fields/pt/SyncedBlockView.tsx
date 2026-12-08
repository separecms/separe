// TES-482 (N4): a synced block in the page editor. The block stores only the original's id ({ _ref }); this shows the
// original's current body inline (read with the editor's own access, draft over published), framed so it reads as
// shared content, with "Edit original" (opens the original) and "Synced in N pages" (backlinks of kind synced). An
// empty block asks for its original; the block toolbar's Edit changes it (the side sheet's SyncedBlockInput). A missing or unreadable original is a notice.
// 0.93: Unsync puts a copy of the original's blocks in the block's place (BlockObject's onUnsync), the page's own from then on.
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import { ExternalLink, RefreshCw, Repeat2, Unlink } from 'lucide-react'
import { useProject } from '@/lib/project'
import { api, ApiError } from '@/lib/api'
import { docPath, linksKey } from '@/lib/links'
import type { Doc, FieldDef, TypeDef } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { PortableTextView } from './WritingModePreview'

const isPt = (f: FieldDef) => f.type === 'array' && (f.of ?? []).some((m) => m.type === 'block')

/** The original type's rich-text field: `editor.body`, else its first Portable Text field (as the server decides). */
export function syncedBody(t: TypeDef | undefined): FieldDef | undefined {
  if (!t) return undefined
  const named = (t as { editor?: { body?: unknown } }).editor?.body
  return (typeof named === 'string' ? t.fields.find((f) => f.name === named && isPt(f)) : undefined) ?? t.fields.find(isPt)
}

export const syncedKey = (pid: string, ds: string, id: string) => [...linksKey(pid, ds), 'synced', id] as const

export default function SyncedBlockView({ value, onEdit, onUnsync, readOnly }: { value: { _ref?: unknown } | undefined; onEdit: () => void
  /** 0.93: replace the block with a copy of these blocks (the original's body as the editor reads it now). */
  onUnsync?: (blocks: unknown[]) => void; readOnly?: boolean }) {
  const p = useProject()
  const ref = typeof value?._ref === 'string' ? value._ref.replace(/^drafts\./, '') : ''
  const doc = useQuery({
    queryKey: [...syncedKey(p.pid, p.ds, ref), 'doc'], enabled: !!ref, retry: false, staleTime: 10_000,
    queryFn: () => p.papi.info(p.ds, ref).then((i) => (i.draft ?? i.published) as Doc | null),
  })
  const used = useQuery({
    queryKey: [...syncedKey(p.pid, p.ds, ref), 'used'], enabled: !!ref && !!doc.data, retry: false, staleTime: 10_000,
    queryFn: () => api<{ total: number }>(`${p.papi.base}/data/backlinks/${encodeURIComponent(p.ds)}/${encodeURIComponent(ref)}`, { query: { perspective: 'drafts', kind: 'synced', limit: 1 }, tag: 'studio.editor.synced' }).then((r) => r.total),
  })
  const frame = 'rounded-lg border-2 border-dashed border-sky-500/40 bg-sky-500/[0.03] dark:border-sky-400/40'

  if (!ref) {
    return (
      <div className={`${frame} flex flex-wrap items-center gap-3 p-3 pr-28`} data-testid="synced-block" data-state="empty">
        <Repeat2 className="size-4 shrink-0 text-sky-600 dark:text-sky-400" aria-hidden />
        <p className="min-w-0 flex-1 text-sm text-muted-foreground">A synced block shows the same content in every page that holds it. Pick its original.</p>
        {!readOnly && <Button size="sm" variant="outline" onClick={onEdit} data-testid="synced-block-pick">Choose original</Button>}
      </div>
    )
  }
  if (doc.isLoading) return <div className={`${frame} h-24 animate-pulse`} aria-busy="true" aria-label="Loading the synced block" data-testid="synced-block" data-state="loading" />
  if (doc.error || !doc.data) {
    const missing = doc.error instanceof ApiError && doc.error.status === 404
    return (
      <div className={`${frame} flex flex-wrap items-center gap-3 p-3 pr-28`} data-testid="synced-block" data-state={missing ? 'missing' : 'error'}>
        <Repeat2 className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <p className="min-w-0 flex-1 text-sm text-muted-foreground">{missing ? 'The original of this synced block was deleted, or you may not read it.' : 'The synced block could not be loaded.'}</p>
        {!missing && <Button size="sm" variant="ghost" onClick={() => doc.refetch()}><RefreshCw />Retry</Button>}
        {!readOnly && <Button size="sm" variant="outline" onClick={onEdit}>Choose another</Button>}
      </div>
    )
  }
  const original = doc.data
  const type = p.schema.types.find((t) => t.name === original._type)
  const body = syncedBody(type)
  const title = (typeof original.title === 'string' && original.title) || (typeof original.name === 'string' && original.name) || ref
  const n = used.data
  return (
    <div className={frame} data-testid="synced-block" data-state="ready" data-ref={ref}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-sky-500/20 px-3 py-1.5 pr-28" data-testid="synced-block-header">
        <Repeat2 className="size-3.5 shrink-0 text-sky-600 dark:text-sky-400" aria-hidden />
        <span className="min-w-0 truncate text-xs font-medium" title={title}>Synced · {title}</span>
        {typeof n === 'number' && <Badge variant="outline" className="text-[10px]" data-testid="synced-block-count">Synced in {n} {n === 1 ? 'page' : 'pages'}</Badge>}
        <span className="ml-auto flex items-center gap-1">
          {!readOnly && onUnsync && (
            <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" data-testid="synced-block-unsync"
              title="Copy the original's text into this page. Later changes to the original no longer show here."
              onClick={() => onUnsync(body && Array.isArray(original[body.name]) ? original[body.name] as unknown[] : [])}>
              <Unlink className="size-3.5" />Unsync
            </Button>
          )}
          <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" asChild>
            <Link to={docPath(p.to, original._type, ref)} data-testid="synced-block-edit-original"><ExternalLink className="size-3.5" />Edit original</Link>
          </Button>
        </span>
      </div>
      <div className="px-3 py-2">
        {body && Array.isArray(original[body.name]) && (original[body.name] as unknown[]).length
          ? <PortableTextView field={body} blocks={original[body.name]} compact />
          : <p className="text-sm text-muted-foreground italic">The original is empty. Edit it to fill every page that shows it.</p>}
      </div>
    </div>
  )
}
