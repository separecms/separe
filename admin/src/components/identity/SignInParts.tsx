// What the sign-in pages share (screens/Auth.tsx, screens/SsoSignIn.tsx): the form state, a labelled field, the main
// button, "Remember me", the two-factor step and what runs after a sign-in.
import { useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Link } from 'react-router'
import { ArrowLeft, Loader2, ShieldCheck } from 'lucide-react'
import { api, setCsrf, ApiError } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { storage } from '@/lib/hooks'
import { durationWords, postSessionMessage } from '@/lib/session'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { AuthLayout } from '@/components/app/AuthFrame'
import { PasswordInput } from '@/components/app/PasswordInput'
import { FormError } from '@/components/project-setup/parts'

export function useSubmit(fn: (fd: FormData) => Promise<void>) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const onSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    setBusy(true); setError(null)
    try { await fn(new FormData(e.currentTarget)) } catch (err) { setError(err) } finally { setBusy(false) }
  }
  return { busy, error, setError, onSubmit }
}

/** A labelled input of these forms (a little taller than the Studio's dense fields). TES-805: a password field has a show-password button. */
export function Field({ label, hint, className, type, ...props }: { label: ReactNode; hint?: string } & React.ComponentProps<typeof Input>) {
  const id = props.id ?? props.name
  const cls = ['h-10', className].filter(Boolean).join(' ')
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}{hint && <span className="ml-1 font-normal text-muted-foreground">{hint}</span>}</Label>
      {type === 'password' ? <PasswordInput {...props} id={id} className={cls} /> : <Input {...props} id={id} type={type} className={cls} />}
    </div>
  )
}

/** The main action of a form: full width, with a spinner while it runs. */
export function Submit({ busy, children, icon, ...props }: { busy: boolean; icon?: ReactNode } & React.ComponentProps<typeof Button>) {
  return <Button size="lg" className="w-full" disabled={busy} aria-busy={busy || undefined} {...props}>{busy ? <Loader2 className="animate-spin" /> : icon}{children}</Button>
}

export const backToLogin = <Link to="/login" className="inline-flex items-center gap-1 rounded-sm underline-offset-4 hover:text-foreground hover:underline"><ArrowLeft className="size-3.5" />Back to sign in</Link>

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
      <Checkbox id="remember" checked={checked} onCheckedChange={(v) => onChange(v === true)} className="mt-0.5" data-testid="remember-me" aria-describedby="remember-hint" />
      <div className="grid gap-1 leading-none">
        <Label htmlFor="remember" className="font-normal">Remember me</Label>
        <p id="remember-hint" className="text-xs leading-snug text-muted-foreground">{checked ? `Stay signed in on this device for ${durationWords(days * 1440)}.` : `Signed out when you close the browser${idle ? ` or after ${durationWords(idle)} of inactivity` : ''}.`}</p>
      </div>
    </div>
  )
}

/**
 * The second step of a sign-in (TES-537: after a password or a sign-in link): an authenticator code or a recovery code.
 * `onExpired` runs when the challenge is gone (five minutes, or too many wrong codes).
 */
export function TwoFactorStep({ challenge, email, onDone, onCancel, onExpired }: { challenge: string; email?: string; onDone: (r: { csrfToken: string; recoveryCodesLeft?: number }) => Promise<void>; onCancel: () => void; onExpired: (e: unknown) => void }) {
  const [useRecovery, setUseRecovery] = useState(false)
  const form = useRef<HTMLFormElement>(null)
  const tf = useSubmit(async (fd) => {
    const code = String(fd.get('code') ?? '').trim()
    try {
      const r = await api('/v1/auth/login/2fa', { body: useRecovery ? { challenge, recoveryCode: code } : { challenge, code: code.replace(/\s/g, '') } })
      await onDone(r)
    } catch (e) {
      if (e instanceof ApiError && e.code === 'invalid_challenge') { onExpired(e); return }
      // TES-810: a wrong code: empty the field and put the cursor back in it, ready for the next code.
      const field = form.current?.elements.namedItem('code')
      if (e instanceof ApiError && e.code === 'invalid_code' && field instanceof HTMLInputElement) { field.value = ''; field.focus() }
      throw e
    }
  })
  const wrong = tf.error instanceof ApiError && tf.error.code === 'invalid_code'
  return (
    <AuthLayout title="Two-factor authentication" icon={<ShieldCheck />}
      subtitle={<>{useRecovery ? 'Enter one of your recovery codes. Each code works once.' : 'Enter the 6-digit code from your authenticator app.'}{email && <> Signing in as <span className="font-medium text-foreground break-all">{email}</span>.</>}</>}
      footer={<button type="button" className="rounded-sm underline-offset-4 hover:text-foreground hover:underline" onClick={onCancel}>Use a different account</button>}>
      <form ref={form} className="space-y-5" onSubmit={tf.onSubmit} key={String(useRecovery)} data-testid="two-factor-form">
        {useRecovery
          ? <Field label="Recovery code" name="code" required autoFocus autoComplete="off" spellCheck={false} placeholder="xxxx-xxxx-xx" className="font-mono" aria-invalid={wrong || undefined} />
          : <Field label="Authentication code" name="code" required autoFocus inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" maxLength={7} placeholder="123 456" className="h-12 text-center font-mono text-lg tracking-[0.3em]" aria-invalid={wrong || undefined} />}
        <FormError error={tf.error} />
        <Submit busy={tf.busy}>Verify</Submit>
        <button type="button" className="w-full rounded-sm text-center text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline" onClick={() => { setUseRecovery(!useRecovery); tf.setError(null) }}>
          {useRecovery ? 'Use your authenticator app instead' : 'Lost your device? Use a recovery code'}
        </button>
      </form>
    </AuthLayout>
  )
}

/** After a sign-in: the CSRF token, the low recovery-code warning, the session, and the other tabs on the sign-in page. */
export function useFinishSignIn() {
  const { refresh } = useAuth()
  return async (r: { csrfToken: string; recoveryCodesLeft?: number }) => {
    setCsrf(r.csrfToken)
    if (r.recoveryCodesLeft !== undefined && r.recoveryCodesLeft <= 3) storage.set('recoveryWarning', r.recoveryCodesLeft)
    await refresh()
    postSessionMessage({ type: 'signed-in' }) // TES-429: other tabs on the sign-in page continue
  }
}

/** "or", between two ways to sign in. */
export const Or = () => <div className="flex items-center gap-3 text-xs text-muted-foreground" aria-hidden><span className="h-px flex-1 bg-border" />or<span className="h-px flex-1 bg-border" /></div>
