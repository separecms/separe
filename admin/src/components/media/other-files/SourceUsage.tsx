// TES-587: stored bytes by source (the media library and each file source), as the organization's storage quota counts
// them: one stacked bar and a row per source. Used by Media › Storage, Organization › Usage and Server admin › Database & storage › Stored files.
import { cn } from '@/lib/utils'
import { formatBytes } from '@/lib/format'

/** Fixed colors per known source (light / dark), so a source keeps its color everywhere; others take the next free one. */
const COLORS: Record<string, string> = {
  assets: 'bg-[#2a78d6] dark:bg-[#3987e5]',
  comments: 'bg-[#1baf7a] dark:bg-[#199e70]',
  discussions: 'bg-[#c2408f] dark:bg-[#d65ba4]',
  forms: 'bg-[#eb6834] dark:bg-[#d95926]',
  private: 'bg-[#6250d6] dark:bg-[#9085e9]',
}
const SPARE = ['bg-[#d03b3b] dark:bg-[#e05555]', 'bg-[#fab219] dark:bg-[#fab219]', 'bg-[#8a6d3b] dark:bg-[#b08d57]', 'bg-[#8b8b8b] dark:bg-[#9a9a9a]']
export const SOURCE_LABELS: Record<string, string> = { assets: 'Media library', comments: 'Comment attachments', discussions: 'Discussion attachments', forms: 'Form uploads', private: 'Private document files' }

/** The rows with their labels and colours (fixed per known source; others take the next spare one, in order). */
function labelled(rows: { id: string; label?: string; bytes: number }[]) {
  let spare = 0
  return rows.map((r) => ({ ...r, label: r.label ?? SOURCE_LABELS[r.id] ?? r.id, color: COLORS[r.id] ?? SPARE[spare++ % SPARE.length] }))
}

/** TES-831: the stacked bar alone (a project's row in Organization › Usage); the same colours as SourceUsage. */
export function SourceBar({ rows, className, of }: { rows: { id: string; label?: string; bytes: number }[]; className?: string; /** the bar's full width in bytes (default: the rows' total) */ of?: number }) {
  const list = labelled(rows)
  const total = of ?? rows.reduce((n, r) => n + r.bytes, 0)
  return (
    <div className={cn('flex h-2 w-full overflow-hidden rounded-full bg-muted', className)} role="img" aria-label={`Storage by source: ${list.filter((r) => r.bytes > 0).map((r) => `${r.label} ${formatBytes(r.bytes)}`).join(', ') || 'nothing stored'}`}>
      {total > 0 && list.filter((r) => r.bytes > 0).map((r) => <span key={r.id} className={r.color} style={{ width: `${Math.max(0.5, (r.bytes / total) * 100)}%` }} />)}
    </div>
  )
}

export function SourceUsage({ rows, className, compact }: { rows: { id: string; label?: string; bytes: number }[]; className?: string; compact?: boolean }) {
  const list = labelled(rows)
  return (
    <div className={cn('space-y-3', className)} data-testid="source-usage">
      <SourceBar rows={rows} className="h-2.5" />
      <ul className={cn('grid gap-x-6 gap-y-1.5 text-sm', compact ? 'grid-cols-1' : 'sm:grid-cols-2')}>
        {list.map((r) => (
          <li key={r.id} className="flex min-w-0 items-center gap-2">
            <span className={cn('size-2.5 shrink-0 rounded-sm', r.color)} aria-hidden />
            <span className="min-w-0 flex-1 truncate">{r.label}</span>
            <span className="text-muted-foreground tabular-nums">{formatBytes(r.bytes)}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}
