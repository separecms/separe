// TES-456: a schema change the assistant proposed (propose_schema_change). The card shows the diff grouped by type,
// the impact on stored documents, the server's check, and what the person can do:
//   live schema, may apply   Apply (a destructive or breaking change asks first), Dismiss
//   live schema, may not     read-only: why, and who can apply it; Send for approval (TES-456 review; TES-879: it waits in the Inbox's All tasks); Dismiss
// The impact (counts, sample ids, what would fail) shows only to people who could apply the change (impactHidden).
//   schema managed in code   the updated defineType per type and the deploy command, each with Copy; Dismiss
// TES-945: the card starts with the change in plain sentences (made by the server: types, fields, terms, what happens to
// stored content); every single change is one click below. An applied change says what it made and can be undone.
// Nothing changes before Apply (or, in a conversation that says Do it, before the server found the change safe); the server checks the permissions and the schema again (409 when it changed since).
import { useState } from 'react'
import { Link } from 'react-router'
import { AlertTriangle, ArrowRight, Check, ChevronRight, Code2, Loader2, Lock, Send, Shapes, Undo2, X } from 'lucide-react'
import type { Proposal, SchemaCard, SchemaCardChange, SchemaCardType } from '@/lib/assistant'
import { confirmDialog } from '@/components/app/confirm'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { CodeBlock } from '@/components/app/common'
import { ActionError } from '@/components/app/StateScreen'
import { cn } from '@/lib/utils'
import { plural } from '@/lib/format'
import { timeOnly } from '@/lib/time'
import { ToneBadge } from '@/components/app/ToneBadge'

const STATUS: Record<Proposal['status'], string> = { pending: '', applied: 'Applied to the schema', discarded: 'Dismissed', expired: 'Expired' }
const statusText = (p: Proposal) => (p.status === 'discarded' && p.sentToTasks ? 'Sent for approval' : STATUS[p.status])

/** The diff and the impact of a schema proposal (also used by Tasks › AI proposals). */
export function SchemaChangeBody({ card, settled = false }: { card: SchemaCard; /** Decided: the single changes start closed. */ settled?: boolean }) {
  const words = card.words ?? []
  const count = card.types.reduce((n, t) => n + t.changes.length + t.renames.length, 0)
  // A short change shows at once; a long one, or one that only makes new types, is said by the sentences.
  const [open, setOpen] = useState(!words.length || card.owner === 'code' || (!settled && count <= 8 && card.types.some((t) => !t.created)))
  const types = card.types.map((t) => <TypeGroup key={t.name} type={t} owner={card.owner} />)
  return (
    <div className="space-y-3">
      {words.length > 0 && <ul className="space-y-1 text-sm" data-testid="schema-proposal-words">{words.map((w) => <li key={w} className="[overflow-wrap:anywhere]">{w}</li>)}</ul>}
      <ImpactBadges card={card} />
      {card.impactHidden && <p className="text-xs text-muted-foreground" data-testid="schema-proposal-impact-hidden">How many documents this changes is shown to people who can apply it.</p>}
      {card.problems.length > 0 && (
        <ActionError error={`The server's check found ${plural(card.problems.length, 'problem')}`} listIssues={false} className="text-xs" data-testid="schema-proposal-problems">
          <ul className="mt-1 space-y-0.5">{card.problems.slice(0, 6).map((p) => <li key={p.path + p.message} className="break-words"><code className="font-mono">{p.path}</code>: {p.message}</li>)}</ul>
          <p className="mt-1 text-muted-foreground">Ask the assistant for a corrected change.</p>
        </ActionError>
      )}
      {!words.length ? types : (
        <Collapsible open={open} onOpenChange={setOpen}>
          <CollapsibleTrigger className="flex items-center gap-1 rounded-md text-xs text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none" data-testid="schema-proposal-details">
            <ChevronRight className={cn('size-3.5 shrink-0 transition-transform motion-reduce:transition-none', open && 'rotate-90')} aria-hidden />{open ? 'Hide' : 'Show'} every change
          </CollapsibleTrigger>
          <CollapsibleContent className="mt-2 space-y-3">{types}</CollapsibleContent>
        </Collapsible>
      )}
      {card.alsoAffects.length > 0 && (
        <p className="text-xs text-muted-foreground">
          Also affects {card.alsoAffects.map((a) => `${a.title} (${plural(a.documents, 'document')}${a.wouldFail ? `, ${a.wouldFail} would not validate` : ''})`).join(', ')}: they use a changed group of fields.
        </p>
      )}
      {card.forceRequired && (
        <p className="flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-300"><AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />Some documents would no longer validate. They stay readable and are reported as invalid until someone fixes them.</p>
      )}
    </div>
  )
}

