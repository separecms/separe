import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, CheckCircle2, Clock, KeyRound, Loader2, Mail, MailCheck, ShieldCheck, TriangleAlert } from 'lucide-react'
import { api, setCsrf, describeError, ApiError } from '@/lib/api'
import { useAuth, type SignInStatus } from '@/lib/auth'
import { storage } from '@/lib/hooks'
import { isSafePath } from '@/lib/urls'
import { revokedText, takeTicket, type InvitePreview, type RecoveryAnswer } from '@/lib/identity'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { BrandMark } from '@/components/app/Brand'
import { BRAND } from '@/lib/brand'
import { ThemeToggle } from '@/components/app/theme'
import { Checkbox } from '@/components/ui/checkbox'
import { durationWords, noticeText, postSessionMessage, signedOutNotice } from '@/lib/session' // TES-429

export function AuthLayout({ title, subtitle, children, footer }: { title: string; subtitle?: ReactNode; children: ReactNode; footer?: ReactNode }) {
  return (
    <div className="relative flex min-h-svh items-center justify-center bg-muted/30 p-4">
      <div className="absolute top-3 right-3"><ThemeToggle /></div>
      <div className="w-full max-w-sm">
        <div className="mb-8 flex justify-center"><BrandMark size="lg" /></div>
        <div className="rounded-xl border bg-card p-6 shadow-sm sm:p-8">
          <h1 className="text-lg font-semibold tracking-tight">{title}</h1>
          {subtitle && <p className="mt-1 text-sm text-muted-foreground">{subtitle}</p>}
          <div className="mt-6">{children}</div>
        </div>
        {footer && <div className="mt-4 text-center text-sm text-muted-foreground">{footer}</div>}
      </div>
    </div>
  )
}

function useSubmit(fn: (fd: FormData) => Promise<void>) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const onSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    setBusy(true); setError(null)
    try { await fn(new FormData(e.currentTarget)) } catch (err) { setError(err) } finally { setBusy(false) }
  }
  return { busy, error, setError, onSubmit }
}
function FormError({ error }: { error: unknown }) {
  if (!error) return null
  const d = describeError(error)
  return <Alert variant="destructive"><AlertTitle>{d.title}</AlertTitle>{d.description && <AlertDescription>{d.description}</AlertDescription>}</Alert>
}
function Field({ label, hint, ...props }: { label: ReactNode; hint?: string } & React.ComponentProps<typeof Input>) {
  return <div className="space-y-2"><Label htmlFor={props.name}>{label}{hint && <span className="ml-1 font-normal text-muted-foreground">{hint}</span>}</Label><Input id={props.name} {...props} /></div>
}
const backToLogin = <Link to="/login" className="inline-flex items-center gap-1 underline-offset-4 hover:underline"><ArrowLeft className="size-3.5" />Back to sign in</Link>

/**
 * TES-429: "Remember me": a persistent session for the server's Remember-me lifetime; unchecked, the session ends with
 * the browser or after the idle timeout.
 */
