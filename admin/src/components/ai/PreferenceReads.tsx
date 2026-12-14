// TES-551 (design §7.2): the audited read of a person's AI preferences.
//   AdminReadsList           who read your preferences, when and why (Account › AI; the read dialog's earlier reads)
//   UserAiPreferencesCard    Server admin › Users › <user> › Security: an instance admin reads them with a reason
// Server: GET /v1/instance/users/:id/ai/preferences?reason= (src/server/routes/ai-memory.ts), recorded as the activity
// user.ai_preferences_read on the person; GET /v1/auth/ai/instructions returns adminReads.
import { useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { Eye, Loader2 } from 'lucide-react'
import { readUserPreferences, type AdminRead, type UserPreferencesRead } from '@/lib/ai-memory'
import { SURFACE_LABEL, type Instruction } from '@/lib/instructions'
import { fullDate } from '@/lib/time'
import { ApiError } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { EmptyState, SectionCard } from '@/components/app/common'
import { TimeAgo } from '@/components/app/TimeAgo'

const MIN_REASON = 3
const MAX_REASON = 300

/** The reads of a person's preferences by instance admins, newest first. */
export function AdminReadsList({ reads, testId = 'ai-pref-reads' }: { reads: AdminRead[]; testId?: string }) {
  return (
    <ul className="-my-1 divide-y" data-testid={testId}>
      {reads.map((r, n) => (
        <li key={`${r.at}-${n}`} className="flex min-w-0 flex-col gap-0.5 py-2.5 text-sm sm:flex-row sm:items-baseline sm:gap-3" data-testid="ai-pref-read">
          <TimeAgo date={r.at} title={fullDate(r.at)} className="shrink-0 text-xs text-muted-foreground tabular-nums sm:w-28" />
          <div className="min-w-0 flex-1">
            <span className="font-medium [overflow-wrap:anywhere]">{r.by ?? 'An instance admin'}</span>
            {r.via && <span className="text-muted-foreground"> through the agent “{r.via}”</span>}
            <p className="text-muted-foreground [overflow-wrap:anywhere]" data-testid="ai-pref-read-reason">{r.reason ?? 'No reason given'}</p>
          </div>
        </li>
      ))}
    </ul>
  )
}

/** One preference or proposal, read only. */
function ReadRow({ i }: { i: Instruction }) {
  return (
    <li className="space-y-1 py-2.5" data-testid="user-ai-pref">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-sm font-medium [overflow-wrap:anywhere]">{i.title}</span>
        {!i.enabled && <Badge variant="outline" className="h-5 px-1.5 text-[11px] font-normal">Off</Badge>}
        <Badge variant="outline" className="h-5 px-1.5 text-[11px] font-normal">
          {i.appliesTo.surfaces?.length ? i.appliesTo.surfaces.map((s) => SURFACE_LABEL[s] ?? s).join(', ') : 'Every AI they use'}
        </Badge>
      </div>
      <p className="text-sm whitespace-pre-line text-muted-foreground [overflow-wrap:anywhere]">{i.body}</p>
    </li>
  )
}

/**
 * Server admin › Users › <user> › Security: read the person's AI preferences for support or an abuse report. Nothing is
 * loaded until the admin gives a reason; the read is recorded and the person sees it in Account › AI.
 */
export function UserAiPreferencesCard({ uid, email, self }: { uid: string; email: string; self: boolean }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="min-w-0" data-testid="user-ai-preferences">
      <SectionCard title="AI preferences" bodyClassName="p-0 sm:p-0"
        description="The instructions this person set for every AI they use. Only they see them.">
        {self ? (
          <p className="px-4 py-4 text-sm text-muted-foreground sm:px-5">Your own are in <Link to="/account/ai" className="font-medium text-foreground underline underline-offset-2">Account › AI</Link>.</p>
        ) : (
          <div className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
            <div className="flex min-w-0 gap-3">
              <Eye className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
              <p className="min-w-0 text-sm text-muted-foreground">For a support request or an abuse report. Each read is recorded with your reason, and {email} sees who read them, when and why.</p>
            </div>
            <Button variant="outline" size="sm" className="shrink-0" onClick={() => setOpen(true)} data-testid="user-ai-preferences-read">Read preferences…</Button>
          </div>
        )}
      </SectionCard>
      {!self && <ReadDialog uid={uid} email={email} open={open} onClose={() => setOpen(false)} />}
    </div>
  )
}

