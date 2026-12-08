// Compact document diff: per-dataset counters plus a scrollable list of changed ids (with changed fields).
import { Minus, Pencil, Plus } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'
import type { CommentRestore, DocDiff, RedirectRestore } from '@/lib/dataops'

const OP = {
  added: { icon: Plus, cls: 'text-emerald-600 dark:text-emerald-400', label: 'added' },
  removed: { icon: Minus, cls: 'text-destructive', label: 'removed' },
  changed: { icon: Pencil, cls: 'text-sky-600 dark:text-sky-400', label: 'changed' },
} as const

/** A count of none is muted: only real changes carry the colour of their kind. */
const countCls = (n: number, cls: string) => (n ? cls : 'font-normal text-muted-foreground')

export function DiffCounts({ diff, className }: { diff: Pick<DocDiff, 'added' | 'removed' | 'changed' | 'unchanged'>; className?: string }) {
  return (
    <div className={cn('flex flex-wrap items-center gap-1.5 text-xs', className)}>
      <Badge variant="outline" className={countCls(diff.added, 'border-emerald-500/30 text-emerald-700 dark:text-emerald-400')}>+{diff.added} added</Badge>
      <Badge variant="outline" className={countCls(diff.changed, 'border-sky-500/30 text-sky-700 dark:text-sky-400')}>~{diff.changed} changed</Badge>
      <Badge variant="outline" className={countCls(diff.removed, 'border-destructive/30 text-destructive')}>−{diff.removed} removed</Badge>
      <span className="text-muted-foreground">{diff.unchanged} unchanged</span>
    </div>
  )
}

/** TES-750: the redirects a restore puts back as the snapshot holds them (restored), removes (added since) and keeps. */
export function RedirectRestoreLine({ redirects }: { redirects?: RedirectRestore }) {
  if (!redirects || !(redirects.restored + redirects.removed)) return null
  return (
    <p className="text-xs text-muted-foreground" data-testid="restore-redirects">
      Redirects: {[`${redirects.restored} restored`, redirects.removed ? `${redirects.removed} newer removed` : '', `${redirects.unchanged} unchanged`, redirects.skipped ? `${redirects.skipped} skipped` : ''].filter(Boolean).join(', ')}
    </p>
  )
}

/** TES-538: the comments a restore or a copy puts back (restored), skips (their document is not restored) and replaces (removed). */
export function CommentRestoreLine({ comments }: { comments?: CommentRestore }) {
  if (!comments || !(comments.restored + comments.skipped + comments.removed)) return null
  const n = (k: number, what: string) => `${k} ${what}`
  return (
    <p className="text-xs text-muted-foreground" data-testid="restore-comments">
      Comments: {[n(comments.restored, 'restored'), comments.removed ? n(comments.removed, 'newer removed') : '', comments.skipped ? n(comments.skipped, 'skipped') : ''].filter(Boolean).join(', ')}
    </p>
  )
}

export function DiffList({ diff, max = 200 }: { diff: DocDiff; max?: number }) {
  if (!diff.changes.length) return <p className="py-3 text-sm text-muted-foreground">No document changes.</p>
  return (
    <ul className="max-h-64 divide-y overflow-y-auto rounded-md border text-sm" aria-label="Changed documents">
      {diff.changes.slice(0, max).map((c) => {
        const o = OP[c.op]
        return (
          <li key={c.op + c.id} className="flex items-center gap-2 px-3 py-1.5">
            <o.icon className={cn('size-3.5 shrink-0', o.cls)} aria-label={o.label} />
            <span className="truncate font-mono text-xs">{c.id}</span>
            <span className="shrink-0 text-xs text-muted-foreground">{c.type}</span>
            {c.fields && c.fields.length > 0 && <span className="ml-auto truncate text-xs text-muted-foreground">{c.fields.join(', ')}</span>}
          </li>
        )
      })}
      {(diff.truncated || diff.changes.length > max) && <li className="px-3 py-1.5 text-xs text-muted-foreground">… more changes not shown</li>}
    </ul>
  )
}
