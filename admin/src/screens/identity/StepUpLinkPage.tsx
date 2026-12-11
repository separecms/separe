// TES-537 (part B): the page a confirmation link opens (/admin/step-up#ticket=…). Nothing happens until the person
// presses the button, so a mail scanner confirms nothing. The link works only in the browser and the session that asked
// for it; the tab where the change waits continues by itself (components/identity/StepUp.tsx).
import { useState } from 'react'
import { Link } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { CircleCheck, Link2Off, Loader2, MonitorSmartphone, ShieldCheck } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { takeTicket } from '@/lib/identity'
import { Button } from '@/components/ui/button'
import { FormError } from '@/components/project-setup/parts'
import { AuthLayout } from '@/components/app/AuthFrame' // TES-804: the sign-in family's frame
import { stepUpKey } from '@/components/identity/StepUp'

export function StepUpLinkPage() {
  const [ticket] = useState(() => takeTicket())
  const { me } = useAuth()
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const confirm = async () => {
    if (!ticket) return
    setBusy(true); setError(null)
    try { await api('/v1/auth/step-up/verify', { body: { ticket } }); setDone(true); void qc.invalidateQueries({ queryKey: stepUpKey }) } catch (e) { setError(e) } finally { setBusy(false) }
  }
  const code = error instanceof ApiError ? error.code : null
  const home = <Link to="/" className="rounded-sm underline-offset-4 hover:text-foreground hover:underline">Back to Separe</Link>
  if (done) return (
    <AuthLayout title="Confirmed" icon={<CircleCheck />} tone="success" footer={home}>
      <div className="space-y-3 text-sm" data-testid="step-up-done">
        <p>It's you. Go back to the tab where you started: the change goes on by itself within a few seconds.</p>
        <p className="text-muted-foreground">The confirmation counts for five minutes. You can close this tab.</p>
      </div>
    </AuthLayout>
  )
  if (!ticket || code === 'step_up_link_invalid') return (
    <AuthLayout title="This link does not work" icon={<Link2Off />} tone="warning" subtitle="The confirmation link is invalid, has expired or was used already. A link works once, for 10 minutes." footer={home}>
      <p className="text-sm text-muted-foreground" data-testid="step-up-invalid">Ask for a new one in the dialog where you started.</p>
    </AuthLayout>
  )
  if (code === 'step_up_other_session') return (
    <AuthLayout title="Open the link where you asked for it" icon={<MonitorSmartphone />} subtitle="This confirmation link belongs to another browser or session." footer={home}>
      <p className="text-sm text-muted-foreground" data-testid="step-up-other-session">Open it in the browser where you asked for it, or ask for a new link here.</p>
    </AuthLayout>
  )
  return (
    <AuthLayout title="Confirm it's you" subtitle="You asked to confirm a change in the Studio. Press the button to confirm it in this browser." footer={home}>
      <div className="space-y-4">
        {me && <p className="text-sm text-muted-foreground">Signed in as <span className="font-medium text-foreground break-all">{me.user.email}</span>.</p>}
        <FormError error={error} />
        <Button size="lg" className="w-full" onClick={confirm} disabled={busy} aria-busy={busy || undefined} autoFocus data-testid="step-up-confirm">{busy ? <Loader2 className="animate-spin" /> : <ShieldCheck />}Confirm it's me</Button>
      </div>
    </AuthLayout>
  )
}
