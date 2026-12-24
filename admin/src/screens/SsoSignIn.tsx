// TES-582: /admin/sign-in/sso, where the server sends a browser that comes back from an organization's provider without
// a finished sign-in. The fragment says what is left to do:
//   error, ref, again, returnTo   the sign-in did not work: what the person can do, and the reference for their admin
//   link=<ticket>                 an account with this address exists: they sign in the way they did before, and connect it
//   challenge, returnTo           their own two-factor code
//   mail=<address>                a link was sent there: the provider does not say that the address is theirs
//   confirm=<ticket>              that link was opened
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { Building2, Link2, Loader2, MailCheck, TriangleAlert } from 'lucide-react'
import { ApiError, api } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { storage } from '@/lib/hooks'
import { SSO_PAGE, goToSso, isSsoStart, studioPath } from '@/lib/sso'
import { signedOutNotice } from '@/lib/session'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { AuthLayout, LinkInvalid } from '@/components/app/AuthFrame'
import { CopyButton } from '@/components/app/common'
import { FormError } from '@/components/project-setup/parts'
import { useStepUpRetry } from '@/components/identity/StepUp'
import { TwoFactorStep, backToLogin, useFinishSignIn } from '@/components/identity/SignInParts'

/** Read once, then out of the address bar: tickets and references do not belong in the history. */
const landed: Record<string, string> = (() => {
  if (!window.location.pathname.endsWith(SSO_PAGE) || !window.location.hash) return {}
  const o = Object.fromEntries(new URLSearchParams(window.location.hash.slice(1)))
  try { window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search) } catch { /* ignore */ }
  return o
})()

/** The ticket waits here while the person signs in the old way (a sign-in link may open in another tab). It works in this browser only, once, for ten minutes. */
const WAITING = 'ssoLink'
const waiting = {
  get: () => { const w = storage.get<{ ticket: string; at: number } | null>(WAITING, null); return w && Date.now() - w.at < 10 * 60_000 ? w.ticket : null },
  set: (ticket: string | null) => storage.set(WAITING, ticket ? { ticket, at: Date.now() } : null),
}

const ERRORS: Record<string, { title: string; text: string; again?: string; choose?: boolean }> = {
  expired: { title: 'That took too long', text: 'A sign-in has to be finished within ten minutes, and works once. Start again.', again: 'Start again' },
  cancelled: { title: 'Sign-in was cancelled', text: 'Your organization\'s sign-in was closed or refused before it finished.', again: 'Try again' },
  unavailable: { title: 'Your organization\'s sign-in does not answer', text: 'Try again in a few minutes. If it goes on, give your administrator the reference below.', again: 'Try again' },
  not_allowed: { title: 'You cannot sign in this way yet', text: 'Your organization knows you, but Separe does not let this account in. Ask an administrator of your organization to invite you and give them the reference below, or sign in with another work account.', again: 'Use another work account', choose: true },
  other_browser: { title: 'Finish where you started', text: 'This sign-in was started in another browser. Finish it there, or start again here.', again: 'Start again here' },
  rate_limited: { title: 'Too many attempts', text: 'There were many sign-ins from your network, or many links sent to you. If you got a link by email, use that one. Otherwise wait an hour, then try again.', again: 'Try again' },
  failed: { title: 'Sign-in did not work', text: 'Your organization\'s sign-in and Separe did not agree. Give your administrator the reference below: they see the reason in Single sign-on.', again: 'Try again' },
}

