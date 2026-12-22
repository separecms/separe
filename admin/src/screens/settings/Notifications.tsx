// Settings › Notifications: the project's rules, channels, digests and delivery log (the notifications module, project
// admins); its chat app is ChatApp.tsx. The organization's and the server's rules apply as well. Agents use the
// notification and digest tools (scope project).
import { useProject } from '@/lib/project'
import { NotificationsArea, type NotificationsPageId } from '@/components/notifications/NotificationsArea'

export function NotificationsProjectSettings({ page, digestId }: { page: NotificationsPageId; digestId?: string }) {
  const p = useProject()
  return (
    <NotificationsArea tabless base={`/v1/projects/${encodeURIComponent(p.pid)}`} level="project" page={page} digestId={digestId}
      pathOf={(x) => p.to('settings', 'notifications', x === 'rules' ? undefined : x)} project={{ id: p.pid, dataset: p.ds }}
      rules="Send chosen activity of this project to a team chat, any webhook, email addresses or phones as it happens."
      digests="Scheduled emails with what happened in this project, for the people and roles you choose or for members who subscribe. Each recipient sees only what they may read."
      related={[{ label: 'the organization' }, { label: 'the server' }]} />
  )
}
