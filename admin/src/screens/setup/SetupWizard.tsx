// WS-O, TES-396 (0.42), TES-517 (B15): the Studio's first-run wizard asks only for what cannot wait, in three steps.
//   1 setup token (POST /v1/auth/setup/check)   2 account (POST /v1/auth/setup { wizard: true }: the first instance admin)
//   3 site address (check, then change; or keep the current one)
// Then the wizard is finished (PATCH /v1/instance/setup { completed: true }) and the person lands on the dashboard,
// where the Getting started checklist lists the rest: email, the first project and backups (they were steps 4 to 6,
// with a summary as step 7). Step 3 is resumable: signing in opens the wizard again until it is finished
// (GET /v1/auth/me: setupWizard), also on the new address after a change. The token is kept in memory only.
// Guide: docs/self-hosting/install-and-configure.md#the-studio-setup-wizard.
import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { Link, Navigate, useNavigate } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, ArrowLeft, ArrowRight, CheckCircle2, ChevronRight, ExternalLink, Globe, KeyRound, Loader2, ShieldCheck, UserRound } from 'lucide-react'
import { api, setCsrf, ApiError } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { passwordScore } from '@/lib/password'
import { siteAddressApi, setupApi, setupKey, toOrigin, useSetupStatus, useSiteAddress, type SiteAddressCheck } from '@/lib/siteAddress'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Progress } from '@/components/ui/progress'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Checkbox } from '@/components/ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { AuthCard, AuthFrame } from '@/components/app/AuthFrame' // TES-804: the sign-in family's frame
import { PasswordInput } from '@/components/app/PasswordInput' // TES-805
import { ErrorState } from '@/components/app/common'
import { FullPageLoading } from '@/components/app/StateScreen' // TES-809
import { cn } from '@/lib/utils'
import { withCode } from '@/components/app/code-text'
import { FormError, StepFooter as Footer, useBusy } from '@/components/project-setup/parts'
import { CheckResult, DnsRecords } from '@/screens/instance/SiteAddressParts'

type Step = 'token' | 'account' | 'site'
const ORDER: Step[] = ['token', 'account', 'site']
const TITLES: Record<Step, string> = { token: 'Setup token', account: 'Your account', site: 'Site address' }

/** TES-758: `setup.hint` says where this server's token is (the .env file, the environment or the log), with commands in backticks. */
interface Status { needsSetup: boolean; email?: { transport: string; delivers: boolean }; setup?: { tokenSource: 'env' | 'file' | 'log'; runsIn: 'docker' | 'systemd' | 'other'; hint: string } }

export function SetupWizard() {
  const { me, loading, status, refresh } = useAuth() as ReturnType<typeof useAuth> & { status?: Status }
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [step, setStep] = useState<Step | null>(null)
  const [token, setToken] = useState('')
  const [closing, setClosing] = useState(false)
  const admin = !!me?.user.isInstanceAdmin
  const wizard = useSetupStatus(admin && !status?.needsSetup)

  /** The wizard is over: the dashboard's Getting started checklist takes it from here. */
  const finish = async () => {
    setClosing(true)
    try { qc.setQueryData(setupKey, await setupApi.update({ completed: true })); await refresh() } finally { navigate('/', { replace: true }) }
  }
  // Where to start: the token while there is no admin; afterwards the site address, unless it is answered already
  // (the address was changed and the person signed in on the new one): then the wizard only has to be closed.
  const resumed = !step && !loading && !!status && !status.needsSetup && !!wizard.data?.active
  const answered = resumed && wizard.data!.steps.every((s) => s.status !== 'todo')
  useEffect(() => {
    if (step || loading || !status) return
    if (status.needsSetup) setStep('token')
    else if (resumed && !answered) setStep('site')
    else if (answered && !closing) void finish()
  }, [step, loading, status, resumed, answered])

  const spinner = <FullPageLoading inline={false} label="Loading the setup" /> // TES-809: the shared loading (the faded mark)
  if (loading || !status || closing || answered || (admin && !status.needsSetup && wizard.isLoading)) return spinner
  if (!status.needsSetup && !step) {
    if (!me) return <AlreadySetUp />
    if (wizard.error) return <Shell><ErrorState error={wizard.error} onRetry={() => wizard.refetch()} /></Shell>
    if (!wizard.data?.active) return <Navigate to="/" replace />
  }
  if (!step) return null
  const go = (s: Step) => { setStep(s); window.scrollTo({ top: 0 }) }

  return (
    <Shell>
      <Card step={step}>
        {step === 'token' && <TokenStep status={status} onDone={(t) => { setToken(t); go('account') }} />}
        {step === 'account' && <AccountStep token={token} onBack={() => go('token')} onDone={() => go('site')} />}
        {step === 'site' && <SiteStep onNext={finish} />}
      </Card>
    </Shell>
  )
}

