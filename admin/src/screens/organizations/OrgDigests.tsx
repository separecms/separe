// TES-819: Organization settings › Digests: the organization's digests of the digests module (administrators), with
// sections of the organization's dashboard (projects that need attention, usage, activity). digests/<id> opens one.
// Agents use the digest tools with scope "organization".
import { useParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { DigestsSettings } from '@/components/digests/DigestsSettings'
import { ModuleOff } from '@/components/app/ModuleOff'
import { orgApi } from '@/lib/organizations'
import { useOrg } from './context'
import { useOrgModuleOn } from './OrgClientDetails'

export function OrgDigests() {
  const { oid, org, settingsPath } = useOrg()
  const { sub } = useParams()
  const on = useOrgModuleOn(org.settings)
  const members = useQuery({ queryKey: ['org', oid, 'members'], queryFn: () => orgApi.members(oid), enabled: !on || on('digests') })
  if (on && !on('digests')) return <ModuleOff module="digests" />
  return (
    <div data-testid="org-digests">
      <DigestsSettings base={`/v1/organizations/${encodeURIComponent(oid)}`} level="organization" openId={sub} pagePath={settingsPath('digests')}
        members={members.data?.members.map((m) => ({ id: m.userId, name: m.name, email: m.email }))}
        description={<>Scheduled emails about {org.name}: projects that need attention, usage and activity, for the administrators or members you choose. Each project can have digests of its own.</>} />
    </div>
  )
}
