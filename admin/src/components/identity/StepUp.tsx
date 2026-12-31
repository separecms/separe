// TES-537 (part B): "Confirm it's you", the one step-up confirmation of every sensitive change (server:
// src/auth/step-up.ts). It offers what applies to the person (GET /v1/auth/step-up): a two-factor code, the password,
// or "Email me a confirmation link". After a link, it waits until the session is confirmed (polling and on focus),
// then the change goes on by itself.
//
//   const stepUp = useStepUp()
//   stepUp.ask({ title, description, confirmLabel, action: 'restore', run: (proof) => api(…, { body: { …, ...proof } }) })
//   return <>{…}{stepUp.dialog}</>
//
// Dialogs with their own form (the restore) use useStepUpFields() and put `fields` in their form.
//
// TES-693: the dialog offers "Don't ask again for 1 hour" (src/auth/step-up-remember.ts). Ticked, it confirms through
// POST /v1/auth/step-up/remember first and then runs the change without a proof; later changes of this session pass
// without the dialog's password until the time is up. Changes that always ask (ALWAYS_ASKS, or the server's 403 with
// details.always) never offer it and never count it.
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CircleCheck, KeyRound, Loader2, Mail, Send } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { durationWords } from '@/lib/session'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { FormError } from '@/components/project-setup/parts'
import { RecoveryCommand } from '@/components/app/RecoveryCommand'
import { dayTime } from '@/lib/time'

/** What the server takes as a confirmation besides a confirmed session. */
export interface StepUpProof { currentPassword?: string; code?: string }
export interface StepUpState {
  confirmed: boolean; until: string | null; recent: boolean; methods: { password: boolean; code: boolean; link: boolean }
  /** TES-693: until when this session is not asked again (null: not remembered, or this change always asks). */
  remembered?: string | null
  /** TES-693: the "Don't ask again" choice the dialog may offer (null: off on this server, or this change always asks). */
  remember?: { minutes: number } | null
  /** What to run on the server when nothing here can confirm: an instance admin of single sign-on without a password, on a server without email. */
  recovery?: string[] | null
}
/** The change a confirmation email names (the server knows these keys). */
export type StepUpAction = 'allowed-addresses' | 'restore' | 'download' | 'two-factor' | 'email' | 'password' | 'site-address' | 'sign-in-methods' | 'backups' | 'server-email' | 'database' | 'instance-admin' | 'instance-token' | 'agent-access' | 'admin-token' | 'admin-role' | 'sessions' | 'server-update' | 'sso'
export const stepUpKey = ['step-up'] as const

/**
 * TES-693: changes that always ask, also while "Don't ask again" runs (the server's list: src/auth/step-up.ts
 * StateOptions.always). A dialog opened before the server answered uses this; a 403 reauth_required says it exactly
 * (details.always), and useStepUpRetry passes that on. 'email' is your own or another account's address; the server's
 * email screens pass `always: false` from the server's answer.
 */
const ALWAYS_ASKS: ReadonlySet<StepUpAction> = new Set<StepUpAction>(['restore', 'download', 'two-factor', 'email', 'password', 'sign-in-methods', 'instance-admin', 'instance-token', 'agent-access', 'sessions', 'server-update'])
export const alwaysAsks = (action: StepUpAction) => ALWAYS_ASKS.has(action)

/** "3:45 PM" today, "Dec 2, 3:45 PM" another day. */
export const stepUpUntilText = (iso: string): string => dayTime(iso)

/** TES-693: "Ask me again": end this session's remembered confirmation now. */
export async function forgetStepUp(): Promise<StepUpState> { return api<StepUpState>('/v1/auth/step-up/remember', { method: 'DELETE' }) }

/**
 * The fields of a confirmation: which apply, what was typed, whether it is ready, and a link that confirms the session.
 * `onConfirmed` runs once when a link confirmed the session while the fields were open. `always` (default: by the
 * action, ALWAYS_ASKS): a remembered confirmation does not count for this change.
 */
