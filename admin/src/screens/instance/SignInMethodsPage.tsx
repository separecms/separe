// TES-537: Server admin › Sign-in methods, for instance admins. The ways people sign in to the Studio, like an auth provider
// list: one row and switch per method the server has built (email and password, magic link). The magic link's switch
// is its module (src/modules.ts); Server admin › Modules & plugins links here instead of showing a second switch.
// Turning password sign-in off needs every check of the lock-out guard (src/auth/sign-in-methods.ts); the way back is
// `separe-server instance on password` on the server. Agents use get_settings / update_settings { scope: "instance",
// section: "signin" }.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router'
import { ArrowRight, CircleAlert, CircleCheck, KeyRound, Loader2, Mail, Send, Terminal } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api'
import { toastError } from '@/lib/toast'
import { useAuth } from '@/lib/auth'
import { instanceModulesKey, useInstanceModules } from '@/lib/modules'
import { confirmTurnOff } from '@/components/modules/ModulesPlugins'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { CopyButton, ErrorState } from '@/components/app/common'
import { PageHeader, SectionCard } from '@/components/app/layout'
import { useStepUp, type StepUpProof } from '@/components/identity/StepUp'
import { cn } from '@/lib/utils'
import { TwoFactorPolicyCard } from '@/components/identity/TwoFactorPolicyCard' // TES-835

type MethodId = 'password' | 'magic_link'
interface Problem { code: string; message: string; hint: string }
interface Method { id: MethodId; title: string; description: string; kind: string; enabled: boolean; configured: boolean; usable: boolean; problem: Problem | null; module?: string }
interface Check { id: 'magic_link' | 'transport' | 'test_email' | 'verified_address'; ok: boolean; title: string; hint: string }
interface SignInView {
  methods: Method[]
  email: { transport: string; delivers: boolean; problem: Problem | null; failing: boolean; lastAttemptAt: string | null }
  passwordOff: { checks: Check[]; recovery: string }
}
const KEY = ['instance-sign-in-methods'] as const
const ICON: Record<MethodId, typeof KeyRound> = { password: KeyRound, magic_link: Mail }