// ------------------------------------------------------------------------------------------------ frame

function Shell({ children }: { children: ReactNode }) {
  return <AuthFrame width="md">{children}</AuthFrame>
}

function Card({ step, children }: { step?: Step; children: ReactNode }) {
  const n = step ? ORDER.indexOf(step) + 1 : 0
  return (
    <AuthCard data-testid={step ? `wizard-step-${step}` : undefined}>
      {step && (
        <div className="border-b px-6 py-5 sm:px-8">
          <div className="flex items-center justify-between gap-3">
            <p className="text-xs font-medium text-muted-foreground">Step {n} of {ORDER.length}</p>
            <ol className="hidden items-center gap-1 sm:flex" aria-label="Setup steps">
              {ORDER.map((s, i) => <li key={s} aria-current={s === step ? 'step' : undefined} title={TITLES[s]} className={cn('h-1.5 w-6 rounded-full', i < n - 1 ? 'bg-primary/60' : s === step ? 'bg-primary' : 'bg-muted')}><span className="sr-only">{TITLES[s]}</span></li>)}
            </ol>
          </div>
          <Progress value={(n / ORDER.length) * 100} className="mt-2 h-1 sm:hidden" aria-label={`Step ${n} of ${ORDER.length}`} />
          <h1 className="mt-1.5 text-xl leading-snug font-semibold tracking-tight">{TITLES[step]}</h1>
        </div>
      )}
      <div className="px-6 py-6 sm:px-8">{children}</div>
    </AuthCard>
  )
}

function AlreadySetUp() {
  return (
    <Shell>
      <AuthCard className="p-6 text-sm sm:p-8">
        <h1 className="text-xl leading-snug font-semibold tracking-tight">This instance is set up</h1>
        <p className="mt-1.5 text-muted-foreground">An administrator exists already. Sign in, or ask an administrator for an invitation.</p>
        <Button asChild size="lg" className="mt-6"><Link to="/login">Go to sign in</Link></Button>
      </AuthCard>
    </Shell>
  )
}

/** Answers the site step on the server (kept, or set in the environment), then the wizard finishes. */
function useStepActions(onNext: () => void | Promise<void>) {
  const qc = useQueryClient()
  const { busy, error, run } = useBusy()
  const mark = (status: 'done' | 'skipped') => run(async () => {
    qc.setQueryData(setupKey, await setupApi.update({ steps: { site: status } }))
    await onNext()
  })
  return { busy, error, mark }
}

// ------------------------------------------------------------------------------------------------ 1 token

function TokenStep({ status, onDone }: { status: Status; onDone: (token: string) => void }) {
  const { busy, error, run } = useBusy()
  const [value, setValue] = useState('')
  const hint = status.setup?.hint
  const submit = (e: FormEvent) => {
    e.preventDefault()
    const t = value.trim()
    run(async () => { await api('/v1/auth/setup/check', { method: 'POST', body: { setupToken: t } }); onDone(t) })
  }
  return (
    <form className="space-y-5" onSubmit={submit}>
      <p className="text-sm text-muted-foreground">This server has no administrator yet. The setup token proves you installed it.</p>
      <div className="space-y-2">
        <Label htmlFor="setupToken">Setup token</Label>
        <Input id="setupToken" name="setupToken" required autoFocus autoComplete="off" spellCheck={false} className="font-mono" placeholder="Paste the one-time token" value={value} onChange={(e) => setValue(e.target.value)} />
        {hint && <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]" data-testid="setup-token-hint">{withCode(hint, 'font-mono')}</p>}
      </div>
      {error instanceof ApiError && error.code === 'invalid_setup_token'
        ? <Alert variant="destructive"><AlertTriangle /><AlertTitle>Wrong setup token</AlertTitle><AlertDescription className="[overflow-wrap:anywhere]">{hint ? withCode(`Copy it again. ${hint}`, 'font-mono') : 'Copy it again from where the server shows it.'}</AlertDescription></Alert>
        : <FormError error={error} />}
      <Footer>
        <Button disabled={busy || !value.trim()} className="sm:min-w-36" data-testid="token-continue">{busy ? <Loader2 className="animate-spin" /> : <KeyRound />}Continue</Button>
      </Footer>
    </form>
  )
}

// ------------------------------------------------------------------------------------------------ 2 account