export function RememberMe({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  const { status } = useAuth()
  const days = status?.sessions?.rememberDays ?? 30
  const idle = status?.sessions?.idleMinutes
  return (
    <div className="flex items-start gap-2.5">
      <Checkbox id="remember" checked={checked} onCheckedChange={(v) => onChange(v === true)} className="mt-0.5" data-testid="remember-me" />
      <div className="grid gap-0.5 leading-none">
        <Label htmlFor="remember" className="font-normal">Remember me</Label>
        <p className="text-xs text-muted-foreground">{checked ? `Stay signed in on this device for ${durationWords(days * 1440)}.` : `Signed out when you close the browser${idle ? ` or after ${durationWords(idle)} of inactivity` : ''}.`}</p>
      </div>
    </div>
  )
}

/** TES-429: why this tab came to the sign-in page (session ended, signed out elsewhere). */
function SignedOutAlert() {
  const [n] = useState(() => signedOutNotice.get())
  if (!n) return null
  const t = noticeText(n)
  return <Alert role="status" data-testid="signed-out-notice"><Clock /><AlertTitle>{t.title}</AlertTitle><AlertDescription>{t.description}</AlertDescription></Alert>
}

/**
 * The second step of a sign-in (TES-537: after a password or a sign-in link): an authenticator code or a recovery code.
 * `onExpired` runs when the challenge is gone (five minutes, or too many wrong codes).
 */
function TwoFactorStep({ challenge, onDone, onCancel, onExpired }: { challenge: string; onDone: (r: { csrfToken: string; recoveryCodesLeft?: number }) => Promise<void>; onCancel: () => void; onExpired: (e: unknown) => void }) {
  const [useRecovery, setUseRecovery] = useState(false)
  const tf = useSubmit(async (fd) => {
    const code = String(fd.get('code') ?? '').trim()
    try {
      const r = await api('/v1/auth/login/2fa', { body: useRecovery ? { challenge, recoveryCode: code } : { challenge, code: code.replace(/\s/g, '') } })
      await onDone(r)
    } catch (e) {
      if (e instanceof ApiError && e.code === 'invalid_challenge') { onExpired(e); return }
      throw e
    }
  })
  return (
    <AuthLayout title="Two-factor authentication" subtitle={useRecovery ? 'Enter one of your recovery codes. Each code works once.' : 'Enter the 6-digit code from your authenticator app.'}
      footer={<button type="button" className="underline-offset-4 hover:underline" onClick={onCancel}>Use a different account</button>}>
      <form className="space-y-4" onSubmit={tf.onSubmit} key={String(useRecovery)}>
        <div className="flex justify-center pb-1"><div className="flex size-11 items-center justify-center rounded-xl border bg-muted/50 text-muted-foreground"><ShieldCheck className="size-5" /></div></div>
        {useRecovery
          ? <Field label="Recovery code" name="code" required autoFocus autoComplete="off" spellCheck={false} placeholder="xxxx-xxxx-xx" className="font-mono" />
          : <Field label="Authentication code" name="code" required autoFocus inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" maxLength={7} placeholder="123 456" className="text-center font-mono text-lg tracking-[0.3em]" />}
        <FormError error={tf.error} />
        <Button className="w-full" disabled={tf.busy}>{tf.busy && <Loader2 className="animate-spin" />}Verify</Button>
        <button type="button" className="w-full text-center text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline" onClick={() => { setUseRecovery(!useRecovery); tf.setError(null) }}>
          {useRecovery ? 'Use your authenticator app instead' : 'Lost your device? Use a recovery code'}
        </button>
      </form>
    </AuthLayout>
  )
}

/** After a sign-in: the CSRF token, the low recovery-code warning, the session, and the other tabs on the sign-in page. */
function useFinishSignIn() {
  const { refresh } = useAuth()
  return async (r: { csrfToken: string; recoveryCodesLeft?: number }) => {
    setCsrf(r.csrfToken)
    if (r.recoveryCodesLeft !== undefined && r.recoveryCodesLeft <= 3) storage.set('recoveryWarning', r.recoveryCodesLeft)
    await refresh()
    postSessionMessage({ type: 'signed-in' }) // TES-429: other tabs on the sign-in page continue
  }
}

/** Pages a sign-in never returns to. */
const AUTH_PAGES = /^\/(login|setup|forgot|reset|sign-in)/

/**
 * TES-537: what to do when no sign-in method works (password sign-in off and the server cannot send email): the
 * command an administrator runs on the server.
 */
function RecoveryAlert({ recovery }: { recovery: NonNullable<SignInStatus['recovery']> }) {
  return (
    <Alert role="status" data-testid="sign-in-recovery">
      <TriangleAlert />
      <AlertTitle>{recovery.message}</AlertTitle>
      <AlertDescription>
        <p>An administrator turns password sign-in back on with this command on the server:</p>
        <code className="mt-1 block rounded bg-muted px-2 py-1 font-mono text-xs break-all text-foreground">{recovery.command}</code>
      </AlertDescription>
    </Alert>
  )
}

/** TES-537: "Email me a sign-in link": the request and the "Check your email" answer (the same for every address). */
function MagicLinkForm({ email, setEmail, remember, setRemember, onBack }: { email: string; setEmail: (v: string) => void; remember: boolean; setRemember: (v: boolean) => void; onBack?: () => void }) {
  const [sent, setSent] = useState<string | null>(null)
  const ask = useSubmit(async (fd) => {
    const to = String(fd.get('email') ?? '').trim()
    await api('/v1/auth/magic-link', { body: { email: to, remember } })
    setSent(to)
  })
  if (sent) return (
    <div className="space-y-4 text-sm" data-testid="magic-link-sent" role="status">
      <div className="flex size-11 items-center justify-center rounded-xl border bg-muted/50 text-muted-foreground"><MailCheck className="size-5" /></div>
      <p>If an account exists for <span className="font-medium break-all">{sent}</span>, we sent it a sign-in link.</p>
      <p className="text-muted-foreground">Open the link in this browser within 15 minutes. It works once. No email? Check your spam folder, or ask for a new link.</p>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button type="button" variant="outline" className="sm:flex-1" onClick={() => setSent(null)}>Use a different address</Button>
        {onBack && <Button type="button" variant="ghost" className="sm:flex-1" onClick={onBack}>Use your password</Button>}
      </div>
    </div>
  )
  return (
    <form className="space-y-4" onSubmit={ask.onSubmit} data-testid="magic-link-form">
      <Field label="Email" name="email" type="email" autoComplete="username" required autoFocus placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
      <RememberMe checked={remember} onChange={setRemember} />
      <FormError error={ask.error} />
      <Button className="w-full" disabled={ask.busy}>{ask.busy ? <Loader2 className="animate-spin" /> : <Mail />}Email me a sign-in link</Button>
      {onBack && <Button type="button" variant="ghost" className="w-full" onClick={onBack}><KeyRound />Sign in with a password</Button>}
    </form>
  )
}

export function Login() {
  const { me, status, statusLoading } = useAuth()
  const navigate = useNavigate()
  const loc = useLocation()
  const finish = useFinishSignIn()
  // Where to continue after signing in: a page of the Studio only (never another origin, whatever the stored value says).
  const wanted = (loc.state as { from?: string } | null)?.from ?? signedOutNotice.get()?.returnTo ?? storage.get<string>('returnTo', '/')
  const back = isSafePath(wanted) ? wanted : '/'
  const next = AUTH_PAGES.test(back) ? '/' : back // never back to a sign-in page
  const [challenge, setChallenge] = useState<string | null>(null)
  const [remember, setRemember] = useState(false)
  const [email, setEmail] = useState('')
  // TES-537: which ways to sign in this server offers (password, a link by email). Older servers: password only.
  const methods: SignInStatus = status?.signIn ?? { password: true, magicLink: false }
  const [linkMode, setLinkMode] = useState(() => new URLSearchParams(loc.search).get('link') === '1')
  const showLink = methods.magicLink && (linkMode || !methods.password)
  useEffect(() => { if (me) { signedOutNotice.clear(); navigate(next, { replace: true }) } }, [me])
  // A sign-in link opens in a new tab of this browser: it continues where this tab wanted to go.
  useEffect(() => { if (next !== '/') storage.set('returnTo', next) }, [next])
  const pw = useSubmit(async (fd) => {
    const r = await api('/v1/auth/login', { body: { email: fd.get('email'), password: fd.get('password'), remember } })
    if (r.twoFactorRequired) { setChallenge(r.challenge); return }
    await finish(r)
  })
  if (challenge) return <TwoFactorStep challenge={challenge} onDone={finish} onCancel={() => setChallenge(null)} onExpired={(e) => { setChallenge(null); pw.setError(e) }} />
  // TES-537: which form to show depends on the server's methods: wait for them instead of flashing the password form.
  if (statusLoading) return <AuthLayout title="Sign in to Separe"><div className="space-y-4" aria-busy="true" aria-label="Loading"><Skeleton className="h-9" /><Skeleton className="h-9" /><Skeleton className="h-9" /></div></AuthLayout>
  const footer = status?.needsSetup ? <>No users yet? <Link className="text-foreground underline underline-offset-4" to="/setup">Run first-time setup</Link></> : undefined
  const subtitle = showLink ? 'Enter your email address and we\'ll send you a link that signs you in.' : 'Welcome back. Use your email and password.'
  return (
    <AuthLayout title="Sign in to Separe" subtitle={subtitle} footer={footer}>
      <div className="space-y-4">
        <SignedOutAlert />
        {methods.recovery && <RecoveryAlert recovery={methods.recovery} />}
        {showLink ? <MagicLinkForm email={email} setEmail={setEmail} remember={remember} setRemember={setRemember} onBack={methods.password ? () => setLinkMode(false) : undefined} />
          : methods.password ? (
            <form className="space-y-4" onSubmit={pw.onSubmit}>
              <Field label="Email" name="email" type="email" autoComplete="username" required autoFocus placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
              <div className="space-y-2">
                <div className="flex items-center justify-between"><Label htmlFor="password">Password</Label><Link to="/forgot" className="text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">Forgot password?</Link></div>
                <Input id="password" name="password" type="password" autoComplete="current-password" required />
              </div>
              <RememberMe checked={remember} onChange={setRemember} />
              <FormError error={pw.error} />
              <Button className="w-full" disabled={pw.busy}>{pw.busy && <Loader2 className="animate-spin" />}Sign in</Button>
              {methods.magicLink && <>
                <div className="flex items-center gap-3 text-xs text-muted-foreground" aria-hidden><span className="h-px flex-1 bg-border" />or<span className="h-px flex-1 bg-border" /></div>
                <Button type="button" variant="outline" className="w-full" onClick={() => { setLinkMode(true); pw.setError(null) }} data-testid="use-magic-link"><Mail />Email me a sign-in link</Button>
              </>}
            </form>
          ) : !methods.recovery && <p className="text-sm text-muted-foreground">No way to sign in is available on this server right now. Ask an administrator.</p>}
      </div>
    </AuthLayout>
  )
}

/**
 * TES-537: the page a sign-in link opens (/admin/sign-in/link#ticket=…). Nothing happens until the person presses
 * Sign in, so a mail scanner that opens the link signs nobody in. The link works only in the browser that asked for it.
 */
const usedLinks = new Map<string, Promise<any>>()
export function MagicLinkPage() {
  const [ticket] = useState(() => takeTicket())
  const { me } = useAuth()
  const navigate = useNavigate()
  const finish = useFinishSignIn()
  const [challenge, setChallenge] = useState<string | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)
  const go = () => {
    const to = storage.get<string>('returnTo', '/')
    storage.set('returnTo', '/')
    navigate(isSafePath(to) && !AUTH_PAGES.test(to) ? to : '/', { replace: true })
  }
  const signIn = async () => {
    if (!ticket) return
    setBusy(true); setError(null)
    try {
      // One request per ticket (a double click): the link works once.
      let p = usedLinks.get(ticket)
      if (!p) usedLinks.set(ticket, (p = api('/v1/auth/magic-link/verify', { body: { ticket } })))
      const r = await p
      if (r.twoFactorRequired) { setChallenge(r.challenge); return }
      await finish(r)
      go()
    } catch (e) { usedLinks.delete(ticket); setError(e) } finally { setBusy(false) }
  }
  if (challenge) return <TwoFactorStep challenge={challenge} onDone={async (r) => { await finish(r); go() }} onCancel={() => navigate('/login', { replace: true })} onExpired={(e) => { setChallenge(null); setError(e) }} />
  const code = error instanceof ApiError ? error.code : null
  if (!ticket || code === 'magic_link_invalid' || code === 'module_disabled') return (
    <AuthLayout title="This link does not work" subtitle={code === 'module_disabled' ? 'Sign-in links are off on this server.' : 'The sign-in link is invalid, has expired or was used already. A link works once, for 15 minutes.'} footer={backToLogin}>
      <div data-testid="magic-link-invalid"><Button asChild className="w-full"><Link to={code === 'module_disabled' ? '/login' : '/login?link=1'}>{code === 'module_disabled' ? 'Sign in' : 'Ask for a new link'}</Link></Button></div>
    </AuthLayout>
  )
  if (code === 'magic_link_other_browser') return (
    <AuthLayout title="Open the link where you asked for it" subtitle="This sign-in link was asked for in another browser or on another device. It signs in only there." footer={backToLogin}>
      <div className="space-y-4 text-sm" data-testid="magic-link-other-browser">
        <p className="text-muted-foreground">Open the email in the browser where you asked for the link, or ask for a new link here. The link stays valid in the other browser until it expires.</p>
        <Button asChild className="w-full"><Link to="/login?link=1">Ask for a new link in this browser</Link></Button>
      </div>
    </AuthLayout>
  )
  return (
    <AuthLayout title="Sign in to Separe" subtitle="You opened a sign-in link. Press the button to sign in in this browser." footer={backToLogin}>
      <div className="space-y-4">
        {me && <p className="text-sm text-muted-foreground">You are signed in as <span className="font-medium text-foreground break-all">{me.user.email}</span>. The link signs you in to the account it was sent to.</p>}
        <FormError error={error} />
        <Button className="w-full" onClick={signIn} disabled={busy} data-testid="magic-link-sign-in" autoFocus>{busy && <Loader2 className="animate-spin" />}Sign in</Button>
      </div>
    </AuthLayout>
  )
}

// WS-O: the first-run setup moved to screens/setup/SetupWizard.tsx (account, then the first project).

export function ForgotPassword() {
  const { status } = useAuth()
  const [sent, setSent] = useState<string | null>(null)
  const { busy, error, onSubmit } = useSubmit(async (fd) => {
    const email = String(fd.get('email') ?? '')
    await api('/v1/auth/forgot-password', { body: { email } })
    setSent(email)
  })
  // TES-537: password sign-in is off on this server, so passwords cannot be reset (they are kept for when it is on again).
  if (status?.signIn && !status.signIn.password) return (
    <AuthLayout title="Passwords are not used here" subtitle="This server signs people in with a link sent by email." footer={backToLogin}>
      <Button asChild className="w-full"><Link to="/login?link=1"><Mail />Email me a sign-in link</Link></Button>
    </AuthLayout>
  )
  if (sent) return (
    <AuthLayout title="Check your email" footer={backToLogin}>
      <div className="space-y-4 text-sm">
        <div className="flex size-11 items-center justify-center rounded-xl border bg-muted/50 text-muted-foreground"><MailCheck className="size-5" /></div>
        <p>If an account exists for <span className="font-medium break-all">{sent}</span>, we sent a link to reset its password. The link works once and expires in an hour.</p>
        <p className="text-muted-foreground">No email? Check your spam folder, or ask an administrator for a reset link.</p>
      </div>
    </AuthLayout>
  )
  return (
    <AuthLayout title="Reset your password" subtitle="Enter your account email and we'll send you a reset link." footer={backToLogin}>
      <form className="space-y-4" onSubmit={onSubmit}>
        <Field label="Email" name="email" type="email" autoComplete="username" required autoFocus placeholder="you@example.com" />
        <FormError error={error} />
        <Button className="w-full" disabled={busy}>{busy && <Loader2 className="animate-spin" />}Send reset link</Button>
      </form>
    </AuthLayout>
  )
}

export function ResetPassword() {
  const [ticket] = useState(() => takeTicket())
  const [done, setDone] = useState<{ revoked: string | null } | null>(null)
  const check = useQuery({ queryKey: ['reset-ticket', ticket], enabled: !!ticket, retry: false, queryFn: () => api<{ valid: boolean }>('/v1/auth/reset-password/check', { body: { ticket } }) })
  const { busy, error, onSubmit } = useSubmit(async (fd) => {
    if (fd.get('password') !== fd.get('password2')) throw new Error('Passwords do not match')
    const r = await api<RecoveryAnswer>('/v1/auth/reset-password', { body: { ticket, password: fd.get('password') } })
    setDone({ revoked: revokedText(r) }) // TES-597
  })
  if (done) return (
    <AuthLayout title="Password changed" footer={undefined}>
      <div className="space-y-4 text-sm">
        <div className="flex size-11 items-center justify-center rounded-xl border bg-emerald-500/10 text-emerald-600"><CheckCircle2 className="size-5" /></div>
        <p>Your password was reset and all your sessions were signed out.</p>
        {done.revoked && <p className="text-muted-foreground" data-testid="reset-agents-revoked">{done.revoked[0].toUpperCase()}{done.revoked.slice(1)}. Connect your agents again in Account › Connections.</p>}
        <Button asChild className="w-full"><Link to="/login">Sign in</Link></Button>
      </div>
    </AuthLayout>
  )
  if (!ticket || check.data?.valid === false) return (
    <AuthLayout title="Link expired" subtitle="This reset link is invalid, was already used, or has expired." footer={backToLogin}>
      <Button asChild className="w-full"><Link to="/forgot">Request a new link</Link></Button>
    </AuthLayout>
  )
  return (
    <AuthLayout title="Choose a new password" subtitle="Resetting your password signs out every session." footer={backToLogin}>
      {check.isLoading ? <div className="space-y-4"><Skeleton className="h-9" /><Skeleton className="h-9" /><Skeleton className="h-9" /></div> : (
        <form className="space-y-4" onSubmit={onSubmit}>
          <Field label="New password" hint="(10+ characters)" name="password" type="password" minLength={10} autoComplete="new-password" required autoFocus />
          <Field label="Repeat password" name="password2" type="password" minLength={10} autoComplete="new-password" required />
          <FormError error={error} />
          <Button className="w-full" disabled={busy}>{busy && <Loader2 className="animate-spin" />}Set new password</Button>
        </form>
      )}
    </AuthLayout>
  )
}

export function AcceptInvite() {
  const [ticket] = useState(() => takeTicket())
  const { me, refresh, status } = useAuth()
  const navigate = useNavigate()
  const loc = useLocation()
  // TES-537: with sign-in links a new person may join without a password; with password sign-in off, none is chosen.
  const passwordOn = status?.signIn?.password ?? true
  const linkOn = status?.signIn?.magicLink ?? false
  const preview = useQuery({ queryKey: ['invite', ticket], enabled: !!ticket, retry: false, queryFn: () => api<{ invitation: InvitePreview }>('/v1/auth/accept-invite/check', { body: { ticket } }).then((r) => r.invitation) })
  const inv = preview.data
  const go = (projectId: string | null) => navigate(projectId ? `/p/${projectId}` : '/', { replace: true })
  const [remember, setRemember] = useState(false) // TES-429: a new account signs in here
  const { busy, error, onSubmit } = useSubmit(async (fd) => {
    if (!inv?.accountExists && fd.get('password') !== fd.get('password2')) throw new Error('Passwords do not match')
    const r = await api('/v1/auth/accept-invite', { body: { ticket, name: fd.get('name') || undefined, password: fd.get('password') || undefined, ...(inv?.accountExists ? {} : { remember }) } })
    if (r.csrfToken) setCsrf(r.csrfToken)
    await refresh()
    go(r.projectId)
  })
  if (!ticket || preview.error) return (
    <AuthLayout title="Invalid invitation" subtitle="This invite link is missing its ticket or no longer exists." footer={backToLogin}>
      <p className="text-sm text-muted-foreground">Ask the person who invited you to send a new invitation.</p>
    </AuthLayout>
  )
  if (!inv) return <AuthLayout title="Loading invitation…"><div className="space-y-3"><Skeleton className="h-5 w-3/4" /><Skeleton className="h-9" /><Skeleton className="h-9" /></div></AuthLayout>
  const where = inv.project ? <span className="font-medium text-foreground">{inv.project.name}</span> : BRAND.name
  const subtitle = <>{inv.invitedBy ? <>{inv.invitedBy} invited you</> : 'You were invited'} to {where} as <span className="font-medium text-foreground">{inv.role}</span>.</>
  if (inv.status !== 'pending') return (
    <AuthLayout title={inv.status === 'expired' ? 'Invitation expired' : inv.status === 'accepted' ? 'Invitation already accepted' : 'Invitation revoked'} subtitle={subtitle} footer={backToLogin}>
      <p className="text-sm text-muted-foreground">{inv.status === 'accepted' ? 'Sign in to open the project.' : 'Ask for a new invitation.'}</p>
    </AuthLayout>
  )
  if (inv.accountExists) {
    const signedInAs = me?.user.email
    const matches = signedInAs?.toLowerCase() === inv.email.toLowerCase()
    return (
      <AuthLayout title={inv.project ? `Join ${inv.project.name}` : 'Accept invitation'} subtitle={subtitle} footer={backToLogin}>
        <div className="space-y-4 text-sm">
          <p className="text-muted-foreground">This invitation is for <span className="font-medium text-foreground">{inv.email}</span>, which already has an account.</p>
          {!signedInAs && <Button className="w-full" onClick={() => { const back = `${loc.pathname}#ticket=${encodeURIComponent(ticket)}`; storage.set('returnTo', back); navigate('/login', { state: { from: back } }) }}><KeyRound />Sign in to accept</Button>}
          {signedInAs && !matches && <Alert variant="destructive"><AlertTitle>Signed in as {signedInAs}</AlertTitle><AlertDescription>Sign out and sign in as {inv.email} to accept.</AlertDescription></Alert>}
          {matches && <form onSubmit={onSubmit}><FormError error={error} /><Button className="mt-2 w-full" disabled={busy}>{busy && <Loader2 className="animate-spin" />}Accept and open {inv.project?.name ?? BRAND.name}</Button></form>}
        </div>
      </AuthLayout>
    )
  }
  return (
    <AuthLayout title="Create your account" subtitle={subtitle} footer={backToLogin}>
      <form className="space-y-4" onSubmit={onSubmit}>
        <Field label="Email" name="email-display" value={inv.email} readOnly disabled />
        <Field label="Your name" name="name" autoComplete="name" autoFocus />
        {passwordOn ? <>
          <Field label="Password" hint={linkOn ? '(optional, 10+ characters)' : '(10+ characters)'} name="password" type="password" minLength={10} autoComplete="new-password" required={!linkOn} />
          <Field label="Repeat password" name="password2" type="password" minLength={10} autoComplete="new-password" required={!linkOn} />
          {linkOn && <p className="text-xs text-muted-foreground" data-testid="invite-password-optional">Without a password you sign in with a link sent to {inv.email}.</p>}
        </> : <p className="text-sm text-muted-foreground" data-testid="invite-no-password">You sign in with a link sent to <span className="font-medium text-foreground break-all">{inv.email}</span>: no password needed.</p>}
        <RememberMe checked={remember} onChange={setRemember} />
        <FormError error={error} />
        <Button className="w-full" disabled={busy}>{busy && <Loader2 className="animate-spin" />}Create account and continue</Button>
      </form>
    </AuthLayout>
  )
}

const confirmations = new Map<string, Promise<{ email: string }>>()
export function ConfirmEmail() {
  const [ticket] = useState(() => takeTicket())
  const { refresh } = useAuth()
  const [state, setState] = useState<{ ok?: string; error?: unknown }>({})
  useEffect(() => {
    if (!ticket) return
    // One request per ticket, even when effects run twice (StrictMode): the ticket is single use.
    let p = confirmations.get(ticket)
    if (!p) confirmations.set(ticket, (p = api<{ email: string }>('/v1/auth/confirm-email', { body: { ticket } })))
    p.then((r) => { setState({ ok: r.email }); refresh() }).catch((e) => setState({ error: e }))
  }, [ticket])
  if (!ticket || state.error) return (
    <AuthLayout title="Link invalid" subtitle="This confirmation link is invalid, was already used, or has expired." footer={backToLogin}><FormError error={state.error} /></AuthLayout>
  )
  if (!state.ok) return <AuthLayout title="Confirming…"><Skeleton className="h-9" /></AuthLayout>
  return (
    <AuthLayout title="Email address changed" footer={backToLogin}>
      <div className="space-y-4 text-sm">
        <div className="flex size-11 items-center justify-center rounded-xl border bg-emerald-500/10 text-emerald-600"><CheckCircle2 className="size-5" /></div>
        <p>Your account now uses <span className="font-medium">{state.ok}</span>. Use it the next time you sign in.</p>
        <Button asChild className="w-full"><Link to="/">Continue</Link></Button>
      </div>
    </AuthLayout>
  )
}