export function SignInMethodsPanel() {
  const qc = useQueryClient()
  const { me } = useAuth()
  const q = useQuery({ queryKey: KEY, queryFn: () => api<SignInView>('/v1/instance/sign-in-methods') })
  const v = q.data
  const save = useMutation({
    mutationFn: (methods: Partial<Record<MethodId, boolean>> & { proof?: StepUpProof }) => { const { proof, ...m } = methods; return api<SignInView>('/v1/instance/sign-in-methods', { method: 'PATCH', body: { methods: m, ...proof } }) },
    onSuccess: (r, methods) => {
      qc.setQueryData(KEY, r)
      void qc.invalidateQueries({ queryKey: instanceModulesKey })
      void qc.invalidateQueries({ queryKey: ['auth-status'] })
      const [id, on] = Object.entries(methods).find(([k]) => k !== 'proof') as [MethodId, boolean]
      toast.success(`${r.methods.find((m) => m.id === id)?.title ?? id} turned ${on ? 'on' : 'off'}`, { description: id === 'password' && !on ? 'People sign in with a link sent by email. Their passwords are kept.' : undefined })
    },
    onError: (e, vars) => { if (!vars.proof) toastError(e); void q.refetch() }, // the step-up dialog shows its own errors
  })
  const link = useMutation({
    mutationFn: () => api('/v1/auth/magic-link', { body: { email: me?.user.email } }),
    onSuccess: () => toast.success('Sign-in link sent', { description: `Open it in this browser within 15 minutes. It signs you in again and verifies ${me?.user.email}.` }),
    onError: toastError,
  })
  // TES-537 (part B): turning password sign-in off is confirmed with "Confirm it's you" (the step-up dialog).
  const stepUp = useStepUp()
  const modules = useInstanceModules()
  const toggle = (m: Method, on: boolean) => {
    if (m.id === 'password' && !on) {
      stepUp.ask({ action: 'sign-in-methods', title: 'Turn password sign-in off?', confirmLabel: 'Turn off', destructive: true,
        description: <div className="space-y-2"><p>Everyone signs in with a link sent to their email address. Password resets stop, and passwords are kept for when you turn it back on.</p><p>If email stops working later, an administrator turns it back on with <code className="font-mono text-xs">{v?.passwordOff.recovery}</code> on the server.</p></div>,
        run: async (proof) => { await save.mutateAsync({ password: false, proof }) } })
      return
    }
    // modules-ui: the magic link is a module; turning it off asks first, like every module switch.
    if (m.id === 'magic_link' && !on) {
      void confirmTurnOff({ kind: 'module', title: m.title, level: { phrase: 'for this server' }, summary: modules.data?.modules.find((x) => x.name === 'magic_link')?.offSummary })
        .then((ok) => { if (ok) save.mutate({ magic_link: false }) })
      return
    }
    save.mutate({ [m.id]: on })
  }
  const password = v?.methods.find((m) => m.id === 'password')
  const magic = v?.methods.find((m) => m.id === 'magic_link')
  const checks = v?.passwordOff.checks ?? []
  const verified = checks.find((c) => c.id === 'verified_address')?.ok

  return (
    <>
      <PageHeader title="Sign-in methods" description="How people sign in to the Studio on this server. Organizations and projects use the same methods: signing in comes before any of them applies." />
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
        : !v ? (
          <div className="space-y-3" aria-busy="true" aria-label="Loading sign-in methods"><Skeleton className="h-44" /><Skeleton className="h-56" /></div>
        ) : (
          <div className="space-y-6">
            <SectionCard title="Methods" description="Turn on the ways people may sign in. At least one stays on." bodyClassName="p-0 sm:p-0">
              <ul className="divide-y" data-testid="sign-in-methods">
                {v.methods.map((m) => {
                  const Icon = ICON[m.id]
                  return (
                    <li key={m.id} className="flex items-start gap-3 px-4 py-4 sm:px-5" data-method={m.id}>
                      <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-muted/50 text-muted-foreground"><Icon className="size-4" aria-hidden /></div>
                      <div className="min-w-0 flex-1">
                        <label htmlFor={`sign-in-${m.id}`} className="flex flex-wrap items-center gap-2 text-sm font-medium">{m.title}
                          {m.enabled && m.problem && <Badge variant="outline" className="border-amber-500/40 font-normal text-amber-700 dark:text-amber-400">Cannot be used</Badge>}
                        </label>
                        <p className="mt-0.5 text-sm text-muted-foreground">{m.description}</p>
                        {m.problem && (
                          <p className="mt-1.5 text-xs text-muted-foreground" data-testid="sign-in-method-problem">
                            <span className="font-medium text-foreground/80">{m.problem.message}.</span> {m.problem.hint}. <Link to="/instance/email" className="underline underline-offset-2">Server admin › Email</Link>
                          </p>
                        )}
                      </div>
                      <span className="flex shrink-0 items-center gap-2">
                        {save.isPending && save.variables?.[m.id] !== undefined && <Loader2 className="size-4 animate-spin text-muted-foreground" aria-label="Saving" />}
                        <Switch id={`sign-in-${m.id}`} checked={m.enabled} disabled={save.isPending} onCheckedChange={(on) => toggle(m, on)} aria-label={`${m.title} sign-in`} />
                      </span>
                    </li>
                  )
                })}
              </ul>
            </SectionCard>

            {password?.enabled ? (
              <SectionCard title="Sign in with links only" description="Password sign-in can be turned off once everything below is in place, so nobody is locked out. Stored passwords are kept: they work again when you turn it back on.">
                <ul className="space-y-3" data-testid="password-off-checks">
                  {checks.map((c) => (
                    <li key={c.id} className="flex items-start gap-2.5 text-sm" data-check={c.id} data-ok={c.ok}>
                      {c.ok ? <CircleCheck className="mt-0.5 size-4 shrink-0 text-emerald-600" aria-hidden /> : <CircleAlert className="mt-0.5 size-4 shrink-0 text-amber-600" aria-hidden />}
                      <div className="min-w-0">
                        <span className={cn('font-medium', !c.ok && 'text-foreground')}>{c.title}</span><span className="sr-only">{c.ok ? ': done' : ': missing'}</span>
                        {!c.ok && <p className="text-xs text-muted-foreground">{c.hint}.</p>}
                      </div>
                    </li>
                  ))}
                </ul>
                <div className="mt-4 flex flex-wrap gap-2">
                  {!checks.find((c) => c.id === 'test_email')?.ok && <Button asChild variant="outline" size="sm"><Link to="/instance/email">Send a test email<ArrowRight /></Link></Button>}
                  {!verified && magic?.usable && <Button variant="outline" size="sm" onClick={() => link.mutate()} disabled={link.isPending} data-testid="send-me-a-link">{link.isPending ? <Loader2 className="animate-spin" /> : <Send />}Send me a sign-in link</Button>}
                </div>
              </SectionCard>
            ) : (
              <Alert data-testid="password-off-notice">
                <Mail />
                <AlertTitle>People sign in with links only</AlertTitle>
                <AlertDescription>Password sign-in and password resets are off. Stored passwords are kept and work again when you turn password sign-in back on.{v.email.failing && ' The last account email could not be sent: check Server admin › Email.'}</AlertDescription>
              </Alert>
            )}

            <TwoFactorPolicyCard level="instance" canManage />{/* TES-835: required two-factor authentication */}

            <SectionCard title="If nobody can sign in" description="For example when sign-in is by link only and email stopped working. Run this on the server: it turns password sign-in back on for everyone, with the passwords they had.">
              <div className="space-y-2">
                <div className="flex items-center gap-2 rounded-lg border bg-muted/40 px-3 py-2">
                  <Terminal className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <code className="min-w-0 flex-1 font-mono text-xs break-all" data-testid="sign-in-recovery-command">{v.passwordOff.recovery}</code>
                  <CopyButton text={v.passwordOff.recovery} size="icon-sm" variant="ghost" label="Copy command" />
                </div>
                <p className="text-xs text-muted-foreground">Docker: <code className="font-mono break-all">docker compose exec separe {v.passwordOff.recovery}</code></p>
              </div>
            </SectionCard>
          </div>
        )}
      {stepUp.dialog}
    </>
  )
}
