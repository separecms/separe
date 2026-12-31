// 2026-11-24 (assistant tools): a tool call of the assistant that changes something (publishing, a comment, a note, a
// setting, …) and waits for the person: the tool, why it waits and its arguments, with Run and Cancel. Run makes exactly
// this call once, with the person's access; nothing happens before the click. Content edits are proposals instead
// (ProposalCard). TES-825: no tool-name chip and no internal ids in the outcome (data-tool keeps the tool for tests).
import { AlertCircle, Check, Clock, Loader2, Play, ShieldAlert, Wrench, X } from 'lucide-react'
import { CallArgs } from '@/components/agent/ApprovalQueue'
import { CallPreview, callHeadline, type To } from '@/components/agent/CallPreview'
import { plainResult, type HeldCall, type Proposal } from '@/lib/assistant'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { holdReason } from '@/lib/ai-agents'
import { cn } from '@/lib/utils'
import { CopyButton, OnceNote } from '@/components/app/common'
import { timeOnly } from '@/lib/time'

/** Why a call waits, in plain words (the server's floor reasons, src/ai/autonomy.ts). */
const REASON: Record<string, string> = {
  write: 'Changes something in this project', policy: 'Needs your approval', delete: 'Deletes data', admin: 'An admin change', people: 'Changes members or roles',
  tokens: 'Changes API tokens', agents: 'Changes AI agents', snapshots: 'Backups and restores', copy: 'Copies data to another server', organization: 'Changes the organization',
  instance: 'Changes the server', ai: 'Changes AI settings or instructions', egress_after_untrusted: 'Publishes or sends data out after reading text from outside', egress_after_internal: 'Sends data out after reading private content', exposes_private: 'Makes a private file public',
  egress: 'Reaches outside Separe: fetches an address or sends data out',
  boundary: 'Always waits for a person (modules, plugins, webhooks, CORS, promoting data)',
}

