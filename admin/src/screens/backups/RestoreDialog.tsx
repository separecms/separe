// TES-441: Restore from the Studio (Server admin › Backups, Restore… on an archive). Three steps in one dialog:
//   review    the server reads the whole archive: integrity, what it holds (and what is here now), compatibility, what
//             is replaced; an encrypted archive the stored passphrase cannot open asks for the passphrase
//   confirm   the server's address typed out and the step-up confirmation (TES-537: the password, a two-factor code,
//             a confirmation link by email or a recent sign-in); restart now, or on the next start
//             when no supervisor restarts Separe
//   progress  verify → safety backup → restart, then wait for /healthz, then the result. A restore may replace the
//             sign-ins: then the admin signs in again and the Backups page shows the result.
// No browser alert/confirm; keyboard accessible; one column at 375 px. Server side: src/backups/studio-restore.ts.
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Link } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, CheckCircle2, Circle, DatabaseBackup, Info, KeyRound, Loader2, RotateCcw, ShieldCheck, XCircle } from 'lucide-react'
import { ApiError, maintenanceUi } from '@/lib/api'
import { ago, fullDate } from '@/lib/time'
import { useStepUpFields } from '@/components/identity/StepUp' // TES-537
import { backupsApi, type Archive, type RestoreReview, type RestoreStatus, type RestoreResult } from '@/lib/backups'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/skeleton'
import { CodeBlock } from '@/components/app/common'
import { FormError } from '@/components/project-setup/parts'
import { adminHref } from '@/screens/instance/nav'
import { cn } from '@/lib/utils'
import { formatBytes } from '@/lib/format'

type Step = 'review' | 'confirm' | 'progress'
/** After the old process: waiting for the new one, then the result (or a sign-in). */
type After = { kind: 'waiting'; since: number } | { kind: 'signin' } | { kind: 'result'; result: RestoreResult } | null

const PHASES: { id: string; label: string }[] = [
  { id: 'verifying', label: 'Verifying the archive' },
  { id: 'backing-up', label: 'Backing up the current state' },
  { id: 'scheduling', label: 'Preparing the restore' },
  { id: 'restarting', label: 'Restarting' },
]
const PHASE_NOTE: Record<string, string> = {
  verifying: 'Reading the whole archive again. Nothing has changed yet.',
  'backing-up': 'The Studio and the API are in maintenance mode now. The safety backup takes as long as a normal backup.',
  scheduling: 'The safety backup is done. Preparing the restart.',
  restarting: 'The server stops, and its supervisor starts it again.',
  'pending-restart': 'Everything is ready. The restore runs when the server starts.',
}

