// 0.37 (A1, TES-373): a proposal from the assistant: the changed fields as a diff, Apply to draft / Discard. Nothing is
// written before Apply; Apply writes the draft only (never publishes). TES-770: the shared field diff (words changed in
// place), and with several fields a checkbox each: Apply writes only the fields that stay ticked (TES-815: the shared
// FieldChangeList, also in the editor's AI assist dialog).
import { Link } from 'react-router'
import { AlertTriangle, Check, FilePlus2, FileText, Loader2, X } from 'lucide-react'
import type { Proposal } from '@/lib/assistant'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { FieldChangeList, useFieldSelection } from '@/components/app/FieldDiff'
import { cn } from '@/lib/utils'
import { timeOnly } from '@/lib/time'

const STATUS: Record<Proposal['status'], string> = { pending: '', applied: 'Applied to the draft', discarded: 'Discarded', expired: 'Expired' }

export function ProposalCard({ proposal: p, anchor, name, href, busy, readOnly, onApply, onDiscard }: { proposal: Proposal; /** The card's id on the page (Craft's list of changes goes to it). */ anchor?: string; /** The assistant's name (Do it: who applied it). */ name: string; href: string; busy: 'apply' | 'discard' | null; readOnly: boolean; onApply: (paths?: string[]) => void; onDiscard: () => void }) {
  const Icon = p.created ? FilePlus2 : FileText
  const pending = p.status === 'pending' && !readOnly
  const choose = pending && p.changes.length > 1 && p.changes.length <= 12
  const sel = useFieldSelection(p.changes.map((c) => c.path), p.id)
  const kept = sel.kept
  const applied = p.appliedPaths ? new Set(p.appliedPaths) : null
  return (
    <section id={anchor} tabIndex={anchor ? -1 : undefined} className="rounded-lg border bg-card p-3 shadow-xs outline-none" aria-label={`Proposal: ${p.title}`} data-testid="assistant-proposal" data-status={p.status} data-replaced={p.replacedBy ? '' : undefined}>
      <header className="mb-2 flex min-w-0 items-start gap-2">
        <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {p.status === 'applied' || p.created ? <span className="truncate text-sm font-medium">{p.title}</span> : <Link to={href} className="truncate text-sm font-medium hover:underline">{p.title}</Link>}
            <Badge variant="secondary" className="shrink-0">{p.created ? `New ${p.typeTitle ?? p.type}` : p.typeTitle ?? p.type}</Badge>
          </div>
          {p.summary && <p className="mt-0.5 text-xs text-muted-foreground">{p.summary}</p>}
        </div>
      </header>
      <FieldChangeList dataset={p.dataset} idPrefix={`proposal-${p.id}`} changes={p.changes.map((c) => ({ key: c.path, path: c.path, label: c.label, before: c.before, after: c.after }))}
        selection={choose ? { skipped: sel.skipped, toggle: sel.toggle, disabled: !!busy } : undefined} notApplied={applied && new Set(p.changes.map((c) => c.path).filter((x) => !applied.has(x)))} />
      {!p.valid && p.status === 'pending' && (
        <p className="mt-2 flex items-center gap-1.5 text-xs text-amber-700 dark:text-amber-300"><AlertTriangle className="size-3.5" />{p.errors} validation issue{p.errors === 1 ? '' : 's'}: the draft is saved but cannot be published until fixed</p>
      )}
      {p.status === 'pending' && p.asks && <p className="mt-2 text-xs text-muted-foreground" data-testid="proposal-asks" data-reason={p.asks.reason}>{p.asks.text}</p>}
      {p.status === 'pending' && !readOnly ? (
        <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
          {p.expiresAt && <span className="mr-auto text-[11px] text-muted-foreground" data-testid="proposal-expires">Apply by {timeOnly(p.expiresAt)}</span>}
          <Button size="sm" variant="ghost" onClick={onDiscard} disabled={!!busy} data-testid="proposal-discard">{busy === 'discard' ? <Loader2 className="animate-spin" /> : <X />}Discard</Button>
          <Button size="sm" onClick={() => onApply(kept.length < p.changes.length ? kept : undefined)} disabled={!!busy || (choose && !kept.length)} title={choose && !kept.length ? 'Tick a field to apply, or discard the proposal' : undefined} data-testid="proposal-apply">
            {busy === 'apply' ? <Loader2 className="animate-spin" /> : <Check />}{choose && kept.length < p.changes.length ? `Apply ${kept.length} of ${p.changes.length}` : 'Apply to draft'}
          </Button>
        </div>
      ) : p.status !== 'pending' && (
        <p className={cn('mt-2 flex items-center gap-1.5 text-xs', p.status === 'applied' ? 'text-emerald-700 dark:text-emerald-300' : 'text-muted-foreground')} role="status">
          {p.status === 'applied' ? <Check className="size-3.5" /> : <X className="size-3.5" />}{p.status === 'discarded' && p.replacedBy ? 'Replaced by a newer proposal: nothing was applied' : p.status === 'applied' && p.auto ? `${name} applied it to the draft` : STATUS[p.status]}{p.status === 'applied' && applied ? ` (${applied.size} of ${p.changes.length} fields)` : ''}
          {p.status === 'applied' && <Link to={href} className="ml-auto underline-offset-2 hover:underline">Open</Link>}
        </p>
      )}
    </section>
  )
}
