// The organization's settings sections and the context each one gets. Shared by Organization settings
// (/organizations/:oid/settings/<section>, OrgSettingsPage.tsx) and, while the server has one organization (TES-624,
// single-organization mode), by Server admin › Organization (/instance/organization/<section>, AdminOrganization.tsx).
import type { ReactElement } from 'react'
import { orgAccess, type OrgDetail, type OrgSectionId } from '@/lib/organizations'
import type { OrgPageCtx } from './context'
import { OrgGeneral } from './OrgGeneral'
import { OrgMembers } from './OrgMembers'
import { OrgRoles } from './OrgRoles' // feat/org-roles
import { OrgProjects } from './OrgProjects'
import { OrgTokens } from './OrgTokens'
import { OrgModules } from './OrgModules'
import { OrgUsage } from './OrgUsage'
import { OrgEmail } from './OrgEmail'
import { OrgActivity } from '@/screens/activity/ActivityPage' // 0.34 (TES-365)
import { OrgAiInstructions } from './OrgAiInstructions' // TES-551 (W-G2)
import { OrgApprovals } from '@/screens/approvals/OrgApprovals' // TES-890
import { OrgClientDetails } from './OrgClientDetails' // TES-823
import { OrgTwoFactor } from './OrgTwoFactor' // TES-835
import { OrgSingleSignOn } from './OrgSingleSignOn' // TES-582
import { OrgSignIns } from './OrgSignIns'
import { OrgNotifications } from './OrgNotifications' // the notifications module
import { OrgDeletedProjects } from './DeletedProjects' // TES-925
import { OrgBackups } from './OrgBackups' // TES-925

export const ORG_SCREENS: Record<OrgSectionId, () => ReactElement> = {
  general: () => <OrgGeneral />,
  members: () => <OrgMembers />,
  roles: () => <OrgRoles />,
  projects: () => <OrgProjects />,
  tokens: () => <OrgTokens />,
  approvals: () => <OrgApprovals />,
  'two-factor': () => <OrgTwoFactor />,
  'single-sign-on': () => <OrgSingleSignOn />,
  'sign-ins': () => <OrgSignIns />,
  modules: () => <OrgModules />,
  email: () => <OrgEmail />,
  usage: () => <OrgUsage />,
  activity: () => <OrgActivity />,
  ai: () => <OrgAiInstructions />,
  'client-details': () => <OrgClientDetails />,
  backups: () => <OrgBackups />,
  notifications: () => <OrgNotifications />,
  'deleted-projects': () => <OrgDeletedProjects />,
}

/** The context of an organization's sections, from its detail and where its sections live. */
export function orgPageCtx(oid: string, detail: OrgDetail, superadmin: boolean, settingsPath: OrgPageCtx['settingsPath'], inServerAdmin = false, sub?: string, part = false): OrgPageCtx {
  const access = orgAccess(detail.role, superadmin)
  const suspended = !!(detail.organization.suspended || detail.organization.suspendedAt)
  return { oid, org: detail.organization, detail, access, suspended, canManage: access.admin && !suspended, canTakeAway: access.admin, settingsPath, inServerAdmin, sub, part }
}
