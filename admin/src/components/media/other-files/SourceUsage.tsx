// TES-587: stored bytes by source (the media library and each file source), as the organization's storage quota counts
// them: one stacked bar and a row per source. Used by Media › Storage, Organization › Usage and Server admin › Storage.
import { cn } from '@/lib/utils'
import { formatBytes } from '@/lib/format'

/** Fixed colors per known source (light / dark), so a source keeps its color everywhere; others take the next free one. */
const COLORS: Record<string, string> = {
  assets: 'bg-[#2a78d6] dark:bg-[#3987e5]',
  comments: 'bg-[#1baf7a] dark:bg-[#199e70]',
  discussions: 'bg-[#8a5cd6] dark:bg-[#9a70e0]',
  forms: 'bg-[#eb6834] dark:bg-[#d95926]',
  private: 'bg-[#6250d6] dark:bg-[#9085e9]',
}
const SPARE = ['bg-[#d03b3b] dark:bg-[#e05555]', 'bg-[#fab219] dark:bg-[#fab219]', 'bg-[#8a6d3b] dark:bg-[#b08d57]', 'bg-[#8b8b8b] dark:bg-[#9a9a9a]']
export const SOURCE_LABELS: Record<string, string> = { assets: 'Media library', comments: 'Comment attachments', discussions: 'Discussion attachments', forms: 'Form uploads', private: 'Private document files' }

export function SourceUsage({ rows, className, compact }: { rows: { id: string; label?: string; bytes: number }[]; className?: string; compact?: boolean }) {
  const total = rows.reduce((n, r) => n + r.bytes, 0)
  let spare = 0
  const color = (id: string) => COLORS[id] ?? SPARE[spare++ % SPARE.length]
  const list = rows.map((r) => ({ ...r, label: r.label ?? SOURCE_LABELS[r.id] ?? r.id, color: color(r.id) }))
  return (
    <div className={cn('space-y-3', className)} data-testid="source-usage">
      <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-muted" role="img" aria-label={`Storage by source: ${list.map((r) => `${r.label} ${formatBytes(r.bytes)}`).join(', ')}`}>
        {total > 0 && list.filter((r) => r.bytes > 0).map((r) => <span key={r.id} className={r.color} style={{ width: `${Math.max(1, (r.bytes / total) * 100)}%` }} />)}
      </div>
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
