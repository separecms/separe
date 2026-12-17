// TES-518: the Studio components of the built-in dashboard widgets, by scope and id. The server defines each widget
// (src/dashboards/widgets/*.ts: title, category, size, settings, visibility, data) and sends the widgets a person sees;
// this table says which component draws an id. To add a built-in widget: define it on the server, then register its
// component here under the same id.
import type { DashboardScope, WidgetComponent } from './types'
import { ActivityWidget, ApiWidget, GettingStartedWidget, SubmissionsWidget, PublishBlockersWidget, RecentlyEditedWidget, TasksWidget, WebhookDeliveriesWidget } from '@/screens/dashboard/project-widgets'
import { QuickLinksWidget } from '@/screens/dashboard/quick-links'
import { QueryWidget, TextWidget, ViewWidget } from '@/screens/dashboard/data-widgets'
import { BackupsWidget, HealthWidget } from '@/screens/dashboard/admin-widgets'
import { AgentActivityWidget, CommentsForYouWidget, ContentStatsWidget, KnowledgeWidget, SiteStatusWidget, UpcomingWidget } from '@/screens/dashboard/purpose-widgets'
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
    // TES-817: the widgets of the purpose templates (screens/dashboard/purpose-widgets.tsx).
    'content-stats': ContentStatsWidget,
    upcoming: UpcomingWidget,
    'comments-for-you': CommentsForYouWidget,
    'site-status': SiteStatusWidget,
    knowledge: KnowledgeWidget,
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
  },
}
