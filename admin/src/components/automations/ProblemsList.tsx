// TES-281: validation issues from POST …/automations/validate. Clicking one selects its node and focuses the field.
import { AlertCircle, CheckCircle2, Loader2, TriangleAlert } from 'lucide-react'
import type { ValidationIssue } from '@/lib/automations'
import { cn } from '@/lib/utils'
import { useBuilder } from './context'
import { issueTarget, TRIGGER } from './graph'

export function ProblemsList({ className, onPicked }: { className?: string; onPicked?: () => void }) {
  const { def, issues, validating, select } = useBuilder()
  const sorted = [...issues].sort((a, b) => (a.level === b.level ? 0 : a.level === 'error' ? -1 : 1))
  const where = (i: ValidationIssue) => {
    const t = issueTarget(def, i.path)
    if (t.node === TRIGGER) return 'Trigger'
    if (t.node) { const s = def.steps.find((x) => x.id === t.node); return s?.title || t.node }
    return 'Automation'
  }
  if (!issues.length) return (
    <p className={cn('flex items-center gap-2 p-3 text-sm text-muted-foreground', className)} data-testid="problems-empty">
      {validating ? <><Loader2 className="size-4 animate-spin" />Checking…</> : <><CheckCircle2 className="size-4 text-emerald-600 dark:text-emerald-400" />No problems found.</>}
    </p>
  )
  return (
    <ul className={cn('divide-y', className)} aria-label="Problems" data-testid="problems">
      {sorted.map((i, n) => (
        <li key={`${i.path}-${i.code}-${n}`}>
          <button type="button" className="flex w-full items-start gap-2.5 px-3 py-2 text-left text-sm outline-none hover:bg-accent/50 focus-visible:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
            onClick={() => { const t = issueTarget(def, i.path); select(t.node, t.field); onPicked?.() }}>
            {i.level === 'error' ? <AlertCircle className="mt-0.5 size-4 shrink-0 text-destructive" aria-label="Error" /> : <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" aria-label="Warning" />}
            <span className="min-w-0 flex-1">
              <span className="block">{i.message}</span>
              <span className="block text-xs text-muted-foreground">{where(i)} · <span className="font-mono">{i.path}</span>{i.hint ? ` · ${i.hint}` : ''}</span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  )
}