function ReadDialog({ uid, email, open, onClose }: { uid: string; email: string; open: boolean; onClose: () => void }) {
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [data, setData] = useState<UserPreferencesRead | null>(null)
  const close = () => { onClose(); setReason(''); setError(null); setData(null) }
  const tooShort = reason.trim().length < MIN_REASON
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (tooShort || busy) return
    setBusy(true); setError(null)
    try { setData(await readUserPreferences(uid, reason.trim())) }
    catch (err) { setError(err instanceof ApiError ? err.message : 'The preferences could not be read. Try again.') }
    finally { setBusy(false) }
  }
  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) close() }}>
      <DialogContent className="sm:max-w-xl" data-testid="user-ai-preferences-dialog">
        <DialogHeader>
          <DialogTitle>AI preferences of {email}</DialogTitle>
          <DialogDescription>{data ? 'This read is recorded, and the person sees it in Account › AI.' : 'Say why you read them. The read is recorded with your reason, and the person sees it in Account › AI.'}</DialogDescription>
        </DialogHeader>
        {!data ? (
          <form id="user-ai-preferences-form" onSubmit={(e) => void submit(e)} className="space-y-2">
            <Label htmlFor="user-ai-preferences-reason">Reason</Label>
            <Textarea id="user-ai-preferences-reason" value={reason} maxLength={MAX_REASON} rows={3} autoFocus
              placeholder="Support request: the assistant answers in the wrong language"
              aria-invalid={!!error || undefined} aria-describedby="user-ai-preferences-hint"
              onChange={(e) => { setReason(e.target.value); setError(null) }} data-testid="user-ai-preferences-reason" />
            <p id="user-ai-preferences-hint" className={error ? 'text-sm text-destructive' : 'text-xs text-muted-foreground'} role={error ? 'alert' : undefined}>
              {error ?? `${MIN_REASON} to ${MAX_REASON} characters. The person reads it.`}
            </p>
          </form>
        ) : (
          <div className="max-h-[60vh] space-y-5 overflow-y-auto" data-testid="user-ai-preferences-result">
            <section className="space-y-1" aria-labelledby="uap-prefs">
              <h3 id="uap-prefs" className="text-sm font-semibold">Preferences ({data.instructions.length})</h3>
              {data.instructions.length ? <ul className="divide-y">{data.instructions.map((i) => <ReadRow key={i.id} i={i} />)}</ul>
                : <EmptyState size="compact" title="No preferences">This person has not set any.</EmptyState>}
            </section>
            {data.proposals.length > 0 && (
              <section className="space-y-1" aria-labelledby="uap-proposals">
                <h3 id="uap-proposals" className="text-sm font-semibold">Proposed, waiting for them ({data.proposals.length})</h3>
                <ul className="divide-y">{data.proposals.map((i) => <ReadRow key={i.id} i={i} />)}</ul>
              </section>
            )}
            <section className="space-y-1" aria-labelledby="uap-reads">
              <h3 id="uap-reads" className="text-sm font-semibold">Reads by instance admins</h3>
              <AdminReadsList reads={data.adminReads} testId="user-ai-preferences-reads" />
            </section>
          </div>
        )}
        <DialogFooter>
          {data ? <Button onClick={close} data-testid="user-ai-preferences-close">Close</Button> : (
            <>
              <Button variant="outline" onClick={close}>Cancel</Button>
              <Button type="submit" form="user-ai-preferences-form" disabled={tooShort || busy} data-testid="user-ai-preferences-submit">{busy && <Loader2 className="animate-spin" />}Read preferences</Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
