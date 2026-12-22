// Server admin › Notifications: the server's rules, channels, digests and delivery log (the notifications module,
// instance admins). Its rules see every activity entry of the server; its digests tell the instance admins about the
// server's health, backups, disk and updates. Agents use the notification and digest tools with scope "instance".
import { useQuery } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { NotificationsArea } from '@/components/notifications/NotificationsArea'
import { adminHref, useAdminSegments } from './nav'

interface AdminUser { id: string; name: string | null; email: string }

export function NotificationsPanel() {
  const [, page, item] = useAdminSegments()
  const admins = useQuery({ queryKey: ['instance', 'users', 'admins'], queryFn: () => api<{ users: AdminUser[] }>('/v1/instance/users', { query: { admins: 1, pageSize: 200 } }), staleTime: 60_000, enabled: page === 'digests' })
  return (
    <NotificationsArea base="/v1/instance" level="instance" page={page} digestId={item} pathOf={(x) => adminHref('notifications', x === 'rules' ? undefined : x)}
      members={admins.data?.users.map((u) => ({ id: u.id, name: u.name ?? u.email, email: u.email }))}
      rules="Send chosen activity of the whole server to a team chat, any webhook, email addresses or phones as it happens: failed backups, security events, new organizations."
      digests="Scheduled emails about this server for its instance admins: failing health checks, backups that failed, low disk space and new releases. Nothing new, no email."
      related={[{ label: 'each organization' }, { label: 'each project' }]} />
  )
}
