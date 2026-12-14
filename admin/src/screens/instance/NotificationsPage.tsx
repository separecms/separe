// Server admin › Notifications: the server's rules and channels of the notifications module (instance admins). Its
// rules see every activity entry of the server. Agents use the notification tools with scope "instance".
import { PageHeader } from '@/components/app/layout'
import { NotificationsSettings } from '@/components/notifications/NotificationsSettings'

export function NotificationsPanel() {
  return (
    <>
      <PageHeader title="Notifications to channels" description="Send chosen activity of the whole server to Google Chat, Slack, Microsoft Teams, Discord, any webhook, email addresses or phones: failed backups, security events, new organizations." />
      <NotificationsSettings base="/v1/instance" level="instance" where="the whole server" related={[{ label: 'each organization' }, { label: 'each project' }]} />
    </>
  )
}
