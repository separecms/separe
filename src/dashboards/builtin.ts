// TES-518, TES-640, TES-661: the built-in widgets of each dashboard. The widgets live per scope in ./widgets/ (instance.ts,
// organization.ts, project.ts), each with its data provider, in the order the dashboard shows them; the Studio draws
// each one with the component of the same id (admin/src/components/dashboard/registry.tsx).
//
// Dashboards are role-aware (TES-640): a viewer sees every widget their permissions, modules and plugins allow, and
// several widgets show only while they matter. The organization and instance dashboards are fixed; a project admin can
// arrange the project dashboard (TES-725, ./definition.ts), and these lists are its default. What each one holds:
//   instance      the server checklist until it is done, then what needs the superadmin's hands: health problems,
//                 the backups, disk and storage (TES-661), a new release. The organizations are listed under the
//                 dashboard on All organizations.
//   organization  the projects, what waits for the person, usage, activity (the server checklist first for the
//                 superadmin: they land on an organization home after setup, not on All organizations).
//   project       editor first (TES-801): tasks waiting for the person (only when some do), the newest edits, the
//                 setup checklist and the documents that cannot be published (both only while they matter), new form
//                 submissions, API traffic, activity, for project admins the project's health and backups (TES-661),
//                 and webhook deliveries (only with webhooks). Quick links, View, Query and Text are in the catalogue
//                 only (the edit mode adds them).
// The optional modules add their widgets (./registry.ts); plugin widgets of the scope follow.
import type { DashboardScope, DashboardWidgetDef } from './types.ts'
import { INSTANCE_WIDGETS } from './widgets/instance.ts'
import { ORGANIZATION_WIDGETS } from './widgets/organization.ts'
import { PROJECT_WIDGETS } from './widgets/project.ts'

export { PERIODS } from './widgets/shared.ts'

export const BUILTIN_WIDGETS: Record<DashboardScope, readonly DashboardWidgetDef[]> = {
  instance: INSTANCE_WIDGETS,
  organization: ORGANIZATION_WIDGETS,
  project: PROJECT_WIDGETS,
}