function ImpactBadges({ card }: { card: SchemaCard }) {
  const failing = card.types.reduce((n, t) => n + (t.impact?.wouldFail ?? 0), 0) + card.alsoAffects.reduce((n, a) => n + a.wouldFail, 0)
  const dropped = card.types.reduce((n, t) => n + t.removedWithData.reduce((m, r) => m + r.documents, 0), 0)
  return (
    <div className="flex flex-wrap gap-1.5" aria-label="Impact" data-testid="schema-proposal-impact">
      {card.documents !== null && <Badge variant="secondary">{plural(card.documents, 'document')} affected</Badge>}
      {card.problems.length === 0 ? <ToneBadge tone="ok"><Check aria-hidden />Check passed</ToneBadge>
        : <Badge variant="outline" className="border-destructive/40 text-destructive"><X aria-hidden />Check failed</Badge>}
      {card.destructive && <Badge variant="outline" className="border-destructive/40 text-destructive" data-testid="schema-proposal-destructive">Destructive</Badge>}
      {card.breaking && !card.destructive && <ToneBadge tone="warn">Breaking</ToneBadge>}
      {failing > 0 && <ToneBadge tone="warn">{failing} would not validate</ToneBadge>}
      {dropped > 0 && <Badge variant="outline" className="border-destructive/40 text-destructive">{plural(dropped, 'value')} {dropped === 1 ? 'leaves' : 'leave'} the schema</Badge>}
    </div>
  )
}

function TypeGroup({ type: t, owner }: { type: SchemaCardType; owner: SchemaCard['owner'] }) {
  return (
    <div className="rounded-md border" data-testid="schema-proposal-type" data-type={t.name}>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 border-b bg-muted/40 px-2.5 py-1.5">
        <span className="truncate text-sm font-medium">{t.title}</span>
        <code className="truncate font-mono text-[11px] text-muted-foreground">{t.name}</code>
        {t.created && <Badge variant="secondary" className="ml-auto shrink-0">{t.taxonomy ? 'New taxonomy' : 'New type'}</Badge>}
      </div>
      <ul className="divide-y">
        {t.renames.map((r) => (
          <li key={`r:${r.from}`} className="px-2.5 py-2 text-xs">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <span className="min-w-0 font-medium break-words">{r.label}</span>
              <Badge variant="outline" className="shrink-0">Renamed</Badge>
            </div>
            <div className="mt-1 flex min-w-0 flex-wrap items-center gap-1 font-mono text-[11px]">
              <span className="break-all">{r.from}</span><ArrowRight className="size-3 shrink-0" aria-label="becomes" /><span className="break-all">{r.to}</span>
              <span className="ml-1 font-sans text-muted-foreground">· values move{r.documents !== null ? ` in ${plural(r.documents, 'document')}` : ''}</span>
            </div>
          </li>
        ))}
        {t.changes.map((c) => <ChangeRow key={`${c.kind}:${c.path}`} change={c} />)}
      </ul>
      {t.terms && (
        <div className="border-t px-2.5 py-2 text-xs" data-testid="schema-proposal-terms">
          <p className="mb-1 text-muted-foreground">First terms</p>
          <ul>{t.terms.sample.map((x, i) => <li key={i} className="break-words" style={{ paddingLeft: `${x.depth * 0.875}rem` }}>{x.title}</li>)}</ul>
          {t.terms.count > t.terms.sample.length && <p className="text-muted-foreground">and {t.terms.count - t.terms.sample.length} more</p>}
        </div>
      )}
      {(t.impact || t.removedWithData.length > 0) && (
        <div className="space-y-1 border-t px-2.5 py-2 text-xs text-muted-foreground">
          {t.impact && <p>{plural(t.impact.documents, 'document')} of this type{t.impact.wouldFail ? `, ${t.impact.wouldFail} would no longer validate` : ''}{t.impact.sample.length ? `: ${t.impact.sample.join(', ')}${t.impact.wouldFail > t.impact.sample.length ? ', …' : ''}` : ''}</p>}
          {t.removedWithData.map((r) => (
            <p key={r.path} className="flex items-start gap-1.5 text-destructive"><AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              <span>{r.label}: {plural(r.documents, 'document')} {r.documents === 1 ? 'holds' : 'hold'} a value. The values stay stored but leave the schema.</span></p>
          ))}
        </div>
      )}
      {owner === 'code' && t.code && <div className="border-t p-2"><CodeBlock code={t.code} lang="typescript" label={`${t.name}.ts`} copyLabel="Copy code" testId="schema-proposal-code" /></div>}
    </div>
  )
}

