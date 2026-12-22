// TES-890: Server admin › Approvals (instance admins): the approval rules of the whole server.
import { useQuery } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { ApprovalsEditor, LEVEL_ROLES } from './ApprovalsEditor'

interface AdminUser { id: string; name: string | null; email: string }

export function InstanceApprovals() {
  const admins = useQuery({ queryKey: ['instance', 'users', 'admins'], queryFn: () => api<{ users: AdminUser[] }>('/v1/instance/users', { query: { admins: 1, pageSize: 200 } }), staleTime: 60_000 })
  return (
    <ApprovalsEditor at={{ level: 'instance' }}
      description="Rules for every project and organization of this server and for agents' calls on the server itself. Organizations and projects can add rules of their own, never take one of these away."
      source={{ roles: LEVEL_ROLES, people: admins.data?.users, loading: admins.isLoading, error: admins.error }} />
  )
}
