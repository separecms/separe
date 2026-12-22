// TES-482 (N4): a rich-text field of a revision next to the current version, block by block (the server's diff,
// @separecms/pt-diff): added, removed, changed and moved blocks with the words that changed inside them, marks and
// links that changed on the same text, and object blocks with the keys that changed. One column at every width (it
// reads at 375 px); "Restore block" brings the revision's version of one block back into the draft (only against the
// current version, where `before` is the revision). TES-950: `sides` names the two versions; the parts of a changed
// object block (a picture, a table, a call to action) show as in any other field (FieldDiff).
import { useMemo, useState } from 'react'
import { ChevronDown, RotateCcw } from 'lucide-react'
import { diffPortableText, type PtBlockDiff } from '@separecms/pt-diff'
import { FieldDiff, WordDiff, type DiffRefs, type DiffSides } from '@/components/app/FieldDiff'
import type { DiffField } from '@/lib/value-diff'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'

const STATUS: Record<PtBlockDiff['status'], { label: string; edge: string; badge: string }> = {
  added: { label: 'Added', edge: 'border-l-emerald-500', badge: 'border-emerald-500/30 text-emerald-700 dark:text-emerald-400' },
  removed: { label: 'Removed', edge: 'border-l-destructive', badge: 'border-destructive/30 text-destructive' },
  changed: { label: 'Changed', edge: 'border-l-amber-500', badge: 'border-amber-500/40 text-amber-700 dark:text-amber-400' },
  moved: { label: 'Moved', edge: 'border-l-sky-500', badge: 'border-sky-500/30 text-sky-700 dark:text-sky-400' },
  unchanged: { label: 'Unchanged', edge: 'border-l-border', badge: '' },
}

// TES-770: the words of a changed block are the shared WordDiff (components/app/FieldDiff.tsx), as on the assistant's proposals.

function plain(b: unknown): string {
  if (!b || typeof b !== 'object') return ''
  const o = b as Record<string, unknown>
  if (o._type !== 'block' || !Array.isArray(o.children)) return ''
  return o.children.map((c) => (c && typeof c === 'object' && typeof (c as { text?: unknown }).text === 'string' ? (c as { text: string }).text : '')).join('')
}

interface ViewProps { before: unknown; after: unknown; field?: DiffField; refs?: DiffRefs; sides: DiffSides; onRestoreBlock?: (key: string) => Promise<void> }

function Block({ d, canRestore, onRestore, busy, field, refs, sides }: { d: PtBlockDiff; canRestore: boolean; onRestore: (key: string) => void; busy: boolean } & Pick<ViewProps, 'field' | 'refs' | 'sides'>) {
  const member = field?.of?.find((m) => (m.name || m.type) === d.type)
  const s = STATUS[d.status]
  const restorable = canRestore && d.status !== 'added' && d.status !== 'unchanged' && !(d.status === 'moved' && !d.changed)
  return (
    <li className={cn('rounded-md border border-l-4 bg-card px-3 py-2', s.edge)} data-testid="pt-diff-block" data-status={d.status} data-key={d.key}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-xs font-medium">{d.label.charAt(0).toUpperCase() + d.label.slice(1)}</span>
        <Badge variant="outline" className={cn('text-[10px]', s.badge)}>{d.status === 'moved' && d.changed ? 'Moved and changed' : s.label}</Badge>
        {d.style && <span className="text-xs text-muted-foreground">{d.style.before} → {d.style.after}</span>}
        {restorable && (
          <Button variant="ghost" size="sm" className="ml-auto h-7 gap-1 px-2 text-xs" disabled={busy} onClick={() => onRestore(d.key)} data-testid="pt-diff-restore-block">
            <RotateCcw className="size-3.5" />Restore block
          </Button>
        )}
      </div>
      <div className="mt-1 min-w-0">
        {d.truncated && <p className="mb-1 text-xs text-muted-foreground" data-testid="pt-diff-truncated">Too large to compare word by word: the block changed.</p>}
        {d.words ? <WordDiff words={d.words} />
          : d.type === 'block' ? <p className={cn('text-sm whitespace-pre-wrap [overflow-wrap:anywhere]', d.status === 'unchanged' && 'text-muted-foreground')}>{plain(d.after ?? d.before) || <span className="italic text-muted-foreground">Empty line</span>}</p>
          : d.status === 'unchanged' || (d.status === 'moved' && !d.changed) ? <p className="text-sm text-muted-foreground">Same content</p>
          : <FieldDiff before={d.before} after={d.after} field={member} refs={refs} sides={sides} bare />}
        {d.marks?.map((m, i) => (
          <p key={i} className="mt-1 text-xs text-muted-foreground [overflow-wrap:anywhere]" data-testid="pt-diff-marks">
            Formatting of “<span className="text-foreground">{m.text}</span>”: {[...m.added.map((x) => `+ ${x}`), ...m.removed.map((x) => `− ${x}`)].join(', ')}
          </p>
        ))}
        {d.links && !d.marks && (d.links.added.length > 0 || d.links.removed.length > 0) && (
          <p className="mt-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">Links: {[...d.links.added.map((x) => `+ ${x}`), ...d.links.removed.map((x) => `− ${x}`)].join(', ')}</p>
        )}
      </div>
    </li>
  )
}

/** The rich-text diff of one field, `before` against `after`. `onRestoreBlock` offers to bring a block of `before` back. */
export function PtDiffView({ before, after, field, refs, sides, onRestoreBlock }: ViewProps) {
  const d = useMemo(() => diffPortableText(before, after), [before, after])
  const [showAll, setShowAll] = useState(false)
  const [busy, setBusy] = useState(false)
  const restore = async (key: string) => { setBusy(true); try { await onRestoreBlock?.(key) } finally { setBusy(false) } }
  const visible = showAll ? d.blocks : d.blocks.filter((b) => b.status !== 'unchanged')
  const counts = [d.added && `${d.added} added`, d.removed && `${d.removed} removed`, d.changed && `${d.changed} changed`, d.moved && `${d.moved} moved`].filter(Boolean).join(' · ')
  return (
    <div className="space-y-2" data-testid="pt-diff">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span data-testid="pt-diff-summary">{counts || 'No block changed'}</span>
        <span className="flex items-center gap-3">
          <span><del className="rounded-sm bg-destructive/15 px-1 text-destructive">{sides.before}</del> <ins className="rounded-sm bg-emerald-500/15 px-1 text-emerald-800 no-underline dark:text-emerald-300">{sides.after}</ins></span>
          {d.unchanged > 0 && (
            <Button variant="ghost" size="sm" className="h-7 gap-1 px-2 text-xs" onClick={() => setShowAll((v) => !v)} aria-expanded={showAll} data-testid="pt-diff-toggle">
              <ChevronDown className={cn('size-3.5 transition-transform', showAll && 'rotate-180')} />{showAll ? 'Hide' : 'Show'} {d.unchanged} unchanged
            </Button>
          )}
        </span>
      </div>
      {visible.length === 0 ? <p className="text-sm text-muted-foreground">The blocks are the same; only hidden keys differ.</p> : (
        <ol className="space-y-2" aria-label="Blocks">
          {visible.map((b) => <Block key={`${b.status}-${b.key}`} d={b} field={field} refs={refs} sides={sides} canRestore={!!onRestoreBlock} onRestore={restore} busy={busy} />)}
        </ol>
      )}
    </div>
  )
}
