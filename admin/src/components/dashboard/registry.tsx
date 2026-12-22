// TES-518: the Studio components of the built-in dashboard widgets, by scope and id. The server defines each widget
// (src/dashboards/widgets/*.ts: title, category, size, settings, visibility, data) and sends the widgets a person sees;
// this table says which component draws an id. To add a built-in widget: define it on the server, then register its
// component here under the same id.
import {
  AlertTriangle, AtSign, BarChart3, Bot, CalendarClock, CircleDollarSign, Clock, Database, DatabaseBackup, FolderKanban, Gauge, Globe, HeartPulse, History,
  Inbox, LayoutList, Link2, ListChecks, MailWarning, Megaphone, MessageSquareReply, Puzzle, Rocket, Send, StickyNote, Table2, Target, Workflow, type LucideIcon,
} from 'lucide-react'
import type { DashboardScope, WidgetComponent } from './types'
import { ActivityWidget, ApiWidget, GettingStartedWidget, SubmissionsWidget, PublishBlockersWidget, RecentlyEditedWidget, TasksWidget, WebhookDeliveriesWidget } from '@/screens/dashboard/project-widgets'
import { QuickLinksWidget } from '@/screens/dashboard/quick-links'
import { IntroWidget } from '@/screens/dashboard/IntroWidget'
import { QueryWidget, TextWidget, ViewWidget } from '@/screens/dashboard/data-widgets'
import { BackupsWidget, HealthWidget } from '@/screens/dashboard/admin-widgets'
import { AgentActivityWidget, CommentsForYouWidget, ContentStatsWidget, SiteStatusWidget, UpcomingWidget } from '@/screens/dashboard/purpose-widgets'
import { AiGoalsWidget, AiRunsWidget, AiSpendWidget, AutomationRunsWidget, CommentsAwaitingWidget, EmailDeliveryWidget } from '@/screens/dashboard/ops-widgets'
import { OrgActivityWidget, OrgAttentionWidget, OrgProjectsWidget, OrgUsageWidget } from '@/screens/organizations/home-widgets'
import { InstanceBackupsWidget, InstanceHealthWidget, InstanceServerSetupWidget, StorageWidget, UpdatesWidget } from '@/screens/instance/dashboard-widgets'

export const widgetComponents: { [S in DashboardScope]: Record<string, WidgetComponent<S>> } = {
  instance: {
    'server-setup': InstanceServerSetupWidget,
    'instance-health': InstanceHealthWidget,
    updates: UpdatesWidget,
    backups: InstanceBackupsWidget,
    storage: StorageWidget,
  },
  organization: {
    projects: OrgProjectsWidget,
    attention: OrgAttentionWidget,
    usage: OrgUsageWidget,
    activity: OrgActivityWidget,
    text: TextWidget, // TES-817 (K3): a note on the arranged organization dashboard
    intro: IntroWidget, // a banner that introduces the organization
  },
  project: {
    'getting-started': GettingStartedWidget,
    'publish-blockers': PublishBlockersWidget,
    'recently-edited': RecentlyEditedWidget,
    'quick-links': QuickLinksWidget,
    tasks: TasksWidget,
    submissions: SubmissionsWidget,
    api: ApiWidget,
    activity: ActivityWidget,
    health: HealthWidget,
    backups: BackupsWidget,
    'webhook-deliveries': WebhookDeliveriesWidget,
    // TES-817: the widgets of the use case templates (screens/dashboard/purpose-widgets.tsx).
    'content-stats': ContentStatsWidget,
    upcoming: UpcomingWidget,
    'comments-for-you': CommentsForYouWidget,
    'site-status': SiteStatusWidget,
    'agent-activity': AgentActivityWidget,
    // TES-819: the second batch, made for digests first (screens/dashboard/ops-widgets.tsx).
    'ai-runs': AiRunsWidget,
    'ai-goals': AiGoalsWidget,
    'automation-runs': AutomationRunsWidget,
    'comments-awaiting': CommentsAwaitingWidget,
    'ai-spend': AiSpendWidget,
    'email-delivery': EmailDeliveryWidget,
    // TES-725: the generic widgets a project admin places (screens/dashboard/data-widgets.tsx).
    view: ViewWidget,
    query: QueryWidget,
    text: TextWidget,
    intro: IntroWidget, // a banner that introduces the project
  },
}

/**
 * The icon of each built-in widget, for the editor's tiles and its widget picker (the cards draw their own). A plugin's
 * widget, or one missing here, gets the puzzle piece.
 */
const ICONS: Record<string, LucideIcon> = {
  'getting-started': Rocket, 'publish-blockers': AlertTriangle, 'recently-edited': Clock, 'quick-links': Link2, tasks: ListChecks,
  submissions: Inbox, api: BarChart3, activity: History, health: HeartPulse, backups: DatabaseBackup, 'webhook-deliveries': Send,
  'content-stats': LayoutList, upcoming: CalendarClock, 'comments-for-you': AtSign, 'site-status': Globe,
  'agent-activity': Bot, 'ai-runs': Bot, 'ai-goals': Target, 'automation-runs': Workflow, 'comments-awaiting': MessageSquareReply,
  'ai-spend': CircleDollarSign, 'email-delivery': MailWarning, view: Database, query: Table2, text: StickyNote, intro: Megaphone,
  projects: FolderKanban, attention: ListChecks, usage: Gauge,
}
export const widgetIcon = (id: string): LucideIcon => ICONS[id] ?? Puzzle