/** The stored arguments as one object, for the details (objects and lists are kept as JSON text). */
const callOf = (c: HeldCall) => Object.fromEntries(c.args.map((a) => { if (/^[[{]/.test(a.value)) try { return [a.name, JSON.parse(a.value) as unknown] } catch { /* cut: as it is */ } return [a.name, a.value] }))

/** "Ran" and the call's outcome in plain words (no internal ids). */
export const ranText = (result?: string | null) => { const r = result ? plainResult(result) : ''; return r && r !== 'Done' ? `Ran: ${r}` : 'Ran' }

export function CallCard({ call: c, anchor, to, dataset, onNavigate, busy, appliesFirst = [], secrets, onRun, onCancel }: { call: HeldCall; /** The card's id on the page (Craft's list of changes goes to it). */ anchor?: string; /** TES-933: links to the documents it acts on, in the dataset the Studio shows */ to?: To; dataset?: string; onNavigate?: () => void; busy: 'run' | 'cancel' | null; /** TES-931: proposed changes to the documents it publishes, still undecided: Run applies them first */ appliesFirst?: Proposal[]; secrets?: { path: string; value: string }[]; onRun: () => void; onCancel: () => void }) {
  const Icon = c.destructive ? ShieldAlert : Wrench
  const pending = c.status === 'pending'
  return (
    <section id={anchor} tabIndex={anchor ? -1 : undefined} className={cn('rounded-lg border bg-card p-3 shadow-xs outline-none', pending && c.destructive && 'border-destructive/40')} aria-label={`${pending ? 'Waiting for your click' : 'Call'}: ${callHeadline(c.preview, c.title)}`}
      data-testid="assistant-call" data-status={c.status} data-tool={c.tool}>
      <header className="flex min-w-0 items-start gap-2">
        <Icon className={cn('mt-0.5 size-4 shrink-0', c.destructive ? 'text-destructive' : 'text-muted-foreground')} aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span className="text-sm font-medium break-words" data-testid="approval-headline">{callHeadline(c.preview, c.title)}</span>
            {c.dryRun && <Badge variant="secondary" className="text-[10px]" data-testid="call-dry-run">Dry run</Badge>}
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">{holdReason(c.reason, c.because, { [c.reason]: 'Needs your approval', ...REASON })}{c.dryRun && '. The change itself needs another card.'}</p>
        </div>
      </header>
      {c.preview ? <>
        <CallPreview preview={c.preview} to={to} dataset={dataset} onNavigate={onNavigate} compact />
        {c.args.length > 0 && <div className="mt-2"><CallArgs label="The whole call" values={[callOf(c)]} testId="call-args" toggleTestId="call-args-toggle" /></div>}
      </> : c.args.length > 0 && (
        <dl className="mt-2 grid gap-1.5 rounded-md bg-muted/50 p-2 text-xs" data-testid="call-args">
          {c.args.map((a) => (
            <div key={a.name} className="min-w-0">
              <dt className="text-[11px] font-medium text-muted-foreground">{a.name}</dt>
              <dd className="max-h-24 overflow-y-auto font-mono text-[11px] whitespace-pre-wrap [overflow-wrap:anywhere]">{a.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {pending && appliesFirst.length > 0 && (
        <p className="mt-2 text-xs" data-testid="call-applies-first">Applies the proposed change to {appliesFirst.map((x) => `“${x.title}”`).join(', ')} first, all of its fields. To keep only some, decide the change on its own card, then come back here.</p>
      )}
      {pending ? (
        <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
          <span className="mr-auto flex items-center gap-1 text-[11px] text-muted-foreground" data-testid="call-expires"><Clock className="size-3" aria-hidden />Run by {timeOnly(c.expiresAt)}</span>
          <div className="flex items-center gap-2">
          <Button size="sm" variant="ghost" onClick={onCancel} disabled={!!busy} data-testid="call-cancel">{busy === 'cancel' ? <Loader2 className="animate-spin" /> : <X />}Cancel</Button>
          <Button size="sm" variant={c.destructive ? 'destructive' : 'default'} onClick={onRun} disabled={!!busy} data-testid="call-run">{busy === 'run' ? <Loader2 className="animate-spin" /> : <Play />}{!appliesFirst.length ? 'Run' : c.tool === 'schedule_document' ? 'Apply and schedule' : 'Apply and publish'}</Button>
          </div>
        </div>
      ) : (
        <div className="mt-2 text-xs" role="status" data-testid="call-outcome">
          {c.status === 'ran' && <p className="flex items-start gap-1.5 text-emerald-700 dark:text-emerald-300"><Check className="mt-0.5 size-3.5 shrink-0" /><span className="min-w-0 [overflow-wrap:anywhere]">{ranText(c.result)}</span></p>}
          {c.status === 'ran' && !!secrets?.length && (
            <div className="mt-2 space-y-1.5 rounded-md border p-2" data-testid="call-secrets">
              {secrets.map((x) => (
                <div key={x.path} className="flex min-w-0 items-center gap-1.5">
                  <span className="shrink-0 text-[11px] text-muted-foreground">{x.path}</span>
                  <code className="min-w-0 flex-1 truncate rounded bg-muted px-1 py-0.5 font-mono text-[11px]" title={x.value}>{x.value}</code>
                  <CopyButton text={x.value} size="icon-xs" variant="ghost" label={`Copy ${x.path}`} />
                </div>
              ))}
              <OnceNote className="text-xs">The assistant did not see it, and it is not kept in the conversation.</OnceNote>
            </div>
          )}
          {c.status === 'failed' && (
            <div className="text-destructive">
              <p className="flex items-start gap-1.5"><AlertCircle className="mt-0.5 size-3.5 shrink-0" /><span className="min-w-0 [overflow-wrap:anywhere]">Failed: {c.error?.message ?? ((c.result ? plainResult(c.result) : '') || 'the call failed')}</span></p>
              {c.error?.hint && <p className="mt-0.5 pl-5 text-muted-foreground [overflow-wrap:anywhere]">{c.error.hint}</p>}
            </div>
          )}
          {(c.status === 'cancelled' || c.status === 'expired') && <p className="flex items-center gap-1.5 text-muted-foreground"><X className="size-3.5" />{c.status === 'cancelled' ? 'Cancelled: it did not run' : 'Expired: it did not run'}</p>}
        </div>
      )}
    </section>
  )
}