export function SsoSignInPage() {
  const [ticket, setTicket] = useState<string | null>(() => { if (landed.link) waiting.set(landed.link); return landed.link ?? (landed.error || landed.challenge || landed.mail || landed.confirm ? null : waiting.get()) })
  const [challenge, setChallenge] = useState<string | null>(landed.challenge ?? null)
  const [to, setTo] = useState(() => studioPath(landed.returnTo))
  const navigate = useNavigate()
  const finish = useFinishSignIn()
  const { me, loading } = useAuth()
  const leave = (path = to) => { signedOutNotice.clear(); storage.set('returnTo', '/'); navigate(path, { replace: true }) }
  const nothing = !landed.error && !challenge && !ticket && !landed.mail && !landed.confirm
  useEffect(() => { if (nothing && !loading) navigate(me ? '/' : '/login', { replace: true }) }, [nothing, loading, me])

  if (challenge) return <TwoFactorStep challenge={challenge} onDone={async (r) => { await finish(r); leave() }} onCancel={() => navigate('/login', { replace: true })} onExpired={() => { setChallenge(null); navigate('/login?sso=1', { replace: true }) }} />
  if (ticket) return <Connect ticket={ticket} onDone={(r) => { waiting.set(null); setTicket(null); const path = studioPath(r.returnTo); if (r.challenge) { setTo(path); setChallenge(r.challenge) } else void finish(r as { csrfToken: string }).then(() => leave(path)) }} onGone={() => waiting.set(null)} />
  if (landed.confirm) return <ConfirmAddress ticket={landed.confirm} onDone={(r) => void finish(r as { csrfToken: string }).then(() => leave(studioPath(r.returnTo)))} />
  if (landed.mail) return <MailSent address={landed.mail} />
  if (nothing) return null
  const e = ERRORS[landed.error] ?? ERRORS.failed
  return (
    <AuthLayout title={e.title} icon={<TriangleAlert />} tone="warning" subtitle={e.text} footer={me ? undefined : backToLogin}>
      <div className="space-y-5 text-sm" data-testid="sso-error" data-code={landed.error}>
        {landed.ref && (
          <div className="flex items-center justify-between gap-3 rounded-lg border bg-muted/40 px-3 py-2">
            <div className="min-w-0"><div className="text-xs text-muted-foreground">Reference</div><code className="font-mono text-sm" data-testid="sso-reference">{landed.ref}</code></div>
            <CopyButton text={landed.ref} ariaLabel="Copy the reference" variant="ghost" />
          </div>
        )}
        <div className="space-y-2">
          {isSsoStart(landed.again) && <Button size="lg" className="w-full" autoFocus onClick={() => goToSso(landed.again!, { returnTo: to, choose: e.choose })} data-testid="sso-again"><Building2 />{e.again}</Button>}
          {me && <Button size="lg" variant="outline" className="w-full" onClick={() => leave('/')}>Go to the Studio</Button>}
        </div>
      </div>
    </AuthLayout>
  )
}

/** The provider does not say that the address is the person's, so a link went there. */
function MailSent({ address }: { address: string }) {
  // The link opened in this very tab changes the fragment only, and that is read when the page loads.
  useEffect(() => { const again = () => window.location.reload(); window.addEventListener('hashchange', again); return () => window.removeEventListener('hashchange', again) }, [])
  return (
    <AuthLayout title="Check your email" icon={<MailCheck />} subtitle={<>We sent a link to <span className="font-medium break-all text-foreground">{address}</span>. Open it to finish your sign-in.</>} footer={backToLogin}>
      <div className="space-y-2 text-sm text-muted-foreground" data-testid="sso-mail-sent">
        <p>Open it in this browser within 15 minutes. You are asked only this once.</p>
        <p>Nothing there? Look in the spam folder, or start again to get another link.</p>
      </div>
    </AuthLayout>
  )
}

/** The link in the mail. Nothing happens until the person presses the button, so a mail scanner that opens it uses nothing up. */
function ConfirmAddress({ ticket, onDone }: { ticket: string; onDone: (r: Connected) => void }) {
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  if (error instanceof ApiError && error.code === 'sso_link_invalid') return (
    <LinkInvalid what="link" reason="It has expired or was used already, or this is not the browser where you signed in. Open it there, or start again here." footer={backToLogin} testId="sso-link-invalid">
      <Button size="lg" className="w-full" onClick={() => navigate('/login?sso=1')}>Start again</Button>
    </LinkInvalid>
  )
  const go = async () => {
    setBusy(true); setError(null)
    try { onDone(await api<Connected>('/v1/auth/sso/confirm', { body: { ticket } })) } catch (e) { setError(e); setBusy(false) }
  }
  return (
    <AuthLayout title="Confirm your email address" icon={<MailCheck />} subtitle="Then your first sign-in with single sign-on is finished. Next time you get in at once." footer={backToLogin}>
      <div className="space-y-5 text-sm" data-testid="sso-confirm">
        <FormError error={error} />
        <Button size="lg" className="w-full" autoFocus disabled={busy} aria-busy={busy || undefined} onClick={() => void go()} data-testid="sso-confirm-button">{busy && <Loader2 className="animate-spin" />}Confirm and continue</Button>
      </div>
    </AuthLayout>
  )
}