function PasswordMeter({ value, context }: { value: string; context: string[] }) {
  const s = passwordScore(value, context)
  if (!value) return <p className="text-xs text-muted-foreground">At least 10 characters. A passphrase of four random words works well.</p>
  const colors = ['bg-destructive', 'bg-destructive', 'bg-amber-500', 'bg-emerald-500', 'bg-emerald-600']
  return (
    <div className="space-y-1.5" aria-live="polite">
      <div className="flex gap-1" aria-hidden>{[0, 1, 2, 3].map((i) => <span key={i} className={cn('h-1.5 flex-1 rounded-full bg-muted', i < Math.max(1, s.score) && colors[s.score])} />)}</div>
      <p className="text-xs"><span className="font-medium">{s.label}</span>{s.tips[0] && <span className="text-muted-foreground"> · {s.tips[0]}</span>}</p>
    </div>
  )
}

function AccountStep({ token, onBack, onDone }: { token: string; onBack: () => void; onDone: () => void }) {
  const { refresh } = useAuth()
  const qc = useQueryClient()
  const { busy, error, run } = useBusy()
  const [email, setEmail] = useState('')
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const weak = password.length > 0 && passwordScore(password, [email, name]).score < 2
  const submit = (e: FormEvent) => {
    e.preventDefault()
    run(async () => {
      const r = await api<{ csrfToken: string }>('/v1/auth/setup', { method: 'POST', body: { setupToken: token, email, password, name, wizard: true } })
      setCsrf(r.csrfToken)
      await refresh()
      qc.invalidateQueries({ queryKey: ['auth-status'] })
      onDone()
    })
  }
  return (
    <form className="space-y-5" onSubmit={submit}>
      <p className="text-sm text-muted-foreground">The first administrator of this server. You can invite everyone else later.</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2"><Label htmlFor="name">Your name</Label><Input id="name" name="name" autoComplete="name" autoFocus value={name} onChange={(e) => setName(e.target.value)} /></div>
        <div className="space-y-2"><Label htmlFor="email">Email</Label><Input id="email" name="email" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} /></div>
      </div>
      <div className="space-y-2">
        <Label htmlFor="password">Password</Label>
        <PasswordInput id="password" name="password" minLength={10} autoComplete="new-password" required value={password} onChange={(e) => setPassword(e.target.value)} aria-describedby="password-meter" aria-invalid={weak || undefined} />
        <div id="password-meter"><PasswordMeter value={password} context={[email, name]} /></div>
      </div>
      <FormError error={error instanceof ApiError && error.code === 'invalid_setup_token' ? new ApiError(403, { code: error.code, message: 'The setup token no longer works', hint: 'Go back and enter it again' }) : error} />
      <Footer leading={<Button type="button" variant="ghost" onClick={onBack}><ArrowLeft />Back</Button>}>
        <Button disabled={busy || weak || password.length < 10 || !email} className="sm:min-w-44">{busy ? <Loader2 className="animate-spin" /> : <UserRound />}Create my account</Button>
      </Footer>
      <p className="text-xs text-muted-foreground"><ShieldCheck className="mr-1 inline size-3.5 align-[-2px]" />Turn on two-factor authentication any time under Account.</p>
    </form>
  )
}

// ------------------------------------------------------------------------------------------------ 3 site address