export function useStepUpFields(open: boolean, action: StepUpAction, o: { disabled?: boolean; onConfirmed?: () => void; idPrefix?: string; /** the change takes no link (the server's email) */ noLink?: boolean; /** nor a recent sign-in (two-factor setup) */ noRecent?: boolean; always?: boolean } = {}) {
  const qc = useQueryClient()
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [linkSent, setLinkSent] = useState(false)
  const [linkBusy, setLinkBusy] = useState(false)
  const [linkError, setLinkError] = useState<unknown>(null)
  const [forgetBusy, setForgetBusy] = useState(false)
  const always = o.always ?? alwaysAsks(action)
  const query = { ...(o.noLink ? { noLink: '1' } : {}), ...(o.noRecent ? { noRecent: '1' } : {}), ...(always ? { always: '1' } : {}) }
  const q = useQuery({ queryKey: [...stepUpKey, query], queryFn: () => api<StepUpState>('/v1/auth/step-up', { query }), enabled: open, staleTime: 0,
    refetchInterval: open && linkSent ? 3000 : false, refetchOnWindowFocus: true })
  const s = q.data
  useEffect(() => { if (open) { setPassword(''); setCode(''); setLinkSent(false); setLinkError(null); void qc.invalidateQueries({ queryKey: stepUpKey }) } }, [open])
  // A link confirmed this session: go on.
  const fired = useRef(false)
  useEffect(() => { if (!open) fired.current = false; else if (linkSent && s?.confirmed && !fired.current) { fired.current = true; o.onConfirmed?.() } }, [open, linkSent, s?.confirmed])
  const sendLink = async () => {
    setLinkBusy(true); setLinkError(null)
    try { await api('/v1/auth/step-up/link', { body: { action } }); setLinkSent(true) } catch (e) { setLinkError(e) } finally { setLinkBusy(false) }
  }
  const askAgain = async () => {
    setForgetBusy(true); setLinkError(null)
    try { await forgetStepUp(); await qc.invalidateQueries({ queryKey: stepUpKey }) } catch (e) { setLinkError(e) } finally { setForgetBusy(false) }
  }
  const p = o.idPrefix ?? 'step-up'
  const useCode = !!s?.methods.code
  const usePassword = !!s?.methods.password && !useCode
  const proof: StepUpProof = s?.confirmed ? {} : useCode ? { code: code.trim() } : usePassword ? { currentPassword: password } : {}
  const ready = !!s && (s.confirmed || (useCode ? !!code.trim() : usePassword ? !!password : false))
  const disabled = o.disabled
  const fields: ReactNode = q.error ? <FormError error={q.error} />
    : !s ? <div className="flex items-center gap-2 text-sm text-muted-foreground" aria-busy="true"><Loader2 className="size-4 animate-spin" />Checking how you can confirm…</div>
    : s.confirmed ? (
      <div className="space-y-2" data-testid="step-up-confirmed">
        <p className="flex items-start gap-2 text-sm text-muted-foreground"><CircleCheck className="mt-0.5 size-4 shrink-0 text-emerald-600" aria-hidden />
          <span>{s.remembered ? <>You chose not to be asked again until <span className="font-medium text-foreground" data-testid="step-up-remembered-until">{stepUpUntilText(s.remembered)}</span> in this session.</>
            : s.recent ? 'You signed in a few minutes ago: that confirms it is you.' : 'You confirmed it is you a few minutes ago.'}</span></p>
        {s.remembered && (
          <Button type="button" variant="link" size="sm" className="h-auto px-0 pl-6" onClick={askAgain} disabled={disabled || forgetBusy} data-testid="step-up-ask-again">
            {forgetBusy && <Loader2 className="animate-spin" />}Ask me again
          </Button>
        )}
        <FormError error={linkError} />
      </div>
    ) : (
      <div className="space-y-3" data-testid="step-up-fields">
        {useCode && (
          <div className="space-y-2">
            <Label htmlFor={`${p}-code`}>Authenticator or recovery code</Label>
            <Input id={`${p}-code`} value={code} onChange={(e) => setCode(e.target.value)} autoComplete="one-time-code" className="font-mono" disabled={disabled} autoFocus />
          </div>
        )}
        {usePassword && (
          <div className="space-y-2">
            <Label htmlFor={`${p}-password`}>Your password</Label>
            <Input id={`${p}-password`} type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" disabled={disabled} autoFocus />
          </div>
        )}
        {s.methods.link && (linkSent ? (
          <p className="flex items-start gap-2 rounded-lg border bg-muted/40 p-3 text-sm" role="status" data-testid="step-up-link-sent">
            <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin text-muted-foreground" aria-hidden />
            <span>We sent you a confirmation link. Open it in this browser: this continues by itself once you confirm. The link works for 10 minutes.</span>
          </p>
        ) : (
          <div className="space-y-1">
            {(useCode || usePassword) && <p className="text-xs text-muted-foreground">Or confirm by email:</p>}
            <Button type="button" variant="outline" size="sm" onClick={sendLink} disabled={disabled || linkBusy} data-testid="step-up-send-link">
              {linkBusy ? <Loader2 className="animate-spin" /> : useCode || usePassword ? <Send /> : <Mail />}Email me a confirmation link
            </Button>
          </div>
        ))}
        {s.recovery && (
          <div className="space-y-2 text-sm text-muted-foreground" data-testid="step-up-recovery">
            <p>Nothing here can confirm this change: you have no password and no second factor, and this server cannot send you an email. Run {s.recovery.length > 1 ? 'these commands' : 'this command'} on the server, open the printed link and choose a password:</p>
            {s.recovery.map((x) => <RecoveryCommand key={x} command={x} />)}
          </div>
        )}
        {!useCode && !usePassword && !s.methods.link && !s.recovery && <p className="text-sm text-muted-foreground">Sign out and sign in again, then make the change within 10 minutes.</p>}
        <FormError error={linkError} />
      </div>
    )
  /** TES-693: the "Don't ask again" choice applies (offered by the server, a password or code to start it with, not confirmed yet). */
  const canRemember = !!s && !s.confirmed && !!s.remember && (useCode || usePassword)
  return { state: s, proof, ready, fields, canRemember, rememberMinutes: s?.remember?.minutes ?? 0, reset: () => { setCode(''); void q.refetch() } }
}

