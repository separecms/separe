// The sign-in family: sign-in (with the two-factor step and the sign-in link page), forgot and reset password, accept
// invite and confirm email. TES-804: every page is the one frame of components/app/AuthFrame.tsx (AuthLayout): the
// lockup in a quiet top bar, one card with the title, the form and its main action last, and a way back under it.
import { BrandLogo } from '@/components/branding/BrandImages' // TES-830
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { Building2, CheckCircle2, Clock, KeyRound, Loader2, Mail, MailCheck, MonitorSmartphone, TriangleAlert } from 'lucide-react'
import { api, setCsrf, ApiError } from '@/lib/api'
import { useAuth, type SignInStatus } from '@/lib/auth'
import { storage } from '@/lib/hooks'
import { isSafePath } from '@/lib/urls'
import { revokedText, takeTicket, type InvitePreview, type RecoveryAnswer } from '@/lib/identity'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { AuthLayout, LinkInvalid } from '@/components/app/AuthFrame'
import { PasswordInput } from '@/components/app/PasswordInput'
import { FormError } from '@/components/project-setup/parts'
import { BRAND } from '@/lib/brand'
import { noticeText, signedOutNotice } from '@/lib/session' // TES-429
import { Field, Or, RememberMe, Submit, TwoFactorStep, backToLogin, useFinishSignIn, useSubmit } from '@/components/identity/SignInParts'
import { SSO_PAGE, goToSso, ssoLookup } from '@/lib/sso' // TES-582

/** TES-429: why this tab came to the sign-in page (session ended, signed out elsewhere). */
function SignedOutAlert() {
  const [n] = useState(() => signedOutNotice.get())
  if (!n) return null
  const t = noticeText(n)
  return <Alert role="status" data-testid="signed-out-notice"><Clock /><AlertTitle>{t.title}</AlertTitle><AlertDescription>{t.description}</AlertDescription></Alert>
}

/** Pages a sign-in never returns to. */
const AUTH_PAGES = /^\/(login|setup|forgot|reset|sign-in)/
/** …but the page that connects an account to single sign-on waits for this sign-in (TES-582). */
const noWayBack = (p: string) => AUTH_PAGES.test(p) && p !== SSO_PAGE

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
function MagicLinkForm({ email, setEmail, remember, setRemember, onBack, onSent, sso }: { sso?: ReactNode; email: string; setEmail: (v: string) => void; remember: boolean; setRemember: (v: boolean) => void; onBack?: () => void; onSent: (to: string | null) => void }) {
  const ask = useSubmit(async (fd) => {
    const to = String(fd.get('email') ?? '').trim()
    await api('/v1/auth/magic-link', { body: { email: to, remember } })
    onSent(to)
  })
  return (
    <form className="space-y-5" onSubmit={ask.onSubmit} data-testid="magic-link-form">
      <Field label="Email" name="email" type="email" autoComplete="username" required autoFocus placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
      <RememberMe checked={remember} onChange={setRemember} />
      <FormError error={ask.error} />
      <Submit busy={ask.busy} icon={<Mail />}>Email me a sign-in link</Submit>
      {(onBack || sso) && <><Or /><div className="space-y-2">{sso}{onBack && <Button type="button" variant="outline" size="lg" className="w-full" onClick={onBack}><KeyRound />Sign in with a password</Button>}</div></>}
    </form>
  )
}

/** The domain of an address, or null while it is not one. */
const domainOf = (email: string) => /^[^\s@]+@([^\s@]+\.[^\s@]+)$/.exec(email.trim())?.[1].toLowerCase() ?? null

/**
 * TES-582: "Continue with single sign-on": the work email names the organization by its domain, then the browser goes to
 * its provider. The answer is about the domain only; it never says whether an account exists.
 */
