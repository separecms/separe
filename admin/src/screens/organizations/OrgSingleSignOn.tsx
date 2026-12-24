// TES-582: Organization settings › Single sign-on (administrators). People sign in with the account of their
// organization at Google Workspace, Microsoft Entra ID, Okta or another OpenID Connect provider.
//   - The setup is four numbered steps on one page: the provider, a domain, a test, turn it on. The next one is open.
//   - Then who may join, whether it is required, the people who use it, and the way back.
// Every change goes to /v1/organizations/<id>/sso (lib/sso.ts); the rules are on the server (src/auth/sso/settings.ts).
import { useEffect } from 'react'
import { Link } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { BookOpen } from 'lucide-react'
import { useSearchParams } from '@/lib/search-params'
import { ssoApi, ssoKey, type SsoView } from '@/lib/sso'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ErrorState } from '@/components/app/common'
import { Notice } from '@/components/app/Notice'
import { ToneBadge } from '@/components/app/ToneBadge'
import { SettingsHeader } from '@/screens/settings/shared'
import { useStepUpRetry } from '@/components/identity/StepUp'
import { useOrg } from './context'
import { SetupSteps } from './sso/SetupSteps'
import { JoinCard, OffCard, PeopleCard, RequireCard } from './sso/Policy'

export function OrgSingleSignOn() {
  const { oid, org, canManage } = useOrg()
  const qc = useQueryClient()
  const [params, setParams] = useSearchParams()
  const q = useQuery({ queryKey: ssoKey(oid), queryFn: () => ssoApi.get(oid) })
  const stepUp = useStepUpRetry()
  const tested = params.get('tested') === '1' // back from a test sign-in: its result is shown, whatever step is next
  useEffect(() => { if (q.data && tested) document.getElementById('sso-step-test')?.scrollIntoView({ block: 'center' }) }, [!!q.data, tested])
  const v = q.data
  const put = (next: SsoView) => {
    qc.setQueryData(ssoKey(oid), next)
    void qc.invalidateQueries({ queryKey: ['organization-sso-people', oid] })
    void qc.invalidateQueries({ queryKey: ['auth-status'] })
    if (tested) setParams((p) => { p.delete('tested'); return p }, { replace: true })
  }
  const shared = v && { v, oid, org, canManage, put, stepUp: stepUp.run }
  return (
    <div className="space-y-4" data-testid="org-sso">
      <SettingsHeader title="Single sign-on" description={`People open ${org.name} with the account they already have at work.`}
        badge={v && v.configured ? <ToneBadge tone={v.enabled ? 'ok' : 'muted'} data-testid="sso-state">{v.required ? 'Required' : v.enabled ? 'On' : 'Off'}</ToneBadge> : undefined}
        actions={<Button variant="outline" size="sm" asChild><Link to="/help/guides/single-sign-on"><BookOpen />Guide</Link></Button>} />
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
        : !shared ? <div className="space-y-4" aria-busy="true" aria-label="Loading single sign-on"><Skeleton className="h-64 rounded-xl" /><Skeleton className="h-20 rounded-xl" /><Skeleton className="h-20 rounded-xl" /></div>
          : <>
            {shared.v.warnings.map((w) => <Notice key={w.code} title={w.message} data-testid={`sso-warning-${w.code}`}>{w.hint}.</Notice>)}
            <SetupSteps {...shared} tested={tested} />
            {shared.v.live && <JoinCard {...shared} />}
            {shared.v.live && <RequireCard {...shared} />}
            {shared.v.live && <PeopleCard {...shared} />}
            {shared.v.configured && canManage && <OffCard {...shared} />}
          </>}
      {stepUp.dialog}
    </div>
  )
}