function ChangeRow({ change: c }: { change: SchemaCardChange }) {
  return (
    <li className="px-2.5 py-2 text-xs" data-testid="schema-proposal-change" data-kind={c.kind}>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <span className="min-w-0 font-medium break-words">{c.label}</span>
        <Badge variant="outline" className={cn('shrink-0', c.destructive ? 'border-destructive/40 text-destructive' : c.breaking ? 'border-amber-500/40 text-amber-700 dark:text-amber-400' : '')}>{c.text}</Badge>
      </div>
      {(c.before || c.after) && c.before !== c.after && (
        <div className="mt-1 grid gap-1">
          {c.before && <div className="rounded border border-red-500/20 bg-red-500/5 px-1.5 py-1 break-words"><span className="sr-only">Before: </span><del className="text-muted-foreground decoration-red-500/40">{c.before}</del></div>}
          {c.after && <div className="rounded border border-emerald-500/30 bg-emerald-500/5 px-1.5 py-1 break-words"><span className="sr-only">After: </span><ins className="no-underline">{c.after}</ins></div>}
        </div>
      )}
    </li>
  )
}

export function SchemaProposalCard({ proposal: p, anchor, name, href, termsHref, tasksHref, busy, onApply, onDiscard, onRequest, onUndo }: {
  proposal: Proposal & { schema: SchemaCard }; /** The card's id on the page (Craft's list of changes goes to it). */ anchor?: string; /** The assistant's name (Do it: who applied it). */ name: string; href: string; termsHref: (taxonomy: string) => string; tasksHref: string; busy: 'apply' | 'discard' | 'request' | 'undo' | null
  onApply: (o: { force: boolean }) => void; onDiscard: () => void; onRequest: () => void; onUndo: () => void
}) {
  const card = p.schema
  const code = card.owner === 'code'
  const pending = p.status === 'pending'
  const ask = card.destructive || card.forceRequired
  const apply = async () => {
    if (ask && !await confirmDialog({
      title: 'Apply this schema change?', destructive: true, confirmLabel: card.forceRequired ? 'Apply anyway' : 'Apply', confirmTestId: 'proposal-apply-confirm',
      description: `${card.destructive ? 'It removes fields, options or item types, or changes what a field stores. ' : ''}${card.forceRequired ? 'Some documents would no longer validate until someone fixes them. ' : ''}Stored values are never deleted: they stay readable in GROQ.`,
    })) return
    onApply({ force: card.forceRequired })
  }
  return (
    <section id={anchor} tabIndex={anchor ? -1 : undefined} className="rounded-lg border bg-card p-3 shadow-xs outline-none" aria-label={`Schema change: ${p.title}`} data-testid="assistant-schema-proposal" data-status={p.undone ? 'undone' : p.status} data-auto={p.auto} data-owner={card.owner}>
      <header className="mb-2 flex min-w-0 items-start gap-2">
        <Shapes className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span className="min-w-0 truncate text-sm font-medium">{p.title}</span>
            <Badge variant="secondary" className="shrink-0">{code ? 'Managed in code' : 'Schema change'}</Badge>
          </div>
          {p.summary && <p className="mt-0.5 text-xs text-muted-foreground">{p.summary}</p>}
        </div>
      </header>
      <SchemaChangeBody card={card} settled={!pending} />
      {pending && !code && p.asks && card.apply.can && card.problems.length === 0 && <p className="mt-3 text-xs text-muted-foreground" data-testid="proposal-asks" data-reason={p.asks.reason}>{p.asks.text}</p>}
      {pending && code && (
        <div className="mt-3 space-y-2" data-testid="schema-proposal-deploy">
          <p className="flex items-start gap-1.5 text-xs text-muted-foreground"><Code2 className="mt-0.5 size-3.5 shrink-0" aria-hidden /><span>This project's schema lives in code. Replace the type in <code className="font-mono">separe.config.ts</code> with the code above, then deploy it:</span></p>
          <CodeBlock code={card.command} lang="shell" label="Deploy" copyLabel="Copy command" testId="schema-proposal-command" />
          {card.moveValues?.length ? <>
            <p className="text-xs text-muted-foreground">Then move the values of the renamed {card.moveValues.length === 1 ? 'field' : 'fields'} (a snapshot is taken first):</p>
            <CodeBlock code={card.moveValues.join('\n')} lang="shell" label="Move the values" copyLabel="Copy commands" />
          </> : null}
        </div>
      )}
      {pending && !code && !card.apply.can && (
        <p className="mt-3 flex items-start gap-1.5 text-xs text-muted-foreground" data-testid="schema-proposal-readonly"><Lock className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span>{card.apply.reason && card.problems.length ? card.apply.reason : `You cannot apply this change. ${card.apply.who} Send it to All tasks and they apply it there.`}</span></p>
      )}
      {pending ? (
        <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
          {p.expiresAt && !code && card.apply.can && <span className="mr-auto text-[11px] text-muted-foreground" data-testid="proposal-expires">Apply by {timeOnly(p.expiresAt)}</span>}
          <Button size="sm" variant="ghost" onClick={onDiscard} disabled={!!busy} data-testid="proposal-discard">{busy === 'discard' ? <Loader2 className="animate-spin" /> : <X />}Dismiss</Button>
          {!code && !card.apply.can && card.problems.length === 0 && (
            <Button size="sm" variant="outline" onClick={onRequest} disabled={!!busy} data-testid="proposal-request">{busy === 'request' ? <Loader2 className="animate-spin" /> : <Send />}Send for approval</Button>
          )}
          {!code && card.apply.can && (
            <Button size="sm" variant={ask ? 'destructive' : 'default'} onClick={() => void apply()} disabled={!!busy} data-testid="proposal-apply">
              {busy === 'apply' ? <Loader2 className="animate-spin" /> : <Check />}{card.forceRequired ? 'Apply anyway' : 'Apply'}
            </Button>
          )}
        </div>
      ) : (
        <>
          <p className={cn('mt-2 flex items-center gap-1.5 text-xs', p.status === 'applied' && !p.undone ? 'text-emerald-700 dark:text-emerald-300' : 'text-muted-foreground')} role="status">
            {p.undone ? <Undo2 className="size-3.5" /> : p.status === 'applied' ? <Check className="size-3.5" /> : p.sentToTasks ? <Send className="size-3.5" /> : <X className="size-3.5" />}
            {p.undone ? 'Undone: the types are as they were before' : p.auto ? `${name} applied it to the schema` : statusText(p)}
            {p.sentToTasks && <Link to={tasksHref} className="ml-auto underline-offset-2 hover:underline" data-testid="schema-proposal-task">Open All tasks</Link>}
          </p>
          {p.status === 'applied' && !p.undone && <Outcome proposal={p} termsHref={termsHref} />}
          {p.status === 'applied' && !p.undone && (
            <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
              <Button asChild size="sm" variant="ghost"><Link to={href} data-testid="schema-proposal-open">Open in the type builder</Link></Button>
              {p.outcome && card.apply.can && <Button size="sm" variant="outline" onClick={onUndo} disabled={!!busy} data-testid="proposal-undo">{busy === 'undo' ? <Loader2 className="animate-spin" /> : <Undo2 />}Undo</Button>}
            </div>
          )}
        </>
      )}
    </section>
  )
}

/** TES-945: the first terms an applied change wrote: how many, where they are, and what went wrong. */
function Outcome({ proposal: p, termsHref }: { proposal: Proposal; termsHref: (taxonomy: string) => string }) {
  if (!p.outcome?.terms.length) return null
  return (
    <ul className="mt-1 space-y-1 text-xs text-muted-foreground" data-testid="schema-proposal-outcome">
      {p.outcome.terms.map((t) => (
        <li key={t.taxonomy}>
          {t.written > 0 && <><Link to={termsHref(t.taxonomy)} className="text-foreground underline-offset-2 hover:underline">{plural(t.written, 'term')} in {t.title}</Link>{t.published ? '' : ': drafts until someone publishes them'}</>}
          {t.error && <ActionError framed={false} error={t.error.message} title={`The terms of ${t.title} were not all written`} className="text-xs" />}
        </li>
      ))}
    </ul>
  )
}
