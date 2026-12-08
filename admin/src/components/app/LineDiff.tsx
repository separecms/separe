// 2026-11-16 (automation versions), TES-551 (W-G2): a line diff of two texts. From 640 px two columns, the older text
// on the left and what it is compared with on the right, changed lines side by side; on phones one column with the
// removed and added lines marked. The diff itself is lib/diff.ts (LCS, no dependency).
import { useMemo } from 'react'
import { useMediaQuery } from '@/lib/hooks'
import { sideBySide, type DiffLine } from '@/lib/diff'
import { cn } from '@/lib/utils'

const LINE = 'px-2 font-mono text-xs leading-5 whitespace-pre-wrap [overflow-wrap:anywhere]'
const tone = { removed: 'bg-rose-500/10 text-rose-800 dark:text-rose-300', added: 'bg-emerald-500/10 text-emerald-800 dark:text-emerald-300' }

/** Side by side from 640 px, unified below. `left` and `right` name the two texts. */
export function LineDiff({ lines, left, right, testId = 'line-diff', className }: { lines: DiffLine[]; left: string; right: string; testId?: string; className?: string }) {
  const wide = useMediaQuery('(min-width: 640px)')
  return wide ? <SideBySide lines={lines} left={left} right={right} testId={testId} className={className} /> : <Unified lines={lines} left={left} testId={testId} className={className} />
}

/** Two columns: the left text, what it is compared with on the right; changed lines side by side. */
export function SideBySide({ lines, left, right, testId = 'line-diff', className }: { lines: DiffLine[]; left: string; right: string; testId?: string; className?: string }) {
  const rows = useMemo(() => sideBySide(lines), [lines])
  return (
    <div role="table" aria-label={`Diff of ${left} and ${right}`} data-testid={testId} data-layout="side-by-side" className={cn('max-h-[70svh] overflow-y-auto', className)}>
      <div role="row" className="sticky top-0 z-10 grid grid-cols-2 border-b bg-muted/60 text-xs font-medium text-muted-foreground backdrop-blur">
        <span role="columnheader" className="px-3 py-1.5">{left}</span><span role="columnheader" className="border-l px-3 py-1.5">{right}</span>
      </div>
      {rows.map((r, i) => (
        <div key={i} role="row" className="grid grid-cols-2" data-kind={r.kind}>
          <Cell side={r.left} cls={r.kind === 'change' || r.kind === 'removed' ? tone.removed : ''} label={r.kind === 'same' ? undefined : `only in ${left}: `} />
          <Cell side={r.right} cls={r.kind === 'change' || r.kind === 'added' ? tone.added : ''} label={r.kind === 'same' ? undefined : `only in ${right}: `} border />
        </div>
      ))}
    </div>
  )
}
function Cell({ side, cls, label, border }: { side?: { n: number; text: string }; cls: string; label?: string; border?: boolean }) {
  if (!side) return <span role="cell" className={cn('bg-muted/40', border && 'border-l')} />
  return (
    <span role="cell" className={cn('grid grid-cols-[2.5rem_minmax(0,1fr)]', border && 'border-l', cls)}>
      <span aria-hidden className="py-px pr-2 text-right font-mono text-[11px] leading-5 text-muted-foreground/70 select-none">{side.n}</span>
      <span className={LINE}>{label && <span className="sr-only">{label}</span>}{side.text || ' '}</span>
    </span>
  )
}

/** Phones: one column, removed and added lines marked. */
export function Unified({ lines, left, testId = 'line-diff', className }: { lines: DiffLine[]; left: string; testId?: string; className?: string }) {
  return (
    <pre className={cn('max-h-[70svh] overflow-y-auto py-2', className)} aria-label={`Diff of ${left}`} data-testid={testId} data-layout="unified">
      {lines.map((l, i) => (
        <div key={i} className={cn(LINE, l.op === '-' && tone.removed, l.op === '+' && tone.added)}>
          <span aria-hidden className="mr-2 select-none opacity-60">{l.op}</span>{l.op !== ' ' && <span className="sr-only">{l.op === '-' ? `only in ${left}: ` : 'only in the comparison: '}</span>}{l.text}
        </div>
      ))}
    </pre>
  )
}
