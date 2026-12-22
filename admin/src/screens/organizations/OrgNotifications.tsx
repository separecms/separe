// Organization settings › Notifications: the organization's rules, channels, digests and delivery log (the
// notifications module, administrators). Its rules see the activity of the organization and of its projects; each
// project has its own too. Agents use the notification and digest tools with scope "organization".
import { useParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { NotificationsArea } from '@/components/notifications/NotificationsArea'
import { ModuleOff } from '@/components/app/ModuleOff'
import { useAuth } from '@/lib/auth'
import { orgApi } from '@/lib/organizations'
import { useOrg } from './context'
import { useOrgModuleOn } from './OrgClientDetails'

export function OrgNotifications() {
  const { oid, org, inServerAdmin, settingsPath, sub, part } = useOrg()
  const { item } = useParams()
  const { me } = useAuth()
  const on = useOrgModuleOn(org.settings)
  const off = !!on && !on('notifications')
  const members = useQuery({ queryKey: ['org', oid, 'members'], queryFn: () => orgApi.members(oid), enabled: sub === 'digests' && !off })
  if (off) return <ModuleOff module="notifications" />
  return (
    <div data-testid="org-notifications">
      <NotificationsArea tabless={part} base={`/v1/organizations/${encodeURIComponent(oid)}`} level="organization" page={sub} digestId={part ? undefined : item}
        pathOf={(x) => settingsPath('notifications', x === 'rules' ? undefined : x)}
        members={members.data?.members.map((m) => ({ id: m.userId, name: m.name, email: m.email }))}
        rules={<>Send chosen activity of {org.name} and its projects to a team chat, any webhook, email addresses or phones as it happens.</>}
        digests={<>Scheduled emails about {org.name}: projects that need attention, usage and activity, for the administrators or members you choose. Each project can have digests of its own.</>}
        related={[{ label: 'each project' }, { label: 'the server', to: me?.user.isInstanceAdmin && !inServerAdmin ? '/instance/notifications' : undefined }]} />
    </div>
  )
}
