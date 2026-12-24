// TES-582: Account › Security: the providers that sign this account in. Hidden while there are none.
import { useQuery } from '@tanstack/react-query'
import { Building2 } from 'lucide-react'
import { toast } from 'sonner'
import { useAuth } from '@/lib/auth'
import { toastError } from '@/lib/toast'
import { ownSsoApi, type OwnSso } from '@/lib/sso'
import { Button } from '@/components/ui/button'
import { SectionCard } from '@/components/app/layout'
import { TimeAgo } from '@/components/app/TimeAgo'
import { ActionError } from '@/components/app/common'
import { useStepUpRetry } from '@/components/identity/StepUp'

export function OwnSingleSignOn() {
  const { me } = useAuth()
  const q = useQuery({ queryKey: ['own-sso'], queryFn: ownSsoApi.get })
  const stepUp = useStepUpRetry()
  const limited = !!me?.sso?.only // this session came from the provider: only a sign-in of the person's own may change it
  const disconnect = async (c: OwnSso['connections'][number]) => {
    try {
      const r = await stepUp.run({ action: 'sso', always: true, title: `Disconnect ${c.organization.name}?`, confirmLabel: 'Disconnect', destructive: true, description: `${c.email} does not sign you in any more, and sessions made with it end.${c.required ? ` ${c.organization.name} requires it: you cannot open it until you connect again.` : ''}` },
        (proof) => ownSsoApi.disconnect(c.id, proof))
      if (r !== undefined) { toast.success('Disconnected'); void q.refetch() }
    } catch (e) { toastError(e) }
  }
  if (q.error) return <ActionError error={q.error} title="Could not load your single sign-on" />
  if (!q.data?.connections.length) return null
  return (
    <SectionCard id="account-sso" title="Single sign-on" description="Work accounts that sign you in here." data-testid="account-sso" bodyClassName="p-0 sm:p-0">
      <ul className="divide-y">
        {q.data.connections.map((c) => (
          <li key={c.id} className="flex items-center gap-3 px-4 py-3 sm:px-5">
            <Building2 className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <div className="min-w-0 flex-1"><div className="truncate text-sm font-medium">{c.organization.name}</div><p className="truncate text-sm text-muted-foreground">{c.email}{c.lastSignInAt && <>, last used <TimeAgo date={c.lastSignInAt} /></>}{!c.enabled && ', turned off by the organization'}</p></div>
            <Button size="sm" variant="outline" disabled={limited || !q.data.otherWayIn} onClick={() => void disconnect(c)} aria-label={`Disconnect ${c.organization.name}`}>Disconnect</Button>
          </li>
        ))}
      </ul>
      {(limited || !q.data.otherWayIn) && <p className="border-t px-4 py-3 text-xs text-muted-foreground sm:px-5">{!q.data.otherWayIn ? 'It is your only way to sign in. Set a password first to disconnect it.' : 'To disconnect it, sign in with your password or a link by email.'}</p>}
      {stepUp.dialog}
    </SectionCard>
  )
}
