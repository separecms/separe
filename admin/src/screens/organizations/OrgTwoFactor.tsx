// TES-835: Organization settings › Two-factor (administrators). Require two-factor authentication of every member or of
// some organization roles, the grace period, and the members without it with Send a reminder. API:
// GET/PATCH /v1/organizations/:oid/two-factor, POST …/two-factor/reminders.
import { SettingsHeader } from '@/screens/settings/shared'
import { TwoFactorPolicyCard } from '@/components/identity/TwoFactorPolicyCard'
import { useOrg } from './context'

export function OrgTwoFactor() {
  const { oid, org, canManage } = useOrg()
  return (
    <div className="space-y-4" data-testid="org-two-factor">
      <SettingsHeader title="Two-factor authentication" description={`Who in ${org.name} must sign in with an authenticator app. A server or project policy can ask for more; the strictest one applies.`} />
      {/* TES-846: the header says what the policy does; the card does not repeat it. */}
      <TwoFactorPolicyCard level="organization" id={oid} canManage={canManage} title="Policy" description={null} />
    </div>
  )
}