function SsoForm({ email, setEmail, remember, setRemember, returnTo, onBack, unknown, setUnknown }: {
  email: string; setEmail: (v: string) => void; remember: boolean; setRemember: (v: boolean) => void; returnTo: string; onBack: () => void
  /** the domain that has no single sign-on */ unknown: string | null; setUnknown: (v: string | null) => void
}) {
  const ask = useSubmit(async (fd) => {
    setUnknown(null)
    const to = String(fd.get('email') ?? '').trim()
    const { sso } = await ssoLookup(to)
    if (!sso) { setUnknown(domainOf(to)); return }
    goToSso(sso.start, { returnTo, remember })
    await new Promise(() => {}) // the page is on its way out: the button stays busy
  })
  return (
    <form className="space-y-5" onSubmit={ask.onSubmit} data-testid="sso-form">
      <Field label="Work email" name="email" type="email" autoComplete="username" required autoFocus placeholder="you@company.com" value={email} onChange={(e) => { setEmail(e.target.value); setUnknown(null) }} aria-invalid={!!unknown || undefined} aria-describedby={unknown ? 'sso-unknown' : undefined} />
      <RememberMe checked={remember} onChange={setRemember} />
      {unknown && <p id="sso-unknown" role="alert" className="text-sm text-destructive" data-testid="sso-unknown">There is no single sign-on for {unknown} here. Sign in another way, or ask your administrator which address to use.</p>}
      <FormError error={ask.error} />
      <Submit busy={ask.busy} icon={<Building2 />}>Continue</Submit>
      <Or />
      <Button type="button" variant="outline" size="lg" className="w-full" onClick={onBack} data-testid="sso-back"><KeyRound />Sign in another way</Button>
    </form>
  )
}

