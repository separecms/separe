// TES-890: Organization settings › Approvals (administrators; instance admins too): the organization's approval rules.
import { useQuery } from '@tanstack/react-query'
import { orgApi, orgKeys } from '@/lib/organizations'
import { useOrg } from '@/screens/organizations/context'
import { ApprovalsEditor, LEVEL_ROLES } from './ApprovalsEditor'

export function OrgApprovals() {
  const { oid, org, canManage } = useOrg()
  const members = useQuery({ queryKey: orgKeys.members(oid), queryFn: () => orgApi.members(oid) })
  const roles = useQuery({ queryKey: orgKeys.roles(oid), queryFn: () => orgApi.roles(oid) })
  return (
    <ApprovalsEditor at={{ level: 'organization', id: oid }} readOnly={!canManage}
      description={`Rules for every project of ${org.name} and for agents' calls on the organization itself. A project can add rules of its own, never take one of these away.`}
      source={{
        roles: [...LEVEL_ROLES, ...(roles.data?.roles ?? []).map((r) => ({ id: r.id, label: r.name, hint: r.description ?? undefined }))],
        people: members.data?.members.map((m) => ({ id: m.userId, name: m.name, email: m.email })), loading: members.isLoading, error: members.error,
      }} />
  )
}
