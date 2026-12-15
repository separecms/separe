// TES-835: what a person sees while a policy requires two-factor authentication (GET /v1/auth/me › twoFactorPolicy).
//   TwoFactorNotice          the top bar's mount: during the grace period a one-line notice with the days left
//                            (dismissable for this session) and, after sign-in, the prompt "Set up two-factor
//                            authentication" with Set up now and Remind me tomorrow (snoozed for a day on the server).
//   TwoFactorRequiredScreen  after the deadline: the setup in the sign-in frame and nothing else (RequireAuth renders it
//                            instead of every screen); Sign out stays in reach. The server refuses every other request
//                            of the session (403 two_factor_setup_required).
//   AgentCredentialsNotice   TES-846: on the screens that make agent credentials (Account › Connections, Connect an
//                            agent, the consent screen): no new personal agent tokens or app connections until the
//                            person sets it up (the server answers 403 two_factor_required), with Set up now in place.
//                            useAgentCredentialsBlocked() is the same question for a screen's own state.
// All three read the same way: who requires it (in bold), then the deadline row (the date and the days left in bold).
import { useState } from 'react'
import { Link, useLocation } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { CalendarClock, KeyRound, Loader2, LogOut, ShieldAlert, X } from 'lucide-react'
import { useAuth } from '@/lib/auth'
import { cn } from '@/lib/utils'
import { TONE_CLASS, TONE_TEXT } from '@/lib/tone'
import { useWelcomeState, welcomeStore, welcomeSwitchedOff } from '@/lib/welcome-state'
import { toastError } from '@/lib/toast'
import { daysText, deadlineDate, twoFactorApi, type TwoFactorRequirement } from '@/lib/two-factor'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { AuthCard, AuthFrame } from '@/components/app/AuthFrame'
import { TwoFactorSetupDialog, TwoFactorSetupFlow } from './TwoFactorSetup'

/** Dismissed for this browser session (the notice comes back in a new session, the prompt follows the server). */
const DISMISSED = 'separe.twoFactorNotice.dismissed'
const dismissed = () => { try { return sessionStorage.getItem(DISMISSED) === '1' } catch { return false } }

const DAY = 86_400_000
/** Under two days left (a started day counts as one): the deadline row turns to a warning. */
const urgent = (r: TwoFactorRequirement) => r.state === 'grace' && r.daysLeft !== null && r.daysLeft <= 2
/** "Remind me tomorrow" would snooze past the deadline. */
const lastDay = (r: TwoFactorRequirement) => !!r.deadline && Date.parse(r.deadline) - Date.now() <= DAY

/** "Demo site requires two-factor authentication for your account." with the name of who requires it in bold. */
export function PolicyLead({ r, className }: { r: TwoFactorRequirement; className?: string }) {
  const s = r.sources[0]
  const who = !s ? 'A policy' : s.level === 'instance' ? 'This server' : s.name
  const what = s?.level === 'organization' ? ' (organization)' : s?.level === 'project' ? ' (project)' : ''
  return <p className={className} data-testid="two-factor-lead"><strong className="font-semibold text-foreground">{who}</strong>{what && <span className="text-muted-foreground">{what}</span>} requires two-factor authentication for your account.</p>
}

/** The deadline: muted during the grace period, a warning under two days, an error once it has passed. */
export function DeadlineRow({ r, className }: { r: TwoFactorRequirement; className?: string }) {
  const overdue = r.state === 'overdue'
  const warn = urgent(r)
  return (
    <div role="note" data-testid="two-factor-deadline" data-tone={overdue ? 'bad' : warn ? 'warn' : 'muted'}
      className={cn('flex items-start gap-2.5 rounded-lg border px-3 py-2.5 text-sm',
        overdue ? 'border-destructive/40 bg-destructive/5' : warn ? TONE_CLASS.warn : 'bg-muted/50', className)}>
      <CalendarClock className={cn('mt-0.5 size-4 shrink-0', overdue ? 'text-destructive' : warn ? TONE_TEXT.warn : 'text-muted-foreground')} aria-hidden />
      {overdue ? (
        <p><strong className="font-semibold">The deadline was {deadlineDate(r.deadline)}.</strong> Set it up now to continue.</p>
      ) : (
        <p><strong className="font-semibold">Set it up by {deadlineDate(r.deadline)}</strong> — <strong className={cn('font-semibold', warn && TONE_TEXT.warn)}>{daysText(r.daysLeft)}</strong>.
          <span className="text-muted-foreground"> After that, signing in goes straight to the setup.</span></p>
      )}
    </div>
  )
}

