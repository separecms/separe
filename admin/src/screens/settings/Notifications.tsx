// Settings › Notifications: the project's rules and channels of the notifications module (project admins). The
// organization's and the server's rules apply as well; agents use the notification tools (scope project).
import { useProject } from '@/lib/project'
import { NotificationsSettings } from '@/components/notifications/NotificationsSettings'
import { SettingsHeader } from './shared'

export function NotificationsProjectSettings() {
  const p = useProject()
  return (
    <div className="space-y-6">
      <SettingsHeader title="Notifications to channels" description="Send chosen activity of this project to Google Chat, Slack, Microsoft Teams, Discord, any webhook, email addresses or phones." />
      <NotificationsSettings base={`/v1/projects/${encodeURIComponent(p.pid)}`} level="project" where="this project"
        related={[{ label: 'the organization' }, { label: 'the server' }]} />
    </div>
  )
}