function SiteStep({ onNext }: { onNext: () => void | Promise<void> }) {
  const site = useSiteAddress()
  const actions = useStepActions(onNext)
  const [address, setAddress] = useState('')
  const [check, setCheck] = useState<SiteAddressCheck | null>(null)
  const [moved, setMoved] = useState<{ to: string; handoff: string | null } | null>(null)
  const { busy, error, run } = useBusy()
  const [phase, setPhase] = useState<'check' | 'change' | null>(null)
  // TES-440: the same skip options as Server admin › Site address, offered once a check has run (a proxy in front may not pass
  // the check path, or holds the certificate itself).
  const [skipChecks, setSkipChecks] = useState(false)
  const [skipCertificate, setSkipCertificate] = useState(false)
  const [proxyOpen, setProxyOpen] = useState(false)
  const target = toOrigin(address)
  const host = (() => { try { return new URL(target).hostname } catch { return '' } })()
  const v = site.data
  if (site.error) return <ErrorState error={site.error} onRetry={() => site.refetch()} />
  if (!v) return <div className="space-y-3" aria-busy="true"><Skeleton className="h-6 w-2/3" /><Skeleton className="h-24" /></div>

  if (moved) return (
    <div className="space-y-4" data-testid="site-moved">
      <Alert><CheckCircle2 className="text-emerald-600 dark:text-emerald-400" /><AlertTitle>This server is now at {moved.to}</AlertTitle>
        <AlertDescription>{moved.handoff
          ? 'Open the new address within 10 minutes: you stay signed in there and land on the dashboard. Getting started lists what is left.'
          : 'Open the new address and sign in again: you land on the dashboard, where Getting started lists what is left.'}</AlertDescription></Alert>
      <Footer><Button asChild className="sm:min-w-44"><a href={moved.handoff ?? `${moved.to}/admin/`} data-testid="site-open-new"><ExternalLink />Open {moved.to}</a></Button></Footer>
    </div>
  )

  const doCheck = (e?: FormEvent) => {
    e?.preventDefault(); setPhase('check')
    run(async () => { const c = await siteAddressApi.check(target); setCheck(c); setSkipChecks(false); setSkipCertificate(!!c.tlsByProxy); setProxyOpen(!!c.tlsByProxy) })
  }
  const doChange = () => {
    setPhase('change')
    run(async () => { const r = await siteAddressApi.change(target, { skipChecks, skipCertificate }); setMoved({ to: r.to, handoff: r.handoff?.url ?? null }) })
  }
  return (
    <div className="space-y-5">
      <p className="text-sm text-muted-foreground">This server answers at <a className="font-mono font-medium text-foreground underline-offset-4 hover:underline break-all" href={`${v.url}/admin/`}>{v.url}</a>. Give it its domain now, or keep this address and add the domain later in Server admin › Site address. Email, your first project and backups come next, as a checklist on the dashboard.</p>
      {v.locked ? (
        <Alert data-testid="site-locked"><ShieldCheck /><AlertTitle>Set in the server's environment</AlertTitle><AlertDescription>{v.lockHint}.</AlertDescription></Alert>
      ) : (
        <form className="space-y-4" onSubmit={doCheck}>
          <div className="space-y-2">
            <Label htmlFor="wizard-domain">Domain</Label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input id="wizard-domain" autoFocus value={address} onChange={(e) => { setAddress(e.target.value); setCheck(null) }} placeholder="cms.example.com" autoComplete="off" spellCheck={false} className="font-mono sm:flex-1" />
              <Button type="submit" variant="outline" disabled={!host || busy} data-testid="wizard-site-check">{busy && phase === 'check' ? <Loader2 className="animate-spin" /> : <Globe />}Check</Button>
            </div>
          </div>
          {host && !/^[\d.]+$/.test(host) && <DnsRecords host={host} ips={v.serverIps} />}
          {check && <CheckResult check={check} />}
          {check && (
            // TES-825: the proxy options stay folded away unless the check saw a proxy holding the certificate.
            <Collapsible open={proxyOpen} onOpenChange={setProxyOpen}>
              <CollapsibleTrigger asChild>
                <Button type="button" variant="ghost" size="sm" className="-ml-2 text-muted-foreground" data-testid="wizard-proxy-toggle">
                  <ChevronRight className={cn('transition-transform', proxyOpen && 'rotate-90')} />Behind a proxy?
                </Button>
              </CollapsibleTrigger>
              <CollapsibleContent>
            <div className="mt-2 space-y-3 rounded-lg border p-3 text-sm" data-testid="wizard-site-options">
              <label className="flex items-start gap-2"><Checkbox checked={skipChecks} onCheckedChange={(c) => setSkipChecks(c === true)} disabled={check.ok} className="mt-0.5" data-testid="wizard-skip-checks" /><span>Skip the checks <span className="block text-xs text-muted-foreground">Only when a proxy in front cannot pass /.well-known/separe-check/ to Separe and you know the domain reaches this server.</span></span></label>
              <label className="flex items-start gap-2"><Checkbox checked={skipCertificate} onCheckedChange={(c) => setSkipCertificate(c === true)} className="mt-0.5" data-testid="wizard-skip-certificate" /><span>Skip the certificate <span className="block text-xs text-muted-foreground">When TLS ends at a proxy in front (Coolify, Dokploy, a load balancer), which has the certificate for this domain.</span></span></label>
            </div>
              </CollapsibleContent>
            </Collapsible>
          )}
          {busy && phase === 'change' && <p className="flex items-center gap-2 text-sm text-muted-foreground" aria-live="polite"><Loader2 className="size-4 animate-spin" />{skipCertificate ? `Switching to ${host}.` : `Getting the certificate for ${host}. This takes up to a minute.`}</p>}
          <FormError error={error ?? actions.error} />
        </form>
      )}
      <Footer leading={!v.locked && <Button type="button" variant="ghost" onClick={() => actions.mark('skipped')} disabled={actions.busy || busy} data-testid="wizard-skip">{actions.busy ? <Loader2 className="animate-spin" /> : null}Keep the current address</Button>}>
        {v.locked
          ? <Button onClick={() => actions.mark('done')} disabled={actions.busy} className="sm:min-w-36" data-testid="wizard-finish">{actions.busy ? <Loader2 className="animate-spin" /> : <CheckCircle2 />}Finish setup</Button>
          : <Button onClick={doChange} disabled={!check || (!check.ok && !skipChecks) || busy || actions.busy} className="sm:min-w-44" data-testid="wizard-site-use">{busy && phase === 'change' ? <Loader2 className="animate-spin" /> : <ArrowRight />}Use this domain</Button>}
      </Footer>
    </div>
  )
}
