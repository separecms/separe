// 0.37 (A1, TES-373): a proposal from the assistant: the changed fields as a diff, Apply to draft / Discard. Nothing is
// written before Apply; Apply writes the draft only (never publishes). TES-770: the shared field diff (words changed in
// place), and with several fields a checkbox each: Apply writes only the fields that stay ticked.
import { useState } from 'react'
import { Link } from 'react-router'
import { AlertTriangle, Check, FilePlus2, FileText, Loader2, X } from 'lucide-react'
import type { Proposal } from '@/lib/assistant'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { FieldDiff } from '@/components/app/FieldDiff'
import { cn } from '@/lib/utils'
import { DATE_LOCALE } from '@/lib/time'

const STATUS: Record<Proposal['status'], string> = { pending: '', applied: 'Applied to the draft', discarded: 'Discarded', expired: 'Expired' }

export function ProposalCard({ proposal: p, href, busy, readOnly, onApply, onDiscard }: { proposal: Proposal; href: string; busy: 'apply' | 'discard' | null; readOnly: boolean; onApply: (paths?: string[]) => void; onDiscard: () => void }) {
  const Icon = p.created ? FilePlus2 : FileText
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set())
  const pending = p.status === 'pending' && !readOnly
  const choose = pending && p.changes.length > 1 && p.changes.length <= 12
  const kept = p.changes.filter((c) => !skipped.has(c.path)).map((c) => c.path)
  const applied = p.appliedPaths ? new Set(p.appliedPaths) : null
  const toggle = (path: string, on: boolean) => setSkipped((s) => { const n = new Set(s); if (on) n.delete(path); else n.add(path); return n })
  return (
    <section className="rounded-lg border bg-card p-3 shadow-xs" aria-label={`Proposal: ${p.title}`} data-testid="assistant-proposal" data-status={p.status}>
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
      <ul className="space-y-2.5">
        {p.changes.slice(0, 12).map((c) => {
          const off = choose ? skipped.has(c.path) : !!applied && !applied.has(c.path)
          const id = `proposal-${p.id}-${c.path}`
          return (
            <li key={c.path} data-testid="proposal-change" data-path={c.path} data-skipped={off || undefined}>
              <div className="mb-1 flex min-w-0 items-center gap-2">
                {choose && <Checkbox id={id} checked={!off} onCheckedChange={(v) => toggle(c.path, v === true)} disabled={!!busy} aria-label={`Apply ${c.label}`} data-testid="proposal-keep" />}
                <label htmlFor={choose ? id : undefined} className={cn('min-w-0 truncate text-xs font-medium text-muted-foreground', off && 'line-through')}>{c.label}</label>
                {off && !choose && <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">Not applied</span>}
              </div>
              <FieldDiff before={c.before} after={c.after} className={cn(off && 'opacity-50')} />
            </li>
          )
        })}
        {p.changes.length > 12 && <li className="text-xs text-muted-foreground">and {p.changes.length - 12} more fields</li>}
      </ul>
      {!p.valid && p.status === 'pending' && (
        <p className="mt-2 flex items-center gap-1.5 text-xs text-amber-700 dark:text-amber-300"><AlertTriangle className="size-3.5" />{p.errors} validation issue{p.errors === 1 ? '' : 's'}: the draft is saved but cannot be published until fixed</p>
      )}
      {p.status === 'pending' && !readOnly ? (
        <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
          {p.expiresAt && <span className="mr-auto text-[11px] text-muted-foreground" data-testid="proposal-expires">Apply by {new Date(p.expiresAt).toLocaleTimeString(DATE_LOCALE, { timeStyle: 'short' })}</span>}
          <Button size="sm" variant="ghost" onClick={onDiscard} disabled={!!busy} data-testid="proposal-discard">{busy === 'discard' ? <Loader2 className="animate-spin" /> : <X />}Discard</Button>
          <Button size="sm" onClick={() => onApply(kept.length < p.changes.length ? kept : undefined)} disabled={!!busy || (choose && !kept.length)} title={choose && !kept.length ? 'Tick a field to apply, or discard the proposal' : undefined} data-testid="proposal-apply">
            {busy === 'apply' ? <Loader2 className="animate-spin" /> : <Check />}{choose && kept.length < p.changes.length ? `Apply ${kept.length} of ${p.changes.length}` : 'Apply to draft'}
          </Button>
        </div>
      ) : p.status !== 'pending' && (
        <p className={cn('mt-2 flex items-center gap-1.5 text-xs', p.status === 'applied' ? 'text-emerald-700 dark:text-emerald-300' : 'text-muted-foreground')} role="status">
          {p.status === 'applied' ? <Check className="size-3.5" /> : <X className="size-3.5" />}{STATUS[p.status]}{p.status === 'applied' && applied ? ` (${applied.size} of ${p.changes.length} fields)` : ''}
          {p.status === 'applied' && <Link to={href} className="ml-auto underline-offset-2 hover:underline">Open</Link>}
        </p>
      )}
    </section>
  )
}