const STEPS = ['Scan a QR code with an authenticator app (1Password, Google Authenticator, Authy, Bitwarden).', 'Enter the 6-digit code the app shows.', 'Save your recovery codes.']

/** How it works, in three steps. */
export function SetupSteps({ className }: { className?: string }) {
  return (
    <div className={cn('space-y-2', className)}>
      <h3 className="text-sm font-medium">How it works</h3>
      <ol className="space-y-1.5 text-sm" data-testid="two-factor-steps">
        {STEPS.map((s, i) => (
          <li key={s} className="flex gap-2.5">
            <span className="flex size-5 shrink-0 items-center justify-center rounded-full border bg-background text-xs font-medium tabular-nums text-muted-foreground" aria-hidden>{i + 1}</span>
            <span className="min-w-0">{s}</span>
          </li>
        ))}
      </ol>
      <p className="text-xs text-muted-foreground">Takes about a minute.</p>
    </div>
  )
}

/** The top bar's mount (project and instance shells). Renders nothing unless a policy asks the person to set it up. */
export function TwoFactorNotice() {
  const { me, refresh } = useAuth()
  const qc = useQueryClient()
  const r = me?.twoFactorPolicy
  const [hidden, setHidden] = useState(dismissed)
  const [closed, setClosed] = useState(false) // the prompt, closed for this page view
  const [setup, setSetup] = useState(false)
  const [busy, setBusy] = useState(false)
  // The prompt waits for the welcome and the tour of a first visit to a project (one dialog at a time). The end-to-end
  // specs' switch that keeps the welcome away keeps the prompt away too (two-factor-policy.spec.ts turns it off).
  const inProject = useLocation().pathname.startsWith('/p/')
  const w = welcomeStore.use()
  const quiet = welcomeSwitchedOff()
  const wq = useWelcomeState(inProject && !quiet && !!r?.prompt && !me?.seeAs)
  const waiting = quiet || !!w.dialog || w.tour || (inProject && (wq.isLoading || !!wq.data?.due))
  if (!r || r.state !== 'grace' || me?.seeAs) return null
  const later = async () => {
    setBusy(true)
    try { const next = await twoFactorApi.remindLater(); qc.setQueryData(['me'], { ...me, twoFactorPolicy: next }); setClosed(true) } catch (e) { toastError(e); void refresh() } finally { setBusy(false) }
  }
  const warn = urgent(r)
  const promptOpen = r.prompt && !closed && !setup && !waiting
  return (
    <>
      {!hidden && (
        <span data-testid="two-factor-notice" data-tone={warn ? 'warn' : 'muted'}
          className={cn('hidden shrink-0 items-center rounded-md border md:inline-flex', warn ? 'border-amber-500/50 bg-amber-500/15 text-amber-900 dark:text-amber-200' : 'border-amber-500/30 bg-amber-500/5 text-foreground')}>
          <Tooltip><TooltipTrigger asChild>
            <Link to="/account/security" className="inline-flex h-7 items-center gap-1.5 rounded-l-md px-2 text-xs outline-none hover:bg-amber-500/10 focus-visible:ring-2 focus-visible:ring-ring/50">
              <ShieldAlert className={cn('size-3.5', TONE_TEXT.warn)} aria-hidden />Set up two-factor authentication:<strong className="font-semibold">{daysText(r.daysLeft)}</strong>
            </Link>
          </TooltipTrigger><TooltipContent className="max-w-80 space-y-1 text-left">
            <PolicyLead r={r} />
            <p><strong className="font-semibold">Set it up by {deadlineDate(r.deadline)}.</strong> After that, signing in goes straight to the setup.</p>
          </TooltipContent></Tooltip>
          <button type="button" className="inline-flex size-7 items-center justify-center rounded-r-md outline-none hover:bg-amber-500/10 focus-visible:ring-2 focus-visible:ring-ring/50" aria-label="Hide this notice for this session"
            onClick={() => { try { sessionStorage.setItem(DISMISSED, '1') } catch { /* private mode */ } setHidden(true) }}><X className="size-3.5" /></button>
        </span>
      )}
      <Dialog open={promptOpen} onOpenChange={(o) => { if (!o) setClosed(true) }}>
        <DialogContent className="gap-5 sm:max-w-md" data-testid="two-factor-prompt">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><ShieldAlert className="size-5 text-amber-600 dark:text-amber-400" aria-hidden />Set up two-factor authentication</DialogTitle>
            <DialogDescription asChild><div><PolicyLead r={r} className="text-sm text-foreground" /></div></DialogDescription>
          </DialogHeader>
          <DeadlineRow r={r} />
          <SetupSteps />
          <DialogFooter>
            {!lastDay(r) && <Button variant="ghost" onClick={later} disabled={busy} data-testid="two-factor-remind-later">{busy && <Loader2 className="animate-spin" />}Remind me tomorrow</Button>}
            <Button autoFocus onClick={() => setSetup(true)} data-testid="two-factor-set-up-now">Set up now</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <TwoFactorSetupDialog open={setup} onOpenChange={setSetup} />
    </>
  )
}

