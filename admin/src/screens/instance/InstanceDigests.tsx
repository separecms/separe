// TES-819: Server admin › Digests: the server's own digests (the digests module, instance admins): scheduled emails
// with the server's health, backups, disk and storage, and updates, for the instance admins. The same editor as a
// project's and an organization's digests; digests/<id> opens one. Agents use the digest tools with scope "instance".
import { useQuery } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { DigestsSettings } from '@/components/digests/DigestsSettings'
import { useAdminSub } from './nav'

interface AdminUser { id: string; name: string | null; email: string; isInstanceAdmin: boolean }

export function InstanceDigestsPanel() {
  const sub = useAdminSub()
  const admins = useQuery({ queryKey: ['instance', 'users', 'admins'], queryFn: () => api<{ users: AdminUser[] }>('/v1/instance/users', { query: { admins: 1, pageSize: 200 } }), staleTime: 60_000 })
  return (
    <div data-testid="instance-digests">
      <DigestsSettings base="/v1/instance" level="instance" openId={sub} pagePath="/instance/digests"
        members={admins.data?.users.map((u) => ({ id: u.id, name: u.name ?? u.email, email: u.email }))}
        description="Scheduled emails about this server for its instance admins: failing health checks, backups that failed, low disk space and new releases. Nothing new, no email." />
    </div>
  )
}