export interface StepUpRequest {
  title: string
  description: ReactNode
  confirmLabel: string
  destructive?: boolean
  action: StepUpAction
  noLink?: boolean
  noRecent?: boolean
  /** TES-693: the change always asks (a remembered confirmation neither counts nor is offered). Default: by the action. */
  always?: boolean
  /** The dialog closed without the change. */
  onCancel?: () => void
  /** Shown while the change runs. */
  busyNote?: string
  /** Runs the change with the confirmation; a thrown error stays in the dialog. */
  run: (proof: StepUpProof) => Promise<void>
}

export function StepUpDialog({ request, onClose }: { request: StepUpRequest | null; onClose: () => void }) {
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [remember, setRemember] = useState(false)
  // TES-693: the server said this change always asks (a 403 with details.always after a guess that it did not).
  const [forcedAlways, setForcedAlways] = useState(false)
  const done = useRef(false)
  useEffect(() => { if (request) done.current = false; return () => { if (request && !done.current) request.onCancel?.() } }, [request])
  useEffect(() => { setRemember(false); setForcedAlways(false) }, [request])
  const [error, setError] = useState<unknown>(null)
  const always = forcedAlways || (request ? request.always ?? alwaysAsks(request.action) : false)
  const go = async () => {
    if (!request || busy) return
    setBusy(true); setError(null)
    try {
      let proof = f.proof
      if (remember && f.canRemember) {
        // Confirm and remember first, then the change without a proof (a two-factor code works once).
        await api<StepUpState>('/v1/auth/step-up/remember', { body: proof })
        proof = {}
        void qc.invalidateQueries({ queryKey: stepUpKey })
      }
      await request.run(proof); done.current = true; onClose()
    } catch (err) {
      if (err instanceof ApiError && err.code === 'reauth_required' && err.details?.always) setForcedAlways(true)
      if (err instanceof ApiError && ['reauth_required', 'invalid_code', 'invalid_credentials'].includes(err.code)) f.reset()
      setError(err)
    } finally { setBusy(false) }
  }
  const f = useStepUpFields(!!request, request?.action ?? 'password', { disabled: busy, onConfirmed: () => void go(), noLink: request?.noLink, noRecent: request?.noRecent, always })
  useEffect(() => { if (request) setError(null) }, [request])
  const submit = (e: FormEvent) => { e.preventDefault(); e.stopPropagation(); void go() } // React events cross the portal
  return (
    <Dialog open={!!request} onOpenChange={(o) => { if (!o && !busy) onClose() }}>
      {/* TES-1012: the change may have put something new in place of the button that asked (a token's secret): the focus goes there. */}
      <DialogContent className="sm:max-w-md" data-testid="reauth-dialog" onCloseAutoFocus={(e) => { const next = done.current ? document.querySelector<HTMLElement>('[data-autofocus]') : null; if (next) { e.preventDefault(); next.focus() } }}>
        <form className="space-y-5" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>{request?.title}</DialogTitle>
            <DialogDescription asChild><div className="space-y-2">{request?.description}</div></DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <p className="text-sm font-medium">Confirm it's you</p>
            {f.fields}
            {f.canRemember && (
              <div className="flex items-start gap-2 pt-1" data-testid="step-up-remember">
                <Checkbox id="step-up-remember" checked={remember} onCheckedChange={(v) => setRemember(v === true)} disabled={busy} className="mt-0.5" aria-describedby="step-up-remember-help" />
                <div className="min-w-0 space-y-0.5">
                  <Label htmlFor="step-up-remember" className="font-normal leading-snug">Don't ask again for {durationWords(f.rememberMinutes)}</Label>
                  <p id="step-up-remember-help" className="text-xs text-muted-foreground">Only in this browser, until you sign out. Changes to passwords, two-factor authentication and other sign-in settings always ask.</p>
                </div>
              </div>
            )}
          </div>
          <FormError error={error} />
          {busy && request?.busyNote && <p className="flex items-center gap-2 text-sm text-muted-foreground" aria-live="polite"><Loader2 className="size-4 shrink-0 animate-spin" />{request.busyNote}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
            <Button type="submit" variant={request?.destructive ? 'destructive' : 'default'} disabled={busy || !f.ready} data-testid="reauth-confirm">
              {busy ? <Loader2 className="animate-spin" /> : <KeyRound />}{request?.confirmLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** One dialog per screen: `ask(request)` opens it, `dialog` renders it. */
export function useStepUp() {
  const [request, setRequest] = useState<StepUpRequest | null>(null)
  return { ask: setRequest, dialog: <StepUpDialog request={request} onClose={() => setRequest(null)} /> }
}

/**
 * TES-596 (third review): giving owner, admin or organization administrator (members, invitations, bulk changes) asks
 * "Confirm it's you" when the server wants it. `run(fn)` runs the change, and again with the proof after the dialog.
 */
export function useAdminRoleStepUp() {
  const s = useStepUpRetry()
  const run = <T,>(fn: (proof: StepUpProof) => Promise<T>) => s.run({ action: 'admin-role', title: 'Give a role that administers?', confirmLabel: 'Confirm',
    description: 'Owners, admins and organization administrators manage people and can create lasting credentials, so a person confirms it. The people in charge get an email notice.' }, fn)
  return { run, dialog: s.dialog }
}

/**
 * Run a change; when the server asks for a confirmation (403 reauth_required), ask "Confirm it's you" and run it again
 * with the proof. Resolves with the change's result, or undefined when the person cancels. TES-693: while "Don't ask
 * again" runs, the first try passes and no dialog opens; the 403 says whether the change always asks (details.always).
 */
export function useStepUpRetry() {
  const s = useStepUp()
  const run = async <T,>(o: Omit<StepUpRequest, 'run' | 'onCancel'>, fn: (proof: StepUpProof) => Promise<T>): Promise<T | undefined> => {
    try { return await fn({}) } catch (e) {
      if (!(e instanceof ApiError && e.code === 'reauth_required')) throw e
      const always = typeof e.details?.always === 'boolean' ? e.details.always as boolean : o.always
      return new Promise<T | undefined>((resolve) => s.ask({ ...o, always, run: async (proof) => { resolve(await fn(proof)) }, onCancel: () => resolve(undefined) }))
    }
  }
  return { run, dialog: s.dialog }
}