/** The answer to a sign-in link request: the same for every address, so it tells nobody whether an account exists. */
function MagicLinkSent({ to, onAgain, onBack }: { to: string; onAgain: () => void; onBack?: () => void }) {
  return (
    <AuthLayout title="Check your email" icon={<MailCheck />}>
      <div className="-mt-3 space-y-5 text-sm" data-testid="magic-link-sent" role="status">
        <p>If an account exists for <span className="font-medium break-all">{to}</span>, we sent it a sign-in link.</p>
        <p className="text-muted-foreground">Open the link in this browser within 15 minutes. It works once. No email? Check your spam folder, or ask for a new link.</p>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button type="button" variant="outline" className="sm:flex-1" onClick={onAgain} autoFocus>Use a different address</Button>
          {onBack && <Button type="button" variant="ghost" className="sm:flex-1" onClick={onBack}>Use your password</Button>}
        </div>
      </div>
    </AuthLayout>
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
  const next = noWayBack(back) ? '/' : back // never back to a sign-in page
  const [challenge, setChallenge] = useState<string | null>(null)
  const [remember, setRemember] = useState(false)
  const [email, setEmail] = useState('')
  const [sent, setSent] = useState<string | null>(null)
  const password = useRef<HTMLInputElement>(null)
  // TES-537: which ways to sign in this server offers (password, a link by email). Older servers: password only.
  const methods: SignInStatus = status?.signIn ?? { password: true, magicLink: false }
  const [linkMode, setLinkMode] = useState(() => new URLSearchParams(loc.search).get('link') === '1')
  const showLink = methods.magicLink && (linkMode || !methods.password)
  // TES-582: single sign-on, offered while an organization of this server uses it.
  const [ssoMode, setSsoMode] = useState(() => new URLSearchParams(loc.search).get('sso') === '1')
  const [ssoUnknown, setSsoUnknown] = useState<string | null>(null)
  const [ssoBusy, setSsoBusy] = useState(false)
  const useSso = async () => {
    pw.setError(null)
    // The address is there already: no second page to type it again.
    if (domainOf(email)) {
      setSsoBusy(true)
      try {
        const { sso } = await ssoLookup(email.trim())
        if (sso) { goToSso(sso.start, { returnTo: next, remember }); return }
        setSsoUnknown(domainOf(email))
      } catch { /* the form of the next step says what is wrong */ }
      setSsoBusy(false)
    }
    setSsoMode(true)
  }
  const ssoButton = methods.sso && (
    <Button type="button" variant="outline" size="lg" className="w-full" onClick={() => void useSso()} disabled={ssoBusy} aria-busy={ssoBusy || undefined} data-testid="use-sso">{ssoBusy ? <Loader2 className="animate-spin" /> : <Building2 />}Continue with single sign-on</Button>
  )
  useEffect(() => { if (me) { signedOutNotice.clear(); navigate(next, { replace: true }) } }, [me])
  // A sign-in link opens in a new tab of this browser: it continues where this tab wanted to go.
  useEffect(() => { if (next !== '/') storage.set('returnTo', next) }, [next])
  const pw = useSubmit(async (fd) => {
    try {
      const r = await api('/v1/auth/login', { body: { email: fd.get('email'), password: fd.get('password'), remember } })
      if (r.twoFactorRequired) { setChallenge(r.challenge); return }
      await finish(r)
    } catch (e) {
      // A wrong password: keep the address, empty the password and put the cursor back in it.
      if (e instanceof ApiError && e.code === 'invalid_credentials' && password.current) { password.current.value = ''; password.current.focus() }
      throw e
    }
  })
  const wrong = pw.error instanceof ApiError && pw.error.code === 'invalid_credentials'
  if (challenge) return <TwoFactorStep challenge={challenge} email={email || undefined} onDone={finish} onCancel={() => setChallenge(null)} onExpired={(e) => { setChallenge(null); pw.setError(e) }} />
  if (sent) return <MagicLinkSent to={sent} onAgain={() => setSent(null)} onBack={methods.password ? () => { setSent(null); setLinkMode(false) } : undefined} />
  // TES-537: which form to show depends on the server's methods: wait for them instead of flashing the password form.
  if (statusLoading) return <AuthLayout title="Sign in to Separe"><div className="space-y-5" aria-busy="true" aria-label="Loading"><Skeleton className="h-10" /><Skeleton className="h-10" /><Skeleton className="h-10" /></div></AuthLayout>
  const footer = status?.needsSetup ? <>No users yet? <Link className="rounded-sm text-foreground underline underline-offset-4" to="/setup">Run first-time setup</Link></> : undefined
  return (
    <AuthLayout title="Sign in to Separe" subtitle={methods.sso && ssoMode ? 'Enter your work email address. You continue at your organization\'s own sign-in.' : showLink ? 'Enter your email address and we\'ll send you a link that signs you in.' : undefined} footer={footer}>
      <div className="space-y-5">
        <SignedOutAlert />
        {methods.recovery && <RecoveryAlert recovery={methods.recovery} />}
        {methods.sso && ssoMode ? <SsoForm email={email} setEmail={setEmail} remember={remember} setRemember={setRemember} returnTo={next} unknown={ssoUnknown} setUnknown={setSsoUnknown} onBack={() => { setSsoMode(false); setSsoUnknown(null) }} />
          : showLink ? <MagicLinkForm sso={ssoButton} email={email} setEmail={setEmail} remember={remember} setRemember={setRemember} onSent={setSent} onBack={methods.password ? () => setLinkMode(false) : undefined} />
          : methods.password ? (
            <form className="space-y-5" onSubmit={pw.onSubmit} data-testid="password-form">
              <Field label="Email" name="email" type="email" autoComplete="username" required autoFocus placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
              <div className="space-y-2">
                <Label htmlFor="password">Password</Label>
                <PasswordInput ref={password} id="password" name="password" autoComplete="current-password" required className="h-10" aria-invalid={wrong || undefined} />
                {/* After the field, so the Tab order is email, password (and its show-password button), then this link. */}
                <div className="flex justify-end"><Link to="/forgot" className="rounded-sm text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">Forgot password?</Link></div>
              </div>
              <RememberMe checked={remember} onChange={setRemember} />
              <FormError error={wrong ? (pw.error as Error).message : pw.error} />{/* a wrong password is no fault to report: no code, no Details */}
              <Submit busy={pw.busy}>Sign in</Submit>
              {(methods.magicLink || ssoButton) && <Or />}
              {(methods.magicLink || ssoButton) && (
                <div className="space-y-2">
                  {ssoButton}
                  {methods.magicLink && <Button type="button" variant="outline" size="lg" className="w-full" onClick={() => { setLinkMode(true); pw.setError(null) }} data-testid="use-magic-link"><Mail />Email me a sign-in link</Button>}
                </div>
              )}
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
    navigate(isSafePath(to) && !noWayBack(to) ? to : '/', { replace: true })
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
  if (!ticket || code === 'magic_link_invalid' || code === 'magic_link_disabled') return (
    <LinkInvalid what="sign-in link" lifetime="15 minutes" reason={code === 'magic_link_disabled' ? 'Sign-in links are off on this server.' : undefined} footer={backToLogin} testId="magic-link-invalid">
      <Button asChild size="lg" className="w-full"><Link to={code === 'magic_link_disabled' ? '/login' : '/login?link=1'}>{code === 'magic_link_disabled' ? 'Sign in' : 'Ask for a new link'}</Link></Button>
    </LinkInvalid>
  )
  if (code === 'magic_link_other_browser') return (
    <AuthLayout title="Open the link where you asked for it" icon={<MonitorSmartphone />} subtitle="This sign-in link was asked for in another browser or on another device. It signs in only there." footer={backToLogin}>
      <div className="space-y-5 text-sm" data-testid="magic-link-other-browser">
        <p className="text-muted-foreground">Open the email in the browser where you asked for the link, or ask for a new link here. The link stays valid in the other browser until it expires.</p>
        <Button asChild size="lg" className="w-full"><Link to="/login?link=1">Ask for a new link in this browser</Link></Button>
      </div>
    </AuthLayout>
  )
  return (
    <AuthLayout title="Sign in to Separe" subtitle="You opened a sign-in link. Press the button to sign in in this browser." footer={backToLogin}>
      <div className="space-y-5">
        {me && <p className="text-sm text-muted-foreground">You are signed in as <span className="font-medium text-foreground break-all">{me.user.email}</span>. The link signs you in to the account it was sent to.</p>}
        <FormError error={error} />
        <Submit busy={busy} onClick={signIn} data-testid="magic-link-sign-in" autoFocus>Sign in</Submit>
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
      <Button asChild size="lg" className="w-full"><Link to="/login?link=1"><Mail />Email me a sign-in link</Link></Button>
    </AuthLayout>
  )
  if (sent) return (
    <AuthLayout title="Check your email" icon={<MailCheck />} footer={backToLogin}
      subtitle={<>If an account exists for <span className="font-medium text-foreground break-all">{sent}</span>, we sent a link to reset its password. The link works once and expires in an hour.</>}>
      <p className="text-sm text-muted-foreground" role="status">No email? Check your spam folder, or ask an administrator for a reset link.</p>
    </AuthLayout>
  )
  return (
    <AuthLayout title="Reset your password" subtitle="Enter your account email and we'll send you a reset link." footer={backToLogin}>
      <form className="space-y-5" onSubmit={onSubmit}>
        <Field label="Email" name="email" type="email" autoComplete="username" required autoFocus placeholder="you@example.com" />
        <FormError error={error} />
        <Submit busy={busy}>Send reset link</Submit>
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
    <AuthLayout title="Password changed" icon={<CheckCircle2 />} tone="success" subtitle="Your password was reset and all your sessions were signed out.">
      <div className="space-y-5 text-sm">
        {done.revoked && <p className="text-muted-foreground" data-testid="reset-agents-revoked">{done.revoked[0].toUpperCase()}{done.revoked.slice(1)}. Connect your agents again in Account › Connections.</p>}
        <Button asChild size="lg" className="w-full"><Link to="/login">Sign in</Link></Button>
      </div>
    </AuthLayout>
  )
  if (!ticket || check.data?.valid === false) return (
    <LinkInvalid what="password reset link" footer={backToLogin} testId="reset-link-invalid">
      <Button asChild size="lg" className="w-full"><Link to="/forgot">Ask for a new link</Link></Button>
    </LinkInvalid>
  )
  return (
    <AuthLayout title="Choose a new password" subtitle="Resetting your password signs out every session." footer={backToLogin}>
      {check.isLoading ? <div className="space-y-5" aria-busy="true" aria-label="Loading"><Skeleton className="h-10" /><Skeleton className="h-10" /><Skeleton className="h-10" /></div> : (
        <form className="space-y-5" onSubmit={onSubmit}>
          <Field label="New password" hint="(10+ characters)" name="password" type="password" minLength={10} autoComplete="new-password" required autoFocus />
          <Field label="Repeat password" name="password2" type="password" minLength={10} autoComplete="new-password" required />
          <FormError error={error} />
          <Submit busy={busy}>Set new password</Submit>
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
    <LinkInvalid what="invitation link" reason="The invitation link is incomplete or no longer exists." footer={backToLogin} testId="invite-invalid">
      <p className="text-muted-foreground">Ask the person who invited you to send a new invitation.</p>
    </LinkInvalid>
  )
  if (!inv) return <AuthLayout title="Loading invitation…"><div className="space-y-5" aria-busy="true" aria-label="Loading"><Skeleton className="h-5 w-3/4" /><Skeleton className="h-10" /><Skeleton className="h-10" /></div></AuthLayout>
  const where = inv.project ? <span className="font-medium text-foreground">{inv.project.name}</span> : BRAND.name
  // TES-830: the project's logo (its organization's without one) above "Join …"; the frame keeps the server's brand.
  const logo = <BrandLogo brand={inv.brand} alt={`${inv.brand?.name ?? inv.project?.name ?? inv.organization?.name ?? ''} logo`} className="h-9" />
  const subtitle = <>{inv.invitedBy ? <>{inv.invitedBy} invited you</> : 'You were invited'} to {where} as <span className="font-medium text-foreground">{inv.role}</span>.</>
  if (inv.status === 'accepted') return (
    <AuthLayout title="Invitation already accepted" icon={<CheckCircle2 />} subtitle={subtitle} footer={backToLogin}>
      <p className="text-sm text-muted-foreground">Sign in to open the project.</p>
    </AuthLayout>
  )
  if (inv.status !== 'pending') return (
    <LinkInvalid what="invitation link" reason={<>{subtitle} The invitation {inv.status === 'expired' ? 'has expired' : 'was revoked'}.</>} footer={backToLogin} testId="invite-invalid">
      <p className="text-muted-foreground">Ask the person who invited you to send a new invitation.</p>
    </LinkInvalid>
  )
  if (inv.accountExists) {
    const signedInAs = me?.user.email
    const matches = signedInAs?.toLowerCase() === inv.email.toLowerCase()
    return (
      <AuthLayout title={inv.project ? `Join ${inv.project.name}` : 'Accept invitation'} subtitle={subtitle} footer={backToLogin} logo={inv.brand?.logo || inv.brand?.logoDark ? logo : undefined}>
        <div className="space-y-5 text-sm">
          <p className="text-muted-foreground">This invitation is for <span className="font-medium text-foreground break-all">{inv.email}</span>, which already has an account.</p>
          {!signedInAs && <Button size="lg" className="w-full" onClick={() => { const back = `${loc.pathname}#ticket=${encodeURIComponent(ticket)}`; storage.set('returnTo', back); navigate('/login', { state: { from: back } }) }}><KeyRound />Sign in to accept</Button>}
          {signedInAs && !matches && <Alert variant="destructive"><TriangleAlert /><AlertTitle>Signed in as {signedInAs}</AlertTitle><AlertDescription>Sign out and sign in as {inv.email} to accept.</AlertDescription></Alert>}
          {matches && <form className="space-y-5" onSubmit={onSubmit}><FormError error={error} /><Submit busy={busy}>Accept and open {inv.project?.name ?? BRAND.name}</Submit></form>}
        </div>
      </AuthLayout>
    )
  }
  return (
    <AuthLayout title="Create your account" subtitle={subtitle} footer={backToLogin} logo={inv.brand?.logo || inv.brand?.logoDark ? logo : undefined}>
      <form className="space-y-5" onSubmit={onSubmit}>
        {/* Read-only, not disabled: password managers save the new password with this address. */}
        <Field label="Email" name="email-display" value={inv.email} readOnly autoComplete="username" className="bg-muted/50 text-muted-foreground" />
        <Field label="Your name" name="name" autoComplete="name" autoFocus />
        {passwordOn ? <>
          <Field label="Password" hint={linkOn ? '(optional, 10+ characters)' : '(10+ characters)'} name="password" type="password" minLength={10} autoComplete="new-password" required={!linkOn} />
          <Field label="Repeat password" name="password2" type="password" minLength={10} autoComplete="new-password" required={!linkOn} />
          {linkOn && <p className="text-xs text-muted-foreground" data-testid="invite-password-optional">Without a password you sign in with a link sent to {inv.email}.</p>}
        </> : <p className="text-sm text-muted-foreground" data-testid="invite-no-password">You sign in with a link sent to <span className="font-medium text-foreground break-all">{inv.email}</span>: no password needed.</p>}
        <RememberMe checked={remember} onChange={setRemember} />
        <FormError error={error} />
        <Submit busy={busy}>Create account and continue</Submit>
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
    <LinkInvalid what="email confirmation link" footer={backToLogin} testId="confirm-email-invalid">
      {state.error ? <FormError error={state.error} /> : null}
      <p className="text-muted-foreground">Change your email address again in Account › Profile to get a new link.</p>
    </LinkInvalid>
  )
  if (!state.ok) return <AuthLayout title="Confirming…"><Skeleton className="h-10" aria-busy="true" aria-label="Loading" /></AuthLayout>
  return (
    <AuthLayout title="Email address changed" icon={<CheckCircle2 />} tone="success" footer={backToLogin}
      subtitle={<>Your account now uses <span className="font-medium text-foreground break-all">{state.ok}</span>. Use it the next time you sign in.</>}>
      <Button asChild size="lg" className="w-full"><Link to="/">Continue</Link></Button>
    </AuthLayout>
  )
}
