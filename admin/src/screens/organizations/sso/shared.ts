import type { Organization } from '@/lib/organizations'
import type { SsoView } from '@/lib/sso'
import type { useStepUpRetry } from '@/components/identity/StepUp'

/** What every card of Organization settings › Single sign-on gets. */
export interface SsoCard {
  v: SsoView; oid: string; org: Organization; canManage: boolean
  /** Show the state the server answered with. */ put: (v: SsoView) => void
  /** Run a change; asks "Confirm it's you" when the server does. */ stepUp: ReturnType<typeof useStepUpRetry>['run']
}
