// TES-456: a schema change the assistant proposed (propose_schema_change). The card shows the diff grouped by type,
// the impact on stored documents, the server's check, and what the person can do:
//   live schema, may apply   Apply (a destructive or breaking change asks first), Dismiss
//   live schema, may not     read-only: why, and who can apply it; Send to Tasks for approval (TES-456 review); Dismiss
// The impact (counts, sample ids, what would fail) shows only to people who could apply the change (impactHidden).
//   schema managed in code   the updated defineType per type and the deploy command, each with Copy; Dismiss
// Nothing changes before Apply; the server checks the permissions and the schema again (409 when it changed since).
import { Link } from 'react-router'
import { AlertTriangle, ArrowRight, Check, Code2, Loader2, Lock, Send, Shapes, X } from 'lucide-react'
import type { Proposal, SchemaCard, SchemaCardChange, SchemaCardType } from '@/lib/assistant'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { CodeBlock } from '@/components/app/common'
import { cn } from '@/lib/utils'
import { useState } from 'react'
import { plural } from '@/lib/format'
import { DATE_LOCALE } from '@/lib/time'

const STATUS: Record<Proposal['status'], string> = { pending: '', applied: 'Applied to the schema', discarded: 'Dismissed', expired: 'Expired' }
const statusText = (p: Proposal) => (p.status === 'discarded' && p.sentToTasks ? 'Sent to Tasks for approval' : STATUS[p.status])

/** The diff and the impact of a schema proposal (also used by Tasks › AI agents). */
export function SchemaChangeBody({ card }: { card: SchemaCard }) {
  return (
    <div className="space-y-3">
      <ImpactBadges card={card} />
      {card.impactHidden && <p className="text-xs text-muted-foreground" data-testid="schema-proposal-impact-hidden">How many documents this changes is shown to people who can apply it.</p>}
      {card.problems.length > 0 && (
        <Alert variant="destructive" className="py-2" data-testid="schema-proposal-problems">
          <AlertTriangle />
          <AlertTitle className="text-sm">The server's check found {plural(card.problems.length, 'problem')}</AlertTitle>
          <AlertDescription className="text-xs">
            <ul className="mt-1 space-y-0.5">{card.problems.slice(0, 6).map((p) => <li key={p.path + p.message} className="break-words"><code className="font-mono">{p.path}</code>: {p.message}</li>)}</ul>
            <p className="mt-1">Ask the assistant for a corrected change.</p>
          </AlertDescription>
        </Alert>
      )}
      {card.types.map((t) => <TypeGroup key={t.name} type={t} owner={card.owner} />)}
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
      {card.problems.length === 0 ? <Badge variant="outline" className="border-emerald-500/40 text-emerald-700 dark:text-emerald-400"><Check aria-hidden />Check passed</Badge>
        : <Badge variant="outline" className="border-destructive/40 text-destructive"><X aria-hidden />Check failed</Badge>}
      {card.destructive && <Badge variant="outline" className="border-destructive/40 text-destructive" data-testid="schema-proposal-destructive">Destructive</Badge>}
      {card.breaking && !card.destructive && <Badge variant="outline" className="border-amber-500/40 text-amber-700 dark:text-amber-400">Breaking</Badge>}
      {failing > 0 && <Badge variant="outline" className="border-amber-500/40 text-amber-700 dark:text-amber-400">{failing} would not validate</Badge>}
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
        {t.created && <Badge variant="secondary" className="ml-auto shrink-0">New type</Badge>}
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

export function SchemaProposalCard({ proposal: p, href, tasksHref, busy, onApply, onDiscard, onRequest }: {
  proposal: Proposal & { schema: SchemaCard }; href: string; tasksHref: string; busy: 'apply' | 'discard' | 'request' | null
  onApply: (o: { force: boolean }) => void; onDiscard: () => void; onRequest: () => void
}) {
  const card = p.schema
  const [confirm, setConfirm] = useState(false)
  const code = card.owner === 'code'
  const pending = p.status === 'pending'
  const ask = card.destructive || card.forceRequired
  const apply = () => (ask ? setConfirm(true) : onApply({ force: false }))
  return (
    <section className="rounded-lg border bg-card p-3 shadow-xs" aria-label={`Schema change: ${p.title}`} data-testid="assistant-schema-proposal" data-status={p.status} data-owner={card.owner}>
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
      <SchemaChangeBody card={card} />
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
          <span>{card.apply.reason && card.problems.length ? card.apply.reason : `You cannot apply this change. ${card.apply.who} Send it to Tasks and they apply it there.`}</span></p>
      )}
      {pending ? (
        <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
          {p.expiresAt && !code && card.apply.can && <span className="mr-auto text-[11px] text-muted-foreground" data-testid="proposal-expires">Apply by {new Date(p.expiresAt).toLocaleTimeString(DATE_LOCALE, { timeStyle: 'short' })}</span>}
          <Button size="sm" variant="ghost" onClick={onDiscard} disabled={!!busy} data-testid="proposal-discard">{busy === 'discard' ? <Loader2 className="animate-spin" /> : <X />}Dismiss</Button>
          {!code && !card.apply.can && card.problems.length === 0 && (
            <Button size="sm" variant="outline" onClick={onRequest} disabled={!!busy} data-testid="proposal-request">{busy === 'request' ? <Loader2 className="animate-spin" /> : <Send />}Send to Tasks for approval</Button>
          )}
          {!code && card.apply.can && (
            <Button size="sm" variant={ask ? 'destructive' : 'default'} onClick={apply} disabled={!!busy} data-testid="proposal-apply">
              {busy === 'apply' ? <Loader2 className="animate-spin" /> : <Check />}{card.forceRequired ? 'Apply anyway' : 'Apply'}
            </Button>
          )}
        </div>
      ) : (
        <p className={cn('mt-2 flex items-center gap-1.5 text-xs', p.status === 'applied' ? 'text-emerald-700 dark:text-emerald-300' : 'text-muted-foreground')} role="status">
          {p.status === 'applied' ? <Check className="size-3.5" /> : p.sentToTasks ? <Send className="size-3.5" /> : <X className="size-3.5" />}{statusText(p)}
          {p.status === 'applied' && <Link to={href} className="ml-auto underline-offset-2 hover:underline" data-testid="schema-proposal-open">Open in the type builder</Link>}
          {p.sentToTasks && <Link to={tasksHref} className="ml-auto underline-offset-2 hover:underline" data-testid="schema-proposal-task">Open Tasks</Link>}
        </p>
      )}
      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Apply this schema change?</AlertDialogTitle>
            <AlertDialogDescription>
              {card.destructive ? 'It removes fields, options or item types, or changes what a field stores. ' : ''}
              {card.forceRequired ? 'Some documents would no longer validate until someone fixes them. ' : ''}
              Stored values are never deleted: they stay readable in GROQ.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => onApply({ force: card.forceRequired })} data-testid="proposal-apply-confirm">{card.forceRequired ? 'Apply anyway' : 'Apply'}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}