/** After the deadline: the setup only, with Sign out. */
export function TwoFactorRequiredScreen({ requirement }: { requirement: TwoFactorRequirement }) {
  const { logout, me } = useAuth()
  const signOut = <Button type="button" variant="ghost" onClick={() => void logout()} data-testid="two-factor-sign-out"><LogOut />Sign out</Button>
  return (
    <AuthFrame below={<>Signed in as {me?.user.email}</>}>
      <AuthCard className="space-y-5 p-6" data-testid="two-factor-required">
        <TwoFactorSetupFlow open framed={false} required aside={signOut} onClose={() => { /* the session's answer is read again: the Studio opens */ }}
          intro={<div className="space-y-4"><PolicyLead r={requirement} className="text-sm" /><DeadlineRow r={requirement} /><SetupSteps /></div>} />
      </AuthCard>
    </AuthFrame>
  )
}

/** TES-846: a policy requires two-factor authentication of the person signed in and it is off (agent credentials wait). */
export function useAgentCredentialsBlocked(): TwoFactorRequirement | null {
  const { me } = useAuth()
  const r = me?.twoFactorPolicy
  return r && r.required && !r.enabled && !me?.seeAs ? r : null
}

/**
 * TES-846: the in-place state of a screen that makes agent credentials while a policy requires two-factor authentication
 * and the person has not set it up: who requires it, that existing tokens and apps keep working, and Set up now.
 * Renders nothing otherwise. `what`: what waits, as a sentence's subject ("New personal agent tokens").
 */
export function AgentCredentialsNotice({ what = 'New agent tokens and app connections', className }: { what?: string; className?: string }) {
  const r = useAgentCredentialsBlocked()
  const [setup, setSetup] = useState(false)
  if (!r) return null
  return (
    <div role="status" data-testid="agent-credentials-two-factor" className={cn('flex flex-wrap items-start gap-3 rounded-xl border px-4 py-3 text-sm', TONE_CLASS.warn, className)}>
      <KeyRound className={cn('mt-0.5 size-4 shrink-0', TONE_TEXT.warn)} aria-hidden />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="font-medium">{what} wait for two-factor authentication.</p>
        <PolicyLead r={r} className="text-muted-foreground" />
        <p className="text-muted-foreground">Set it up first; the agent tokens and connected apps you already have keep working.{r.deadline && <> Set it up by <strong className="font-semibold text-foreground">{deadlineDate(r.deadline)}</strong>.</>}</p>
      </div>
      <Button size="sm" onClick={() => setSetup(true)} className="shrink-0" data-testid="agent-credentials-set-up">Set up now</Button>
      <TwoFactorSetupDialog open={setup} onOpenChange={setSetup} />
    </div>
  )
}
