// 0.18 (WS-O2): what every organization settings section gets from the page (OrgSettingsPage.tsx).
import { createContext, useContext } from 'react'
import type { OrgAccess, OrgDetail, Organization } from '@/lib/organizations'

export interface OrgPageCtx {
  oid: string
  org: Organization
  detail: OrgDetail
  access: OrgAccess
  /** Suspended organizations are read-only (the superadmin's quota and suspension switches aside), except for `canTakeAway`. */
  suspended: boolean
  /** Administrators (or the superadmin) of an active organization may change it. */
  canManage: boolean
  /** TES-894: administrators may revoke tokens and connections and remove people, also while it is suspended. */
  canTakeAway: boolean
  /** Where a section (and its sub-page) is: Organization settings, or Server admin › Organization (TES-624). */
  settingsPath: (section: string, sub?: string) => string
  /** TES-624: the sections are part of Server admin (single-organization mode). */
  inServerAdmin?: boolean
  /**
   * TES-881: the section's sub-page (an Activity tab, an email, a digest, an AI tab), from the page around it: the URL's
   * on Organization settings, the server item's on a Server admin page the section shares (single-organization mode).
   */
  sub?: string
  /** TES-881: the section is the organization's part of a Server admin page (no own tabs; its header is an <h2>). */
  part?: boolean
}
export const OrgCtx = createContext<OrgPageCtx | null>(null)
export const useOrg = () => {
  const v = useContext(OrgCtx)
  if (!v) throw new Error('useOrg outside an organization page')
  return v
}