export function RestoreDialog({ archive, onClose }: { archive: Archive | null; onClose: () => void }) {
  const qc = useQueryClient()
  const [step, setStep] = useState<Step>('review')
  const [review, setReview] = useState<RestoreReview | null>(null)
  const [reviewError, setReviewError] = useState<unknown>(null)
  const [reviewing, setReviewing] = useState(false)
  const [passphrase, setPassphrase] = useState('')
  const [askPassphrase, setAskPassphrase] = useState(false)
  const [confirmText, setConfirmText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [status, setStatus] = useState<RestoreStatus | null>(null)
  const [after, setAfter] = useState<After>(null)
  const restoreId = useRef<string | null>(null)

  const runReview = async (pass?: string) => {
    if (!archive) return
    setReviewing(true); setReviewError(null)
    try { setReview(await backupsApi.review(archive.id, pass || undefined)) } catch (e) {
      setReview(null); setReviewError(e)
      if (e instanceof ApiError && ['passphrase_required', 'backup_decrypt_failed'].includes(e.code)) setAskPassphrase(true)
    } finally { setReviewing(false) }
  }
  // A new archive: start over.
  useEffect(() => {
    if (!archive) return
    setStep('review'); setReview(null); setReviewError(null); setPassphrase(''); setAskPassphrase(false); setConfirmText('')
    setError(null); setStatus(null); setAfter(null); restoreId.current = null
    void runReview()
  }, [archive?.id])

  // Progress: follow the job in the running server; then wait for the new process.
  const phase = status?.job?.phase
  useEffect(() => {
    if (step !== 'progress' || after) return
    // A raw fetch: a 401 from the restarted server must not sign the tab out before the dialog explains it.
    const t = setInterval(async () => {
      try {
        const s = await fetch('/v1/instance/backups/restore', { cache: 'no-store', credentials: 'same-origin' })
        if (s.ok) setStatus(await s.json() as RestoreStatus)
        else setAfter({ kind: 'waiting', since: Date.now() })
      } catch { setAfter({ kind: 'waiting', since: Date.now() }) }
    }, 1000)
    return () => clearInterval(t)
  }, [step, after])
  useEffect(() => { if (phase === 'restarting' && !after) { const t = setTimeout(() => setAfter({ kind: 'waiting', since: Date.now() }), 1500); return () => clearTimeout(t) } }, [phase, after])
  useEffect(() => {
    if (after?.kind !== 'waiting' && !(phase === 'pending-restart' && !after)) return
    // The new process answers /healthz without maintenance. The old one (waiting for a restart) still has it.
    const t = setInterval(async () => {
      try {
        const h = await fetch('/healthz', { cache: 'no-store' })
        const j = await h.json() as { maintenance?: unknown }
        if (!h.ok || j.maintenance) return
        const s = await fetch('/v1/instance/backups/restore', { cache: 'no-store', credentials: 'same-origin' })
        if (s.status === 401) { setAfter({ kind: 'signin' }); return }
        if (!s.ok) return
        const st = await s.json() as RestoreStatus
        if (st.last && st.last.restoreId === restoreId.current) setAfter({ kind: 'result', result: st.last })
      } catch { /* restarting */ }
    }, 1500)
    return () => clearInterval(t)
  }, [after?.kind, phase])
  // Waiting a long time: say so (the server may not have a supervisor after all).
  const [, tick] = useState(0)
  useEffect(() => { if (after?.kind !== 'waiting') return; const t = setInterval(() => tick((n) => n + 1), 5000); return () => clearInterval(t) }, [after?.kind])
  useEffect(() => () => { maintenanceUi.ownRestore = false }, [])

  const start = async (e: FormEvent) => {
    e.preventDefault()
    if (!archive || !review || busy) return
    setBusy(true); setError(null)
    maintenanceUi.ownRestore = true
    try {
      const s = await backupsApi.restore(archive.id, { confirm: confirmText, ...stepUp.proof, ...(passphrase ? { passphrase } : {}), mode: review.supervisor.canRestart ? 'restart' : 'next-start' })
      restoreId.current = s.job?.restoreId ?? null
      setStatus(s); setStep('progress')
    } catch (err) {
      maintenanceUi.ownRestore = false
      if (err instanceof ApiError && ['reauth_required', 'invalid_code', 'invalid_credentials'].includes(err.code)) stepUp.reset()
      setError(err)
    } finally { setBusy(false) }
  }
  const cancelPending = async () => {
    setBusy(true)
    try { setStatus(await backupsApi.cancelRestore()); maintenanceUi.ownRestore = false; void qc.invalidateQueries({ queryKey: ['backups'] }); onClose() } catch (e) { setError(e) } finally { setBusy(false) }
  }
  const finish = () => { maintenanceUi.ownRestore = false; void qc.invalidateQueries(); onClose() }

  // TES-537: "Confirm it's you" (useStepUpFields), shown in the confirm step.
  const stepUp = useStepUpFields(step === 'confirm', 'restore', { disabled: busy, idPrefix: 'restore' })
  const failed = phase === 'failed'
  const locked = step === 'progress' && !failed && after?.kind !== 'result' && phase !== 'pending-restart'
  const title = step === 'progress' ? (after?.kind === 'result' ? (after.result.status === 'ok' ? 'Restored' : 'The restore failed') : failed ? 'The restore did not start' : 'Restoring') : step === 'confirm' ? 'Confirm the restore' : 'Restore this backup?'
  return (
    <Dialog open={!!archive} onOpenChange={(o) => { if (!o && !locked && !busy) { if (step === 'progress') finish(); else onClose() } }}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-2xl" data-testid="restore-dialog" data-step={step} showCloseButton={!locked}
        onEscapeKeyDown={(e) => { if (locked) e.preventDefault() }} onInteractOutside={(e) => { if (locked || step !== 'review') e.preventDefault() }}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><DatabaseBackup className="size-5 text-muted-foreground" aria-hidden />{title}</DialogTitle>
          <DialogDescription className="[overflow-wrap:anywhere]">{archive?.file} · made {archive ? fullDate(archive.createdAt) : ''}</DialogDescription>
        </DialogHeader>

        {step === 'review' && (
          <ReviewStep review={review} error={reviewError} reviewing={reviewing} askPassphrase={askPassphrase} passphrase={passphrase} setPassphrase={setPassphrase}
            onPassphrase={() => void runReview(passphrase)} onCancel={onClose} onNext={() => setStep('confirm')} />
        )}

        {step === 'confirm' && review && (
          <form className="space-y-4" onSubmit={start} data-testid="restore-confirm">
            {review.supervisor.canRestart ? (
              <Alert><RotateCcw /><AlertTitle>The server restarts by itself</AlertTitle><AlertDescription>{review.supervisor.detail}. The Studio and the API pause for a few minutes; this page waits and shows the result.</AlertDescription></Alert>
            ) : (
              <Alert data-testid="restore-no-supervisor"><Info /><AlertTitle>Separe cannot restart itself here</AlertTitle>
                <AlertDescription className="space-y-2"><p>{review.supervisor.detail}. The restore is applied the next time the server starts: restart it yourself after this step. Until then the server answers in maintenance mode.</p>
                  {review.supervisor.restartCommand && <CodeBlock code={review.supervisor.restartCommand} label="Restart" lang="bash" />}</AlertDescription></Alert>
            )}
            <p className="text-sm">Everything on this server is replaced by the backup of <strong>{fullDate(review.archive.createdAt)}</strong>: content, media, users, settings and sign-ins. A safety backup of the current state is made first.</p>
            <div className="space-y-2">
              <Label htmlFor="restore-confirm-text">Type <span className="font-mono font-semibold">{review.confirmText}</span> to confirm</Label>
              <Input id="restore-confirm-text" value={confirmText} onChange={(e) => setConfirmText(e.target.value)} autoComplete="off" autoCapitalize="off" spellCheck={false} required autoFocus disabled={busy} className="font-mono" />
            </div>
            <div className="space-y-2">
              <p className="text-sm font-medium">Confirm it's you</p>
              {stepUp.fields}
            </div>
            <FormError error={error} />
            <DialogFooter className="gap-2">
              <Button type="button" variant="outline" onClick={() => { setError(null); setStep('review') }} disabled={busy}>Back</Button>
              <Button type="submit" variant="destructive" data-testid="restore-start"
                disabled={busy || !stepUp.ready || confirmText.trim().toLowerCase() !== review.confirmText.toLowerCase()}>
                {busy ? <Loader2 className="animate-spin" /> : <KeyRound />}{review.supervisor.canRestart ? 'Restore and restart' : 'Restore on the next start'}
              </Button>
            </DialogFooter>
          </form>
        )}

        {step === 'progress' && (
          <ProgressStep status={status} after={after} error={error} busy={busy} onCancelPending={() => void cancelPending()} onFinish={finish} />
        )}
      </DialogContent>
    </Dialog>
  )
}

function ReviewStep(p: { review: RestoreReview | null; error: unknown; reviewing: boolean; askPassphrase: boolean; passphrase: string; setPassphrase: (v: string) => void; onPassphrase: () => void; onCancel: () => void; onNext: () => void }) {
  const r = p.review
  if (p.reviewing) {
    return <div className="space-y-3" aria-busy="true" role="status"><p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" aria-hidden />Reading the whole archive and checking every checksum…</p><Skeleton className="h-24 rounded-lg" /><Skeleton className="h-32 rounded-lg" /></div>
  }
  if (!r) {
    return (
      <div className="space-y-4">
        <FormError error={p.error} />
        {p.askPassphrase && (
          <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); p.onPassphrase() }}>
            <Label htmlFor="restore-passphrase">Backup passphrase</Label>
            <Input id="restore-passphrase" type="password" value={p.passphrase} onChange={(e) => p.setPassphrase(e.target.value)} autoComplete="off" required autoFocus />
            <p className="text-xs text-muted-foreground">The passphrase the archive was made with. It is kept on the server, sealed with the secret key, only until the restore runs.</p>
            <Button type="submit" disabled={!p.passphrase}><KeyRound />Open the archive</Button>
          </form>
        )}
        <DialogFooter><Button variant="outline" onClick={p.onCancel}>Close</Button></DialogFooter>
      </div>
    )
  }
  const a = r.archive
  const counts: [string, keyof NonNullable<RestoreReview['counts']['archive']>][] = [['Projects', 'projects'], ['Organizations', 'organizations'], ['Users', 'users'], ['Documents', 'documents']]
  return (
    <div className="space-y-5" data-testid="restore-review">
      <div className="space-y-2">
        <Check ok={r.integrity.ok} label={r.integrity.ok ? `Intact: ${a.entries} entries read back, every checksum matches` : 'The archive is damaged'} />
        <Check ok={r.compatibility.ok} info={r.compatibility.ok && r.compatibility.migrate} label={r.compatibility.message} />
        {!r.integrity.ok && <ul className="list-disc space-y-1 pl-9 text-sm text-destructive">{r.integrity.problems.slice(0, 6).map((x) => <li key={x}>{x}</li>)}</ul>}
        {!r.compatibility.ok && r.compatibility.hint && <p className="pl-7 text-sm text-muted-foreground">{r.compatibility.hint}</p>}
      </div>

      <section aria-labelledby="restore-holds" className="space-y-2">
        <h3 id="restore-holds" className="text-sm font-medium">What the backup holds</h3>
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
          <Item label="Made">{fullDate(a.createdAt)} <span className="text-muted-foreground">({ago(a.createdAt)})</span></Item>
          <Item label="Separe version">{a.separeVersion}</Item>
          <Item label="Size">{formatBytes(a.bytes)} <span className="text-muted-foreground">({formatBytes(a.originalBytes)} before compression)</span></Item>
          <Item label="Database">{a.database === 'postgres' ? 'Postgres (copy)' : 'SQLite'} · {r.databases.length} file{r.databases.length === 1 ? '' : 's'}</Item>
          <Item label="Media">{a.media.included ? (a.media.storage === 's3' ? `S3: ${a.media.s3 === 'copy' ? `${a.media.files} objects copied` : 'a list of the keys'}` : `${a.media.files} files · ${formatBytes(a.media.bytes)}`) : 'Not included'}</Item>
          <Item label="Secret key">{a.secretKey ? 'Included' : 'Not included'}{a.encrypted ? ' · encrypted' : ''}</Item>
        </dl>
      </section>

      {r.counts.archive && (
        <section aria-labelledby="restore-counts" className="space-y-2">
          <h3 id="restore-counts" className="text-sm font-medium">The backup and now</h3>
          <table className="w-full text-sm" data-testid="restore-counts">
            <thead><tr className="text-left text-xs text-muted-foreground"><th className="py-1 font-normal"><span className="sr-only">What</span></th><th className="py-1 text-right font-normal">In the backup</th><th className="py-1 text-right font-normal">Now</th></tr></thead>
            <tbody className="divide-y">
              {counts.map(([label, k]) => (
                <tr key={k}><th scope="row" className="py-1.5 text-left font-normal">{label}</th>
                  <td className="py-1.5 text-right tabular-nums">{r.counts.archive?.[k]?.toLocaleString('en') ?? '—'}</td>
                  <td className="py-1.5 text-right tabular-nums text-muted-foreground">{r.counts.current[k]?.toLocaleString('en') ?? '—'}</td></tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <section aria-labelledby="restore-replaces" className="space-y-2">
        <h3 id="restore-replaces" className="text-sm font-medium">What is replaced</h3>
        <ul className="divide-y rounded-lg border text-sm">
          {r.plan.map((x) => (
            <li key={x.path} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 px-3 py-2">
              <span className="min-w-0 break-all font-mono text-xs">{x.path}</span>
              <span className="text-xs text-muted-foreground">{x.action}{x.detail ? ` · ${x.detail}` : ''}</span>
            </li>
          ))}
        </ul>
      </section>

      {r.warnings.map((w) => <Alert key={w}><AlertTriangle /><AlertDescription>{w}</AlertDescription></Alert>)}

      <Alert><ShieldCheck /><AlertTitle>The current state is backed up first</AlertTitle>
        <AlertDescription>A safety backup{r.safetyBackup.encrypted ? ' (encrypted' : ' ('}{r.safetyBackup.media ? ', with media' : ', without media'}) goes to {r.safetyBackup.targets.join(', ')}. It is kept until you confirm the restored state, and the replaced files stay in pre-restore-&lt;time&gt;/ in the data directory.</AlertDescription></Alert>
      <p className="text-sm text-muted-foreground">Only one project to put back? <Link className="font-medium text-foreground underline underline-offset-4" to={adminHref('backups', 'projects')}>Restore one of its snapshots</Link> instead: that replaces nothing else.</p>

      <DialogFooter className="gap-2">
        <Button variant="outline" onClick={p.onCancel}>Cancel</Button>
        <Button variant="destructive" onClick={p.onNext} disabled={!r.ok} data-testid="restore-next">Continue</Button>
      </DialogFooter>
    </div>
  )
}

function ProgressStep({ status, after, error, busy, onCancelPending, onFinish }: { status: RestoreStatus | null; after: After; error: unknown; busy: boolean; onCancelPending: () => void; onFinish: () => void }) {
  const job = status?.job
  const phase = job?.phase
  if (after?.kind === 'result') return <ResultView r={after.result} onFinish={onFinish} />
  if (after?.kind === 'signin') {
    return (
      <div className="space-y-4" data-testid="restore-signin">
        <Alert><CheckCircle2 className="text-emerald-600" /><AlertTitle>The server is back</AlertTitle>
          <AlertDescription>The restore replaced the sign-ins with the ones in the backup. Sign in again (with the password the backup has) to see the result on the Backups page.</AlertDescription></Alert>
        <DialogFooter><Button onClick={() => window.location.reload()}>Sign in again</Button></DialogFooter>
      </div>
    )
  }
  if (phase === 'failed') {
    return (
      <div className="space-y-4">
        <Alert variant="destructive"><XCircle /><AlertTitle>{job?.error}</AlertTitle>{job?.hint && <AlertDescription>{job.hint}</AlertDescription>}</Alert>
        <p className="text-sm text-muted-foreground">Nothing was replaced, and the server left maintenance mode.</p>
        <DialogFooter><Button onClick={onFinish}>Close</Button></DialogFooter>
      </div>
    )
  }
  const order = PHASES.map((x) => x.id)
  const current = after?.kind === 'waiting' ? order.length : Math.max(0, order.indexOf(phase === 'pending-restart' ? 'restarting' : phase ?? 'verifying'))
  const waited = after?.kind === 'waiting' ? Date.now() - after.since : 0
  return (
    <div className="space-y-4" data-testid="restore-progress" data-phase={after?.kind === 'waiting' ? 'waiting' : phase}>
      <ol className="space-y-2" aria-label="Restore progress">
        {PHASES.map((x, i) => {
          const label = x.id === 'restarting' && phase === 'pending-restart' ? 'Waiting for a restart' : x.label
          const state = i < current ? 'done' : i === current ? 'now' : 'next'
          return (
            <li key={x.id} className={cn('flex items-center gap-2 text-sm', state === 'next' && 'text-muted-foreground')} aria-current={state === 'now' ? 'step' : undefined}>
              {state === 'done' ? <CheckCircle2 className="size-4 text-emerald-600" aria-label="done" /> : state === 'now' ? <Loader2 className="size-4 animate-spin" aria-label="in progress" /> : <Circle className="size-4" aria-hidden />}{label}
            </li>
          )
        })}
        {after?.kind === 'waiting' && <li className="flex items-center gap-2 text-sm"><Loader2 className="size-4 animate-spin" aria-label="in progress" />Waiting for the server to come back</li>}
      </ol>
      <p className="text-sm text-muted-foreground" role="status" aria-live="polite">
        {after?.kind === 'waiting' ? 'The server applies the backup while it starts, then runs its migrations. Large archives take a few minutes.' : PHASE_NOTE[phase ?? 'verifying'] ?? job?.message}
      </p>
      {phase === 'pending-restart' && !after && (
        <Alert data-testid="restore-pending"><Info /><AlertTitle>Restart the server now</AlertTitle>
          <AlertDescription className="space-y-2"><p>The restore is applied when Separe starts. Until then it answers in maintenance mode. This page waits for it.</p>
            {status?.supervisor.restartCommand ? <CodeBlock code={status.supervisor.restartCommand} label="Restart" lang="bash" /> : <p>Stop the process (Ctrl+C in its terminal) and start it again.</p>}</AlertDescription></Alert>
      )}
      {waited > 120_000 && (
        <Alert variant="destructive"><AlertTriangle /><AlertTitle>The server has not come back yet</AlertTitle>
          <AlertDescription className="space-y-2"><p>It may still be restoring a large archive, or nothing started it again. It applies the restore when it starts. Check its log, and start it if it is stopped.</p>
            {status?.supervisor.restartCommand && <CodeBlock code={status.supervisor.restartCommand.replace('restart', 'start')} label="Start" lang="bash" />}</AlertDescription></Alert>
      )}
      <FormError error={error} />
      {phase === 'pending-restart' && !after && <DialogFooter className="gap-2"><Button variant="outline" onClick={onCancelPending} disabled={busy}>Cancel the restore</Button><Button onClick={onFinish}>Close</Button></DialogFooter>}
    </div>
  )
}

export function ResultView({ r, onFinish }: { r: RestoreResult; onFinish?: () => void }) {
  return (
    <div className="space-y-4" data-testid="restore-result" data-status={r.status}>
      {r.status === 'ok' ? (
        <Alert><CheckCircle2 className="text-emerald-600" /><AlertTitle>The server runs on the backup of {fullDate(r.archiveCreatedAt)}</AlertTitle>
          <AlertDescription>Restored in {Math.max(1, Math.round(r.durationMs / 1000))} s{r.migrated ? `; the databases were migrated from Separe ${r.archiveVersion} to ${r.serverVersion}` : ''}. The state before it is in the safety backup, kept until you confirm on the Backups page.</AlertDescription></Alert>
      ) : (
        <Alert variant="destructive"><XCircle /><AlertTitle>{r.error}</AlertTitle>{r.hint && <AlertDescription>{r.hint}</AlertDescription>}</Alert>
      )}
      {r.warnings.map((w) => <Alert key={w}><AlertTriangle /><AlertDescription>{w}</AlertDescription></Alert>)}
      {onFinish && <DialogFooter><Button onClick={onFinish}>Done</Button></DialogFooter>}
    </div>
  )
}

function Check({ ok, info, label }: { ok: boolean; info?: boolean; label: ReactNode }) {
  return <p className={cn('flex items-start gap-2 text-sm', !ok && 'text-destructive')}>{ok ? (info ? <Info className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden /> : <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-600" aria-hidden />) : <XCircle className="mt-0.5 size-4 shrink-0" aria-hidden />}<span>{label}</span></p>
}
function Item({ label, children }: { label: string; children: ReactNode }) {
  return <div className="min-w-0"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="break-words">{children}</dd></div>
}

