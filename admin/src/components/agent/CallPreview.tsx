// TES-699, TES-933: what a tool call an AI asks a person to decide would do. The server describes every call once
// (src/agent/call-preview.ts); this is the one component that draws it: the assistant's card, the Inbox, a run's page
// and the approvals outside projects. Everything here is plain text: titles and values are data an attacker may write.
import { AlertTriangle, ArrowUpRight, CircleCheck, FileText, Info } from 'lucide-react'
import { Link } from 'react-router'
import type { CallPreview as Preview } from '@/lib/agent'
import { Badge } from '@/components/ui/badge'
import { ToneBadge, type Tone } from '@/components/app/ToneBadge'
import { docPath } from '@/lib/links'
import { cn } from '@/lib/utils'

/** A path in the project (`useProject().to`). */
export type To = (...segments: (string | undefined)[]) => string

const EFFECT: Record<Preview['effect'], { label: string; tone: Tone }> = {
  read: { label: 'Reads only', tone: 'plain' },
  change: { label: 'Changes data', tone: 'info' },
  destructive: { label: 'Hard to undo', tone: 'bad' },
}
/** How strong the call is (from the tool's own hints), so a risky request stands out in the list. */
export function EffectBadges({ preview }: { preview: Preview }) {
  const e = EFFECT[preview.effect]
  return (
    <>
      {preview.dryRun && <Badge variant="secondary" className="h-5 text-[11px] font-normal" data-testid="call-dry-run">Dry run</Badge>}
      <ToneBadge tone={e.tone} className="h-5 text-[11px] font-normal">{e.label}</ToneBadge>
      {preview.external && <ToneBadge tone="warn" className="h-5 text-[11px] font-normal">Reaches outside Separe</ToneBadge>}
    </>
  )
}

/** The call in one line: what it does, or its tool. */
export const callHeadline = (p: Preview | null | undefined, tool: string) => p?.headline ?? p?.title ?? tool

/**
 * The description under a card's headline. `to` links documents and the subject into the project (left out outside
 * projects); `dataset`: the one the Studio shows, a document of another one is named without a link.
 */
export function CallPreview({ preview, to, dataset, onNavigate, compact }: { preview: Preview; to?: To; dataset?: string; /** Called when a link is followed (the chat stays open) */ onNavigate?: () => void; /** In the chat panel */ compact?: boolean }) {
  const text = compact ? 'text-xs' : 'text-sm'
  return (
    <div className={cn('space-y-2 pt-1', text)} data-testid="approval-preview">
      <p className="text-muted-foreground" data-testid="approval-consequence">{preview.consequence ?? preview.about}</p>
      {!!preview.documents?.length && (
        <ul className="grid gap-1" aria-label="Documents" data-testid="approval-documents">
          {preview.documents.map((d) => (
            <li key={d.id} className="flex min-w-0 items-start gap-1.5" data-id={d.id}>
              <FileText className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
              {d.title === null ? <span className="min-w-0 break-words"><code className="font-mono text-[0.9em] break-all">{d.id}</code> <span className="text-muted-foreground">(not found, or you may not read it)</span></span> : (
                <span className="min-w-0 break-words">
                  {to && d.type && d.dataset === dataset ? <Link to={docPath(to, d.type, d.id)} onClick={onNavigate} className="rounded-sm font-medium underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none">{d.title}</Link> : <span className="font-medium">{d.title}</span>}
                  {d.typeTitle && <span className="text-muted-foreground"> {d.typeTitle}{dataset && d.dataset !== dataset ? ` in ${d.dataset}` : ''}</span>}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {!!preview.points?.length && (
        <div>
          <p className="text-xs font-medium">What happens</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 break-words" data-testid="approval-points">
            {preview.points.map((x, i) => <li key={i}>{x}</li>)}
          </ul>
        </div>
      )}
      {!!preview.facts.length && (
        <dl className={cn('grid gap-x-4 gap-y-1', compact ? 'grid-cols-1' : 'grid-cols-[minmax(0,12rem)_minmax(0,1fr)]')} data-testid="approval-facts">
          {preview.facts.map((f) => (
            <div key={f.name} className={compact ? 'min-w-0' : 'contents'}>
              <dt className={cn('break-words text-muted-foreground', compact && 'text-[11px]')}>{f.label}</dt>
              <dd className="min-w-0 break-words">{f.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {preview.check && (
        <div data-testid="approval-check" data-ok={preview.check.ok}>
          <p className={cn('flex items-start gap-1.5', preview.check.ok ? 'text-emerald-700 dark:text-emerald-300' : 'text-destructive')}>
            {preview.check.ok ? <CircleCheck className="mt-0.5 size-3.5 shrink-0" aria-hidden /> : <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />}{preview.check.text}
          </p>
          {preview.check.problems.length > 0 && <ul className="mt-1 list-disc space-y-0.5 pl-9 break-words">{preview.check.problems.map((x, i) => <li key={i}>{x}</li>)}</ul>}
        </div>
      )}
      {preview.notes?.map((x, i) => <p key={i} className="flex items-start gap-1.5 text-muted-foreground" data-testid="approval-note"><Info className="mt-0.5 size-3.5 shrink-0" aria-hidden /><span className="min-w-0 break-words">{x}</span></p>)}
      {preview.subject?.to && to && (
        <Link to={to(...preview.subject.to)} onClick={onNavigate} className="inline-flex items-center gap-1 rounded-sm font-medium underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none" data-testid="approval-subject">
          Open {preview.subject.label}<ArrowUpRight className="size-3.5" aria-hidden />
        </Link>
      )}
    </div>
  )
}
