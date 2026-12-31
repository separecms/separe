// The pages of a person's account (/account/<section>), one tree (lib/nav-tree.ts) read by the account's sidebar and pages and
// the assistant's location. Adding one: an entry here and its screen in screens/identity/AccountPage.tsx.
import { Bell, Bot, LayoutDashboard, MessagesSquare, MonitorSmartphone, ShieldCheck, Sparkles, UserRound } from 'lucide-react'
import { nodePath, type NavEnv, type NavNode, type NavTree } from './nav-tree'

export type AccountSectionId = 'overview' | 'profile' | 'security' | 'sessions' | 'notifications' | 'ai' | 'chat' | 'connections'
/** `single`: the server has one organization (TES-624). `chat`: chat apps can answer (the notifications and ai modules), or the person still has a linked account to remove. `limited`: a session of an organization's single sign-on, which opens nothing that is about the whole person (TES-1008; the server's list: src/auth/sso/reach.ts). */
export interface AccountEnv extends NavEnv { single: boolean; chat: boolean; limited: boolean }
export const accountEnv = (e: { single: boolean; chat: boolean; limited?: boolean }): AccountEnv => ({ limited: false, ...e, can: () => true, moduleOn: () => true })

export const ACCOUNT: NavTree<AccountEnv, NavNode<AccountEnv> & { id: AccountSectionId }> = {
  label: 'Account',
  groups: [{ id: 'you', label: 'You' }, { id: 'security', label: 'Security' }, { id: 'agents', label: 'AI and agents' }],
  nodes: [
    // It sums up organizations: with one, Account opens on Profile.
    { id: 'overview', label: 'Overview', icon: LayoutDashboard, group: 'you', index: true, when: (e) => !e.single, hint: 'You, your organizations and projects, and your security at a glance' },
    { id: 'profile', label: 'Profile', icon: UserRound, group: 'you', hint: 'Your name and email, and what other people see about you', keywords: 'my profile avatar photo bio time zone' },
    { id: 'notifications', label: 'Notifications', icon: Bell, group: 'you', hint: 'The emails Separe sends you about your work', keywords: 'alerts digest unsubscribe' }, // TES-530
    { id: 'security', label: 'Security', icon: ShieldCheck, group: 'security', hint: 'Password and two-factor authentication', keywords: '2fa mfa totp authenticator recovery codes change my password' },
    { id: 'sessions', label: 'Sessions', icon: MonitorSmartphone, group: 'security', hint: 'The browsers and devices signed in to your account', keywords: 'active devices sign out log out sign-in history' },
    { id: 'ai', label: 'AI', icon: Sparkles, group: 'agents', when: (e) => !e.limited, hint: 'How every AI you use works for you, and what it asks to remember', keywords: 'preferences memory' }, // TES-551 (M4)
    { id: 'chat', label: 'Chat accounts', icon: MessagesSquare, group: 'agents', when: (e) => e.chat && !e.limited, hint: 'Your team chat accounts linked to the chat app, and which notifications come as direct messages' }, // TES-833
    { id: 'connections', label: 'Connections', icon: Bot, group: 'agents', hint: 'Apps and agent tokens connected with your account, across organizations', keywords: 'mcp oauth claude personal token agents connect agent access' }, // TES-628
  ],
}
export const accountPath = (section?: AccountSectionId) => ['/account', ...(section ? nodePath(ACCOUNT.nodes.find((n) => n.id === section)!) : [])].join('/')
