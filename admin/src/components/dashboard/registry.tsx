// TES-518: the Studio components of the built-in dashboard widgets, by scope and id. The server defines each widget
// (src/dashboards/widgets/*.ts: title, category, size, settings, visibility, data) and sends the widgets a person sees;
// this table says which component draws an id. To add a built-in widget: define it on the server, then register its
// component here under the same id.
import type { DashboardScope, WidgetComponent } from './types'
import { ActivityWidget, ApiWidget, GettingStartedWidget, SubmissionsWidget, PublishBlockersWidget, RecentlyEditedWidget, TasksWidget, WebhookDeliveriesWidget } from '@/screens/dashboard/project-widgets'
import { QuickLinksWidget } from '@/screens/dashboard/quick-links'
import { QueryWidget, TextWidget, ViewWidget } from '@/screens/dashboard/data-widgets'
import { BackupsWidget, HealthWidget } from '@/screens/dashboard/admin-widgets'
import { OrgActivityWidget, OrgAttentionWidget, OrgProjectsWidget, OrgUsageWidget, ServerSetupWidget } from '@/screens/organizations/home-widgets'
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
    'server-setup': ServerSetupWidget,
    projects: OrgProjectsWidget,
    attention: OrgAttentionWidget,
    usage: OrgUsageWidget,
    activity: OrgActivityWidget,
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
    // TES-725: the generic widgets a project admin places (screens/dashboard/data-widgets.tsx).
    view: ViewWidget,
    query: QueryWidget,
    text: TextWidget,
  },
}
