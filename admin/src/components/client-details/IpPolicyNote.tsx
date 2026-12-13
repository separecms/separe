// TES-823: IP addresses have one home, the client details policy (the `ip` of /v1/…/client-details). The activity
// settings and the analytics settings show it with a link instead of a choice of their own.
import { Link } from 'react-router'
import { Fingerprint } from 'lucide-react'

export type IpPolicyMode = 'truncated' | 'hashed' | 'none'
const WORDS: Record<IpPolicyMode, string> = {
  truncated: 'Truncated (203.0.113.0)',
  hashed: 'Hashed (a keyed hash, never the address)',
  none: 'Not kept',
}

/** `mode`: the policy in effect at this level; `to`: the level's Client details page; `what`: whose addresses. */
export function IpPolicyNote({ mode, to, what, className }: { mode: IpPolicyMode | null | undefined; to: string; what: string; className?: string }) {
  const m = mode ?? 'truncated'
  return (
    <section className={className ?? 'rounded-xl border bg-card p-4'} data-testid="ip-policy" data-mode={m}>
      <h2 className="flex items-center gap-2 text-sm font-semibold"><Fingerprint className="size-4 text-muted-foreground" aria-hidden />Client IP addresses</h2>
      <p className="mt-1 text-sm">Follows Client details: <span className="font-medium">{WORDS[m]}</span>.</p>
      <p className="mt-0.5 text-xs text-muted-foreground">
        {what} keep addresses as the client details policy says, the same as sessions, token use and form submissions.{' '}
        <Link to={to} className="underline underline-offset-4 hover:text-foreground" data-testid="ip-policy-link">Change it in Client details</Link>
      </p>
    </section>
  )
}
