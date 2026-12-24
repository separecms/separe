// The notifications module in the Studio: one area with the same pages at each level (Server admin › Notifications,
// Organization settings › Notifications, a project's Settings › Notifications): Rules, Channels, Digests and the
// Delivery log. A project has one more, the Chat app (screens/settings/ChatApp.tsx). The address names the page
// (…/notifications/<page>, …/notifications/digests/<id>); the tabs sit under the page's title, as in a project's Settings.
import { useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Link, useNavigate } from 'react-router'
import { PageTabsSlot } from '@/components/app/layout'
import { PageTabs } from '@/components/app/PageTabs'
import { DigestsSettings, type DigestsSettingsProps } from '@/components/digests/DigestsSettings'
import { ChannelsPage } from './ChannelsPage'
import { DeliveryLogPage } from './DeliveryLogPage'
import { RulesPage } from './RulesPage'
import type { NotificationLevel } from './pause'

const PAGES = [{ id: 'rules', label: 'Rules' }, { id: 'channels', label: 'Channels' }, { id: 'digests', label: 'Digests' }, { id: 'log', label: 'Delivery log' }] as const
export type NotificationsPageId = (typeof PAGES)[number]['id']

export interface NotificationsAreaProps {
  /** The level's API prefix: /v1/instance, /v1/organizations/<id>, /v1/projects/<id>. */
  base: string
  level: NotificationLevel
  /** The page the address names (the Rules without one), and the digest that is open. */
  page?: string
  digestId?: string
  /** The address of a page. */
  pathOf: (page: NotificationsPageId) => string
  /** The page around it draws the tabs (a project's Settings; the organization's part of a Server admin page). */
  tabless?: boolean
  /** What the level's rules and digests are about, a sentence each. */
  rules: ReactNode
  digests: ReactNode
  /** The other levels whose rules apply as well. */
  related: { label: string; to?: string }[]
  project?: DigestsSettingsProps['project']
  members?: DigestsSettingsProps['members']
}

const link = 'underline underline-offset-4 hover:text-foreground'

export function NotificationsArea({ base, level, page, digestId, pathOf, tabless, rules, digests, related, project, members }: NotificationsAreaProps) {
  const navigate = useNavigate()
  const [slot, setSlot] = useState<HTMLElement | null>(null)
  const current: NotificationsPageId = PAGES.find((p) => p.id === page)?.id ?? 'rules'
  const screen = current === 'channels' ? <ChannelsPage base={base} />
    : current === 'digests' ? <DigestsSettings base={base} level={level} description={digests} openId={digestId} pagePath={pathOf('digests')} channelsTo={pathOf('channels')} project={project} members={members} />
    : current === 'log' ? <DeliveryLogPage base={base} />
    : <RulesPage base={base} level={level} channelsTo={pathOf('channels')} description={rules} note={<>
        Rules of {related.map((r, i) => <span key={r.label}>{i > 0 && ' and '}{r.to ? <Link className={link} to={r.to}>{r.label}</Link> : r.label}</span>)} apply as well.
        {' '}Your own notifications are in <Link className={link} to="/account/notifications">Account › Notifications</Link>.
      </>} />
  return (
    <div data-testid="notifications-area" data-level={level} data-page={current}>
      {tabless ? screen : (
        <>
          <PageTabsSlot.Provider value={setSlot}><div key={current}>{screen}</div></PageTabsSlot.Provider>
          {slot && createPortal(<PageTabs label="Notifications pages" testIdPrefix="notifications-tab-" tabs={[...PAGES]} value={current} onChange={(v) => navigate(pathOf(v))} />, slot)}
        </>
      )}
    </div>
  )
}