interface Check { organization: { id: string; name: string }; email: string; account: string; expiresAt: string; state: 'sign_in' | 'other_account' | 'confirm' | 'confirm_step_up' }
interface Connected { returnTo: string | null; csrfToken?: string; challenge?: string }

/** An account with this address exists: only the person who can open it the old way may connect it to the provider. */
function Connect({ ticket, onDone, onGone }: { ticket: string; onDone: (r: Connected) => void; onGone: () => void }) {
  const { me, loading, logout } = useAuth()
  const navigate = useNavigate()
  const stepUp = useStepUpRetry()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const q = useQuery({ queryKey: ['sso-link', ticket, me?.user.id ?? null], queryFn: () => api<Check>('/v1/auth/sso/link/check', { body: { ticket } }), enabled: !loading, retry: false, staleTime: 0 })
  const gone = [q.error, error].some((e) => e instanceof ApiError && e.code === 'sso_link_invalid')
  useEffect(() => { if (gone) onGone() }, [gone])
  if (gone) return (
    <LinkInvalid what="confirmation" reason="This confirmation has expired or was used already. It lasts ten minutes and works in the browser that started it." footer={backToLogin} testId="sso-link-invalid">
      <Button size="lg" className="w-full" onClick={() => navigate(me ? '/' : '/login?sso=1')}>{me ? 'Go to the Studio' : 'Start again'}</Button>
    </LinkInvalid>
  )
  if (q.error) return <AuthLayout title="Connect your account" footer={backToLogin}><div className="space-y-4"><FormError error={q.error} /><Button size="lg" variant="outline" className="w-full" onClick={() => void q.refetch()}>Try again</Button></div></AuthLayout>
  if (!q.data) return <AuthLayout title="Connect your account"><div className="space-y-4" aria-busy="true" aria-label="Loading"><Skeleton className="h-10" /><Skeleton className="h-10" /></div></AuthLayout>
  const { organization, account, state } = q.data
  // Back to this page after the sign-in; a session of another account, or one made by a provider, ends first.
  const signIn = async () => { setBusy(true); if (me) await logout(); storage.set('returnTo', SSO_PAGE); navigate('/login', { state: { from: SSO_PAGE } }) }
  const connect = async () => {
    setBusy(true); setError(null)
    try {
      const r = await stepUp.run({ action: 'sso', always: true, title: 'Connect your account?', confirmLabel: 'Connect', description: `Afterwards ${account} also opens with the single sign-on of ${organization.name}.` },
        (proof) => api<Connected>('/v1/auth/sso/link', { body: { ticket, ...proof } }))
      if (r) onDone(r)
    } catch (e) { setError(e) } finally { setBusy(false) }
  }
  const name = <span className="font-medium break-all text-foreground">{account}</span>
  const confirms = state === 'confirm' || state === 'confirm_step_up'
  return (
    <AuthLayout title={confirms ? `Connect your account with ${organization.name}` : 'You already have an account here'} icon={<Link2 />}
      subtitle={confirms ? <>From now on {name} also opens with the single sign-on of {organization.name}.</>
        : <>Sign in to {name} once the way you did before. Then it is connected, and next time single sign-on is enough.</>}
      footer={<button type="button" className="rounded-sm underline-offset-4 hover:text-foreground hover:underline" onClick={() => { onGone(); navigate(me ? '/' : '/login', { replace: true }) }}>Not now</button>}>
      <div className="space-y-5 text-sm" data-testid="sso-connect" data-state={state}>
        {state === 'other_account' && me && <p className="text-muted-foreground">You are signed in as <span className="font-medium break-all text-foreground">{me.user.email}</span>. Continue to sign out and use the other account.</p>}
        {confirms && <p className="text-muted-foreground">Nothing else changes: your roles, projects and password stay. You can disconnect it in Account › Security.</p>}
        <FormError error={error} />
        <Button size="lg" className="w-full" autoFocus disabled={busy} aria-busy={busy || undefined} onClick={() => void (confirms ? connect() : signIn())} data-testid={confirms ? 'sso-connect-confirm' : 'sso-connect-sign-in'}>
          {busy && <Loader2 className="animate-spin" />}{confirms ? 'Connect and continue' : 'Sign in and connect'}
        </Button>
      </div>
      {stepUp.dialog}
    </AuthLayout>
  )
}
